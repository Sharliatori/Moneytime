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
   JAN FEV MAR AVR JUIL JUL SEPT SEP OCT NOV DEC MOIS TRIMESTRE EUR REMUNERATION GERANT GERANTE REPRESENTATION COTISATIONS`.split(/\s+/),
);

/** Clé de regroupement : le libellé sans références, dates ni mots génériques. */
export function payeeKey(label) {
  return strip(label)
    .split(/[^A-Z0-9]+/)
    .filter((t) => t.length > 1 && !/\d/.test(t) && !NOISE.has(t))
    .slice(0, 3)
    .join(' ');
}

// [catégorie, motif, sans facture fournisseur ?]
const CATEGORIES = [
  ['Charges sociales', /URSSAF|AGIRC|ARRCO|MALAKOFF|HUMANIS|KLESIA|PREVOYANCE|RETRAITE|MUTUELLE|APICIL|AG2R|FRANCE TRAVAIL|POLE EMPLOI/, true],
  ['Impôts et taxes', /DGFIP|D\.G\.F\.I\.P|DIRECTION GENERALE DES FIN|IMPOT|\bTVA\b|TRESOR PUBLIC|FINANCES PUBLIQUES|\bSIE\b|\bCFE\b|\bCVAE\b|\bCA3\b|\bCA12\b/, true],
  ['Salaires et rémunérations', /SALAIRE|\bPAIE\b|REMUNERATION/, true],
  ['Loyer', /LOYER|\bBAIL\b|\bSCI\b/, true],
  ['Emprunt et crédit-bail', /\bPRET\b|EMPRUNT|CREDIT[- ]BAIL|LEASING|\bLOA\b|\bLLD\b|ECHEANCE/, true],
  ['Virements émis', /VIREMENT (POUR|VERS|EMIS)|VIR (SEPA )?(POUR|VERS|EMIS)/, true],
  ['Frais bancaires', /FRAIS (BANCAIRE|DE TENUE|DE COMPTE)|COMMISSION|COTISATION (CARTE|COMPTE)|AGIOS|INTERETS DEBITEURS|\bSWAN\b|REJECTION|\bREJET\b/, true],
  ['Logiciels et abonnements', /GOCARDLESS|PENNYLANE|\bOVH\b|GOOGLE|MICROSOFT|ADOBE|NOTION|SLACK|OPENAI|ANTHROPIC|GITHUB|\bAWS\b|AMAZON WEB/, false],
  ['Honoraires et conseil', /EXPERT|COMPTAB|AVOCAT|ACCOMPAGNEMENT|CONSEIL|HONORAIRE/, false],
  ['Assurances', /ASSURANCE|\bAXA\b|ALLIANZ|\bMAIF\b|\bMMA\b|GENERALI|HISCOX/, false],
  ['Télécoms', /ORANGE|\bSFR\b|BOUYGUES|\bFREE\b/, false],
  ['Déplacements et repas', /SNCF|\bUBER\b|TAXI|HOTEL|RESTAURANT|AIR FRANCE|PEAGE|TOTAL ?ENERGIES|PARKING/, false],
];

/** Catégorie d'un mouvement bancaire d'après son libellé et son sens. */
export function categorize(text, amount, own = '') {
  if (amount > 0) return { category: 'Encaissements', noInvoice: false };
  const t = strip(text);
  const hit = CATEGORIES.find(([, re]) => re.test(t));
  // À défaut de règle, on reprend la catégorie déjà attribuée dans Pennylane.
  if (!hit && own) return { category: own, noInvoice: false };
  return hit ? { category: hit[0], noInvoice: hit[2] } : { category: 'Autres dépenses', noInvoice: false };
}

// Échéances connues : un même nom quel que soit le libellé (la DGFiP et le SIE
// prélèvent la même TVA sous des intitulés différents).
const KNOWN = [
  ['URSSAF', /URSSAF/],
  ['TVA', /\bTVA\d?\b|\bCA3\b|\bCA12\b|3310CA3/],
  ['Impôt sur les sociétés', /IMPOT (SUR LES )?SOCIETES|ACOMPTE.*\bIS\b|\bIS\b.*ACOMPTE|\b257[12]\b/],
  ['CFE', /\bCFE\b/],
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
const flat = (s) => ` ${strip(s).replace(/[^A-Z0-9]+/g, ' ').trim()} `;

/**
 * @param {Array<{date:string,label:string,counterparty?:string,amount:number}>} transactions
 * @param {{hasReceivables?:boolean, group?:string[]}} options  group : noms des autres sociétés du groupe
 * @returns suggestions : dépenses puis recettes, par montant décroissant
 */
export function detectRecurring(transactions, { hasReceivables = false, group = [] } = {}) {
  if (!transactions.length) return [];
  const latest = transactions.reduce((m, t) => (t.date > m ? t.date : m), transactions[0].date);
  const groups = new Map();
  for (const t of transactions) {
    if (!t.amount) continue;
    const type = t.amount < 0 ? 'depense' : 'recette';
    const text = strip(`${t.counterparty || ''} ${t.label}`);
    const sister = group.find((name) => flat(text).includes(flat(name)));
    const known = type === 'depense' && !sister ? KNOWN.find(([, re]) => re.test(text))?.[0] : null;
    // La clé vient du libellé seul : la colonne « tiers » n'est pas toujours remplie.
    const base = sister ? flat(sister).trim() : known ? strip(known) : payeeKey(t.label) || payeeKey(t.counterparty);
    if (!base) continue;
    const key = type === 'recette' ? `+${base}` : base;
    const g = groups.get(key) || { key, base, type, sister, known, text: '', byDate: new Map() };
    g.text = text;
    // Plusieurs lignes le même jour pour un même bénéficiaire : une seule échéance
    g.byDate.set(t.date, (g.byDate.get(t.date) || 0) + Math.abs(t.amount));
    groups.set(key, g);
  }

  const out = [];
  for (const g of groups.values()) {
    const occ = [...g.byDate].map(([date, amount]) => ({ date, amount })).sort((a, b) => a.date.localeCompare(b.date));
    const cat = categorize(g.text, g.type === 'recette' ? 1 : -1);
    const sure = cat.noInvoice || Boolean(g.sister);
    const last = occ[occ.length - 1];
    let cadence;
    let guess = false;
    if (occ.length === 1) {
      // Une échéance sociale ou fiscale vue une seule fois : on la propose quand même,
      // avec une cadence supposée, pour qu'elle ne soit pas oubliée.
      if (!g.known) continue;
      const quarterly = /\dE?TR\d|TRIM|\bT[1-4]\b/.test(g.text) || g.known === 'Impôt sur les sociétés';
      cadence = CADENCES.find((c) => c.frequency === (g.known === 'CFE' ? 'yearly' : quarterly ? 'quarterly' : 'monthly'));
      guess = true;
    } else {
      const gaps = occ.slice(1).map((o, i) => diffDays(o.date, occ[i].date));
      cadence = CADENCES.map((c) => ({ ...c, hits: gaps.filter((x) => x >= c.min && x <= c.max).length })).sort((a, b) => b.hits - a.hits)[0];
      // Deux occurrences suffisent pour une charge sociale, fiscale ou intra-groupe.
      if (occ.length < Math.min(cadence.need, sure ? 2 : 9) || cadence.hits / gaps.length < 0.6) continue;
    }
    if (diffDays(latest, last.date) > cadence.period * 1.6) continue; // mouvement arrêté

    const recent = occ.slice(-6);
    const last3 = occ.slice(-3).map((o) => o.amount);
    const amount = Math.round((last3.reduce((a, b) => a + b, 0) / last3.length) * 100) / 100;
    const amounts = recent.map((o) => o.amount);
    const variable = (Math.max(...amounts) - Math.min(...amounts)) / amount > 0.1;
    const day = median(recent.map((o) => toDate(o.date).getUTCDate()));

    out.push({
      key: g.key,
      type: g.type,
      label: g.sister || g.known || g.base.toLowerCase().replace(/(^|\s)\S/g, (c) => c.toUpperCase()),
      category: g.sister
        ? `Flux intra-groupe (${g.sister})`
        : g.type === 'recette' ? 'Encaissement régulier' : cat.category === 'Autres dépenses' ? 'Autre prélèvement régulier' : cat.category,
      // Pré-sélectionné seulement si le mouvement n'a normalement pas de facture
      // importée par ailleurs (sinon il serait compté deux fois), et si la cadence est établie.
      recommended: !guess && (g.sister ? true : g.type === 'recette' ? !hasReceivables : cat.noInvoice),
      guess,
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
  return out.sort((a, b) => a.type.localeCompare(b.type) || Number(b.recommended) - Number(a.recommended) || b.amount - a.amount);
}
