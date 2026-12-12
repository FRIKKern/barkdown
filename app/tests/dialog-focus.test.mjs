// In-app dialogs (renderer/src/dialogs.js) for keyboard and screen reader users: a sheet is modal, Tab stays in it,
// closing gives focus back to what opened it, and a sheet opened from another sheet stacks on top of it instead of
// throwing it away, so Escape on a confirm keeps what was typed in Settings. A late close from a sheet that is no
// longer on top (a save or load that lands after another sheet opened) never hides the newer sheet or moves focus.
// The last rows run the real Deleted notes sheet (renderer/src/paper-recovery.js) against a fake app API.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

const html = fs.readFileSync(new URL('../renderer/index.html', import.meta.url), 'utf8');
const body = html.slice(html.indexOf('<body'), html.indexOf('<script src="dist/app.js"'));
const dom = new JSDOM(`<!doctype html>${body}<button id="opener">Settings</button><button id="elsewhere">Elsewhere</button></body>`, { url: 'http://localhost', pretendToBeVisual: true });
for (const name of ['window', 'document', 'HTMLElement', 'customElements', 'CustomEvent', 'Event', 'KeyboardEvent', 'Node', 'getComputedStyle', 'localStorage']) globalThis[name] = dom.window[name];
const fake = { calls: [], recover: null };
window.barkdown = {
  barkpark: {
    deletedNotes: async () => { fake.calls.push('list'); return { binding: 'b1', records: [{ key: 'k1', title: 'Field notes', status: 'deleted', at: Date.now() - 60000 }] }; },
    recoverNote: (key, binding) => { fake.calls.push(`recover ${key} ${binding}`); return new Promise((resolve, reject) => { fake.recover = { resolve, reject }; }); },
    checkDeletion: async () => {},
  },
};
const { openDialog, askText, askConfirm, isTopDialog } = await import('../renderer/src/dialogs.js');
const { el } = await import('../renderer/src/ui.js');
const { openDeletedNotes } = await import('../renderer/src/paper-recovery.js');

const $ = selector => document.querySelector(selector);
const backdrop = () => $('#bw-dialog');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const press = (key, extra = {}) => (document.activeElement || document.body).dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra }));
const sheet = (label = 'Settings') => el(`<section class="bw-sheet" role="dialog" aria-label="${label}"><input data-name type="text"><button data-first>First</button><button data-ask>Ask</button><button data-last>Last</button></section>`);
const shown = node => node.isConnected && node.style.display !== 'none';

beforeEach(async () => {
  press('Escape'); press('Escape'); press('Escape');
  await wait(25);
  assert.equal(backdrop().hidden, true, 'every sheet from the last row is closed');
  $('#opener').focus();
});

test('a sheet is modal, and closing it gives focus back to the button that opened it', () => {
  const node = sheet();
  const close = openDialog(node);
  assert.equal(node.getAttribute('aria-modal'), 'true');
  assert.equal(backdrop().hidden, false);
  node.querySelector('[data-first]').focus();
  close();
  assert.equal(backdrop().hidden, true);
  assert.equal(document.activeElement, $('#opener'), 'focus is back on Settings, not on the page body');
});

test('Escape on a confirm resolves it once and gives focus back to its opener', async () => {
  const answer = askConfirm('Delete it?', { title: 'Delete?' });
  await wait(25);
  assert.equal(document.activeElement.dataset.ok, '', 'the confirm button has focus');
  press('Escape');
  assert.equal(await answer, false);
  assert.equal(document.activeElement, $('#opener'));
});

test('Tab and Shift+Tab stay inside the sheet', () => {
  const node = sheet();
  const close = openDialog(node);
  const first = node.querySelector('[data-name]'), last = node.querySelector('[data-last]');
  press('Tab');
  assert.equal(document.activeElement, first, 'from the opener behind the backdrop, Tab goes into the sheet');
  press('Tab', { shiftKey: true });
  assert.equal(document.activeElement, last, 'Shift+Tab on the first control wraps to the last');
  press('Tab');
  assert.equal(document.activeElement, first, 'Tab on the last control wraps to the first');
  close();
});

test('a confirm opened from a sheet stacks on it: Escape closes only the confirm, and typed values and focus come back', async () => {
  const node = sheet();
  let settingsDismissed = 0;
  const close = openDialog(node, { onDismiss: () => { settingsDismissed++; close(); } });
  node.querySelector('[data-name]').value = 'Typed, not saved';
  node.querySelector('[data-ask]').focus();
  const answer = askConfirm('Switch?', { title: 'Switch to Paper?' });
  assert.equal(node.isConnected, true, 'Settings is kept under the confirm');
  assert.equal(shown(node), false, 'and hidden while the confirm is up');
  await wait(25);
  press('Escape');
  assert.equal(await answer, false);
  assert.equal(settingsDismissed, 0, 'Escape on the confirm does not also cancel Settings');
  assert.equal(shown(node), true);
  assert.equal(node.querySelector('[data-name]').value, 'Typed, not saved');
  assert.equal(document.activeElement, node.querySelector('[data-ask]'), 'focus is back on the button that asked');
  press('Escape');
  assert.equal(settingsDismissed, 1);
  assert.equal(document.activeElement, $('#opener'));
});

test('a late close from the sheet below never hides the sheet on top, and does not move focus', () => {
  const below = sheet('Settings');
  const closeBelow = openDialog(below);
  below.querySelector('[data-ask]').focus();
  const top = sheet('Sign in');
  const closeTop = openDialog(top);
  document.activeElement.blur();
  closeBelow();
  assert.equal(below.isConnected, false, 'the sheet below is gone');
  assert.equal(backdrop().hidden, false, 'the dialog layer stays up');
  assert.equal(shown(top), true, 'the sheet on top stays');
  assert.equal(isTopDialog(top), true);
  assert.equal(document.activeElement, document.body, 'focus is not sent to the closed sheet\'s opener');
  closeBelow();
  assert.equal(shown(top), true, 'a second close of the same sheet is a no-op');
  top.querySelector('[data-first]').focus();
  closeTop();
  assert.equal(backdrop().hidden, true);
  assert.equal(document.activeElement, $('#opener'), 'its opener went with the sheet below, so focus goes to what opened that');
});

test('a close after focus went somewhere else leaves focus there', () => {
  const close = openDialog(sheet());
  $('#elsewhere').focus();
  close();
  assert.equal(document.activeElement, $('#elsewhere'));
});

test('a text question replaced within its first moment does not pull focus into the hidden field', async () => {
  const answer = askText({ title: 'Rename chat', value: 'Old' });
  const top = sheet('Sign in');
  const closeTop = openDialog(top);
  top.querySelector('[data-first]').focus();
  await wait(30);
  assert.equal(document.activeElement, top.querySelector('[data-first]'), 'focus stays in the sheet on top');
  closeTop();
  press('Escape');
  assert.equal(await answer, null);
});

test('Deleted notes (fake app API): Close gives focus back to its opener', async () => {
  await openDeletedNotes({ refresh: async () => {}, openPaper: () => {} });
  const node = $('.bw-paper-recovery');
  assert.equal(node.getAttribute('aria-modal'), 'true');
  assert.match(node.textContent, /Field notes/);
  node.querySelector('[data-close]').focus();
  node.querySelector('[data-close]').click();
  assert.equal(node.isConnected, false);
  assert.equal(document.activeElement, $('#opener'));
});

test('Deleted notes (fake app API): a recovery that lands under a newer sheet opens the paper but leaves that sheet and its focus alone', async () => {
  const opened = [];
  fake.calls.length = 0;
  await openDeletedNotes({ refresh: async () => {}, openPaper: paper => opened.push(paper.id) });
  const node = $('.bw-paper-recovery');
  node.querySelector('[data-recover]').focus();
  node.querySelector('[data-recover]').click();
  const top = sheet('Sign in');
  const closeTop = openDialog(top);
  top.querySelector('[data-first]').focus();
  fake.recover.resolve({ id: 'copy-1' });
  await wait(10);
  assert.deepEqual(fake.calls, ['list', 'recover k1 b1']);
  assert.deepEqual(opened, ['copy-1'], 'one recovery, one paper');
  assert.equal(node.isConnected, false, 'Deleted notes closed itself');
  assert.equal(shown(top), true, 'the newer sheet is still up');
  assert.equal(document.activeElement, top.querySelector('[data-first]'));
  closeTop();
});
