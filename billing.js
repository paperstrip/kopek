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
