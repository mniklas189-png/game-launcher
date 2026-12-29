'use strict';
const path = require('node:path');
const { execFile } = require('node:child_process');
const { UserError, fail, readJson, writeJson, sha256, sleep } = require('./util');

const AGENT = 'game-launcher';
const REPO = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/;
const FRESH = 5 * 60e3;

/** Lesender Zugriff auf GitHub-Releases. Öffentliche Spiele brauchen kein Login. */
class GitHub {
  constructor({ cacheDir, api = 'https://api.github.com', web = 'https://github.com', raw = 'https://raw.githubusercontent.com', useLogin = true }) {
    Object.assign(this, { cacheDir, base: api, web, raw, useLogin });
    this.offline = false;
    this.links = new Map();
  }

  /** Das Token des Programms "gh", falls es angemeldet ist. Es bleibt nur im Speicher. */
  token() {
    if (!this.useLogin) return Promise.resolve('');
    return this.tokenJob ??= new Promise((ok) => execFile('gh', ['auth', 'token', '--hostname', 'github.com'], { timeout: 5000, windowsHide: true }, (e, out) => ok(e ? '' : out.trim())));
  }

  async headers(extra) {
    const t = await this.token();
    return { 'User-Agent': AGENT, ...(t && { Authorization: `Bearer ${t}` }), ...extra };
  }

  /** API-Antwort mit Zwischenspeicher. Ohne Netz oder bei Limit gilt der letzte bekannte Stand. 404 ergibt null. */
  async api(route, { force = false, maxAge = FRESH } = {}) {
    const who = (await this.token()) ? 'login' : 'anon';
    const file = path.join(this.cacheDir, sha256(who + this.base + route).slice(0, 32) + '.json');
    const old = await readJson(file, null);
    if (old && !force && Date.now() - old.at < maxAge) return old.data;
    let r;
    try {
      r = await fetch(`${this.base}/${route}`, {
        headers: await this.headers({ Accept: 'application/vnd.github+json', ...(old?.etag && { 'If-None-Match': old.etag }) }),
        signal: AbortSignal.timeout(15000),
      });
      this.offline = false;
    } catch {
      this.offline = true;
      if (old) return old.data;
      throw new UserError('Keine Verbindung zu GitHub.');
    }
    if (r.status === 304) { await writeJson(file, { ...old, at: Date.now() }); return old.data; }
    if (r.status === 404 || r.status === 451) { await writeJson(file, { at: Date.now(), data: null }); return null; }
    if (!r.ok) {
      if (old) return old.data;
      if (r.status === 401) fail('GitHub lehnt das gespeicherte Login ab. Bitte "gh auth login" neu ausführen.');
      if (r.status === 403 || r.status === 429) fail('GitHub begrenzt gerade die Anfragen. Bitte später noch einmal versuchen.');
      fail(`GitHub antwortet mit Fehler ${r.status}.`);
    }
    const data = await r.json();
    await writeJson(file, { at: Date.now(), etag: r.headers.get('etag'), data });
    return data;
  }

  /** Neueste stabile Version. Eine Vorabversion zählt nur, wenn es noch keine stabile gibt. */
  async latest(repo, opt) {
    const stable = await this.api(`repos/${repo}/releases/latest`, opt);
    if (stable) return stable;
    const list = await this.api(`repos/${repo}/releases?per_page=5`, opt);
    return list?.find((r) => !r.draft) ?? null;
  }

  /** Wie latest, aber mit nur einer Anfrage. Für die Suche über viele Repos. */
  async newest(repo, opt) {
    const list = (await this.api(`repos/${repo}/releases?per_page=5`, opt))?.filter((r) => !r.draft) ?? [];
    return list.find((r) => !r.prerelease) ?? list[0] ?? null;
  }

  /** Datei aus dem Repo selbst (game.json, Bilder), null wenn es sie nicht gibt. */
  async file(repo, name, isPrivate = false) {
    try {
      const url = isPrivate ? `${this.base}/repos/${repo}/contents/${name}` : `${this.raw}/${repo}/HEAD/${name}`;
      const headers = isPrivate ? await this.headers({ Accept: 'application/vnd.github.raw' }) : { 'User-Agent': AGENT };
      const r = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
      return r.ok ? Buffer.from(await r.arrayBuffer()) : null;
    } catch { return null; }
  }

  /** Öffnet ein Asset. Private Repos gehen über die API; GitHub leitet dann ohne Token weiter. */
  async open(asset, { from, to, signal } = {}) {
    const direct = !asset.private;
    const headers = direct ? { 'User-Agent': AGENT } : await this.headers({ Accept: 'application/octet-stream' });
    if (from !== undefined) headers.Range = `bytes=${from}-${to ?? ''}`;
    const r = await fetch(direct ? asset.browser_download_url : asset.url, { headers, signal });
    if (!r.ok) { await r.body?.cancel(); throw new Error(`Download-Fehler ${r.status}`); }
    return r;
  }

  packAsset(repo, tag, name) {
    return { name, browser_download_url: `${this.web}/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(name)}` };
  }

  async bytes(asset, signal) {
    for (let n = 0; ; n++) {
      try {
        const data = Buffer.from(await (await this.open(asset, { signal })).arrayBuffer());
        if (asset.digest?.startsWith('sha256:') && sha256(data) !== asset.digest.slice(7)) throw new Error('Prüfsumme falsch');
        return data;
      } catch (e) {
        if (signal?.aborted || n >= 2) throw e;
        await sleep(800 * (n + 1), signal);
      }
    }
  }
}

module.exports = { GitHub, REPO };
