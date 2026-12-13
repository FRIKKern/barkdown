// One toast per message (renderer/src/ui.js#toast). A library that is away fails every refresh the same way; each
// Try again used to add another red "The library did not answer…" toast, and at 390 px three of them stacked over
// the account row (WCAG 2.4.11). The same words while that toast still shows now add no toast and are not said
// again; the toast showing starts its time again. Driven by the real library refresh (library-refresh.js) on the
// real renderer/index.html, with a fake clock: no waiting.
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
  const refresh = createLibraryRefresh({ state, api, render: () => {}, report: message => toast(message, 'error') });
  const ear = listen();
  for (let press = 0; press < 3; press += 1) await refresh();
  assert.deepEqual(shown(), ['The library did not answer. It restarts by itself.'], 'one toast, not three');
  assert.ok(host().querySelector('.bw-toast.err'));
  assert.deepEqual(ear.flush(), ['The library did not answer. It restarts by itself.'], 'the region says it once');
});

test('the same words again start the showing toast\'s time over; it goes its full time after the last one', () => {
  clear();
  toast('Could not save "Plan": Disk full', 'error', 1000);
  mock.timers.tick(900);
  toast('Could not save "Plan": Disk full', 'error', 1000);
  mock.timers.tick(900);
  assert.equal(shown().length, 1, 'still there 900 ms after the repeat');
  mock.timers.tick(100);
  assert.deepEqual(shown(), [], 'gone 1000 ms after the repeat');
});

test('different words, a different kind or a different button each get their own toast', () => {
  clear();
  toast('Could not save "Plan": Disk full', 'error', 1000);
  toast('Could not save "Notes": Disk full', 'error', 1000);
  toast('Could not save "Plan": Disk full', 'info', 1000);
  toast('Could not save "Plan": Disk full', 'error', 1000, { label: 'Retry', run: () => {} });
  assert.equal(shown().length, 4);
});

test('a repeated toast with a button keeps one button, which runs the newest action once', () => {
  clear();
  const runs = [];
  toast('Chat note not confirmed.', 'info', 1000, { label: 'Retry', run: () => runs.push('first') });
  toast('Chat note not confirmed.', 'info', 1000, { label: 'Retry', run: () => runs.push('second') });
  assert.equal(host().querySelectorAll('.bw-toast-action').length, 1);
  host().querySelector('.bw-toast-action').click();
  assert.deepEqual(runs, ['second']);
  assert.deepEqual(shown(), []);
});

test('a repeat while focus is in the toast leaves it held: it stays for the keyboard and focus stays put', () => {
  clear();
  toast('Chat note not confirmed.', 'info', 1000, { label: 'Retry', run: () => {} });
  const button = host().querySelector('.bw-toast-action');
  button.focus();
  toast('Chat note not confirmed.', 'info', 1000, { label: 'Retry', run: () => {} });
  mock.timers.tick(5000);
  assert.equal(shown().length, 1, 'held while focused');
  assert.equal(document.activeElement, button, 'the repeat did not move focus');
  document.getElementById('bw-palette-input').focus();
  mock.timers.tick(1000);
  assert.deepEqual(shown(), []);
});

test('once the toast has gone, the same words are a new toast and are said again', () => {
  clear();
  toast('The library did not answer. It restarts by itself.', 'error', 1000);
  mock.timers.tick(1000);
  assert.deepEqual(shown(), []);
  const ear = listen();
  toast('The library did not answer. It restarts by itself.', 'error', 1000);
  assert.equal(shown().length, 1);
  assert.equal(ear.flush().length, 1);
});
