import test from 'node:test';
import assert from 'node:assert/strict';
import { detectRecurring, payeeKey } from '../lib/recurring.js';
import { readCsv } from '../lib/tabular.js';
import { detectTransactions, convertTransactions } from '../lib/importer.js';

test('payeeKey : retire références, dates et mots génériques', () => {
  assert.equal(payeeKey('PRLV SEPA URSSAF RHONE ALPES REF 112026 FR76ZZZ123'), 'URSSAF RHONE ALPES');
  assert.equal(payeeKey('Prélèvement DGFIP impôt TVA 102026'), 'DGFIP IMPOT TVA');
  assert.equal(payeeKey('VIR SEPA SALAIRE NOVEMBRE DUPONT'), 'SALAIRE DUPONT');
  // Même client, numéros de facture différents
  assert.equal(payeeKey('F2026107 CLIENT SAS'), payeeKey('F2026096 CLIENT SAS'));
});

const tx = (date, label, amount) => ({ date, label, counterparty: '', amount });

test('détecte cadence, jour, montant estimé et prochaine échéance', () => {
  const list = [];
  for (let m = 5; m <= 10; m++) {
    const mm = String(m).padStart(2, '0');
    list.push(tx(`2026-${mm}-15`, `PRLV URSSAF ${mm}2026`, -(9000 + m * 100)));
    list.push(tx(`2026-${mm}-05`, 'PRLV SCI DUPARC LOYER', -3200));
    list.push(tx(`2026-${mm}-${String(m + 3).padStart(2, '0')}`, 'CB BOULANGERIE', -12));
    list.push(tx(`2026-${mm}-${String(m + 9).padStart(2, '0')}`, 'CB BOULANGERIE', -8));
    list.push(tx(`2026-${mm}-02`, 'VIR RECU CLIENT ABC', 5000));
  }
  list.push(tx('2026-03-15', 'DGFIP IS ACOMPTE', -2100), tx('2026-06-15', 'DGFIP IS ACOMPTE', -2100), tx('2026-09-15', 'DGFIP IS ACOMPTE', -2100));
  list.push(tx('2026-01-10', 'PRLV ANCIEN ABONNEMENT', -50), tx('2026-02-10', 'PRLV ANCIEN ABONNEMENT', -50), tx('2026-03-10', 'PRLV ANCIEN ABONNEMENT', -50));

  const found = detectRecurring(list);
  assert.deepEqual(found.map((f) => f.key), ['URSSAF', 'SCI DUPARC LOYER', 'IMPOT SUR LES SOCIETES', '+CLIENT ABC']);
  const [urssaf, loyer, is, client] = found;
  assert.equal(client.type, 'recette');
  assert.equal(client.amount, 5000);
  assert.equal(client.recommended, true);
  assert.equal(detectRecurring(list, { hasReceivables: true }).at(-1).recommended, false);
  assert.equal(urssaf.frequency, 'monthly');
  assert.equal(urssaf.amount, 9900); // moyenne des 3 derniers : 9800, 9900, 10000
  assert.equal(urssaf.variable, false);
  assert.equal(urssaf.startDate, '2026-11-15');
  assert.equal(urssaf.category, 'Charges sociales');
  assert.equal(loyer.day, 5);
  assert.equal(is.frequency, 'quarterly');
  assert.equal(is.startDate, '2026-12-15');
});

test('relevé avec colonnes débit / crédit et solde, trié du plus récent au plus ancien', () => {
  const rows = readCsv(Buffer.from('Date;Libellé;Débit;Crédit;Solde\n20/11/2026;PRLV URSSAF;900,00;;4 100,00\n19/11/2026;VIR RECU CLIENT;;2 000,00;5 000,00\n'));
  const d = detectTransactions(rows);
  const r = convertTransactions(rows, d.headerIndex, d.mapping);
  assert.deepEqual(r.transactions.map((t) => t.amount), [-900, 2000]);
  assert.deepEqual(r.balance, { amount: 4100, date: '2026-11-20' });
});

test('detectKind et guessCompany : type de fichier et société', async () => {
  const { detectKind, guessCompany } = await import('../lib/importer.js');
  const tx = readCsv(Buffer.from('Statut;Date;Libellé;Montant;Tiers\nJustifiée;12 nov. 2026;URSSAF;-10,00 €;\n'));
  const inv = readCsv(Buffer.from("Fournisseur;Date;Date d'échéance;Montant TTC\nOVH;01/11/2026;01/12/2026;10\n"));
  const cli = readCsv(Buffer.from("Client;Date;Date d'échéance;Montant TTC\nABC;01/11/2026;01/12/2026;10\n"));
  assert.equal(detectKind(tx, 'export.csv'), 'transactions');
  assert.equal(detectKind(inv, 'export.csv'), 'payables');
  assert.equal(detectKind(cli, 'export.csv'), 'receivables');
  assert.equal(detectKind(inv, 'PENNYLANE_ACME_Transactions_bancaires.xlsx'), 'transactions');
  assert.equal(guessCompany('PENNYLANE_ACME_HOLDING_Transactions_bancaires (1).xlsx'), 'Acme Holding');
  assert.equal(guessCompany('factures.csv'), '');
});

test('format Pennylane réel : rejets ignorés, TVA et URSSAF nommées, flux intra-groupe regroupés', () => {
  const rows = [
    ['Date', 'Mois', 'Compte Bancaire', 'Libellé', 'Montant', 'Tiers', 'Justifié', 'Commentaires', 'État', 'Type', 'Suivi de trésorerie'],
    [46288, 9, 'Compte', 'DIRECTION GENERALE DES FINANCES PUBLIQUES - TVA1-092026-3310CA3', -2833, '', 'Non', '', 'Transaction rejetée', 'Prélèvement', ''],
    [46293, 9, 'Compte', 'SIE PARIS - 103561809 CA3 082026', -2833, '', 'Oui', '', 'Transaction finalisée', 'Virement', ''],
    [46316, 10, 'Compte', 'DIRECTION GENERALE DES FINANCES PUBLIQUES - TVA1-102026-3310CA3', -1484, '', 'Oui', '', 'Transaction finalisée', 'Prélèvement', ''],
    [46331, 11, 'Compte', "URSSAF D'ILE DE FRANCE - UR 1170 4ETR26", -9888, '', 'Non', '', 'Transaction rejetée', 'Prélèvement', ''],
    [46336, 11, 'Compte', 'URSSAF Ile-de-France - 99S1202630', -9888, '', 'Non', '', 'Transaction finalisée', 'Virement', ''],
    [46255, 8, 'Compte', 'ACME AI - Virement pour Holding', 9000, 'ACME AI', 'Oui', '', 'Transaction finalisée', 'Virement', ''],
    [46286, 9, 'Compte', 'ACME AI - F-2026-08-5 - HOLDING', 9000, 'ACME AI', 'Oui', '', 'Transaction finalisée', 'Virement', ''],
    [46312, 10, 'Compte', 'F2026096 HOLDING ACME AI', 9000, '', 'Oui', '', 'Transaction finalisée', 'Virement', ''],
    [46300, 10, 'Compte', 'GOCARDLESS - OUTIL', -8.4, 'Outil', 'Oui', '', 'Transaction finalisée', 'Prélèvement', 'Finance & compta'],
  ];
  const d = detectTransactions(rows);
  assert.deepEqual(d.mapping, { category: 10, state: 8, amount: 4, date: 0, label: 3, counterparty: 5 });
  const r = convertTransactions(rows, d.headerIndex, d.mapping);
  assert.equal(r.stats.rejected, 2);
  assert.equal(r.transactions.length, 7);
  assert.equal(r.transactions.at(-1).category, 'Finance & compta');

  const found = detectRecurring(r.transactions, { group: ['Acme AI'] });
  const tva = found.find((f) => f.label === 'TVA');
  assert.equal(tva.frequency, 'monthly');
  assert.equal(tva.amount, 2158.5);
  assert.equal(tva.recommended, true);
  const urssaf = found.find((f) => f.label === 'URSSAF');
  assert.equal(urssaf.guess, true); // vue une seule fois : proposée, non cochée
  assert.equal(urssaf.frequency, 'monthly'); // sans indice de trimestre dans le libellé
  assert.equal(urssaf.recommended, false);
  const intra = found.find((f) => f.type === 'recette');
  assert.equal(intra.label, 'Acme AI');
  assert.equal(intra.count, 3);
  assert.equal(intra.category, 'Flux intra-groupe (Acme AI)');
});
