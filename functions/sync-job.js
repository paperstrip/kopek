// =============================================================
// Synchronisation manuelle Kopek → Pilotage (lancée par GitHub Actions)
// -------------------------------------------------------------
// Variables d'environnement (secrets du dépôt GitHub) :
//   FIREBASE_SERVICE_ACCOUNT  clé JSON du compte de service Firebase
//   PILOTAGE_KEY              clé d'API Pilotage (pp_…)
//   PILOTAGE_OWNER_UID        identifiant du compte Kopek à synchroniser
//   SYNC_MODE                 « Projets seulement » pour ne pas toucher au temps
// =============================================================
import { appendFileSync } from 'node:fs';
import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { callPilotage, normalizeProjects, syncAll, describeShape } from './pilotage-core.js';

function fail(msg) {
  console.error(`::error::${msg}`);
  process.exit(1);
}

const { FIREBASE_SERVICE_ACCOUNT, PILOTAGE_KEY, PILOTAGE_OWNER_UID, SYNC_MODE = '' } = process.env;
if (!FIREBASE_SERVICE_ACCOUNT) fail('Secret FIREBASE_SERVICE_ACCOUNT manquant (voir README, section Pilotage).');
if (!PILOTAGE_KEY) fail('Secret PILOTAGE_KEY manquant (voir README, section Pilotage).');
if (!PILOTAGE_OWNER_UID) fail('Secret PILOTAGE_OWNER_UID manquant : identifiant affiché dans Kopek → Clients → Pilotage.');

let serviceAccount;
try { serviceAccount = JSON.parse(FIREBASE_SERVICE_ACCOUNT); } catch { fail('FIREBASE_SERVICE_ACCOUNT n\'est pas un JSON valide : collez tout le contenu du fichier téléchargé.'); }
initializeApp({ credential: cert(serviceAccount) });
const db = getFirestore();
const uid = PILOTAGE_OWNER_UID.trim();
const ctx = { fetch: globalThis.fetch, key: PILOTAGE_KEY.trim() };
const summary = [];
const say = (line) => { console.log(line); summary.push(line); };

// 1) Référentiel (projets, missions, clients) — sert aussi de test de la clé.
const me = await callPilotage(ctx, 'GET', '/me');
if (!me.ok) fail(`Pilotage refuse la clé (${me.status}) : ${me.error.message}`);
const [clients, projects] = await Promise.all([callPilotage(ctx, 'GET', '/clients'), callPilotage(ctx, 'GET', '/projects')]);
if (!projects.ok) fail(`Lecture des projets impossible : ${projects.error.message}`);
const list = normalizeProjects(projects.data, clients.ok ? clients.data : []);
const ref = db.collection('kopek_pilotage').doc(uid);
await ref.set({ userId: uid, me: me.data ?? null, projects: list, refreshedAt: FieldValue.serverTimestamp() }, { merge: true });
say(`Projets Pilotage : ${list.length}`);
// Forme des réponses (noms de champs uniquement, aucune valeur) : diagnostic si la liste est vide.
if (!list.length || process.env.PILOTAGE_DEBUG) {
  say(`Forme de /me : ${describeShape(me.data)}`);
  say(`Forme de /clients : ${clients.ok ? describeShape(clients.data) : 'erreur ' + clients.status + ' ' + clients.error.message}`);
  say(`Forme de /projects : ${describeShape(projects.data)}`);
}

// 2) Prestations.
if (/projets seulement/i.test(SYNC_MODE)) {
  say('Mode « projets seulement » : aucune prestation envoyée.');
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Synchronisation Pilotage\n\n${summary.join('\n\n')}\n`);
} else {
  const snap = await db.collection('kopek_entries').where('userId', '==', uid).get();
  const entries = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  // 500 ms entre deux appels : bien sous la limite de 120 requêtes par minute.
  const { ops, stats } = await syncAll({ entries, ctx, ownerUid: uid, pause: 500 });
  for (let i = 0; i < ops.length; i += 400) {
    const batch = db.batch();
    for (const op of ops.slice(i, i + 400)) {
      const r = db.collection('kopek_entries').doc(op.id);
      if (op.op === 'delete') batch.delete(r); else batch.update(r, op.data);
    }
    await batch.commit();
  }
  say(`Envoyées : ${stats.sent} · retirées : ${stats.deleted} · en attente de votre choix : ${stats.waiting} · non envoyables : ${stats.skipped} · inchangées : ${stats.unchanged} · erreurs : ${stats.errors}`);
  // Le dépôt est public, ses journaux aussi : le détail (descriptions, motifs) reste dans Kopek.
  await ref.set({ lastSync: { at: FieldValue.serverTimestamp(), ...stats, messages: stats.messages.slice(0, 20) } }, { merge: true });
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Synchronisation Pilotage\n\n${summary.join('\n\n')}\n`);
  if (stats.errors) console.log(`::warning::${stats.errors} prestation(s) refusée(s) par Pilotage — détail dans Kopek.`);
}
