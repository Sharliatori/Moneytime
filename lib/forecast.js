// Moteur de prévision : transforme factures, charges récurrentes et engagements
// en un échéancier daté, puis en solde projeté jour par jour.

const DAY = 86400000;

export const toDate = (iso) => new Date(`${iso}T00:00:00Z`);
export const toIso = (d) => d.toISOString().slice(0, 10);
export const addDays = (iso, n) => toIso(new Date(toDate(iso).getTime() + n * DAY));
export const diffDays = (a, b) => Math.round((toDate(a) - toDate(b)) / DAY);
const cents = (n) => Math.round(Number(n) * 100);
const euros = (c) => c / 100;

export const DEFAULT_SETTINGS = {
  horizonDays: 90, // fenêtre de prévision
  safetyReserve: 10000, // matelas de trésorerie à ne jamais entamer (€)
  receivableWeight: 100, // % des encaissements clients pris en compte
  overdueReceivableDelayDays: 15, // délai supposé d'encaissement d'une facture client en retard
};

/** Ajoute n mois en conservant le jour d'origine (31 → dernier jour du mois). */
function addMonths(iso, n, anchorDay) {
  const d = toDate(iso);
  const first = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(anchorDay, last));
  return toIso(first);
}

/** Dates d'occurrence d'un élément planifié dans [from, to] (bornes incluses). */
export function occurrences(item, from, to) {
  const out = [];
  const end = item.endDate && item.endDate < to ? item.endDate : to;
  const start = item.startDate;
  if (!start || start > end) return out;
  const freq = item.frequency || 'once';
  if (freq === 'once') {
    if (start >= from) out.push(start);
    return out;
  }
  const anchorDay = toDate(start).getUTCDate();
  const monthsStep = { monthly: 1, quarterly: 3, yearly: 12 }[freq];
  for (let i = 0, cur = start; cur <= end && i < 5000; i++) {
    if (cur >= from) out.push(cur);
    cur = monthsStep ? addMonths(start, monthsStep * (i + 1), anchorDay) : addDays(start, 7 * (i + 1));
  }
  return out;
}

/**
 * @param {object} input
 *   bankAccounts [{name, balance}]
 *   payables     [{id, label, counterparty, deadline, date, remaining}]  factures fournisseurs non soldées
 *   receivables  [{id, label, counterparty, deadline, date, remaining}]  factures clients non soldées
 *   planned      [{id, label, type:'depense'|'recette', amount, frequency, startDate, endDate, committed}]
 *   settings, today (ISO)
 */
export function buildForecast({ bankAccounts = [], payables = [], receivables = [], planned = [], settings = {}, today }) {
  const s = { ...DEFAULT_SETTINGS, ...settings };
  const horizon = Math.max(7, Math.min(365, Number(s.horizonDays) || 90));
  const end = addDays(today, horizon);
  const weight = Math.max(0, Math.min(100, Number(s.receivableWeight))) / 100;
  const events = [];

  for (const inv of payables) {
    const amount = cents(inv.remaining);
    if (!amount) continue;
    const due = inv.deadline || addDays(inv.date || today, 30);
    const overdue = due < today;
    events.push({
      // Une facture fournisseur en retard est supposée payée immédiatement.
      date: overdue ? today : due,
      dueDate: due,
      overdue,
      daysLate: overdue ? diffDays(today, due) : 0,
      kind: 'fournisseur',
      label: inv.label || 'Facture fournisseur',
      counterparty: inv.counterparty || '',
      entity: inv.entity || '',
      amountCents: -amount,
      ref: inv.id,
    });
  }

  for (const inv of receivables) {
    const amount = cents(inv.remaining);
    if (!amount) continue;
    const due = inv.deadline || addDays(inv.date || today, 30);
    const overdue = due < today;
    events.push({
      date: overdue ? addDays(today, Number(s.overdueReceivableDelayDays) || 0) : due,
      dueDate: due,
      overdue,
      daysLate: overdue ? diffDays(today, due) : 0,
      kind: 'client',
      label: inv.label || 'Facture client',
      counterparty: inv.counterparty || '',
      entity: inv.entity || '',
      amountCents: Math.round(amount * weight),
      nominalCents: amount,
      ref: inv.id,
    });
  }

  for (const item of planned) {
    const amount = cents(item.amount);
    if (!amount) continue;
    const sign = item.type === 'recette' ? 1 : -1;
    for (const date of occurrences(item, today, end)) {
      events.push({
        date,
        dueDate: date,
        overdue: false,
        daysLate: 0,
        kind: item.frequency && item.frequency !== 'once' ? 'recurrent' : item.committed ? 'engagement' : 'ponctuel',
        label: item.category || '',
        counterparty: item.label,
        entity: item.entity || '',
        amountCents: sign * Math.abs(amount),
        ref: item.id,
      });
    }
  }

  events.sort((a, b) => a.date.localeCompare(b.date) || a.amountCents - b.amountCents);

  // Solde projeté jour par jour
  const startCents = bankAccounts.reduce((sum, a) => sum + cents(a.balance), 0);
  const byDay = new Map();
  for (const e of events) {
    if (e.date > end) continue;
    const d = byDay.get(e.date) || { inCents: 0, outCents: 0 };
    if (e.amountCents >= 0) d.inCents += e.amountCents;
    else d.outCents += e.amountCents;
    byDay.set(e.date, d);
  }
  const daily = [];
  let balance = startCents;
  for (let i = 0; i <= horizon; i++) {
    const date = addDays(today, i);
    const d = byDay.get(date) || { inCents: 0, outCents: 0 };
    balance += d.inCents + d.outCents;
    daily.push({ date, balance: euros(balance), in: euros(d.inCents), out: euros(d.outCents) });
  }

  const reserveCents = cents(s.safetyReserve);
  const window = (days) => {
    const slice = daily.slice(0, Math.min(days, horizon) + 1);
    let low = slice[0];
    for (const p of slice) if (p.balance < low.balance) low = p;
    const inWin = events.filter((e) => e.date <= addDays(today, days));
    const sum = (f) => euros(inWin.filter(f).reduce((t, e) => t + e.amountCents, 0));
    return {
      days,
      lowBalance: low.balance,
      lowDate: low.date,
      // Montant que l'on peut dépenser aujourd'hui sans que le solde projeté
      // ne passe sous la réserve de sécurité à aucun moment de la fenêtre.
      available: euros(cents(low.balance) - reserveCents),
      toPay: -sum((e) => e.amountCents < 0),
      toReceive: sum((e) => e.amountCents > 0),
      endBalance: slice[slice.length - 1].balance,
    };
  };
  const windows = [...new Set([30, 60, 90, horizon])].filter((d) => d <= horizon).sort((a, b) => a - b).map(window);

  const firstBreach = daily.find((p) => cents(p.balance) < reserveCents);
  const visible = events.filter((e) => e.date <= end).map(({ amountCents, nominalCents, ...e }) => ({
    ...e,
    amount: euros(amountCents),
    ...(nominalCents != null ? { nominal: euros(nominalCents) } : {}),
  }));

  return {
    today,
    end,
    settings: s,
    startBalance: euros(startCents),
    bankAccounts,
    daily,
    windows,
    horizon: windows[windows.length - 1],
    firstBreach: firstBreach ? { date: firstBreach.date, balance: firstBreach.balance } : null,
    overduePayables: {
      count: visible.filter((e) => e.kind === 'fournisseur' && e.overdue).length,
      total: -visible.filter((e) => e.kind === 'fournisseur' && e.overdue).reduce((t, e) => t + e.amount, 0),
    },
    overdueReceivables: {
      count: visible.filter((e) => e.kind === 'client' && e.overdue).length,
      total: visible.filter((e) => e.kind === 'client' && e.overdue).reduce((t, e) => t + (e.nominal ?? e.amount), 0),
    },
    committed: -visible.filter((e) => e.kind === 'engagement').reduce((t, e) => t + e.amount, 0),
    events: visible,
  };
}
