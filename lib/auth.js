const crypto = require('crypto');

const secret = () => {
  const s = process.env.TOKEN_SECRET || '';
  if (s.length < 32) throw new Error('TOKEN_SECRET must be at least 32 characters');
  return s;
};
const hmac = body => crypto.createHmac('sha256', secret()).update(body).digest('base64url');

function sign(payload, ttlSec) {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Math.floor(Date.now() / 1000) + ttlSec })).toString('base64url');
  return body + '.' + hmac(body);
}

// Returns the payload, or null for a bad, tampered or expired token.
function verify(token) {
  const [body, sig] = String(token || '').split('.');
  if (!body || !sig || !safeEq(sig, hmac(body))) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    return p.exp > Date.now() / 1000 ? p : null;
  } catch { return null; }
}

// Constant-time string compare (hashes first so lengths never leak).
const safeEq = (a, b) => {
  const h = x => crypto.createHash('sha256').update(String(x)).digest();
  return crypto.timingSafeEqual(h(a), h(b));
};

module.exports = { sign, verify, safeEq };
