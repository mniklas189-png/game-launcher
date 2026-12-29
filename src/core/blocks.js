'use strict';
/** Installiert und aktualisiert Spiele blockweise: Was schon auf der Platte liegt, wird nicht noch einmal geladen. */
const fsp = require('node:fs/promises');
const path = require('node:path');
const { decode } = require('./formats');
const { UserError, fail, exists, readJson, writeJson, sha256, inside, needSpace, fixExec, sleep } = require('./util');

const WORK = '.launcher-update';
const same = (a, b) => a && a.size === b.size && a.blocks.length === b.blocks.length && a.blocks.every((x, i) => x[0] === b.blocks[i][0]);
const good = (data, hash) => sha256(data).startsWith(hash);

/** Downloadgröße von `old` auf `next`, ohne die Platte zu lesen. */
function cost(next, old) {
  const have = new Set(old?.files.flatMap((f) => f.blocks?.map((b) => b[0]) ?? []));
  let n = 0;
  for (const f of next.files) for (const b of f.blocks ?? []) if (!have.has(b[0])) { have.add(b[0]); n += b[4]; }
  return n;
}

async function readAt(h, off, size) {
  const buf = Buffer.allocUnsafe(size);
  let n = 0;
  while (n < size) {
    const { bytesRead } = await h.read(buf, n, size - n, off + n);
    if (!bytesRead) return null;
    n += bytesRead;
  }
  return buf;
}

async function intact(file, dir, signal, tick) {
  let h;
  try {
    h = await fsp.open(inside(dir, file.path), 'r');
    if ((await h.stat()).size !== file.size) return false;
    let at = 0;
    for (const [hash, size] of file.blocks) {
      signal?.throwIfAborted();
      const d = await readAt(h, at, size);
      if (!d || !good(d, hash)) return false;
      at += size; tick(size);
    }
    return true;
  } catch (e) { if (signal?.aborted) throw e; return false; } finally { await h?.close(); }
}

/** Macht einen abgebrochenen Dateitausch rückgängig. Danach liegt wieder die alte Version da. */
async function recover(dir) {
  const work = path.join(dir, WORK), journal = path.join(work, 'journal.json');
  const j = await readJson(journal, null);
  if (!j) return false;
  for (const e of j) {
    const old = path.join(work, 'old', e.path), target = path.join(dir, e.path);
    if (await exists(old)) await fsp.rename(old, target);
    else if (!e.had) await fsp.rm(target, { force: true });
  }
  await fsp.rm(journal, { force: true });
  return true;
}

/**
 * @param open (packIndex, from, to, signal) => Response mit genau diesem Bereich
 * @param finish wird nach dem Tausch, aber vor dem Aufräumen gerufen (Versionsstand schreiben)
 */
async function apply({ next, old, dir, repair = false, open, finish, signal, onProgress = () => {}, workers = 6 }) {
  await fsp.mkdir(dir, { recursive: true });
  await recover(dir);
  const work = path.join(dir, WORK), stage = path.join(work, 'files');
  const was = new Map(old?.files.map((f) => [f.path, f]));
  const real = next.files.filter((f) => f.link === undefined);

  const todo = [];
  let seen = 0;
  const all = real.reduce((n, f) => n + f.size, 0);
  for (const f of real) {
    signal?.throwIfAborted();
    let ok;
    if (repair) ok = await intact(f, dir, signal, (n) => onProgress({ phase: 'verify', done: seen += n, total: all }));
    else ok = same(was.get(f.path), f) && (await fsp.stat(inside(dir, f.path)).catch(() => null))?.size === f.size;
    if (!ok) todo.push(f);
  }
  const big = todo.reduce((n, f) => n + f.size, 0);
  await needSpace(dir, big);

  // Wo liegen Blöcke schon auf der Platte?
  const here = new Map();
  for (const f of old?.files ?? []) {
    if (f.link !== undefined) continue;
    let at = 0;
    for (const [h, size] of f.blocks) { if (!here.has(h)) here.set(h, [f.path, at]); at += size; }
  }

  const open_ = new Map(), sources = new Map(), need = new Map();
  let checked = 0;
  try {
    for (const f of todo) {
      const p = inside(stage, f.path);
      await fsp.mkdir(path.dirname(p), { recursive: true });
      const resume = (await fsp.stat(p).catch(() => null))?.size === f.size;
      const h = await fsp.open(p, resume ? 'r+' : 'w+');
      open_.set(f.path, h);
      if (!resume) await h.truncate(f.size);
      let at = 0;
      for (const [hash, size, pack, off, stored, codec] of f.blocks) {
        signal?.throwIfAborted();
        let done = false;
        if (resume) { const d = await readAt(h, at, size); done = !!d && good(d, hash); }
        if (!done && here.has(hash)) {
          const [from, pos] = here.get(hash);
          if (!sources.has(from)) sources.set(from, await fsp.open(inside(dir, from), 'r').catch(() => null));
          const d = sources.get(from) && await readAt(sources.get(from), pos, size);
          if (d && good(d, hash)) { await h.write(d, 0, size, at); done = true; }
        }
        if (!done) {
          if (!need.has(hash)) need.set(hash, { hash, size, pack, off, stored, codec, to: [] });
          need.get(hash).to.push([h, at]);
        }
        at += size; checked += size;
        onProgress({ phase: 'prepare', done: checked, total: big });
      }
    }

    // Benachbarte Blöcke in einer Anfrage holen, höchstens 8 MB; kleine Lücken werden mitgelesen
    const jobs = [];
    for (const b of [...need.values()].sort((x, y) => x.pack - y.pack || x.off - y.off)) {
      const run = jobs.at(-1), end = run && run.at(-1).off + run.at(-1).stored;
      if (run && run[0].pack === b.pack && b.off >= end && b.off - end <= 65536 && b.off + b.stored - run[0].off <= 8 << 20) run.push(b);
      else jobs.push([b]);
    }
    const total = [...need.values()].reduce((n, b) => n + b.stored, 0);
    let done = 0;
    const stop = new AbortController();
    const sig = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
    const fetchRun = async (run) => {
      const from = run[0].off, to = run.at(-1).off + run.at(-1).stored - 1;
      for (let n = 0; ; n++) {
        let got = 0;
        try {
          const r = await open(run[0].pack, from, to, AbortSignal.any([sig, AbortSignal.timeout(120e3)]));
          if (r.status !== 206) { await r.body?.cancel(); throw new Error('Der Server liefert keine Teilbereiche'); }
          const parts = [];
          for await (const p of r.body) {
            if (got + p.length > to - from + 1) throw new Error('Zu viele Daten');
            parts.push(p); got += p.length; done += p.length;
            onProgress({ phase: 'download', done: Math.min(done, total), total });
          }
          const buf = Buffer.concat(parts);
          if (buf.length !== to - from + 1) throw new Error('Verbindung zu früh beendet');
          for (const b of run) {
            const d = await decode(b.codec, buf.subarray(b.off - from, b.off - from + b.stored), b.size);
            if (d.length !== b.size || !good(d, b.hash)) throw new Error('Ein Teil kam beschädigt an');
            for (const [h, at] of b.to) await h.write(d, 0, d.length, at);
          }
          return;
        } catch (e) {
          done -= got;
          if (sig.aborted) throw sig.reason;
          if (n >= 6) throw new UserError(`Der Download ist abgebrochen (${e.message}). Beim nächsten Versuch geht er an dieser Stelle weiter.`);
          await sleep(Math.min(15000, 700 * 1.8 ** n), sig);
        }
      }
    };
    await Promise.all(Array.from({ length: workers }, async () => {
      try { while (jobs.length) await fetchRun(jobs.shift()); } catch (e) { stop.abort(e); throw e; }
    }));
    signal?.throwIfAborted();
    for (const h of open_.values()) await h.sync();
  } finally {
    for (const h of [...open_.values(), ...sources.values()]) await h?.close();
  }

  onProgress({ phase: 'finish', done: 0, total: 0 });
  for (const f of todo) if (f.sha && !repair) {
    const { sha256File } = require('./util');
    if (await sha256File(inside(stage, f.path), signal) !== f.sha) { await fsp.rm(inside(stage, f.path)); fail(`${f.path} ist beschädigt. Bitte noch einmal versuchen.`); }
  }
  await fixExec(stage, todo.map((f) => f.path));
  if (process.platform !== 'win32') for (const f of todo) if (f.mode & 0o111) await fsp.chmod(inside(stage, f.path), 0o755);

  // Ab hier wird getauscht. Das Protokoll macht jeden Schritt umkehrbar.
  const kept = new Set(next.files.map((f) => f.path));
  const gone = (old?.files ?? []).filter((f) => !kept.has(f.path));
  const links = next.files.filter((f) => f.link !== undefined);
  const plan = [];
  for (const f of [...todo, ...links, ...gone]) plan.push({ path: f.path, had: !!(await fsp.lstat(inside(dir, f.path)).catch(() => null)) });
  await fsp.rm(path.join(work, 'old'), { recursive: true, force: true });
  await writeJson(path.join(work, 'journal.json'), plan);
  try {
    for (const e of plan) if (e.had) {
      const o = inside(path.join(work, 'old'), e.path);
      await fsp.mkdir(path.dirname(o), { recursive: true });
      await fsp.rename(inside(dir, e.path), o);
    }
    for (const f of todo) {
      await fsp.mkdir(path.dirname(inside(dir, f.path)), { recursive: true });
      await fsp.rename(inside(stage, f.path), inside(dir, f.path));
    }
    for (const f of links) {
      await fsp.mkdir(path.dirname(inside(dir, f.path)), { recursive: true });
      await fsp.symlink(f.link, inside(dir, f.path));
    }
    await finish?.();
  } catch (e) { await recover(dir); throw e; }
  await fsp.rm(path.join(work, 'journal.json'), { force: true });
  await fsp.rm(work, { recursive: true, force: true });
  return { downloaded: [...need.values()].reduce((n, b) => n + b.stored, 0), changed: todo.length };
}

module.exports = { apply, cost, recover, WORK };
