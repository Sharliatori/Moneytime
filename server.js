import http from 'node:http';
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildForecast, DEFAULT_SETTINGS, addDays, toIso } from './lib/forecast.js';
import { fetchPennylane } from './lib/pennylane.js';
import { demoData, demoPlanned } from './lib/demo.js';
import { readTable } from './lib/tabular.js';
import { detect, convert, FIELDS } from './lib/importer.js';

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

async function loadStore() {
  if (existsSync(STORE)) return JSON.parse(await readFile(STORE, 'utf8'));
  // Premier lancement : sans jeton, on amorce avec des exemples de charges.
  return { settings: { ...DEFAULT_SETTINGS }, planned: TOKEN ? [] : demoPlanned(today()), cache: null };
}
async function saveStore(store) {
  await mkdir(path.dirname(STORE), { recursive: true });
  await writeFile(STORE + '.tmp', JSON.stringify(store, null, 2));
  await rename(STORE + '.tmp', STORE);
}

let syncing = null;
async function sync(store) {
  if (TOKEN) {
    // On remonte 18 mois en arrière pour capter les vieilles factures impayées.
    const data = await fetchPennylane(TOKEN, { since: addDays(today(), -548) });
    store.cache = { ...data, source: 'pennylane', syncedAt: new Date().toISOString() };
  } else if (store.cache?.source !== 'import') {
    store.cache = { ...demoData(today()), source: 'demo', syncedAt: new Date().toISOString() };
  }
  await saveStore(store);
}

/** Quitte le mode démonstration dès qu'une vraie donnée est saisie ou importée. */
function leaveDemo(store) {
  if (store.cache?.source === 'pennylane' || store.cache?.source === 'import') return;
  store.cache = { bankAccounts: [], payables: [], receivables: [], source: 'import', imports: {} };
  store.planned = store.planned.filter((p) => !String(p.id).startsWith('demo-'));
}

/** Lit un fichier envoyé par le navigateur et le convertit en factures. */
function parseImport(b) {
  if (!['payables', 'receivables'].includes(b.kind)) throw bad('Type de fichier inconnu');
  let rows;
  try {
    rows = readTable(String(b.filename || ''), Buffer.from(String(b.data || ''), 'base64'));
  } catch (err) {
    throw bad(err.message);
  }
  if (rows.length < 2) throw bad('Fichier vide ou illisible.');
  const found = detect(rows);
  const mapping = { ...found.mapping };
  if (b.mapping && typeof b.mapping === 'object') {
    for (const { key } of FIELDS) {
      const i = Number(b.mapping[key]);
      if (b.mapping[key] === '' || b.mapping[key] == null || i < 0) delete mapping[key];
      else if (Number.isInteger(i) && i < found.headers.length) mapping[key] = i;
    }
  }
  let result;
  try {
    result = convert(rows, found.headerIndex, mapping, b.kind);
  } catch (err) {
    result = { items: [], stats: { rows: 0, open: 0, settled: 0, skipped: 0, total: 0 }, warnings: [err.message] };
  }
  return { headers: found.headers, mapping, fields: FIELDS, ...result };
}

function state(store) {
  const cache = { bankAccounts: [], payables: [], receivables: [], ...store.cache };
  if (store.balance && cache.source === 'import') {
    cache.bankAccounts = [{ id: 'manuel', name: 'Solde saisi', currency: 'EUR', balance: store.balance.amount }];
  }
  return {
    sync: {
      source: cache.source || null,
      syncedAt: cache.syncedAt || null,
      tokenConfigured: Boolean(TOKEN),
      imports: cache.imports || {},
      balance: store.balance || null,
    },
    settings: { ...DEFAULT_SETTINGS, ...store.settings },
    planned: store.planned,
    forecast: buildForecast({ ...cache, planned: store.planned, settings: store.settings, today: today() }),
  };
}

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
const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
const ISO = /^\d{4}-\d{2}-\d{2}$/;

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

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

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
    if (route === 'GET /api/state') {
      if (!store.cache) await (syncing ??= sync(store).finally(() => (syncing = null)));
      return json(res, 200, state(store));
    }
    if (route === 'POST /api/sync') {
      await (syncing ??= sync(store).finally(() => (syncing = null)));
      return json(res, 200, state(await loadStore()));
    }
    if (route === 'POST /api/import/preview') {
      const { items, ...preview } = parseImport(await readBody(req, 3e7));
      return json(res, 200, { ...preview, sample: items.slice(0, 5) });
    }
    if (route === 'POST /api/import') {
      const body = await readBody(req, 3e7);
      const { items, stats } = parseImport(body);
      if (!stats.rows) throw bad('Aucune facture reconnue dans ce fichier.');
      leaveDemo(store);
      store.cache[body.kind] = items;
      store.cache.imports = {
        ...store.cache.imports,
        [body.kind]: { filename: String(body.filename || '').slice(0, 200), at: new Date().toISOString(), count: stats.open, total: stats.total },
      };
      await saveStore(store);
      return json(res, 200, state(store));
    }
    if (route === 'PUT /api/balance') {
      const amount = Number((await readBody(req)).amount);
      if (!Number.isFinite(amount) || Math.abs(amount) > 1e10) throw bad('Solde invalide');
      leaveDemo(store);
      store.balance = { amount, at: new Date().toISOString() };
      await saveStore(store);
      return json(res, 200, state(store));
    }
    if (route === 'PUT /api/settings') {
      store.settings = parseSettings(await readBody(req));
      await saveStore(store);
      return json(res, 200, state(store));
    }
    if (route === 'POST /api/planned') {
      store.planned.push(parsePlanned(await readBody(req)));
      await saveStore(store);
      return json(res, 201, state(store));
    }
    const del = route.match(/^DELETE \/api\/planned\/([\w-]+)$/);
    if (del) {
      store.planned = store.planned.filter((p) => p.id !== del[1]);
      await saveStore(store);
      return json(res, 200, state(store));
    }
    return json(res, 404, { error: 'Route inconnue' });
  }

  if (req.method !== 'GET') return json(res, 405, { error: 'Méthode non autorisée' });
  const file = path.join(PUBLIC, url.pathname === '/' ? 'index.html' : path.normalize(url.pathname));
  if (!file.startsWith(PUBLIC + path.sep) || !existsSync(file)) return json(res, 404, { error: 'Introuvable' });
  res.writeHead(200, { 'content-type': `${MIME[path.extname(file)] || 'application/octet-stream'}; charset=utf-8` });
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
    console.log(`Trésorerie : http://localhost:${PORT}  (${TOKEN ? 'connecté à Pennylane' : 'mode démonstration — aucun jeton Pennylane'})`);
  });
