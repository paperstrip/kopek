import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as F from '../finance.js';
const s = F.scaleFor(2026), p = F.withDefaults({ communal: 0, socialFee: 0 });
const near = (a, b, d = 0.02) => assert.ok(Math.abs(a - b) <= d, `${a} ≠ ${b}`);

test('impôt : tranches et quotité exemptée', () => {
  assert.equal(F.incomeTax(11550, p, s), 0);
  near(F.incomeTax(16720, p, s), (16720 - 11550) * 0.25);
  near(F.incomeTax(40000, p, s), 16720 * .25 + 12790 * .4 + 10490 * .45 - 11550 * .25);
  near(F.incomeTax(40000, { ...p, communal: 7 }, s), F.incomeTax(40000, p, s) * 1.07);
  near(F.incomeTax(40000, p, s) - F.incomeTax(40000, { ...p, children: 1 }, s), 2030 * .25);
});
test('cotisations : minimum trimestriel, plafonds, complémentaire', () => {
  near(F.socialContributions(0, p, s) / 4, 890.42);
  near(F.socialContributions(1e6, p, s) / 4, 5103.05);
  const c = { ...p, status: 'complementaire' };
  assert.equal(F.socialContributions(1900, c, s), 0);
  near(F.socialContributions(5000, c, s), 1025);
});
test('année : net + cotisations = bénéfice', () => {
  const y = F.yearEstimate({ revenue: 60000, deductible: 5000, profile: F.withDefaults(), scale: s });
  near(y.net + y.social, 55000, 0.05);
  assert.ok(y.tax > 0 && y.tax < y.net / 2);
});
test('complémentaire : le salaire pousse dans les tranches hautes', () => {
  const e = (o) => F.yearEstimate({ revenue: 10000, deductible: 0, profile: { ...p, status: 'complementaire', otherIncome: o }, scale: s });
  assert.ok(e(60000).tax > e(0).tax);
  near(e(60000).tax, e(60000).net * 0.5);
});
test('versement : la somme des parts égale le montant ; 12 mois couvrent l\'année', () => {
  const y = F.yearEstimate({ revenue: 42000, deductible: 3000, profile: F.withDefaults(), scale: s });
  const r = F.splitReceipt(4235, 21, y);
  assert.equal(r.vat, 735); assert.equal(r.excl, 3500);
  near(r.vat + r.social + r.tax + r.left, 4235, 0.001);
  near(r.tax * 12, y.tax, 0.1); near(r.social * 12, y.social, 0.1);
  assert.equal(F.splitReceipt(1000, 0, y).vat, 0);
  assert.ok(F.splitReceipt(121, 21, F.yearEstimate({ revenue: 100, deductible: 0, profile: p, scale: s })).left >= 0);
});
test('voiture : part pro selon les km, TVA plafonnée à 50 %', () => {
  const prof = F.withDefaults({ carMonths: { '2026-02': 4000, '2026-03': 6000, '2025-12': 1000 }, carDeduct: 50 });
  const trips = [{ day: '2026-02-01', km: 6000 }, { day: '2026-08-01', km: 999 }, { day: '2025-12-31', km: 999 }];
  const u = F.carUsage(prof, trips, 2026);
  assert.equal(u.pct, 60); assert.equal(u.source, 'km');
  const m = F.expenseMonthly({ amount: 605, period: 'month', vatRate: 21, car: true }, prof, u.pct);
  near(m.vatBack, 52.5); near(m.deductible, (363 - 52.5) * .5);
  near(F.carUsage(prof, trips, 2025).pct, 99.9);
  assert.equal(F.carUsage(prof, trips, 2027).totalKm, 11000);
  assert.equal(F.carUsage(F.withDefaults(), trips, 2026).pct, 0);
  assert.equal(F.carUsage(F.withDefaults({ carPro: 70 }), trips, 2026).pct, 70);
  assert.equal(F.carUsage(F.withDefaults({ carMonths: { '2026-02': 100 } }), trips, 2026).pct, 100);
});
test('frais : périodicité et part professionnelle', () => {
  const m = F.expenseMonthly({ amount: 363, period: 'quarter', vatRate: 21, pro: 50 }, p, 0);
  near(m.paid, 121); near(m.vatBack, 10.5); near(m.deductible, 50);
  const priv = F.expenseMonthly({ amount: 900, period: 'month', vatRate: 0, pro: 0 }, p, 0);
  assert.deepEqual([priv.paid, priv.vatBack, priv.deductible], [900, 0, 0]);
});
test('année sans barème : dernier connu, signalé', () => {
  assert.deepEqual([F.scaleFor(2027).year, F.scaleFor(2027).exact, F.scaleFor(2026).exact], [2026, false, true]);
});

test('rattrapage : une sous-estimation passée est corrigée au versement suivant', () => {
  const prof = F.withDefaults(), low = F.yearEstimate({ revenue: 20000, deductible: 0, profile: prof, scale: s }), real = F.yearEstimate({ revenue: 48000, deductible: 0, profile: prof, scale: s });
  const a = F.splitReceipt(4840, 21, low);
  const b = F.splitReceipt(4840, 21, real, { prior: a });
  near(a.tax + b.tax, real.tax * 8000 / 48000); near(a.social + b.social, real.social * 8000 / 48000);
  assert.ok(b.tax > a.tax);
});
test('versement : frais pro et TVA récupérable couverts une seule fois', () => {
  const y = F.yearEstimate({ revenue: 48000, deductible: 0, profile: F.withDefaults(), scale: s });
  const a = F.splitReceipt(4840, 21, y, { month: { vatBack: 40, fees: 600 } });
  assert.equal(a.vat, 800); assert.equal(a.fees, 600);
  near(a.vat + a.social + a.tax + a.fees + a.priv, 4840, 0.001);
});
test('projection : chaque facture se répartit entièrement, frais comptés une fois', () => {
  const y = F.yearEstimate({ revenue: 48000, deductible: 0, profile: F.withDefaults(), scale: s });
  const m = F.planMonth([{ excl: 3000, vatRate: 21 }, { excl: 1000, vatRate: 0 }], y, { vatBack: 50, pro: 700, priv: 900 });
  near(m.totals.total, 4630); near(m.totals.vat, 580); near(m.totals.fees, 700);
  near(m.rows[1].vat, 0);
  for (const r of [...m.rows, m.totals]) near(r.vat + r.social + r.tax + r.fees + r.priv, r.total);
  near(m.live, m.totals.priv - 900);
  assert.equal(F.planMonth([], y, { vatBack: 0, pro: 0, priv: 0 }).totals.total, 0);
});

test('type de frais reconnu depuis le nom', () => {
  const n = (s) => F.expenseType(s)?.name;
  for (const [s, want] of [['Internet maison (avec bouquet télévision)', 'Internet + télévision'], ['Pack Proximus TV', 'Internet + télévision'], ['Internet maison', 'Internet'],
    ['Téléphone', 'Téléphone'], ['Abonnement téléphone', 'Téléphone'], ['Internet et téléphone', 'Internet'], ['GSM', 'Téléphone'], ['RC pro', 'RC pro'], ['Assurance auto', 'Assurance auto'], ['Leasing Tesla', 'Leasing voiture'], ['Carte essence', 'Carburant'],
    ['Électricité', 'Électricité et chauffage'], ['Abonnement Claude', 'Logiciels'], ['Outil automatisation', undefined], ['Courses', undefined]]) assert.equal(n(s), want, s);
  for (const x of F.EXPENSE_TYPES) assert.equal(F.expenseType(x.name), x, x.name);
});

test('frais ponctuel : dans son mois seulement, une fois dans l\'année', () => {
  const list = [{ amount: 121, period: 'month', vatRate: 21, pro: 100 }, { amount: 1210, period: 'once', day: '2026-12-10', vatRate: 21, pro: 100 }];
  const at = (m) => F.monthlyExpenses(list, p, 0, m);
  near(at('2026-12').paid, 1331); near(at('2026-12').vatBack, 231); near(at('2026-12').pro, 1331);
  near(at('2026-11').paid, 121);
  near(at('2026-11').deductibleYear, 2200); near(at('2026-12').deductibleYear, 2200);
  near(at('2027-01').deductibleYear, 1200);
});

test('détail de l\'impôt : les étapes retombent sur le total', () => {
  for (const [net, prof] of [[49270, p], [8000, p], [90000, F.withDefaults({ children: 2, communal: 7 })]]) {
    const t = F.taxSteps(net, prof, F.scaleFor(2026));
    near(t.steps.reduce((s, x) => s + x.tax, 0) - t.exemption + t.communal, F.incomeTax(net, prof, F.scaleFor(2026)));
    near(t.steps.reduce((s, x) => s + x.part, 0), net);
  }
});

test('voiture : part déductible selon le moteur et la date du contrat', () => {
  const at = (carType, year, carDeduct = 80) => F.carDeductRate(F.withDefaults({ carType, carDeduct }), year);
  assert.deepEqual([2025, 2026, 2027, 2028].map((y) => at('fuel-mid', y)), [75, 50, 25, 0]);
  assert.equal(at('fuel-mid', 2026, 40), 40);
  assert.deepEqual([at('electric', 2026), at('fuel-new', 2026), at('fuel-old', 2026), at('', 2026)], [100, 0, 80, 80]);
});

test('voiture : trajets habituels rapportés aux km annuels', () => {
  const q = F.withDefaults({ tripDays: 3, tripKm: 100, carYearKm: 20000 });
  near(F.carUsage(q, [], 2026).pct, 69); assert.equal(F.carUsage(q, [], 2026).source, 'routine');
  assert.equal(F.carUsage({ ...q, carYearKm: null, carPro: 40 }, [], 2026).pct, 40);
  near(F.carUsage({ ...q, carMonths: { '2026-12': 2300 } }, [], 2026).pct, 50);
  near(F.carUsage({ ...q, carMonths: { '2026-12': 2000 } }, [{ day: '2026-12-22', km: 1000 }], 2026).pct, 50);
});

test('avance : reprise sur les cotisations et sur les frais, lissée sur plusieurs mois', () => {
  const a = { social: 1439.06, fees: 910.94, takes: [] };
  const p = F.advancePlan(a, { social: 846.86, fees: 732.25 }, 455.47, 455.47);
  assert.equal(Math.round(p.take.social * 100), 84686);
  assert.equal(Math.round(p.take.fees * 100), 27678);
  assert.equal(p.schedule.length, 4);
  assert.equal(p.stuck, false);
  assert.equal(Math.round(p.schedule.reduce((s, v) => s + v, 0) * 100), 235000);
  const q = F.advancePlan({ ...a, takes: [{ month: '2027-01', social: 846.86, fees: 276.78 }] }, { social: 846.86, fees: 732.25 }, 0);
  assert.equal(Math.round(q.remaining * 100), 122636);
  assert.equal(Math.round(q.amount * 100), 122636);
  assert.equal(F.advancePlan(null, { social: 10, fees: 10 }).remaining, 0);
  assert.equal(F.advancePlan({ fees: 500 }, { social: 100, fees: 200 }, 200).stuck, true);
});

test('compteur : km par mois, seulement quand le mois précédent est connu', () => {
  const days = { '2026-12-24': 144369, '2026-12-31': 144800, '2027-01-15': 145500, '2027-01-31': 146900, '2027-03-02': 150000 };
  assert.deepEqual(F.odometerMonths(days), { '2027-01': 2100 });
  assert.deepEqual(F.odometerMonths(null), {});
});

test('rattrapage : la part du mois corrige les mois précédents, sans rien changer sans cumul', () => {
  const profile = F.withDefaults(), scale = F.scaleFor(2027), costs = { vatBack: 0, pro: 0, priv: 0 };
  const est = (revenue) => F.yearEstimate({ revenue, deductible: 4000, profile, scale });
  const inv = [{ excl: 4000, vatRate: 21 }, { excl: 4000, vatRate: 21 }];
  const low = est(60000), high = est(90000);
  const same = F.planMonth(inv, low, costs);
  assert.ok(Math.abs(same.catchUp.social) < 1e-9 && Math.abs(same.catchUp.tax) < 1e-9);
  // Estimation inchangée : le cumul ne change rien.
  const prior = { excl: 20000, social: low.social / 3, tax: low.tax / 3 };
  assert.ok(Math.abs(F.planMonth(inv, low, costs, prior).totals.tax - same.totals.tax) < 0.01);
  // Estimation relevée : après ce mois, le cumul mis de côté vaut la juste part de l'année.
  const up = F.planMonth(inv, high, costs, prior);
  assert.ok(up.catchUp.tax > 0 && up.catchUp.social > 0);
  assert.ok(Math.abs(prior.tax + up.totals.tax - high.tax * 28000 / 90000) < 0.01);
  assert.ok(Math.abs(prior.social + up.totals.social - high.social * 28000 / 90000) < 0.01);
  assert.ok(Math.abs(up.rows[0].tax - up.rows[1].tax) < 1e-9);
  // Estimation abaissée : on met moins, jamais un montant négatif.
  const down = F.planMonth([{ excl: 500, vatRate: 21 }], est(30000), costs, prior);
  assert.equal(down.totals.tax, 0);
  assert.ok(down.totals.priv <= 605);
});
