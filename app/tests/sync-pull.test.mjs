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
const { pullChanges, cloudSource, localTarget, stateName } = require('../main/sync-pull');
const { createStore } = require('../main/store');

const PROFILE = '22222222-2222-4222-8222-222222222222';
// Time between two runs. Sync keeps no re-read window, so any step will do.
const TICK_MS = 60_001;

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
    tick(ms = TICK_MS) { clock += ms; },
    pull: (extra = {}) => pullChanges({ store, profileId: PROFILE, cloud, local, now: () => clock, ...extra }),
    localWrites: () => localServer.requests.filter(r => r.method === 'POST').length,
    statePath: () => store.filePath(stateName(PROFILE, cloud.scope)),
    state: () => JSON.parse(fs.readFileSync(store.filePath(stateName(PROFILE, cloud.scope)), 'utf8')),
    sentSince: () => cloudServer.requests.filter(r => r.path.endsWith('/changes/production')).map(r => new URLSearchParams(r.search).get('since')),
  };
  return env;
}

test('first pull copies every visible cloud document and records the cursor', async t => {
  const env = await setup(t);
  env.cloudServer.put('note', 'alpha', { title: 'Alpha' });
  env.cloudServer.put('note', 'beta', { title: 'Beta' });
  env.cloudServer.put('note', 'drafts.gamma', { title: 'Gamma draft' });
  const result = await env.pull();
  assert.deepEqual({ written: result.written, deleted: result.deleted, held: result.held, from: result.from, cursor: result.cursor },
    { written: 3, deleted: 0, held: [], from: '0', cursor: env.cloudServer.cursorAt(3) });
  assert.match(result.cursor, /^c1\.[A-Za-z0-9_-]+$/, 'the cursor is the opaque string the server sent');
  assert.equal(env.localServer.get('note', 'alpha').title, 'Alpha');
  assert.equal(env.localServer.get('note', 'beta').title, 'Beta');
  assert.equal(env.localServer.get('note', 'drafts.gamma').title, 'Gamma draft');
  assert.equal(env.localServer.get('note', 'gamma'), null, 'a draft stays a draft locally');
  const saved = JSON.parse(fs.readFileSync(env.statePath(), 'utf8'));
  assert.equal(saved.profileId, PROFILE);
  assert.deepEqual(saved.scope, { server: env.cloudServer.url, workspace: 'acme', project: 'notes', dataset: 'production' });
  assert.deepEqual([saved.version, saved.cursor, saved.checkpoints], [2, env.cloudServer.cursorAt(3), undefined]);
  assert.ok(env.cloudServer.requests.every(r => !r.path.startsWith('/v1/')), 'the pull uses project-scoped routes only');
});

test('incremental pull resumes from the latest cursor, sent back as it came, and reads only what changed', async t => {
  const env = await setup(t);
  env.cloudServer.put('note', 'alpha', { title: 'Alpha' });
  env.cloudServer.put('note', 'beta', { title: 'Beta' });
  const first = await env.pull();
  const writesAfterFirst = env.localWrites();
  // No wait: the feed is gap-free, so the latest cursor is safe at once.
  env.cloudServer.put('note', 'alpha', { title: 'Alpha, edited in the cloud' });
  env.cloudServer.put('note', 'delta', { title: 'Delta' });
  const second = await env.pull();
  assert.equal(second.from, first.cursor, 'resumes from the first pull\'s cursor');
  assert.deepEqual([second.written, second.skipped, second.cursor], [2, 0, env.cloudServer.cursorAt(4)]);
  assert.equal(env.localWrites() - writesAfterFirst, 2);
  assert.equal(env.localServer.get('note', 'alpha').title, 'Alpha, edited in the cloud');
  assert.equal(env.localServer.get('note', 'delta').title, 'Delta');
  assert.deepEqual(env.sentSince(), ['0', first.cursor], 'the cursor goes back byte for byte');
  const third = await env.pull();
  assert.deepEqual([third.from, third.written, third.skipped, third.cursor], [second.cursor, 0, 0, second.cursor], 'nothing is re-read');
});

test('pages through has_more and records each page', async t => {
  const env = await setup(t);
  for (let i = 0; i < 5; i++) env.cloudServer.put('note', 'p' + i, { title: 'P' + i });
  const result = await env.pull({ limit: 2 });
  assert.deepEqual([result.pages, result.written, result.cursor, result.more], [3, 5, env.cloudServer.cursorAt(5), false]);
  assert.deepEqual(env.sentSince(), ['0', env.cloudServer.cursorAt(2), env.cloudServer.cursorAt(4)], 'each page resumes from the one before');
  env.cloudServer.put('note', 'p5', { title: 'P5' });
  env.cloudServer.put('note', 'p6', { title: 'P6' });
  env.tick();
  const capped = await env.pull({ limit: 1, maxPages: 1 });
  assert.deepEqual([capped.pages, capped.written, capped.cursor, capped.more], [1, 1, env.cloudServer.cursorAt(6), true]);
  for (let i = 0; i < 5; i++) assert.equal(env.localServer.get('note', 'p' + i).title, 'P' + i);
});

test('a cloud delete removes the local copy sync wrote', async t => {
  const env = await setup(t);
  env.cloudServer.put('note', 'alpha', { title: 'Alpha' });
  env.cloudServer.put('note', 'beta', { title: 'Beta' });
  await env.pull();
  env.tick();
  env.cloudServer.remove('note', 'beta');
  const result = await env.pull();
  assert.deepEqual([result.deleted, result.written], [1, 0]);
  assert.equal(env.localServer.get('note', 'beta'), null);
  assert.equal(env.localServer.get('note', 'alpha').title, 'Alpha');
});

test('a publish that folds a draft into its published twin lands locally', async t => {
  const env = await setup(t);
  env.cloudServer.put('note', 'drafts.memo', { title: 'Memo draft' });
  await env.pull();
  env.tick();
  env.cloudServer.put('note', 'memo', { title: 'Memo' });
  env.cloudServer.remove('note', 'drafts.memo');
  const result = await env.pull();
  assert.deepEqual([result.deleted, result.written, result.held], [1, 1, []]);
  assert.equal(env.localServer.get('note', 'drafts.memo'), null);
  assert.equal(env.localServer.get('note', 'memo').title, 'Memo');
});

test('a cursor the server no longer accepts starts over from 0, without duplicating writes or resurrecting a delete', async t => {
  const env = await setup(t);
  env.cloudServer.put('note', 'alpha', { title: 'Alpha' });
  env.cloudServer.put('note', 'beta', { title: 'Beta' });
  await env.pull();
  env.cloudServer.remove('note', 'beta');
  const second = await env.pull();
  assert.equal(second.deleted, 1);
  const writes = env.localWrites();
  // limit 1 splits beta's create (event 2) and its delete (event 3) into
  // separate pages: the create's page still reports the row gone, as it is now.
  for (const limit of [1, 2, 100]) {
    // As a server whose key rotated: every cursor it handed out is refused.
    env.cloudServer.rotateCursorKey();
    const stale = env.state().cursor;
    const sent = env.sentSince().length;
    const again = await env.pull({ limit });
    assert.deepEqual([again.resynced, again.from], [true, '0'], 'a refused cursor starts the feed over');
    assert.deepEqual(env.sentSince().slice(sent, sent + 2), [stale, '0']);
    assert.deepEqual([again.written, again.deleted, again.held, again.cursor], [0, 0, [], env.cloudServer.cursorAt(3)]);
    assert.equal(env.state().cursor, env.cloudServer.cursorAt(3), 'the fresh cursor replaces the refused one');
    const next = await env.pull();
    assert.deepEqual([next.resynced, next.from, next.pages], [false, again.cursor, 1]);
  }
  assert.equal(env.localWrites(), writes, 'no local write while re-reading');
  assert.equal(env.localServer.get('note', 'beta'), null, 'the delete stays a delete');
  assert.equal(env.localServer.get('note', 'alpha').title, 'Alpha');
});

test('starting over after a refused cursor never loses a local edit', async t => {
  const env = await setup(t);
  env.cloudServer.put('note', 'alpha', { title: 'Alpha' });
  env.cloudServer.put('note', 'beta', { title: 'Beta' });
  await env.pull();
  env.localServer.put('note', 'alpha', { title: 'Alpha, edited offline' });
  env.localServer.put('note', 'beta', { title: 'Beta, edited offline' });
  env.cloudServer.put('note', 'alpha', { title: 'Alpha, edited in the cloud' });
  env.cloudServer.remove('note', 'beta');
  env.cloudServer.rotateCursorKey();
  const result = await env.pull();
  assert.equal(result.resynced, true);
  assert.deepEqual(result.held.map(h => [h.docId, h.reason]).sort(), [['alpha', 'local_changed'], ['beta', 'local_changed']]);
  assert.equal(env.localServer.get('note', 'alpha').title, 'Alpha, edited offline');
  assert.equal(env.localServer.get('note', 'beta').title, 'Beta, edited offline');
});

test('a cursor refused again from 0, or a 400 on another parameter, is an error with the profile unchanged', async t => {
  const env = await setup(t);
  env.cloudServer.put('note', 'alpha', { title: 'Alpha' });
  await env.pull();
  const before = fs.readFileSync(env.statePath(), 'utf8');
  let calls = 0;
  const refusing = { ...env.cloud, changes: async () => { calls++; throw Object.assign(new Error('Barkpark answered 400 (malformed)'), { code: 'sync_http', status: 400, serverCode: 'malformed', parameter: 'since' }); } };
  await assert.rejects(pullChanges({ store: env.store, profileId: PROFILE, cloud: refusing, local: env.local }), { code: 'sync_http', status: 400, parameter: 'since' });
  assert.equal(calls, 2, 'the saved cursor, then 0, and no more');
  assert.equal(fs.readFileSync(env.statePath(), 'utf8'), before);
  env.cloudServer.put('note', 'beta', { title: 'Beta' });
  env.cloudServer.refuseNext(400, 'malformed');
  await assert.rejects(env.pull(), { code: 'sync_http', status: 400 });
  assert.equal(fs.readFileSync(env.statePath(), 'utf8'), before);
});

test('a write that commits late is held back by the feed, then arrives: nothing is skipped', async t => {
  const env = await setup(t);
  env.cloudServer.put('note', 'alpha', { title: 'Alpha' });
  const first = await env.pull(); // event 1
  const late = env.cloudServer.put('note', 'slow', { title: 'Slow commit' }, { pending: true }); // event 2, still running
  env.cloudServer.put('note', 'fast', { title: 'Fast commit' }); // event 3, held back behind 2
  const second = await env.pull();
  assert.deepEqual([second.from, second.cursor, second.written], [first.cursor, first.cursor, 0]);
  assert.equal(env.localServer.get('note', 'slow'), null);
  env.cloudServer.commit(late);
  const third = await env.pull();
  assert.deepEqual([third.from, third.cursor, third.written], [first.cursor, env.cloudServer.cursorAt(3), 2]);
  assert.equal(env.localServer.get('note', 'slow').title, 'Slow commit');
  assert.equal(env.localServer.get('note', 'fast').title, 'Fast commit');
});

test('missing access is not deletion: a document the caller can no longer read stays local', async t => {
  const env = await setup(t);
  env.cloudServer.put('note', 'shared', { title: 'Shared' });
  env.cloudServer.put('note', 'theirs', { title: 'Owner scoped' });
  await env.pull();
  env.tick();
  // Owner-scoped: the row is deleted by its owner, and its tombstone reaches only the owner.
  env.cloudServer.hideTombstone('note', 'theirs');
  env.cloudServer.remove('note', 'theirs');
  // Grant change: the row still exists but the caller can no longer read it.
  env.cloudServer.put('note', 'shared', { title: 'Shared, now outside the grant' });
  env.cloudServer.hide('note', 'shared');
  const result = await env.pull();
  assert.deepEqual([result.written, result.deleted], [0, 0]);
  assert.equal(env.localServer.get('note', 'theirs').title, 'Owner scoped');
  assert.equal(env.localServer.get('note', 'shared').title, 'Shared');
});

for (const [status, code] of [[404, 'not_found'], [403, 'not_a_member'], [403, 'dataset_not_bound'], [401, 'unauthorized']]) {
  test(`a ${status} ${code} from the changes feed leaves the local profile untouched`, async t => {
    const env = await setup(t);
    env.cloudServer.put('note', 'alpha', { title: 'Alpha' });
    await env.pull();
    const stateBefore = fs.readFileSync(env.statePath(), 'utf8');
    const localBefore = env.localServer.get('note', 'alpha');
    const writes = env.localWrites();
    env.tick();
    env.cloudServer.put('note', 'alpha', { title: 'Alpha v2' });
    env.cloudServer.refuseNext(status, code);
    await assert.rejects(env.pull(), error => error.code === 'sync_http' && error.status === status && error.serverCode === code && !error.message.includes('token'));
    assert.equal(env.localWrites(), writes, 'no local write');
    assert.deepEqual(env.localServer.get('note', 'alpha'), localBefore);
    assert.equal(fs.readFileSync(env.statePath(), 'utf8'), stateBefore, 'the cursor did not move');
    // The next pull is unaffected.
    const retry = await env.pull();
    assert.equal(retry.written, 1);
  });
}

test('a refused first pull writes neither documents nor a cursor', async t => {
  const env = await setup(t);
  env.cloudServer.put('note', 'alpha', { title: 'Alpha' });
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
  const bad = { ...env.cloud, changes: async () => ({ changes: [{ doc_id: 'x', type: 'note', deleted: 'no', cursor: '1' }], cursor: '1', has_more: false }) };
  await assert.rejects(pullChanges({ store: env.store, profileId: PROFILE, cloud: bad, local: env.local }), { code: 'sync_invalid_response' });
  env.cloudServer.put('note', 'alpha', { title: 'Alpha' });
  await env.pull();
  const before = fs.readFileSync(env.statePath(), 'utf8');
  const since = env.state().cursor;
  // A cursor that is not a cursor string, and a page that says more waits but does not move on.
  for (const page of [{ changes: [], cursor: 'c1.a b', has_more: false }, { changes: [], cursor: 3, has_more: false }, { changes: [], cursor: since, has_more: true },
    { changes: [{ doc_id: 'x', type: 'note', deleted: false, cursor: '' }], cursor: since + 'x', has_more: false }]) {
    const bad = { ...env.cloud, changes: async () => page };
    await assert.rejects(pullChanges({ store: env.store, profileId: PROFILE, cloud: bad, local: env.local }), { code: 'sync_invalid_response' });
  }
  assert.equal(fs.readFileSync(env.statePath(), 'utf8'), before);
});

test('pull holds a document edited locally instead of overwriting or deleting it', async t => {
  const env = await setup(t);
  env.cloudServer.put('note', 'alpha', { title: 'Alpha' });
  env.cloudServer.put('note', 'beta', { title: 'Beta' });
  env.localServer.put('note', 'mine', { title: 'Local only' });
  env.cloudServer.put('note', 'mine', { title: 'Same id in the cloud' });
  const first = await env.pull();
  assert.deepEqual(first.held, [{ type: 'note', docId: 'mine', reason: 'local_only' }]);
  assert.equal(env.localServer.get('note', 'mine').title, 'Local only');
  env.localServer.put('note', 'alpha', { title: 'Alpha, edited offline' });
  env.localServer.put('note', 'beta', { title: 'Beta, edited offline' });
  env.tick();
  env.cloudServer.put('note', 'alpha', { title: 'Alpha, edited in the cloud' });
  env.cloudServer.remove('note', 'beta');
  const second = await env.pull();
  assert.deepEqual(second.held.map(h => [h.docId, h.reason]).sort(), [['alpha', 'local_changed'], ['beta', 'local_changed']]);
  assert.equal(env.localServer.get('note', 'alpha').title, 'Alpha, edited offline');
  assert.equal(env.localServer.get('note', 'beta').title, 'Beta, edited offline');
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
  env.cloudServer.put('note', 'alpha', { title: 'Alpha' });
  const disowned = localTarget({ server: env.localServer.url, token: env.localServer.token, workspace: 'default', project: 'default', dataset: 'production', assertOwned: async () => false });
  await assert.rejects(pullChanges({ store: env.store, profileId: PROFILE, cloud: env.cloud, local: disowned }), { code: 'sync_target_owner' });
  assert.equal(env.localWrites(), 0);
});

// The state a profile saved before cursors were opaque (version 1): decimal checkpoints, oldest first.
function asVersion1(saved, checkpoints, pushCheckpoints) {
  const { cursor, push, ...rest } = saved;
  const documents = Object.fromEntries(Object.entries(saved.documents).map(([k, e], i) => [k, { ...e, cursor: String(i + 1) }]));
  return { ...rest, version: 1, checkpoints, documents, ...(pushCheckpoints ? { push: { projectId: null, checkpoints: pushCheckpoints } } : {}) };
}

test('a profile saved with a decimal cursor resumes from its oldest checkpoint and is saved with the opaque one', async t => {
  const env = await setup(t);
  env.cloudServer.put('note', 'alpha', { title: 'Alpha' });
  env.cloudServer.put('note', 'beta', { title: 'Beta' });
  env.cloudServer.put('note', 'gamma', { title: 'Gamma' });
  await env.pull();
  fs.writeFileSync(env.statePath(), JSON.stringify(asVersion1(env.state(), [{ cursor: '2', receivedAt: 1_000_000 }, { cursor: '3', receivedAt: 1_000_000 }],
    [{ cursor: '0', receivedAt: 0 }, { cursor: '7', receivedAt: 1_000_000 }])));
  const writes = env.localWrites();
  env.cloudServer.put('note', 'delta', { title: 'Delta' });
  const result = await env.pull();
  assert.equal(result.from, '2', 'the floor version 1 kept: it skips nothing');
  assert.equal(env.sentSince().at(-1), '2', 'the server still reads a bare event id');
  assert.deepEqual([result.written, result.skipped, result.held, result.resynced], [1, 1, [], false], 'gamma is re-read and skipped against the ledger');
  assert.equal(env.localWrites() - writes, 1);
  assert.equal(env.localServer.get('note', 'delta').title, 'Delta');
  const saved = env.state();
  assert.deepEqual([saved.version, saved.cursor, saved.checkpoints], [2, env.cloudServer.cursorAt(4), undefined]);
  assert.deepEqual(saved.push, { projectId: null, cursor: '0', syncedAt: 1_000_000 }, 'the push cursor is migrated the same way');
  // The ledger's decimal cursors stay as they were: sync never reads them.
  assert.equal(saved.documents[JSON.stringify(['note', 'alpha'])].cursor, '1');
});

test('a version 1 state whose push cursor is unreadable keeps the pull cursor and drops the push one', async t => {
  const env = await setup(t);
  env.cloudServer.put('note', 'alpha', { title: 'Alpha' });
  await env.pull();
  fs.writeFileSync(env.statePath(), JSON.stringify({ ...asVersion1(env.state(), [{ cursor: '1', receivedAt: 0 }]), push: { checkpoints: 'gone' } }));
  const result = await env.pull();
  assert.deepEqual([result.from, result.written, result.skipped], ['1', 0, 0]);
  assert.equal(env.state().push, undefined);
});

for (const [label, change] of [
  ['an opaque cursor in a version 1 state', ({ cursor, ...saved }) => ({ ...saved, version: 1, checkpoints: [{ cursor: 'c1.AAAA', receivedAt: 0 }] })],
  ['a version 1 state with no checkpoints', ({ cursor, ...saved }) => ({ ...saved, version: 1, checkpoints: [] })],
  ['a version 2 state with no cursor', ({ cursor, ...saved }) => saved],
  ['a state version this build does not know', saved => ({ ...saved, version: 3 })],
]) {
  test(`${label} is refused, and nothing is written`, async t => {
    const env = await setup(t);
    env.cloudServer.put('note', 'alpha', { title: 'Alpha' });
    await env.pull();
    fs.writeFileSync(env.statePath(), JSON.stringify(change(env.state())));
    env.cloudServer.put('note', 'beta', { title: 'Beta' });
    const writes = env.localWrites();
    await assert.rejects(env.pull(), { code: 'sync_state' });
    assert.equal(env.localWrites(), writes);
  });
}

test('a saved cursor this server never issued (garbage, another project) starts over from 0', async t => {
  const env = await setup(t);
  env.cloudServer.put('note', 'alpha', { title: 'Alpha' });
  await env.pull();
  const other = await startFakeBarkpark({ workspace: 'acme', project: 'other', token: 'x' });
  t.after(() => other.close());
  other.put('note', 'x', { title: 'X' });
  for (const foreign of ['c1.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', other.lastCursor()]) {
    fs.writeFileSync(env.statePath(), JSON.stringify({ ...env.state(), cursor: foreign }));
    const sent = env.sentSince().length;
    const result = await env.pull();
    assert.deepEqual([result.resynced, result.from, result.written, result.skipped, result.cursor], [true, '0', 0, 1, env.cloudServer.cursorAt(1)]);
    assert.deepEqual(env.sentSince().slice(sent), [foreign, '0']);
  }
});
