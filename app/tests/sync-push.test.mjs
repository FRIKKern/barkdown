// P4 slice 2 (#7): push a profile's local edits to a cloud Barkpark under ifRev.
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
const { pullChanges, localTarget, stateName } = require('../main/sync-pull');
// Time between two runs. Sync keeps no re-read window, so any step will do.
const TICK_MS = 60_001;
const { pushChanges, cloudTarget, rebase, mergeBlocks } = require('../main/sync-push');
const { createStore } = require('../main/store');

const PROFILE = '22222222-2222-4222-8222-222222222222';
const block = (id, text) => ({ id, _type: 'block', style: 'normal', text });
const ids = doc => doc.blocks.map(b => b.id);

async function setup(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bd-sync-push-'));
  const cloudServer = await startFakeBarkpark({ workspace: 'acme', project: 'notes', token: 'cloud-token' });
  const localServer = await startFakeBarkpark({ workspace: 'default', project: 'default', token: 'local-token', projectId: 'local' });
  t.after(async () => { await cloudServer.close(); await localServer.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const store = createStore(path.join(root, 'profile'));
  const cloud = cloudTarget({ server: cloudServer.url, token: cloudServer.token, workspace: 'acme', project: 'notes', dataset: 'production' });
  const local = localTarget({ server: localServer.url, token: localServer.token, workspace: 'default', project: 'default', dataset: 'production', assertOwned: async () => true });
  let clock = 1_000_000;
  return {
    store, cloud, local, cloudServer, localServer,
    tick(ms = TICK_MS) { clock += ms; },
    pull: (extra = {}) => pullChanges({ store, profileId: PROFILE, cloud, local, now: () => clock, ...extra }),
    push: (extra = {}) => pushChanges({ store, profileId: PROFILE, cloud, local, now: () => clock, ...extra }),
    mutates: () => cloudServer.requests.filter(r => r.method === 'POST' && r.path.includes('/data/mutate/')),
    localWrites: () => localServer.requests.filter(r => r.method === 'POST').length,
    state: () => JSON.parse(fs.readFileSync(store.filePath(stateName(PROFILE, cloud.scope)), 'utf8')),
    stateText: () => fs.readFileSync(store.filePath(stateName(PROFILE, cloud.scope)), 'utf8'),
    entry: (type, id) => JSON.parse(fs.readFileSync(store.filePath(stateName(PROFILE, cloud.scope)), 'utf8')).documents[JSON.stringify([type, id])],
  };
}

// A note synced from the cloud into the local runtime.
async function synced(env, id = 'alpha') {
  env.cloudServer.put('note', id, { title: 'Alpha', blocks: [block('a1', 'One'), block('a2', 'Two'), block('a3', 'Three')] });
  await env.pull();
  env.tick();
  return env.cloudServer.get('note', id)._rev;
}
// Edit the local copy as the app would: a new local revision of the whole document.
function editLocal(env, id, change) {
  const { _id, _type, _rev, _updatedAt, ...fields } = env.localServer.get('note', id);
  env.localServer.put('note', id, change(structuredClone(fields)));
}
function editCloud(env, id, change) {
  const { _id, _type, _rev, _updatedAt, ...fields } = env.cloudServer.get('note', id);
  env.cloudServer.put('note', id, change(structuredClone(fields)));
}

test('a clean push sends the local blocks under ifRev, records the new cloud rev and clears the hold', async t => {
  const env = await setup(t);
  const baseRev = await synced(env);
  editLocal(env, 'alpha', d => ({ ...d, blocks: [d.blocks[0], block('a2', 'Two, edited offline'), d.blocks[2], block('n-offline-1', 'Minted offline')] }));
  env.localServer.put('note', 'fresh', { title: 'Written offline', blocks: [block('f1', 'New paper')] });
  const result = await env.push();
  assert.deepEqual([result.pushed, result.created, result.rebased, result.conflicts], [1, 1, 0, []]);
  const patch = env.mutates().map(r => r.body.mutations[0]).find(m => m.patch);
  assert.equal(patch.patch.ifRevisionID, baseRev, 'the write is fenced on the rev the edit was based on');
  assert.deepEqual(Object.keys(patch.patch.set), ['blocks'], 'only what changed is sent');
  const cloudAlpha = env.cloudServer.get('note', 'alpha');
  assert.deepEqual(ids(cloudAlpha), ['a1', 'a2', 'a3', 'n-offline-1'], 'client-minted block ids arrive as they are');
  assert.equal(cloudAlpha.blocks[1].text, 'Two, edited offline');
  assert.equal(env.cloudServer.get('note', 'fresh').blocks[0].id, 'f1');
  assert.equal(env.entry('note', 'alpha').rev, cloudAlpha._rev);
  assert.equal(env.entry('note', 'fresh').rev, env.cloudServer.get('note', 'fresh')._rev);
  assert.equal(env.entry('note', 'alpha').localRev, env.localServer.get('note', 'alpha')._rev);
  assert.deepEqual(env.state().held, {});
  assert.ok(env.mutates().every(r => r.path === '/w/acme/p/notes/v2021-06-07/data/mutate/production' && /^[0-9a-f]{64}$/.test(r.idempotencyKey)));
  // The pull that follows sees its own writes and changes nothing locally.
  const writes = env.localWrites();
  env.tick();
  const pulled = await env.pull();
  assert.deepEqual([pulled.written, pulled.held], [0, []]);
  assert.equal(env.localWrites(), writes);
});

test('the push keeps the local runtime\'s opaque cursor apart and resumes from it', async t => {
  const env = await setup(t);
  await synced(env, 'alpha');
  await synced(env, 'beta');
  const first = await env.push();
  assert.equal(first.from, '0');
  assert.match(first.cursor, /^c1\./);
  assert.deepEqual([env.state().push.cursor, env.state().cursor], [first.cursor, env.cloudServer.lastCursor()], 'one cursor per feed, each as its server sent it');
  editLocal(env, 'beta', d => ({ ...d, title: 'Beta, edited offline' }));
  const second = await env.push();
  assert.deepEqual([second.from, second.pushed, second.skipped, second.resynced], [first.cursor, 1, 0, false], 'only the document edited since is looked at');
  const sent = env.localServer.requests.filter(r => r.path.endsWith('/changes/production')).map(r => new URLSearchParams(r.search).get('since'));
  assert.deepEqual(sent, ['0', first.cursor]);
});

test('a local cursor the runtime no longer accepts starts its feed over: documents in sync are skipped, edits still go up', async t => {
  const env = await setup(t);
  await synced(env, 'alpha');
  await synced(env, 'beta');
  await env.push();
  const mutates = env.mutates().length;
  editLocal(env, 'beta', d => ({ ...d, title: 'Beta, edited offline' }));
  // As a runtime whose secret_key_base changed.
  env.localServer.rotateCursorKey();
  const result = await env.push();
  assert.deepEqual([result.resynced, result.from, result.pushed, result.skipped, result.conflicts], [true, '0', 1, 1, []]);
  assert.equal(env.mutates().length - mutates, 1, 'one write: the edited document');
  assert.equal(env.cloudServer.get('note', 'beta').title, 'Beta, edited offline');
  assert.equal(env.cloudServer.get('note', 'alpha').title, 'Alpha');
  assert.equal(env.state().push.cursor, result.cursor);
  const again = await env.push();
  assert.deepEqual([again.resynced, again.pushed, again.skipped], [false, 0, 0]);
});

test('a 412 rebases local edits that do not overlap onto the cloud history and pushes the merge', async t => {
  const env = await setup(t);
  const baseRev = await synced(env);
  // Offline: edit a2, insert a block after it, retitle.
  editLocal(env, 'alpha', d => ({ ...d, title: 'Alpha (local title)', blocks: [d.blocks[0], block('a2', 'Two, local'), block('n-local', 'Inserted offline'), d.blocks[2]] }));
  // Meanwhile in the cloud, twice: edit a1, drop a3, append a block, add a tag.
  editCloud(env, 'alpha', d => ({ ...d, blocks: [block('a1', 'One, cloud'), d.blocks[1], d.blocks[2]] }));
  editCloud(env, 'alpha', d => ({ ...d, tags: ['cloud'], blocks: [d.blocks[0], d.blocks[1], block('n-cloud', 'Appended in the cloud')] }));
  // The pull holds the locally edited note rather than overwriting it.
  const pulled = await env.pull();
  assert.deepEqual(pulled.held.map(h => [h.docId, h.reason]), [['alpha', 'local_changed']]);
  const result = await env.push();
  assert.deepEqual([result.pushed, result.rebased, result.conflicts], [1, 1, []]);
  const history = env.cloudServer.requests.find(r => r.path.includes('/v1/data/history/production/note/alpha'));
  assert.equal(new URLSearchParams(history.search).get('sinceRev'), baseRev, 'history is read from the base rev');
  const cloudAlpha = env.cloudServer.get('note', 'alpha');
  assert.deepEqual(ids(cloudAlpha), ['a1', 'a2', 'n-local', 'n-cloud']);
  assert.deepEqual(cloudAlpha.blocks.map(b => b.text), ['One, cloud', 'Two, local', 'Inserted offline', 'Appended in the cloud']);
  assert.deepEqual([cloudAlpha.title, cloudAlpha.tags], ['Alpha (local title)', ['cloud']]);
  // The local runtime now holds the merge, and the ledger points at the new cloud rev.
  const localAlpha = env.localServer.get('note', 'alpha');
  assert.deepEqual(localAlpha.blocks, cloudAlpha.blocks);
  assert.deepEqual([localAlpha.title, localAlpha.tags], [cloudAlpha.title, cloudAlpha.tags]);
  assert.deepEqual([env.entry('note', 'alpha').rev, env.entry('note', 'alpha').localRev], [cloudAlpha._rev, localAlpha._rev]);
  assert.deepEqual(env.state().held, {});
  const sent = env.mutates().map(r => r.body.mutations[0].patch);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].ifRevisionID, env.cloudServer.revisionsOf('note', 'alpha').at(-2).rev, 'the retry is fenced on the newest cloud rev');
});

test('a 412 where both sides changed the same block leaves the note in conflict with both versions kept', async t => {
  const env = await setup(t);
  await synced(env);
  await synced(env, 'beta');
  editLocal(env, 'alpha', d => ({ ...d, blocks: [d.blocks[0], block('a2', 'Two, my version'), d.blocks[2]] }));
  editCloud(env, 'alpha', d => ({ ...d, blocks: [d.blocks[0], block('a2', 'Two, their version'), d.blocks[2]] }));
  editLocal(env, 'beta', d => ({ ...d, title: 'Beta, my title' }));
  editCloud(env, 'beta', d => ({ ...d, title: 'Beta, their title' }));
  env.localServer.put('note', 'twin', { title: 'Twin, mine', blocks: [] });
  env.cloudServer.put('note', 'twin', { title: 'Twin, theirs', blocks: [] });
  const cloudBefore = ['alpha', 'beta', 'twin'].map(id => env.cloudServer.get('note', id));
  const writesBefore = env.cloudServer.writes;
  const result = await env.push();
  assert.deepEqual(result.conflicts.map(c => [c.docId, c.reason]).sort(), [['alpha', 'overlap'], ['beta', 'overlap'], ['twin', 'both_created']]);
  assert.deepEqual(result.conflicts.find(c => c.docId === 'alpha').overlaps, [{ block: 'a2', local: 'changed', cloud: 'changed' }]);
  assert.deepEqual(result.conflicts.find(c => c.docId === 'beta').overlaps, [{ field: 'title' }]);
  assert.equal(env.cloudServer.writes, writesBefore, 'nothing was written to the cloud');
  assert.deepEqual(['alpha', 'beta', 'twin'].map(id => env.cloudServer.get('note', id)), cloudBefore);
  assert.equal(env.localServer.get('note', 'alpha').blocks[1].text, 'Two, my version');
  assert.equal(env.localServer.get('note', 'beta').title, 'Beta, my title');
  const saved = env.state();
  const alpha = saved.conflicts[JSON.stringify(['note', 'alpha'])];
  assert.equal(alpha.local.content.blocks[1].text, 'Two, my version');
  assert.equal(alpha.cloud.content.blocks[1].text, 'Two, their version');
  assert.equal(alpha.cloud.rev, env.cloudServer.get('note', 'alpha')._rev);
  assert.equal(saved.conflicts[JSON.stringify(['note', 'twin'])].cloud.content.title, 'Twin, theirs');
  assert.equal(saved.held[JSON.stringify(['note', 'alpha'])].reason, 'conflict');
  // Neither a second push nor a pull touches a document in conflict.
  const mutates = env.mutates().length, localWrites = env.localWrites();
  const again = await env.push();
  assert.equal(again.conflicts.length, 0);
  assert.equal(env.mutates().length, mutates);
  env.tick();
  await env.pull();
  assert.equal(env.localWrites(), localWrites);
  assert.equal(env.localServer.get('note', 'alpha').blocks[1].text, 'Two, my version');
  assert.ok(env.state().conflicts[JSON.stringify(['note', 'alpha'])], 'the conflict stays for the card');
});

test('a local delete pushes as a delete under ifRev; against a cloud edit it is a conflict', async t => {
  const env = await setup(t);
  const baseRev = await synced(env);
  await synced(env, 'beta');
  env.localServer.remove('note', 'alpha');
  env.localServer.remove('note', 'beta');
  editCloud(env, 'beta', d => ({ ...d, title: 'Beta, edited in the cloud' }));
  const result = await env.push();
  assert.equal(result.deleted, 1);
  const del = env.mutates().map(r => r.body.mutations[0]).find(m => m.delete?.id === 'alpha');
  assert.deepEqual(del, { delete: { id: 'alpha', ifRevisionID: baseRev } });
  assert.equal(env.cloudServer.get('note', 'alpha'), null);
  assert.equal(env.entry('note', 'alpha').deleted, true);
  assert.deepEqual(result.conflicts.map(c => [c.docId, c.reason]), [['beta', 'cloud_changed_local_deleted']]);
  assert.equal(env.cloudServer.get('note', 'beta').title, 'Beta, edited in the cloud', 'the cloud edit is not deleted');
  const kept = env.state().conflicts[JSON.stringify(['note', 'beta'])];
  assert.deepEqual([kept.local.deleted, kept.local.content.title, kept.cloud.content.title], [true, 'Alpha', 'Beta, edited in the cloud']);
  // The tombstone of our own delete comes back on the next pull and changes nothing.
  env.tick();
  const pulled = await env.pull();
  assert.deepEqual([pulled.written, pulled.deleted], [0, 0]);
});

test('a replayed push writes nothing twice', async t => {
  const env = await setup(t);
  await synced(env);
  await synced(env, 'beta');
  editLocal(env, 'alpha', d => ({ ...d, blocks: [...d.blocks, block('n1', 'Added offline')] }));
  editLocal(env, 'beta', d => ({ ...d, title: 'Beta, edited offline' }));
  // The first reply is lost after the cloud wrote alpha.
  env.cloudServer.dropNextReply();
  const stateBefore = env.stateText(), localBefore = env.localServer.get('note', 'alpha');
  await assert.rejects(env.push(), { code: 'sync_transport' });
  assert.equal(env.cloudServer.writes, 1);
  assert.equal(env.stateText(), stateBefore, 'nothing local changed');
  assert.deepEqual(env.localServer.get('note', 'alpha'), localBefore);
  const alphaRevs = env.cloudServer.revisionsOf('note', 'alpha').length;
  // The same push again: the server answers alpha from its receipt.
  const replay = await env.push();
  assert.deepEqual([replay.pushed, replay.conflicts], [2, []]);
  assert.equal(env.cloudServer.writes, 2, 'alpha was not written again; beta was written once');
  assert.equal(env.cloudServer.revisionsOf('note', 'alpha').length, alphaRevs);
  const keys = env.mutates().map(r => r.idempotencyKey);
  assert.equal(keys[0], keys[1], 'the repeat carries the same Idempotency-Key');
  assert.equal(env.entry('note', 'alpha').rev, env.cloudServer.get('note', 'alpha')._rev);
  // A third run has nothing to send.
  const mutates = env.mutates().length;
  const third = await env.push();
  assert.deepEqual([third.pushed, third.created], [0, 0]);
  assert.equal(env.mutates().length, mutates);
});

test('a replay after the server forgot the key is recognised from the history, not written again', async t => {
  const env = await setup(t);
  await synced(env);
  editLocal(env, 'alpha', d => ({ ...d, blocks: [...d.blocks, block('n1', 'Added offline')] }));
  env.cloudServer.dropNextReply();
  await assert.rejects(env.push(), { code: 'sync_transport' });
  env.cloudServer.forgetIdempotency();
  const result = await env.push();
  assert.deepEqual([result.reconciled, result.pushed, result.conflicts], [1, 0, []]);
  assert.equal(env.cloudServer.writes, 1);
  assert.equal(env.entry('note', 'alpha').rev, env.cloudServer.get('note', 'alpha')._rev);
  assert.deepEqual(env.state().held, {});
});

for (const [status, code] of [[401, 'unauthorized'], [403, 'not_a_member'], [403, 'dataset_not_bound'], [404, 'not_found']]) {
  test(`a ${status} ${code} stops the push with nothing local changed`, async t => {
    const env = await setup(t);
    await synced(env);
    await synced(env, 'beta');
    editLocal(env, 'alpha', d => ({ ...d, title: 'Alpha, edited offline' }));
    editLocal(env, 'beta', d => ({ ...d, title: 'Beta, edited offline' }));
    const stateBefore = env.stateText(), localBefore = [env.localServer.get('note', 'alpha'), env.localServer.get('note', 'beta')];
    const localWrites = env.localWrites();
    // alpha is written; beta is refused.
    env.cloudServer.refuseNext(status, code, /\/data\/mutate\//, 1);
    await assert.rejects(env.push(), error => error.code === 'sync_http' && error.status === status && error.serverCode === code && !error.message.includes('token'));
    assert.equal(env.stateText(), stateBefore, 'the sync state did not move');
    assert.equal(env.localWrites(), localWrites, 'no local write');
    assert.deepEqual([env.localServer.get('note', 'alpha'), env.localServer.get('note', 'beta')], localBefore);
    // Once access is back, alpha's landed write is replayed from its receipt and beta goes up.
    const retry = await env.push();
    assert.deepEqual([retry.pushed, retry.conflicts], [2, []]);
    assert.equal(env.cloudServer.writes, 2);
    assert.equal(env.cloudServer.get('note', 'beta').title, 'Beta, edited offline');
  });
}

test('a local edit made while the push runs is kept and rebased by the next push', async t => {
  const env = await setup(t);
  await synced(env);
  editLocal(env, 'alpha', d => ({ ...d, title: 'First offline edit' }));
  editCloud(env, 'alpha', d => ({ ...d, tags: ['cloud'] }));
  // The person types again after the cloud took the first edit, before the local merge lands.
  let typed = false;
  const local = { ...env.local, async getDocument(type, id) {
    if (!typed && env.cloudServer.writes === 1) { typed = true; editLocal(env, 'alpha', d => ({ ...d, blocks: [...d.blocks, block('n-typed', 'Typed during the push')] })); }
    return env.local.getDocument(type, id);
  } };
  const first = await pushChanges({ store: env.store, profileId: PROFILE, cloud: env.cloud, local, now: () => 2_000_000 });
  assert.deepEqual([first.pushed, first.busy], [0, 1]);
  assert.equal(env.localServer.get('note', 'alpha').blocks.at(-1).id, 'n-typed', 'the new local edit is not overwritten');
  assert.equal(env.state().held[JSON.stringify(['note', 'alpha'])].reason, 'local_changed');
  const second = await env.push();
  assert.deepEqual([second.pushed, second.rebased, second.conflicts], [1, 1, []]);
  const cloudAlpha = env.cloudServer.get('note', 'alpha');
  assert.deepEqual([cloudAlpha.title, cloudAlpha.tags, cloudAlpha.blocks.at(-1).id], ['First offline edit', ['cloud'], 'n-typed']);
  assert.deepEqual(env.localServer.get('note', 'alpha').tags, ['cloud']);
});

test('a refused history read stops the rebase with nothing changed', async t => {
  const env = await setup(t);
  await synced(env);
  editLocal(env, 'alpha', d => ({ ...d, title: 'Local' }));
  editCloud(env, 'alpha', d => ({ ...d, tags: ['cloud'] }));
  const stateBefore = env.stateText();
  env.cloudServer.refuseNext(403, 'not_a_member', /\/history\//);
  await assert.rejects(env.push(), { code: 'sync_http', status: 403 });
  assert.equal(env.stateText(), stateBefore);
  assert.equal(env.cloudServer.get('note', 'alpha').title, 'Alpha');
});

test('a cloud that lost the base rev leaves the note in conflict, not overwritten', async t => {
  const env = await setup(t);
  await synced(env);
  editLocal(env, 'alpha', d => ({ ...d, title: 'Local' }));
  editCloud(env, 'alpha', d => ({ ...d, tags: ['cloud'] }));
  // Make the history unable to anchor on the base rev.
  env.cloudServer.revisionsOf('note', 'alpha')[0].rev = 'r-forgotten';
  const result = await env.push();
  assert.deepEqual(result.conflicts.map(c => c.reason), ['cloud_history_missing']);
  assert.deepEqual(env.cloudServer.get('note', 'alpha').tags, ['cloud']);
  assert.equal(env.cloudServer.get('note', 'alpha').title, 'Alpha');
});

test('mergeBlocks applies local removals, edits, inserts and moves on top of the cloud list', () => {
  const B = [block('a', 'A'), block('b', 'B'), block('c', 'C'), block('d', 'D')];
  // Local: move d to the front, remove b, edit c, insert x after c.
  const L = [block('d', 'D'), block('a', 'A'), block('c', 'C local'), block('x', 'X')];
  // Cloud: edit a, append y.
  const R = [block('a', 'A cloud'), block('b', 'B'), block('c', 'C'), block('d', 'D'), block('y', 'Y')];
  const merged = mergeBlocks(B, L, R);
  assert.deepEqual(merged.blocks.map(b => b.id), ['d', 'a', 'c', 'x', 'y']);
  assert.deepEqual(merged.blocks.map(b => b.text), ['D', 'A cloud', 'C local', 'X', 'Y']);
  // A local removal of a block the cloud edited is an overlap.
  assert.deepEqual(mergeBlocks(B, [B[0], B[2], B[3]], [B[0], block('b', 'B cloud'), B[2], B[3]]).overlaps, [{ block: 'b', local: 'removed', cloud: 'changed' }]);
  // Both sides moving the same block is an overlap.
  assert.deepEqual(mergeBlocks(B, [B[3], B[0], B[1], B[2]], [B[0], B[3], B[1], B[2]]).overlaps, [{ block: 'd', local: 'moved', cloud: 'moved' }]);
  // Identical edits on both sides merge.
  const same = [B[0], block('b', 'same'), B[2], B[3]];
  assert.deepEqual(rebase({ blocks: B }, { blocks: same }, { blocks: same }).content, { blocks: same });
  // Blocks without ids cannot be merged by id.
  assert.deepEqual(rebase({ blocks: [{ text: 'a' }] }, { blocks: [{ text: 'b' }] }, { blocks: [{ text: 'c' }] }).overlaps, [{ field: 'blocks', reason: 'blocks_without_ids' }]);
});

test('the push refuses a cloud source without write routes', async t => {
  const env = await setup(t);
  const { cloudSource } = require('../main/sync-pull');
  const readOnly = cloudSource({ server: env.cloudServer.url, token: env.cloudServer.token, workspace: 'acme', project: 'notes', dataset: 'production' });
  await assert.rejects(pushChanges({ store: env.store, profileId: PROFILE, cloud: readOnly, local: env.local }), { code: 'sync_scope' });
});
