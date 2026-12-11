// P4 slice 5 (#7): papers sync through Bulldocs on both sides.
// Both ends are contract fakes on port 0 (tests/fixtures/sync-barkpark-fake.mjs),
// which refuse a paper on the exact-id route and add no feed event for a block op,
// as a real Barkpark does; no real or production Barkpark is contacted.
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
const { pushChanges, cloudTarget } = require('../main/sync-push');
const { blockOps, unwritableFields } = require('../main/sync-paper');
const { createStore } = require('../main/store');

const PROFILE = '66666666-6666-4666-8666-666666666666';
const para = (id, value) => ({ id, type: 'paragraph', content: [{ type: 'text', value }] });
const texts = doc => doc.blocks.map(b => `${b.id}:${b.content[0].value}`);
const SPINE = { title: 'Road trip', description: 'A plan for the family trip north.', style: 'article', tags: [{ tag: 'planning', strength: 80, rationale: 'the trip is part of household planning' }] };
const DERIVED = ['body', 'body_html', 'body_html_sv', 'preview', 'main_tag', 'rev'];

async function setup(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bd-sync-paper-'));
  const cloudServer = await startFakeBarkpark({ workspace: 'acme', project: 'notes', token: 'cloud-token', derive: true });
  const localServer = await startFakeBarkpark({ workspace: 'default', project: 'default', token: 'local-token', projectId: 'local', derive: true });
  t.after(async () => { await cloudServer.close(); await localServer.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const store = createStore(path.join(root, 'profile'));
  const cloud = cloudTarget({ server: cloudServer.url, token: cloudServer.token, workspace: 'acme', project: 'notes', dataset: 'production' });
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
  const response = await fetch(server.url + `/v1/plugins/bulldocs/papers/${slug}/ops`, { method: 'POST', headers: { authorization: 'Bearer ' + server.token, 'content-type': 'application/json' }, body: JSON.stringify({ ifRev: server.get('paper', slug).rev, ops: list }) });
  assert.equal(response.status, 200);
}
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
  assert.deepEqual(unwritableFields({ ...SPINE, blocks: from }, { ...SPINE, blocks: to }), []);
  assert.deepEqual(unwritableFields({ ...SPINE, blocks: from }, { ...SPINE, description: 'Another plan for the trip north.', blocks: from }), ['description']);
  const titled = [{ id: 't', type: 'heading', role: 'title', text: 'New title' }];
  assert.deepEqual(unwritableFields({ ...SPINE, blocks: from }, { ...SPINE, title: 'New title', blocks: titled }), [], 'a title the title block carries goes with the blocks');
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
  const localRev = env.localServer.get('paper', 'trip').rev;
  const pulled = await env.pull();
  assert.equal(pulled.written, 1);
  assert.deepEqual(texts(env.localServer.get('paper', 'trip')), ['p1:Pack', 'p2:Drive north', 'p3:Arrive']);
  const sent = env.posts(env.localServer).at(-1);
  assert.equal(sent.path, '/v1/plugins/bulldocs/papers/trip/ops');
  assert.equal(sent.body.ifRev, localRev);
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
  const pushed = await env.push();
  assert.deepEqual([pushed.pushed, pushed.rebased, pushed.conflicts.length, pushed.refused.length], [1, 1, 0, 0], JSON.stringify(pushed));
  const want = ['p1:Pack light, offline', 'p2:Drive', 'p3:Arrive at noon', 'n1:Minted offline'];
  assert.deepEqual(texts(env.cloudServer.get('paper', 'trip')), want);
  assert.deepEqual(texts(env.localServer.get('paper', 'trip')), want, 'the local copy takes the merge');
  const sent = env.posts(env.cloudServer).filter(r => r.path.endsWith('/ops')).at(-1);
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

test('push: a field block ops cannot write is held as write_refused, the cloud untouched and the local copy kept', async t => {
  const env = await setup(t);
  await synced(env);
  const { _id, _type, _rev, _updatedAt, body, preview, ...fields } = env.localServer.get('paper', 'trip');
  env.localServer.put('paper', 'trip', { ...fields, description: 'A changed plan for the family trip.' });
  env.tick();
  const cloudBefore = env.cloudServer.get('paper', 'trip')._rev;
  const pushed = await env.push();
  assert.deepEqual(pushed.refused, [{ type: 'paper', docId: 'trip', status: null, serverCode: 'paper_fields' }]);
  assert.equal(env.state().held['["paper","trip"]'].reason, 'write_refused');
  assert.equal(env.cloudServer.get('paper', 'trip')._rev, cloudBefore);
  assert.equal(env.localServer.get('paper', 'trip').description, 'A changed plan for the family trip.');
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
  assert.equal(pushed.reconciled, 1, JSON.stringify(pushed));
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
