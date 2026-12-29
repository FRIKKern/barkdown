import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { tempFolder } from './lib/temp-folder.mjs';
const require = createRequire(import.meta.url);
const { createPreparationForeground } = require('../main/preparation-foreground');
const { createPreparationBridge } = require('../main/preparation-bridge');
const { createStore } = require('../main/store');
const { createPaperDraftStore } = require('../main/paper-draft-store');
const { createUnsavedWords } = require('../main/paper-unsaved');
const deferred = () => { let resolve; const promise = new Promise(r => resolve = r); return { promise, resolve }; };
const turn = () => new Promise(r => setImmediate(r));
function fixture(over = {}) {
  let phase = 'open', owner = { profileId: 'a', generation: 'one' };
  const foreground = createPreparationForeground({ isClosed: id => id === 'a' && phase !== 'open' });
  const wc = new EventEmitter(), sent = [], writes = [];
  wc.isDestroyed = () => false; wc.send = (channel, request) => sent.push(request);
  const bridge = createPreparationBridge({ foreground, webContents: () => wc, writerState: () => ({ phase }),
    profiles: { view: () => ({ ...owner }), validate: captured => { assert.deepEqual(captured, owner); }, save: (captured, snapshot) => writes.push({ captured, snapshot }) },
    draftsFor: profileId => ({ retain: (token, draft) => writes.push({ profileId, token, draft }) }), unsavedFor: () => ({ follow: () => false }), ...over,
  });
  return { foreground, bridge, wc, sent, writes, phase: v => phase = v, owner: v => owner = v };
}
test('foreground cut drains admitted work, rejects new mutations and leaves B usable', async () => {
  const f = fixture(), gate = deferred(); let finished = false;
  const old = f.foreground.run('a', 'files:write', () => gate.promise);
  f.foreground.close('a');
  for (const channel of ['files:write', 'settings:set', 'state:save', 'term:start', 'term:input', 'unclassified:new']) {
    assert.throws(() => f.foreground.run('a', channel, () => assert.fail('admitted')), /preparing/);
  }
  assert.equal(await f.foreground.run('a', 'files:read', () => 'read'), 'read');
  // The library switch operates on the prepared profile by design (C083) and is not drained with foreground work.
  assert.equal(await f.foreground.run('a', 'migration:switch', () => 'switched'), 'switched');
  // So does installing an update: Settings › About prepares the profile, then asks to install (its copy comes from it).
  assert.equal(await f.foreground.run('a', 'updates:install', () => 'installing'), 'installing');
  assert.equal(await f.foreground.run('b', 'files:write', () => 'other'), 'other');
  const drain = f.foreground.drain('a').then(() => finished = true);
  await turn(); assert.equal(finished, false);
  gate.resolve(); await old; await drain; assert.equal(finished, true);
  f.foreground.release('a'); f.phase('quiescing');
  assert.throws(() => f.foreground.run('a', 'state:save', () => {}), /preparing/);
});
test('capture waits for existing IPC; only its live owner ticket can retain/save', async () => {
  const f = fixture(), gate = deferred();
  const old = f.foreground.run('a', 'state:save', () => gate.promise);
  const pending = f.bridge.freeze('a', { writerOpen: true });
  await turn(); assert.equal(f.sent.length, 0);
  gate.resolve(); await old; await turn();
  const request = f.sent[0]; assert.equal(request.method, 'capture');
  f.bridge.retain({ id: request.id, token: 'paper-capability', draft: { title: 'unsaved' } });
  f.bridge.saveView({ id: request.id, snapshot: { draft: 'unsent' } });
  assert.equal(f.writes[0].profileId, 'a'); assert.equal(f.writes[1].captured.generation, 'one');
  f.bridge.reply({ id: request.id, value: { profileId: 'a', sessionId: 'session', draftKeys: [] } });
  const held = await pending;
  assert.throws(() => f.bridge.retain({ id: request.id }), /stale/);
  const checking = held.assertCurrent(); await turn();
  assert.throws(() => f.bridge.saveView({ id: f.sent[1].id }), /stale/);
  f.bridge.reply({ id: f.sent[1].id, value: true }); assert.equal(await checking, true);
  f.phase('quiescing'); await assert.rejects(held.release(), /closed/);
  assert.equal(f.sent.length, 2, 'closed writer never sends a renderer thaw');
  assert.throws(() => f.foreground.run('a', 'state:save', () => {}), /preparing/);
});
test('foreign generations cannot use a ticket; window loss rejects and removes listeners', async () => {
  const f = fixture(), pending = f.bridge.freeze('a', { writerOpen: true });
  await turn(); f.owner({ profileId: 'b', generation: 'two' });
  assert.throws(() => f.bridge.saveView({ id: f.sent[0].id, snapshot: {} }));
  f.wc.emit('destroyed'); await assert.rejects(pending, /window changed/);
  assert.equal(f.wc.listenerCount('render-process-gone'), 0);
  assert.throws(() => f.bridge.reply({ id: f.sent[0].id, value: true }), /stale/);
});
test('successful release waits for renderer acknowledgement', async () => {
  const f = fixture(), pending = f.bridge.freeze('a', { writerOpen: true });
  await turn(); f.bridge.reply({ id: f.sent[0].id, value: { profileId: 'a', sessionId: 'held', draftKeys: [] } });
  const held = await pending, releasing = held.release(); await turn();
  assert.throws(() => f.foreground.run('a', 'state:save', () => {}), /preparing/);
  f.bridge.reply({ id: f.sent[1].id, value: true }); await releasing;
  assert.equal(await f.foreground.run('a', 'state:save', () => 'allowed'), 'allowed');
});
test('renderer refusal leaves open writers editable and preserves the original error', async () => {
  const f = fixture(), pending = f.bridge.freeze('a', { writerOpen: true });
  await turn(); f.bridge.reply({ id: f.sent[0].id, error: 'Finish composing text' });
  await assert.rejects(pending, /Finish composing/);
  assert.equal(await f.foreground.run('a', 'state:save', () => 'allowed'), 'allowed');
});
test('an update asks the window whether everything is saved without holding anything', async () => {
  const f = fixture(), asked = f.bridge.check('a'); await turn();
  assert.equal(f.sent[0].method, 'check'); assert.equal(await f.foreground.run('a', 'files:write', () => 'open'), 'open');
  f.bridge.reply({ id: f.sent[0].id, error: 'A note is not saved yet.' }); await assert.rejects(asked, /not saved yet/);
});

// The real draft store and the real held words of two profiles, on disk. `restart`: nothing is left of the app but the disk.
const paperOwner = 'b'.repeat(64), text = value => [{ id: 'p1', type: 'paragraph', content: [{ type: 'text', value }] }];
function disk() {
  const roots = { a: tempFolder('bd-held-a-'), b: tempFolder('bd-held-b-') }, live = new Map();
  const drafts = id => { if (!live.has(id)) live.set(id, createPaperDraftStore({ store: createStore(roots[id], { create: false }), profileId: id })); return live.get(id); };
  const unsaved = id => createUnsavedWords({ store: createStore(roots[id], { create: false }), profileId: id, readDraft: key => drafts(id).read(key), retain: ({ draft, ...note }) => drafts(id).retain(drafts(id).open(note), draft) });
  return { drafts, unsaved, restart: () => live.clear(), read: key => drafts('a').read(key).content.draft.snapshot.blocks[0].content[0].value };
}
const note = { id: 'trip', paperOwner }, draftOf = (sessionId, inputVersion, words) => ({ sessionId, inputVersion, baseRevision: 1, title: 'Trip', snapshot: { mode: 'rich', blocks: text(words) } });
async function prepared(d, tries, over = {}) {
  const f = fixture({ draftsFor: d.drafts, unsavedFor: d.unsaved, ...over }), pending = f.bridge.freeze('a', { writerOpen: true }); await turn();
  const receipts = tries.map(([draft, on, of = note]) => f.bridge.retain({ id: f.sent[0].id, token: d.drafts('a').open(of), draft, on }));
  f.bridge.reply({ id: f.sent[0].id, value: { profileId: 'a', sessionId: 'window', draftKeys: receipts.map(r => r.key) } }); await pending; return receipts;
}
const hold = (d, draft, { profile = 'a', id = 'trip' } = {}) => d.unsaved(profile).hold({ ...note, id, run: 1, draft, blocks: text('as saved'), title: 'Trip' });
test('words held, written on and prepared are one draft after a restart, and it is the newest', async () => {
  const d = disk(), session = crypto.randomUUID(); hold(d, draftOf(session, 2, 'first'));
  const [{ key }] = await prepared(d, [[draftOf(session, 9, 'first LAST'), { blocks: text('saved since'), title: 'Trip' }]]); d.restart();
  const found = d.unsaved('a').find({ ...note, run: 2 });
  assert.deepEqual(d.drafts('a').list().map(draft => [draft.key, draft.inputVersion]), [[key, 9]]);
  assert.deepEqual(found.map(marker => marker.key), [key]); assert.equal(d.read(key), 'first LAST');
  assert.deepEqual(found[0].blocks, text('saved since'), 'compared with what the newest words were written on');
  assert.equal(d.unsaved('a').find({ ...note, run: 3 }).length, 1, 'and once only');
});
test('what the words were written on is not given: it is not taken from the older ones', async () => {
  const d = disk(), session = crypto.randomUUID(); hold(d, draftOf(session, 2, 'first')); await prepared(d, [[draftOf(session, 9, 'first LAST')]]); d.restart();
  assert.equal('blocks' in d.unsaved('a').find({ ...note, run: 2 })[0], false);
});
test('stopped between the draft and the held words, or the second cannot be written: both are there', async () => {
  const d = disk(), session = crypto.randomUUID(), order = []; hold(d, draftOf(session, 2, 'first'));
  const [{ key }] = await prepared(d, [[draftOf(session, 9, 'first LAST')]], { unsavedFor: () => ({ follow() { order.push(d.drafts('a').list().map(draft => draft.inputVersion)); throw new Error('the disk is full'); } }) });
  assert.deepEqual(order, [[9]], 'the newer words are on disk before the older ones are touched'); d.restart();
  const [older] = d.unsaved('a').find({ ...note, run: 2 }); assert.equal(d.read(older.key), 'first'); assert.equal(d.read(key), 'first LAST');
});
test('a draft that cannot be kept leaves the held words as they are', async () => {
  const d = disk(), session = crypto.randomUUID(); hold(d, draftOf(session, 2, 'first'));
  await assert.rejects(prepared(d, [[{ ...draftOf(session, 9, 'first LAST'), title: null }]]), /revision is invalid/); d.restart();
  assert.deepEqual(d.unsaved('a').find({ ...note, run: 2 }).map(marker => d.read(marker.key)), ['first']);
});
test('an older draft that comes after a newer one takes nothing from it', async () => {
  const d = disk(), session = crypto.randomUUID(); hold(d, draftOf(session, 2, 'first'));
  const [{ key }] = await prepared(d, [[draftOf(session, 9, 'first LAST')], [draftOf(session, 5, 'first LA')]]); d.restart();
  assert.deepEqual(d.unsaved('a').find({ ...note, run: 2 }).map(marker => marker.key), [key]);
});
test('another tab, another note in the same tab and another profile keep their held words', async () => {
  const d = disk(), [one, two, three] = [1, 2, 3].map(() => crypto.randomUUID());
  hold(d, draftOf(one, 2, 'first')); hold(d, draftOf(two, 3, 'OTHER TAB')); hold(d, draftOf(three, 2, 'OTHER NOTE'), { id: 'left' }); hold(d, draftOf(one, 2, 'OTHER PROFILE'), { profile: 'b' });
  await prepared(d, [[draftOf(one, 9, 'first LAST')], [draftOf(three, 9, 'new note')]]); d.restart();
  assert.deepEqual(d.unsaved('a').find({ ...note, run: 2 }).map(marker => d.read(marker.key)).sort(), ['OTHER TAB', 'first LAST']);
  assert.deepEqual(d.unsaved('a').find({ ...note, id: 'left', run: 2 }).map(marker => d.read(marker.key)), ['OTHER NOTE']);
  d.unsaved('b').find({ ...note, run: 2 }); assert.deepEqual(d.drafts('b').list().map(draft => d.drafts('b').read(draft.key).content.draft.snapshot.blocks), [text('OTHER PROFILE')]);
});
test('a tab that had nothing held gets nothing held', async () => {
  const d = disk(); await prepared(d, [[draftOf(crypto.randomUUID(), 9, 'first LAST')]]); d.restart(); assert.deepEqual(d.unsaved('a').find({ ...note, run: 2 }), []);
});
