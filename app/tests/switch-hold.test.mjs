// While a profile switch holds the window (the workspace inert from just before `profiles.select` until the
// reload, #263 and #265), a line over the workspace says so: renderer/src/switch-hold.js, wired into Settings'
// Switch (profile-switch.js) and the assistant's switch (control.js). Against a fake app API: the line is outside the
// inert app root, quiet while the Settings sheet says the same and spoken once when the sheet closes mid-switch; a
// select that failed says "checking", never "open"; the newest hold owns the line; an ended hold writes nothing;
// the line never takes focus; it is gone whenever the window is given back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM, VirtualConsole } from 'jsdom';

const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost', pretendToBeVisual: true });
for (const name of ['window', 'document', 'HTMLElement', 'Node', 'Event']) globalThis[name] = dom.window[name];
const { createProfileSwitch, workspaceRegions } = await import('../renderer/src/profile-switch.js');
const { showSwitchHold } = await import('../renderer/src/switch-hold.js');
const { mountControl } = await import('../renderer/src/control.js');

const PROFILES = [{ id: 'p1', name: 'First' }, { id: 'p2', name: 'Second' }];
const OPENING = 'Opening “Second”… This window is paused and reloads when it is ready.';
const CHECKING = 'Checking whether “Second” opened… This window stays paused until Barkdown knows.';
const later = () => { let resolve, reject; const promise = new Promise((y, n) => { resolve = y; reject = n; }); return { promise, resolve, reject }; };
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
const tick = () => new Promise(resolve => setTimeout(resolve, 5));
const lines = (doc = document) => [...doc.querySelectorAll('.bw-switch-hold')];
const line = (doc = document) => lines(doc)[0] || null;
const text = (doc = document) => line(doc)?.textContent ?? null;

// Settings over the app, as index.html has it: the workspace (sidebar, tabs, an open project buffer) and the
// dialog host with the sheet's profile box; settings.js wires the switch the same way.
function boot() {
  document.body.innerHTML = `<div id="app"><aside id="bw-sidebar"><button id="doc">Notes</button></aside><nav id="bw-tabs"><button id="tab">notes.md</button></nav>
    <section id="bw-workspace"><textarea id="buffer">draft</textarea></section><div id="bw-toasts"></div>
    <div id="bw-dialog"><div id="sheet"><select id="profile-choice">${PROFILES.map(p => `<option value="${p.id}">${p.name}</option>`).join('')}</select>
    <button type="button" id="profile-switch">Switch</button><span id="profile-switch-status" role="status"></span><button type="button" id="elsewhere">Cancel</button></div></div></div>`;
  const q = selector => document.querySelector(selector);
  const t = { open: true, selects: [], toasts: [], reloads: 0, select: null, status: null, ready: later() };
  const api = { profiles: {
    select: id => { t.selects.push(id); t.select = later(); return t.select.promise; },
    status: () => { t.status = later(); return t.status.promise; },
  } };
  t.switcher = createProfileSwitch({ api, beforeSwitch: () => t.ready.promise, reload: () => { t.reloads++; }, toast: (text, kind) => t.toasts.push([text, kind]),
    plain: error => error.message, isOpen: () => t.open, workspace: () => workspaceRegions(q('#app')) });
  t.button = q('#profile-switch'); t.status = null; t.statusNode = q('#profile-switch-status'); t.elsewhere = q('#elsewhere'); t.app = q('#app');
  t.switcher.attach({ select: q('#profile-choice'), button: t.button, status: t.statusNode, currentId: 'p1', profiles: PROFILES });
  t.press = async () => { q('#profile-choice').value = 'p2'; t.button.focus(); t.button.click(); await flush(); };
  // Settings closes: settings.js's close() sets `closed` and tells the switch.
  t.close = () => { t.open = false; t.switcher.closed(); };
  return t;
}

test('while main opens the other profile a line over the workspace says so, outside the inert app, quiet while the sheet says the same', async () => {
  const t = boot();
  await t.press();
  assert.equal(line(), null, 'nothing is held while open work is saved, so nothing over the workspace yet');
  t.ready.resolve(true); await flush();
  assert.equal(t.statusNode.textContent, 'Opening “Second”… Barkdown reloads when it is ready.');
  assert.equal(lines().length, 1);
  assert.equal(text(), OPENING);
  assert.equal(line().parentElement, document.body, 'in <body>, not under the inert #app');
  assert.ok(t.app.querySelector('#bw-workspace').hasAttribute('inert'), 'the workspace is held');
  assert.equal(line().closest('[inert]'), null, 'the line itself is never inert');
  assert.equal(line().getAttribute('role'), null, '(d) not a live region while the sheet says the same thing');
  assert.equal(document.activeElement, t.button, '(e) focus stays on Switch');
  t.select.resolve({ profileId: 'p2' }); await flush();
  assert.equal(t.reloads, 1);
  assert.equal(text(), OPENING, 'it stays until the reload replaces the window');
});

test('(d) Settings closes mid-switch: the line speaks from then on, once, and the closed sheet gets nothing', async () => {
  const t = boot();
  await t.press(); t.ready.resolve(true); await flush();
  const before = t.statusNode.textContent;
  t.close();
  assert.equal(line().getAttribute('role'), 'status');
  assert.equal(text(), '', 'a live region turned live is written one task later, so it is read');
  await tick();
  assert.equal(text(), OPENING);
  t.close(); // a second close (Escape, then Cancel) does not clear and say it again
  assert.equal(text(), OPENING, 'one message: voicing twice does not repeat it');
  await tick();
  assert.equal(lines().length, 1);
  assert.equal(t.statusNode.textContent, before, '(c) the closed sheet is not written to');
});

test('(a) a select that failed says "checking", never "open"; when main says the old profile is open the line is gone with the hold', async () => {
  const t = boot();
  await t.press(); t.ready.resolve(true); await flush();
  t.close(); await tick();
  t.select.reject(new Error('The connection to the library was lost.')); await flush();
  assert.equal(text(), CHECKING);
  assert.doesNotMatch(text(), /is open|switched/i);
  assert.ok(t.app.querySelector('#bw-workspace').hasAttribute('inert'), 'still held while main is asked');
  t.status.resolve({ profileId: 'p1' }); await flush();
  assert.equal(line(), null, 'the workspace is given back, and the line with it');
  assert.equal(t.app.querySelector('#bw-workspace').hasAttribute('inert'), false);
  assert.deepEqual(t.toasts.map(([, kind]) => kind), ['error'], '(d) the outcome is said once, in a toast');
  assert.equal(t.reloads, 0);
});

test('(a) main does not answer either: the line is gone and nothing on screen says the switch happened', async () => {
  const t = boot();
  await t.press(); t.ready.resolve(true); await flush();
  t.select.reject(new Error('No answer.')); await flush();
  assert.equal(text(), CHECKING);
  t.status.reject(new Error('Still no answer.')); await flush();
  assert.equal(line(), null);
  assert.match(t.statusNode.textContent, /could not confirm whether “Second” opened/);
});

test('(e) the line never takes focus: after a failure focus stays where the person went', async () => {
  const t = boot();
  await t.press(); t.ready.resolve(true); await flush();
  assert.equal(line().querySelector('[tabindex], button, a'), null, 'nothing in it can be focused');
  t.elsewhere.focus();
  t.select.reject(new Error('Refused.')); await flush();
  assert.notEqual(document.activeElement, line());
  t.status.resolve({ profileId: 'p1' }); await flush();
  assert.equal(document.activeElement, t.elsewhere);
});

test('(b) newest hold only: an older hold saying or ending late does not touch the newer line; (d) one element', async () => {
  document.body.innerHTML = '';
  const older = showSwitchHold(document, 'one', { voiced: false });
  const newer = showSwitchHold(document, 'two', { voiced: false });
  assert.equal(lines().length, 1, 'one line, taken over, never two');
  older.say('a late answer from the older switch');
  older.end();
  assert.equal(text(), 'two');
  older.voice();
  assert.equal(line().getAttribute('role'), null, 'nor can it make the newer line speak');
  newer.end();
  assert.equal(line(), null);
});

test('(c) an ended hold writes nothing, even its pending first write, and its line does not come back', async () => {
  document.body.innerHTML = '';
  const hold = showSwitchHold(document, 'Opening…');
  hold.end();
  await tick();
  assert.equal(line(), null);
  hold.say('Checking…'); hold.voice();
  assert.equal(line(), null);
  // Taken over before its first write: the newer hold's text is the one written.
  const first = showSwitchHold(document, 'first');
  const second = showSwitchHold(document, 'second', { voiced: false });
  await tick();
  assert.equal(text(), 'second');
  first.end(); second.end();
});

// The assistant's switch (control.js): the whole app root is inert, no sheet says anything, so the line speaks
// from the start. A jsdom window per test that counts reloads; the fake select waits until the test lets it go.
function assistant({ fail = null, unsavedWork = () => false } = {}) {
  const reloads = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', error => { if (/navigation/i.test(error.message)) reloads.push(error.message); else throw error; });
  const win = new JSDOM('<!doctype html><body><div id="app"><section id="bw-workspace"><textarea id="buffer">draft</textarea></section></div></body>', { url: 'http://barkdown.test/', virtualConsole });
  const doc = win.window.document, root = doc.getElementById('app'), buffer = doc.getElementById('buffer');
  buffer.focus();
  const previous = globalThis.window; globalThis.window = win.window;
  let release; const selected = new Promise(resolve => { release = resolve; });
  const answers = new Map(), toasts = [];
  const api = {
    profiles: { status: async () => ({ enabled: true, profileId: 'a', profiles: [{ id: 'a', name: 'Home' }, { id: 'b', name: 'Work' }] }), select: async () => { await selected; if (fail) throw fail; } },
    control: { onInvoke(fn) { this.invoke = fn; }, result: async answer => { answers.set(answer.id, answer); } },
  };
  const state = { profileId: 'a', generation: 1, chats: {}, order: [], barkparkDocs: [], settings: {} };
  mountControl({ api, root, state, controllers: new Map(), DIRECT: 'direct', toast: (text, kind) => toasts.push({ text, kind }), beforeProfileSwitch: async () => true, unsavedWork });
  const answered = api.control.invoke({ id: 1, command: 'profile.switch', args: { profile: 'Work' }, context: {} }).then(() => answers.get(1));
  const done = () => { globalThis.window = previous; win.window.close(); };
  return { doc, root, buffer, answered, release, reloads, toasts, done };
}

test("the assistant's switch: a spoken line over the inert app root, then that the profile is open and the window reloads", async () => {
  const t = assistant();
  try {
    await tick();
    assert.ok(t.root.hasAttribute('inert'));
    assert.equal(lines(t.doc).length, 1);
    assert.equal(line(t.doc).parentElement, t.doc.body, 'outside the inert root');
    assert.equal(line(t.doc).getAttribute('role'), 'status', 'no sheet says it here, so the line speaks');
    assert.equal(text(t.doc), 'Opening “Work”… This window is paused and reloads when it is ready.');
    t.release();
    const answer = await t.answered;
    assert.equal(answer.ok, true, answer.error);
    assert.equal(text(t.doc), '“Work” is open. Reloading…', 'certain only after the select answered');
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(t.reloads.length, 1);
  } finally { t.done(); }
});

test("the assistant's switch fails: the app is given back, focus where it was, and the line is gone", async () => {
  const t = assistant({ fail: new Error('refused') });
  try {
    await tick();
    assert.equal(lines(t.doc).length, 1);
    t.release();
    const answer = await t.answered;
    assert.equal(answer.ok, false);
    assert.equal(t.root.hasAttribute('inert'), false);
    assert.equal(line(t.doc), null);
    assert.equal(t.doc.activeElement, t.buffer, '(e) focus back where it was, not on the line');
  } finally { t.done(); }
});

test("the assistant's switch lands with unsaved text anyway: the line is gone, the toast says what to do, once", async () => {
  let dirty = false;
  const t = assistant({ unsavedWork: () => dirty });
  try {
    await tick();
    dirty = true; t.release();
    await t.answered;
    assert.equal(line(t.doc), null, 'the window is given back to copy the text out; nothing says it is paused');
    assert.equal(t.toasts.length, 1);
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(t.reloads.length, 0);
    assert.equal(t.toasts.length, 1);
  } finally { t.done(); }
});
