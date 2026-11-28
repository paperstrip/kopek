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
} from './firebase-config.js?v=2026-11-28-01';
import {
  NESSY,
  CONTRACT_NESSY,
  billedMinutes,
  entryAmount,
  isFlat,
  parseDuration,
  monthSummary,
  nessyInvoice,
} from './billing.js?v=2026-11-28-01';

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
const HOURS = (min) => `${FR((min || 0) / 60)} h`;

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

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(t._t);
  t._t = setTimeout(() => t.classList.add('hidden'), 2600);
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

function render() {
  if (!STATE.user) return;
  const entries = monthEntries();
  const summary = monthSummary(STATE.clients, entries);
  for (const [name, fn] of [['période', renderPeriod], ['indicateurs', renderKpis], ['nessy', renderNessy],
    ['par client', renderByClient], ['prestations', renderEntries], ['clients', renderClients]]) {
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

function renderKpis(summary, entries) {
  $('#kpi-total').textContent = EUR(summary.total);
  const ness = summary.rows.find((r) => r.nessy);
  $('#kpi-total-sub').textContent = ness && ness.nessy.topUp > 0
    ? `dont ${EUR(ness.nessy.topUp)} de complément au minimum Nessy`
    : 'HTVA, tous clients confondus';
  $('#kpi-hours').textContent = HOURS(summary.billedMinutes);
  $('#kpi-total').title = $('#kpi-total-sub').textContent;
  $('#kpi-hours-sub').textContent = summary.realMinutes
    ? `${DUR(summary.realMinutes)} réellement prestées · arrondi au quart d'heure`
    : 'Aucune prestation ce mois';
  $('#kpi-clients').textContent = String(summary.rows.length);
  $('#kpi-clients-sub').textContent = `${entries.length} prestation${entries.length > 1 ? 's' : ''}`;
}

function renderNessy(summary) {
  const row = summary.rows.find((r) => r.nessy);
  const inv = row ? row.nessy : nessyInvoice([]);
  const pct = Math.min(100, (inv.hours / NESSY.minHoursEq) * 100);
  $('#nessy-bar').style.width = `${pct}%`;
  $('#nessy-bar').classList.toggle('bg-emerald-600', inv.surplusH > 0);
  $('#nessy-bar').classList.toggle('bg-blue-600', !(inv.surplusH > 0));
  $('#nessy-mark-socle').style.left = `${(NESSY.socleHours / NESSY.minHoursEq) * 100}%`;
  $('#nessy-total').textContent = EUR(inv.total);
  $('#nessy-hours').textContent = HOURS(inv.billedMinutes);
  $('#nessy-remaining').textContent = inv.remainingH > 0 ? `${FR(inv.remainingH)} h` : 'Atteint';
  $('#nessy-surplus').textContent = inv.surplusH > 0 ? `${FR(inv.surplusH)} h · ${EUR(inv.surplusEur, 0)}` : '—';
  $('#nessy-flat').textContent = inv.flatEur > 0 ? EUR(inv.flatEur, 0) : '—';

  let status;
  if (!inv.active) status = `Aucune prestation ce mois. Le minimum garanti de ${EUR(NESSY.minGaranti, 0)} s'active dès la première.`;
  else if (inv.hours < NESSY.socleHours) status = `Socle en cours : ${FR(inv.hours)} h sur ${NESSY.socleHours} h.`;
  else if (inv.remainingH > 0) status = `Socle couvert. Régie en cours : encore ${FR(inv.remainingH)} h pour atteindre le minimum.`;
  else status = inv.surplusH > 0 ? `Minimum atteint. ${FR(inv.surplusH)} h facturées en plus.` : 'Minimum garanti atteint.';
  $('#nessy-status').textContent = status;
}

function renderByClient(summary) {
  const box = $('#by-client');
  $('#by-client-count').textContent = summary.rows.length ? `${summary.rows.length} client${summary.rows.length > 1 ? 's' : ''}` : '';
  if (!summary.rows.length) { box.innerHTML = '<div class="empty">Rien à facturer ce mois.</div>'; return; }
  box.innerHTML = summary.rows.map((r) => `
    <button class="row w-full text-left hover:bg-zinc-50 transition" data-filter-client="${esc(r.client.id)}">
      <div class="flex-1 min-w-0">
        <div class="font-medium truncate">${esc(r.client.name)}</div>
        <div class="text-xs text-zinc-500">${HOURS(r.billedMinutes)} · ${r.count} prestation${r.count > 1 ? 's' : ''}</div>
      </div>
      <div class="font-semibold tabular-nums">${EUR(r.amount)}</div>
    </button>`).join('') + `
    <div class="row bg-zinc-50 rounded-b-xl">
      <div class="flex-1 text-sm font-medium text-zinc-600">Total</div>
      <div class="font-semibold tabular-nums">${EUR(summary.total)}</div>
    </div>`;
  $$('[data-filter-client]', box).forEach((b) => b.addEventListener('click', () => {
    STATE.filter = b.dataset.filterClient;
    render();
    $('#entries').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }));
}

function renderEntries(summary, entries) {
  const sel = $('#entries-filter');
  const used = new Set(entries.map((e) => e.clientId));
  if (STATE.filter && !used.has(STATE.filter)) STATE.filter = '';
  sel.innerHTML = '<option value="">Tous les clients</option>' + STATE.clients
    .filter((c) => used.has(c.id))
    .map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
  sel.value = STATE.filter;

  const list = entries.filter((e) => !STATE.filter || e.clientId === STATE.filter).slice().reverse();
  $('#entries-count').textContent = list.length ? `${list.length}` : '';
  const box = $('#entries');
  if (!list.length) {
    box.innerHTML = `<div class="empty">Aucune prestation pour ${MONTHS[STATE.month].toLowerCase()} ${STATE.year}.<br>
      <button class="btn btn-secondary mt-4" data-new>${icon('plus')}Ajouter une prestation</button></div>`;
    $('[data-new]', box).addEventListener('click', () => openEntry());
    return;
  }
  box.innerHTML = list.map((e) => {
    const c = getClient(e.clientId);
    const flat = isFlat(e);
    const rounded = !flat && (e.billedMinutes || 0) > (e.minutes || 0);
    const detail = flat
      ? 'Forfait'
      : `${DUR(e.billedMinutes)}${rounded ? ` <span class="text-zinc-400">(${DUR(e.minutes)} réel)</span>` : ''} · ${FR(e.rate, 0)} €/h`;
    return `<div class="row group" data-id="${esc(e.id)}">
      <div class="w-14 sm:w-24 flex-none text-sm text-zinc-500 tabular-nums sm:whitespace-nowrap">${esc(fmtDay(e.date))}</div>
      <button class="flex-1 min-w-0 text-left" data-edit>
        <div class="truncate">${esc(e.description) || '<span class="text-zinc-400">Sans description</span>'}</div>
        <div class="text-xs text-zinc-500 truncate">${esc(c ? c.name : 'Client supprimé')} · ${detail}</div>
      </button>
      <div class="text-right tabular-nums font-medium flex-none">${EUR(entryAmount(e))}</div>
      <div class="flex-none flex items-center sm:opacity-0 sm:group-hover:opacity-100 focus-within:opacity-100 transition">
        <button class="btn-icon-sm" data-dup title="Dupliquer" aria-label="Dupliquer">${icon('copy')}</button>
        <button class="btn-icon-sm hidden sm:inline-flex" data-edit title="Modifier" aria-label="Modifier">${icon('pencil')}</button>
      </div>
    </div>`;
  }).join('');
  $$('.row[data-id]', box).forEach((row) => {
    const e = STATE.entries.find((x) => x.id === row.dataset.id);
    $$('[data-edit]', row).forEach((b) => b.addEventListener('click', () => openEntry(e)));
    $('[data-dup]', row).addEventListener('click', () => openEntry(e, { duplicate: true }));
  });
}

function renderClients() {
  const box = $('#clients-list');
  const entries = monthEntries();
  const counts = new Map();
  for (const e of STATE.entries) counts.set(e.clientId, (counts.get(e.clientId) || 0) + 1);
  const monthMin = new Map();
  for (const e of entries) monthMin.set(e.clientId, (monthMin.get(e.clientId) || 0) + (isFlat(e) ? 0 : e.billedMinutes || 0));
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
        <div class="text-xs text-zinc-500">${FR(c.rate, 0)} €/h · ${n} prestation${n > 1 ? 's' : ''} au total · ${HOURS(monthMin.get(c.id) || 0)} ce mois</div>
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

function openEntry(entry = null, { duplicate = false } = {}) {
  if (!STATE.clientsLoaded) return;
  FORM.id = entry && !duplicate ? entry.id : null;
  FORM.type = entry && isFlat(entry) ? 'flat' : 'hourly';
  FORM.priceTouched = !!entry;
  const wanted = entry?.clientId || (STATE.filter || store(LAST_CLIENT)) || nessyClient()?.id;
  populateClientSelect(wanted);
  $('#entry-title').textContent = FORM.id ? 'Modifier la prestation' : 'Nouvelle prestation';
  $('#f-date').value = inputDate(entry && !duplicate ? entry.date : new Date());
  $('#f-desc').value = entry?.description || '';
  $('#f-duration').value = entry?.minutes ? DUR(entry.minutes).replace(/\s/g, '').replace('min', 'm') : '';
  $('#f-price').value = entry ? (isFlat(entry) ? entry.flatPrice : entry.rate) : clientRate($('#f-client').value);
  $('#f-delete').classList.toggle('hidden', !FORM.id);
  $('#f-error').classList.add('hidden');
  refreshDescSuggestions();
  refreshForm();
  openModal('#entry-modal', entry ? '#f-duration' : '#f-desc');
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

  const price = parseFloat($('#f-price').value) || 0;
  const amount = FORM.type === 'flat' ? price : (billedMinutes(minutes) / 60) * price;
  const c = getClient($('#f-client').value);
  $('#f-summary-left').textContent = isNessy(c)
    ? 'Compte dans le contrat Nessy du mois'
    : (FORM.type === 'flat' ? 'Forfait' : `${DUR(billedMinutes(minutes))} × ${FR(price)} €`);
  $('#f-summary-amount').textContent = EUR(amount);
}

function refreshDescSuggestions() {
  const cid = $('#f-client').value;
  const seen = new Set();
  const out = [];
  for (let i = STATE.entries.length - 1; i >= 0 && out.length < 15; i--) {
    const e = STATE.entries[i];
    if (e.clientId !== cid) continue;
    const d = (e.description || '').trim();
    if (d && !seen.has(d)) { seen.add(d); out.push(d); }
  }
  $('#f-desc-list').innerHTML = out.map((d) => `<option value="${esc(d)}"></option>`).join('');
}

function formError(msg, focus) {
  $('#f-error').textContent = msg;
  $('#f-error').classList.remove('hidden');
  if (focus) $(focus).focus();
}

function submitEntry(e) {
  e.preventDefault();
  let clientId = $('#f-client').value;
  if (clientId === '__new__') return formError('Choisissez un client.', '#f-client');
  const description = $('#f-desc').value.trim();
  const minutes = parseDuration($('#f-duration').value);
  const price = parseFloat(String($('#f-price').value).replace(',', '.'));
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
  const d = new Date(`${date}T12:00:00`);
  if (d.getFullYear() !== STATE.year || d.getMonth() !== STATE.month) {
    STATE.year = d.getFullYear(); STATE.month = d.getMonth();
    render();
  }
  closeModals();
  hideError();
  toast(FORM.id ? 'Prestation mise à jour' : 'Prestation enregistrée');
}

// =============================================================
// Fenêtre « client »
// =============================================================
let editingClient = null;
let clientReturnToEntry = false;

function openClient(client = null, { fromEntry = false } = {}) {
  editingClient = client;
  clientReturnToEntry = fromEntry;
  $('#client-title').textContent = client ? 'Modifier le client' : 'Nouveau client';
  $('#c-name').value = client?.name || '';
  $('#c-rate').value = client?.rate ?? NESSY.regieRate;
  $('#c-rate').disabled = isNessy(client);
  $('#c-rate-hint').classList.toggle('hidden', !isNessy(client));
  $('#c-error').classList.add('hidden');
  openModal('#client-modal', '#c-name', { stack: fromEntry });
}

function submitClient(e) {
  e.preventDefault();
  const name = $('#c-name').value.trim();
  const rate = parseFloat(String($('#c-rate').value).replace(',', '.'));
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
  if (clientReturnToEntry) {
    populateClientSelect(id);
    if (!FORM.priceTouched && FORM.type === 'hourly') $('#f-price').value = clientRate(id);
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
  if (focusSel && matchMedia('(pointer: fine)').matches) setTimeout(() => $(focusSel)?.focus(), 30);
}
function closeModals() {
  $$('.modal').forEach((m) => m.classList.add('hidden'));
  document.body.style.overflow = '';
}
function closeTopModal() {
  if (!$('#client-modal').classList.contains('hidden') && clientReturnToEntry) {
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
function exportCsv() {
  const entries = monthEntries();
  const summary = monthSummary(STATE.clients, entries);
  const num = (n, d = 2) => Number(n || 0).toFixed(d).replace('.', ',');
  const rows = [['Date', 'Client', 'Description', 'Minutes réelles', 'Minutes facturées', 'Heures facturées', 'Type', 'Taux (€/h)', 'Montant HTVA (€)']];
  for (const e of entries) {
    const c = getClient(e.clientId);
    rows.push([inputDate(e.date), c?.name || 'Client supprimé', e.description || '', e.minutes || 0, isFlat(e) ? 0 : e.billedMinutes || 0,
      num(isFlat(e) ? 0 : (e.billedMinutes || 0) / 60), isFlat(e) ? 'Forfait' : 'Horaire', isFlat(e) ? '' : num(e.rate), num(entryAmount(e))]);
  }
  rows.push([]);
  rows.push(['Synthèse', `${MONTHS[STATE.month]} ${STATE.year}`]);
  rows.push(['Client', 'Heures facturées', 'Montant à facturer HTVA (€)']);
  for (const r of summary.rows) {
    rows.push([r.client.name, num(r.billedMinutes / 60), num(r.amount)]);
    if (r.nessy && r.nessy.topUp > 0) rows.push([`  dont complément au minimum garanti`, '', num(r.nessy.topUp)]);
  }
  rows.push(['Total', num(summary.billedMinutes / 60), num(summary.total)]);

  const csv = rows.map((r) => r.map((v) => {
    const s = String(v ?? '');
    return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }).join(';')).join('\r\n');
  const url = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `kopek_${STATE.year}-${String(STATE.month + 1).padStart(2, '0')}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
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
  $('#btn-export').addEventListener('click', exportCsv);
  $('#btn-new-entry').addEventListener('click', () => openEntry());
  $('#fab-new-entry').addEventListener('click', () => openEntry());
  $('#btn-new-client').addEventListener('click', () => openClient());
  $('#error-close').addEventListener('click', hideError);

  $('#entry-form').addEventListener('submit', submitEntry);
  $('#client-form').addEventListener('submit', submitClient);
  $('#f-client').addEventListener('change', () => {
    if ($('#f-client').value === '__new__') { openClient(null, { fromEntry: true }); return; }
    if (FORM.type === 'hourly' && !FORM.priceTouched) $('#f-price').value = clientRate($('#f-client').value);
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
    $('#f-price').value = FORM.type === 'hourly' ? clientRate($('#f-client').value) : '';
    refreshForm();
    if (FORM.type === 'flat') $('#f-price').focus();
  }));
  $('#f-delete').addEventListener('click', () => {
    if (!FORM.id || !confirm('Supprimer cette prestation ?')) return;
    removeEntry(FORM.id);
    closeModals();
    toast('Prestation supprimée');
  });

  $$('[data-close]').forEach((b) => b.addEventListener('click', closeTopModal));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && anyModalOpen()) { closeTopModal(); return; }
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
    if (!typing && !anyModalOpen() && !e.metaKey && !e.ctrlKey && !e.altKey && (e.key === 'n' || e.key === 'N') && STATE.user) {
      e.preventDefault();
      openEntry();
    }
  });
}

paintIcons();
