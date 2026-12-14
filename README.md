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
| `firebase-config.js` | Initialisation Firebase (Auth, Firestore) |
| `functions/` | Synchronisation Kopek → Pilotage — voir « Pilotage » |
| `styles.css` | **Généré** depuis `tailwind-input.css` |

## Données Firestore

Collections `kopek_clients`, `kopek_entries`, `kopek_settings` (vos
coordonnées), `kopek_invoices` (statut « facturé ») et `kopek_pilotage`
(référentiel et dernière synchronisation Pilotage), filtrées par `userId`. Les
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

Les prestations Nessy peuvent être envoyées à Pilotage, l'outil de suivi de
Nessy (projets, missions, budget, deux sociétés de facturation). Les autres
clients ne sont jamais envoyés.

### Fonctionnement

- Pour Nessy, chaque prestation porte un **projet** (ou une mission) Pilotage
  et un **type d'heure** (socle, exécution, analyse). Le projet détermine le
  **compte de facturation** (Clevermint ou Wecocoon).
- **L'envoi est manuel.** Rien ne part tant que vous ne lancez pas la tâche
  GitHub « Synchroniser Pilotage » (bouton « Synchroniser… » dans Kopek, puis
  « Run workflow »). Elle tourne sur les serveurs de GitHub, avec la clé
  gardée dans les secrets du dépôt :
  1. relit les projets, missions et clients de Pilotage (menus de Kopek) ;
  2. envoie les prestations Nessy nouvelles ou modifiées (temps **facturé**,
     `source: "kopek"`, `external_id` = identifiant Kopek : jamais de doublon) ;
  3. retire de Pilotage les prestations supprimées dans Kopek ;
  4. écrit le résultat sur chaque prestation.
- Chaque prestation Nessy affiche son état : « À envoyer », « Modifiée · à
  renvoyer », « Pilotage ✓ », « Non envoyée » (sans projet, forfait) ou
  « Pilotage : erreur » (motif au survol ; toucher pour la renvoyer).
- Supprimer une prestation déjà envoyée la cache tout de suite ; elle est
  retirée de Pilotage puis effacée au prochain envoi (« Annuler » reste possible
  d'ici là).
- Règle des 3 500 € inchangée sur le total du mois, puis répartie par compte :
  heures × tarif de chaque compte, complément au minimum au prorata des heures.
  « Facturer » propose une facture par compte.

### Installation depuis le téléphone (une fois)

Pas d'ordinateur ni de forfait payant nécessaires.

1. **Clé Pilotage** : Pilotage → Clés d'API → créer une clé « Kopek » avec les
   droits `read` et `time`. Elle n'est affichée qu'une fois : copiez-la.
2. **Clé Firebase** : console Firebase → projet kopek-4ffe6 → ⚙ Paramètres du
   projet → Comptes de service → « Générer une nouvelle clé privée ». Un
   fichier `.json` est téléchargé : ouvrez-le (app Fichiers) et copiez **tout**
   son contenu, accolades comprises.
3. **Identifiant Kopek** : Kopek → Clients → Pilotage → « Identifiant de votre
   compte » → Copier.
4. **Secrets GitHub** : github.com → dépôt `paperstrip/kopek` → Settings →
   Secrets and variables → Actions → onglet **Secrets** (pas « Variables ») →
   « New repository secret », trois fois :
   - `PILOTAGE_KEY` : la clé Pilotage (`pp_…`) ;
   - `FIREBASE_SERVICE_ACCOUNT` : le contenu du fichier `.json` ;
   - `PILOTAGE_OWNER_UID` : l'identifiant Kopek.
   Supprimez ensuite le fichier `.json` du téléphone : il donne un accès complet
   à la base.
5. **Première synchronisation** : Kopek → Clients → Pilotage → « Synchroniser… »
   (ou github.com → Actions → « Synchroniser Pilotage ») → « Run workflow ».
   Choisissez « Projets seulement » la première fois pour charger les projets,
   complétez le projet des prestations Nessy déjà encodées, puis relancez avec
   « Projets et prestations ».

Le résultat de chaque lancement s'affiche dans GitHub (résumé de la tâche) et
dans Kopek (Clients → Pilotage).

Changer de clé : remplacez le secret `PILOTAGE_KEY` dans GitHub, puis révoquez
l'ancienne dans Pilotage.

### Fichiers

| Fichier | Rôle |
|---|---|
| `.github/workflows/pilotage-sync.yml` | Tâche manuelle « Synchroniser Pilotage » |
| `functions/sync-job.js` | Script lancé par la tâche |
| `functions/pilotage-core.js` | Règles de synchronisation (pures, testées ; aussi chargées par Kopek pour afficher « À envoyer ») |
| `functions/index.js` | Variante **automatique** (Firebase Functions, forfait Blaze) — non installée, gardée pour plus tard |

### Tests

```bash
cd functions && npm install && npm test
```
