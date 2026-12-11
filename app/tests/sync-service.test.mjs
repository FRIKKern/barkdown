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

const PROFILE = '77777777-7777-4777-8777-777777777777';
const block = (id, text) => ({ id, _type: 'block', style: 'normal', text });
const SECRET = 'cloud-token';
// A stand-in for safeStorage: reversible, and never the token in plain text.
const encrypt = value => 'enc:' + Buffer.from(value).toString('base64').split('').reverse().join('');
// Like main.js's decrypt: '' when the value can't be unlocked here.
const decrypt = value => { if (!value?.startsWith('enc:')) return ''; const out = Buffer.from(value.slice(4).split('').reverse().join(''), 'base64').toString('utf8'); return encrypt(out) === value ? out : ''; };

async function setup(t, { fetchImpl } = {}) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bd-sync-service-'));
  const cloudServer = await startFakeBarkpark({ workspace: 'acme', project: 'notes', token: SECRET, derive: true });
  const localServer = await startFakeBarkpark({ workspace: 'default', project: 'default', token: 'local-token', projectId: 'local', derive: true });
  const store = createStore(path.join(root, 'profile'));
  let clock = 1_000_000, ready = true;
  const statuses = [];
  const localOptions = { server: localServer.url, token: localServer.token, workspace: 'default', project: 'default', dataset: 'production', assertOwned: async () => true };
  const service = createSyncService({
    store: () => store, profileId: () => PROFILE, local: () => (ready ? localOptions : null),
    encrypt, decrypt, fetchImpl: fetchImpl || globalThis.fetch, now: () => clock,
    onStatus: status => statuses.push(status),
    // No real timers: runs happen when asked, so the journey is deterministic.
    runnerOptions: { setTimer: () => ({}), clearTimer: () => {} },
  });
  t.after(async () => { service.stop(); await cloudServer.close(); await localServer.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const input = { server: cloudServer.url, workspace: 'acme', project: 'notes', dataset: 'production', token: SECRET };
  return {
    store, service, cloudServer, localServer, input, statuses, localOptions,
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
