// Minimal in-memory Firebase RTDB REST server for tests: GET/PUT/PATCH/DELETE, shallow, ETag + if-match (412).
const http = require('http');
module.exports = function fakeRtdb() {
  let root = null;
  const seg = u => decodeURIComponent(u.pathname).replace(/\.json$/, '').split('/').filter(Boolean);
  const get = p => p.reduce((n, k) => (n && typeof n === 'object' ? n[k] : undefined), root) ?? null;
  const set = (p, v) => {
    if (!p.length) { root = v; return; }
    if (!root || typeof root !== 'object') root = {};
    let n = root;
    for (const k of p.slice(0, -1)) n = (n[k] && typeof n[k] === 'object') ? n[k] : (n[k] = {});
    if (v === null) delete n[p.at(-1)]; else n[p.at(-1)] = v;
  };
  const etag = p => 'etag-' + Buffer.from(JSON.stringify(get(p))).toString('base64').slice(0, 24);
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x'), p = seg(u);
    let body = ''; for await (const c of req) body += c;
    const out = (code, v, h = {}) => { res.writeHead(code, { 'content-type': 'application/json', ...h }); res.end(JSON.stringify(v)); };
    if (req.method === 'GET') {
      let v = get(p);
      if (u.searchParams.get('shallow') === 'true' && v && typeof v === 'object') v = Object.fromEntries(Object.keys(v).map(k => [k, true]));
      return out(200, v, req.headers['x-firebase-etag'] ? { etag: etag(p) } : {});
    }
    if (req.method === 'PUT') {
      if (req.headers['if-match'] && req.headers['if-match'] !== etag(p)) return out(412, get(p));
      set(p, JSON.parse(body)); return out(200, get(p));
    }
    if (req.method === 'PATCH') { const cur = get(p) || {}; set(p, { ...cur, ...JSON.parse(body) }); return out(200, JSON.parse(body)); }
    if (req.method === 'DELETE') { set(p, null); return out(200, null); }
    out(405, null);
  });
  return { server, put: (path, v) => set(path.split('/'), v), get: path => get(path.split('/')) };
};
