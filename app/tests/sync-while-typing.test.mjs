// People write while sync runs, replies get lost, and a server can take a note's text and refuse its description.
// In each of these the words sync has already carried across are the author's own: they are never a second version.
// One table, over a whole run of pull and push against two servers in memory (tests/fixtures/sync-barkpark-fake.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startFakeBarkpark } from './fixtures/sync-barkpark-fake.mjs';
const require = createRequire(import.meta.url);
const { localTarget, stateName } = require('../main/sync-pull');
const { cloudTarget } = require('../main/sync-push');
const { syncOnce } = require('../main/sync-run');
const { syncStatus, findConflict } = require('../main/sync-conflicts');
const { createStore } = require('../main/store');

const PROFILE = '77777777-7777-4777-8777-777777777777', MINUTE = 60_001, HOUR = 60 * MINUTE;
const para = (id, value) => ({ id, type: 'paragraph', content: [{ type: 'text', value }] });
// How a note is opened for writing: by its source, or by its blocks.
const OPENED = /\/papers\/trip\/source\?|\/paper\/trip\?.*bpmlView=blocks/;
const words = doc => doc?.blocks.map(b => b.content[0].value);
const NOTE = { title: 'Road trip', description: 'A plan for the family trip north.', style: 'article', tags: [{ tag: 'planning', strength: 80, rationale: 'the paper is about planning' }], blocks: [para('p1', 'Pack'), para('p2', 'Drive')] };
// `id`: a published paper, or the draft a note is until it is published.
function edit(server, change, id = 'trip') {
  const { _id, _type, _rev, _updatedAt, body, preview, main_tag, rev, ...fields } = server.get('paper', id);
  server.put('paper', id, change(structuredClone(fields)));
}
const append = (id, word) => fields => ({ ...fields, blocks: fields.blocks.map(b => (b.id === id ? para(id, `${b.content[0].value} ${word}`) : b)) });

async function setup(id = 'trip', { ignoresProof = false } = {}) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bd-sync-typing-'));
  const servers = {
    cloud: await startFakeBarkpark({ workspace: 'acme', project: 'notes', token: 'cloud-token', derive: true, approval: true }),
    here: await startFakeBarkpark({ workspace: 'default', project: 'default', token: 'local-token', projectId: 'local', derive: true, approval: true }),
  };
  const store = createStore(path.join(root, 'profile'));
  // Asked at each write of the note's text (`text`) or its other fields (`fields`) to that side: may act before it,
  // act after it, lose its reply, or answer for the server.
  let hook = null;
  const through = side => async (url, request) => {
    // A draft goes in one write, so it is both.
    const kind = request.method !== 'POST' ? null : /\/papers\/trip\/(ops|create)$/.test(url) ? 'text' : !/\/data\/mutate\//.test(url) || !new RegExp(`"_?id":"${id}"`).test(request.body) ? null : id === 'trip' ? 'fields' : 'whole';
    const draftOps = ignoresProof && request.method === 'POST' && new URL(url).pathname.endsWith('/papers/' + id + '/ops');
    const act = draftOps ? hook?.({ side, kind: 'whole' }) : kind && hook?.({ side, kind });
    if (act?.answer) return Response.json({ error: { code: 'validation_failed' } }, { status: act.answer });
    act?.before?.();
    // v0.2.43 forwards ifRev alone on /ops. It still checks ifRevisionID on a patch.
    if (draftOps) {
      const { bpmlView, ...body } = JSON.parse(request.body);
      request = { ...request, body: JSON.stringify(body) };
    }
    const answer = await fetch(url, request);
    act?.after?.();
    if (act?.lose) { await answer.text(); throw new TypeError('connection lost'); }
    return answer;
  };
  const cloud = cloudTarget({ server: servers.cloud.url, token: 'cloud-token', workspace: 'acme', project: 'notes', dataset: 'production' }, through('cloud'));
  const local = localTarget({ server: servers.here.url, token: 'local-token', workspace: 'default', project: 'default', dataset: 'production', assertOwned: async () => true }, through('here'));
  let clock = 1_000_000_000;
  const scope = { store, profileId: PROFILE, scope: cloud.scope };
  return {
    servers, on(fn) { hook = fn; },
    run: (ms = MINUTE) => { clock += ms; return syncOnce({ store, profileId: PROFILE, cloud, local, now: () => clock }); },
    unanswered: () => syncStatus(scope).unanswered, conflicts: () => syncStatus(scope).conflicts, card: () => findConflict(scope, 'paper', id),
    held: () => JSON.parse(fs.readFileSync(store.filePath(stateName(PROFILE, cloud.scope)), 'utf8')).held,
    async close() { await servers.cloud.close(); await servers.here.close(); fs.rmSync(root, { recursive: true, force: true }); },
  };
}

test('draft sync on a server ignoring proofs preserves a concurrent same-number edit', async t => {
  const id = 'drafts.trip', env = await setup(id, { ignoresProof: true });
  t.after(() => env.close());
  const { here, cloud } = env.servers;
  cloud.put('paper', id, NOTE);
  await env.run();
  const original = cloud.get('paper', id), start = cloud.requests.length;
  edit(here, fields => ({ ...fields, blocks: [para('p1', 'Mine'), fields.blocks[1]] }), id);
  let raced = false;
  env.on(({ side, kind }) => {
    if (side !== 'cloud' || kind !== 'whole' || raced) return;
    return { before() {
      raced = true;
      cloud.put('paper', id, { ...NOTE, blocks: [para('p1', 'Theirs'), NOTE.blocks[1]] }, { sameNumber: true });
    } };
  });
  await env.run();
  const writes = cloud.requests.slice(start).filter(r => r.method === 'POST' && r.body?.mutations?.[0]?.patch?.id === id);
  assert.ok(raced);
  assert.equal(writes[0].body.mutations[0].patch.ifRevisionID, original._rev);
  assert.equal(cloud.get('paper', id).rev, original.rev);
  assert.notEqual(cloud.get('paper', id)._rev, original._rev);
  assert.equal(words(cloud.get('paper', id))[0], 'Theirs');
  assert.equal(words(here.get('paper', id))[0], 'Mine');
  assert.ok(env.card());
});

const EVENTS = {
  'types before the text lands': { kind: 'text', during: 'before' },
  'types after the text lands': { kind: 'text', during: 'after' },
  'the reply to the text is lost': { kind: 'text', lose: true },
  'the reply to the description is lost': { kind: 'fields', lose: true },
  'the description is refused': { kind: 'fields', answer: 422 },
};
const ROWS = [];
for (const id of ['trip', 'drafts.trip']) for (const writer of ['here', 'cloud']) for (const target of ['cloud', 'here']) for (const event of Object.keys(EVENTS)) {
  for (const described of EVENTS[event].kind === 'fields' ? [true] : [false, true]) for (const both of [false, true]) for (const fresh of both ? [false] : [false, true]) for (const next of ['the same paragraph', 'a new paragraph']) {
    if (fresh && writer === target) continue;
    ROWS.push({ id, writer, target, event, described, both, fresh, next });
  }
}
const rowName = r => `${r.id}: ${r.writer} writes${r.described ? ' + description' : ''}${r.fresh ? ' a new note' : ''}${r.both ? ', someone else writes elsewhere' : ''}; writing to ${r.target}: ${r.event}; then ${r.next}`;

async function play({ id, writer, target, event, described, both, fresh, next }) {
  const env = await setup(id), at = env.servers[writer], other = env.servers[writer === 'here' ? 'cloud' : 'here'], written = [];
  const everywhere = () => JSON.stringify([env.servers.cloud.get('paper', id), env.servers.here.get('paper', id)]);
  const check = when => {
    if (env.conflicts().length) throw new Error(`${when}: ${env.conflicts()[0].reason}, though nobody else wrote there`);
    const gone = written.filter(word => !everywhere().includes(word)); if (gone.length) throw new Error(`${when}: ${gone} lost`);
  };
  try {
    env.servers.cloud.put('tag', 'planning', { title: 'planning' }); env.servers.here.put('tag', 'planning', { title: 'planning' });
    if (!fresh) env.servers.cloud.put('paper', id, NOTE); else { written.push('first'); at.put('paper', id, append('p1', 'first')(NOTE)); }
    if (!fresh) {
      await env.run(); written.push('first');
      edit(at, f => ({ ...append('p1', 'first')(f), ...(described ? { description: 'A plan for the family trip north, with a tent.' } : {}) }), id);
      if (both) { written.push('theirs'); edit(other, append('p2', 'theirs'), id); }
    }
    let typed = false;
    const type = () => { if (typed) return; typed = true; written.push('second'); edit(at, next === 'the same paragraph' ? append('p1', 'second') : f => ({ ...f, blocks: [...f.blocks, para('p9', 'second')] }), id); };
    const { kind, during, lose, answer } = EVENTS[event];
    let done = false;
    env.on(write => {
      if (write.side !== target || (write.kind !== kind && write.kind !== 'whole') || done) return null;
      if (answer) return { answer };
      done = true;
      return during ? { [during]: type } : { lose };
    });
    await env.run(); check('the run'); type();
    await env.run(); check('the next run');
    env.on(null);
    for (let i = 0; i < 3; i++) { await env.run(HOUR); check('afterwards'); }
    const [cloud, here] = [env.servers.cloud, env.servers.here].map(server => server.get('paper', id));
    if (String(words(cloud)) !== String(words(here)) || cloud.description !== here.description) throw new Error(`the sides differ: ${words(cloud)} / ${words(here)}`);
    if (Object.keys(env.held()).length) throw new Error('still waiting: ' + JSON.stringify(Object.values(env.held()).map(h => [h.docId, h.reason])));
    return null;
  } catch (error) { return error.message.split('\n')[0]; } finally { await env.close(); }
}

test('words typed between a write and its read-back are sent, and a later cloud edit does not replace them', async () => {
  for (const id of ['trip', 'drafts.trip']) for (const [writer, target] of [['here', 'here'], ['cloud', 'cloud']]) {
    const env = await setup(id), at = env.servers[writer], other = env.servers[writer === 'here' ? 'cloud' : 'here'];
    try {
      for (const server of Object.values(env.servers)) server.put('tag', 'planning', { title: 'planning' });
      env.servers.cloud.put('paper', id, NOTE); await env.run();
      edit(other, append('p2', 'theirs'), id);
      let typed = false;
      env.on(write => (write.side !== target || typed ? null : { after() { typed = true; edit(at, append('p1', 'mine'), id); } }));
      await env.run(); env.on(null);
      assert.ok(typed);
      edit(other, append('p2', 'again'), id);
      await env.run(); await env.run();
      for (const server of Object.values(env.servers)) assert.deepEqual(words(server.get('paper', id)), ['Pack mine', 'Drive theirs again']);
    } finally { await env.close(); }
  }
});

test('the cloud fails while a tag is looked up there: sync is offline and tries again, and does not blame this computer', async () => {
  const env = await setup(), real = globalThis.fetch;
  try {
    for (const server of Object.values(env.servers)) server.put('tag', 'planning', { title: 'planning' });
    env.servers.cloud.put('paper', 'trip', NOTE); await env.run();
    edit(env.servers.here, append('p1', 'mine'));
    env.servers.cloud.put('tag', 'travel', { title: 'Travel' });
    edit(env.servers.cloud, f => ({ ...f, tags: [{ ...f.tags[0], tag: 'travel' }, ...f.tags] }));
    // From the push on, the tag is missing here and the cloud answers 503 for it.
    let pushing = false, asked = 0;
    globalThis.fetch = async (url, request) => {
      const cloud = String(url).startsWith(env.servers.cloud.url);
      if (cloud && OPENED.test(url)) pushing = true;
      if (!pushing || request.method !== 'GET' || !/\/tag\/travel\?/.test(url)) return real(url, request);
      if (cloud) asked++;
      return Response.json({}, { status: cloud ? 503 : 404 });
    };
    const run = await env.run();
    assert.ok(asked);
    assert.equal(run.status, 'offline', JSON.stringify(run.error));
    globalThis.fetch = real;
    await env.run(); await env.run();
    for (const server of Object.values(env.servers)) assert.deepEqual([words(server.get('paper', 'trip'))[0], server.get('paper', 'trip').tags.length], ['Pack mine', 2]);
  } finally { globalThis.fetch = real; await env.close(); }
});

test('a run that stops after the first of two notes: the next run finishes both, without a card', async () => {
  for (const id of ['trip', 'drafts.trip']) for (const writer of ['here', 'cloud']) for (const typing of [false, true]) {
    const env = await setup(id), last = id + '-z', at = env.servers[writer];
    try {
      for (const server of Object.values(env.servers)) server.put('tag', 'planning', { title: 'planning' });
      for (const name of [id, last]) env.servers.cloud.put('paper', name, NOTE);
      await env.run();
      edit(at, append('p1', 'first'), id);
      const { _id, _type, _rev, _updatedAt, body, preview, main_tag, rev, ...fields } = at.get('paper', last);
      at.put('paper', last, append('p1', 'first')(fields));
      // This computer's library stops once the first note is booked, so the second is not.
      const real = globalThis.fetch; let stopped = false, reads = 0;
      globalThis.fetch = async (url, request) => {
        const here = String(url).startsWith(env.servers.here.url);
        if (here && new RegExp(`/paper/${last}\\?`).test(url) && (writer === 'cloud' || ++reads > 1)) { stopped = true; return Response.json({}, { status: 500 }); }
        return real(url, request);
      };
      if (typing) env.on(write => { env.on(null); return { after: () => edit(at, append('p1', 'second'), id) }; });
      const run = await env.run(); globalThis.fetch = real; env.on(null);
      assert.ok(stopped && run.status === 'failed', `${id} ${writer}`);
      for (let i = 0; i < 3; i++) await env.run(HOUR);
      assert.deepEqual(env.conflicts(), [], `${id} ${writer} ${typing}`);
      for (const server of Object.values(env.servers)) assert.deepEqual([words(server.get('paper', id))[0], words(server.get('paper', last))[0]], [typing ? 'Pack first second' : 'Pack first', 'Pack first']);
    } finally { await env.close(); }
  }
});

test('a run that stops at the second note, after the first was merged but not brought here whole: no card, and both finish', async () => {
  for (const [id, how] of [['trip', 'typed'], ['drafts.trip', 'typed'], ['trip', 'not opened']]) {
    const env = await setup(id), last = id + '-z', real = globalThis.fetch; let blind = false;
    const change = (side, name, block, word) => { const { _id, _type, _rev, _updatedAt, body, preview, main_tag, rev, ...fields } = env.servers[side].get('paper', name); env.servers[side].put('paper', name, append(block, word)(fields)); };
    try {
      for (const server of Object.values(env.servers)) server.put('tag', 'planning', { title: 'planning' });
      for (const name of [id, last]) env.servers.cloud.put('paper', name, NOTE);
      await env.run();
      for (const name of [id, last]) { change('here', name, 'p1', 'mine'); change('cloud', name, 'p2', 'theirs'); }
      let stopped = false, typed = false;
      globalThis.fetch = async (url, request) => {
        if (!String(url).startsWith(env.servers.here.url)) return real(url, request);
        const write = request.method === 'POST';
        if ((write && (request.body.includes(`"${last}"`) || url.includes(`/papers/${last}/`)))) stopped = true;
        if (stopped) throw new TypeError('connection lost');
        if (how === 'not opened' && OPENED.test(url)) { blind = true; return Response.json({}, { status: 503 }); }
        if (how === 'typed' && write && !typed) { typed = true; change('here', id, 'p1', 'more'); }
        return real(url, request);
      };
      await env.run(); globalThis.fetch = real;
      assert.ok(stopped && (typed || blind), `${id} ${how}`);
      for (let i = 0; i < 3; i++) await env.run();
      assert.deepEqual(env.conflicts(), [], `${id} ${how}`);
      for (const server of Object.values(env.servers)) assert.deepEqual([words(server.get('paper', id)), words(server.get('paper', last))], [[typed ? 'Pack mine more' : 'Pack mine', 'Drive theirs'], ['Pack mine', 'Drive theirs']]);
    } finally { globalThis.fetch = real; await env.close(); }
  }
});

test('one note that a side does not answer for waits alone: the others are sent, and it follows once there is an answer', async () => {
  for (const nth of [1, 2]) for (const side of ['cloud', 'here']) for (const lost of [false, true]) {
    const env = await setup(), real = globalThis.fetch, last = 'trip-z', from = env.servers[side === 'cloud' ? 'here' : 'cloud'], to = env.servers[side]; let asked = 0;
    const text = () => ['trip', last].map(name => words(to.get('paper', name))[0]);
    try {
      for (const server of Object.values(env.servers)) server.put('tag', 'planning', { title: 'planning' });
      for (const name of ['trip', last]) env.servers.cloud.put('paper', name, NOTE);
      await env.run();
      edit(from, f => ({ ...append('p1', 'mine')(f), description: 'A plan for the family trip north, with a tent.' }));
      const { _id, _type, _rev, _updatedAt, body, preview, main_tag, rev, ...fields } = from.get('paper', last);
      from.put('paper', last, append('p1', 'mine')(fields));
      globalThis.fetch = async (url, request) => {
        if (String(url).startsWith(to.url) && OPENED.test(url) && ++asked >= nth) { if (lost) throw new TypeError('connection lost'); return Response.json({}, { status: 503 }); }
        return real(url, request);
      };
      for (let i = 0; i < 2; i++) assert.equal((await env.run()).status, 'synced');
      assert.equal(text()[1], 'Pack mine', `${side} ${nth}`);
      assert.deepEqual(env.unanswered().map(n => [n.docId, n.title]), [['trip', 'Road trip']]);
      edit(from, append('p1', 'more'));
      await env.run(); globalThis.fetch = real;
      await env.run(); await env.run();
      assert.deepEqual([text(), env.conflicts(), env.unanswered()], [['Pack mine more', 'Pack mine'], [], []], `${side} ${nth}`);
    } finally { globalThis.fetch = real; await env.close(); }
  }
});

test('many notes without an answer: five are opened in a run, each once, the rest are first next time, and other notes go on', async () => {
  for (const side of ['cloud', 'here']) {
    const env = await setup(), real = globalThis.fetch, names = Array.from({ length: 8 }, (_, i) => `trip-${i + 1}`), from = env.servers[side === 'cloud' ? 'here' : 'cloud'], to = env.servers[side]; let opened = [];
    try {
      for (const server of Object.values(env.servers)) server.put('tag', 'planning', { title: 'planning' });
      for (const name of [...names, 'drafts.zebra']) env.servers.cloud.put('paper', name, NOTE);
      await env.run();
      for (const name of [...names, 'drafts.zebra']) { const { _id, _type, _rev, _updatedAt, body, preview, main_tag, rev, ...fields } = from.get('paper', name); from.put('paper', name, append('p1', 'mine')(fields)); }
      globalThis.fetch = async (url, request) => {
        const name = String(url).startsWith(to.url) && request.method === 'GET' && /\/(?:papers\/(trip-\d)\/source|paper\/(trip-\d)\?.*bpmlView=blocks)/.exec(url);
        if (name) { opened.push(name[1] ?? name[2]); return Response.json({}, { status: 503 }); }
        return real(url, request);
      };
      const inRun = async () => { opened = []; assert.equal((await env.run()).status, 'synced'); return [...new Set(opened)]; };
      const first = await inRun();
      assert.equal(first.length, 5, side);
      assert.ok(opened.length === 5 || opened.length === 10, 'each once: by its source, or by its blocks and then its source');
      assert.equal(words(to.get('paper', 'drafts.zebra'))[0], 'Pack mine', 'a note that need not be opened goes on');
      assert.deepEqual(env.unanswered().map(n => [n.docId, n.side]).sort(), names.map(name => [name, side === 'cloud' ? 'cloud' : 'local']));
      const second = await inRun();
      assert.deepEqual(second.slice(0, 3).sort(), names.filter(name => !first.includes(name)), 'those that were not opened come first');
      globalThis.fetch = real;
      for (let i = 0; i < 2; i++) await env.run();
      for (const name of names) assert.equal(words(to.get('paper', name))[0], 'Pack mine');
      assert.deepEqual([env.unanswered(), env.conflicts()], [[], []]);
    } finally { globalThis.fetch = real; await env.close(); }
  }
});

test('more notes without an answer than two runs can open: each is opened in turn, and one that answers comes through', async () => {
  for (const side of ['cloud', 'here']) {
    const env = await setup(), real = globalThis.fetch, names = Array.from({ length: 12 }, (_, i) => `slow-${String(i + 1).padStart(2, '0')}`), from = env.servers[side === 'cloud' ? 'here' : 'cloud'], to = env.servers[side], opened = new Set();
    try {
      for (const server of Object.values(env.servers)) server.put('tag', 'planning', { title: 'planning' });
      for (const name of [...names, 'well']) env.servers.cloud.put('paper', name, NOTE);
      await env.run();
      for (const name of [...names, 'well']) { const { _id, _type, _rev, _updatedAt, body, preview, main_tag, rev, ...fields } = from.get('paper', name); from.put('paper', name, append('p1', 'mine')(fields)); }
      globalThis.fetch = async (url, request) => {
        const name = String(url).startsWith(to.url) && request.method === 'GET' && /\/(?:papers\/(slow-\d+)\/source|paper\/(slow-\d+)\?.*bpmlView=blocks)/.exec(url);
        if (name) { opened.add(name[1] ?? name[2]); return Response.json({}, { status: 503 }); }
        return real(url, request);
      };
      for (let i = 0; i < 4; i++) await env.run();
      assert.deepEqual([...opened].sort(), names, side);
      assert.equal(words(to.get('paper', 'well'))[0], 'Pack mine');
      globalThis.fetch = real;
      for (let i = 0; i < 4; i++) await env.run();
      assert.deepEqual([env.unanswered(), env.conflicts()], [[], []]);
    } finally { globalThis.fetch = real; await env.close(); }
  }
});

test('written in many times while the note cannot be opened, after half of an edit was sent: no card', async () => {
  const env = await setup(), real = globalThis.fetch; let asked = 0;
  try {
    for (const server of Object.values(env.servers)) server.put('tag', 'planning', { title: 'planning' });
    env.servers.cloud.put('paper', 'trip', NOTE); await env.run();
    edit(env.servers.here, f => ({ ...append('p1', 'first')(f), description: 'A plan for the family trip north, with a tent.' }));
    // The text goes; the opening after it, before the description, gets no answer, and neither do the ones that follow.
    let sent = false;
    globalThis.fetch = async (url, request) => {
      if (!String(url).startsWith(env.servers.cloud.url)) return real(url, request);
      if (/\/papers\/trip\/ops$/.test(url)) { const answer = await real(url, request); sent = true; return answer; }
      if (sent && OPENED.test(url)) { asked++; return Response.json({}, { status: 503 }); }
      return real(url, request);
    };
    await env.run();
    for (let i = 1; i <= 12; i++) { edit(env.servers.here, append('p1', `more${i}`)); await env.run(); }
    globalThis.fetch = real; assert.ok(asked > 10);
    await env.run(); await env.run();
    assert.deepEqual(env.conflicts(), []);
    for (const server of Object.values(env.servers)) assert.match(words(server.get('paper', 'trip'))[0], /first more1 .*more12$/);
  } finally { globalThis.fetch = real; await env.close(); }
});

test('the cloud does not answer at all while a note is opened: sync is offline', async () => {
  const env = await setup(), real = globalThis.fetch; let down = false;
  try {
    for (const server of Object.values(env.servers)) server.put('tag', 'planning', { title: 'planning' });
    env.servers.cloud.put('paper', 'trip', NOTE); await env.run();
    edit(env.servers.here, append('p1', 'mine'));
    globalThis.fetch = async (url, request) => {
      if (String(url).startsWith(env.servers.cloud.url) && OPENED.test(url)) down = true;
      if (down && String(url).startsWith(env.servers.cloud.url)) throw new TypeError('connection lost');
      return real(url, request);
    };
    assert.equal((await env.run()).status, 'offline');
    globalThis.fetch = real;
    await env.run();
    assert.deepEqual([env.conflicts(), words(env.servers.cloud.get('paper', 'trip'))[0]], [[], 'Pack mine']);
  } finally { globalThis.fetch = real; await env.close(); }
});

test('a moved paragraph keeps its latest words', async () => {
  for (const id of ['trip', 'drafts.trip']) for (const mover of ['here', 'cloud']) {
    const env = await setup(id), other = mover === 'here' ? 'cloud' : 'here';
    try {
      for (const server of Object.values(env.servers)) server.put('tag', 'planning', { title: 'planning' });
      env.servers.cloud.put('paper', id, NOTE); await env.run();
      edit(env.servers[mover], f => ({ ...f, blocks: [...f.blocks].reverse() }), id);
      edit(env.servers[other], f => append('p2', 'slowly')(append('p1', 'the tent')(f)), id);
      await env.run(); await env.run();
      for (const server of Object.values(env.servers)) assert.deepEqual(words(server.get('paper', id)), ['Drive slowly', 'Pack the tent']);
      assert.deepEqual(env.conflicts(), []);
    } finally { await env.close(); }
  }
});

test(`one's own words never become a second version, whatever happens while they are sent (${ROWS.length} ways)`, async () => {
  const wrong = [];
  for (const row of ROWS) { const said = await play(row); if (said) wrong.push(`${rowName(row)} => ${said}`); }
  assert.deepEqual(wrong, []);
});
