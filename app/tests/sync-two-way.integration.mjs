// P4 slice 4 (#7), the acceptance end to end: the same notes are edited on the laptop while it is
// offline and on the cloud; the laptop reconnects; every edit lands on both sides or is recorded as a
// conflict with both versions kept. Nothing is silently lost.
//
// Both ends are real Barkpark servers on this machine, started the way Barkdown starts a profile's
// own runtime (main/local-barkpark-source.js: a private Postgres cluster and the dev build of a
// Barkpark checkout, on loopback ports above 18000). One plays the cloud, the other the laptop's
// local runtime. The laptop reaches the cloud through a link this test can cut, which is how
// "offline" is made: connections are dropped unanswered, as with no network. No other server is
// contacted, and both runtimes and their databases are stopped in teardown, also on failure.
//
//   BARKDOWN_SYNC_BARKPARK=<built Barkpark checkout> npm run test:sync-two-way
//
// The checkout needs the changed-since feed (barkpark#36452) and the history since a rev
// (barkpark#36454), built with `cd api && mix deps.get && mix compile`; Elixir, Erlang and
// PostgreSQL on PATH, as for a source runtime. Without the variable the test is skipped.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { SourceDriver } = require('../main/local-barkpark-source');
const { stateName, OVERLAP_MS } = require('../main/sync-pull');
const { cloudTarget } = require('../main/sync-push');
const { createSyncRunner } = require('../main/sync-run');
const { createStore } = require('../main/store');

const SOURCE = process.env.BARKDOWN_SYNC_BARKPARK || '';
const PROFILE = '55555555-5555-4555-8555-555555555555';
const SCOPE = { workspace: 'default', project: 'default', dataset: 'production' };
const BOOT_MS = 5 * 60_000;

// ---- Harness: two runtimes, one link ------------------------------------------------------------

const cleanups = [];
after(async () => { for (const fn of cleanups.reverse()) await fn().catch(error => console.error('teardown:', error.message)); });

// A free loopback port above 18000 (never 8792/8793).
async function freePort() {
  for (let i = 0; i < 50; i++) {
    const port = 18000 + crypto.randomInt(20000);
    const ok = await new Promise(resolve => { const s = net.createServer(); s.once('error', () => resolve(false)); s.listen(port, '127.0.0.1', () => s.close(() => resolve(true))); });
    if (ok) return port;
  }
  throw new Error('no free port above 18000');
}

async function bootRuntime(root, name) {
  const dataDir = path.join(root, name);
  const secrets = { password: crypto.randomBytes(18).toString('hex'), token: `sync-e2e-${name}-` + crypto.randomBytes(12).toString('hex') };
  const port = await freePort();
  let pgPort = await freePort();
  while (pgPort === port) pgPort = await freePort();
  const driver = new SourceDriver({ source: SOURCE, port, pgPort }, dataDir, secrets);
  cleanups.push(async () => { await driver.stop(); await driver.release(); });
  await driver.acquire();
  await driver.start(AbortSignal.timeout(BOOT_MS));
  const deadline = Date.now() + BOOT_MS;
  while (!await driver.healthy(AbortSignal.timeout(15_000))) {
    if (Date.now() > deadline) throw new Error(`${name} runtime did not become healthy; see ${path.join(dataDir, 'server.log')}`);
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  return { name, server: driver.server, token: secrets.token };
}

// The laptop's way to the cloud: an HTTP relay that records each request and can be cut.
async function startLink(target, port) {
  let cut = false;
  const requests = [];
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    if (cut) return req.socket.destroy();
    requests.push({ method: req.method, path: req.url.split('?')[0] });
    const upstream = http.request(target + req.url, { method: req.method, headers: req.headers }, reply => { res.writeHead(reply.statusCode, reply.headers); reply.pipe(res); });
    upstream.on('error', () => req.socket.destroy());
    req.pipe(upstream);
  });
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  await new Promise(resolve => server.listen(port, '127.0.0.1', resolve));
  cleanups.push(() => new Promise(resolve => { for (const s of sockets) s.destroy(); server.close(() => resolve()); }));
  return {
    url: `http://127.0.0.1:${server.address().port}`, requests,
    cut() { cut = true; for (const s of sockets) s.destroy(); },
    restore() { cut = false; },
    writes: () => requests.filter(r => r.method === 'POST').length,
  };
}

// A device writing to one server directly, as the app or another device does.
function device(runtime) {
  const base = `/w/${SCOPE.workspace}/p/${SCOPE.project}`;
  const call = async (method, route, body) => {
    const response = await fetch(runtime.server + route, { method, headers: { authorization: 'Bearer ' + runtime.token, 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const text = await response.text();
    let data = null; try { data = text ? JSON.parse(text) : null; } catch {}
    return { status: response.status, data };
  };
  const ok = async (promise, what) => { const r = await promise; assert.ok(r.status >= 200 && r.status < 300, `${runtime.name}: ${what} answered ${r.status} ${JSON.stringify(r.data?.error ?? r.data).slice(0, 300)}`); return r.data; };
  const api = {
    async get(type, id) {
      const r = await call('GET', `${base}/v1/data/doc/${SCOPE.dataset}/${type}/${id}?perspective=raw`);
      if (r.status === 404) return null;
      assert.equal(r.status, 200, `${runtime.name}: read ${id}`);
      const doc = r.data?.result ?? r.data;
      return doc?._id === id ? doc : null;
    },
    mutate: (mutations, what) => ok(call('POST', `${base}/v2021-06-07/data/mutate/${SCOPE.dataset}?returnDocuments=true`, { mutations }), what),
    create: (type, id, fields) => api.mutate([{ create: { ...fields, _id: id, _type: type } }], `create ${id}`),
    async edit(type, id, change) {
      const doc = await api.get(type, id);
      const { set, unset } = diff(content(doc), change(structuredClone(content(doc))));
      return api.mutate([{ patch: { id, ifRevisionID: doc._rev, ...(Object.keys(set).length ? { set } : {}), ...(unset.length ? { unset } : {}) } }], `edit ${id}`);
    },
    async remove(type, id) { const doc = await api.get(type, id); return api.mutate([{ delete: { id, ifRevisionID: doc._rev } }], `delete ${id}`); },
    // Papers are written the way Barkdown writes them: Bulldocs block ops under the paper's integer rev.
    async paperOps(slug, ops) { const doc = await api.get('paper', slug); return call('POST', `/v1/plugins/bulldocs/papers/${slug}/ops`, { ifRev: doc.rev, ops }); },
  };
  return api;
}
const content = doc => Object.fromEntries(Object.entries(doc || {}).filter(([k]) => !k.startsWith('_')));
function diff(from, to) {
  const set = {}, unset = [];
  for (const [k, v] of Object.entries(to)) if (JSON.stringify(from[k]) !== JSON.stringify(v)) set[k] = v;
  for (const k of Object.keys(from)) if (!(k in to)) unset.push(k);
  return { set, unset };
}
const block = (id, text) => ({ id, _type: 'block', style: 'normal', text });
const texts = doc => doc.blocks.map(b => `${b.id}:${b.text}`);
const key = (type, id) => JSON.stringify([type, id]);

// ---- The journey ----------------------------------------------------------------------------------

test('two devices, the laptop offline: both edits land or the conflict is recorded; nothing silently lost',
  { skip: SOURCE ? false : 'set BARKDOWN_SYNC_BARKPARK to a built Barkpark checkout to run this end to end', timeout: 15 * 60_000 }, async () => {
  assert.ok(path.isAbsolute(SOURCE) && fs.existsSync(path.join(SOURCE, 'api', 'mix.exs')), 'BARKDOWN_SYNC_BARKPARK must be an absolute Barkpark checkout path');
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bd-sync-two-way-'));
  cleanups.unshift(async () => fs.rmSync(root, { recursive: true, force: true }));
  const [cloudRuntime, laptopRuntime] = await Promise.all([bootRuntime(root, 'cloud'), bootRuntime(root, 'laptop')]);
  const link = await startLink(cloudRuntime.server, await freePort());
  const cloud = device(cloudRuntime), laptop = device(laptopRuntime);

  // The laptop's profile: its store, and the runner the app would keep for it, on a clock the test moves.
  const store = createStore(path.join(root, 'profile'));
  let clock = Date.now();
  const timers = [];
  const cloudOptions = { server: link.url, token: cloudRuntime.token, ...SCOPE };
  const runner = createSyncRunner({
    store: () => store, profileId: () => PROFILE, now: () => clock,
    cloud: () => cloudOptions,
    local: () => ({ server: laptopRuntime.server, token: laptopRuntime.token, ...SCOPE, assertOwned: async () => true }),
    setTimer: (fn, ms) => { const timer = { fn, ms }; timers.push(timer); return timer; }, clearTimer: timer => { timer.cleared = true; },
  });
  const stateFile = () => store.filePath(stateName(PROFILE, cloudTarget(cloudOptions).scope));
  const state = () => JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
  const run = async () => { clock += OVERLAP_MS + 1; return runner.run(); };

  // 1. The cloud holds the notes; the laptop syncs them while online.
  const notes = {
    different: [block('b1', 'Pack'), block('b2', 'Drive'), block('b3', 'Arrive')],
    same: [block('s1', 'Monday'), block('s2', 'Tuesday')],
    'gone-here': [block('g1', 'Old list')],
    'gone-there': [block('g1', 'Old plan')],
    'kept-there': [block('k1', 'Draft')],
    'kept-here': [block('k1', 'Draft')],
  };
  for (const [id, blocks] of Object.entries(notes)) await cloud.create('note', id, { title: id, blocks });
  const first = await run();
  assert.equal(first.status, 'synced', JSON.stringify(first.error));
  for (const id of Object.keys(notes)) assert.deepEqual(texts(await laptop.get('note', id)), texts(await cloud.get('note', id)), `${id} reached the laptop`);
  const cloudRevs = Object.fromEntries(await Promise.all(Object.keys(notes).map(async id => [id, (await cloud.get('note', id))._rev])));
  assert.deepEqual(Object.fromEntries(Object.keys(notes).map(id => [id, state().documents[key('note', id)]?.rev])), cloudRevs, 'the ledger holds each cloud rev');

  // 2. The laptop goes offline. A run now ends offline and changes nothing.
  link.cut();
  await laptop.edit('note', 'different', d => ({ ...d, blocks: [d.blocks[0], block('b2', 'Drive north, offline'), d.blocks[2], block('n-laptop', 'Minted offline')] }));
  await laptop.edit('note', 'same', d => ({ ...d, blocks: [d.blocks[0], block('s2', 'Tuesday: the laptop plan')] }));
  await laptop.remove('note', 'gone-here');
  await laptop.edit('note', 'kept-there', d => ({ ...d, blocks: [block('k1', 'Kept on the laptop')] }));
  await laptop.remove('note', 'kept-here');
  await laptop.create('note', 'laptop-new', { title: 'Written offline', blocks: [block('l1', 'From the laptop')] });
  const before = fs.readFileSync(stateFile(), 'utf8'), writesBefore = link.writes();
  runner.start();
  const offline = await run();
  assert.equal(offline.status, 'offline', JSON.stringify(offline));
  assert.equal(runner.status().state, 'offline');
  assert.ok(runner.status().nextAttemptAt, 'the runner will try again');
  assert.equal(fs.readFileSync(stateFile(), 'utf8'), before, 'an offline run leaves the sync state byte-identical');
  assert.equal(link.writes(), writesBefore, 'nothing reached the cloud');
  assert.equal((await laptop.get('note', 'different')).blocks[1].text, 'Drive north, offline', 'the offline edit waits on the laptop');

  // 3. Meanwhile, on the cloud.
  await cloud.edit('note', 'different', d => ({ ...d, title: 'Different blocks', blocks: [d.blocks[0], d.blocks[1], block('b3', 'Arrive at noon, cloud')] }));
  await cloud.edit('note', 'same', d => ({ ...d, blocks: [d.blocks[0], block('s2', 'Tuesday: the cloud plan')] }));
  await cloud.remove('note', 'gone-there');
  await cloud.remove('note', 'kept-there');
  await cloud.edit('note', 'kept-here', d => ({ ...d, blocks: [block('k1', 'Kept in the cloud')] }));
  await cloud.create('note', 'cloud-new', { title: 'Written in the cloud', blocks: [block('c1', 'From the cloud')] });

  // 4. Reconnect: the system's "online" hint runs the sync at once.
  link.restore();
  clock += OVERLAP_MS + 1;
  const back = await runner.online();
  assert.equal(back.status, 'synced', JSON.stringify(back.error));
  assert.equal(back.reconnected, true);
  assert.equal(runner.status().offlineSince, null);

  // Both sides edited different blocks: both edits land on both sides, ids as minted.
  const tally = JSON.stringify({ pull: back.pull, push: back.push, held: state().held, conflicts: state().conflicts }).slice(0, 4000);
  const different = [await cloud.get('note', 'different'), await laptop.get('note', 'different')];
  for (const doc of different) {
    assert.deepEqual(texts(doc), ['b1:Pack', 'b2:Drive north, offline', 'b3:Arrive at noon, cloud', 'n-laptop:Minted offline'], tally);
    assert.equal(doc.title, 'Different blocks');
  }
  assert.ok(back.push.rebased >= 1, 'the laptop edit was rebased on the cloud edit after a 412');

  // Both sides edited the same block: a conflict, with both versions kept and neither side overwritten.
  const conflicts = Object.fromEntries(back.conflicts.map(c => [c.docId, c.reason]));
  assert.equal(conflicts.same, 'overlap');
  assert.equal((await cloud.get('note', 'same')).blocks[1].text, 'Tuesday: the cloud plan');
  assert.equal((await laptop.get('note', 'same')).blocks[1].text, 'Tuesday: the laptop plan');
  const sameRecord = state().conflicts[key('note', 'same')];
  assert.equal(sameRecord.local.content.blocks[1].text, 'Tuesday: the laptop plan');
  assert.equal(sameRecord.cloud.content.blocks[1].text, 'Tuesday: the cloud plan');

  // One side deletes. Untouched on the other side: the delete lands. Edited there: a conflict that keeps the edit.
  assert.equal(await cloud.get('note', 'gone-here'), null, 'the laptop delete reached the cloud');
  assert.equal(await laptop.get('note', 'gone-there'), null, 'the cloud delete reached the laptop');
  assert.equal(conflicts['kept-there'], 'cloud_deleted');
  assert.equal((await laptop.get('note', 'kept-there')).blocks[0].text, 'Kept on the laptop', 'the laptop edit survives the cloud delete');
  assert.equal(state().conflicts[key('note', 'kept-there')].local.content.blocks[0].text, 'Kept on the laptop');
  assert.equal(conflicts['kept-here'], 'cloud_changed_local_deleted');
  assert.equal((await cloud.get('note', 'kept-here')).blocks[0].text, 'Kept in the cloud', 'the cloud edit survives the laptop delete');

  // New notes on each side reach the other.
  assert.deepEqual(texts(await cloud.get('note', 'laptop-new')), ['l1:From the laptop']);
  assert.deepEqual(texts(await laptop.get('note', 'cloud-new')), ['c1:From the cloud']);

  // Nothing silently lost: every edit made on either side is now on both sides or in a recorded conflict.
  const everywhere = async id => [await cloud.get('note', id), await laptop.get('note', id)];
  const seen = JSON.stringify([...await everywhere('different'), ...await everywhere('same'), ...await everywhere('kept-there'), ...await everywhere('kept-here'), state().conflicts]);
  for (const text of ['Drive north, offline', 'Minted offline', 'Arrive at noon, cloud', 'Tuesday: the laptop plan', 'Tuesday: the cloud plan', 'Kept on the laptop', 'Kept in the cloud']) assert.ok(seen.includes(text), `"${text}" is kept`);

  // 5. A further run sends nothing and leaves the laptop's copies as they are.
  const settled = Object.fromEntries(await Promise.all(['different', 'same', 'laptop-new', 'cloud-new', 'kept-there'].map(async id => [id, (await laptop.get('note', id))._rev])));
  const writesSettled = link.writes();
  const quiet = await run();
  assert.equal(quiet.status, 'synced');
  assert.equal(link.writes(), writesSettled, 'no cloud write after everything settled');
  for (const [id, rev] of Object.entries(settled)) assert.equal((await laptop.get('note', id))._rev, rev, `${id} unchanged on the laptop`);
  runner.stop();
});

test('papers: a cloud paper the local runtime will not take by exact id is held and reported, never lost (the gap left for the next slice)',
  { skip: SOURCE ? false : 'set BARKDOWN_SYNC_BARKPARK to a built Barkpark checkout to run this end to end', timeout: 15 * 60_000 }, async () => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bd-sync-papers-'));
  cleanups.unshift(async () => fs.rmSync(root, { recursive: true, force: true }));
  const [cloudRuntime, laptopRuntime] = await Promise.all([bootRuntime(root, 'cloud'), bootRuntime(root, 'laptop')]);
  const cloud = device(cloudRuntime), laptop = device(laptopRuntime);
  const store = createStore(path.join(root, 'profile'));
  let clock = Date.now();
  const cloudOptions = { server: cloudRuntime.server, token: cloudRuntime.token, ...SCOPE };
  const runner = createSyncRunner({ store: () => store, profileId: () => PROFILE, now: () => clock, cloud: () => cloudOptions,
    local: () => ({ server: laptopRuntime.server, token: laptopRuntime.token, ...SCOPE, assertOwned: async () => true }) });
  const state = () => JSON.parse(fs.readFileSync(store.filePath(stateName(PROFILE, cloudTarget(cloudOptions).scope)), 'utf8'));
  const run = async () => { clock += OVERLAP_MS + 1; return runner.run(); };

  // The laptop starts without a paper; the cloud edits its `welcome` paper the way Barkdown edits one
  // (Bulldocs block ops under the paper's integer rev).
  await laptop.remove('paper', 'welcome');
  assert.equal(await laptop.get('paper', 'welcome'), null);
  const cloudEdit = await cloud.paperOps('welcome', [{ op: 'append-block', block: { id: 'cloud-p', type: 'paragraph', content: [{ type: 'text', value: 'Added in the cloud' }] } }]);
  assert.equal(cloudEdit.status, 200, JSON.stringify(cloudEdit.data));
  await cloud.create('note', 'beside', { title: 'A note beside the paper', blocks: [block('n1', 'Plain note')] });
  const cloudBefore = await cloud.get('paper', 'welcome');

  const result = await run();
  assert.equal(result.status, 'synced', 'one paper the local runtime will not take does not stop the sync');
  assert.deepEqual(texts(await laptop.get('note', 'beside')), ['n1:Plain note'], 'the rest of the page still arrived');
  // The exact-id route refuses a paper: it is held with the server's answer, so it shows as waiting.
  const held = state().held[key('paper', 'welcome')];
  assert.ok(held, 'the paper is held');
  assert.deepEqual([held.reason, held.status], ['write_refused', 422]);
  assert.ok(result.refused.some(r => r.docId === 'welcome'), 'and the run reports it');
  assert.equal(await laptop.get('paper', 'welcome'), null, 'nothing half-written on the laptop');
  // The cloud's edit is untouched, and a second run neither loses the hold nor writes to the cloud.
  assert.equal((await cloud.get('paper', 'welcome'))._rev, cloudBefore._rev);
  assert.ok(JSON.stringify(cloudBefore.blocks).includes('Added in the cloud'));
  const again = await run();
  assert.equal(again.status, 'synced');
  assert.equal(state().held[key('paper', 'welcome')]?.reason, 'write_refused');
  assert.equal((await cloud.get('paper', 'welcome'))._rev, cloudBefore._rev);
});
