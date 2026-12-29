'use strict';
/** Installiert Spiele, die als ganzes Archiv veröffentlicht sind: ZIP, TAR (auch geteilt) oder AppImage. */
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { Readable } = require('node:stream');
const { promisify } = require('node:util');
const yauzl = require('yauzl');
const tar = require('tar');
const { UserError, fail, exists, sha256File, inside, walk, needSpace, fixExec, sleep } = require('./util');

const WIN = /(^|[^a-z])(win(dows|64|32)?|x64-win)([^a-z]|$)/i, LIN = /linux|x86_64\.appimage|\.appimage$/i, MAC = /mac(os)?|darwin|osx|\.dmg$/i;
const NOT_A_GAME = /launcher|patch|manifest|chunks|setup|symbols|debug|source|\.sha256|\.sig$/i;
const ARCHIVE = /\.(zip|tar|tar\.gz|tgz|tar\.\d{3}|appimage)$/i;

/** Sucht aus den Dateien eines Releases den Build für `platform`. Ergebnis: Liste von Teilen oder null. */
function pick(assets, platform, pattern) {
  let list = assets.filter((a) => a.state !== 'starter' && ARCHIVE.test(a.name));
  if (pattern) list = list.filter((a) => new RegExp(pattern, 'i').test(a.name));
  else {
    list = list.filter((a) => !NOT_A_GAME.test(a.name) && !MAC.test(a.name) && !/arm64|aarch64/i.test(a.name));
    const [mine, other] = platform === 'win32' ? [WIN, LIN] : [LIN, WIN];
    list = list.filter((a) => mine.test(a.name) && !(other.test(a.name) && !mine.test(a.name)));
  }
  if (!list.length) return null;
  const parts = list.filter((a) => /\.tar\.\d{3}$/i.test(a.name)).sort((a, b) => a.name.localeCompare(b.name));
  if (parts.length) return parts;
  const order = [/\.zip$/i, /\.(tar\.gz|tgz|tar)$/i, /\.appimage$/i];
  return [list.sort((a, b) => order.findIndex((r) => r.test(a.name)) - order.findIndex((r) => r.test(b.name)) || b.size - a.size)[0]];
}

/** Lädt eine Datei; ein angefangener Download geht an seiner Stelle weiter. */
async function download(gh, asset, file, { signal, tick }) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  for (let n = 0; ; n++) {
    let at = (await fsp.stat(file).catch(() => null))?.size ?? 0;
    if (at > asset.size) { await fsp.rm(file); at = 0; }
    tick(at);
    if (at === asset.size) break;
    try {
      const r = await gh.open(asset, { ...(at && { from: at }), signal });
      if (at && r.status !== 206) { await fsp.rm(file); at = 0; tick(0); }
      const body = Readable.fromWeb(r.body);
      body.on('data', (p) => tick(at += p.length));
      await pipeline(body, fs.createWriteStream(file, { flags: at ? 'a' : 'w' }), { signal });
      if (at !== asset.size) throw new Error('Verbindung zu früh beendet');
      n = 0;
    } catch (e) {
      if (signal?.aborted) throw signal.reason;
      if (e.code === 'ENOSPC') fail('Die Festplatte ist voll.');
      if (n >= 6) throw new UserError(`Der Download ist abgebrochen (${e.message}). Beim nächsten Versuch geht er an dieser Stelle weiter.`);
      await sleep(Math.min(15000, 700 * 1.8 ** n), signal);
    }
  }
}

async function unzip(file, to, { signal, onProgress }) {
  const zip = await promisify(yauzl.open)(file, { lazyEntries: true, autoClose: false });
  const openStream = promisify(zip.openReadStream.bind(zip));
  try {
    const entries = await new Promise((ok, no) => {
      const list = [];
      zip.on('entry', (e) => { list.push(e); zip.readEntry(); }).on('end', () => ok(list)).on('error', no);
      zip.readEntry();
    });
    const total = entries.reduce((n, e) => n + e.uncompressedSize, 0);
    await needSpace(to, total);
    let done = 0;
    for (const e of entries) {
      signal?.throwIfAborted();
      if (e.fileName.endsWith('/')) { await fsp.mkdir(inside(to, e.fileName), { recursive: true }); continue; }
      const p = inside(to, e.fileName), mode = e.externalFileAttributes >>> 16;
      await fsp.mkdir(path.dirname(p), { recursive: true });
      const s = await openStream(e);
      if ((mode & 0o170000) === 0o120000) {
        const target = Buffer.concat(await s.toArray()).toString();
        inside(to, path.join(path.dirname(e.fileName), target));
        await fsp.symlink(target, p);
        continue;
      }
      s.on('data', (d) => onProgress({ phase: 'extract', done: done += d.length, total }));
      await pipeline(s, fs.createWriteStream(p, { flags: 'wx', mode: mode & 0o111 ? 0o755 : 0o644 }), { signal });
    }
  } finally { zip.close(); }
}

async function untar(files, to, { signal, onProgress, total }) {
  await needSpace(to, total * 2);
  let done = 0;
  async function* all() { for (const f of files) for await (const d of fs.createReadStream(f, { signal, highWaterMark: 1 << 20 })) { onProgress({ phase: 'extract', done: done += d.length, total }); yield d; } }
  await tar.x({ cwd: to, strict: true, input: all() });
}

/** Startet ein Update in `home`: laden, prüfen, daneben entpacken, eigene Dateien mitnehmen, tauschen. */
async function install({ gh, assets, home, cache, oldFiles, finish, signal, onProgress }) {
  const total = assets.reduce((n, a) => n + a.size, 0);
  await fsp.mkdir(home, { recursive: true });
  await needSpace(cache, total);
  const files = [];
  let before = 0;
  for (const a of assets) {
    const file = path.join(cache, `${a.id}-${a.name}`);
    await download(gh, a, file, { signal, tick: (n) => onProgress({ phase: 'download', done: before + n, total }) });
    before += a.size;
    files.push(file);
  }
  let seen = 0;
  for (const [i, a] of assets.entries()) {
    if (!a.digest?.startsWith('sha256:')) continue;
    const sum = await sha256File(files[i], signal, (n) => onProgress({ phase: 'verify', done: seen += n, total }));
    if (sum !== a.digest.slice(7)) { await fsp.rm(files[i]); fail('Der Download ist beschädigt und wurde verworfen. Bitte noch einmal versuchen.'); }
  }

  const stage = path.join(home, '.staging'), game = path.join(home, 'game'), old = path.join(home, '.old');
  await fsp.rm(stage, { recursive: true, force: true });
  await fsp.mkdir(stage, { recursive: true });
  let root = stage;
  if (/\.appimage$/i.test(files[0])) {
    await needSpace(stage, total);
    await fsp.copyFile(files[0], path.join(stage, assets[0].name));
    await fsp.chmod(path.join(stage, assets[0].name), 0o755);
  } else {
    if (/\.zip$/i.test(files[0])) await unzip(files[0], stage, { signal, onProgress }); else await untar(files, stage, { signal, onProgress, total });
    for (let list; (list = await fsp.readdir(root, { withFileTypes: true })).length === 1 && list[0].isDirectory();) root = path.join(root, list[0].name);
  }
  onProgress({ phase: 'finish', done: 0, total: 0 });
  const now = await walk(root);
  if (!now.length) fail('Das Archiv ist leer.');
  await fixExec(root, now);

  // Dateien, die nicht vom Spiel kamen (Spielstände, Einstellungen), ziehen mit um
  if (await exists(game)) {
    const known = new Set([...(oldFiles ?? []), ...now]);
    for (const rel of await walk(game)) if (!known.has(rel)) await fsp.cp(path.join(game, rel), path.join(root, rel), { recursive: true, verbatimSymlinks: true });
  }
  signal?.throwIfAborted();
  await fsp.rm(old, { recursive: true, force: true });
  const had = await exists(game);
  if (had) await fsp.rename(game, old);
  try { await fsp.rename(root, game); await finish(now); } catch (e) {
    if (await exists(game)) await fsp.rm(game, { recursive: true, force: true });
    if (had) await fsp.rename(old, game);
    throw e;
  }
  for (const p of [old, stage, ...files]) await fsp.rm(p, { recursive: true, force: true });
}

/** Nach einem Absturz mitten im Tausch: die alte Version zurückholen. */
async function recover(home) {
  const game = path.join(home, 'game'), old = path.join(home, '.old');
  if (await exists(old) && !(await exists(game))) await fsp.rename(old, game);
}

/** Dateinamen in einem ZIP auf GitHub, ohne es herunterzuladen (nur das Verzeichnis am Ende). */
async function peek(gh, asset, limit = 4000) {
  // Das Verzeichnis steht am Ende. Einmal am Stück laden statt mit einer Anfrage pro Eintrag
  let from = Math.max(0, asset.size - 262144), tail = Buffer.alloc(0);
  const load = async (start, end) => {
    const r = await gh.open(asset, { from: start, to: end - 1, signal: AbortSignal.timeout(20000) });
    if (r.status !== 206) { await r.body?.cancel(); throw new Error('Der Server liefert keine Teilbereiche'); }
    return Buffer.from(await r.arrayBuffer());
  };
  tail = await load(from, asset.size);
  class Reader extends yauzl.RandomAccessReader {
    _readStreamForRange(start, end) {
      return Readable.from((async function* () {
        if (start < from) {
          if (from - start > 32 << 20) throw new Error('Das Verzeichnis des Archivs ist zu groß');
          tail = Buffer.concat([await load(start, from), tail]); from = start;
        }
        yield tail.subarray(start - from, end - from);
      })());
    }
  }
  const zip = await promisify(yauzl.fromRandomAccessReader)(new Reader(), asset.size, { lazyEntries: true, autoClose: false });
  return new Promise((ok, no) => {
    const names = [];
    zip.on('entry', (e) => { names.push(e.fileName); if (names.length >= limit) ok(names); else zip.readEntry(); }).on('end', () => ok(names)).on('error', no);
    zip.readEntry();
  });
}
const looksLikeGame = (names) => names.some((n) => /UnityPlayer\.(so|dll)$|globalgamemanagers$|Content\/Paks\/|\.pck$|\.x86_64$|(^|\/)(love|renpy|data\.win)$/i.test(n));

module.exports = { pick, install, recover, peek, looksLikeGame, ARCHIVE, NOT_A_GAME };
