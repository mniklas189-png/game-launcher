'use strict';
/** Kleiner GitHub-Nachbau auf localhost: Repos, Releases, Downloads mit Teilbereichen und einstellbaren Störungen. */
const http = require('node:http');
const crypto = require('node:crypto');
const zlib = require('node:zlib');

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

/** Schreibt ein ZIP. files: { pfad: inhalt } */
function zip(files) {
  const parts = [], dir = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text), z = zlib.deflateRawSync(data), n = Buffer.from(name), crc = zlib.crc32(data);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(8, 8); h.writeUInt32LE(crc, 14); h.writeUInt32LE(z.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(8, 10); c.writeUInt32LE(crc, 16); c.writeUInt32LE(z.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    parts.push(h, n, z); dir.push(c, n); at += 30 + n.length + z.length;
  }
  const d = Buffer.concat(dir), e = Buffer.alloc(22), count = Object.keys(files).length;
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(count, 8); e.writeUInt16LE(count, 10); e.writeUInt32LE(d.length, 12); e.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, d, e]);
}

async function fake() {
  const repos = {}, stat = { hits: [], sent: 0 };
  const f = { repos, stat, down: false, cut: 0, slow: 0, spoil: null };
  let id = 1, base;
  f.repo = (full, extra = {}) => repos[full] = { full_name: full, name: full.split('/')[1], description: '', pushed_at: '1', updated_at: '1', topics: [], fork: false, archived: false, private: false, has_pages: false, files: {}, releases: [], ...extra };
  f.release = (full, tag, assets, extra = {}) => {
    const r = { tag_name: tag, name: tag, body: 'Neu in ' + tag, draft: false, prerelease: false, published_at: '2026-12-01T00:00:00Z', data: assets, ...extra };
    r.assets = Object.entries(assets).map(([name, d]) => ({ id: id++, name, size: d.length, digest: 'sha256:' + sha(d), state: 'uploaded', browser_download_url: `${base}/${full}/releases/download/${tag}/${name}` }));
    repos[full].releases.unshift(r);
    return r;
  };
  const server = http.createServer((q, s) => {
    const url = decodeURIComponent(q.url.split('?')[0]);
    stat.hits.push(url);
    if (f.down) return q.socket.destroy();
    const json = (v) => { s.writeHead(v ? 200 : 404, { 'Content-Type': 'application/json' }); s.end(JSON.stringify(v ?? {}, (k, x) => k === 'data' || k === 'files' ? undefined : x)); };
    let m;
    if ((m = url.match(/^\/users\/([^/]+)\/repos$/))) return json(Object.values(repos).filter((r) => r.full_name.startsWith(m[1] + '/')));
    if ((m = url.match(/^\/repos\/([^/]+\/[^/]+)\/releases\/latest$/))) return json(repos[m[1]]?.releases.find((r) => !r.prerelease));
    if ((m = url.match(/^\/repos\/([^/]+\/[^/]+)\/releases$/))) return json(repos[m[1]]?.releases);
    if ((m = url.match(/^\/repos\/([^/]+\/[^/]+)$/))) return json(repos[m[1]]);
    if ((m = url.match(/^\/raw\/([^/]+\/[^/]+)\/HEAD\/(.+)$/))) { const d = repos[m[1]]?.files[m[2]]; s.writeHead(d ? 200 : 404); return s.end(d); }
    if ((m = url.match(/^\/([^/]+\/[^/]+)\/releases\/download\/([^/]+)\/(.+)$/))) {
      let d = repos[m[1]]?.releases.find((r) => r.tag_name === m[2])?.data[m[3]];
      if (!d) { s.writeHead(404); return s.end(); }
      if (f.spoil && f.spoil.test(m[3])) { d = Buffer.from(d); for (let i = 0; i < d.length; i += 50) d[i] ^= 0x55; }
      const r = q.headers.range?.match(/bytes=(\d+)-(\d*)/);
      let a = 0, z = d.length;
      if (r) { a = +r[1]; z = r[2] ? Math.min(+r[2] + 1, d.length) : d.length; }
      s.writeHead(r ? 206 : 200, { 'Content-Length': z - a });
      if (f.cut > 0) { f.cut--; const half = d.subarray(a, a + ((z - a) >> 1)); stat.sent += half.length; s.write(half, () => setTimeout(() => s.destroy(), 20)); return; }
      stat.sent += z - a;
      if (f.slow) { let p = a; const go = () => { if (s.destroyed) return; if (p >= z) return s.end(); s.write(d.subarray(p, p = Math.min(z, p + 65536))); setTimeout(go, f.slow); }; return go(); }
      return s.end(d.subarray(a, z));
    }
    json(null);
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  base = f.base = `http://127.0.0.1:${server.address().port}`;
  f.github = { api: base, web: base, raw: base + '/raw', useLogin: false };
  f.close = () => { server.closeAllConnections(); server.close(); };
  return f;
}

module.exports = { fake, zip, sha };
