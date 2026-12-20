class HttpError extends Error {
  constructor(status, msg) { super(msg); this.status = status; }
}

const origins = () => (process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim().replace(/\/$/, '')).filter(Boolean);

// CORS: only listed websites may call this API from a browser. Tokens go in the Authorization header, never cookies.
function cors(req, res) {
  const o = req.headers.origin;
  if (o && origins().includes(o)) {
    res.setHeader('Access-Control-Allow-Origin', o);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Gateway-Secret');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Max-Age', '86400');
  }
  return !o || origins().includes(o);
}

const send = (res, status, body) => res.status(status).json(body);

const ip = req => String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim();
const bearer = req => (String(req.headers.authorization || '').match(/^Bearer (.+)$/) || [])[1];

// Raw request body as text (Vercel may or may not have parsed it already).
async function rawBody(req, max = 4 * 1024 * 1024) {
  if (typeof req.body === 'string') return req.body;
  if (Buffer.isBuffer(req.body)) return req.body.toString();
  if (req.body && typeof req.body === 'object') return JSON.stringify(req.body);
  let n = 0; const chunks = [];
  for await (const c of req) { n += c.length; if (n > max) throw new HttpError(413, 'Body too large'); chunks.push(c); }
  return Buffer.concat(chunks).toString();
}
async function json(req) {
  const t = await rawBody(req);
  if (!t) return {};
  try { const v = JSON.parse(t); return v && typeof v === 'object' ? v : {}; } catch { throw new HttpError(400, 'Invalid JSON'); }
}

module.exports = { HttpError, cors, send, ip, bearer, rawBody, json };
