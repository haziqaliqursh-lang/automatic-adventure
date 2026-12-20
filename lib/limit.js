// Login lockout kept in Firebase (shared by every serverless instance).
const crypto = require('crypto');
const db = require('./db');

const MAX_FAILS = 5, LOCK_MS = 15 * 60 * 1000;
const keyOf = (...parts) => 'security/fails/' + crypto.createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 32);

async function locked(key) {
  const f = await db.get(key);
  return !!(f && f.until > Date.now());
}
async function fail(key) {
  const f = (await db.get(key)) || {};
  const n = f.until && f.until < Date.now() ? 1 : (f.n || 0) + 1;
  await db.put(key, { n, until: n >= MAX_FAILS ? Date.now() + LOCK_MS : 0 });
}
const clear = key => db.fb('DELETE', key);

module.exports = { keyOf, locked, fail, clear };
