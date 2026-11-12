import test from 'node:test';
import assert from 'node:assert/strict';
import { buildForecast, occurrences } from '../lib/forecast.js';

const today = '2026-01-10';

test('occurrences mensuelles : conserve le jour et borne aux fins de mois', () => {
  const dates = occurrences({ frequency: 'monthly', startDate: '2026-01-31' }, '2026-01-01', '2026-04-30');
  assert.deepEqual(dates, ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
});

test('occurrences : ignore le passé et respecte la date de fin', () => {
  const item = { frequency: 'monthly', startDate: '2025-11-05', endDate: '2026-02-20' };
  assert.deepEqual(occurrences(item, today, '2026-06-01'), ['2026-02-05']);
  assert.deepEqual(occurrences({ frequency: 'once', startDate: '2025-12-01' }, today, '2026-06-01'), []);
});

test('solde projeté, point bas et disponible à engager', () => {
  const f = buildForecast({
    today,
    bankAccounts: [{ balance: 20000 }, { balance: 5000 }],
    payables: [{ id: 1, deadline: '2026-01-20', remaining: 12000 }],
    receivables: [{ id: 2, deadline: '2026-02-01', remaining: 8000 }],
    planned: [{ id: 'p', label: 'Loyer', type: 'depense', amount: 3000, frequency: 'monthly', startDate: '2026-01-15' }],
    settings: { horizonDays: 30, safetyReserve: 5000 },
  });
  assert.equal(f.startBalance, 25000);
  // 25000 - 3000 (15/01) - 12000 (20/01) = 10000, puis +8000 le 01/02
  assert.equal(f.horizon.lowBalance, 10000);
  assert.equal(f.horizon.lowDate, '2026-01-20');
  assert.equal(f.horizon.available, 5000);
  assert.equal(f.horizon.toPay, 15000);
  assert.equal(f.horizon.toReceive, 8000);
  assert.equal(f.horizon.endBalance, 18000);
  assert.equal(f.firstBreach, null);
});

test('retards : fournisseur payé aujourd\'hui, client décalé et pondéré', () => {
  const f = buildForecast({
    today,
    bankAccounts: [{ balance: 1000 }],
    payables: [{ id: 1, deadline: '2026-01-02', remaining: 400 }],
    receivables: [{ id: 2, deadline: '2025-12-20', remaining: 1000 }],
    settings: { horizonDays: 30, safetyReserve: 800, receivableWeight: 50, overdueReceivableDelayDays: 10 },
  });
  const [pay, rec] = f.events;
  assert.equal(pay.date, today);
  assert.equal(pay.daysLate, 8);
  assert.equal(rec.date, '2026-01-20');
  assert.equal(rec.amount, 500);
  assert.equal(rec.nominal, 1000);
  assert.equal(f.overdueReceivables.total, 1000);
  assert.equal(f.horizon.lowBalance, 600);
  assert.equal(f.horizon.available, -200);
  assert.deepEqual(f.firstBreach, { date: today, balance: 600 });
});
