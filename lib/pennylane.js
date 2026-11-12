// Client minimal (lecture seule) pour l'API Pennylane v2.
// Référence : https://pennylane.readme.io/reference

const BASE = 'https://app.pennylane.com/api/external/v2';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class PennylaneError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function request(token, path, params = {}) {
  const url = new URL(BASE + path);
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') url.searchParams.set(k, v);
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, {
      headers: { accept: 'application/json', authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(30000),
    });
    if (res.status === 429 && attempt < 5) {
      await sleep((Number(res.headers.get('retry-after')) || 2 ** attempt) * 1000);
      continue;
    }
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      const hint =
        res.status === 401 ? ' — jeton invalide ou expiré'
        : res.status === 403 ? ' — droit (scope) manquant sur le jeton'
        : '';
      throw new PennylaneError(`Pennylane ${res.status} sur ${path}${hint} ${body.slice(0, 200)}`.trim(), res.status);
    }
    return res.json();
  }
}

/** Parcourt toutes les pages d'une liste (pagination par curseur). */
async function list(token, path, { filter, maxPages = 200 } = {}) {
  const items = [];
  let cursor;
  for (let page = 0; page < maxPages; page++) {
    const data = await request(token, path, {
      limit: 100,
      cursor,
      filter: filter ? JSON.stringify(filter) : undefined,
    });
    items.push(...(data.items || []));
    if (!data.has_more || !data.next_cursor) break;
    cursor = data.next_cursor;
  }
  return items;
}

/** Liste filtrée par date ; repli sans filtre si l'API refuse le filtre. */
async function listSince(token, path, since) {
  try {
    return await list(token, path, { filter: [{ field: 'date', operator: 'gteq', value: since }] });
  } catch (err) {
    if (err.status === 400 || err.status === 422) return list(token, path);
    throw err;
  }
}

const num = (v) => Number(v) || 0;

/** Si le jeton n'a pas accès à une ressource annexe, on s'en passe. */
const optional = (p) => p.catch((err) => (err.status === 403 || err.status === 404 ? [] : Promise.reject(err)));

export async function fetchPennylane(token, { since }) {
  const [bank, supplierInvoices, customerInvoices, suppliers, customers] = await Promise.all([
    list(token, '/bank_accounts'),
    listSince(token, '/supplier_invoices', since),
    listSince(token, '/customer_invoices', since),
    optional(list(token, '/suppliers')),
    optional(list(token, '/customers')),
  ]);
  const supplierName = new Map(suppliers.map((s) => [s.id, s.name]));
  const customerName = new Map(customers.map((c) => [c.id, c.name]));

  const open = (inv) => !inv.paid && num(inv.remaining_amount_with_tax) !== 0 && !inv.archived_at;

  return {
    bankAccounts: bank.map((a) => ({ id: a.id, name: a.name, currency: a.currency, balance: num(a.balance) })),
    payables: supplierInvoices.filter(open).map((inv) => ({
      id: inv.id,
      label: inv.label || inv.invoice_number || `Facture ${inv.id}`,
      counterparty: supplierName.get(inv.supplier?.id) || '',
      date: inv.date,
      deadline: inv.deadline,
      total: num(inv.amount),
      remaining: num(inv.remaining_amount_with_tax),
      paymentStatus: inv.payment_status,
    })),
    receivables: customerInvoices
      .filter((inv) => open(inv) && !inv.draft && inv.status !== 'cancelled')
      .map((inv) => ({
        id: inv.id,
        label: inv.label || inv.invoice_number || `Facture ${inv.id}`,
        counterparty: customerName.get(inv.customer?.id) || '',
        date: inv.date,
        deadline: inv.deadline,
        total: num(inv.amount),
        remaining: num(inv.remaining_amount_with_tax),
        paymentStatus: inv.status,
      })),
  };
}
