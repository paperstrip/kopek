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
| `firebase-config.js` | Initialisation Firebase |
| `styles.css` | **Généré** depuis `tailwind-input.css` |

## Données Firestore

Collections `kopek_clients`, `kopek_entries`, `kopek_settings` (vos
coordonnées) et `kopek_invoices` (statut « facturé »), filtrées par `userId`. Les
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
