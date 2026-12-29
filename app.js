import {
  auth,
  db,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  collection,
  doc,
  updateDoc,
  deleteDoc,
  query,
  where,
  Timestamp,
  serverTimestamp,
  setDoc,
  onSnapshot,
} from './firebase-config.js?v=2026-12-29-01';
import {
  NESSY,
  CONTRACT_NESSY,
  billedMinutes,
  entryAmount,
  isFlat,
  parseDuration,
  monthSummary,
  nessyInvoice,
  forecast,
  invoiceLines,
  nessySplit,
  nessyAccountLines,
  normalizeIban,
  normalizeBce,
} from './billing.js?v=2026-12-29-01';
import { createMoney } from './money.js?v=2026-12-29-01';
// Mêmes règles que la synchronisation (functions/) : l'état « à envoyer » est calculé ici, sans réseau.
import { localSyncState, sendHash } from './functions/pilotage-core.js?v=2026-12-29-01';

// =============================================================
// Données
// -------------------------------------------------------------
// Nouvelles collections : l'application repart de zéro. Les anciennes
// (`clients`, `time_logs`, `game_state`) ne sont ni lues ni effacées ; elles
// restent dans Firestore et peuvent être supprimées depuis la console.
//
// kopek_clients  { userId, name, rate, contract: 'nessy' | null, archived }
// kopek_entries  { userId, clientId, date, description, minutes,
//                  billedMinutes, rate, flatPrice }
// =============================================================
const COL_CLIENTS = 'kopek_clients';
const COL_ENTRIES = 'kopek_entries';
const COL_SETTINGS = 'kopek_settings';   // { userId, name, company, vat, address, email }
const COL_INVOICES = 'kopek_invoices';   // { userId, clientId, month, amount, reference, invoicedAt }

const STATE = {
  user: null,
  clients: [],
  entries: [],             // toutes les prestations, triées par date
  clientsLoaded: false,
  year: new Date().getFullYear(),
  month: new Date().getMonth(),
  view: 'dashboard',
  filter: '',
  settings: null,
  pilotage: null,       // référentiel Pilotage { projects, me, refreshedAt }
  pendingDeletes: [],   // prestations Nessy supprimées, à retirer de Pilotage au prochain envoi
  invoices: new Map(),
  search: '',
};

const MONTHS = ['Janvier', 'Février', 'Mars', 'Avril', 'Mai', 'Juin', 'Juillet', 'Août', 'Septembre', 'Octobre', 'Novembre', 'Décembre'];

// =============================================================
// Utilitaires
// =============================================================
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function EUR(n, digits = 2) {
  return Number(n || 0).toLocaleString('fr-BE', { minimumFractionDigits: digits, maximumFractionDigits: digits }) + ' €';
}
function FR(n, digits = 2) {
  return Number(n || 0).toLocaleString('fr-BE', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}
/** 90 → « 1 h 30 », 60 → « 1 h », 45 → « 45 min ». */
function DUR(min) {
  const m = Math.round(min || 0);
  const h = Math.floor(m / 60), r = m % 60;
  if (!h) return `${r} min`;
  return r ? `${h} h ${String(r).padStart(2, '0')}` : `${h} h`;
}
/** Lit un montant saisi à la belge : « 1 250,50 », « 80 € », « 95.5 ». NaN si illisible. */
function parseAmount(v) {
  const t = String(v ?? '').replace(/[\s\u00a0€]/g, '').replace(',', '.');
  return t === '' ? NaN : Number(t);
}
const amountInput = (n) => (n == null || n === '' ? '' : String(n).replace('.', ','));
const HOURS = (min) => `${FR((min || 0) / 60)} h`;
/** « réel 1 h 20 » quand le temps réel diffère du temps facturé, sinon rien. */
const REAL = (real, billed) => (real && billed && real !== billed ? `réel ${DUR(real)}` : '');
const realOf = (list) => list.reduce((s, e) => s + (isFlat(e) ? 0 : e.minutes || 0), 0);

function toDate(v) {
  if (!v) return null;
  if (v instanceof Date) return v;
  if (typeof v.toDate === 'function') return v.toDate();
  if (typeof v.seconds === 'number') return new Date(v.seconds * 1000);
  const d = new Date(v);
  return isNaN(d.getTime()) ? null : d;
}
const ms = (v) => (toDate(v) || new Date(0)).getTime();
function inputDate(v) {
  const d = toDate(v) || new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function fmtDay(v) {
  const d = toDate(v);
  return d ? d.toLocaleDateString('fr-BE', { weekday: 'short', day: 'numeric', month: 'short' }) : '—';
}

function store(key, value) {
  try { if (value === undefined) return localStorage.getItem(key); localStorage.setItem(key, value); } catch { /* stockage indisponible */ }
  return null;
}

// Icônes (tracés Lucide, licence ISC) embarquées : aucune dépendance réseau.
const ICONS = {
  plus: 'M5 12h14M12 5v14',
  car: 'M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10s-1.3-1.4-2.2-2.3c-.5-.4-1.1-.7-1.8-.7H5c-.6 0-1.1.4-1.4.9l-1.4 2.9A3.7 3.7 0 0 0 2 12v4c0 .6.4 1 1 1h2M9 17h6M7 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM17 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z',
  clock: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20ZM12 6v6l4 2',
  wallet: 'M19 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4M18 12a2 2 0 0 0 0 4h4v-4Z',
  users: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75',
  'chevron-left': 'm15 18-6-6 6-6',
  'chevron-right': 'm9 18 6-6-6-6',
  pencil: 'M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z',
  copy: 'M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2ZM4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2',
  trash: 'M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2',
  download: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3',
  upload: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12',
  logout: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9',
  x: 'M18 6 6 18M6 6l12 12',
  alert: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20ZM12 8v4M12 16h.01',
  archive: 'M3 3h18a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1ZM4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8M10 12h4',
  receipt: 'M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1ZM16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8M12 17.5v-11',
  restore: 'M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8M3 3v5h5',
};
function icon(name) {
  return `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICONS[name] || ''}"/></svg>`;
}
function paintIcons(root = document) {
  $$('[data-icon]', root).forEach((el) => { if (!el.firstChild) el.outerHTML = icon(el.dataset.icon); });
}

function toast(msg, action = null) {
  const t = $('#toast');
  t.innerHTML = `<span>${esc(msg)}</span>` + (action ? `<button class="font-semibold text-blue-300 hover:text-white">${esc(action.label)}</button>` : '');
  if (action) $('button', t).addEventListener('click', () => { t.classList.add('hidden'); t.classList.remove('flex'); action.run(); });
  t.classList.remove('hidden'); t.classList.add('flex');
  clearTimeout(t._t);
  t._t = setTimeout(() => { t.classList.add('hidden'); t.classList.remove('flex'); }, action ? 6000 : 2600);
}

// Une couleur stable par client, pour le repérer d'un coup d'œil dans la liste.
const PALETTE = ['#0d9488', '#d97706', '#7c3aed', '#db2777', '#059669', '#dc2626', '#0891b2', '#65a30d', '#c2410c', '#4f46e5'];
function clientColor(c) {
  if (!c) return '#a1a1aa';
  if (c.contract === 'nessy') return '#2563eb';
  let h = 0;
  for (const ch of String(c.id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

// =============================================================
// Erreurs Firestore : bandeau persistant avec la cause et le remède
// =============================================================
const RULES_TEXT = `rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /{col}/{doc} {
      allow read, delete: if request.auth != null
        && resource.data.userId == request.auth.uid;
      allow create, update: if request.auth != null
        && request.resource.data.userId == request.auth.uid;
    }
  }
}`;

function explainError(err) {
  const code = (err && err.code) || '';
  const msg = (err && err.message) || String(err);
  if (/database .* does not exist|NOT_FOUND/i.test(msg) || code === 'not-found') {
    return "Aucune base Firestore n'existe dans le projet. Console Firebase → Firestore Database → Créer une base de données.";
  }
  return {
    'permission-denied': 'Les règles de sécurité Firestore refusent l\'accès. Console Firebase → Firestore Database → Règles : collez les règles ci-dessous puis Publier.',
    unauthenticated: 'Session expirée. Reconnectez-vous.',
    unavailable: 'Firestore est injoignable (réseau ou hors ligne). Les modifications seront envoyées au retour de la connexion.',
    'resource-exhausted': 'Quota Firestore dépassé.',
    timeout: 'Firestore n\'a renvoyé aucune donnée. Vérifiez les règles de sécurité et que la base existe.',
  }[code] || msg;
}
function showError(action, err) {
  console.error(`[kopek] ${action}`, err);
  $('#error-title').textContent = action;
  $('#error-text').textContent = explainError(err);
  const rules = $('#error-rules');
  rules.textContent = RULES_TEXT;
  rules.classList.toggle('hidden', !(err && err.code === 'permission-denied'));
  $('#error-banner').classList.remove('hidden');
}
const hideError = () => $('#error-banner').classList.add('hidden');

// Les promesses d'écriture Firestore ne se résolvent qu'à la confirmation du
// serveur — parfois jamais sur une connexion instable. On ne les attend donc
// pas : le cache local et les écouteurs affichent la donnée tout de suite.
const background = (p, label) => p.catch((ex) => showError(label, ex));

// =============================================================
// Authentification
// =============================================================
$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('#login-error');
  err.classList.add('hidden');
  const btn = $('#login-form button[type=submit]');
  btn.disabled = true;
  try {
    await signInWithEmailAndPassword(auth, $('#login-email').value.trim(), $('#login-password').value);
  } catch (ex) {
    err.textContent = {
      'auth/invalid-email': 'Adresse e-mail invalide.',
      'auth/too-many-requests': 'Trop de tentatives. Réessayez dans quelques instants.',
      'auth/network-request-failed': 'Connexion impossible : vérifiez le réseau.',
    }[ex.code] || 'Adresse e-mail ou mot de passe incorrect.';
    err.classList.remove('hidden');
  } finally {
    btn.disabled = false;
  }
});
$('#btn-logout').addEventListener('click', () => signOut(auth).catch(() => {}));

/** Chiffre d'affaires HTVA d'un mois (index = année × 12 + mois). Le mois en cours compte pour sa projection. */
function monthRevenue(index, now = new Date()) {
  const y = Math.floor(index / 12), m = index % 12, a = new Date(y, m, 1), b = new Date(y, m + 1, 1);
  const entries = STATE.entries.filter((e) => ms(e.date) >= a && ms(e.date) < b);
  return index === now.getFullYear() * 12 + now.getMonth() ? forecast(STATE.clients, entries, y, m, now).total : monthSummary(STATE.clients, entries).total;
}
/** Rythme mensuel vu depuis un mois : moyenne des mois actifs, ce mois et les 12 précédents. */
function rhythmAt(index) {
  const months = Array.from({ length: 13 }, (_, i) => monthRevenue(index - i)).filter((t) => t > 0);
  return months.length ? months.reduce((s, t) => s + t, 0) / months.length : 0;
}
/** Chiffre d'affaires annuel estimé : votre rythme mensuel × 12. */
function yearlyRevenue() {
  const now = new Date();
  return Math.round(rhythmAt(now.getFullYear() * 12 + now.getMonth()) * 12);
}
/**
 * Estimation de l'année civile du mois affiché, pour le rattrapage.
 * - L'année de démarrage : le rythme × 12 (l'activité ne couvre pas l'année).
 * - Ensuite : les mois déjà encodés + le rythme pour les mois restants. En
 *   décembre, l'estimation est donc exactement l'année encodée.
 * `prev` donne la même estimation vue du mois précédent : ce qui a été mis de
 * côté jusque-là. Absent en janvier, l'année de démarrage et pour un mois futur.
 */
function yearPlan(year, month) {
  const now = new Date(), current = now.getFullYear() * 12 + now.getMonth(), index = year * 12 + month;
  const first = STATE.entries.reduce((min, e) => Math.min(min, ms(e.date)), Infinity);
  const at = (i) => {
    const cum = Array.from({ length: (i % 12) + 1 }, (_, k) => monthRevenue(i - k)).reduce((s, t) => s + t, 0);
    return { cum, revenue: Math.round(cum + rhythmAt(i) * (11 - (i % 12))) };
  };
  if (index > current || !(first < new Date(year, 0, 1).getTime())) return { revenue: Math.round(rhythmAt(Math.min(index, current)) * 12), cum: 0, prev: null };
  return { ...at(index), prev: month > 0 ? at(index - 1) : null };
}
/** Factures du mois affiché : une par client, une par compte de facturation pour Nessy. */
function monthInvoices(projected) {
  const own = invoiceAmounts(STATE.year, STATE.month, projected);
  const now = new Date(), index = STATE.year * 12 + STATE.month, current = now.getFullYear() * 12 + now.getMonth();
  const typical = !own.length && projected && index >= current;
  return (typical ? typicalInvoices(current) : own).map(({ client, account, name, amount, scaled }) => {
    const key = invoiceKey(client.id, account), rec = STATE.invoices.get(key);
    // Numéro de TVA étranger : facture sans TVA belge.
    const foreign = /^[A-Z]{2}/i.test(client.vat || '') && !/^BE/i.test(client.vat);
    return { key, name, excl: rec?.amount ?? amount, vatRate: foreign ? 0 : 21, invoiced: !!rec, scaled, typical, color: clientColor(client) };
  });
}
/** Montants HTVA d'un mois par client et compte de facturation. */
function invoiceAmounts(year, month, projected) {
  const a = new Date(year, month, 1), b = new Date(year, month + 1, 1);
  const entries = STATE.entries.filter((e) => ms(e.date) >= a && ms(e.date) < b);
  const f = forecast(STATE.clients, entries, year, month, new Date());
  const factor = projected && f.status === 'ok' ? f.factor : 1;
  const list = entries.map((e) => (isFlat(e) ? e : { ...e, billedMinutes: (e.billedMinutes || 0) * factor }));
  const out = [];
  const push = (client, account, name, amount) => { if (amount > 0) out.push({ client, account, name, amount, scaled: factor > 1 }); };
  for (const r of monthSummary(STATE.clients, list).rows) {
    const split = r.nessy ? nessySplit(list.filter((e) => e.clientId === r.client.id), entryAccount) : null;
    if (split && splitIsUsed(split)) split.accounts.forEach((x) => push(r.client, x.account, `${r.client.name} · ${accountLabel(x.account)}`, x.total));
    else push(r.client, '', r.client.name, r.amount);
  }
  return out;
}
/** Mois encore vide : moyenne des trois derniers mois travaillés, mois en cours projeté compris. */
function typicalInvoices(current) {
  const months = [];
  for (let i = current; i > current - 12 && months.length < 3; i--) {
    const list = invoiceAmounts(Math.floor(i / 12), i % 12, true);
    if (list.length) months.push(list);
  }
  const sum = new Map();
  for (const x of months.flat()) {
    const k = `${x.client.id}|${x.account}`, o = sum.get(k);
    if (o) o.amount += x.amount; else sum.set(k, { ...x, scaled: true });
  }
  return [...sum.values()].map((x) => ({ ...x, amount: Math.round(x.amount / months.length * 100) / 100 }));
}
const MONEY = createMoney({
  $, $$, esc, EUR, FR, parseAmount, amountInput, inputDate, icon, toast, copyText, openModal, closeModals, showError, background,
  STATE, MONTHS, render, shiftMonth, yearlyRevenue, yearPlan, monthInvoices, launchWorkflow,
  fs: { db, collection, doc, query, where, onSnapshot, setDoc, updateDoc, deleteDoc },
});

let bound = false;
onAuthStateChanged(auth, (user) => {
  STATE.user = user;
  $('#login-screen').classList.toggle('hidden', !!user);
  $('#app-screen').classList.toggle('hidden', !user);
  if (user) {
    if (!bound) { bindUi(); bound = true; }
    subscribe();
    render();
  } else {
    teardown();
  }
});

// =============================================================
// Lecture temps réel
// -------------------------------------------------------------
// Un seul filtre d'égalité (userId) et aucun orderBy : aucune requête ne
// réclame d'index composite. Le tri se fait côté navigateur.
// =============================================================
let unsubs = [];
let watchdog = null;

function teardown() {
  unsubs.forEach((u) => u());
  unsubs = [];
  clearTimeout(watchdog);
  STATE.clients = []; STATE.entries = []; STATE.clientsLoaded = false;
  STATE.settings = null; STATE.invoices = new Map(); STATE.pilotage = null; STATE.pendingDeletes = [];
  MONEY.teardown();
}

function subscribe() {
  teardown();
  const uid = STATE.user.uid;
  let reported = false;
  watchdog = setTimeout(() => {
    if (!STATE.clientsLoaded && !reported) showError('Aucune donnée reçue', { code: 'timeout' });
    STATE.clientsLoaded = true;
    render();
  }, 8000);

  unsubs.push(onSnapshot(query(collection(db, COL_CLIENTS), where('userId', '==', uid)), (snap) => {
    const list = [];
    snap.forEach((d) => list.push({ id: d.id, ...d.data() }));
    STATE.clients = sortClients(list);
    STATE.clientsLoaded = true;
    clearTimeout(watchdog);
    // Le client Nessy existe toujours. Son identifiant est fixe : même si deux
    // onglets le créent en même temps, il n'y en aura jamais qu'un.
    if (!snap.metadata?.fromCache && !list.some((c) => c.contract === CONTRACT_NESSY)) ensureNessy();
    render();
  }, (err) => { reported = true; showError('Lecture des clients impossible', err); }));

  unsubs.push(onSnapshot(query(collection(db, COL_ENTRIES), where('userId', '==', uid)), (snap) => {
    const list = [];
    snap.forEach((d) => list.push({ id: d.id, ...d.data() }));
    list.sort((a, b) => ms(a.date) - ms(b.date));
    STATE.pendingDeletes = list.filter((e) => e.deleted);
    STATE.entries = list.filter((e) => !e.deleted);
    render();
  }, (err) => { reported = true; showError('Lecture des prestations impossible', err); }));

  // Jeton GitHub : rangé dans votre base pour suivre sur tous vos appareils (téléphone, ordinateur, app installée).
  unsubs.push(onSnapshot(query(collection(db, 'kopek_keys'), where('userId', '==', uid)), (snap) => {
    let cloud = '';
    snap.forEach((d) => { cloud = d.data().github || ''; });
    const local = store(GH_TOKEN_KEY) || '';
    if (cloud && cloud !== local) store(GH_TOKEN_KEY, cloud);
    else if (!cloud && local && !snap.metadata.fromCache) saveToken(local);
  }, () => {}));
  unsubs.push(onSnapshot(query(collection(db, COL_SETTINGS), where('userId', '==', uid)), (snap) => {
    snap.forEach((d) => { STATE.settings = d.data(); });
  }, (err) => showError('Lecture des coordonnées impossible', err)));

  unsubs.push(onSnapshot(query(collection(db, COL_INVOICES), where('userId', '==', uid)), (snap) => {
    const m = new Map();
    snap.forEach((d) => m.set(d.id, { id: d.id, ...d.data() }));
    STATE.invoices = m;
    render();
    if (!$('#invoice-modal').classList.contains('hidden')) renderInvoice();
  }, (err) => showError('Lecture des factures impossible', err)));

  unsubs.push(onSnapshot(query(collection(db, 'kopek_pilotage'), where('userId', '==', uid)), (snap) => {
    STATE.pilotage = null;
    snap.forEach((d) => { STATE.pilotage = { projects: [], ...d.data() }; });
    render();
    populateQuick(true);
  }, (err) => showError('Lecture de Pilotage impossible', err)));

  unsubs.push(...MONEY.subscribe());

}

function sortClients(list) {
  return list.slice().sort((a, b) => {
    if ((a.contract === CONTRACT_NESSY) !== (b.contract === CONTRACT_NESSY)) return a.contract === CONTRACT_NESSY ? -1 : 1;
    if (!!a.archived !== !!b.archived) return a.archived ? 1 : -1;
    return (a.name || '').localeCompare(b.name || '', 'fr');
  });
}

// =============================================================
// Écriture
// =============================================================
function upsertLocal(list, item) {
  const i = list.findIndex((x) => x.id === item.id);
  if (i >= 0) list[i] = { ...list[i], ...item }; else list.push(item);
}

function ensureNessy() {
  const id = `nessy-${STATE.user.uid}`;
  const data = { userId: STATE.user.uid, name: 'Nessy', rate: NESSY.regieRate, contract: CONTRACT_NESSY, archived: false };
  background(setDoc(doc(db, COL_CLIENTS, id), { ...data, createdAt: serverTimestamp() }), 'Création du client Nessy impossible');
  upsertLocal(STATE.clients, { id, ...data });
  STATE.clients = sortClients(STATE.clients);
}

function saveClient(id, data) {
  if (id) {
    background(updateDoc(doc(db, COL_CLIENTS, id), data), 'Mise à jour du client impossible');
    upsertLocal(STATE.clients, { id, ...data });
  } else {
    const ref = doc(collection(db, COL_CLIENTS));
    const full = { userId: STATE.user.uid, contract: null, archived: false, ...data };
    background(setDoc(ref, { ...full, createdAt: serverTimestamp() }), 'Création du client impossible');
    upsertLocal(STATE.clients, { id: ref.id, ...full });
    id = ref.id;
  }
  STATE.clients = sortClients(STATE.clients);
  render();
  return id;
}
function removeClient(id) {
  background(deleteDoc(doc(db, COL_CLIENTS, id)), 'Suppression du client impossible');
  STATE.clients = STATE.clients.filter((c) => c.id !== id);
  render();
}

function saveEntry(id, data) {
  if (!id) { data = { ...data }; delete data.sync; delete data.syncRequest; delete data.pilotageSend; }
  const payload = { ...data, date: Timestamp.fromDate(data.date) };
  if (id) {
    background(updateDoc(doc(db, COL_ENTRIES, id), payload), 'Mise à jour de la prestation impossible');
    upsertLocal(STATE.entries, { id, ...data });
  } else {
    const ref = doc(collection(db, COL_ENTRIES));
    background(setDoc(ref, { userId: STATE.user.uid, ...payload, createdAt: serverTimestamp() }), 'Enregistrement de la prestation impossible');
    upsertLocal(STATE.entries, { id: ref.id, userId: STATE.user.uid, ...data });
  }
  STATE.entries.sort((a, b) => ms(a.date) - ms(b.date));
  render();
}
// Envoyée, ou choisie pour l'envoi (peut-être en train de partir) : à retirer de Pilotage si on la supprime.
const sentToPilotage = (e) => !!(e && ((e.sync && e.sync.pilotageId) || e.pilotageSend));

function restoreEntry(e) {
  const { id, ...data } = e;
  if (sentToPilotage(e)) {
    background(updateDoc(doc(db, COL_ENTRIES, id), { deleted: false }), 'Restauration de la prestation impossible');
  } else {
    const payload = { ...data, userId: STATE.user.uid, date: Timestamp.fromDate(toDate(e.date) || new Date()) };
    background(setDoc(doc(db, COL_ENTRIES, id), payload), 'Restauration de la prestation impossible');
  }
  upsertLocal(STATE.entries, { id, ...data, deleted: false });
  STATE.entries.sort((a, b) => ms(a.date) - ms(b.date));
  render();
}
function removeEntry(id) {
  const e = STATE.entries.find((x) => x.id === id);
  if (sentToPilotage(e)) {
    background(updateDoc(doc(db, COL_ENTRIES, id), { deleted: true }), 'Suppression de la prestation impossible');
  } else {
    background(deleteDoc(doc(db, COL_ENTRIES, id)), 'Suppression de la prestation impossible');
  }
  STATE.entries = STATE.entries.filter((e) => e.id !== id);
  render();
}

const getClient = (id) => STATE.clients.find((c) => c.id === id);
const nessyClient = () => STATE.clients.find((c) => c.contract === CONTRACT_NESSY);
const isNessy = (c) => !!c && c.contract === CONTRACT_NESSY;

// =============================================================
// Rendu
// =============================================================
function monthEntries() {
  const start = new Date(STATE.year, STATE.month, 1).getTime();
  const end = new Date(STATE.year, STATE.month + 1, 1).getTime();
  return STATE.entries.filter((e) => { const t = ms(e.date); return t >= start && t < end; });
}

let FC = null;   // prévision du mois affiché

function render() {
  if (!STATE.user) return;
  const entries = monthEntries();
  const summary = monthSummary(STATE.clients, entries);
  FC = forecast(STATE.clients, entries, STATE.year, STATE.month, new Date());
  for (const [name, fn] of [['période', renderPeriod], ['indicateurs', renderKpis], ['nessy', renderNessy],
    ['par client', renderByClient], ['saisie rapide', () => populateQuick()], ['prestations', renderEntries], ['export', renderExportLabel], ['clients', renderClients], ['pilotage', renderPilotagePanel], ['argent', () => MONEY.render()]]) {
    try { fn(summary, entries); } catch (ex) { console.error(`[kopek] rendu « ${name} » en échec`, ex); }
  }
  const ready = STATE.clientsLoaded;
  $('#btn-new-entry').disabled = !ready;
  $('#fab-new-entry').disabled = !ready;
}

function renderPeriod() {
  $('#period-title').textContent = `${MONTHS[STATE.month]} ${STATE.year}`;
  const now = new Date();
  $('#this-month').classList.toggle('hidden', now.getFullYear() === STATE.year && now.getMonth() === STATE.month);
  $$('[data-view]').forEach((b) => b.setAttribute('aria-current', b.dataset.view === STATE.view ? 'page' : 'false'));
  $('#view-dashboard').classList.toggle('hidden', STATE.view !== 'dashboard');
  $('#view-clients').classList.toggle('hidden', STATE.view !== 'clients');
  $('#fab-new-entry').classList.toggle('hidden', STATE.view === 'money');
}

function renderForecastKpi() {
  const v = $('#kpi-forecast'), sub = $('#kpi-forecast-sub'), label = $('#kpi-forecast-label');
  v.classList.toggle('opacity-60', FC.status !== 'ok');
  label.textContent = 'Prévision fin de mois';
  if (FC.status === 'past') {
    label.textContent = 'Mois terminé';
    v.textContent = EUR(FC.total);
    sub.textContent = 'Montant final du mois';
  } else if (FC.status === 'future') {
    v.textContent = '—';
    sub.textContent = `Mois à venir · ${FC.workdays} jours ouvrés`;
  } else if (FC.status === 'empty') {
    v.textContent = '—';
    sub.textContent = `Disponible après la première journée encodée · ${FC.remaining} jours ouvrés restants`;
  } else {
    v.textContent = EUR(FC.total, 0);
    sub.textContent = `À ${FR(FC.hoursPerDay, 1)} h par jour ouvré · ${FC.remaining} jour${FC.remaining > 1 ? 's' : ''} ouvré${FC.remaining > 1 ? 's' : ''} restant${FC.remaining > 1 ? 's' : ''}`;
  }
  v.title = FC.status === 'ok'
    ? `Rythme des ${FC.elapsed} jours ouvrés écoulés prolongé sur les ${FC.remaining} restants (week-ends et jours fériés exclus). Les forfaits ne sont pas extrapolés.`
    : '';
}

function renderKpis(summary, entries) {
  $('#kpi-total').textContent = EUR(summary.total);
  const ness = summary.rows.find((r) => r.nessy);
  $('#kpi-total-sub').textContent = ness && ness.nessy.topUp > 0
    ? `dont ${EUR(ness.nessy.topUp)} de complément au minimum Nessy`
    : 'HTVA, tous clients confondus';
  $('#kpi-hours').textContent = HOURS(summary.billedMinutes);
  $('#kpi-total').title = $('#kpi-total-sub').textContent;
  $('#kpi-hours-sub').textContent = summary.billedMinutes
    ? `${DUR(summary.realHourly)} réellement prestées · arrondi au quart d'heure`
    : 'Aucune prestation ce mois';
  renderForecastKpi();
}

function renderNessy(summary) {
  const row = summary.rows.find((r) => r.nessy);
  const inv = row ? row.nessy : nessyInvoice([]);
  const pct = Math.min(100, (inv.hours / NESSY.minHoursEq) * 100);
  $('#nessy-bar').style.width = `${pct}%`;
  $('#nessy-bar').classList.toggle('bg-emerald-600', inv.surplusH > 0);
  $('#nessy-bar').classList.toggle('bg-zinc-900', !(inv.surplusH > 0));
  $('#nessy-mark-socle').style.left = `${(NESSY.socleHours / NESSY.minHoursEq) * 100}%`;
  $('#nessy-tick').style.left = `${(NESSY.socleHours / NESSY.minHoursEq) * 100}%`;
  $('#nessy-total').textContent = EUR(inv.total);
  $('#nessy-hours').textContent = HOURS(inv.billedMinutes);
  const nessyReal = row ? REAL(row.realHourly, inv.billedMinutes) : '';
  $('#nessy-real').textContent = nessyReal;
  $('#nessy-real').classList.toggle('hidden', !nessyReal);
  $('#nessy-remaining').textContent = inv.remainingH > 0 ? `${FR(inv.remainingH)} h` : 'Atteint';
  $('#nessy-surplus').textContent = inv.surplusH > 0 ? `${FR(inv.surplusH)} h · ${EUR(inv.surplusEur, 0)}` : '—';
  $('#nessy-flat').textContent = inv.flatEur > 0 ? EUR(inv.flatEur, 0) : '—';
  $('#nessy-surplus').parentElement.classList.toggle('hidden', !(inv.surplusH > 0));
  $('#nessy-flat').parentElement.classList.toggle('hidden', !(inv.flatEur > 0));

  let status;
  if (!inv.active) status = `Aucune prestation ce mois. Le minimum garanti de ${EUR(NESSY.minGaranti, 0)} s'active dès la première.`;
  else if (inv.hours < NESSY.socleHours) status = `Socle en cours : ${FR(inv.hours)} h sur ${NESSY.socleHours} h.`;
  else if (inv.remainingH > 0) status = `Socle couvert. Régie en cours : encore ${FR(inv.remainingH)} h pour atteindre le minimum.`;
  else status = inv.surplusH > 0 ? `Minimum atteint. ${FR(inv.surplusH)} h facturées en plus.` : 'Minimum garanti atteint.';
  $('#nessy-status').textContent = status;

  const nf = $('#nessy-forecast');
  const fn = FC.status === 'ok' ? FC.nessy : null;
  let ftxt = '';
  if (fn && fn.projected) {
    const dateTxt = (d) => d.toLocaleDateString('fr-BE', { weekday: 'long', day: 'numeric', month: 'long' });
    ftxt = `Prévision : ${FR(fn.projected.hours, 1)} h · ${EUR(fn.projected.total, 0)}. `;
    if (fn.reachDate === 'done') ftxt += '';
    else if (fn.reachDate) ftxt += `À ce rythme, minimum atteint ${dateTxt(fn.reachDate)}.`;
    else ftxt += `Pour atteindre le minimum : ${FR(fn.perDayNeeded, 1)} h par jour ouvré restant (rythme actuel ${FR(fn.pace, 1)} h).`;
  }
  nf.textContent = ftxt.trim();
  nf.className = ftxt ? `text-sm mt-1 ${fn && !fn.reachDate ? 'text-amber-700' : 'text-zinc-700'}` : 'hidden';

  const pend = STATE.pilotage ? pilotageQueue() : 0;
  $('#nessy-sync').classList.toggle('hidden', !pend);
  $('#nessy-sync').disabled = SYNC.running;
  $('#nessy-sync-go').textContent = SYNC.running ? 'En cours…' : 'Synchroniser →';
  if (pend) $('#nessy-sync-text').textContent = `${pend} envoi${pend > 1 ? 's' : ''} ou retrait${pend > 1 ? 's' : ''} prêt${pend > 1 ? 's' : ''} pour Pilotage`;

  const split = currentNessySplit();
  const accBox = $('#nessy-accounts');
  accBox.classList.toggle('hidden', !splitIsUsed(split));
  if (splitIsUsed(split)) {
    accBox.innerHTML = split.accounts.map((a) => `<div class="flex items-center justify-between gap-3 px-3 py-2 ${a.account ? '' : 'bg-amber-50'}">
      <div class="min-w-0">
        <div class="font-medium">${esc(accountLabel(a.account))}</div>
        <div class="text-xs ${a.account ? 'text-zinc-500' : 'text-amber-800'}">${a.account ? `${HOURS(a.minutes)}${a.topUp > 0 ? ` · dont ${EUR(a.topUp)} de complément` : ''}` : 'Prestations sans projet Pilotage : à compléter'}</div>
      </div>
      <div class="font-semibold tabular-nums whitespace-nowrap">${EUR(a.total)}</div>
    </div>`).join('');
  }
}

function invoiceTag(r) {
  const done = '<span class="tag bg-emerald-50 text-emerald-800">Facturé</span>';
  const changed = '<span class="tag bg-amber-50 text-amber-800">Facturé · modifié depuis</span>';
  if (r.nessy) {
    const split = currentNessySplit();
    if (splitIsUsed(split)) {
      const sts = split.accounts.map((a) => invoiceStatus(r.client.id, a.total, a.minutes, a.account));
      const n = sts.filter(Boolean).length;
      if (!n) return '';
      if (sts.some((x) => x && x.changed)) return changed;
      return n === sts.length ? done : `<span class="tag bg-emerald-50 text-emerald-800">Facturé ${n}/${sts.length}</span>`;
    }
  }
  const st = invoiceStatus(r.client.id, r.amount, r.billedMinutes);
  return st ? (st.changed ? changed : done) : '';
}

function projectedFor(clientId) {
  if (FC.status !== 'ok') return '';
  const p = FC.projected.rows.find((x) => x.client.id === clientId);
  return p ? `<div class="text-xs text-zinc-500 tabular-nums" title="Prévision fin de mois">prévu ${EUR(p.amount, 0)}</div>` : '';
}

function renderByClient(summary) {
  const box = $('#by-client');
  $('#by-client-count').textContent = summary.rows.length ? `${summary.rows.length} client${summary.rows.length > 1 ? 's' : ''}` : '';
  if (!summary.rows.length) { box.innerHTML = '<div class="empty">Rien à facturer ce mois.</div>'; return; }
  box.innerHTML = summary.rows.map((r) => {
    const tag = invoiceTag(r);
    return `<div class="row gap-2 ${STATE.filter === r.client.id ? 'bg-blue-50/60' : ''}">
    <button class="flex-1 min-w-0 flex items-center gap-4 text-left" data-filter-client="${esc(r.client.id)}" title="Afficher uniquement ses prestations">
      <span class="dot" style="background:${clientColor(r.client)}"></span>
      <div class="flex-1 min-w-0">
        <div class="font-medium truncate">${esc(r.client.name)}</div>
        ${tag ? `<div class="mt-0.5">${tag}</div>` : ''}
        <div class="text-xs text-zinc-500">${[r.billedMinutes ? HOURS(r.billedMinutes) : '', REAL(r.realHourly, r.billedMinutes), `${r.count} prestation${r.count > 1 ? 's' : ''}`].filter(Boolean).join(' · ')}</div>
      </div>
      <div class="text-right flex-none">
        <div class="font-semibold tabular-nums">${EUR(r.amount)}</div>
        ${projectedFor(r.client.id)}
      </div>
    </button>
    <button class="btn btn-secondary h-8 px-2.5 text-xs flex-none" data-invoice="${esc(r.client.id)}" title="Préparer la facture et le relevé" aria-label="Facturer ${esc(r.client.name)}">Facturer</button>
  </div>`;
  }).join('') + `
    <div class="row bg-zinc-50 rounded-b-xl">
      <div class="flex-1 text-sm font-medium text-zinc-600">Total</div>
      <div class="text-right">
        <div class="font-semibold tabular-nums">${EUR(summary.total)}</div>
        ${FC.status === 'ok' ? `<div class="text-xs text-zinc-500 tabular-nums">prévu ${EUR(FC.total, 0)}</div>` : ''}
      </div>
    </div>`;
  $$('[data-invoice]', box).forEach((b) => b.addEventListener('click', () => openInvoice(b.dataset.invoice)));
  $$('[data-filter-client]', box).forEach((b) => b.addEventListener('click', () => {
    STATE.filter = STATE.filter === b.dataset.filterClient ? '' : b.dataset.filterClient;
    render();
    if (STATE.filter && innerWidth < 1024) $('#entries').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }));
}

const fold = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

function fmtDayHead(key) {
  const d = new Date(`${key}T12:00:00`);
  const today = inputDate(new Date());
  const yesterday = inputDate(new Date(Date.now() - 864e5));
  const label = d.toLocaleDateString('fr-BE', { weekday: 'long', day: 'numeric', month: 'long' });
  if (key === today) return `Aujourd'hui · ${label}`;
  if (key === yesterday) return `Hier · ${label}`;
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function renderEntries(summary, entries) {
  const sel = $('#entries-filter');
  const used = new Set(entries.map((e) => e.clientId));
  if (STATE.filter && !used.has(STATE.filter)) STATE.filter = '';
  sel.innerHTML = '<option value="">Tous les clients</option>' + STATE.clients
    .filter((c) => used.has(c.id))
    .map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
  sel.value = STATE.filter;
  sel.classList.toggle('hidden', used.size < 2);
  $('#entries-search').classList.toggle('hidden', entries.length < 6 && !STATE.search);

  const q = fold(STATE.search);
  const list = entries
    .filter((e) => !STATE.filter || e.clientId === STATE.filter)
    .filter((e) => !q || fold(e.description).includes(q) || fold(getClient(e.clientId)?.name).includes(q) || fold(entryProjectLabel(e)).includes(q))
    .slice()
    .sort((a, b) => ms(b.date) - ms(a.date) || ms(b.createdAt) - ms(a.createdAt));
  const filtered = list.length !== entries.length;
  $('#entries-count').textContent = entries.length ? (filtered ? `${list.length} sur ${entries.length}` : `${entries.length}`) : '';

  const box = $('#entries');
  if (!list.length) {
    box.innerHTML = entries.length
      ? `<div class="empty">Aucune prestation ne correspond.<br><button class="btn btn-secondary mt-4" data-reset>Effacer les filtres</button></div>`
      : `<div class="empty">Aucune prestation pour ${MONTHS[STATE.month].toLowerCase()} ${STATE.year}.<br>
          <span class="hidden sm:inline">Utilisez la ligne de saisie ci-dessus, ou appuyez sur <kbd class="px-1.5 py-0.5 rounded border border-zinc-300 bg-white text-xs">N</kbd>.</span>
          <button class="btn btn-secondary mt-4 sm:hidden" data-new>${icon('plus')}Ajouter une prestation</button></div>`;
    $('[data-new]', box)?.addEventListener('click', () => openEntry());
    $('[data-reset]', box)?.addEventListener('click', () => { STATE.filter = ''; STATE.search = ''; $('#entries-search').value = ''; render(); });
    return;
  }

  const days = new Map();
  for (const e of list) {
    const k = inputDate(e.date);
    if (!days.has(k)) days.set(k, []);
    days.get(k).push(e);
  }
  const sendable = new Set(sendableThisMonth().map((e) => e.id));
  for (const id of [...PICKED]) if (!sendable.has(id)) PICKED.delete(id);
  const visible = list.filter((e) => sendable.has(e.id)).map((e) => e.id);
  let html = sendable.size ? `<div class="pick-bar">
      <label class="flex items-center gap-2 py-1 cursor-pointer"><input type="checkbox" data-pick-all class="pick" ${visible.length ? '' : 'disabled'}><span data-pick-text></span></label>
      <button class="btn btn-primary h-8 px-3 text-xs" data-send-picked></button></div>` : '';
  for (const [key, items] of days) {
    const min = items.reduce((s, e) => s + (isFlat(e) ? 0 : e.billedMinutes || 0), 0);
    const eur = items.reduce((s, e) => s + entryAmount(e), 0);
    html += `<div class="day-head"><span class="font-medium text-zinc-700">${esc(fmtDayHead(key))}</span>
      <span class="tabular-nums">${min ? DUR(min) + ' · ' : ''}${REAL(realOf(items), min) ? `<span class="text-zinc-400">${REAL(realOf(items), min)}</span> · ` : ''}${EUR(eur)}</span></div>`;
    html += items.map((e) => {
      const c = getClient(e.clientId);
      const flat = isFlat(e);
      const rounded = !flat && (e.billedMinutes || 0) > (e.minutes || 0);
      const proj = entryProjectLabel(e);
      const meta = [esc(c ? c.name : 'Client supprimé'), proj ? esc(proj) : '', e.pilotage?.hourType ? HOUR_LABELS[e.pilotage.hourType] : '',
        flat ? 'Forfait' : `${FR(e.rate, 0)} €/h`].filter(Boolean).join(' · ');
      return `<div class="entry group" data-id="${esc(e.id)}" tabindex="0" role="button" aria-label="Modifier : ${esc(e.description)}">
        ${sendable.has(e.id) ? `<label class="flex-none -m-2 p-2 cursor-pointer"><input type="checkbox" data-pick class="pick" ${PICKED.has(e.id) ? 'checked' : ''} aria-label="Sélectionner : ${esc(e.description)}"></label>` : ''}
        <span class="dot" style="background:${clientColor(c)}"></span>
        <div class="flex-1 min-w-0">
          <div class="truncate">${esc(e.description) || '<span class="text-zinc-400">Sans description</span>'}</div>
          <div class="text-xs text-zinc-500 truncate">${meta}</div>
          ${syncBadge(e) ? `<div class="mt-1">${syncBadge(e)}</div>` : ''}
        </div>
        <div class="text-right flex-none tabular-nums">
          <div class="font-medium">${EUR(entryAmount(e))}</div>
          <div class="text-xs text-zinc-500 whitespace-nowrap" ${rounded ? 'title="Facturé au quart d\'heure supérieur"' : ''}>${flat ? (e.minutes ? `réel ${DUR(e.minutes)}` : '') : DUR(e.billedMinutes)}${rounded ? ` <span class="text-zinc-400">· réel ${DUR(e.minutes)}</span>` : ''}</div>
        </div>
        <div class="hidden sm:flex flex-none items-center opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition">
          <button class="btn-icon-sm" data-dup title="Dupliquer à aujourd'hui" aria-label="Dupliquer">${icon('copy')}</button>
          <button class="btn-icon-sm hover:text-red-600" data-del title="Supprimer" aria-label="Supprimer">${icon('trash')}</button>
        </div>
      </div>`;
    }).join('');
  }
  if (list.some((e) => !isFlat(e) && (e.billedMinutes || 0) > (e.minutes || 0))) {
    html += `<div class="px-4 sm:px-5 py-2.5 text-xs text-zinc-500 border-t border-zinc-100">Le temps facturé est arrondi au quart d'heure supérieur, par prestation ; le temps réel est indiqué à titre informatif.</div>`;
  }
  box.innerHTML = html;
  const refreshPicks = () => {
    if (!sendable.size) return;
    const n = visible.filter((id) => PICKED.has(id)).length;
    const all = $('[data-pick-all]', box);
    all.checked = !!n && n === visible.length;
    all.indeterminate = n > 0 && n < visible.length;
    $('[data-pick-text]', box).textContent = PICKED.size
      ? `${PICKED.size} sélectionnée${PICKED.size > 1 ? 's' : ''}` : `Tout sélectionner (${visible.length} à envoyer)`;
    const go = $('[data-send-picked]', box);
    go.classList.toggle('hidden', !PICKED.size);
    go.disabled = SYNC.running;
    go.textContent = SYNC.running ? 'Envoi en cours…' : `Envoyer la sélection (${PICKED.size})`;
  };
  refreshPicks();
  $('[data-pick-all]', box)?.addEventListener('change', (ev) => {
    for (const id of visible) { if (ev.target.checked) PICKED.add(id); else PICKED.delete(id); }
    $$('.entry', box).forEach((row) => { const c = $('[data-pick]', row); if (c) c.checked = PICKED.has(row.dataset.id); });
    refreshPicks();
  });
  $('[data-send-picked]', box)?.addEventListener('click', () => sendMany(() => sendableThisMonth().filter((e) => PICKED.has(e.id))));
  $$('.entry', box).forEach((row) => {
    $('[data-pick]', row)?.addEventListener('change', (ev) => {
      if (ev.target.checked) PICKED.add(row.dataset.id); else PICKED.delete(row.dataset.id);
      refreshPicks();
    });
    const e = STATE.entries.find((x) => x.id === row.dataset.id);
    row.addEventListener('click', (ev) => { if (!ev.target.closest('button, label')) openEntry(e); });
    row.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && ev.target === row) openEntry(e); });
    $('[data-dup]', row).addEventListener('click', () => duplicateToday(e));
    $('[data-del]', row).addEventListener('click', () => deleteWithUndo(e));
    $('[data-send]', row)?.addEventListener('click', () => sendOne(e));
    $('[data-unsend]', row)?.addEventListener('click', () => unsendOne(e));
    $('[data-sync]', row)?.addEventListener('click', syncNow);
    $('[data-retry]', row)?.addEventListener('click', () => {
      if (!confirm(`Pilotage a refusé cette prestation :\n\n${e.sync?.message || ''}\n\nRéessayer maintenant ?`)) return;
      retrySync(e);
    });
  });
}

// Dupliquer = refaire la même tâche aujourd'hui : on enregistre directement,
// sans fenêtre. La copie apparaît en tête de liste, modifiable d'un clic.
function duplicateToday(e) {
  const { id, userId, createdAt, ...data } = e;
  saveEntry(null, { ...data, date: new Date(`${inputDate(new Date())}T12:00:00`) });
  const now = new Date();
  if (now.getFullYear() !== STATE.year || now.getMonth() !== STATE.month) { STATE.year = now.getFullYear(); STATE.month = now.getMonth(); render(); }
  toast('Prestation dupliquée à aujourd\'hui');
}

function deleteWithUndo(e) {
  removeEntry(e.id);
  toast(sentToPilotage(e) ? 'Prestation supprimée · retirée de Pilotage au prochain envoi' : 'Prestation supprimée', { label: 'Annuler', run: () => { restoreEntry(e); toast('Prestation restaurée'); } });
}

function renderClients() {
  const box = $('#clients-list');
  const entries = monthEntries();
  const counts = new Map();
  for (const e of STATE.entries) counts.set(e.clientId, (counts.get(e.clientId) || 0) + 1);
  const monthMin = new Map();
  const monthReal = new Map();
  for (const e of entries) {
    monthMin.set(e.clientId, (monthMin.get(e.clientId) || 0) + (isFlat(e) ? 0 : e.billedMinutes || 0));
    monthReal.set(e.clientId, (monthReal.get(e.clientId) || 0) + (isFlat(e) ? 0 : e.minutes || 0));
  }
  if (!STATE.clients.length) { box.innerHTML = '<div class="empty">Chargement…</div>'; return; }
  box.innerHTML = STATE.clients.map((c) => {
    const n = counts.get(c.id) || 0;
    const tags = [isNessy(c) ? '<span class="tag tag-blue">Contrat à socle</span>' : '', c.archived ? '<span class="tag">Archivé</span>' : ''].join('');
    let actions = `<button class="btn-icon-sm" data-edit title="Modifier" aria-label="Modifier">${icon('pencil')}</button>`;
    if (!isNessy(c)) {
      actions += c.archived
        ? `<button class="btn-icon-sm" data-unarchive title="Réactiver" aria-label="Réactiver">${icon('restore')}</button>`
        : `<button class="btn-icon-sm" data-archive title="Archiver" aria-label="Archiver">${icon('archive')}</button>`;
      if (!n) actions += `<button class="btn-icon-sm hover:text-red-600" data-delete title="Supprimer" aria-label="Supprimer">${icon('trash')}</button>`;
    }
    return `<div class="row ${c.archived ? 'opacity-60' : ''}" data-id="${esc(c.id)}">
      <div class="flex-1 min-w-0">
        <div class="flex items-center gap-2 flex-wrap"><span class="dot" style="background:${clientColor(c)}"></span><span class="font-medium">${esc(c.name)}</span>${tags}</div>
        <div class="text-xs text-zinc-500">${FR(c.rate, 0)} €/h · ${n} prestation${n > 1 ? 's' : ''} au total · ${HOURS(monthMin.get(c.id) || 0)} ce mois${REAL(monthReal.get(c.id), monthMin.get(c.id)) ? ` (${REAL(monthReal.get(c.id), monthMin.get(c.id))})` : ''}</div>
      </div>
      <div class="flex items-center">${actions}</div>
    </div>`;
  }).join('');
  $$('.row[data-id]', box).forEach((row) => {
    const c = getClient(row.dataset.id);
    $('[data-edit]', row).addEventListener('click', () => openClient(c));
    $('[data-archive]', row)?.addEventListener('click', () => { saveClient(c.id, { archived: true }); toast(`${c.name} archivé`); });
    $('[data-unarchive]', row)?.addEventListener('click', () => { saveClient(c.id, { archived: false }); toast(`${c.name} réactivé`); });
    $('[data-delete]', row)?.addEventListener('click', () => {
      if (!confirm(`Supprimer le client « ${c.name} » ?`)) return;
      removeClient(c.id);
      toast('Client supprimé');
    });
  });
}

// =============================================================
// Fenêtre « prestation »
// =============================================================
// =============================================================
// Pilotage (outil de suivi de Nessy)
// -------------------------------------------------------------
// Le navigateur ne parle jamais à Pilotage : il range le projet et le type
// d'heure sur la prestation, et le relais (functions/) fait l'envoi puis
// réécrit `sync` sur la prestation. Ici, on ne fait qu'afficher.
// =============================================================
const LAST_PROJECT = 'kopek_last_pilotage_project';
const LAST_HOURTYPE = 'kopek_last_pilotage_hourtype';
const HOUR_LABELS = { socle: 'Socle', execution: 'Exécution', analyse: 'Analyse' };

const pilotageReady = () => !!(STATE.pilotage && Array.isArray(STATE.pilotage.projects) && STATE.pilotage.projects.length);
const accountLabel = (k) => (k ? k.charAt(0).toUpperCase() + k.slice(1) : 'Sans compte');

function findProject(projectId, missionId) {
  const list = STATE.pilotage?.projects || [];
  if (missionId != null) {
    for (const p of list) {
      const m = (p.missions || []).find((x) => String(x.id) === String(missionId));
      if (m) return { project: p, mission: m };
    }
  }
  const p = list.find((x) => String(x.id) === String(projectId));
  return p ? { project: p, mission: null } : null;
}
const optionValue = (pil) => (!pil ? '' : pil.missionId != null ? `m:${pil.missionId}` : pil.projectId != null ? `p:${pil.projectId}` : '');

/** Compte de facturation d'une prestation Nessy : celui du projet, tel que connu aujourd'hui. */
function entryAccount(e) {
  if (!e.pilotage) return '';
  const f = findProject(e.pilotage.projectId, e.pilotage.missionId);
  return (f && f.project.entity) || e.pilotage.account || '';
}
function entryProjectLabel(e) {
  if (!e.pilotage) return '';
  const f = findProject(e.pilotage.projectId, e.pilotage.missionId);
  return f ? `${f.project.name}${f.mission ? ' › ' + f.mission.name : ''}` : (e.pilotage.label || '');
}

/** <option> groupées par client Nessy ; projets et missions clôturés masqués (sauf celui déjà choisi). */
function projectOptions(selected) {
  const list = STATE.pilotage?.projects || [];
  const closed = (st) => /cl[oô]tur|clos|ferm|termin|archiv|closed|done|inactive/i.test(st || '');
  const groups = new Map();
  for (const p of list) {
    const g = p.clientName || 'Projets';
    if (!groups.has(g)) groups.set(g, []);
    if (!closed(p.status) || selected === `p:${p.id}`) {
      groups.get(g).push(`<option value="p:${esc(p.id)}">${esc(p.name)}${p.entity ? ` · ${esc(accountLabel(p.entity))}` : ''}</option>`);
    }
    for (const m of p.missions || []) {
      if (closed(m.status) && selected !== `m:${m.id}`) continue;
      groups.get(g).push(`<option value="m:${esc(m.id)}">${esc(p.name)} › ${esc(m.name)}</option>`);
    }
  }
  return '<option value="">Choisir un projet…</option>' + [...groups].filter(([, o]) => o.length)
    .map(([g, o]) => `<optgroup label="${esc(g)}">${o.join('')}</optgroup>`).join('');
}

/** Ce qui est rangé sur la prestation à partir du choix du menu. */
function pilotageFrom(value, hourType) {
  if (!value) return null;
  const [kind, id] = value.split(':');
  const f = kind === 'm' ? findProject(null, id) : findProject(id, null);
  if (!f) return null;
  return {
    projectId: f.project.id,
    missionId: f.mission ? f.mission.id : null,
    hourType,
    account: f.project.entity || '',
    label: `${f.project.name}${f.mission ? ' › ' + f.mission.name : ''}`,
  };
}
/** Règle de Pilotage : « Socle » seulement sur un projet socle, jamais sur une mission. */
function socleAllowed(value) {
  if (!value) return true;
  const [kind, id] = value.split(':');
  if (kind === 'm') return false;
  // Si Pilotage ne signale aucun projet socle, on ne bloque pas : c'est lui qui tranchera.
  return !STATE.pilotage.projects.some((p) => p.isSocle) || !!findProject(id, null)?.project.isSocle;
}
const defaultHourType = (value) => {
  const [kind, id] = (value || '').split(':');
  if (kind === 'p' && findProject(id, null)?.project.isSocle) return 'socle';
  const last = store(LAST_HOURTYPE) || 'execution';
  return last === 'socle' && !socleAllowed(value) ? 'execution' : last;
};
/** Grise « Socle » quand Pilotage le refuserait ; renvoie true si le choix a dû être changé. */
function limitHourType(select, value) {
  const ok = socleAllowed(value);
  $('option[value="socle"]', select).disabled = !ok;
  if (ok || select.value !== 'socle') return false;
  select.value = 'execution';
  return true;
}

/** Pastille de synchronisation d'une prestation Nessy (calculée sans réseau). */
const syncStateOf = (e) => (STATE.pilotage ? localSyncState({ userId: STATE.user?.uid, ...e }, e.id) : null);

function syncBadge(e) {
  const st = syncStateOf(e);
  if (!st) return '';
  if (st.state === 'ok') return '<span class="sync sync-ok" title="Synchronisée avec Pilotage">Pilotage ✓</span>';
  if (st.state === 'error') return `<button class="sync sync-err" data-retry title="${esc(st.message)}">${st.removal ? 'Retrait refusé' : 'Pilotage : erreur'}</button>`;
  if (st.state === 'pending') {
    if (st.chosen && SYNC.running) return `<span class="sync sync-wait">${st.removal ? 'Retrait en cours…' : 'Envoi en cours…'}</span>`;
    if (st.removal) return `<button class="sync sync-send" data-sync title="${esc(st.message)}">Retirer de Pilotage</button>`;
    if (st.chosen) return '<button class="sync sync-chosen" data-sync title="Choisie, mais pas encore partie">Reprendre l\'envoi</button><button class="sync sync-wait ml-1" data-unsend>Annuler</button>';
    return `<button class="sync sync-send" data-send>${st.changed ? 'Modifiée · renvoyer' : 'Envoyer à Pilotage'}</button>`;
  }
  return `<span class="sync sync-skip" title="${esc(st.message)}">${e.pilotageExclude ? 'Hors Pilotage' : 'Non envoyée'}</span>`;
}

// -------------------------------------------------------------
// Envoi sans quitter Kopek : le navigateur demande à GitHub de lancer la tâche
// « Synchroniser Pilotage », puis suit son déroulement. Le jeton GitHub ne sait
// que lancer les tâches de ce dépôt ; il reste sur cet appareil.
// -------------------------------------------------------------
const GH_TOKEN_KEY = 'kopek_github_token';
const saveToken = (github) => setDoc(doc(db, 'kopek_keys', STATE.user.uid), { userId: STATE.user.uid, github }).catch(() => {});
const GH_WORKFLOWS = 'https://api.github.com/repos/paperstrip/kopek/actions/workflows/';
const GH_WORKFLOW = GH_WORKFLOWS + 'pilotage-sync.yml';
const SYNC = { running: false, again: false, afterToken: null };
const wait = (t) => new Promise((r) => setTimeout(r, t));

async function github(path, init = {}, base = GH_WORKFLOW) {
  let res;
  try {
    res = await fetch(base + path, {
      ...init, cache: 'no-store',
      headers: { Authorization: `Bearer ${store(GH_TOKEN_KEY)}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
    });
  } catch { throw new Error('GitHub est injoignable : vérifiez le réseau, puis réessayez.'); }
  if (res.ok) return res.status === 204 ? null : res.json().catch(() => null);
  if ([401, 403, 404].includes(res.status)) {
    const ex = new Error('GitHub refuse le jeton : il a expiré, ou n\'a pas le droit « Actions : Read and write » sur le dépôt kopek.');
    ex.token = true;
    throw ex;
  }
  throw new Error(`GitHub a répondu par une erreur (${res.status}). Réessayez dans quelques instants.`);
}
const latestRun = async () => (await github('/runs?event=workflow_dispatch&per_page=1'))?.workflow_runs?.[0] || null;

/** Lance une synchronisation et attend sa fin. */
async function runOnce() {
  const before = (await latestRun())?.id || 0;
  await github('/dispatches', { method: 'POST', body: JSON.stringify({ ref: 'main', inputs: { mode: 'Projets et prestations' } }) });
  for (const end = Date.now() + 6 * 60e3; Date.now() < end;) {
    await wait(4000);
    // Une coupure pendant le suivi n'arrête pas la tâche : on continue à regarder.
    const run = await latestRun().catch(() => null);
    if (!run || run.id <= before || run.status !== 'completed') continue;
    if (run.conclusion !== 'success') throw new Error('La synchronisation a échoué : Pilotage est peut-être injoignable. Réessayez dans quelques minutes.');
    return;
  }
  throw new Error('La synchronisation prend plus de temps que prévu. Vérifiez l\'état des prestations dans quelques minutes.');
}

/** Synchronise ce qui a été choisi. Un clic pendant un envoi en déclenche un autre à la suite. */
async function startSync() {
  if (SYNC.running) { SYNC.again = true; return; }
  SYNC.running = true;
  render();
  try {
    do { SYNC.again = false; await runOnce(); } while (SYNC.again);
    toast('Synchronisation terminée');
  } catch (ex) {
    if (ex.token) askToken(startSync, ex.message);
    else showError('Envoi à Pilotage', { message: ex.message });
  } finally {
    SYNC.running = false; SYNC.again = false;
    render();
  }
}

function askToken(then, message = '') {
  SYNC.afterToken = then;
  $('#t-token').value = '';
  $('#t-error').textContent = message;
  $('#t-error').classList.toggle('hidden', !message);
  openModal('#token-modal', '#t-token');
}
const withToken = (fn) => (store(GH_TOKEN_KEY) ? fn() : askToken(fn));
const syncNow = () => withToken(startSync);
/** Lance une autre tâche du dépôt (ex. le relevé BMW), en demandant le jeton s'il manque ou est refusé. */
function launchWorkflow(file, inputs, done) {
  withToken(async () => {
    try { await github('/dispatches', { method: 'POST', body: JSON.stringify({ ref: 'main', inputs }) }, GH_WORKFLOWS + file); done?.(); }
    catch (ex) { if (ex.token) askToken(() => launchWorkflow(file, inputs, done), ex.message); else showError('Lancement impossible', { message: ex.message }); }
  });
}

/** Écrit les choix [[id, champs], …], attend sa confirmation (la tâche lit la base), puis lance l'envoi. */
async function markAndSync(marks) {
  const saved = Promise.all(marks.map(([id, data]) => updateDoc(doc(db, COL_ENTRIES, id), data)));
  try {
    await Promise.race([saved, wait(15000).then(() => { throw Object.assign(new Error(), { code: 'unavailable' }); })]);
  } catch (ex) { saved.catch(() => {}); showError('Impossible de préparer l\'envoi', ex); return; }
  await startSync();
}
const sendMark = (e) => [e.id, { pilotageSend: sendHash({ userId: STATE.user.uid, ...e }, e.id) }];
const sendOne = (e) => withToken(() => markAndSync([sendMark(e)]));

/** Prestations du mois affiché prêtes à envoyer, pas encore choisies. */
const sendableThisMonth = () => monthEntries().filter((e) => { const st = syncStateOf(e); return st?.state === 'pending' && !st.chosen; });
const shownMonth = () => new Date(STATE.year, STATE.month, 1).toLocaleDateString('fr-BE', { month: 'long', year: 'numeric' });
const PICKED = new Set();   // prestations cochées dans la liste
function sendMany(pick) {
  withToken(() => {
    const list = pick();
    if (!list.length) return;
    const min = list.reduce((s, e) => s + (e.billedMinutes || 0), 0);
    if (!confirm(`Envoyer à Pilotage ${list.length} prestation${list.length > 1 ? 's' : ''} de ${shownMonth()}, soit ${DUR(min)} au total ?`)) return;
    markAndSync(list.map(sendMark));
  });
}
function unsendOne(e) {
  background(updateDoc(doc(db, COL_ENTRIES, e.id), { pilotageSend: null }), 'Impossible d\'annuler l\'envoi');
}
function retrySync(e) {
  const syncRequest = Date.now();
  withToken(() => markAndSync([[e.id, { syncRequest, pilotageSend: sendHash({ userId: STATE.user.uid, ...e, syncRequest }, e.id) }]]));
}

/** Ce que la prochaine synchronisation fera partir, tous mois confondus. */
function pilotageQueue() {
  return STATE.entries.filter((e) => syncStateOf(e)?.chosen).length + STATE.pendingDeletes.length;
}

/** Résumé pour le mois affiché : combien de prestations Nessy attendent un envoi. */
function pilotageCounts() {
  const nessy = monthEntries().filter((e) => isNessy(getClient(e.clientId)));
  const by = { ok: 0, pending: 0, skipped: 0, error: 0 };
  for (const e of nessy) { const st = syncStateOf(e); if (st) by[st.state]++; }
  return { total: nessy.length, ...by, deletes: STATE.pendingDeletes.length };
}

function renderPilotagePanel() {
  if (!$('#pilotage-panel')) return;
  $('#pilotage-uid').textContent = STATE.user?.uid || '';
  $('#btn-pilotage-sync').disabled = SYNC.running;
  $('#btn-pilotage-sync').textContent = SYNC.running ? 'En cours…' : pilotageQueue() ? 'Synchroniser' : 'Actualiser les projets';
  const ready = sendableThisMonth().length;
  $('#btn-send-all').classList.toggle('hidden', !ready || SYNC.running);
  $('#btn-send-all').textContent = `Tout envoyer · ${shownMonth()} (${ready})`;
  const p = STATE.pilotage;
  const box = $('#pilotage-status');
  if (!p) {
    box.innerHTML = '<div class="notice bg-zinc-50 text-zinc-700 border border-zinc-200">Pas encore connecté. Suivez les étapes « Pilotage » du README (tout se fait depuis le téléphone), puis lancez une première synchronisation.</div>';
  } else {
    const fmt = (v) => toDate(v)?.toLocaleString('fr-BE', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) || '—';
    const who = p.me?.user?.display_name || p.me?.display_name || p.me?.name || p.me?.user?.name || p.me?.email || '';
    const c = pilotageCounts();
    const last = p.lastSync;
    box.innerHTML = `<div class="grid grid-cols-3 gap-2">
      <div class="stat"><dt>Projets</dt><dd>${p.projects.length}</dd></div>
      <div class="stat"><dt>Envoyées</dt><dd>${c.ok} / ${c.total}</dd></div>
      <div class="stat"><dt>Prêtes</dt><dd class="${pilotageQueue() ? 'text-blue-700' : ''}">${pilotageQueue()}</dd></div>
    </div>
    <p class="text-xs text-zinc-500 mt-2">${who ? `Connecté : ${esc(who)} · ` : 'Connecté · '}Dernière synchronisation : ${esc(fmt(last?.at))}${last ? ` · ${last.sent || 0} envoyée(s), ${last.deleted || 0} retirée(s), ${last.errors || 0} erreur(s)` : ''} · projets lus le ${esc(fmt(p.refreshedAt))}.</p>
    ${c.error ? `<p class="text-xs text-red-700 mt-1">${c.error} prestation(s) refusée(s) par Pilotage ce mois : touchez leur pastille rouge pour voir le motif et les renvoyer.</p>` : ''}
    ${c.skipped ? `<p class="text-xs text-amber-800 mt-1">${c.skipped} prestation(s) Nessy sans projet ou au forfait : non envoyée(s).</p>` : ''}`;
  }
  const refused = STATE.pendingDeletes.filter((e) => e.sync?.state === 'error');
  $('#pilotage-log').innerHTML = refused.length ? `<div class="notice notice-danger">
      <div class="font-medium mb-1">Suppressions refusées par Pilotage</div>
      <ul class="list-disc pl-5 space-y-0.5">${refused.map((e) => `<li>${esc(inputDate(e.date))} · ${esc(e.description || '')} — ${esc(e.sync.message)}</li>`).join('')}</ul>
      <p class="mt-1 text-xs">Ces lignes existent encore dans Pilotage. Annulez la suppression dans Kopek, ou demandez à Nessy de les retirer.</p>
      <button id="pilotage-undelete" class="btn btn-ghost h-7 px-2 text-xs mt-1">Annuler ces suppressions</button></div>` : '';
  $('#pilotage-undelete')?.addEventListener('click', () => {
    for (const e of refused) background(updateDoc(doc(db, COL_ENTRIES, e.id), { deleted: false, sync: { ...e.sync, state: 'ok', message: '' } }), 'Restauration impossible');
    toast('Suppressions annulées');
  });
}

const LAST_CLIENT = 'kopek_last_client';
const FORM = { id: null, type: 'hourly', priceTouched: false };

function populateClientSelect(selectedId) {
  const list = STATE.clients.filter((c) => !c.archived || c.id === selectedId);
  $('#f-client').innerHTML = list.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('')
    + '<option value="__new__">Nouveau client…</option>';
  if (selectedId && list.some((c) => c.id === selectedId)) $('#f-client').value = selectedId;
}

function openEntry(entry = null, { duplicate = false, keepDate = false, fromQuick = false } = {}) {
  if (!STATE.clientsLoaded) return;
  FORM.id = entry && !duplicate ? entry.id : null;
  FORM.type = entry && isFlat(entry) ? 'flat' : 'hourly';
  FORM.priceTouched = !!(entry && (entry.rate || isFlat(entry)));
  FORM.fromQuick = fromQuick;
  const wanted = entry?.clientId || (STATE.filter || store(LAST_CLIENT)) || nessyClient()?.id;
  populateClientSelect(wanted);
  $('#entry-title').textContent = FORM.id ? 'Modifier la prestation' : 'Nouvelle prestation';
  $('#f-date').value = inputDate(entry && (!duplicate || keepDate) ? entry.date : new Date());
  $('#f-desc').value = entry?.description || '';
  $('#f-duration').value = entry?.minutes ? DUR(entry.minutes).replace(/\s/g, '').replace('min', 'm') : '';
  $('#f-price').value = amountInput(FORM.priceTouched ? (isFlat(entry) ? entry.flatPrice : entry.rate) : clientRate($('#f-client').value));
  $('#f-delete').classList.toggle('hidden', !FORM.id);
  $('#f-duplicate').classList.toggle('hidden', !FORM.id);
  $('#f-submit-next').classList.toggle('sm:inline-flex', !FORM.id);
  $('#f-error').classList.add('hidden');
  FORM.pilotageKept = entry?.pilotage || null;
  const pv = optionValue(entry?.pilotage) || (entry ? '' : store(LAST_PROJECT) || '');
  $('#f-project').innerHTML = projectOptions(pv);
  $('#f-project').value = pv;
  if ($('#f-project').value !== pv) $('#f-project').value = '';
  $('#f-hourtype').value = entry?.pilotage?.hourType || defaultHourType($('#f-project').value);
  $('#f-exclude').checked = !!entry?.pilotageExclude;
  refreshDescSuggestions();
  refreshForm();
  openModal('#entry-modal', entry?.description ? '#f-duration' : '#f-desc');
}

function clientRate(id) {
  const c = getClient(id);
  return c && c.rate != null ? c.rate : NESSY.regieRate;
}

function refreshFormPilotage() {
  const c = getClient($('#f-client').value);
  const on = isNessy(c) && FORM.type === 'hourly';
  $('#f-pilotage').classList.toggle('hidden', !on);
  if (!on) return;
  const ready = pilotageReady();
  const excluded = $('#f-exclude').checked;
  $('#f-project').parentElement.parentElement.classList.toggle('hidden', !ready || excluded);
  if (ready) limitHourType($('#f-hourtype'), $('#f-project').value);
  const noSocle = ready && !socleAllowed($('#f-project').value);
  const pil = ready ? pilotageFrom($('#f-project').value, $('#f-hourtype').value) : null;
  $('#f-pilotage-hint').textContent = excluded
    ? 'Comptée et facturée dans Kopek, mais jamais envoyée à Pilotage (retirée de Pilotage si elle y était déjà).'
    : !ready
    ? 'Pilotage n\'est pas encore connecté : la prestation reste dans Kopek (voir Clients → Pilotage).'
    : pil ? `Compte de facturation : ${accountLabel(pil.account)} · envoyée à Pilotage en ${DUR(billedMinutes(parseDuration($('#f-duration').value)) || 0)} (temps facturé).${noSocle ? ' « Socle » n\'est possible que sur un projet socle, sans mission.' : ''}`
      : 'Le projet détermine le compte de facturation.';
}

function refreshForm() {
  refreshFormPilotage();
  const minutes = parseDuration($('#f-duration').value);
  $$('#f-duration-chips .chip').forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.min === minutes)));
  $$('.segmented [data-type]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.type === FORM.type)));
  $('#f-price-label').textContent = FORM.type === 'flat' ? 'Prix du forfait (€)' : 'Taux horaire (€)';

  const hint = $('#f-duration-hint');
  if (!$('#f-duration').value.trim()) hint.textContent = 'Exemples : 45m, 1h30, 1:30, 2,5';
  else if (!minutes) hint.textContent = 'Durée illisible. Exemples : 45m, 1h30, 1:30, 2,5';
  else {
    const b = billedMinutes(minutes);
    hint.textContent = b > minutes ? `${DUR(minutes)} réelles, ${DUR(b)} facturées (arrondi au quart d'heure)` : `${DUR(b)} facturées`;
  }

  const price = parseAmount($('#f-price').value) || 0;
  const amount = FORM.type === 'flat' ? price : (billedMinutes(minutes) / 60) * price;
  const c = getClient($('#f-client').value);
  $('#f-summary-left').textContent = isNessy(c)
    ? 'Compte dans le contrat Nessy du mois'
    : (FORM.type === 'flat' ? 'Forfait' : `${DUR(billedMinutes(minutes))} × ${FR(price)} €`);
  $('#f-summary-amount').textContent = EUR(amount);
}

function refreshDescList(listSel, cid) {
  const seen = new Set();
  const out = [];
  for (let i = STATE.entries.length - 1; i >= 0 && out.length < 15; i--) {
    const e = STATE.entries[i];
    if (e.clientId !== cid) continue;
    const d = (e.description || '').trim();
    if (d && !seen.has(d)) { seen.add(d); out.push(d); }
  }
  $(listSel).innerHTML = out.map((d) => `<option value="${esc(d)}"></option>`).join('');
}
const refreshDescSuggestions = () => refreshDescList('#f-desc-list', $('#f-client').value);

function formError(msg, focus) {
  $('#f-error').textContent = msg;
  $('#f-error').classList.remove('hidden');
  if (focus) $(focus).focus();
}

function submitEntry(e, { keepOpen = false } = {}) {
  e?.preventDefault();
  let clientId = $('#f-client').value;
  if (clientId === '__new__') return formError('Choisissez un client.', '#f-client');
  const description = $('#f-desc').value.trim();
  const minutes = parseDuration($('#f-duration').value);
  const price = parseAmount($('#f-price').value);
  const date = $('#f-date').value;
  if (!clientId || !getClient(clientId)) return formError('Choisissez un client.', '#f-client');
  if (!date) return formError('Indiquez la date.', '#f-date');
  if (!description) return formError('Ajoutez une description.', '#f-desc');
  if (!minutes) return formError('Indiquez une durée, par exemple 1h30.', '#f-duration');
  if (!(price > 0)) return formError(FORM.type === 'flat' ? 'Indiquez le prix du forfait.' : 'Indiquez le taux horaire.', '#f-price');

  let pilotage = null;
  const pilotageExclude = isNessy(getClient(clientId)) && FORM.type === 'hourly' && $('#f-exclude').checked;
  if (pilotageExclude) {
    pilotage = FORM.pilotageKept;
  } else if (isNessy(getClient(clientId)) && FORM.type === 'hourly') {
    if (pilotageReady()) {
      pilotage = pilotageFrom($('#f-project').value, $('#f-hourtype').value);
      if (!pilotage) return formError('Choisissez le projet Pilotage.', '#f-project');
      store(LAST_PROJECT, $('#f-project').value);
      store(LAST_HOURTYPE, $('#f-hourtype').value);
    } else {
      pilotage = FORM.pilotageKept;   // Pilotage indisponible : on ne perd pas un choix déjà fait
    }
  }

  saveEntry(FORM.id, {
    clientId,
    date: new Date(`${date}T12:00:00`),
    description,
    minutes,
    billedMinutes: billedMinutes(minutes),
    rate: FORM.type === 'hourly' ? price : 0,
    flatPrice: FORM.type === 'flat' ? price : null,
    pilotage,
    pilotageExclude,
  });
  store(LAST_CLIENT, clientId);
  if (FORM.fromQuick) { $('#q-desc').value = ''; $('#q-duration').value = ''; refreshQuick(); }
  const d = new Date(`${date}T12:00:00`);
  if (d.getFullYear() !== STATE.year || d.getMonth() !== STATE.month) {
    STATE.year = d.getFullYear(); STATE.month = d.getMonth();
    render();
  }
  hideError();
  toast(FORM.id ? 'Prestation mise à jour' : 'Prestation enregistrée');
  if (keepOpen) {
    // Même client, même date : on enchaîne la suivante.
    FORM.id = null;
    $('#f-desc').value = '';
    $('#f-duration').value = '';
    $('#f-error').classList.add('hidden');
    refreshDescSuggestions();
    refreshForm();
    $('#f-desc').focus();
    return;
  }
  closeModals();
}

// =============================================================
// Saisie rapide (ordinateur) : une ligne, Entrée pour enregistrer
// =============================================================
const QUICK = { date: null, clientsKey: '' };
const dayOffset = (n) => inputDate(new Date(Date.now() + n * 864e5));

function populateQuick(force = false) {
  if (!QUICK.date) QUICK.date = dayOffset(0);
  const list = STATE.clients.filter((c) => !c.archived);
  const key = list.map((c) => c.id + c.name).join('|');
  const sel = $('#q-client');
  if (force || key !== QUICK.clientsKey) {
    const prev = sel.value;
    QUICK.clientsKey = key;
    sel.innerHTML = list.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('') + '<option value="__new__">Nouveau client…</option>';
    const last = store(LAST_CLIENT);
    const want = [prev, last, nessyClient()?.id].find((id) => id && list.some((c) => c.id === id));
    if (want) sel.value = want;
    refreshDescList('#q-desc-list', sel.value);
  }
  const today = dayOffset(0), yesterday = dayOffset(-1);
  $$('#quick-form [data-offset]').forEach((b) => b.setAttribute('aria-pressed', String(QUICK.date === (b.dataset.offset === '0' ? today : yesterday))));
  $('#q-date').value = QUICK.date;
  $('#q-date').dataset.active = String(QUICK.date !== today && QUICK.date !== yesterday);
  const showPil = isNessy(getClient(sel.value)) && pilotageReady();
  $('#q-pilotage').classList.toggle('hidden', !showPil);
  if (showPil) {
    const key2 = (STATE.pilotage.projects || []).map((x) => x.id).join(',');
    if (force || QUICK.projectsKey !== key2) {
      QUICK.projectsKey = key2;
      const cur = $('#q-project').value || store(LAST_PROJECT) || '';
      $('#q-project').innerHTML = projectOptions(cur);
      $('#q-project').value = cur;
      if ($('#q-project').value !== cur) $('#q-project').value = '';
      if (!QUICK.hourTouched) $('#q-hourtype').value = defaultHourType($('#q-project').value);
    }
    limitHourType($('#q-hourtype'), $('#q-project').value);
    const pil = pilotageFrom($('#q-project').value, $('#q-hourtype').value);
    $('#q-account').textContent = pil ? `→ ${accountLabel(pil.account)}` : '';
  }
  refreshQuick();
}

function refreshQuick() {
  const minutes = parseDuration($('#q-duration').value);
  const raw = $('#q-duration').value.trim();
  const hint = $('#q-hint');
  if (!raw) { hint.textContent = ''; return; }
  if (!minutes) { hint.textContent = 'Durée illisible (ex. 1h30)'; return; }
  const b = billedMinutes(minutes);
  const rate = clientRate($('#q-client').value);
  hint.textContent = `${DUR(b)}${b > minutes ? ' (arrondi)' : ''} × ${FR(rate, 0)} € = ${EUR((b / 60) * rate)}`;
}

function quickError(msg, focus) {
  $('#q-error').textContent = msg;
  $('#q-error').classList.remove('hidden');
  if (focus) $(focus).focus();
}

function submitQuick(e) {
  e.preventDefault();
  $('#q-error').classList.add('hidden');
  const clientId = $('#q-client').value;
  const description = $('#q-desc').value.trim();
  const minutes = parseDuration($('#q-duration').value);
  if (!getClient(clientId)) return quickError('Choisissez un client.', '#q-client');
  if (!description) return quickError('Ajoutez une description.', '#q-desc');
  if (!minutes) return quickError('Indiquez une durée, par exemple 1h30.', '#q-duration');
  let pilotage = null;
  if (isNessy(getClient(clientId)) && pilotageReady()) {
    pilotage = pilotageFrom($('#q-project').value, $('#q-hourtype').value);
    if (!pilotage) return quickError('Choisissez le projet Pilotage.', '#q-project');
    store(LAST_PROJECT, $('#q-project').value);
    store(LAST_HOURTYPE, $('#q-hourtype').value);
  }
  const date = new Date(`${QUICK.date}T12:00:00`);
  saveEntry(null, {
    clientId, date, description, minutes,
    billedMinutes: billedMinutes(minutes),
    rate: clientRate(clientId),
    flatPrice: null,
    pilotage,
  });
  store(LAST_CLIENT, clientId);
  if (date.getFullYear() !== STATE.year || date.getMonth() !== STATE.month) {
    STATE.year = date.getFullYear(); STATE.month = date.getMonth();
    render();
  }
  $('#q-desc').value = '';
  $('#q-duration').value = '';
  refreshDescList('#q-desc-list', clientId);
  refreshQuick();
  hideError();
  $('#q-desc').focus();
  toast('Prestation ajoutée');
}

function bindQuick() {
  $('#quick-form').addEventListener('submit', submitQuick);
  $('#q-project').addEventListener('change', () => {
    if (!QUICK.hourTouched) $('#q-hourtype').value = defaultHourType($('#q-project').value);
    populateQuick();
  });
  $('#q-hourtype').addEventListener('change', () => { QUICK.hourTouched = true; populateQuick(); });
  $('#q-duration').addEventListener('input', refreshQuick);
  $('#q-client').addEventListener('change', () => {
    if ($('#q-client').value === '__new__') { openClient(null, { target: 'quick' }); return; }
    store(LAST_CLIENT, $('#q-client').value);
    populateQuick(true);
    refreshDescList('#q-desc-list', $('#q-client').value);
    refreshQuick();
  });
  $$('#quick-form [data-offset]').forEach((b) => b.addEventListener('click', () => { QUICK.date = dayOffset(+b.dataset.offset); populateQuick(); }));
  $('#q-date').addEventListener('change', (e) => { if (e.target.value) { QUICK.date = e.target.value; populateQuick(); } });
  $('#q-more').addEventListener('click', () => {
    openEntry({
      clientId: $('#q-client').value,
      description: $('#q-desc').value.trim(),
      minutes: parseDuration($('#q-duration').value),
      date: new Date(`${QUICK.date}T12:00:00`),
    }, { duplicate: true, keepDate: true, fromQuick: true });
  });
}

// =============================================================
// Préparer la facture (lignes pour Dexxter) et relevé de prestations
// =============================================================
const ymKey = () => `${STATE.year}-${String(STATE.month + 1).padStart(2, '0')}`;
// Nessy se facture par compte (société) : un statut « facturé » par compte.
const invoiceKey = (clientId, account = '') => `${clientId}_${ymKey()}${account ? '_' + account : ''}`;
const monthLabel = () => `${MONTHS[STATE.month].toLowerCase()} ${STATE.year}`;
const INV = { clientId: null, mode: 'group', account: '' };

/** Répartition Nessy du mois affiché. */
const currentNessySplit = () => nessySplit(monthEntries().filter((e) => isNessy(getClient(e.clientId))), entryAccount);
const splitIsUsed = (split) => split.accounts.some((a) => a.account);

// Une facture est « dépassée » si le montant OU les heures ont changé depuis :
// sous le minimum Nessy, une heure de plus ne change pas le montant mais
// change bien la ligne de facture.
function invoiceStatus(clientId, amount, minutes, account = '') {
  const rec = STATE.invoices.get(invoiceKey(clientId, account));
  if (!rec) return null;
  const changed = Math.abs((rec.amount || 0) - amount) > 0.004 || (rec.minutes != null && rec.minutes !== minutes);
  return { ...rec, changed };
}
const billedOf = (inv) => inv.entries.reduce((s, e) => s + (isFlat(e) ? 0 : e.billedMinutes || 0), 0);

async function copyText(text, el) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Contexte où l'API presse-papier est refusée : méthode historique.
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch { /* rien */ }
    ta.remove();
  }
  if (el) { el.classList.add('copied'); setTimeout(() => el.classList.remove('copied'), 900); }
  toast(`Copié : ${text.length > 40 ? text.slice(0, 40) + '…' : text}`);
}

const qtyText = (l) => (l.unit === 'h' ? FR(l.qty) : '1');
const plain = (n) => FR(n);   // « 1 234,50 » — Dexxter est en français

function openInvoice(clientId) {
  INV.clientId = clientId;
  const c = getClient(clientId);
  INV.mode = isNessy(c) ? 'group' : (store('kopek_invoice_mode') || 'group');
  $('#invoice-title').textContent = `Facture ${c ? c.name : ''} · ${MONTHS[STATE.month]} ${STATE.year}`;
  INV.account = '';
  if (isNessy(c)) {
    const split = currentNessySplit();
    if (splitIsUsed(split)) INV.account = split.accounts[0].account;
  }
  $('#invoice-ref').value = STATE.invoices.get(invoiceKey(clientId, INV.account))?.reference || '';
  renderInvoice();
  openModal('#invoice-modal');
}

function currentInvoice() {
  const c = getClient(INV.clientId);
  if (!c) return null;
  if (isNessy(c)) {
    const split = currentNessySplit();
    if (splitIsUsed(split)) return nessyAccountLines(split, INV.account, monthLabel());
  }
  return invoiceLines(c, monthEntries(), monthLabel(), { detail: INV.mode === 'detail' });
}

function renderInvoice() {
  const c = getClient(INV.clientId);
  const inv = currentInvoice();
  if (!c || !inv) return;
  $$('#invoice-mode [data-mode]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.mode === INV.mode)));
  $('#invoice-mode').classList.toggle('hidden', isNessy(c));
  const accBox = $('#invoice-accounts');
  const split = isNessy(c) ? currentNessySplit() : null;
  if (split && splitIsUsed(split)) {
    accBox.classList.remove('hidden');
    accBox.style.gridTemplateColumns = `repeat(${split.accounts.length}, minmax(0, 1fr))`;
    accBox.innerHTML = split.accounts.map((a) => `<button type="button" role="radio" data-account="${esc(a.account)}" aria-checked="${a.account === INV.account}">${esc(accountLabel(a.account))} · ${EUR(a.total, 0)}</button>`).join('');
    $$('[data-account]', accBox).forEach((b) => b.addEventListener('click', () => {
      INV.account = b.dataset.account;
      $('#invoice-ref').value = STATE.invoices.get(invoiceKey(INV.clientId, INV.account))?.reference || '';
      renderInvoice();
    }));
  } else {
    accBox.classList.add('hidden');
  }

  $('#invoice-lines').innerHTML = inv.lines.length ? inv.lines.map((l, i) => `
    <div class="px-4 py-3">
      <button type="button" class="copy font-medium block w-full" data-copy="${i}:label">${esc(l.label)}</button>
      <div class="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-zinc-600 tabular-nums">
        <span>Qté <button type="button" class="copy text-zinc-900" data-copy="${i}:qty">${qtyText(l)}</button> ${l.unit === 'h' ? 'h' : ''}</span>
        <span>Prix unitaire <button type="button" class="copy text-zinc-900" data-copy="${i}:price">${plain(l.price)}</button> €</span>
        <span class="ml-auto font-semibold text-zinc-900">${EUR(l.amount)}</span>
      </div>
      ${l.topUp ? '<p class="text-xs text-zinc-500 mt-1">Écart entre les heures prestées et le minimum garanti de 3 500 € HTVA prévu au contrat.</p>' : ''}
    </div>`).join('') : '<div class="empty">Aucune prestation ce mois.</div>';
  $('#invoice-total').textContent = EUR(inv.total);

  $$('#invoice-lines [data-copy]').forEach((b) => b.addEventListener('click', () => {
    const [i, f] = b.dataset.copy.split(':');
    const l = inv.lines[+i];
    copyText(f === 'label' ? l.label : f === 'qty' ? qtyText(l) : plain(l.price), b);
  }));

  const st = invoiceStatus(c.id, inv.total, billedOf(inv), INV.account);
  const now = new Date();
  const running = STATE.year === now.getFullYear() && STATE.month === now.getMonth();
  let html = '';
  if (st) {
    const when = toDate(st.invoicedAt)?.toLocaleDateString('fr-BE', { day: 'numeric', month: 'long' }) || '';
    html = st.changed
      ? `<div class="notice bg-amber-50 text-amber-900 border border-amber-200">Marqué facturé le ${esc(when)} pour ${EUR(st.amount)}${st.minutes != null ? ` (${HOURS(st.minutes)})` : ''}, mais les prestations ont changé depuis : maintenant ${EUR(inv.total)} (${HOURS(billedOf(inv))}).</div>`
      : `<div class="notice bg-emerald-50 text-emerald-900 border border-emerald-200">Facturé le ${esc(when)}${st.reference ? ` · facture ${esc(st.reference)}` : ''}.</div>`;
  } else if (running) {
    html = '<div class="notice bg-zinc-50 text-zinc-700 border border-zinc-200">Le mois n\'est pas terminé : les montants peuvent encore évoluer.</div>';
  }
  $('#invoice-status').innerHTML = html;
  $('#invoice-mark').textContent = st ? (st.changed ? 'Mettre à jour « facturé »' : 'Enregistrer') : 'Marquer comme facturé';
  $('#invoice-unmark').classList.toggle('hidden', !st);
}

function markInvoiced() {
  const inv = currentInvoice();
  if (!inv) return;
  const id = invoiceKey(INV.clientId, INV.account);
  const prev = STATE.invoices.get(id);
  const data = {
    userId: STATE.user.uid, clientId: INV.clientId, month: ymKey(), account: INV.account, amount: inv.total, minutes: billedOf(inv),
    reference: $('#invoice-ref').value.trim(), invoicedAt: prev?.invoicedAt || new Date(),
  };
  background(setDoc(doc(db, COL_INVOICES, id), { ...data, invoicedAt: prev?.invoicedAt || Timestamp.fromDate(new Date()) }), 'Enregistrement du statut « facturé » impossible');
  STATE.invoices.set(id, { id, ...data });
  render();
  closeModals();
  toast(INV.account ? `${accountLabel(INV.account)} marqué comme facturé` : 'Marqué comme facturé');
}
function unmarkInvoiced() {
  const id = invoiceKey(INV.clientId, INV.account);
  background(deleteDoc(doc(db, COL_INVOICES, id)), 'Annulation du statut impossible');
  STATE.invoices.delete(id);
  render();
  renderInvoice();
  toast('Statut « facturé » retiré');
}

function copyAllLines() {
  const inv = currentInvoice();
  if (!inv) return;
  const text = inv.lines.map((l) => [l.label, qtyText(l), plain(l.price), plain(l.amount)].join('\t')).join('\n')
    + `\nTotal HTVA\t\t\t${plain(inv.total)}`;
  copyText(text, null);
}

/** Relevé de prestations : page dédiée, imprimée ou enregistrée en PDF par le navigateur. */
function printStatement() {
  const c = getClient(INV.clientId);
  const inv = currentInvoice();
  if (!c || !inv) return;
  const me = STATE.settings || {};
  const lines = (s) => esc(s || '').replace(/\n/g, '<br>');
  const hourly = inv.entries.filter((e) => !isFlat(e));
  const billed = hourly.reduce((s, e) => s + (e.billedMinutes || 0), 0);
  const real = hourly.reduce((s, e) => s + (e.minutes || 0), 0);
  const topUp = inv.lines.find((l) => l.topUp);
  const fmt = (v) => toDate(v)?.toLocaleDateString('fr-BE', { day: '2-digit', month: '2-digit', year: 'numeric' }) || '';
  $('#print-sheet').innerHTML = `
    <div style="display:flex;justify-content:space-between;gap:24px;margin-bottom:28px">
      <div>
        <div style="font-size:13pt;font-weight:600">${esc(me.company || me.name || '')}</div>
        ${me.company && me.name ? `<div>${esc(me.name)}</div>` : ''}
        ${me.address ? `<div>${lines(me.address)}</div>` : ''}
        ${me.vat ? `<div>${esc(me.vat)}</div>` : ''}
        ${me.email ? `<div>${esc(me.email)}</div>` : ''}
        ${me.iban ? `<div>IBAN ${esc(me.iban)}</div>` : ''}
      </div>
      <div style="text-align:right">
        <div style="font-size:9pt;color:#71717a">Client</div>
        <div style="font-weight:600">${esc(c.name)}</div>
        ${c.address ? `<div>${lines(c.address)}</div>` : ''}
        ${c.vat ? `<div>${esc(c.vat)}</div>` : ''}
      </div>
    </div>
    <h1 style="font-size:17pt;font-weight:600;margin:0">Relevé de prestations</h1>
    <div style="color:#52525b;margin:2px 0 18px">${MONTHS[STATE.month]} ${STATE.year}${INV.account ? ` · compte de facturation ${esc(accountLabel(INV.account))}` : ''}${$('#invoice-ref').value.trim() ? ` · se rapporte à la facture ${esc($('#invoice-ref').value.trim())}` : ''}</div>
    <table>
      <thead><tr><th>Date</th><th>Description</th><th class="num">Temps réel</th><th class="num">Facturé</th><th class="num">Tarif</th><th class="num">Montant HTVA</th></tr></thead>
      <tbody>
        ${inv.entries.map((e) => `<tr>
          <td class="num" style="text-align:left">${fmt(e.date)}</td>
          <td>${esc(e.description)}</td>
          <td class="num">${e.minutes ? DUR(e.minutes) : ''}</td>
          <td class="num">${isFlat(e) ? 'forfait' : DUR(e.billedMinutes)}</td>
          <td class="num">${isFlat(e) ? '' : EUR(e.rate) + '/h'}</td>
          <td class="num">${EUR(entryAmount(e))}</td>
        </tr>`).join('')}
      </tbody>
    </table>
    <table style="width:auto;margin:16px 0 0 auto;min-width:300px">
      <tr><td>Heures facturées</td><td class="num">${FR(billed / 60)} h${real && real !== billed ? ` <span style="color:#71717a">(réel ${DUR(real)})</span>` : ''}</td></tr>
      ${topUp ? `<tr><td>Prestations</td><td class="num">${EUR(inv.total - topUp.amount)}</td></tr>
      <tr><td>Complément au minimum garanti</td><td class="num">${EUR(topUp.amount)}</td></tr>` : ''}
      <tr><td style="font-weight:600;border-top:1px solid #d4d4d8">Total HTVA</td><td class="num" style="font-weight:600;border-top:1px solid #d4d4d8">${EUR(inv.total)}</td></tr>
    </table>
    <p style="margin-top:28px;font-size:8.5pt;color:#71717a">Document informatif, ne constitue pas une facture. Le temps facturé est arrondi au quart d'heure supérieur par prestation.
    ${isNessy(c) ? 'Contrat : socle 2 000 € pour 25 h, régie à 80 €/h, minimum garanti de 3 500 € HTVA par mois.' : ''} Établi le ${new Date().toLocaleDateString('fr-BE')}.</p>`;
  const prevTitle = document.title;
  // Le titre devient le nom proposé pour le fichier PDF.
  document.title = `Releve_${slug(c.name)}${INV.account ? '_' + slug(INV.account) : ''}_${ymKey()}`;
  const restore = () => { document.title = prevTitle; window.removeEventListener('afterprint', restore); };
  window.addEventListener('afterprint', restore);
  setTimeout(() => window.print(), 50);
}

// Mes coordonnées
let settingsThenPrint = false;
function openSettings({ thenPrint = false } = {}) {
  settingsThenPrint = thenPrint;
  const s = STATE.settings || {};
  $('#s-name').value = s.name || '';
  $('#s-company').value = s.company || '';
  $('#s-vat').value = s.vat || '';
  $('#s-address').value = s.address || '';
  $('#s-email').value = s.email || '';
  $('#s-iban').value = s.iban || '';
  $('#s-error').classList.add('hidden');
  openModal('#settings-modal', '#s-name', { stack: thenPrint });
}
function submitSettings(e) {
  e.preventDefault();
  const err = $('#s-error');
  const fail = (m, f) => { err.textContent = m; err.classList.remove('hidden'); $(f).focus(); };
  // Une faute de frappe dans un IBAN ou un numéro d'entreprise ne se voit pas : on vérifie la clé de contrôle.
  const vatRaw = $('#s-vat').value.trim();
  const vat = vatRaw ? (/^BE/i.test(vatRaw) || /^\d/.test(vatRaw) ? normalizeBce(vatRaw) : vatRaw) : '';
  if (vat === null) return fail('Numéro d\'entreprise invalide (la clé de contrôle ne correspond pas). Format : BE0123.456.789.', '#s-vat');
  const ibanRaw = $('#s-iban').value.trim();
  const iban = ibanRaw ? normalizeIban(ibanRaw) : '';
  if (iban === null) return fail('IBAN invalide (la clé de contrôle ne correspond pas).', '#s-iban');
  const data = {
    userId: STATE.user.uid,
    name: $('#s-name').value.trim(), company: $('#s-company').value.trim(), vat,
    address: $('#s-address').value.trim(), email: $('#s-email').value.trim(), iban,
  };
  background(setDoc(doc(db, COL_SETTINGS, STATE.user.uid), data), 'Enregistrement des coordonnées impossible');
  STATE.settings = data;
  toast('Coordonnées enregistrées');
  if (settingsThenPrint) { $('#settings-modal').classList.add('hidden'); printStatement(); return; }
  closeModals();
}

function bindInvoice() {
  $$('#invoice-mode [data-mode]').forEach((b) => b.addEventListener('click', () => {
    INV.mode = b.dataset.mode; store('kopek_invoice_mode', INV.mode); renderInvoice();
  }));
  $('#invoice-total').addEventListener('click', (e) => { const inv = currentInvoice(); if (inv) copyText(plain(inv.total), e.currentTarget); });
  $('#invoice-copy-all').addEventListener('click', copyAllLines);
  $('#invoice-pdf').addEventListener('click', () => {
    const s = STATE.settings || {};
    if (!s.name && !s.company) { toast('Ajoutez d\'abord vos coordonnées'); openSettings({ thenPrint: true }); return; }
    printStatement();
  });
  $('#invoice-mark').addEventListener('click', markInvoiced);
  $('#invoice-unmark').addEventListener('click', unmarkInvoiced);
  $('#btn-settings').addEventListener('click', openSettings);
  $('#settings-form').addEventListener('submit', submitSettings);
}

// =============================================================
// Fenêtre « client »
// =============================================================
let editingClient = null;
let clientTarget = null;   // 'entry' | 'quick' | null

function openClient(client = null, { target = null } = {}) {
  editingClient = client;
  clientTarget = target;
  $('#client-title').textContent = client ? 'Modifier le client' : 'Nouveau client';
  $('#c-name').value = client?.name || '';
  $('#c-rate').value = amountInput(client?.rate ?? NESSY.regieRate);
  $('#c-rate').disabled = isNessy(client);
  $('#c-rate-hint').classList.toggle('hidden', !isNessy(client));
  $('#c-vat').value = client?.vat || '';
  $('#c-address').value = client?.address || '';
  $('#c-error').classList.add('hidden');
  openModal('#client-modal', '#c-name', { stack: target === 'entry' });
}

function submitClient(e) {
  e.preventDefault();
  const name = $('#c-name').value.trim();
  const rate = parseAmount($('#c-rate').value);
  const err = $('#c-error');
  const fail = (m) => { err.textContent = m; err.classList.remove('hidden'); };
  if (!name) return fail('Indiquez le nom du client.');
  if (!(rate >= 0)) return fail('Indiquez un taux horaire valide.');
  const dupe = STATE.clients.find((c) => c.name.trim().toLowerCase() === name.toLowerCase() && c.id !== editingClient?.id);
  if (dupe) return fail(`Le client « ${dupe.name} » existe déjà.`);
  const extra = { vat: $('#c-vat').value.trim(), address: $('#c-address').value.trim() };
  const data = isNessy(editingClient) ? { name, ...extra } : { name, rate, ...extra };
  const id = saveClient(editingClient?.id || null, data);
  $('#client-modal').classList.add('hidden');
  toast(editingClient ? 'Client mis à jour' : 'Client créé');
  if (clientTarget === 'quick') {
    store(LAST_CLIENT, id);
    populateQuick(true);
    $('#q-client').value = id;
    refreshQuick();
    $('#q-desc').focus();
  }
  if (clientTarget === 'entry') {
    populateClientSelect(id);
    if (!FORM.priceTouched && FORM.type === 'hourly') $('#f-price').value = amountInput(clientRate(id));
    refreshDescSuggestions();
    refreshForm();
    $('#f-desc').focus();
  }
}

// =============================================================
// Fenêtres : ouverture, fermeture, clavier
// =============================================================
function openModal(sel, focusSel, { stack = false } = {}) {
  if (!stack) closeModals();
  $(sel).classList.remove('hidden');
  document.body.style.overflow = 'hidden';
  // Le curseur n'est placé que si l'utilisateur n'a pas déjà cliqué ailleurs dans la fenêtre.
  if (focusSel && matchMedia('(pointer: fine)').matches) {
    setTimeout(() => { if (!$(sel).contains(document.activeElement)) $(focusSel)?.focus(); }, 30);
  }
}
function closeModals() {
  $$('.modal').forEach((m) => m.classList.add('hidden'));
  document.body.style.overflow = '';
}
function closeTopModal() {
  if (!$('#settings-modal').classList.contains('hidden') && settingsThenPrint) {
    $('#settings-modal').classList.add('hidden');
    settingsThenPrint = false;
    return;
  }
  if (!$('#client-modal').classList.contains('hidden') && clientTarget === 'quick') {
    closeModals();
    populateQuick(true);
    return;
  }
  if (!$('#client-modal').classList.contains('hidden') && clientTarget === 'entry') {
    $('#client-modal').classList.add('hidden');
    if ($('#f-client').value === '__new__') populateClientSelect(nessyClient()?.id);
    return;
  }
  closeModals();
}
const anyModalOpen = () => $$('.modal').some((m) => !m.classList.contains('hidden'));

// =============================================================
// Export CSV (séparateur « ; » et virgule décimale : Excel en fr-BE)
// =============================================================
/** Cellule CSV : guillemets si besoin, et neutralisation des formules (=, +, -, @)
 * qu'Excel exécuterait sinon à l'ouverture du fichier. */
function csvCell(v) {
  let s = String(v ?? '');
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[;"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const slug = (s) => fold(s).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

function exportCsv() {
  const client = STATE.filter ? getClient(STATE.filter) : null;
  const entries = monthEntries().filter((e) => !client || e.clientId === client.id);
  const summary = monthSummary(STATE.clients, entries);
  const num = (n, d = 2) => Number(n || 0).toFixed(d).replace('.', ',');
  const day = (v) => { const d = toDate(v); return d ? d.toLocaleDateString('fr-BE', { day: '2-digit', month: '2-digit', year: 'numeric' }) : ''; };
  const rows = [['Date', 'Client', 'Description', 'Minutes réelles', 'Minutes facturées', 'Heures facturées', 'Type', 'Taux (€/h)', 'Montant HTVA (€)', 'Projet Pilotage', 'Type d\'heure', 'Compte de facturation', 'Pilotage', 'ID']];
  const syncLabel = (e) => (!isNessy(getClient(e.clientId)) ? '' : e.pilotageExclude ? 'hors Pilotage' : !e.sync ? 'en attente' : e.sync.state === 'ok' ? 'envoyée' : e.sync.state === 'skipped' ? 'non envoyée' : 'erreur');
  for (const e of entries) {
    const c = getClient(e.clientId);
    rows.push([day(e.date), c?.name || 'Client supprimé', e.description || '', e.minutes || 0, isFlat(e) ? 0 : e.billedMinutes || 0,
      num(isFlat(e) ? 0 : (e.billedMinutes || 0) / 60), isFlat(e) ? 'Forfait' : 'Horaire', isFlat(e) ? '' : num(e.rate), num(entryAmount(e)),
      entryProjectLabel(e), e.pilotage?.hourType ? HOUR_LABELS[e.pilotage.hourType] : '', e.pilotage ? accountLabel(entryAccount(e)) : '', syncLabel(e), e.id]);
  }
  rows.push([]);
  rows.push(['Synthèse', `${MONTHS[STATE.month]} ${STATE.year}`]);
  rows.push(['Client', 'Heures facturées', 'Montant à facturer HTVA (€)', 'Heures réelles (info)']);
  for (const r of summary.rows) {
    rows.push([r.client.name, num(r.billedMinutes / 60), num(r.amount), num(r.realHourly / 60)]);
    if (r.nessy && r.nessy.topUp > 0) rows.push(['  dont complément au minimum garanti', '', num(r.nessy.topUp)]);
    if (r.nessy) {
      const split = currentNessySplit();
      if (splitIsUsed(split)) for (const a of split.accounts) rows.push([`  ${accountLabel(a.account)}`, num(a.minutes / 60), num(a.total), num(a.realMinutes / 60)]);
    }
  }
  if (!client) rows.push(['Total', num(summary.billedMinutes / 60), num(summary.total), num(summary.realHourly / 60)]);

  const csv = rows.map((r) => r.map(csvCell).join(';')).join('\r\n');
  const url = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `kopek_${STATE.year}-${String(STATE.month + 1).padStart(2, '0')}${client ? '_' + slug(client.name) : ''}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  toast(client ? `Export de ${client.name} téléchargé` : 'Export du mois téléchargé');
}

/** Lecture d'un CSV « ; » (guillemets doublés, retours à la ligne entre guillemets). */
function parseCsv(text) {
  const rows = []; let row = []; let cell = ''; let q = false;
  const t = text.replace(/^﻿/, '');
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) {
      if (ch === '"' && t[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ';') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && t[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

/** Réimport d'un export Kopek dont seules les descriptions ont été retouchées.
 * Seule la colonne Description est appliquée, aux prestations reconnues par leur ID. */
async function importDescriptions(file) {
  const rows = parseCsv(await file.text());
  const head = rows.findIndex((r) => r.includes('ID') && r.includes('Description'));
  if (head < 0) { toast('Fichier non reconnu : il faut un export Kopek récent (colonnes Description et ID)'); return; }
  const iId = rows[head].indexOf('ID'); const iDesc = rows[head].indexOf('Description');
  const changes = [];
  for (const r of rows.slice(head + 1)) {
    const id = (r[iId] || '').trim(); if (!id) continue;
    const e = STATE.entries.find((x) => x.id === id); if (!e) continue;
    const desc = (r[iDesc] || '').replace(/^'(?=[=+\-@])/, '').replace(/\s+/g, ' ').trim();
    if (desc && desc !== (e.description || '')) changes.push({ e, desc });
  }
  if (!changes.length) { toast('Aucune description à modifier'); return; }
  const preview = changes.slice(0, 5).map((c) => `• ${c.e.description || '(vide)'}\n  → ${c.desc}`).join('\n');
  if (!confirm(`${changes.length} description(s) vont être remplacées :\n\n${preview}${changes.length > 5 ? '\n…' : ''}\n\nContinuer ?`)) return;
  for (const { e, desc } of changes) {
    upsertLocal(STATE.entries, { id: e.id, description: desc });
    background(updateDoc(doc(db, COL_ENTRIES, e.id), { description: desc }), 'Mise à jour de la description impossible');
  }
  render();
  toast(`${changes.length} description(s) mise(s) à jour`);
}

function renderExportLabel() {
  const c = STATE.filter ? getClient(STATE.filter) : null;
  $('#btn-export-label').textContent = c ? `Exporter ${c.name} (CSV)` : 'Exporter le mois (CSV)';
}

// =============================================================
// Branchements
// =============================================================
function shiftMonth(delta) {
  const d = new Date(STATE.year, STATE.month + delta, 1);
  STATE.year = d.getFullYear(); STATE.month = d.getMonth();
  STATE.filter = '';
  render();
}

function bindUi() {
  paintIcons();
  MONEY.bind();
  $$('[data-view]').forEach((b) => b.addEventListener('click', () => { STATE.view = b.dataset.view; render(); window.scrollTo(0, 0); }));
  $('#prev-month').addEventListener('click', () => shiftMonth(-1));
  $('#next-month').addEventListener('click', () => shiftMonth(1));
  $('#this-month').addEventListener('click', () => { const n = new Date(); STATE.year = n.getFullYear(); STATE.month = n.getMonth(); STATE.filter = ''; render(); });
  $('#entries-filter').addEventListener('change', (e) => { STATE.filter = e.target.value; render(); });
  $('#entries-search').addEventListener('input', (e) => { STATE.search = e.target.value; render(); });
  $('#btn-export').addEventListener('click', exportCsv);
  $('#btn-import').addEventListener('click', () => $('#import-file').click());
  $('#import-file').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) importDescriptions(f); });
  $('#btn-new-entry').addEventListener('click', () => openEntry());
  $('#fab-new-entry').addEventListener('click', () => openEntry());
  $('#btn-new-client').addEventListener('click', () => openClient());
  $('#error-close').addEventListener('click', hideError);

  $('#entry-form').addEventListener('submit', submitEntry);
  $('#client-form').addEventListener('submit', submitClient);
  $('#f-client').addEventListener('change', () => {
    if ($('#f-client').value === '__new__') { openClient(null, { target: 'entry' }); return; }
    if (FORM.type === 'hourly' && !FORM.priceTouched) $('#f-price').value = amountInput(clientRate($('#f-client').value));
    refreshDescSuggestions();
    refreshForm();
  });
  $('#f-duration').addEventListener('input', refreshForm);
  $('#f-project').addEventListener('change', () => {
    $('#f-hourtype').value = defaultHourType($('#f-project').value);
    refreshForm();
  });
  $('#f-hourtype').addEventListener('change', refreshForm);
  $('#f-exclude').addEventListener('change', refreshForm);
  $('#btn-pilotage-sync').addEventListener('click', syncNow);
  $('#btn-send-all').addEventListener('click', () => sendMany(sendableThisMonth));
  $('#nessy-sync').addEventListener('click', syncNow);
  $('#btn-token').addEventListener('click', () => askToken(null));
  $('#token-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const token = $('#t-token').value.trim();
    if (!/^(github_pat_|ghp_)\w+$/.test(token)) {
      $('#t-error').textContent = 'Collez le jeton complet : il commence par « github_pat_ ».';
      $('#t-error').classList.remove('hidden');
      return;
    }
    store(GH_TOKEN_KEY, token);
    saveToken(token);
    $('#t-token').value = '';
    const then = SYNC.afterToken;
    SYNC.afterToken = null;
    closeModals();
    if (then) then(); else toast('Jeton enregistré pour tous vos appareils');
  });
  $('#pilotage-uid-copy').addEventListener('click', (e) => copyText(STATE.user?.uid || '', e.currentTarget));
  $('#f-price').addEventListener('input', () => { FORM.priceTouched = true; refreshForm(); });
  $$('#f-duration-chips .chip').forEach((b) => b.addEventListener('click', () => {
    $('#f-duration').value = DUR(+b.dataset.min).replace(/\s/g, '').replace('min', 'm');
    refreshForm();
  }));
  $$('.segmented [data-type]').forEach((b) => b.addEventListener('click', () => {
    if (FORM.type === b.dataset.type) return;
    FORM.type = b.dataset.type;
    FORM.priceTouched = false;
    $('#f-price').value = FORM.type === 'hourly' ? amountInput(clientRate($('#f-client').value)) : '';
    refreshForm();
    if (FORM.type === 'flat') $('#f-price').focus();
  }));
  $('#f-delete').addEventListener('click', () => {
    const e = STATE.entries.find((x) => x.id === FORM.id);
    if (!e) return;
    closeModals();
    deleteWithUndo(e);
  });
  $('#f-duplicate').addEventListener('click', () => {
    const e = STATE.entries.find((x) => x.id === FORM.id);
    if (e) openEntry(e, { duplicate: true });
  });
  $('#f-submit-next').addEventListener('click', () => submitEntry(null, { keepOpen: true }));
  $$('[data-foffset]').forEach((b) => b.addEventListener('click', () => {
    $('#f-date').value = inputDate(new Date(Date.now() + Number(b.dataset.foffset) * 864e5));
  }));
  bindQuick();
  bindInvoice();

  $$('[data-close]').forEach((b) => b.addEventListener('click', closeTopModal));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && anyModalOpen()) { closeTopModal(); return; }
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
    if (!typing && !anyModalOpen() && !e.metaKey && !e.ctrlKey && !e.altKey && STATE.user && STATE.view === 'dashboard') {
      if (e.key === 'n' || e.key === 'N') {
        e.preventDefault();
        // Sur ordinateur, la ligne de saisie rapide suffit : on y place le curseur.
        if ($('#quick-form').offsetParent) $('#q-desc').focus(); else openEntry();
      } else if (e.key === '/') {
        e.preventDefault();
        $('#entries-search').focus();
      }
    }
  });
}

paintIcons();
