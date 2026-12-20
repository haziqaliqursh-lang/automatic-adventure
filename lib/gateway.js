// The WhatsApp gateway (wa.js on Hostiq) registers its current link in Firebase at gateway/<name>.
const db = require('./db');
const { HttpError } = require('./http');

const STALE_MS = 5 * 60 * 1000; // the gateway re-registers every minute

// https only, a real host name (no IPs, no localhost): *.trycloudflare.com or a host listed in GATEWAY_HOSTS.
function validUrl(u) {
  let x;
  try { x = new URL(u); } catch { return null; }
  const h = x.hostname.toLowerCase();
  const extra = (process.env.GATEWAY_HOSTS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  const ok = x.protocol === 'https:' && !x.username && (h.endsWith('.trycloudflare.com') || extra.includes(h));
  return ok ? x.origin : null;
}

async function current(name = 'main') {
  const g = await db.get(`gateway/${encodeURIComponent(name)}`);
  if (!g || !g.url || Date.now() - g.updatedAt > STALE_MS) throw new HttpError(503, 'WhatsApp gateway is offline.');
  if (g.state !== 'open') throw new HttpError(503, 'WhatsApp is not linked yet. Scan the QR in Hostiq.');
  return g;
}

async function send(to, text) {
  const g = await current();
  const r = await fetch(g.url + '/send', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-key': process.env.WA_GATEWAY_SECRET },
    body: JSON.stringify({ to, text }),
    signal: AbortSignal.timeout(20000),
  }).catch(() => null);
  if (!r) throw new HttpError(502, 'Could not reach the WhatsApp gateway.');
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new HttpError(r.status === 401 ? 502 : r.status, j.error || 'WhatsApp send failed.');
  return j;
}

module.exports = { validUrl, current, send, STALE_MS };
