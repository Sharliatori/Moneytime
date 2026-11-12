// Jeu de données de démonstration, daté relativement à aujourd'hui,
// utilisé tant qu'aucun jeton Pennylane n'est configuré.
import { addDays } from './forecast.js';

export function demoData(today) {
  const d = (n) => addDays(today, n);
  const inv = (id, counterparty, label, dueIn, remaining) => ({
    id, counterparty, label, date: d(dueIn - 30), deadline: d(dueIn), total: remaining, remaining,
  });
  return {
    bankAccounts: [
      { id: 1, name: 'Compte courant', currency: 'EUR', balance: 48250.4 },
      { id: 2, name: 'Compte épargne pro', currency: 'EUR', balance: 15000 },
    ],
    payables: [
      inv(101, 'OVH', 'Hébergement serveurs', -6, 1438.8),
      inv(102, 'Cabinet Durand', 'Honoraires comptables T3', 4, 2160),
      inv(103, 'Dell France', 'Postes de travail x4', 9, 6912),
      inv(104, 'Agence Lumen', 'Refonte site web — acompte 2', 17, 8400),
      inv(105, 'Orange Pro', 'Téléphonie et fibre', 21, 389.9),
      inv(106, 'AXA', 'Assurance RC Pro', 33, 2750),
      inv(107, 'Sodexo', 'Titres restaurant', 38, 1840),
      inv(108, 'Freelance M. Petit', 'Développement — sprint 14', 46, 7200),
      inv(109, 'Microsoft', 'Licences M365 annuelles', 62, 3168),
    ],
    receivables: [
      inv(201, 'Groupe Mercier', 'Prestation conseil octobre', -12, 9600),
      inv(202, 'Atelier Nord', 'Abonnement annuel', 6, 14400),
      inv(203, 'Mairie de Lyon', 'Formation équipes', 24, 7800),
      inv(204, 'Groupe Mercier', 'Prestation conseil novembre', 40, 9600),
      inv(205, 'Biocoop Sud', 'Audit et recommandations', 55, 12500),
    ],
  };
}

export function demoPlanned(today) {
  const month = today.slice(0, 7);
  const next = (day) => {
    const date = `${month}-${String(day).padStart(2, '0')}`;
    return date >= today ? date : addDays(date, 0);
  };
  return [
    { id: 'demo-1', label: 'Salaires nets', type: 'depense', amount: 18500, frequency: 'monthly', startDate: next(28), category: 'Paie' },
    { id: 'demo-2', label: 'URSSAF', type: 'depense', amount: 9200, frequency: 'monthly', startDate: next(15), category: 'Charges sociales' },
    { id: 'demo-3', label: 'Loyer bureaux', type: 'depense', amount: 3200, frequency: 'monthly', startDate: next(5), category: 'Loyer' },
    { id: 'demo-4', label: 'TVA à décaisser', type: 'depense', amount: 6400, frequency: 'monthly', startDate: next(20), category: 'Fiscal' },
    { id: 'demo-5', label: 'Échéance prêt bancaire', type: 'depense', amount: 1450, frequency: 'monthly', startDate: next(10), category: 'Emprunt' },
    { id: 'demo-7', label: 'Abonnements clients (prélèvements)', type: 'recette', amount: 31000, frequency: 'monthly', startDate: next(3), category: 'Revenus récurrents' },
    { id: 'demo-6', label: 'Recrutement — cabinet (devis signé)', type: 'depense', amount: 6000, frequency: 'once', startDate: addDays(today, 50), category: 'RH', committed: true },
  ];
}
