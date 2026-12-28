// P4 slice 6 (#7): connecting a profile to a cloud library, the runner it keeps,
// the online/resume hint, and the conflict card's choices taking turns with runs.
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
const { stateName } = require('../main/sync-pull');
// Time between two runs. Sync keeps no re-read window, so any step will do.
const TICK_MS = 60_001;
const { cloudTarget } = require('../main/sync-push');
const { createSyncService, checkInput, FILE } = require('../main/sync-service');
const { createStore } = require('../main/store');
const { createCredentialDurability } = require('../main/credential-durability');

const PROFILE = '77777777-7777-4777-8777-777777777777';
const block = (id, text) => ({ id, _type: 'block', style: 'normal', text });
const SECRET = 'cloud-token';
// A stand-in for safeStorage: reversible, and never the token in plain text.
const encrypt = value => 'enc:' + Buffer.from(value).toString('base64').split('').reverse().join('');
// Like main.js's decrypt: '' when the value can't be unlocked here.
const decrypt = value => { if (!value?.startsWith('enc:')) return ''; const out = Buffer.from(value.slice(4).split('').reverse().join(''), 'base64').toString('utf8'); return encrypt(out) === value ? out : ''; };

async function setup(t, { fetchImpl, prepareSecrets, encryptToken = encrypt } = {}) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bd-sync-service-'));
  const cloudServer = await startFakeBarkpark({ workspace: 'acme', project: 'notes', token: SECRET, derive: true });
  const localServer = await startFakeBarkpark({ workspace: 'default', project: 'default', token: 'local-token', projectId: 'local', derive: true });
  const store = createStore(path.join(root, 'profile'));
  let clock = 1_000_000, ready = true;
  const statuses = [];
  const localOptions = { server: localServer.url, token: localServer.token, workspace: 'default', project: 'default', dataset: 'production', assertOwned: async () => true };
  const service = createSyncService({
    store: () => store, profileId: () => PROFILE, local: () => (ready ? localOptions : null),
    encrypt: encryptToken, decrypt, prepareSecrets, fetchImpl: fetchImpl || globalThis.fetch, now: () => clock,
    onStatus: status => statuses.push(status),
    // No real timers: runs happen when asked, so the journey is deterministic.
    runnerOptions: { setTimer: () => ({}), clearTimer: () => {} },
  });
  t.after(async () => { service.stop(); await cloudServer.close(); await localServer.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const input = { server: cloudServer.url, workspace: 'acme', project: 'notes', dataset: 'production', token: SECRET };
  return {
    store, service, cloudServer, localServer, input, statuses, localOptions,
    lock(tokenEncrypted = '') {
      const { token, ...scope } = input;
      store.writeJson(FILE, { version: 1, ...scope, tokenEncrypted });
    },
    tick(ms = TICK_MS) { clock += ms; },
    setReady(value) { ready = value; },
    saved: () => store.readJson(FILE, null),
    stateFile: () => store.filePath(stateName(PROFILE, cloudTarget({ ...input }).scope)),
  };
}
const noToken = (value, label) => assert.ok(!JSON.stringify(value).includes(SECRET), `${label} never holds the token`);

test('input is checked field by field before anything is contacted', () => {
  assert.equal(checkInput({}).problem.field, 'server');
  assert.equal(checkInput({ server: 'ftp://x', token: 't' }).problem.field, 'server');
  assert.equal(checkInput({ server: 'https://x.example/some/path', token: 't' }).problem.field, 'server');
  assert.equal(checkInput({ server: 'https://user:pw@x.example', token: 't' }).problem.field, 'server');
  assert.equal(checkInput({ server: 'https://x.example', workspace: 'a b', token: 't' }).problem.field, 'workspace');
  assert.equal(checkInput({ server: 'https://x.example', dataset: '../x', token: 't' }).problem.field, 'dataset');
  assert.equal(checkInput({ server: 'https://x.example' }).problem.field, 'token');
  assert.deepEqual(checkInput({ server: ' https://x.example/ ', token: ' t ' }).value, { server: 'https://x.example', workspace: 'default', project: 'default', dataset: 'production', token: 't' });
});

test('not connected: nothing runs, and Settings is told the connect form can show', async t => {
  const env = await setup(t);
  assert.deepEqual(env.service.status(), { configured: false, connected: false, available: true });
  assert.equal(await env.service.online(), null);
  assert.equal(env.service.resume(), null);
  assert.equal(env.cloudServer.requests.length + env.localServer.requests.length, 0);
  env.setReady(false);
  assert.equal(env.service.status().available, false, 'no connect form without the profile’s own runtime');
});

test('connecting refuses a bad answer in plain words, names the field, and saves nothing', async t => {
  const env = await setup(t);
  const cases = [
    [{ ...env.input, token: 'wrong' }, 'refused', 'token', /did not accept this token/],
    [{ ...env.input, project: 'elsewhere' }, 'not_found', 'project', /no workspace, project and dataset by those names/],
    [{ ...env.input, server: env.localServer.url }, 'invalid', 'server', /library on this computer/],
  ];
  for (const [input, code, field, words] of cases) {
    const answer = await env.service.connect(input);
    assert.deepEqual([answer.ok, answer.code, answer.field], [false, code, field]);
    assert.match(answer.message, words);
    noToken(answer, 'the answer');
  }
  env.cloudServer.refuseNext(403, 'not_a_member');
  const seatless = await env.service.connect(env.input);
  assert.deepEqual([seatless.code, seatless.field], ['refused', 'workspace'], 'a 403 is a seat, not the token');
  assert.match(seatless.message, /no access to that workspace and project/);
  env.cloudServer.setUnreachable(true);
  const offline = await env.service.connect(env.input);
  assert.deepEqual([offline.code, offline.field], ['offline', 'server']);
  assert.match(offline.message, /could not be reached.*Nothing was saved/);
  assert.equal(env.saved(), null);
  assert.equal(env.service.status().connected, false);
  assert.equal(env.localServer.requests.filter(r => r.method === 'POST').length, 0, 'nothing written locally');
});

test('connecting saves the cloud with its token encrypted, starts the runner and syncs; the status never holds the token', async t => {
  const env = await setup(t);
  env.cloudServer.put('note', 'alpha', { title: 'Alpha', blocks: [block('a1', 'From the cloud')] });
  const answer = await env.service.connect({ ...env.input, server: env.input.server + '/' });
  assert.equal(answer.ok, true);
  const saved = env.saved();
  assert.deepEqual({ ...saved, tokenEncrypted: typeof saved.tokenEncrypted }, { version: 1, server: env.input.server, workspace: 'acme', project: 'notes', dataset: 'production', tokenEncrypted: 'string', connectedAt: saved.connectedAt });
  assert.equal(decrypt(saved.tokenEncrypted), SECRET);
  noToken(fs.readFileSync(env.store.filePath(FILE), 'utf8'), 'the saved file');
  await env.service.runNow();
  const status = env.service.status();
  assert.deepEqual([status.connected, status.configured, status.unlocked, status.runner.state], [true, true, true, 'synced']);
  assert.deepEqual(status.cloud, { server: env.input.server, workspace: 'acme', project: 'notes', dataset: 'production' });
  assert.equal(env.localServer.get('note', 'alpha').blocks[0].text, 'From the cloud');
  noToken(status, 'the status');
  noToken(env.statuses, 'every pushed status');
});

test('a locked profile rejects the old plaintext fallback when the Keychain is unavailable', async t => {
  const safeStorage = { isEncryptionAvailable: () => false };
  const encryptToken = value => safeStorage.isEncryptionAvailable() ? encrypt(value) : 'plain:' + Buffer.from(value).toString('base64');
  const env = await setup(t, { encryptToken });
  env.lock();
  env.localServer.put('note', 'local-edit', { title: 'Local edit', blocks: [block('a1', 'Keep this local')] });
  const answer = await env.service.connect(env.input);
  await env.service.runNow();

  assert.equal(env.saved().tokenEncrypted === '', true, 'the unencrypted token was not written');
  assert.deepEqual([answer.ok, answer.code, answer.field], [false, 'storage_unavailable', null]);
  assert.match(answer.message, /secure storage.*Keychain.*try again/i);
  assert.equal(env.service.status().unlocked, false);
  assert.equal(env.cloudServer.requests.length, 1, 'only the connection probe reached the cloud');
  noToken(answer, 'the answer');
});

test('an unavailable macOS Keychain leaves a fresh profile disconnected without a token file', async t => {
  const encryptString = t.mock.fn();
  const safeStorage = { isEncryptionAvailable: () => false, encryptString };
  const credentials = createCredentialDurability({ safeStorage, platform: 'darwin' });
  const env = await setup(t, { encryptToken: credentials.encryptSyncToken, prepareSecrets: credentials.prepare });
  const answer = await env.service.connect(env.input);

  assert.deepEqual([answer.ok, answer.code], [false, 'storage_unavailable']);
  assert.equal(encryptString.mock.callCount(), 0);
  assert.equal(fs.existsSync(env.store.filePath(FILE)), false);
  assert.equal(env.service.status().connected, false);
  assert.equal(env.service.resume(), null);
  assert.equal(env.cloudServer.requests.length, 1);
});

test('a legacy plaintext token is removed and the cloud stays locked', async t => {
  const env = await setup(t);
  env.lock('plain:' + Buffer.from(SECRET).toString('base64'));
  await env.service.runNow();
  assert.equal(env.saved().tokenEncrypted === '', true, 'the old token is removed from the saved configuration');
  assert.deepEqual([env.service.status().connected, env.service.status().unlocked], [true, false]);
  assert.equal(env.cloudServer.requests.length, 0);
});

test('the runner waits while the profile’s runtime is not ready, and runs once it is', async t => {
  const env = await setup(t);
  await env.service.connect(env.input);
  env.setReady(false);
  await env.service.runNow();
  assert.equal(env.service.status().runner.state, 'off');
  env.setReady(true);
  await env.service.resume();
  assert.equal(env.service.status().runner.state, 'synced');
});

test('Sync now tries a note that waits for a tag at once; a run on its own does not', async t => {
  const env = await setup(t);
  env.tick(1_000_000_000);
  await env.service.connect(env.input);
  await env.service.runNow();
  env.cloudServer.put('tag', 'drafts.travel', { title: 'Unpublished' });
  env.localServer.put('paper', 'trip', { title: 'Road trip', description: 'A plan for the family trip north.', tags: [{ tag: 'travel', strength: 80, rationale: 'the trip is about travel' }], blocks: [{ id: 'p1', type: 'paragraph', content: [{ type: 'text', value: 'Pack' }] }] });
  await env.service.runNow();
  assert.deepEqual(env.service.status().unpublished.map(d => [d.docId, d.tags, d.draft]), [['trip', ['travel'], 'cloud']]);
  const tries = () => env.cloudServer.requests.filter(r => r.method === 'POST' && r.path.endsWith('/v1/data/mutate/production')).length;
  const before = tries();
  env.tick();
  await env.service.resume();
  assert.equal(tries(), before);
  env.tick();
  await env.service.runNow();
  assert.equal(tries(), before + 1);
});

test('offline, then the online/resume hint: the edit made offline goes up at once and the run is marked reconnected', async t => {
  const env = await setup(t);
  env.cloudServer.put('note', 'alpha', { title: 'Alpha', blocks: [block('a1', 'One')] });
  await env.service.connect(env.input);
  await env.service.runNow();
  env.tick();
  env.cloudServer.setUnreachable(true);
  const { _id, _type, _rev, _updatedAt, body, preview, ...fields } = env.localServer.get('note', 'alpha');
  env.localServer.put('note', 'alpha', { ...fields, blocks: [block('a1', 'One, written offline')] });
  const before = fs.readFileSync(env.stateFile(), 'utf8');
  await env.service.runNow();
  const offline = env.service.status();
  assert.equal(offline.runner.state, 'offline');
  assert.ok(offline.runner.offlineSince);
  assert.equal(fs.readFileSync(env.stateFile(), 'utf8'), before, 'an offline run leaves the state byte-identical');
  env.cloudServer.setUnreachable(false);
  env.tick();
  const result = await env.service.online();
  assert.deepEqual([result.status, result.reconnected], ['synced', true]);
  assert.equal(env.cloudServer.get('note', 'alpha').blocks[0].text, 'One, written offline');
  assert.equal(env.service.status().runner.offlineSince, null);
  assert.equal(await env.service.online(), null, 'when not offline the hint does nothing');
});

test('a conflict choice waits for the run in progress, then settles; the next run is quiet', async t => {
  let hold = null;
  const order = [];
  const gatedFetch = async (url, init) => {
    const where = new URL(url);
    order.push(`${init?.method || 'GET'} ${where.port} ${where.pathname}`);
    if (hold && where.pathname.includes('/changes/')) { const gate = hold; hold = null; await gate.promise; }
    return globalThis.fetch(url, init);
  };
  const env = await setup(t, { fetchImpl: gatedFetch });
  env.cloudServer.put('note', 'alpha', { title: 'Alpha', blocks: [block('a1', 'One'), block('a2', 'Two')] });
  await env.service.connect(env.input);
  await env.service.runNow();
  env.tick();
  const edit = (server, text) => { const { _id, _type, _rev, _updatedAt, body, preview, ...fields } = server.get('note', 'alpha'); server.put('note', 'alpha', { ...fields, blocks: [fields.blocks[0], block('a2', text)] }); };
  edit(env.localServer, 'Two, laptop');
  edit(env.cloudServer, 'Two, cloud');
  await env.service.runNow();
  const [conflict] = env.service.conflicts();
  assert.equal(conflict.reason, 'overlap');
  env.tick();
  // A run starts and is held at its first cloud read; a choice is asked for meanwhile.
  let release;
  hold = { promise: new Promise(resolve => { release = resolve; }) };
  const running = env.service.runNow();
  while (hold) await new Promise(resolve => setImmediate(resolve));
  const mark = order.length;
  const choosing = env.service.resolve(conflict.key, 'mine');
  for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(order.length, mark, 'the choice sends nothing while the run holds the sync state');
  release();
  await running;
  const answer = await choosing;
  assert.equal(answer.ok, true);
  assert.equal(env.cloudServer.get('note', 'alpha').blocks[1].text, 'Two, laptop');
  assert.deepEqual(env.service.status().conflicts, []);
  env.tick();
  const writes = env.cloudServer.requests.filter(r => r.method === 'POST').length;
  await env.service.runNow();
  assert.equal(env.cloudServer.requests.filter(r => r.method === 'POST').length, writes, 'the next run sends nothing');
});

test('disconnecting stops the runner and forgets the cloud and its token; the sync state and local notes stay', async t => {
  const env = await setup(t);
  env.cloudServer.put('note', 'alpha', { title: 'Alpha', blocks: [block('a1', 'One')] });
  await env.service.connect(env.input);
  await env.service.runNow();
  const answer = await env.service.disconnect();
  assert.equal(answer.ok, true);
  assert.equal(env.saved(), null);
  assert.ok(fs.existsSync(env.stateFile()), 'the sync state is kept for a later reconnect');
  assert.ok(env.localServer.get('note', 'alpha'), 'local notes are untouched');
  assert.deepEqual(env.service.status(), { configured: false, connected: false, available: true });
  const requests = env.cloudServer.requests.length;
  assert.equal(await env.service.online(), null);
  await env.service.runNow();
  assert.equal(env.cloudServer.requests.length, requests, 'nothing reaches the cloud after disconnecting');
});

for (const phase of ['cloud probe', 'credential preparation']) {
  test(`Disconnect cancels a reconnect waiting on ${phase}`, { timeout: 5000 }, async t => {
    const entered = Promise.withResolvers(), released = Promise.withResolvers();
    const pause = async () => { entered.resolve(); await released.promise; };
    let firstRequest = true;
    const env = await setup(t, phase === 'cloud probe' ? {
      fetchImpl: async (...args) => {
        if (firstRequest) { firstRequest = false; await pause(); }
        return globalThis.fetch(...args);
      },
    } : { prepareSecrets: pause });
    env.lock();
    env.localServer.put('note', 'local-edit', { title: 'Local edit', blocks: [block('a1', 'Keep this local')] });

    const connecting = env.service.connect(env.input);
    try {
      await entered.promise;
      const disconnected = await env.service.disconnect();
      assert.equal(disconnected.status.connected, false);
    } finally {
      released.resolve();
    }
    const result = await connecting;
    await env.service.runNow();

    assert.equal(env.cloudServer.requests.filter(request => request.method === 'POST').length, 0, 'a late reconnect must never upload');
    assert.equal(env.saved(), null, 'the connection and token stay removed');
    assert.equal(env.service.status().connected, false);
    assert.deepEqual([result.ok, result.code], [false, 'cancelled']);
    assert.ok(env.localServer.get('note', 'local-edit'));

    const reconnect = await env.service.connect(env.input);
    assert.equal(reconnect.ok, true, 'a deliberate new connection can still start sync');
    await env.service.runNow();
    assert.ok(env.cloudServer.get('note', 'local-edit'));
  });
}

test('Disconnect prevents uploads when the first reconnect run is already reading', { timeout: 5000 }, async t => {
  const reading = Promise.withResolvers(), released = Promise.withResolvers();
  let cloudOrigin, reads = 0;
  const env = await setup(t, {
    fetchImpl: async (url, init) => {
      const response = await globalThis.fetch(url, init);
      const where = new URL(url);
      if (where.origin === cloudOrigin && where.pathname.includes('/changes/') && ++reads === 2) {
        reading.resolve();
        await released.promise;
      }
      return response;
    },
  });
  cloudOrigin = env.cloudServer.url;
  env.lock();
  env.localServer.put('note', 'local-edit', { title: 'Local edit', blocks: [block('a1', 'Keep this local')] });
  assert.equal((await env.service.connect(env.input)).ok, true);
  await reading.promise;
  const before = env.cloudServer.requests.length;

  const disconnecting = env.service.disconnect();
  released.resolve();
  assert.equal((await disconnecting).status.connected, false);
  assert.equal(env.cloudServer.requests.filter(request => request.method === 'POST').length, 0);
  assert.equal(env.cloudServer.requests.length, before, 'only requests already sent before Disconnect can finish');
  assert.ok(env.localServer.get('note', 'local-edit'));
});

test('a saved token this computer cannot unlock: connected but locked, and nothing runs', async t => {
  const env = await setup(t);
  await env.service.connect(env.input);
  await env.service.runNow(); // the run connecting started has ended
  env.store.writeJson(FILE, { ...env.saved(), tokenEncrypted: 'enc:unreadable-elsewhere' });
  const requests = env.cloudServer.requests.length;
  await env.service.runNow();
  const status = env.service.status();
  assert.deepEqual([status.connected, status.unlocked, status.runner.state], [true, false, 'off']);
  assert.equal(env.cloudServer.requests.length, requests);
});

// A profile moved to another computer (P3 export/import): the cloud it named and its sync ledger travel,
// the token does not. `carry` copies them the way the import writes them (profile-import-content.js).
const { transformContent } = require('../main/profile-import-content');
function moved(t, env, { carry }) {
  const profileId = carry ? '88888888-8888-4888-8888-888888888888' : '99999999-9999-4999-8999-999999999999';
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bd-sync-moved-'));
  const store = createStore(path.join(root, 'profile'));
  if (carry) {
    const from = env.store.dir();
    for (const rel of fs.readdirSync(from, { recursive: true }).map(String).filter(rel => rel === FILE || rel.startsWith(path.join('sync', '')))) {
      const source = path.join(from, rel), name = rel.split(path.sep).join('/');
      if (!fs.statSync(source).isFile()) continue;
      const target = path.join(store.dir(), rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (name.startsWith('sync/base/')) { fs.copyFileSync(source, target); continue; }
      const { value } = transformContent(name, fs.readFileSync(source, 'utf8'), { profileId: PROFILE, owner: null }, { profileId, owner: null });
      fs.writeFileSync(target, JSON.stringify(value));
    }
  }
  // The restored database is the same library with the same revisions: the same local fake stands in for it.
  const service = createSyncService({
    store: () => store, profileId: () => profileId, local: () => env.localOptions,
    encrypt, decrypt, now: () => env.now(), runnerOptions: { setTimer: () => ({}), clearTimer: () => {} },
  });
  t.after(() => { service.stop(); fs.rmSync(root, { recursive: true, force: true }); });
  return { service, store };
}
const editNote = (server, id, text) => { const { _id, _type, _rev, _updatedAt, body, preview, ...fields } = server.get('note', id); server.put('note', id, { ...fields, blocks: [block(id[0] + '1', text)] }); };

async function beforeTheMove(t) {
  const env = await setup(t);
  let clock = 2_000_000;
  env.now = () => clock;
  env.cloudServer.put('note', 'alpha', { title: 'Alpha', blocks: [block('a1', 'One')] });
  env.cloudServer.put('note', 'beta', { title: 'Beta', blocks: [block('b1', 'Two')] });
  await env.service.connect(env.input);
  await env.service.runNow();
  assert.equal(env.service.status().runner.state, 'synced');
  env.service.stop();
  // Written on the old computer after its last sync, then the profile is exported.
  editNote(env.localServer, 'alpha', 'One, written before the move');
  // Meanwhile someone edits another note in the cloud.
  editNote(env.cloudServer, 'beta', 'Two, changed in the cloud');
  clock += TICK_MS;
  return env;
}

test('a moved profile names its cloud and asks only for the token; once entered, an edit made before the move is sent and nothing is a conflict', async t => {
  const env = await beforeTheMove(t);
  const { service, store } = moved(t, env, { carry: true });
  const requests = env.cloudServer.requests.length;
  const locked = service.status();
  assert.deepEqual([locked.connected, locked.unlocked], [true, false], 'connected to the same cloud, but locked');
  assert.deepEqual(locked.cloud, { server: env.input.server, workspace: 'acme', project: 'notes', dataset: 'production' });
  await service.runNow();
  assert.equal(service.status().runner.state, 'off');
  assert.equal(env.cloudServer.requests.length, requests, 'nothing reaches the cloud until the token is entered');
  noToken(fs.readFileSync(store.filePath(FILE), 'utf8'), 'the moved connection');

  const answer = await service.connect({ ...locked.cloud, token: SECRET });
  assert.equal(answer.ok, true);
  await service.runNow();
  const status = service.status();
  assert.equal(status.runner.state, 'synced');
  assert.deepEqual(status.conflicts, [], 'no conflict');
  assert.equal(status.waiting, 0, 'nothing held');
  assert.equal(env.cloudServer.get('note', 'alpha').blocks[0].text, 'One, written before the move', 'the edit made before the move reached the cloud');
  assert.equal(env.localServer.get('note', 'beta').blocks[0].text, 'Two, changed in the cloud', 'the cloud’s edit reached the moved library');
  noToken(status, 'the status');
});

test('before: a moved profile without its sync ledger turns both changed notes into conflicts', async t => {
  // What a move did until the ledger travelled: connect from scratch, and every note that differs on either side is a conflict.
  const env = await beforeTheMove(t);
  const { service } = moved(t, env, { carry: false });
  assert.equal(service.status().connected, false, 'the cloud was forgotten');
  assert.equal((await service.connect(env.input)).ok, true);
  await service.runNow();
  assert.deepEqual(service.conflicts().map(c => c.docId).sort(), ['alpha', 'beta']);
  assert.equal(env.cloudServer.get('note', 'alpha').blocks[0].text, 'One', 'nothing lost, but nothing sent either');
});
