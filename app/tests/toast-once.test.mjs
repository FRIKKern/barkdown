// One toast per repeated failure, one toast per event (renderer/src/ui.js#toast). A library that is away fails every
// refresh the same way; each Try again used to add another red "The library did not answer…" toast, and at 390 px
// three of them stacked over the account row (WCAG 2.4.11). The refresh now names its failure with `once`, and the
// same `once` and words while that toast still shows add no toast and are not said again; the toast showing starts
// its time again. Toasts without `once` are separate events and never merge, even with the same words. Driven by
// the real library refresh (library-refresh.js) on the real renderer/index.html, with a fake clock: no waiting.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

const html = fs.readFileSync(new URL('../renderer/index.html', import.meta.url), 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '');
const dom = new JSDOM(html, { url: 'http://localhost', pretendToBeVisual: true });
for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event']) {
  try { globalThis[name] = dom.window[name]; } catch { Object.defineProperty(globalThis, name, { value: dom.window[name], configurable: true }); }
}
const { toast } = await import('../renderer/src/ui.js');
const { createLibraryRefresh } = await import('../renderer/src/library-refresh.js');

mock.timers.enable({ apis: ['setTimeout'] });
const host = () => document.getElementById('bw-toasts');
const shown = () => [...host().querySelectorAll('.bw-toast')].map(node => node.textContent.trim());
const clear = () => { mock.timers.tick(1e9); host().replaceChildren(); };
// What the polite region says: each toast node added to it is one announcement.
function listen() {
  const said = [];
  const observer = new window.MutationObserver(records => { for (const r of records) for (const node of r.addedNodes) if (node.textContent.trim()) said.push(node.textContent.trim()); });
  observer.observe(host(), { childList: true, subtree: true, characterData: true });
  return { said, flush: () => { said.push(...observer.takeRecords().flatMap(r => [...r.addedNodes].map(n => n.textContent.trim()).filter(Boolean))); observer.disconnect(); return said; } };
}

test('a library that is away, refreshed three times: one red toast, said once', async () => {
  clear();
  const state = { profileId: 'A', generation: 1, documents: [], barkparkDocs: [], settings: { barkpark: { enabled: true, server: 'https://one.example', dataset: 'production', catalogGeneration: 1 } } };
  const api = { docs: { list: async () => [] }, barkpark: { list: async () => { throw new Error('fetch failed'); } } };
  // As index.js wires it: the refresh's `once` goes through to the toast.
  const refresh = createLibraryRefresh({ state, api, render: () => {}, report: (message, options) => toast(message, 'error', undefined, null, options) });
  const ear = listen();
  for (let press = 0; press < 3; press += 1) await refresh();
  assert.deepEqual(shown(), ['The library did not answer. It restarts by itself.'], 'one toast, not three');
  assert.ok(host().querySelector('.bw-toast.err'));
  assert.deepEqual(ear.flush(), ['The library did not answer. It restarts by itself.'], 'the region says it once');
});

test('local notes that cannot be listed, refreshed three times: one red toast, said once', async () => {
  clear();
  const state = { profileId: 'A', generation: 1, documents: [], barkparkDocs: [], settings: { barkpark: { enabled: false } } };
  const api = { docs: { list: async () => { throw new Error('Could not read the notes folder'); } }, barkpark: { list: async () => [] } };
  const refresh = createLibraryRefresh({ state, api, render: () => {}, report: (message, options) => toast(message, 'error', undefined, null, options) });
  const ear = listen();
  for (let press = 0; press < 3; press += 1) await refresh();
  assert.deepEqual(shown(), ['Could not read the notes folder']);
  assert.deepEqual(ear.flush(), ['Could not read the notes folder']);
});

test('index.js hands the refresh\'s `once` on to the toast', () => {
  const source = fs.readFileSync(new URL('../renderer/src/index.js', import.meta.url), 'utf8');
  const wiring = /createLibraryRefresh\(\{[^\n]*report: \(message, options\) => toast\(message, 'error', undefined, null, options\)/;
  assert.match(source, wiring, 'the app\'s library refresh reports through toast with its options');
});

test('the same words again start the showing toast\'s time over; it goes its full time after the last one', () => {
  clear();
  toast('Could not save "Plan": Disk full', 'error', 1000, null, { once: 'save' });
  mock.timers.tick(900);
  toast('Could not save "Plan": Disk full', 'error', 1000, null, { once: 'save' });
  mock.timers.tick(900);
  assert.equal(shown().length, 1, 'still there 900 ms after the repeat');
  mock.timers.tick(100);
  assert.deepEqual(shown(), [], 'gone 1000 ms after the repeat');
});

test('under one `once`: different words, a different kind or a different button each get their own toast', () => {
  clear();
  const once = { once: 'save' };
  toast('Could not save "Plan": Disk full', 'error', 1000, null, once);
  toast('Could not save "Notes": Disk full', 'error', 1000, null, once);
  toast('Could not save "Plan": Disk full', 'info', 1000, null, once);
  toast('Could not save "Plan": Disk full', 'error', 1000, { label: 'Retry', run: () => {} }, once);
  assert.equal(shown().length, 4);
});

test('the same words under two different `once` names are two toasts', () => {
  clear();
  toast('Disk full', 'error', 1000, null, { once: 'save' });
  toast('Disk full', 'error', 1000, null, { once: 'import' });
  assert.equal(shown().length, 2);
});

test('two background chats both titled "New chat" ask for approval: both shown, both said', () => {
  clear();
  const ear = listen();
  // index.js attention(): toast(`"${chat.title}" needs your approval`), no `once`.
  toast('"New chat" needs your approval');
  mock.timers.tick(1000);
  toast('"New chat" needs your approval');
  assert.deepEqual(shown(), ['"New chat" needs your approval', '"New chat" needs your approval'], 'two events, two toasts');
  assert.deepEqual(ear.flush(), ['"New chat" needs your approval', '"New chat" needs your approval'], 'the region says each');
});

test('two untitled chats deleted in a row: each deletion is confirmed and said', () => {
  clear();
  const ear = listen();
  // chat-delete.js: toast(`Deleted “${title}”.`), no `once`.
  toast('Deleted “New chat”.');
  toast('Deleted “New chat”.');
  assert.equal(shown().length, 2);
  assert.deepEqual(ear.flush(), ['Deleted “New chat”.', 'Deleted “New chat”.']);
});

test('an error without `once` is not merged either: two failed saves with the same words are two toasts', () => {
  clear();
  const ear = listen();
  toast('Could not save "Plan": Disk full', 'error', 1000);
  toast('Could not save "Plan": Disk full', 'error', 1000);
  assert.equal(shown().length, 2);
  assert.equal(ear.flush().length, 2);
});

test('a repeated toast with a button keeps one button, which runs the newest action once', () => {
  clear();
  const runs = [];
  toast('Chat note not confirmed.', 'info', 1000, { label: 'Retry', run: () => runs.push('first') }, { once: 'clip' });
  toast('Chat note not confirmed.', 'info', 1000, { label: 'Retry', run: () => runs.push('second') }, { once: 'clip' });
  assert.equal(host().querySelectorAll('.bw-toast-action').length, 1);
  host().querySelector('.bw-toast-action').click();
  assert.deepEqual(runs, ['second']);
  assert.deepEqual(shown(), []);
});

test('a repeat while focus is in the toast leaves it held: it stays for the keyboard and focus stays put', () => {
  clear();
  toast('Chat note not confirmed.', 'info', 1000, { label: 'Retry', run: () => {} }, { once: 'clip' });
  const button = host().querySelector('.bw-toast-action');
  button.focus();
  toast('Chat note not confirmed.', 'info', 1000, { label: 'Retry', run: () => {} }, { once: 'clip' });
  mock.timers.tick(5000);
  assert.equal(shown().length, 1, 'held while focused');
  assert.equal(document.activeElement, button, 'the repeat did not move focus');
  document.getElementById('bw-palette-input').focus();
  mock.timers.tick(1000);
  assert.deepEqual(shown(), []);
});

test('once the toast has gone, the same words are a new toast and are said again', () => {
  clear();
  toast('The library did not answer. It restarts by itself.', 'error', 1000, null, { once: 'library-refresh' });
  mock.timers.tick(1000);
  assert.deepEqual(shown(), []);
  const ear = listen();
  toast('The library did not answer. It restarts by itself.', 'error', 1000, null, { once: 'library-refresh' });
  assert.equal(shown().length, 1);
  assert.equal(ear.flush().length, 1);
});
