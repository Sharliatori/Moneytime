// Import des exports Pennylane (listes de factures fournisseurs / clients) :
// repérage des colonnes puis conversion en factures non soldées.

export const FIELDS = [
  { key: 'counterparty', label: 'Tiers (fournisseur / client)' },
  { key: 'label', label: 'Libellé ou n° de facture' },
  { key: 'date', label: 'Date de facture' },
  { key: 'deadline', label: "Date d'échéance" },
  { key: 'amount', label: 'Montant TTC', required: true },
  { key: 'remaining', label: 'Reste à payer / à encaisser' },
  { key: 'status', label: 'Statut de paiement' },
];

const norm = (s) =>
  String(s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

// Synonymes par ordre de priorité. L'ordre des champs compte : les plus
// spécifiques (échéance, reste à payer) sont attribués avant les génériques.
const SYNONYMS = [
  ['deadline', ['date d echeance', 'date echeance', 'echeance', 'date limite', 'due date', 'deadline', 'due']],
  ['remaining', ['reste a payer', 'reste a encaisser', 'restant du', 'reste du', 'montant restant', 'restant', 'remaining', 'solde', 'reste']],
  ['status', ['statut de paiement', 'statut paiement', 'etat du paiement', 'payment status', 'statut', 'etat', 'status', 'paiement']],
  ['amount', ['montant ttc', 'total ttc', 'ttc', 'amount', 'montant', 'total']],
  ['date', ['date de facture', 'date facture', 'date d emission', 'date emission', 'invoice date', 'date', 'emission']],
  ['counterparty', ['fournisseur', 'client', 'tiers', 'supplier', 'customer', 'raison sociale', 'nom']],
  ['label', ['libelle', 'label', 'numero de facture', 'n de facture', 'numero facture', 'invoice number', 'numero', 'reference', 'facture']],
];

export const TX_FIELDS = [
  { key: 'date', label: "Date de l'opération", required: true },
  { key: 'label', label: 'Libellé', required: true },
  { key: 'counterparty', label: 'Tiers (si disponible)' },
  { key: 'amount', label: 'Montant (négatif = sortie)' },
  { key: 'debit', label: 'Débit (si colonnes séparées)' },
  { key: 'credit', label: 'Crédit (si colonnes séparées)' },
  { key: 'balance', label: 'Solde après opération' },
  { key: 'state', label: 'État (rejetée, finalisée…)' },
  { key: 'category', label: 'Catégorie Pennylane' },
];

const TX_SYNONYMS = [
  ['balance', ['solde apres operation', 'solde', 'balance']],
  ['category', ['suivi de tresorerie', 'categorie', 'category']],
  ['state', ['etat', 'etat de la transaction', 'status']],
  ['debit', ['debit', 'sortie', 'sorties', 'depense', 'decaissement']],
  ['credit', ['credit', 'entree', 'entrees', 'recette', 'encaissement']],
  ['amount', ['montant', 'amount']],
  ['date', ['date de l operation', 'date d operation', 'date operation', 'date comptable', 'date', 'date de valeur']],
  ['label', ['libelle', 'label', 'intitule', 'description', 'detail', 'operation', 'transaction']],
  ['counterparty', ['tiers', 'fournisseur', 'contrepartie', 'beneficiaire', 'counterparty', 'nom']],
];

function guessMapping(headers, SYNONYMS) {
  const h = headers.map(norm);
  const used = new Set();
  const mapping = {};
  for (const [field, synonyms] of SYNONYMS) {
    let found = -1;
    for (const syn of synonyms) {
      found = h.findIndex((x, i) => !used.has(i) && x === syn);
      if (found < 0) {
        found = h.findIndex((x, i) => {
          if (used.has(i) || !(` ${x} `).includes(` ${syn} `)) return false;
          // Un montant HT ou de TVA n'est pas le montant TTC.
          return !(field === 'amount' && /\b(ht|hors taxe|tva)\b/.test(x) && !/\bttc\b/.test(x));
        });
      }
      if (found >= 0) break;
    }
    if (found >= 0) {
      mapping[field] = found;
      used.add(found);
    }
  }
  return mapping;
}

/** Repère la ligne d'en-têtes (les exports ont parfois des lignes de titre). */
export function detect(rows, synonyms = SYNONYMS) {
  let best = { headerIndex: 0, mapping: {}, score: -1 };
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    if (rows[i].some((c) => typeof c === 'number')) continue;
    const mapping = guessMapping(rows[i], synonyms);
    const score = Object.keys(mapping).length;
    if (score > best.score) best = { headerIndex: i, mapping, score };
  }
  const headers = (rows[best.headerIndex] || []).map((c, i) => String(c).trim() || `Colonne ${i + 1}`);
  return { headerIndex: best.headerIndex, headers, mapping: best.mapping };
}

export function parseAmount(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  // Les exports utilisent parfois un signe moins typographique (\u2212) et des espaces insécables.
  let s = String(v ?? '').replace(/[\u2212\u2013\u2010\u2011]/g, '-').replace(/[\s\u00a0\u202f\u2009€$£]|EUR/gi, '');
  if (!s) return null;
  const neg = /^\(.*\)$/.test(s) || /^-|-$/.test(s);
  s = s.replace(/[()+-]/g, '');
  const comma = s.lastIndexOf(',');
  const dot = s.lastIndexOf('.');
  if (comma > dot) s = s.replace(/\./g, '').replace(',', '.'); // 1.234,56
  else if (dot > comma) s = s.replace(/,/g, ''); // 1,234.56
  if (!/^\d*\.?\d+$/.test(s)) return null;
  return (neg ? -1 : 1) * Number(s);
}

const MONTHS = ['janv', 'fev', 'mars', 'avr', 'mai', 'juin', 'juil', 'aou', 'sept', 'oct', 'nov', 'dec'];
const pad = (n) => String(n).padStart(2, '0');
const valid = (y, m, d) => y > 1990 && y < 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31;

export function parseDate(v) {
  if (typeof v === 'number') {
    // Numéro de série Excel (jours depuis le 30/12/1899)
    if (v < 20000 || v > 80000) return null;
    return new Date(Math.round((v - 25569) * 86400000)).toISOString().slice(0, 10);
  }
  const s = String(v ?? '').trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m && valid(+m[1], +m[2], +m[3])) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})\b/);
  if (m) {
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    if (valid(y, +m[2], +m[1])) return `${y}-${pad(m[2])}-${pad(m[1])}`; // jj/mm/aaaa
  }
  // « 12 nov. 2026 », « 3 février 2026 »
  m = norm(s).match(/^(\d{1,2}) ([a-z]{3,9}) (\d{4})\b/);
  if (m) {
    const month = MONTHS.findIndex((x) => m[2].startsWith(x)) + 1;
    if (month && valid(+m[3], month, +m[1])) return `${m[3]}-${pad(month)}-${pad(m[1])}`;
  }
  if (/^\d{5}(\.\d+)?$/.test(s)) return parseDate(Number(s));
  return null;
}

/** Vrai si le statut indique une facture soldée ou annulée. */
export function isSettled(status) {
  const s = norm(status);
  if (!s || /^(non|not|un|im|partiel|partial)/.test(s) || /\b(non|partiel\w*|a payer|en attente|retard)\b/.test(s)) return false;
  return /^(pay|paid|regl|encaiss|sold|lettr|annul|cancel|rembours|refund)/.test(s);
}

/**
 * @returns {{items, stats, warnings}}
 *   items : factures non soldées {id, label, counterparty, date, deadline, total, remaining}
 */
export function convert(rows, headerIndex, mapping, kind) {
  const col = (row, field) => (mapping[field] != null && mapping[field] >= 0 ? row[mapping[field]] : undefined);
  const has = (field) => mapping[field] != null && mapping[field] >= 0;
  if (!has('amount') && !has('remaining')) throw new Error('Indiquez au moins la colonne du montant TTC.');

  const items = [];
  const stats = { rows: 0, open: 0, settled: 0, skipped: 0, noDeadline: 0, total: 0 };
  for (const row of rows.slice(headerIndex + 1)) {
    const amount = has('amount') ? parseAmount(col(row, 'amount')) : null;
    const rest = has('remaining') ? parseAmount(col(row, 'remaining')) : null;
    const date = parseDate(col(row, 'date'));
    const deadline = parseDate(col(row, 'deadline'));
    const counterparty = String(col(row, 'counterparty') ?? '').trim();
    const label = String(col(row, 'label') ?? '').trim();
    // Lignes de total, de sous-titre ou vides
    const undated = (has('date') || has('deadline')) && !date && !deadline;
    if ((amount == null && rest == null) || undated || /^(sous[ -]?)?totau?x?\b/i.test(counterparty) || (!date && !deadline && !counterparty)) {
      stats.skipped++;
      continue;
    }
    stats.rows++;
    const remaining = rest != null ? rest : amount;
    if (!remaining || (has('status') && rest == null && isSettled(col(row, 'status')))) {
      stats.settled++;
      continue;
    }
    if (!deadline) stats.noDeadline++;
    stats.open++;
    stats.total += remaining;
    items.push({
      id: `${kind}-${items.length + 1}`,
      label: label || (kind === 'payables' ? 'Facture fournisseur' : 'Facture client'),
      counterparty,
      date,
      deadline,
      total: amount ?? remaining,
      remaining: Math.round(remaining * 100) / 100,
    });
  }
  stats.total = Math.round(stats.total * 100) / 100;

  const warnings = [];
  if (!stats.rows) warnings.push('Aucune facture reconnue : vérifiez les colonnes choisies.');
  const negatives = items.filter((it) => it.remaining < 0).length;
  const suspect = items.length >= 3 && negatives > items.length / 2;
  if (suspect) {
    warnings.push('La plupart des montants sont négatifs : ce fichier ressemble à un relevé bancaire, pas à une liste de factures. Si c\'est le cas, annulez et importez-le dans le bloc « Relevé bancaire ».');
  }
  if (!has('remaining') && !has('status')) {
    warnings.push("Ni « reste à payer » ni « statut de paiement » : toutes les lignes sont considérées comme non payées. Exportez uniquement les factures non payées, ou indiquez l'une de ces colonnes.");
  } else if (!has('remaining')) {
    warnings.push('Sans colonne « reste à payer », une facture partiellement payée est comptée pour son montant total.');
  }
  if (!has('deadline')) warnings.push("Sans colonne d'échéance, chaque facture est supposée échue 30 jours après sa date.");
  else if (stats.noDeadline) warnings.push(`${stats.noDeadline} facture(s) sans échéance : supposée(s) échue(s) 30 jours après leur date.`);
  if (!has('counterparty')) warnings.push('Sans colonne de tiers, les factures ne seront pas nommées dans l\'échéancier.');
  return { items, stats, warnings, suspect };
}

export const detectTransactions = (rows) => detect(rows, TX_SYNONYMS);

/** Convertit un export de transactions bancaires. */
export function convertTransactions(rows, headerIndex, mapping) {
  const has = (field) => mapping[field] != null && mapping[field] >= 0;
  const col = (row, field) => (has(field) ? row[mapping[field]] : undefined);
  if (!has('date') || !has('label')) throw new Error('Indiquez les colonnes de date et de libellé.');
  if (!has('amount') && !has('debit') && !has('credit')) throw new Error('Indiquez la colonne du montant, ou celles du débit et du crédit.');

  const transactions = [];
  let skipped = 0;
  let rejected = 0;
  let balance = null;
  const balances = [];
  for (const row of rows.slice(headerIndex + 1)) {
    const date = parseDate(col(row, 'date'));
    let amount = has('amount') ? parseAmount(col(row, 'amount')) : null;
    if (amount == null && (has('debit') || has('credit'))) {
      const debit = parseAmount(col(row, 'debit'));
      const credit = parseAmount(col(row, 'credit'));
      if (debit != null || credit != null) amount = (credit || 0) - Math.abs(debit || 0);
    }
    if (!date || amount == null) {
      skipped++;
      continue;
    }
    // Un prélèvement rejeté ou annulé n'a pas réellement été payé.
    if (/rejet|annul|refus|echou|cancel|reject|failed/.test(norm(col(row, 'state')))) {
      rejected++;
      continue;
    }
    const t = {
      date,
      label: String(col(row, 'label') ?? '').trim(),
      counterparty: String(col(row, 'counterparty') ?? '').trim(),
      category: String(col(row, 'category') ?? '').trim(),
      amount,
    };
    const b = has('balance') ? parseAmount(col(row, 'balance')) : null;
    if (b != null) balances.push({ amount: b, date });
    transactions.push(t);
  }
  // Solde le plus récent : dernière ligne du dernier jour si le fichier est
  // trié du plus ancien au plus récent, première ligne sinon.
  const ascending = transactions.length > 1 && transactions[0].date < transactions[transactions.length - 1].date;
  for (const b of balances) {
    if (!balance || b.date > balance.date || (ascending && b.date === balance.date)) balance = b;
  }
  const dates = transactions.map((t) => t.date).sort();
  const stats = {
    rows: transactions.length,
    skipped,
    rejected,
    debits: transactions.filter((t) => t.amount < 0).length,
    from: dates[0] || null,
    to: dates[dates.length - 1] || null,
  };
  const warnings = [];
  if (!stats.rows) warnings.push('Aucune opération reconnue : vérifiez les colonnes choisies.');
  else if (!stats.debits) warnings.push('Aucune sortie d\'argent trouvée : les débits doivent être négatifs, ou dans une colonne « débit ».');
  if (stats.from && (toMs(stats.to) - toMs(stats.from)) / 86400000 < 75) {
    warnings.push('Moins de 3 mois d\'historique : exportez 6 à 12 mois pour repérer les charges mensuelles, et plus de 12 mois pour les trimestrielles et annuelles.');
  }
  return { transactions, balance, stats, warnings };
}
const toMs = (iso) => Date.parse(`${iso}T00:00:00Z`);

/** Devine le type de fichier : relevé bancaire, factures fournisseurs ou clients. */
export function detectKind(rows, filename) {
  const fn = norm(filename);
  const inv = detect(rows);
  const tx = detectTransactions(rows);
  const headers = inv.headers.map(norm).join(' | ');
  const looksTx = tx.mapping.date != null && tx.mapping.label != null && (tx.mapping.amount != null || tx.mapping.debit != null);
  const looksInv = inv.mapping.deadline != null || (/facture/.test(headers) && inv.mapping.amount != null);
  if (/transaction|releve|bancaire|banque/.test(fn) || (looksTx && !looksInv)) return 'transactions';
  if (/client|vente|customer/.test(fn)) return 'receivables';
  if (/fournisseur|achat|supplier/.test(fn)) return 'payables';
  if (/\bclient/.test(headers) && !/fournisseur/.test(headers)) return 'receivables';
  return 'payables';
}

/** Nom de société d'après le nom du fichier (« PENNYLANE_MA_SOCIETE_Transactions_bancaires.xlsx »). */
export function guessCompany(filename) {
  const base = String(filename || '').replace(/\.[a-z0-9]+$/i, '');
  const m = base.match(/^pennylane[_\s-]+(.+?)[_\s-]+(transactions?|factures?|export|releve|achats?|ventes?)/i);
  if (!m) return '';
  // Les mots très courts sont des sigles (« AI », « SA ») : on les laisse en majuscules.
  return m[1].replace(/[_\s]+/g, ' ').trim().split(' ').map((w) => (w.length <= 2 ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1).toLowerCase())).join(' ');
}
