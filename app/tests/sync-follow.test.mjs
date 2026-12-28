// P4 (#7): what a cloud sync changes on this computer reaches the screen (renderer/src/sync-follow.js).
// A finished run, or a saved conflict choice, that wrote or removed local documents refreshes Pages once
// and asks each open paper it names to refresh; a run that changed nothing refreshes nothing, and the same
// run published again is followed once. The second half drives the real sync-service.js against two port-0
// contract fakes (tests/fixtures/sync-barkpark-fake.mjs) and feeds every status it publishes, copied as IPC
// would, to the follower. No real or production Barkpark is contacted; no browser or window is opened.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startFakeBarkpark } from './fixtures/sync-barkpark-fake.mjs';
import { createSyncFollower, paperId } from '../renderer/src/sync-follow.js';
const require = createRequire(import.meta.url);
const { changedDocuments, CHANGED_LIMIT } = require('../main/sync-run');
const { createSyncService } = require('../main/sync-service');
const { createStore } = require('../main/store');

const INDEX = fs.readFileSync(new URL('../renderer/src/index.js', import.meta.url), 'utf8');
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };

// Pages and the open paper tabs, recorded. `open` is the ids of the open papers, in tab order.
function screen(open = []) {
  const seen = { library: 0, refreshed: [] };
  const tabs = open.map(id => ({ id, refresh: changedId => { seen.refreshed.push(changedId); } }));
  const follow = createSyncFollower({ refreshLibrary: async () => { seen.library++; }, openPapers: () => tabs });
  return { seen, follow, tabs };
}
const ran = (lastRunAt, documents = [], more = false, state = 'synced') => ({ connected: true, runner: { state, lastRunAt, last: { status: 'synced', changed: { documents, more } } } });
const note = docId => ({ type: 'note', docId });

test('a run that changed nothing refreshes nothing; the same run published again is followed once', async () => {
  const { seen, follow } = screen(['alpha']);
  assert.deepEqual(follow(ran('2026-12-12T01:00:00Z')), { library: false, papers: [] });
  await flush();
  assert.deepEqual(seen, { library: 0, refreshed: [] });

  const run = ran('2026-12-12T01:01:00Z', [note('alpha')]);
  assert.deepEqual(follow(run), { library: true, papers: ['alpha'] });
  // The runner publishes the same `last` again when the next run starts, and Settings' own statuses repeat it.
  assert.deepEqual(follow(structuredClone(run)), { library: false, papers: [] });
  assert.deepEqual(follow({ ...structuredClone(run), runner: { ...run.runner, state: 'running' } }), { library: false, papers: [] });
  await flush();
  assert.deepEqual(seen, { library: 1, refreshed: ['alpha'] }, 'Pages once, the paper once');
});

test('only the open papers a run names refresh; a draft is its paper; Pages refreshes for a document no tab shows', async () => {
  const { seen, follow } = screen(['alpha', 'beta', 'gamma']);
  const result = follow(ran('2026-12-12T02:00:00Z', [note('alpha'), { type: 'paper', docId: 'drafts.gamma' }, { type: 'note', docId: 'delta', deleted: true }]));
  assert.deepEqual(result, { library: true, papers: ['alpha', 'gamma'] });
  await flush();
  assert.deepEqual(seen, { library: 1, refreshed: ['alpha', 'gamma'] }, 'beta did not change and is left alone');
  assert.equal(paperId('drafts.gamma'), 'gamma');
  assert.equal(paperId('gamma'), 'gamma');

  const other = screen(['alpha']);
  assert.deepEqual(other.follow(ran('2026-12-12T02:01:00Z', [note('somewhere-else')])), { library: true, papers: [] });
  await flush();
  assert.deepEqual(other.seen, { library: 1, refreshed: [] }, 'a new or changed note with no tab still shows in Pages');
});

test('a run that names more than it lists refreshes every open paper', async () => {
  const { seen, follow } = screen(['alpha', 'beta']);
  assert.deepEqual(follow(ran('2026-12-12T03:00:00Z', [note('zeta')], true)), { library: true, papers: ['alpha', 'beta'] });
  await flush();
  assert.deepEqual(seen, { library: 1, refreshed: ['alpha', 'beta'] });
});

test('every status reaches the open papers that ask for it, also when disconnected; one that throws stops nothing', () => {
  const seen = [];
  const follow = createSyncFollower({ refreshLibrary: async () => {}, openPapers: () => [
    { id: 'alpha', refresh() {}, status() { throw new Error('closed'); } }, { id: 'beta', refresh() {}, status: s => { seen.push(s); } }, { id: 'gamma', refresh() {} }] });
  const run = ran('2026-12-12T05:00:00Z'), off = { configured: false, connected: false };
  follow(run); follow(off);
  assert.deepEqual(seen, [run, off]);
});

test('not connected, no run yet, or a malformed status: nothing happens and nothing throws', async () => {
  const { seen, follow } = screen(['alpha']);
  for (const status of [undefined, null, {}, { connected: false, runner: ran('x', [note('alpha')]).runner }, { connected: true }, { connected: true, runner: { state: 'idle', lastRunAt: null } }, { connected: true, runner: { lastRunAt: '2026-12-12T04:00:00Z', last: null } }, { connected: true, runner: { lastRunAt: '2026-12-12T04:01:00Z', last: { changed: { documents: 'alpha' } } } }]) {
    assert.deepEqual(follow(status), { library: false, papers: [] });
  }
  await flush();
  assert.deepEqual(seen, { library: 0, refreshed: [] });
});

test('one refresh failing does not stop Pages or the other papers', async () => {
  let library = 0;
  const refreshed = [];
  const follow = createSyncFollower({
    refreshLibrary: async () => { library++; throw new Error('the library did not answer'); },
    openPapers: () => [{ id: 'alpha', refresh: () => { throw new Error('closed'); } }, { id: 'beta', refresh: id => { refreshed.push(id); } }],
  });
  assert.deepEqual(follow(ran('2026-12-12T05:00:00Z', [note('alpha'), note('beta')])), { library: true, papers: ['alpha', 'beta'] });
  await flush();
  assert.equal(library, 1);
  assert.deepEqual(refreshed, ['beta']);
});

test('a saved conflict choice is followed once, apart from the runs', async () => {
  const { seen, follow } = screen(['alpha', 'beta']);
  const run = ran('2026-12-12T06:00:00Z');
  follow(run);
  const chosen = { ...run, settled: { seq: 1, at: '2026-12-12T06:01:00Z', changed: { documents: [note('alpha')], more: false } } };
  assert.deepEqual(follow(chosen), { library: true, papers: ['alpha'] });
  assert.deepEqual(follow(structuredClone(chosen)), { library: false, papers: [] });
  assert.deepEqual(follow({ ...chosen, settled: { seq: 2, at: '2026-12-12T06:02:00Z', changed: { documents: [note('beta')], more: false } } }), { library: true, papers: ['beta'] });
  await flush();
  assert.deepEqual(seen, { library: 2, refreshed: ['alpha', 'beta'] });
});

test('an open paper the run removed is told so; a local note’s drafts. tab matches; a paper the run also wrote, or `more`, refreshes', async () => {
  const told = [];
  const tab = id => ({ id, refresh: changedId => { told.push(['refresh', changedId]); }, removed: changedId => { told.push(['removed', changedId]); } });
  const follow = createSyncFollower({ refreshLibrary: async () => {}, openPapers: () => [tab('alpha'), tab('drafts.beta'), tab('gamma'), tab('delta')] });
  const gone = docId => ({ type: 'note', docId, deleted: true });
  assert.deepEqual(follow(ran('2026-12-12T07:00:00Z', [gone('alpha'), { type: 'paper', docId: 'drafts.beta', deleted: true }, gone('gamma'), { type: 'paper', docId: 'drafts.gamma' }, note('delta')])),
    { library: true, papers: ['alpha', 'drafts.beta', 'gamma', 'delta'], removed: ['alpha', 'drafts.beta'] });
  await flush();
  assert.deepEqual(told, [['removed', 'alpha'], ['removed', 'drafts.beta'], ['refresh', 'gamma'], ['refresh', 'delta']], 'gamma’s draft twin is still there');

  told.length = 0;
  assert.deepEqual(follow(ran('2026-12-12T07:01:00Z', [gone('zeta')], true)), { library: true, papers: ['alpha', 'drafts.beta', 'gamma', 'delta'] });
  await flush();
  assert.deepEqual(told.map(([what]) => what), ['refresh', 'refresh', 'refresh', 'refresh'], 'with `more`, each tab checks for itself');

  // A tab without removed() (an older controller) refreshes, as before.
  const plain = screen(['alpha']);
  assert.deepEqual(plain.follow(ran('2026-12-12T07:02:00Z', [gone('alpha')])), { library: true, papers: ['alpha'] });
  await flush();
  assert.deepEqual(plain.seen.refreshed, ['alpha']);
});

test('a run names each changed document once, ids only, and caps the list with `more`', () => {
  const pull = { changed: [{ type: 'note', docId: 'a' }, { type: 'note', docId: 'b', deleted: true }] };
  const push = { changed: [{ type: 'note', docId: 'a' }, { type: 'paper', docId: 'a' }] };
  assert.deepEqual(changedDocuments(pull, push), { documents: [note('a'), { type: 'note', docId: 'b', deleted: true }, { type: 'paper', docId: 'a' }], more: false });
  assert.deepEqual(changedDocuments(null, undefined), { documents: [], more: false });
  const many = { changed: Array.from({ length: CHANGED_LIMIT + 5 }, (_, i) => ({ type: 'note', docId: 'n' + i, content: 'never sent' })) };
  const capped = changedDocuments(many, null);
  assert.equal(capped.documents.length, CHANGED_LIMIT);
  assert.equal(capped.more, true);
  assert.ok(!JSON.stringify(capped).includes('never sent'), 'ids only');
});

// ---------- the real sync service, port-0 fakes ----------

const PROFILE = '88888888-8888-4888-8888-888888888888';
const SECRET = 'cloud-token-follow';
const TICK_MS = 60_001;
const block = (id, text) => ({ id, _type: 'block', style: 'normal', text });
const encrypt = value => 'enc:' + Buffer.from(value).toString('base64');
const decrypt = value => (value?.startsWith('enc:') ? Buffer.from(value.slice(4), 'base64').toString('utf8') : '');
const fields = doc => { const { _id, _type, _rev, _updatedAt, body, preview, ...rest } = doc; return structuredClone(rest); };

async function setup(t, open) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bd-sync-follow-'));
  const cloudServer = await startFakeBarkpark({ workspace: 'acme', project: 'notes', token: SECRET, derive: true });
  const localServer = await startFakeBarkpark({ workspace: 'default', project: 'default', token: 'local-token', projectId: 'local', derive: true });
  const store = createStore(path.join(root, 'profile'));
  const localOptions = { server: localServer.url, token: localServer.token, workspace: 'default', project: 'default', dataset: 'production', assertOwned: async () => true };
  let clock = Date.parse('2026-12-12T08:00:00Z');
  const view = screen(open);
  const statuses = [];
  const service = createSyncService({
    store: () => store, profileId: () => PROFILE, local: () => localOptions, encrypt, decrypt, now: () => clock,
    // main.js sends each status over IPC (`sync:changed`); index.js hands it to the follower.
    onStatus: status => { const copy = structuredClone(status); statuses.push(copy); view.follow(copy); },
    runnerOptions: { setTimer: () => ({}), clearTimer: () => {} },
  });
  t.after(async () => { service.stop(); await cloudServer.close(); await localServer.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const env = {
    service, cloudServer, localServer, statuses, ...view,
    tick() { clock += TICK_MS; },
    async run() { env.tick(); await service.runNow(); await flush(); },
    edit(server, id, text) { const doc = fields(server.get('note', id)); server.put('note', id, { ...doc, blocks: [doc.blocks[0], block('b2', text)] }); },
  };
  assert.equal((await service.connect({ server: cloudServer.url, workspace: 'acme', project: 'notes', dataset: 'production', token: SECRET })).ok, true);
  await service.runNow();
  await flush();
  return env;
}

test('real sync service: a pulled cloud edit refreshes Pages and its open paper, once; a quiet run refreshes nothing', async t => {
  const env = await setup(t, ['alpha', 'beta']);
  assert.deepEqual(env.seen, { library: 0, refreshed: [] }, 'connecting to an empty cloud changes nothing here');

  env.cloudServer.put('note', 'alpha', { title: 'Alpha', blocks: [block('b1', 'One'), block('b2', 'Two')] });
  await env.run();
  assert.equal(env.localServer.get('note', 'alpha').blocks[1].text, 'Two');
  assert.deepEqual(env.service.status().runner.last.changed, { documents: [note('alpha')], more: false });
  assert.deepEqual(env.seen, { library: 1, refreshed: ['alpha'] }, 'beta is open but did not change');

  await env.run();
  assert.deepEqual(env.service.status().runner.last.changed, { documents: [], more: false });
  assert.deepEqual(env.seen, { library: 1, refreshed: ['alpha'] }, 'a run with nothing new refreshes nothing');

  env.edit(env.cloudServer, 'alpha', 'Two, from the cloud');
  await env.run();
  assert.equal(env.localServer.get('note', 'alpha').blocks[1].text, 'Two, from the cloud');
  assert.deepEqual(env.seen, { library: 2, refreshed: ['alpha', 'alpha'] });

  env.cloudServer.remove('note', 'alpha');
  await env.run();
  assert.equal(env.localServer.get('note', 'alpha'), null);
  assert.deepEqual(env.service.status().runner.last.changed.documents, [{ type: 'note', docId: 'alpha', deleted: true }]);
  assert.equal(env.seen.library, 3, 'a note removed by sync leaves Pages');
  assert.ok(!JSON.stringify(env.statuses).includes(SECRET), 'no status carries the token');
});

test('real sync service: a cloud deletion refreshes the open drafts. tab with its original id', async t => {
  const id = 'drafts.alpha';
  const env = await setup(t, [id, 'beta']);
  env.cloudServer.put('note', id, { title: 'Alpha', blocks: [block('b1', 'One')] });
  await env.run();
  const before = structuredClone(env.seen);

  env.cloudServer.remove('note', id);
  await env.run();
  assert.equal(env.localServer.get('note', id), null);
  assert.deepEqual(env.service.status().runner.last.changed.documents, [{ ...note(id), deleted: true }]);
  assert.deepEqual(env.seen, { library: before.library + 1, refreshed: [...before.refreshed, id] });
});

test('real sync service: a pull that fails after writing a page still refreshes Pages and its open paper', async t => {
  const env = await setup(t, ['alpha']);
  env.cloudServer.put('note', 'alpha', { title: 'Alpha', blocks: [block('b1', 'One'), block('b2', 'Two')] });
  await env.run();
  const before = structuredClone(env.seen);

  env.edit(env.cloudServer, 'alpha', 'Updated in the cloud');
  env.cloudServer.refuseNext(503, 'unavailable', /\/query\/production\/paper$/);
  await env.run();
  const failedRun = env.service.status().runner;
  assert.equal(failedRun.state, 'offline');
  assert.equal(failedRun.error.status, 503);
  assert.equal(env.localServer.get('note', 'alpha').blocks[1].text, 'Updated in the cloud');

  await env.run();
  assert.equal(env.service.status().runner.state, 'synced');
  assert.deepEqual(env.service.status().runner.last.changed.documents, [], 'the saved page is not replayed');
  assert.deepEqual(env.seen, { library: before.library + 1, refreshed: [...before.refreshed, 'alpha'] });
  assert.deepEqual(failedRun.last.changed.documents, [note('alpha')]);
});

test('real sync service: a push that rebases brings the cloud’s blocks down and refreshes the paper; a pure push does not', async t => {
  const env = await setup(t, ['alpha']);
  env.cloudServer.put('note', 'alpha', { title: 'Alpha', blocks: [block('b1', 'One'), block('b2', 'Two')] });
  await env.run();
  const before = structuredClone(env.seen);

  // Only this computer edited: the push sends it up and rewrites nothing here, so the open paper keeps its own words.
  env.edit(env.localServer, 'alpha', 'Two, laptop');
  await env.run();
  assert.equal(env.cloudServer.get('note', 'alpha').blocks[1].text, 'Two, laptop');
  assert.deepEqual(env.seen, before, 'a push of this computer’s own edit refreshes nothing');

  // Both sides edited different blocks: the rebase writes the merge here, so the open paper must show it.
  const local = fields(env.localServer.get('note', 'alpha'));
  env.localServer.put('note', 'alpha', { ...local, blocks: [block('b1', 'One, laptop'), local.blocks[1]] });
  env.edit(env.cloudServer, 'alpha', 'Two, cloud');
  await env.run();
  assert.deepEqual(env.localServer.get('note', 'alpha').blocks.map(b => b.text), ['One, laptop', 'Two, cloud']);
  assert.ok(env.service.status().runner.last.changed.documents.some(d => d.docId === 'alpha'));
  assert.deepEqual(env.seen, { library: before.library + 1, refreshed: [...before.refreshed, 'alpha'] });
});

test('real sync service: “Keep the cloud version” rewrites the note here, and the open paper follows', async t => {
  const env = await setup(t, ['alpha']);
  env.cloudServer.put('note', 'alpha', { title: 'Alpha', blocks: [block('b1', 'One'), block('b2', 'Two')] });
  await env.run();
  env.edit(env.localServer, 'alpha', 'Two, laptop');
  env.edit(env.cloudServer, 'alpha', 'Two, cloud');
  await env.run();
  const [conflict] = env.service.conflicts();
  assert.equal(conflict?.reason, 'overlap');
  const before = structuredClone(env.seen);

  const answer = await env.service.resolve(conflict.key, 'theirs');
  await flush();
  assert.equal(answer.ok, true);
  assert.equal(env.localServer.get('note', 'alpha').blocks[1].text, 'Two, cloud');
  assert.deepEqual(env.service.status().settled.changed.documents, [note('alpha')]);
  assert.deepEqual(env.seen, { library: before.library + 1, refreshed: [...before.refreshed, 'alpha'] });

  // The status after the choice is published again by the next run: the choice is not followed twice.
  await env.run();
  assert.deepEqual(env.seen, { library: before.library + 1, refreshed: [...before.refreshed, 'alpha'] });
});

test('real sync service: “Keep my version” rewrites nothing here and refreshes nothing; “Keep both” shows the copy in Pages', async t => {
  const env = await setup(t, ['alpha', 'beta']);
  for (const id of ['alpha', 'beta']) env.cloudServer.put('note', id, { title: id, blocks: [block('b1', 'One'), block('b2', 'Two')] });
  await env.run();
  for (const id of ['alpha', 'beta']) { env.edit(env.localServer, id, 'Two, laptop'); env.edit(env.cloudServer, id, 'Two, cloud'); }
  await env.run();
  const conflicts = env.service.conflicts();
  assert.deepEqual(conflicts.map(c => c.docId).sort(), ['alpha', 'beta']);
  const before = structuredClone(env.seen);

  const mine = await env.service.resolve(conflicts.find(c => c.docId === 'alpha').key, 'mine');
  await flush();
  assert.equal(mine.ok, true);
  assert.equal(env.localServer.get('note', 'alpha').blocks[1].text, 'Two, laptop');
  assert.equal(env.service.status().settled, undefined, 'nothing written here, nothing to follow');
  assert.deepEqual(env.seen, before);

  const both = await env.service.resolve(conflicts.find(c => c.docId === 'beta').key, 'both');
  await flush();
  assert.equal(both.ok, true);
  const copyId = both.result.copy.docId;
  assert.ok(env.localServer.get('note', copyId), 'the copy is in this computer’s library');
  assert.deepEqual(env.service.status().settled.changed.documents, [note(copyId)]);
  assert.deepEqual(env.seen, { library: before.library + 1, refreshed: before.refreshed }, 'Pages shows the copy; beta keeps its own words');
});

test('the window follows every sync:changed status: index.js hands it to the follower with Pages and its open Paper tabs', () => {
  assert.match(INDEX, /import \{ createSyncFollower \} from '\.\/sync-follow\.js';/);
  assert.match(INDEX, /createSyncFollower\(\{ refreshLibrary,/, 'Pages is the same refresh every other library change uses');
  assert.match(INDEX, /c\.type === 'doc' && c\.tab\.source === 'barkpark'/, 'only Paper tabs, not retained originals or other tabs');
  assert.match(INDEX, /removed: id => c\.removedBySync\?\.\(id\)/, 'a removed note’s tab shows the removed state (tests/sync-removed-paper.test.mjs)');
  assert.match(INDEX, /status: status => c\.syncStatus\?\.\(status\)/, 'a note that waits for a tag says so in its tab');
  assert.match(INDEX, /api\.sync\?\.onChanged\?\.\(status => \{ try \{ followSync\(status\); \}/, 'subscribed once, and a throw never reaches the IPC listener');
});
