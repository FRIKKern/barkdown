// The assistant's `barkdown profile switch`: the app root is inert from just before the select until the reload, so
// nothing can turn unsaved while main opens the other profile (after the select this window's saves are refused). A
// failed select gives the app back with focus where it was. Unsaved work checked again after the select (forced
// here) keeps the window, says once that the text must be copied out, never that it can be saved, and the
// assistant's answer says the profile switched without a reload.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM, VirtualConsole } from 'jsdom';
import { mountControl } from '../renderer/src/control.js';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const STRANDED = '“Work” is open, but this window still shows unsaved text from the previous profile that can no longer be saved here. Copy it somewhere safe, then restart Barkdown.';
const REASON = 'unsaved text from the previous profile: copy it somewhere safe, then restart Barkdown';

// A jsdom window that counts reloads (jsdom reports a reload as navigation it does not implement), a fake app API
// whose profile select waits until the test lets it go, and the window's control mounted on both.
// app: an app root with one open project buffer, focused, as index.js passes `root`; the select fails on `fail`.
function fixture({ unsavedWork, app = false, fail = null, preInert = false }) {
  const reloads = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', error => { if (/navigation/i.test(error.message)) reloads.push(error.message); else throw error; });
  const dom = new JSDOM(app ? '<!doctype html><body><div id="app"><section id="bw-workspace"><textarea id="buffer">draft</textarea></section></div></body>' : '<!doctype html><body></body>', { url: 'http://barkdown.test/', virtualConsole });
  const root = dom.window.document.getElementById('app'), buffer = dom.window.document.getElementById('buffer');
  buffer?.focus();
  if (preInert) root.setAttribute('inert', ''); // held for its own reason (a profile preparation) before the switch
  const previous = globalThis.window; globalThis.window = dom.window;
  let release; const selected = new Promise(resolve => { release = resolve; });
  const selects = [];
  const api = {
    profiles: { status: async () => ({ enabled: true, profileId: 'a', profiles: [{ id: 'a', name: 'Home' }, { id: 'b', name: 'Work' }] }), select: async id => { selects.push(id); await selected; if (fail) throw fail; } },
    control: { onInvoke(fn) { this.invoke = fn; }, result: async answer => { answers.set(answer.id, answer); } },
  };
  const answers = new Map(), toasts = [];
  const state = { profileId: 'a', generation: 1, chats: {}, order: [], barkparkDocs: [], settings: {} };
  mountControl({ api, root: root || undefined, state, controllers: new Map(), DIRECT: 'direct', toast: (text, kind) => toasts.push({ text, kind }), beforeProfileSwitch: async () => true, unsavedWork });
  const answered = api.control.invoke({ id: 1, command: 'profile.switch', args: { profile: 'Work' }, context: {} }).then(() => answers.get(1));
  const done = () => { globalThis.window = previous; dom.window.close(); };
  return { answered, release, selects, reloads, toasts, done, root, buffer, document: dom.window.document };
}

test('work unsaved after the select anyway (forced) keeps the window: no reload, one toast that says copy it and restart, and the answer says so', async () => {
  let dirty = false;
  const t = fixture({ unsavedWork: () => dirty });
  try {
    await sleep(10);
    assert.deepEqual(t.selects, ['b'], 'the select is pending');
    dirty = true; // forced: the inert root keeps keys out, so something else turned it unsaved
    t.release();
    const answer = await t.answered;
    assert.equal(answer.ok, true, answer.error);
    assert.equal(answer.result.reloaded, false);
    assert.equal(answer.result.reason, REASON);
    assert.equal(answer.result.id, 'b');
    assert.equal(answer.result.text, 'Switched to "Work", but the window did not reload: it still shows unsaved text from the previous profile that can no longer be saved here. Copy it somewhere safe, then restart Barkdown.');
    assert.doesNotMatch(answer.result.text + answer.result.reason, /save (the|your) files/i);
    await sleep(300);
    assert.deepEqual(t.reloads, [], 'the window stays');
    assert.deepEqual(t.toasts, [{ text: STRANDED, kind: 'error' }]);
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
    assert.equal(answer.result.reason, REASON);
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

// A browser gives an inert subtree no focus and no input, and blurs a focused element inert takes in; jsdom does not
// implement inert, so these follow the browser. The project buffer turns dirty on input.
const typeInto = (node, text) => { if (node.closest('[inert]')) return false; node.focus(); node.value += text; node.dispatchEvent(new node.ownerDocument.defaultView.Event('input', { bubbles: true })); return true; };
const inertTakesFocus = t => { if (t.document.activeElement?.closest('[inert]')) t.document.activeElement.blur(); };

test('while the select is pending, and up to the reload, the app root is inert: typing into a project buffer is impossible', async () => {
  let dirty = 0;
  const t = fixture({ app: true, unsavedWork: () => dirty > 0 });
  try {
    t.buffer.addEventListener('input', () => { dirty = 1; });
    await sleep(10);
    assert.deepEqual(t.selects, ['b'], 'the select is pending');
    assert.equal(t.root.hasAttribute('inert'), true);
    assert.equal(typeInto(t.buffer, ' typed meanwhile'), false);
    assert.equal(t.buffer.value, 'draft');
    assert.equal(dirty, 0);
    t.release();
    const answer = await t.answered;
    assert.equal(answer.result.reloaded, true);
    // The moment between the answer and the reload is covered too.
    assert.equal(t.root.hasAttribute('inert'), true);
    assert.equal(typeInto(t.buffer, '!'), false);
    assert.equal(dirty, 0);
    await sleep(300);
    assert.equal(t.reloads.length, 1);
    assert.deepEqual(t.toasts, []);
  } finally { t.done(); }
});

test('the select fails: the app root is given back and focus returns to where it was', async () => {
  const t = fixture({ app: true, unsavedWork: () => false, fail: new Error('The other profile is held by another Barkdown.') });
  try {
    await sleep(10);
    assert.equal(t.root.hasAttribute('inert'), true);
    inertTakesFocus(t);
    assert.equal(t.document.activeElement, t.document.body);
    t.release();
    const answer = await t.answered;
    assert.equal(answer.ok, false);
    assert.match(answer.error, /held by another Barkdown/);
    assert.equal(t.root.hasAttribute('inert'), false);
    assert.equal(t.document.activeElement, t.buffer, 'focus back on the buffer it left');
    assert.equal(typeInto(t.buffer, '!'), true);
    await sleep(300);
    assert.deepEqual(t.reloads, []);
  } finally { t.done(); }
});

test('the select fails while the root was inert already (a preparation holds it): it stays inert', async () => {
  const t = fixture({ app: true, unsavedWork: () => false, fail: new Error('Refused.'), preInert: true });
  try {
    t.release();
    const answer = await t.answered;
    assert.equal(answer.ok, false);
    assert.equal(t.root.hasAttribute('inert'), true, 'what holds it gives it back, not the switch');
  } finally { t.done(); }
});

test('the unsaved guard fires anyway: the app is given back to copy from, focus returns, and it says copy and restart', async () => {
  const t = fixture({ app: true, unsavedWork: () => true });
  try {
    await sleep(10);
    inertTakesFocus(t);
    t.release();
    const answer = await t.answered;
    assert.equal(answer.result.reloaded, false);
    assert.equal(t.root.hasAttribute('inert'), false, 'the text can be selected and copied');
    assert.equal(t.document.activeElement, t.buffer);
    assert.deepEqual(t.toasts, [{ text: STRANDED, kind: 'error' }]);
    assert.match(t.toasts[0].text, /Copy it somewhere safe, then restart Barkdown\.$/);
    assert.doesNotMatch(t.toasts[0].text, /save your files/i);
    await sleep(300);
    assert.deepEqual(t.reloads, []);
  } finally { t.done(); }
});
