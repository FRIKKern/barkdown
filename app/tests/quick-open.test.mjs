// Quick open (renderer/src/quick-open.js and its wiring in renderer/src/index.js) for keyboard and screen reader
// users: the field is a combobox naming the chosen row, arrows move that row without searching again, one status
// region inside the palette says each search's count once, and Escape returns focus to where it was.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';

const html = fs.readFileSync(new URL('../renderer/index.html', import.meta.url), 'utf8');
const body = html.slice(html.indexOf('<body'), html.indexOf('<script src="dist/app.js"'));
const dom = new JSDOM(`<!doctype html>${body}<textarea id="bw-prompt"></textarea><button id="opener">Pages</button></body>`, { url: 'http://localhost', pretendToBeVisual: true });
for (const name of ['window', 'document', 'HTMLElement', 'customElements', 'CustomEvent', 'Event', 'KeyboardEvent', 'Node', 'getComputedStyle']) globalThis[name] = dom.window[name];
const { createQuickOpenAccess, quickOpenListHtml, quickOpenSummary, NOTHING_MATCHES } = await import('../renderer/src/quick-open.js');

const $ = selector => document.querySelector(selector);
const items = [
  { group: 'Documents', icon: 'file-text', label: 'Launch plan', hint: 'Open beside chat' },
  { group: 'Documents', icon: 'file-text', label: 'Field notes', hint: 'Open beside chat' },
  { group: 'Actions', icon: 'settings-2', label: 'Settings', hint: 'Ctrl+,' },
];

// The palette functions of index.js, run as they are against the page above, with the search itself counted. The rows
// stand in for search hits (noFilter), so every query keeps all three.
const source = fs.readFileSync(new URL('../renderer/src/index.js', import.meta.url), 'utf8');
const slice = (from, to) => { const a = source.indexOf(from), b = source.indexOf(to, a); assert(a >= 0 && b > a, `index.js has ${from}`); return source.slice(a, b); };
const keyLine = source.split('\n').find(line => line.includes("paletteInput.addEventListener('keydown'"));
assert(keyLine, 'index.js handles keys in the quick open field');
function bootPalette(rows = items) {
  for (const id of ['#bw-palette-status']) $(id).textContent = '';
  $('#bw-palette').hidden = true;
  const calls = { search: 0, run: [] };
  const context = vm.createContext({
    document, window, console, Number, String, Math, Promise,
    q: selector => document.querySelector(selector), state: {}, libraryScope: () => 'profile', closeMenus() {},
    createQuickOpenAccess, quickOpenListHtml,
  });
  vm.runInContext(slice('function hideMenus()', 'function renderNewMenu') + slice('let paletteItems = [];', '// A chosen In chats hit') + slice('function openPalette(', '// ---------- documents'), context);
  context.collectPalette = async () => { calls.search++; return rows.map(row => ({ ...row, noFilter: true, run: () => calls.run.push(row.label) })); };
  const input = $('#bw-palette-input'), fresh = input.cloneNode(true);
  input.replaceWith(fresh);
  vm.runInContext(`(paletteInput => {${keyLine}})(document.querySelector('#bw-palette-input'))`, context);
  return { context, calls, input: fresh };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const press = async (input, key, extra = {}) => { input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra })); await settle(); };

test('the field is a combobox for the list; each row has an id and one row is chosen, under a labelled group', () => {
  const list = $('#bw-palette-list');
  createQuickOpenAccess({ palette: $('#bw-palette'), input: $('#bw-palette-input'), list, status: $('#bw-palette-status') });
  const input = $('#bw-palette-input');
  assert.equal(input.getAttribute('role'), 'combobox');
  assert.equal(input.getAttribute('aria-controls'), 'bw-palette-list');
  assert.equal(input.getAttribute('aria-autocomplete'), 'list');
  assert.equal(input.getAttribute('aria-expanded'), 'false');
  list.innerHTML = quickOpenListHtml(items, 1);
  const options = [...list.querySelectorAll('[role="option"]')];
  assert.deepEqual(options.map(o => o.id), ['bw-palette-option-0', 'bw-palette-option-1', 'bw-palette-option-2']);
  assert.deepEqual(options.map(o => o.getAttribute('aria-selected')), ['false', 'true', 'false']);
  const groups = [...list.querySelectorAll('[role="group"]')];
  assert.deepEqual(groups.map(g => document.getElementById(g.getAttribute('aria-labelledby')).textContent), ['Documents', 'Actions']);
  assert.equal(groups[0].querySelectorAll('[role="option"]').length, 2, 'a group holds its own rows');
  assert.equal(list.querySelectorAll(':scope > [role="option"], :scope > .bw-palette-group').length, 0, 'no row or heading sits loose in the listbox');
  list.innerHTML = quickOpenListHtml([], 0);
  assert.equal(list.textContent, NOTHING_MATCHES);
});

test('the status region is in the palette, so a dialog never hides it; one sentence per finished search', () => {
  const status = $('#bw-palette-status');
  assert($('#bw-palette').contains(status), 'the region lives inside quick open');
  assert.equal(status.getAttribute('role'), 'status');
  assert.equal(status.getAttribute('aria-live'), 'polite');
  assert.equal(quickOpenSummary(1), '1 result');
  assert.equal(quickOpenSummary(12), '12 results');
  assert.equal(quickOpenSummary(0), NOTHING_MATCHES);
});

test('opening says nothing; typing says the count once; arrows move the chosen row without a new search', async () => {
  const { calls, input, context } = bootPalette();
  const status = $('#bw-palette-status'), list = $('#bw-palette-list');
  context.openPalette(); await settle();
  assert.equal(input.getAttribute('aria-expanded'), 'true');
  assert.equal(status.textContent, '', 'an empty field is read on focus; no count is spoken over it');
  assert.equal(input.getAttribute('aria-activedescendant'), 'bw-palette-option-0');
  const searches = calls.search;
  await press(input, 'ArrowDown');
  await press(input, 'ArrowDown');
  assert.equal(calls.search, searches, 'an arrow does not search files, chats and Papers again');
  assert.equal(input.getAttribute('aria-activedescendant'), 'bw-palette-option-2');
  assert.equal(list.querySelector('[aria-selected="true"]').id, 'bw-palette-option-2');
  assert.equal(list.querySelectorAll('[aria-selected="true"]').length, 1);
  await press(input, 'ArrowDown');
  assert.equal(input.getAttribute('aria-activedescendant'), 'bw-palette-option-0', 'Down from the last row wraps to the first');
  await press(input, 'ArrowUp');
  assert.equal(input.getAttribute('aria-activedescendant'), 'bw-palette-option-2', 'Up from the first row wraps to the last');

  input.value = 'pl'; await context.renderPalette();
  assert.equal(status.textContent, '3 results');
  await context.renderPalette();
  assert.equal(status.textContent, '3 results', 'the same search painted again is not a second message');
  await press(input, 'ArrowUp');
  assert.equal(status.textContent, '3 results', 'moving the chosen row is not a message');
  input.value = 'pla'; await context.renderPalette();
  assert.notEqual(status.textContent, '3 results', 'a new query with the same count is still said');
  assert.equal(status.textContent.trim(), '3 results');

  await press(input, 'Enter');
  assert.deepEqual(calls.run, ['Field notes'], 'Enter runs the row the field names');
  assert.equal(input.getAttribute('aria-expanded'), 'false');
  assert.equal(input.hasAttribute('aria-activedescendant'), false);
});

test('a search with no rows says so in the region', async () => {
  const { input, context } = bootPalette([]);
  context.openPalette(); await settle();
  assert.equal($('#bw-palette-status').textContent, NOTHING_MATCHES);
  assert.equal(input.hasAttribute('aria-activedescendant'), false);
});

test('Escape returns focus to what opened quick open, or to the message box when that is gone', async () => {
  const { input, context } = bootPalette();
  const opener = $('#opener');
  opener.focus();
  context.openPalette(); await settle();
  assert.equal(document.activeElement, input);
  await press(input, 'Escape');
  assert.equal($('#bw-palette').hidden, true);
  assert.equal(document.activeElement, opener, 'focus is back where the person was');

  context.openPalette(); await settle();
  opener.hidden = true;
  await press(input, 'Escape');
  assert.equal(document.activeElement, $('#bw-prompt'), 'a hidden opener falls back to the message box');
  opener.hidden = false;

  document.activeElement.blur();
  context.openPalette(); await settle();
  await press(input, 'Escape');
  assert.equal(document.activeElement, $('#bw-prompt'), 'opened from nowhere, focus goes to the message box as before');
});
