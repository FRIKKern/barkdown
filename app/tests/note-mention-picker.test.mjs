// The @ mention picker in the chat box (renderer/src/note-mention.js#attachMentionPicker) for keyboard and screen
// reader users, attached to the real message box of renderer/index.html: focus stays in the message box, which names
// the chosen row with aria-activedescendant (quick-open.js#createListAccess); arrows move that row without searching
// again; a status region says each search's count, or that no note matches, once; Escape closes and keeps the text;
// Enter and Tab put the note in as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

const html = fs.readFileSync(new URL('../renderer/index.html', import.meta.url), 'utf8');
const body = html.slice(html.indexOf('<body'), html.indexOf('<script src="dist/app.js"'));
const dom = new JSDOM(`<!doctype html>${body}</body>`, { url: 'http://localhost', pretendToBeVisual: true });
for (const name of ['window', 'document', 'HTMLElement', 'customElements', 'CustomEvent', 'Event', 'InputEvent', 'KeyboardEvent', 'Node', 'getComputedStyle', 'innerWidth', 'innerHeight']) globalThis[name] = dom.window[name];
window.barkdown = {};
const { attachMentionPicker, NO_NOTE_MATCHES } = await import('../renderer/src/note-mention.js');
const { state } = await import('../renderer/src/state.js');

// Three local notes; each read of the list is one search, so the test can tell an arrow from a search.
const notes = [{ id: 'n1', title: 'Launch plan' }, { id: 'n2', title: 'Field notes' }, { id: 'n3', title: 'Lab journal' }];
let searches = 0;
Object.defineProperty(state, 'documents', { configurable: true, get() { searches++; return notes; } });
state.barkparkDocs = [];

const $ = selector => document.querySelector(selector);
let last = null; // a test that failed midway leaves its picker attached; the next one takes it off first
function boot() {
  last?.done();
  const input = $('#bw-prompt');
  input.value = '';
  const chat = { id: 'c', messages: [], draftMentions: [] };
  const picker = attachMentionPicker(input, () => chat);
  // The composer's own keys come after the picker's (composer.js): Enter there sends, Escape there does nothing.
  const reached = [];
  const composerKeys = e => reached.push(e.key);
  input.addEventListener('keydown', composerKeys);
  const menu = $('.bw-mention-menu'), list = menu.querySelector('[role="listbox"]'), status = $('.bw-mention-status');
  input.focus();
  let attached = true;
  return last = {
    input, chat, menu, list, status, reached,
    type(value) { input.value = value; input.setSelectionRange(value.length, value.length); input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' })); },
    press(key) { input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); },
    chosen: () => input.getAttribute('aria-activedescendant'),
    done() { if (!attached) return; attached = false; input.removeEventListener('keydown', composerKeys); picker.destroy(); },
  };
}

test('the message box keeps its role and controls the picker\'s list; the list holds only rows; the status region is always in the page', () => {
  const t = boot();
  assert.equal(t.input.hasAttribute('role'), false, 'a multi-line message box stays a text box');
  assert.equal(t.input.getAttribute('aria-autocomplete'), 'list');
  assert.equal(t.input.getAttribute('aria-controls'), t.list.id);
  assert.equal(document.getElementById(t.list.getAttribute('aria-labelledby')).textContent, 'Mention a note');
  assert.equal(t.status.getAttribute('role'), 'status');
  assert.equal(t.status.getAttribute('aria-live'), 'polite');
  assert.equal(t.menu.contains(t.status), false, 'the region is not hidden with the closed menu, so its first message is heard');
  assert.equal(t.status.isConnected, true);
  t.type('see @');
  assert.equal(t.list.querySelectorAll(':scope > :not([role="option"])').length, 0, 'no heading or hint sits in the listbox');
  t.done();
  assert.equal(t.status.isConnected, false, 'destroy takes the region away');
  assert.equal(t.input.hasAttribute('aria-controls'), false);
});

test('typing @ says the count once; arrows read each row without a new search; focus stays in the message box', () => {
  const t = boot();
  t.type('see @');
  assert.equal(t.menu.hidden, false);
  assert.equal(t.status.textContent, '3 notes', 'the picker opening is said: focus does not move');
  const rows = [...t.list.querySelectorAll('[role="option"]')];
  assert.equal(new Set(rows.map(r => r.id)).size, 3, 'each row has its own id');
  assert.equal(t.chosen(), rows[0].id);
  const before = searches;
  t.press('ArrowDown');
  assert.equal(t.chosen(), rows[1].id, 'Down names the next row');
  assert.equal(t.list.querySelector('[aria-selected="true"]'), rows[1]);
  assert.equal(t.list.querySelectorAll('[aria-selected="true"]').length, 1);
  t.press('ArrowDown'); t.press('ArrowDown');
  assert.equal(t.chosen(), rows[0].id, 'Down from the last row wraps to the first');
  t.press('ArrowUp');
  assert.equal(t.chosen(), rows[2].id, 'Up from the first row wraps to the last');
  assert.equal(searches, before, 'an arrow does not search the notes again');
  assert.deepEqual([...t.list.querySelectorAll('[role="option"]')], rows, 'an arrow does not rebuild the rows');
  assert.equal(t.status.textContent, '3 notes', 'moving the chosen row is not a message');
  assert.equal(document.activeElement, t.input, 'focus stays in the message box');
  assert.deepEqual(t.reached, [], 'the composer never saw the arrows (history Up stays out of the way)');
  t.done();
});

test('each new query says its count once; the same search painted again says nothing; no match says so', () => {
  const t = boot();
  t.type('@a');
  assert.equal(t.status.textContent, '2 notes');
  t.input.dispatchEvent(new Event('click', { bubbles: true }));
  assert.equal(t.status.textContent, '2 notes', 'a click that paints the same search again is not a second message');
  t.type('@La');
  assert.equal(t.status.textContent.trim(), '2 notes');
  assert.notEqual(t.status.textContent, '2 notes', 'a new query with the same count is still a new message');
  t.type('@Lau');
  assert.equal(t.status.textContent, '1 note');
  t.type('@Laux');
  assert.equal(t.status.textContent, NO_NOTE_MATCHES);
  assert.equal(t.menu.querySelector('.bw-menu-hint').hidden, false, 'the menu shows the same sentence');
  assert.equal(t.menu.querySelector('.bw-menu-hint').textContent, NO_NOTE_MATCHES);
  assert.equal(t.input.hasAttribute('aria-activedescendant'), false, 'no row to name');
  t.done();
});

test('Escape closes the picker, keeps the text and the focus, and leaves the composer alone', () => {
  const t = boot();
  t.type('see @Fie');
  t.press('ArrowDown');
  t.press('Escape');
  assert.equal(t.menu.hidden, true);
  assert.equal(t.input.value, 'see @Fie', 'the text stays');
  assert.equal(document.activeElement, t.input);
  assert.equal(t.input.hasAttribute('aria-activedescendant'), false, 'no row is named once the list is gone');
  assert.equal(t.input.hasAttribute('aria-expanded'), false);
  assert.equal(t.status.textContent, '');
  assert.deepEqual(t.reached, [], 'Escape went to the picker only');
  t.type('see @Fie and @');
  assert.equal(t.status.textContent, '3 notes', 'a new @ after Escape is said again');
  t.done();
});

test('Enter and Tab put the chosen note in, as before, without sending', () => {
  const t = boot();
  t.type('see @');
  t.press('ArrowDown');
  t.press('Enter');
  assert.equal(t.input.value, 'see @[Field notes] ');
  assert.deepEqual(t.chat.draftMentions.map(r => r.id), ['n2']);
  assert.equal(t.menu.hidden, true);
  assert.equal(t.input.hasAttribute('aria-activedescendant'), false);
  t.type(t.input.value + 'and @La');
  t.press('ArrowDown');
  t.press('Tab');
  assert.equal(t.input.value, 'see @[Field notes] and @[Lab journal] ');
  assert.deepEqual(t.chat.draftMentions.map(r => r.id), ['n2', 'n3']);
  assert.deepEqual(t.reached, [], 'Enter and Tab never reached the composer');
  assert.equal(document.activeElement, t.input);
  t.done();
});
