import test from 'node:test';
import assert from 'node:assert/strict';
import { readCsv } from '../lib/tabular.js';
import { detect, convert, parseAmount, parseDate, isSettled } from '../lib/importer.js';

test('parseAmount : formats français et anglais', () => {
  assert.equal(parseAmount('1 234,56 €'), 1234.56);
  assert.equal(parseAmount('1.234,56'), 1234.56);
  assert.equal(parseAmount('1,234.56'), 1234.56);
  assert.equal(parseAmount('-389,9'), -389.9);
  assert.equal(parseAmount('(120,00)'), -120);
  assert.equal(parseAmount(42.5), 42.5);
  assert.equal(parseAmount('\u22129\u202f888,00\u00a0€'), -9888);
  assert.equal(parseAmount('Total'), null);
  assert.equal(parseAmount(''), null);
});

test('parseDate : jj/mm/aaaa, ISO et numéro de série Excel', () => {
  assert.equal(parseDate('05/12/2026'), '2026-12-05');
  assert.equal(parseDate('5-1-26'), '2026-01-05');
  assert.equal(parseDate('2026-12-05T10:00:00Z'), '2026-12-05');
  assert.equal(parseDate(46361), '2026-12-05');
  assert.equal(parseDate('12 nov. 2026'), '2026-11-12');
  assert.equal(parseDate('3 février 2026'), '2026-02-03');
  assert.equal(parseDate('1 août 2026'), '2026-08-01');
  assert.equal(parseDate('n/a'), null);
});

test('isSettled : statuts de paiement', () => {
  for (const s of ['Payée', 'Payé', 'paid', 'Encaissée', 'Annulée', 'Réglée']) assert.equal(isSettled(s), true, s);
  for (const s of ['Non payée', 'À payer', 'En retard', 'Partiellement payée', 'Payée partiellement', '']) assert.equal(isSettled(s), false, s);
});

test('export CSV avec ligne de titre, reste à payer et statut', () => {
  const csv = [
    'Export des factures fournisseurs;;;;;;;',
    'Fournisseur;Numéro de facture;Date;Date d\'échéance;Montant HT;Montant TTC;Reste à payer;Statut',
    'OVH;F-001;01/11/2026;01/12/2026;"1 000,00";"1 200,00";"1 200,00";À payer',
    'Dell;F-002;03/11/2026;03/12/2026;500,00;600,00;0,00;Payée',
    '"Durand; Associés";F-003;05/11/2026;;2 000,00;2 400,00;400,00;Partiellement payée',
    'Total;;;;3 500,00;4 200,00;1 600,00;',
  ].join('\r\n');
  const rows = readCsv(Buffer.from('﻿' + csv));
  const d = detect(rows);
  assert.equal(d.headerIndex, 1);
  assert.deepEqual(d.mapping, { deadline: 3, remaining: 6, status: 7, amount: 5, date: 2, counterparty: 0, label: 1 });
  const { items, stats } = convert(rows, d.headerIndex, d.mapping, 'payables');
  assert.deepEqual(stats, { rows: 3, open: 2, settled: 1, skipped: 1, noDeadline: 1, total: 1600 });
  assert.deepEqual(items[1], {
    id: 'payables-2', label: 'F-003', counterparty: 'Durand; Associés', date: '2026-11-05', deadline: null, total: 2400, remaining: 400,
  });
});

test('sans reste à payer : le statut exclut les factures payées', () => {
  const rows = readCsv(Buffer.from('Client,Date,Echeance,Total TTC,Etat\nA,2026-11-01,2026-12-01,100.50,Payée\nB,2026-11-02,2026-12-02,"1,200.00",En retard\n'));
  const d = detect(rows);
  const { items, warnings } = convert(rows, d.headerIndex, d.mapping, 'receivables');
  assert.equal(items.length, 1);
  assert.equal(items[0].remaining, 1200);
  assert.equal(warnings.length, 1);
});
