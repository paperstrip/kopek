// =============================================================
// Relevé BMW CarData → Kopek · logique pure
// -------------------------------------------------------------
// Aucun accès à Firebase ici : `fetch` est passé en paramètre, ce qui permet
// de tester sans réseau. Documentation : portail BMW CarData, « CarData API ».
// L'API est limitée à 50 appels par jour : un relevé = 1 appel.
// =============================================================
import { createHash, randomBytes } from 'node:crypto';

export const AUTH_URL = 'https://customer.bmwgroup.com/gcdm/oauth';
export const API_URL = 'https://api-cardata.bmwgroup.com';
export const SCOPE = 'authenticate_user openid cardata:api:read';
export const KEYS = {
  odometer: 'vehicle.vehicle.travelledDistance',
  tripOdometer: 'vehicle.trip.segment.end.travelledDistance',
  tripEnd: 'vehicle.trip.segment.end.time',
  lat: 'vehicle.cabin.infotainment.navigation.currentLocation.latitude',
  lon: 'vehicle.cabin.infotainment.navigation.currentLocation.longitude',
};
export const CONTAINER = 'Kopek';
export const MAX_TRIPS = 400;

const form = (data) => new URLSearchParams(data).toString();
async function post(fetch, path, data) {
  const res = await fetch(AUTH_URL + path, { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' }, body: form(data) });
  const body = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, body };
}

/** Demande un code de connexion (Device Code Flow, PKCE S256). */
export async function deviceCode(fetch, clientId) {
  const verifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const r = await post(fetch, '/device/code', { client_id: clientId, response_type: 'device_code', scope: SCOPE, code_challenge: challenge, code_challenge_method: 'S256' });
  if (!r.ok || !r.body.device_code) throw new Error(`BMW refuse l'identifiant client (${r.status}) : vérifiez-le et l'activation de « CarData API ».`);
  return { ...r.body, verifier };
}

/** Un essai d'échange du code : jetons, ou `pending` tant que rien n'est validé. */
export async function tokenFromDevice(fetch, clientId, code) {
  const r = await post(fetch, '/token', { client_id: clientId, device_code: code.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code', code_verifier: code.verifier });
  if (r.ok && r.body.access_token) return { tokens: r.body };
  if (['authorization_pending', 'slow_down'].includes(r.body.error)) return { pending: true };
  return { error: r.body.error || `HTTP ${r.status}` };
}

/** Renouvelle les jetons. Le jeton de renouvellement change à chaque appel : il faut enregistrer le nouveau. */
export async function refreshTokens(fetch, clientId, refreshToken) {
  const r = await post(fetch, '/token', { client_id: clientId, grant_type: 'refresh_token', refresh_token: refreshToken });
  if (r.ok && r.body.access_token && r.body.refresh_token) return { tokens: r.body };
  return { error: r.body.error || `HTTP ${r.status}`, expired: r.status === 400 || r.status === 401 };
}

export async function api(fetch, token, method, path, body) {
  const res = await fetch(API_URL + path, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'x-version': 'v1', Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, data };
}

/** Voiture principale du compte et conteneur de données Kopek (créé s'il manque). */
export async function setupVehicle(fetch, token) {
  const map = await api(fetch, token, 'GET', '/customers/vehicles/mappings');
  if (!map.ok || !Array.isArray(map.data) || !map.data.length) throw new Error(`Aucune voiture liée à ce compte BMW (${map.status}).`);
  const vin = (map.data.find((m) => m.mappingType === 'PRIMARY') || map.data[0]).vin;
  const list = await api(fetch, token, 'GET', '/customers/containers');
  const wanted = Object.values(KEYS);
  const found = (Array.isArray(list.data) ? list.data : list.data?.containers || []).find((c) => c.name === CONTAINER && c.state === 'ACTIVE');
  if (found) return { vin, containerId: found.containerId };
  const made = await api(fetch, token, 'POST', '/customers/containers', { name: CONTAINER, purpose: 'Kilometrage', technicalDescriptors: wanted });
  if (!made.ok || !made.data?.containerId) throw new Error(`Création du conteneur BMW impossible (${made.status}).`);
  return { vin, containerId: made.data.containerId };
}

const num = (v) => { if (v == null || v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null; };

/** Met en forme la réponse « telematicData » : compteur, dernier trajet, position. */
export function parseTelematics(data) {
  const t = data?.telematicData || {};
  const val = (k) => t[KEYS[k]]?.value ?? null;
  const end = num(val('tripEnd'));
  return {
    odometer: num(val('odometer')),
    tripOdometer: num(val('tripOdometer')),
    // L'heure de fin est en secondes depuis 1970.
    tripEnd: end ? new Date(end * 1000).toISOString() : null,
    lat: num(val('lat')), lon: num(val('lon')),
    at: t[KEYS.odometer]?.timestamp || null,
  };
}

export async function readVehicle(fetch, token, vin, containerId) {
  const r = await api(fetch, token, 'GET', `/customers/vehicles/${vin}/telematicData?containerId=${containerId}`);
  if (!r.ok) return { error: r.status === 429 ? 'quota' : `HTTP ${r.status}`, status: r.status };
  return { reading: parseTelematics(r.data) };
}

/** Jour à Bruxelles (AAAA-MM-JJ) d'un instant. */
export const brusselsDay = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Brussels', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(d));

/**
 * Intègre un relevé à l'état connu : compteur du jour, et un trajet quand la
 * fin du dernier trajet a changé depuis le relevé précédent. Deux trajets
 * terminés entre deux relevés n'en font qu'un (la distance reste juste).
 */
export function applyReading(state, r, now = new Date()) {
  const s = { days: {}, trips: [], lastTripEnd: null, lastTripOdometer: null, ...(state || {}) };
  if (r.odometer == null) return { ...s, checkedAt: new Date(now).toISOString() };
  const days = { ...s.days, [brusselsDay(now)]: Math.round(r.odometer) };
  let trips = s.trips || [];
  const mark = r.tripOdometer ?? r.odometer;
  if (r.tripEnd && s.lastTripEnd && r.tripEnd !== s.lastTripEnd && s.lastTripOdometer != null) {
    const km = Math.round((mark - s.lastTripOdometer) * 10) / 10;
    // La position n'est celle de l'arrivée que si la voiture n'a pas roulé depuis.
    const parked = Math.abs(r.odometer - mark) < 0.6 && r.lat != null && r.lon != null;
    if (km >= 0.3) trips = [...trips, { end: r.tripEnd, km, ...(parked ? { lat: Math.round(r.lat * 1e5) / 1e5, lon: Math.round(r.lon * 1e5) / 1e5 } : {}) }].slice(-MAX_TRIPS);
  }
  return { ...s, days, trips, odometer: Math.round(r.odometer), lastTripEnd: r.tripEnd || s.lastTripEnd, lastTripOdometer: r.tripEnd ? mark : s.lastTripOdometer, checkedAt: new Date(now).toISOString() };
}
