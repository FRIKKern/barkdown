// Toasts speak to screen readers and wait for the keyboard (renderer/src/ui.js#toast): the app's #bw-toasts is a
// polite live region that announces each added toast by itself, and a toast is not taken away while focus is in it
// or the pointer is on its button. Run against the real renderer/index.html.
// A failure that a Settings line already says (that line is itself a live region) is not toasted as well: it would
// be said twice, since #bw-toasts stays exposed while Settings is open.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(appDir, 'renderer', 'index.html'), 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '');
const dom = new JSDOM(html, { url: 'http://localhost', pretendToBeVisual: true });
for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'customElements', 'CustomEvent', 'Node', 'NodeFilter', 'Event', 'KeyboardEvent', 'getComputedStyle']) {
  try { globalThis[name] = dom.window[name]; } catch { Object.defineProperty(globalThis, name, { value: dom.window[name], configurable: true }); }
}
if (!dom.window.HTMLElement.prototype.scrollIntoView) dom.window.HTMLElement.prototype.scrollIntoView = () => {};
// window.barkdown: every call answers with a calm empty value, on* calls return an unsubscribe; tests set what they need.
const handlers = {};
const bridge = (prefix = []) => new Proxy(function () {}, {
  get: (_, key) => (typeof key === 'symbol' || key === 'then') ? undefined : bridge([...prefix, key]),
  apply: (_, __, args) => {
    const name = prefix.join('.');
    if (handlers[name]) return handlers[name](...args);
    if (/^on[A-Z]/.test(prefix.at(-1))) return () => {};
    if (/(^|\.)(list|places|permissions|sources)$/.test(name)) return Promise.resolve([]);
    return Promise.resolve({});
  },
});
window.barkdown = bridge();
window.__barkdown = { prepareProfile: async () => {}, preparationStatus: async () => {} };
const { toast } = await import('../renderer/src/ui.js');
const { state } = await import('../renderer/src/state.js');
const { openSettings } = await import('../renderer/src/settings.js');

const host = () => document.getElementById('bw-toasts');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const shown = () => [...host().querySelectorAll('.bw-toast')].map(node => node.textContent.trim());
// What a screen reader is told: text added to a live region that nothing hides. Each addition is one announcement.
const LIVE = '[aria-live]:not([aria-live="off"]), [role="status"], [role="alert"], [role="log"]';
function listen() {
  const said = [];
  const observer = new window.MutationObserver(records => {
    for (const record of records) {
      const target = record.target.nodeType === 1 ? record.target : record.target.parentElement;
      if (!target?.closest(LIVE) || target.closest('[aria-hidden="true"], [hidden], [inert]')) continue;
      if (record.type === 'characterData') said.push(record.target.data);
      else for (const node of record.addedNodes) if (node.textContent.trim()) said.push(node.textContent);
    }
  });
  observer.observe(document.body, { subtree: true, childList: true, characterData: true });
  return { said, stop: () => observer.disconnect() };
}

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

test('pointer leaves → the toast goes after its time', async () => {
  toast('Saved page not confirmed.', 'info', 30, { label: 'Retry', run: () => {} });
  const button = host().querySelector('.bw-toast-action');
  button.dispatchEvent(new window.Event('pointerenter'));
  await wait(90);
  assert.equal(shown().length, 1, 'held under the pointer');
  button.dispatchEvent(new window.Event('pointerleave'));
  await wait(90);
  assert.deepEqual(shown(), [], 'gone once its time has run after the pointer left');
});

test('pointer leaves while focus is in → the toast stays, and focus stays on its button', async () => {
  toast('Chat note not confirmed.', 'info', 30, { label: 'Retry', run: () => {} });
  const button = host().querySelector('.bw-toast-action');
  button.dispatchEvent(new window.Event('pointerenter'));
  button.focus();
  button.dispatchEvent(new window.Event('pointerleave'));
  await wait(90);
  assert.deepEqual(shown(), ['Chat note not confirmed. Retry'], 'still there: focus is in it');
  assert.equal(document.activeElement, button, 'focus did not drop to the page');
  document.getElementById('bw-palette-input').focus();
  await wait(90);
  assert.deepEqual(shown(), [], 'goes its time after focus leaves');
});

test('a profile export that fails is said once: by the line under Export, not by a toast as well', async () => {
  state.settings = { userData: '/tmp/barkdown-test', theme: 'system', chatWidth: 60, provider: 'claude', model: 'claude-opus-5', approvals: 'none', providers: {}, providerBinary: {}, browser: {}, barkpark: { enabled: false, server: '', dataset: 'production', writes: false, local: { enabled: false, source: '' } } };
  handlers['profiles.status'] = async () => ({ enabled: true, profileId: 'main', profiles: [{ id: 'main', name: 'Main' }] });
  handlers['portable.chooseExport'] = async () => '/Volumes/Backup/barkdown-export';
  handlers['portable.export'] = async () => { throw new Error('[export_target] The folder is not empty. Choose an empty folder.'); };
  openSettings(() => {}, { pane: 'general' });
  await wait(60);
  const exportButton = document.getElementById('profile-export');
  assert.ok(exportButton, 'the Export button is shown');
  const line = document.getElementById('profile-export-status');
  assert.equal(line.getAttribute('role'), 'status', 'the line under Export is itself a live region');
  const ear = listen();
  exportButton.click();
  await wait(30);
  ear.stop();
  const words = 'The folder is not empty. Choose an empty folder.';
  assert.equal(line.textContent, words, 'the line says why');
  assert.equal(ear.said.filter(text => text.includes('folder is not empty')).length, 1, `said once, not twice: ${JSON.stringify(ear.said)}`);
  assert.deepEqual(shown(), [], 'no toast on top of the line');
  const dialog = document.getElementById('bw-dialog'); dialog.innerHTML = ''; dialog.hidden = true;
});
