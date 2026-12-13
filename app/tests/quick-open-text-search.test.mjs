// Quick open's text searches (renderer/src/text-search.js and their wiring in renderer/src/index.js): words in the
// working folder, chats, documents and Papers. index.js's own palette functions run against index.html's palette and
// a fake app API whose searches answer when the test says. A search that fails is a Try again row and never
// "Nothing matches"; only the newest search paints; a closed palette takes no answer; Enter acts once, on the rows
// the person saw, and never after focus has gone elsewhere.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';

const html = fs.readFileSync(new URL('../renderer/index.html', import.meta.url), 'utf8');
const body = html.slice(html.indexOf('<body'), html.indexOf('<script src="dist/app.js"'));
const dom = new JSDOM(`<!doctype html>${body}<textarea id="bw-prompt"></textarea><button id="opener">Pages</button></body>`, { url: 'http://localhost', pretendToBeVisual: true });
for (const name of ['window', 'document', 'HTMLElement', 'customElements', 'CustomEvent', 'Event', 'KeyboardEvent', 'Node', 'getComputedStyle', 'navigator']) {
  Object.defineProperty(globalThis, name, { value: dom.window[name], configurable: true, writable: true });
}
const { createQuickOpenAccess, quickOpenListHtml, quickOpenSummary, NOTHING_MATCHES } = await import('../renderer/src/quick-open.js');
const { textSearchRows, TEXT_SEARCH_MIN, searchReason } = await import('../renderer/src/text-search.js');
const { chatHitItems } = await import('../renderer/src/chat-search.js');

const $ = selector => document.querySelector(selector);
const source = fs.readFileSync(new URL('../renderer/src/index.js', import.meta.url), 'utf8');
const slice = (from, to) => { const a = source.indexOf(from), b = source.indexOf(to, a); assert(a >= 0 && b > a, `index.js has ${from}`); return source.slice(a, b); };
const line = text => { const found = source.split('\n').find(l => l.includes(text)); assert(found, `index.js has ${text}`); return found; };
const keyLines = [line("paletteInput.addEventListener('input'"), line("paletteInput.addEventListener('keydown'")].join('\n');

// The fake app API: every search waits until the test answers it.
function fakeApi() {
  const calls = { files: [], chats: [], docs: [], barkpark: [] };
  const search = kind => (...args) => new Promise((resolve, reject) => calls[kind].push({ query: kind === 'files' ? args[1] : args[0], resolve, reject }));
  return { calls, api: { files: { search: search('files') }, chats: { search: search('chats') }, docs: { search: search('docs') }, barkpark: { search: search('barkpark') } } };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const hits = {
  files: [{ path: 'src/plan.js', line: 4, text: 'const plan = 1' }],
  chats: [{ chatId: 'c1', messageId: 'm1', title: 'Planning', snippet: 'the plan', match: { start: 4, length: 4 }, role: 'user' }],
  docs: [{ id: 'd1', title: 'Old plan', snippet: 'plan text' }],
  barkpark: [{ id: 'p1', title: 'Launch plan', snippet: 'plan for launch', paperOwner: 'me' }],
};
// Answer the newest unanswered call of each kind (or `answers[kind]`: a hits array or an Error).
async function answer(calls, answers = {}) {
  for (const kind of Object.keys(calls)) {
    const call = calls[kind].findLast(c => !c.done);
    if (!call) continue;
    call.done = true;
    const value = answers[kind] ?? hits[kind];
    value instanceof Error ? call.reject(value) : call.resolve(value);
  }
  await settle(); await settle();
}

function bootPalette() {
  $('#bw-palette-status').textContent = ''; $('#bw-palette-list').replaceChildren();
  $('#bw-palette').hidden = true;
  const { api, calls } = fakeApi();
  const ran = [];
  const record = name => (...args) => ran.push([name, ...args]);
  const chat = { id: 'c0', folder: '/work/app' };
  const context = vm.createContext({
    document, window, console, navigator,
    q: selector => document.querySelector(selector), libraryScope: () => 'profile', closeMenus() {},
    state: { documents: [], barkparkDocs: [], order: [], chats: {}, favorites: [], settings: { barkpark: { enabled: true } }, profileId: null },
    api, currentChat: () => chat, workspaceChat: () => null, activeTab: () => null, dailyUnavailable: () => true, TYPE_ICON: {},
    basename: p => String(p).split('/').pop(), chatHitItems, openChatHit: record('chat'), openTarget: record('file'), openDocTab: record('doc'),
    createQuickOpenAccess, quickOpenListHtml, textSearchRows, TEXT_SEARCH_MIN,
  });
  vm.runInContext(slice('function hideMenus()', 'function renderNewMenu') + slice('let paletteItems = [];', '// A chosen In chats hit') + slice('function openPalette(', '// ---------- documents'), context);
  const input = $('#bw-palette-input'), fresh = input.cloneNode(true);
  input.replaceWith(fresh);
  vm.runInContext(`(paletteInput => {${keyLines}})(document.querySelector('#bw-palette-input'))`, context);
  const type = async text => { fresh.value = text; fresh.dispatchEvent(new dom.window.Event('input', { bubbles: true })); await settle(); };
  const press = async (key, extra = {}) => { fresh.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra })); await settle(); };
  const rows = () => [...$('#bw-palette-list').querySelectorAll('[role="option"]')].map(o => o.textContent);
  return { context, calls, ran, input: fresh, type, press, rows, status: () => $('#bw-palette-status').textContent.trim() };
}

test('every text search starts at once; a failed one is a Try again row and the count never claims nothing matches', async () => {
  const p = bootPalette();
  p.context.openPalette(); await settle();
  await p.type('zq');
  assert.deepEqual(Object.values(p.calls).map(c => c.length), [1, 1, 1, 1], 'files, chats, documents and Papers are searched side by side');
  await answer(p.calls, { files: [], chats: [], docs: [], barkpark: new Error("Error invoking remote method 'barkpark:search': Error: Barkpark is not reachable") });
  assert.deepEqual(p.rows(), ['Could not search Paper text: Barkpark is not reachableTry again']);
  assert.notEqual(p.status(), NOTHING_MATCHES.trim(), 'a failed search is not "Nothing matches"');
  assert.equal(p.status(), 'No results, but Paper text could not be searched. Try again is in the list.');
  assert.equal($('.bw-palette-empty'), null);
  assert.equal(p.input.getAttribute('aria-activedescendant'), 'bw-palette-option-0', 'Enter would choose Try again');

  await p.type('zqx');
  await answer(p.calls, { files: new Error('EACCES'), chats: [], barkpark: new Error('offline') });
  assert.equal(p.status(), '1 result, but files in app and Paper text could not be searched. Try again is in the list.', 'Try again rows are not counted as results');
  assert.deepEqual(p.rows().map(r => r.split(':')[0]), ['Could not search files in app', 'Old plan', 'Could not search Paper text']);
});

test('Try again searches once more with quick open open and focus in the field; a second Enter joins it; the answer is said', async () => {
  const p = bootPalette();
  p.context.openPalette(); await settle();
  await p.type('zq');
  await answer(p.calls, { files: [], chats: [], docs: [], barkpark: new Error('offline') });
  const said = p.status();
  await p.press('Enter');
  await p.press('Enter');
  assert.equal($('#bw-palette').hidden, false, 'Try again keeps quick open open');
  assert.equal(document.activeElement, p.input, 'focus stays in the field');
  assert.equal(p.calls.barkpark.length, 2, 'two Enters on Try again search Papers once more, not twice');
  assert.deepEqual(p.ran, [], 'no row ran');
  await answer(p.calls, { files: [], chats: [], docs: [], barkpark: new Error('offline') });
  assert.equal(p.status(), said.trim(), 'the same answer to a Try again is said again');
  assert.notEqual($('#bw-palette-status').textContent, said, '…as a new message');
  await p.press('Enter');
  await answer(p.calls, { files: [], chats: [], docs: [] });
  assert.deepEqual(p.rows(), ['Launch plan: plan for launchOpen']);
  assert.equal(p.status(), '1 result');
});

test('a click on Try again (Chromium focuses the clicked row) leaves focus in the field after the repaint', async () => {
  const p = bootPalette();
  p.context.openPalette(); await settle();
  await p.type('zq');
  await answer(p.calls, { files: [], chats: [], docs: [], barkpark: new Error('offline') });
  const retry = [...document.querySelectorAll('#bw-palette-list [data-palette]')].find(b => /Try again/.test(b.textContent));
  assert(retry, 'a Try again row');
  retry.focus(); retry.click();
  await answer(p.calls, { files: [], chats: [], docs: [] });
  assert.equal($('#bw-palette').hidden, false, 'quick open stays open');
  assert.equal(document.activeElement, p.input, 'focus is back in the field, not on the removed row or the page');
});

test('only the newest search paints: a slower one for older words, or from before a close and reopen, is dropped', async () => {
  const p = bootPalette();
  p.context.openPalette(); await settle();
  await p.type('pl');
  await p.type('pla');
  await answer(p.calls);
  const fresh = p.rows();
  assert.equal(fresh.length, 4);
  const first = p.calls.barkpark[0];
  first.done = true; first.reject(new Error('late'));
  for (const kind of ['files', 'chats', 'docs']) { p.calls[kind][0].done = true; p.calls[kind][0].resolve([]); }
  await settle(); await settle();
  assert.deepEqual(p.rows(), fresh, 'the answer for "pl" never replaces the one for "pla"');
  assert.equal(p.status(), '4 results');

  p.context.hideMenus();
  p.context.openPalette('pl'); await settle();
  p.context.hideMenus();
  p.context.openPalette('pl'); await settle();
  const [older, newer] = p.calls.barkpark.slice(-2);
  for (const kind of ['files', 'chats', 'docs']) for (const call of p.calls[kind].slice(-2)) { call.done = true; call.resolve([]); }
  newer.done = true; newer.resolve(hits.barkpark);
  await settle(); await settle();
  assert.deepEqual(p.rows(), ['Launch plan: plan for launchOpen']);
  older.done = true; older.reject(new Error('stale'));
  await settle(); await settle();
  assert.deepEqual(p.rows(), ['Launch plan: plan for launchOpen'], 'a search from before the reopen does not paint, even for the same words');
  assert.equal(p.status(), '1 result');
});

test('a closed palette takes no answer: no rows, no status message, focus stays where Escape put it', async () => {
  const p = bootPalette();
  $('#opener').focus();
  p.context.openPalette(); await settle();
  await p.type('zq');
  await p.press('Escape');
  assert.equal(document.activeElement, $('#opener'));
  const list = $('#bw-palette-list').innerHTML;
  await answer(p.calls, { barkpark: new Error('offline') });
  assert.equal($('#bw-palette-list').innerHTML, list, 'the list is not rebuilt behind a closed palette');
  assert.equal(p.status(), '', 'nothing is said from a closed palette');
  assert.equal(document.activeElement, $('#opener'));
});

test('Enter while the search runs acts once on its first row; never after focus went elsewhere or the palette closed', async () => {
  const p = bootPalette();
  p.context.openPalette(); await settle();
  await p.type('pla');
  await p.press('Enter');
  await p.press('Enter');
  assert.equal(p.calls.barkpark.length, 1, 'Enter waits for the running search instead of starting another');
  await answer(p.calls);
  assert.deepEqual(JSON.parse(JSON.stringify(p.ran)), [['file', { kind: 'project', path: 'src/plan.js', title: 'plan.js' }, { id: 'c0', folder: '/work/app' }, true]], 'one row ran, once');
  assert.equal($('#bw-palette').hidden, true);
  await p.press('Enter');
  assert.equal(p.ran.length, 1, 'Enter in a closed palette runs nothing');

  p.context.openPalette(); await settle();
  await p.type('plan');
  await p.press('Enter');
  $('#bw-prompt').focus();
  await answer(p.calls);
  assert.equal(p.ran.length, 1, 'the person moved to the message box while it searched: nothing opens');
  assert.equal(document.activeElement, $('#bw-prompt'), 'focus stays where the person went');

  p.input.focus();
  await p.type('plans');
  await p.press('Enter');
  await p.press('Escape');
  await answer(p.calls);
  assert.equal(p.ran.length, 1, 'Escape while it searched: nothing opens');
});

test('Enter on rows already shown runs the chosen row without searching again', async () => {
  const p = bootPalette();
  p.context.openPalette(); await settle();
  await p.type('pla');
  await answer(p.calls);
  await p.press('ArrowDown');
  await p.press('Enter');
  assert.equal(p.calls.barkpark.length, 1, 'no new search');
  assert.deepEqual(p.ran.map(r => r[0]), ['chat']);
});

test('the summary and reason read plainly', () => {
  assert.equal(quickOpenSummary(3), '3 results');
  assert.equal(quickOpenSummary(0), NOTHING_MATCHES);
  assert.equal(quickOpenSummary(1, ['chats']), '1 result, but chats could not be searched. Try again is in the list.');
  assert.equal(quickOpenSummary(0, ['a', 'b', 'c']), 'No results, but a, b and c could not be searched. Try again is in the list.');
  assert.equal(searchReason(new Error("Error invoking remote method 'files:search': Error: [timeout] Took too long")), 'Took too long');
  assert.equal(searchReason(new Error('x'.repeat(300))).length, 120);
});
