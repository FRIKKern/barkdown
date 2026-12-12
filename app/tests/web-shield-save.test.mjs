// Website tab › the shield's save (renderer/src/web-shield.js, wired in renderer/src/tabs/website.js), in jsdom with the
// real tab, a stubbed window.barkdown (the app API) whose settings.set the test answers by hand, and a stand-in
// <webview>. A press says what landed, once; a failed save is read back before anything is said, and when that
// cannot be read either the shield says Barkdown could not tell; a second press while saving does nothing; saves
// from two tabs keep both sites; an answer does not put back a newer settings write; a closed tab neither speaks
// nor reloads; focus stays where the person put it.
// The tab reads and writes no files, so there is no temp folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><body><div id="host"></div><button id="elsewhere">Chat</button><div id="bw-toasts"></div></body>', { url: 'http://localhost', pretendToBeVisual: true });
for (const name of ['window', 'Window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'CustomEvent', 'KeyboardEvent', 'MouseEvent', 'MutationObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'DOMParser']) {
  try { globalThis[name] = dom.window[name]; } catch { Object.defineProperty(globalThis, name, { value: dom.window[name], configurable: true }); }
}

// The settings "disk" and the saves on their way: each settings.set waits until the test lands or fails it.
const clone = value => JSON.parse(JSON.stringify(value));
let disk, saves, getFails;
const mergeBlocking = (saved, patch) => ({ ...saved, browser: { ...saved.browser, blocking: { ...saved.browser.blocking, ...(patch.browser?.blocking || {}) } } });
const api = {
  browser: { suggest: async () => [], onBlocked: () => () => {}, blockedCount: async () => 3, capture: async () => null, exportMarkdown: async () => null },
  app: { openExternal: async () => true },
  settings: {
    set: patch => new Promise((resolve, reject) => saves.push({
      patch,
      land: () => { disk = mergeBlocking(disk, patch); resolve(clone(disk)); },
      // `landed`: the write reached the disk before the call failed (a save that may have landed).
      fail: (message, { landed = false } = {}) => { if (landed) disk = mergeBlocking(disk, patch); reject(Object.assign(new Error(message), { displayMessage: message })); },
    })),
    get: async () => { if (getFails) throw new Error('The app is busy'); return clone(disk); },
  },
};
window.barkdown = api;

const { state } = await import('../renderer/src/state.js');
state.profileId = 'web-shield';
const { mountWebsite } = await import('../renderer/src/tabs/website.js');
const { resetShieldQueue } = await import('../renderer/src/web-shield.js');

const tick = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
const toasts = () => [...document.querySelectorAll('#bw-toasts .bw-toast')].map(node => ({ text: node.textContent.trim(), error: node.classList.contains('err') }));

let serial = 0;
function mount(url = 'https://site.example/page') {
  const host = document.getElementById('host');
  const tab = { id: 'web-' + (++serial), type: 'web', url };
  const controller = mountWebsite(tab, host, { tabChanged() {}, openBeside() {}, saveClip: async () => {} });
  const q = sel => controller.el.querySelector(sel);
  const view = q('#view');
  const reloads = [];
  Object.assign(view, { loadURL: async () => {}, reload: () => reloads.push(tab.url), getURL: () => tab.url, getWebContentsId: () => 7, canGoBack: () => false, canGoForward: () => false, setZoomFactor() {}, stopFindInPage() {}, findInPage() {} });
  view.dispatchEvent(new window.Event('dom-ready'));
  return { controller, shield: q('#shield'), reloads, tab };
}

function fresh(t) {
  resetShieldQueue();
  disk = { theme: 'light', browser: { mode: 'auto', blocking: { enabled: true, allow: ['kept.example'] } } };
  state.settings = clone(disk);
  saves = []; getFails = false;
  document.getElementById('bw-toasts').replaceChildren();
  document.getElementById('host').replaceChildren();
  const mounted = [];
  t.after(() => { for (const w of mounted) w.controller.destroy(); document.getElementById('bw-toasts').replaceChildren(); });
  return (...args) => { const w = mount(...args); mounted.push(w); return w; };
}

test('a press says it is saving, keeps focus, and once the save lands says so once and reloads the page', async t => {
  const open = fresh(t);
  const w = open();
  await tick();
  assert.equal(w.shield.textContent, '3 blocked');
  w.shield.focus();
  w.shield.click();
  assert.equal(w.shield.textContent, 'allowing…');
  assert.equal(w.shield.getAttribute('aria-busy'), 'true');
  assert.equal(w.shield.getAttribute('aria-disabled'), 'true', 'it is marked busy but not disabled, so it keeps focus');
  assert.equal(document.activeElement, w.shield);
  assert.deepEqual(toasts(), [], 'nothing is said before the save is answered');
  await tick();
  assert.equal(saves.length, 1);
  assert.deepEqual(saves[0].patch, { browser: { blocking: { allow: ['kept.example', 'site.example'] } } });
  assert.deepEqual(w.reloads, [], 'no reload before the save lands');
  saves[0].land();
  await tick();
  assert.deepEqual(toasts(), [{ text: 'Ads and trackers are now allowed on site.example. Reloading the page.', error: false }]);
  assert.deepEqual(w.reloads, ['https://site.example/page']);
  assert.equal(w.shield.textContent, 'ads on');
  assert.equal(w.shield.hasAttribute('aria-busy'), false);
  assert.equal(document.activeElement, w.shield, 'focus is still on the shield');
  assert.deepEqual(state.settings.browser.blocking.allow, ['kept.example', 'site.example']);
});

test('(d) a second press while the save is on its way starts no second save and says nothing more', async t => {
  const open = fresh(t);
  const w = open();
  await tick();
  w.shield.click(); w.shield.click();
  await tick();
  w.shield.click();
  await tick();
  assert.equal(saves.length, 1, 'one save for one intention');
  saves[0].land();
  await tick();
  assert.equal(saves.length, 1);
  assert.equal(toasts().length, 1, 'one message');
  assert.equal(w.reloads.length, 1, 'one reload');
  assert.deepEqual(disk.browser.blocking.allow, ['kept.example', 'site.example'], 'still allowed: a second press did not undo the first');
});

test('(a) a failed save is read back: not saved says "still blocked", and no reload', async t => {
  const open = fresh(t);
  const w = open();
  await tick();
  w.shield.click();
  await tick();
  saves[0].fail('Disk full');
  await tick();
  assert.deepEqual(toasts(), [{ text: 'Ads and trackers are still blocked on site.example: the change was not saved (Disk full). Press the shield to try again.', error: true }]);
  assert.deepEqual(w.reloads, []);
  assert.equal(w.shield.textContent, '3 blocked');
  assert.equal(w.shield.hasAttribute('aria-disabled'), false, 'the shield can be pressed again');
});

test('(a) a save that failed after it landed is read back and said as landed', async t => {
  const open = fresh(t);
  const w = open();
  await tick();
  w.shield.click();
  await tick();
  saves[0].fail('The window was busy', { landed: true });
  await tick();
  assert.deepEqual(toasts(), [{ text: 'Ads and trackers are now allowed on site.example. Reloading the page.', error: false }]);
  assert.equal(w.reloads.length, 1);
  assert.equal(w.shield.textContent, 'ads on');
});

test('(a) when neither the save nor the read-back answers, it says Barkdown could not tell, and claims nothing', async t => {
  const open = fresh(t);
  const w = open();
  await tick();
  w.shield.click();
  await tick();
  getFails = true;
  saves[0].fail('The connection to the app closed', { landed: true });
  await tick();
  const said = toasts();
  assert.equal(said.length, 1);
  assert.match(said[0].text, /^Barkdown could not tell whether ads and trackers are now allowed on site\.example \(The connection to the app closed\)\. Press the shield to try again/);
  assert.doesNotMatch(said[0].text, /still blocked|not saved|Reloading/);
  assert.equal(w.shield.dataset.unsure, 'true');
  assert.match(w.shield.title, /could not tell/);
  assert.deepEqual(w.reloads, [], 'no reload for a change that may not have been made');
  // Pressing again tries the same change again.
  getFails = false;
  w.shield.click();
  await tick();
  assert.deepEqual(saves[1].patch, { browser: { blocking: { allow: ['kept.example', 'site.example'] } } });
});

test('(b) two tabs allowing two sites keep both, and a newer settings write is not put back by an older answer', async t => {
  const open = fresh(t);
  const a = open('https://one.example/');
  const b = open('https://two.example/');
  await tick();
  a.shield.click();
  b.shield.click();
  await tick();
  assert.equal(saves.length, 1, 'the second tab waits for the first save');
  // Meanwhile the Settings sheet saved the theme: newer than the answer the shield will get.
  state.settings = { ...state.settings, theme: 'dark' };
  saves[0].land();
  await tick();
  assert.equal(saves.length, 2);
  assert.deepEqual(saves[1].patch, { browser: { blocking: { allow: ['kept.example', 'one.example', 'two.example'] } } }, 'built on the first save');
  saves[1].land();
  await tick();
  assert.deepEqual(disk.browser.blocking.allow, ['kept.example', 'one.example', 'two.example']);
  assert.deepEqual(state.settings.browser.blocking.allow, ['kept.example', 'one.example', 'two.example']);
  assert.equal(state.settings.theme, 'dark', 'only the allow list came from the answer');
  assert.equal(a.shield.textContent, 'ads on');
  assert.equal(b.shield.textContent, 'ads on');
});

test('(b) a tab on the same site redraws its shield when another tab saves', async t => {
  const open = fresh(t);
  const a = open('https://same.example/a');
  const b = open('https://same.example/b');
  await tick();
  a.shield.click();
  await tick();
  saves[0].land();
  await tick();
  assert.equal(b.shield.textContent, 'ads on', 'the other tab no longer shows the old state');
});

test('(c) a tab closed while its save is on its way neither speaks, nor reloads, nor draws; the saved list is kept', async t => {
  const open = fresh(t);
  const w = open();
  await tick();
  document.getElementById('elsewhere').focus();
  w.shield.click();
  await tick();
  w.controller.destroy();
  saves[0].land();
  await tick();
  assert.deepEqual(toasts(), []);
  assert.deepEqual(w.reloads, []);
  assert.equal(w.shield.textContent, 'allowing…', 'the closed tab was not drawn');
  assert.equal(document.activeElement, document.getElementById('elsewhere'));
  assert.deepEqual(state.settings.browser.blocking.allow, ['kept.example', 'site.example'], 'what is saved is known to the other tabs');
});

test('(c) a tab closed while a failed save is read back says nothing', async t => {
  const open = fresh(t);
  const w = open();
  await tick();
  w.shield.click();
  await tick();
  w.controller.destroy();
  saves[0].fail('Disk full');
  await tick();
  assert.deepEqual(toasts(), []);
  assert.deepEqual(w.reloads, []);
});

test('(e) focus that moved elsewhere during the save stays there when it lands or fails', async t => {
  const open = fresh(t);
  const w = open();
  await tick();
  w.shield.focus();
  w.shield.click();
  await tick();
  const elsewhere = document.getElementById('elsewhere');
  elsewhere.focus();
  saves[0].land();
  await tick();
  assert.equal(document.activeElement, elsewhere);
  w.shield.focus();
  w.shield.click();
  await tick();
  elsewhere.focus();
  saves[1].fail('Disk full');
  await tick();
  assert.equal(document.activeElement, elsewhere);
});
