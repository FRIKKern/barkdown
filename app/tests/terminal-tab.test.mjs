// The terminal work tab's name, focus and copy (renderer/src/tabs/terminal.js), in jsdom against the real
// mountTerminal with a fake app API (window.barkdown.term) and a fake emulator handed in through ctx.engine.
// Every promise the tab waits on is held by the test, so each async answer can arrive late, out of order or after
// the tab closed. Nothing here starts a shell, a browser or Electron.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><body><textarea id="composer"></textarea><div id="workspace"></div></body>', { url: 'http://localhost', pretendToBeVisual: true });
for (const name of ['window', 'document', 'HTMLElement', 'Node', 'NodeFilter', 'CustomEvent', 'MutationObserver', 'getComputedStyle']) globalThis[name] = dom.window[name];
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
globalThis.ResizeObserver = class { observe() {} disconnect() {} };

// A promise the test settles by hand.
const held = () => { let resolve, reject; const promise = new Promise((y, n) => { resolve = y; reject = n; }); return { promise, resolve, reject }; };
const tick = async (n = 4) => { for (let i = 0; i < n; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// The app API. Each test sets what status/start/stop answer; calls are recorded.
const calls = [];
let listeners = [];
const answers = {};
window.barkdown = {
  term: {
    status: (...args) => { calls.push(['status', ...args]); return answers.status(...args); },
    start: (...args) => { calls.push(['start', ...args]); return answers.start(...args); },
    stop: (...args) => { calls.push(['stop', ...args]); return answers.stop(...args); },
    write: (...args) => { calls.push(['write', ...args]); return Promise.resolve(); },
    resize: () => Promise.resolve(),
    onData: listener => { listeners.push(listener); return () => { listeners = listeners.filter(l => l !== listener); }; },
  },
};
const { mountTerminal } = await import('../renderer/src/tabs/terminal.js');

// The emulator: a real <textarea> to focus, as xterm.js has, and hooks the test drives.
function fakeEngine() {
  const hooks = { data: [], selection: [], key: null }, writes = [];
  let selection = '', disposed = false;
  const textarea = document.createElement('textarea');
  textarea.setAttribute('aria-label', 'Terminal input');
  const term = {
    cols: 80, rows: 24, textarea, writes, hooks,
    get disposed() { return disposed; },
    write: text => writes.push({ text, afterDispose: disposed }),
    focus: () => { if (disposed) term.focusedAfterDispose = true; textarea.focus(); },
    clear() {}, clearSelection() { selection = ''; hooks.selection.forEach(f => f()); },
    dispose() { disposed = true; },
    onData: f => hooks.data.push(f), onResize() {}, onSelectionChange: f => hooks.selection.push(f),
    getSelection: () => selection,
    select(text) { selection = text; hooks.selection.forEach(f => f()); },
    attachCustomKeyEventHandler: f => { hooks.key = f; },
    buffer: { active: { length: 0, getLine: () => null } },
  };
  return { term, fit: { fit() {} }, search: { findNext() {}, findPrevious() {}, clearDecorations() {} }, open: element => element.appendChild(textarea), retheme() {}, theme: () => null };
}

const SESSION = { sessionId: 's1', shell: 'zsh', cwd: '/Users/me/projects/barkdown' };
function mount({ status = { state: 'new' }, start = SESSION, clipboard, folder = '/Users/me/projects/barkdown' } = {}) {
  calls.length = 0; listeners = [];
  const statusAnswer = held(), startAnswer = held(), stopAnswer = held();
  answers.status = () => statusAnswer.promise; answers.start = () => startAnswer.promise; answers.stop = () => stopAnswer.promise;
  const engine = fakeEngine();
  const host = document.getElementById('workspace');
  const tab = { id: 't1', type: 'terminal', title: 'Terminal' };
  const controller = mountTerminal(tab, host, { engine: () => engine, folder: () => folder, chatId: 'c1', platform: 'linux', clipboard, copyDelay: 15 });
  controller.chatId = 'c1';
  const pane = controller.el, q = s => pane.querySelector(s);
  const emit = event => listeners.forEach(l => l({ id: 't1', chatId: 'c1', sessionId: 's1', ...event }));
  const started = async () => { statusAnswer.resolve(status); await tick(); startAnswer.resolve(start); await tick(); };
  return { controller, engine, term: engine.term, pane, q, statusAnswer, startAnswer, stopAnswer, emit, started, teardown: () => { try { controller.destroy(); } catch {} document.getElementById('composer').blur(); } };
}
const spoken = pane => pane.querySelector('[role="status"]').textContent;
const typedInto = target => target.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'a', bubbles: true }));

test('name: the pane and the emulator input say which shell and folder; icon buttons have names', async () => {
  const t = mount();
  try {
    assert.equal(t.pane.getAttribute('role'), 'region');
    assert.equal(t.pane.getAttribute('aria-label'), 'Terminal in barkdown', 'named before the shell answers');
    await t.started();
    assert.equal(t.pane.getAttribute('aria-label'), 'zsh terminal in barkdown');
    assert.equal(t.term.textarea.getAttribute('aria-label'), 'zsh terminal in barkdown', 'focusing the shell says its name, not "Terminal input"');
    assert.deepEqual([...t.q('#path').querySelectorAll('button')].map(b => b.getAttribute('aria-label')), ['Find in terminal', 'Clear the screen', 'Restart the shell']);
    assert.deepEqual(['#search-prev', '#search-next', '#search-close'].map(s => t.q(s).getAttribute('aria-label')), ['Previous match', 'Next match', 'Close find']);
    t.emit({ type: 'exit', code: 0, verified: true });
    assert.equal(t.pane.getAttribute('aria-label'), 'Terminal in barkdown, no shell running');
    assert.equal(t.q('[data-act="restart"]').getAttribute('aria-label'), 'Start the shell');
  } finally { t.teardown(); }
});

test('focus: a redraw of the path bar keeps focus on the same button', async () => {
  const t = mount();
  try {
    await t.started();
    t.q('[data-act="restart"]').focus();
    t.emit({ type: 'exit', code: 1, verified: true }); // the bar is redrawn: Restart becomes Start
    assert.equal(document.activeElement?.dataset?.act, 'restart', `focus is on ${document.activeElement?.tagName}, not the Start button`);
  } finally { t.teardown(); }
});

test('focus (e): opening a terminal puts focus in it, unless the person went elsewhere while the shell started', async () => {
  const stay = mount();
  try { await stay.started(); assert.equal(document.activeElement, stay.term.textarea, 'the new shell gets focus'); } finally { stay.teardown(); }

  const moved = mount();
  try {
    moved.statusAnswer.resolve({ state: 'new' }); await tick();
    const composer = document.getElementById('composer');
    composer.focus(); typedInto(composer); // the person types in the composer while the shell starts
    moved.startAnswer.resolve(SESSION); await tick();
    assert.equal(document.activeElement, composer, 'a late shell does not take focus from the composer');
  } finally { moved.teardown(); }

  const restarted = mount();
  try {
    await restarted.started();
    const second = held();
    answers.start = () => second.promise;
    restarted.q('[data-act="restart"]').click();
    await tick();
    restarted.stopAnswer.resolve();
    await tick();
    assert.equal(calls.filter(c => c[0] === 'start').length, 2, 'the new shell is starting');
    const composer = document.getElementById('composer');
    composer.focus(); composer.dispatchEvent(new window.Event('pointerdown', { bubbles: true }));
    second.resolve({ ...SESSION, sessionId: 's2' });
    await tick(8);
    assert.equal(document.activeElement, composer, 'Restart does not pull focus back after the person clicked elsewhere');
  } finally { restarted.teardown(); }

  const hidden = mount();
  try {
    hidden.statusAnswer.resolve({ state: 'new' }); await tick();
    hidden.pane.hidden = true; // another tab was chosen (by the app, so no key or pointer event)
    hidden.startAnswer.resolve(SESSION); await tick();
    assert.notEqual(document.activeElement, hidden.term.textarea, 'a hidden tab does not take focus');
  } finally { hidden.teardown(); }
});

test('closed view (c): Restart pressed before the tab closed starts nothing, and a late start writes and focuses nothing', async () => {
  const early = mount();
  await tick(); // the bar is drawn once the emulator is ready; the shell's status has not answered yet
  early.q('[data-act="restart"]').click();
  early.controller.destroy();
  early.statusAnswer.resolve({ state: 'stopped' });
  await tick(8);
  assert.equal(calls.filter(c => c[0] === 'start').length, 0, 'no shell is started for a closed tab');
  assert.ok(!early.term.writes.some(w => w.afterDispose), 'nothing is written to a disposed emulator');

  const stopping = mount();
  await stopping.started();
  stopping.q('[data-act="restart"]').click();
  await tick();
  stopping.controller.destroy(); // closed while Restart waits for the old shell to stop
  stopping.stopAnswer.resolve(); await tick(8);
  assert.equal(calls.filter(c => c[0] === 'start').length, 1, 'Restart does not start a new shell for a tab that closed during the stop');

  const late = mount();
  late.statusAnswer.resolve({ state: 'new' }); await tick();
  const name = late.pane.getAttribute('aria-label'), bar = late.q('#path').innerHTML;
  late.controller.destroy();
  late.startAnswer.reject(new Error('spawn failed'));
  await tick(8);
  assert.ok(!late.term.writes.some(w => w.afterDispose), `nothing is written after close: ${JSON.stringify(late.term.writes)}`);
  assert.ok(!late.term.focusedAfterDispose && document.activeElement !== late.term.textarea, 'a closed tab does not take focus');
  assert.equal(late.pane.getAttribute('aria-label'), name, 'a closed tab is not renamed');
  assert.equal(late.q('#path').innerHTML, bar, 'nor its bar redrawn');
});

test('maybe landed (a): a Restart whose stop failed blocks input and does not claim a shell', async () => {
  const t = mount();
  try {
    await t.started();
    t.q('[data-act="restart"]').focus();
    t.q('[data-act="restart"]').click();
    await tick();
    t.stopAnswer.reject(new Error('process tree still alive'));
    await tick(8);
    assert.equal(calls.filter(c => c[0] === 'start').length, 1, 'no second shell while the first may still run');
    assert.match(t.term.writes.map(w => w.text).join(''), /Could not verify the old shell stopped: process tree still alive/);
    assert.equal(t.pane.getAttribute('aria-label'), 'Terminal in barkdown, shutdown unverified');
    t.term.hooks.data.forEach(f => f('rm -rf build\r'));
    await tick();
    assert.equal(calls.filter(c => c[0] === 'write').length, 0, 'keystrokes do not go to a shell whose stop is unverified');
    assert.equal(document.activeElement?.dataset?.act, 'restart', 'focus stays on Restart to try again');
  } finally { t.teardown(); }
});

// The errors below are as they cross the bridge: "[code] text" (shared/error-code.js, main/preload.js).
test('failed start (a): a shell that may have launched is not called absent; input stays blocked until Start checks', async () => {
  const unready = mount();
  try {
    unready.statusAnswer.resolve({ state: 'new' }); await tick();
    unready.startAnswer.reject(new Error('[terminal_ownership] Shell did not become ready'));
    await tick(8);
    const name = unready.pane.getAttribute('aria-label');
    assert.notEqual(name, 'Terminal in barkdown, no shell running', 'a shell that may have launched is not called absent');
    assert.equal(name, 'Terminal in barkdown, shell did not start, shutdown unverified');
    assert.equal(unready.term.textarea.getAttribute('aria-label'), name);
    assert.match(unready.term.writes.map(w => w.text).join(''), /Could not start a shell: Shell did not become ready\. It may still be running; press Start to check again\./);
    unready.term.hooks.data.forEach(f => f('ls\r'));
    await tick();
    assert.equal(calls.filter(c => c[0] === 'write').length, 0, 'keystrokes go nowhere');
    // Start checks again; a shell that does start clears the doubt.
    const again = held();
    answers.start = () => again.promise;
    unready.q('[data-act="restart"]').click();
    await tick();
    again.resolve({ ...SESSION, sessionId: 's2' }); await tick(8);
    assert.equal(calls.filter(c => c[0] === 'start').length, 2, 'Start asks main again');
    assert.equal(unready.pane.getAttribute('aria-label'), 'zsh terminal in barkdown');
  } finally { unready.teardown(); }
});

test('failed start (a): a refusal made before anything launched may say no shell is running', async () => {
  const refused = mount();
  try {
    refused.statusAnswer.resolve({ state: 'new' }); await tick();
    refused.startAnswer.reject(new Error('[terminal_not_started] Barkdown is shutting down; a new shell cannot start'));
    await tick(8);
    assert.equal(refused.pane.getAttribute('aria-label'), 'Terminal in barkdown, no shell running', 'a refusal before launch proves no shell');
    const said = refused.term.writes.map(w => w.text).join('');
    assert.match(said, /Could not start a shell: Barkdown is shutting down; a new shell cannot start\x1b/, 'the code prefix is not read out');
    assert.doesNotMatch(said, /may still be running/);
  } finally { refused.teardown(); }
});

test('copy (a): the selection is said to be copied only once the clipboard took it; a refusal says why', async () => {
  let write = held();
  const clipboard = { writeText: () => write.promise };
  const t = mount({ clipboard });
  try {
    await t.started();
    t.term.select('ls -la\ngit status');
    await wait(40);
    assert.equal(spoken(t.pane), '', 'nothing is announced while the clipboard has not answered');
    write.resolve(); await tick();
    assert.equal(spoken(t.pane), 'Copied 2 lines');
    assert.equal(t.q('[role="status"]').getAttribute('aria-live'), 'polite');

    t.term.clearSelection();
    write = held();
    t.term.select('secret');
    await wait(40);
    write.reject(new Error('Document is not focused.')); await tick();
    assert.equal(spoken(t.pane), 'Could not copy: Document is not focused');
    assert.match(t.term.writes.at(-1).text, /Could not copy the selection: Document is not focused\. Select the text again to retry\./);
  } finally { t.teardown(); }
});

test('copy (b): an older copy that settles late does not overwrite the newer answer', async () => {
  const pending = [];
  const clipboard = { writeText: text => { const h = held(); pending.push({ text, ...h }); return h.promise; } };
  const t = mount({ clipboard });
  try {
    await t.started();
    t.term.select('first'); await wait(40);
    t.term.hooks.key({ type: 'keydown', key: 'C', ctrlKey: true, shiftKey: true, preventDefault() {} }); // selection cleared by the copy
    t.term.select('second'); await wait(40);
    assert.deepEqual(pending.map(p => p.text), ['first', 'first', 'second']);
    pending.at(-1).resolve(); await tick();
    assert.equal(spoken(t.pane), 'Copied 6 characters');
    pending[0].reject(new Error('late failure')); await tick();
    assert.equal(spoken(t.pane), 'Copied 6 characters', 'the late failure of an older copy is not announced over the newer one');
    assert.ok(!t.term.writes.some(w => /late failure/.test(w.text)), 'nor written into the terminal');
  } finally { t.teardown(); }
});

test('copy (c): a copy that settles after the tab closed says nothing', async () => {
  const write = held();
  const t = mount({ clipboard: { writeText: () => write.promise } });
  await t.started();
  t.term.select('pwd'); await wait(40);
  const status = t.q('[role="status"]');
  t.controller.destroy();
  write.reject(new Error('gone')); await tick();
  assert.equal(status.textContent, '');
  assert.ok(!t.term.writes.some(w => w.afterDispose));

  const pendingSelection = mount({ clipboard: { writeText: () => { calls.push(['clipboard']); return Promise.resolve(); } } });
  await pendingSelection.started();
  pendingSelection.term.select('whoami');
  pendingSelection.controller.destroy(); // closed before the selection settled
  await wait(40);
  assert.equal(calls.filter(c => c[0] === 'clipboard').length, 0, 'a closed tab does not write the clipboard');
});

test('copy (d): a drag that changes the selection many times copies once and speaks once', async () => {
  const written = [];
  const t = mount({ clipboard: { writeText: text => { written.push(text); return Promise.resolve(); } } });
  try {
    await t.started();
    const messages = [];
    new MutationObserver(() => { if (spoken(t.pane)) messages.push(spoken(t.pane)); }).observe(t.q('[role="status"]'), { childList: true, subtree: true, characterData: true });
    for (const text of ['n', 'np', 'npm', 'npm ', 'npm t', 'npm test']) t.term.select(text);
    await wait(50);
    t.term.select('npm test'); // the emulator reports the same selection again (a redraw)
    await wait(50); await tick();
    assert.deepEqual(written, ['npm test']);
    assert.deepEqual(messages, ['Copied 8 characters']);

    t.term.select('npm run build');
    t.term.hooks.key({ type: 'keydown', key: 'c', ctrlKey: true, preventDefault() {} }); // Ctrl+C before the selection settled
    await wait(50); await tick();
    assert.deepEqual(written, ['npm test', 'npm run build'], 'Ctrl+C and copy-on-select do not both copy');
    assert.deepEqual(messages, ['Copied 8 characters', 'Copied 13 characters']);

    t.term.select('npm test'); // the same text selected again after the selection was cleared is a new copy
    await wait(50); await tick();
    assert.deepEqual(written, ['npm test', 'npm run build', 'npm test']);
  } finally { t.teardown(); }
});
