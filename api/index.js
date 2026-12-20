require('../lib/config');
// One serverless function for the whole API (see vercel.json). Routes:
//   POST /api/portal/login        patient sign-in (server-side check, lockout, signed token)
//   GET  /api/portal/reports      the patient's tests and which are ready
//   GET  /api/portal/report?test= one published report
//   GET  /api/portal/logo         lab logo for the PDF
//   POST /api/staff/login         staff / admin sign-in
//   ANY  /api/db/<path>.json      staff-only, filtered pass-through to Firebase (same URLs as its REST API)
//   POST /api/staff/serial        atomic next patient serial for a day
//   POST /api/wa/send             staff: send a WhatsApp message
//   POST /api/wa/slip             staff: send a patient their ID + portal password
//   GET  /api/gateway             staff: current WhatsApp gateway link
//   POST /api/gateway/register    wa.js on Hostiq: writes its new link (secret header)
//   GET  /api/wa/pending, POST /api/wa/ack   wa.js: new published reports to message, then mark them sent
//   GET  /api/health
const db = require('../lib/db');
const auth = require('../lib/auth');
const limit = require('../lib/limit');
const gateway = require('../lib/gateway');
const { HttpError, cors, send, ip, bearer, rawBody, json } = require('../lib/http');

const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
const BAD_LOGIN = 'Patient ID or password is incorrect.';

function need(req, ...roles) {
  const p = auth.verify(bearer(req));
  if (!p || !roles.includes(p.role)) throw new HttpError(401, 'Please sign in again.');
  return p;
}

/* ---------- patient portal ---------- */
async function portalLogin(req) {
  const { id, password } = await json(req);
  if (!/^\d{7}$/.test(String(id)) || !password) throw new HttpError(400, 'Enter your Patient ID and password.');
  const key = limit.keyOf('portal', ip(req), id);
  if (await limit.locked(key)) throw new HttpError(429, 'Too many attempts. Try again in 15 minutes.');
  const patient = db.parse(await db.get(`patients/${id}`));
  const norm = s => String(s || '').replace(/-/g, '');
  // compare even when the patient does not exist, so timing never tells which IDs are real
  const good = auth.safeEq(norm(password), norm(patient?.portalPassword || 'x-no-such-patient')) && !!patient?.portalPassword;
  if (!good) { await limit.fail(key); throw new HttpError(401, BAD_LOGIN); }
  if (patient.portalExpiresAt && new Date(patient.portalExpiresAt).getTime() < Date.now())
    throw new HttpError(403, 'Your online portal account has expired. Please visit the laboratory to renew access.');
  await limit.clear(key);
  return { token: auth.sign({ role: 'patient', id: String(id) }, 2 * 3600), ...(await portalList(patient)) };
}

async function portalList(patient) {
  const flags = (await db.get(`publishedReports/${patient.id}`)) || {};
  const tests = (Array.isArray(patient.tests) ? patient.tests : []).filter(t => t && t.name)
    .map(t => ({ name: t.name, ready: !!flags[slug(t.name)] }));
  const { portalPassword, mobile, ...safe } = patient; // the portal PDF needs the rest of the record, never the password or phone
  return { patient: safe, tests };
}

async function portalPatient(req) {
  const p = need(req, 'patient');
  const patient = db.parse(await db.get(`patients/${p.id}`));
  if (!patient || patient.id !== p.id) throw new HttpError(401, 'Please sign in again.');
  return patient;
}

async function portalReport(req, url) {
  const patient = await portalPatient(req);
  const test = url.searchParams.get('test') || '';
  if (!(patient.tests || []).some(t => t && slug(t.name) === slug(test))) throw new HttpError(404, 'Report not available right now.');
  const report = db.parse(await db.get(`reports/${patient.id}/${slug(test)}`));
  if (!report || !report.published || (report.patientId && report.patientId !== patient.id)) throw new HttpError(404, 'Report not available right now.');
  return { report };
}

async function portalLogo() {
  const l = await db.get('settings/labLogo');
  return { logo: typeof l === 'string' && /^data:image\/(png|jpe?g);base64,[A-Za-z0-9+/=]+$/i.test(l) ? l : null };
}

/* ---------- staff ---------- */
async function staffLogin(req) {
  const { password } = await json(req);
  const key = limit.keyOf('staff', ip(req));
  if (await limit.locked(key)) throw new HttpError(429, 'Too many attempts. Try again in 15 minutes.');
  const admin = process.env.ADMIN_PASSWORD && auth.safeEq(password, process.env.ADMIN_PASSWORD);
  const staff = process.env.STAFF_PASSWORD && auth.safeEq(password, process.env.STAFF_PASSWORD);
  if (!admin && !staff) { await limit.fail(key); throw new HttpError(401, 'Wrong password.'); }
  await limit.clear(key);
  const role = admin ? 'admin' : 'staff';
  return { token: auth.sign({ role }, 12 * 3600), role };
}

const DB_ROOTS = ['patients', 'reports', 'reportFlags', 'publishedReports', 'counters', 'settings', 'misc'];
const ADMIN_ONLY = ['gateway', 'hostiq']; // shortcut: Firebase is open and the pages read passwords/staff lists themselves, so nothing else is admin-only
const QUERY_OK = ['shallow', 'orderBy', 'limitToFirst', 'limitToLast', 'startAt', 'endAt', 'equalTo'];

async function dbProxy(req, url) {
  const role = need(req, 'staff', 'admin').role;
  let path = decodeURIComponent(url.pathname.slice('/api/db'.length)).replace(/^\/+/, '').replace(/\.json$/, '');
  const parts = path ? path.split('/') : [];
  if (parts.some(s => !s || s === '.' || s === '..' || /[\x00-\x1f\[\]#$]/.test(s))) throw new HttpError(400, 'Bad path');
  const shallow = url.searchParams.get('shallow') === 'true';
  if (!parts.length) { if (!shallow || req.method !== 'GET') throw new HttpError(403, 'Not allowed'); } // root: key names only
  else if (!DB_ROOTS.includes(parts[0])) throw new HttpError(403, 'Not allowed');
  if (role !== 'admin' && ADMIN_ONLY.some(a => path === a || path.startsWith(a + '/') || a.startsWith(path + '/')) && parts.length)
    throw new HttpError(403, 'Admin only');
  if (!['GET', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) throw new HttpError(405, 'Method not allowed');
  const query = new URLSearchParams();
  for (const k of QUERY_OK) if (url.searchParams.has(k)) query.set(k, url.searchParams.get(k));
  const body = req.method === 'PUT' || req.method === 'PATCH' ? await rawBody(req) : undefined;
  const r = await db.fb(req.method, path, { query, body });
  return { raw: await r.text(), status: r.status };
}

async function staffSerial(req) {
  need(req, 'staff', 'admin');
  const { mmdd } = await json(req);
  if (!/^(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])$/.test(String(mmdd))) throw new HttpError(400, 'mmdd must look like 0825');
  const n = await db.nextSerial(mmdd);
  if (!n) throw new HttpError(409, "Today's patient limit (999) has been reached.");
  return { serial: n, id: mmdd + String(n).padStart(3, '0') };
}

/* ---------- WhatsApp ---------- */
async function waSend(req) {
  need(req, 'staff', 'admin');
  const { to, text } = await json(req);
  if (!/^[\d+\- ]{8,20}$/.test(String(to)) || !text || String(text).length > 4000) throw new HttpError(400, 'Need a phone number and a text up to 4000 characters.');
  return gateway.send(to, String(text));
}

async function waSlip(req) {
  need(req, 'staff', 'admin');
  const { patientId } = await json(req);
  if (!/^\d{7}$/.test(String(patientId))) throw new HttpError(400, 'Bad patient ID');
  const p = db.parse(await db.get(`patients/${patientId}`));
  if (!p) throw new HttpError(404, 'No such patient');
  if (!p.mobile) throw new HttpError(400, 'This patient has no mobile number.');
  if (Number(p.balance) > 0) throw new HttpError(409, 'Balance is due: the portal password is shown only after payment.');
  const text = `AH Laboratory\n\nDear ${p.name},\nYour online report portal:\n${process.env.PORTAL_URL || ''}\n\nPatient ID: ${p.id}\nPassword: ${p.portalPassword}\n\nThank you for choosing AH Laboratory.`;
  return gateway.send(p.mobile, text);
}

async function gatewayRegister(req) {
  const secret = process.env.WA_GATEWAY_SECRET || '';
  if (secret.length < 16 || !auth.safeEq(req.headers['x-gateway-secret'] || '', secret)) throw new HttpError(401, 'Bad secret');
  const b = await json(req);
  const name = /^[\w-]{1,30}$/.test(b.name || 'main') ? b.name || 'main' : 'main';
  const url = gateway.validUrl(b.url);
  if (!url) throw new HttpError(400, 'url must be https and a *.trycloudflare.com or GATEWAY_HOSTS host');
  const st = ['open', 'connecting', 'qr', 'closed'].includes(b.state) ? b.state : 'connecting';
  await db.put(`gateway/${name}`, { url, state: st, phone: String(b.phone || '').replace(/\D/g, '').slice(0, 15), updatedAt: Date.now() });
  if (Array.isArray(b.links)) { // every Hostiq project link, kept current for your other sites
    const links = {};
    for (const l of b.links.slice(0, 80)) {
      const u = String(l.url || '').startsWith('https://') ? new URL(l.url).origin : '';
      if (u && /^[\w-]{1,40}$/.test(l.id || '')) links[l.id] = { name: String(l.name || '').slice(0, 60), kind: String(l.kind || '').slice(0, 12), url: u };
    }
    await db.put('hostiq/links', { ...links, _updatedAt: Date.now() });
  }
  return { ok: true };
}


/* ---------- auto WhatsApp messages (polled by wa.js, so no browser needs to be open; logic in lib/notify.js) ---------- */
const gwOnly = req => {
  const secret = process.env.WA_GATEWAY_SECRET || '';
  if (secret.length < 16 || !auth.safeEq(req.headers['x-gateway-secret'] || '', secret)) throw new HttpError(401, 'Bad secret');
};
const notify = () => require('../lib/notify')(db, process.env.PORTAL_URL);
async function waPending(req) { gwOnly(req); return notify().pending(); }
async function waAck(req) {
  gwOnly(req);
  const b = await json(req);
  if (!/^\d{7}$/.test(String(b.id))) throw new HttpError(400, 'Bad ack');
  await notify().ack(b);
  return { ok: true };
}

/* ---------- entry point ---------- */
module.exports = async (req, res) => {
  try {
    if (!cors(req, res)) throw new HttpError(403, 'Origin not allowed');
    if (req.method === 'OPTIONS') return res.status(204).end();
    const url = new URL(req.url, 'http://x');
    const route = `${req.method} ${url.pathname.replace(/\/+$/, '')}`;
    if (url.pathname.startsWith('/api/db')) {
      const { raw, status } = await dbProxy(req, url);
      res.setHeader('Content-Type', 'application/json');
      return res.status(status).send(raw);
    }
    const routes = {
      'GET /api/health': async () => ({ ok: true }),
      'POST /api/portal/login': () => portalLogin(req),
      'GET /api/portal/reports': async () => portalList(await portalPatient(req)),
      'GET /api/portal/report': () => portalReport(req, url),
      'GET /api/portal/logo': async () => { await portalPatient(req); return portalLogo(); },
      'POST /api/staff/login': () => staffLogin(req),
      'POST /api/staff/serial': () => staffSerial(req),
      'POST /api/wa/send': () => waSend(req),
      'POST /api/wa/slip': () => waSlip(req),
      'GET /api/gateway': async () => { need(req, 'staff', 'admin'); const { url, state, updatedAt } = await gateway.current(); return { url, state, updatedAt }; },
      'POST /api/gateway/register': () => gatewayRegister(req),
      'GET /api/wa/pending': () => waPending(req),
      'POST /api/wa/ack': () => waAck(req),
    };
    const h = routes[route];
    if (!h) throw new HttpError(404, 'Not found');
    return send(res, 200, await h());
  } catch (e) {
    if (e instanceof HttpError) return send(res, e.status, { error: e.message });
    console.error(e);
    return send(res, 500, { error: 'Server error' });
  }
};
