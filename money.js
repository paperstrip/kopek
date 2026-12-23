// =============================================================
// Vue « Argent » : répartition des versements, frais, kilomètres
// -------------------------------------------------------------
// Les calculs sont dans finance.js. app.js fournit ses utilitaires (`h`).
//
// kopek_finance/{uid}  { userId, profile, expenses: [{ id, name, amount, period, vatRate, pro, car }] }
// kopek_receipts       { userId, day, amount, vatRate, label, split, done }
// kopek_trips          { userId, day, km, purpose }
// =============================================================
import { scaleFor, withDefaults, carUsage, monthlyExpenses, expenseMonthly, yearEstimate, splitReceipt } from './finance.js?v=2026-12-23-01';

export function createMoney(h) {
  const { $, $$, esc, EUR, FR, parseAmount, amountInput, inputDate, icon, toast, copyText, openModal, closeModals, showError, background, fs, STATE, MONTHS } = h;
  const M = { profile: withDefaults(), expenses: [], receipts: [], trips: [], loaded: false, editing: null };
  const uid = () => STATE.user.uid;
  const PERIODS = { month: 'par mois', quarter: 'par trimestre', year: 'par an' };
  const monthKey = () => `${STATE.year}-${String(STATE.month + 1).padStart(2, '0')}`;
  const today = () => inputDate(new Date());
  const day = (d) => new Date(`${d}T12:00:00`).toLocaleDateString('fr-BE', { day: 'numeric', month: 'short' });

  // ---------- Données ----------
  function subscribe() {
    const listen = (name, fn, label) => fs.onSnapshot(fs.query(fs.collection(fs.db, name), fs.where('userId', '==', uid())), (snap) => {
      const list = [];
      snap.forEach((d) => list.push({ id: d.id, ...d.data() }));
      fn(list); render();
    }, (err) => showError(label, err));
    return [
      listen('kopek_finance', ([d]) => { M.profile = withDefaults(d?.profile); M.expenses = d?.expenses || []; M.loaded = true; }, 'Lecture des frais impossible'),
      listen('kopek_receipts', (l) => { M.receipts = l.sort((a, b) => b.day.localeCompare(a.day)); }, 'Lecture des versements impossible'),
      listen('kopek_trips', (l) => { M.trips = l.sort((a, b) => b.day.localeCompare(a.day)); }, 'Lecture des kilomètres impossible'),
    ];
  }
  function teardown() { M.profile = withDefaults(); M.expenses = []; M.receipts = []; M.trips = []; M.loaded = false; }
  const saveFinance = (data) => {
    Object.assign(M, data);
    background(fs.setDoc(fs.doc(fs.db, 'kopek_finance', uid()), { userId: uid(), profile: M.profile, expenses: M.expenses }), 'Enregistrement impossible');
    render();
  };
  const add = (name, data) => background(fs.setDoc(fs.doc(fs.collection(fs.db, name)), { userId: uid(), ...data }), 'Enregistrement impossible');
  const remove = (name, item, what) => {
    const { id, ...data } = item;
    background(fs.deleteDoc(fs.doc(fs.db, name, id)), 'Suppression impossible');
    toast(`${what} supprimé`, { label: 'Annuler', run: () => background(fs.setDoc(fs.doc(fs.db, name, id), data), 'Restauration impossible') });
  };

  // ---------- Calculs ----------
  function context(year) {
    const scale = scaleFor(year);
    const car = carUsage(M.profile, M.trips);
    const costs = monthlyExpenses(M.expenses, M.profile, car.pct);
    const auto = h.yearlyRevenue();
    const planned = M.profile.revenue || auto;
    const received = M.receipts.filter((r) => r.day.startsWith(String(year))).reduce((s, r) => s + r.split.excl, 0);
    return { scale, car, costs, auto, planned, received, at: (extra = 0) => yearEstimate({ revenue: Math.max(planned, received + extra), deductible: costs.deductible * 12, profile: M.profile, scale }) };
  }
  function simulate() {
    const amount = parseAmount($('#m-amount').value);
    if (!(amount > 0)) return null;
    const d = $('#m-day').value || today();
    const vatRate = Number($('#m-vat').value);
    const ctx = context(Number(d.slice(0, 4)));
    return { amount, day: d, vatRate, ctx, split: splitReceipt(amount, vatRate, ctx.at(amount / (1 + vatRate / 100))) };
  }

  // ---------- Affichage ----------
  const line = (label, value, note, cls = '') => `<div class="flex items-center justify-between gap-3 py-2.5 border-b border-zinc-100 last:border-b-0 ${cls}">
    <div class="min-w-0"><div>${label}</div>${note ? `<div class="text-xs text-zinc-500">${note}</div>` : ''}</div><div class="tabular-nums font-medium whitespace-nowrap">${value}</div></div>`;
  const copyable = (n) => `<button type="button" class="copy tabular-nums" data-copy="${String(n.toFixed(2)).replace('.', ',')}" title="Copier le montant">${EUR(n)}</button>`;

  function renderSimulation() {
    const box = $('#m-result');
    const sim = simulate();
    $('#m-save').disabled = !sim;
    if (!sim) { box.innerHTML = '<p class="text-sm text-zinc-500 py-4">Indiquez le montant reçu, TVA comprise : la répartition s\'affiche ici.</p>'; return; }
    const { split: s, ctx } = sim;
    const pct = (n) => `${FR((n / s.total) * 100, 0)} % du versement`;
    const same = M.receipts.filter((r) => r.day.slice(0, 7) === sim.day.slice(0, 7)).reduce((t, r) => t + r.split.left, 0);
    const live = same + s.left - (ctx.costs.paid - ctx.costs.vatBack);
    box.innerHTML = `<div class="text-sm">
      ${line('Compte TVA', copyable(s.vat), s.vat ? 'À reverser à l\'État, moins la TVA de vos frais' : 'Versement sans TVA')}
      ${line('Compte impôts', copyable(s.tax), pct(s.tax))}
      ${line('Compte cotisations sociales', copyable(s.social), pct(s.social))}
      ${line('Reste sur votre compte', EUR(s.left), 'Avant vos frais', 'font-semibold')}
      </div>
      <div class="mt-3 rounded-lg px-4 py-3 ${live >= 0 ? 'bg-emerald-50 text-emerald-900' : 'bg-amber-50 text-amber-900'}">
        <div class="text-sm">Pour vivre en ${MONTHS[Number(sim.day.slice(5, 7)) - 1].toLowerCase()}, tous vos frais payés</div>
        <div id="m-live" class="text-2xl font-semibold tabular-nums mt-0.5">${EUR(live)}</div>
        <div class="text-xs mt-1">${same ? `${EUR(same)} déjà disponibles + ` : ''}${EUR(s.left)} − ${EUR(ctx.costs.paid - ctx.costs.vatBack)} de frais du mois${ctx.costs.vatBack ? ' (TVA récupérable déduite)' : ''}</div>
      </div>
      ${ctx.scale.exact ? '' : `<p class="text-xs text-amber-800 mt-2">Barèmes ${sim.day.slice(0, 4)} pas encore intégrés : calcul fait avec ceux de ${ctx.scale.year}.</p>`}
      ${ctx.planned ? '' : '<p class="text-xs text-amber-800 mt-2">Chiffre d\'affaires annuel inconnu : indiquez-le dans « Ma situation », sinon l\'impôt est sous-estimé.</p>'}`;
  }

  function renderMonth() {
    const key = monthKey();
    $('#m-period').textContent = `${MONTHS[STATE.month]} ${STATE.year}`;
    const list = M.receipts.filter((r) => r.day.startsWith(key));
    const sum = (k) => list.reduce((s, r) => s + r.split[k], 0);
    const { costs } = context(STATE.year);
    const left = sum('left') - costs.paid + costs.vatBack;
    $('#m-month').innerHTML = `<div class="text-sm">
      ${line('Reçu', EUR(sum('total')), `${list.length} versement${list.length > 1 ? 's' : ''}, TVA comprise`)}
      ${line('TVA', `− ${EUR(sum('vat'))}`)}${line('Impôts', `− ${EUR(sum('tax'))}`)}${line('Cotisations sociales', `− ${EUR(sum('social'))}`)}
      ${line('Frais du mois', `− ${EUR(costs.paid)}`)}${costs.vatBack ? line('TVA récupérable sur vos frais', `+ ${EUR(costs.vatBack)}`, 'Récupérée via votre déclaration') : ''}
      ${line('Reste pour vivre', list.length ? EUR(left) : '—', '', 'font-semibold text-base')}</div>`;
    $('#m-receipts').innerHTML = list.length ? list.map((r) => `<div class="row !px-0" data-id="${esc(r.id)}">
        <div class="flex-1 min-w-0"><div class="truncate text-sm">${esc(r.label || 'Versement')}</div>
        <div class="text-xs text-zinc-500">${day(r.day)} · TVA ${EUR(r.split.vat)} · impôts ${EUR(r.split.tax)} · cotisations ${EUR(r.split.social)}</div>
        <label class="inline-flex items-center gap-2 mt-1 text-xs text-zinc-600 cursor-pointer"><input type="checkbox" class="pick" data-done ${r.done ? 'checked' : ''}> Virements faits</label></div>
        <div class="text-sm font-medium tabular-nums">${EUR(r.amount)}</div>
        <button class="btn-icon-sm hover:text-red-600" data-del aria-label="Supprimer">${icon('trash')}</button></div>`).join('')
      : '<p class="text-sm text-zinc-500 py-3">Aucun versement ce mois.</p>';
    $$('#m-receipts [data-id]').forEach((row) => {
      const r = M.receipts.find((x) => x.id === row.dataset.id);
      $('[data-done]', row).addEventListener('change', (ev) => background(fs.updateDoc(fs.doc(fs.db, 'kopek_receipts', r.id), { done: ev.target.checked }), 'Enregistrement impossible'));
      $('[data-del]', row).addEventListener('click', () => remove('kopek_receipts', r, 'Versement'));
    });
  }

  function renderExpenses() {
    const { car, costs } = context(STATE.year);
    $('#m-expenses').innerHTML = M.expenses.map((x) => {
      const m = expenseMonthly(x, M.profile, car.pct);
      const pro = x.car ? `voiture, ${FR(car.pct, 0)} % pro` : Number(x.pro) ? `${FR(x.pro, 0)} % pro` : 'privé';
      return `<button type="button" class="row !px-0 w-full text-left hover:bg-zinc-50" data-expense="${esc(x.id)}">
        <span class="flex-1 min-w-0"><span class="block truncate text-sm">${esc(x.name)}</span><span class="block text-xs text-zinc-500">${pro}${m.vatBack ? ` · TVA récupérable ${EUR(m.vatBack)}` : ''}${x.period === 'month' ? '' : ` · ${EUR(x.amount)} ${PERIODS[x.period]}`}</span></span>
        <span class="text-sm font-medium tabular-nums">${EUR(m.paid)}</span></button>`;
    }).join('') + (M.expenses.length ? line('Total par mois', EUR(costs.paid), '', 'text-sm font-semibold') : '');
    const left = [['Leasing voiture', 21, true], ['Internet', 21], ['Téléphone', 21], ['Comptable', 21, false, 100], ['RC pro', 0, false, 100], ['Loyer', 0, false, 0]].filter(([n]) => !M.expenses.some((x) => x.name === n));
    $('#m-suggest').innerHTML = left.map(([n]) => `<button type="button" class="chip !h-8 px-3 text-xs" data-suggest="${n}">+ ${n}</button>`).join('');
    $$('[data-expense]').forEach((b) => b.addEventListener('click', () => openExpense(M.expenses.find((x) => x.id === b.dataset.expense))));
    $$('[data-suggest]').forEach((b) => b.addEventListener('click', () => { const [name, vatRate, c, pro] = left.find(([n]) => n === b.dataset.suggest); openExpense({ name, vatRate, car: !!c, pro }); }));
  }

  function renderTrips() {
    const { car } = context(STATE.year);
    const year = M.trips.filter((t) => t.day.startsWith(String(STATE.year)));
    const list = year.filter((t) => t.day.startsWith(monthKey()));
    const total = (l) => l.reduce((s, t) => s + t.km, 0);
    $('#m-km').innerHTML = `<div class="stat"><dt>Ce mois</dt><dd>${FR(total(list), 0)} km</dd></div><div class="stat"><dt>En ${STATE.year}</dt><dd>${FR(total(year), 0)} km</dd></div>
      <div class="stat"><dt>Usage pro</dt><dd>${car.source === 'none' ? 'À définir' : `${FR(car.pct, 0)} %`}</dd></div>`;
    $('#m-km-note').textContent = car.over ? 'Vos km professionnels dépassent le total du compteur : vérifiez les relevés.'
      : car.source === 'km' ? `${FR(car.proKm, 0)} km pro sur ${FR(car.totalKm, 0)} km au compteur.`
        : car.source === 'estimate' ? 'Part estimée. Encodez deux relevés de compteur pour la calculer.'
          : 'Encodez deux relevés de compteur (ou une estimation) : la part professionnelle de la voiture en dépend.';
    $('#m-trips').innerHTML = list.map((t) => `<div class="row !px-0 !py-2" data-trip="${esc(t.id)}"><div class="flex-1 min-w-0 text-sm truncate">${esc(t.purpose)}<span class="text-xs text-zinc-500"> · ${day(t.day)}</span></div>
      <div class="text-sm tabular-nums">${FR(t.km, t.km % 1 ? 1 : 0)} km</div><button class="btn-icon-sm hover:text-red-600" data-del aria-label="Supprimer">${icon('trash')}</button></div>`).join('');
    $$('[data-trip]').forEach((row) => $('[data-del]', row).addEventListener('click', () => remove('kopek_trips', M.trips.find((t) => t.id === row.dataset.trip), 'Trajet')));
  }

  function renderYear() {
    const ctx = context(STATE.year), y = ctx.at();
    $('#m-year').innerHTML = `<div class="text-sm">
      ${line('Chiffre d\'affaires HTVA', EUR(y.revenue, 0), M.profile.revenue ? 'Votre prévision' : 'Estimé depuis vos prestations Kopek')}
      ${line('Frais déductibles', `− ${EUR(ctx.costs.deductible * 12, 0)}`)}${line('Cotisations sociales', EUR(y.social, 0))}${line('Impôts', EUR(y.tax, 0), `Barème des revenus ${ctx.scale.year}`)}</div>`;
  }

  function render() {
    $('#view-money').classList.toggle('hidden', STATE.view !== 'money');
    if (STATE.view !== 'money' || !STATE.user) return;
    if (!$('#m-day').value) $('#m-day').value = today();
    if (!$('#t-day').value) $('#t-day').value = today();
    renderSimulation(); renderMonth(); renderExpenses(); renderTrips(); renderYear();
  }

  // ---------- Fenêtres ----------
  function openExpense(x = {}) {
    M.editing = x.id || null;
    $('#x-title').textContent = x.id ? 'Modifier le frais' : 'Nouveau frais';
    $('#x-name').value = x.name || ''; $('#x-amount').value = amountInput(x.amount); $('#x-period').value = x.period || 'month';
    $('#x-vat').value = String(x.vatRate ?? 21); $('#x-pro').value = amountInput(x.pro); $('#x-car').checked = !!x.car;
    $('#x-delete').classList.toggle('hidden', !x.id); $('#x-error').classList.add('hidden');
    refreshExpense();
    openModal('#expense-modal', x.name ? '#x-amount' : '#x-name');
  }
  const refreshExpense = () => $('#x-pro-box').classList.toggle('hidden', $('#x-car').checked);
  const fail = (sel, msg) => { $(sel).textContent = msg; $(sel).classList.remove('hidden'); };

  function submitExpense(ev) {
    ev.preventDefault();
    const amount = parseAmount($('#x-amount').value), car = $('#x-car').checked, pro = car ? 0 : parseAmount($('#x-pro').value);
    if (!$('#x-name').value.trim()) return fail('#x-error', 'Donnez un nom à ce frais.');
    if (!(amount > 0)) return fail('#x-error', 'Indiquez le montant payé, TVA comprise.');
    if (!(pro >= 0 && pro <= 100)) return fail('#x-error', 'Indiquez la part professionnelle, de 0 (privé) à 100.');
    const x = { id: M.editing || `x${Date.now().toString(36)}`, name: $('#x-name').value.trim(), amount, period: $('#x-period').value, vatRate: Number($('#x-vat').value), pro, car };
    saveFinance({ expenses: M.editing ? M.expenses.map((o) => (o.id === x.id ? x : o)) : [...M.expenses, x] });
    closeModals(); toast('Frais enregistré');
  }

  const NUMS = { 'p-revenue': 'revenue', 'p-other': 'otherIncome', 'p-children': 'children', 'p-communal': 'communal', 'p-fee': 'socialFee', 'p-carpro': 'carPro', 'p-cardeduct': 'carDeduct', 'p-km0': 'carStart', 'p-km1': 'carNow' };
  const NULLABLE = ['revenue', 'carPro', 'carStart', 'carNow'];
  function openProfile() {
    const p = M.profile;
    $('#p-status').value = p.status;
    for (const [id, k] of Object.entries(NUMS)) $(`#${id}`).value = amountInput(p[k]);
    $('#p-day0').value = p.carStartDate; $('#p-day1').value = p.carNowDate;
    const auto = h.yearlyRevenue();
    $('#p-revenue').placeholder = auto ? `Automatique : ${FR(auto, 0)}` : 'ex. 45000';
    $('#p-error').classList.add('hidden');
    openModal('#profile-modal', '#p-revenue');
  }
  function submitProfile(ev) {
    ev.preventDefault();
    const p = { ...M.profile, status: $('#p-status').value, carStartDate: $('#p-day0').value, carNowDate: $('#p-day1').value };
    for (const [id, k] of Object.entries(NUMS)) {
      const raw = $(`#${id}`).value.trim(), n = parseAmount(raw);
      if (raw && !(n >= 0)) return fail('#p-error', `Nombre illisible : « ${raw} ».`);
      p[k] = raw ? n : NULLABLE.includes(k) ? null : 0;
    }
    if ([p.carPro, p.carDeduct, p.communal].some((n) => n > 100)) return fail('#p-error', 'Un pourcentage ne peut pas dépasser 100.');
    if (p.carStart != null && p.carNow != null && (!p.carStartDate || !p.carNowDate || p.carNow <= p.carStart || p.carNowDate < p.carStartDate)) return fail('#p-error', 'Compteur : indiquez les deux dates, et un second relevé plus élevé et plus récent.');
    saveFinance({ profile: p });
    closeModals(); toast('Situation enregistrée');
  }

  function bind() {
    for (const id of ['#m-amount', '#m-vat', '#m-day']) $(id).addEventListener('input', renderSimulation);
    $('#m-result').addEventListener('click', (ev) => { const b = ev.target.closest('[data-copy]'); if (b) copyText(b.dataset.copy, b); });
    $('#m-form').addEventListener('submit', (ev) => {
      ev.preventDefault();
      const sim = simulate();
      if (!sim) return;
      add('kopek_receipts', { day: sim.day, amount: sim.amount, vatRate: sim.vatRate, label: $('#m-label').value.trim(), split: sim.split, done: false });
      STATE.year = Number(sim.day.slice(0, 4)); STATE.month = Number(sim.day.slice(5, 7)) - 1;
      $('#m-amount').value = ''; $('#m-label').value = '';
      h.render(); toast('Versement enregistré');
    });
    $('#t-form').addEventListener('submit', (ev) => {
      ev.preventDefault();
      const km = parseAmount($('#t-km').value), purpose = $('#t-purpose').value.trim();
      if (!(km > 0)) { toast('Indiquez les kilomètres parcourus'); $('#t-km').focus(); return; }
      if (!purpose) { toast('Indiquez le motif du trajet'); $('#t-purpose').focus(); return; }
      add('kopek_trips', { day: $('#t-day').value || today(), km, purpose });
      $('#t-km').value = ''; $('#t-purpose').value = '';
      toast('Trajet ajouté');
    });
    $('#m-prev').addEventListener('click', () => h.shiftMonth(-1));
    $('#m-next').addEventListener('click', () => h.shiftMonth(1));
    $('#m-add-expense').addEventListener('click', () => openExpense());
    $('#m-profile').addEventListener('click', openProfile);
    $('#m-meter').addEventListener('click', openProfile);
    $('#x-car').addEventListener('change', refreshExpense);
    $('#expense-form').addEventListener('submit', submitExpense);
    $('#profile-form').addEventListener('submit', submitProfile);
    $('#x-delete').addEventListener('click', () => {
      const before = M.expenses;
      saveFinance({ expenses: before.filter((x) => x.id !== M.editing) });
      closeModals(); toast('Frais supprimé', { label: 'Annuler', run: () => saveFinance({ expenses: before }) });
    });
  }
  return { subscribe, teardown, render, bind };
}
