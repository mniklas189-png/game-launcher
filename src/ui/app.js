'use strict';
const $ = (id) => document.getElementById(id);
const run = (name, ...a) => launcher.do(name, ...a).catch((e) => toast(e.message));
let S = null, current = localStorage.getItem('spiel'), shown = '', menuOpen = false;

/** Element bauen: h('button', { class, onclick }, kinder...) */
function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) e[k] = v; else e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...kids.flat().filter((x) => x !== null && x !== undefined && x !== false));
  return e;
}

const num = (n, d = 0) => n.toLocaleString('de-DE', { maximumFractionDigits: d, minimumFractionDigits: d });
const bytes = (n) => n >= 1e9 ? `${num(n / 1e9, 1)} GB` : n >= 1e6 ? `${num(n / 1e6)} MB` : `${num(Math.max(1, n / 1e3))} KB`;
const day = (t) => new Date(t).toLocaleDateString('de-DE', { day: 'numeric', month: 'long', year: 'numeric' });
const time = (s) => s < 60 ? 'unter einer Minute' : s < 3600 ? `${Math.round(s / 60)} Min.` : `${num(s / 3600, 1)} Std.`;
const left = (s) => s > 5400 ? `noch ${num(s / 3600, 1)} Std.` : s > 60 ? `noch ${Math.ceil(s / 60)} Min.` : `noch ${Math.ceil(s)} s`;
const hue = (s) => [...s].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 360, 7);
const picture = (g) => g.cover ? 'file://' + g.cover.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/').replace(/^(\w)%3A/, '/$1:') : g.art ? '../../assets/games/' + g.art : null;
const tint = (e, g, deep) => { e.style.background = deep ? `linear-gradient(160deg, hsl(${hue(g.id)} 42% 30%), hsl(${hue(g.id) + 40} 38% 13%))` : `hsl(${hue(g.id)} 40% 36%)`; return e; };

let toastTimer;
function toast(text) { $('toast').textContent = text; $('toast').classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').classList.remove('show'), 6000); }

function ask(title, text, yes) {
  $('ask-title').textContent = title; $('ask-text').textContent = text; $('ask-yes').textContent = yes;
  $('ask').showModal();
  return new Promise((ok) => {
    $('ask-yes').onclick = () => { ok(true); $('ask').close(); };
    $('ask-no').onclick = () => $('ask').close();
    $('ask').onclose = () => ok(false);
  });
}

const PHASE = { wait: 'Wartet', prepare: 'Vorhandene Daten werden geprüft', download: 'Wird geladen', verify: 'Wird geprüft', extract: 'Wird entpackt', finish: 'Wird abgeschlossen' };
const percent = (j) => j.total ? Math.min(100, Math.floor(j.done / j.total * 100)) : 0;

function status(g) {
  if (g.job) return [g.job.kind === 'uninstall' ? 'Wird entfernt' : !g.job.total ? PHASE[g.job.phase] : `${{ download: 'Lädt', extract: 'Entpackt' }[g.job.phase] ?? 'Prüft'} ${percent(g.job)} %`, 'new'];
  if (g.running) return ['Läuft', 'on'];
  if (g.paused) return ['Angehalten', 'new'];
  if (g.error) return ['Problem', 'bad'];
  return { update: [g.local ? 'Release verfügbar' : 'Update verfügbar', 'new'], ready: [g.local ? 'Lokaler Build' : 'Spielbereit', ''], web: ['Browser-Spiel', ''], missing: ['Nicht installiert', ''], coming: ['Noch kein Release', ''],
    unavailable: [g.windowsOnly ? 'Nur für Windows' : g.linuxOnly ? 'Nur für Linux' : 'Kein Download', ''], loading: ['Wird geprüft', ''], error: ['Problem', 'bad'] }[g.status];
}

function drawList() {
  const rank = (g) => g.running || g.job ? 0 : ['update', 'ready', 'web'].includes(g.status) ? 1 : g.status === 'missing' ? 2 : 3;
  const games = S.games.filter((g) => !g.hidden).sort((a, b) => rank(a) - rank(b) || (b.lastPlayed ?? 0) - (a.lastPlayed ?? 0));
  if (!games.some((g) => g.id === current)) current = games[0]?.id ?? null;
  const focused = document.activeElement?.dataset?.id;
  $('list').replaceChildren(...games.map((g) => {
    const [text, kind] = status(g), src = picture(g);
    return h('button', { class: `game${['missing', 'coming', 'unavailable'].includes(g.status) && !g.job ? ' off' : ''}`, 'data-id': g.id, 'aria-current': String(g.id === current), onclick: () => { current = g.id; localStorage.setItem('spiel', g.id); menuOpen = false; draw(); $('main').scrollTop = 0; } },
      src ? h('img', { class: 'thumb', src, alt: '' }) : tint(h('span', { class: 'thumb', 'aria-hidden': 'true' }, g.title[0]), g),
      h('span', {}, h('b', {}, g.title), h('small', { class: kind }, text)));
  }));
  if (focused) $('list').querySelector(`[data-id="${focused}"]`)?.focus();
  const n = games.filter((g) => g.status === 'update' && !g.foreign && !g.local && !g.running && !g.job).length;
  $('update-all').hidden = n < 2; $('update-all').textContent = `Alle ${n} Updates laden`;
  $('restart').hidden = !S.launcherUpdate; $('restart').textContent = `Launcher ${S.launcherUpdate} einrichten`;
  $('refresh').disabled = S.refreshing;
  $('refresh').textContent = S.refreshing ? 'Sucht nach Updates …' : S.offline ? 'Offline. Erneut versuchen' : 'Nach Updates suchen';
}

/** Release-Notizen: ein kleiner Teil von Markdown, als Elemente statt als HTML. */
function notes(text) {
  const out = []; let list = null, para = [];
  const inline = (s) => {
    const kids = []; let at = 0;
    for (const m of s.matchAll(/\*\*(.+?)\*\*|`([^`]+)`|!?\[([^\]]*)\]\((https:\/\/[^)\s]+)\)|(https:\/\/[^\s<>)]+)|(?<![*\w])\*([^*\s][^*]*)\*(?!\w)/g)) {
      kids.push(s.slice(at, m.index)); at = m.index + m[0].length;
      if (m[1]) kids.push(h('strong', {}, m[1])); else if (m[2]) kids.push(h('code', {}, m[2])); else if (m[6]) kids.push(h('em', {}, m[6]));
      else { const url = m[4] ?? m[5]; kids.push(h('a', { href: url, onclick: (e) => { e.preventDefault(); run('link', url); } }, m[3] || url)); }
    }
    kids.push(s.slice(at)); return kids;
  };
  const flush = () => { if (para.length) out.push(h('p', {}, inline(para.join(' ')))); para = []; };
  for (const raw of text.replace(/<!--[\s\S]*?-->/g, '').replace(/<\/?[a-z][^>]*>/gi, '').split(/\r?\n/)) {
    const s = raw.trim(); let m;
    if (!s || /^([-*_])\1{2,}$|^\|?[-:| ]+\|$/.test(s)) { flush(); list = null; }
    else if ((m = s.match(/^#{1,6}\s+(.+)/))) { flush(); list = null; out.push(h('h3', {}, inline(m[1]))); }
    else if ((m = s.match(/^(?:[-*+]|\d+\.)\s+(.+)/))) { flush(); if (!list) out.push(list = h('ul')); list.append(h('li', {}, inline(m[1]))); }
    else if (list && /^\s{2,}/.test(raw)) list.lastChild.append(' ', ...inline(s));
    else { list = null; para.push(s); }
  }
  flush();
  return out;
}

const button = (cls, text, onclick, off) => h('button', { class: cls, onclick, disabled: off }, text);

function progress(g) {
  const j = g.job, line = [j.kind === 'uninstall' ? 'Wird entfernt' : PHASE[j.phase], ''];
  if (j.total) line[1] = j.phase === 'download' ? `${bytes(j.done)} von ${bytes(j.total)}${j.speed > 1e4 ? `, ${num(j.speed / 1e6, 1)} MB/s, ${left((j.total - j.done) / j.speed)}` : ''}` : `${percent(j)} %`;
  return h('div', { class: 'job' }, h('div', {}, h('span', {}, line[0]), h('span', {}, line[1])),
    h('div', { class: `bar${j.total ? '' : ' busy'}`, role: 'progressbar', 'aria-label': PHASE[j.phase], 'aria-valuenow': j.total ? percent(j) : null }, h('i')));
}

function act(g) {
  if (g.job) {
    const box = [progress(g)];
    if (g.job.phase !== 'finish' && g.job.kind !== 'uninstall') box.push(button('quiet', 'Anhalten', () => run('pause', g.id)));
    return box;
  }
  const play = (cls) => button(cls, g.running ? 'Läuft' : 'Spielen', () => run('play', g.id), g.running);
  switch (g.status) {
    case 'web': return [button('primary', 'Spielen', () => run('play', g.id)), h('span', { class: 'hint' }, 'Öffnet sich im Browser und ist immer aktuell.')];
    case 'ready': return [play('primary')];
    case 'update':
      if (g.foreign) return [play('primary'), button('quiet', 'Launcher für das Update öffnen', () => run('openOwn', g.id), g.running)];
      if (g.local) return [play('primary'), button('quiet', g.paused ? 'Fortsetzen' : 'Release installieren', () => run('install', g.id), g.running), h('span', { class: 'hint' }, `${g.latest}, ${bytes(g.size)}. Dein lokaler Build bleibt unverändert.`)];
      return [button('primary new', g.paused ? 'Fortsetzen' : 'Aktualisieren', () => run('update', g.id), g.running), play('quiet'), h('span', { class: 'hint' }, `${g.latest}, ${bytes(g.size)}`)];
    case 'missing':
      if (g.foreign) return [button('primary', 'Launcher öffnen', () => run('openOwn', g.id)), h('span', { class: 'hint' }, 'Dieses Spiel installiert sein eigener Launcher.')];
      return [button('primary', g.paused ? 'Fortsetzen' : 'Installieren', () => run('install', g.id)), h('span', { class: 'hint' }, `${bytes(g.size)} Download${g.viaWine ? '. Windows-Version über Wine, das ist experimentell.' : ''}`)];
    case 'coming': return [button('primary', 'Noch nicht erschienen', null, true), h('span', { class: 'hint' }, 'Sobald es auf GitHub ein Release gibt, kannst du es hier installieren.')];
    case 'unavailable': return [button('primary', g.windowsOnly ? 'Nur für Windows' : g.linuxOnly ? 'Nur für Linux' : 'Kein Download', null, true), h('span', { class: 'hint' }, g.windowsOnly || g.linuxOnly ? 'Auf diesem Computer lässt sich das Spiel nicht installieren.' : 'Das neueste Release enthält keinen Build für dieses System.')];
    case 'error': return [button('primary', 'Erneut versuchen', () => run('refresh'))];
    default: return [button('primary', 'Wird geprüft', null, true)];
  }
}

function menu(g) {
  const item = (text, f, cls) => h('button', { class: cls, role: 'menuitem', onclick: () => { menuOpen = false; draw(); f(); } }, text);
  const own = g.version && !g.local && !g.foreign, idle = !g.job && !g.running;
  const items = [
    g.running && item('Beenden erzwingen', async () => { if (await ask(`${g.title} sofort beenden?`, 'Nicht gespeicherter Fortschritt geht verloren. Beende das Spiel besser im Spiel selbst, wenn es noch reagiert.', 'Beenden')) run('kill', g.id); }, 'bad'),
    g.dir && item('Spielordner öffnen', () => run('folder', g.id)),
    own && idle && g.canGet && item(g.status === 'update' ? 'Aktualisieren und Dateien prüfen' : 'Dateien prüfen und reparieren', () => run('repair', g.id)),
    g.version && item('Protokoll des letzten Starts', () => run('log', g.id)),
    g.foreign && item('Eigenen Launcher öffnen', () => run('openOwn', g.id)),
    g.repo && item('Seite auf GitHub', () => run('page', g.id)),
    own && idle && item('Deinstallieren', async () => { if (await ask(`${g.title} deinstallieren?`, 'Die Spieldateien werden gelöscht. Spielstände und eigene Dateien bleiben erhalten.', 'Deinstallieren')) run('uninstall', g.id); }, 'bad'),
    g.added && !g.version ? item('Aus der Liste entfernen', () => run('drop', g.id)) : item('Ausblenden', () => run('hide', g.id, true)),
  ];
  return h('div', { class: 'more' }, h('button', { class: 'quiet', id: 'more', 'aria-haspopup': 'menu', 'aria-expanded': String(menuOpen), onclick: () => { menuOpen = !menuOpen; draw(); if (menuOpen) document.querySelector('.menu button').focus(); else $('more').focus(); } }, 'Mehr'),
    menuOpen && h('div', { class: 'menu', role: 'menu' }, items));
}

function drawMain() {
  const g = S.games.find((x) => x.id === current), main = $('main');
  if (!g) { shown = ''; return main.replaceChildren(h('div', { class: 'page' }, h('h1', {}, 'Keine Spiele'), h('p', { class: 'about' }, S.refreshing ? 'Deine Spiele werden gesucht.' : 'In den Einstellungen kannst du Spiele hinzufügen oder wieder einblenden.'))); }
  // Titelbild und Texte nur neu bauen, wenn sie sich ändern: sonst flackert das Bild und die Textauswahl geht verloren
  const key = JSON.stringify([g.id, g.title, g.about, g.cover, g.releaseName, g.notes, g.version, g.latest, g.seconds, g.lastPlayed, g.tags]);
  if (key !== shown) {
    shown = key;
    const src = picture(g), fact = (k, v) => v && h('div', {}, h('dt', {}, k), h('dd', {}, v));
    main.replaceChildren(
      src ? h('div', { class: 'art' }, h('img', { src, alt: '' })) : tint(h('div', { class: 'art' }), g, true),
      h('div', { class: 'page' }, h('h1', {}, g.title), h('p', { class: 'about' }, g.about), h('div', { class: 'act' }), h('p', { class: 'warn', role: 'alert' }),
        h('div', { class: 'info' },
          h('section', {}, g.releaseName && [h('h2', {}, g.releaseName), h('time', {}, `${day(g.publishedAt)}${g.prerelease ? ', Vorabversion' : ''}`), h('div', { class: 'notes' }, notes(g.notes || 'Zu dieser Version gibt es keine Notizen.'))]),
          h('dl', {}, fact('Art', g.tags.join(', ')), fact('Installiert', g.version), fact('Neueste Version', g.latest && g.latest !== g.version && g.latest),
            fact('Gespielt', g.lastPlayed && `${time(g.seconds)}, zuletzt am ${day(g.lastPlayed)}`), fact('Von', g.repo?.split('/')[0])))));
  }
  const had = main.querySelector('.act').contains(document.activeElement) && !menuOpen;
  main.querySelector('.act').replaceChildren(...act(g), menu(g));
  if (had) main.querySelector('.act button:not(:disabled)')?.focus();
  paint(g);
  const warn = main.querySelector('.warn'); warn.hidden = !g.error; if (warn.textContent !== (g.error ?? '')) warn.textContent = g.error ?? '';
}
const paint = (g) => { const i = $('main').querySelector('.bar i'); if (i && g.job?.total) i.style.transform = `scaleX(${g.job.done / g.job.total})`; };

function drawSettings() {
  $('auto').checked = S.settings.autoUpdate; $('login').checked = S.settings.useLogin; $('library').textContent = S.settings.library; $('ver').textContent = `Version ${S.launcherVersion}`;
  $('others').replaceChildren(...S.others.map((o) => h('li', {}, h('span', {}, o.repo), button('quiet', 'Hinzufügen', () => add(o.repo)))));
  const gone = S.games.filter((g) => g.hidden); $('hidden-box').hidden = !gone.length;
  $('hidden').replaceChildren(...gone.map((g) => h('li', {}, h('span', {}, g.title), button('quiet', 'Einblenden', () => run('hide', g.id, false)))));
}

function draw() { if (!S) return; drawList(); drawMain(); drawSettings(); }

async function add(repo) {
  $('add-error').textContent = '';
  try { current = await launcher.do('add', repo); $('repo').value = ''; $('settings').close(); draw(); } catch (e) { $('add-error').textContent = e.message; }
}

$('refresh').onclick = () => run('refresh');
$('update-all').onclick = () => run('updateAll');
$('restart').onclick = () => run('restart');
$('open-settings').onclick = () => { $('add-error').textContent = ''; $('settings').showModal(); };
$('close').onclick = () => $('settings').close();
$('auto').onchange = (e) => run('setting', 'autoUpdate', e.target.checked);
$('login').onchange = async (e) => { await run('setting', 'useLogin', e.target.checked); run('refresh'); };
$('pick').onclick = () => run('library');
$('add').onsubmit = (e) => { e.preventDefault(); add($('repo').value); };
document.addEventListener('click', (e) => { if (menuOpen && !e.target.closest('.more')) { menuOpen = false; draw(); } });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && menuOpen) { menuOpen = false; draw(); $('more').focus(); }
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const here = document.activeElement, group = here.closest('#list, .menu');
  if (!group) return;
  e.preventDefault();
  (e.key === 'ArrowDown' ? here.nextElementSibling : here.previousElementSibling)?.focus();
});

launcher.onState((s) => { S = s; draw(); });
launcher.onProgress((p) => {
  const g = S?.games.find((x) => x.id === p.id); if (!g?.job) return;
  const same = g.job.phase === p.phase && !!g.job.total === !!p.total;
  Object.assign(g.job, p);
  const small = $('list').querySelector(`[data-id="${g.id}"] small`); if (small) small.textContent = status(g)[0];
  if (g.id !== current) return;
  if (!same) return drawMain();
  const job = $('main').querySelector('.job'); if (!job) return;
  job.firstChild.replaceWith(progress(g).firstChild); paint(g);
});
launcher.do('state').then((s) => { S = s; draw(); });
