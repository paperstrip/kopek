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
- **Argent** : pour chaque versement reçu (TVAC), ce qu'il faut mettre de côté
  pour la TVA, l'impôt et les cotisations sociales, puis ce qui reste pour vivre
  une fois les frais payés (fixes, ou ponctuels dans leur mois). Une projection par client (une facture par mois)
  donne la même répartition avant même la facturation ; chaque versement enregistré
  rattrape les écarts des précédents. Les km professionnels et les km totaux du mois donnent la
  part professionnelle de la voiture. C'est une estimation pour un indépendant
  belge en personne physique, imposé seul ; barèmes dans `SCALES` (`finance.js`),
  à compléter chaque année.
- **Export CSV** du mois (séparateur `;`, virgule décimale, pour Excel fr-BE).

## Fichiers

| Fichier | Rôle |
|---|---|
| `index.html` | Structure de la page |
| `app.js` | Interface, lecture/écriture Firestore |
| `billing.js` | Règles de facturation (module pur, testable dans node) |
| `finance.js` | Répartition TVA, impôts, cotisations (pur ; `node --test tests/finance.test.js`) |
| `money.js` | Vue « Argent » |
| `firebase-config.js` | Initialisation Firebase (Auth, Firestore) |
| `functions/` | Synchronisation Kopek → Pilotage — voir « Pilotage » |
| `styles.css` | **Généré** depuis `tailwind-input.css` |

## Données Firestore

Collections `kopek_clients`, `kopek_entries`, `kopek_settings` (vos
coordonnées), `kopek_invoices` (statut « facturé ») et `kopek_pilotage`
(référentiel et dernière synchronisation Pilotage), `kopek_finance`,
`kopek_receipts` et `kopek_trips` (vue « Argent »), filtrées par `userId`. Les
anciennes collections (`clients`, `time_logs`, `game_state`) ne sont plus lues ;
elles peuvent être supprimées depuis la console Firebase.

## Feuille de style

```bash
npm install
npx tailwindcss -i tailwind-input.css -o styles.css --minify
```

## Vider le cache après un déploiement

À chaque déploiement, incrémentez la version dans `version.json` et dans les
`?v=` de `index.html`, `app.js` et `money.js` :

```bash
OLD=2026-11-28-01; NEW=2026-11-29-01
grep -rl "$OLD" index.html app.js money.js version.json | xargs sed -i "s/$OLD/$NEW/g"
```

## Pilotage (Nessy)

Les prestations Nessy peuvent être envoyées à Pilotage, l'outil de suivi de
Nessy (projets, missions, budget, deux sociétés de facturation). Les autres
clients ne sont jamais envoyés.

### Fonctionnement

- Pour Nessy, chaque prestation porte un **projet** (ou une mission) Pilotage
  et un **type d'heure** (socle, exécution, analyse). Le projet détermine le
  **compte de facturation** (Clevermint ou Wecocoon).
- **L'envoi est manuel, prestation par prestation.** « Envoyer à Pilotage » sur
  une prestation lance, sans quitter Kopek, la tâche GitHub « Synchroniser
  Pilotage » (environ une minute), avec la clé gardée dans les secrets du dépôt :
  1. relit les projets, missions et clients de Pilotage (menus de Kopek) ;
  2. envoie les prestations Nessy **choisies** avec « Envoyer à Pilotage » (temps **facturé**,
     `source: "kopek"`, `external_id` = identifiant Kopek : jamais de doublon) ;
  3. retire de Pilotage les prestations supprimées dans Kopek ;
  4. écrit le résultat sur chaque prestation.
- Pour en envoyer plusieurs : cochez-les dans la liste, puis « Envoyer la sélection ».
- « Tout envoyer » (Clients → Pilotage) choisit d'un coup les prestations prêtes
  du mois affiché, après confirmation.
- Seules les prestations choisies partent. Une prestation modifiée après le
  choix ou après l'envoi doit être envoyée à nouveau.
- États : « Envoyer à Pilotage », « Envoi en cours… », « Pilotage ✓ »,
  « Modifiée · renvoyer », « Retirer de Pilotage » (déjà envoyée, mais exclue,
  passée au forfait ou sans projet), « Non envoyée », « Pilotage : erreur » ou
  « Retrait refusé » (toucher pour lire le motif et réessayer).
- **Jeton d'envoi** : au premier envoi sur chaque appareil, Kopek demande un
  jeton GitHub limité au dépôt kopek, droit « Actions : Read and write ». Il
  reste dans le navigateur ; pour le couper, supprimez-le dans GitHub →
  Settings → Developer settings → Fine-grained tokens.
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
5. **Première synchronisation** : github.com → dépôt → Actions →
   « Synchroniser Pilotage » → « Run workflow ».
   Choisissez « Projets seulement » la première fois pour charger les projets,
   complétez le projet des prestations Nessy déjà encodées, puis touchez
   « Envoyer à Pilotage » sur celles à envoyer.

Le résultat s'affiche dans Kopek. Le dépôt étant public, le résumé GitHub ne
contient que des nombres, jamais de description.

Changer de clé : remplacez le secret `PILOTAGE_KEY` dans GitHub, puis révoquez
l'ancienne dans Pilotage.

### Fichiers

| Fichier | Rôle |
|---|---|
| `.github/workflows/pilotage-sync.yml` | Tâche manuelle « Synchroniser Pilotage » |
| `functions/sync-job.js` | Script lancé par la tâche |
| `functions/pilotage-core.js` | Règles de synchronisation (pures, testées ; aussi chargées par Kopek pour afficher l'état d'envoi) |
| `functions/index.js` | Variante **automatique** (Firebase Functions, forfait Blaze) — non installée, gardée pour plus tard ; elle enverrait tout, sans le choix par prestation |

### Tests

```bash
cd functions && npm install && npm test
```

## Voiture connectée (BMW CarData)

Kopek peut relever tout seul le compteur d'une BMW et en déduire les trajets.

- La tâche GitHub « Relevé BMW » tourne toutes les heures (`functions/bmw-job.js`,
  règles dans `functions/bmw-core.js`). Elle utilise les secrets déjà créés pour
  Pilotage : `FIREBASE_SERVICE_ACCOUNT` et `PILOTAGE_OWNER_UID`.
- Connexion : Kopek → Argent → Frais → Voiture → « Connecter ma BMW ». Il faut
  l'« ID client » créé sur My BMW → BMW CarData, avec « CarData API » activé.
  Kopek affiche ensuite un code à valider chez BMW. Aucun mot de passe BMW n'est
  demandé.
- Les jetons BMW sont rangés dans `kopek_private`, illisible depuis un
  navigateur. Le compteur et les trajets vont dans `kopek_car`.
- BMW limite l'API à 50 appels par jour : un relevé par heure en consomme 24.
  Deux trajets terminés dans la même heure sont comptés comme un seul.
- Les km totaux d'un mois terminé remplacent l'estimation annuelle dès que le
  mois précédent a aussi été relevé. Un chiffre saisi à la main garde la priorité.
- Un trajet relevé devient professionnel d'un toucher sur « Pro ».
- GitHub suspend les tâches planifiées d'un dépôt sans activité pendant 60 jours :
  relancez « Relevé BMW » depuis l'onglet Actions si le compteur ne bouge plus.
