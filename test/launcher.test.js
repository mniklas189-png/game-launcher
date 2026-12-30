'use strict';
const { describe, it: test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { fake, zip, sha } = require('./fake');
const { Library } = require('../src/core/library');
const archive = require('../src/core/archive');
const formats = require('../src/core/formats');

const ELF = '\x7fELF fake';
const unity = (v, more = {}) => zip({ 'Spiel/Spiel.x86_64': '#!/bin/sh\necho Version ' + v + '\nsleep ${1:-0}\n', 'Spiel/UnityPlayer.so': ELF, 'Spiel/Spiel_Data/globalgamemanagers': 'x', 'Spiel/daten.txt': v, ...more });

async function setup(t, catalog = { accounts: ['ich'], games: [] }) {
  const hub = await fake(), root = await fsp.mkdtemp(path.join(os.tmpdir(), 'gl-test-'));
  t.after(async () => { hub.close(); await fsp.rm(root, { recursive: true, force: true }); });
  const make = async () => {
    const lib = new Library({ config: path.join(root, 'cfg'), catalog, platform: 'linux', github: hub.github });
    await lib.init();
    lib.settings.library = path.join(root, 'lib');
    for (const g of lib.games.values()) await lib.inspect(g);
    return lib;
  };
  return { hub, root, make, lib: await make() };
}
const read = (p) => fsp.readFile(p, 'utf8');

describe('Game Launcher', { concurrency: true }, () => {
test('findet ein neues Spiel von selbst, lässt andere Programme weg und nimmt game.json und Topics an', async (t) => {
  const { hub, lib } = await setup(t);
  await lib.refresh({ force: true });
  assert.equal(lib.games.size, 0);
  hub.repo('ich/neues-spiel-releases', { description: 'Ganz neu' }); hub.release('ich/neues-spiel-releases', 'v1', { 'Neu-Linux.zip': unity('1') });
  hub.repo('ich/browser'); hub.release('ich/browser', 'v1', { 'Browser-linux.zip': zip({ 'app/browser': ELF, 'app/resources.pak': 'x' }) });
  hub.repo('ich/netzspiel', { topics: ['game'], has_pages: true });
  hub.repo('ich/mit-datei', { files: { 'game.json': '{"title":"Schöner Titel","tags":["Rennen"],"cover":"../../boese.png"}' } }); hub.release('ich/mit-datei', 'v2', { 'x-linux.zip': unity('2') });
  await lib.refresh({ force: true });
  const v = Object.fromEntries(lib.snapshot().games.map((g) => [g.id, g]));
  assert.deepEqual(Object.keys(v).sort(), ['mit-datei', 'netzspiel', 'neues-spiel-releases']);
  assert.equal(v['neues-spiel-releases'].title, 'Neues Spiel');
  assert.equal(v['neues-spiel-releases'].status, 'missing');
  assert.equal(v.netzspiel.web, 'https://ich.github.io/netzspiel/');
  assert.equal(v['mit-datei'].title, 'Schöner Titel');
  assert.equal(v['mit-datei'].cover, null);
  assert.deepEqual(lib.others.map((o) => o.repo), ['ich/browser']);
});

test('nimmt das Bild aus der game.json, sonst das erste echte aus der README, und merkt sich den gewählten Hintergrund', async (t) => {
  const { hub, lib, make } = await setup(t);
  const readme = '# Spiel\n![Status](https://img.shields.io/x.png)\n![Logo](docs/logo.png)\n<img width="600" src="./docs/im spiel.jpg">\n![Zwei](docs/zwei.png)';
  hub.repo('ich/mit-readme', { files: { 'README.md': readme, 'docs/im spiel.jpg': 'BILD', 'docs/logo.png': 'LOGO', 'docs/zwei.png': 'ZWEI' } }); hub.release('ich/mit-readme', 'v1', { 'a-linux.zip': unity('1') });
  hub.repo('ich/mit-beidem', { files: { 'README.md': readme, 'game.json': '{"cover":"titel.png"}', 'titel.png': 'TITEL' } }); hub.release('ich/mit-beidem', 'v1', { 'b-linux.zip': unity('2') });
  hub.repo('ich/ohne-bild', { files: { 'README.md': '![x](../../geheim.png) nur Text' } }); hub.release('ich/ohne-bild', 'v1', { 'c-linux.zip': unity('3') });
  await lib.refresh({ force: true });
  const see = (id, l = lib) => l.view(l.get(id));
  assert.equal(await read(see('mit-readme').cover), 'BILD');
  assert.equal(await read(see('mit-beidem').cover), 'TITEL');
  assert.equal(see('ohne-bild').cover, null);
  await lib.set({ pictures: { 'mit-readme': '/bilder/eigen.png' }, ownPictures: { 'mit-readme': '/bilder/eigen.png' } });
  const later = await make();
  assert.equal(see('mit-readme', later).pick, '/bilder/eigen.png');
  assert.equal(see('mit-beidem', later).pick, null);
});

test('findet das erste Release eines schon bekannten Repos, auch wenn eine Prüfung vorher scheiterte', async (t) => {
  const { hub, lib } = await setup(t);
  hub.repo('ich/spaet');
  await lib.refresh({ force: true });
  assert.equal(lib.games.size, 0);
  hub.release('ich/spaet', 'v1', { 'Spaet-Linux.zip': unity('1') });
  hub.cut = 1;
  await lib.refresh({ force: true });
  assert.equal(lib.games.size, 0);
  assert.equal(hub.cut, 0);
  await lib.refresh(); // ohne force: das missglückte Ergebnis wurde nicht gemerkt
  assert.equal(lib.view(lib.get('spaet')).status, 'missing');
});

test('bietet sich nicht selbst an', async (t) => {
  const { hub, lib } = await setup(t, { accounts: ['mniklas189-png'], games: [] });
  for (const r of ['mniklas189-png/game-launcher', 'mniklas189-png/werkzeug']) { hub.repo(r); hub.release(r, 'v1', { 'Ding.exe': Buffer.from('x') }); }
  await lib.refresh({ force: true });
  assert.equal(lib.games.size, 0);
  assert.deepEqual(lib.others.map((o) => o.repo), ['mniklas189-png/werkzeug']);
});

test('Programme: ältere Version für dieses System, Einrichtung über GitHub', async (t) => {
  const { hub, lib } = await setup(t, { accounts: [], games: [
    { id: 'alt', kind: 'app', title: 'Alt', repo: 'ich/alt', older: true }, { id: 'neu', title: 'Neu', repo: 'ich/neu' },
    { id: 'exe', kind: 'app', title: 'Exe', repo: 'ich/exe', setup: ['linux'] }] });
  for (const r of ['ich/alt', 'ich/neu']) {
    hub.repo(r); hub.release(r, 'v1', { 'Ding-linux.zip': unity('1') }); hub.release(r, 'v2', { 'Ding-windows.zip': unity('2') });
  }
  hub.repo('ich/exe'); hub.release('ich/exe', 'v1', { 'Exe.exe': Buffer.from('x') });
  await lib.refresh({ force: true });
  const v = (id) => lib.view(lib.get(id));
  assert.deepEqual([v('alt').status, v('alt').latest, v('alt').kind], ['missing', 'v1', 'app']);
  assert.deepEqual([v('neu').status, v('neu').kind], ['unavailable', 'game']);
  assert.equal(v('exe').status, 'setup');
  await lib.enqueue('alt', 'install');
  assert.deepEqual([v('alt').status, v('alt').version], ['ready', 'v1']);
});

test('ein vorhandenes Programm wird nur gestartet; Nachbarn im selben Ordner bleiben unberührt', { skip: process.platform !== 'linux' }, async (t) => {
  const { hub, lib, root } = await setup(t, { accounts: [], games: [{ id: 'eins', kind: 'app', title: 'Eins', repo: 'ich/eins' }, { id: 'weg', title: 'Weg', command: '/gibt/es/nicht' }] });
  const bin = path.join(root, 'bin'); await fsp.mkdir(bin);
  for (const n of ['eins', 'nachbar']) { await fsp.copyFile('/bin/sh', path.join(bin, n)); await fsp.chmod(path.join(bin, n), 0o755); }
  await fsp.writeFile(bin + '/start.sh', `#!/bin/sh\n"${bin}/eins" -c 'while :; do sleep 0.1; done'\n`);
  const other = spawn(bin + '/nachbar', ['-c', 'while :; do sleep 0.1; done'], { stdio: 'ignore' });
  t.after(() => other.kill('SIGKILL'));
  lib.get('eins').command = bin + '/start.sh'; lib.settings.autoUpdate = true;
  hub.repo('ich/eins'); hub.release('ich/eins', 'v9', { 'Eins-linux.zip': unity('9') });
  await lib.refresh({ force: true });
  const v = () => lib.view(lib.get('eins'));
  assert.deepEqual([v().status, v().dir, v().canGet, v().running, lib.jobs.length], ['ready', null, false, false, 0]);
  assert.equal(lib.view(lib.get('weg')).status, 'unavailable');
  await assert.rejects(lib.enqueue('eins', 'uninstall'));
  await lib.start('eins');
  await lib.watch(); assert.equal(v().running, true);
  await new Promise((ok) => setTimeout(ok, 200));
  await lib.kill('eins');
  assert.deepEqual([v().running, v().error, other.exitCode, other.signalCode], [false, null, null, null]);
  assert.equal((await fsp.readdir(bin)).length, 3);
});

test('ein lokaler Build bleibt spielbar und unverändert, wenn ein Release erscheint', async (t) => {
  const { hub, lib, root } = await setup(t, { accounts: [], games: [{ id: 'spiel', title: 'Spiel', repo: 'ich/spiel' }] });
  const dev = path.join(root, 'dev'); await fsp.mkdir(dev); await fsp.writeFile(dev + '/Spiel.sh', '#!/bin/sh\n'); await fsp.writeFile(dev + '/version.txt', '0.8');
  lib.get('spiel').local = dev; lib.settings.autoUpdate = true;
  hub.repo('ich/spiel');
  await lib.refresh({ force: true });
  assert.equal(lib.view(lib.get('spiel')).status, 'ready');
  hub.release('ich/spiel', 'v1', { 'Spiel-Linux.zip': unity('1') });
  await lib.refresh({ force: true });
  const v = lib.view(lib.get('spiel'));
  assert.deepEqual([v.status, v.local, v.version, lib.jobs.length], ['update', true, '0.8', 0]);
  await lib.enqueue('spiel', 'install');
  assert.deepEqual([lib.view(lib.get('spiel')).status, lib.get('spiel').state.version], ['ready', 'v1']);
  assert.deepEqual((await fsp.readdir(dev)).sort(), ['Spiel.sh', 'version.txt']);
});

test('installiert, startet, aktualisiert und behält eigene Dateien; auch ein "kleineres" Tag ist ein Update', async (t) => {
  const { hub, lib, root, make } = await setup(t);
  hub.repo('ich/spiel'); hub.release('ich/spiel', '1.2', { 'Spiel-Linux.zip': unity('1.2', { 'Spiel/alt.txt': 'weg' }), 'Spiel-Windows.zip': unity('w') });
  await lib.refresh({ force: true });
  await lib.enqueue('spiel', 'install');
  const game = path.join(root, 'lib/spiel/game');
  assert.equal(await read(game + '/daten.txt'), '1.2');
  assert.ok(fs.statSync(game + '/Spiel.x86_64').mode & 0o100);
  await fsp.mkdir(game + '/Saved'); await fsp.writeFile(game + '/Saved/stand.sav', 'mein stand');
  hub.release('ich/spiel', '1.0-beta-3', { 'Spiel-Linux.zip': unity('beta') });
  await lib.refresh({ force: true });
  assert.equal(lib.view(lib.get('spiel')).status, 'update');
  await lib.enqueue('spiel', 'update');
  assert.equal(await read(game + '/daten.txt'), 'beta');
  assert.equal(await read(game + '/Saved/stand.sav'), 'mein stand');
  assert.ok(!fs.existsSync(game + '/alt.txt'));
  await lib.start('spiel');
  await new Promise((ok) => { const see = () => lib.children.size ? setTimeout(see, 20) : ok(); see(); });
  assert.match(await read(path.join(root, 'cfg/logs/spiel.log')), /Version beta/);
  // Ein hängendes Spiel lässt sich beenden, ohne dass das als Absturz gilt
  await fsp.copyFile('/bin/sh', game + '/Spiel.x86_64'); await fsp.chmod(game + '/Spiel.x86_64', 0o755);
  await fsp.writeFile(game + '/los.sh', '#!/bin/sh\nexec "$(dirname "$0")/Spiel.x86_64" -c "while :; do sleep 1; done"\n');
  const info = path.join(root, 'lib/spiel/state.json');
  await fsp.writeFile(info, (await read(info)).replace('"Spiel.x86_64",\n "disk"', '"los.sh",\n "disk"'));
  assert.match(await read(info), /"exec": "los.sh"/);
  await lib.inspect(lib.get('spiel'));
  await lib.start('spiel'); await new Promise((ok) => setTimeout(ok, 200));
  await assert.rejects(lib.start('spiel'), /läuft schon/);
  await lib.kill('spiel');
  assert.equal(await lib.running(lib.get('spiel')), false); assert.equal(lib.get('spiel').error, null);
  // Neustart ohne Netz: das installierte Spiel bleibt spielbar
  hub.down = true;
  const again = await make();
  await again.refresh({ force: true });
  assert.equal(again.view(again.get('spiel')).status, 'ready');
  assert.equal(again.snapshot().offline, true);
  // Deinstallieren lässt den Spielstand liegen
  await again.enqueue('spiel', 'uninstall');
  assert.equal(await read(game + '/Saved/stand.sav'), 'mein stand');
  assert.ok(!fs.existsSync(game + '/Spiel.x86_64'));
  assert.equal(again.get('spiel').state, null);
  // Neu installieren behält ihn auch
  hub.down = false;
  await again.refresh({ force: true });
  await again.enqueue('spiel', 'install');
  assert.equal(await read(game + '/Saved/stand.sav'), 'mein stand');
});

test('setzt abgerissene Downloads fort und verwirft beschädigte, ohne die alte Version anzufassen', async (t) => {
  const { hub, lib, root } = await setup(t);
  const noise = crypto.randomBytes(400000).toString('hex');
  hub.repo('ich/spiel'); hub.release('ich/spiel', 'v1', { 'Spiel-Linux.zip': unity('1', { 'Spiel/gross.bin': noise }) });
  await lib.refresh({ force: true });
  const size = lib.view(lib.get('spiel')).size;
  hub.stat.sent = 0; hub.cut = 1;
  await lib.enqueue('spiel', 'install');
  assert.ok(hub.stat.sent <= size * 1.05, `fortgesetzt statt neu geladen (${hub.stat.sent} von ${size})`);
  hub.release('ich/spiel', 'v2', { 'Spiel-Linux.zip': unity('2') });
  await lib.refresh({ force: true });
  hub.spoil = /Spiel/;
  await assert.rejects(lib.enqueue('spiel', 'update'), /beschädigt/);
  assert.equal(await read(path.join(root, 'lib/spiel/game/daten.txt')), '1');
  assert.match(lib.view(lib.get('spiel')).error, /beschädigt/);
  hub.spoil = null;
  await lib.enqueue('spiel', 'update');
  assert.equal(await read(path.join(root, 'lib/spiel/game/daten.txt')), '2');
});

test('Pause hält den Download an, der nächste Versuch macht dort weiter', async (t) => {
  const { hub, lib } = await setup(t);
  hub.repo('ich/spiel'); hub.release('ich/spiel', 'v1', { 'Spiel-Linux.zip': unity('1', { 'Spiel/gross.bin': crypto.randomBytes(1e6).toString('hex') }) });
  await lib.refresh({ force: true });
  const size = lib.view(lib.get('spiel')).size;
  hub.slow = 25; hub.stat.sent = 0;
  const p = lib.enqueue('spiel', 'install');
  await new Promise((ok) => { const see = (x) => { if (x.phase === 'download' && x.done > size / 3) { lib.off('progress', see); lib.pause('spiel'); ok(); } }; lib.on('progress', see); });
  await assert.rejects(p, /Angehalten/);
  const v = lib.view(lib.get('spiel'));
  assert.equal(v.paused, true); assert.equal(v.error, null);
  hub.slow = 0; let first = null;
  lib.on('progress', (x) => { if (x.phase === 'download') first ??= x.done; });
  await lib.enqueue('spiel', 'install');
  assert.ok(first > size / 4, 'beginnt nicht bei null');
  assert.equal(lib.view(lib.get('spiel')).status, 'ready');
});

test('verweigert Archive, die aus dem Spielordner ausbrechen, und Updates bei laufendem Spiel', async (t) => {
  const { hub, lib, root } = await setup(t);
  hub.repo('ich/boese', { topics: ['game'] }); hub.release('ich/boese', 'v1', { 'Boese-Linux.zip': zip({ 'a.x86_64': 'x', '../../ausbruch.txt': 'x' }) });
  hub.repo('ich/spiel'); hub.release('ich/spiel', 'v1', { 'Spiel-Linux.zip': unity('1') });
  await lib.refresh({ force: true });
  await assert.rejects(lib.enqueue('boese', 'install'));
  assert.ok(!fs.existsSync(path.join(root, 'ausbruch.txt')) && !fs.existsSync(path.join(root, 'lib/ausbruch.txt')));
  await lib.enqueue('spiel', 'install');
  lib.children.set('spiel', null);
  await assert.rejects(lib.enqueue('spiel', 'repair'), /läuft gerade/);
});

/** Blockformat wie bei ASHLINE. */
function blockRelease(hub, tag, files, old) {
  const known = new Map(old?.known), packs = [...(old?.packs ?? [])], out = [], pack = [];
  let at = 0; const mine = packs.push([tag, `pack-${tag}.bin`]) - 1;
  for (const [p, data] of Object.entries(files)) {
    const f = { path: p, size: data.length, mode: p.endsWith('.sh') ? 0o755 : 0o644, blocks: [] };
    for (let i = 0; i < data.length; i += 1000) {
      const b = data.subarray(i, i + 1000), h = sha(b).slice(0, 40);
      if (!known.has(h)) { known.set(h, [mine, at]); pack.push(b); at += b.length; }
      f.blocks.push([h, b.length, ...known.get(h)]);
    }
    out.push(f);
  }
  hub.release('ich/block', tag, { 'manifest.json': Buffer.from(JSON.stringify({ version: tag, name: tag, packs, files: out })), [`pack-${tag}.bin`]: Buffer.concat(pack) });
  return { known, packs, size: at };
}

test('Block-Updates laden nur geänderte Teile, reparieren Schäden und machen halbe Updates rückgängig', async (t) => {
  const { hub, lib, root, make } = await setup(t, { accounts: [], games: [{ id: 'block', title: 'Block', repo: 'ich/block', format: 'ashline', exec: { linux: 'start.sh' } }] });
  hub.repo('ich/block');
  const big = crypto.randomBytes(300000), start = Buffer.from('#!/bin/sh\n');
  const a = blockRelease(hub, '1.0', { 'start.sh': start, 'daten.bin': big, 'weg.txt': Buffer.from('x') });
  await lib.refresh({ force: true });
  await lib.enqueue('block', 'install');
  const dir = path.join(root, 'lib/block/game');
  assert.ok(big.equals(await fsp.readFile(dir + '/daten.bin')));
  await fsp.writeFile(dir + '/eigenes.cfg', 'bleibt');

  // Einfügen am Anfang um genau einen Block: fast alles liegt schon da, nur woanders
  const next = Buffer.concat([crypto.randomBytes(1000), big]);
  const b = blockRelease(hub, '0.9', { 'start.sh': start, 'daten.bin': next, 'neu/x.txt': Buffer.from('neu') }, a);
  await lib.refresh({ force: true });
  assert.equal(lib.view(lib.get('block')).size, b.size);
  hub.stat.sent = 0; hub.cut = 1;
  await lib.enqueue('block', 'update');
  assert.ok(hub.stat.sent < 3000, `nur ${hub.stat.sent} Bytes geladen`);
  assert.ok(next.equals(await fsp.readFile(dir + '/daten.bin')));
  assert.ok(!fs.existsSync(dir + '/weg.txt') && !fs.existsSync(dir + '/.launcher-update'));
  assert.equal(await read(dir + '/eigenes.cfg'), 'bleibt');

  const h = await fsp.open(dir + '/daten.bin', 'r+'); await h.write(Buffer.from('kaputt'), 0, 6, 150500); await h.close();
  hub.stat.sent = 0;
  await lib.enqueue('block', 'repair');
  assert.ok(next.equals(await fsp.readFile(dir + '/daten.bin')));
  assert.ok(hub.stat.sent <= 1000);

  // Stromausfall mitten im Tausch
  const work = dir + '/.launcher-update';
  await fsp.mkdir(work + '/old', { recursive: true });
  await fsp.rename(dir + '/start.sh', work + '/old/start.sh'); await fsp.writeFile(dir + '/start.sh', 'halb'); await fsp.writeFile(dir + '/fremd.txt', 'halb');
  await fsp.writeFile(work + '/journal.json', JSON.stringify([{ path: 'start.sh', had: true }, { path: 'fremd.txt', had: false }]));
  const again = await make();
  assert.equal(await read(dir + '/start.sh'), '#!/bin/sh\n');
  assert.ok(!fs.existsSync(dir + '/fremd.txt'));
  assert.equal(again.get('block').state.version, '0.9');

  // Ein beschädigter Block kommt nie ins Spiel
  blockRelease(hub, '2.0', { 'start.sh': start, 'daten.bin': crypto.randomBytes(5000) }, b);
  await again.refresh({ force: true });
  hub.spoil = /pack-2/;
  const p = again.enqueue('block', 'update');
  setTimeout(() => again.pause('block'), 1500);
  await assert.rejects(p);
  assert.ok(next.equals(await fsp.readFile(dir + '/daten.bin')));
});

test('geteiltes TAR, Auswahl der richtigen Datei und Manifest-Prüfung', async (t) => {
  const names = (l) => l && l.map((a) => a.name);
  const A = (...n) => n.map((name, i) => ({ name, size: 10 + i, state: 'uploaded' }));
  assert.equal(archive.pick(A('X-Linux-manifest.json', 'X-Linux-patch-v2.0.1.zip', 'XLauncher'), 'linux'), null);
  assert.deepEqual(names(archive.pick(A('G-Windows.zip', 'G-Linux.zip', 'G-mac.zip'), 'win32')), ['G-Windows.zip']);
  assert.deepEqual(names(archive.pick(A('G-1-Linux-x86_64.tar.002', 'G-1-Linux-x86_64.tar.001'), 'linux')), ['G-1-Linux-x86_64.tar.001', 'G-1-Linux-x86_64.tar.002']);
  assert.equal(archive.pick(A('Darwin.zip', 'src.tar.gz'), 'win32'), null);

  const { hub, lib, root } = await setup(t);
  const src = path.join(root, 'src'); await fsp.mkdir(src + '/Engine', { recursive: true });
  await fsp.writeFile(src + '/Pflicht.sh', '#!/bin/sh\n'); await fsp.writeFile(src + '/Engine/a.bin', crypto.randomBytes(50000));
  await require('tar').c({ file: root + '/x.tar', cwd: src }, ['.']);
  const all = await fsp.readFile(root + '/x.tar');
  hub.repo('ich/pflicht', { topics: ['game'] }); hub.release('ich/pflicht', 'v0.8', { 'Pflicht-0.8-Linux-x86_64.tar.001': all.subarray(0, 30000), 'Pflicht-0.8-Linux-x86_64.tar.002': all.subarray(30000) });
  await lib.refresh({ force: true });
  await lib.enqueue('pflicht', 'install');
  assert.equal(lib.get('pflicht').state.exec, 'Pflicht.sh');
  assert.equal(fs.statSync(path.join(root, 'lib/pflicht/game/Engine/a.bin')).size, 50000);

  assert.throws(() => formats.parse('ashline', JSON.stringify({ version: '1', packs: [['1', 'p']], files: [{ path: '../x', size: 0, blocks: [] }] })), /Ungültiger Pfad/);
  assert.throws(() => formats.parse('greyline', Buffer.concat([Buffer.alloc(64), zlib.gzipSync('{}')])), /Signatur/);
});
});
