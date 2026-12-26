// =============================================================
// Répartition d'un versement reçu · module pur (ni DOM, ni Firestore)
// -------------------------------------------------------------
// Indépendant belge en PERSONNE PHYSIQUE, isolé. C'est une estimation pour
// savoir quoi mettre de côté, pas une déclaration.
//
// Principe : on estime l'année entière (chiffre d'affaires, frais déductibles),
// on calcule cotisations et impôt de l'année, puis chaque versement en
// supporte sa part, au prorata de son montant HTVA.
// =============================================================

// Revenus 2026 (exercice d'imposition 2027). Montants à revoir chaque année.
// Impôt, quotité et enfants : fin.belgium.be (« Tax rates », « Enfants à charge »).
// Cotisations : inasti.be (« Combien de cotisations sociales dois-je payer ? »).
export const SCALES = {
  2026: {
    brackets: [[16720, 0.25], [29510, 0.40], [51070, 0.45], [Infinity, 0.50]],
    exempt: 11550,
    children: [0, 2030, 5230, 11720, 18970], extraChild: 7240,
    social: { rate1: 0.205, cap1: 75024.54, rate2: 0.1416, cap2: 110562.42, minIncome: 17374.08, sideThreshold: 1922.16 },
  },
};
/** Barème de l'année, ou le dernier connu avant elle (`exact` = false). */
export function scaleFor(year) {
  const known = Object.keys(SCALES).map(Number).sort((a, b) => a - b);
  const y = known.filter((k) => k <= year).pop() ?? known[0];
  return { ...SCALES[y], year: y, exact: y === year };
}

export const DEFAULT_PROFILE = {
  status: 'principal',        // ou 'complementaire'
  revenue: null,              // chiffre d'affaires HTVA annuel ; null = estimé depuis Kopek
  otherIncome: 0,             // autres revenus imposables annuels (salaire…)
  children: 0,
  communal: 8,                // additionnels communaux, en %
  socialFee: 4,               // frais de gestion de la caisse, en % des cotisations
  carPro: null,               // part pro estimée de la voiture (%), si les km totaux sont inconnus
  carDeduct: 50,              // part déductible fiscalement de la voiture (%), selon CO2
  carType: '',                // '', 'electric', 'fuel-old', 'fuel-mid', 'fuel-new', 'hybrid' (moteur et date du contrat)
  tripDays: 0, tripKm: 0, tripWeeks: 46, // trajets pro habituels : par semaine, km aller-retour, semaines par an
  carYearKm: null,            // km roulés par an, privé compris
  carMonths: {},              // km roulés au total, par mois : { 'AAAA-MM': km }
};
export const withDefaults = (p) => ({ ...DEFAULT_PROFILE, ...(p || {}) });

const r2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
const PER_YEAR = { month: 12, quarter: 4, year: 1 };

function progressive(income, brackets) {
  let tax = 0, from = 0;
  for (const [to, rate] of brackets) {
    if (income <= from) break;
    tax += (Math.min(income, to) - from) * rate;
    from = to;
  }
  return tax;
}

/** Impôt annuel (additionnels communaux compris) sur un revenu net imposable. */
export function incomeTax(net, profile, scale) {
  const n = Math.max(0, Number(profile.children) || 0);
  const last = scale.children.length - 1;
  const kids = n <= last ? scale.children[n] : scale.children[last] + (n - last) * scale.extraChild;
  const state = Math.max(0, progressive(Math.max(0, net), scale.brackets) - progressive(scale.exempt + kids, scale.brackets));
  return state * (1 + (Number(profile.communal) || 0) / 100);
}

/** Détail de l'impôt, pour l'afficher : tranches entamées, réduction de quotité, additionnels. */
export function taxSteps(net, profile, scale) {
  const steps = [];
  let from = 0;
  for (const [to, rate] of scale.brackets) {
    if (net <= from) break;
    const part = Math.min(net, to) - from;
    steps.push({ from, to: Math.min(net, to), rate, part, tax: part * rate });
    from = to;
  }
  const gross = steps.reduce((s, x) => s + x.tax, 0), total = incomeTax(net, profile, scale);
  const state = total / (1 + (Number(profile.communal) || 0) / 100);
  return { steps, exemption: gross - state, state, communal: total - state, total };
}

/** Cotisations sociales annuelles (frais de caisse compris) sur le revenu net. */
export function socialContributions(net, profile, scale) {
  const s = scale.social;
  let base = Math.max(0, net);
  if (profile.status === 'complementaire') { if (base < s.sideThreshold) return 0; } else base = Math.max(base, s.minIncome);
  const due = Math.min(base, s.cap1) * s.rate1 + Math.max(0, Math.min(base, s.cap2) - s.cap1) * s.rate2;
  return due * (1 + (Number(profile.socialFee) || 0) / 100);
}

/**
 * Part fiscalement déductible de la voiture (%) pour les revenus de `year`.
 * Circulaire « verdissement fiscal de la mobilité » : un contrat essence ou diesel
 * signé du 1/7/2023 au 31/12/2025 est plafonné à 75 % en 2025, 50 % en 2026, 25 %
 * en 2027, puis 0 ; signé dès 2026, 0 %. Sinon, le taux indiqué (formule CO2).
 */
export function carDeductRate(profile, year) {
  const own = clamp(Number(profile.carDeduct) || 0, 0, 100);
  if (profile.carType === 'electric') return 100;
  if (profile.carType === 'fuel-new') return 0;
  if (profile.carType === 'fuel-mid') return Math.min(own, year <= 2024 ? 100 : { 2025: 75, 2026: 50, 2027: 25 }[year] ?? 0);
  return own;
}

/**
 * Part professionnelle de la voiture : { pct, source, proKm, totalKm } (pct de 0 à 100).
 * Km pro / km totaux sur les mois de `year` dont le total est connu ; à défaut,
 * sur les mois connus des autres années, puis les trajets habituels rapportés aux
 * km annuels, puis la part estimée. Un mois sans trajet encodé compte les habituels.
 */
/**
 * Km roulés par mois d'après les relevés du compteur ({ 'AAAA-MM-JJ': km }) :
 * dernier relevé du mois moins le dernier du mois précédent. Un mois sans
 * relevé le mois d'avant est ignoré : on n'en connaît qu'une partie.
 */
export function odometerMonths(days) {
  const keys = Object.keys(days || {}).sort(), out = {};
  const months = [...new Set(keys.map((k) => k.slice(0, 7)))];
  const last = (m) => days[keys.filter((k) => k.startsWith(m)).pop()];
  for (let i = 1; i < months.length; i++) {
    const [y, mo] = months[i].split('-').map(Number), prev = mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, '0')}`;
    if (months[i - 1] !== prev) continue;
    const km = last(months[i]) - last(prev);
    if (km > 0) out[months[i]] = km;
  }
  return out;
}
export const routineKm = (p) => (Number(p.tripDays) || 0) * (Number(p.tripKm) || 0) * (Number(p.tripWeeks) || 0);
export function carUsage(profile, trips, year) {
  const all = Object.entries(profile.carMonths || {}).filter(([, km]) => Number(km) > 0);
  const own = all.filter(([m]) => m.startsWith(String(year)));
  const months = new Map(own.length ? own : all);
  const sum = (list) => list.reduce((s, n) => s + (Number(n) || 0), 0);
  if (months.size) {
    const totalKm = sum([...months.values()]), proKm = sum([...months.keys()].map((m) => {
      const own = trips.filter((t) => t.day.startsWith(m));
      return own.length ? sum(own.map((t) => t.km)) : routineKm(profile) / 12;
    }));
    return { pct: clamp((proKm / totalKm) * 100, 0, 100), source: 'km', proKm, totalKm, months: months.size };
  }
  const usual = routineKm(profile), yearKm = Number(profile.carYearKm) || 0;
  if (usual > 0 && yearKm > 0) return { pct: clamp(usual / yearKm * 100, 0, 100), source: 'routine', proKm: usual, totalKm: yearKm };
  const proKm = sum(trips.map((t) => t.km));
  if (profile.carPro != null) return { pct: clamp(Number(profile.carPro), 0, 100), source: 'estimate', proKm, totalKm: null };
  return { pct: 0, source: 'none', proKm, totalKm: null };
}

/** Détail d'un frais, par mois (ou en entier s'il est ponctuel) : payé TVAC, TVA récupérable, part déductible. */
export function expenseMonthly(x, profile, carPct) {
  const paid = (Number(x.amount) || 0) * (x.period === 'once' ? 1 : (PER_YEAR[x.period] || 12) / 12);
  const rate = Number(x.vatRate) || 0;
  const pro = clamp(x.car ? carPct : Number(x.pro) || 0, 0, 100) / 100;
  const vat = paid - paid / (1 + rate / 100);
  // Voiture : la TVA récupérable est plafonnée à 50 %.
  const vatBack = vat * (x.car ? Math.min(pro, 0.5) : pro);
  // Le coût supporté (TVA non récupérée comprise), pour sa part professionnelle.
  const proCost = Math.max(0, paid * pro - vatBack);
  const deductible = proCost * (x.car ? clamp(Number(profile.carDeduct) || 0, 0, 100) / 100 : 1);
  return { paid, vatBack, deductible };
}
/**
 * Frais du mois `month` (AAAA-MM) : récurrents, plus les ponctuels datés de ce
 * mois. `deductibleYear` couvre l'année entière, ponctuels de l'année compris.
 */
export function monthlyExpenses(expenses, profile, carPct, month = '') {
  // Un frais au moins en partie professionnel est payé depuis le compte pro.
  const t = { paid: 0, vatBack: 0, deductible: 0, pro: 0, priv: 0, deductibleYear: 0 };
  for (const x of expenses) {
    const m = expenseMonthly(x, profile, carPct), once = x.period === 'once', day = x.day || '';
    if (!once) t.deductibleYear += m.deductible * 12;
    else if (month && day.slice(0, 4) === month.slice(0, 4)) t.deductibleYear += m.deductible;
    if (once && (!month || day.slice(0, 7) !== month)) continue;
    t.paid += m.paid; t.vatBack += m.vatBack; t.deductible += m.deductible; t[x.car || Number(x.pro) > 0 ? 'pro' : 'priv'] += m.paid;
  }
  return t;
}

/** Cotisations et impôt de l'année entière pour un chiffre d'affaires HTVA. */
export function yearEstimate({ revenue, deductible, profile, scale }) {
  const profit = Math.max(0, revenue - deductible);
  // Les cotisations sont déductibles et calculées sur le revenu après leur
  // propre déduction : on cherche net + cotisations(net) = bénéfice.
  let lo = 0, hi = profit;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (mid + socialContributions(mid, profile, scale) > profit) hi = mid; else lo = mid;
  }
  const net = lo;
  const social = socialContributions(net, profile, scale);
  const other = Math.max(0, Number(profile.otherIncome) || 0);
  const tax = Math.max(0, incomeTax(net + other, profile, scale) - incomeTax(other, profile, scale));
  return { revenue, profit, net, social, tax };
}

/**
 * Répartit un versement TVAC entre les comptes. `year` vient de yearEstimate.
 * - `prior` { excl, social, tax } : versements déjà répartis cette année. La part
 *   est calculée sur le cumul, donc chaque versement rattrape les écarts laissés
 *   par une estimation antérieure trop haute ou trop basse.
 * - `month` { vatBack, fees } : TVA récupérable et frais pro du mois, pas encore
 *   couverts par un versement précédent.
 */
export function splitReceipt(amount, vatRate, year, { prior = {}, month = {} } = {}) {
  const total = r2(Number(amount) || 0);
  const excl = r2(total / (1 + (Number(vatRate) || 0) / 100));
  const vatDue = r2(total - excl);
  const vatBack = r2(clamp(month.vatBack || 0, 0, vatDue));
  const share = year.revenue > 0 ? ((prior.excl || 0) + excl) / year.revenue : 0;
  // Jamais plus que le versement lui-même (année à très faible chiffre d'affaires).
  const social = r2(clamp(share * year.social - (prior.social || 0), 0, excl));
  const tax = r2(clamp(share * year.tax - (prior.tax || 0), 0, excl - social));
  const vat = r2(vatDue - vatBack);
  const left = r2(total - vat - social - tax);
  const fees = r2(clamp(month.fees || 0, 0, left));
  return { total, excl, vat, vatBack, social, tax, left, fees, priv: r2(left - fees) };
}

/**
 * Projection du mois, facture par facture. invoices : [{ excl, vatRate, … }].
 * Frais pro au prorata du montant HTVA, TVA récupérable au prorata de la TVA facturée.
 * `prior` { excl, social, tax } : chiffre d'affaires des mois précédents de l'année
 * et ce qui a déjà été mis de côté. La part du mois est calculée sur le cumul :
 * elle rattrape l'écart quand l'estimation de l'année a changé (`catchUp`).
 */
export function planMonth(invoices, year, costs, prior = null) {
  const sum = invoices.reduce((s, x) => s + x.excl, 0);
  const due = (x) => x.excl * (Number(x.vatRate) || 0) / 100;
  const sumVat = invoices.reduce((s, x) => s + due(x), 0);
  const rate = (k) => (year.revenue > 0 ? year[k] / year.revenue : 0);
  const plain = { social: Math.min(sum, rate('social') * sum) };
  plain.tax = Math.min(sum - plain.social, rate('tax') * sum);
  const month = { ...plain };
  if (prior) {
    month.social = clamp(rate('social') * (prior.excl + sum) - prior.social, 0, sum);
    month.tax = clamp(rate('tax') * (prior.excl + sum) - prior.tax, 0, sum - month.social);
  }
  const rows = invoices.map((x) => {
    const w = sum > 0 ? x.excl / sum : 0;
    const vatDue = due(x);
    const social = month.social * w, tax = month.tax * w;
    const vat = vatDue - costs.vatBack * (sumVat > 0 ? vatDue / sumVat : w), fees = costs.pro * w;
    return { ...x, total: x.excl + vatDue, vat, social, tax, fees, priv: x.excl + vatDue - vat - social - tax - fees };
  });
  const totals = { excl: 0, total: 0, vat: 0, social: 0, tax: 0, fees: 0, priv: 0 };
  for (const r of rows) for (const k of Object.keys(totals)) totals[k] += r[k];
  return { rows, totals, live: totals.priv - costs.priv, catchUp: { social: month.social - plain.social, tax: month.tax - plain.tax } };
}

/**
 * Avance personnelle à récupérer : des cotisations ou des frais pro payés avec
 * le compte privé. Chaque mois, on reprend ce que les comptes peuvent rendre :
 * la part cotisations (déjà payées) et la part frais, moins les débits encore
 * attendus (`keep`). Le solde se reporte tout seul sur les mois suivants.
 */
export function advancePlan(advance, totals, keepNow = 0, keepNext = keepNow) {
  const num = (v) => Number(v) || 0;
  const takes = advance?.takes || [];
  const done = (k) => takes.reduce((s, t) => s + num(t[k]), 0);
  const total = num(advance?.social) + num(advance?.fees);
  const left = { social: Math.max(0, num(advance?.social) - done('social')), fees: Math.max(0, num(advance?.fees) - done('fees')) };
  const cap = (keep) => ({ social: Math.max(0, num(totals.social)), fees: Math.max(0, num(totals.fees) - keep) });
  const now = cap(keepNow);
  const take = { social: Math.min(left.social, now.social), fees: Math.min(left.fees, now.fees) };
  const schedule = [];
  let s = left.social, x = left.fees;
  for (let i = 0; i < 36 && s + x > 0.005; i++) {
    const c = cap(i ? keepNext : keepNow), a = Math.min(s, c.social), b = Math.min(x, c.fees);
    if (i && a + b < 0.005) break;
    schedule.push(a + b); s -= a; x -= b;
  }
  return { total, left, remaining: left.social + left.fees, take, amount: take.social + take.fees, schedule, stuck: s + x > 0.005 };
}

/**
 * Réglages proposés selon le type de frais, volontairement prudents et toujours
 * modifiables. Le premier motif trouvé dans le nom gagne : du plus précis au plus général.
 */
export const EXPENSE_TYPES = [
  { name: 'Assurance auto', hidden: true, match: /assurance.*(auto|voiture)/, vatRate: 0, car: true, why: '' },
  { name: 'Carburant', match: /carburant|essence|diesel|recharge/, vatRate: 21, car: true, why: '' },
  { name: 'Leasing voiture', match: /leasing|voiture|auto(?!mat)|garage|pneu/, vatRate: 21, car: true, why: '' },
  { name: 'Internet + télévision', match: /(internet|wifi|box|pack|bouquet|proximus|voo|orange|telenet).*(tv|tele(?!ph)|bouquet)|(tv|tele(?!ph)|bouquet).*(internet|wifi|box)|^(tv|television)/, vatRate: 21, pro: 45, why: 'La télévision est privée (comptée pour un tiers du pack), internet sert 5 jours sur 7. Si la facture détaille le prix de la télévision, ajustez.' },
  { name: 'Internet', match: /internet|wifi|fibre/, vatRate: 21, pro: 70, why: '5 jours de travail sur 7. Maximum généralement admis : 75 %.' },
  { name: 'Téléphone', match: /tele?phone|gsm|mobile|smartphone/, vatRate: 21, pro: 50, why: 'Moitié travail, moitié privé : la répartition la plus courante.' },
  { name: 'RC pro', match: /\brc\b|responsabilite/, vatRate: 0, pro: 100, why: 'Assurance professionnelle, sans TVA à récupérer.' },
  { name: 'Comptable', match: /comptab|fiduciaire/, vatRate: 21, pro: 100, why: 'Entièrement professionnel.' },
  { name: 'Logiciels', match: /logiciel|abonnement|hebergement|domaine|licence|adobe|claude|chatgpt|figma|github/, vatRate: 21, pro: 100, why: 'Entièrement professionnel, si vous ne l\'utilisez que pour travailler.' },
  { name: 'Matériel', once: true, match: /ordinateur|macbook|\bmac\b|\bpc\b|ecran|materiel|imprimante|clavier|souris|chaise/, vatRate: 21, pro: 100, why: 'Entièrement professionnel, si vous ne l\'utilisez que pour travailler. Un gros achat se déduit parfois sur plusieurs années : demandez à votre comptable.' },
  { name: 'Formation', once: true, match: /formation|conference|seminaire/, vatRate: 21, pro: 100, why: 'Entièrement professionnel, si elle est liée à votre activité.' },
  { name: 'Électricité et chauffage', match: /electricite|chauffage|\bgaz\b|energie|mazout/, vatRate: 6, pro: 15, why: 'Part souvent admise pour un bureau à la maison.' },
  { name: 'Loyer', match: /loyer|hypotheque|hypothecaire|\bpret\b/, vatRate: 0, pro: 0, why: 'Privé par défaut. Pour un bureau à la maison, comptez sa surface divisée par celle du logement, avec l\'accord de votre comptable.' },
];
const plain = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
export const expenseType = (name) => EXPENSE_TYPES.find((t) => t.match.test(plain(name))) || null;
