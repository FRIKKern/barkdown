// Website tab › a page that does not load (renderer/src/tabs/website.js) in jsdom, with the real tab, a stubbed
// window.barkdown (the app API the tab calls) and a stand-in <webview> whose Electron events the test fires the
// way Electron does (did-start-navigation, did-fail-load, did-navigate, render-process-gone). The failure says
// what happened and what to do, in words, as an alert, with Try again and Open in your browser; an older
// failure never covers a newer page; a closed tab neither writes nor moves focus; one message at a time;
// focus moves to the page after Try again only if it is still on the button.
// The tab reads and writes no files, so unlike tests/project-explorer.test.mjs there is no temp folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><body><div id="host"></div><button id="elsewhere">Chat</button><div id="bw-toasts"></div></body>', { url: 'http://localhost', pretendToBeVisual: true });
for (const name of ['window', 'Window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'MutationObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'DOMParser']) {
  try { globalThis[name] = dom.window[name]; } catch { Object.defineProperty(globalThis, name, { value: dom.window[name], configurable: true }); }
}
// Chromium's focus fixup: a focused element that leaves the document, or is hidden, leaves focus on the page.
const focused = () => { const active = document.activeElement; return active && active.isConnected && !active.closest('[hidden]') ? active : document.body; };

const opened = [];
const api = {
  browser: { suggest: async () => [], onBlocked: () => () => {}, blockedCount: async () => 0, capture: async () => null, exportMarkdown: async () => null },
  app: { openExternal: async url => { opened.push(url); return true; } },
  settings: { set: async patch => patch },
};
window.barkdown = api;

const { state } = await import('../renderer/src/state.js');
state.profileId = 'web-errors';
const { mountWebsite, loadFailureText } = await import('../renderer/src/tabs/website.js');

const tick = async (n = 4) => { for (let i = 0; i < n; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
let serial = 0;
function mount(tab = {}) {
  const host = document.getElementById('host');
  host.innerHTML = '';
  const t = { id: 'web-' + (++serial), type: 'web', url: 'https://start.example/', ...tab };
  const changes = [];
  const ctx = { tabChanged: x => changes.push({ ...x }), openBeside() {}, saveClip: async () => {} };
  const controller = mountWebsite(t, host, ctx);
  const q = sel => controller.el.querySelector(sel);
  const view = q('#view');
  // The stand-in webview: focusable like Electron's, and it records what the tab asked of it.
  const calls = [];
  view.tabIndex = -1;
  Object.assign(view, {
    loadURL: async url => { calls.push(['loadURL', url]); }, reload: () => calls.push(['reload']), getURL: () => t.url, getWebContentsId: () => 7,
    canGoBack: () => false, canGoForward: () => false, setZoomFactor() {}, stopFindInPage() {}, findInPage() {},
  });
  const fire = (name, detail = {}) => view.dispatchEvent(Object.assign(new window.Event(name), detail));
  fire('dom-ready');
  const error = () => q('#error');
  const shown = () => (error().hidden ? '' : error().textContent);
  return { controller, q, view, fire, error, shown, calls, changes, tab: t };
}
const fail = (url, errorCode = -105, errorDescription = 'ERR_NAME_NOT_RESOLVED') => ({ errorCode, errorDescription, validatedURL: url, isMainFrame: true });
const start = url => ({ url, isMainFrame: true, isInPlace: false });

test('a page that cannot be found says so in words, as an alert, with Try again and Open in your browser', async t => {
  const w = mount();
  t.after(() => w.controller.destroy());
  w.fire('did-start-navigation', start('https://nowhere.example/'));
  w.fire('did-fail-load', fail('https://nowhere.example/'));
  const text = w.shown();
  assert.equal(w.error().getAttribute('role'), 'alert', 'a screen reader reads the failure when it appears');
  assert.match(text, /nowhere\.example could not be found\./, 'it names the site and says what happened');
  assert.match(text, /Check the address for typos/, 'it says what to do');
  assert.doesNotMatch(text, /ERR_|-105|https:\/\//, 'no Chromium code and no full address');
  const buttons = [...w.error().querySelectorAll('button')].map(b => b.textContent);
  assert.deepEqual(buttons, ['Try again', 'Open in your browser']);

  w.error().querySelector('[data-act="external"]').click(); await tick();
  assert.deepEqual(opened.splice(0), ['https://nowhere.example/']);
  assert.doesNotMatch(w.shown(), /opened in your browser|Opened/i, 'it does not claim the browser opened');
});

test('loadFailureText: offline, refused, timed out, certificate, blocked, redirects, and anything else', () => {
  assert.equal(loadFailureText(-106, 'ERR_INTERNET_DISCONNECTED', 'https://a.example/x').title, 'You are offline, so a.example could not be opened.');
  assert.match(loadFailureText(-102, 'ERR_CONNECTION_REFUSED', 'http://localhost:18080/').title, /^localhost:18080 refused the connection\.$/);
  assert.match(loadFailureText(-102, '', 'http://localhost:18080/').advice, /start it, then press Try again/);
  assert.match(loadFailureText(-118, 'ERR_CONNECTION_TIMED_OUT', 'https://slow.example/').title, /took too long to answer/);
  assert.match(loadFailureText(-202, 'ERR_CERT_AUTHORITY_INVALID', 'https://self.example/').title, /could not prove it is the site it says it is/);
  assert.match(loadFailureText(-20, 'ERR_BLOCKED_BY_CLIENT', 'https://ads.example/').advice, /shield/);
  assert.match(loadFailureText(-310, 'ERR_TOO_MANY_REDIRECTS', 'https://loop.example/').title, /kept sending the page somewhere else/);
  assert.equal(loadFailureText(-999, 'ERR_SOMETHING_NEW', 'https://new.example/').title, 'new.example could not be opened (something new).');
  assert.equal(loadFailureText(-999, '', 'not a url').title, 'The page could not be opened.');
  assert.match(loadFailureText(-105, '', 'https://x.example/', { again: true }).title, /^Still not loaded\. /);
});

test('Try again keeps focus while it loads, then gives it to the page; a page that loads clears the message', async t => {
  const w = mount();
  t.after(() => w.controller.destroy());
  w.fire('did-start-navigation', start('https://down.example/'));
  w.fire('did-fail-load', fail('https://down.example/', -102, 'ERR_CONNECTION_REFUSED'));
  const retry = w.error().querySelector('[data-act="retry"]');
  retry.focus(); retry.click();
  assert.deepEqual(w.calls.at(-1), ['loadURL', 'https://down.example/']);
  assert.equal(focused(), retry, 'focus stays on the button while the page loads');
  assert.equal(retry.getAttribute('aria-disabled'), 'true');
  assert.equal(retry.textContent, 'Trying again…');

  // It fails again: the message says so (and is read out again), focus stays on Try again.
  w.fire('did-start-navigation', start('https://down.example/'));
  w.fire('did-fail-load', fail('https://down.example/', -102, 'ERR_CONNECTION_REFUSED'));
  assert.match(w.shown(), /^Still not loaded\. down\.example refused the connection/);
  assert.equal(focused().dataset.act, 'retry', 'a retry that fails keeps focus on Try again');
  assert.equal(focused().textContent, 'Try again');

  // It loads: the message goes and focus moves into the page, not onto the window.
  focused().click();
  w.fire('did-start-navigation', start('https://down.example/'));
  w.fire('did-navigate', { url: 'https://down.example/' });
  assert.equal(w.error().hidden, true);
  assert.equal(focused(), w.view, `focus is on the page, not on ${focused().tagName}`);
});

test('(e) a page that loads after the person moved elsewhere leaves focus where they put it', async t => {
  const w = mount();
  t.after(() => w.controller.destroy());
  w.fire('did-start-navigation', start('https://down.example/'));
  w.fire('did-fail-load', fail('https://down.example/', -7, 'ERR_TIMED_OUT'));
  const retry = w.error().querySelector('[data-act="retry"]');
  retry.focus(); retry.click();
  const elsewhere = document.getElementById('elsewhere');
  elsewhere.focus();
  w.fire('did-navigate', { url: 'https://down.example/' });
  assert.equal(w.error().hidden, true);
  assert.equal(focused(), elsewhere);
});

test('(e) a new empty tab puts the caret in the address only if the person has not gone elsewhere', async t => {
  document.activeElement?.blur();
  const a = mount({ url: '' });
  t.after(() => a.controller.destroy());
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(focused(), a.q('#address'), 'an untouched new tab focuses its address');
  a.controller.destroy();
  const b = mount({ url: '' });
  t.after(() => b.controller.destroy());
  document.getElementById('elsewhere').focus();
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(focused(), document.getElementById('elsewhere'), 'the address does not take focus from the chat');
});

test('(b) a failure for an older address never covers the page the tab is opening now, or has opened', async t => {
  const w = mount();
  t.after(() => w.controller.destroy());
  w.fire('did-start-navigation', start('https://old.example/'));
  // The person types a new address before the old one answered.
  const address = w.q('#address');
  address.value = 'new.example';
  w.q('#bar').dispatchEvent(new window.Event('submit', { cancelable: true }));
  w.fire('did-start-navigation', start('https://new.example/'));
  w.fire('did-fail-load', fail('https://old.example/'));
  assert.equal(w.shown(), '', 'the old address\'s failure is not shown over the new one');
  w.fire('did-navigate', { url: 'https://new.example/' });
  w.fire('did-fail-load', fail('https://old.example/', -101, 'ERR_CONNECTION_RESET'));
  assert.equal(w.shown(), '', 'nor after the new page has loaded');
  // A redirect moves the target too: its failure is shown.
  w.fire('did-start-navigation', start('https://short.example/x'));
  w.fire('did-redirect-navigation', start('https://long.example/x'));
  w.fire('did-fail-load', fail('https://long.example/x'));
  assert.match(w.shown(), /long\.example could not be found/);
  // Going Back to a page that loads clears it, even though Back is not the address bar.
  w.fire('did-start-navigation', start('https://new.example/'));
  w.fire('did-navigate', { url: 'https://new.example/' });
  assert.equal(w.error().hidden, true, 'a page that loads takes the old message away');
});

test('(c) a closed tab does not write the tab, say anything or move focus when the webview reports late', async () => {
  const w = mount();
  w.fire('did-start-navigation', start('https://late.example/'));
  const before = { url: w.tab.url, title: w.tab.title, changes: w.changes.length };
  w.controller.destroy();
  const elsewhere = document.getElementById('elsewhere');
  elsewhere.focus();
  w.fire('did-navigate', { url: 'https://late.example/' });
  w.fire('page-title-updated', { title: 'Late' });
  w.fire('did-fail-load', fail('https://late.example/'));
  w.fire('render-process-gone', { details: { reason: 'oom' } });
  await tick();
  assert.deepEqual({ url: w.tab.url, title: w.tab.title, changes: w.changes.length }, before, 'no write to the closed tab');
  assert.equal(focused(), elsewhere, 'focus stays where the person is');
  assert.equal(w.view.dataset.gone, undefined);
});

test('(d) one message at a time: the same failure twice draws once; an address that cannot open is the address field\'s', async t => {
  const w = mount();
  t.after(() => w.controller.destroy());
  w.fire('did-start-navigation', start('https://twice.example/'));
  w.fire('did-fail-load', fail('https://twice.example/'));
  const first = w.error().firstChild;
  w.fire('did-fail-load', fail('https://twice.example/'));
  assert.equal(w.error().firstChild, first, 'a repeated report does not redraw (or announce) again');
  assert.equal(w.error().querySelectorAll('p').length, 1);
  assert.equal(w.error().querySelectorAll('[data-act="retry"]').length, 1);

  // The page process stops: its message replaces the load failure, it does not stack under it.
  w.fire('render-process-gone', { details: { reason: 'oom' } });
  assert.match(w.shown(), /^This page stopped: it ran out of memory\. Press Reload/);
  assert.equal(w.error().querySelectorAll('p').length, 1);
  assert.deepEqual([...w.error().querySelectorAll('button')].map(b => b.textContent), ['Reload']);

  // An address that cannot open here belongs to the address field, and goes as soon as the person edits it.
  const address = w.q('#address');
  address.value = 'ftp://files.example/';
  w.q('#bar').dispatchEvent(new window.Event('submit', { cancelable: true }));
  assert.match(w.shown(), /^Only web addresses \(http or https\) open here\./);
  assert.equal(address.getAttribute('aria-invalid'), 'true');
  assert.equal(document.getElementById(address.getAttribute('aria-describedby')).textContent, w.shown());
  assert.equal(w.error().querySelectorAll('p').length, 1);
  address.value = 'files.example';
  address.dispatchEvent(new window.Event('input'));
  assert.equal(w.error().hidden, true);
  assert.equal(address.hasAttribute('aria-invalid'), false);
  assert.equal(address.hasAttribute('aria-describedby'), false);
});

test('(a) Open in your browser that fails says the browser may not have opened, never that it did or did not', async t => {
  const w = mount();
  t.after(() => { w.controller.destroy(); api.app.openExternal = async url => { opened.push(url); return true; }; });
  api.app.openExternal = async () => { throw new Error('ipc timed out'); };
  w.fire('did-start-navigation', start('https://unsure.example/'));
  w.fire('did-fail-load', fail('https://unsure.example/', -118, 'ERR_CONNECTION_TIMED_OUT'));
  w.error().querySelector('[data-act="external"]').click(); await tick();
  assert.match(w.shown(), /Barkdown could not tell whether your browser opened the page\./);
  assert.doesNotMatch(w.shown(), /ipc timed out|did not open\.|has opened/);
  assert.equal(w.error().querySelectorAll('p').length, 1, 'the note replaces the line, it does not add one');
});

test('a page process that stopped offers Reload, which keeps focus until the page is back', async t => {
  const w = mount();
  t.after(() => w.controller.destroy());
  w.fire('render-process-gone', { details: { reason: 'crashed' } });
  assert.match(w.shown(), /^This page stopped working\./);
  const reload = w.error().querySelector('[data-act="reload"]');
  reload.focus(); reload.click();
  assert.deepEqual(w.calls.at(-1), ['reload']);
  assert.equal(w.view.dataset.gone, undefined);
  assert.equal(focused(), reload);
  assert.equal(reload.textContent, 'Reloading…');
  w.fire('did-navigate', { url: 'https://start.example/' });
  assert.equal(w.error().hidden, true);
  assert.equal(focused(), w.view);
});

test('a second press while Trying again… / Reloading… is ignored: one load, not two', async t => {
  const w = mount();
  t.after(() => w.controller.destroy());
  w.fire('did-start-navigation', start('https://busy.example/'));
  w.fire('did-fail-load', fail('https://busy.example/', -102, 'ERR_CONNECTION_REFUSED'));
  const retry = w.error().querySelector('[data-act="retry"]');
  const loadsBefore = w.calls.filter(([name]) => name === 'loadURL').length;
  retry.click();
  assert.equal(retry.textContent, 'Trying again…');
  retry.click();
  await tick();
  assert.equal(w.calls.filter(([name]) => name === 'loadURL').length - loadsBefore, 1, 'pressing Try again twice loads the page once');

  w.fire('render-process-gone', { details: { reason: 'crashed' } });
  const reload = w.error().querySelector('[data-act="reload"]');
  reload.click();
  assert.equal(reload.textContent, 'Reloading…');
  reload.click();
  assert.equal(w.calls.filter(([name]) => name === 'reload').length, 1, 'pressing Reload twice reloads once');
});

test('(c) Open in your browser that fails after the tab closed, or after the message changed, writes nothing', async t => {
  let rejectOpen;
  api.app.openExternal = () => new Promise((resolve, reject) => { rejectOpen = reject; });
  t.after(() => { api.app.openExternal = async url => { opened.push(url); return true; }; });

  // The tab closes while the browser request is still out.
  const a = mount();
  a.fire('did-start-navigation', start('https://closing.example/'));
  a.fire('did-fail-load', fail('https://closing.example/'));
  const box = a.error();
  const before = box.textContent;
  a.error().querySelector('[data-act="external"]').click(); await tick();
  a.controller.destroy();
  rejectOpen(new Error('ipc timed out')); await tick();
  assert.equal(box.textContent, before, 'a closed tab\'s message is not rewritten');

  // A newer message (the page process stopped) replaced the one whose button was pressed.
  const b = mount();
  t.after(() => b.controller.destroy());
  b.fire('did-start-navigation', start('https://replaced.example/'));
  b.fire('did-fail-load', fail('https://replaced.example/'));
  b.error().querySelector('[data-act="external"]').click(); await tick();
  b.fire('render-process-gone', { details: { reason: 'oom' } });
  rejectOpen(new Error('ipc timed out')); await tick();
  assert.match(b.shown(), /^This page stopped: it ran out of memory\./, 'the newer message stays');
  assert.doesNotMatch(b.shown(), /could not tell whether your browser opened/);
});

test('(c) a blocked count that arrives after the tab closed does not redraw the shield', async t => {
  let answer;
  const original = api.browser.blockedCount;
  api.browser.blockedCount = () => new Promise(resolve => { answer = resolve; });
  t.after(() => { api.browser.blockedCount = original; });
  const w = mount(); // dom-ready asks for the count
  const shield = w.q('#shield');
  const before = shield.textContent;
  w.controller.destroy();
  answer(5); await tick();
  assert.equal(shield.textContent, before, 'a closed tab\'s shield keeps its count');
  assert.doesNotMatch(shield.textContent, /5 blocked/);
});
