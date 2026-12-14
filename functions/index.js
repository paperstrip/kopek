// =============================================================
// Relais Kopek → Pilotage (Firebase Functions, 2e génération)
// -------------------------------------------------------------
// - syncEntryToPilotage : à chaque écriture d'une prestation Nessy dans
//   Firestore, envoie la ligne à Pilotage et réécrit son statut (`sync`).
// - pilotageRefresh : relit le référentiel (projets, missions, clients) et le
//   range dans Firestore pour les menus de Kopek ; sert aussi de test.
// La clé d'API vit dans Secret Manager (PILOTAGE_KEY), jamais dans le navigateur.
// =============================================================
import { initializeApp } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { setGlobalOptions } from 'firebase-functions/v2';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { defineSecret, defineString } from 'firebase-functions/params';
import { syncEntry, callPilotage, normalizeProjects } from './pilotage-core.js';

initializeApp();
const db = getFirestore();

// Même région que la base Firestore (voir README si la vôtre est ailleurs).
setGlobalOptions({ region: 'europe-west1', maxInstances: 3 });

const PILOTAGE_KEY = defineSecret('PILOTAGE_KEY');
// Seul ce compte Kopek est synchronisé avec la clé : n'importe qui peut créer
// un compte Firebase Auth avec la clé publique du projet, il ne doit rien pouvoir envoyer.
const OWNER_UID = defineString('PILOTAGE_OWNER_UID', { description: 'UID Firebase de votre compte Kopek (affiché dans Kopek → Clients → Pilotage)' });

const ctx = () => ({ fetch: globalThis.fetch, key: PILOTAGE_KEY.value() });

export const syncEntryToPilotage = onDocumentWritten(
  { document: 'kopek_entries/{entryId}', secrets: [PILOTAGE_KEY] },
  async (event) => {
    const before = event.data?.before?.exists ? event.data.before.data() : null;
    const after = event.data?.after?.exists ? event.data.after.data() : null;
    const owner = (after || before)?.userId;
    if (owner !== OWNER_UID.value()) return;

    const result = await syncEntry({ before, after, entryId: event.params.entryId, ctx: ctx() });

    if (result.log) {
      await db.collection('kopek_pilotage_log').add({ userId: owner, at: FieldValue.serverTimestamp(), ...result.log });
    }
    if (after && result.remove) {
      await event.data.after.ref.delete().catch(() => {});
      return;
    }
    if (after && result.sync !== undefined) {
      // update() échoue si la prestation a été supprimée entre-temps : sans gravité.
      await event.data.after.ref.update({ sync: result.sync }).catch(() => {});
    }
  },
);

export const pilotageRefresh = onCall({ secrets: [PILOTAGE_KEY] }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'Connexion requise.');
  if (uid !== OWNER_UID.value()) throw new HttpsError('permission-denied', 'Ce compte n\'est pas autorisé à utiliser Pilotage.');

  const c = ctx();
  const me = await callPilotage(c, 'GET', '/me');
  if (!me.ok) throw new HttpsError(me.status === 401 ? 'unauthenticated' : 'unavailable', `Pilotage : ${me.error.message}`);
  const [clients, projects] = await Promise.all([callPilotage(c, 'GET', '/clients'), callPilotage(c, 'GET', '/projects')]);
  if (!projects.ok) throw new HttpsError('unavailable', `Pilotage (projets) : ${projects.error.message}`);

  const data = {
    userId: uid,
    me: me.data ?? null,
    projects: normalizeProjects(projects.data, clients.ok ? clients.data : []),
    refreshedAt: FieldValue.serverTimestamp(),
  };
  await db.collection('kopek_pilotage').doc(uid).set(data);
  return { projects: data.projects.length, me: data.me };
});
