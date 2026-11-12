# Trésorerie

Application web locale qui se branche sur Pennylane pour donner de la visibilité sur
les paiements à venir et calculer le montant disponible à engager.

## Ce que fait l'application

- **Échéancier** : factures fournisseurs à payer et factures clients à encaisser
  (lues dans Pennylane), regroupées par semaine, avec les retards signalés.
- **Charges récurrentes et engagements** : ce qui n'existe pas encore comme facture
  (salaires, URSSAF, TVA, loyers, emprunts, devis signés) se saisit dans l'application.
- **Solde projeté** jour par jour sur l'horizon choisi (90 jours par défaut), avec le point bas.
- **Disponible à engager** : `point bas du solde projeté − réserve de sécurité`.
  C'est ce que l'on peut dépenser aujourd'hui sans passer sous la réserve à aucun
  moment de la période. Calculé à 30, 60 et 90 jours.

## Démarrage

Node.js 20 ou plus, aucune dépendance à installer.

```bash
cp .env.example .env
```

```bash
npm start
```

Puis ouvrir http://localhost:3000. Sans jeton, l'application affiche des données de démonstration.

## Connexion à Pennylane

1. Dans Pennylane : Paramètres → Connectivité → Développeurs → générer un jeton API.
2. Droits en lecture seule suffisants : factures fournisseurs, factures clients,
   comptes bancaires, fournisseurs, clients.
3. Coller le jeton dans `.env` (`PENNYLANE_API_TOKEN=...`) et relancer.

Le jeton reste sur votre machine ; l'application ne fait que lire dans Pennylane.

## Hypothèses de calcul (modifiables dans l'écran « Hypothèses »)

- Une facture fournisseur en retard est supposée payée aujourd'hui.
- Une facture client en retard est supposée encaissée sous 15 jours.
- Les encaissements clients peuvent être pondérés (ex. 80 %) pour une vision prudente.
- Une facture sans date d'échéance est supposée échue 30 jours après sa date.

## Limites connues

- Pas d'authentification : le serveur n'écoute que sur `127.0.0.1`. Ne pas l'exposer tel quel.
- Les charges hors factures (paie, charges sociales, TVA) ne sont pas déduites
  automatiquement de Pennylane : elles sont à saisir comme charges récurrentes.
- Le connecteur Pennylane n'a pas encore été testé sur un compte réel.

## Code

- `lib/forecast.js` : moteur de prévision (testé : `npm test`)
- `lib/pennylane.js` : client API Pennylane v2
- `server.js` : serveur HTTP et stockage (`data/store.json`)
- `public/` : interface
