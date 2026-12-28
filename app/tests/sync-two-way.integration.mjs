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
// CI (the sync-two-way job in .github/workflows/parity.yml) runs it against the Barkpark commit in
// sync-two-way.barkpark-ref beside this file: Barkpark main with both, and with the opaque signed
// changed-since cursor (barkpark#36447), which main/sync-pull.js stores and sends back unread.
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
const { stateName } = require('../main/sync-pull');
// Time between two runs. Sync keeps no re-read window, so any step will do.
const TICK_MS = 60_001;
const { cloudTarget } = require('../main/sync-push');
const { createSyncRunner } = require('../main/sync-run');
const { createSyncConflicts } = require('../main/sync-conflicts');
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
    const request = { method: req.method, path: req.url.split('?')[0], body: '' };
    requests.push(request);
    if (req.method === 'POST') req.on('data', chunk => { request.body += chunk; });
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
    // A newer Barkpark also wants the fingerprint of the blocks this device read (x-bpml-view); an older one sends none.
    async paperOps(slug, ops, fence) {
      if (fence) return call('POST', `/v1/plugins/bulldocs/papers/${slug}/ops`, { ...fence, ops });
      const read = await fetch(`${runtime.server}${base}/v1/data/doc/${SCOPE.dataset}/paper/${slug}?perspective=raw&bpmlView=blocks`, { headers: { authorization: 'Bearer ' + runtime.token } });
      assert.equal(read.status, 200, `${runtime.name}: read ${slug}`);
      const data = await read.json(), doc = data?.result ?? data, bpmlView = read.headers.get('x-bpml-view');
      return call('POST', `/v1/plugins/bulldocs/papers/${slug}/ops`, { ifRev: doc.rev, ...(bpmlView ? { bpmlView } : {}), ops });
    },
    paperCreate: (slug, fields) => call('POST', `/v1/plugins/bulldocs/papers/${slug}/create`, fields),
    // The draft-first route. A new tag is registered with a create and a publish.
    mutateDraftFirst: mutations => ok(call('POST', `${base}/v1/data/mutate/${SCOPE.dataset}`, { mutations }), 'draft-first mutate'),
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
  const run = async () => { clock += TICK_MS; return runner.run(); };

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
  clock += TICK_MS;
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

test('papers, the laptop offline: written through Bulldocs on both sides, both edits land or the conflict is recorded; nothing silently lost',
  { skip: SOURCE ? false : 'set BARKDOWN_SYNC_BARKPARK to a built Barkpark checkout to run this end to end', timeout: 15 * 60_000 }, async () => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bd-sync-papers-'));
  cleanups.unshift(async () => fs.rmSync(root, { recursive: true, force: true }));
  const [cloudRuntime, laptopRuntime] = await Promise.all([bootRuntime(root, 'cloud'), bootRuntime(root, 'laptop')]);
  const link = await startLink(cloudRuntime.server, await freePort());
  const cloud = device(cloudRuntime), laptop = device(laptopRuntime);
  const store = createStore(path.join(root, 'profile'));
  let clock = Date.now();
  const cloudOptions = { server: link.url, token: cloudRuntime.token, ...SCOPE };
  const runner = createSyncRunner({ store: () => store, profileId: () => PROFILE, now: () => clock, cloud: () => cloudOptions,
    local: () => ({ server: laptopRuntime.server, token: laptopRuntime.token, ...SCOPE, assertOwned: async () => true }),
    setTimer: (fn, ms) => ({ fn, ms }), clearTimer: () => {} });
  const stateFile = () => store.filePath(stateName(PROFILE, cloudTarget(cloudOptions).scope));
  const state = () => JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
  const run = async () => { clock += TICK_MS; return runner.run(); };
  const para = (id, value) => ({ id, type: 'paragraph', content: [{ type: 'text', value }] });
  const ptexts = doc => doc.blocks.map(b => `${b.id}:${b.content?.[0]?.value ?? b.text}`);
  // Barkdown edits a paper with block ops under its integer rev.
  const edit = async (device, slug, ops) => { const r = await device.paperOps(slug, ops); assert.equal(r.status, 200, `${slug}: ${JSON.stringify(r.data).slice(0, 300)}`); };

  // 1. The cloud registers a tag and creates the papers through Bulldocs, as the publish wall wants them.
  await cloud.mutateDraftFirst([{ create: { _id: 'planning', _type: 'tag', title: 'planning' } }, { publish: { id: 'planning', type: 'tag' } }]);
  const papers = {
    'road-trip': { title: 'Road trip north', blocks: [para('p1', 'Pack'), para('p2', 'Drive'), para('p3', 'Arrive')] },
    'garden': { title: 'Garden in spring', blocks: [para('s1', 'Monday: dig'), para('s2', 'Tuesday: sow')] },
    'reading': { title: 'Reading for winter', blocks: [para('g1', 'Old reading list')] },
    'kitchen': { title: 'Kitchen repairs', blocks: [para('g1', 'Old kitchen plan')] },
    'budget': { title: 'Household budget', blocks: [para('k1', 'Budget draft')] },
    'holiday': { title: 'Holiday letters', blocks: [para('k1', 'Letter draft')] },
  };
  const spine = (slug, title) => ({ title, description: `Notes about ${title.toLowerCase()} kept by the family.`, tags: [{ tag: 'planning', strength: 80, rationale: `the ${slug} paper is part of household planning` }] });
  for (const [slug, { title, blocks }] of Object.entries(papers)) {
    const r = await cloud.paperCreate(slug, { ...spine(slug, title), blocks });
    assert.equal(r.status, 201, `create ${slug}: ${JSON.stringify(r.data).slice(0, 300)}`);
  }
  const first = await run();
  assert.equal(first.status, 'synced', JSON.stringify(first.error));
  for (const slug of Object.keys(papers)) assert.deepEqual(ptexts(await laptop.get('paper', slug)), ptexts(await cloud.get('paper', slug)), `${slug} reached the laptop through Bulldocs`);
  assert.deepEqual((await laptop.get('paper', 'road-trip')).tags, (await cloud.get('paper', 'road-trip')).tags, 'with its description and tags');
  assert.ok(await laptop.get('tag', 'planning'), 'the tag the papers name is registered on the laptop');
  assert.deepEqual(state().held, {}, 'nothing is held: not the papers, not their tag, not the seeded welcome paper both sides hold');
  assert.deepEqual(first.refused ?? [], []);

  // 2. The laptop goes offline and edits the papers the way Barkdown does.
  link.cut();
  await edit(laptop, 'road-trip', [{ op: 'replace-block', id: 'p2', block: para('p2', 'Drive north, offline') }, { op: 'append-block', block: para('n-laptop', 'Minted offline') }]);
  await edit(laptop, 'garden', [{ op: 'replace-block', id: 's2', block: para('s2', 'Tuesday: the laptop plan') }]);
  await laptop.remove('paper', 'reading');
  await edit(laptop, 'budget', [{ op: 'replace-block', id: 'k1', block: para('k1', 'Kept on the laptop') }]);
  await laptop.remove('paper', 'holiday');
  const created = await laptop.paperCreate('laptop-paper', { ...spine('laptop-paper', 'Written on the train'), blocks: [para('l1', 'From the laptop')] });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const before = fs.readFileSync(stateFile(), 'utf8'), writesBefore = link.writes();
  const offline = await run();
  assert.equal(offline.status, 'offline');
  assert.equal(fs.readFileSync(stateFile(), 'utf8'), before, 'an offline run leaves the sync state byte-identical');
  assert.equal(link.writes(), writesBefore, 'nothing reached the cloud');

  // 3. Meanwhile, on the cloud.
  await edit(cloud, 'road-trip', [{ op: 'replace-block', id: 'p3', block: para('p3', 'Arrive at noon, cloud') }]);
  await edit(cloud, 'garden', [{ op: 'replace-block', id: 's2', block: para('s2', 'Tuesday: the cloud plan') }]);
  await cloud.remove('paper', 'kitchen');
  await cloud.remove('paper', 'budget');
  await edit(cloud, 'holiday', [{ op: 'replace-block', id: 'k1', block: para('k1', 'Kept in the cloud') }]);
  const cloudCreated = await cloud.paperCreate('cloud-paper', { ...spine('cloud-paper', 'Written at the office'), blocks: [para('c1', 'From the cloud')] });
  assert.equal(cloudCreated.status, 201, JSON.stringify(cloudCreated.data));

  // 4. Reconnect.
  link.restore();
  clock += TICK_MS;
  const back = await runner.online();
  assert.equal(back.status, 'synced', JSON.stringify(back.error));
  const tally = JSON.stringify({ pull: back.pull, push: back.push, held: state().held, conflicts: state().conflicts }).slice(0, 4000);

  // Different blocks: both edits land on both sides, ids as minted, through a rebase on the cloud's newer rev.
  for (const doc of [await cloud.get('paper', 'road-trip'), await laptop.get('paper', 'road-trip')]) {
    assert.deepEqual(ptexts(doc), ['p1:Pack', 'p2:Drive north, offline', 'p3:Arrive at noon, cloud', 'n-laptop:Minted offline'], tally);
  }
  assert.ok(back.push.rebased >= 1, 'the laptop edit was rebased on the cloud edit');

  // The same block: a conflict, both versions kept, neither side overwritten.
  const conflicts = Object.fromEntries(back.conflicts.map(c => [c.docId, c.reason]));
  assert.equal(conflicts.garden, 'overlap', tally);
  assert.equal((await cloud.get('paper', 'garden')).blocks[1].content[0].value, 'Tuesday: the cloud plan');
  assert.equal((await laptop.get('paper', 'garden')).blocks[1].content[0].value, 'Tuesday: the laptop plan');
  const gardenRecord = state().conflicts[key('paper', 'garden')];
  assert.equal(gardenRecord.local.content.blocks[1].content[0].value, 'Tuesday: the laptop plan');
  assert.equal(gardenRecord.cloud.content.blocks[1].content[0].value, 'Tuesday: the cloud plan');
  for (const field of ['body', 'body_html', 'body_html_sv', 'preview', 'main_tag', 'rev']) {
    assert.ok(!(field in gardenRecord.local.content) && !(field in gardenRecord.cloud.content), `the conflict record holds authored fields only, not ${field}`);
  }

  // One side deletes. Untouched on the other: the delete lands. Edited there: a conflict that keeps the edit.
  assert.equal(await cloud.get('paper', 'reading'), null, 'the laptop delete reached the cloud');
  assert.equal(await laptop.get('paper', 'kitchen'), null, 'the cloud delete reached the laptop');
  assert.equal(conflicts.budget, 'cloud_deleted', tally);
  assert.equal((await laptop.get('paper', 'budget')).blocks[0].content[0].value, 'Kept on the laptop');
  assert.equal(conflicts.holiday, 'cloud_changed_local_deleted', tally);
  assert.equal((await cloud.get('paper', 'holiday')).blocks[0].content[0].value, 'Kept in the cloud');

  // New papers on each side reach the other, with their spine.
  assert.deepEqual(ptexts(await cloud.get('paper', 'laptop-paper')), ['l1:From the laptop']);
  assert.equal((await cloud.get('paper', 'laptop-paper')).description, 'Notes about written on the train kept by the family.');
  assert.deepEqual(ptexts(await laptop.get('paper', 'cloud-paper')), ['c1:From the cloud']);
  assert.deepEqual(back.refused ?? [], [], tally);

  // Nothing silently lost.
  const everywhere = async slug => [await cloud.get('paper', slug), await laptop.get('paper', slug)];
  const seen = JSON.stringify([...await everywhere('road-trip'), ...await everywhere('garden'), ...await everywhere('budget'), ...await everywhere('holiday'), state().conflicts]);
  for (const text of ['Drive north, offline', 'Minted offline', 'Arrive at noon, cloud', 'Tuesday: the laptop plan', 'Tuesday: the cloud plan', 'Kept on the laptop', 'Kept in the cloud']) assert.ok(seen.includes(text), `"${text}" is kept`);

  // 5. A further run sends nothing and leaves the laptop's papers as they are.
  const settled = Object.fromEntries(await Promise.all(['road-trip', 'garden', 'laptop-paper', 'cloud-paper', 'budget'].map(async slug => [slug, (await laptop.get('paper', slug))._rev])));
  const writesSettled = link.writes();
  const quiet = await run();
  assert.equal(quiet.status, 'synced');
  assert.equal(link.writes(), writesSettled, `no cloud write after everything settled: ${JSON.stringify(link.requests.slice(-6))}`);
  for (const [slug, rev] of Object.entries(settled)) assert.equal((await laptop.get('paper', slug))._rev, rev, `${slug} unchanged on the laptop`);

  // 6. The person settles the three paper conflicts on the card (slice 6), each inside the runner's
  //    exclusive(). A real Barkpark refuses a paper on the exact-id route, so the card writes papers
  //    through Bulldocs: a create for a copy or a restore, one batch of ops for an edit. A delete keeps
  //    the fenced exact-id route.
  const card = createSyncConflicts({ store: () => store, profileId: () => PROFILE, now: () => clock, cloud: () => cloudOptions,
    local: () => ({ server: laptopRuntime.server, token: laptopRuntime.token, ...SCOPE, assertOwned: async () => true }) });
  const choose = async (docId, choice) => {
    const mark = link.requests.length;
    const answer = await runner.exclusive(() => card.resolve(key('paper', docId), choice));
    assert.equal(answer.ok, true, `${docId} ${choice}: ${JSON.stringify(answer)}`);
    return { answer, sent: link.requests.slice(mark).filter(r => r.method === 'POST').map(r => r.path) };
  };
  // A published paper has no "Keep both": its copy would be a near-duplicate, which this real Barkpark's publish
  // wall (E4) refuses. The card offers mine and theirs only, and asking for both writes nothing.
  const gardenView = card.conflict('paper', 'garden');
  assert.deepEqual([gardenView.choices, gardenView.noCopy], [['mine', 'theirs'], 'paper']);
  const mark = link.requests.length, stateBefore = fs.readFileSync(stateFile(), 'utf8');
  const refused = await runner.exclusive(() => card.resolve(key('paper', 'garden'), 'both'));
  assert.equal(refused.ok, false);
  assert.equal(link.requests.length, mark, 'nothing reached the cloud');
  assert.equal(fs.readFileSync(stateFile(), 'utf8'), stateBefore, 'the sync state is byte-identical');
  const mine = await choose('garden', 'mine');
  assert.deepEqual(mine.sent, ['/v1/plugins/bulldocs/papers/garden/ops'], 'keep mine: one batch of ops');
  assert.equal((await cloud.get('paper', 'garden')).blocks[1].content[0].value, 'Tuesday: the laptop plan');
  const restore = await choose('budget', 'mine');
  assert.deepEqual(restore.sent, ['/v1/plugins/bulldocs/papers/budget/create'], 'keep mine after a cloud delete: a Bulldocs create');
  assert.equal((await cloud.get('paper', 'budget')).blocks[0].content[0].value, 'Kept on the laptop');
  const gone = await choose('holiday', 'mine');
  assert.deepEqual(gone.sent, [`/w/${SCOPE.workspace}/p/${SCOPE.project}/v2021-06-07/data/mutate/${SCOPE.dataset}`], 'keep it deleted: the fenced exact-id delete');
  assert.equal(await cloud.get('paper', 'holiday'), null);
  assert.deepEqual(state().conflicts, {}, 'no conflict left');
  const writesChosen = link.writes();
  const calm = await run();
  assert.equal(calm.status, 'synced', JSON.stringify(calm.error));
  assert.equal(link.writes(), writesChosen, `the next run sends nothing: ${JSON.stringify(link.requests.slice(-6))}`);
  assert.deepEqual(calm.refused ?? [], []);

  // Each device makes a private note. Sync must insert the exact draft id
  // on the other device without running either note through publication.
  const drafts = [[laptop, 'train-draft', 'From the train'], [cloud, 'office-draft', 'From the office']];
  for (const [source, slug, text] of drafts) {
    await source.create('paper', 'drafts.' + slug, { title: text, blocks: [para('p1', text)] });
  }
  const syncedDrafts = await run();
  assert.equal(syncedDrafts.status, 'synced', JSON.stringify(syncedDrafts.error));
  assert.deepEqual(syncedDrafts.conflicts, []);
  assert.deepEqual(syncedDrafts.refused ?? [], []);
  for (const [, slug, text] of drafts) {
    for (const side of [laptop, cloud]) {
      const draft = await side.get('paper', 'drafts.' + slug);
      assert.ok(draft, 'missing draft ' + slug);
      assert.deepEqual(ptexts(draft), ['p1:' + text]);
      assert.equal(await side.get('paper', slug), null, 'no published twin');
    }
  }

  // Edit the draft that arrived from the cloud. Each side must supply
  // the proof for its own view, including the first edit at revision zero.
  const draftId = 'drafts.office-draft';
  const draftFence = async runtime => {
    const base = '/w/' + SCOPE.workspace + '/p/' + SCOPE.project;
    const native = await fetch(runtime.server + base + '/v1/data/doc/' + SCOPE.dataset + '/paper/' + draftId + '?perspective=raw&bpmlView=blocks',
      { headers: { authorization: 'Bearer ' + runtime.token } });
    assert.equal(native.status, 200);
    const row = await native.json(), proof = native.headers.get('x-bpml-view');
    if (proof) {
      assert.equal(row.result._id, draftId);
      assert.match(proof, /^[a-f0-9]{64}$/);
      assert.equal(native.headers.get('x-paper-rev'), String(row.result.rev ?? 0));
      return { ifRev: row.result.rev ?? 0, bpmlView: proof };
    }
    // Older runtimes supply only the exact BPML bytes and their fingerprint.
    const route = `/w/${SCOPE.workspace}/p/${SCOPE.project}/papers/${draftId}/source?format=bpml&perspective=raw&dataset=${SCOPE.dataset}`;
    const response = await fetch(runtime.server + route, { headers: { authorization: 'Bearer ' + runtime.token } });
    assert.equal(response.status, 200);
    const rev = response.headers.get('x-paper-rev'), bpmlView = response.headers.get('x-bpml-view');
    assert.match(rev, /^\d+$/);
    assert.equal(bpmlView, crypto.createHash('sha256').update(new Uint8Array(await response.arrayBuffer())).digest('hex'));
    return { ifRev: Number(rev), bpmlView };
  };
  const ops = [{ op: 'replace-block', id: 'p1', block: para('p1', 'Edited on the laptop') }];
  const saved = await laptop.paperOps(draftId, ops, await draftFence(laptopRuntime));
  assert.equal(saved.status, 200);
  const expected = await draftFence(cloudRuntime);
  assert.equal(expected.ifRev, 0);
  const editMark = link.requests.length;
  const edited = await run();
  assert.equal(edited.status, 'synced', JSON.stringify(edited.error));
  assert.deepEqual(edited.conflicts, []);
  assert.deepEqual(edited.refused ?? [], []);
  assert.equal(card.conflict('paper', draftId), null);
  assert.equal(state().held[key('paper', draftId)], undefined);
  const batches = link.requests.slice(editMark).filter(r => r.method === 'POST' && r.path === `/v1/plugins/bulldocs/papers/${draftId}/ops`);
  assert.equal(batches.length, 1);
  const { ifRev, bpmlView } = JSON.parse(batches[0].body);
  assert.deepEqual({ ifRev, bpmlView }, expected);
  assert.deepEqual(ptexts(await cloud.get('paper', draftId)), ['p1:Edited on the laptop']);
  assert.equal(await cloud.get('paper', 'office-draft'), null);
});

// Paper fields (#7): a description, a tag and a style changed on each side while the laptop is offline.
// Field-only edits use a single patch. Mixed edits fence a block batch on the
// target view and a separate field patch on the verified post-batch row.
test('paper fields, the laptop offline: field and block edits land on both sides or become a conflict',
  { skip: SOURCE ? false : 'set BARKDOWN_SYNC_BARKPARK to a built Barkpark checkout to run this end to end', timeout: 15 * 60_000 }, async () => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bd-sync-fields-'));
  cleanups.unshift(async () => fs.rmSync(root, { recursive: true, force: true }));
  const [cloudRuntime, laptopRuntime] = await Promise.all([bootRuntime(root, 'cloud'), bootRuntime(root, 'laptop')]);
  const link = await startLink(cloudRuntime.server, await freePort());
  const cloud = device(cloudRuntime), laptop = device(laptopRuntime);
  const store = createStore(path.join(root, 'profile'));
  let clock = Date.now();
  const cloudOptions = { server: link.url, token: cloudRuntime.token, ...SCOPE };
  const localOptions = () => ({ server: laptopRuntime.server, token: laptopRuntime.token, ...SCOPE, assertOwned: async () => true });
  const runner = createSyncRunner({ store: () => store, profileId: () => PROFILE, now: () => clock, cloud: () => cloudOptions, local: localOptions,
    setTimer: (fn, ms) => ({ fn, ms }), clearTimer: () => {} });
  const stateFile = () => store.filePath(stateName(PROFILE, cloudTarget(cloudOptions).scope));
  const state = () => JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
  const run = async () => { clock += TICK_MS; return runner.run(); };
  const para = (id, value) => ({ id, type: 'paragraph', content: [{ type: 'text', value }] });
  const ptexts = doc => doc.blocks.map(b => `${b.id}:${b.content?.[0]?.value ?? b.text}`);
  const ops = async (device, slug, list) => { const r = await device.paperOps(slug, list); assert.equal(r.status, 200, `${slug}: ${JSON.stringify(r.data).slice(0, 300)}`); };
  // A field edit as the editor or another device makes one: an exact-id patch of what changed, fenced on _rev.
  const fields = (device, slug, change) => device.edit('paper', slug, change);
  const register = (device, id, title) => device.mutateDraftFirst([{ create: { _id: id, _type: 'tag', title } }, { publish: { id, type: 'tag' } }]);
  const weighted = (tag, strength, why) => ({ tag, strength, rationale: why });
  // The cloud writes this run sent, per paper: exact-id mutations naming it, and Bulldocs requests for it.
  const writesPerPaper = from => {
    const counts = {};
    for (const r of link.requests.slice(from).filter(r => r.method === 'POST')) {
      const bulldocs = r.path.match(/^\/v1\/plugins\/bulldocs\/papers\/([^/]+)\//);
      const named = bulldocs ? [bulldocs[1]] : r.path.includes('/v2021-06-07/') ? JSON.parse(r.body).mutations.map(m => (m.patch ?? m.delete ?? m.create ?? m.createOrReplace)?.id ?? (m.create ?? m.createOrReplace)?._id) : [];
      for (const id of named) counts[id] = (counts[id] || 0) + 1;
    }
    return counts;
  };

  // 1. The cloud registers a tag and creates the papers; the laptop syncs them.
  await register(cloud, 'planning', 'planning');
  const papers = {
    'road-trip': 'Road trip north', 'garden': 'Garden in spring', 'budget': 'Household budget', 'reading': 'Reading for winter', 'kitchen': 'Kitchen repairs',
  };
  for (const [slug, title] of Object.entries(papers)) {
    const r = await cloud.paperCreate(slug, { title, description: `Notes about ${title.toLowerCase()} kept by the family.`, tags: [weighted('planning', 80, `the ${slug} paper is part of household planning`)],
      blocks: [para('p1', `${title}: one`), para('p2', `${title}: two`)] });
    assert.equal(r.status, 201, `create ${slug}: ${JSON.stringify(r.data).slice(0, 300)}`);
  }
  const first = await run();
  assert.equal(first.status, 'synced', JSON.stringify(first.error));
  for (const slug of Object.keys(papers)) assert.equal((await laptop.get('paper', slug)).description, (await cloud.get('paper', slug)).description, `${slug} reached the laptop`);
  assert.deepEqual(state().held, {});

  // 2. Offline, on the laptop: a tag made by hand, and field edits.
  link.cut();
  await register(laptop, 'travel', 'Travel and trips');
  await fields(laptop, 'road-trip', d => ({ ...d, description: 'The laptop plan for the drive north, with stops.', style: 'memo',
    tags: [weighted('travel', 90, 'the paper plans a long road trip north'), ...d.tags] }));
  await fields(laptop, 'budget', d => ({ ...d, description: 'The laptop version of the household budget notes.' }));
  await fields(laptop, 'reading', d => ({ ...d, style: 'memo' }));
  await ops(laptop, 'kitchen', [{ op: 'replace-block', id: 'p1', block: para('p1', 'Kitchen: one, from the laptop') }]);
  await fields(laptop, 'kitchen', d => ({ ...d, description: 'Kitchen repairs, with the laptop list of parts.' }));
  const offline = await run();
  assert.equal(offline.status, 'offline');

  // 3. Meanwhile, on the cloud: its own tag and field edits.
  await register(cloud, 'gardening', 'Gardening');
  await fields(cloud, 'garden', d => ({ ...d, description: 'The cloud plan for the garden this spring.', style: 'memo',
    tags: [weighted('gardening', 90, 'the paper is about the garden beds'), ...d.tags] }));
  await fields(cloud, 'budget', d => ({ ...d, description: 'The cloud version of the household budget notes.' }));
  await fields(cloud, 'reading', d => ({ ...d, description: 'Books for the winter evenings, from the cloud.' }));
  await ops(cloud, 'kitchen', [{ op: 'replace-block', id: 'p2', block: para('p2', 'Kitchen: two, from the cloud') }]);

  // 4. Reconnect.
  link.restore();
  clock += TICK_MS;
  const mark = link.requests.length;
  const back = await runner.online();
  assert.equal(back.status, 'synced', JSON.stringify(back.error));
  const tally = JSON.stringify({ pull: back.pull, push: back.push, held: state().held, conflicts: state().conflicts }).slice(0, 4000);
  const both = async slug => [await cloud.get('paper', slug), await laptop.get('paper', slug)];
  const spineOf = doc => ({ description: doc.description, style: doc.style ?? null, tags: doc.tags.map(t => t.tag) });

  // Each side's field edit reaches the other, its hand-made tag registered there first, as it was made.
  for (const doc of await both('road-trip')) assert.deepEqual(spineOf(doc), { description: 'The laptop plan for the drive north, with stops.', style: 'memo', tags: ['travel', 'planning'] }, tally);
  for (const doc of await both('garden')) assert.deepEqual(spineOf(doc), { description: 'The cloud plan for the garden this spring.', style: 'memo', tags: ['gardening', 'planning'] }, tally);
  assert.equal((await cloud.get('tag', 'travel'))?.title, 'Travel and trips', 'the laptop tag is registered in the cloud');
  assert.equal((await laptop.get('tag', 'gardening'))?.title, 'Gardening', 'the cloud tag is registered on the laptop');
  // Different fields on each side: both land on both sides.
  for (const doc of await both('reading')) assert.deepEqual([doc.description, doc.style], ['Books for the winter evenings, from the cloud.', 'memo'], tally);
  // Blocks and a description here, another block there: both changes survive.
  for (const doc of await both('kitchen')) {
    assert.deepEqual(ptexts(doc), ['p1:Kitchen: one, from the laptop', 'p2:Kitchen: two, from the cloud'], tally);
    assert.equal(doc.description, 'Kitchen repairs, with the laptop list of parts.');
  }
  // The same field on both sides: a conflict, both kept, neither side overwritten.
  const conflicts = Object.fromEntries(back.conflicts.map(c => [c.docId, c]));
  assert.deepEqual(Object.keys(conflicts), ['budget'], tally);
  assert.deepEqual(conflicts.budget.overlaps, [{ field: 'description' }]);
  assert.equal((await cloud.get('paper', 'budget')).description, 'The cloud version of the household budget notes.');
  assert.equal((await laptop.get('paper', 'budget')).description, 'The laptop version of the household budget notes.');
  const record = state().conflicts[key('paper', 'budget')];
  assert.deepEqual([record.local.content.description, record.cloud.content.description], ['The laptop version of the household budget notes.', 'The cloud version of the household budget notes.']);
  assert.deepEqual(back.refused ?? [], [], tally);
  const posts = link.requests.slice(mark).filter(r => r.method === 'POST');
  const kitchen = posts.filter(r => r.path.endsWith('/kitchen/ops')).map(r => JSON.parse(r.body));
  assert.equal(kitchen.length, 1);
  assert.ok(Number.isSafeInteger(kitchen[0].ifRev));
  assert.match(kitchen[0].bpmlView, /^[0-9a-f]{64}$/);
  const patches = posts.filter(r => r.path.includes('/v2021-06-07/')).flatMap(r => JSON.parse(r.body).mutations)
    .filter(m => m.patch?.id === 'kitchen');
  assert.equal(patches.length, 1);
  assert.deepEqual(patches[0].patch.set, { description: 'Kitchen repairs, with the laptop list of parts.' });
  assert.ok(patches[0].patch.ifRevisionID);
  assert.deepEqual(writesPerPaper(mark), { 'road-trip': 1, 'reading': 1, 'kitchen': 2 }, JSON.stringify(link.requests.slice(mark).filter(r => r.method === 'POST').map(r => r.path)));

  // 5. A further run sends nothing.
  const writesSettled = link.writes();
  const quiet = await run();
  assert.equal(quiet.status, 'synced');
  assert.equal(link.writes(), writesSettled, `no cloud write after everything settled: ${JSON.stringify(link.requests.slice(-6))}`);

  // 6. The person keeps the laptop description on the card: one fenced patch.
  const card = createSyncConflicts({ store: () => store, profileId: () => PROFILE, now: () => clock, cloud: () => cloudOptions, local: localOptions });
  const before = link.requests.length;
  const answer = await runner.exclusive(() => card.resolve(key('paper', 'budget'), 'mine'));
  assert.equal(answer.ok, true, JSON.stringify(answer));
  assert.deepEqual(writesPerPaper(before), { budget: 1 });
  for (const doc of await both('budget')) assert.equal(doc.description, 'The laptop version of the household budget notes.');
  const writesChosen = link.writes();
  const calm = await run();
  assert.equal(calm.status, 'synced', JSON.stringify(calm.error));
  assert.equal(link.writes(), writesChosen, `the next run sends nothing: ${JSON.stringify(link.requests.slice(-6))}`);
  assert.deepEqual(state().conflicts, {});
});

// Slice 6: the app's own sync service (main/sync-service.js) on the same two real runtimes. Connecting
// checks the cloud with one feed read and saves nothing on a refusal; once connected, the runner syncs,
// an offline run changes nothing, and the online/resume hint brings the edit made offline up at once.
test('two real Barkpark runtimes: the sync service connects, refuses a bad token or project, syncs, and catches up on the online hint',
  { skip: SOURCE ? false : 'set BARKDOWN_SYNC_BARKPARK to a built Barkpark checkout to run this end to end', timeout: 15 * 60_000 }, async () => {
  const { createSyncService, FILE } = require('../main/sync-service');
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bd-sync-service-'));
  cleanups.unshift(async () => fs.rmSync(root, { recursive: true, force: true }));
  const [cloudRuntime, laptopRuntime] = await Promise.all([bootRuntime(root, 'cloud'), bootRuntime(root, 'laptop')]);
  const link = await startLink(cloudRuntime.server, await freePort());
  const cloud = device(cloudRuntime), laptop = device(laptopRuntime);
  const store = createStore(path.join(root, 'profile'));
  let clock = Date.now();
  const encrypt = value => 'enc:' + Buffer.from(value).toString('base64');
  const decrypt = value => (value?.startsWith('enc:') ? Buffer.from(value.slice(4), 'base64').toString('utf8') : '');
  const service = createSyncService({
    store: () => store, profileId: () => PROFILE, now: () => clock, encrypt, decrypt,
    local: () => ({ server: laptopRuntime.server, token: laptopRuntime.token, ...SCOPE, assertOwned: async () => true }),
    runnerOptions: { setTimer: (fn, ms) => ({ fn, ms }), clearTimer: () => {} },
  });
  cleanups.unshift(async () => service.stop());
  const input = { server: link.url, ...SCOPE, token: cloudRuntime.token };

  const wrongToken = await service.connect({ ...input, token: 'not-the-token' });
  assert.deepEqual([wrongToken.ok, wrongToken.code, wrongToken.field], [false, 'refused', 'token'], JSON.stringify(wrongToken));
  const wrongProject = await service.connect({ ...input, project: 'no-such-project' });
  assert.equal(wrongProject.ok, false, JSON.stringify(wrongProject));
  // A real Barkpark answers 404 for an unknown scope, or 403 not_a_member for one the token has no seat in.
  assert.ok((wrongProject.code === 'not_found' && wrongProject.field === 'project') || (wrongProject.code === 'refused' && wrongProject.field === 'workspace'), JSON.stringify(wrongProject));
  assert.doesNotMatch(wrongProject.message, /did not accept this token/);
  assert.equal(store.readJson(FILE, null), null, 'a refused connect saves nothing');
  assert.equal(link.writes(), 0, 'and writes nothing to the cloud');

  await cloud.create('note', 'shopping', { title: 'Shopping', blocks: [block('s1', 'Milk')] });
  const connected = await service.connect(input);
  assert.equal(connected.ok, true, JSON.stringify(connected));
  clock += TICK_MS;
  const first = await service.runNow();
  assert.equal(first.runner.state, 'synced', JSON.stringify(first.runner.error));
  assert.deepEqual(texts(await laptop.get('note', 'shopping')), ['s1:Milk']);
  assert.ok(!JSON.stringify(first).includes(cloudRuntime.token), 'the status never carries the token');

  link.cut();
  await laptop.edit('note', 'shopping', d => ({ ...d, blocks: [block('s1', 'Milk, oat'), block('s2', 'Bread, offline')] }));
  clock += TICK_MS;
  const writes = link.writes();
  const offline = await service.runNow();
  assert.equal(offline.runner.state, 'offline');
  assert.equal(link.writes(), writes, 'nothing reached the cloud');

  link.restore();
  clock += TICK_MS;
  const back = await service.online();
  assert.deepEqual([back.status, back.reconnected], ['synced', true], JSON.stringify(back.error));
  assert.deepEqual(texts(await cloud.get('note', 'shopping')), ['s1:Milk, oat', 's2:Bread, offline']);
  assert.equal(service.status().runner.state, 'synced');

  const disconnected = await service.disconnect();
  assert.deepEqual([disconnected.ok, disconnected.status.connected], [true, false]);
  const after = link.requests.length;
  await service.runNow();
  assert.equal(link.requests.length, after, 'nothing reaches the cloud after disconnecting');
});
