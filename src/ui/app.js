'use strict';
const $ = (id) => document.getElementById(id);
const run = (name, ...a) => launcher.do(name, ...a).catch((e) => toast(e.message));
let S = null, current = localStorage.getItem('spiel'), shown = '', painted = '', menuOpen = false;
const last = {}; // zuletzt gewählter Eintrag je Bereich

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
const color = (g) => g.color ?? `hsl(${hue(g.id)} 62% 74%)`;
const file = (p) => 'file://' + p.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/').replace(/^(\w)%3A/, '/$1:');
const own = (p, dir) => /[\\/]/.test(p) ? file(p) : `../../assets/${dir}/${p}`;
const picture = (g) => g.cover ? file(g.cover) : g.art ? own(g.art, 'games') : null;

/** Bild eines Eintrags: Spielbild, sonst Symbol, sonst Anfangsbuchstabe. */
function image(g) {
  const src = picture(g);
  if (!src) return g.icon ? h('img', { class: 'icon', src: own(g.icon, 'icons'), alt: '' }) : h('b', {}, g.title[0]);
  const e = h('img', { class: 'full', src, alt: '' });
  if (g.focus) e.style.objectPosition = g.focus;
  return e;
}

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
  return { update: [g.local ? 'Release verfügbar' : 'Update verfügbar', 'new'], ready: [g.command ? 'Auf diesem PC' : g.local ? 'Lokaler Build' : g.kind === 'app' ? 'Installiert' : 'Spielbereit', ''], web: ['Im Browser', ''], missing: ['Nicht installiert', ''], coming: ['Noch kein Release', ''], setup: ['Auf GitHub', ''],
    unavailable: [g.command ? 'Nicht gefunden' : g.windowsOnly ? 'Nur für Windows' : g.linuxOnly ? 'Nur für Linux' : 'Kein Download', ''], loading: ['Wird geprüft', ''], error: ['Problem', 'bad'] }[g.status];
}

const kindOf = (id) => S.games.find((g) => g.id === id)?.kind ?? 'game';
const shelf = (kind) => {
  const rank = (g) => ['update', 'ready', 'web'].includes(g.status) ? 1 : ['missing', 'setup'].includes(g.status) ? 2 : 3;
  return S.games.filter((g) => !g.hidden && g.kind === kind).sort((a, b) => rank(a) - rank(b) || (b.lastPlayed ?? 0) - (a.lastPlayed ?? 0));
};
function choose(id) { current = id; last[kindOf(id)] = id; localStorage.setItem('spiel', id); menuOpen = false; $('main').scrollTop = 0; draw(); }

function drawList() {
  const kind = kindOf(current); let games = shelf(kind);
  if (!games.some((g) => g.id === current)) { games = games.length ? games : shelf(kind === 'app' ? 'game' : 'app'); current = games[0]?.id ?? null; }
  const now = kindOf(current), list = $('list'), at = list.scrollLeft, focused = list.contains(document.activeElement) ? document.activeElement.dataset.id : null;
  for (const t of document.querySelectorAll('.tabs button')) { const k = t.dataset.kind; t.setAttribute('aria-selected', String(k === now)); t.textContent = k === 'app' ? 'Programme' : 'Spiele'; t.hidden = !shelf(k).length; }
  list.replaceChildren(...games.map((g) => {
    const [text, cls] = status(g);
    const thumb = h('span', { class: 'thumb' }, image(g), g.job && h('span', { class: `bar${g.job.total ? '' : ' busy'}` }, h('i')));
    thumb.style.setProperty('--t', color(g));
    if (g.job?.total) thumb.querySelector('i').style.transform = `scaleX(${g.job.done / g.job.total})`;
    return h('button', { class: 'game', 'data-id': g.id, 'aria-current': String(g.id === current), onclick: () => choose(g.id) }, thumb, h('b', {}, g.title), h('small', { class: cls }, text));
  }));
  list.scrollLeft = at;
  if (focused) list.querySelector(`[data-id="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  arrows();
  const n = S.games.filter((g) => !g.hidden && g.status === 'update' && !g.foreign && !g.local && !g.running && !g.job).length;
  $('update-all').hidden = n < 2; $('update-all').textContent = `Alle ${n} Updates laden`;
  $('restart').hidden = !S.launcherUpdate; $('restart').textContent = `Launcher ${S.launcherUpdate} einrichten`;
  const look = S.refreshing ? 'Sucht …' : S.offline ? 'Offline, neu versuchen' : 'Nach Updates suchen';
  $('refresh').disabled = S.refreshing; $('refresh').lastChild.textContent = $('refresh').title = look;
  $('open-settings').title = 'Einstellungen';
}
function arrows() {
  const l = $('list');
  document.querySelector('.prev').hidden = l.scrollLeft < 8;
  document.querySelector('.next').hidden = l.scrollLeft + l.clientWidth > l.scrollWidth - 8;
}
/** Holt die gewählte Kachel ins Bild. */
function reveal(smooth) { $('list').querySelector('[aria-current=true]')?.scrollIntoView({ behavior: smooth ? 'smooth' : 'instant', block: 'nearest', inline: 'nearest' }); }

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
  const go = g.kind === 'app' ? 'Öffnen' : 'Spielen', play = (cls) => button(cls, g.running ? 'Läuft' : go, () => run('play', g.id), g.running);
  switch (g.status) {
    case 'web': return [button('primary', go, () => run('play', g.id)), h('span', { class: 'hint' }, 'Öffnet sich im Browser und ist immer aktuell.')];
    case 'ready': return [play('primary')];
    case 'update':
      if (g.foreign) return [play('primary'), button('quiet', 'Launcher für das Update öffnen', () => run('openOwn', g.id), g.running)];
      if (g.local) return [play('primary'), button('quiet', g.paused ? 'Fortsetzen' : 'Release installieren', () => run('install', g.id), g.running), h('span', { class: 'hint' }, `${g.latest}, ${bytes(g.size)}. Dein lokaler Build bleibt unverändert.`)];
      return [button('primary new', g.paused ? 'Fortsetzen' : 'Aktualisieren', () => run('update', g.id), g.running), play('quiet'), h('span', { class: 'hint' }, `${g.latest}, ${bytes(g.size)}`)];
    case 'missing':
      if (g.foreign) return [button('primary', 'Launcher öffnen', () => run('openOwn', g.id)), h('span', { class: 'hint' }, 'Dieses Spiel installiert sein eigener Launcher.')];
      return [button('primary', g.paused ? 'Fortsetzen' : 'Installieren', () => run('install', g.id)), h('span', { class: 'hint' }, `${bytes(g.size)} Download${g.viaWine ? '. Windows-Version über Wine, das ist experimentell.' : ''}`)];
    case 'coming': return [button('primary', 'Noch nicht erschienen', null, true), h('span', { class: 'hint' }, 'Sobald es auf GitHub ein Release gibt, kannst du es hier installieren.')];
    case 'setup': return [button('primary', 'Auf GitHub laden', () => run('download', g.id)), h('span', { class: 'hint' }, 'Dieses Programm richtet sich selbst ein und aktualisiert sich selbst.')];
    case 'unavailable':
      if (g.command) return [button('primary', 'Nicht gefunden', null, true), h('span', { class: 'hint' }, 'Das Programm liegt nicht mehr am eingetragenen Ort.')];
      return [button('primary', g.windowsOnly ? 'Nur für Windows' : g.linuxOnly ? 'Nur für Linux' : 'Kein Download', null, true), h('span', { class: 'hint' }, g.windowsOnly || g.linuxOnly ? 'Auf diesem Computer lässt es sich nicht installieren.' : 'Das neueste Release enthält keinen Build für dieses System.')];
    case 'error': return [button('primary', 'Erneut versuchen', () => run('refresh'))];
    default: return [button('primary', 'Wird geprüft', null, true)];
  }
}

function menu(g) {
  const item = (text, f, cls) => h('button', { class: cls, role: 'menuitem', onclick: () => { menuOpen = false; draw(); f(); } }, text);
  const mine = g.version && !g.local && !g.foreign, idle = !g.job && !g.running;
  const items = [
    g.running && item('Beenden erzwingen', async () => { if (await ask(`${g.title} sofort beenden?`, 'Was nicht gespeichert ist, geht verloren. Beende es besser auf dem normalen Weg, solange es noch reagiert.', 'Beenden')) run('kill', g.id); }, 'bad'),
    g.dir && item('Ordner öffnen', () => run('folder', g.id)),
    mine && idle && g.canGet && item(g.status === 'update' ? 'Aktualisieren und Dateien prüfen' : 'Dateien prüfen und reparieren', () => run('repair', g.id)),
    (g.version || g.command) && item('Protokoll des letzten Starts', () => run('log', g.id)),
    g.foreign && item('Eigenen Launcher öffnen', () => run('openOwn', g.id)),
    g.repo && item('Seite auf GitHub', () => run('page', g.id)),
    mine && idle && item('Deinstallieren', async () => { if (await ask(`${g.title} deinstallieren?`, g.kind === 'app' ? 'Die Programmdateien werden gelöscht. Eigene Dateien bleiben erhalten.' : 'Die Spieldateien werden gelöscht. Spielstände und eigene Dateien bleiben erhalten.', 'Deinstallieren')) run('uninstall', g.id); }, 'bad'),
    g.added && !g.version ? item('Aus der Liste entfernen', () => run('drop', g.id)) : item('Ausblenden', () => run('hide', g.id, true)),
  ];
  return h('div', { class: 'more' }, h('button', { class: 'quiet', id: 'more', 'aria-haspopup': 'menu', 'aria-expanded': String(menuOpen), onclick: () => { menuOpen = !menuOpen; draw(); if (menuOpen) document.querySelector('.menu button').focus(); else $('more').focus(); } }, 'Mehr'),
    menuOpen && h('div', { class: 'menu', role: 'menu' }, items));
}

function drawMain() {
  const g = S.games.find((x) => x.id === current), hero = $('hero'), info = $('info');
  if (!g) { shown = painted = ''; $('art').replaceChildren(); info.replaceChildren(); return hero.replaceChildren(h('h1', {}, 'Noch leer'), h('p', { class: 'about' }, S.refreshing ? 'Deine Spiele werden gesucht.' : 'In den Einstellungen kannst du etwas hinzufügen oder wieder einblenden.')); }
  // Bild und Texte nur neu bauen, wenn sie sich ändern: sonst flackert das Bild und die Textauswahl geht verloren
  const look = JSON.stringify([g.id, g.cover, g.art, g.icon, g.color]);
  if (look !== painted) {
    painted = look;
    document.documentElement.style.setProperty('--c', color(g));
    const e = image(g), next = picture(g) ? e : h('div', { class: 'plain' }, e), old = [...$('art').children];
    $('art').append(next);
    setTimeout(() => old.forEach((x) => x.remove()), 400);
  }
  const key = JSON.stringify([g.id, g.title, g.about, g.releaseName, g.notes, g.version, g.latest, g.seconds, g.lastPlayed, g.tags]);
  if (key !== shown) {
    shown = key;
    const fact = (k, v) => v && h('div', {}, h('dt', {}, k), h('dd', {}, v));
    hero.replaceChildren(h('h1', {}, g.title), g.tags.length ? h('p', { class: 'tags' }, g.tags.join(', ')) : '', h('p', { class: 'about' }, g.about), h('div', { class: 'act' }), h('p', { class: 'warn', role: 'alert' }));
    const arrow = h('span'); arrow.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 9 7 7 7-7"/></svg>';
    const facts = [fact('Installiert', g.version), fact('Neueste Version', g.latest && g.latest !== g.version && g.latest),
      fact(g.kind === 'app' ? 'Benutzt' : 'Gespielt', g.lastPlayed && (g.command ? `zuletzt am ${day(g.lastPlayed)}` : `${time(g.seconds)}, zuletzt am ${day(g.lastPlayed)}`)),
      fact('Von', g.repo?.split('/')[0]), fact('Ort', g.command && 'Nur auf diesem Computer')].filter(Boolean);
    info.replaceChildren(
      h('button', { class: 'jump', onclick: () => $('main').scrollTo({ top: $('main').scrollTop > 40 ? 0 : info.offsetTop - 72, behavior: 'smooth' }) }, h('span', {}, g.releaseName ?? 'Details'), g.releaseName && h('time', {}, `${day(g.publishedAt)}${g.prerelease ? ', Vorabversion' : ''}`), arrow.firstChild),
      h('div', { class: `cols${g.releaseName ? '' : ' only'}` }, g.releaseName && h('section', { class: 'notes' }, notes(g.notes || 'Zu dieser Version gibt es keine Notizen.')), h('dl', {}, facts)));
  }
  const had = hero.querySelector('.act').contains(document.activeElement) && !menuOpen;
  hero.querySelector('.act').replaceChildren(...act(g), menu(g));
  if (had) hero.querySelector('.act button:not(:disabled)')?.focus();
  paint(g);
  const warn = hero.querySelector('.warn'); warn.hidden = !g.error; if (warn.textContent !== (g.error ?? '')) warn.textContent = g.error ?? '';
}
const paint = (g) => { for (const i of [$('hero').querySelector('.bar i'), $('list').querySelector(`[data-id="${g.id}"] .bar i`)]) if (i && g.job?.total && (g.id === current || i.closest('#list'))) i.style.transform = `scaleX(${g.job.done / g.job.total})`; };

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
for (const t of document.querySelectorAll('.tabs button')) t.onclick = () => { const id = last[t.dataset.kind] ?? shelf(t.dataset.kind)[0]?.id; if (id && kindOf(current) !== t.dataset.kind) { choose(id); reveal(); } };
$('list').onscroll = arrows; addEventListener('resize', arrows);
$('list').addEventListener('wheel', (e) => { const l = $('list'); if (e.deltaX || !(e.deltaY < 0 ? l.scrollLeft > 0 : l.scrollLeft + l.clientWidth < l.scrollWidth - 1)) return; e.preventDefault(); l.scrollLeft += e.deltaY; }, { passive: false });
document.querySelector('.prev').onclick = () => $('list').scrollBy({ left: -570, behavior: 'smooth' });
document.querySelector('.next').onclick = () => $('list').scrollBy({ left: 570, behavior: 'smooth' });
$('main').onscroll = () => document.querySelector('header').classList.toggle('solid', $('main').scrollTop > 40);
$('close').onclick = () => $('settings').close();
$('auto').onchange = (e) => run('setting', 'autoUpdate', e.target.checked);
$('login').onchange = async (e) => { await run('setting', 'useLogin', e.target.checked); run('refresh'); };
$('pick').onclick = () => run('library');
$('add').onsubmit = (e) => { e.preventDefault(); add($('repo').value); };
document.addEventListener('click', (e) => { if (menuOpen && !e.target.closest('.more')) { menuOpen = false; draw(); } });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && menuOpen) { menuOpen = false; draw(); $('more').focus(); }
  const here = document.activeElement, step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
  if (!step) return;
  const side = /Left|Right/.test(e.key), menu = here.closest('.menu');
  if (menu ? side : !side || document.querySelector('dialog[open]') || here.closest('input')) return;
  // Im Menü auf und ab, sonst blättern die Pfeiltasten durch das Regal
  if (menu) { e.preventDefault(); (step > 0 ? here.nextElementSibling : here.previousElementSibling)?.focus(); return; }
  const tiles = [...$('list').children], next = tiles[tiles.findIndex((t) => t.dataset.id === current) + step];
  if (!next) return;
  e.preventDefault(); const inside = $('list').contains(here); choose(next.dataset.id); reveal(true);
  if (inside) $('list').querySelector('[aria-current=true]').focus({ preventScroll: true });
});

launcher.onState((s) => { S = s; draw(); });
launcher.onProgress((p) => {
  const g = S?.games.find((x) => x.id === p.id); if (!g?.job) return;
  const same = g.job.phase === p.phase && !!g.job.total === !!p.total;
  Object.assign(g.job, p);
  const small = $('list').querySelector(`[data-id="${g.id}"] small`); if (small) small.textContent = status(g)[0];
  paint(g);
  if (g.id !== current) return;
  if (!same) return draw();
  const job = $('hero').querySelector('.job'); if (!job) return;
  job.firstChild.replaceWith(progress(g).firstChild); paint(g);
});
launcher.do('state').then((s) => { S = s; draw(); reveal(); });
