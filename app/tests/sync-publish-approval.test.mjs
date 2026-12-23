// Barkpark main answers 428 `publish_approval_required` when a stored draft is published without a signed review
// (barkpark#37156, #37232). Sync registers tags with a publish, so each case runs against both rule sets: `old`,
// the servers that are running now, and `new`, Barkpark main (tests/fixtures/sync-barkpark-fake.mjs).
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
const { syncStatus, plainError, findConflict, resolveConflict } = require('../main/sync-conflicts');
const { createStore } = require('../main/store');
const migration = require('../main/migration-switch');

const PROFILE = '77777777-7777-4777-8777-777777777777';
const MINUTE = 60_001, HOUR = 60 * MINUTE;
const RULES = [['old', false], ['new', true]];
const para = (id, value) => ({ id, type: 'paragraph', content: [{ type: 'text', value }] });
const words = doc => doc?.blocks.map(b => b.content[0].value);
const weighted = tag => ({ tag, strength: 80, rationale: `the paper is about ${tag}` });
const paper = (title, tags, ...lines) => ({ title, description: 'A plan for the family trip north.', style: 'article', tags: tags.map(weighted), blocks: lines.map((line, i) => para('p' + (i + 1), line)) });
const isTagWrite = r => r.method === 'POST' && /(^|\/)v1\/data\/mutate\//.test(r.path);
const tagWrites = (server, from = 0) => server.requests.slice(from).filter(isTagWrite).map(r => r.body.mutations.map(m => { const [verb, value] = Object.entries(m)[0]; return `${verb} ${value._id ?? value.id}`; }));
function edit(server, type, id, change) {
  const { _id, _type, _rev, _updatedAt, body, preview, main_tag, rev, ...fields } = server.get(type, id);
  server.put(type, id, change(structuredClone(fields)));
}

async function setup(t, approval) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bd-sync-approval-'));
  const cloudServer = await startFakeBarkpark({ workspace: 'acme', project: 'notes', token: 'cloud-token', derive: true, approval });
  const localServer = await startFakeBarkpark({ workspace: 'default', project: 'default', token: 'local-token', projectId: 'local', derive: true, approval });
  t.after(async () => { await cloudServer.close(); await localServer.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const store = createStore(path.join(root, 'profile'));
  // Runs once, just before the next tag write leaves for that side: another writer getting there first.
  const race = { cloud: null, local: null };
  const racing = side => async (url, request) => {
    if (race[side] && request.method === 'POST' && /\/v1\/data\/mutate\//.test(url)) { const first = race[side]; race[side] = null; first(); }
    return fetch(url, request);
  };
  const cloud = cloudTarget({ server: cloudServer.url, token: cloudServer.token, workspace: 'acme', project: 'notes', dataset: 'production' }, racing('cloud'));
  const local = localTarget({ server: localServer.url, token: localServer.token, workspace: 'default', project: 'default', dataset: 'production', assertOwned: async () => true }, racing('local'));
  let clock = 1_000_000_000;
  return {
    cloudServer, localServer, race,
    async run(ms = MINUTE) { clock += ms; const result = await syncOnce({ store, profileId: PROFILE, cloud, local, now: () => clock }); assert.equal(result.status, 'synced', JSON.stringify(result.error)); return result; },
    state: () => JSON.parse(fs.readFileSync(store.filePath(stateName(PROFILE, cloud.scope)), 'utf8')),
    status: () => syncStatus({ store, profileId: PROFILE, scope: cloud.scope }),
    conflict: () => findConflict({ store, profileId: PROFILE, scope: cloud.scope }, 'paper', 'trip'),
    resolve: (key, choice) => resolveConflict({ store, profileId: PROFILE, cloud, local, key, choice, now: () => clock }),
  };
}

for (const [rules, approval] of RULES) {
  test(`${rules} rules: a new paper and its new tag reach the cloud; the tag goes as exactly [create, publish]`, async t => {
    const env = await setup(t, approval);
    env.localServer.put('tag', 'travel', { title: 'Travel and trips' });
    env.localServer.put('paper', 'trip', paper('Road trip', ['travel'], 'Pack', 'Drive'));
    const result = await env.run();
    assert.deepEqual(result.refused, []);
    assert.deepEqual(words(env.cloudServer.get('paper', 'trip')), ['Pack', 'Drive']);
    assert.equal(env.cloudServer.get('tag', 'travel').title, 'Travel and trips');
    assert.deepEqual(tagWrites(env.cloudServer), [['create travel', 'publish travel']]);
    assert.deepEqual([env.state().held, env.status().unpublished], [{}, []]);
  });

  test(`${rules} rules: a tag made by hand here reaches the cloud, and a cloud paper with its tag reaches this computer`, async t => {
    const env = await setup(t, approval);
    env.localServer.put('tag', 'garden', { title: 'Garden work' });
    env.cloudServer.put('tag', 'kitchen', { title: 'Kitchen' });
    env.cloudServer.put('paper', 'repairs', paper('Repairs', ['kitchen'], 'Fix the tap'));
    await env.run();
    assert.equal(env.cloudServer.get('tag', 'garden').title, 'Garden work');
    assert.equal(env.localServer.get('tag', 'kitchen').title, 'Kitchen');
    assert.deepEqual(words(env.localServer.get('paper', 'repairs')), ['Fix the tap']);
    assert.deepEqual(env.state().held, {});
  });

  test(`${rules} rules: a tag the cloud already has is never published again`, async t => {
    const env = await setup(t, approval);
    for (const server of [env.cloudServer, env.localServer]) server.put('tag', 'travel', { title: 'Travel' });
    env.localServer.put('paper', 'trip', paper('Road trip', ['travel'], 'Pack'));
    const rev = env.cloudServer.get('tag', 'travel')._rev;
    await env.run();
    assert.ok(env.cloudServer.get('paper', 'trip'));
    assert.deepEqual([tagWrites(env.cloudServer), tagWrites(env.localServer)], [[], []]);
    assert.equal(env.cloudServer.get('tag', 'travel')._rev, rev);
  });

  test(`${rules} rules: a tag renamed in the cloud is renamed here, without a publish`, async t => {
    const env = await setup(t, approval);
    env.cloudServer.put('tag', 'travel', { title: 'Travel' });
    await env.run();
    edit(env.cloudServer, 'tag', 'travel', f => ({ ...f, title: 'Travel and trips' }));
    const mark = env.localServer.requests.length;
    await env.run();
    assert.equal(env.localServer.get('tag', 'travel').title, 'Travel and trips');
    assert.deepEqual(tagWrites(env.localServer, mark), []);
    assert.deepEqual(env.state().held, {});
  });

  test(`${rules} rules: someone registering the same tag at the same moment is fine; the paper goes up`, async t => {
    const env = await setup(t, approval);
    env.localServer.put('paper', 'trip', paper('Road trip', ['travel'], 'Pack'));
    env.race.cloud = () => env.cloudServer.put('tag', 'travel', { title: 'travel' });
    const result = await env.run();
    assert.equal(env.race.cloud, null, 'the race was played');
    assert.deepEqual(result.refused, []);
    assert.ok(env.cloudServer.get('paper', 'trip'));
    assert.equal(env.cloudServer.get('tag', 'travel').title, 'travel');
    assert.equal(env.cloudServer.get('tag', 'drafts.travel'), null, 'nothing is left unpublished');
  });

  test(`${rules} rules: the cloud's own unpublished tag draft syncs here as a draft and stops nothing`, async t => {
    const env = await setup(t, approval);
    env.cloudServer.put('tag', 'drafts.someday', { title: 'Someday' });
    env.cloudServer.put('tag', 'travel', { title: 'Travel' });
    env.cloudServer.put('paper', 'trip', paper('Road trip', ['travel'], 'Pack'));
    await env.run();
    assert.equal(env.localServer.get('tag', 'drafts.someday').title, 'Someday');
    assert.equal(env.localServer.get('tag', 'someday'), null, 'a draft is never published by sync');
    assert.ok(env.localServer.get('paper', 'trip'));
  });

  test(`${rules} rules: the library switch registers its tag once, accepts one made meanwhile, and names a draft it cannot publish`, async t => {
    const server = await startFakeBarkpark({ workspace: 'default', project: 'default', approval });
    t.after(() => server.close());
    const target = { server: server.url, token: server.token, dataset: 'production' };
    await migration.ensureMigratedTag(target);
    assert.equal(server.get('tag', 'migrated').title, 'Migrated');
    await migration.ensureMigratedTag(target);
    assert.deepEqual(tagWrites(server), [['create migrated', 'publish migrated']], 'the second time it is only read');

    server.remove('tag', 'migrated');
    let raced = false;
    await migration.ensureMigratedTag(target, async (url, request) => { if (request.method === 'POST' && !raced) { raced = true; server.put('tag', 'migrated', { title: 'Migrated' }); } return fetch(url, request); });
    assert.ok(raced && server.get('tag', 'migrated'));

    server.remove('tag', 'migrated');
    server.put('tag', 'drafts.migrated', { title: 'My own words' });
    if (!approval) { await migration.ensureMigratedTag(target); assert.equal(server.get('tag', 'migrated').title, 'My own words'); return; }
    await assert.rejects(migration.ensureMigratedTag(target), error => error.code === 'switch_tag' && /“migrated”.*unpublished draft.*[Rr]eview/.test(error.message));
    assert.equal(server.get('tag', 'drafts.migrated').title, 'My own words', 'the draft is left as it was');
  });
}

test('old rules: a leftover tag draft in the cloud is published as it stands, and the paper goes up', async t => {
  const env = await setup(t, false);
  env.cloudServer.put('tag', 'drafts.travel', { title: 'Words someone wrote' });
  env.localServer.put('paper', 'trip', paper('Road trip', ['travel'], 'Pack'));
  const result = await env.run();
  assert.deepEqual(result.refused, []);
  assert.ok(env.cloudServer.get('paper', 'trip'));
  assert.equal(env.cloudServer.get('tag', 'travel').title, 'Words someone wrote');
});

test('new rules: two tags, one refused: the other tag and every other note sync; the note that uses the refused one waits, named with its tag', async t => {
  const env = await setup(t, true);
  env.cloudServer.put('tag', 'drafts.travel', { title: 'Words someone wrote' });
  env.localServer.put('tag', 'garden', { title: 'Garden' });
  env.localServer.put('tag', 'travel', { title: 'Travel' });
  env.localServer.put('paper', 'trip', paper('Road trip', ['travel', 'packing'], 'Pack', 'Drive'));
  env.localServer.put('paper', 'beds', paper('Garden beds', ['garden'], 'Dig'));
  env.localServer.put('note', 'zebra', { title: 'Zebra', blocks: [para('z1', 'Last in the queue')] });
  await env.run();
  for (const [type, id] of [['tag', 'garden'], ['tag', 'packing'], ['paper', 'beds'], ['note', 'zebra']]) assert.ok(env.cloudServer.get(type, id), `${type} ${id} reached the cloud`);
  assert.equal(env.cloudServer.get('paper', 'trip'), null);
  assert.deepEqual(words(env.localServer.get('paper', 'trip')), ['Pack', 'Drive'], 'the note is kept here');
  assert.equal(env.cloudServer.get('tag', 'drafts.travel').title, 'Words someone wrote', 'the draft in the cloud is not touched');
  assert.equal(env.cloudServer.get('tag', 'travel'), null, 'the approval is not worked around');
  assert.deepEqual(env.status().unpublished, [
    { type: 'paper', docId: 'trip', title: 'Road trip', tags: ['travel'] },
    { type: 'tag', docId: 'travel', title: 'Travel', tags: ['travel'] },
  ]);

  // No loop: quiet for the hour, still named, then one more try.
  const mark = env.cloudServer.requests.length;
  for (let i = 0; i < 3; i++) await env.run();
  assert.deepEqual(env.cloudServer.requests.slice(mark).filter(r => r.method === 'POST'), []);
  assert.equal(env.status().unpublished.length, 2);
  await env.run(HOUR);
  assert.ok(tagWrites(env.cloudServer, mark).length > 0, 'tried again after an hour');
  assert.equal(env.cloudServer.get('paper', 'trip'), null);

  // Someone reviews and publishes the tag: the next run sends the note, without waiting out the hour.
  env.cloudServer.remove('tag', 'drafts.travel');
  env.cloudServer.put('tag', 'travel', { title: 'Travel' });
  await env.run();
  assert.deepEqual(words(env.cloudServer.get('paper', 'trip')), ['Pack', 'Drive']);
  assert.deepEqual([env.state().held, env.status().unpublished], [{}, []]);
});

test('new rules: an edited note with a refused tag: the edit waits whole, later runs are quiet, and it goes up with its tag', async t => {
  const env = await setup(t, true);
  env.cloudServer.put('tag', 'planning', { title: 'Planning' });
  env.cloudServer.put('paper', 'trip', paper('Road trip', ['planning'], 'Pack'));
  await env.run();
  env.cloudServer.put('tag', 'drafts.travel', { title: 'Unreviewed' });
  edit(env.localServer, 'paper', 'trip', f => ({ ...f, tags: [weighted('travel'), ...f.tags], blocks: [para('p1', 'Pack the tent')] }));
  await env.run();
  assert.deepEqual(words(env.cloudServer.get('paper', 'trip')), ['Pack']);
  assert.deepEqual(words(env.localServer.get('paper', 'trip')), ['Pack the tent'], 'the words are kept here');
  assert.deepEqual(env.status().unpublished.map(d => [d.docId, d.tags]), [['trip', ['travel']]]);
  const mark = env.cloudServer.requests.length;
  for (let i = 0; i < 3; i++) await env.run();
  assert.deepEqual(env.cloudServer.requests.slice(mark).filter(r => r.method === 'POST'), []);
  assert.deepEqual(env.status().unpublished.map(d => [d.docId, d.tags]), [['trip', ['travel']]]);
  assert.deepEqual(env.localServer.get('paper', 'trip').tags.map(x => x.tag), ['travel', 'planning'], 'the tag stays on the note here');
  env.cloudServer.remove('tag', 'drafts.travel');
  env.cloudServer.put('tag', 'travel', { title: 'Travel' });
  await env.run();
  assert.deepEqual(words(env.cloudServer.get('paper', 'trip')), ['Pack the tent']);
  assert.deepEqual(env.cloudServer.get('paper', 'trip').tags.map(x => x.tag), ['travel', 'planning']);
  assert.deepEqual(env.state().held, {});
});

test('new rules: this computer refuses a tag a new cloud note uses: the rest arrives, the note is named and arrives once the tag is published', async t => {
  const env = await setup(t, true);
  env.localServer.put('tag', 'drafts.travel', { title: 'Unreviewed here' });
  env.cloudServer.put('tag', 'garden', { title: 'Garden' });
  env.cloudServer.put('paper', 'trip', paper('Road trip', ['travel'], 'Pack'));
  env.cloudServer.put('paper', 'beds', paper('Garden beds', ['garden'], 'Dig'));
  await env.run();
  assert.ok(env.localServer.get('paper', 'beds'));
  assert.equal(env.localServer.get('paper', 'trip'), null);
  assert.deepEqual(env.status().unpublished, [{ type: 'paper', docId: 'trip', title: 'Road trip', tags: ['travel'] }]);
  const mark = env.localServer.requests.length;
  for (let i = 0; i < 3; i++) await env.run();
  assert.deepEqual(tagWrites(env.localServer, mark), []);
  assert.ok(env.cloudServer.get('paper', 'trip'), 'not taken for a delete');
  env.localServer.remove('tag', 'drafts.travel');
  env.localServer.put('tag', 'travel', { title: 'Travel' });
  await env.run(HOUR);
  assert.deepEqual(words(env.localServer.get('paper', 'trip')), ['Pack']);
  assert.deepEqual(env.status().unpublished, []);
});

test('new rules: this computer refuses a tag added to a synced cloud note: sync goes on, stays quiet, and nothing is sent back over the cloud copy', async t => {
  const env = await setup(t, true);
  env.cloudServer.put('tag', 'planning', { title: 'Planning' });
  env.cloudServer.put('paper', 'trip', paper('Road trip', ['planning'], 'Pack'));
  await env.run();
  env.localServer.put('tag', 'drafts.travel', { title: 'Unreviewed here' });
  edit(env.cloudServer, 'paper', 'trip', f => ({ ...f, tags: [weighted('travel'), ...f.tags], blocks: [para('p1', 'Pack the tent')] }));
  const rev = env.cloudServer.get('paper', 'trip')._rev, before = env.localServer.requests.length;
  await env.run();
  assert.equal(tagWrites(env.localServer, before).flat().filter(w => w === 'create travel').length, 1, 'tried once, not again by the push');
  env.localServer.put('note', 'later', { title: 'Later', blocks: [para('l1', 'Still syncing')] });
  await env.run();
  assert.ok(env.cloudServer.get('note', 'later'));
  assert.deepEqual(words(env.localServer.get('paper', 'trip')), ['Pack'], 'the edit waits whole');
  assert.equal(env.cloudServer.get('paper', 'trip')._rev, rev, 'the cloud copy is untouched');
  assert.deepEqual(env.status().unpublished.map(d => [d.docId, d.tags]), [['trip', ['travel']]]);
  const mark = env.localServer.requests.length;
  for (let i = 0; i < 3; i++) await env.run();
  assert.deepEqual(env.localServer.requests.slice(mark).filter(r => r.method === 'POST'), []);
  env.localServer.remove('tag', 'drafts.travel');
  env.localServer.put('tag', 'travel', { title: 'Travel' });
  await env.run(HOUR);
  assert.deepEqual(words(env.localServer.get('paper', 'trip')), ['Pack the tent']);
  assert.deepEqual(env.localServer.get('paper', 'trip').tags.map(x => x.tag), ['travel', 'planning']);
  assert.deepEqual(env.status().unpublished, []);
});

test('new rules: a new note that waits for a tag is deleted here: the status forgets it', async t => {
  const env = await setup(t, true);
  env.cloudServer.put('tag', 'drafts.travel', { title: 'Unreviewed' });
  env.localServer.put('paper', 'trip', paper('Road trip', ['travel'], 'Pack'));
  await env.run();
  assert.deepEqual(env.status().unpublished.map(d => d.docId), ['trip']);
  env.localServer.remove('paper', 'trip');
  await env.run();
  assert.deepEqual([env.state().held, env.status().unpublished, env.status().waiting], [{}, [], 0]);
});

test('new rules: a waiting note is deleted here while the cloud has its own by that name: the cloud note arrives', async t => {
  const env = await setup(t, true);
  env.cloudServer.put('tag', 'planning', { title: 'Planning' });
  env.cloudServer.put('tag', 'drafts.travel', { title: 'Unreviewed' });
  env.cloudServer.put('paper', 'trip', paper('Their trip', ['planning'], 'Theirs'));
  env.localServer.put('paper', 'trip', paper('Road trip', ['travel'], 'Mine'));
  await env.run();
  assert.deepEqual(env.status().unpublished.map(d => d.docId), ['trip']);
  env.localServer.remove('paper', 'trip');
  await env.run();
  await env.run();
  assert.deepEqual(words(env.localServer.get('paper', 'trip')), ['Theirs']);
  assert.deepEqual([env.state().held, env.status().unpublished], [{}, []]);
});

test('new rules: a note with one tag that waits for a review and one refused for another reason names only the first', async t => {
  const env = await setup(t, true);
  env.cloudServer.put('tag', 'drafts.travel', { title: 'Unreviewed' });
  env.cloudServer.refuseWrites('broken', 422, 'validation_failed');
  env.localServer.put('paper', 'trip', paper('Road trip', ['broken', 'travel'], 'Pack'));
  await env.run();
  assert.deepEqual(env.status().unpublished, [{ type: 'paper', docId: 'trip', title: 'Road trip', tags: ['travel'] }]);
});

test('the conflict card says in words that a tag needs a review', () => {
  const said = plainError(Object.assign(new Error('Barkpark answered 428'), { code: 'sync_http', status: 428, serverCode: 'publish_approval_required', tags: ['travel'] }));
  assert.equal(said.code, 'unpublished');
  assert.match(said.message, /“travel”.*review/);
});

// One author who writes on while the note waits for its tag: `from` is where they write, `to` is where the tag waits.
for (const [name, from, to] of [['here', 'localServer', 'cloudServer'], ['in the cloud', 'cloudServer', 'localServer']]) {
  const waiting = async t => {
    const env = await setup(t, true);
    env.cloudServer.put('tag', 'planning', { title: 'Planning' });
    env.cloudServer.put('paper', 'trip', paper('Road trip', ['planning'], 'Pack'));
    await env.run();
    env[to].put('tag', 'drafts.travel', { title: 'Unreviewed' });
    edit(env[from], 'paper', 'trip', f => ({ ...f, tags: [weighted('travel'), ...f.tags], blocks: [para('p1', 'Pack the tent')] }));
    await env.run();
    assert.deepEqual(env.status().unpublished.map(d => d.docId), ['trip']);
    const publish = () => { env[to].remove('tag', 'drafts.travel'); env[to].put('tag', 'travel', { title: 'Travel' }); };
    const arrived = async lines => {
      await env.run(HOUR);
      for (const server of [env.cloudServer, env.localServer]) {
        assert.deepEqual(words(server.get('paper', 'trip')), lines);
        assert.deepEqual(server.get('paper', 'trip').tags.map(x => x.tag), ['travel', 'planning']);
      }
      assert.deepEqual([env.state().held, env.status().conflicts], [{}, []]);
    };
    return { env, publish, arrived };
  };
  for (const [what, lines] of [['the same paragraph', ['Pack the tent and the stove']], ['a new paragraph', ['Pack the tent', 'Bring the stove']]]) {
    test(`written ${name}, then ${what} while it waits: no conflict, and everything arrives with the tag`, async t => {
      const { env, publish, arrived } = await waiting(t);
      edit(env[from], 'paper', 'trip', f => ({ ...f, blocks: lines.map((line, i) => para('p' + (i + 1), line)) }));
      await env.run();
      assert.deepEqual(env.status().conflicts, []);
      assert.deepEqual(env.status().unpublished.map(d => d.docId), ['trip'], 'still waiting for the tag');
      publish();
      await arrived(lines);
    });
    test(`written ${name}, the tag is published, then ${what}: no conflict, and everything arrives`, async t => {
      const { env, publish, arrived } = await waiting(t);
      publish();
      edit(env[from], 'paper', 'trip', f => ({ ...f, blocks: lines.map((line, i) => para('p' + (i + 1), line)) }));
      await arrived(lines);
    });
  }
  test(`written ${name} and deleted there while it waits: it is deleted on the other side too, without a conflict`, async t => {
    const { env } = await waiting(t);
    env[from].remove('paper', 'trip');
    await env.run(HOUR);
    assert.deepEqual([env.status().conflicts, env[to].get('paper', 'trip')], [[], null]);
  });
}

// Every way one note can be written while a tag on it waits: who writes, who adds the tag, on which side the draft
// is, in which paragraph, how many edits, and whether sync runs between them. Each edit adds one word of its own.
const WAITING = [];
for (const draft of ['cloud', 'here']) for (const pace of ['together', 'apart']) {
  for (const tagger of ['here', 'cloud']) for (const place of ['same', 'other']) {
    const other = tagger === 'here' ? 'cloud' : 'here', second = place === 'same' ? 'p1' : 'p2';
    // An edit is [side, paragraph]; the first one also adds the tag.
    const alone = [[tagger, 'p1'], [tagger, second]];
    if (place === 'same') WAITING.push({ draft, pace, edits: [alone[0]] });
    WAITING.push({ draft, pace, edits: alone });
    for (const twice of ['nobody', 'the tagger', 'the other', 'both']) {
      const edits = [[tagger, 'p1'], [other, second]];
      if (twice === 'the tagger' || twice === 'both') edits.push([tagger, 'p1']);
      if (twice === 'the other' || twice === 'both') edits.push([other, second]);
      WAITING.push({ draft, pace, edits, shared: place === 'same' });
    }
  }
}
const rowName = ({ draft, pace, edits }) => `draft ${draft}, ${pace}: ${edits.map(([side, block], i) => `${side} ${block}${i ? '' : ' +tag'}`).join(', ')}`;

// Writes one row, publishes the tag, and settles a conflict with `choice`. Answers what went wrong, or null.
async function writeWhileWaiting(t, approval, { draft, pace, edits, shared }, choice) {
  const env = await setup(t, approval), at = side => (side === 'here' ? env.localServer : env.cloudServer), written = [];
  const everywhere = () => JSON.stringify([env.cloudServer.get('paper', 'trip'), env.localServer.get('paper', 'trip')]);
  const key = JSON.stringify(['paper', 'trip']), shownThenGone = new Set();
  const settle = async () => {
    if (!env.status().conflicts.length) return;
    const before = everywhere(), card = JSON.stringify(env.conflict());
    try { await env.resolve(key, choice); } catch { /* refused while the tag waits, or the note moved: the card stays */ }
    const after = everywhere();
    for (const word of written) if (before.includes(word) && !after.includes(word)) { if (!card.includes(word)) throw new Error(`"${choice}" removed ${word}, which the card did not show`); shownThenGone.add(word); }
  };
  const check = when => {
    const gone = written.filter(word => !shownThenGone.has(word) && !everywhere().includes(word));
    if (gone.length) throw new Error(`${when}: ${gone} lost`);
    if (!shared && env.status().conflicts.length) throw new Error(`${when}: a conflict, though nobody else wrote in that paragraph (${env.status().conflicts.map(c => `${c.type} ${c.docId} ${c.reason}`)})`);
  };
  try {
    env.cloudServer.put('tag', 'planning', { title: 'Planning' });
    env.cloudServer.put('paper', 'trip', paper('Road trip', ['planning'], 'Pack', 'Drive', 'Swim'));
    await env.run();
    at(draft).put('tag', 'drafts.travel', { title: 'travel' });
    for (const [i, [side, block]] of edits.entries()) {
      const word = `${side}${i}`; written.push(word);
      edit(at(side), 'paper', 'trip', f => ({ ...f, tags: i ? f.tags : [weighted('travel'), ...f.tags], blocks: f.blocks.map(b => (b.id === block ? para(b.id, `${b.content[0].value} ${word}`) : b)) }));
      if (pace === 'apart') { await env.run(); check(`after edit ${i + 1}`); }
    }
    await env.run(); await env.run();
    check('waiting');
    await settle(); check('a choice while it waits');
    if (!at(draft).get('tag', 'travel')) { at(draft).remove('tag', 'drafts.travel'); at(draft).put('tag', 'travel', { title: 'travel' }); }
    for (let i = 0; i < 4; i++) { await env.run(HOUR); check('published'); await settle(); }
    const [cloud, here] = [env.cloudServer, env.localServer].map(server => server.get('paper', 'trip'));
    if (String(words(here)) !== String(words(cloud))) throw new Error(`different words: here ${words(here)}, cloud ${words(cloud)}`);
    if (env.status().conflicts.length || Object.keys(env.state().held).length) throw new Error('left: ' + JSON.stringify([env.status().conflicts.map(c => [c.type, c.docId, c.reason]), Object.values(env.state().held).map(h => [h.docId, h.reason, h.serverCode])]));
    for (const word of written) if (!shownThenGone.has(word)) assert.ok(words(cloud).join(' ').includes(word), `${word} arrived`);
    if (!shownThenGone.size) assert.ok(cloud.tags.some(x => x.tag === 'travel') && here.tags.some(x => x.tag === 'travel'), 'the tag arrived');
    return null;
  } catch (error) { return error.message.split('\n')[0]; }
}

for (const [rules, approval] of RULES) test(`${rules} rules: a note written while its tag waits: no conflict with one's own words, and no choice removes words the card does not show (${WAITING.length} ways)`, async t => {
  const wrong = [];
  for (const row of WAITING) for (const choice of row.shared ? ['mine', 'theirs'] : ['mine']) {
    const said = await writeWhileWaiting(t, approval, row, choice);
    if (said) wrong.push(`${rowName(row)}${row.shared ? ` (${choice})` : ''}: ${said}`);
  }
  assert.deepEqual(wrong, []);
});
