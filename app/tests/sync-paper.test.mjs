// P4 slice 5 (#7): papers sync through Bulldocs on both sides.
// Both ends are contract fakes on port 0 (tests/fixtures/sync-barkpark-fake.mjs),
// which accept exact-id draft creation and add no feed event for a block op,
// as a real Barkpark does; no real or production Barkpark is contacted.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startFakeBarkpark } from './fixtures/sync-barkpark-fake.mjs';
const require = createRequire(import.meta.url);
const { pullChanges, localTarget, stateName } = require('../main/sync-pull');
// Time between two runs. Sync keeps no re-read window, so any step will do.
const TICK_MS = 60_001;
const { pushChanges, cloudTarget } = require('../main/sync-push');
const { blockOps, fieldChanges } = require('../main/sync-paper');
const { createStore } = require('../main/store');

const PROFILE = '66666666-6666-4666-8666-666666666666';
const para = (id, value) => ({ id, type: 'paragraph', content: [{ type: 'text', value }] });
const texts = doc => doc.blocks.map(b => `${b.id}:${b.content[0].value}`);
const SPINE = { title: 'Road trip', description: 'A plan for the family trip north.', style: 'article', tags: [{ tag: 'planning', strength: 80, rationale: 'the trip is part of household planning' }] };
const DERIVED = ['body', 'body_html', 'body_html_sv', 'preview', 'main_tag', 'rev'];

async function setup(t, fetchCloud) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bd-sync-paper-'));
  const cloudServer = await startFakeBarkpark({ workspace: 'acme', project: 'notes', token: 'cloud-token', derive: true });
  const localServer = await startFakeBarkpark({ workspace: 'default', project: 'default', token: 'local-token', projectId: 'local', derive: true });
  t.after(async () => { await cloudServer.close(); await localServer.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const store = createStore(path.join(root, 'profile'));
  const cloud = cloudTarget({ server: cloudServer.url, token: cloudServer.token, workspace: 'acme', project: 'notes', dataset: 'production' }, fetchCloud);
  const local = localTarget({ server: localServer.url, token: localServer.token, workspace: 'default', project: 'default', dataset: 'production', assertOwned: async () => true });
  let clock = 1_000_000;
  const posts = server => server.requests.filter(r => r.method === 'POST');
  return {
    store, cloud, local, cloudServer, localServer, posts,
    tick() { clock += TICK_MS; },
    pull: () => pullChanges({ store, profileId: PROFILE, cloud, local, now: () => clock }),
    push: () => pushChanges({ store, profileId: PROFILE, cloud, local, now: () => clock }),
    state: () => JSON.parse(fs.readFileSync(store.filePath(stateName(PROFILE, cloud.scope)), 'utf8')),
  };
}
// A Bulldocs block-op edit, as Barkdown makes one: no feed event, a new rev.
async function ops(server, slug, list) {
  const response = await fetch(server.url + `/v1/plugins/bulldocs/papers/${slug}/ops`, { method: 'POST', headers: { authorization: 'Bearer ' + server.token, 'content-type': 'application/json' }, body: JSON.stringify({ ifRev: server.get('paper', slug).rev, bpmlView: server.fingerprint(server.get('paper', slug)), ops: list }) });
  assert.equal(response.status, 200);
}
// A field edit on one side, as the editor or another device makes one: a write with a feed event.
function editFields(server, slug, change) {
  const { _id, _type, _rev, _updatedAt, body, preview, main_tag, rev, ...fields } = server.get('paper', slug);
  server.put('paper', slug, change(structuredClone(fields)));
}
const TRAVEL = { tag: 'travel', strength: 90, rationale: 'the paper plans a long road trip north' };
const patches = (server, from = 0) => server.requests.slice(from).filter(r => r.method === 'POST' && r.path.includes('/v2021-06-07/') && r.body?.mutations?.some(m => m.patch?.id === 'trip'));
const paperOps = (server, from = 0) => server.requests.slice(from).filter(r => r.method === 'POST' && r.path === '/v1/plugins/bulldocs/papers/trip/ops');
// A paper on the cloud, its tag registered, synced into the local runtime.
async function synced(env) {
  env.cloudServer.put('tag', 'planning', { title: 'planning' });
  env.cloudServer.put('paper', 'trip', { ...SPINE, main_tag: 'planning', blocks: [para('p1', 'Pack'), para('p2', 'Drive'), para('p3', 'Arrive')] });
  const pulled = await env.pull();
  env.tick();
  return pulled;
}

test('blockOps turns one block list into another by id: removals, replacements, then each block into its place', () => {
  const from = [para('a', 'A'), para('b', 'B'), para('c', 'C'), para('d', 'D')];
  const to = [para('n', 'New first'), para('c', 'C'), para('a', 'A, edited'), para('m', 'New last')];
  const list = blockOps(from, to);
  // Apply as the Bulldocs ops route does.
  let blocks = structuredClone(from);
  const at = id => blocks.findIndex(b => b.id === id);
  for (const op of list) {
    if (op.op === 'remove-block') blocks.splice(at(op.id), 1);
    else if (op.op === 'replace-block') blocks[at(op.id)] = op.block;
    else if (op.op === 'append-block') blocks.push(op.block);
    else if (op.op === 'move-block') { const [moved] = blocks.splice(at(op.id), 1); blocks.splice(op.after == null ? 0 : at(op.after) + 1, 0, moved); }
  }
  assert.deepEqual(blocks, to);
  assert.deepEqual(list.filter(o => o.op === 'remove-block').map(o => o.id).sort(), ['b', 'd']);
  assert.deepEqual(blockOps(from, from), [], 'no change, no op');
  assert.equal(blockOps([{ type: 'paragraph' }], to), null, 'a block without an id cannot be matched');
  assert.deepEqual(fieldChanges({ ...SPINE, blocks: from }, { ...SPINE, blocks: to }), []);
  assert.deepEqual(fieldChanges({ ...SPINE, blocks: from }, { ...SPINE, description: 'Another plan for the trip north.', blocks: from }), ['description']);
  const { style, ...unstyled } = SPINE;
  assert.deepEqual(fieldChanges({ ...SPINE, blocks: from }, { ...unstyled, tags: [], blocks: from }), ['style', 'tags'], 'a removed field is a change too');
  const titled = [{ id: 't', type: 'heading', role: 'title', text: 'New title' }];
  assert.deepEqual(fieldChanges({ ...SPINE, blocks: from }, { ...SPINE, title: 'New title', blocks: titled }), [], 'a title the title block carries goes with the blocks');
});

test('pull: a cloud paper is created locally through Bulldocs with its tag registered first; never by exact id, never with derived fields', async t => {
  const env = await setup(t);
  const pulled = await synced(env);
  assert.deepEqual(pulled.held, []);
  const local = env.localServer.get('paper', 'trip');
  assert.deepEqual(texts(local), ['p1:Pack', 'p2:Drive', 'p3:Arrive']);
  assert.equal(local.description, SPINE.description);
  assert.ok(env.localServer.get('tag', 'planning'), 'the tag is registered locally');
  const writes = env.posts(env.localServer);
  assert.ok(!writes.some(r => r.path.includes('/v2021-06-07/') && JSON.stringify(r.body).includes('"paper"')), 'no exact-id write of a paper');
  const create = writes.find(r => r.path === '/v1/plugins/bulldocs/papers/trip/create');
  assert.ok(create, 'created through Bulldocs');
  for (const field of DERIVED) assert.ok(!(field in create.body), `the create sends no ${field}`);
  assert.ok(writes.indexOf(create) > writes.findIndex(r => r.path.endsWith('/v1/data/mutate/production')), 'the tag is registered before the paper');
});

test('pull: a cloud block-op edit, which the feed does not report, is found by its rev and applied locally as ops under the local rev', async t => {
  const env = await setup(t);
  await synced(env);
  await ops(env.cloudServer, 'trip', [{ op: 'replace-block', id: 'p2', block: para('p2', 'Drive north') }]);
  const proof = env.localServer.fingerprint(env.localServer.get('paper', 'trip'));
  const localRev = env.localServer.get('paper', 'trip').rev;
  const pulled = await env.pull();
  assert.equal(pulled.written, 1);
  assert.deepEqual(texts(env.localServer.get('paper', 'trip')), ['p1:Pack', 'p2:Drive north', 'p3:Arrive']);
  const sent = env.posts(env.localServer).at(-1);
  assert.equal(sent.path, '/v1/plugins/bulldocs/papers/trip/ops');
  assert.equal(sent.body.ifRev, localRev);
  assert.equal(sent.body.bpmlView, proof, 'the local target supplied this view');
  assert.equal(env.localServer.requests[env.localServer.requests.indexOf(sent) + 2].path, '/w/default/p/default/papers/trip/source');
  assert.deepEqual(sent.body.ops, [{ op: 'replace-block', id: 'p2', block: para('p2', 'Drive north') }]);
  assert.equal(env.state().documents['["paper","trip"]'].rev, env.cloudServer.get('paper', 'trip')._rev);
  env.tick();
  const again = await env.pull();
  assert.equal(again.written, 0, 'a settled paper is not written again');
});

test('push: a local block-op edit is found by its rev and pushed as ops under the cloud rev; a stale cloud rev rebases onto the cloud edit', async t => {
  const env = await setup(t);
  await synced(env);
  await ops(env.localServer, 'trip', [{ op: 'replace-block', id: 'p1', block: para('p1', 'Pack light, offline') }, { op: 'append-block', block: para('n1', 'Minted offline') }]);
  await ops(env.cloudServer, 'trip', [{ op: 'replace-block', id: 'p3', block: para('p3', 'Arrive at noon') }]);
  env.tick();
  const proof = env.cloudServer.fingerprint(env.cloudServer.get('paper', 'trip'));
  const pushed = await env.push();
  assert.deepEqual([pushed.pushed, pushed.rebased, pushed.conflicts.length, pushed.refused.length], [1, 1, 0, 0], JSON.stringify(pushed));
  const want = ['p1:Pack light, offline', 'p2:Drive', 'p3:Arrive at noon', 'n1:Minted offline'];
  assert.deepEqual(texts(env.cloudServer.get('paper', 'trip')), want);
  assert.deepEqual(texts(env.localServer.get('paper', 'trip')), want, 'the local copy takes the merge');
  const sent = env.posts(env.cloudServer).filter(r => r.path.endsWith('/ops')).at(-1);
  assert.equal(sent.body.bpmlView, proof, 'the cloud target supplied this view');
  assert.equal(env.cloudServer.requests[env.cloudServer.requests.indexOf(sent) + 2].path, '/w/acme/p/notes/papers/trip/source');
  for (const op of sent.body.ops) assert.ok(op.op !== 'replace-block' || op.id !== 'p3', 'the cloud edit is not overwritten');
  assert.ok(!env.posts(env.cloudServer).some(r => r.path.includes('/v2021-06-07/')), 'no exact-id write');
  env.tick();
  const quiet = await env.push();
  assert.equal(quiet.pushed + quiet.created, 0);
});

test('push: the same block edited on both sides is a conflict with both versions kept, in authored fields only', async t => {
  const env = await setup(t);
  await synced(env);
  await ops(env.localServer, 'trip', [{ op: 'replace-block', id: 'p2', block: para('p2', 'Drive, laptop') }]);
  await ops(env.cloudServer, 'trip', [{ op: 'replace-block', id: 'p2', block: para('p2', 'Drive, cloud') }]);
  env.tick();
  const pushed = await env.push();
  assert.deepEqual(pushed.conflicts.map(c => c.reason), ['overlap']);
  assert.equal(env.cloudServer.get('paper', 'trip').blocks[1].content[0].value, 'Drive, cloud');
  assert.equal(env.localServer.get('paper', 'trip').blocks[1].content[0].value, 'Drive, laptop');
  const record = env.state().conflicts['["paper","trip"]'];
  for (const field of DERIVED) assert.ok(!(field in record.local.content) && !(field in record.cloud.content), field);
});

test('push: a description, tags and style change goes up as ONE exact-id patch fenced on the cloud _rev; a tag made here is registered there first', async t => {
  const env = await setup(t);
  await synced(env);
  // A tag made by hand on this computer, named by the paper; the cloud does not have it.
  env.localServer.put('tag', 'travel', { title: 'Travel and trips' });
  editFields(env.localServer, 'trip', f => ({ ...f, description: 'A changed plan for the family trip.', style: 'memo', tags: [TRAVEL, ...f.tags] }));
  env.tick();
  const cloudRev = env.cloudServer.get('paper', 'trip')._rev, mark = env.cloudServer.requests.length;
  const pushed = await env.push();
  assert.deepEqual([pushed.pushed, pushed.refused, pushed.conflicts], [1, [], []], JSON.stringify(pushed));
  const cloud = env.cloudServer.get('paper', 'trip');
  assert.equal(cloud.description, 'A changed plan for the family trip.');
  assert.equal(cloud.style, 'memo');
  assert.deepEqual(cloud.tags.map(t => t.tag), ['travel', 'planning']);
  assert.deepEqual(texts(cloud), ['p1:Pack', 'p2:Drive', 'p3:Arrive'], 'the blocks are kept');
  assert.equal(env.cloudServer.get('tag', 'travel').title, 'Travel and trips', 'the tag reached the cloud as it was made');
  const sent = patches(env.cloudServer, mark);
  assert.equal(sent.length, 1, 'one patch for the paper');
  const { patch } = sent[0].body.mutations[0];
  assert.equal(sent[0].body.mutations.length, 1);
  assert.equal(patch.ifRevisionID, cloudRev, 'fenced on the cloud rev the edit was based on');
  assert.deepEqual(Object.keys(patch.set).sort(), ['description', 'style', 'tags'], 'only the changed fields, no blocks, nothing derived');
  assert.ok(sent[0].idempotencyKey, 'the patch carries an idempotency key');
  assert.deepEqual(paperOps(env.cloudServer, mark), [], 'no block ops');
  const posts = env.cloudServer.requests.slice(mark).filter(r => r.method === 'POST');
  assert.ok(posts.findIndex(r => r.path.endsWith('/v1/data/mutate/production')) < posts.indexOf(sent[0]), 'the tag is registered before the patch');
  assert.equal(env.state().documents['["paper","trip"]'].rev, cloud._rev);
  assert.deepEqual(env.state().held, {});
  env.tick();
  const writes = env.cloudServer.writes;
  await env.pull();
  const quiet = await env.push();
  assert.equal(env.cloudServer.writes, writes, `a further run writes nothing: ${JSON.stringify(quiet)}`);
});

test('pull: a cloud description, tags and style change lands locally as ONE patch under the local _rev, its new tag registered here', async t => {
  const env = await setup(t);
  await synced(env);
  // No feed event for the tag: only the paper names it, so it is registered here from the cloud's copy.
  env.cloudServer.put('tag', 'travel', { title: 'Travel and trips' }, { silent: true });
  editFields(env.cloudServer, 'trip', f => ({ ...f, description: 'The cloud plan for the family trip.', style: 'memo', tags: [TRAVEL, ...f.tags] }));
  env.tick();
  const localRev = env.localServer.get('paper', 'trip')._rev, mark = env.localServer.requests.length;
  const pulled = await env.pull();
  assert.deepEqual(pulled.held, [], JSON.stringify(pulled));
  const local = env.localServer.get('paper', 'trip');
  assert.equal(local.description, 'The cloud plan for the family trip.');
  assert.equal(local.style, 'memo');
  assert.deepEqual(local.tags.map(t => t.tag), ['travel', 'planning']);
  assert.equal(env.localServer.get('tag', 'travel').title, 'Travel and trips');
  const sent = patches(env.localServer, mark);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.mutations[0].patch.ifRevisionID, localRev);
  assert.deepEqual(paperOps(env.localServer, mark), []);
  assert.equal(env.state().documents['["paper","trip"]'].rev, env.cloudServer.get('paper', 'trip')._rev);
  env.tick();
  const again = await env.pull();
  const pushed = await env.push();
  assert.deepEqual([again.written, pushed.pushed, pushed.created], [0, 0, 0], 'settled: nothing is written again either way');
});

test('both sides change the description: a conflict with both kept; different fields on each side both land on both sides', async t => {
  const env = await setup(t);
  await synced(env);
  editFields(env.localServer, 'trip', f => ({ ...f, description: 'The laptop plan for the trip north.' }));
  editFields(env.cloudServer, 'trip', f => ({ ...f, description: 'The cloud plan for the trip north.' }));
  env.tick();
  const pulled = await env.pull();
  // The feed and the rev scan may both name it; the hold itself is one entry.
  assert.deepEqual([...new Set(pulled.held.map(h => h.reason))], ['local_changed'], 'the pull does not overwrite the local edit');
  assert.deepEqual(Object.values(env.state().held).map(h => h.reason), ['local_changed']);
  const pushed = await env.push();
  assert.deepEqual(pushed.conflicts, [{ type: 'paper', docId: 'trip', reason: 'overlap', overlaps: [{ field: 'description' }] }]);
  assert.equal(env.cloudServer.get('paper', 'trip').description, 'The cloud plan for the trip north.');
  assert.equal(env.localServer.get('paper', 'trip').description, 'The laptop plan for the trip north.');
  const record = env.state().conflicts['["paper","trip"]'];
  assert.deepEqual([record.local.content.description, record.cloud.content.description], ['The laptop plan for the trip north.', 'The cloud plan for the trip north.']);

  const other = await setup(t);
  await synced(other);
  other.cloudServer.put('tag', 'travel', { title: 'travel' });
  editFields(other.localServer, 'trip', f => ({ ...f, style: 'memo' }));
  editFields(other.cloudServer, 'trip', f => ({ ...f, description: 'The cloud plan for the trip north.', tags: [TRAVEL, ...f.tags] }));
  other.tick();
  await other.pull();
  const merged = await other.push();
  assert.deepEqual([merged.pushed, merged.rebased, merged.conflicts.length], [1, 1, 0], JSON.stringify(merged));
  for (const server of [other.cloudServer, other.localServer]) {
    const doc = server.get('paper', 'trip');
    assert.deepEqual([doc.style, doc.description, doc.tags.map(t => t.tag)], ['memo', 'The cloud plan for the trip north.', ['travel', 'planning']]);
  }
  assert.ok(other.localServer.get('tag', 'travel'), 'the cloud tag the merge names is registered here');
});

test('mixed edit rebases, sends one guarded batch, then patches only metadata under the new _rev', async t => {
  const env = await setup(t);
  await synced(env);
  await ops(env.localServer, 'trip', [{ op: 'replace-block', id: 'p1', block: para('p1', 'Pack light') }]);
  editFields(env.localServer, 'trip', f => ({ ...f, description: 'A lighter plan for the family trip.' }));
  await ops(env.cloudServer, 'trip', [{ op: 'replace-block', id: 'p3', block: para('p3', 'Arrive at noon') }]);
  env.tick();
  const mark = env.cloudServer.requests.length;
  const before = env.cloudServer.get('paper', 'trip');
  const pushed = await env.push();
  assert.deepEqual([pushed.pushed, pushed.rebased, pushed.conflicts.length], [1, 1, 0], JSON.stringify(pushed));
  const want = ['p1:Pack light', 'p2:Drive', 'p3:Arrive at noon'];
  assert.deepEqual(texts(env.cloudServer.get('paper', 'trip')), want);
  assert.deepEqual(texts(env.localServer.get('paper', 'trip')), want);
  assert.equal(env.cloudServer.get('paper', 'trip').description, 'A lighter plan for the family trip.');
  const sent = patches(env.cloudServer, mark);
  assert.equal(sent.length, 1);
  const batches = paperOps(env.cloudServer, mark);
  assert.equal(batches.length, 1);
  assert.deepEqual(batches[0].body, { ifRev: before.rev, bpmlView: env.cloudServer.fingerprint(before), dataset: 'production',
    ops: [{ op: 'replace-block', id: 'p1', block: para('p1', 'Pack light') }] });
  const requests = env.cloudServer.requests;
  assert.equal(requests[requests.indexOf(batches[0]) + 2].path, '/w/acme/p/notes/papers/trip/source');
  assert.ok(requests.indexOf(batches[0]) < requests.indexOf(sent[0]));
  assert.notEqual(sent[0].idempotencyKey, batches[0].idempotencyKey);
  const { patch } = sent[0].body.mutations[0];
  assert.notEqual(patch.ifRevisionID, before._rev);
  assert.ok(patch.ifRevisionID);
  assert.deepEqual(patch.set, { description: 'A lighter plan for the family trip.' });
});

function mixedDraft(server) {
  editFields(server, 'trip', f => ({ ...f, description: 'A new plan with a handwritten draft.',
    blocks: [para('p1', 'My exact draft'), ...f.blocks.slice(1)] }));
}

for (const [status, code] of [[412, 'precondition_failed'], [422, 'bpml_unshown']]) {
  test('mixed edit: ' + code + ' keeps the draft and opens a card without patching fields', async t => {
    const env = await setup(t);
    await synced(env);
    mixedDraft(env.localServer);
    const mark = env.cloudServer.requests.length;
    env.cloudServer.refuseNext(status, code, /\/trip\/ops$/);
    const pushed = await env.push();
    assert.deepEqual(pushed.conflicts.map(c => c.reason), [status === 412 ? 'paper_view_changed' : 'paper_view_unavailable']);
    assert.deepEqual(env.cloudServer.requests.slice(mark).filter(r => /\/(source|ops)$/.test(r.path)).map(r => r.method),
      status === 412 ? ['GET', 'POST', 'GET'] : ['GET', 'POST']);
    assert.deepEqual(patches(env.cloudServer, mark), []);
    const card = env.state().conflicts['["paper","trip"]'];
    assert.equal(texts(card.local.content)[0], 'p1:My exact draft');
    assert.equal(card.cloud.content.description, SPINE.description);
    assert.equal(texts(env.localServer.get('paper', 'trip'))[0], 'p1:My exact draft');
    env.tick();
    await env.push();
    assert.equal(paperOps(env.cloudServer, mark).length, 1);
  });
}

test('mixed edit fails closed when the batch builder drops a valid fingerprint', async t => {
  const env = await setup(t);
  await synced(env);
  mixedDraft(env.localServer);
  const mark = env.cloudServer.requests.length;
  const view = require('../main/paper-view'), build = view.batch;
  const planted = t.mock.method(view, 'batch', (...args) => {
    const { bpmlView, ...broken } = build(...args);
    assert.equal(bpmlView, env.cloudServer.fingerprint(env.cloudServer.get('paper', 'trip')));
    return broken;
  });
  const pushed = await env.push();
  assert.equal(planted.mock.callCount(), 1);
  assert.deepEqual(pushed.conflicts.map(c => c.reason), ['paper_view_unavailable']);
  assert.deepEqual(env.cloudServer.requests.slice(mark).filter(r => r.method === 'POST'), []);
});

test('pull: mixed edit uses the local proof and a 412 waits for the card across sync runs', async t => {
  const env = await setup(t);
  await synced(env);
  mixedDraft(env.cloudServer);
  const mark = env.localServer.requests.length;
  env.localServer.refuseNext(412, 'precondition_failed', /\/trip\/ops$/);
  await env.pull();
  assert.deepEqual((await env.push()).conflicts.map(c => c.reason), ['paper_view_changed']);
  env.tick();
  await env.pull();
  assert.deepEqual(paperOps(env.localServer, mark).map(r => r.body.bpmlView), [env.localServer.fingerprint(env.localServer.get('paper', 'trip'))]);
  assert.deepEqual(patches(env.localServer, mark), []);
  assert.equal(texts(env.localServer.get('paper', 'trip'))[0], 'p1:Pack');
  assert.equal(texts(env.cloudServer.get('paper', 'trip'))[0], 'p1:My exact draft');
});

test('mixed edit: a lost field fence after committed ops opens a card without replay', async t => {
  const env = await setup(t);
  await synced(env);
  mixedDraft(env.localServer);
  const mark = env.cloudServer.requests.length;
  env.cloudServer.refuseNext(412, 'precondition_failed', /\/v2021-06-07\/data\/mutate\//);
  const pushed = await env.push();
  assert.deepEqual(pushed.conflicts.map(c => c.reason), ['paper_view_changed']);
  assert.equal(paperOps(env.cloudServer, mark).length, 1);
  assert.equal(patches(env.cloudServer, mark).length, 1);
  assert.equal(env.cloudServer.get('paper', 'trip').description, SPINE.description);
  assert.equal(texts(env.cloudServer.get('paper', 'trip'))[0], 'p1:My exact draft');
  assert.equal(env.localServer.get('paper', 'trip').description, 'A new plan with a handwritten draft.');
});

test('a tag made by hand here is registered in the cloud (a draft and a publish), not refused; one the cloud already holds reconciles', async t => {
  const env = await setup(t);
  await synced(env);
  env.localServer.put('tag', 'garden', { title: 'Garden work' });
  env.cloudServer.put('tag', 'kitchen', { title: 'kitchen' });
  env.localServer.put('tag', 'kitchen', { title: 'kitchen' });
  env.tick();
  const mark = env.cloudServer.requests.length;
  const pushed = await env.push();
  assert.deepEqual([pushed.created, pushed.reconciled, pushed.refused], [1, 1, []], JSON.stringify(pushed));
  assert.equal(env.cloudServer.get('tag', 'garden').title, 'Garden work');
  const sent = env.cloudServer.requests.slice(mark).filter(r => r.method === 'POST');
  assert.deepEqual(sent.map(r => r.path), ['/w/acme/p/notes/v1/data/mutate/production'], 'one draft-first registration, no exact-id create');
  assert.deepEqual(sent[0].body.mutations.map(m => Object.keys(m)[0]), ['create', 'publish']);
  assert.equal(env.state().documents['["tag","garden"]'].rev, env.cloudServer.get('tag', 'garden')._rev);
  env.tick();
  await env.pull();
  const quiet = await env.push();
  assert.equal(quiet.created + quiet.pushed, 0);
  assert.deepEqual(env.state().held, {});
});

test('a field change the cloud publish wall refuses (no description) is held as write_refused; both copies kept', async t => {
  const env = await setup(t);
  await synced(env);
  editFields(env.localServer, 'trip', f => ({ ...f, description: 'Short.' }));
  env.tick();
  const cloudBefore = env.cloudServer.get('paper', 'trip')._rev;
  const pushed = await env.push();
  assert.deepEqual(pushed.refused, [{ type: 'paper', docId: 'trip', status: 422, serverCode: 'label_spine' }]);
  assert.equal(env.state().held['["paper","trip"]'].reason, 'write_refused');
  assert.equal(env.cloudServer.get('paper', 'trip')._rev, cloudBefore, 'the cloud is untouched');
  assert.equal(env.localServer.get('paper', 'trip').description, 'Short.', 'the local copy is kept');
});

test('push: a new local paper is created in the cloud through Bulldocs, its tag registered there first; a lost reply reconciles on 409 paper_exists', async t => {
  const env = await setup(t);
  env.localServer.put('tag', 'planning', { title: 'planning' });
  env.localServer.put('paper', 'fresh', { ...SPINE, title: 'Fresh paper', blocks: [para('f1', 'Written offline')] });
  env.cloudServer.dropNextReply();
  await assert.rejects(env.push(), /could not be reached/);
  assert.ok(env.cloudServer.get('paper', 'fresh'), 'the create landed before the reply was lost');
  env.tick();
  const pushed = await env.push();
  // The paper on its 409, and its tag, made here and registered with it, on the cloud's copy.
  assert.deepEqual([pushed.reconciled, pushed.refused], [2, []], JSON.stringify(pushed));
  assert.ok(env.cloudServer.get('tag', 'planning'), 'the tag was registered in the cloud');
  const creates = env.posts(env.cloudServer).filter(r => r.path === '/v1/plugins/bulldocs/papers/fresh/create');
  assert.equal(creates.length, 2);
  for (const field of DERIVED) assert.ok(!(field in creates[0].body), field);
  assert.equal(env.state().documents['["paper","fresh"]'].rev, env.cloudServer.get('paper', 'fresh')._rev);
});

// Barkpark #36582 makes every Bulldocs `/ops` request write a feed event, a revision and
// webhooks (site autodeploy among them). So a run sends one batched `/ops` request per
// changed paper on each side, never one per block op.
test('one run sends ONE batched /ops request per changed paper on each side, however many blocks changed', async t => {
  const env = await setup(t);
  env.cloudServer.put('tag', 'planning', { title: 'planning' });
  for (const id of ['alpha', 'beta', 'gamma']) env.cloudServer.put('paper', id, { ...SPINE, main_tag: 'planning', blocks: [para('p1', 'One'), para('p2', 'Two'), para('p3', 'Three'), para('p4', 'Four')] });
  await env.pull();
  env.tick();
  // alpha changes here in four ways; beta in the cloud in four ways; gamma in different blocks on both sides.
  await ops(env.localServer, 'alpha', [{ op: 'replace-block', id: 'p1', block: para('p1', 'One, laptop') }, { op: 'remove-block', id: 'p2' }, { op: 'append-block', block: para('n1', 'New, laptop') }, { op: 'move-block', id: 'p4', after: null }]);
  await ops(env.cloudServer, 'beta', [{ op: 'replace-block', id: 'p2', block: para('p2', 'Two, cloud') }, { op: 'remove-block', id: 'p3' }, { op: 'append-block', block: para('n2', 'New, cloud') }, { op: 'move-block', id: 'p1', after: 'p4' }]);
  await ops(env.localServer, 'gamma', [{ op: 'replace-block', id: 'p1', block: para('p1', 'One, laptop') }, { op: 'append-block', block: para('n3', 'New, laptop') }]);
  await ops(env.cloudServer, 'gamma', [{ op: 'replace-block', id: 'p4', block: para('p4', 'Four, cloud') }, { op: 'remove-block', id: 'p3' }]);
  env.tick();
  const mark = { cloud: env.cloudServer.requests.length, local: env.localServer.requests.length };
  await env.pull();
  const pushed = await env.push();
  assert.deepEqual(pushed.conflicts, []);
  const opsPerPaper = (server, from) => {
    const counts = {};
    for (const r of server.requests.slice(from)) { const m = r.method === 'POST' && r.path.match(/^\/v1\/plugins\/bulldocs\/papers\/([^/]+)\/ops$/); if (m) counts[m[1]] = (counts[m[1]] || 0) + 1; }
    return counts;
  };
  assert.deepEqual(opsPerPaper(env.cloudServer, mark.cloud), { alpha: 1, gamma: 1 }, 'one batch per changed paper to the cloud');
  assert.deepEqual(opsPerPaper(env.localServer, mark.local), { beta: 1, gamma: 1 }, 'one batch per changed paper to this computer');
  assert.deepEqual(texts(env.cloudServer.get('paper', 'alpha')), texts(env.localServer.get('paper', 'alpha')));
  assert.deepEqual(texts(env.localServer.get('paper', 'beta')), texts(env.cloudServer.get('paper', 'beta')));
  assert.deepEqual(texts(env.cloudServer.get('paper', 'gamma')), ['p1:One, laptop', 'p2:Two', 'p4:Four, cloud', 'n3:New, laptop']);
  assert.deepEqual(texts(env.localServer.get('paper', 'gamma')), texts(env.cloudServer.get('paper', 'gamma')));
  env.tick();
  const quiet = { cloud: env.cloudServer.requests.length, local: env.localServer.requests.length };
  await env.pull(); await env.push();
  assert.deepEqual([opsPerPaper(env.cloudServer, quiet.cloud), opsPerPaper(env.localServer, quiet.local)], [{}, {}], 'a further run sends no ops');
});


test('push: a real ops 412 at the same rev rereads the view and holds both versions without rebasing', async t => {
  const env = await setup(t);
  await synced(env);
  await ops(env.localServer, 'trip', [{ op: 'replace-block', id: 'p2', block: para('p2', 'My exact draft') }]);
  const mark = env.cloudServer.requests.length;
  env.cloudServer.refuseNext(412, 'precondition_failed', /\/trip\/ops$/);
  const pushed = await env.push();
  assert.deepEqual(pushed.conflicts.map(c => c.reason), ['paper_view_changed']);
  assert.deepEqual(env.cloudServer.requests.slice(mark).filter(r => /\/(source|ops)$/.test(r.path)).map(r => r.method), ['GET', 'POST', 'GET']);
  assert.equal(texts(env.localServer.get('paper', 'trip'))[1], 'p2:My exact draft');
  assert.equal(texts(env.cloudServer.get('paper', 'trip'))[1], 'p2:Drive');
  env.tick();
  await env.push();
  assert.equal(paperOps(env.cloudServer, mark).length, 1, 'the next sync run still waits for review');
});

const draftId = 'drafts.trip';
async function matchingDrafts(env) {
  for (const server of [env.cloudServer, env.localServer]) {
    server.put('paper', draftId, { title: 'Draft', blocks: [para('p1', 'First')] });
  }
  await env.pull();
  await env.push();
  env.tick();
}

for (const direction of ['pull', 'push']) {
  test(direction + ': draft blocks use the exact target view, never a whole-row mutation', async t => {
    const env = await setup(t);
    await matchingDrafts(env);
    const [source, target] = direction === 'push' ? [env.localServer, env.cloudServer] : [env.cloudServer, env.localServer];
    const before = target.get('paper', draftId);
    const mark = target.requests.length;
    source.put('paper', draftId, { title: 'Draft', blocks: [para('p1', 'Second')] });
    await env[direction]();
    const requests = target.requests.slice(mark);
    const read = requests.find(r => r.path.endsWith('/papers/drafts.trip/source'));
    assert.ok(read);
    assert.equal(new URLSearchParams(read.search).get('perspective'), 'raw');
    const writes = requests.filter(r => r.method === 'POST');
    assert.equal(writes.length, 1);
    assert.ok(writes[0].path.endsWith('/papers/drafts.trip/ops'));
    assert.equal(writes[0].body.ifRev, before.rev);
    assert.match(writes[0].body.bpmlView, /^[a-f0-9]{64}$/);
    assert.deepEqual(texts(target.get('paper', draftId)), ['p1:Second']);
    await ops(source, draftId, [{ op: 'replace-block', id: 'p1', block: para('p1', 'Third') }]);
    await env[direction]();
    assert.deepEqual(texts(target.get('paper', draftId)), ['p1:Third'], 'silent ops are found by raw revision listing');
  });

  test(direction + ': draft without proof is held before any write', async t => {
    const env = await setup(t);
    await matchingDrafts(env);
    const [source, target] = direction === 'push' ? [env.localServer, env.cloudServer] : [env.cloudServer, env.localServer];
    source.put('paper', draftId, { title: 'Draft', blocks: [para('p1', 'Mine')] });
    const mark = target.requests.length;
    target.refuseNext(422, 'bpml_unavailable', /\/drafts\.trip\/source$/);
    if (direction === 'pull') await env.pull();
    assert.deepEqual((await env.push()).conflicts.map(c => c.reason), ['paper_view_unavailable']);
    assert.equal(target.requests.slice(mark).some(r => r.method === 'POST'), false);
    assert.deepEqual(texts(source.get('paper', draftId)), ['p1:Mine']);
    assert.deepEqual(texts(target.get('paper', draftId)), ['p1:First']);
  });
}

test('mutant: reusing the previous view with the current integer rev fails at the fake ops boundary', async t => {
  const env = await setup(t);
  await synced(env);
  const server = env.cloudServer;
  const previous = (await env.cloud.papers.readForEdit('trip')).view.bpmlView;
  await ops(server, 'trip', [{ op: 'replace-block', id: 'p1', block: para('p1', 'Changed') }]);
  const { current, view } = await env.cloud.papers.readForEdit('trip');
  const builder = require('../main/paper-view'), original = builder.batch;
  const mutant = t.mock.method(builder, 'batch', (...args) => ({ ...original(...args), bpmlView: previous }));
  await assert.rejects(env.cloud.papers.edit(current, { ...current, blocks: [] }, null, { view }),
    { status: 412, serverCode: 'precondition_failed' });
  assert.equal(mutant.mock.callCount(), 1);
  assert.notEqual(previous, view.bpmlView);
  assert.equal(server.get('paper', 'trip')._rev, current._rev);
});

test('a server without x-bpml-view pauses sync before an append, with no fallback mutation', async t => {
  const env = await setup(t);
  await synced(env);
  env.cloudServer.omitView = true;
  await ops(env.localServer, 'trip', [{ op: 'append-block', block: para('extra', 'Only here') }]);
  const before = env.cloudServer.writes;
  assert.deepEqual((await env.push()).conflicts.map(c => c.reason), ['paper_view_unavailable']);
  assert.equal(env.cloudServer.writes, before);
  assert.equal(texts(env.localServer.get('paper', 'trip')).at(-1), 'extra:Only here');
});

for (const direction of ['pull', 'push']) {
  test(direction + ': a new note syncs once as an exact draft and is never published', async t => {
    const env = await setup(t);
    const [source, target] = direction === 'push' ? [env.localServer, env.cloudServer] : [env.cloudServer, env.localServer];
    const fields = { title: 'Private', blocks: [para('p1', 'Only here')], barkdownCreation: 'original' };
    source.put('paper', draftId, fields);
    target.omitView = true; // Nothing exists to fingerprint on the receiving side.
    const result = await env[direction]();
    assert.equal(direction === 'push' ? result.created : result.written, 1);
    assert.deepEqual(texts(target.get('paper', draftId)), ['p1:Only here']);
    assert.equal(target.get('paper', 'trip'), null);
    assert.equal(target.get('paper', 'drafts.' + draftId), null);
    const posts = env.posts(target);
    assert.equal(posts.length, 1);
    assert.equal(posts[0].path, `/w/${target.workspace}/p/${target.project}/v2021-06-07/data/mutate/production`);
    assert.deepEqual(posts[0].body, { mutations: [{ create: { ...fields, _type: 'paper', _id: draftId } }] });
    env.tick();
    await env.pull();
    await env.push();
    assert.deepEqual(env.state().held, {});
    assert.deepEqual(env.state().conflicts, {});
    assert.equal(env.posts(target).length, 1);
    assert.deepEqual(env.posts(source), []);

    target.omitView = false;
    assert.equal(Object.hasOwn(target.get('paper', draftId), 'rev'), false);
    const proof = target.fingerprint(target.get('paper', draftId));
    await ops(source, draftId, [{ op: 'replace-block', id: 'p1', block: para('p1', 'Edited') }]);
    await env[direction]();
    const edit = env.posts(target).at(-1);
    assert.equal(edit.path, '/v1/plugins/bulldocs/papers/drafts.trip/ops');
    assert.equal(edit.body.ifRev, 0);
    assert.equal(edit.body.bpmlView, proof);
    assert.deepEqual(texts(target.get('paper', draftId)), ['p1:Edited']);
  });
}

for (const status of [401, 403, 429, 500]) test('source HTTP ' + status + ' does not mark the Paper as unprintable', async t => {
  const env = await setup(t);
  await synced(env);
  mixedDraft(env.localServer);
  const mark = env.cloudServer.requests.length;
  env.cloudServer.refuseNext(status, 'unavailable', /\/trip\/source$/);
  await assert.rejects(env.push(), { code: 'sync_http', status });
  assert.deepEqual(paperOps(env.cloudServer, mark), []);
  assert.deepEqual(patches(env.cloudServer, mark), []);
  assert.equal(env.state().conflicts?.['["paper","trip"]'], undefined);
});

test('a temporary source outage leaves the draft for retry without a permanent pause', async t => {
  const env = await setup(t);
  await synced(env);
  mixedDraft(env.localServer);
  env.cloudServer.refuseNext(503, 'unavailable', /\/trip\/source$/);
  const mark = env.cloudServer.requests.length;
  assert.equal((await env.push()).busy, 1);
  assert.equal(env.state().held['["paper","trip"]'].reason, 'unanswered');
  assert.deepEqual(paperOps(env.cloudServer, mark), []);
  assert.equal((await env.push()).pushed, 1);
  assert.equal(texts(env.cloudServer.get('paper', 'trip'))[0], 'p1:My exact draft');
});

test('fake source hashes the exact returned bytes and refuses a missing proof even for append', async t => {
  const env = await setup(t);
  await synced(env);
  const server = env.cloudServer, before = server.get('paper', 'trip');
  const headers = { authorization: 'Bearer ' + server.token };
  const response = await fetch(server.url + '/w/acme/p/notes/papers/trip/source?format=bpml&dataset=production&perspective=raw', { headers });
  assert.equal(response.headers.get('x-bpml-view'), createHash('sha256').update(new Uint8Array(await response.arrayBuffer())).digest('hex'));
  const refused = await fetch(server.url + '/v1/plugins/bulldocs/papers/trip/ops', {
    method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ ifRev: before.rev, ops: [{ op: 'append-block', block: para('extra', 'No proof') }] }),
  });
  assert.equal(refused.status, 412);
  assert.equal(server.get('paper', 'trip')._rev, before._rev);
});

test('only an exact revision-zero proof can authorize the first edit of a draft without rev', async () => {
  const { paperWriter } = require('../main/sync-paper');
  const draft = { _id: draftId, _type: 'paper', _rev: 'created', blocks: [para('p1', 'First')] };
  const proof = 'a'.repeat(64), posts = [];
  let sourceRev = '1';
  const writer = paperWriter({
    scope: { server: 'https://library.invalid', workspace: 'acme', project: 'notes', dataset: 'production' },
    token: 'fixture', getDocument: async () => draft,
    async fetchImpl(url, request) {
      if (request.method === 'GET' && url.includes('bpmlView=blocks')) return Response.json({ result: draft });
      if (request.method === 'GET') return new Response('BPML', { headers: { 'x-paper-rev': sourceRev, 'x-bpml-view': proof } });
      posts.push(JSON.parse(request.body));
      return Response.json({ rev: 1, op_count: 1, bpmlView: 'b'.repeat(64) });
    },
  });
  const edit = async () => {
    const { current, view } = await writer.readForEdit(draftId);
    return writer.edit(current, { blocks: [para('p1', 'Edited')] }, null, { view });
  };
  await assert.rejects(edit(), { paperViewConflict: true });
  assert.deepEqual(posts, []);
  sourceRev = '0';
  await edit();
  draft.rev = null;
  await edit();
  assert.deepEqual(posts.map(p => [p.ifRev, p.bpmlView]), [[0, proof], [0, proof]]);
});

test('mutant: dropping draft create cannot advance the ledger or report a synced note', async t => {
  // Drop only the first exact draft insert on the wire. Replacing the
  // writer itself would also mask a writer that never attempted create.
  let dropped = 0;
  const env = await setup(t, async (url, request) => {
    if (!dropped && request.method === 'POST' && new URL(url).pathname === '/w/acme/p/notes/v2021-06-07/data/mutate/production') {
      const create = JSON.parse(request.body).mutations?.[0]?.create;
      if (create?._type === 'paper' && create._id === draftId) {
        dropped++;
        return Response.json({ results: [] });
      }
    }
    return fetch(url, request);
  });
  env.localServer.put('paper', draftId, { blocks: [para('p1', 'Still local')] });
  await assert.rejects(env.push(), { code: 'sync_write_unverified' });
  assert.equal(dropped, 1);
  assert.equal(env.cloudServer.get('paper', draftId), null);
  assert.deepEqual(texts(env.localServer.get('paper', draftId)), ['p1:Still local']);
  assert.equal((await env.push()).created, 1);
  assert.deepEqual(texts(env.cloudServer.get('paper', draftId)), ['p1:Still local']);
});

test('push: a lost draft create reply reconciles on 409 without replacing the row', async t => {
  const env = await setup(t);
  env.localServer.put('paper', draftId, { blocks: [para('p1', 'Written once')] });
  env.cloudServer.dropNextReply();
  await assert.rejects(env.push(), { code: 'sync_transport' });
  const winner = env.cloudServer.get('paper', draftId);
  assert.equal((await env.push()).reconciled, 1);
  assert.equal(env.cloudServer.get('paper', draftId)._rev, winner._rev);
  assert.equal(env.cloudServer.writes, 1);
  assert.equal(env.posts(env.cloudServer).filter(r => r.body.mutations?.[0].create?._id === draftId).length, 2);
});

test('pull: a racing draft create returns 409 and preserves both until a guarded choice', async t => {
  const env = await setup(t);
  env.cloudServer.put('paper', draftId, { blocks: [para('p1', 'Cloud')] });
  const write = env.local.write;
  t.mock.method(env.local, 'write', async (...args) => {
    env.localServer.put('paper', draftId, { blocks: [para('p1', 'Mine')] });
    return write(...args);
  }, { times: 1 });
  assert.deepEqual((await env.pull()).held.map(h => h.reason), ['paper_view_changed']);
  assert.deepEqual((await env.push()).conflicts.map(c => c.reason), ['paper_view_changed']);
  assert.deepEqual(texts(env.localServer.get('paper', draftId)), ['p1:Mine']);
  assert.deepEqual(texts(env.cloudServer.get('paper', draftId)), ['p1:Cloud']);
  const proof = env.localServer.fingerprint(env.localServer.get('paper', draftId));
  const { resolveConflict } = require('../main/sync-conflicts');
  await resolveConflict({ store: env.store, profileId: PROFILE, cloud: env.cloud, local: env.local,
    key: JSON.stringify(['paper', draftId]), choice: 'theirs' });
  assert.equal(env.posts(env.localServer).at(-1).body.bpmlView, proof);
  assert.deepEqual(texts(env.localServer.get('paper', draftId)), ['p1:Cloud']);
});

test('mixed edit: a missing post-ops proof requires review of the partial write', async t => {
  const env = await setup(t);
  await synced(env);
  mixedDraft(env.localServer);
  const mark = env.cloudServer.requests.length;
  env.cloudServer.refuseNext(422, 'bpml_unavailable', /\/trip\/source$/, 1);
  assert.deepEqual((await env.push()).conflicts.map(c => c.reason), ['paper_view_changed']);
  assert.equal(paperOps(env.cloudServer, mark).length, 1);
  assert.deepEqual(patches(env.cloudServer, mark), []);
  assert.equal(texts(env.cloudServer.get('paper', 'trip'))[0], 'p1:My exact draft');
  assert.equal(env.cloudServer.get('paper', 'trip').description, SPINE.description);
});
