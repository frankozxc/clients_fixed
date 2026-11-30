// Vercel serverless function: GET /api/clients
const BASE = 'https://test.ooobs.ru/api/v3';
const TOKEN = process.env.OOOBS_TOKEN || 'ooobs-task-2026';
const SHARED_THRESHOLD = 3; // контакт связывает 3+ разных клиентов -> служебный

async function getJson(url, tries = 4) {
  let err;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: { 'X-Auth-Token': TOKEN } });
      if (!r.ok) throw new Error(`${url} -> ${r.status}`);
      return await r.json();
    } catch (e) {
      err = e;
      await new Promise(res => setTimeout(res, 300 * (i + 1)));
    }
  }
  throw err;
}

async function fetchAll(path) {
  const first = await getJson(`${BASE}/${path}?page=1`);
  const items = [...(first.items || [])];
  const pages = first.total_pages || 1;
  const rest = [];
  for (let p = 2; p <= pages; p++) rest.push(p);
  // параллельно, пачками по 5
  for (let i = 0; i < rest.length; i += 8) {
    const res = await Promise.all(
      rest.slice(i, i + 8).map(p => getJson(`${BASE}/${path}?page=${p}`))
    );
    res.forEach(r => items.push(...(r.items || [])));
  }
  return items;
}

function normPhone(v) {
  if (v == null) return null;
  let d = String(v).replace(/\D/g, '');
  if (d.length === 11 && (d[0] === '7' || d[0] === '8')) d = d.slice(1);
  else if (d.length !== 10) return null;
  return '+7' + d;
}
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function normEmail(v) {
  if (v == null) return null;
  const e = String(v).trim().toLowerCase();
  return EMAIL_RE.test(e) ? e : null;
}
const num = v => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? '').replace(/\s/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
};
const ts = v => { const t = Date.parse(v); return Number.isFinite(t) ? t : 0; };

class DSU {
  constructor(n) { this.p = Array.from({ length: n }, (_, i) => i); }
  find(x) { while (this.p[x] !== x) { this.p[x] = this.p[this.p[x]]; x = this.p[x]; } return x; }
  union(a, b) { a = this.find(a); b = this.find(b); if (a !== b) this.p[b] = a; }
}

async function build() {
  const uniq = (arr, key) => {
    const seen = new Set(); const out = [];
    for (const r of arr) { const k = r[key]; if (k != null && seen.has(k)) continue; if (k != null) seen.add(k); out.push(r); }
    return out;
  };
  const [crmRaw, erpRaw] = await Promise.all([fetchAll('crm'), fetchAll('erp')]);
  const crm = uniq(crmRaw, 'id');
  const erp = uniq(erpRaw, 'code');
  let dropped = crmRaw.length - crm.length + erpRaw.length - erp.length;
  const recs = [];

  const push = (src, name, phones, emails, amount, t) => {
    const ph = [...new Set(phones.map(normPhone).filter(Boolean))];
    const em = [...new Set(emails.map(normEmail).filter(Boolean))];
    if (!ph.length && !em.length) { dropped++; return; }
    recs.push({ src, name: (name || '').trim(), ph, em, amount: num(amount), t });
  };

  for (const r of crm) {
    if (String(r.status || '').toLowerCase() === 'spam') { dropped++; continue; }
    push('crm', r.name, [r.phone], [r.email], r.amount, ts(r.updated_at));
  }
  for (const r of erp) {
    const c = r.contacts || {};
    push('erp', r.full_name, c.phones || [], c.emails || [], r.balance, ts(r.changed));
  }

  // контакт -> индексы записей
  const idx = new Map();
  recs.forEach((r, i) => {
    [...r.ph, ...r.em].forEach(c => {
      if (!idx.has(c)) idx.set(c, []);
      idx.get(c).push(i);
    });
  });

  // Шаг 1: кандидаты в служебные — контакты в 3+ записях.
  // Предварительные компоненты строим только по "безопасным" контактам (в <3 записях).
  const cand = new Set([...idx].filter(([, l]) => l.length >= SHARED_THRESHOLD).map(([c]) => c));
  const pre = new DSU(recs.length);
  for (const [c, l] of idx) if (!cand.has(c)) for (let k = 1; k < l.length; k++) pre.union(l[0], l[k]);
  // Шаг 2: кандидат — служебный, если связывает 3+ РАЗНЫХ клиентов (компонент), а не дубли одного.
  const shared = new Set();
  for (const c of cand) {
    const comps = new Set(idx.get(c).map(i => pre.find(i)));
    if (comps.size >= SHARED_THRESHOLD) shared.add(c);
  }

  // Шаг 3: итоговое объединение без служебных контактов
  const dsu = new DSU(recs.length);
  for (const [c, l] of idx) if (!shared.has(c)) for (let k = 1; k < l.length; k++) dsu.union(l[0], l[k]);

  const groups = new Map();
  recs.forEach((r, i) => {
    const root = dsu.find(i);
    if (!groups.get(root)) groups.set(root, []);
    groups.get(root).push(r);
  });

  const clients = [...groups.values()].map(g => {
    const latest = g.reduce((a, b) => (b.t > a.t ? b : a));
    const phones = [...new Set(g.flatMap(r => r.ph).filter(c => !shared.has(c)))].sort();
    const emails = [...new Set(g.flatMap(r => r.em).filter(c => !shared.has(c)))].sort();
    const amount = Math.round(g.reduce((s, r) => s + r.amount, 0) * 100) / 100;
    const sources = [...new Set(g.map(r => r.src))].sort();
    return { name: latest.name, phones, emails, amount, sources };
  }).sort((a, b) =>
    (a.phones[0] || a.emails[0] || '').localeCompare(b.phones[0] || b.emails[0] || '') ||
    a.name.localeCompare(b.name));

  return {
    clients,
    stats: {
      crm_fetched: crmRaw.length,
      erp_fetched: erpRaw.length,
      records_dropped: dropped,
      duplicates_merged: recs.length - clients.length,
      unique_clients: clients.length,
    },
  };
}

export { build };
let cache = null;
export default async function handler(req, res) {
  try {
    if (!cache || Date.now() - cache.at > 60000 || req.query?.refresh) {
      cache = { at: Date.now(), data: await build() };
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.status(200).send(JSON.stringify(cache.data));
  } catch (e) {
    res.status(502).json({ error: String(e.message || e) });
  }
}
