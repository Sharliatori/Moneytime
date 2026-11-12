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

## Alimenter l'application

### Par import de fichiers (toutes formules Pennylane)

Dans la carte « Vos données » en haut de l'écran :

1. **Solde bancaire actuel** : saisir le solde du jour.
2. **Factures fournisseurs** : exporter la liste depuis Pennylane (Excel ou CSV) et l'importer.
3. **Factures clients** : même chose.

L'application repère les colonnes (tiers, date, échéance, montant TTC, reste à payer,
statut) et affiche un aperçu à valider ; les colonnes se corrigent à la main si besoin.
Les factures déjà payées sont ignorées. Un nouvel import remplace le précédent.

Formats acceptés : `.xlsx` et `.csv`. Les fichiers restent sur votre machine.

### Par l'API Pennylane (formule Essentiel ou supérieure)

1. Dans Pennylane : Paramètres → Connectivité → Développeurs → générer un jeton API en lecture seule.
2. Coller le jeton dans `.env` (`PENNYLANE_API_TOKEN=...`) et relancer.

## Hypothèses de calcul (modifiables dans l'écran « Hypothèses »)

- Une facture fournisseur en retard est supposée payée aujourd'hui.
- Une facture client en retard est supposée encaissée sous 15 jours.
- Les encaissements clients peuvent être pondérés (ex. 80 %) pour une vision prudente.
- Une facture sans date d'échéance est supposée échue 30 jours après sa date.

## Limites connues

- Pas d'authentification : le serveur n'écoute que sur `127.0.0.1`. Ne pas l'exposer tel quel.
- Les charges hors factures (paie, charges sociales, TVA) ne sont pas déduites
  automatiquement de Pennylane : elles sont à saisir comme charges récurrentes.
- Le connecteur API n'a pas encore été testé sur un compte réel.
- L'import a été testé sur des fichiers d'exemple, pas encore sur un véritable export Pennylane.
- En mode import, le solde bancaire n'est pas mis à jour tout seul : le ressaisir à chaque nouvel import.

## Code

- `lib/forecast.js` : moteur de prévision (testé : `npm test`)
- `lib/tabular.js`, `lib/importer.js` : lecture et interprétation des exports (CSV, Excel)
- `lib/pennylane.js` : client API Pennylane v2
- `server.js` : serveur HTTP et stockage (`data/store.json`)
- `public/` : interface
