// =============================================================
// Synchronisation Kopek → Pilotage · logique pure
// -------------------------------------------------------------
// Aucun accès à Firebase ici : tout ce qui vient de l'extérieur (fetch, clé)
// est passé en paramètre, ce qui permet de tester sans réseau.
// =============================================================

export const BASE_URL = 'https://pilotage.wecocoon.com/api/v1';
export const SOURCE = 'kopek';
export const HOUR_TYPES = ['socle', 'execution', 'analyse'];

const asDate = (v) => {
  if (!v) return null;
  if (v instanceof Date) return v;
  if (typeof v.toDate === 'function') return v.toDate();
  if (typeof v.seconds === 'number') return new Date(v.seconds * 1000);
  if (typeof v._seconds === 'number') return new Date(v._seconds * 1000);
  const d = new Date(v);
  return isNaN(d) ? null : d;
};

/** Date du jour à Bruxelles, au format AAAA-MM-JJ. */
export function brusselsDate(v) {
  const d = asDate(v);
  if (!d) return null;
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Brussels', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

/** Une prestation est-elle à envoyer chez Pilotage ? Seul le client Nessy l'est. */
export const isNessyEntry = (entry) => !!entry && entry.clientId === `nessy-${entry.userId}`;

/**
 * Construit la ligne Pilotage d'une prestation Kopek, ou explique pourquoi
 * elle ne peut pas être envoyée.
 */
export function toPayload(entry, entryId) {
  if (entry.flatPrice != null && Number(entry.flatPrice) > 0) return { skip: 'Forfait : non envoyé à Pilotage (pas de temps à déclarer).' };
  const project = entry.pilotage?.projectId;
  const mission = entry.pilotage?.missionId;
  if (!project && !mission) return { skip: 'Choisissez un projet Pilotage.' };
  const hourType = entry.pilotage?.hourType;
  if (!HOUR_TYPES.includes(hourType)) return { skip: 'Choisissez un type d\'heure (socle, exécution, analyse).' };
  const work_date = brusselsDate(entry.date);
  if (!work_date) return { skip: 'Date invalide.' };
  const minutes = Math.round(entry.billedMinutes || 0);
  if (minutes <= 0) return { skip: 'Durée nulle.' };
  const description = String(entry.description || '').trim();
  if (!description) return { skip: 'Description obligatoire.' };
  return {
    payload: {
      project_id: project ? Number(project) : null,
      mission_id: mission ? Number(mission) : null,
      work_date,
      period: 'day',
      minutes,
      description,
      hour_type: hourType,
      source: SOURCE,
      external_id: String(entryId).slice(0, 100),
    },
  };
}

/** Empreinte stable : sert à ne pas renvoyer une ligne inchangée (et à éviter les boucles). */
export function fingerprint(obj) {
  const s = JSON.stringify(obj, Object.keys(obj).sort());
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16);
}

/** Appel HTTP à Pilotage. Ne lève jamais : renvoie { ok, status, data, error }. */
export async function callPilotage({ fetch, key, baseUrl = BASE_URL }, method, path, body) {
  let res;
  try {
    res = await fetch(baseUrl + path, {
      method,
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (ex) {
    return { ok: false, status: 0, error: { code: 'network', message: `Pilotage injoignable : ${ex.message || ex}` } };
  }
  let json = null;
  try { json = await res.json(); } catch { /* corps vide ou non JSON */ }
  if (res.ok) return { ok: true, status: res.status, data: json?.data ?? json };
  const err = json?.error || {};
  const details = Array.isArray(err.details) ? err.details.join(' ') : '';
  return {
    ok: false,
    status: res.status,
    error: { code: err.code || `http_${res.status}`, message: [err.message, details].filter(Boolean).join(' ') || `Erreur ${res.status}` },
  };
}

// Erreurs passagères : un nouvel essai a des chances de réussir.
const TRANSIENT = new Set([0, 409, 429, 500, 502, 503, 504]);

/**
 * Décide et exécute la synchronisation d'une prestation après une écriture.
 * Renvoie { sync } : la valeur à écrire dans `entry.sync` (null = effacer,
 * undefined = ne rien écrire), et `log` pour une erreur sans prestation où
 * l'inscrire (suppression refusée).
 */
export async function syncEntry({ before, after, entryId, ctx, now = new Date() }) {
  // Après une écriture, seul l'état enregistré sur la prestation fait foi ;
  // après une suppression, on reprend celui de la version effacée.
  const prevId = (after ? after.sync?.pilotageId : before?.sync?.pilotageId) ?? null;

  // Supprimée dans Kopek, ou plus pour Nessy : on la retire de Pilotage.
  if (!after || !isNessyEntry(after)) {
    if (!prevId) return { sync: after && after.sync ? null : undefined };
    const r = await callPilotage(ctx, 'DELETE', `/time-entries/${encodeURIComponent(prevId)}`);
    if (r.ok || r.status === 404) return { sync: after ? null : undefined };
    const message = `Suppression refusée par Pilotage : ${r.error.message}`;
    if (!after) return { log: { message, pilotageId: prevId, description: before?.description || '', date: brusselsDate(before?.date) } };
    return { sync: { state: 'error', message, pilotageId: prevId, at: now, retryable: TRANSIENT.has(r.status) } };
  }

  const built = toPayload(after, entryId);
  if (built.skip) {
    // Une ligne déjà envoyée qui devient non envoyable (projet retiré, forfait) : on la retire.
    if (prevId) await callPilotage(ctx, 'DELETE', `/time-entries/${encodeURIComponent(prevId)}`);
    const sync = { state: 'skipped', message: built.skip, at: now };
    if (after.sync?.state === 'skipped' && after.sync?.message === built.skip && !prevId) return { sync: undefined };
    return { sync };
  }

  const hash = fingerprint({ ...built.payload, retry: after.syncRequest || 0 });
  if (after.sync?.hash === hash) return { sync: undefined };   // déjà traité : rien à refaire

  const r = await callPilotage(ctx, 'POST', '/time-entries', built.payload);
  if (r.ok) {
    const id = r.data?.id ?? prevId;
    return { sync: { state: 'ok', pilotageId: id ?? null, hash, at: now } };
  }
  return { sync: { state: 'error', code: r.error.code, message: r.error.message, hash, at: now, pilotageId: prevId, retryable: TRANSIENT.has(r.status) } };
}

/**
 * Normalise le référentiel renvoyé par Pilotage (forme tolérante) :
 * [{ id, name, clientName, entity, status, isSocle, missions: [{ id, name, status }] }]
 */
export function normalizeProjects(projectsData, clientsData) {
  const list = (d, k) => (Array.isArray(d) ? d : Array.isArray(d?.[k]) ? d[k] : []);
  const clients = new Map(list(clientsData, 'clients').map((c) => [String(c.id), c.name || '']));
  const raw = list(projectsData, 'projects');
  const looseMissions = list(projectsData, 'missions');
  return raw.map((p) => {
    const missions = (Array.isArray(p.missions) ? p.missions : looseMissions.filter((m) => String(m.project_id) === String(p.id)))
      .map((m) => ({ id: m.id, name: m.name || `Mission ${m.id}`, status: m.status || '' }));
    return {
      id: p.id,
      name: p.name || `Projet ${p.id}`,
      clientId: p.client_id ?? p.client?.id ?? null,
      clientName: p.client_name || p.client?.name || clients.get(String(p.client_id)) || '',
      entity: p.entity || '',
      status: p.status || '',
      isSocle: !!(p.is_socle ?? p.isSocle),
      missions,
    };
  }).sort((a, b) => (a.clientName + a.name).localeCompare(b.clientName + b.name, 'fr'));
}
