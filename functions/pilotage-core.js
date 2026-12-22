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
  if (entry.pilotageExclude) return { skip: 'Exclue de Pilotage (choix manuel), par exemple une ligne de report déjà détaillée ailleurs.' };
  if (entry.flatPrice != null && Number(entry.flatPrice) > 0) return { skip: 'Forfait : non envoyé à Pilotage (pas de temps à déclarer).' };
  const project = entry.pilotage?.projectId;
  const mission = entry.pilotage?.missionId;
  if (!project && !mission) return { skip: 'Choisissez un projet Pilotage.' };
  const hourType = entry.pilotage?.hourType;
  if (!HOUR_TYPES.includes(hourType)) return { skip: 'Choisissez un type d\'heure (socle, exécution, analyse).' };
  if (hourType === 'socle' && mission) return { skip: 'Le type « Socle » n\'est possible que sur un projet socle, sans mission : choisissez Exécution ou Analyse.' };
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

  // Marquée supprimée dans Kopek (suppression « douce ») : on la retire de
  // Pilotage, puis la prestation peut être effacée (`remove`).
  if (after && after.deleted) {
    if (!prevId) return { remove: true };
    const r = await callPilotage(ctx, 'DELETE', `/time-entries/${encodeURIComponent(prevId)}`);
    if (r.ok || r.status === 404) return { remove: true };
    const message = `Suppression refusée par Pilotage : ${r.error.message}`;
    if (after.sync?.state === 'error' && after.sync?.message === message) return { sync: undefined };
    return { sync: { ...(after.sync || {}), state: 'error', message, pilotageId: prevId, at: now, retryable: TRANSIENT.has(r.status) } };
  }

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
    // Si Pilotage refuse, on garde l'identifiant et l'erreur : nouvel essai à la prochaine synchronisation.
    if (prevId) {
      const d = await callPilotage(ctx, 'DELETE', `/time-entries/${encodeURIComponent(prevId)}`);
      if (!d.ok && d.status !== 404) {
        const message = `Retrait refusé par Pilotage : ${d.error.message}`;
        return { sync: { state: 'error', message, pilotageId: prevId, at: now, retryable: TRANSIENT.has(d.status) } };
      }
    }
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
// Formes de liste rencontrées dans les API : tableau nu, ou rangé sous une clé.
const LIST_KEYS = ['projects', 'items', 'results', 'data', 'rows', 'records'];
function asList(d, key) {
  if (Array.isArray(d)) return d;
  if (!d || typeof d !== 'object') return [];
  for (const k of [key, ...LIST_KEYS]) {
    if (Array.isArray(d[k])) return d[k];
    if (d[k] && typeof d[k] === 'object' && !Array.isArray(d[k])) {
      const inner = asList(d[k], key);
      if (inner.length) return inner;
    }
  }
  return [];
}

export function normalizeProjects(projectsData, clientsData) {
  const clientsRaw = asList(clientsData, 'clients');
  const clients = new Map(clientsRaw.map((c) => [String(c.id), c.name || '']));
  let raw = asList(projectsData, 'projects');
  // Projets éventuellement rangés à l'intérieur des clients : [{ id, name, projects: [...] }].
  if (!raw.length || raw.every((x) => Array.isArray(x.projects))) {
    const nested = [];
    for (const c of [...raw, ...clientsRaw]) {
      for (const p of Array.isArray(c.projects) ? c.projects : []) nested.push({ client_id: c.id, client_name: c.name, ...p });
    }
    if (nested.length) raw = nested;
  }
  const looseMissions = asList(projectsData, 'missions').filter((m) => m && m.project_id != null);
  const seen = new Set();
  return raw.filter((p) => p && p.id != null && !seen.has(String(p.id)) && seen.add(String(p.id))).map((p) => {
    const missions = (Array.isArray(p.missions) ? p.missions : looseMissions.filter((m) => String(m.project_id) === String(p.id)))
      .map((m) => ({ id: m.id, name: m.name || m.title || `Mission ${m.id}`, status: m.status || '' }));
    return {
      id: p.id,
      name: p.name || p.title || `Projet ${p.id}`,
      clientId: p.client_id ?? p.client?.id ?? null,
      clientName: p.client_name || p.client?.name || clients.get(String(p.client_id)) || '',
      entity: p.entity || p.billing_entity || '',
      status: p.status || '',
      isSocle: !!(p.is_socle ?? p.isSocle ?? p.socle),
      missions,
    };
  }).sort((a, b) => (a.clientName + a.name).localeCompare(b.clientName + b.name, 'fr'));
}

/**
 * Décrit la forme d'une réponse sans aucune valeur : noms de champs, types,
 * nombre d'éléments. Sert au diagnostic dans le résumé GitHub.
 */
export function describeShape(v, depth = 0) {
  if (Array.isArray(v)) return `tableau(${v.length})${v.length && depth < 3 ? ' de ' + describeShape(v[0], depth + 1) : ''}`;
  if (v && typeof v === 'object') {
    if (depth >= 3) return 'objet';
    return `{ ${Object.keys(v).slice(0, 25).map((k) => `${k}: ${describeShape(v[k], depth + 1)}`).join(', ')} }`;
  }
  return v === null ? 'null' : typeof v;
}

// =============================================================
// Synchronisation manuelle (par lot)
// =============================================================

/**
 * Empreinte de ce qui partirait chez Pilotage (null si non envoyable). Le bouton
 * « Envoyer » de Kopek la range dans `pilotageSend` : le choix porte sur ce
 * contenu précis, une modification ultérieure demande un nouveau choix.
 */
export function sendHash(entry, entryId) {
  const built = toPayload(entry, entryId);
  return built.skip ? null : fingerprint({ ...built.payload, retry: entry.syncRequest || 0 });
}

/**
 * État d'une prestation vu depuis Kopek, sans appel réseau : null (pas Nessy),
 * ou { state: 'ok' | 'pending' | 'skipped' | 'error', message?, changed?, chosen?, removal? }.
 * « pending » = jamais envoyée, ou modifiée depuis le dernier envoi ;
 * `chosen` = choisie avec « Envoyer », partira à la prochaine synchronisation.
 */
export function localSyncState(entry, entryId) {
  // Déjà chez Pilotage mais plus envoyable (autre client, exclue, sans projet…) : à retirer.
  const removal = (why) => (entry.sync?.state === 'error'
    ? { state: 'error', message: entry.sync.message || '', retryable: !!entry.sync.retryable, removal: true }
    : { state: 'pending', message: why, removal: true, chosen: true });
  if (!isNessyEntry(entry)) return entry.sync?.pilotageId ? removal('Cette prestation n\'est plus pour Nessy.') : null;
  const built = toPayload(entry, entryId);
  if (built.skip) return entry.sync?.pilotageId ? removal(built.skip) : { state: 'skipped', message: built.skip };
  const hash = sendHash(entry, entryId);
  if (entry.sync?.hash === hash) {
    return entry.sync.state === 'ok' ? { state: 'ok' } : { state: 'error', message: entry.sync.message || '', retryable: !!entry.sync.retryable };
  }
  return { state: 'pending', changed: !!entry.sync?.pilotageId, chosen: entry.pilotageSend === hash };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Passe en revue toutes les prestations d'un utilisateur et renvoie les
 * écritures Firestore à faire. N'écrit rien elle-même.
 * - prestation marquée `deleted` : retirée de Pilotage, puis effacée de Kopek ;
 * - prestation Nessy nouvelle ou modifiée : envoyée si elle a été choisie dans
 *   Kopek (bouton « Envoyer »), sinon laissée en attente ;
 * - prestation déjà envoyée qui n'est plus envoyable : retirée ;
 * - prestation qui n'est plus Nessy mais avait été envoyée : retirée.
 */
export async function syncAll({ entries, ctx, ownerUid, now = new Date(), pause = 0 }) {
  const ops = [];
  const stats = { sent: 0, deleted: 0, skipped: 0, errors: 0, unchanged: 0, waiting: 0, messages: [] };
  for (const e of entries) {
    if (e.userId !== ownerUid) continue;
    if (e.deleted) {
      const r = await syncEntry({ before: e, after: e, entryId: e.id, ctx, now });
      if (r.remove) {
        if (e.sync?.pilotageId) stats.deleted++;
        ops.push({ id: e.id, op: 'delete' });
      } else {
        stats.errors++; stats.messages.push(`${e.description || e.id} : ${(r.sync || e.sync)?.message || ''}`);
        if (r.sync) ops.push({ id: e.id, op: 'update', data: { sync: r.sync } });
      }
      if (pause && e.sync?.pilotageId) await sleep(pause);
      continue;
    }
    if (!isNessyEntry(e) && !e.sync) continue;
    const local = localSyncState(e, e.id);
    if (local?.state === 'pending' && !local.chosen) { stats.waiting++; continue; }
    const r = await syncEntry({ before: null, after: e, entryId: e.id, ctx, now });
    if (r.sync === undefined) { stats.unchanged++; continue; }
    ops.push({ id: e.id, op: 'update', data: { sync: r.sync } });
    if (r.sync === null) stats.deleted++;
    else if (r.sync.state === 'ok') stats.sent++;
    else if (r.sync.state === 'skipped') stats.skipped++;
    else { stats.errors++; stats.messages.push(`${e.description || e.id} : ${r.sync.message}`); }
    if (pause) await sleep(pause);
  }
  return { ops, stats };
}
