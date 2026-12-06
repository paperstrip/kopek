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
} from './firebase-config.js?v=2026-12-06-04';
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
} from './billing.js?v=2026-12-06-04';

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

const STATE = {
  user: null,
  clients: [],
  entries: [],             // toutes les prestations, triées par date
  clientsLoaded: false,
  year: new Date().getFullYear(),
  month: new Date().getMonth(),
  view: 'dashboard',
  filter: '',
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
  'chevron-left': 'm15 18-6-6 6-6',
  'chevron-right': 'm9 18 6-6-6-6',
  pencil: 'M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z',
  copy: 'M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2ZM4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2',
  trash: 'M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2',
  download: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3',
  logout: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9',
  x: 'M18 6 6 18M6 6l12 12',
  alert: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20ZM12 8v4M12 16h.01',
  archive: 'M3 3h18a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1ZM4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8M10 12h4',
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
    STATE.entries = list;
    render();
  }, (err) => { reported = true; showError('Lecture des prestations impossible', err); }));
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
function restoreEntry(e) {
  const { id, ...data } = e;
  const payload = { ...data, userId: STATE.user.uid, date: Timestamp.fromDate(toDate(e.date) || new Date()) };
  background(setDoc(doc(db, COL_ENTRIES, id), payload), 'Restauration de la prestation impossible');
  upsertLocal(STATE.entries, e);
  STATE.entries.sort((a, b) => ms(a.date) - ms(b.date));
  render();
}
function removeEntry(id) {
  background(deleteDoc(doc(db, COL_ENTRIES, id)), 'Suppression de la prestation impossible');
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
    ['par client', renderByClient], ['saisie rapide', () => populateQuick()], ['prestations', renderEntries], ['export', renderExportLabel], ['clients', renderClients]]) {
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
}

function renderForecastKpi() {
  const v = $('#kpi-forecast'), sub = $('#kpi-forecast-sub'), label = $('#kpi-forecast-label');
  v.classList.toggle('text-zinc-500', FC.status !== 'ok');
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
  $('#nessy-bar').classList.toggle('bg-blue-600', !(inv.surplusH > 0));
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
  box.innerHTML = summary.rows.map((r) => `
    <button class="row w-full text-left hover:bg-zinc-50 transition ${STATE.filter === r.client.id ? 'bg-blue-50/60' : ''}" data-filter-client="${esc(r.client.id)}" title="Afficher uniquement ses prestations">
      <span class="dot" style="background:${clientColor(r.client)}"></span>
      <div class="flex-1 min-w-0">
        <div class="font-medium truncate">${esc(r.client.name)}</div>
        <div class="text-xs text-zinc-500">${[r.billedMinutes ? HOURS(r.billedMinutes) : '', REAL(r.realHourly, r.billedMinutes), `${r.count} prestation${r.count > 1 ? 's' : ''}`].filter(Boolean).join(' · ')}</div>
      </div>
      <div class="text-right flex-none">
        <div class="font-semibold tabular-nums">${EUR(r.amount)}</div>
        ${projectedFor(r.client.id)}
      </div>
    </button>`).join('') + `
    <div class="row bg-zinc-50 rounded-b-xl">
      <div class="flex-1 text-sm font-medium text-zinc-600">Total</div>
      <div class="text-right">
        <div class="font-semibold tabular-nums">${EUR(summary.total)}</div>
        ${FC.status === 'ok' ? `<div class="text-xs text-zinc-500 tabular-nums">prévu ${EUR(FC.total, 0)}</div>` : ''}
      </div>
    </div>`;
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

  const q = fold(STATE.search);
  const list = entries
    .filter((e) => !STATE.filter || e.clientId === STATE.filter)
    .filter((e) => !q || fold(e.description).includes(q) || fold(getClient(e.clientId)?.name).includes(q))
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
  let html = '';
  for (const [key, items] of days) {
    const min = items.reduce((s, e) => s + (isFlat(e) ? 0 : e.billedMinutes || 0), 0);
    const eur = items.reduce((s, e) => s + entryAmount(e), 0);
    html += `<div class="day-head"><span class="font-medium text-zinc-700">${esc(fmtDayHead(key))}</span>
      <span class="tabular-nums">${min ? DUR(min) + ' · ' : ''}${REAL(realOf(items), min) ? `<span class="text-zinc-400">${REAL(realOf(items), min)}</span> · ` : ''}${EUR(eur)}</span></div>`;
    html += items.map((e) => {
      const c = getClient(e.clientId);
      const flat = isFlat(e);
      const rounded = !flat && (e.billedMinutes || 0) > (e.minutes || 0);
      const meta = [esc(c ? c.name : 'Client supprimé'), flat ? 'Forfait' : `${FR(e.rate, 0)} €/h`].join(' · ');
      return `<div class="entry group" data-id="${esc(e.id)}" tabindex="0" role="button" aria-label="Modifier : ${esc(e.description)}">
        <span class="dot" style="background:${clientColor(c)}"></span>
        <div class="flex-1 min-w-0">
          <div class="truncate">${esc(e.description) || '<span class="text-zinc-400">Sans description</span>'}</div>
          <div class="text-xs text-zinc-500 truncate">${meta}</div>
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
  $$('.entry', box).forEach((row) => {
    const e = STATE.entries.find((x) => x.id === row.dataset.id);
    row.addEventListener('click', (ev) => { if (!ev.target.closest('button')) openEntry(e); });
    row.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && ev.target === row) openEntry(e); });
    $('[data-dup]', row).addEventListener('click', () => duplicateToday(e));
    $('[data-del]', row).addEventListener('click', () => deleteWithUndo(e));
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
  toast('Prestation supprimée', { label: 'Annuler', run: () => { restoreEntry(e); toast('Prestation restaurée'); } });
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
        <div class="flex items-center gap-2 flex-wrap"><span class="font-medium">${esc(c.name)}</span>${tags}</div>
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
  refreshDescSuggestions();
  refreshForm();
  openModal('#entry-modal', entry?.description ? '#f-duration' : '#f-desc');
}

function clientRate(id) {
  const c = getClient(id);
  return c && c.rate != null ? c.rate : NESSY.regieRate;
}

function refreshForm() {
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

  saveEntry(FORM.id, {
    clientId,
    date: new Date(`${date}T12:00:00`),
    description,
    minutes,
    billedMinutes: billedMinutes(minutes),
    rate: FORM.type === 'hourly' ? price : 0,
    flatPrice: FORM.type === 'flat' ? price : null,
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
  const date = new Date(`${QUICK.date}T12:00:00`);
  saveEntry(null, {
    clientId, date, description, minutes,
    billedMinutes: billedMinutes(minutes),
    rate: clientRate(clientId),
    flatPrice: null,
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
  $('#q-duration').addEventListener('input', refreshQuick);
  $('#q-client').addEventListener('change', () => {
    if ($('#q-client').value === '__new__') { openClient(null, { target: 'quick' }); return; }
    store(LAST_CLIENT, $('#q-client').value);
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
  const data = isNessy(editingClient) ? { name } : { name, rate };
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
  const rows = [['Date', 'Client', 'Description', 'Minutes réelles', 'Minutes facturées', 'Heures facturées', 'Type', 'Taux (€/h)', 'Montant HTVA (€)']];
  for (const e of entries) {
    const c = getClient(e.clientId);
    rows.push([day(e.date), c?.name || 'Client supprimé', e.description || '', e.minutes || 0, isFlat(e) ? 0 : e.billedMinutes || 0,
      num(isFlat(e) ? 0 : (e.billedMinutes || 0) / 60), isFlat(e) ? 'Forfait' : 'Horaire', isFlat(e) ? '' : num(e.rate), num(entryAmount(e))]);
  }
  rows.push([]);
  rows.push(['Synthèse', `${MONTHS[STATE.month]} ${STATE.year}`]);
  rows.push(['Client', 'Heures facturées', 'Montant à facturer HTVA (€)', 'Heures réelles (info)']);
  for (const r of summary.rows) {
    rows.push([r.client.name, num(r.billedMinutes / 60), num(r.amount), num(r.realHourly / 60)]);
    if (r.nessy && r.nessy.topUp > 0) rows.push(['  dont complément au minimum garanti', '', num(r.nessy.topUp)]);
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
  $$('[data-view]').forEach((b) => b.addEventListener('click', () => { STATE.view = b.dataset.view; render(); window.scrollTo(0, 0); }));
  $('#prev-month').addEventListener('click', () => shiftMonth(-1));
  $('#next-month').addEventListener('click', () => shiftMonth(1));
  $('#this-month').addEventListener('click', () => { const n = new Date(); STATE.year = n.getFullYear(); STATE.month = n.getMonth(); STATE.filter = ''; render(); });
  $('#entries-filter').addEventListener('change', (e) => { STATE.filter = e.target.value; render(); });
  $('#entries-search').addEventListener('input', (e) => { STATE.search = e.target.value; render(); });
  $('#btn-export').addEventListener('click', exportCsv);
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
