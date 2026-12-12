import test from 'node:test';
import assert from 'node:assert/strict';
import { createLibraryRefresh } from '../renderer/src/library-refresh.js';
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
function fixture() {
  const state = { profileId: 'A', generation: 1, documents: [], barkparkDocs: [], settings: { barkpark: { enabled: true, server: 'https://one.example', dataset: 'production', catalogGeneration: 1 } } };
  const pending = [], errors = [], snapshots = [];
  const api = { docs: { list: async () => [{ id: 'local' }] }, barkpark: { list: () => { const d = deferred(); pending.push(d); return d.promise; } } };
  const refresh = createLibraryRefresh({ state, api, report: e => errors.push(e), render: () => snapshots.push(state.barkparkDocs.map(d => d.id)) });
  return { state, pending, errors, snapshots, refresh };
}
test('failed same-scope refresh preserves known notes and human organization', async () => {
  const f = fixture(); f.state.pages = { roots: ['bp:a'], children: {}, archiveFilter: 'kept' };
  const first = f.refresh(); f.pending[0].resolve([{ id: 'a' }]); await first;
  const second = f.refresh(); f.pending[1].reject(new Error('offline')); await second;
  assert.deepEqual(f.state.barkparkDocs, [{ id: 'a' }]);
  assert.deepEqual(f.state.pages, { roots: ['bp:a'], children: {}, archiveFilter: 'kept' });
  assert.match(f.errors[0], /offline.*last successful/);
});
test('latest refresh wins even when an earlier response arrives last', async () => {
  const f = fixture(), old = f.refresh(), recent = f.refresh();
  f.pending[1].resolve([{ id: 'new' }]); await recent;
  f.pending[0].resolve([{ id: 'old' }]); await old;
  assert.deepEqual(f.state.barkparkDocs, [{ id: 'new' }]);
});
test('superseded errors do not toast or clear newer results', async () => {
  const f = fixture(), old = f.refresh(), recent = f.refresh();
  f.pending[1].resolve([{ id: 'new' }]); await recent;
  f.pending[0].reject(new Error('stale')); await old;
  assert.equal(f.errors.length, 0); assert.equal(f.state.barkparkDocs[0].id, 'new');
});
for (const change of ['server', 'dataset', 'catalogGeneration', 'profile']) test(`${change} change clears prior catalog before awaiting and rejects stale results`, async () => {
  const f = fixture(), initial = f.refresh(); f.pending[0].resolve([{ id: 'known' }]); await initial;
  const old = f.refresh();
  if (change === 'profile') f.state.profileId = 'B'; else f.state.settings.barkpark[change] = 'changed';
  const fresh = f.refresh(); assert.deepEqual(f.state.barkparkDocs, []);
  f.pending[1].resolve([{ id: 'old' }]); await old; assert.deepEqual(f.state.barkparkDocs, []);
  f.pending[2].reject(new Error('unavailable')); await fresh;
  assert.deepEqual(f.state.barkparkDocs, []); assert.doesNotMatch(f.errors[0], /last successful/);
});
test('scope changing without another refresh still rejects an in-flight result', async () => {
  const f = fixture(), active = f.refresh(); f.state.settings.barkpark.enabled = false;
  f.pending[0].resolve([{ id: 'obsolete' }]); await active;
  assert.deepEqual(f.state.barkparkDocs, []);
  await f.refresh(); assert.equal(f.pending.length, 1);
});
test('initial render waits for local documents before Pages can be seeded', async () => {
  const f = fixture(), pending = f.refresh();
  assert.deepEqual(f.snapshots, []);
  f.pending[0].resolve([]); await pending;
  assert.deepEqual(f.state.documents, [{ id: 'local' }]); assert.equal(f.snapshots.length, 1);
});
test('a library that is away is said in plain words; any other refusal keeps its reason', async () => {
  const f = fixture();
  const first = f.refresh(); f.pending[0].resolve([{ id: 'a' }]); await first;
  const second = f.refresh(); f.pending[1].reject(new Error('503 Service Unavailable')); await second;
  assert.equal(f.errors[0], 'The library did not answer. It restarts by itself. Showing the last successful library.');
  const third = f.refresh(); f.pending[2].reject(new Error('[forbidden] This token may not list Papers')); await third;
  assert.equal(f.errors[1], 'Barkpark: This token may not list Papers Showing the last successful library.');
});
test('without join every call still starts its own listing; the earlier one is superseded as before', async () => {
  const f = fixture(), first = f.refresh(), second = f.refresh();
  assert.equal(f.pending.length, 2);
  f.pending[0].resolve([{ id: 'a' }]); f.pending[1].resolve([{ id: 'b' }]);
  assert.equal((await first).status, 'superseded'); assert.equal((await second).status, 'ready');
});
test('join returns the listing in flight instead of starting another, and leaves its caller\'s answer alone', async () => {
  const f = fixture(), background = f.refresh(), joined = f.refresh({ join: true });
  assert.equal(f.pending.length, 1, 'one api.barkpark.list() call');
  f.pending[0].resolve([{ id: 'a' }]);
  assert.equal((await background).status, 'ready');
  assert.deepEqual((await joined).documents, [{ id: 'a' }]);
  const alone = f.refresh({ join: true }); assert.equal(f.pending.length, 2, 'nothing in flight: join asks once');
  f.pending[1].reject(new Error('offline')); assert.equal((await alone).status, 'unavailable');
});
for (const order of ['newer first', 'joined first']) test(`a joined listing superseded by a newer refresh answers with the newer one (${order})`, async () => {
  const f = fixture(), joined = f.refresh({ join: true }), newer = f.refresh();
  if (order === 'newer first') { f.pending[1].resolve([{ id: 'new' }]); await newer; f.pending[0].reject(new Error('stale')); }
  else { f.pending[0].reject(new Error('stale')); f.pending[1].resolve([{ id: 'new' }]); }
  const answer = await joined;
  assert.equal(answer.status, 'ready'); assert.deepEqual(answer.documents, [{ id: 'new' }]); assert.equal(f.errors.length, 0);
});
test('a joined listing whose library changed meanwhile still answers superseded', async () => {
  const f = fixture(), joined = f.refresh({ join: true });
  f.state.settings.barkpark.dataset = 'staging'; const fresh = f.refresh();
  f.pending[0].resolve([{ id: 'old' }]); assert.equal((await joined).status, 'superseded');
  f.pending[1].resolve([]); await fresh;
});
