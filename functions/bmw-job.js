// =============================================================
// Relevé BMW CarData → Kopek (lancé par GitHub Actions, toutes les heures)
// -------------------------------------------------------------
// Variables d'environnement (secrets du dépôt GitHub, les mêmes que Pilotage) :
//   FIREBASE_SERVICE_ACCOUNT  clé JSON du compte de service Firebase
//   PILOTAGE_OWNER_UID        identifiant du compte Kopek
//   BMW_MODE                  « Connexion » pour lier la voiture, sinon relevé
// Les jetons BMW restent dans kopek_private (illisible depuis un navigateur).
// Le dépôt est public, ses journaux aussi : ni numéro de châssis, ni position,
// ni jeton ne sont jamais écrits dans la console.
// =============================================================
import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { deviceCode, tokenFromDevice, refreshTokens, setupVehicle, readVehicle, applyReading } from './bmw-core.js';

function fail(msg) { console.error(`::error::${msg}`); process.exit(1); }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const { FIREBASE_SERVICE_ACCOUNT, PILOTAGE_OWNER_UID, BMW_MODE = '' } = process.env;
if (!FIREBASE_SERVICE_ACCOUNT) fail('Secret FIREBASE_SERVICE_ACCOUNT manquant (voir README).');
if (!PILOTAGE_OWNER_UID) fail('Secret PILOTAGE_OWNER_UID manquant (voir README).');
let account;
try { account = JSON.parse(FIREBASE_SERVICE_ACCOUNT); } catch { fail('FIREBASE_SERVICE_ACCOUNT n\'est pas un JSON valide.'); }
initializeApp({ credential: cert(account) });
const db = getFirestore();
const uid = PILOTAGE_OWNER_UID.trim();
const car = db.collection('kopek_car').doc(uid);
const secret = db.collection('kopek_private').doc(`bmw-${uid}`);
const fetch = globalThis.fetch;
const publish = (data) => car.set({ userId: uid, ...data }, { merge: true });

async function connect() {
  const clientId = String((await car.get()).data()?.setup?.clientId || '').trim();
  if (!clientId) fail('Identifiant client BMW manquant : indiquez-le dans Kopek → Argent → Frais → Voiture.');
  let code;
  try { code = await deviceCode(fetch, clientId); } catch (e) { await publish({ connect: null, error: e.message }); fail(e.message); }
  const until = Date.now() + (Number(code.expires_in) || 300) * 1000;
  // Le code s'affiche dans Kopek : lui seul ne donne aucun accès sans votre connexion BMW.
  await publish({ connect: { code: code.user_code, url: code.verification_uri, expiresAt: new Date(until).toISOString() }, error: null });
  console.log('Code de connexion publié dans Kopek, en attente de la validation.');
  let tokens = null;
  while (Date.now() < until - 5000) {
    await wait((Number(code.interval) || 5) * 1000);
    const r = await tokenFromDevice(fetch, clientId, code);
    if (r.tokens) { tokens = r.tokens; break; }
    if (!r.pending) { await publish({ connect: null, error: `Connexion BMW refusée (${r.error}).` }); fail(`Connexion refusée : ${r.error}`); }
  }
  if (!tokens) { await publish({ connect: null, error: 'Le code BMW a expiré avant la validation. Recommencez.' }); fail('Code expiré.'); }
  // Enregistré tout de suite : le jeton de renouvellement ne sert qu'une fois.
  await secret.set({ clientId, refreshToken: tokens.refresh_token, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  const { vin, containerId } = await setupVehicle(fetch, tokens.access_token);
  await secret.set({ vin, containerId }, { merge: true });
  await publish({ connect: null, connected: true, error: null });
  console.log('Voiture liée.');
  await read(tokens.access_token, { vin, containerId });
}

async function read(token, { vin, containerId }) {
  const r = await readVehicle(fetch, token, vin, containerId);
  if (r.error) {
    console.log(`::warning::Relevé BMW impossible (${r.error}).`);
    await publish({ error: r.error === 'quota' ? 'Limite BMW de 50 relevés par jour atteinte : reprise demain.' : `BMW a répondu par une erreur (${r.error}).`, checkedAt: new Date().toISOString() });
    return;
  }
  const snap = (await car.get()).data() || {};
  const next = applyReading({ days: snap.days, trips: snap.trips, lastTripEnd: snap.lastTripEnd, lastTripOdometer: snap.lastTripOdometer }, r.reading);
  // `days` est remplacé en entier (fusion par champ) ; les autres champs du document sont gardés.
  await car.set({ userId: uid, ...next, readAt: r.reading.at, error: null }, { mergeFields: ['userId', 'days', 'trips', 'odometer', 'lastTripEnd', 'lastTripOdometer', 'checkedAt', 'readAt', 'error'] });
  console.log(`Relevé enregistré · trajets connus : ${next.trips.length}`);
}

if (/connexion/i.test(BMW_MODE)) await connect();
else {
  const s = (await secret.get()).data();
  if (!s?.refreshToken || !s.vin) { console.log('BMW non connectée : rien à relever.'); process.exit(0); }
  const r = await refreshTokens(fetch, s.clientId, s.refreshToken);
  if (!r.tokens) {
    console.log(`::warning::Jeton BMW refusé (${r.error}).`);
    if (r.expired) await publish({ connected: false, error: 'La connexion BMW a expiré : reconnectez la voiture dans Kopek.' });
    process.exit(0);
  }
  await secret.set({ refreshToken: r.tokens.refresh_token, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  await read(r.tokens.access_token, s);
}
