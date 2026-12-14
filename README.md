# Kopek · Suivi du temps et facturation

Application statique (HTML + JS vanilla + Firebase Auth/Firestore) hébergée sur
GitHub Pages. Aucune étape de build n'est nécessaire pour la faire tourner.

## Fonctionnement

- **Clients** : chaque client a un tarif horaire par défaut. Un client peut être
  archivé (il disparaît de la saisie mais reste dans l'historique) ; il ne peut
  être supprimé que s'il n'a aucune prestation.
- **Nessy** est le seul client à contrat : socle 2 000 € pour 25 h, régie à
  80 €/h, minimum garanti 3 500 € (43,75 h) dû dès la première prestation du
  mois ; au-delà, chaque heure est facturée en plus. Les forfaits s'ajoutent.
- **Prestations** : date, client, description, durée (arrondie au quart d'heure
  supérieur, par prestation), facturation à l'heure ou au forfait.
- **Prévision de fin de mois** : heures facturables encodées ÷ jours ouvrés
  écoulés (lundi–vendredi, hors jours fériés belges), prolongé sur les jours
  ouvrés restants, règles Nessy appliquées. Les forfaits ne sont pas
  extrapolés. Le jour même ne compte comme écoulé que s'il contient déjà une
  prestation.
- **Facturer** (bouton dans « Par client ») : les lignes de facture du mois,
  prêtes à recopier dans Dexxter (qui numérote, ajoute la TVA et envoie via
  Peppol). Pour Nessy, une ligne « complément au minimum garanti » si besoin.
  Statut « facturé » par client et par mois, signalé si les prestations
  changent ensuite. **Relevé de prestations** imprimable / PDF : document
  informatif, pas une facture.
- **Export CSV** du mois (séparateur `;`, virgule décimale, pour Excel fr-BE).

## Fichiers

| Fichier | Rôle |
|---|---|
| `index.html` | Structure de la page |
| `app.js` | Interface, lecture/écriture Firestore |
| `billing.js` | Règles de facturation (module pur, testable dans node) |
| `firebase-config.js` | Initialisation Firebase (Auth, Firestore, Functions) |
| `functions/` | Relais Kopek → Pilotage (Firebase Functions) — voir « Pilotage » |
| `styles.css` | **Généré** depuis `tailwind-input.css` |

## Données Firestore

Collections `kopek_clients`, `kopek_entries`, `kopek_settings` (vos
coordonnées), `kopek_invoices` (statut « facturé »), `kopek_pilotage`
(référentiel Pilotage) et `kopek_pilotage_log` (suppressions refusées),
filtrées par `userId`. Les
anciennes collections (`clients`, `time_logs`, `game_state`) ne sont plus lues ;
elles peuvent être supprimées depuis la console Firebase.

## Feuille de style

```bash
npm install
npx tailwindcss -i tailwind-input.css -o styles.css --minify
```

## Vider le cache après un déploiement

À chaque déploiement, incrémentez la version dans `version.json` et dans les
`?v=` de `index.html` et `app.js` :

```bash
OLD=2026-11-28-01; NEW=2026-11-29-01
grep -rl "$OLD" index.html app.js version.json | xargs sed -i "s/$OLD/$NEW/g"
```

## Pilotage (Nessy)

Les prestations Nessy sont envoyées automatiquement à Pilotage, l'outil de
suivi de Nessy (projets, missions, budget, deux sociétés de facturation).
Les autres clients ne sont jamais envoyés.

### Fonctionnement

- Pour Nessy, chaque prestation porte un **projet** (ou une mission) Pilotage
  et un **type d'heure** (socle, exécution, analyse). Le projet détermine le
  **compte de facturation** (Clevermint ou Wecocoon).
- Le navigateur ne parle jamais à Pilotage (l'API refuse les navigateurs et la
  clé doit rester secrète). Un relais Firebase Functions (`functions/`) :
  - `syncEntryToPilotage` : à chaque création / modification / suppression
    d'une prestation Nessy dans Firestore, envoie la ligne (temps **facturé**,
    `source: "kopek"`, `external_id` = identifiant Kopek, donc sans doublon) et
    réécrit son statut (`sync`) : envoyée, non envoyée (raison), erreur.
  - `pilotageRefresh` : relit projets, missions et clients pour les menus.
- Règle des 3 500 € inchangée sur le total du mois, puis répartie par compte :
  heures × tarif de chaque compte, complément au minimum au prorata des heures.
  « Facturer » propose une facture par compte.

### Installation (une fois, depuis votre ordinateur)

1. **Forfait Blaze** : console Firebase → projet kopek-4ffe6 → Utilisation et
   facturation → passer au forfait Blaze. À ce volume c'est en pratique
   gratuit ; ajoutez une alerte de budget (par ex. 5 €).
2. **Outils** : Node.js 20 ou plus, puis
   `npm install -g firebase-tools` et `firebase login`.
3. **Clé Pilotage** : dans Pilotage → Clés d'API → créer une clé « Kopek »
   avec les droits `read` et `time`. Elle n'est affichée qu'une fois.
4. Dans le dossier du dépôt :
   ```bash
   cd functions && npm install && cd ..
   firebase functions:secrets:set PILOTAGE_KEY      # coller la clé pp_…
   firebase deploy --only functions
   ```
   Le déploiement demande `PILOTAGE_OWNER_UID` : collez l'identifiant affiché
   dans Kopek → Clients → Pilotage → « Identifiant de votre compte ». Seul ce
   compte est synchronisé avec la clé.
5. Dans Kopek → Clients → Pilotage : **Actualiser les projets**, puis
   **Renvoyer le mois** pour les prestations déjà encodées (celles sans projet
   sont à compléter d'abord).

Région : le relais et `firebase-config.js` utilisent `europe-west1`. Si le
déploiement signale que la base Firestore est dans une autre région, remplacez
`europe-west1` par cette région dans `functions/index.js` et
`firebase-config.js`.

Changer de clé : `firebase functions:secrets:set PILOTAGE_KEY` puis
`firebase deploy --only functions`. Révoquer une clé se fait dans Pilotage.

### Tests du relais

```bash
cd functions && npm test
```
