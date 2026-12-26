// =============================================================
// Vue « Argent » : répartition des versements, frais, kilomètres
// -------------------------------------------------------------
// Les calculs sont dans finance.js. app.js fournit ses utilitaires (`h`).
//
// kopek_finance/{uid}  { userId, profile, expenses: [{ id, name, amount (TVAC), period, day, dueDay, vatRate, pro, car }] }
// kopek_receipts       { userId, day, amount, vatRate, label, split, source, done }
// kopek_trips          { userId, day, km, purpose }
// =============================================================
import { scaleFor, withDefaults, carUsage, odometerMonths, monthlyExpenses, expenseMonthly, yearEstimate, splitReceipt, planMonth, advancePlan, EXPENSE_TYPES, expenseType, taxSteps, carDeductRate, routineKm } from './finance.js?v=2026-12-26-01';

export function createMoney(h) {
  const { $, $$, esc, EUR, FR, parseAmount, amountInput, inputDate, icon, toast, copyText, openModal, closeModals, showError, background, fs, STATE, MONTHS } = h;
  const M = { profile: withDefaults(), advance: null, bmw: null, expenses: [], receipts: [], trips: [], loaded: false, editing: null, mode: 'forecast', source: null, tab: 'month' };
  const uid = () => STATE.user.uid;
  const PERIODS = { month: 'par mois', quarter: 'par trimestre', year: 'par an', once: 'une seule fois' };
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
      listen('kopek_finance', ([d]) => { M.profile = withDefaults(d?.profile); M.expenses = d?.expenses || []; M.advance = d?.advance || null; M.loaded = true; offerImport(); }, 'Lecture des frais impossible'),
      listen('kopek_receipts', (l) => { M.receipts = l.sort((a, b) => b.day.localeCompare(a.day)); }, 'Lecture des versements impossible'),
      listen('kopek_car', ([d]) => { M.bmw = d || null; }, 'Lecture de la voiture impossible'),
      listen('kopek_trips', (l) => { M.trips = l.sort((a, b) => b.day.localeCompare(a.day)); }, 'Lecture des kilomètres impossible'),
    ];
  }
  function teardown() { M.advance = null; M.bmw = null; M.profile = withDefaults(); M.expenses = []; M.receipts = []; M.trips = []; M.loaded = false; }
  const saveFinance = (data) => {
    Object.assign(M, data);
    background(fs.setDoc(fs.doc(fs.db, 'kopek_finance', uid()), { userId: uid(), profile: M.profile, expenses: M.expenses, advance: M.advance || null }), 'Enregistrement impossible');
    render();
  };
  const add = (name, data) => background(fs.setDoc(fs.doc(fs.collection(fs.db, name)), { userId: uid(), ...data }), 'Enregistrement impossible');
  const remove = (name, item, what) => {
    const { id, ...data } = item;
    background(fs.deleteDoc(fs.doc(fs.db, name, id)), 'Suppression impossible');
    toast(`${what} supprimé`, { label: 'Annuler', run: () => background(fs.setDoc(fs.doc(fs.db, name, id), data), 'Restauration impossible') });
  };

  // ---------- Calculs ----------
  /** Km totaux par mois : ceux du compteur BMW (mois terminés), corrigés par ce que vous avez saisi. */
  function carMonths() {
    const now = new Date(), cur = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const auto = Object.fromEntries(Object.entries(odometerMonths(M.bmw?.days)).filter(([k]) => k < cur));
    return { ...auto, ...M.profile.carMonths };
  }
  function context(month) {
    const year = Number(month.slice(0, 4));
    const scale = scaleFor(year);
    const car = carUsage({ ...M.profile, carMonths: carMonths() }, M.trips, year);
    const costs = monthlyExpenses(M.expenses, { ...M.profile, carDeduct: carDeductRate(M.profile, year) }, car.pct, month);
    const yp = h.yearPlan(year, Number(month.slice(5, 7)) - 1), auto = yp.revenue;
    // Une prévision saisie reste un minimum : dépassée par l'année encodée, c'est elle qui compte.
    const rev = (p) => (M.profile.revenue ? Math.max(M.profile.revenue, p.cum) : p.revenue);
    const planned = rev(yp);
    const received = M.receipts.filter((r) => r.day.startsWith(String(year))).reduce((s, r) => s + r.split.excl, 0);
    // Ce qui a été mis de côté jusqu'au mois précédent, avec l'estimation de ce moment-là.
    let prior = null;
    if (yp.prev && yp.prev.cum > 0) {
      const was = yearEstimate({ revenue: Math.max(rev(yp.prev), received), deductible: costs.deductibleYear, profile: M.profile, scale });
      const part = (k) => (was.revenue > 0 ? Math.min(yp.prev.cum, was[k] / was.revenue * yp.prev.cum) : 0);
      prior = { excl: yp.prev.cum, social: part('social'), tax: part('tax'), revenue: was.revenue };
    }
    return { scale, car, costs, auto, planned, received, prior, at: (extra = 0) => yearEstimate({ revenue: Math.max(planned, received + extra), deductible: costs.deductibleYear, profile: M.profile, scale }) };
  }
  function simulate() {
    const amount = parseAmount($('#m-amount').value);
    if (!(amount > 0)) return null;
    const d = $('#m-day').value || today();
    const vatRate = Number($('#m-vat').value);
    const ctx = context(d.slice(0, 7));
    const total = (list, k) => list.reduce((s, r) => s + (r.split[k] || 0), 0);
    const inYear = M.receipts.filter((r) => r.day.slice(0, 4) === d.slice(0, 4)), inMonth = inYear.filter((r) => r.day.slice(0, 7) === d.slice(0, 7));
    const split = splitReceipt(amount, vatRate, ctx.at(amount / (1 + vatRate / 100)), {
      prior: { excl: total(inYear, 'excl'), social: total(inYear, 'social'), tax: total(inYear, 'tax') },
      month: { vatBack: ctx.costs.vatBack - total(inMonth, 'vatBack'), fees: ctx.costs.pro - total(inMonth, 'fees') },
    });
    return { amount, day: d, vatRate, ctx, split, before: total(inMonth, 'priv') };
  }

  // ---------- Affichage ----------
  const line = (label, value, note, cls = '') => `<div class="flex items-center justify-between gap-3 py-2.5 border-b border-zinc-100 last:border-b-0 ${cls}">
    <div class="min-w-0"><div>${label}</div>${note ? `<div class="text-xs text-zinc-500">${note}</div>` : ''}</div><div class="tabular-nums font-medium whitespace-nowrap">${value}</div></div>`;

  // Les cinq comptes, toujours dans cet ordre et avec la même couleur (ordre validé pour le daltonisme).
  const ACCOUNTS = [
    { key: 'vat', name: 'Compte TVA', short: 'TVA', color: '#257de0', why: 'Votre déclaration TVA' },
    { key: 'social', name: 'Compte cotisations', short: 'Cotisations', color: '#f47230', why: 'Votre caisse sociale' },
    { key: 'tax', name: 'Compte impôts', short: 'Impôts', color: '#00b894', why: 'Votre impôt annuel' },
    { key: 'fees', name: 'Compte pro', short: 'Frais pro', color: '#f2a600', why: 'À laisser pour vos frais pro' },
    { key: 'priv', name: 'Compte privé', short: 'Privé', color: '#ee7fac', why: 'Pour vous' },
  ];
  /**
 * Barre de répartition, puis une ligne par compte. `copy` : bouton pour copier le
 * montant du virement. `rules` : { clé: html } déplie le calcul de chaque compte.
 */
  function accountRows(base, { copy = false, rules = null, adv = null, catchUp = null } = {}) {
    const split = adv ? { ...base, social: base.social - adv.social, fees: base.fees - adv.fees, priv: base.priv + adv.social + adv.fees } : base;
    const back = (n) => (n > 0.005 ? ` · ${EUR(n)} d'avance repris` : '');
    const share = (n) => (split.total > 0 ? Math.max(0, n) / split.total * 100 : 0);
    // Pourcentages sur le montant hors TVA, comme le taux de TVA lui-même.
    const ofExcl = (n) => `${FR(split.excl > 0 ? n / split.excl * 100 : 0, 1)} % du hors TVA`;
    const caught = (k) => (catchUp && Math.abs(catchUp[k]) >= 0.5 ? ` · dont ${catchUp[k] > 0 ? '+' : '−'} ${EUR(Math.abs(catchUp[k]))} de rattrapage` : '');
    const rule = { vat: 'TVA facturée − TVA récupérée', social: ofExcl(base.social) + caught('social') + (adv ? back(adv.social) : ''), tax: ofExcl(split.tax) + caught('tax'), fees: 'Pour vos prochains débits' + (adv ? back(adv.fees) : ''), priv: 'Tout ce qui reste' + (adv && adv.social + adv.fees > 0.005 ? `, dont ${EUR(adv.social + adv.fees)} d'avance` : '') };
    const extra = (k) => (!adv ? '' : k === 'priv' ? adv.social + adv.fees : adv[k] || 0);
    const more = (k) => (extra(k) > 0.005 ? `<div class="flex justify-between gap-3 py-1 font-semibold"><span>${k === 'priv' ? 'Avance récupérée, en plus' : 'Avance reprise vers le compte privé'}</span><span class="tabular-nums whitespace-nowrap">${k === 'priv' ? '+' : '−'} ${EUR(extra(k))}</span></div><div class="flex justify-between gap-3 py-1 font-semibold"><span>${k === 'priv' ? 'À verser sur le compte privé' : 'À mettre de côté ce mois'}</span><span class="tabular-nums whitespace-nowrap">${EUR(split[k])}</span></div>` : '');
    const bar = ACCOUNTS.filter((c) => split[c.key] > 0).map((c) => `<span style="flex:${share(split[c.key])} 1 0;background:${c.color}" title="${c.name} : ${EUR(split[c.key])}"></span>`).join('');
    const rows = ACCOUNTS.map((c) => {
      const n = split[c.key], out = copy && c.key !== 'fees' && n > 0;
      const head = `<span class="acc-mark" style="background:${c.color}"></span>
        <span class="flex-1 min-w-0"><span class="block font-medium text-sm">${c.name}</span><span class="block text-xs text-zinc-500" data-rule>${rule[c.key]}</span></span>
        <span class="acc-amount">${EUR(n)}</span>`;
      if (rules) return `<details class="acc-row" data-account="${c.key}"><summary>${head}<span class="acc-chev">${icon('chevron-right')}</span></summary><div class="acc-steps" data-rules="${c.key}">${rules[c.key]}${more(c.key)}</div></details>`;
      return `<div class="acc-row" data-account="${c.key}"><div class="acc-line">${head}${out ? `<button type="button" class="btn btn-secondary h-8 px-2.5 text-xs" data-copy="${n.toFixed(2).replace('.', ',')}" aria-label="Copier le montant pour ${c.name}">${icon('copy')}Copier</button>` : copy ? `<span class="w-[5.25rem] text-xs text-zinc-500 text-center">${c.key === 'fees' && n > 0 ? 'à laisser' : ''}</span>` : ''}</div></div>`;
    }).join('');
    return `<div class="acc-bar" role="img" aria-label="Répartition entre vos comptes, détaillée ci-dessous">${bar}</div><div class="acc-list">${rows}</div>`;
  }
  const lifeBox = (id, title, live, detail) => `<div class="mt-4 rounded-xl px-5 py-4 ${live >= 0 ? 'bg-emerald-50 text-emerald-900' : 'bg-amber-50 text-amber-900'}">
      <div class="text-sm font-medium">${title}</div><div id="${id}" class="text-3xl font-semibold tabular-nums mt-0.5">${EUR(live)}</div><div class="text-xs mt-1">${detail}</div></div>`;

  function renderSimulation() {
    const box = $('#m-result');
    const sim = simulate();
    $('#m-save').disabled = !sim;
    if (!sim) { box.innerHTML = '<p class="text-sm text-zinc-500 py-4">Indiquez le montant reçu, TVA comprise : la répartition s\'affiche ici.</p>'; return; }
    const { split: s, ctx } = sim;
    const live = sim.before + s.priv - ctx.costs.priv;
    box.innerHTML = `<p class="text-sm font-medium mb-2">Répartissez ces ${EUR(s.total)} ainsi :</p>${accountRows(s, { copy: true })}
      ${s.vatBack ? `<p class="text-xs text-zinc-500 mt-2">TVA : ${EUR(s.vat + s.vatBack)} facturés, moins ${EUR(s.vatBack)} récupérables sur vos frais.</p>` : ''}
      ${!s.fees && ctx.costs.pro ? '<p class="text-xs text-zinc-500 mt-2">Compte pro : les frais de ce mois sont déjà couverts par un versement précédent.</p>' : ''}
      ${lifeBox('m-live', `Pour vivre en ${MONTHS[Number(sim.day.slice(5, 7)) - 1].toLowerCase()}`, live, `${sim.before ? `${EUR(sim.before)} déjà virés + ` : ''}${EUR(s.priv)} sur le compte privé − ${EUR(ctx.costs.priv)} de frais privés`)}
      ${ctx.scale.exact ? '' : `<p class="text-xs text-amber-800 mt-2">Barèmes ${sim.day.slice(0, 4)} pas encore intégrés : calcul fait avec ceux de ${ctx.scale.year}.</p>`}
      ${ctx.planned ? '' : '<p class="text-xs text-amber-800 mt-2">Chiffre d\'affaires annuel inconnu : indiquez-le dans « Ma situation », sinon l\'impôt est sous-estimé.</p>'}`;
  }

  function renderMonth() {
    const list = M.receipts.filter((r) => r.day.startsWith(monthKey()));
    $('#m-receipts').innerHTML = list.length ? list.map((r) => `<div class="row !px-0" data-id="${esc(r.id)}">
        <div class="flex-1 min-w-0"><div class="truncate text-sm">${esc(r.label || 'Versement')}</div>
        <div class="text-xs text-zinc-500">Reçu le ${day(r.day)}${r.split.priv != null ? ` · ${EUR(r.split.priv)} pour vous` : ''}</div>
        <label class="inline-flex items-center gap-2 mt-1 text-xs text-zinc-600 cursor-pointer"><input type="checkbox" class="pick" data-done ${r.done ? 'checked' : ''}> Virements faits</label></div>
        <div class="text-sm font-medium tabular-nums">${EUR(r.amount)}</div>
        <button class="btn-icon-sm hover:text-red-600" data-del aria-label="Supprimer">${icon('trash')}</button></div>`).join('')
      : '<p class="text-sm text-zinc-500 py-2">Aucun versement ce mois.</p>';
    $$('#m-receipts [data-id]').forEach((row) => {
      const r = M.receipts.find((x) => x.id === row.dataset.id);
      $('[data-done]', row).addEventListener('change', (ev) => background(fs.updateDoc(fs.doc(fs.db, 'kopek_receipts', r.id), { done: ev.target.checked }), 'Enregistrement impossible'));
      $('[data-del]', row).addEventListener('click', () => remove('kopek_receipts', r, 'Versement'));
    });
  }

  /** Projection : une facture par client et par mois (par compte pour Nessy). */
  /** Le calcul de chaque compte, étape par étape, avec les chiffres de l'utilisateur. */
  function rulesFor(ctx, y, t, catchUp = null) {
    const p = M.profile, s = ctx.scale.social, pct = (n) => `${FR(n * 100, 2)} %`, of = (n) => (y.revenue > 0 ? n / y.revenue : 0);
    const step = (label, value, strong) => `<div class="flex justify-between gap-3 py-1 ${strong ? 'font-semibold border-t border-zinc-200 mt-1 pt-2' : ''}"><span class="min-w-0">${label}</span><span class="tabular-nums whitespace-nowrap">${value}</span></div>`;
    const vatDue = t.total - t.excl, back = vatDue - t.vat, year = (n) => EUR(n, 0);
    const base = p.status === 'complementaire' ? y.net : Math.max(y.net, s.minIncome);
    const exempt = p.status === 'complementaire' && y.net < s.sideThreshold;
    const low = Math.min(base, s.cap1), high = Math.max(0, Math.min(base, s.cap2) - s.cap1), dues = low * s.rate1 + high * s.rate2;
    const other = Math.max(0, Number(p.otherIncome) || 0), tx = taxSteps(y.net + other, p, ctx.scale);
    const month = (n, v, k) => {
      const c = catchUp ? catchUp[k] : 0;
      if (Math.abs(c) < 0.5) return step(`Ce mois : ${EUR(t.excl)} hors TVA × ${pct(of(n))}`, EUR(v), true);
      return step(`Ce mois : ${EUR(t.excl)} hors TVA × ${pct(of(n))}`, EUR(v - c), true)
        + step(`Rattrapage : l'estimation de l'année est passée de ${year(ctx.prior.revenue)} à ${year(y.revenue)}, sur ${EUR(ctx.prior.excl, 0)} déjà facturés`, `${c > 0 ? '+' : '−'} ${EUR(Math.abs(c))}`)
        + step('À mettre de côté ce mois', EUR(v), true);
    };
    return {
      vat: step(`TVA facturée à vos clients, sur ${EUR(t.excl)} hors TVA`, EUR(vatDue)) + step('TVA récupérée sur vos frais pro', `− ${EUR(back)}`) + step('À mettre de côté', EUR(t.vat), true),
      social: `<p class="text-xs text-zinc-500 mb-1">Elles se calculent sur votre revenu de l'année, pas sur une facture.</p>`
        + step(`Chiffre d'affaires annuel hors TVA, ${p.revenue ? 'votre prévision' : 'estimé par Kopek'}`, year(y.revenue)) + step('Frais déductibles', `− ${year(ctx.costs.deductibleYear)}`) + step('Cotisations elles-mêmes, déductibles', `− ${year(y.social)}`) + step('Revenu net de l\'année', year(y.net), true)
        + (exempt ? step(`Sous ${EUR(s.sideThreshold)} en complémentaire : rien à payer`, year(0))
          : (base > y.net ? step('Revenu minimum légal pris comme base', year(base)) : '') + step(`${year(low)} × ${pct(s.rate1)}`, year(low * s.rate1)) + (high ? step(`${year(high)} × ${pct(s.rate2)}`, year(high * s.rate2)) : '') + step(`Frais de la caisse sociale, ${pct((Number(p.socialFee) || 0) / 100)}`, `+ ${year(y.social - dues)}`))
        + step(`Cotisations de l'année, soit ${pct(of(y.social))} du chiffre d'affaires`, year(y.social), true) + month(y.social, t.social, 'social'),
      tax: `<p class="text-xs text-zinc-500 mb-1">Par tranches, sur votre revenu net de l'année : ${year(y.net)}${other ? `, plus ${year(other)} d'autres revenus` : ''}.</p>`
        + tx.steps.map((x) => step(`De ${year(x.from)} à ${year(x.to)} : ${FR(x.rate * 100, 0)} %`, year(x.tax))).join('') + step('Réduction pour la part non imposée', `− ${year(tx.exemption)}`) + step(`Taxe communale, ${pct((Number(p.communal) || 0) / 100)}`, `+ ${year(tx.communal)}`)
        + (other ? step('Impôt déjà dû sur vos autres revenus', `− ${year(tx.total - y.tax)}`) : '') + step(`Impôt de l'année, soit ${pct(of(y.tax))} du chiffre d'affaires`, year(y.tax), true) + month(y.tax, t.tax, 'tax'),
      fees: M.expenses.filter((x) => (x.car || Number(x.pro) > 0) && (x.period !== 'once' || x.day.startsWith(monthKey()))).map((x) => step(esc(x.name), EUR(expenseMonthly(x, p, ctx.car.pct).paid))).join('') + step('À laisser sur le compte', EUR(t.fees), true),
      priv: step('Reçu, TVA comprise', EUR(t.total)) + step('TVA, cotisations, impôts et frais pro', `− ${EUR(t.total - t.priv)}`) + step('Pour vous', EUR(t.priv), true),
    };
  }

  /** Ce que l'avance change ce mois : proposition, débits datés gardés, reprise déjà notée. */
  function advanceState(car, t) {
    const dated = M.expenses.filter((x) => (x.car || Number(x.pro) > 0) && x.period !== 'once').map((x) => ({ ...x, paid: expenseMonthly(x, M.profile, car.pct).paid }));
    const sum = (l) => l.reduce((s, x) => s + x.paid, 0);
    const p = advancePlan(M.advance, t, sum(dated), sum(dated));
    const mine = (M.advance?.takes || []).filter((x) => x.month === monthKey());
    const took = { social: mine.reduce((s, x) => s + (x.social || 0), 0), fees: mine.reduce((s, x) => s + (x.fees || 0), 0) };
    const taken = took.social + took.fees;
    return { p, soon: dated, sum, taken, adv: !M.advance ? null : taken > 0.005 ? took : p.amount > 0.005 ? p.take : null };
  }
  /** Avance personnelle : ce que les comptes peuvent rendre ce mois, et la suite. */
  function advanceBox(car, t, live) {
    const a = M.advance;
    if (!a) return `<section class="panel p-5"><h2 class="font-semibold">Avance à récupérer</h2>
      <p class="text-sm text-zinc-500 mt-1">Vous avez payé des cotisations ou des frais pro avec votre compte privé ? Kopek calcule combien reprendre chaque mois.</p>
      <button type="button" class="btn btn-secondary mt-3" id="m-advance">Encoder une avance</button></section>`;
    const { p, soon, sum, taken } = advanceState(car, t);
    const row = (label, value, note) => `<div class="flex justify-between gap-3 text-sm py-1.5"><span class="min-w-0">${label}${note ? `<span class="block text-xs text-zinc-500">${note}</span>` : ''}</span><span class="tabular-nums whitespace-nowrap font-medium">${value}</span></div>`;
    const pct = p.total > 0 ? Math.min(100, (1 - p.remaining / p.total) * 100) : 0;
    const head = `<section id="m-advance-box" class="panel p-5"><div class="flex items-baseline justify-between gap-3"><h2 class="font-semibold">Avance à récupérer</h2><span class="text-lg font-semibold tabular-nums whitespace-nowrap">${EUR(p.remaining)}</span></div>
      <p class="text-xs text-zinc-500 tabular-nums mt-0.5">${EUR(p.total - p.remaining)} récupérés sur ${EUR(p.total)}</p>
      <div class="h-1.5 rounded-full bg-zinc-100 mt-2 mb-3 overflow-hidden" role="img" aria-label="Part déjà récupérée"><div class="h-full rounded-full bg-emerald-500" style="width:${pct}%"></div></div>`;
    const foot = `<div class="flex flex-wrap gap-2 mt-3"><button type="button" class="btn btn-ghost -ml-3" id="m-advance">Modifier</button></div></section>`;
    if (p.remaining < 0.005) return `${head}<p class="text-sm text-emerald-800">Tout est récupéré. Suivez simplement la répartition du mois.</p>${foot}`;
    if (taken > 0.005) return `${head}${row('Récupéré ce mois', EUR(taken))}<p class="text-xs text-zinc-500 mt-1">Le solde sera proposé le mois prochain.</p>
      <div class="flex flex-wrap gap-2 mt-3"><button type="button" class="btn btn-ghost -ml-3" id="m-advance">Modifier</button><button type="button" class="btn btn-ghost" id="m-advance-undo">Annuler la reprise du mois</button></div></section>`;
    const n = p.schedule.length, last = new Date(STATE.year, STATE.month + n - 1, 1);
    const plan = p.stuck ? `Le reste de vos frais avancés sert de fonds de roulement : votre compte pro paie un mois de frais avant le paiement de vos clients. Reprenez-le quand son solde dépasse votre réserve (${EUR(sum(soon))}), en corrigeant le montant ci-dessous.`
      : n <= 1 ? 'Tout peut être repris ce mois.'
      : `Lissé sur ${n} mois : ${p.schedule.map((v) => EUR(v, 0)).join(' · ')}. Soldé en ${MONTHS[last.getMonth()].toLowerCase()} ${last.getFullYear()}, si vos mois se ressemblent.`;
    return `${head}<div class="text-sm font-medium">À reprendre ce mois</div>
      ${p.take.social > 0.005 ? row('Du compte cotisations', EUR(p.take.social), 'Cotisations déjà payées par votre compte privé') : ''}
      ${p.take.fees > 0.005 ? row('Du compte pro', EUR(p.take.fees), soon.length ? `Après ${EUR(sum(soon))} gardés pour vos frais fixes du mois à venir` : 'Frais déjà payés par votre compte privé') : ''}
      ${p.amount > 0.005 ? `<div class="flex justify-between gap-3 py-2 mt-1 border-t border-zinc-100 font-semibold"><span>Vers votre compte privé, en tout</span><span id="m-advance-total" class="tabular-nums whitespace-nowrap">${EUR(live + p.amount)}</span></div>
        <p class="text-xs text-zinc-500">${EUR(live)} pour vivre + ${EUR(p.amount)} d'avance. La répartition « Où va l'argent » en tient déjà compte.</p>` : '<p class="text-sm text-zinc-500 py-1">Rien à reprendre ce mois : les comptes doivent garder leur argent.</p>'}
      ${p.amount > 0.005 ? '' : `<div class="flex items-end gap-2 mt-3"><div class="flex-1 min-w-0"><label for="m-advance-amount" class="field-label">Montant repris (€)</label><input id="m-advance-amount" class="field" type="text" inputmode="decimal" autocomplete="off" data-social="${p.left.social}" data-fees="${p.left.fees}" /></div><button type="button" class="btn btn-secondary" id="m-advance-take">C'est repris</button></div>`}
      <p class="text-xs text-zinc-500 mt-2">${plan}</p>
      ${p.amount > 0.005 ? `<div class="flex items-end gap-2 mt-3"><div class="flex-1 min-w-0"><label for="m-advance-amount" class="field-label">Montant repris (€)</label><input id="m-advance-amount" class="field" type="text" inputmode="decimal" autocomplete="off" value="${amountInput(Math.round(p.amount * 100) / 100)}" data-social="${p.left.social}" data-fees="${p.left.fees}" /></div><button type="button" class="btn btn-primary" id="m-advance-take">C'est repris</button></div>` : ''}
      ${foot}`;
  }
  function openAdvance() {
    const a = M.advance;
    $('#a-social').value = amountInput(a?.social || ''); $('#a-fees').value = amountInput(a?.fees || '');
    $('#a-delete').classList.toggle('hidden', !a);
    openModal('#advance-modal', '#a-social');
  }
  function submitAdvance(e) {
    e.preventDefault();
    const social = parseAmount($('#a-social').value) || 0, fees = parseAmount($('#a-fees').value) || 0;
    if (!(social + fees > 0)) { toast('Indiquez au moins un montant'); return; }
    saveFinance({ advance: { social, fees, takes: M.advance?.takes || [] } });
    closeModals(); toast('Avance enregistrée');
  }
  function takeAdvance() {
    const el = $('#m-advance-amount'), amount = parseAmount(el.value), ls = Number(el.dataset.social), lf = Number(el.dataset.fees);
    if (!(amount > 0)) { toast('Indiquez le montant repris'); return; }
    const social = Math.min(amount, ls), fees = Math.min(amount - social, lf), before = M.advance;
    saveFinance({ advance: { ...before, takes: [...(before.takes || []), { month: monthKey(), social, fees }] } });
    toast(`${EUR(social + fees)} repris`, { label: 'Annuler', run: () => saveFinance({ advance: before }) });
  }

  /** Réserve du compte pro : les débits tombent souvent avant le paiement des clients. */
  const USUAL = ['Leasing voiture', 'Internet + télévision', 'Comptable', 'RC pro', 'Téléphone', 'Carburant'];
  function reserveBox(car, fees) {
    const fixed = M.expenses.filter((x) => (x.car || Number(x.pro) > 0) && x.period !== 'once').map((x) => ({ ...x, paid: expenseMonthly(x, M.profile, car.pct).paid })).sort((a, b) => b.paid - a.paid);
    const reserve = fixed.reduce((s, x) => s + x.paid, 0), once = fees - reserve;
    if (!fixed.length) return '';
    const row = (label, value, cls = '') => `<div class="flex justify-between gap-3 text-sm py-1 ${cls}"><span class="min-w-0">${label}</span><span class="tabular-nums whitespace-nowrap">${value}</span></div>`;
    return `<section id="m-reserve" class="panel p-5"><div class="flex items-baseline justify-between gap-3"><h2 class="font-semibold">Réserve du compte pro</h2><span class="text-lg font-semibold tabular-nums whitespace-nowrap">${EUR(reserve)}</span></div>
      <p class="text-xs text-zinc-500 mt-1 mb-2">Un mois de frais fixes d'avance, à verser une seule fois : vos débits passent même si vos clients n'ont pas encore payé.</p>
      ${fixed.map((x) => row(`${esc(x.name)}${x.dueDay ? ` · le ${x.dueDay}` : ''}`, EUR(x.paid))).join('')}
      ${once > 0.005 ? `<p class="text-xs text-zinc-500 mt-1">Hors frais ponctuels du mois (${EUR(once)}).</p>` : ''}
      <button type="button" class="btn btn-secondary mt-3" id="m-configure">Mettre à jour mes frais fixes</button></section>`;
  }

  function openReceipt(row) {
    $('#m-amount').value = row ? amountInput(Math.round(row.total * 100) / 100) : ''; $('#m-vat').value = String(row ? row.vatRate : 21); $('#m-day').value = today();
    $('#m-label').value = row ? `${row.name} · ${MONTHS[STATE.month].toLowerCase()} ${STATE.year}` : '';
    M.source = row ? row.key : null;
    renderSimulation();
    openModal('#receipt-modal', row ? null : '#m-amount');
  }

  function renderPlan() {
    const forecast = M.mode === 'forecast';
    $('#m-period').textContent = `${MONTHS[STATE.month]} ${STATE.year}`;
    $$('[data-mode]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.mode === M.mode)));
    const ctx = context(monthKey()), y = ctx.at(), plan = planMonth(h.monthInvoices(forecast), y, ctx.costs, ctx.prior), t = plan.totals;
    const adv = plan.rows.length ? advanceState(ctx.car, t).adv : null, back = adv ? adv.social + adv.fees : 0;
    const other = '<button type="button" class="btn btn-ghost -ml-3 mt-2" id="m-other">' + icon('plus') + 'Autre versement</button>';
    const receipts = '<h3 class="text-sm font-medium mt-4">Versements reçus</h3><div id="m-receipts"></div>';
    if (!plan.rows.length) {
      $('#m-plan').innerHTML = `<section class="panel p-5"><p class="text-sm text-zinc-500">${forecast ? 'Pas encore assez de prestations pour simuler ce mois.' : 'Aucune prestation encodée ce mois.'}</p>${other}${receipts}</section>`;
    } else {
      const cells = (r) => `<div class="grid grid-cols-3 gap-x-3 gap-y-2 mt-2">${ACCOUNTS.map((c) => `<div class="min-w-0"><div class="text-xs text-zinc-500 truncate"><span class="dot mr-1" style="background:${c.color}"></span>${c.short}</div><div class="text-sm tabular-nums whitespace-nowrap">${EUR(r[c.key])}</div></div>`).join('')}</div>`;
      const got = (r) => M.receipts.some((x) => x.source === r.key);
      const invoices = plan.rows.map((r, i) => {
        const tag = got(r) ? '<span class="tag bg-emerald-50 text-emerald-800">Reçu</span>' : r.invoiced ? '<span class="tag tag-blue">Facturé</span>' : `<span class="tag">${forecast && r.scaled ? 'Prévision' : 'À facturer'}</span>`;
        return `<div class="py-3 border-b border-zinc-100 last:border-b-0"><div class="flex items-center gap-2"><span class="dot" style="background:${r.color}"></span><span class="font-medium truncate">${esc(r.name)}</span>${tag}
          <span class="ml-auto font-semibold tabular-nums whitespace-nowrap">${EUR(r.total)}</span></div>
          <div class="flex items-start gap-3 mt-1"><details class="flex-1 min-w-0 text-xs text-zinc-500"><summary class="cursor-pointer py-1">Répartition</summary>${cells(r)}</details>
          ${got(r) ? '' : `<button type="button" class="btn btn-secondary h-8 px-2.5 text-xs" data-got="${i}">J'ai reçu</button>`}</div></div>`;
      }).join('');
      const received = M.receipts.filter((r) => r.day.startsWith(monthKey())).reduce((s, r) => s + r.amount, 0);
      const label = plan.rows[0].typical ? 'Simulation, d\'après vos derniers mois' : forecast ? 'Vous devriez recevoir' : 'À recevoir, déjà encodé';
      $('#m-plan').innerHTML = `<div class="grid grid-cols-1 lg:grid-cols-5 gap-6 items-start">
        <section class="panel p-5 lg:col-span-3">
          <div class="grid grid-cols-2 gap-3">
            <div class="min-w-0 py-3"><div class="text-sm text-zinc-500">${label}</div><div class="hero-num">${EUR(t.total)}</div><div class="text-xs text-zinc-500">${EUR(t.excl)} hors TVA</div></div>
            <div class="min-w-0 rounded-xl px-4 py-3 ${plan.live >= 0 ? 'bg-emerald-50 text-emerald-900' : 'bg-amber-50 text-amber-900'}"><div class="text-sm font-medium">Pour vivre</div><div id="m-plan-live" class="hero-num">${EUR(plan.live)}</div>
              <div class="text-xs">${ctx.costs.priv ? `après ${EUR(ctx.costs.priv)} de frais privés` : 'une fois tout mis de côté'}</div>${back > 0.005 ? `<div class="text-xs font-medium mt-1">+ ${EUR(back)} d'avance récupérée</div>` : ''}</div>
          </div>
          <h2 class="font-semibold mt-6 mb-3">Où va l'argent</h2>
          <div id="m-rules">${accountRows(t, { rules: rulesFor(ctx, y, t, plan.catchUp), adv, catchUp: plan.catchUp })}</div>
          <p class="text-xs text-zinc-500 mt-3">Touchez un compte pour voir son calcul. Estimation à valider avec votre comptable · barèmes ${ctx.scale.year} : <a class="underline" href="https://fin.belgium.be/en/private-individuals/tax-return/income/tax-rates" target="_blank" rel="noopener">SPF Finances</a>, <a class="underline" href="https://www.inasti.be/fr/faq/combien-de-cotisations-sociales-dois-je-payer" target="_blank" rel="noopener">INASTI</a>.</p>
        </section>
        <div class="lg:col-span-2 space-y-6">
          <section class="panel p-5"><h2 class="font-semibold">Factures du mois</h2><p class="text-xs text-zinc-500 tabular-nums mt-0.5">${EUR(received)} reçus sur ${EUR(t.total)}</p>
            <div class="h-1.5 rounded-full bg-zinc-100 mt-2 overflow-hidden" role="img" aria-label="Part déjà reçue"><div class="h-full rounded-full bg-emerald-500" style="width:${t.total > 0 ? Math.min(100, received / t.total * 100) : 0}%"></div></div>
            <div class="mt-1">${invoices}</div>${other}${receipts}
          </section>
          ${advanceBox(ctx.car, t, plan.live)}
          ${reserveBox(ctx.car, t.fees)}
        </div></div>`;
    }
    $('#m-other').addEventListener('click', () => openReceipt(null));
    $('#m-advance')?.addEventListener('click', openAdvance);
    $('#m-advance-take')?.addEventListener('click', takeAdvance);
    $('#m-advance-undo')?.addEventListener('click', () => saveFinance({ advance: { ...M.advance, takes: M.advance.takes.filter((x) => x.month !== monthKey()) } }));
    $('#m-configure')?.addEventListener('click', () => openConfig({ communal: null, tripDays: null, tripKm: null, expenses: USUAL.map((name) => ({ name, amount: null, dueDay: null })) }));
    $$('[data-got]').forEach((b) => b.addEventListener('click', () => openReceipt(plan.rows[Number(b.dataset.got)])));
  }

  function renderExpenses() {
    const { car, costs } = context(monthKey());
    const row = (x) => {
      const m = expenseMonthly(x, M.profile, car.pct);
      const pro = x.car ? (car.source === 'none' ? 'voiture, km totaux à indiquer' : `voiture, ${FR(car.pct, 0)} % pro`) : Number(x.pro) ? `${FR(x.pro, 0)} % pro` : 'privé';
      return `<button type="button" class="row !px-0 w-full text-left hover:bg-zinc-50" data-expense="${esc(x.id)}">
        <span class="flex-1 min-w-0"><span class="block truncate text-sm">${esc(x.name)}</span><span class="block text-xs text-zinc-500">${pro}${m.vatBack ? ` · TVA récupérable ${EUR(m.vatBack)}` : ''}${x.period === 'month' ? (x.dueDay ? ` · débité le ${x.dueDay}` : '') : x.period === 'once' ? ` · ${day(x.day)}` : ` · ${EUR(x.amount)} ${PERIODS[x.period]}`}</span></span>
        <span class="text-sm font-medium tabular-nums">${EUR(m.paid)}</span></button>`;
    };
    const once = M.expenses.filter((x) => x.period === 'once' && x.day.startsWith(monthKey())).sort((a, b) => a.day.localeCompare(b.day));
    const month = `${MONTHS[STATE.month].toLowerCase()} ${STATE.year}`;
    $('#m-expenses').innerHTML = M.expenses.filter((x) => x.period !== 'once').map(row).join('')
      + `<h3 class="text-sm font-medium mt-4">Ponctuels · ${month}</h3>${once.length ? once.map(row).join('') : '<p class="text-sm text-zinc-500 py-2">Aucun ce mois.</p>'}`
      + (M.expenses.length ? line(`Total de ${month}`.replace(/ de ([ao])/, ' d\'$1'), EUR(costs.paid), '', 'text-sm font-semibold') : '');
    const left = EXPENSE_TYPES.filter((t) => !t.once && !t.hidden && !M.expenses.some((x) => expenseType(x.name) === t));
    $('#m-suggest').innerHTML = left.map((t) => `<button type="button" class="chip !h-8 px-3 text-xs" data-suggest="${esc(t.name)}">+ ${esc(t.name)}</button>`).join('');
    $$('[data-expense]').forEach((b) => b.addEventListener('click', () => openExpense(M.expenses.find((x) => x.id === b.dataset.expense))));
    $$('[data-suggest]').forEach((b) => b.addEventListener('click', () => {
      const { name, vatRate, car: isCar, pro } = expenseType(b.dataset.suggest);
      openExpense({ name, vatRate, car: !!isCar, pro });
    }));
  }

  function renderTrips() {
    const { car } = context(monthKey());
    const list = M.trips.filter((t) => t.day.startsWith(monthKey()));
    const usual = !list.length && routineKm(M.profile) > 0;
    const pro = usual ? routineKm(M.profile) / 12 : list.reduce((s, t) => s + t.km, 0), all = Number(carMonths()[monthKey()]) || 0;
    $('#m-km-title').textContent = `Voiture · ${MONTHS[STATE.month].toLowerCase()} ${STATE.year}`;
    $('#m-km-pro').textContent = `${usual ? '≈ ' : ''}${FR(pro, usual || !(pro % 1) ? 0 : 1)} km`;
    if (document.activeElement !== $('#m-km-total')) $('#m-km-total').value = amountInput(all || '');
    renderBmw();
    $('#m-km-share').textContent = all ? `${FR(Math.min(100, pro / all * 100), 0)} %` : car.source === 'routine' ? `${FR(car.pct, 0)} %` : '—';
    $('#m-km-note').textContent = all && pro > all ? 'Vos km professionnels dépassent les km totaux : vérifiez les deux chiffres.'
      : car.source === 'km' ? `Vos frais de voiture comptent pour ${FR(car.pct, 0)} % professionnels${car.months > 1 ? `, sur ${car.months} mois connus` : ''}.${all ? '' : ' Ajoutez les km totaux de ce mois pour affiner.'}`
        : car.source === 'routine' ? `Calcul automatique : ${FR(M.profile.tripDays, M.profile.tripDays % 1 ? 1 : 0)} trajets de ${FR(M.profile.tripKm, 0)} km par semaine, ${FR(M.profile.tripWeeks, 0)} semaines, sur ${FR(car.totalKm, 0)} km par an. Les km totaux du mois sont facultatifs.`
        : car.source === 'estimate' ? `En attendant vos km totaux, Kopek utilise votre estimation : ${FR(car.pct, 0)} %.`
          : 'Indiquez tous les km roulés ce mois, privé compris : Kopek en déduit la part professionnelle du leasing et des autres frais de voiture.';
    $('#m-trips').innerHTML = list.map((t) => `<div class="row !px-0 !py-2" data-trip="${esc(t.id)}"><div class="flex-1 min-w-0 text-sm truncate">${esc(t.purpose)}<span class="text-xs text-zinc-500"> · ${day(t.day)}</span></div>
      <div class="text-sm tabular-nums">${FR(t.km, t.km % 1 ? 1 : 0)} km</div><button class="btn-icon-sm hover:text-red-600" data-del aria-label="Supprimer">${icon('trash')}</button></div>`).join('');
    $$('[data-trip]').forEach((row) => $('[data-del]', row).addEventListener('click', () => remove('kopek_trips', M.trips.find((t) => t.id === row.dataset.trip), 'Trajet')));
  }

  /** Voiture connectée (BMW CarData) : connexion, compteur relevé chaque heure, trajets du mois. */
  function renderBmw() {
    const b = M.bmw, box = $('#m-bmw');
    const when = (v) => new Date(v).toLocaleString('fr-BE', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    const pending = b?.connect && new Date(b.connect.expiresAt) > new Date();
    if (pending) {
      box.innerHTML = `<div class="rounded-2xl bg-sky-50 px-4 py-3 text-sm"><div class="font-medium">Validez la connexion chez BMW</div>
        <p class="text-xs text-zinc-600 mt-1">Ouvrez la page BMW, connectez-vous et entrez ce code. Valable jusqu'à ${new Date(b.connect.expiresAt).toLocaleTimeString('fr-BE', { hour: '2-digit', minute: '2-digit' })}.</p>
        <div class="flex flex-wrap items-center gap-2 mt-2"><code id="m-bmw-code" class="px-3 py-1.5 rounded-lg bg-white text-lg font-semibold tracking-widest">${esc(b.connect.code)}</code>
          <button type="button" class="btn btn-secondary" data-copy="${esc(b.connect.code)}">Copier</button><a class="btn btn-primary" href="${esc(b.connect.url)}" target="_blank" rel="noopener">Ouvrir BMW</a></div></div>`;
      $('[data-copy]', box).addEventListener('click', (ev) => copyText(b.connect.code, ev.currentTarget));
      return;
    }
    if (!b?.connected) {
      box.innerHTML = `<div class="flex flex-wrap items-center justify-between gap-2 rounded-2xl px-4 py-3" style="background:#eef5fa"><span class="text-sm min-w-0">${b?.error ? esc(b.error) : M.bmwWait ? 'Connexion en cours : le code BMW arrive dans une minute…' : 'Une BMW ? Kopek peut relever le compteur et vos trajets tout seul.'}</span>
        <button type="button" class="btn btn-secondary" id="m-bmw-connect">${icon('car')}${b?.error ? 'Reconnecter' : 'Connecter ma BMW'}</button></div>`;
      $('#m-bmw-connect').addEventListener('click', () => { $('#b-client').value = b?.setup?.clientId || ''; openModal('#bmw-modal', '#b-client'); });
      return;
    }
    M.bmwWait = false;
    const mk = monthKey(), days = Object.keys(b.days || {}).filter((k) => k.startsWith(mk)).sort();
    const since = days.length ? b.days[days[days.length - 1]] - (odometerMonths(b.days)[mk] != null ? b.days[days[days.length - 1]] - odometerMonths(b.days)[mk] : b.days[days[0]]) : 0;
    const trips = (b.trips || []).filter((t) => inputDate(new Date(t.end)) .startsWith(mk)).sort((x, y) => y.end.localeCompare(x.end));
    const counted = (t) => M.trips.find((x) => x.bmwEnd === t.end);
    box.innerHTML = `<div class="rounded-2xl px-4 py-3" style="background:#eef5fa"><div class="flex items-baseline justify-between gap-3"><span class="text-sm font-medium inline-flex items-center gap-2">${icon('car')}Compteur BMW</span><span class="font-semibold tabular-nums">${b.odometer != null ? `${FR(b.odometer, 0)} km` : '—'}</span></div>
        <p class="text-xs text-zinc-600 mt-0.5">${b.readAt ? `Relevé le ${when(b.readAt)}` : 'Premier relevé en cours'}${days.length ? ` · ${FR(since, 0)} km roulés ce mois${odometerMonths(b.days)[mk] == null ? ` depuis le ${day(days[0])}` : ''}` : ''}</p>
        ${b.error ? `<p class="text-xs text-amber-800 mt-1">${esc(b.error)}</p>` : ''}</div>
      ${trips.length ? `<h3 class="text-sm font-medium mt-4">Trajets relevés ce mois</h3><p class="text-xs text-zinc-500">Touchez « Pro » pour compter un trajet comme professionnel.</p>` : ''}
      ${trips.map((t, i) => `<div class="row !px-0 !py-2"><div class="flex-1 min-w-0 text-sm">${when(t.end)}${t.lat != null ? ` · <a class="underline text-zinc-500" href="https://www.openstreetmap.org/?mlat=${t.lat}&mlon=${t.lon}#map=15/${t.lat}/${t.lon}" target="_blank" rel="noopener">arrivée</a>` : ''}</div>
        <div class="text-sm tabular-nums">${FR(t.km, 1)} km</div>${counted(t) ? '<span class="tag bg-emerald-50 text-emerald-800">Pro</span>' : `<button type="button" class="btn btn-secondary h-8 px-3 text-xs" data-bmw-pro="${i}">Pro</button>`}</div>`).join('')}`;
    $$('[data-bmw-pro]', box).forEach((btn) => btn.addEventListener('click', () => {
      const t = trips[Number(btn.dataset.bmwPro)];
      add('kopek_trips', { day: inputDate(new Date(t.end)), km: t.km, purpose: 'Trajet relevé par la BMW', bmwEnd: t.end });
      toast('Trajet compté comme professionnel');
    }));
  }
  function submitBmw(e) {
    e.preventDefault();
    const clientId = $('#b-client').value.trim();
    if (!/^[0-9a-f-]{30,40}$/i.test(clientId)) { toast('Collez l\'identifiant client affiché par BMW'); return; }
    const saved = fs.setDoc(fs.doc(fs.db, 'kopek_car', uid()), { userId: uid(), setup: { clientId }, error: null, connect: null }, { merge: true });
    closeModals();
    // La tâche lit l'identifiant dans la base : on attend qu'il y soit avant de la lancer.
    saved.then(() => h.launchWorkflow('bmw-sync.yml', { mode: 'Connexion' }, () => { M.bmwWait = true; render(); toast('Connexion lancée : le code BMW arrive dans une minute'); }), (err) => showError('Enregistrement impossible', err));
  }

  function renderYear() {
    const ctx = context(monthKey()), y = ctx.at();
    $('#m-year').innerHTML = `<div class="text-sm">
      ${line('Chiffre d\'affaires HTVA', EUR(y.revenue, 0), M.profile.revenue ? 'Votre prévision' : 'Estimé depuis vos prestations Kopek')}
      ${line('Frais déductibles', `− ${EUR(ctx.costs.deductibleYear, 0)}`)}${line('Cotisations sociales', EUR(y.social, 0))}${line('Impôts', EUR(y.tax, 0), `Barème des revenus ${ctx.scale.year}`)}
      ${line('Reste, avant vos frais privés', EUR(y.revenue - ctx.costs.deductibleYear - y.social - y.tax, 0), 'Sur l\'année, hors TVA', 'font-semibold')}</div>
      <p class="text-xs text-zinc-500 mt-3">${M.profile.status === 'complementaire' ? 'Indépendant à titre complémentaire' : 'Indépendant à titre principal'} · taxe communale ${FR(M.profile.communal, 1)} % · ${FR(M.profile.children, 0)} enfant${M.profile.children > 1 ? 's' : ''} à charge. Modifiable dans « Ma situation ».</p>`;
  }

  function render() {
    $('#view-money').classList.toggle('hidden', STATE.view !== 'money');
    if (STATE.view !== 'money' || !STATE.user) return;
    if (!$('#m-day').value) $('#m-day').value = today();
    if (!$('#t-day').value) $('#t-day').value = today();
    $$('[data-tab]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.tab === M.tab)));
    $$('[data-pane]').forEach((x) => x.classList.toggle('hidden', x.dataset.pane !== M.tab));
    renderPlan(); renderSimulation(); renderMonth(); renderExpenses(); renderTrips(); renderYear();
  }

  // ---------- Fenêtres ----------
  function openExpense(x = {}) {
    M.editing = x.id || null;
    M.touched = false;
    $('#x-title').textContent = x.id ? 'Modifier le frais' : 'Nouveau frais';
    $('#x-name').value = x.name || ''; $('#x-amount').value = amountInput(x.amount); $('#x-period').value = x.period || 'month';
    $('#x-vat').value = String(x.vatRate ?? 21); $('#x-pro').value = amountInput(x.pro); $('#x-car').checked = !!x.car;
    $('#x-basis').value = 'tvac'; $('#x-due').value = x.dueDay || '';
    $('#x-delete').classList.toggle('hidden', !x.id); $('#x-error').classList.add('hidden');
    // Par défaut dans le mois affiché, pour apparaître là où on l'ajoute.
    $('#x-day').value = x.day || (today().startsWith(monthKey()) ? today() : `${monthKey()}-01`);
    refreshExpense();
    openModal('#expense-modal', x.name ? '#x-amount' : '#x-name');
  }
  const gross = (n) => ($('#x-basis').value === 'htva' ? Math.round(n * (100 + Number($('#x-vat').value))) / 100 : n);
  function refreshExpense() {
    $('#x-pro-box').classList.toggle('hidden', $('#x-car').checked);
    $('#x-day-box').classList.toggle('hidden', $('#x-period').value !== 'once');
    $('#x-due-box').classList.toggle('hidden', $('#x-period').value !== 'month');
    const typed = parseAmount($('#x-amount').value), net = $('#x-basis').value === 'htva';
    $('#x-gross').textContent = net && typed > 0 ? `Montant débité : ${EUR(gross(typed))} TVA comprise.` : '';
    $('#x-gross').classList.toggle('hidden', !(net && typed > 0));
    const t = expenseType($('#x-name').value);
    const why = !$('#x-car').checked && t && !t.car ? `Proposé : ${t.pro} %. ${t.why}` : '';
    $('#x-pro-why').textContent = why;
    $('#x-pro-why').classList.toggle('hidden', !why);
  }
  /** Nouveau frais : le nom tapé propose TVA et part pro, tant qu'on n'y a pas touché. */
  function suggestFromName() {
    const t = expenseType($('#x-name').value);
    if (!M.editing && !M.touched) {
      $('#x-pro').value = t && !t.car ? String(t.pro) : '';
      $('#x-vat').value = String(t ? t.vatRate : 21);
      $('#x-car').checked = !!t?.car;
    }
    refreshExpense();
  }
  const fail = (sel, msg) => { $(sel).textContent = msg; $(sel).classList.remove('hidden'); };

  function submitExpense(ev) {
    ev.preventDefault();
    const amount = parseAmount($('#x-amount').value), car = $('#x-car').checked, pro = car ? 0 : parseAmount($('#x-pro').value);
    if (!$('#x-name').value.trim()) return fail('#x-error', 'Donnez un nom à ce frais.');
    if (!(amount > 0)) return fail('#x-error', 'Indiquez le montant payé.');
    if (!(pro >= 0 && pro <= 100)) return fail('#x-error', 'Indiquez la part professionnelle, de 0 (privé) à 100.');
    const period = $('#x-period').value;
    if (period === 'once' && !$('#x-day').value) return fail('#x-error', 'Indiquez la date du paiement.');
    const due = $('#x-due').value.trim(), dueDay = period === 'month' && due ? Number(due) : null;
    if (dueDay != null && !(Number.isInteger(dueDay) && dueDay >= 1 && dueDay <= 31)) return fail('#x-error', 'Jour du débit : un nombre de 1 à 31.');
    const x = { id: M.editing || `x${Date.now().toString(36)}`, name: $('#x-name').value.trim(), amount: gross(amount), period, dueDay, day: period === 'once' ? $('#x-day').value : '', vatRate: Number($('#x-vat').value), pro, car };
    saveFinance({ expenses: M.editing ? M.expenses.map((o) => (o.id === x.id ? x : o)) : [...M.expenses, x] });
    closeModals(); toast('Frais enregistré');
  }

  const NUMS = { 'p-revenue': 'revenue', 'p-other': 'otherIncome', 'p-children': 'children', 'p-communal': 'communal', 'p-fee': 'socialFee', 'p-carpro': 'carPro', 'p-cardeduct': 'carDeduct', 'p-tripdays': 'tripDays', 'p-tripkm': 'tripKm', 'p-tripweeks': 'tripWeeks', 'p-yearkm': 'carYearKm' };
  const NULLABLE = ['revenue', 'carPro', 'carYearKm'];
  function openProfile() {
    const p = M.profile;
    $('#p-status').value = p.status; $('#p-cartype').value = p.carType;
    for (const [id, k] of Object.entries(NUMS)) $(`#${id}`).value = amountInput(p[k]);
    const auto = h.yearlyRevenue();
    $('#p-revenue').placeholder = auto ? `Automatique : ${FR(auto, 0)}` : 'ex. 45000';
    $('#p-error').classList.add('hidden');
    refreshCarType();
    openModal('#profile-modal', '#p-revenue');
  }
  function refreshCarType() {
    const type = $('#p-cartype').value;
    $('#p-cardeduct').disabled = type === 'electric' || type === 'fuel-new';
    $('#p-carnote').textContent = {
      electric: 'Déductible à 100 %.',
      'fuel-old': 'De 50 à 100 % selon le CO₂ (40 % à partir de 200 g/km) : votre comptable a le chiffre exact.',
      'fuel-mid': 'Maximum 50 % en 2026, 25 % en 2027, puis plus rien. Un CO₂ élevé peut donner moins.',
      'fuel-new': 'Plus déductible des impôts. La TVA reste récupérable selon vos km, jusqu\'à 50 %.',
      hybrid: 'Règles particulières, surtout pour le carburant : demandez le taux à votre comptable.',
    }[type] || 'Choisissez votre voiture : le taux dépend du moteur et de la date du contrat.';
  }
  function submitProfile(ev) {
    ev.preventDefault();
    const p = { ...M.profile, status: $('#p-status').value, carType: $('#p-cartype').value };
    for (const [id, k] of Object.entries(NUMS)) {
      const raw = $(`#${id}`).value.trim(), n = parseAmount(raw);
      if (raw && !(n >= 0)) return fail('#p-error', `Nombre illisible : « ${raw} ».`);
      p[k] = raw ? n : NULLABLE.includes(k) ? null : 0;
    }
    if ([p.carPro, p.carDeduct, p.communal].some((n) => n > 100)) return fail('#p-error', 'Un pourcentage ne peut pas dépasser 100.');
    saveFinance({ profile: p });
    closeModals(); toast('Situation enregistrée');
  }

  // ---------- Préremplissage par lien (#frais=…) ----------
  // Le lien porte { communal, expenses: [{ name, amount, dueDay }] } en base64url. Rien
  // n'est enregistré sans validation, et un frais déjà encodé garde ses réglages.
  let offered = null;
  function readImport() {
    const m = /^#frais=([\w-]+)$/.exec(location.hash);
    if (!m) return null;
    try {
      const raw = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(m[1].replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))));
      const num = (v, max) => (typeof v === 'number' && v > 0 && v <= max ? v : null);
      const expenses = (Array.isArray(raw.expenses) ? raw.expenses : []).slice(0, 20).filter((x) => typeof x?.name === 'string' && x.name.trim())
        .map((x) => ({ name: x.name.trim().slice(0, 60), amount: num(x.amount, 100000), dueDay: Number.isInteger(x.dueDay) ? num(x.dueDay, 31) : null }));
      return expenses.length ? { communal: num(raw.communal, 100), tripDays: num(raw.tripDays, 7), tripKm: num(raw.tripKm, 2000), expenses } : null;
    } catch { return null; }
  }
  const twin = (name) => M.expenses.find((x) => x.period !== 'once' && (x.name === name || (expenseType(name) && expenseType(x.name) === expenseType(name))));
  function offerImport() {
    const data = readImport();
    if (!data || !M.loaded) return;
    history.replaceState(null, '', location.pathname + location.search);
    openConfig(data);
  }
  function openConfig(data) {
    offered = data;
    $('#i-list').innerHTML = data.expenses.map((x, i) => {
      const old = twin(x.name);
      return `<div class="flex items-center gap-3"><label for="i-${i}" class="flex-1 min-w-0 text-sm"><span class="block font-medium truncate">${esc(old?.name || x.name)}</span><span class="block text-xs text-zinc-500">${old ? 'Déjà encodé' : x.amount ? 'À ajouter' : 'Montant à compléter'}${x.dueDay ? ` · débité le ${x.dueDay}` : ''}</span></label>
        <input id="i-${i}" class="field !w-28 text-right" type="text" inputmode="decimal" autocomplete="off" placeholder="€ / mois" value="${esc(amountInput(old && old.period === 'month' ? old.amount : old ? '' : x.amount))}" ${old && old.period !== 'month' ? 'disabled' : ''} /></div>`;
    }).join('');
    $('#i-communal').textContent = data.communal ? `Taxe communale : ${FR(data.communal, data.communal % 1 ? 1 : 0)} %, modifiable dans « Ma situation ».` : '';
    $('#i-cartype').value = M.profile.carType; $('#i-km').value = amountInput(M.profile.carYearKm);
    $('#i-days').value = amountInput(M.profile.tripDays || data.tripDays); $('#i-trip').value = amountInput(M.profile.tripKm || data.tripKm);
    $('#i-error').classList.add('hidden');
    openModal('#import-modal');
  }
  function submitImport(ev) {
    ev.preventDefault();
    if (!offered) return;
    const expenses = [...M.expenses];
    for (const [i, x] of offered.expenses.entries()) {
      const raw = $(`#i-${i}`).value.trim(), amount = parseAmount(raw), old = twin(x.name);
      if (raw && !(amount > 0)) return fail('#i-error', `Montant illisible pour « ${x.name} ».`);
      if (old) {
        expenses[expenses.indexOf(old)] = { ...old, amount: raw && old.period === 'month' ? amount : old.amount, dueDay: old.dueDay ?? (old.period === 'month' ? x.dueDay : null) };
      } else if (raw) {
        const t = expenseType(x.name);
        expenses.push({ id: `x${Date.now().toString(36)}${i}`, name: x.name, amount, period: 'month', dueDay: x.dueDay, day: '', vatRate: t?.vatRate ?? 21, pro: t?.car ? 0 : t?.pro ?? 0, car: !!t?.car });
      }
    }
    const km = parseAmount($('#i-km').value), rawKm = $('#i-km').value.trim();
    const tripDays = parseAmount($('#i-days').value || '0'), tripKm = parseAmount($('#i-trip').value || '0');
    if ((rawKm && !(km > 0)) || !(tripDays >= 0 && tripKm >= 0)) return fail('#i-error', 'Trajets ou kilomètres illisibles.');
    saveFinance({ expenses, profile: { ...M.profile, carYearKm: rawKm ? km : null, tripDays, tripKm, carType: $('#i-cartype').value, communal: offered.communal || M.profile.communal } });
    offered = null;
    closeModals(); toast('Tout est enregistré');
  }

  function bind() {
    $('#import-form').addEventListener('submit', submitImport);
    window.addEventListener('hashchange', offerImport);
    $('#m-amount').addEventListener('input', () => { if (!$('#m-amount').value.trim()) M.source = null; });
    $$('[data-mode]').forEach((b) => b.addEventListener('click', () => { M.mode = b.dataset.mode; renderPlan(); renderMonth(); }));
    $$('[data-tab]').forEach((b) => b.addEventListener('click', () => { M.tab = b.dataset.tab; render(); }));
    for (const id of ['#m-amount', '#m-vat', '#m-day']) $(id).addEventListener('input', renderSimulation);
    $('#m-result').addEventListener('click', (ev) => { const b = ev.target.closest('[data-copy]'); if (b) copyText(b.dataset.copy, b); });
    $('#m-form').addEventListener('submit', (ev) => {
      ev.preventDefault();
      const sim = simulate();
      if (!sim) return;
      add('kopek_receipts', { day: sim.day, amount: sim.amount, vatRate: sim.vatRate, label: $('#m-label').value.trim(), split: sim.split, source: M.source, done: false });
      M.source = null;
      STATE.year = Number(sim.day.slice(0, 4)); STATE.month = Number(sim.day.slice(5, 7)) - 1;
      $('#m-amount').value = ''; $('#m-label').value = '';
      closeModals(); h.render(); toast('Versement enregistré');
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
    $('#p-cartype').addEventListener('change', refreshCarType);
    $('#m-km-total').addEventListener('change', () => {
      const raw = $('#m-km-total').value.trim(), km = parseAmount(raw), carMonths = { ...M.profile.carMonths };
      if (raw && !(km >= 0)) { toast('Nombre de kilomètres illisible'); return; }
      if (km > 0) carMonths[monthKey()] = km; else delete carMonths[monthKey()];
      saveFinance({ profile: { ...M.profile, carMonths } });
      toast('Kilomètres enregistrés');
    });
    $('#x-name').addEventListener('input', suggestFromName);
    for (const id of ['#x-period', '#x-basis']) $(id).addEventListener('change', refreshExpense);
    $('#x-amount').addEventListener('input', refreshExpense);
    $('#m-add-once').addEventListener('click', () => openExpense({ period: 'once' }));
    for (const id of ['#x-pro', '#x-vat', '#x-car']) $(id).addEventListener('input', () => { M.touched = true; refreshExpense(); });
    $('#expense-form').addEventListener('submit', submitExpense);
    $('#profile-form').addEventListener('submit', submitProfile);
    $('#advance-form').addEventListener('submit', submitAdvance);
    $('#bmw-form').addEventListener('submit', submitBmw);
    $('#a-delete').addEventListener('click', () => {
      const before = M.advance;
      saveFinance({ advance: null });
      closeModals(); toast('Avance supprimée', { label: 'Annuler', run: () => saveFinance({ advance: before }) });
    });
    $('#x-delete').addEventListener('click', () => {
      const before = M.expenses;
      saveFinance({ expenses: before.filter((x) => x.id !== M.editing) });
      closeModals(); toast('Frais supprimé', { label: 'Annuler', run: () => saveFinance({ expenses: before }) });
    });
  }
  return { subscribe, teardown, render, bind };
}
