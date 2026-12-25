// Someone writes in a note right after sync did, before sync reads it back. Their revision must never be booked as sync's
// own words: the next edit would then remove theirs without a word. Every write of a sync run and of the conflict card, on
// both sides, against two servers in memory (tests/fixtures/sync-barkpark-fake.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startFakeBarkpark } from './fixtures/sync-barkpark-fake.mjs';
import { tempFolder } from './lib/temp-folder.mjs';
const require = createRequire(import.meta.url);
const { localTarget } = require('../main/sync-pull'), { cloudTarget } = require('../main/sync-push'), { syncOnce } = require('../main/sync-run');
const { findConflict, resolveConflict } = require('../main/sync-conflicts'), { createStore } = require('../main/store');

const PROFILE = '77777777-7777-4777-8777-777777777777';
const para = (id, value) => ({ id, type: 'paragraph', content: [{ type: 'text', value }] });
const NOTE = { title: 'Road trip', description: 'A plan for the family trip north.', style: 'article', tags: [{ tag: 'planning', strength: 80, rationale: 'the paper is about planning' }], blocks: [para('p1', 'Pack'), para('p2', 'Drive'), para('p3', 'Arrive')] };
const TAG = { title: 'camping', description: 'Nights in a tent.', aliases: ['tents'] };

async function setup(t, { noDocuments = false } = {}) {
  const servers = {
    cloud: await startFakeBarkpark({ workspace: 'acme', project: 'notes', token: 'cloud-token', derive: true }),
    here: await startFakeBarkpark({ workspace: 'default', project: 'default', token: 'local-token', projectId: 'local', derive: true }),
  };
  t.after(async () => { await servers.cloud.close(); await servers.here.close(); });
  let race = null, races = 0;
  const through = side => async (url, request) => {
    const response = await fetch(url, request), writes = request.method === 'POST' && /\/papers\/[^/]+\/(ops|create)$|\/data\/mutate\//.test(url);
    if (writes && response.ok && race?.side === side && (!race.when || race.when.test(request.body))) { const { act } = race; race = null; races++; act(); }
    // A server that does not send back what it saved: sync has to read it.
    if (!writes || !noDocuments || !url.includes('/data/mutate/')) return response;
    const body = await response.json();
    return Response.json({ ...body, ...(body.results ? { results: body.results.map(({ document, ...rest }) => rest) } : {}) }, { status: response.status });
  };
  const cloud = cloudTarget({ server: servers.cloud.url, token: 'cloud-token', workspace: 'acme', project: 'notes', dataset: 'production' }, through('cloud'));
  const local = localTarget({ server: servers.here.url, token: 'local-token', workspace: 'default', project: 'default', dataset: 'production', assertOwned: async () => true }, through('here'));
  const store = createStore(path.join(tempFolder('bd-sync-own-'), 'profile'));
  let clock = 1_000_000_000;
  for (const server of Object.values(servers)) server.put('tag', 'planning', { title: 'planning' });
  return {
    servers, races: () => races, race(side, act, when) { race = { side, act, when }; },
    async run(times = 1) { let last; for (let i = 0; i < times; i++) { clock += 60_001; last = await syncOnce({ store, profileId: PROFILE, cloud, local, now: () => clock }); } return last; },
    card: (type, id) => findConflict({ store, profileId: PROFILE, scope: cloud.scope }, type, id),
    choose: (type, id, choice) => resolveConflict({ store, profileId: PROFILE, cloud, local, key: JSON.stringify([type, id]), choice, now: () => clock }),
  };
}
// One write by a person. `sameNumber`: a write that leaves the paper's number, as a patch did before barkpark#37337.
function write(server, type, id, change, { sameNumber = false } = {}) {
  const { _id, _type, _rev, _updatedAt, body, preview, main_tag, rev, ...fields } = server.get(type, id);
  server.put(type, id, change(structuredClone(fields)), { sameNumber });
}
const say = (block, value) => fields => ({ ...fields, blocks: fields.blocks.map(b => (b.id === block ? para(b.id, value) : b)) });
const theirs = fields => ({ ...say('p3', 'Arrive, THEIR WORDS')(fields), blocks: [...say('p3', 'Arrive, THEIR WORDS')(fields).blocks, para('t1', 'THEIR PARAGRAPH')], description: 'THEIR DESCRIPTION of the family trip north.' });
const onlyText = fields => ({ ...theirs(fields), description: fields.description });
const other = side => (side === 'cloud' ? 'here' : 'cloud');

// Which of sync's writes it is. Each returns the side someone else writes on.
const WRITES = {
  'an edit sent to the cloud': async env => { write(env.servers.here, 'paper', env.id, say('p1', 'Pack light')); return 'cloud'; },
  'an edit brought here': async env => { write(env.servers.cloud, 'paper', env.id, say('p1', 'Pack light')); return 'here'; },
  'the text of an edit with a new description, sent to the cloud': async env => { write(env.servers.here, 'paper', env.id, f => ({ ...say('p1', 'Pack light')(f), description: 'A plan for two trips north.' })); env.act = onlyText; return 'cloud'; },
  'the description of that edit, sent to the cloud': async env => { write(env.servers.here, 'paper', env.id, f => ({ ...say('p1', 'Pack light')(f), description: 'A plan for two trips north.' })); env.act = onlyText; env.when = /two trips/; return 'cloud'; },
  'a merge, on its way to the cloud': async env => { write(env.servers.here, 'paper', env.id, say('p1', 'Pack light')); write(env.servers.cloud, 'paper', env.id, say('p2', 'Drive slowly')); return 'cloud'; },
  'a merge, on its way back here': async env => { write(env.servers.here, 'paper', env.id, say('p1', 'Pack light')); write(env.servers.cloud, 'paper', env.id, say('p2', 'Drive slowly')); return 'here'; },
};
async function survives(env, side, act) {
  const has = server => JSON.stringify(server.get('paper', env.id));
  await act(); assert.equal(env.races(), 1, 'someone wrote in between');
  await env.run(2);
  if (env.asks) {
    // The text went in and the description did not, on a note whose number stood still: the card asks, and holds both.
    assert.equal(env.card('paper', env.id)?.reason, 'paper_view_changed');
    assert.ok(has(env.servers.cloud).includes('THEIR WORDS') && has(env.servers.here).includes('Pack light') && has(env.servers.here).includes('two trips'));
    return;
  }
  // The next edit, on the other side: this is the one that removed their words.
  write(env.servers[other(side)], 'paper', env.id, say('p2', 'Drive, written later'));
  await env.run(3);
  for (const [name, server] of Object.entries(env.servers)) for (const words of ['THEIR WORDS', 'THEIR PARAGRAPH', env.act ? 'two trips' : 'THEIR DESCRIPTION', 'written later']) assert.ok(has(server).includes(words), `${words} (${name})`);
  assert.equal(env.card('paper', env.id), null);
}
for (const id of ['trip', 'drafts.trip']) for (const sameNumber of id === 'trip' ? [false, true] : [false]) for (const noDocuments of [false, true]) {
  const how = `${id}${sameNumber ? ', without a new number' : ''}${noDocuments ? ', on a server that does not send the saved note back' : ''}`;
  for (const [name, prepare] of Object.entries(WRITES)) test(`${name}: what someone writes right after it stays (${how})`, async t => {
    const env = Object.assign(await setup(t, { noDocuments }), { id });
    env.servers.cloud.put('paper', id, NOTE); await env.run(2);
    const side = await prepare(env); env.asks = sameNumber && env.act && !env.when;
    env.race(side, () => write(env.servers[side], 'paper', id, env.act ?? theirs, { sameNumber }), env.when);
    await survives(env, side, () => env.run());
  });
  for (const side of ['cloud', 'here']) test(`a new note made ${side === 'cloud' ? 'in the cloud' : 'here'} by sync: what someone writes right after it stays (${how})`, async t => {
    const env = Object.assign(await setup(t, { noDocuments }), { id });
    await env.run(); env.servers[other(side)].put('paper', id, NOTE);
    env.race(side, () => write(env.servers[side], 'paper', id, theirs, { sameNumber }), /Road trip/);
    await survives(env, side, () => env.run());
  });
  for (const [choice, side] of [['mine', 'cloud'], ['theirs', 'here']]) test(`the conflict card, ${choice}: what someone writes right after it stays (${how})`, async t => {
    const env = Object.assign(await setup(t, { noDocuments }), { id });
    env.servers.cloud.put('paper', id, NOTE); await env.run(2);
    write(env.servers.here, 'paper', id, say('p1', 'Pack, here')); write(env.servers.cloud, 'paper', id, say('p1', 'Pack, cloud')); await env.run(2);
    assert.ok(env.card('paper', id));
    env.race(side, () => write(env.servers[side], 'paper', id, theirs, { sameNumber }));
    await survives(env, side, () => env.choose('paper', id, choice));
  });
}

for (const noDocuments of [false, true]) for (const side of ['cloud', 'here']) for (const made of [true, false])
  test(`a tag ${made ? 'registered' : 'changed'} ${side === 'cloud' ? 'in the cloud' : 'here'} by sync: what someone writes right after it stays${noDocuments ? ' (the saved tag is not sent back)' : ''}`, async t => {
    const env = await setup(t, { noDocuments }), from = env.servers[other(side)], to = env.servers[side];
    await env.run(); from.put('tag', 'camping', TAG);
    if (!made) { await env.run(2); write(from, 'tag', 'camping', f => ({ ...f, title: 'camping out' })); }
    env.race(side, () => write(to, 'tag', 'camping', f => ({ ...f, description: 'THEIR WORDS' })), /camping/);
    await env.run(); assert.equal(env.races(), 1);
    await env.run(2); write(from, 'tag', 'camping', f => ({ ...f, aliases: ['tents', 'huts'] })); await env.run(3);
    for (const server of Object.values(env.servers)) assert.deepEqual([server.get('tag', 'camping').description, server.get('tag', 'camping').aliases], ['THEIR WORDS', ['tents', 'huts']]);
  });

// The text and the description go in two writes. Someone adds a tag between them: the answer to the second holds it too.
const CAMPING = { tag: 'camping', strength: 80, rationale: 'the paper is about camping' }, WINTER = { tag: 'winter', strength: 80, rationale: 'the paper is about winter' };
for (const sameNumber of [true, false]) for (const side of ['cloud', 'here']) test(`a tag added ${side === 'cloud' ? 'in the cloud' : 'here'} between sync's two writes stays${sameNumber ? ', without a new number' : ''}`, async t => {
  const env = await setup(t), from = env.servers[other(side)], to = env.servers[side];
  for (const server of Object.values(env.servers)) for (const name of ['camping', 'winter']) server.put('tag', name, { title: name });
  env.servers.cloud.put('paper', 'trip', NOTE); await env.run(2);
  write(from, 'paper', 'trip', f => ({ ...say('p1', 'Pack light')(f), description: 'A plan for two trips north.' }));
  env.race(side, () => write(to, 'paper', 'trip', f => ({ ...f, tags: [...f.tags, CAMPING] }), { sameNumber }), /replace-block/);
  await env.run(); assert.equal(env.races(), 1); await env.run(2);
  write(from, 'paper', 'trip', say('p2', 'Drive slowly')); await env.run(3);
  assert.equal(env.card('paper', 'trip'), null);
  for (const server of Object.values(env.servers)) {
    const note = server.get('paper', 'trip');
    assert.deepEqual([note.tags.map(x => x.tag), note.description, note.blocks.map(b => b.content[0].value).slice(0, 2)], [['planning', 'camping'], 'A plan for two trips north.', ['Pack light', 'Drive slowly']]);
  }
  // And the same field changed on the other side afterwards.
  write(from, 'paper', 'trip', f => ({ ...f, tags: [...f.tags, WINTER] })); await env.run(3);
  for (const server of Object.values(env.servers)) assert.deepEqual(server.get('paper', 'trip').tags.map(x => x.tag), ['planning', 'camping', 'winter']);
});

// Sync reads a tag here, and once more before it writes it. What someone writes after either read is not written over.
for (const nth of [1, 2]) test(`a tag changed here after sync read it (${nth}): the words stay`, async t => {
  const env = await setup(t); for (const server of Object.values(env.servers)) server.put('tag', 'camping', TAG); await env.run(2);
  write(env.servers.cloud, 'tag', 'camping', f => ({ ...f, description: 'CLOUD WORDS' }));
  const read = globalThis.fetch; let reads = 0;
  globalThis.fetch = async (url, request) => { const answer = await read(url, request); if (request?.method === 'GET' && String(url).startsWith(env.servers.here.url) && /\/tag\/camping\?/.test(url) && ++reads === nth) write(env.servers.here, 'tag', 'camping', f => ({ ...f, description: 'MY WORDS' })); return answer; };
  t.after(() => { globalThis.fetch = read; });
  await env.run(3);
  assert.ok(reads >= nth); assert.equal(env.servers.here.get('tag', 'camping').description, 'MY WORDS');
  assert.ok(env.servers.cloud.get('tag', 'camping').description === 'MY WORDS' || env.card('tag', 'camping'), 'sent, or asked about');
});

test('a copy made by Keep both: what someone writes in it right after stays', async t => {
  const env = await setup(t, { noDocuments: true }), id = 'drafts.trip';
  env.servers.cloud.put('paper', id, NOTE); await env.run(2);
  write(env.servers.here, 'paper', id, say('p1', 'Pack, here')); write(env.servers.cloud, 'paper', id, say('p1', 'Pack, cloud')); await env.run(2);
  const copyOf = body => JSON.parse(body).mutations[0].create?._id; let copy;
  const post = globalThis.fetch; globalThis.fetch = async (url, request) => { if (request?.method === 'POST' && !copy) copy = copyOf(request.body); return post(url, request); };
  t.after(() => { globalThis.fetch = post; });
  env.race('cloud', () => write(env.servers.cloud, 'paper', copy, theirs));
  await env.choose('paper', id, 'both'); assert.equal(env.races(), 1); globalThis.fetch = post;
  await env.run(2); write(env.servers.here, 'paper', copy, say('p2', 'Drive, written later')); await env.run(3);
  for (const server of Object.values(env.servers)) for (const words of ['THEIR WORDS', 'THEIR PARAGRAPH', 'written later']) assert.ok(JSON.stringify(server.get('paper', copy)).includes(words), words);
});
