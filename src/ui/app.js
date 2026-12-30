'use strict';
const $ = (id) => document.getElementById(id);
const run = (name, ...a) => launcher.do(name, ...a).catch((e) => toast(e.message));
const store = (k, v) => v === undefined ? localStorage.getItem(k) : localStorage.setItem(k, v);
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const OUT = 'cubic-bezier(.2,.8,.2,1)';
let S = null, current = store('spiel'), view = 'home', menuOpen = false;
let filter = store('filter') ?? 'all', sort = store('sort') ?? 'recent', mode = store('mode') ?? 'grid';
let favs = new Set(JSON.parse(store('favoriten') ?? '[]'));

const ICONS = {
  home: '<circle cx="12" cy="12" r="8.6"/><path class="f" d="m15.6 8.4-2 5.2-5.2 2 2-5.2z"/>', library: '<rect x="4" y="4" width="6.6" height="6.6" rx="1.8"/><rect x="13.4" y="4" width="6.6" height="6.6" rx="1.8"/><rect x="4" y="13.4" width="6.6" height="6.6" rx="1.8"/><rect x="13.4" y="13.4" width="6.6" height="6.6" rx="1.8"/>',
  settings: '<path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.6"/><circle cx="8" cy="17" r="2.6"/>', refresh: '<path d="M20 11a8 8 0 0 0-14.3-4L3 9.5M3 4.5v5h5M4 13a8 8 0 0 0 14.3 4l2.7-2.5M21 19.5v-5h-5"/>',
  play: '<path class="f" d="M7 4.2v15.6c0 .9 1 1.4 1.7.9l11.4-7.8c.6-.4.6-1.4 0-1.8L8.7 3.3C8 2.8 7 3.3 7 4.2z"/>', get: '<path d="M12 4v11M7 10.5l5 5 5-5M5 20h14"/>', pause: '<path d="M9 5v14M15 5v14"/>', star: '<path d="m12 3.8 2.5 5.2 5.7.8-4.1 4 1 5.7-5.1-2.7-5.1 2.7 1-5.7-4.1-4 5.7-.8z"/>',
  more: '<circle class="f" cx="5.5" cy="12" r="1.7"/><circle class="f" cx="12" cy="12" r="1.7"/><circle class="f" cx="18.5" cy="12" r="1.7"/>', clock: '<circle cx="12" cy="12" r="8.4"/><path d="M12 7.4V12l3 2"/>', day: '<rect x="4" y="5.5" width="16" height="14.5" rx="3"/><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4"/>', tag: '<path d="M4 4.5h7.5L20 13l-7 7-8.5-8.5z"/><circle cx="8.4" cy="8.6" r="1"/>',
  down: '<path d="m5 9 7 7 7-7"/>', check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>', find: '<circle cx="11" cy="11" r="6.6"/><path d="m16 16 4.5 4.5"/>', list: '<path d="M4 6.5h16M4 12h16M4 17.5h16"/>', min: '<path d="M5 12h14"/>', max: '<rect x="5" y="5" width="14" height="14" rx="2.5"/>', close: '<path d="m6 6 12 12M18 6 6 18"/>',
};
function icon(name) { const t = document.createElement('template'); t.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`; return t.content.firstChild; }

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
function move(e, frames, opt = {}) { return calm.matches || !e ? null : e.animate(frames, { duration: 420, easing: OUT, fill: 'backwards', ...opt }); }

// ---------------------------------------------------------------- Bilder

const picture = (g) => g.pick ?? g.cover ?? g.art;
function photo(g, src, cls = 'full') {
  const e = h('img', { class: cls, src: own(src, 'games'), alt: '', draggable: 'false' });
  e.style.objectPosition = src === (g.cover ?? g.art) && g.focus ? g.focus : '60% 40%';
  return e;
}
/** Bild eines Eintrags: Bild aus dem Spiel, sonst echtes Programmfenster, sonst Symbol. */
function scene(g) {
  const src = picture(g);
  if (src) return photo(g, src);
  const e = h('div', { class: g.shot ? 'stage' : 'stage plain' }, g.shot && h('img', { class: 'win', src: own(g.shot, 'shots'), alt: '', draggable: 'false' }), g.icon ? h('img', { class: 'icon', src: own(g.icon, 'icons'), alt: '', draggable: 'false' }) : !g.shot && h('b', {}, g.title[0]));
  e.style.setProperty('--t', color(g));
  return e;
}
const looks = (g) => JSON.stringify([picture(g), g.shot, g.icon, g.color, g.focus]);
function thumb(g, small) {
  const e = h('span', { class: 'pic', 'data-look': looks(g) }, small && g.icon && !g.cover && !g.art ? h('img', { class: 'icon full', src: own(g.icon, 'icons'), alt: '' }) : scene(g));
  e.style.setProperty('--t', color(g));
  return e;
}

// ---------------------------------------------------------------- Texte

const PHASE = { wait: 'Wartet', prepare: 'Wird vorbereitet', download: 'Lädt', verify: 'Wird geprüft', extract: 'Wird entpackt', finish: 'Wird abgeschlossen' };
const percent = (j) => j.total ? Math.min(100, Math.floor(j.done / j.total * 100)) : 0;
const doing = (j) => `${j.kind === 'uninstall' ? 'Wird entfernt' : PHASE[j.phase]}${j.total ? ` ${percent(j)} %` : ''}`;
const detail = (j) => j.phase !== 'download' || !j.total ? '' : `${bytes(j.done)} von ${bytes(j.total)}${j.speed > 1e4 ? `, ${num(j.speed / 1e6, 1)} MB/s, ${left((j.total - j.done) / j.speed)}` : ''}`;

function status(g) {
  if (g.job) return [doing(g.job), 'new'];
  if (g.running) return ['Läuft', 'on'];
  if (g.paused) return ['Angehalten', 'new'];
  if (g.error) return ['Problem', 'bad'];
  return { update: [g.local ? 'Release verfügbar' : 'Update verfügbar', 'new'], ready: [g.command ? 'Auf diesem PC' : g.local ? 'Lokaler Build' : g.kind === 'app' ? 'Installiert' : 'Spielbereit', 'on'], web: ['Im Browser', 'on'], missing: ['Nicht installiert', ''], coming: ['Noch kein Release', ''], setup: ['Auf GitHub', ''],
    unavailable: [g.command ? 'Nicht gefunden' : g.windowsOnly ? 'Nur für Windows' : g.linuxOnly ? 'Nur für Linux' : 'Kein Download', ''], loading: ['Wird geprüft', ''], error: ['Problem', 'bad'] }[g.status];
}
function ago(t) {
  const n = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(t).setHours(0, 0, 0, 0)) / 864e5);
  return n < 1 ? 'Heute' : n === 1 ? 'Gestern' : n < 31 ? `Vor ${n} Tagen` : day(t);
}
const used = (g) => g.seconds > 0 && !g.command ? time(g.seconds) : null;

// ---------------------------------------------------------------- Reihenfolge

const byId = (id) => S.games.find((g) => g.id === id);
const shown = () => S.games.filter((g) => !g.hidden);
const recent = (a, b) => (b.lastPlayed ?? 0) - (a.lastPlayed ?? 0);
const rank = (g) => (g.kind === 'app' ? 4 : 0) + (['update', 'ready', 'web'].includes(g.status) ? 1 : ['missing', 'setup'].includes(g.status) ? 2 : 3);
/** Feste Reihenfolge für Schnellauswahl und Pfeiltasten: Favoriten, dann Spiele, dann Programme. */
const line = () => shown().sort((a, b) => favs.has(b.id) - favs.has(a.id) || rank(a) - rank(b) || recent(a, b));

const FILTER = { all: ['Alle', () => true], fav: ['Favoriten', (g) => favs.has(g.id)], game: ['Spiele', (g) => g.kind === 'game'], app: ['Programme', (g) => g.kind === 'app'], here: ['Installiert', (g) => ['ready', 'update'].includes(g.status)], update: ['Updates', (g) => g.status === 'update'] };
const SORT = { recent: ['Zuletzt', (a, b) => recent(a, b) || rank(a) - rank(b)], time: ['Spielzeit', (a, b) => b.seconds - a.seconds || rank(a) - rank(b)], name: ['A–Z', (a, b) => a.title.localeCompare(b.title, 'de')] };
const plainText = (s) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
function found(q) {
  const w = plainText(q).trim(); if (!w) return line();
  const score = (g) => { const t = plainText(g.title); return t.startsWith(w) ? 0 : t.includes(' ' + w) ? 1 : t.includes(w) ? 2 : plainText(g.tags.join(' ')).includes(w) ? 3 : 9; };
  return line().map((g) => [score(g), g]).filter(([n]) => n < 9).sort((a, b) => a[0] - b[0]).map(([, g]) => g);
}

// ---------------------------------------------------------------- Bereiche und Auswahl

const VIEWS = [['home', 'Start'], ['library', 'Bibliothek'], ['settings', 'Einstellungen']];
function show(name, focus) {
  if (name === view && document.body.dataset.view === name) { if (name === 'home') $('home').scrollTo({ top: 0, behavior: 'smooth' }); return; }
  view = name; document.body.dataset.view = name; menuOpen = false; hits(false);
  for (const [id] of VIEWS) $(id).inert = id !== name;
  if (name === 'home') { $('query').value = ''; $('home').scrollTop = 0; } else if (name === 'library') { slides(); grid(); }
  $('dots').inert = name !== 'home';
  draw();
  if (name === 'library') arrive([...$('grid').children]);
  if (name === 'settings') arrive([...document.querySelectorAll('.cards > *')]);
  if (focus) $(name).focus({ preventScroll: true });
}
/** Kacheln kommen kurz nacheinander an. */
function arrive(list) { list.slice(0, 40).forEach((e, i) => move(e, [{ opacity: 0, transform: 'translateY(1.6rem) scale(.96)' }, { opacity: 1, transform: 'none' }], { duration: 480, delay: 40 + Math.min(i, 18) * 24 })); }

let step = 0;
function choose(id, from) {
  const all = line(), a = all.findIndex((g) => g.id === current), b = all.findIndex((g) => g.id === id);
  step = id === current ? 0 : b < a ? -1 : 1;
  current = id; store('spiel', id); menuOpen = false;
  if (from) fly(from);
  if (view !== 'home') show('home', true); else { $('home').scrollTo({ top: 0, behavior: 'smooth' }); draw(); }
}

/** Das Cover wächst aus der Bibliothek zum Hintergrund. */
let flying = false;
function fly(tile) {
  const g = byId(current), img = tile.querySelector('.pic > .full'); if (!img || calm.matches) return;
  const r = tile.querySelector('.pic').getBoundingClientRect(), e = h('div', { class: 'fly' }, photo(g, picture(g)));
  flying = true; $('shade').before(e);
  const box = (x, y, w, z, o) => ({ left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${z}px`, borderRadius: o });
  e.animate([box(r.left, r.top, r.width, r.height, '18px'), box(0, 0, innerWidth, innerHeight, '0px')], { duration: 560, easing: OUT, fill: 'forwards' }).finished.then(() => { paintArt(g, true); return e.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 220, delay: 120, fill: 'forwards' }).finished; }).finally(() => { flying = false; e.remove(); });
}

let painted = '';
async function paintArt(g, hard) {
  const look = g.id + looks(g); if (look === painted) return;
  painted = look; document.documentElement.style.setProperty('--c', color(g));
  const e = h('div', {}, scene(g)); e.firstChild.style.width = e.firstChild.style.height = '100%';
  await Promise.all([...e.querySelectorAll('img')].map((i) => i.decode().catch(() => {})));
  if (look !== painted) return;
  const old = [...$('art').children]; $('art').append(e);
  const a = hard ? null : move(e, [{ opacity: 0, transform: `scale(1.07) translateX(${step * 1.5}%)`, filter: 'blur(14px)' }, { opacity: 1, transform: 'none', filter: 'blur(0)' }], { duration: 720 });
  if (a) await a.finished.catch(() => {});
  old.forEach((x) => x.remove());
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

// ---------------------------------------------------------------- Startseite

const main = (text, name, f, off) => h('button', { class: 'main', onclick: f, disabled: off }, name && icon(name), text);
const glass = (text, f, off) => h('button', { class: 'glass', onclick: f, disabled: off }, text);

/** Knöpfe und der Satz darunter. */
function act(g) {
  if (g.job) {
    const box = h('div', { class: `job${g.job.total ? '' : ' busy'}`, role: 'progressbar', 'aria-label': PHASE[g.job.phase] }, h('i'), h('span', {}, doing(g.job)));
    return [[box, g.job.phase !== 'finish' && g.job.kind !== 'uninstall' && h('button', { class: 'glass round', 'aria-label': 'Anhalten', title: 'Anhalten', onclick: () => run('pause', g.id) }, icon('pause'))], detail(g.job)];
  }
  const go = g.kind === 'app' ? 'Öffnen' : 'Spielen', play = () => run('play', g.id);
  const start = g.running ? main('Läuft', null, null, true) : main(go, 'play', play), also = g.running ? null : glass(go, play);
  switch (g.status) {
    case 'web': return [[main(go, 'play', play)], 'Öffnet sich im Browser und ist immer aktuell.'];
    case 'ready': return [[start], ''];
    case 'update':
      if (g.foreign) return [[start, glass('Launcher für das Update öffnen', () => run('openOwn', g.id), g.running)], ''];
      if (g.local) return [[start, glass(g.paused ? 'Fortsetzen' : 'Release installieren', () => run('install', g.id), g.running)], `${g.latest}, ${bytes(g.size)}. Dein lokaler Build bleibt unverändert.`];
      return [[g.running ? start : main(g.paused ? 'Fortsetzen' : 'Aktualisieren', 'get', () => run('update', g.id)), also], `${g.latest}, ${bytes(g.size)} Download`];
    case 'missing':
      if (g.foreign) return [[main('Launcher öffnen', 'get', () => run('openOwn', g.id))], 'Dieses Spiel installiert sein eigener Launcher.'];
      return [[main(g.paused ? 'Fortsetzen' : 'Installieren', 'get', () => run('install', g.id))], `${bytes(g.size)} Download${g.viaWine ? '. Windows-Version über Wine, das ist experimentell.' : ''}`];
    case 'coming': return [[main('Noch nicht erschienen', null, null, true)], 'Sobald es auf GitHub ein Release gibt, kannst du es hier installieren.'];
    case 'setup': return [[main('Auf GitHub laden', 'get', () => run('download', g.id))], 'Dieses Programm richtet sich selbst ein und aktualisiert sich selbst.'];
    case 'unavailable':
      if (g.command) return [[main('Nicht gefunden', null, null, true)], 'Das Programm liegt nicht mehr am eingetragenen Ort.'];
      return [[main(g.windowsOnly ? 'Nur für Windows' : g.linuxOnly ? 'Nur für Linux' : 'Kein Download', null, null, true)], g.windowsOnly || g.linuxOnly ? 'Auf diesem Computer lässt es sich nicht installieren.' : 'Das neueste Release enthält keinen Build für dieses System.'];
    case 'error': return [[main('Erneut versuchen', 'refresh', () => run('refresh'))], ''];
    default: return [[main('Wird geprüft', null, null, true)], ''];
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
  return h('div', { class: 'more' }, h('button', { class: 'glass round', id: 'more', 'aria-label': 'Mehr', title: 'Mehr', 'aria-haspopup': 'menu', 'aria-expanded': String(menuOpen), onclick: () => { menuOpen = !menuOpen; draw(); if (menuOpen) document.querySelector('.menu button').focus(); else $('more').focus(); } }, icon('more')),
    menuOpen && h('div', { class: 'menu', role: 'menu' }, items));
}
function star(g) {
  const on = favs.has(g.id), text = on ? 'Aus den Favoriten nehmen' : 'Zu den Favoriten';
  return h('button', { class: `glass round${on ? ' faved' : ''}`, 'aria-pressed': String(on), 'aria-label': 'Favorit', title: text, onclick: (e) => {
    if (on) favs.delete(g.id); else favs.add(g.id);
    store('favoriten', JSON.stringify([...favs])); draw();
    move($('hero').querySelector('.act .round svg'), [{ transform: 'scale(.4) rotate(-40deg)' }, { transform: 'scale(1.25)' }, { transform: 'none' }], { duration: 420 });
  } }, icon('star'));
}

const seen = { hero: '', head: '', act: '', info: '' };
function drawHome() {
  const g = byId(current), hero = $('hero');
  if (!g) {
    const key = `leer${S.refreshing}`; if (seen.hero === key) return; Object.assign(seen, { hero: key, head: '', act: '', info: '' }); painted = ''; $('art').replaceChildren(); $('info').replaceChildren(); $('jump').hidden = true;
    return hero.replaceChildren(h('h1', {}, 'Noch leer'), h('p', { class: 'hint' }, S.refreshing ? 'Deine Spiele werden gesucht.' : 'In den Einstellungen kannst du etwas hinzufügen oder wieder einblenden.'));
  }
  if (!flying) paintArt(g); else document.documentElement.style.setProperty('--c', color(g));
  if (seen.hero !== g.id) {
    // Alter Text geht, neuer kommt Zeile für Zeile
    if (seen.hero && view === 'home' && !calm.matches) {
      const ghost = h('div', { class: 'ghost', 'aria-hidden': 'true' }, [...hero.children].filter((x) => !x.classList.contains('ghost')).map((x) => x.cloneNode(true)));
      ghost.inert = true; ghost.querySelectorAll('[id], .menu').forEach((x) => x.classList.contains('menu') ? x.remove() : x.removeAttribute('id'));
      hero.replaceChildren(ghost); ghost.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: `translateX(${step * -1.5}rem)` }], { duration: 170, easing: 'ease-in', fill: 'forwards' }).finished.finally(() => ghost.remove());
    } else hero.replaceChildren();
    const parts = [h('p', { class: 'state' }), h('h1', {}, g.title), h('p', { class: 'meta' }), h('div', { class: 'act' }), h('p', { class: 'hint' }), h('p', { class: 'warn', role: 'alert', hidden: true })];
    hero.append(...parts);
    parts.forEach((e, i) => move(e, [{ opacity: 0, transform: `translate(${step * 1.75}rem, ${step ? 0 : 1.2}rem)` }, { opacity: 1, transform: 'none' }], { duration: 560, delay: 90 + i * 45 }));
    Object.assign(seen, { hero: g.id, head: '', act: '', info: '' });
  }
  const [text, cls] = status(g), s = hero.querySelector(':scope > .state'); s.className = `state ${cls}`; if (s.textContent !== text) s.textContent = text;
  const head = JSON.stringify([g.seconds, g.lastPlayed, g.version, g.latest, g.command, new Date().getDate()]);
  if (head !== seen.head) {
    seen.head = head; const fact = (name, t) => t && h('span', {}, icon(name), t);
    hero.querySelector(':scope > .meta').replaceChildren(...[fact('clock', used(g) ?? (g.lastPlayed ? null : g.kind === 'app' ? 'Noch nie geöffnet' : 'Noch nie gespielt')), fact('day', g.lastPlayed && ago(g.lastPlayed)), fact('tag', g.version ?? g.latest)].filter(Boolean));
  }
  const key = JSON.stringify([g.status, g.job && [g.job.kind, g.job.phase, !!g.job.total], g.running, g.paused, g.latest, g.size, g.version, g.dir, favs.has(g.id), menuOpen]);
  if (key !== seen.act) {
    seen.act = key; const box = hero.querySelector(':scope > .act'), had = box.contains(document.activeElement) && !menuOpen, [buttons, hint] = act(g);
    box.replaceChildren(...buttons.filter(Boolean), star(g), menu(g));
    if (had) box.querySelector('button:not(:disabled)')?.focus();
    hero.querySelector(':scope > .hint').textContent = hint;
  }
  const warn = hero.querySelector(':scope > .warn'); warn.hidden = !g.error; if (warn.textContent !== (g.error ?? '')) warn.textContent = g.error ?? '';
  paint(g); drawInfo(g);
}

function drawInfo(g) {
  const key = JSON.stringify([g.id, g.title, g.about, g.releaseName, g.notes, g.version, g.latest, g.seconds, g.lastPlayed, g.tags, g.pick, g.own, g.shots]); if (key === seen.info) return;
  seen.info = key; $('jump').hidden = false; $('jump').firstChild.textContent = g.releaseName ? `Neu: ${g.releaseName}` : 'Details';
  const fact = (k, v) => v && h('div', {}, h('dt', {}, k), h('dd', {}, v));
  const facts = [fact('Installiert', g.version), fact('Neueste Version', g.latest && g.latest !== g.version && g.latest), fact('Spielzeit', used(g)), fact(g.kind === 'app' ? 'Zuletzt benutzt' : 'Zuletzt gespielt', g.lastPlayed && day(g.lastPlayed)), fact('Von', g.repo?.split('/')[0]), fact('Ort', g.command && 'Nur auf diesem Computer')].filter(Boolean);
  const now = picture(g), pics = [...new Set([g.cover, g.art, ...g.shots, g.own].filter(Boolean))];
  const shots = h('div', { class: 'shots' }, pics.map((p) => h('button', { 'aria-pressed': String(p === now), 'aria-label': 'Als Hintergrund nehmen', onclick: () => run('picture', g.id, p === (g.cover ?? g.art) ? null : p) }, photo(g, p), icon('check'))));
  $('info').replaceChildren(h('div', { class: 'cols' },
    h('div', {},
      h('section', { class: 'card' }, h('h2', {}, g.title), h('p', { class: 'lead' }, g.about || 'Zu diesem Eintrag gibt es noch keine Beschreibung.'), g.tags.length > 0 && h('div', { class: 'tags' }, g.tags.map((t) => h('span', {}, t)))),
      h('section', { class: 'card' }, h('div', { class: 'head' }, h('h2', {}, pics.length > 1 ? 'Hintergrund wählen' : 'Hintergrund'), g.pick && h('button', { class: 'chip', onclick: () => run('picture', g.id, null) }, 'Standard'), h('button', { class: 'chip', onclick: () => run('ownPicture', g.id) }, 'Eigenes Bild')), pics.length > 0 && shots),
      g.releaseName && h('section', { class: 'card' }, h('div', { class: 'head' }, h('h2', {}, g.releaseName), h('time', {}, `${day(g.publishedAt)}${g.prerelease ? ', Vorabversion' : ''}`)), h('div', { class: 'notes' }, notes(g.notes || 'Zu dieser Version gibt es keine Notizen.')))),
    h('div', {}, facts.length > 0 && h('section', { class: 'card' }, h('dl', {}, facts)))));
}

/** Nur der Fortschritt, ohne etwas neu zu bauen. */
function paint(g) {
  if (!g.job) return; const x = g.job.total ? `scaleX(${g.job.done / g.job.total})` : '';
  const t = tiles.get(g.id); if (t) { t.querySelector('.st').textContent = doing(g.job); const i = t.querySelector('.line i'); if (i) i.style.transform = x; }
  if (g.id !== current) return;
  const box = $('hero').querySelector(':scope > .act > .job'); if (!box) return;
  box.firstChild.style.transform = x; box.lastChild.textContent = doing(g.job); box.setAttribute('aria-valuenow', percent(g.job));
  $('hero').querySelector(':scope > .state').textContent = g.job.kind === 'install' ? 'Wird installiert' : g.job.kind === 'uninstall' ? 'Wird entfernt' : 'Wird aktualisiert'; $('hero').querySelector(':scope > .hint').textContent = detail(g.job);
}

// ---------------------------------------------------------------- Leisten

let dotted = '';
function drawHeader() {
  let all = line(); const at = all.findIndex((g) => g.id === current); if (at > 7) all = [...all.slice(0, 7), all[at]]; all = all.slice(0, 8);
  const key = JSON.stringify(all.map((g) => [g.id, looks(g), g.title]));
  if (key !== dotted) {
    dotted = key; const old = new Map([...$('dots').children].map((e) => [e.dataset.id, e.offsetLeft]));
    $('dots').replaceChildren(...all.map((g) => { const e = h('button', { class: 'dot', 'data-id': g.id, 'aria-label': g.title, onclick: () => choose(g.id) }, thumb(g, true)); e.style.setProperty('--t', color(g)); tip(e, g.title); return e; }));
    if (old.size) for (const e of $('dots').children) { const from = old.get(e.dataset.id); move(e, from === undefined ? [{ transform: 'scale(0)' }, { transform: 'none' }] : [{ transform: `translateX(${from - e.offsetLeft}px)` }, { transform: 'none' }]); }
  }
  all.forEach((g, i) => { const e = $('dots').children[i]; e.setAttribute('aria-current', String(g.id === current)); e.classList.toggle('new', g.status === 'update' || !!g.job); });
  const n = S.games.filter((g) => !g.hidden && g.status === 'update' && !g.foreign && !g.local && !g.running && !g.job).length;
  $('update-all').hidden = n < 2; $('update-all').textContent = `Alle ${n} Updates laden`;
  $('restart').hidden = !S.launcherUpdate; $('restart').textContent = `Launcher ${S.launcherUpdate} einrichten`;
  const i = VIEWS.findIndex(([id]) => id === view); $('here').style.setProperty('--at', i);
  VIEWS.forEach(([id], k) => { const b = $('rail').children[k + 1]; if (k === i) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  const r = $('look'); r.classList.toggle('busy', S.refreshing); r.dataset.tip = S.refreshing ? 'Sucht …' : S.offline ? 'Offline, neu versuchen' : 'Nach Updates suchen'; r.setAttribute('aria-label', r.dataset.tip);
}
const bubble = h('div', { class: 'tip', 'aria-hidden': 'true' }); document.body.append(bubble);
function tip(e, text) {
  e.onpointerenter = () => { bubble.textContent = text; const r = e.getBoundingClientRect(); bubble.style.top = `${r.bottom + 12}px`; bubble.style.left = `${Math.min(innerWidth - bubble.offsetWidth - 8, r.left + r.width / 2 - bubble.offsetWidth / 2)}px`; bubble.classList.add('show'); };
  e.onpointerleave = e.onpointerdown = () => bubble.classList.remove('show');
}

/** Auswahl mit gleitender Markierung. */
function segment(box, items, get, set) {
  const mark = h('i');
  box.replaceChildren(mark, ...items.map(([id, text, name]) => h('button', { 'data-id': id, 'aria-label': name ? text : null, title: name ? text : null, onclick: () => { set(id); slides(); grid(true); } }, name ? icon(name) : text)));
  box.slide = () => { for (const b of box.querySelectorAll('button')) { const on = b.dataset.id === get(); b.setAttribute('aria-pressed', String(on)); if (on) { mark.style.width = `${b.offsetWidth}px`; mark.style.transform = `translateX(${b.offsetLeft}px)`; } } };
}
const slides = () => { for (const id of ['filter', 'sort', 'mode']) $(id).slide(); };

// ---------------------------------------------------------------- Bibliothek

const tiles = new Map();
function tile(g) {
  let e = tiles.get(g.id);
  if (!e) {
    e = h('article', { class: 'tile', 'data-id': g.id }, h('button', { class: 'open' }), thumb(g), h('span', { class: 'name' }), h('span', { class: 'st' }), h('span', { class: 'time' }), h('span', { class: 'size' }), h('span', { class: 'star', role: 'img', 'aria-label': 'Favorit' }, icon('star')));
    e.querySelector('.open').onclick = () => choose(g.id, e); tiles.set(g.id, e);
  }
  if (e.querySelector('.pic').dataset.look !== looks(g)) e.querySelector('.pic').replaceWith(thumb(g));
  const [text, cls] = status(g); e.style.setProperty('--t', color(g)); e.classList.toggle('fav', favs.has(g.id));
  e.querySelector('.open').setAttribute('aria-label', `${g.title}, ${text}`); e.querySelector('.name').textContent = g.title;
  const st = e.querySelector('.st'); st.className = `st ${cls === 'on' && !g.running ? '' : cls}`; st.textContent = text;
  e.querySelector('.time').textContent = used(g) ?? (g.lastPlayed ? ago(g.lastPlayed) : ''); e.querySelector('.size').textContent = g.size ? bytes(g.size) : '';
  // Schnellstart auf der Kachel
  const can = g.job || g.running || g.foreign && g.status === 'missing' ? '' : ['ready', 'web', 'update'].includes(g.status) ? 'play' : g.status === 'missing' ? 'install' : '', q = e.querySelector('.quick');
  if ((q?.dataset.do ?? '') !== can) { q?.remove(); if (can) e.append(h('button', { class: 'quick', 'data-do': can, 'aria-label': `${g.title} ${can === 'play' ? 'starten' : 'installieren'}`, onclick: () => run(can, g.id) }, icon(can === 'play' ? 'play' : 'get'))); }
  const l = e.querySelector('.line'), want = g.job ? `line${g.job.total ? '' : ' busy'}` : '';
  if ((l?.className ?? '') !== want) { l?.remove(); if (want) e.querySelector('.pic').append(h('div', { class: want }, h('i'))); }
  if (g.job) paint(g);
  return e;
}
/** Baut das Raster. Kacheln, die bleiben, gleiten an ihren neuen Platz. */
function grid(glide) {
  const box = $('grid'), q = $('query').value, on = view === 'library' && q.trim();
  let list = (on ? found(q) : shown()).filter(FILTER[filter][1]); if (!on) list.sort(SORT[sort][1]);
  const want = list.map(tile), have = [...box.children], same = want.length === have.length && want.every((e, i) => e === have[i]) && box.classList.contains('list') === (mode === 'list');
  $('none').hidden = list.length > 0; $('none').textContent = on ? `Nichts gefunden für „${q.trim()}“.` : filter === 'fav' ? 'Noch keine Favoriten. Der Stern neben „Spielen“ legt sie an.' : filter === 'update' ? 'Alles ist auf dem neuesten Stand.' : 'Hier ist noch nichts.';
  if (same) return;
  const old = new Map(glide ? have.map((e) => [e, e.getBoundingClientRect()]) : []), focus = document.activeElement;
  box.classList.toggle('list', mode === 'list'); box.replaceChildren(...want); if (box.contains(focus)) focus.focus({ preventScroll: true });
  if (glide) want.forEach((e, i) => {
    const a = old.get(e); if (!a) return move(e, [{ opacity: 0, transform: 'scale(.9)' }, { opacity: 1, transform: 'none' }], { duration: 380, delay: Math.min(i, 16) * 14 });
    const b = e.getBoundingClientRect(), dx = a.left - b.left, dy = a.top - b.top; if (Math.abs(dx) + Math.abs(dy) > 1) move(e, [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 520 });
  });
}

// ---------------------------------------------------------------- Suche

let pointed = 0;
function hits(open) {
  const box = $('hits'); if (view !== 'home') open = false;
  box.classList.toggle('open', open); $('query').setAttribute('aria-expanded', String(open)); if (!open) return $('query').removeAttribute('aria-activedescendant');
  const list = found($('query').value).slice(0, 8); pointed = Math.max(0, Math.min(pointed, list.length - 1));
  box.replaceChildren(...list.map((g, i) => h('button', { class: 'hit', id: `hit-${i}`, role: 'option', tabindex: '-1', 'aria-selected': String(i === pointed), onpointermove: () => point(i), onclick: () => take(g.id) }, thumb(g, true), h('b', {}, g.title), h('small', {}, status(g)[0]))), list.length ? '' : h('p', {}, 'Nichts gefunden.'));
  point(pointed);
}
function point(i) { const all = [...$('hits').querySelectorAll('.hit')]; if (!all.length) return; pointed = (i + all.length) % all.length; all.forEach((e, k) => e.setAttribute('aria-selected', String(k === pointed))); all[pointed].scrollIntoView({ block: 'nearest' }); $('query').setAttribute('aria-activedescendant', `hit-${pointed}`); }
function take(id) { $('query').value = ''; $('query').blur(); hits(false); choose(id); }

// ---------------------------------------------------------------- Einstellungen

function drawSettings() {
  $('auto').checked = S.settings.autoUpdate; $('login').checked = S.settings.useLogin; $('folder').textContent = S.settings.library; $('ver').textContent = `Version ${S.launcherVersion}`;
  const row = (text, name, f) => h('li', {}, h('span', {}, text), h('button', { class: 'chip', onclick: f }, name));
  $('others').replaceChildren(...S.others.map((o) => row(o.repo, 'Hinzufügen', () => add(o.repo))));
  const gone = S.games.filter((g) => g.hidden); $('hidden-box').hidden = !gone.length;
  $('hidden').replaceChildren(...gone.map((g) => row(g.title, 'Einblenden', () => run('hide', g.id, false))));
}
async function add(repo) {
  $('add-error').textContent = '';
  try { const id = await launcher.do('add', repo); $('repo').value = ''; S = await launcher.do('state'); choose(id); } catch (e) { $('add-error').textContent = e.message; }
}

function draw() {
  if (!S) return;
  if (!shown().some((g) => g.id === current)) { step = 0; current = line()[0]?.id ?? null; }
  drawHeader(); drawHome(); if (view === 'library') grid(true); if (view === 'settings') drawSettings();
}

// ---------------------------------------------------------------- Bedienung

$('rail').append(...VIEWS.map(([id, text]) => h('button', { 'data-tip': text, 'aria-label': text, onclick: () => show(id) }, icon(id))), h('button', { id: 'look', class: 'sep', onclick: () => { if (!S?.refreshing) run('refresh'); } }, icon('refresh')));
$('window').append(...[['minimize', 'min', 'Minimieren'], ['maximize', 'max', 'Maximieren'], ['close', 'close', 'Schließen']].map(([f, i, text]) => h('button', { 'aria-label': text, onclick: () => run(f) }, icon(i))));
$('find').prepend(icon('find')); $('jump').append(icon('down'));
segment($('filter'), Object.entries(FILTER).map(([id, [text]]) => [id, text]), () => filter, (v) => store('filter', filter = v));
segment($('sort'), Object.entries(SORT).map(([id, [text]]) => [id, text]), () => sort, (v) => store('sort', sort = v));
segment($('mode'), [['grid', 'Raster', 'library'], ['list', 'Liste', 'list']], () => mode, (v) => store('mode', mode = v));
$('jump').onclick = () => $('home').scrollTo({ top: $('info').offsetTop - innerHeight * .3, behavior: 'smooth' });
$('update-all').onclick = () => run('updateAll'); $('restart').onclick = () => run('restart');
$('plus').onclick = () => { show('settings'); $('repo').focus(); };
$('auto').onchange = (e) => run('setting', 'autoUpdate', e.target.checked);
$('login').onchange = async (e) => { await run('setting', 'useLogin', e.target.checked); run('refresh'); };
$('pick').onclick = () => run('library');
$('add').onsubmit = (e) => { e.preventDefault(); add($('repo').value); };
$('query').onfocus = () => { pointed = 0; hits(true); };
$('query').onblur = () => setTimeout(() => { if (document.activeElement !== $('query')) hits(false); }, 120);
$('query').oninput = () => { pointed = 0; if (view === 'settings') show('library'); if (view === 'library') grid(true); else hits(true); };
addEventListener('resize', slides); document.fonts.ready.then(slides);
document.addEventListener('click', (e) => { if (menuOpen && !e.target.closest('.more')) { menuOpen = false; draw(); } });
document.addEventListener('keydown', (e) => {
  const here = document.activeElement, search = here === $('query');
  if ((e.key === 'k' && (e.ctrlKey || e.metaKey)) || (e.key === '/' && here.tagName !== 'INPUT')) { e.preventDefault(); return $('query').focus(); }
  if (document.querySelector('dialog[open]')) return;
  if (e.key === 'Escape') {
    if (menuOpen) { menuOpen = false; draw(); return $('more').focus(); }
    if (search) { $('query').value = ''; $('query').blur(); hits(false); if (view === 'library') grid(true); return; }
    return view !== 'home' ? show('home', true) : $('home').scrollTo({ top: 0, behavior: 'smooth' });
  }
  if (search) {
    const open = $('hits').classList.contains('open');
    if (open && /^Arrow(Up|Down)$/.test(e.key)) { e.preventDefault(); point(pointed + (e.key === 'ArrowDown' ? 1 : -1)); }
    if (e.key === 'Enter') { const el = open ? $('hits').querySelectorAll('.hit')[pointed] : $('grid').querySelector('.open'); if (el) { here.blur(); el.click(); } }
    return;
  }
  const dir = { ArrowDown: [0, 1], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowLeft: [-1, 0] }[e.key]; if (!dir || here.tagName === 'INPUT') return;
  const m = here.closest('.menu');
  if (m) { if (dir[1]) { e.preventDefault(); (dir[1] > 0 ? here.nextElementSibling : here.previousElementSibling)?.focus(); } return; }
  if (view === 'library') {
    const all = [...$('grid').children], i = all.indexOf(here.closest('.tile')), cols = Math.max(1, getComputedStyle($('grid')).gridTemplateColumns.split(' ').length);
    const next = all[i < 0 ? 0 : i + dir[0] + dir[1] * cols]; if (next) { e.preventDefault(); next.querySelector('.open').focus(); next.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
  } else if (view === 'home' && dir[0]) {
    const all = line(), next = all[all.findIndex((g) => g.id === current) + dir[0]]; if (next) { e.preventDefault(); choose(next.id); }
  }
});

launcher.onState((s) => { S = s; draw(); });
launcher.onProgress((p) => {
  const g = S?.games.find((x) => x.id === p.id); if (!g?.job) return;
  const same = g.job.phase === p.phase && !!g.job.total === !!p.total;
  Object.assign(g.job, p); if (same) paint(g); else draw();
});
$('dots').inert = false;
launcher.do('state').then((s) => { S = s; draw(); });
