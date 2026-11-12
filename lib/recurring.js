// Détection des prélèvements récurrents dans un historique bancaire :
// pour chaque bénéficiaire qui revient à intervalle régulier, on estime
// la cadence, le jour habituel et le montant probable du prochain prélèvement.
import { toDate, toIso, diffDays } from './forecast.js';

const strip = (s) =>
  String(s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase();

// Mots sans valeur d'identification dans un libellé bancaire
const NOISE = new Set(
  `PRLV PRELEVEMENT PRELEVEMENTS PRELEV SEPA VIR VIREMENT VIREMENTS VIRT CB CARTE PAIEMENT PAR DE DU DES LA LE LES EN AU AUX
   FAVEUR EMIS EMISE RECU EUROPEEN EUROPEENNE REF REFERENCE FACT FACTURE NUM NO MANDAT ID ICS RUM INST WEB POUR ET SUR MOTIF
   JANVIER FEVRIER MARS AVRIL MAI JUIN JUILLET AOUT SEPTEMBRE OCTOBRE NOVEMBRE DECEMBRE
   JAN FEV MAR AVR JUIL JUL SEPT SEP OCT NOV DEC MOIS TRIMESTRE EUR`.split(/\s+/),
);

/** Clé de regroupement : le libellé sans références, dates ni mots génériques. */
export function payeeKey(label) {
  return strip(label)
    .split(/[^A-Z0-9]+/)
    .filter((t) => t.length > 1 && !/\d/.test(t) && !NOISE.has(t))
    .slice(0, 3)
    .join(' ');
}

// Charges qui ne passent normalement pas par une facture fournisseur.
const CATEGORIES = [
  ['Charges sociales', /URSSAF|AGIRC|ARRCO|MALAKOFF|HUMANIS|KLESIA|PREVOYANCE|RETRAITE|MUTUELLE|APICIL|AG2R|FRANCE TRAVAIL|POLE EMPLOI/],
  ['Impôts et taxes', /DGFIP|D\.G\.F\.I\.P|DIRECTION GENERALE DES FIN|IMPOT|\bTVA\b|TRESOR PUBLIC|FINANCES PUBLIQUES|\bSIE\b|\bCFE\b|\bCVAE\b/],
  ['Salaires', /SALAIRE|\bPAIE\b|REMUNERATION/],
  ['Loyer', /LOYER|\bBAIL\b|\bSCI\b/],
  ['Emprunt et crédit-bail', /\bPRET\b|EMPRUNT|CREDIT[- ]BAIL|LEASING|\bLOA\b|\bLLD\b|ECHEANCE/],
  ['Virements réguliers', /VIREMENT (POUR|VERS|EMIS)|VIR (SEPA )?(POUR|VERS|EMIS)/],
  ['Frais bancaires', /FRAIS|COMMISSION|COTISATION (CARTE|COMPTE)|AGIOS|INTERETS DEBITEURS/],
];

const CADENCES = [
  { frequency: 'weekly', min: 6, max: 8, period: 7, need: 4 },
  { frequency: 'monthly', min: 20, max: 40, period: 31, need: 3 },
  { frequency: 'quarterly', min: 80, max: 100, period: 92, need: 2 },
  { frequency: 'yearly', min: 350, max: 380, period: 366, need: 2 },
];

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor((s.length - 1) / 2)];
};

function nextStart(lastDate, frequency, day) {
  const d = toDate(lastDate);
  if (frequency === 'weekly') return toIso(new Date(d.getTime() + 7 * 86400000));
  const months = { monthly: 1, quarterly: 3, yearly: 12 }[frequency];
  const first = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(day, last));
  return toIso(first);
}

/**
 * @param {Array<{date:string,label:string,counterparty?:string,amount:number}>} transactions
 * @returns suggestions triées par montant décroissant
 */
export function detectRecurring(transactions) {
  if (!transactions.length) return [];
  const latest = transactions.reduce((m, t) => (t.date > m ? t.date : m), transactions[0].date);
  const groups = new Map();
  for (const t of transactions) {
    if (!(t.amount < 0)) continue; // décaissements uniquement
    const key = payeeKey(t.counterparty || t.label);
    if (!key) continue;
    const g = groups.get(key) || { key, text: '', byDate: new Map() };
    g.text = strip(`${t.counterparty || ''} ${t.label}`);
    // Plusieurs lignes le même jour pour un même bénéficiaire : une seule échéance
    g.byDate.set(t.date, (g.byDate.get(t.date) || 0) + Math.abs(t.amount));
    groups.set(key, g);
  }

  const out = [];
  for (const g of groups.values()) {
    const occ = [...g.byDate].map(([date, amount]) => ({ date, amount })).sort((a, b) => a.date.localeCompare(b.date));
    if (occ.length < 2) continue;
    const gaps = occ.slice(1).map((o, i) => diffDays(o.date, occ[i].date));
    const cadence = CADENCES.map((c) => ({ ...c, hits: gaps.filter((x) => x >= c.min && x <= c.max).length })).sort((a, b) => b.hits - a.hits)[0];
    if (occ.length < cadence.need || cadence.hits / gaps.length < 0.6) continue;
    const last = occ[occ.length - 1];
    if (diffDays(latest, last.date) > cadence.period * 1.6) continue; // prélèvement arrêté

    const recent = occ.slice(-6);
    const last3 = occ.slice(-3).map((o) => o.amount);
    const amount = Math.round((last3.reduce((a, b) => a + b, 0) / last3.length) * 100) / 100;
    const amounts = recent.map((o) => o.amount);
    const variable = (Math.max(...amounts) - Math.min(...amounts)) / amount > 0.1;
    const day = median(recent.map((o) => toDate(o.date).getUTCDate()));
    const category = CATEGORIES.find(([, re]) => re.test(g.text))?.[0] || null;

    out.push({
      key: g.key,
      label: g.key.toLowerCase().replace(/(^|\s)\S/g, (c) => c.toUpperCase()),
      category: category || 'Autre prélèvement régulier',
      // Pré-sélectionné seulement si la charge n'a normalement pas de facture
      // fournisseur (sinon elle serait comptée deux fois).
      recommended: Boolean(category),
      frequency: cadence.frequency,
      amount,
      variable,
      min: Math.min(...amounts),
      max: Math.max(...amounts),
      day,
      count: occ.length,
      lastDate: last.date,
      startDate: nextStart(last.date, cadence.frequency, day),
    });
  }
  return out.sort((a, b) => Number(b.recommended) - Number(a.recommended) || b.amount - a.amount);
}
