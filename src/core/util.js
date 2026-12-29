'use strict';
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');

class UserError extends Error {}
const fail = (text) => { throw new UserError(text); };

const exists = (p) => fsp.access(p).then(() => true, () => false);
const readJson = async (p, fallback) => { try { return JSON.parse(await fsp.readFile(p, 'utf8')); } catch { return fallback; } };

/** Schreibt erst daneben und tauscht dann, damit ein Absturz keine halbe Datei hinterlässt. */
async function writeFile(p, data) {
  await fsp.mkdir(path.dirname(p), { recursive: true });
  await fsp.writeFile(p + '.new', data);
  await fsp.rename(p + '.new', p);
}
const writeJson = (p, value) => writeFile(p, JSON.stringify(value, null, 1));

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
async function sha256File(p, signal, tick) {
  const h = crypto.createHash('sha256');
  for await (const part of fs.createReadStream(p, { highWaterMark: 1 << 20, signal })) { h.update(part); tick?.(part.length); }
  return h.digest('hex');
}

/** Pfad innerhalb von `dir`; alles, was hinausführt, wird abgelehnt. */
function inside(dir, rel) {
  const root = path.resolve(dir);
  const full = path.resolve(root, rel);
  if (typeof rel !== 'string' || !rel || rel.includes('\0') || path.isAbsolute(rel) || !full.startsWith(root + path.sep)) fail(`Ungültiger Pfad in den Spieldateien: ${rel}`);
  return full;
}

/** Alle Dateien unter `dir`, relativ und mit "/" getrennt. */
async function walk(dir, base = '') {
  const out = [];
  let list;
  try { list = await fsp.readdir(path.join(dir, base), { withFileTypes: true }); } catch { return out; }
  for (const e of list) {
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...await walk(dir, rel)); else out.push(rel);
  }
  return out;
}

const expand = (p) => p.replace(/^~(?=$|\/)/, os.homedir())
  .replace('$CONFIG', process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'));

async function needSpace(dir, bytes) {
  let at = path.resolve(dir);
  while (!(await exists(at)) && path.dirname(at) !== at) at = path.dirname(at);
  const s = await fsp.statfs(at);
  const free = s.bavail * s.bsize;
  if (free < bytes + 200e6) fail(`Zu wenig Speicherplatz: ${(bytes / 1e9 + 0.2).toFixed(1)} GB nötig, ${(free / 1e9).toFixed(1)} GB frei.`);
}

/** Setzt Ausführrechte bei Programmen und Skripten. ZIPs von Windows enthalten sie nicht. */
async function fixExec(dir, files) {
  if (process.platform === 'win32') return;
  for (const rel of files) {
    const p = path.join(dir, rel);
    let h;
    try {
      h = await fsp.open(p, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      const { buffer, bytesRead } = await h.read(Buffer.alloc(4), 0, 4, 0);
      if (bytesRead === 4 && (buffer.toString('latin1') === '\x7fELF' || buffer.toString('latin1', 0, 2) === '#!')) await h.chmod(0o755);
    } catch { /* Link oder schon weg */ } finally { await h?.close(); }
  }
}

const sleep = (ms, signal) => new Promise((ok, no) => {
  const t = setTimeout(ok, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); no(signal.reason); }, { once: true });
});

module.exports = { UserError, fail, exists, readJson, writeJson, writeFile, sha256, sha256File, inside, walk, expand, needSpace, fixExec, sleep };
