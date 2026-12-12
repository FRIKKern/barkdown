// In-app dialogs (renderer/src/dialogs.js) for keyboard and screen reader users: a sheet is modal, Tab stays in it,
// closing gives focus back to what opened it, and a sheet opened from another sheet stacks on top of it instead of
// throwing it away, so Escape on a confirm keeps what was typed in Settings. A late close from a sheet that is no
// longer on top (a save or load that lands after another sheet opened) never hides the newer sheet or moves focus.
// The last rows run the real Deleted notes sheet (renderer/src/paper-recovery.js) and the real Settings sheet
// (renderer/src/settings.js) against a fake app API: opening a sheet that is already open reuses it, Switch to Paper
// closes Settings before the hold, and keys in the preparation notice or a native modal <dialog> are left alone.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

const html = fs.readFileSync(new URL('../renderer/index.html', import.meta.url), 'utf8');
const body = html.slice(html.indexOf('<body'), html.indexOf('<script src="dist/app.js"'));
const dom = new JSDOM(`<!doctype html>${body}</body>`, { url: 'http://localhost', pretendToBeVisual: true });
for (const name of ['window', 'document', 'HTMLElement', 'customElements', 'CustomEvent', 'Event', 'KeyboardEvent', 'Node', 'getComputedStyle', 'localStorage']) globalThis[name] = dom.window[name];
// The buttons that open sheets live in the app, beside the dialog layer, as they do in the window.
document.getElementById('app').insertAdjacentHTML('beforeend', '<button id="opener">Settings</button><button id="elsewhere">Elsewhere</button>');
const fake = { calls: [], recover: null, prepared: 0 };
// Every app API call the Settings sheet makes that a row does not name stays pending: no row depends on it.
const pending = () => { const call = () => {}; call.then = () => call; call.catch = () => call; call.finally = () => call; return call; };
const anyApi = new Proxy({}, { get: (_, key) => key === 'then' ? undefined : new Proxy(() => pending(), { get: (__, k) => k === 'then' ? undefined : () => pending() }) });
const known = {
  barkpark: {
    deletedNotes: async () => { fake.calls.push('list'); return { binding: 'b1', records: [{ key: 'k1', title: 'Field notes', status: 'deleted', at: Date.now() - 60000 }] }; },
    recoverNote: (key, binding) => { fake.calls.push(`recover ${key} ${binding}`); return new Promise((resolve, reject) => { fake.recover = { resolve, reject }; }); },
    checkDeletion: async () => {},
  },
  migration: { status: async () => ({ selection: { status: 'none' } }), switch: () => pending() },
};
window.barkdown = new Proxy(known, { get: (target, key) => key in target ? new Proxy(target[key], { get: (t, k) => k in t ? t[k] : anyApi[key][k] }) : anyApi[key] });
const { openDialog, askText, askConfirm, isTopDialog } = await import('../renderer/src/dialogs.js');
const { el } = await import('../renderer/src/ui.js');
const { openDeletedNotes } = await import('../renderer/src/paper-recovery.js');
const { state } = await import('../renderer/src/state.js');
const { openSettings } = await import('../renderer/src/settings.js');
const { openGoalView } = await import('../renderer/src/goals.js');
const { openOriginalHistory } = await import('../renderer/src/original-history.js');
const { openProviderLogin } = await import('../renderer/src/provider-login.js');

const $ = selector => document.querySelector(selector);
const backdrop = () => $('#bw-dialog');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const press = (key, extra = {}) => (document.activeElement || document.body).dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra }));
const sheet = (label = 'Settings') => el(`<section class="bw-sheet" role="dialog" aria-label="${label}"><input data-name type="text"><button data-first>First</button><button data-ask>Ask</button><button data-last>Last</button></section>`);
const shown = node => node.isConnected && node.style.display !== 'none';

beforeEach(async () => {
  endHold(); document.querySelectorAll('dialog').forEach(n => n.remove());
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

// ---- Settings, preparation and native dialogs (fake app API) ----
state.settings = { theme: 'system', chatWidth: 60, providers: {}, userData: '/fake/user-data', barkpark: { enabled: true, server: '', dataset: 'production', local: { enabled: true } } };
function endHold() { document.querySelector('.bw-preparation-notice')?.remove(); const app = document.getElementById('app'); app.inert = false; app.removeAttribute('inert'); }
const settingsCount = () => document.querySelectorAll('.bw-settings').length;
// The preparation notice sits beside the app, not in it. The hold makes the app inert and the notice takes focus.
const showNotice = () => {
  const notice = $('.bw-preparation-notice') || el('<aside class="bw-preparation-notice" role="status"><p>Preparing</p><button data-abort>Cancel preparation</button><select aria-label="Preparation profile"></select><button data-switch>Switch</button></aside>');
  document.body.append(notice); notice.querySelector('[data-abort]').focus();
  return notice;
};
window.__barkdown = { prepareProfile: () => {
  fake.prepared++;
  document.getElementById('app').inert = true; document.getElementById('app').setAttribute('inert', '');
  showNotice();
  return pending();
} };

test('Settings opened again while it is open (Cmd+, twice) is the same sheet, on the pane asked for', async () => {
  openSettings(() => {});
  const first = $('.bw-settings');
  try {
  first.querySelector('#bp-dataset').value = 'typed';
  openSettings(() => {});
  assert.equal(settingsCount(), 1, 'one Settings sheet, not two sharing element ids');
  assert.equal($('.bw-settings'), first);
  assert.equal(first.querySelector('#bp-dataset').value, 'typed', 'what was typed is still there');
  assert.equal(first.contains(document.activeElement), true, 'focus is in the open sheet');
  openSettings(() => {}, { pane: 'barkpark' });
  assert.equal(settingsCount(), 1);
  assert.equal(first.querySelector('nav [data-pane="barkpark"]').getAttribute('aria-selected'), 'true', 'a pane asked for is shown');
  } finally { document.querySelectorAll('.bw-settings [data-act="cancel"]').forEach(b => b.click()); }
  assert.equal(settingsCount(), 0);
});

test('Switch to Paper, confirmed: Settings closes before the hold, and Tab in the preparation notice is left alone', async () => {
  fake.prepared = 0;
  openSettings(() => {}, { pane: 'barkpark' });
  await wait(10);
  const switchBtn = $('.bw-settings [data-act="switch-paper"]');
  assert.equal(switchBtn.disabled, false, 'the switch is offered');
  switchBtn.focus(); switchBtn.click();
  await wait(30);
  $('.bw-ask [data-ok]').click();
  await wait(10);
  assert.equal(fake.prepared, 1, 'the hold started');
  assert.equal(settingsCount(), 0, 'no Settings sheet is left under the notice');
  assert.equal(backdrop().hidden, true, 'the dialog layer is down');
  const notice = $('.bw-preparation-notice'), abort = notice.querySelector('[data-abort]');
  assert.equal(document.activeElement, abort);
  const tab = new dom.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
  abort.dispatchEvent(tab);
  assert.equal(tab.defaultPrevented, false, 'Tab moves on inside the notice (the browser does that)');
  assert.equal(document.activeElement, abort, 'nothing pulled focus back into the inert app');
});

test('a sheet left up beside the preparation notice, or under its hold, does not take Tab or Escape from it', () => {
  let dismissed = 0;
  const node = sheet();
  const close = openDialog(node, { onDismiss: () => { dismissed++; } });
  const keysStayInNotice = phase => {
    const abort = $('.bw-preparation-notice [data-abort]');
    for (const key of ['Tab', 'Escape']) {
      const event = new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      abort.dispatchEvent(event);
      assert.equal(event.defaultPrevented, false, `${key} is the notice's (${phase})`);
    }
    assert.equal(document.activeElement, abort, phase);
    assert.equal(dismissed, 0, `Escape did not cancel the sheet (${phase})`);
    return abort;
  };
  try {
    showNotice();
    keysStayInNotice('the notice after a hold, app not inert');
    window.__barkdown.prepareProfile();
    const abort = keysStayInNotice('under the hold');
    abort.blur();
    press('Escape');
    assert.equal(dismissed, 0, 'with the app inert, Escape on the page body does not reach the sheet either');
  } finally { endHold(); close(); }
});

test('focus in a native modal <dialog> (Retained drafts) over a sheet: the sheet ignores Tab and Escape', () => {
  for (const where of [document.body, document.getElementById('app')]) {
    let dismissed = 0;
    const node = sheet();
    const close = openDialog(node, { onDismiss: () => { dismissed++; } });
    const native = el('<dialog class="bw-retained-drafts" aria-label="Retained drafts"><button data-close>Close</button><select aria-label="Retained draft"></select></dialog>');
    where.append(native); native.setAttribute('open', '');
    try {
      native.querySelector('[data-close]').focus();
      for (const key of ['Tab', 'Escape']) {
        const event = new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
        document.activeElement.dispatchEvent(event);
        assert.equal(event.defaultPrevented, false, `${key} is the native dialog's (in ${where.id || 'body'})`);
      }
      assert.equal(document.activeElement, native.querySelector('[data-close]'), 'focus stays in the native dialog');
      assert.equal(dismissed, 0, 'Escape did not cancel the sheet under it');
    } finally { native.remove(); close(); }
  }
});

test('Deleted notes opened again while open is the same sheet', async () => {
  await openDeletedNotes({ refresh: async () => {}, openPaper: () => {} });
  const node = $('.bw-paper-recovery');
  await openDeletedNotes({ refresh: async () => {}, openPaper: () => {} });
  assert.equal(document.querySelectorAll('.bw-paper-recovery').length, 1);
  assert.equal($('.bw-paper-recovery'), node);
  node.querySelector('[data-close]').click();
});

test('Goals, Original history and Sign in opened again while open are the same sheet; Goals for another chat replace the old ones', async () => {
  const count = selector => document.querySelectorAll(selector).length;
  const goals = chatId => openGoalView({ owner: { profileId: 'p1', generation: 1, chatId }, service: { list: async () => [] }, openChat: () => {} });
  try {
    const view = goals('c1');
    const first = $('.bw-goals');
    assert.equal(goals('c1'), view, 'the open view comes back');
    assert.equal(count('.bw-goals'), 1, 'one Goals sheet');
    goals('c2');
    assert.equal(count('.bw-goals'), 1, 'Goals for another chat replace, not stack');
    assert.equal(first.isConnected, false);
    $('.bw-goals [data-close]').click();
    assert.equal(count('.bw-goals'), 0);

    openOriginalHistory(); // its backup list stays pending with the fake API
    const history = $('.bw-original-history');
    openOriginalHistory();
    assert.equal(count('.bw-original-history'), 1, 'one Original history sheet');
    assert.equal($('.bw-original-history'), history, 'the same sheet, not a fresh one');
    $('.bw-original-history [data-close]').click();

    openProviderLogin('claude'); openProviderLogin('claude');
    assert.equal(count('.bw-sign-in-sheet'), 1, 'one Sign in sheet per provider');
    $('.bw-sign-in-sheet [data-login-close]').click();
  } finally {
    for (const selector of ['.bw-goals [data-close]', '.bw-original-history [data-close]', '.bw-sign-in-sheet [data-login-close]']) document.querySelectorAll(selector).forEach(b => b.click());
  }
  assert.equal(backdrop().hidden, true);
});
