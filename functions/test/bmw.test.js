import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTelematics, applyReading, KEYS, refreshTokens } from '../bmw-core.js';

const tele = (o) => ({ telematicData: Object.fromEntries(Object.entries(o).map(([k, value]) => [KEYS[k], { value: String(value), timestamp: '2026-12-24T10:52:50.000Z' }])) });

test('lecture de la réponse BMW', () => {
  const r = parseTelematics(tele({ odometer: 144369, tripOdometer: 144369.05, tripEnd: 1798048671, lat: 50.5, lon: 4.5 }));
  assert.equal(r.odometer, 144369);
  assert.equal(r.tripEnd, '2026-12-23T17:57:51.000Z');
  assert.equal(r.at, '2026-12-24T10:52:50.000Z');
  assert.equal(parseTelematics({}).odometer, null);
});

test('premier relevé : compteur du jour, aucun trajet inventé', () => {
  const s = applyReading(null, { odometer: 144369, tripOdometer: 144369.05, tripEnd: 'A', lat: 50.5, lon: 4.5 }, new Date('2026-12-24T11:00:00Z'));
  assert.deepEqual(s.days, { '2026-12-24': 144369 });
  assert.equal(s.trips.length, 0);
  assert.equal(s.lastTripEnd, 'A');
});

test('nouveau trajet détecté, avec le lieu seulement si la voiture est à l\'arrêt', () => {
  let s = applyReading(null, { odometer: 100, tripOdometer: 100, tripEnd: 'A', lat: 1, lon: 1 }, new Date('2026-12-24T11:00:00Z'));
  s = applyReading(s, { odometer: 100, tripOdometer: 100, tripEnd: 'A', lat: 1, lon: 1 }, new Date('2026-12-24T12:00:00Z'));
  assert.equal(s.trips.length, 0);
  s = applyReading(s, { odometer: 148.2, tripOdometer: 148.2, tripEnd: 'B', lat: 50.123456, lon: 4.5 }, new Date('2026-12-24T23:30:00Z'));
  assert.deepEqual(s.trips, [{ end: 'B', km: 48.2, lat: 50.12346, lon: 4.5 }]);
  assert.equal(s.days['2026-12-25'], 148);
  s = applyReading(s, { odometer: 230, tripOdometer: 200, tripEnd: 'C', lat: 9, lon: 9 }, new Date('2026-12-26T09:00:00Z'));
  assert.deepEqual(s.trips[1], { end: 'C', km: 51.8 });
  s = applyReading(s, { odometer: null }, new Date('2026-12-26T10:00:00Z'));
  assert.equal(s.trips.length, 2);
});

test('renouvellement du jeton : succès et expiration', async () => {
  const ok = async () => ({ ok: true, status: 200, json: async () => ({ access_token: 'a', refresh_token: 'r2' }) });
  assert.equal((await refreshTokens(ok, 'c', 'r1')).tokens.refresh_token, 'r2');
  const ko = async () => ({ ok: false, status: 400, json: async () => ({ error: 'invalid_grant' }) });
  assert.deepEqual(await refreshTokens(ko, 'c', 'r1'), { error: 'invalid_grant', expired: true });
});
