// P4 slice 4 (#7): one sync run (pull, then push), the runner that repeats it, and
// what happens when the cloud is out of reach and comes back.
// Both ends are contract fakes on port 0 (tests/fixtures/sync-barkpark-fake.mjs);
// no real or production Barkpark is contacted. The same journeys run against two
// real local Barkpark runtimes in tests/sync-two-way.e2e.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startFakeBarkpark } from './fixtures/sync-barkpark-fake.mjs';
const require = createRequire(import.meta.url);
const { stateName, localTarget } = require('../main/sync-pull');
// Time between two runs. Sync keeps no re-read window, so any step will do.
const TICK_MS = 60_001;
const { cloudTarget } = require('../main/sync-push');
const REFUSED_RETRY_MS = 60 * 60_000; // sync-push.js retries an unchanged refused write at most once an hour
const { syncOnce, createSyncRunner, classify } = require('../main/sync-run');
const { createStore } = require('../main/store');

const PROFILE = '44444444-4444-4444-8444-444444444444';
const block = (id, text) => ({ id, _type: 'block', style: 'normal', text });
const texts = doc => doc.blocks.map(b => `${b.id}:${b.text}`);

async function setup(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bd-sync-run-'));
  const cloudServer = await startFakeBarkpark({ workspace: 'acme', project: 'notes', token: 'cloud-token', derive: true });
  const localServer = await startFakeBarkpark({ workspace: 'default', project: 'default', token: 'local-token', projectId: 'local', derive: true });
  t.after(async () => { await cloudServer.close(); await localServer.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const store = createStore(path.join(root, 'profile'));
  const cloudOptions = { server: cloudServer.url, token: cloudServer.token, workspace: 'acme', project: 'notes', dataset: 'production' };
  const localOptions = { server: localServer.url, token: localServer.token, workspace: 'default', project: 'default', dataset: 'production', assertOwned: async () => true };
  let clock = 1_000_000;
  const env = {
    store, cloudServer, localServer, cloudOptions, localOptions,
    now: () => clock,
    tick(ms = TICK_MS) { clock += ms; },
    sync: () => syncOnce({ store, profileId: PROFILE, cloud: cloudTarget(cloudOptions), local: localTarget(localOptions), now: () => clock }),
    stateFile: () => store.filePath(stateName(PROFILE, cloudTarget(cloudOptions).scope)),
    state: () => JSON.parse(fs.readFileSync(env.stateFile(), 'utf8')),
    cloudWrites: () => cloudServer.requests.filter(r => r.method === 'POST').length,
    localWrites: () => localServer.requests.filter(r => r.method === 'POST').length,
  };
  return env;
}
const fields = doc => { const { _id, _type, _rev, _updatedAt, ...rest } = doc; return structuredClone(rest); };
const editLocal = (env, id, change) => env.localServer.put('note', id, change(fields(env.localServer.get('note', id))));
const editCloud = (env, id, change) => env.cloudServer.put('note', id, change(fields(env.cloudServer.get('note', id))));

// A note on both sides, in sync: written in the cloud, pulled, and the overlap window passed.
async function synced(env, id = 'trip') {
  env.cloudServer.put('note', id, { title: 'Trip', blocks: [block('b1', 'Pack'), block('b2', 'Drive'), block('b3', 'Arrive')] });
  const first = await env.sync();
  assert.equal(first.status, 'synced');
  env.tick();
}

test('one run: edits to different blocks on each side both land on both sides', async t => {
  const env = await setup(t);
  await synced(env);
  editLocal(env, 'trip', d => ({ ...d, blocks: [d.blocks[0], block('b2', 'Drive north'), d.blocks[2], block('n-laptop', 'Written offline')] }));
  editCloud(env, 'trip', d => ({ ...d, title: 'Trip to the coast', blocks: [d.blocks[0], d.blocks[1], block('b3', 'Arrive at noon')] }));
  const result = await env.sync();
  assert.equal(result.status, 'synced');
  assert.deepEqual(result.conflicts, []);
  assert.equal(result.push.rebased, 1, 'the push met the cloud edit and rebased');
  const cloud = env.cloudServer.get('note', 'trip'), local = env.localServer.get('note', 'trip');
  assert.deepEqual(texts(cloud), ['b1:Pack', 'b2:Drive north', 'b3:Arrive at noon', 'n-laptop:Written offline']);
  assert.equal(cloud.title, 'Trip to the coast');
  assert.deepEqual(fields(local), fields(cloud), 'the local copy is the merged version');
  // The next run finds nothing to do on either side.
  env.tick();
  const [cloudBefore, localBefore] = [env.cloudWrites(), env.localWrites()];
  const quiet = await env.sync();
  assert.equal(quiet.status, 'synced');
  assert.deepEqual([env.cloudWrites(), env.localWrites()], [cloudBefore, localBefore]);
  assert.deepEqual(env.state().held, {});
});

test('one run: the same block edited on both sides is a recorded conflict with both versions kept', async t => {
  const env = await setup(t);
  await synced(env);
  editLocal(env, 'trip', d => ({ ...d, blocks: [d.blocks[0], block('b2', 'Drive north'), d.blocks[2]] }));
  editCloud(env, 'trip', d => ({ ...d, blocks: [d.blocks[0], block('b2', 'Take the train'), d.blocks[2]] }));
  const cloudRev = env.cloudServer.get('note', 'trip')._rev;
  const result = await env.sync();
  assert.equal(result.status, 'synced');
  assert.deepEqual(result.conflicts.map(c => [c.docId, c.reason]), [['trip', 'overlap']]);
  assert.equal(env.cloudServer.get('note', 'trip')._rev, cloudRev, 'the cloud version is not overwritten');
  assert.equal(env.localServer.get('note', 'trip').blocks[1].text, 'Drive north', 'the local version is not overwritten');
  const record = env.state().conflicts[JSON.stringify(['note', 'trip'])];
  assert.equal(record.local.content.blocks[1].text, 'Drive north');
  assert.equal(record.cloud.content.blocks[1].text, 'Take the train');
  // Later runs leave it alone until a person chooses (the conflict card, #212).
  env.tick();
  const writes = [env.cloudWrites(), env.localWrites()];
  assert.equal((await env.sync()).status, 'synced');
  assert.deepEqual([env.cloudWrites(), env.localWrites()], writes);
});

test('one run: deletes land when the other side did not edit, and are conflicts when it did', async t => {
  const env = await setup(t);
  for (const id of ['gone-here', 'gone-there', 'kept-here', 'kept-there']) env.cloudServer.put('note', id, { title: id, blocks: [block('x1', 'Text')] });
  assert.equal((await env.sync()).status, 'synced');
  env.tick();
  env.localServer.remove('note', 'gone-here');                                                 // deleted here only
  env.cloudServer.remove('note', 'gone-there');                                                 // deleted in the cloud only
  env.localServer.remove('note', 'kept-here');                                                  // deleted here, edited in the cloud
  editCloud(env, 'kept-here', d => ({ ...d, blocks: [block('x1', 'Edited in the cloud')] }));
  env.cloudServer.remove('note', 'kept-there');                                                 // deleted in the cloud, edited here
  editLocal(env, 'kept-there', d => ({ ...d, blocks: [block('x1', 'Edited here')] }));
  const result = await env.sync();
  assert.equal(result.status, 'synced');
  assert.equal(env.cloudServer.get('note', 'gone-here'), null, 'a local delete reaches the cloud');
  assert.equal(env.localServer.get('note', 'gone-there'), null, 'a cloud delete reaches the local runtime');
  assert.deepEqual(result.conflicts.map(c => [c.docId, c.reason]).sort(), [['kept-here', 'cloud_changed_local_deleted'], ['kept-there', 'cloud_deleted']]);
  assert.equal(env.cloudServer.get('note', 'kept-here').blocks[0].text, 'Edited in the cloud', 'the cloud edit is kept');
  assert.equal(env.localServer.get('note', 'kept-there').blocks[0].text, 'Edited here', 'the local edit is kept');
});

test('out of reach: the run ends offline with nothing changed, and the edits land after reconnecting', async t => {
  const env = await setup(t);
  await synced(env);
  editLocal(env, 'trip', d => ({ ...d, blocks: [d.blocks[0], block('b2', 'Drive north'), d.blocks[2]] }));
  env.cloudServer.setUnreachable(true);
  const before = fs.readFileSync(env.stateFile(), 'utf8'), localWrites = env.localWrites();
  const offline = await env.sync();
  assert.equal(offline.status, 'offline');
  assert.equal(offline.error.code, 'sync_transport');
  assert.equal(fs.readFileSync(env.stateFile(), 'utf8'), before, 'the sync state is byte-identical');
  assert.equal(env.localWrites(), localWrites, 'nothing was written locally');
  assert.equal(env.localServer.get('note', 'trip').blocks[1].text, 'Drive north', 'the offline edit waits in the local runtime');
  // Meanwhile the cloud moves on; once back, both edits land.
  env.cloudServer.setUnreachable(false);
  editCloud(env, 'trip', d => ({ ...d, blocks: [block('b1', 'Pack light'), d.blocks[1], d.blocks[2]] }));
  env.tick();
  const back = await env.sync();
  assert.equal(back.status, 'synced');
  assert.deepEqual(texts(env.cloudServer.get('note', 'trip')), ['b1:Pack light', 'b2:Drive north', 'b3:Arrive']);
  assert.deepEqual(texts(env.localServer.get('note', 'trip')), ['b1:Pack light', 'b2:Drive north', 'b3:Arrive']);
});

test('the runner retries an unreachable cloud with a growing delay and reports the reconnect', async t => {
  const env = await setup(t);
  await synced(env);
  const timers = [];
  const statuses = [];
  const runner = createSyncRunner({
    store: () => env.store, profileId: () => PROFILE, cloud: () => env.cloudOptions, local: () => env.localOptions, now: env.now,
    intervalMs: 60_000, backoffMs: [5_000, 15_000, 60_000],
    setTimer: (fn, ms) => { const timer = { fn, ms }; timers.push(timer); return timer; }, clearTimer: timer => { timer.cleared = true; },
    onStatus: s => statuses.push(s.state),
  });
  const due = () => timers.filter(x => !x.cleared && !x.fired);
  // Fire the next timer and wait for the run it starts (exclusive() queues behind it).
  const fire = async () => { const [next] = due(); assert.ok(next, 'a run is scheduled'); next.fired = true; next.fn(); await runner.exclusive(() => {}); };
  editLocal(env, 'trip', d => ({ ...d, blocks: [d.blocks[0], block('b2', 'Drive north'), d.blocks[2]] }));
  env.cloudServer.setUnreachable(true);
  runner.start();
  await fire();
  assert.equal(runner.status().state, 'offline');
  assert.deepEqual(due().map(x => x.ms), [5_000]);
  await fire();
  assert.deepEqual(due().map(x => x.ms), [15_000]);
  await fire();
  await fire();
  assert.deepEqual(due().map(x => x.ms), [60_000], 'the delay stops growing at the last step');
  const offlineSince = runner.status().offlineSince;
  assert.ok(offlineSince);
  // The network is back: the system's hint runs at once, without waiting for the timer.
  env.cloudServer.setUnreachable(false);
  env.tick();
  const result = await runner.online();
  assert.equal(result.status, 'synced');
  assert.equal(result.reconnected, true);
  const status = runner.status();
  assert.equal(status.state, 'synced');
  assert.equal(status.offlineSince, null);
  assert.equal(status.attempts, 0);
  assert.deepEqual(due().map(x => x.ms), [60_000], 'back to the normal interval');
  assert.equal(env.cloudServer.get('note', 'trip').blocks[1].text, 'Drive north');
  assert.ok(statuses.includes('offline') && statuses.at(-1) === 'synced');
  runner.stop();
  assert.deepEqual(due(), []);
});

test('a refused sign-in stops the timer; a failing local runtime is not reported as offline', async t => {
  const env = await setup(t);
  await synced(env);
  const timers = [];
  const make = (cloud, local) => createSyncRunner({ store: () => env.store, profileId: () => PROFILE, cloud, local, now: env.now,
    setTimer: (fn, ms) => { const timer = { fn, ms }; timers.push(timer); return timer; }, clearTimer: timer => { timer.cleared = true; } });
  const refused = make(() => ({ ...env.cloudOptions, token: 'expired-token' }), () => env.localOptions);
  refused.start();
  const result = await refused.run();
  assert.equal(result.status, 'refused');
  assert.equal(result.error.status, 401);
  assert.ok(!JSON.stringify(result).includes('expired-token'), 'the token is never in a result');
  assert.ok(!JSON.stringify(refused.status()).includes('expired-token'));
  assert.equal(timers.filter(x => !x.cleared && !x.fired).length, 0, 'no run is left scheduled after a refusal');
  refused.stop();

  env.localServer.setUnreachable(true);
  const localDown = await syncOnce({ store: env.store, profileId: PROFILE, cloud: cloudTarget(env.cloudOptions), local: localTarget(env.localOptions), now: env.now });
  assert.equal(localDown.status, 'failed');
  assert.equal(localDown.error.side, 'local');
  assert.equal(classify({ code: 'sync_http', status: 503 }), 'offline');
  assert.equal(classify({ code: 'sync_http', status: 403 }), 'refused');
  assert.equal(classify({ code: 'sync_http', status: 500 }), 'failed');
});

test('a document the server refuses is held with its reason; the others still sync, and it lands once allowed', async t => {
  const env = await setup(t);
  for (const id of ['plain', 'walled']) env.cloudServer.put('note', id, { title: id, blocks: [block('x1', 'Text')] });
  // The local runtime refuses one document (a schema or a publish wall): the pull holds it and goes on.
  env.localServer.refuseWrites('walled', 422, 'label_spine');
  const first = await env.sync();
  assert.equal(first.status, 'synced');
  assert.deepEqual(first.refused.map(r => [r.docId, r.reason]), [['walled', 'write_refused']]);
  assert.ok(env.localServer.get('note', 'plain'), 'the other document arrived');
  assert.equal(env.state().held[JSON.stringify(['note', 'walled'])].serverCode, 'label_spine');
  env.tick();
  // The cloud refuses a local edit to one document: the push holds it and sends the rest.
  env.localServer.allowWrites('walled');
  env.localServer.put('note', 'fresh', { title: 'Fresh', blocks: [block('f1', 'Written here')] });
  env.localServer.put('note', 'blocked', { title: 'Blocked', blocks: [block('k1', 'Kept here')] });
  env.cloudServer.refuseWrites('blocked', 422, 'unknown_tag');
  const second = await env.sync();
  assert.equal(second.status, 'synced');
  assert.ok(env.cloudServer.get('note', 'fresh'), 'the other local document was sent');
  assert.deepEqual(second.push.refused.map(r => [r.docId, r.status, r.serverCode]), [['blocked', 422, 'unknown_tag']]);
  assert.equal(env.localServer.get('note', 'blocked').blocks[0].text, 'Kept here', 'the refused edit stays here, not lost');
  const held = env.state().held[JSON.stringify(['note', 'blocked'])];
  assert.deepEqual([held.reason, held.serverCode], ['write_refused', 'unknown_tag']);
  // Unchanged and refused within the hour: the next run does not repeat the doomed write.
  env.tick();
  const posts = () => env.cloudServer.requests.filter(r => r.method === 'POST').length;
  const before = posts();
  assert.equal((await env.sync()).status, 'synced');
  assert.equal(posts(), before, 'no retry of an unchanged refused write within the hour');
  // Once the server takes it, the first run after the hour sends it and clears the hold.
  env.cloudServer.allowWrites('blocked');
  env.tick(REFUSED_RETRY_MS);
  const third = await env.sync();
  assert.deepEqual(third.push.refused, []);
  assert.equal(env.cloudServer.get('note', 'blocked').blocks[0].text, 'Kept here');
  assert.equal(env.state().held[JSON.stringify(['note', 'blocked'])], undefined);
});

test('runs never overlap: a run asked for during one becomes one follow-up, and exclusive() waits its turn', async t => {
  const env = await setup(t);
  await synced(env);
  let inFlight = 0, most = 0;
  const gate = { open: null };
  const slowFetch = async (...args) => {
    inFlight++; most = Math.max(most, inFlight);
    try { if (gate.open) await gate.open; return await fetch(...args); } finally { inFlight--; }
  };
  let release;
  gate.open = new Promise(resolve => { release = resolve; });
  const runner = createSyncRunner({ store: () => env.store, profileId: () => PROFILE, cloud: () => env.cloudOptions, local: () => env.localOptions, now: env.now, fetchImpl: slowFetch });
  const order = [];
  const first = runner.run().then(r => { order.push('run1'); return r; });
  const second = runner.run(), third = runner.run();
  assert.equal(second, third, 'callers during a run share one follow-up');
  const exclusive = runner.exclusive(async () => { order.push(`exclusive after ${runner.status().state}, ${inFlight} in flight`); });
  release();
  gate.open = null;
  await Promise.all([first, second, exclusive]);
  assert.ok(order.includes('exclusive after synced, 0 in flight'), `the exclusive task ran after the first run, not during it: ${order}`);
  assert.equal(most, 1, 'never more than one request at a time');
  // Not connected to a cloud: nothing runs.
  const off = createSyncRunner({ store: () => env.store, profileId: () => PROFILE, cloud: () => null, local: () => env.localOptions });
  assert.deepEqual(await off.run(), { status: 'off' });
  assert.equal(off.status().state, 'off');
});

test('a runner is busy from the moment a run or a choice is asked for until it has ended', async () => {
  let open; const gate = new Promise(resolve => { open = resolve; });
  const runner = createSyncRunner({ store: () => null, profileId: () => PROFILE, cloud: () => null, local: () => null });
  assert.equal(runner.busy(), false);
  const choice = runner.exclusive(() => gate), run = runner.run(); assert.equal(runner.busy(), true);
  open(); await choice; assert.equal(runner.busy(), true, 'the run that waited its turn'); await run; await new Promise(resolve => setImmediate(resolve)); assert.equal(runner.busy(), false);
  await assert.rejects(runner.exclusive(() => { throw new Error('x'); })); assert.equal(runner.busy(), false);
});
