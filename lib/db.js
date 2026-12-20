// Firebase Realtime Database over REST with a service-account token. Rules can stay "deny all":
// this server bypasses them, browsers never talk to Firebase directly.
let GoogleAuth; // loaded only when a service account is configured

let auth;
async function accessToken() {
  // No service account set = talk to Firebase with its URL only (works while your database rules allow it, as they do now).
  if (process.env.FB_NO_AUTH || !(process.env.FIREBASE_SERVICE_ACCOUNT || '').trim()) return null;
  if (!auth) {
    ({ GoogleAuth } = require('google-auth-library'));
    const raw = (process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
    const json = raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString();
    auth = new GoogleAuth({
      credentials: JSON.parse(json),
      scopes: ['https://www.googleapis.com/auth/firebase.database', 'https://www.googleapis.com/auth/userinfo.email'],
    });
  }
  return auth.getAccessToken(); // cached and refreshed by the library
}

async function fb(method, path, { query, body, headers } = {}) {
  const qs = new URLSearchParams(query || '');
  const t = await accessToken();
  if (t) qs.set('access_token', t);
  return fetch(`${process.env.FIREBASE_DB_URL.replace(/\/$/, '')}/${path}.json?${qs}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body,
    signal: AbortSignal.timeout(10000),
  });
}

async function get(path) {
  const r = await fb('GET', path);
  if (!r.ok) throw new Error('db-' + r.status);
  return r.json();
}
async function put(path, value) {
  const r = await fb('PUT', path, { body: JSON.stringify(value) });
  if (!r.ok) throw new Error('db-' + r.status);
}

// Child key names of a node (cheap: shallow).
async function keys(path) {
  const r = await fb('GET', path, { query: { shallow: 'true' } });
  if (!r.ok) throw new Error('db-' + r.status);
  return Object.keys((await r.json()) || {});
}

// Values written by the LIS are JSON strings inside JSON; the portal tolerates both.
const parse = v => { if (typeof v !== 'string') return v ?? null; try { return JSON.parse(v); } catch { return null; } };

// Atomic daily serial (replaces the LIS read-then-write counter, which two desks could race).
// Uses Firebase ETags: a write only succeeds if nobody changed the counter in between.
// Returns 1..999, or 0 when the day's limit is reached.
async function nextSerial(mmdd) {
  for (let i = 0; i < 12; i++) {
    const r = await fb('GET', `counters/${mmdd}`, { headers: { 'X-Firebase-ETag': 'true' } });
    if (!r.ok) throw new Error('db-' + r.status);
    const etag = r.headers.get('etag');
    const cur = await r.json();
    const n = (cur ? parseInt(cur, 10) || 0 : 0) + 1;
    if (n > 999) return 0;
    const w = await fb('PUT', `counters/${mmdd}`, { body: JSON.stringify(String(n)), headers: { 'if-match': etag } });
    if (w.status === 412) continue; // someone else took it, try again
    if (!w.ok) throw new Error('db-' + w.status);
    if (!(await get(`patients/${mmdd}${String(n).padStart(3, '0')}`))) return n; // skip numbers already used
  }
  throw new Error('serial-busy');
}

module.exports = { fb, get, put, keys, parse, nextSerial };
