// P4 slice 3 (#7): the conflict card's comparison and its three ways out.
// Both ends are the contract fakes from slices 1 and 2 on port 0
// (tests/fixtures/sync-barkpark-fake.mjs); no real or production Barkpark is contacted.
// The fakes run with `derive: true`, as a real Barkpark: every write adds `body` and
// `preview`, so a choice that sent or compared those derived fields fails here.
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
const { resolveConflict, findConflict, syncStatus, createSyncConflicts, wordDiff } = require('../main/sync-conflicts');
const { createStore } = require('../main/store');

const PROFILE = '33333333-3333-4333-8333-333333333333';
const block = (id, text) => ({ id, _type: 'block', style: 'normal', text });
const KEY = id => JSON.stringify(['note', id]);
const changedWords = runs => runs.filter(([, changed]) => changed).map(([text]) => text.trim());

async function setup(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bd-sync-conflicts-'));
  const cloudServer = await startFakeBarkpark({ workspace: 'acme', project: 'notes', token: 'cloud-token', derive: true });
  const localServer = await startFakeBarkpark({ workspace: 'default', project: 'default', token: 'local-token', projectId: 'local', derive: true });
  t.after(async () => { await cloudServer.close(); await localServer.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const store = createStore(path.join(root, 'profile'));
  const cloudOptions = { server: cloudServer.url, token: cloudServer.token, workspace: 'acme', project: 'notes', dataset: 'production' };
  const localOptions = { server: localServer.url, token: localServer.token, workspace: 'default', project: 'default', dataset: 'production', assertOwned: async () => true };
  const cloud = cloudTarget(cloudOptions), local = localTarget(localOptions);
  let clock = 1_000_000;
  const file = () => store.filePath(stateName(PROFILE, cloud.scope));
  const env = {
    store, cloud, local, cloudServer, localServer, cloudOptions, localOptions,
    now: () => clock,
    tick(ms = TICK_MS) { clock += ms; },
    pull: () => pullChanges({ store, profileId: PROFILE, cloud, local, now: () => clock }),
    push: () => pushChanges({ store, profileId: PROFILE, cloud, local, now: () => clock }),
    resolve: (id, choice) => resolveConflict({ store, profileId: PROFILE, cloud, local, key: KEY(id), choice, now: () => clock }),
    view: id => findConflict({ store, profileId: PROFILE, scope: cloud.scope }, 'note', id),
    mutates: () => cloudServer.requests.filter(r => r.method === 'POST' && r.path.includes('/data/mutate/')),
    localWrites: () => localServer.requests.filter(r => r.method === 'POST').length,
    state: () => JSON.parse(fs.readFileSync(file(), 'utf8')),
    stateText: () => fs.readFileSync(file(), 'utf8'),
  };
  return env;
}

const fields = doc => { const { _id, _type, _rev, _updatedAt, ...rest } = doc; return rest; };
// The fields a person writes: what sync may compare and send. The server derives the rest.
const DERIVED = ['body', 'preview', 'body_html', 'body_html_sv'];
const authoredOf = doc => { const out = fields(doc); for (const f of DERIVED) delete out[f]; return out; };
// No write that reached the server may carry a derived field: it is the server's to set.
function assertNoDerived(requests) {
  for (const r of requests) for (const m of r.body?.mutations || []) {
    const sent = m.create || m.createOrReplace || m.patch?.set || {};
    assert.deepEqual(DERIVED.filter(f => f in sent), [], 'a derived field was sent: ' + JSON.stringify(Object.keys(sent)));
    assert.deepEqual(DERIVED.filter(f => (m.patch?.unset || []).includes(f)), [], 'a derived field was unset');
  }
}
const localPosts = env => env.localServer.requests.filter(r => r.method === 'POST');
function editLocal(env, id, change) { env.localServer.put('note', id, change(structuredClone(authoredOf(env.localServer.get('note', id))))); }
function editCloud(env, id, change) { env.cloudServer.put('note', id, change(structuredClone(authoredOf(env.cloudServer.get('note', id))))); }

// One note edited in the same block and in its title on both sides, then pushed: a conflict.
async function inConflict(env, id = 'alpha') {
  env.cloudServer.put('note', id, { title: 'Alpha', tags: ['work'], blocks: [block('a1', 'One'), block('a2', 'The quick brown fox'), block('a3', 'Three')] });
  await env.pull();
  env.tick();
  editLocal(env, id, d => ({ ...d, title: 'Alpha, mine', blocks: [d.blocks[0], block('a2', 'The quick red fox'), d.blocks[2], block('n-local', 'Written offline')] }));
  editCloud(env, id, d => ({ ...d, title: 'Alpha, theirs', blocks: [d.blocks[0], block('a2', 'The slow brown fox'), d.blocks[2]] }));
  const pushed = await env.push();
  assert.deepEqual(pushed.conflicts.map(c => [c.docId, c.reason]), [[id, 'overlap']]);
  env.tick();
  return { local: env.localServer.get('note', id), cloud: env.cloudServer.get('note', id) };
}

// After a settled conflict, the next push and pull agree and send or write nothing.
async function quiet(env) {
  const mutates = env.mutates().length, localWrites = env.localWrites();
  env.tick();
  const pushed = await env.push();
  assert.deepEqual([pushed.pushed, pushed.created, pushed.conflicts], [0, 0, []], 'the next push sends nothing');
  env.tick();
  const pulled = await env.pull();
  assert.deepEqual([pulled.written, pulled.held], [0, []], 'the next pull writes nothing');
  assert.equal(env.mutates().length, mutates);
  assert.equal(env.localWrites(), localWrites);
  assert.deepEqual(env.state().conflicts, {});
  assert.deepEqual(env.state().held, {});
}

test('the card compares the two versions by field and by block, word by word', async t => {
  const env = await setup(t);
  await inConflict(env);
  const view = env.view('alpha');
  assert.equal(view.title, 'Alpha, mine');
  assert.equal(view.reason, 'overlap');
  assert.deepEqual(view.choices, ['mine', 'theirs', 'both']);
  assert.equal(view.copyTitle, 'Alpha, theirs (cloud version)');
  assert.deepEqual(view.fields.map(f => [f.field, f.label, f.overlap]), [['title', 'Title', true]], 'unchanged fields such as tags are left out');
  assert.deepEqual(changedWords(view.fields[0].local), ['mine']);
  assert.deepEqual(changedWords(view.fields[0].cloud), ['theirs']);
  assert.deepEqual(view.blocks.map(b => [b.id, b.change, b.overlap]), [['a2', 'changed', true], ['n-local', 'local_only', false]]);
  assert.deepEqual(changedWords(view.blocks[0].local.text), ['quick', 'red']);
  assert.deepEqual(changedWords(view.blocks[0].cloud.text), ['slow', 'brown']);
  assert.equal(view.blocks[0].local.at, 2);
  assert.equal(view.blocks[1].cloud, null);
  assert.equal(view.sameBlocks, 2);
  assert.equal(findConflict({ store: env.store, profileId: PROFILE, scope: env.cloud.scope }, 'note', 'nothing'), null);
  const status = syncStatus({ store: env.store, profileId: PROFILE, scope: env.cloud.scope });
  assert.deepEqual(status.conflicts.map(c => [c.docId, c.title]), [['alpha', 'Alpha, mine']]);
  assert.equal(status.waiting, 0);
  assert.equal(status.lastSynced, new Date(1_000_000 + TICK_MS).toISOString());
});

test('word diff marks only the words the other side lacks', () => {
  const [a, b] = wordDiff('keep the old line', 'keep the new line here');
  assert.deepEqual(changedWords(a), ['old']);
  assert.deepEqual(changedWords(b), ['new', 'here']);
  assert.equal(a.map(([text]) => text).join(''), 'keep the old line');
  const [c, d] = wordDiff('Cabin trip, two nights', 'Cabin trip (final)');
  assert.deepEqual(changedWords(c), [',', 'two', 'nights'], 'punctuation does not hide a shared word');
  assert.deepEqual(changedWords(d), ['(final)']);
});

test('keep mine sends the local version under the shown cloud rev and clears the conflict', async t => {
  const env = await setup(t);
  const { local, cloud } = await inConflict(env);
  const localWrites = env.localWrites();
  const result = await env.resolve('alpha', 'mine');
  assert.deepEqual([result.choice, result.docId, result.copy], ['mine', 'alpha', undefined]);
  const sent = env.mutates().at(-1);
  assert.equal(sent.body.mutations[0].patch.ifRevisionID, cloud._rev, 'fenced on the cloud rev the card showed');
  assert.match(sent.idempotencyKey, /^[0-9a-f]{64}$/);
  assert.deepEqual(Object.keys(sent.body.mutations[0].patch.set).sort(), ['blocks', 'title'], 'only what differs is sent, and no derived body or preview');
  assert.equal(sent.body.mutations[0].patch.unset, undefined, 'nothing is unset');
  assertNoDerived(env.mutates());
  const now = env.cloudServer.get('note', 'alpha');
  assert.deepEqual([now.title, now.blocks.map(b => b.text)], ['Alpha, mine', ['One', 'The quick red fox', 'Three', 'Written offline']]);
  assert.deepEqual(now.body.blocks, now.blocks, 'the cloud derived its own body from the blocks it got');
  assert.equal(now.preview.title, 'Alpha, mine');
  assert.equal(env.localWrites(), localWrites, 'the local copy is already the chosen one');
  assert.equal(env.localServer.get('note', 'alpha')._rev, local._rev);
  const entry = env.state().documents[KEY('alpha')];
  assert.deepEqual([entry.rev, entry.localRev], [now._rev, local._rev]);
  await quiet(env);
});

test('keep theirs puts the cloud version in the local copy and writes nothing to the cloud', async t => {
  const env = await setup(t);
  const { cloud } = await inConflict(env);
  const mutates = env.mutates().length, localBefore = localPosts(env).length;
  await env.resolve('alpha', 'theirs');
  assert.equal(env.mutates().length, mutates, 'no cloud write');
  assert.deepEqual(env.cloudServer.get('note', 'alpha'), cloud);
  const localNow = env.localServer.get('note', 'alpha');
  assert.deepEqual([localNow.title, localNow.blocks], [cloud.title, cloud.blocks]);
  assert.deepEqual(authoredOf(localNow), authoredOf(cloud), 'the local copy holds the cloud version');
  assert.deepEqual(localNow.body, cloud.body, 'and derives the same body from it');
  assertNoDerived(localPosts(env).slice(localBefore));
  const entry = env.state().documents[KEY('alpha')];
  assert.deepEqual([entry.rev, entry.localRev], [cloud._rev, localNow._rev]);
  await quiet(env);
});

test('keep both keeps mine in the note and saves the cloud version as a new note on both sides', async t => {
  const env = await setup(t);
  const { local, cloud } = await inConflict(env);
  const localBefore = localPosts(env).length;
  const result = await env.resolve('alpha', 'both');
  assert.match(result.copy.docId, /^alpha-copy-[0-9a-f]{6}$/);
  assert.equal(result.copy.title, 'Alpha, theirs (cloud version)');
  const [create, patch] = env.mutates().slice(-2).map(r => r.body.mutations[0]);
  assert.ok(create.create, 'the copy is a create: an existing id is refused, never overwritten');
  assert.deepEqual(Object.keys(create.create).sort(), ['_id', '_type', 'blocks', 'tags', 'title'], 'the copy is sent with authored fields only');
  assert.deepEqual(Object.keys(patch.patch.set).sort(), ['blocks', 'title']);
  assertNoDerived(env.mutates());
  assertNoDerived(localPosts(env).slice(localBefore));
  assert.equal(patch.patch.ifRevisionID, cloud._rev);
  const copyCloud = env.cloudServer.get('note', result.copy.docId), copyLocal = env.localServer.get('note', result.copy.docId);
  assert.deepEqual(copyCloud.blocks, cloud.blocks, 'the cloud version is kept whole in the copy');
  assert.deepEqual([copyCloud.title, copyCloud.tags], ['Alpha, theirs (cloud version)', ['work']]);
  assert.deepEqual(fields(copyLocal), fields(copyCloud), 'both sides derive the same copy');
  assert.equal(copyCloud.preview.title, 'Alpha, theirs (cloud version)');
  assert.deepEqual(fields(env.cloudServer.get('note', 'alpha')), fields(local), 'the note holds my version');
  assert.equal(env.localServer.get('note', 'alpha')._rev, local._rev);
  const docs = env.state().documents;
  assert.equal(docs[KEY(result.copy.docId)].rev, copyCloud._rev);
  assert.equal(docs[KEY(result.copy.docId)].localRev, copyLocal._rev);
  await quiet(env);
});

test('keep both after a lost reply makes one copy, not two', async t => {
  const env = await setup(t);
  await inConflict(env);
  env.cloudServer.dropNextReply();
  const before = env.stateText(), localWrites = env.localWrites();
  await assert.rejects(env.resolve('alpha', 'both'), e => e.code === 'sync_transport');
  assert.equal(env.stateText(), before);
  assert.equal(env.localWrites(), localWrites);
  env.cloudServer.forgetIdempotency(); // past the replay window: the create meets its own copy
  const copyMutates = () => env.mutates().filter(r => r.body?.mutations?.[0]?.create);
  const result = await env.resolve('alpha', 'both');
  const copies = [...new Set(copyMutates().map(r => r.body.mutations[0].create._id))];
  assert.deepEqual(copies, [result.copy.docId]);
  assert.equal(copyMutates().length, 2, 'the retry sent the same create again');
  assert.equal(env.cloudServer.revisionsOf('note', result.copy.docId).length, 1, 'the copy was written once');
  // The 409 was taken as success: the copy on the server carries derived fields, and its authored content matched.
  const copyCloud = env.cloudServer.get('note', result.copy.docId);
  assert.ok(copyCloud.body && copyCloud.preview, 'the copy the retry met has derived fields');
  assert.deepEqual(env.state().documents[KEY(result.copy.docId)].rev, copyCloud._rev);
  assertNoDerived(env.mutates());
  await quiet(env);
});

test('keep both retried within the replay window reuses the first reply', async t => {
  const env = await setup(t);
  await inConflict(env);
  env.cloudServer.dropNextReply();
  await assert.rejects(env.resolve('alpha', 'both'), e => e.code === 'sync_transport');
  const result = await env.resolve('alpha', 'both');
  const copies = [...new Set(env.mutates().filter(r => r.body?.mutations?.[0]?.create).map(r => r.body.mutations[0].create._id))];
  assert.deepEqual(copies, [result.copy.docId]);
  assert.equal(env.cloudServer.revisionsOf('note', result.copy.docId).length, 1, 'the copy was written once');
  assertNoDerived(env.mutates());
  await quiet(env);
});

test('keep both refuses to reuse a copy whose content differs', async t => {
  const env = await setup(t);
  await inConflict(env);
  env.cloudServer.dropNextReply();
  await assert.rejects(env.resolve('alpha', 'both'), e => e.code === 'sync_transport');
  env.cloudServer.forgetIdempotency();
  const copyId = env.cloudServer.requests.filter(r => r.body?.mutations?.[0]?.create).at(-1).body.mutations[0].create._id;
  editCloud(env, copyId, d => ({ ...d, title: 'Someone renamed the copy' }));
  const before = env.stateText(), localWrites = env.localWrites();
  await assert.rejects(env.resolve('alpha', 'both'), e => e.status === 409);
  assert.equal(env.stateText(), before, 'the sync state is byte-identical');
  assert.equal(env.localWrites(), localWrites, 'no local write');
  assert.equal(env.cloudServer.get('note', copyId).title, 'Someone renamed the copy', 'the other copy is never overwritten');
});

for (const [label, status, code] of [['a refused sign-in', 401, 'unauthorized'], ['a server error', 500, 'internal']]) {
  test(`a failed resolve (${label}) changes nothing local and the card says so`, async t => {
    const env = await setup(t);
    const { local, cloud } = await inConflict(env);
    for (const choice of ['mine', 'both']) {
      const before = env.stateText(), localWrites = env.localWrites();
      env.cloudServer.refuseNext(status, code, /\/data\/mutate\//);
      const service = createSyncConflicts({ store: () => env.store, profileId: () => PROFILE, cloud: () => env.cloudOptions, local: () => env.localOptions, now: env.now });
      const answer = await service.resolve(KEY('alpha'), choice);
      assert.equal(answer.ok, false);
      assert.equal(answer.code, status === 401 ? 'refused' : 'failed');
      assert.match(answer.message, /Nothing was changed on this computer/);
      assert.doesNotMatch(answer.message, /cloud-token/);
      assert.equal(answer.view.docId, 'alpha', 'the card stays, with both versions');
      assert.equal(env.stateText(), before, 'the sync state is byte-identical');
      assert.equal(env.localWrites(), localWrites, 'no local write');
      assert.deepEqual(env.localServer.get('note', 'alpha'), local);
    }
    assert.deepEqual(fields(env.cloudServer.get('note', 'alpha')), fields(cloud));
    // Once the cloud answers again, the same choice goes through.
    await env.resolve('alpha', 'mine');
    await quiet(env);
  });
}

test('an unreachable cloud changes nothing and says so in plain words', async t => {
  const env = await setup(t);
  await inConflict(env);
  const before = env.stateText();
  const localWrites = env.localWrites();
  // The same cloud, gone off the network: every request to it fails before an answer.
  const offline = (url, init) => (String(url).startsWith(env.cloudServer.url) ? Promise.reject(new TypeError('fetch failed')) : fetch(url, init));
  const service = createSyncConflicts({ store: () => env.store, profileId: () => PROFILE, cloud: () => env.cloudOptions, local: () => env.localOptions, fetchImpl: offline, now: env.now });
  const answer = await service.resolve(KEY('alpha'), 'theirs');
  assert.deepEqual([answer.ok, answer.code], [false, 'offline']);
  assert.match(answer.message, /could not be reached\. Nothing was changed on this computer/);
  assert.equal(answer.view.docId, 'alpha');
  assert.equal(env.stateText(), before);
  assert.equal(env.localWrites(), localWrites);
});

test('a cloud edit made while the card was open is shown first, never overwritten', async t => {
  const env = await setup(t);
  await inConflict(env);
  editCloud(env, 'alpha', d => ({ ...d, blocks: [...d.blocks, block('late', 'Added while you were choosing')] }));
  const newer = env.cloudServer.get('note', 'alpha'), mutates = env.mutates().length, localWrites = env.localWrites();
  await assert.rejects(env.resolve('alpha', 'mine'), e => e.code === 'sync_moved');
  assert.equal(env.mutates().length, mutates, 'nothing was written');
  assert.equal(env.localWrites(), localWrites);
  assert.deepEqual(env.cloudServer.get('note', 'alpha'), newer);
  const view = env.view('alpha');
  assert.equal(view.cloud.rev, newer._rev, 'the comparison now shows the newest cloud version');
  assert.ok(view.blocks.some(b => b.id === 'late' && b.change === 'cloud_only'));
  await env.resolve('alpha', 'mine');
  assert.equal(env.mutates().at(-1).body.mutations[0].patch.ifRevisionID, newer._rev);
  await quiet(env);
});

test('a note deleted in the cloud: keep mine restores it, keep theirs deletes it here too', async t => {
  for (const choice of ['mine', 'theirs']) {
    await t.test(choice, async t => {
      const env = await setup(t);
      env.cloudServer.put('note', 'gone', { title: 'Gone', blocks: [block('g1', 'Still here')] });
      await env.pull();
      env.tick();
      editLocal(env, 'gone', d => ({ ...d, blocks: [block('g1', 'Still here, edited')] }));
      env.cloudServer.remove('note', 'gone');
      await env.pull();
      env.tick();
      const pushed = await env.push();
      assert.deepEqual(pushed.conflicts.map(c => c.reason), ['cloud_deleted']);
      const view = env.view('gone');
      assert.deepEqual([view.choices, view.cloud.deleted, view.copyTitle], [['mine', 'theirs'], true, null]);
      assert.deepEqual(view.blocks.map(b => b.change), ['local_only']);
      await env.resolve('gone', choice);
      if (choice === 'mine') assert.equal(env.cloudServer.get('note', 'gone').blocks[0].text, 'Still here, edited');
      else { assert.equal(env.localServer.get('note', 'gone'), null); assert.equal(env.cloudServer.get('note', 'gone'), null); }
      await quiet(env);
    });
  }
});

test('a note deleted in the cloud and written in while the choice is made: the card shows the new words, and nothing is deleted', async t => {
  const env = await setup(t);
  env.cloudServer.put('note', 'gone', { title: 'Gone', blocks: [block('g1', 'Still here')] });
  await env.pull(); env.tick();
  editLocal(env, 'gone', d => ({ ...d, blocks: [block('g1', 'Still here, edited')] }));
  env.cloudServer.remove('note', 'gone');
  await env.pull(); env.tick(); await env.push();
  const { remove } = env.local;
  env.local.remove = (...args) => { env.local.remove = remove; editLocal(env, 'gone', d => ({ ...d, blocks: [block('g1', 'Still here, edited again')] })); return remove(...args); };
  await assert.rejects(env.resolve('gone', 'theirs'), { code: 'sync_moved' });
  assert.equal(env.localServer.get('note', 'gone').blocks[0].text, 'Still here, edited again');
  assert.match(JSON.stringify(env.view('gone').blocks), /edited again/);
  await env.resolve('gone', 'theirs');
  assert.equal(env.localServer.get('note', 'gone'), null);
});

test('a note deleted here but changed in the cloud: keep mine deletes it under the shown rev', async t => {
  const env = await setup(t);
  env.cloudServer.put('note', 'beta', { title: 'Beta', blocks: [block('b1', 'Body')] });
  await env.pull();
  env.tick();
  env.localServer.remove('note', 'beta');
  editCloud(env, 'beta', d => ({ ...d, blocks: [block('b1', 'Body, changed in the cloud')] }));
  const pushed = await env.push();
  assert.deepEqual(pushed.conflicts.map(c => c.reason), ['cloud_changed_local_deleted']);
  const cloud = env.cloudServer.get('note', 'beta');
  const view = env.view('beta');
  assert.deepEqual([view.local.deleted, view.choices], [true, ['mine', 'theirs']]);
  assert.deepEqual(view.blocks.map(b => b.change), ['cloud_only']);
  await env.resolve('beta', 'mine');
  assert.deepEqual(env.mutates().at(-1).body.mutations[0], { delete: { id: 'beta', ifRevisionID: cloud._rev } });
  assert.equal(env.cloudServer.get('note', 'beta'), null);
  await quiet(env);
});

test('a choice that does not apply, or a settled note, is refused without writing', async t => {
  const env = await setup(t);
  await inConflict(env);
  const before = env.stateText();
  await assert.rejects(env.resolve('alpha', 'everything'), e => e.code === 'sync_choice');
  await assert.rejects(env.resolve('nothing', 'mine'), e => e.code === 'sync_not_found');
  assert.equal(env.stateText(), before);
  const service = createSyncConflicts({ store: () => env.store, profileId: () => PROFILE, cloud: () => null, local: () => env.localOptions });
  assert.deepEqual(service.status(), { configured: false });
  assert.equal(service.conflict('note', 'alpha'), null, 'nothing shows until sync is set up');
});

// ---- Papers (slice 6): the card writes a paper through Bulldocs, as the push does ----
// Published Papers cannot be copied through the publish wall. A draft can
// be copied with exact-id create. Keep mine uses guarded ops for both.
const PAPER_KEY = JSON.stringify(['paper', 'trip']);
const para = (id, value) => ({ id, type: 'paragraph', content: [{ type: 'text', value }] });
const SPINE = { title: 'Road trip', description: 'A plan for the family trip north.', style: 'article', tags: [{ tag: 'planning', strength: 80, rationale: 'the trip is part of household planning' }] };
const PAPER_DERIVED = ['body', 'body_html', 'body_html_sv', 'preview', 'main_tag', 'rev'];
async function paperOps(server, slug, list) {
  const response = await fetch(server.url + `/v1/plugins/bulldocs/papers/${slug}/ops`, { method: 'POST', headers: { authorization: 'Bearer ' + server.token, 'content-type': 'application/json' }, body: JSON.stringify({ ifRev: server.get('paper', slug).rev, bpmlView: server.fingerprint(server.get('paper', slug)), ops: list }) });
  assert.equal(response.status, 200);
}
// The same block of a synced paper edited on both sides: the push records an overlap.
async function paperInConflict(env) {
  env.cloudServer.put('tag', 'planning', { title: 'planning' });
  env.cloudServer.put('paper', 'trip', { ...SPINE, main_tag: 'planning', blocks: [para('p1', 'Pack'), para('p2', 'Drive'), para('p3', 'Arrive')] });
  await env.pull();
  env.tick();
  await paperOps(env.localServer, 'trip', [{ op: 'replace-block', id: 'p2', block: para('p2', 'Drive, laptop') }]);
  await paperOps(env.cloudServer, 'trip', [{ op: 'replace-block', id: 'p2', block: para('p2', 'Drive, cloud') }]);
  env.tick();
  const pushed = await env.push();
  assert.deepEqual(pushed.conflicts.map(c => c.reason), ['overlap']);
  return findConflict({ store: env.store, profileId: PROFILE, scope: env.cloud.scope }, 'paper', 'trip');
}
const paperResolve = (env, choice) => resolveConflict({ store: env.store, profileId: PROFILE, cloud: env.cloud, local: env.local, key: PAPER_KEY, choice, now: env.now });
const cloudPosts = env => env.cloudServer.requests.filter(r => r.method === 'POST');
const exactIdPaperWrites = env => cloudPosts(env).filter(r => r.path.includes('/v2021-06-07/') && r.body.mutations.some(m => (m.create || m.createOrReplace || m.patch)?._type === 'paper' || m.patch));
const paperText = (server, id) => server.get('paper', id).blocks.map(b => b.content[0].value);

test('paper, keep mine: block ops through Bulldocs, fenced on the shown paper rev; never an exact-id write', async t => {
  const env = await setup(t);
  const view = await paperInConflict(env);
  assert.deepEqual(view.choices, ['mine', 'theirs']);
  const proof = env.cloudServer.fingerprint(env.cloudServer.get('paper', 'trip'));
  const shownRev = env.cloudServer.get('paper', 'trip').rev;
  const before = cloudPosts(env).length;
  await paperResolve(env, 'mine');
  const sent = cloudPosts(env).slice(before);
  assert.deepEqual(sent.map(r => r.path), ['/v1/plugins/bulldocs/papers/trip/ops']);
  assert.equal(sent[0].body.bpmlView, proof, 'the cloud edit uses its own view');
  assert.equal(env.cloudServer.requests[env.cloudServer.requests.indexOf(sent[0]) + 2].path, '/w/acme/p/notes/papers/trip/source');
  assert.equal(sent[0].body.ifRev, shownRev, 'fenced on the integer rev of the paper the card showed');
  assert.deepEqual(sent[0].body.ops, [{ op: 'replace-block', id: 'p2', block: para('p2', 'Drive, laptop') }]);
  assert.ok(sent[0].idempotencyKey, 'the ops carry an Idempotency-Key');
  assert.deepEqual(exactIdPaperWrites(env), []);
  assert.deepEqual(paperText(env.cloudServer, 'trip'), ['Pack', 'Drive, laptop', 'Arrive']);
  assert.equal(env.state().conflicts[PAPER_KEY], undefined);
  await quiet(env);
});

test('paper: "Keep both" is not offered (a real Barkpark refuses the copy as a near-duplicate), and asking for it writes nothing', async t => {
  const env = await setup(t);
  const view = await paperInConflict(env);
  assert.deepEqual([view.choices, view.copyTitle, view.noCopy], [['mine', 'theirs'], null, 'paper']);
  const stateBefore = env.stateText(), before = cloudPosts(env).length, localBefore = env.localServer.requests.filter(r => r.method === 'POST').length;
  await assert.rejects(paperResolve(env, 'both'), e => e.code === 'sync_choice');
  const service = createSyncConflicts({ store: () => env.store, profileId: () => PROFILE, cloud: () => env.cloudOptions, local: () => env.localOptions, now: env.now });
  assert.equal((await service.resolve(PAPER_KEY, 'both')).ok, false);
  assert.equal(cloudPosts(env).length, before, 'no cloud write');
  assert.equal(env.localServer.requests.filter(r => r.method === 'POST').length, localBefore, 'no local write');
  assert.equal(env.stateText(), stateBefore, 'the sync state is byte-identical');
  // A note keeps all three choices, and no line about a copy.
  const note = await inConflict(env, 'notey');
  const noteView = env.view('notey');
  assert.deepEqual([noteView.choices, noteView.noCopy], [['mine', 'theirs', 'both'], null]);
  assert.ok(note);
});

test('paper, keep theirs: nothing is written to the cloud; the local paper takes the cloud blocks', async t => {
  const env = await setup(t);
  await paperInConflict(env);
  const before = cloudPosts(env).length;
  await paperResolve(env, 'theirs');
  assert.equal(cloudPosts(env).length, before);
  assert.deepEqual(paperText(env.localServer, 'trip'), ['Pack', 'Drive, cloud', 'Arrive']);
  await quiet(env);
});

// Observe the actual source proof and opaque row revision on either side
// of the batch. The integer Paper revision cannot fence the field patch.
async function mixedPaperCard(env, race) {
  await paperInConflict(env);
  const { _id, _type, _rev, _updatedAt, body, preview, main_tag, rev, ...fields } = env.localServer.get('paper', 'trip');
  env.localServer.put('paper', 'trip', { ...fields, description: 'A changed plan for the family trip.' }, { silent: true });
  // The card was drawn from the record. Redraw it for the local edit.
  await assert.rejects(paperResolve(env, 'mine'), e => e.code === 'sync_moved');
  const shown = env.cloudServer.get('paper', 'trip');
  const ops = '/v1/plugins/bulldocs/papers/trip/ops';
  const patch = '/w/acme/p/notes/v2021-06-07/data/mutate/production';
  const readback = '/w/acme/p/notes/v1/data/doc/production/paper/trip';
  const racePath = race === 'before readback' ? readback : race === 'before patch' ? patch : null;
  let proof, saved, raced = false;
  const fetchImpl = async (url, options) => {
    const { origin, pathname: path } = new URL(url);
    if (origin !== env.cloudServer.url) return fetch(url, options);
    // Only the first matching request after the batch gets a competing edit.
    if (saved && !raced && path === racePath) {
      raced = true;
      env.cloudServer.put('paper', 'trip', { ...SPINE, blocks: saved.blocks, description: 'A newer plan made in the cloud.' });
    }
    const response = await fetch(url, options);
    if (path === '/w/acme/p/notes/papers/trip/source' && !saved) proof = response.headers.get('x-bpml-view');
    if (path === ops && response.ok) saved = env.cloudServer.get('paper', 'trip');
    return response;
  };
  const service = createSyncConflicts({ store: () => env.store, profileId: () => PROFILE,
    cloud: () => env.cloudOptions, local: () => env.localOptions, now: env.now, fetchImpl });
  const before = cloudPosts(env).length;
  function checkWrites() {
    const sent = cloudPosts(env).slice(before);
    assert.equal(raced, Boolean(race));
    assert.deepEqual(sent.map(r => r.path), race === 'before readback' ? [ops] : [ops, patch]);
    assert.match(proof, /^[a-f0-9]{64}$/);
    assert.deepEqual(sent[0].body, { ifRev: shown.rev, bpmlView: proof, dataset: 'production',
      ops: [{ op: 'replace-block', id: 'p2', block: para('p2', 'Drive, laptop') }] });
    assert.notEqual(saved._rev, shown._rev);
    if (race === 'before readback') return;
    assert.deepEqual(sent[1].body.mutations, [{ patch: { id: 'trip', ifRevisionID: saved._rev,
      set: { description: 'A changed plan for the family trip.' } } }]);
  }
  return { service, checkWrites };
}

for (const race of ['before readback', 'before patch']) {
  test('paper, keep mine: a description changed ' + race + ' keeps the draft and redraws the card', async t => {
    const env = await setup(t);
    const { service, checkWrites } = await mixedPaperCard(env, race);
    const draft = structuredClone(env.localServer.get('paper', 'trip'));
    const answer = await service.resolve(PAPER_KEY, 'mine');
    assert.equal(answer.ok, false);
    assert.equal(answer.code, 'moved');
    checkWrites();
    const cloud = env.cloudServer.get('paper', 'trip');
    assert.deepEqual(cloud.blocks, draft.blocks);
    assert.equal(cloud.description, 'A newer plan made in the cloud.');
    assert.deepEqual(env.localServer.get('paper', 'trip'), draft);
    assert.deepEqual(answer.view.choices, ['mine', 'theirs']);
    assert.equal(answer.view.cloud.rev, cloud._rev);
    const card = env.state().conflicts[PAPER_KEY];
    assert.equal(card.local.content.description, draft.description);
    assert.deepEqual(card.local.content.blocks, draft.blocks);
    assert.deepEqual(card.cloud.content.blocks, cloud.blocks);
    assert.equal(card.cloud.content.description, cloud.description);
    env.tick();
    await env.pull();
    await env.push();
    checkWrites();
    assert.deepEqual(env.localServer.get('paper', 'trip'), draft);
    assert.equal(env.cloudServer.get('paper', 'trip')._rev, cloud._rev);
    assert.ok(env.state().conflicts[PAPER_KEY]);
  });
}

test('paper, keep mine: a cloud edit landing between the read and the ops is a 412; nothing local changes and the card is redrawn', async t => {
  const env = await setup(t);
  await paperInConflict(env);
  env.cloudServer.refuseNext(412, 'precondition_failed', /\/bulldocs\/papers\/trip\/ops$/);
  const localBefore = env.localServer.get('paper', 'trip')._rev;
  await assert.rejects(paperResolve(env, 'mine'), e => e.code === 'sync_moved');
  assert.equal(env.localServer.get('paper', 'trip')._rev, localBefore);
  assert.ok(env.state().conflicts[PAPER_KEY], 'still in conflict');
  assert.deepEqual(paperText(env.cloudServer, 'trip'), ['Pack', 'Drive, cloud', 'Arrive']);
});

test('paper, keep mine with a changed description: guarded ops followed by a metadata-only patch under the new _rev', async t => {
  const env = await setup(t);
  const { service, checkWrites } = await mixedPaperCard(env);
  const shown = env.cloudServer.get('paper', 'trip')._rev;
  const before = cloudPosts(env).length;
  const answer = await service.resolve(PAPER_KEY, 'mine');
  assert.equal(answer.ok, true, JSON.stringify(answer));
  const sent = cloudPosts(env).slice(before);
  assert.equal(sent.length, 2);
  assert.ok(sent[0].path.endsWith('/trip/ops'));
  assert.match(sent[0].body.bpmlView, /^[a-f0-9]{64}$/);
  assert.ok(sent[1].path.includes('/v2021-06-07/'));
  const { patch } = sent[1].body.mutations[0];
  assert.notEqual(patch.ifRevisionID, shown);
  assert.deepEqual(Object.keys(patch.set), ['description']);
  const cloud = env.cloudServer.get('paper', 'trip');
  assert.equal(cloud.description, 'A changed plan for the family trip.');
  checkWrites();
  assert.deepEqual(paperText(env.cloudServer, 'trip'), ['Pack', 'Drive, laptop', 'Arrive']);
  assert.equal(env.state().conflicts[PAPER_KEY], undefined, 'settled');
});

for (const choice of ['mine', 'theirs']) {
  for (const failure of ['bpml_unavailable', 'bpml_unshown']) {
    test('paper: ' + choice + ' with ' + failure + ' can close without losing either version or looping', async t => {
      const env = await setup(t);
      await paperInConflict(env);
      const target = choice === 'mine' ? env.cloudServer : env.localServer;
      target.refuseNext(422, failure, failure === 'bpml_unshown' ? /\/trip\/ops$/ : /\/trip\/source$/);
      const service = createSyncConflicts({ store: () => env.store, profileId: () => PROFILE, cloud: () => env.cloudOptions, local: () => env.localOptions, now: env.now });
      const before = [env.localServer, env.cloudServer].map(s => structuredClone(s.get('paper', 'trip')));
      const answer = await service.resolve(PAPER_KEY, choice);
      assert.equal(answer.code, 'paper_view_unavailable');
      assert.match(answer.message, /update Barkpark/i);
      assert.deepEqual(answer.view.choices, ['dismiss']);
      assert.equal((await service.resolve(PAPER_KEY, 'theirs')).ok, false);
      const posts = () => [env.localServer, env.cloudServer].map(s => s.requests.filter(r => r.method === 'POST').length);
      const mark = posts();
      assert.equal((await service.resolve(PAPER_KEY, 'dismiss')).ok, true);
      for (let i = 0; i < 2; i++) {
        env.tick(3_600_001);
        await env.pull();
        await env.push();
        assert.deepEqual(service.conflicts(), []);
        assert.equal(service.status().waiting, 1);
      }
      assert.deepEqual(posts(), mark);
      assert.deepEqual([env.localServer, env.cloudServer].map(s => s.get('paper', 'trip')), before);
      await paperOps(env.localServer, 'trip', [{ op: 'replace-block', id: 'p2', block: para('p2', 'A new draft') }]);
      const afterEdit = posts();
      await env.pull();
      await env.push();
      assert.deepEqual(service.conflicts().map(c => c.reason), ['paper_view_changed']);
      assert.deepEqual(posts(), afterEdit, 'a new revision allows review but never replays the refused edit');
    });
  }
}

test('keep mine on a draft uses the scoped draft view and never patches blocks', async t => {
  const env = await setup(t);
  const docId = 'drafts.trip', key = JSON.stringify(['paper', docId]);
  for (const server of [env.cloudServer, env.localServer]) server.put('paper', docId, { blocks: [para('p1', 'First')] });
  await env.pull();
  await env.push();
  for (const [server, text] of [[env.localServer, 'Mine'], [env.cloudServer, 'Theirs']]) {
    await paperOps(server, docId, [{ op: 'replace-block', id: 'p1', block: para('p1', text) }]);
  }
  assert.deepEqual((await env.push()).conflicts.map(c => c.reason), ['overlap']);
  const before = cloudPosts(env).length;
  const proof = env.cloudServer.fingerprint(env.cloudServer.get('paper', docId));
  await resolveConflict({ store: env.store, profileId: PROFILE, cloud: env.cloud, local: env.local, key, choice: 'mine' });
  const sent = cloudPosts(env).slice(before);
  assert.deepEqual(sent.map(r => r.path), ['/v1/plugins/bulldocs/papers/drafts.trip/ops']);
  assert.equal(sent[0].body.bpmlView, proof);
  assert.deepEqual(paperText(env.cloudServer, docId), ['Mine']);
});

test('draft create 409: keep both copies as drafts and guard the original with the winning view', async t => {
  const env = await setup(t);
  const docId = 'drafts.trip', key = JSON.stringify(['paper', docId]);
  env.localServer.put('paper', docId, { title: 'Trip', blocks: [para('p1', 'Mine')] });
  env.cloudServer.put('paper', docId, { title: 'Trip', blocks: [para('p1', 'Theirs')] });
  const winner = env.cloudServer.get('paper', docId);
  assert.deepEqual((await env.push()).conflicts.map(c => c.reason), ['both_created']);
  assert.equal(env.cloudServer.get('paper', docId)._rev, winner._rev);
  assert.equal(cloudPosts(env)[0].body.mutations[0].create._id, docId);
  const view = findConflict({ store: env.store, profileId: PROFILE, scope: env.cloud.scope }, 'paper', docId);
  assert.deepEqual(view.choices, ['mine', 'theirs', 'both']);
  assert.equal(view.noCopy, null);
  const result = await resolveConflict({ store: env.store, profileId: PROFILE, cloud: env.cloud, local: env.local, key, choice: 'both' });
  const copyId = result.copy.docId;
  assert.match(copyId, /^drafts\.trip-copy-/);
  for (const server of [env.cloudServer, env.localServer]) {
    assert.deepEqual(paperText(server, docId), ['Mine']);
    assert.deepEqual(paperText(server, copyId), ['Theirs']);
    assert.equal(server.get('paper', copyId).title, 'Trip (cloud version)');
    assert.equal(server.get('paper', 'trip'), null);
    assert.equal(server.get('paper', copyId.slice(7)), null);
    const copyWrites = server.requests.filter(r => r.body?.mutations?.[0].create?._id === copyId);
    assert.equal(copyWrites.length, 1);
  }
  const edit = cloudPosts(env).at(-1);
  assert.equal(edit.path, '/v1/plugins/bulldocs/papers/drafts.trip/ops');
  assert.equal(edit.body.bpmlView, env.cloudServer.fingerprint(winner));
  await quiet(env);
});
// A choice that needs a tag with an unpublished draft: the draft stays, the card stays with both versions, and the
// same choice lands once the tag is published. The card is redrawn once when the tag is added to a version it shows.
const TRAVEL = { tag: 'travel', strength: 80, rationale: 'the trip is about travel' };
const service = env => createSyncConflicts({ store: () => env.store, profileId: () => PROFILE, cloud: () => env.cloudOptions, local: () => env.localOptions, now: env.now });
const withTravel = server => {
  const { _id, _type, _rev, _updatedAt, body, preview, main_tag, rev, ...rest } = server.get('paper', 'trip');
  server.put('paper', 'trip', { ...rest, tags: [...rest.tags, TRAVEL] });
};
for (const [choice, place] of [['mine', 'cloud'], ['theirs', 'local']]) {
  test(`paper, keep ${choice} with a tag that has a draft ${place === 'cloud' ? 'in the cloud' : 'on this computer'}: the draft stays, and the choice lands once the tag is published`, async t => {
    const env = await setup(t), conflicts = service(env);
    await paperInConflict(env);
    const chosen = env[choice === 'mine' ? 'localServer' : 'cloudServer'], target = env[place + 'Server'];
    withTravel(chosen);
    target.put('tag', 'drafts.travel', { title: 'Words someone wrote' });
    const draft = target.get('tag', 'drafts.travel');
    assert.equal((await conflicts.resolve(PAPER_KEY, choice)).code, 'moved', 'the card is redrawn with the new tag');
    const answer = await conflicts.resolve(PAPER_KEY, choice);
    assert.equal(answer.ok, false);
    assert.equal(answer.code, 'unpublished');
    assert.match(answer.message, choice === 'mine' ? /^Your version uses the tag “travel”, .* in the cloud library/ : /^The cloud version uses the tag “travel”, .* on this computer/);
    assert.deepEqual([target.get('tag', 'drafts.travel'), target.get('tag', 'travel')], [draft, null]);
    assert.ok(answer.view && env.state().conflicts[PAPER_KEY], 'still a choice to make');
    assert.deepEqual(chosen.get('paper', 'trip').tags.map(x => x.tag), ['planning', 'travel'], 'the chosen version is as it was');

    target.remove('tag', 'drafts.travel');
    target.put('tag', 'travel', { title: 'Words someone wrote' });
    let landed = await conflicts.resolve(PAPER_KEY, choice);
    if (landed.code === 'moved') landed = await conflicts.resolve(PAPER_KEY, choice);
    assert.equal(landed.ok, true, landed.message);
    assert.deepEqual(target.get('paper', 'trip').tags.map(x => x.tag), ['planning', 'travel']);
    assert.deepEqual(paperText(target, 'trip'), paperText(chosen, 'trip'));
    assert.equal(target.get('tag', 'travel').title, 'Words someone wrote');
    assert.equal(env.state().conflicts[PAPER_KEY], undefined);
  });
}
