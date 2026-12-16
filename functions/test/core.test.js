import { test } from 'node:test';
import assert from 'node:assert/strict';
import { syncEntry, toPayload, brusselsDate, normalizeProjects, callPilotage } from '../pilotage-core.js';

// Faux serveur Pilotage : mémorise les appels, répond selon un scénario.
function fakePilotage(reply = () => ({ status: 201, body: { data: { id: 501 } } })) {
  const calls = [];
  const fetch = async (url, init) => {
    const call = { method: init.method, path: url.replace(/^https:\/\/pilotage\.wecocoon\.com\/api\/v1/, ''), body: init.body ? JSON.parse(init.body) : null, auth: init.headers.Authorization };
    calls.push(call);
    const r = reply(call);
    return { ok: r.status < 400, status: r.status, json: async () => r.body };
  };
  return { calls, ctx: { fetch, key: 'pp_test' } };
}
const entry = (o = {}) => ({
  userId: 'u1', clientId: 'nessy-u1', description: 'Correctifs flux', minutes: 80, billedMinutes: 90, rate: 80, flatPrice: null,
  date: new Date('2026-12-10T11:00:00Z'), pilotage: { projectId: 12, missionId: null, hourType: 'socle' }, ...o,
});

test('date à Bruxelles', () => {
  assert.equal(brusselsDate(new Date('2026-12-10T23:30:00Z')), '2026-12-11');
  assert.equal(brusselsDate({ seconds: Date.parse('2026-07-01T22:30:00Z') / 1000 }), '2026-07-02');
});

test('ligne Pilotage : temps facturé, source et identifiant externe', () => {
  const { payload } = toPayload(entry(), 'abc');
  assert.deepEqual(payload, { project_id: 12, mission_id: null, work_date: '2026-12-10', period: 'day', minutes: 90, description: 'Correctifs flux', hour_type: 'socle', source: 'kopek', external_id: 'abc' });
});

test('création puis aucune boucle sur la réécriture du statut', async () => {
  const f = fakePilotage();
  const r = await syncEntry({ before: null, after: entry(), entryId: 'abc', ctx: f.ctx });
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].method, 'POST'); assert.equal(f.calls[0].auth, 'Bearer pp_test');
  assert.equal(r.sync.state, 'ok'); assert.equal(r.sync.pilotageId, 501);
  const again = await syncEntry({ before: entry(), after: entry({ sync: r.sync }), entryId: 'abc', ctx: f.ctx });
  assert.equal(again.sync, undefined); assert.equal(f.calls.length, 1);
});

test('modification : renvoyée (idempotent côté Pilotage)', async () => {
  const f = fakePilotage(() => ({ status: 200, body: { data: { id: 501 } } }));
  const prev = entry({ sync: { state: 'ok', pilotageId: 501, hash: 'x' } });
  const r = await syncEntry({ before: prev, after: { ...prev, billedMinutes: 120 }, entryId: 'abc', ctx: f.ctx });
  assert.equal(f.calls[0].body.minutes, 120); assert.equal(r.sync.state, 'ok');
});

test('refus métier : statut erreur avec le détail, sans nouvel essai automatique', async () => {
  const f = fakePilotage(() => ({ status: 422, body: { error: { code: 'validation_failed', message: 'Données invalides.', details: ['Mois clôturé.'] } } }));
  const r = await syncEntry({ before: null, after: entry(), entryId: 'abc', ctx: f.ctx });
  assert.equal(r.sync.state, 'error'); assert.equal(r.sync.message, 'Données invalides. Mois clôturé.'); assert.equal(r.sync.retryable, false);
  const again = await syncEntry({ before: entry(), after: entry({ sync: r.sync }), entryId: 'abc', ctx: f.ctx });
  assert.equal(again.sync, undefined); assert.equal(f.calls.length, 1);
  // « Réessayer » dans Kopek change syncRequest : la ligne repart.
  const retry = await syncEntry({ before: entry(), after: entry({ sync: r.sync, syncRequest: 2 }), entryId: 'abc', ctx: f.ctx });
  assert.equal(f.calls.length, 2); assert.equal(retry.sync.state, 'error');
});

test('erreur passagère marquée comme réessayable', async () => {
  const f = fakePilotage(() => ({ status: 429, body: { error: { code: 'rate_limited', message: 'Trop de requêtes.' } } }));
  const r = await syncEntry({ before: null, after: entry(), entryId: 'abc', ctx: f.ctx });
  assert.equal(r.sync.retryable, true);
});

test('suppression dans Kopek → suppression chez Pilotage', async () => {
  const f = fakePilotage(() => ({ status: 200, body: { data: {} } }));
  const r = await syncEntry({ before: entry({ sync: { state: 'ok', pilotageId: 501 } }), after: null, entryId: 'abc', ctx: f.ctx });
  assert.equal(f.calls[0].method, 'DELETE'); assert.equal(f.calls[0].path, '/time-entries/501'); assert.equal(r.sync, undefined); assert.equal(r.log, undefined);
});

test('suppression refusée (mois clôturé) → journal', async () => {
  const f = fakePilotage(() => ({ status: 403, body: { error: { code: 'forbidden', message: 'Mois clôturé.' } } }));
  const r = await syncEntry({ before: entry({ sync: { state: 'ok', pilotageId: 501 } }), after: null, entryId: 'abc', ctx: f.ctx });
  assert.match(r.log.message, /Mois clôturé/); assert.equal(r.log.pilotageId, 501);
});

test('passée à un autre client → retirée de Pilotage, statut effacé', async () => {
  const f = fakePilotage(() => ({ status: 200, body: {} }));
  const prev = entry({ sync: { state: 'ok', pilotageId: 501 } });
  const r = await syncEntry({ before: prev, after: { ...prev, clientId: 'autre' }, entryId: 'abc', ctx: f.ctx });
  assert.equal(f.calls[0].method, 'DELETE'); assert.equal(r.sync, null);
});

test('autres clients : jamais envoyés', async () => {
  const f = fakePilotage();
  const r = await syncEntry({ before: null, after: entry({ clientId: 'atelier' }), entryId: 'abc', ctx: f.ctx });
  assert.equal(f.calls.length, 0); assert.equal(r.sync, undefined);
});

test('sans projet ou forfait : non envoyée, raison affichée, pas de boucle', async () => {
  const f = fakePilotage();
  const r = await syncEntry({ before: null, after: entry({ pilotage: null }), entryId: 'abc', ctx: f.ctx });
  assert.equal(r.sync.state, 'skipped'); assert.match(r.sync.message, /projet/);
  const again = await syncEntry({ before: null, after: entry({ pilotage: null, sync: r.sync }), entryId: 'abc', ctx: f.ctx });
  assert.equal(again.sync, undefined);
  const flat = await syncEntry({ before: null, after: entry({ flatPrice: 300 }), entryId: 'abc', ctx: f.ctx });
  assert.match(flat.sync.message, /Forfait/); assert.equal(f.calls.length, 0);
});

test('Pilotage injoignable : erreur réessayable, pas d\'exception', async () => {
  const ctx = { fetch: async () => { throw new Error('ECONNRESET'); }, key: 'k' };
  const r = await callPilotage(ctx, 'GET', '/me');
  assert.equal(r.ok, false); assert.equal(r.status, 0);
});

test('référentiel : formes tolérées', () => {
  const p = normalizeProjects({ data: undefined, projects: [{ id: 3, name: 'Site', client_id: 7, entity: 'wecocoon', is_socle: 1, missions: [{ id: 9, name: 'SEO' }] }] }, [{ id: 7, name: 'Client X' }]);
  assert.deepEqual(p[0], { id: 3, name: 'Site', clientId: 7, clientName: 'Client X', entity: 'wecocoon', status: '', isSocle: true, missions: [{ id: 9, name: 'SEO', status: '' }] });
  const q = normalizeProjects({ projects: [{ id: 1, name: 'A' }], missions: [{ id: 2, project_id: 1, name: 'M' }] }, { clients: [] });
  assert.equal(q[0].missions[0].id, 2);
});

import { syncAll, localSyncState } from '../pilotage-core.js';

test('état local : à envoyer, puis ok, puis modifiée', async () => {
  const f = fakePilotage();
  const e = { id: 'a1', ...entry() };
  assert.equal(localSyncState(e, 'a1').state, 'pending');
  const r = await syncEntry({ before: null, after: e, entryId: 'a1', ctx: f.ctx });
  assert.equal(localSyncState({ ...e, sync: r.sync }, 'a1').state, 'ok');
  const edited = localSyncState({ ...e, sync: r.sync, billedMinutes: 120 }, 'a1');
  assert.equal(edited.state, 'pending'); assert.equal(edited.changed, true);
  assert.equal(localSyncState({ ...e, clientId: 'autre' }, 'a1'), null);
  assert.equal(localSyncState({ ...e, pilotage: null }, 'a1').state, 'skipped');
});

test('lot : envoie, retire les supprimées, ignore les autres comptes et clients', async () => {
  const f = fakePilotage((c) => (c.method === 'DELETE' ? { status: 200, body: {} } : { status: 201, body: { data: { id: 600 } } }));
  const entries = [
    { id: 'n1', ...entry() },                                                    // nouvelle → POST
    { id: 'n2', ...entry({ deleted: true, sync: { state: 'ok', pilotageId: 42 } }) }, // supprimée → DELETE + effacée
    { id: 'n3', ...entry({ deleted: true }) },                                   // supprimée jamais envoyée → effacée sans appel
    { id: 'x1', ...entry({ clientId: 'atelier' }) },                             // autre client → rien
    { id: 'z1', ...entry({ userId: 'intrus', clientId: 'nessy-intrus' }) },      // autre compte → rien
  ];
  const { ops, stats } = await syncAll({ entries, ctx: f.ctx, ownerUid: 'u1' });
  assert.deepEqual(f.calls.map((c) => `${c.method} ${c.path}`), ['POST /time-entries', 'DELETE /time-entries/42']);
  assert.deepEqual(ops.map((o) => `${o.op}:${o.id}`), ['update:n1', 'delete:n2', 'delete:n3']);
  assert.equal(stats.sent, 1); assert.equal(stats.deleted, 1);
  // Deuxième passage avec les statuts écrits : plus rien à faire.
  const again = await syncAll({ entries: [{ id: 'n1', ...entry({ sync: ops[0].data.sync }) }], ctx: f.ctx, ownerUid: 'u1' });
  assert.equal(again.ops.length, 0); assert.equal(f.calls.length, 2);
});

test('lot : suppression refusée → reste marquée, avec le motif', async () => {
  const f = fakePilotage(() => ({ status: 403, body: { error: { code: 'forbidden', message: 'Mois clôturé.' } } }));
  const { ops, stats } = await syncAll({ entries: [{ id: 'n2', ...entry({ deleted: true, sync: { state: 'ok', pilotageId: 42 } }) }], ctx: f.ctx, ownerUid: 'u1' });
  assert.equal(ops[0].op, 'update'); assert.match(ops[0].data.sync.message, /Mois clôturé/); assert.equal(ops[0].data.sync.pilotageId, 42);
  assert.equal(stats.errors, 1);
});

test('relais automatique : une prestation marquée supprimée est retirée, pas renvoyée', async () => {
  const f = fakePilotage(() => ({ status: 200, body: {} }));
  const e = entry({ deleted: true, sync: { state: 'ok', pilotageId: 42, hash: 'h' } });
  const r = await syncEntry({ before: { ...e, deleted: false }, after: e, entryId: 'abc', ctx: f.ctx });
  assert.deepEqual(f.calls.map((c) => c.method), ['DELETE']); assert.equal(r.remove, true);
});

import { describeShape } from '../pilotage-core.js';

test('référentiel : projets sous data/items ou rangés dans les clients', () => {
  assert.equal(normalizeProjects({ items: [{ id: 1, name: 'A' }] }, []).length, 1);
  assert.equal(normalizeProjects({ data: { projects: [{ id: 1, title: 'A' }] } }, [])[0].name, 'A');
  const nested = normalizeProjects([{ id: 7, name: 'Client X', projects: [{ id: 3, name: 'Site', entity: 'wecocoon' }] }], []);
  assert.deepEqual([nested[0].id, nested[0].clientName, nested[0].entity], [3, 'Client X', 'wecocoon']);
  const viaClients = normalizeProjects([], [{ id: 7, name: 'Client X', projects: [{ id: 4, name: 'Appli' }] }]);
  assert.equal(viaClients[0].clientName, 'Client X');
});

test('diagnostic de forme : aucune valeur, seulement la structure', () => {
  const d = describeShape({ projects: [{ id: 3, name: 'Secret client', entity: 'wecocoon' }], total: 1 });
  assert.equal(d, '{ projects: tableau(1) de { id: number, name: string, entity: string }, total: number }');
  assert.doesNotMatch(d, /Secret|wecocoon/);
});

test('prestation exclue manuellement : jamais envoyée, retirée si déjà envoyée', async () => {
  const { toPayload, syncEntry } = await import('../pilotage-core.js');
  const e = { userId: 'u', clientId: 'nessy-u', date: new Date('2026-12-01T12:00:00Z'), description: 'Report', billedMinutes: 360, minutes: 360, rate: 80, pilotage: { projectId: '1', hourType: 'execution' }, pilotageExclude: true };
  assert.ok(toPayload(e, 'x').skip);
  const calls = [];
  const ctx = { key: 'k', fetch: async (url, opt) => { calls.push(opt.method); return { ok: true, status: 204, text: async () => '' }; } };
  const r = await syncEntry({ after: { ...e, sync: { state: 'ok', pilotageId: 9 } }, entryId: 'x', ctx });
  assert.equal(r.sync.state, 'skipped');
  assert.deepEqual(calls, ['DELETE']);
});
