'use strict';
const { EventEmitter } = require('node:events');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { GitHub, REPO } = require('./github');
const { formats, parse } = require('./formats');
const blocks = require('./blocks');
const archive = require('./archive');
const run = require('./launch');
const { UserError, fail, exists, readJson, writeJson, writeFile, inside, walk, expand } = require('./util');

const GAME_TOPICS = new Set(['game', 'games', 'spiel', 'videogame', 'video-game', 'browser-game']);
const DAY = 86400e3, HOUR = 3600e3;
const SELF = 'mniklas189-png/game-launcher';
const DEFAULTS = { library: path.join(os.homedir(), 'Games', 'Game Launcher'), autoUpdate: false, useLogin: true, hidden: [], added: [], pictures: {}, ownPictures: {} };
const pretty = (name) => name.replace(/[-_](releases?|game|downloads?)$/i, '').replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/**
 * Verwaltet alle Spiele. Meldet Änderungen über "change" (Liste) und "progress" (laufender Auftrag).
 * Läuft ohne Electron, damit es sich von der Kommandozeile aus benutzen und testen lässt.
 */
class Library extends EventEmitter {
  constructor({ config, catalog = require('../games.json'), platform = process.platform, github }) {
    super();
    Object.assign(this, { config, catalog, platform, ghOptions: github });
    this.games = new Map();
    this.jobs = [];
    this.active = null;
    this.children = new Map();
    this.killed = new Set();
    this.others = [];
  }

  async init() {
    this.settings = { ...DEFAULTS, ...await readJson(path.join(this.config, 'settings.json'), {}) };
    this.play = await readJson(path.join(this.config, 'playtime.json'), {});
    this.gh = new GitHub({ cacheDir: path.join(this.config, 'cache'), useLogin: this.settings.useLogin, ...this.ghOptions });
    const own = await readJson(path.join(this.config, 'games.json'), { games: [] });
    for (const g of [...this.catalog.games, ...(own.games ?? [])]) this.define(g);
    for (const g of await readJson(path.join(this.config, 'found.json'), [])) this.define(g);
    for (const repo of this.settings.added) this.define({ id: slug(repo), title: pretty(repo.split('/')[1]), repo, added: true });
    await Promise.all([...this.games.values()].map((g) => this.inspect(g)));
  }

  /** Neuer Eintrag, oder Ergänzung eines vorhandenen mit derselben Kennung. */
  define(entry) {
    if (!/^[a-z0-9][a-z0-9-]{0,99}$/.test(entry.id ?? '') || (entry.repo && !REPO.test(entry.repo))) return null;
    const known = this.games.get(entry.id) ?? [...this.games.values()].find((g) => g.repo && g.repo.toLowerCase() === entry.repo?.toLowerCase());
    if (known) { Object.assign(known, entry, { id: known.id }); return known; }
    const g = { tags: [], about: '', ...entry, release: null, state: null, error: null };
    this.games.set(g.id, g);
    return g;
  }

  home(g) { return path.join(this.settings.library, g.id); }
  get(id) { return this.games.get(id) ?? fail('Dieses Spiel gibt es nicht mehr.'); }

  // ---------------------------------------------------------------- Was ist installiert?

  /** Der alte Stand gilt, bis der neue ganz gelesen ist. */
  async inspect(g) { g.state = await this.installed(g); }

  async installed(g) {
    if (g.web) return null;
    if (g.command) {
      // Ein Programm, das schon auf diesem Computer liegt: nur starten. Sein Ordner kann auch Fremdes enthalten (shared).
      const at = expand(g.command);
      return await exists(at) ? { dir: path.dirname(at), exec: path.basename(at), local: true, shared: true, version: null, tag: null } : null;
    }
    if (g.external) return this.installedExternal(g);
    const home = this.home(g);
    const saved = await readJson(path.join(home, 'state.json'), null);
    let dir = saved?.dir ?? path.join(home, 'game');
    if (!saved?.dir) await archive.recover(home).catch(() => {});
    if (g.format) {
      if (!saved) dir = await this.adoptable(g) ?? dir;
      await blocks.recover(dir).catch(() => {});
      const file = path.join(dir, formats[g.format].stateFile);
      const raw = await fsp.readFile(file).catch(() => null);
      if (raw) try {
        const manifest = parse(g.format, raw);
        return { ...saved, dir, version: manifest.version, tag: manifest.version, manifest, adopted: !dir.startsWith(home + path.sep) };
      } catch { /* unlesbar: wie nicht installiert behandeln, eine Installation repariert es */ }
    } else if (saved && await exists(dir)) {
      const disk = await run.unityVersion(dir);
      // Das Spiel hat sich selbst aktualisiert
      if (disk && saved.disk && disk !== saved.disk) return { ...saved, dir, version: disk, tag: `v${disk}`, disk };
      return { ...saved, dir };
    }
    if (g.local) {
      const at = expand(g.local);
      if (await exists(at)) {
        const version = (await fsp.readFile(path.join(at, 'version.txt'), 'utf8').catch(() => '')).trim();
        return { dir: at, local: true, version: version || 'eigener Build', tag: null };
      }
    }
    return null;
  }

  async adoptable(g) {
    const a = g.adopt;
    if (!a) return null;
    let dir = a.dir && expand(a.dir);
    if (a.ini) dir = (await fsp.readFile(expand(a.ini), 'utf8').catch(() => '')).split('\n').find((l) => l.startsWith(a.key + '='))?.slice(a.key.length + 1).trim();
    return dir && await exists(path.join(dir, formats[g.format].stateFile)) ? dir : null;
  }

  /** Spiele mit eigenem Launcher: Der installiert, wir lesen seinen Stand und starten das Spiel. */
  async installedExternal(g) {
    const s = await readJson(expand(g.external.state), null);
    const dir = s?.[g.external.dirKey];
    g.canLaunchOwn = await exists(expand(g.external.launcher));
    if (s?.[g.external.versionKey] && dir) {
      const game = path.join(dir, g.external.sub ?? '');
      if (await exists(path.join(game, g.external.exec))) return { dir: game, version: s[g.external.versionKey], tag: s[g.external.versionKey], exec: g.external.exec, foreign: true };
    }
    return null;
  }

  // ---------------------------------------------------------------- Was gibt es Neues?

  async refresh({ force = false } = {}) {
    if (this.refreshing) return this.refreshing;
    return this.refreshing = (async () => {
      this.emit('change');
      try {
        await this.discover(force).catch((e) => { this.discoverError = e.message; });
        await Promise.all([...this.games.values()].map((g) => this.check(g, force)));
        this.checkedAt = Date.now();
      } finally { this.refreshing = null; this.emit('change'); }
      if (this.settings.autoUpdate) for (const g of this.games.values()) if (this.view(g).status === 'update' && !g.external && !g.state.local && !(await this.running(g))) this.enqueue(g.id, 'update').catch(() => {});
    })();
  }

  async check(g, force) {
    if (!this.active || this.active.id !== g.id) await this.inspect(g);
    if (g.web || !g.repo) return;
    try {
      g.release = await this.gh.latest(g.repo, { force });
      g.error = null;
      g.next = null;
      if (!g.release) return;
      for (const a of g.release.assets) a.private = !!g.private;
      const target = this.target(g);
      g.assets = g.format || g.external ? null : target && archive.pick(g.release.assets, target, g.asset);
      // Manche Programme erscheinen nicht für jedes System in jeder Version
      if (g.older && target && !g.assets) for (const r of await this.gh.api(`repos/${g.repo}/releases?per_page=10`, { force }) ?? []) {
        const found = !r.draft && !r.prerelease && archive.pick(r.assets, target, g.asset);
        if (found) { g.release = r; g.assets = found; break; }
      }
      if (g.format && this.supported(g)) {
        const raw = await this.manifest(g);
        g.next = raw && parse(g.format, raw);
      }
    } catch (e) { g.error = e instanceof UserError ? e.message : `Die Versionsprüfung ist fehlgeschlagen (${e.message}).`; }
  }

  supported(g) { return !g.platforms || g.platforms.includes(this.platform); }
  /** Plattform, deren Build geladen wird. Reine Windows-Spiele laufen unter Linux nur, wenn das ausdrücklich erlaubt ist. */
  target(g) { return g.windowsOnly && this.platform !== 'win32' ? (g.wine && run.findWine() ? 'win32' : null) : this.platform; }

  async manifest(g) {
    const name = formats[g.format].asset(g.release.tag_name);
    const asset = g.release.assets.find((a) => a.name === name);
    if (!asset) return null;
    const file = path.join(this.config, 'cache', `manifest-${g.id}-${asset.id}`);
    const old = await fsp.readFile(file).catch(() => null);
    if (old) return old;
    const raw = await this.gh.bytes(asset);
    await writeFile(file, raw);
    return raw;
  }

  /**
   * Sucht in den eigenen Konten nach Spielen, die noch nicht in der Liste stehen.
   * Aufgenommen wird ein Repo mit dem Topic "game" oder mit einem Release, in dem wirklich ein Spiel steckt.
   */
  async discover(force) {
    this.discoverError = null;
    const seen = await readJson(path.join(this.config, 'scanned.json'), {});
    const found = await readJson(path.join(this.config, 'found.json'), []);
    const others = [];
    for (const owner of this.catalog.accounts) {
      const repos = await this.gh.api(`users/${owner}/repos?per_page=100&sort=pushed`, { force }) ?? [];
      await Promise.all(repos.map(async (r) => {
        if (r.fork || r.archived || r.private || r.full_name.toLowerCase() === SELF) return;
        if ([...this.games.values()].some((g) => g.repo?.toLowerCase() === r.full_name.toLowerCase() && !g.found)) return;
        const tagged = (r.topics ?? []).some((t) => GAME_TOPICS.has(t));
        const stamp = `${r.pushed_at}|${r.updated_at}|${tagged}`;
        let hit = seen[r.full_name];
        // Ein neues Release ändert den Zeitstempel des Repos nicht immer, deshalb gilt "kein Spiel" nur kurz
        if (force || !hit || hit.stamp !== stamp || Date.now() - hit.at > (hit.game ? DAY : (await this.gh.token()) ? HOUR / 3 : 2 * HOUR)) {
          const rel = await this.gh.newest(r.full_name, { force });
          const builds = rel?.assets.filter((a) => archive.ARCHIVE.test(a.name) && !archive.NOT_A_GAME.test(a.name)) ?? [];
          let game = tagged, sure = true;
          for (const a of builds.filter((x) => /\.zip$/i.test(x.name)).slice(0, 2)) if (!game) game = archive.looksLikeGame(await archive.peek(this.gh, a).catch(() => { sure = false; return []; }));
          const web = !builds.length && tagged && r.has_pages ? r.homepage || `https://${owner}.github.io/${r.name}/` : null;
          hit = { stamp, at: Date.now(), game: game && (builds.length > 0 || !!web || tagged), web, files: builds.length > 0 || !!rel?.assets.some((a) => /\.(exe|appimage|deb)$/i.test(a.name)) };
          if (sure || game) seen[r.full_name] = hit; else delete seen[r.full_name];
        }
        if (hit.game) {
          const meta = await this.meta(r);
          const entry = { id: slug(r.name), title: pretty(r.name), about: r.description ?? '', repo: r.full_name, ...(hit.web && { web: hit.web }), ...meta, found: true };
          const g = this.define(entry);
          if (g) { const i = found.findIndex((f) => f.repo === r.full_name); if (i < 0) found.push(entry); else found[i] = entry; }
        } else if (hit.files) others.push({ repo: r.full_name, title: pretty(r.name), about: r.description ?? '' });
      }));
    }
    this.others = others.sort((x, y) => x.repo.localeCompare(y.repo));
    await writeJson(path.join(this.config, 'scanned.json'), seen);
    await writeJson(path.join(this.config, 'found.json'), found);
  }

  /** Freiwillige Angaben aus der game.json eines Repos. Nur bekannte Felder werden übernommen. */
  async meta(r) {
    const raw = await this.gh.file(r.full_name, 'game.json');
    let m; try { m = JSON.parse(raw); } catch { /* ohne game.json reicht das Bild aus der README */ }
    if (!m || typeof m !== 'object') m = {};
    const out = {};
    if (m.kind === 'app') out.kind = 'app';
    if (typeof m.color === 'string' && /^#[0-9a-f]{6}$/i.test(m.color)) out.color = m.color;
    if (typeof m.title === 'string') out.title = m.title.slice(0, 80);
    if (typeof m.about === 'string') out.about = m.about.slice(0, 400);
    if (Array.isArray(m.tags)) out.tags = m.tags.filter((t) => typeof t === 'string').slice(0, 4).map((t) => t.slice(0, 30));
    if (typeof m.asset === 'string') try { new RegExp(m.asset); out.asset = m.asset; } catch { /* ungültig */ }
    if (m.windowsOnly === true) out.windowsOnly = true;
    if (m.exec && typeof m.exec === 'object') out.exec = Object.fromEntries(Object.entries(m.exec).filter(([, v]) => typeof v === 'string'));
    if (typeof m.web === 'string' && /^https:\/\//.test(m.web)) out.web = m.web;
    const cover = await this.cover(r, m.cover);
    if (cover) out.cover = cover;
    return out;
  }

  /** Lädt das Bild eines Repos: das aus der game.json, sonst das erste eigene Bild aus der README. */
  async cover(r, name) {
    const fine = (s) => typeof s === 'string' && /^[\w./ -]+\.(jpe?g|png|webp)$/i.test(s) && !s.includes('..');
    if (name === undefined) {
      const text = String(await this.gh.file(r.full_name, 'README.md') ?? '');
      name = [...text.matchAll(/!\[[^\]]*\]\(\s*<?([^)\s>]+)|<img[^>]+src=["']([^"']+)/gi)].map((x) => (x[1] ?? x[2]).replace(/^\.?\//, '')).find((s) => fine(s) && !/icon|logo|badge/i.test(s));
    }
    if (!fine(name)) return null;
    const file = path.join(this.config, 'covers', slug(r.full_name) + path.extname(name).toLowerCase());
    const img = await this.gh.file(r.full_name, name.split('/').map(encodeURIComponent).join('/'));
    if (img && img.length < 15e6) { await writeFile(file, img); return file; }
    return await exists(file) ? file : null;
  }

  // ---------------------------------------------------------------- Ansicht für die Oberfläche

  view(g) {
    const job = this.jobs.find((j) => j.id === g.id);
    const s = g.state, rel = g.release;
    const canGet = !g.external && !g.command && this.supported(g) && (g.format ? !!g.next : !!g.assets);
    const latest = g.format ? g.next?.version : rel?.tag_name;
    let status = 'missing';
    if (g.web) status = 'web';
    else if (s) status = latest && s.tag !== latest && (canGet || g.external) ? 'update' : 'ready';
    else if (g.external) status = g.canLaunchOwn ? 'missing' : 'unavailable';
    else if (canGet) status = 'missing';
    else if (g.command) status = 'unavailable';
    else if (rel && g.setup?.includes(this.platform)) status = 'setup';
    else if (g.error) status = 'error';
    else if (rel) status = 'unavailable';
    else status = this.checkedAt ? 'coming' : 'loading';
    let size = null;
    if (canGet && (status === 'missing' || status === 'update')) size = g.format ? blocks.cost(g.next, s?.manifest) : g.assets.reduce((n, a) => n + a.size, 0);
    return {
      id: g.id, kind: g.kind === 'app' ? 'app' : 'game', color: g.color ?? null, focus: g.focus ?? null, icon: g.icon ? expand(g.icon) : null, title: g.title, about: g.about, tags: g.tags, repo: g.repo, art: g.art ?? null, cover: g.cover ? expand(g.cover) : null, shot: g.shot ? expand(g.shot) : null, shots: (g.shots ?? []).map(expand),
      own: this.settings.ownPictures[g.id] ?? null, pick: this.settings.pictures[g.id] ?? null, web: g.web ?? null,
      status, size, version: s?.version ?? null, latest: latest ?? null, error: g.error, found: !!g.found, added: !!g.added,
      releaseName: rel?.name || rel?.tag_name || null, notes: rel?.body ?? '', publishedAt: rel?.published_at ?? null, prerelease: !!rel?.prerelease,
      local: !!s?.local, command: !!g.command, adopted: !!s?.adopted, foreign: !!g.external, dir: s && !s.shared ? s.dir : null, canGet,
      windowsOnly: !!g.windowsOnly && this.platform !== 'win32', linuxOnly: !this.supported(g) && !!g.platforms?.includes('linux'), viaWine: this.target(g) === 'win32' && this.platform !== 'win32',
      running: !!g.running, paused: !!g.paused, hidden: this.settings.hidden.includes(g.id),
      seconds: this.play[g.id]?.seconds ?? 0, lastPlayed: this.play[g.id]?.last ?? null,
      job: job ? { kind: job.kind, active: job === this.active, ...job.progress } : null,
    };
  }

  snapshot() {
    return {
      games: [...this.games.values()].map((g) => this.view(g)), refreshing: !!this.refreshing, checkedAt: this.checkedAt ?? null,
      offline: this.gh.offline, others: this.others, settings: this.settings, discoverError: this.discoverError ?? null,
    };
  }

  // ---------------------------------------------------------------- Aufträge: immer einer nach dem anderen

  enqueue(id, kind) {
    const g = this.get(id);
    const old = this.jobs.find((j) => j.id === id);
    if (old) return old.promise;
    const job = { id, kind, stop: new AbortController(), progress: { phase: 'wait', done: 0, total: 0, speed: 0 } };
    g.paused = false; g.error = null;
    job.promise = new Promise((ok, no) => { job.ok = ok; job.no = no; });
    job.promise.catch(() => {});
    this.jobs.push(job);
    this.emit('change');
    this.pump();
    return job.promise;
  }

  pause(id) {
    const job = this.jobs.find((j) => j.id === id);
    if (!job || job.progress.phase === 'finish') return;
    this.get(id).paused = true;
    if (job !== this.active) { this.jobs.splice(this.jobs.indexOf(job), 1); job.no(new UserError('Angehalten.')); this.emit('change'); }
    job.stop.abort(new UserError('Angehalten.'));
  }

  async pump() {
    if (this.active || !this.jobs.length) return;
    const job = this.active = this.jobs[0], g = this.get(job.id);
    let mark = { t: Date.now(), n: null }, told = 0;
    const onProgress = (p) => {
      const now = Date.now(), last = job.progress;
      let speed = last.speed;
      if (p.phase !== last.phase || mark.n === null) { mark = { t: now, n: p.done }; speed = 0; }
      else if (now - mark.t > 1000) { const v = Math.max(0, (p.done - mark.n) / (now - mark.t) * 1000); speed = speed ? speed * 0.6 + v * 0.4 : v; mark = { t: now, n: p.done }; }
      job.progress = { ...p, speed };
      if (now - told > 100 || p.phase !== last.phase) { told = now; this.emit('progress', { id: job.id, ...job.progress }); }
    };
    let broke = null;
    try {
      if (await this.running(g)) fail(`${g.title} läuft gerade. Bitte zuerst das Spiel beenden.`);
      if (job.kind === 'uninstall') await this.remove(g); else await this.fetchGame(g, job, onProgress);
    } catch (e) {
      broke = e;
      if (!job.stop.signal.aborted) g.error = e instanceof UserError ? e.message : e.code === 'EACCES' || e.code === 'EPERM' ? `Kein Schreibzugriff: ${e.path ?? ''}` : `Unerwarteter Fehler: ${e.message}`;
    }
    const error = g.error;
    this.jobs.splice(this.jobs.indexOf(job), 1);
    this.active = null;
    await this.inspect(g).catch(() => {});
    g.error = error;
    if (broke) job.no(broke); else job.ok();
    this.emit('change');
    this.pump();
  }

  async fetchGame(g, job, onProgress) {
    const signal = job.stop.signal, home = this.home(g);
    if (!g.release || (!g.next && !g.assets)) await this.check(g, false);
    if (!g.next && !g.assets) fail(g.error ?? 'Für dieses System gibt es noch keinen Download.');
    await fsp.mkdir(home, { recursive: true });
    if (g.format) {
      const dir = (!g.state?.local && g.state?.dir) || path.join(home, 'game'), next = g.next, raw = await this.manifest(g);
      await blocks.apply({
        next, old: g.state?.manifest ?? null, dir, repair: job.kind === 'repair', signal, onProgress,
        open: (p, from, to, s) => this.gh.open(this.gh.packAsset(g.repo, ...next.packs[p]), { from, to, signal: s }),
        finish: async () => {
          await writeFile(path.join(dir, formats[g.format].stateFile), raw);
          await writeJson(path.join(home, 'state.json'), { id: g.id, dir, at: Date.now() });
        },
      });
      return;
    }
    const target = this.target(g), release = g.release;
    await archive.install({
      gh: this.gh, assets: g.assets, home, cache: path.join(this.settings.library, '.downloads'), oldFiles: g.state?.local ? null : g.state?.files, signal, onProgress,
      finish: async (files) => {
        const dir = path.join(home, 'game');
        const exec = g.exec?.[target] ?? await run.detectExec(dir, target, g.title);
        if (!exec || !(await exists(inside(dir, exec)))) fail('In diesem Download wurde kein startbares Programm gefunden.');
        await writeJson(path.join(home, 'state.json'), { id: g.id, tag: release.tag_name, version: release.tag_name, platform: target, exec, disk: await run.unityVersion(dir), files, at: Date.now() });
      },
    });
  }

  /** Entfernt nur, was der Launcher installiert hat. Eigene Dateien im Spielordner bleiben liegen. */
  async remove(g) {
    const s = g.state;
    if (!s || s.local || s.foreign) fail('Dieses Spiel wurde nicht mit dem Game Launcher installiert.');
    const files = s.manifest ? s.manifest.files.map((f) => f.path) : s.files;
    const dirs = new Set();
    for (const rel of files) {
      await fsp.rm(inside(s.dir, rel), { force: true });
      for (let d = path.posix.dirname(rel); d !== '.'; d = path.posix.dirname(d)) dirs.add(d);
    }
    for (const d of [...dirs].sort((a, b) => b.length - a.length)) await fsp.rmdir(path.join(s.dir, d)).catch(() => {});
    if (g.format) await fsp.rm(path.join(s.dir, formats[g.format].stateFile), { force: true });
    await fsp.rm(path.join(s.dir, blocks.WORK), { recursive: true, force: true });
    await fsp.rm(path.join(this.home(g), 'state.json'), { force: true });
    await fsp.rmdir(s.dir).catch(() => {});
    await fsp.rmdir(this.home(g)).catch(() => {});
  }

  // ---------------------------------------------------------------- Spielen

  async running(g) { return this.children.has(g.id) || (g.state && !g.state.shared ? run.isRunning(g.state.dir, g.state.platform === 'win32') : false); }

  /** Sieht nach, welche Spiele laufen, auch solche, die nicht von hier gestartet wurden. */
  async watch() {
    let changed = false;
    for (const g of this.games.values()) { const r = await this.running(g); if (r !== !!g.running) { g.running = r; changed = true; } }
    if (changed) this.emit('change');
  }

  async start(id) {
    const g = this.get(id);
    if (g.web) return { open: g.web };
    if (!g.state) fail('Das Spiel ist noch nicht installiert.');
    if (this.active?.id === id) fail('Das Spiel wird gerade aktualisiert.');
    if (await this.running(g)) fail(`${g.title} läuft schon.`);
    this.killed.delete(id);
    const s = g.state, target = s.platform ?? this.platform;
    const exec = s.exec ?? g.exec?.[target] ?? await run.detectExec(s.dir, target, g.title);
    if (!exec) fail('In diesem Ordner wurde kein startbares Programm gefunden.');
    const wine = target === 'win32' && this.platform !== 'win32' ? run.findWine() ?? fail('Für dieses Windows-Spiel fehlt Wine.') : null;
    const log = path.join(this.config, 'logs', `${id}.log`);
    g.error = null;
    this.children.set(id, null);
    try {
      const child = await run.start({
        dir: s.dir, exec, log, wine, prefix: path.join(this.home(g), 'wine'),
        onExit: async ({ code, sig, seconds }) => {
          this.children.delete(id);
          const p = this.play[id] ?? { seconds: 0 };
          this.play[id] = { seconds: p.seconds + seconds, last: Date.now() };
          if (seconds < 15 && (sig || code) && !this.killed.delete(id)) g.error = `Das Spiel wurde sofort wieder beendet (${sig ?? `Code ${code}`}). Das Protokoll zeigt, warum.`;
          g.running = await this.running(g);
          await writeJson(path.join(this.config, 'playtime.json'), this.play).catch(() => {});
          await this.inspect(g).catch(() => {});
          this.emit('change');
        },
      });
      if (this.children.has(id)) this.children.set(id, child.pid);
    } catch (e) { this.children.delete(id); throw e; }
    this.play[id] = { seconds: this.play[id]?.seconds ?? 0, last: Date.now() };
    g.running = true;
    this.emit('change');
    return { started: true };
  }

  /** Für Spiele, die sich nicht mehr selbst beenden. */
  async kill(id) {
    const g = this.get(id);
    if (!g.state || !(await this.running(g))) return;
    if (this.children.has(id)) this.killed.add(id);
    await run.kill(g.state.shared ? null : g.state.dir, g.state.platform === 'win32', this.children.get(id));
    await new Promise((ok) => setTimeout(ok, 400));
    await this.watch();
  }

  /** Öffnet den eigenen Launcher eines Spiels, das nur der aktualisieren kann. */
  async openOwn(id) {
    const g = this.get(id);
    if (!g.external) fail('Dieses Spiel hat keinen eigenen Launcher.');
    const at = expand(g.external.launcher);
    await run.start({ dir: path.dirname(at), exec: path.basename(at), log: path.join(this.config, 'logs', `${id}-launcher.log`), onExit: async () => { await this.check(g, false); this.emit('change'); } });
  }

  // ---------------------------------------------------------------- Einstellungen

  async set(change) {
    const allowed = ['library', 'autoUpdate', 'useLogin', 'hidden', 'added', 'pictures', 'ownPictures'];
    for (const [k, v] of Object.entries(change)) if (allowed.includes(k)) this.settings[k] = v;
    await writeJson(path.join(this.config, 'settings.json'), this.settings);
    if ('useLogin' in change) { this.gh.useLogin = this.settings.useLogin; this.gh.tokenJob = null; }
    if ('library' in change) for (const g of this.games.values()) await this.inspect(g);
    this.emit('change');
  }

  async add(repo) {
    repo = String(repo).trim().replace(/^https?:\/\/(www\.)?github\.com\//i, '').replace(/\.git$/, '').split('/').slice(0, 2).join('/');
    if (!REPO.test(repo)) fail('Bitte die Adresse des Repos angeben, zum Beispiel name/mein-spiel.');
    if ([...this.games.values()].some((g) => g.repo?.toLowerCase() === repo.toLowerCase())) fail('Dieses Spiel ist schon in der Liste.');
    const r = await this.gh.api(`repos/${repo}`, { force: true });
    if (!r) fail('Dieses Repo gibt es nicht, oder dein GitHub-Login darf es nicht sehen.');
    const g = this.define({ id: slug(r.full_name), title: pretty(r.name), about: r.description ?? '', repo: r.full_name, private: r.private, added: true, ...(r.private ? {} : await this.meta(r)) });
    await this.set({ added: [...this.settings.added, r.full_name] });
    this.others = this.others.filter((o) => o.repo !== r.full_name);
    await this.check(g, true);
    this.emit('change');
    return g.id;
  }

  async drop(id) {
    const g = this.get(id);
    if (!g.added) fail('Dieses Spiel lässt sich nur ausblenden.');
    if (g.state && !g.state.local) fail('Bitte das Spiel zuerst deinstallieren.');
    this.games.delete(id);
    await this.set({ added: this.settings.added.filter((r) => r.toLowerCase() !== g.repo.toLowerCase()) });
  }
}

module.exports = { Library, DEFAULTS, pretty, slug, walk };
