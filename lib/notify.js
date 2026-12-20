// Auto WhatsApp messages: "tests submitted" for a new slip, "report ready" for a newly published report.
// Shared by the Vercel backend and wa.js (same file in both), so it only needs a tiny db: get / put / keys.
const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
const parse = v => { if (typeof v !== 'string') return v ?? null; try { return JSON.parse(v); } catch { return null; } };

module.exports = (db, portalUrl) => {
  const url = portalUrl || '';

  // First call only records what already exists, so old patients are never messaged.
  async function ready() {
    const pub = (await db.get('publishedReports')) || {};
    const sent = (await db.get('waSent')) || {};
    const fresh = Object.entries(pub).map(([id, m]) => [id, Object.keys(m || {}).filter(sl => m[sl] && !(sent[id] && sent[id][sl]))]).filter(([, l]) => l.length);
    if (!(await db.get('waAuto/baselineAt'))) {
      for (const [id, l] of fresh) await db.put(`waSent/${id}`, { ...(sent[id] || {}), ...Object.fromEntries(l.map(sl => [sl, 'baseline'])) });
      await db.put('waAuto/baselineAt', Date.now());
      return [];
    }
    const items = [];
    for (const [id, slugs] of fresh.slice(0, 20)) {
      const p = parse(await db.get(`patients/${id}`));
      if (!p) continue;
      if (!p.mobile) { await db.put(`waSent/${id}`, { ...(sent[id] || {}), ...Object.fromEntries(slugs.map(sl => [sl, 'no-mobile'])) }); continue; }
      const names = slugs.map(sl => (p.tests || []).find(t => t && slug(t.name) === sl)?.name || sl);
      const due = Number(p.balance) || 0;
      const text = `Assalam o Alaikum ${p.name},\n\nAap ka ${names.join(', ')} tayyar ${names.length > 1 ? 'hain' : 'hai'}. Neeche diye gaye link par check karein:\n${url}\n\n` +
        (due > 0 ? `Aap ki ID: ${p.id}\nBaqaya raqam (Rs. ${due}) ada karein, phir aap ko password mil jayega.\n\nHumein chunne ka shukriya.`
                 : `Aap ki ID: ${p.id}\nPassword: ${p.portalPassword || '(password set nahi hai)'}\n\nHumein chunne ka shukriya.`);
      items.push({ id, slugs, to: p.mobile, text });
    }
    return items;
  }

  async function welcome() {
    const ids = (await db.keys('patients')).filter(id => /^\d{7}$/.test(id));
    const done = (await db.get('waWelcome')) || {};
    const fresh = ids.filter(id => !done[id]);
    if (!(await db.get('waAuto/welcomeBaselineAt'))) {
      await db.put('waWelcome', { ...done, ...Object.fromEntries(fresh.map(id => [id, 'baseline'])) });
      await db.put('waAuto/welcomeBaselineAt', Date.now());
      return [];
    }
    const items = [];
    for (const id of fresh.slice(0, 20)) {
      const p = parse(await db.get(`patients/${id}`));
      if (!p) continue;
      if (!p.mobile) { await db.put(`waWelcome/${id}`, 'no-mobile'); continue; }
      const due = Number(p.balance) || 0;
      const text = `Humein chunne ka shukriya.\n\nAap ke tests kamyabi se jama ho gaye hain. Aap ko apna nateeja 1-2 din mein mil jayega.\n\nAap ki ID: ${p.id}\n` +
        (due > 0 ? 'Baqaya raqam ada hone ke baad aap ko password bata diya jayega.' : `Aap ka password: ${p.portalPassword || '(password set nahi hai)'}`);
      items.push({ kind: 'welcome', id, to: p.mobile, text });
    }
    return items;
  }

  return {
    pending: async () => ({ items: [...(await ready()), ...(await welcome())] }),
    async ack({ id, slugs, kind }) {
      if (!/^\d{7}$/.test(String(id))) throw new Error('bad ack');
      if (kind === 'welcome') return db.put(`waWelcome/${id}`, Date.now());
      const cur = (await db.get(`waSent/${id}`)) || {};
      for (const sl of (slugs || []).slice(0, 50)) if (/^[a-z0-9_]{1,80}$/.test(sl)) cur[sl] = Date.now();
      return db.put(`waSent/${id}`, cur);
    },
  };
};
