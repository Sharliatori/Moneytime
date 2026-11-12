import http from 'node:http';
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildForecast, DEFAULT_SETTINGS, addDays, toIso, occurrences } from './lib/forecast.js';
import { fetchPennylane } from './lib/pennylane.js';
import { demoData, demoPlanned } from './lib/demo.js';
import { readTable } from './lib/tabular.js';
import {
  detect, convert, FIELDS, detectTransactions, convertTransactions, TX_FIELDS, detectKind, guessCompany,
} from './lib/importer.js';
import { detectRecurring, categorize } from './lib/recurring.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const STORE = path.join(ROOT, 'data', 'store.json');
const PUBLIC = path.join(ROOT, 'public');

// Chargement minimal du fichier .env (sans dépendance)
const envFile = path.join(ROOT, '.env');
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
const TOKEN = process.env.PENNYLANE_API_TOKEN || '';
const PORT = Number(process.env.PORT) || 3000;
const today = () => toIso(new Date());
const KINDS = ['transactions', 'payables', 'receivables'];

// ---------- Stockage ----------
// store = { settings, companies: [{ id, name, balance, payables, receivables, transactions, suggestions, planned, imports }] }

async function loadStore() {
  if (!existsSync(STORE)) return { settings: { ...DEFAULT_SETTINGS }, companies: [] };
  const store = JSON.parse(await readFile(STORE, 'utf8'));
  // Les données d'une version antérieure (une seule société, sans nom) ne sont pas reprises.
  if (!Array.isArray(store.companies)) return { settings: { ...DEFAULT_SETTINGS, ...store.settings }, companies: [] };
  return store;
}
async function saveStore(store) {
  await mkdir(path.dirname(STORE), { recursive: true });
  await writeFile(STORE + '.tmp', JSON.stringify(store));
  await rename(STORE + '.tmp', STORE);
}

const slug = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function findCompany(store, ref) {
  return store.companies.find((c) => c.id === ref) || store.companies.find((c) => slug(c.name) === slug(ref));
}
function ensureCompany(store, ref) {
  const name = String(ref || '').trim().slice(0, 60);
  if (!name) throw bad('Indiquez le nom de la société.');
  let c = findCompany(store, name);
  if (!c) {
    c = { id: randomUUID().slice(0, 8), name, balance: null, payables: [], receivables: [], transactions: [], suggestions: [], planned: [], imports: {} };
    store.companies.push(c);
  }
  return c;
}

// ---------- Synchronisation API (facultative) ----------

async function sync(store) {
  if (!TOKEN) return;
  // On remonte 18 mois en arrière pour capter les vieilles factures impayées.
  const data = await fetchPennylane(TOKEN, { since: addDays(today(), -548) });
  const c = ensureCompany(store, 'Pennylane (API)');
  const now = new Date().toISOString();
  c.payables = data.payables;
  c.receivables = data.receivables;
  c.balance = { amount: data.bankAccounts.reduce((t, a) => t + a.balance, 0), at: now };
  c.imports.payables = { filename: 'API Pennylane', at: now, count: data.payables.length, total: data.payables.reduce((t, i) => t + i.remaining, 0) };
  c.imports.receivables = { filename: 'API Pennylane', at: now, count: data.receivables.length, total: data.receivables.reduce((t, i) => t + i.remaining, 0) };
  await saveStore(store);
}

// ---------- Vue ----------

/** Recalcule les mouvements réguliers de chaque société (le groupe peut avoir changé). */
function refresh(store) {
  for (const c of store.companies) {
    c.suggestions = detectRecurring(
      (c.transactions || []).map((t) => ({ date: t.d, label: t.l, counterparty: t.t || '', amount: t.a })),
      { hasReceivables: c.receivables.length > 0, group: store.companies.filter((o) => o.id !== c.id).map((o) => o.name) },
    );
    if (c.imports.transactions) c.imports.transactions.found = c.suggestions.length;
  }
}

/** Dépenses et encaissements par catégorie sur les 6 derniers mois connus. */
function history(companies, all) {
  // Les mouvements entre sociétés du groupe sont isolés dans leur propre ligne.
  const txs = companies.flatMap((c) => {
    const others = all.filter((o) => o.id !== c.id).map((o) => ` ${slug(o.name)} `);
    return (c.transactions || []).map((t) => (others.some((o) => ` ${slug(`${t.t || ''} ${t.l}`)} `.includes(o)) ? { ...t, c: 'Flux intra-groupe' } : t));
  });
  if (!txs.length) return null;
  const latest = txs.reduce((m, t) => (t.d > m ? t.d : m), txs[0].d).slice(0, 7);
  const months = [];
  for (let i = 5, [y, m] = latest.split('-').map(Number); i >= 0; i--) {
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    months.push(d.toISOString().slice(0, 7));
  }
  const rows = new Map();
  for (const t of txs) {
    const i = months.indexOf(t.d.slice(0, 7));
    if (i < 0) continue;
    const r = rows.get(t.c) || { category: t.c, totals: months.map(() => 0), total: 0, count: 0 };
    r.totals[i] += t.a;
    r.total += t.a;
    r.count++;
    rows.set(t.c, r);
  }
  const list = [...rows.values()].sort((a, b) => (b.total > 0) - (a.total > 0) || a.total - b.total);
  return { months, rows: list, net: months.map((_, i) => list.reduce((t, r) => t + r.totals[i], 0)) };
}

function state(store, view) {
  const demo = store.companies.length === 0;
  const current = !demo && findCompany(store, view) ? findCompany(store, view).id : 'all';
  const scope = demo ? [] : current === 'all' ? store.companies : [findCompany(store, current)];
  const multi = scope.length > 1;
  const tag = (c) => (x) => ({ ...x, entity: multi ? c.name : '', companyId: c.id });
  const from = today();

  let input;
  if (demo) {
    input = { ...demoData(from), planned: demoPlanned(from) };
  } else {
    input = {
      bankAccounts: scope.filter((c) => c.balance).map((c) => ({ id: c.id, name: c.name, balance: c.balance.amount })),
      payables: scope.flatMap((c) => c.payables.map(tag(c))),
      receivables: scope.flatMap((c) => c.receivables.map(tag(c))),
      planned: scope.flatMap((c) => c.planned.map(tag(c))),
    };
  }
  const suggestions = scope.flatMap((c) => {
    const known = new Set(c.planned.map((p) => p.key).filter(Boolean));
    return (c.suggestions || [])
      .filter((sug) => !known.has(sug.key))
      .map((sug) => ({ ...tag(c)(sug), ref: `${c.id}|${sug.key}`, nextDate: occurrences(sug, from, addDays(from, 800))[0] || sug.startDate }));
  });

  return {
    demo,
    tokenConfigured: Boolean(TOKEN),
    current,
    companies: store.companies.map((c) => ({ id: c.id, name: c.name, balance: c.balance, imports: c.imports })),
    missingBalance: scope.filter((c) => !c.balance).map((c) => c.name),
    settings: { ...DEFAULT_SETTINGS, ...store.settings },
    planned: input.planned,
    suggestions,
    history: history(scope, store.companies),
    forecast: buildForecast({ ...input, settings: store.settings, today: from }),
  };
}

// ---------- Import ----------

const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** Lit un fichier envoyé par le navigateur, reconnaît son type et le convertit. */
function parseImport(b) {
  let rows;
  try {
    rows = readTable(String(b.filename || ''), Buffer.from(String(b.data || ''), 'base64'));
  } catch (err) {
    throw bad(err.message);
  }
  if (rows.length < 2) throw bad('Fichier vide ou illisible.');
  const kind = KINDS.includes(b.kind) ? b.kind : detectKind(rows, b.filename);
  const isTx = kind === 'transactions';
  const fields = isTx ? TX_FIELDS : FIELDS;
  const found = isTx ? detectTransactions(rows) : detect(rows);
  const mapping = { ...found.mapping };
  if (b.mapping && typeof b.mapping === 'object') {
    for (const { key } of fields) {
      if (!(key in b.mapping)) continue;
      const i = Number(b.mapping[key]);
      if (b.mapping[key] === '' || b.mapping[key] == null || i < 0) delete mapping[key];
      else if (Number.isInteger(i) && i < found.headers.length) mapping[key] = i;
    }
  }
  let result;
  try {
    result = isTx ? convertTransactions(rows, found.headerIndex, mapping) : convert(rows, found.headerIndex, mapping, kind);
  } catch (err) {
    result = { items: [], transactions: [], stats: { rows: 0, open: 0, settled: 0, skipped: 0, total: 0, debits: 0 }, warnings: [err.message] };
  }
  if (!isTx && result.suspect) {
    result.blocked = true;
    result.warnings = ['Ce fichier ressemble à un relevé de transactions bancaires, pas à une liste de factures. Choisissez le type « Relevé bancaire ».'];
  }
  return { kind, company: guessCompany(b.filename), headers: found.headers, mapping, fields, ...result };
}

function parsePlanned(b) {
  const amount = Number(b.amount);
  if (!String(b.label || '').trim()) throw bad('Libellé requis');
  if (!(amount > 0)) throw bad('Montant invalide');
  if (!ISO.test(b.startDate || '')) throw bad('Date invalide');
  if (b.endDate && !ISO.test(b.endDate)) throw bad('Date de fin invalide');
  const frequency = ['once', 'weekly', 'monthly', 'quarterly', 'yearly'].includes(b.frequency) ? b.frequency : 'once';
  return {
    id: randomUUID(),
    label: String(b.label).trim().slice(0, 120),
    category: String(b.category || '').trim().slice(0, 60),
    type: b.type === 'recette' ? 'recette' : 'depense',
    amount,
    frequency,
    startDate: b.startDate,
    endDate: b.endDate || null,
    committed: frequency === 'once' && b.type !== 'recette' && Boolean(b.committed),
  };
}

function parseSettings(b) {
  const n = (v, min, max, name) => {
    const x = Number(v);
    if (!Number.isFinite(x) || x < min || x > max) throw bad(`${name} : valeur attendue entre ${min} et ${max}`);
    return x;
  };
  return {
    horizonDays: Math.round(n(b.horizonDays, 7, 365, 'Horizon')),
    safetyReserve: n(b.safetyReserve, 0, 1e9, 'Réserve de sécurité'),
    receivableWeight: n(b.receivableWeight, 0, 100, 'Prise en compte des encaissements'),
    overdueReceivableDelayDays: Math.round(n(b.overdueReceivableDelayDays, 0, 180, 'Délai des retards clients')),
  };
}

// ---------- HTTP ----------

const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
};
async function readBody(req, limit = 1e6) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > limit) throw Object.assign(new Error('Corps trop volumineux'), { status: 413 });
  }
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    throw Object.assign(new Error('JSON invalide'), { status: 400 });
  }
}

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
let syncing = null;

async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const route = `${req.method} ${url.pathname}`;

  if (url.pathname.startsWith('/api/')) {
    // Protection CSRF basique : les écritures doivent venir de la page elle-même.
    if (req.method !== 'GET') {
      const origin = req.headers.origin;
      if (origin && new URL(origin).host !== req.headers.host) throw Object.assign(new Error('Origine refusée'), { status: 403 });
    }
    const store = await loadStore();
    const view = url.searchParams.get('company') || 'all';
    const done = async (extra = {}) => {
      await saveStore(store);
      return json(res, 200, { ...state(store, extra.view || view), ...extra });
    };
    const company = (ref) => findCompany(store, ref) || (() => { throw bad('Société inconnue'); })();

    if (route === 'GET /api/state') return json(res, 200, state(store, view));
    if (route === 'POST /api/sync') {
      await (syncing ??= sync(store).finally(() => (syncing = null)));
      return json(res, 200, state(await loadStore(), view));
    }
    if (route === 'POST /api/import/preview') {
      const body = await readBody(req, 3e7);
      const { items, transactions, ...preview } = parseImport(body);
      const group = store.companies.map((o) => o.name).filter((n) => slug(n) !== slug(body.company || preview.company));
      const list = preview.kind === 'transactions' ? detectRecurring(transactions, { group }) : items;
      return json(res, 200, { ...preview, found: list.length, sample: list.slice(0, preview.kind === 'transactions' ? 8 : 5) });
    }
    if (route === 'POST /api/import') {
      const body = await readBody(req, 3e7);
      const { kind, items, transactions, stats, balance, blocked } = parseImport(body);
      if (blocked) throw bad('Ce fichier ressemble à un relevé bancaire : choisissez le type « Relevé bancaire ».');
      if (!stats.rows) throw bad('Aucune ligne reconnue dans ce fichier.');
      const c = ensureCompany(store, body.company);
      const meta = { filename: String(body.filename || '').slice(0, 200), at: new Date().toISOString() };
      if (kind === 'transactions') {
        c.transactions = transactions.slice(0, 50000).map((t) => ({
          d: t.date, l: t.label.slice(0, 120), t: t.counterparty.slice(0, 60), a: t.amount,
          c: categorize(`${t.counterparty} ${t.label}`, t.amount, t.category).category,
        }));
        if (balance) c.balance = { amount: balance.amount, at: meta.at, asOf: balance.date };
        c.imports.transactions = { ...meta, count: stats.rows, rejected: stats.rejected, from: stats.from, to: stats.to };
      } else {
        c[kind] = items;
        c.imports[kind] = { ...meta, count: stats.open, total: stats.total };
      }
      refresh(store);
      return done({ view: c.id });
    }
    const drop = route.match(/^DELETE \/api\/import\/([\w-]+)\/(payables|receivables|transactions)$/);
    if (drop) {
      const c = company(drop[1]);
      if (drop[2] === 'transactions') Object.assign(c, { transactions: [], suggestions: [] });
      else c[drop[2]] = [];
      delete c.imports[drop[2]];
      refresh(store);
      return done();
    }
    const delCompany = route.match(/^DELETE \/api\/company\/([\w-]+)$/);
    if (delCompany) {
      store.companies = store.companies.filter((c) => c.id !== delCompany[1]);
      refresh(store);
      return done({ view: 'all' });
    }
    if (route === 'PUT /api/balance') {
      const body = await readBody(req);
      const amount = Number(body.amount);
      if (body.amount === '' || !Number.isFinite(amount) || Math.abs(amount) > 1e10) throw bad('Solde invalide');
      company(body.company).balance = { amount, at: new Date().toISOString() };
      return done();
    }
    if (route === 'POST /api/suggestions/accept') {
      for (const ref of (await readBody(req)).refs || []) {
        const [cid, ...rest] = String(ref).split('|');
        const c = findCompany(store, cid);
        const sug = c?.suggestions.find((x) => x.key === rest.join('|'));
        if (!sug || c.planned.some((p) => p.key === sug.key)) continue;
        c.planned.push({
          id: randomUUID(), key: sug.key, label: sug.label, category: sug.category, type: sug.type || 'depense', amount: sug.amount,
          frequency: sug.frequency, startDate: sug.startDate, endDate: null, committed: false, estimated: true,
        });
      }
      return done();
    }
    if (route === 'PUT /api/settings') {
      store.settings = parseSettings(await readBody(req));
      return done();
    }
    if (route === 'POST /api/planned') {
      const body = await readBody(req);
      const item = parsePlanned(body);
      // Sans société (mode démonstration), la première saisie en crée une.
      (store.companies.length ? company(body.company) : ensureCompany(store, body.company || 'Ma société')).planned.push(item);
      return done();
    }
    const del = route.match(/^DELETE \/api\/planned\/([\w-]+)$/);
    if (del) {
      for (const c of store.companies) c.planned = c.planned.filter((p) => p.id !== del[1]);
      return done();
    }
    return json(res, 404, { error: 'Route inconnue' });
  }

  if (req.method !== 'GET') return json(res, 405, { error: 'Méthode non autorisée' });
  const file = path.join(PUBLIC, url.pathname === '/' ? 'index.html' : path.normalize(url.pathname));
  if (!file.startsWith(PUBLIC + path.sep) || !existsSync(file)) return json(res, 404, { error: 'Introuvable' });
  res.writeHead(200, { 'content-type': `${MIME[path.extname(file)] || 'application/octet-stream'}; charset=utf-8`, 'cache-control': 'no-cache' });
  res.end(await readFile(file));
}

http
  .createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (!err.status) console.error(err);
      json(res, err.status && err.status < 500 ? err.status : 502, { error: err.message });
    });
  })
  // Écoute locale uniquement : l'application n'a pas d'authentification.
  .listen(PORT, '127.0.0.1', () => {
    console.log(`Trésorerie : http://localhost:${PORT}`);
  });
