// P4 slice 1 (#7): incremental pull from a cloud Barkpark into a profile's local runtime.
// Both ends are contract fakes on port 0 (tests/fixtures/sync-barkpark-fake.mjs);
// no real or production Barkpark is contacted.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startFakeBarkpark } from './fixtures/sync-barkpark-fake.mjs';
const require = createRequire(import.meta.url);
const { pullChanges, cloudSource, localTarget, resumeCursor, stateName, OVERLAP_MS } = require('../main/sync-pull');
const { createStore } = require('../main/store');

const PROFILE = '22222222-2222-4222-8222-222222222222';

async function setup(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bd-sync-pull-'));
  const cloudServer = await startFakeBarkpark({ workspace: 'acme', project: 'notes', token: 'cloud-token' });
  const localServer = await startFakeBarkpark({ workspace: 'default', project: 'default', token: 'local-token', projectId: 'local' });
  t.after(async () => { await cloudServer.close(); await localServer.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const store = createStore(path.join(root, 'profile'));
  const cloud = cloudSource({ server: cloudServer.url, token: cloudServer.token, workspace: 'acme', project: 'notes', dataset: 'production' });
  const local = localTarget({ server: localServer.url, token: localServer.token, workspace: 'default', project: 'default', dataset: 'production', assertOwned: async () => true });
  let clock = 1_000_000;
  const env = {
    store, cloud, local, cloudServer, localServer,
    tick(ms) { clock += ms; },
    pull: (extra = {}) => pullChanges({ store, profileId: PROFILE, cloud, local, now: () => clock, ...extra }),
    localWrites: () => localServer.requests.filter(r => r.method === 'POST').length,
    statePath: () => store.filePath(stateName(PROFILE, cloud.scope)),
  };
  return env;
}

test('first pull copies every visible cloud document and records the cursor', async t => {
  const env = await setup(t);
  env.cloudServer.put('paper', 'alpha', { title: 'Alpha' });
  env.cloudServer.put('paper', 'beta', { title: 'Beta' });
  env.cloudServer.put('paper', 'drafts.gamma', { title: 'Gamma draft' });
  const result = await env.pull();
  assert.deepEqual({ written: result.written, deleted: result.deleted, held: result.held, from: result.from, cursor: result.cursor },
    { written: 3, deleted: 0, held: [], from: '0', cursor: '3' });
  assert.equal(env.localServer.get('paper', 'alpha').title, 'Alpha');
  assert.equal(env.localServer.get('paper', 'beta').title, 'Beta');
  assert.equal(env.localServer.get('paper', 'drafts.gamma').title, 'Gamma draft');
  assert.equal(env.localServer.get('paper', 'gamma'), null, 'a draft stays a draft locally');
  const saved = JSON.parse(fs.readFileSync(env.statePath(), 'utf8'));
  assert.equal(saved.profileId, PROFILE);
  assert.deepEqual(saved.scope, { server: env.cloudServer.url, workspace: 'acme', project: 'notes', dataset: 'production' });
  assert.deepEqual(saved.checkpoints.map(c => c.cursor), ['0', '3']);
  assert.ok(env.cloudServer.requests.every(r => !r.path.startsWith('/v1/')), 'the pull uses project-scoped routes only');
});

test('incremental pull resumes from a cursor at least 60 s old and reads only what changed', async t => {
  const env = await setup(t);
  env.cloudServer.put('paper', 'alpha', { title: 'Alpha' });
  env.cloudServer.put('paper', 'beta', { title: 'Beta' });
  await env.pull();
  const writesAfterFirst = env.localWrites();
  env.tick(OVERLAP_MS + 1);
  env.cloudServer.put('paper', 'alpha', { title: 'Alpha, edited in the cloud' });
  env.cloudServer.put('paper', 'delta', { title: 'Delta' });
  const second = await env.pull();
  assert.equal(second.from, '2', 'resumes from the first pull\'s cursor once it is old enough');
  assert.deepEqual([second.written, second.skipped, second.cursor], [2, 0, '4']);
  assert.equal(env.localWrites() - writesAfterFirst, 2);
  assert.equal(env.localServer.get('paper', 'alpha').title, 'Alpha, edited in the cloud');
  assert.equal(env.localServer.get('paper', 'delta').title, 'Delta');
  assert.ok(env.cloudServer.requests.some(r => r.path.endsWith('/changes/production') && r.search.includes('since=2')));
});

test('pages through has_more and records each page', async t => {
  const env = await setup(t);
  for (let i = 0; i < 5; i++) env.cloudServer.put('paper', 'p' + i, { title: 'P' + i });
  const result = await env.pull({ limit: 2 });
  assert.deepEqual([result.pages, result.written, result.cursor, result.more], [3, 5, '5', false]);
  env.cloudServer.put('paper', 'p5', { title: 'P5' });
  env.cloudServer.put('paper', 'p6', { title: 'P6' });
  env.tick(OVERLAP_MS + 1);
  const capped = await env.pull({ limit: 1, maxPages: 1 });
  assert.deepEqual([capped.pages, capped.written, capped.cursor, capped.more], [1, 1, '6', true]);
  for (let i = 0; i < 5; i++) assert.equal(env.localServer.get('paper', 'p' + i).title, 'P' + i);
});

test('a cloud delete removes the local copy sync wrote', async t => {
  const env = await setup(t);
  env.cloudServer.put('paper', 'alpha', { title: 'Alpha' });
  env.cloudServer.put('paper', 'beta', { title: 'Beta' });
  await env.pull();
  env.tick(OVERLAP_MS + 1);
  env.cloudServer.remove('paper', 'beta');
  const result = await env.pull();
  assert.deepEqual([result.deleted, result.written], [1, 0]);
  assert.equal(env.localServer.get('paper', 'beta'), null);
  assert.equal(env.localServer.get('paper', 'alpha').title, 'Alpha');
});

test('a publish that folds a draft into its published twin lands locally', async t => {
  const env = await setup(t);
  env.cloudServer.put('paper', 'drafts.memo', { title: 'Memo draft' });
  await env.pull();
  env.tick(OVERLAP_MS + 1);
  env.cloudServer.put('paper', 'memo', { title: 'Memo' });
  env.cloudServer.remove('paper', 'drafts.memo');
  const result = await env.pull();
  assert.deepEqual([result.deleted, result.written, result.held], [1, 1, []]);
  assert.equal(env.localServer.get('paper', 'drafts.memo'), null);
  assert.equal(env.localServer.get('paper', 'memo').title, 'Memo');
});

test('re-reading the overlap window neither duplicates writes nor resurrects a delete', async t => {
  const env = await setup(t);
  env.cloudServer.put('paper', 'alpha', { title: 'Alpha' });
  env.cloudServer.put('paper', 'beta', { title: 'Beta' });
  await env.pull();
  env.cloudServer.remove('paper', 'beta');
  env.tick(5_000);
  const second = await env.pull();
  assert.equal(second.from, '0', 'inside 60 s the overlap reaches back to the floor');
  assert.equal(second.deleted, 1);
  const writes = env.localWrites();
  // limit 1 splits beta's create (cursor 2) and its delete (cursor 3) into
  // separate pages: the create's page still reports the row gone, as it is now.
  for (const limit of [1, 2, 100]) {
    env.tick(5_000);
    const again = await env.pull({ limit });
    assert.equal(again.from, '0');
    assert.deepEqual([again.written, again.deleted, again.held], [0, 0, []]);
  }
  assert.equal(env.localWrites(), writes, 'no local write while re-reading');
  assert.equal(env.localServer.get('paper', 'beta'), null, 'the delete stays a delete');
  assert.equal(env.localServer.get('paper', 'alpha').title, 'Alpha');
});

test('a write that commits below an already-read cursor is caught by the overlap', async t => {
  const env = await setup(t);
  env.cloudServer.put('paper', 'alpha', { title: 'Alpha' });
  await env.pull(); // cursor 1 at t0
  env.tick(OVERLAP_MS + 1);
  const late = env.cloudServer.put('paper', 'slow', { title: 'Slow commit' }, { pending: true }); // id 2, not yet visible
  env.cloudServer.put('paper', 'fast', { title: 'Fast commit' }); // id 3
  const second = await env.pull();
  assert.deepEqual([second.from, second.cursor, second.written], ['1', '3', 1]);
  assert.equal(env.localServer.get('paper', 'slow'), null);
  env.cloudServer.commit(late);
  env.tick(10_000);
  const third = await env.pull();
  assert.equal(third.from, '1', 'cursor 3 is younger than 60 s, so resume below it');
  assert.equal(third.written, 1);
  assert.equal(env.localServer.get('paper', 'slow').title, 'Slow commit');
});

test('missing access is not deletion: a document the caller can no longer read stays local', async t => {
  const env = await setup(t);
  env.cloudServer.put('paper', 'shared', { title: 'Shared' });
  env.cloudServer.put('paper', 'theirs', { title: 'Owner scoped' });
  await env.pull();
  env.tick(OVERLAP_MS + 1);
  // Owner-scoped: the row is deleted by its owner, and its tombstone reaches only the owner.
  env.cloudServer.hideTombstone('paper', 'theirs');
  env.cloudServer.remove('paper', 'theirs');
  // Grant change: the row still exists but the caller can no longer read it.
  env.cloudServer.put('paper', 'shared', { title: 'Shared, now outside the grant' });
  env.cloudServer.hide('paper', 'shared');
  const result = await env.pull();
  assert.deepEqual([result.written, result.deleted], [0, 0]);
  assert.equal(env.localServer.get('paper', 'theirs').title, 'Owner scoped');
  assert.equal(env.localServer.get('paper', 'shared').title, 'Shared');
});

for (const [status, code] of [[404, 'not_found'], [403, 'not_a_member'], [403, 'dataset_not_bound'], [401, 'unauthorized']]) {
  test(`a ${status} ${code} from the changes feed leaves the local profile untouched`, async t => {
    const env = await setup(t);
    env.cloudServer.put('paper', 'alpha', { title: 'Alpha' });
    await env.pull();
    const stateBefore = fs.readFileSync(env.statePath(), 'utf8');
    const localBefore = env.localServer.get('paper', 'alpha');
    const writes = env.localWrites();
    env.tick(OVERLAP_MS + 1);
    env.cloudServer.put('paper', 'alpha', { title: 'Alpha v2' });
    env.cloudServer.refuseNext(status, code);
    await assert.rejects(env.pull(), error => error.code === 'sync_http' && error.status === status && error.serverCode === code && !error.message.includes('token'));
    assert.equal(env.localWrites(), writes, 'no local write');
    assert.deepEqual(env.localServer.get('paper', 'alpha'), localBefore);
    assert.equal(fs.readFileSync(env.statePath(), 'utf8'), stateBefore, 'the cursor did not move');
    // The next pull is unaffected.
    const retry = await env.pull();
    assert.equal(retry.written, 1);
  });
}

test('a refused first pull writes neither documents nor a cursor', async t => {
  const env = await setup(t);
  env.cloudServer.put('paper', 'alpha', { title: 'Alpha' });
  env.cloudServer.refuseNext(403, 'not_a_member');
  await assert.rejects(env.pull(), { code: 'sync_http', status: 403 });
  assert.equal(env.localWrites(), 0);
  assert.equal(fs.existsSync(env.statePath()), false);
});

test('a scope the server does not know is a 404 and nothing changes', async t => {
  const env = await setup(t);
  const wrong = cloudSource({ server: env.cloudServer.url, token: env.cloudServer.token, workspace: 'acme', project: 'gone', dataset: 'production' });
  await assert.rejects(pullChanges({ store: env.store, profileId: PROFILE, cloud: wrong, local: env.local }), { code: 'sync_http', status: 404 });
  assert.equal(env.localWrites(), 0);
  assert.equal(fs.existsSync(env.store.filePath(stateName(PROFILE, wrong.scope))), false);
});

test('a malformed page is refused before any local write', async t => {
  const env = await setup(t);
  const bad = { ...env.cloud, changes: async () => ({ changes: [{ doc_id: 'x', type: 'paper', deleted: 'no', cursor: '1' }], cursor: '1', has_more: false }) };
  await assert.rejects(pullChanges({ store: env.store, profileId: PROFILE, cloud: bad, local: env.local }), { code: 'sync_invalid_response' });
  const backwards = { ...env.cloud, changes: async () => ({ changes: [], cursor: '0', has_more: false }) };
  env.cloudServer.put('paper', 'alpha', { title: 'Alpha' });
  await env.pull();
  env.tick(OVERLAP_MS + 1);
  await assert.rejects(pullChanges({ store: env.store, profileId: PROFILE, cloud: backwards, local: env.local, now: () => 10_000_000 }), { code: 'sync_invalid_response' });
});

test('pull holds a document edited locally instead of overwriting or deleting it', async t => {
  const env = await setup(t);
  env.cloudServer.put('paper', 'alpha', { title: 'Alpha' });
  env.cloudServer.put('paper', 'beta', { title: 'Beta' });
  env.localServer.put('paper', 'mine', { title: 'Local only' });
  env.cloudServer.put('paper', 'mine', { title: 'Same id in the cloud' });
  const first = await env.pull();
  assert.deepEqual(first.held, [{ type: 'paper', docId: 'mine', reason: 'local_only' }]);
  assert.equal(env.localServer.get('paper', 'mine').title, 'Local only');
  env.localServer.put('paper', 'alpha', { title: 'Alpha, edited offline' });
  env.localServer.put('paper', 'beta', { title: 'Beta, edited offline' });
  env.tick(OVERLAP_MS + 1);
  env.cloudServer.put('paper', 'alpha', { title: 'Alpha, edited in the cloud' });
  env.cloudServer.remove('paper', 'beta');
  const second = await env.pull();
  assert.deepEqual(second.held.map(h => [h.docId, h.reason]).sort(), [['alpha', 'local_changed'], ['beta', 'local_changed']]);
  assert.equal(env.localServer.get('paper', 'alpha').title, 'Alpha, edited offline');
  assert.equal(env.localServer.get('paper', 'beta').title, 'Beta, edited offline');
  const saved = JSON.parse(fs.readFileSync(env.statePath(), 'utf8'));
  assert.deepEqual(Object.values(saved.held).map(h => h.docId).sort(), ['alpha', 'beta', 'mine']);
});

test('a state file from another profile or scope is refused', async t => {
  const env = await setup(t);
  await env.pull();
  const file = env.statePath();
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...saved, profileId: '33333333-3333-4333-8333-333333333333' }));
  await assert.rejects(env.pull(), { code: 'sync_state' });
  assert.equal(env.localWrites(), 0);
});

test('the local target refuses a non-loopback server or a lost ownership', async t => {
  assert.throws(() => localTarget({ server: 'https://cloud.example', token: 't', workspace: 'default', project: 'default', dataset: 'production', assertOwned: async () => true }), { code: 'sync_scope' });
  const env = await setup(t);
  env.cloudServer.put('paper', 'alpha', { title: 'Alpha' });
  const disowned = localTarget({ server: env.localServer.url, token: env.localServer.token, workspace: 'default', project: 'default', dataset: 'production', assertOwned: async () => false });
  await assert.rejects(pullChanges({ store: env.store, profileId: PROFILE, cloud: env.cloud, local: disowned }), { code: 'sync_target_owner' });
  assert.equal(env.localWrites(), 0);
});

test('resumeCursor picks the newest cursor at least 60 s old', () => {
  const checkpoints = [{ cursor: '0', receivedAt: 0 }, { cursor: '10', receivedAt: 1000 }, { cursor: '20', receivedAt: 50_000 }, { cursor: '30', receivedAt: 100_000 }];
  assert.equal(resumeCursor(checkpoints, 1000 + OVERLAP_MS), '10');
  assert.equal(resumeCursor(checkpoints, 1000 + OVERLAP_MS - 1), '0');
  assert.equal(resumeCursor(checkpoints, 200_000), '30');
});
