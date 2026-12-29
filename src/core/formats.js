'use strict';
/**
 * Drei Spiele veröffentlichen ihre Updates in Blöcken, jedes in einem eigenen Format.
 * Hier wird jedes davon in dieselbe Form gebracht:
 *   { packs: [[tag, asset]], files: [{ path, size, mode?, link?, sha?, blocks: [[hash, size, pack, offset, stored, codec]] }] }
 * `hash` ist der Anfang der SHA-256-Summe des entpackten Blocks.
 */
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { promisify } = require('node:util');
const { fail, inside } = require('./util');

const gunzip = promisify(zlib.gunzip);
const brotli = promisify(zlib.brotliDecompress);
let xzClass;

async function decode(codec, data, size) {
  if (!codec) return data;
  const opt = { maxOutputLength: size };
  if (codec === 'gzip') return gunzip(data, opt);
  if (codec === 'brotli') return brotli(data, opt);
  if (codec === 'xz') {
    xzClass ??= (await import('xz-decompress')).default?.XzReadableStream ?? (await import('xz-decompress')).XzReadableStream;
    const parts = []; let n = 0;
    for await (const p of new xzClass(new Blob([data]).stream())) {
      n += p.length;
      if (n > size) throw new Error('Block zu groß');
      parts.push(p);
    }
    return Buffer.concat(parts);
  }
  throw new Error(`Unbekannte Kompression ${codec}`);
}

const ashline = {
  asset: () => 'manifest.json',
  stateFile: '../installed.json',
  parse(raw) {
    const m = JSON.parse(raw);
    return {
      version: m.version, packs: m.packs,
      files: m.files.map((f) => ({ path: f.path, size: f.size, mode: f.mode, link: f.link ?? undefined, blocks: (f.blocks ?? []).map(([h, n, p, o, z]) => [h, n, p, o, z ?? n, z ? 'xz' : '']) })),
    };
  },
};

const hciby = {
  asset: (tag) => `HowCouldItBeYou-${process.platform === 'win32' ? 'Win64' : 'Linux'}-${tag}.manifest.json`,
  stateFile: '../manifest.json',
  parse(raw) {
    const m = JSON.parse(raw);
    if (m.format !== 1) fail('Diese Version braucht einen neueren Game Launcher.');
    return {
      version: m.tag, packs: m.packs.map((p) => [p.tag, p.asset]),
      files: m.files.map((f) => ({ path: f.path, size: f.size, blocks: f.chunks.map((i) => { const c = m.chunks[i]; return [c.h, c.n, c.p, c.o, c.z, c.z === c.n ? '' : 'brotli']; }) })),
    };
  },
};

const GREYLINE_KEY = crypto.createPublicKey({ key: Buffer.from('302a300506032b6570032100' + 'dd33f521fad9f27d15620c669261d49429261783612c826e7423a8b8574b6dec', 'hex'), format: 'der', type: 'spki' });
const greyline = {
  asset: () => 'greyline.index',
  stateFile: '.greyline.index',
  parse(raw) {
    if (raw.length <= 64 || !crypto.verify(null, raw.subarray(64), GREYLINE_KEY, raw.subarray(0, 64))) fail('Die Signatur des Greyline-Updates stimmt nicht.');
    const m = JSON.parse(zlib.gunzipSync(raw.subarray(64), { maxOutputLength: 32 << 20 }));
    if (m.format !== 1) fail('Diese Version braucht einen neueren Game Launcher.');
    const packs = [], index = new Map();
    const pack = (p) => {
      const key = `linux-${p.b}/${p.a}`;
      if (!index.has(key)) { index.set(key, packs.length); packs.push([`linux-${p.b}`, p.a]); }
      return index.get(key);
    };
    return {
      version: `linux-${m.build}`, packs,
      files: m.files.map((f) => ({ path: f.path, size: f.size, sha: f.sha256, mode: f.exec ? 0o755 : 0o644, blocks: (f.parts ?? []).map((p) => [p.h, p.n, pack(p), p.o, p.z || p.n, p.z ? 'gzip' : '']) })),
    };
  },
};

const formats = { ashline, hciby, greyline };

/** Liest ein Manifest und prüft, dass Pfade, Größen und Verweise in sich stimmen. */
function parse(format, raw) {
  const m = formats[format].parse(raw);
  const seen = new Set();
  for (const f of m.files) {
    inside('/spiel', f.path);
    if (seen.has(f.path)) fail(`Die Dateiliste ist beschädigt: ${f.path}`);
    seen.add(f.path);
    if (f.link !== undefined) { inside('/spiel', require('node:path').posix.join(require('node:path').posix.dirname(f.path), f.link)); continue; }
    let n = 0;
    for (const [h, size, p, o, z] of f.blocks) {
      if (!/^[0-9a-f]{32,64}$/.test(h) || !(size > 0 && size <= 64 << 20) || !m.packs[p] || !(o >= 0) || !(z > 0)) fail(`Die Dateiliste ist beschädigt: ${f.path}`);
      n += size;
    }
    if (n !== f.size) fail(`Die Dateiliste ist beschädigt: ${f.path}`);
  }
  return m;
}

module.exports = { formats, parse, decode };
