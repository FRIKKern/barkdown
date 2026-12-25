import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { installProfilePreparation } from '../renderer/src/profile-preparation.js';
const deferred = () => { let resolve; const promise = new Promise(r => resolve = r); return { promise, resolve }; };
function fixture() {
  const dom = new JSDOM('<body><div id="app"><textarea></textarea></div></body>');
  globalThis.document = dom.window.document; globalThis.window = dom.window;
  const root = document.getElementById('app'); root.inert = false;
  const state = { loaded: true, profileId: 'a', generation: 'one', chats: { main: { draft: 'unsent', draftImages: ['image'], tabs: [] }, side: { draft: 'side unsent', parent: 'main', side: true } } };
  const controllers = new Map(), calls = [], sentOn = []; let listener, dirty = 0;
  const api = { preparation: {
    onRequest: fn => listener = fn,
    saveView: async (id, snapshot) => calls.push({ id, snapshot: structuredClone(snapshot) }),
    retain: async (...args) => { calls.push('retain'); sentOn.push(args); return { key: 'retained' }; },
    prepare: async () => calls.push('prepare'), status: async () => ({ readOnly: false }),
  }, profiles: { status: async () => ({ profiles: [] }) } };
  const ui = installProfilePreparation({ api, root, state, controllers, serialise: () => state, savePositions: () => {}, dirtyCount: () => dirty });
  const request = (method, payload = { writerOpen: true }) => listener({ id: 'ticket', profileId: 'a', generation: 'one', method, payload });
  return { dom, root, state, controllers, calls, sentOn, request, ui, dirty: n => dirty = n };
}
test('capture persists main/side drafts and images then detects late human navigation', async () => {
  const f = fixture(); let released = false;
  f.controllers.set('paper', { freezeRecovery: async ({ retain }) => { const receipt = await retain('cap', {}); return { draftKeys: [receipt.key], assertCurrent: () => true, release: () => released = true }; } });
  const receipt = await f.request('capture');
  assert.equal(f.root.inert, true);
  assert.deepEqual(f.calls[0].snapshot.chats, f.state.chats);
  assert.deepEqual(receipt.draftKeys, ['retained']);
  assert.equal(await f.request('assert', receipt), true);
  f.state.chats.side.draft += ' new';
  assert.equal(await f.request('assert', receipt), false);
  await f.request('release', receipt); assert.equal(released, true); assert.equal(f.root.inert, false);
  await assert.rejects(f.request('assert', receipt), /no longer available/);
});
test('a note hands over its words and what they were written on, with the ticket', async () => {
  const f = fixture(), draft = { inputVersion: 9 }, on = { blocks: [], title: 'Trip' };
  f.controllers.set('paper', { freezeRecovery: async ({ retain }) => { await retain('cap', draft, on); return { draftKeys: [], assertCurrent: () => true, release() {} }; } });
  await f.request('capture'); assert.deepEqual(f.sentOn, [['ticket', 'cap', draft, on]]);
});
test('composition, dirty project and dirty legacy buffers refuse before preparation', async () => {
  const f = fixture(), input = f.root.querySelector('textarea');
  input.dispatchEvent(new f.dom.window.CompositionEvent('compositionstart', { bubbles: true }));
  await assert.rejects(f.ui.prepare(), /Finish composing/); assert.equal(f.root.inert, false);
  input.dispatchEvent(new f.dom.window.CompositionEvent('compositionend', { bubbles: true }));
  f.dirty(1); await assert.rejects(f.request('capture'), /project file/);
  f.dirty(0); f.controllers.set('legacy', { isDirty: () => true });
  await assert.rejects(f.request('capture'), /unsaved editors/); assert.deepEqual(f.calls, []);
});
test('a refused sibling waits for and releases every late Paper freeze', async () => {
  const f = fixture(), gate = deferred(); let released = false, settled = false;
  f.controllers.set('bad', { freezeRecovery: async () => { throw new Error('disk refusal'); } });
  f.controllers.set('late', { freezeRecovery: async () => { await gate.promise; return { draftKeys: [], assertCurrent: () => true, release: () => released = true }; } });
  const outcome = f.request('capture').then(() => assert.fail(), error => { settled = true; assert.match(error.message, /disk refusal/); });
  await new Promise(r => setImmediate(r)); assert.equal(settled, false); assert.equal(f.root.inert, true);
  gate.resolve(); await outcome; assert.equal(released, true); assert.equal(f.root.inert, false);
});
test('restart with closed writers freezes clean Paper without a new recovery write', async () => {
  const f = fixture(); f.root.inert = true;
  f.controllers.set('paper', { isDirty: () => false, freezeRecovery: async ({ retain }) => {
    assert.equal(retain, null); return { draftKeys: [], assertCurrent: () => true, release() {} };
  } });
  const receipt = await f.request('capture', { writerOpen: false });
  assert.deepEqual(f.calls, []); assert.equal(await f.request('assert', receipt), true);
  await f.request('release', receipt); assert.equal(f.root.inert, true, 'prior restart lock stays held');
  f.controllers.set('dirty', { isDirty: () => true, freezeRecovery() { assert.fail(); } });
  await assert.rejects(f.request('capture', { writerOpen: false }), /unsaved editors/);
});
test('controller replacement invalidates a captured window even with identical navigation', async () => {
  const f = fixture(); f.controllers.set('legacy', { isDirty: () => false });
  const receipt = await f.request('capture'); f.controllers.set('legacy', { isDirty: () => false });
  assert.equal(await f.request('assert', receipt), false);
});

async function noticed({ paused = false, dirty = 0, select = async () => {}, ...over } = {}) {
  const dom = new JSDOM('<body><div id="app"></div></body>'); globalThis.document = dom.window.document; globalThis.window = dom.window; const root = document.getElementById('app'); root.inert = false;
  const w = { dirty, calls: [], root }, api = { preparation: { onRequest() {}, status: async () => paused ? { readOnly: true, record: { phase: 'prepared' } } : { readOnly: false, record: { phase: 'aborted' } } }, profiles: { status: async () => ({ profiles: [{ id: 'a', name: 'One' }, { id: 'b', name: 'Two' }] }), select: async id => { w.calls.push('select ' + id); assert.equal(root.inert, true, 'nothing can be typed while it switches'); await select(w); } } };
  const ui = installProfilePreparation({ api, root, state: { loaded: true, profileId: 'a', generation: 'one', chats: {} }, controllers: new Map(), serialise: () => ({ chats: {} }), savePositions() {}, dirtyCount: () => w.dirty, reload: () => w.calls.push('reload'), ...over });
  await ui.status(); await new Promise(resolve => setTimeout(resolve, 5)); const notice = document.querySelector('.bw-preparation-notice'), box = notice.querySelector('select'); box.value = 'b'; assert.equal(box.value, 'b');
  return { ...w, w, text: () => notice.querySelector('p').textContent, press: async () => { notice.querySelector('[data-switch]').click(); await new Promise(resolve => setTimeout(resolve, 10)); }, button: notice.querySelector('[data-switch]') };
}
test('Switch in the preparation notice does not leave project files that are not saved', async () => {
  const f = await noticed({ dirty: 1 }); await f.press(); assert.deepEqual(f.w.calls, []); assert.match(f.text(), /Not switched\. Save your project files/); assert.equal(f.root.inert, false); assert.equal(f.button.disabled, false);
  f.w.dirty = 0; await f.press(); assert.deepEqual(f.w.calls, ['select b', 'reload']);
});
test('Switch asks as Settings does, keeps a window that turned unsaved, and gives it back after a failure', async () => {
  const asked = [], refused = await noticed({ beforeSwitch: async paused => { asked.push(paused); return false; } }); await refused.press(); assert.deepEqual([asked, refused.w.calls], [[false], []]);
  const late = await noticed({ select: async w => { w.dirty = 1; } }); await late.press(); assert.deepEqual(late.w.calls, ['select b']); assert.match(late.text(), /“Two” is open, but this window still shows unsaved text/); assert.equal(late.root.inert, false);
  const failed = await noticed({ select: async () => { throw new Error('No answer.'); } }); await failed.press(); assert.equal(failed.text(), 'No answer.'); assert.equal(failed.root.inert, false);
  const held = await noticed({ paused: true, beforeSwitch: async paused => { asked.push(paused); return true; } }); await held.press(); assert.equal(asked.at(-1), true, 'a paused profile can still be left'); assert.deepEqual(held.w.calls, ['select b', 'reload']);
});
