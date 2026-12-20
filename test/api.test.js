const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fakeRtdb = require('./fake-rtdb');

const fake = fakeRtdb();
let base, rtdb;
const SECRET = 'g'.repeat(32);

test.before(async () => {
  await new Promise(r => fake.server.listen(0, r));
  Object.assign(process.env, {
    FB_NO_AUTH: '1', FIREBASE_DB_URL: `http://127.0.0.1:${fake.server.address().port}`,
    TOKEN_SECRET: 't'.repeat(40), STAFF_PASSWORD: 'staffpw-123', ADMIN_PASSWORD: 'adminpw-456',
    WA_GATEWAY_SECRET: SECRET, ALLOWED_ORIGINS: 'https://portal.example', PORTAL_URL: 'https://portal.example',
  });
  const handler = require('../api/index.js');
  const srv = http.createServer((req, res) => {
    res.status = c => { res.statusCode = c; return res; };
    res.json = o => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)); };
    res.send = s => res.end(s);
    handler(req, res);
  });
  await new Promise(r => srv.listen(0, r));
  base = `http://127.0.0.1:${srv.address().port}`;
  rtdb = fake;
  // patient 1208001 (value stored as a JSON string, like the LIS does)
  fake.put('patients/1208001', JSON.stringify({ id: '1208001', name: 'Ali', age: 30, gender: 'M', mobile: '03001234567', portalPassword: 'Ab-1234', balance: 0, tests: [{ name: 'CBC' }, { name: 'Blood Sugar' }] }));
  fake.put('patients/1208002', JSON.stringify({ id: '1208002', name: 'Sara', portalPassword: 'Zz-9999', tests: [{ name: 'CBC' }] }));
  fake.put('reports/1208001/cbc', JSON.stringify({ patientId: '1208001', published: true, rows: [1] }));
  fake.put('reports/1208001/blood_sugar', JSON.stringify({ patientId: '1208001', published: false }));
  fake.put('reports/1208002/cbc', JSON.stringify({ patientId: '1208002', published: true }));
  fake.put('publishedReports/1208001/cbc', true);
  fake.put('settings/appPassword', '"secret"');
});

const call = async (method, path, { body, token, headers } = {}) => {
  const r = await fetch(base + path, {
    method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}), ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => null) };
};

test('portal: wrong password rejected, lockout after 5, good login never returns the password', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await call('POST', '/api/portal/login', { body: { id: '1208002', password: 'bad' } })).status, 401);
  assert.equal((await call('POST', '/api/portal/login', { body: { id: '1208002', password: 'Zz-9999' } })).status, 429); // locked even with right password
  const ok = await call('POST', '/api/portal/login', { body: { id: '1208001', password: 'Ab1234' } }); // dash optional
  assert.equal(ok.status, 200);
  assert.ok(!JSON.stringify(ok.body).includes('Ab-1234'));
  assert.deepEqual(ok.body.tests, [{ name: 'CBC', ready: true }, { name: 'Blood Sugar', ready: false }]);
});

test('portal: only own, published reports', async () => {
  const { body: { token } } = await call('POST', '/api/portal/login', { body: { id: '1208001', password: 'Ab-1234' } });
  assert.equal((await call('GET', '/api/portal/report?test=CBC', { token })).status, 200);
  assert.equal((await call('GET', '/api/portal/report?test=Blood%20Sugar', { token })).status, 404); // unpublished
  assert.equal((await call('GET', '/api/portal/report?test=Hb', { token })).status, 404);          // not their test
  assert.equal((await call('GET', '/api/portal/report?test=CBC')).status, 401);
  assert.equal((await call('GET', '/api/portal/report?test=CBC', { token: token.slice(0, -2) + 'xx' })).status, 401); // tampered
});

test('portal: expired account refused', async () => {
  rtdb.put('patients/1208003', JSON.stringify({ id: '1208003', name: 'Old', portalPassword: 'Aa-1111', portalExpiresAt: '2020-01-01T00:00:00Z', tests: [] }));
  assert.equal((await call('POST', '/api/portal/login', { body: { id: '1208003', password: 'Aa-1111' } })).status, 403);
});

let staff, admin;
test('staff login, roles', async () => {
  assert.equal((await call('POST', '/api/staff/login', { body: { password: 'nope' } })).status, 401);
  staff = (await call('POST', '/api/staff/login', { body: { password: 'staffpw-123' } })).body.token;
  admin = (await call('POST', '/api/staff/login', { body: { password: 'adminpw-456' } })).body;
  assert.equal(admin.role, 'admin'); admin = admin.token;
});

test('db proxy: needs staff token, whitelist, admin-only paths, root shallow only', async () => {
  assert.equal((await call('GET', '/api/db/patients/1208001.json')).status, 401);
  const pat = await call('GET', '/api/db/patients/1208001.json', { token: staff });
  assert.equal(pat.status, 200);
  assert.equal((await call('GET', '/api/db/security/fails.json', { token: staff })).status, 403);
  assert.equal((await call('GET', '/api/db/settings/appPassword.json', { token: staff })).status, 200);
  assert.equal((await call('GET', '/api/db/settings.json', { token: staff })).status, 200);
  assert.equal((await call('GET', '/api/db/settings/labLogo.json', { token: staff })).status, 200);
  assert.equal((await call('GET', '/api/db/.json', { token: staff })).status, 403);
  assert.equal((await call('GET', '/api/db/.json?shallow=true', { token: staff })).status, 200);
  assert.equal((await call('GET', '/api/db/patients/..%2Fsecurity.json', { token: staff })).status, 400);
  const w = await call('PUT', '/api/db/misc/x.json', { token: staff, body: '"hello"' });
  assert.equal(w.status, 200);
  assert.equal(rtdb.get('misc/x'), 'hello');
  // a patient token must not work here
  const pt = (await call('POST', '/api/portal/login', { body: { id: '1208001', password: 'Ab-1234' } })).body.token;
  assert.equal((await call('GET', '/api/db/patients.json?shallow=true', { token: pt })).status, 401);
});

test('serial: unique under concurrency, skips existing, stops at 999', async () => {
  const rs = await Promise.all(Array.from({ length: 10 }, () => call('POST', '/api/staff/serial', { token: staff, body: { mmdd: '0301' } })));
  const ids = rs.map(r => r.body.serial).sort((a, b) => a - b);
  assert.deepEqual(ids, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  rtdb.put('counters/0302', '998'); rtdb.put('patients/0302999', '{}');
  assert.equal((await call('POST', '/api/staff/serial', { token: staff, body: { mmdd: '0302' } })).status, 409); // 999 taken, limit hit
  assert.equal((await call('POST', '/api/staff/serial', { token: staff, body: { mmdd: '1399' } })).status, 400);
});

test('gateway register: secret, url rules, writes firebase', async () => {
  const good = { name: 'main', url: 'https://abc-def.trycloudflare.com/x', state: 'open', phone: '923001', links: [{ id: 'p1', name: 'WA', kind: 'gateway', url: 'https://abc-def.trycloudflare.com' }] };
  assert.equal((await call('POST', '/api/gateway/register', { body: good })).status, 401);
  assert.equal((await call('POST', '/api/gateway/register', { body: good, headers: { 'x-gateway-secret': 'wrong' } })).status, 401);
  for (const bad of ['http://a.trycloudflare.com', 'https://evil.com', 'https://127.0.0.1', 'https://a.trycloudflare.com.evil.com'])
    assert.equal((await call('POST', '/api/gateway/register', { body: { ...good, url: bad }, headers: { 'x-gateway-secret': SECRET } })).status, 400, bad);
  assert.equal((await call('POST', '/api/gateway/register', { body: good, headers: { 'x-gateway-secret': SECRET } })).status, 200);
  assert.equal(rtdb.get('gateway/main/url'), 'https://abc-def.trycloudflare.com');
  assert.equal((await call('GET', '/api/gateway', { token: staff })).body.state, 'open');
  assert.equal((await call('GET', '/api/db/gateway/main.json', { token: staff })).status, 403);
});

test('cors: unlisted origin refused', async () => {
  assert.equal((await call('GET', '/api/health', { headers: { origin: 'https://evil.example' } })).status, 403);
  assert.equal((await call('GET', '/api/health', { headers: { origin: 'https://portal.example' } })).status, 200);
});

test('auto report-ready: baseline first, then only new, ack stops repeats', async () => {
  const H = { 'x-gateway-secret': SECRET };
  assert.equal((await call('GET', '/api/wa/pending')).status, 401);
  assert.deepEqual((await call('GET', '/api/wa/pending', { headers: H })).body.items, []); // baseline: old reports are not messaged
  assert.deepEqual((await call('GET', '/api/wa/pending', { headers: H })).body.items, []);
  rtdb.put('publishedReports/1208001/blood_sugar', true);
  const r = (await call('GET', '/api/wa/pending', { headers: H })).body.items;
  assert.equal(r.length, 1);
  assert.deepEqual(r[0].slugs, ['blood_sugar']);
  assert.equal(r[0].text, 'Assalam o Alaikum Ali,\n\nAap ka Blood Sugar tayyar hai. Neeche diye gaye link par check karein:\nhttps://portal.example\n\nAap ki ID: 1208001\nPassword: Ab-1234\n\nHumein chunne ka shukriya.');
  assert.equal((await call('POST', '/api/wa/ack', { headers: H, body: { id: '1208001', slugs: ['blood_sugar'] } })).status, 200);
  assert.deepEqual((await call('GET', '/api/wa/pending', { headers: H })).body.items, []);
});

test('auto welcome: new slip gets a message once, balance hides password', async () => {
  const H = { 'x-gateway-secret': SECRET };
  rtdb.put('patients/1208010', JSON.stringify({ id: '1208010', name: 'Zed', mobile: '03111111111', portalPassword: 'Qq-1111', balance: 0, tests: [{ name: 'CBC' }] }));
  rtdb.put('patients/1208011', JSON.stringify({ id: '1208011', name: 'Due', mobile: '03222222222', portalPassword: 'Qq-2222', balance: 500, tests: [] }));
  const items = (await call('GET', '/api/wa/pending', { headers: H })).body.items.filter(i => i.kind === 'welcome');
  const z = items.find(i => i.id === '1208010'), d = items.find(i => i.id === '1208011');
  assert.ok(z.text.includes('Aap ka password: Qq-1111') && z.text.includes('1-2 din'));
  assert.ok(!d.text.includes('Qq-2222'));
  for (const i of items) await call('POST', '/api/wa/ack', { headers: H, body: { id: i.id, kind: 'welcome' } });
  assert.equal((await call('GET', '/api/wa/pending', { headers: H })).body.items.filter(i => i.kind === 'welcome').length, 0);
});
