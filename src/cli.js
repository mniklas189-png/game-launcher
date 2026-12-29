#!/usr/bin/env node
'use strict';
/** Kommandozeile: node src/cli.js list | install|update|repair|uninstall|play <id> | add <repo>   [--config ordner] [--library ordner] */
const path = require('node:path');
const os = require('node:os');
const { Library } = require('./core/library');

(async () => {
  const a = process.argv.slice(2);
  const opt = (n) => { const i = a.indexOf(n); return i < 0 ? null : a.splice(i, 2)[1]; };
  const config = opt('--config') ?? path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'game-launcher'), library = opt('--library');
  const lib = new Library({ config });
  await lib.init();
  if (library) lib.settings.library = path.resolve(library);
  for (const g of lib.games.values()) await lib.inspect(g);
  const [cmd = 'list', id] = a;
  if (cmd === 'add') console.log('Hinzugefügt:', await lib.add(id));
  await lib.refresh({ force: cmd === 'list' });
  if (cmd === 'list' || cmd === 'add') {
    for (const g of lib.snapshot().games) console.log(`${g.id.padEnd(22)} ${g.status.padEnd(12)} ${String(g.version ?? '-').padEnd(24)} → ${String(g.latest ?? '-').padEnd(24)} ${g.size ? (g.size / 1e6).toFixed(0) + ' MB' : ''} ${g.adopted ? '[übernommen]' : ''}${g.found ? '[gefunden]' : ''}${g.error ? ' ! ' + g.error : ''}`);
    if (lib.others.length) console.log('Andere Repos mit Downloads:', lib.others.map((o) => o.repo).join(', '));
    if (lib.discoverError) console.log('Suche:', lib.discoverError);
  } else if (['install', 'update', 'repair', 'uninstall'].includes(cmd)) {
    let last = '';
    lib.on('progress', (p) => { const t = `${p.phase} ${p.total ? Math.floor(p.done / p.total * 20) * 5 : 0}%`; if (t !== last) { last = t; console.log(t, p.phase === 'download' ? `${(p.speed / 1e6).toFixed(1)} MB/s` : ''); } });
    process.on('SIGINT', () => lib.pause(id));
    await lib.enqueue(id, cmd);
    console.log('Fertig:', id, lib.view(lib.get(id)).version ?? '(entfernt)');
  } else if (cmd === 'play') { const r = await lib.start(id); console.log(r.open ? `Im Browser öffnen: ${r.open}` : 'Gestartet'); if (!r.open) process.exit(0); }
  else throw new Error(`Unbekannter Befehl: ${cmd}`);
})().catch((e) => { console.error(e.name === 'Error' || !e.stack ? e.message : e.stack); process.exit(1); });
