// Toasts speak to screen readers and wait for the keyboard (renderer/src/ui.js#toast): the app's #bw-toasts is a
// polite live region that announces each added toast by itself, and a toast is not taken away while focus is in it
// or the pointer is on its button. Run against the real renderer/index.html.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(appDir, 'renderer', 'index.html'), 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '');
const dom = new JSDOM(html, { url: 'http://localhost', pretendToBeVisual: true });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
const { toast } = await import('../renderer/src/ui.js');

const host = () => document.getElementById('bw-toasts');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const shown = () => [...host().querySelectorAll('.bw-toast')].map(node => node.textContent.trim());

test('the toast stack is a polite live region that says each new toast by itself and not its removal', () => {
  const region = host();
  assert.equal(region.getAttribute('aria-live'), 'polite');
  assert.equal(region.getAttribute('aria-atomic'), 'false', 'only the added toast is said, not every toast still showing');
  assert.equal(region.getAttribute('aria-relevant'), 'additions', 'a toast that goes away is not said');
  assert.ok(!['status', 'alert', 'log', 'marquee', 'timer'].includes(region.getAttribute('role')), 'no role that would change how it is said');
  assert.equal(region.closest('[aria-hidden="true"], [hidden]'), null, 'nothing hides the region from the reader');
});

test('an error and a toast with a button land in the region, the button named in what is said', async () => {
  toast('Could not save "Plan": Disk full', 'error', 20);
  toast('The kept words are back in the note.', 'info', 20, { label: 'View retained drafts', run: () => {} });
  assert.deepEqual(shown(), ['Could not save "Plan": Disk full', 'The kept words are back in the note. View retained drafts']);
  assert.ok(host().querySelector('.bw-toast.err'));
  await wait(60);
  assert.deepEqual(shown(), [], 'both go after their time');
});

test('a toast stays while focus is in it and goes its time after focus leaves', async () => {
  let runs = 0;
  toast('Chat note not confirmed.', 'info', 30, { label: 'Retry', run: () => { runs += 1; } });
  const button = host().querySelector('.bw-toast-action');
  button.focus();
  assert.equal(document.activeElement, button);
  await wait(90);
  assert.deepEqual(shown(), ['Chat note not confirmed. Retry'], 'still there for the keyboard');
  document.getElementById('bw-palette-input').focus();
  await wait(10);
  assert.equal(shown().length, 1, 'its time starts again when focus leaves');
  await wait(60);
  assert.deepEqual(shown(), []);
  assert.equal(runs, 0);
});

test('a toast stays while the pointer is on its button; pressing the button closes it and runs its action once', async () => {
  let runs = 0;
  toast('Saved page not confirmed.', 'info', 30, { label: 'Retry', run: () => { runs += 1; } });
  const button = host().querySelector('.bw-toast-action');
  button.dispatchEvent(new window.Event('pointerenter'));
  await wait(90);
  assert.equal(shown().length, 1, 'held under the pointer');
  button.dispatchEvent(new window.Event('pointerleave'));
  await wait(10);
  assert.equal(shown().length, 1);
  button.click();
  assert.deepEqual(shown(), []);
  await wait(60);
  assert.equal(runs, 1);
});
