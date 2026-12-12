// The assistant's `barkdown profile switch`: the window reloads into the other profile only when nothing typed while
// main was opening it would be lost. Unsaved work checked again after the select keeps the window, says why once,
// and the assistant's answer says the profile switched without a reload.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM, VirtualConsole } from 'jsdom';
import { mountControl } from '../renderer/src/control.js';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// A jsdom window that counts reloads (jsdom reports a reload as navigation it does not implement), a fake app API
// whose profile select waits until the test lets it go, and the window's control mounted on both.
function fixture({ unsavedWork }) {
  const reloads = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', error => { if (/navigation/i.test(error.message)) reloads.push(error.message); else throw error; });
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://barkdown.test/', virtualConsole });
  const previous = globalThis.window; globalThis.window = dom.window;
  let release; const selected = new Promise(resolve => { release = resolve; });
  const selects = [];
  const api = {
    profiles: { status: async () => ({ enabled: true, profileId: 'a', profiles: [{ id: 'a', name: 'Home' }, { id: 'b', name: 'Work' }] }), select: async id => { selects.push(id); await selected; } },
    control: { onInvoke(fn) { this.invoke = fn; }, result: async answer => { answers.set(answer.id, answer); } },
  };
  const answers = new Map(), toasts = [];
  const state = { profileId: 'a', generation: 1, chats: {}, order: [], barkparkDocs: [], settings: {} };
  mountControl({ api, state, controllers: new Map(), DIRECT: 'direct', toast: (text, kind) => toasts.push({ text, kind }), beforeProfileSwitch: async () => true, unsavedWork });
  const answered = api.control.invoke({ id: 1, command: 'profile.switch', args: { profile: 'Work' }, context: {} }).then(() => answers.get(1));
  const done = () => { globalThis.window = previous; dom.window.close(); };
  return { answered, release, selects, reloads, toasts, done };
}

test('work that turns unsaved while the select is pending keeps the window: no reload, one toast, and the answer says so', async () => {
  let dirty = false;
  const t = fixture({ unsavedWork: () => dirty });
  try {
    await sleep(10);
    assert.deepEqual(t.selects, ['b'], 'the select is pending');
    dirty = true; // typed into a project file while main opens the other profile
    t.release();
    const answer = await t.answered;
    assert.equal(answer.ok, true, answer.error);
    assert.equal(answer.result.reloaded, false);
    assert.equal(answer.result.reason, 'unsaved work: save files, then restart Barkdown');
    assert.equal(answer.result.id, 'b');
    assert.match(answer.result.text, /Switched to "Work", but the window did not reload: there is unsaved work/);
    await sleep(300);
    assert.deepEqual(t.reloads, [], 'the window stays');
    assert.deepEqual(t.toasts, [{ text: '“Work” is open. Save your files, then restart Barkdown to use it.', kind: 'error' }]);
  } finally { t.done(); }
});

test('nothing unsaved: the window reloads into the other profile as before, without a toast', async () => {
  const t = fixture({ unsavedWork: () => false });
  try {
    t.release();
    const answer = await t.answered;
    assert.equal(answer.ok, true, answer.error);
    assert.equal(answer.result.reloaded, true);
    assert.equal(answer.result.text, 'Switched to "Work". The window is reloading.');
    await sleep(300);
    assert.equal(t.reloads.length, 1, 'one reload after the answer left');
    assert.deepEqual(t.toasts, []);
  } finally { t.done(); }
});

test('a check that throws counts as unsaved work: no reload', async () => {
  const t = fixture({ unsavedWork: () => { throw new Error('a tab could not say'); } });
  try {
    t.release();
    const answer = await t.answered;
    assert.equal(answer.ok, true, answer.error);
    assert.equal(answer.result.reloaded, false);
    assert.equal(answer.result.reason, 'unsaved work: save files, then restart Barkdown');
    await sleep(300);
    assert.deepEqual(t.reloads, []);
    assert.equal(t.toasts.length, 1);
  } finally { t.done(); }
});

test('work that turns unsaved after the answer left but before the reload still keeps the window', async () => {
  let dirty = false;
  const t = fixture({ unsavedWork: () => dirty });
  try {
    t.release();
    const answer = await t.answered;
    assert.equal(answer.result.reloaded, true);
    dirty = true; // typed in the moment between the answer and the reload
    await sleep(300);
    assert.deepEqual(t.reloads, []);
    assert.equal(t.toasts.length, 1);
  } finally { t.done(); }
});
