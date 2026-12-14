// =============================================================
// Règles de facturation · module pur (aucun accès au DOM ni à Firestore)
// -------------------------------------------------------------
// Toutes les règles métier vivent ici pour pouvoir être testées hors
// navigateur. app.js ne fait qu'afficher ce que ces fonctions renvoient.
// =============================================================

// Contrat Nessy : seul client avec un socle. Les autres clients sont facturés
// simplement à l'heure (ou au forfait).
export const NESSY = {
  socleFlat: 2000,     // socle : 2 000 € …
  socleHours: 25,      // … pour 25 h
  regieRate: 80,       // régie : 80 €/h
  minGaranti: 3500,    // minimum garanti du mois
  minHoursEq: 43.75,   // 3 500 € / 80 €/h
};

export const CONTRACT_NESSY = 'nessy';

/** Arrondi au quart d'heure supérieur, par prestation. */
export function billedMinutes(realMin) {
  const m = Number(realMin) || 0;
  if (m <= 0) return 0;
  return Math.ceil(m / 15) * 15;
}

export function isFlat(entry) {
  return entry.flatPrice != null && Number(entry.flatPrice) > 0;
}

/** Montant HTVA d'une prestation, sans tenir compte d'un éventuel minimum. */
export function entryAmount(entry) {
  if (isFlat(entry)) return Number(entry.flatPrice);
  return ((entry.billedMinutes || 0) / 60) * (Number(entry.rate) || 0);
}

/**
 * Accepte « 90 », « 1h30 », « 1:30 », « 1,5 », « 1.5h », « 45m », « 2 h ».
 * Un nombre seul ≤ 12 est lu comme des heures (« 2 » = 2 h), au-delà comme des
 * minutes (« 90 » = 1 h 30) : personne n'encode 90 heures d'un coup.
 * Renvoie un nombre de minutes entier, ou 0 si la saisie est illisible.
 */
export function parseDuration(input) {
  const s = String(input || '').trim().toLowerCase().replace(/\s+/g, '').replace(',', '.');
  if (!s) return 0;
  let m;
  if ((m = s.match(/^(\d+):(\d{1,2})$/))) return +m[1] * 60 + +m[2];
  if ((m = s.match(/^(\d+(?:\.\d+)?)h(?:(\d{1,2})(?:m|min)?)?$/))) return Math.round(+m[1] * 60) + (+m[2] || 0);
  if ((m = s.match(/^(\d+)(?:m|min)$/))) return +m[1];
  if ((m = s.match(/^\d+(?:\.\d+)?$/))) {
    const n = +s;
    return n <= 12 ? Math.round(n * 60) : Math.round(n);
  }
  return 0;
}

/**
 * Facture Nessy du mois.
 * Le minimum garanti (3 500 €) est acquis dès qu'une prestation Nessy existe
 * dans le mois. Les heures encodées « remboursent » ce minimum (socle 25 h puis
 * régie jusqu'à 43,75 h) ; au-delà, chaque heure est facturée en plus. Les
 * forfaits s'ajoutent comme bonus.
 */
export function nessyInvoice(entries) {
  let hourlyMin = 0, realMin = 0, hourlyEur = 0, flatEur = 0, count = 0;
  for (const e of entries) {
    count++;
    realMin += e.minutes || 0;
    if (isFlat(e)) { flatEur += Number(e.flatPrice); continue; }
    hourlyMin += e.billedMinutes || 0;
    hourlyEur += entryAmount(e);
  }
  const hours = hourlyMin / 60;
  const target = NESSY.minHoursEq;
  const covered = Math.min(hours, target);
  const socleH = Math.min(covered, NESSY.socleHours);
  const regieH = Math.max(0, covered - NESSY.socleHours);
  const surplusH = Math.max(0, hours - target);
  const surplusEur = Math.max(0, hourlyEur - target * NESSY.regieRate);
  const beforeMin = covered * NESSY.regieRate + surplusEur + flatEur;
  const active = count > 0;
  const total = active ? Math.max(NESSY.minGaranti, beforeMin) : 0;
  return {
    active,
    count,
    hours,
    realMinutes: realMin,
    billedMinutes: hourlyMin,
    socleH,
    regieH,
    surplusH,
    surplusEur,
    flatEur,
    remainingH: Math.max(0, target - hours),
    topUp: active ? Math.max(0, NESSY.minGaranti - beforeMin) : 0,
    total,
  };
}

/** Synthèse d'un mois : une ligne par client ayant des prestations, plus le total. */
export function monthSummary(clients, entries) {
  const byId = new Map(clients.map((c) => [c.id, c]));
  const groups = new Map();
  for (const e of entries) {
    if (!groups.has(e.clientId)) groups.set(e.clientId, []);
    groups.get(e.clientId).push(e);
  }
  const rows = [];
  for (const [clientId, list] of groups) {
    const client = byId.get(clientId) || { id: clientId, name: 'Client supprimé' };
    const realMinutes = list.reduce((s, e) => s + (e.minutes || 0), 0);
    const billed = list.reduce((s, e) => s + (isFlat(e) ? 0 : (e.billedMinutes || 0)), 0);
    // Temps réel des prestations à l'heure, pour le comparer au temps facturé.
    const realHourly = list.reduce((s, e) => s + (isFlat(e) ? 0 : (e.minutes || 0)), 0);
    if (client.contract === CONTRACT_NESSY) {
      const inv = nessyInvoice(list);
      rows.push({ client, count: list.length, realMinutes, realHourly, billedMinutes: billed, amount: inv.total, nessy: inv });
    } else {
      const amount = list.reduce((s, e) => s + entryAmount(e), 0);
      rows.push({ client, count: list.length, realMinutes, realHourly, billedMinutes: billed, amount, nessy: null });
    }
  }
  rows.sort((a, b) => b.amount - a.amount || (a.client.name || '').localeCompare(b.client.name || ''));
  return {
    rows,
    total: rows.reduce((s, r) => s + r.amount, 0),
    billedMinutes: rows.reduce((s, r) => s + r.billedMinutes, 0),
    realMinutes: rows.reduce((s, r) => s + r.realMinutes, 0),
    realHourly: rows.reduce((s, r) => s + r.realHourly, 0),
  };
}

// =============================================================
// Prévision de fin de mois sur base du rythme
// -------------------------------------------------------------
// Rythme = heures facturables encodées ÷ jours ouvrés écoulés. On le
// prolonge sur les jours ouvrés restants (lundi–vendredi, hors jours fériés
// belges). Les forfaits ne sont pas extrapolés : ils comptent tels quels.
// =============================================================
const dkey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Dimanche de Pâques (algorithme de Meeus/Jones/Butcher). */
export function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(y, month - 1, day);
}

/** Les dix jours fériés légaux belges. */
export function belgianHolidays(y) {
  const e = easter(y);
  const plus = (n) => new Date(y, e.getMonth(), e.getDate() + n);
  return new Set([
    new Date(y, 0, 1), plus(1), new Date(y, 4, 1), plus(39), plus(50),
    new Date(y, 6, 21), new Date(y, 7, 15), new Date(y, 10, 1), new Date(y, 10, 11), new Date(y, 11, 25),
  ].map(dkey));
}

/** Jours ouvrés d'un mois, dans l'ordre. */
export function workdays(year, month) {
  const hol = belgianHolidays(year);
  const out = [];
  for (let d = new Date(year, month, 1); d.getMonth() === month; d = new Date(year, month, d.getDate() + 1)) {
    const wd = d.getDay();
    if (wd !== 0 && wd !== 6 && !hol.has(dkey(d))) out.push(d);
  }
  return out;
}

/**
 * Prévision du mois `year/month` vue depuis `today`.
 * status : 'past' (mois terminé), 'future' (pas commencé), 'empty' (rien à
 * extrapoler encore) ou 'ok'.
 */
export function forecast(clients, entries, year, month, today = new Date()) {
  const actual = monthSummary(clients, entries);
  const days = workdays(year, month);
  const start = new Date(year, month, 1), end = new Date(year, month + 1, 1);
  if (today >= end) return { status: 'past', actual, total: actual.total };
  if (today < start) return { status: 'future', actual, total: 0, workdays: days.length };

  const todayKey = dkey(today);
  // Les dates peuvent arriver en Date, en Timestamp Firestore ou en {seconds}.
  const asDate = (v) => (v instanceof Date ? v : typeof v?.toDate === 'function' ? v.toDate() : typeof v?.seconds === 'number' ? new Date(v.seconds * 1000) : new Date(v));
  const workedToday = entries.some((e) => e.date && dkey(asDate(e.date)) === todayKey);
  // Aujourd'hui ne compte comme écoulé que si quelque chose y est déjà encodé.
  const elapsed = days.filter((d) => dkey(d) < todayKey || (dkey(d) === todayKey && workedToday)).length;
  const remaining = days.length - elapsed;
  const hourly = entries.filter((e) => !isFlat(e));
  const billedMin = hourly.reduce((s, e) => s + (e.billedMinutes || 0), 0);
  if (!elapsed || !billedMin) {
    return { status: 'empty', actual, total: actual.total, elapsed, remaining, workdays: days.length };
  }
  const factor = (elapsed + remaining) / elapsed;
  const scaled = entries.map((e) => (isFlat(e) ? e : { ...e, billedMinutes: (e.billedMinutes || 0) * factor }));
  const projected = monthSummary(clients, scaled);
  const hoursPerDay = billedMin / 60 / elapsed;

  // Nessy : quand le minimum sera-t-il atteint à ce rythme ?
  const nessyRow = actual.rows.find((r) => r.nessy);
  let nessy = null;
  if (nessyRow) {
    const nessyId = nessyRow.client.id;
    const nMin = hourly.filter((e) => e.clientId === nessyId).reduce((s, e) => s + (e.billedMinutes || 0), 0);
    const pace = nMin / 60 / elapsed;
    const need = Math.max(0, NESSY.minHoursEq - nMin / 60);
    const left = days.slice(elapsed);
    let reachDate = null;
    if (need === 0) reachDate = 'done';
    else if (pace > 0) {
      const n = Math.ceil(need / pace - 1e-9);
      if (n <= left.length) reachDate = left[n - 1];
    }
    nessy = {
      pace,
      need,
      reachDate,
      perDayNeeded: need > 0 && left.length ? need / left.length : 0,
      projected: projected.rows.find((r) => r.client.id === nessyId)?.nessy || null,
    };
  }
  return {
    status: 'ok', actual, projected, total: projected.total, factor,
    elapsed, remaining, workdays: days.length, hoursPerDay, nessy,
  };
}

// =============================================================
// Lignes de facture d'un client pour un mois (à recopier dans Dexxter)
// -------------------------------------------------------------
// La somme des lignes est toujours égale au montant du mois (monthSummary) :
// pour Nessy, l'écart éventuel avec le minimum garanti devient une ligne
// « complément ».
// =============================================================
const r2 = (n) => Math.round(n * 100) / 100;

export function invoiceLines(client, entries, monthLabel, { detail = false } = {}) {
  const list = entries.filter((e) => e.clientId === client.id).slice()
    .sort((a, b) => toTime(a.date) - toTime(b.date));
  const lines = [];
  const hourly = list.filter((e) => !isFlat(e));
  const flats = list.filter(isFlat);
  const day = (v) => { const d = asDate(v); return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`; };

  if (detail) {
    for (const e of hourly) {
      const qty = (e.billedMinutes || 0) / 60;
      lines.push({ label: `${day(e.date)} — ${e.description || 'Prestation'}`, qty, unit: 'h', price: Number(e.rate) || 0, amount: r2(qty * (Number(e.rate) || 0)) });
    }
  } else {
    const byRate = new Map();
    for (const e of hourly) {
      const k = Number(e.rate) || 0;
      byRate.set(k, (byRate.get(k) || 0) + (e.billedMinutes || 0));
    }
    const several = byRate.size > 1;
    for (const [rate, min] of [...byRate].sort((a, b) => b[0] - a[0])) {
      const qty = min / 60;
      lines.push({ label: `Prestations — ${monthLabel}${several ? ` (tarif ${String(rate).replace('.', ',')} €/h)` : ''}`, qty, unit: 'h', price: rate, amount: r2(qty * rate) });
    }
  }
  for (const e of flats) {
    lines.push({ label: detail ? `${day(e.date)} — ${e.description || 'Forfait'}` : (e.description || 'Forfait'), qty: 1, unit: 'forfait', price: Number(e.flatPrice), amount: r2(Number(e.flatPrice)) });
  }

  const total = r2(monthSummary([client], list).rows[0]?.amount || 0);
  const diff = r2(total - lines.reduce((s, l) => s + l.amount, 0));
  if (diff > 0.004) {
    lines.push({
      label: client.contract === CONTRACT_NESSY ? `Complément au minimum garanti mensuel — ${monthLabel}` : 'Ajustement',
      qty: 1, unit: 'forfait', price: diff, amount: diff, topUp: true,
    });
  }
  return { lines, total, entries: list };
}

function asDate(v) {
  if (v instanceof Date) return v;
  if (v && typeof v.toDate === 'function') return v.toDate();
  if (v && typeof v.seconds === 'number') return new Date(v.seconds * 1000);
  return new Date(v);
}
const toTime = (v) => asDate(v).getTime();

// =============================================================
// Nessy réparti entre ses comptes de facturation (sociétés)
// -------------------------------------------------------------
// La règle des 3 500 € s'applique au total du mois, comme avant. Chaque
// compte paie ensuite ses heures (× tarif) et ses forfaits ; le complément
// au minimum garanti est réparti au prorata des heures facturées.
// La somme des parts est toujours égale au total (au centime).
// =============================================================
export function nessySplit(entries, accountOf) {
  const inv = nessyInvoice(entries);
  if (!inv.active) return { invoice: inv, accounts: [] };
  const by = new Map();
  for (const e of entries) {
    const k = accountOf(e) || '';
    if (!by.has(k)) by.set(k, { account: k, entries: [], minutes: 0, realMinutes: 0, hourlyEur: 0, flatEur: 0 });
    const a = by.get(k);
    a.entries.push(e);
    if (isFlat(e)) { a.flatEur += Number(e.flatPrice); continue; }
    a.minutes += e.billedMinutes || 0;
    a.realMinutes += e.minutes || 0;
    a.hourlyEur += entryAmount(e);
  }
  const accounts = [...by.values()];
  const totalMin = accounts.reduce((s, a) => s + a.minutes, 0);
  const totalFlat = accounts.reduce((s, a) => s + a.flatEur, 0);
  // Part « heures » de la facture (ce qui n'est ni forfait ni complément).
  const hoursPart = inv.total - inv.flatEur - inv.topUp;
  const hourlySum = accounts.reduce((s, a) => s + a.hourlyEur, 0);
  for (const a of accounts) {
    const weight = totalMin > 0 ? a.minutes / totalMin : (totalFlat > 0 ? a.flatEur / totalFlat : 1 / accounts.length);
    a.hoursEur = r2(hourlySum > 0 ? hoursPart * (a.hourlyEur / hourlySum) : 0);
    a.topUp = r2(inv.topUp * weight);
    a.flatEur = r2(a.flatEur);
    a.total = r2(a.hoursEur + a.flatEur + a.topUp);
  }
  // Les arrondis au centime peuvent laisser un écart d'un centime : on l'impute
  // au compte le plus important pour que la somme tombe juste.
  const gap = r2(inv.total - accounts.reduce((s, a) => s + a.total, 0));
  if (gap !== 0 && accounts.length) {
    const big = accounts.reduce((m, a) => (a.total > m.total ? a : m), accounts[0]);
    if (big.topUp > 0) big.topUp = r2(big.topUp + gap); else big.hoursEur = r2(big.hoursEur + gap);
    big.total = r2(big.total + gap);
  }
  accounts.sort((a, b) => (a.account === '') - (b.account === '') || a.account.localeCompare(b.account));
  return { invoice: inv, accounts };
}

/** Lignes de facture Nessy pour un compte de facturation donné. */
export function nessyAccountLines(split, account, monthLabel, { detail = false } = {}) {
  const a = split.accounts.find((x) => x.account === account);
  if (!a) return { lines: [], total: 0, entries: [] };
  const fake = { id: '__nessy_account__', contract: null };
  const base = invoiceLines(fake, a.entries.map((e) => ({ ...e, clientId: fake.id })), monthLabel, { detail });
  // Les lignes d'heures sont recalées sur la part « heures » du compte (identique
  // tant que le tarif est 80 €/h) ; le complément devient une ligne à part.
  const lines = base.lines.filter((l) => !l.topUp);
  const linesSum = r2(lines.reduce((s, l) => s + l.amount, 0));
  const drift = r2(a.hoursEur + a.flatEur - linesSum);
  if (Math.abs(drift) >= 0.01 && lines.length) { const l = lines[0]; l.amount = r2(l.amount + drift); l.price = l.qty ? r2(l.amount / l.qty) : l.amount; }
  if (a.topUp > 0.004) {
    lines.push({ label: `Complément au minimum garanti mensuel — ${monthLabel} (quote-part)`, qty: 1, unit: 'forfait', price: a.topUp, amount: a.topUp, topUp: true });
  }
  return { lines, total: a.total, entries: base.entries, account: a };
}

// =============================================================
// Contrôles de saisie belges
// =============================================================
/** IBAN valide (clé modulo 97, toutes nationalités). Renvoie la forme groupée par 4, ou null. */
export function normalizeIban(v) {
  const t = String(v || '').replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{8,30}$/.test(t)) return null;
  if (t.startsWith('BE') && t.length !== 16) return null;
  const digits = (t.slice(4) + t.slice(0, 4)).replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  let r = 0;
  for (const d of digits) r = (r * 10 + Number(d)) % 97;
  return r === 1 ? t.replace(/(.{4})/g, '$1 ').trim() : null;
}

/** Numéro d'entreprise belge (BCE) valide : 10 chiffres, clé 97. Renvoie « BE0123.456.789 », ou null. */
export function normalizeBce(v) {
  const t = String(v || '').replace(/^BE/i, '').replace(/\D/g, '');
  const n = t.length === 9 ? '0' + t : t;
  if (!/^[01]\d{9}$/.test(n)) return null;
  if (97 - (Number(n.slice(0, 8)) % 97) !== Number(n.slice(8))) return null;
  return `BE${n.slice(0, 4)}.${n.slice(4, 7)}.${n.slice(7)}`;
}
