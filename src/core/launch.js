'use strict';
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { fail, inside, exists, walk } = require('./util');

const HELPER = /crash|unins|redist|vc_|launcher|setup|install|menu|cloudflared|dedicated|server|dxweb/i;

/** Findet das Programm, das ein Spiel startet. `platform` ist die des Builds, nicht unbedingt die eigene. */
async function detectExec(dir, platform, title = '') {
  const list = (await fsp.readdir(dir, { withFileTypes: true })).filter((e) => !e.isDirectory()).map((e) => e.name).filter((n) => !HELPER.test(n));
  const has = (n) => fs.existsSync(path.join(dir, n));
  const plain = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const near = (n) => plain(n.replace(/\.[^.]+$/, '')) === plain(title);
  const best = (names) => names.find(near) ?? names[0];
  if (platform === 'win32') {
    const exe = list.filter((n) => /\.exe$/i.test(n));
    return best(exe.filter((n) => has(n.slice(0, -4) + '_Data') || has(n.slice(0, -4) + '.pck'))) ?? best(exe) ?? null;
  }
  const elf = [];
  for (const n of list) {
    if (/\.(so(\.|$)|sh$|txt$|debug$)/i.test(n)) continue;
    const h = await fsp.open(path.join(dir, n), 'r').catch(() => null);
    if (!h) continue;
    const { buffer } = await h.read(Buffer.alloc(4), 0, 4, 0);
    await h.close();
    if (buffer.toString('latin1') === '\x7fELF' || /\.x86_64$/.test(n)) elf.push(n);
  }
  return best(elf.filter((n) => has(n.replace(/\.x86(_64)?$/, '') + '_Data') || has(n.replace(/\.x86_64$/, '') + '.pck')))
    ?? best(list.filter((n) => /\.sh$/.test(n))) ?? best(elf) ?? null;
}

/** Version, die Unity in den Build schreibt. Damit fällt auf, wenn sich ein Spiel selbst aktualisiert hat. */
async function unityVersion(dir) {
  try {
    const data = (await fsp.readdir(dir)).find((n) => n.endsWith('_Data'));
    if (!data) return null;
    const buf = await fsp.readFile(path.join(dir, data, 'globalgamemanagers'));
    const text = buf.toString('latin1');
    const engine = text.match(/\d{4}\.\d+\.\d+[abfp]\d+/)?.[0];
    for (const m of text.matchAll(/[\x05-\x10]\0\0\0(\d+\.\d+(?:\.\d+){0,2})\0/g)) {
      if (m[0].charCodeAt(0) === m[1].length && m[1] !== engine) return m[1];
    }
  } catch { /* kein Unity-Spiel */ }
  return null;
}

/** Umgebung ohne die Reste des eigenen AppImage, sonst laden Spiele fremde Bibliotheken. */
function cleanEnv() {
  const env = { ...process.env };
  const own = env.APPDIR;
  for (const k of ['APPIMAGE', 'APPDIR', 'ARGV0', 'OWD', 'CHROME_DESKTOP', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_NO_ATTACH_CONSOLE', 'GDK_BACKEND', 'NODE_OPTIONS']) delete env[k];
  if (own) for (const [k, v] of Object.entries(env)) {
    if (!v.includes(own)) continue;
    const rest = v.split(':').filter((p) => p && !p.startsWith(own)).join(':');
    if (rest) env[k] = rest; else delete env[k];
  }
  return env;
}

/** Prozesse, deren Programm in diesem Ordner liegt. Gilt auch für Spiele, die woanders gestartet wurden. */
async function processes(dir, wine = false) {
  const out = [];
  if (process.platform !== 'linux') return out;
  let root;
  try { root = await fsp.realpath(dir) + '/'; } catch { return out; }
  for (const pid of await fsp.readdir('/proc')) {
    if (!/^\d+$/.test(pid)) continue;
    try { if ((await fsp.readlink(`/proc/${pid}/exe`)).startsWith(root)) { out.push(+pid); continue; } } catch { /* fremder Prozess */ }
    if (wine) try { if ((await fsp.readlink(`/proc/${pid}/cwd`) + '/').startsWith(root)) out.push(+pid); } catch { /* fremder Prozess */ }
  }
  return out;
}
const isRunning = async (dir, wine) => (await processes(dir, wine)).length > 0;

/** Beendet ein hängendes Spiel sofort. */
async function kill(dir, wine, pid) {
  if (process.platform === 'win32') { if (pid) execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); return; }
  // Ohne eigenen Ordner nur die Prozessgruppe, die von hier gestartet wurde
  if (!dir) { if (pid) try { process.kill(-pid, 'SIGKILL'); } catch { /* schon weg */ } return; }
  for (const p of await processes(dir, wine)) try { process.kill(p, 'SIGKILL'); } catch { /* schon weg */ }
}

let wineAt;
function findWine() {
  if (process.platform !== 'linux') return null;
  if (wineAt === undefined) try { wineAt = execFileSync('which', ['wine'], { encoding: 'utf8' }).trim() || null; } catch { wineAt = null; }
  return wineAt;
}

/** Startet ein Spiel losgelöst vom Launcher. Die Ausgabe landet in `log`. */
async function start({ dir, exec, args = [], log, wine, prefix, onExit }) {
  const file = inside(dir, exec);
  if (!(await exists(file))) fail(`Die Startdatei fehlt: ${exec}. „Dateien prüfen“ kann das reparieren.`);
  await fsp.mkdir(path.dirname(log), { recursive: true });
  const out = await fsp.open(log, 'w');
  const env = cleanEnv();
  let cmd = file, argv = args;
  if (wine) { cmd = wine; argv = [file, ...args]; env.WINEPREFIX = prefix; env.WINEDEBUG = '-all'; await fsp.mkdir(prefix, { recursive: true }); }
  else if (file.endsWith('.sh')) { cmd = '/bin/sh'; if (/^#!.*bash/.test((await fsp.readFile(file, 'utf8')).slice(0, 80))) cmd = '/bin/bash'; argv = [file, ...args]; }
  const began = Date.now();
  try {
    return await new Promise((ok, no) => {
      const child = spawn(cmd, argv, { cwd: dir, detached: true, stdio: ['ignore', out.fd, out.fd], env });
      child.once('error', (e) => no(e.code === 'EACCES' ? new Error('Das Spiel darf hier nicht ausgeführt werden (Laufwerk ohne Ausführrechte).') : e));
      child.once('spawn', () => ok(child));
      child.once('exit', (code, sig) => onExit?.({ code, sig, seconds: Math.round((Date.now() - began) / 1000) }));
      child.unref();
    });
  } finally { await out.close(); }
}

module.exports = { detectExec, unityVersion, isRunning, kill, findWine, start, cleanEnv, walk };
