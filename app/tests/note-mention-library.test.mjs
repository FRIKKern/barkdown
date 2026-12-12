// The @ mention picker (renderer/src/note-mention.js#attachMentionPicker) when Paper notes could not be listed. It
// never says "No note matches" about a list that may be missing notes: it says Paper notes could not be listed and
// offers a Try again row. Try again asks the library (the real library-refresh.js over a fake app API whose Paper
// listing the test answers by hand) once, and only the newest answer, in a picker still open, changes what it shows.
// Each test names the guard in note-mention.js whose removal makes it fail.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

const html = fs.readFileSync(new URL('../renderer/index.html', import.meta.url), 'utf8');
const body = html.slice(html.indexOf('<body'), html.indexOf('<script src="dist/app.js"'));
const dom = new JSDOM(`<!doctype html>${body}</body>`, { url: 'http://localhost', pretendToBeVisual: true });
for (const name of ['window', 'document', 'HTMLElement', 'customElements', 'CustomEvent', 'Event', 'InputEvent', 'KeyboardEvent', 'Node', 'MutationObserver', 'getComputedStyle', 'innerWidth', 'innerHeight']) globalThis[name] = dom.window[name];
window.barkdown = {};
const { attachMentionPicker, provideOpenPanes, NO_NOTE_MATCHES, PAPER_CHECKING, PAPER_FAILED, PAPER_UNSURE } = await import('../renderer/src/note-mention.js');
const { state } = await import('../renderer/src/state.js');
const { createLibraryRefresh } = await import('../renderer/src/library-refresh.js');

const locals = [{ id: 'n1', title: 'Launch plan' }, { id: 'n2', title: 'Field notes' }, { id: 'n3', title: 'Lab journal' }];
const paper = [{ id: 'p1', title: 'Paper roadmap', paperOwner: 'o1' }];
const deferred = () => { let resolve, reject; const promise = new Promise((y, n) => { resolve = y; reject = n; }); return { promise, resolve, reject }; };
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

// The fake app: local notes always list; each Paper listing waits for the test to answer it.
let listings = [], renderThrows = false;
const api = {
  docs: { list: async () => locals },
  barkpark: { list: () => { const call = deferred(); listings.push(call); return call.promise; } },
};
const reports = [];
const refreshLibrary = createLibraryRefresh({ state, api, report: message => reports.push(message),
  render: () => { if (renderThrows) { renderThrows = false; throw new Error('render failed after the library answered'); } } });
provideOpenPanes(() => [], { refresh: refreshLibrary });

const $ = selector => document.querySelector(selector);
let last = null;
// A profile whose last Paper listing failed: Pages says "Paper library unavailable"; the picker has local notes only.
async function boot() {
  last?.done();
  Object.assign(state, { profileId: 'p', generation: 1, settings: { barkpark: { enabled: true } }, barkparkDocs: [], documents: [] });
  listings = []; reports.length = 0; renderThrows = false;
  const first = refreshLibrary();
  listings[0].reject(new Error('503 Service Unavailable'));
  await first;
  assert.ok(state.barkparkLibraryError, 'the library is in trouble before the test starts');
  listings = [];
  const input = $('#bw-prompt');
  input.value = '';
  const chat = { id: 'c', messages: [], draftMentions: [] };
  const picker = attachMentionPicker(input, () => chat);
  const reached = [], composerKeys = e => reached.push(e.key);
  input.addEventListener('keydown', composerKeys);
  const menu = $('.bw-mention-menu'), list = menu.querySelector('[role="listbox"]'), status = $('.bw-mention-status');
  const heard = [];
  const ear = new MutationObserver(() => { const text = status.textContent.trim(); if (text) heard.push(text); });
  ear.observe(status, { childList: true, characterData: true, subtree: true });
  input.focus();
  let attached = true;
  return last = {
    input, chat, menu, list, status, reached, heard, picker,
    type(value) { input.value = value; input.setSelectionRange(value.length, value.length); input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' })); },
    press(key) { input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); },
    rows: () => [...list.querySelectorAll('[role="option"]')].map(r => r.textContent.replace(/(Paper|Local)$/, '').trim()),
    chosen: () => document.getElementById(input.getAttribute('aria-activedescendant'))?.textContent.replace(/(Paper|Local)$/, '').trim() ?? null,
    hint: () => { const p = menu.querySelector('.bw-menu-hint'); return p.hidden ? null : p.textContent; },
    async settle() { await tick(); await tick(); },
    done() { if (!attached) return; attached = false; ear.disconnect(); input.removeEventListener('keydown', composerKeys); picker.destroy(); },
  };
}
const answerPaper = (call, notes) => call.resolve(notes.map(n => ({ ...n })));

test('a failed library never reads as "No note matches": the picker says Paper notes could not be listed and offers Try again', async () => {
  const t = await boot();
  t.type('see @zebra');
  assert.equal(t.menu.hidden, false);
  assert.notEqual(t.status.textContent.trim(), NO_NOTE_MATCHES, 'no certainty about a list that may be missing notes');
  assert.match(t.status.textContent, new RegExp(PAPER_FAILED.replace(/[.,]/g, '\\$&')));
  assert.match(t.status.textContent, /Enter tries again/);
  assert.equal(t.hint(), PAPER_FAILED, 'the menu shows the same sentence');
  assert.deepEqual(t.rows(), ['Try listing Paper notes again']);
  assert.equal(t.chosen(), 'Try listing Paper notes again', 'Enter is on Try again');
  t.type('see @');
  assert.deepEqual(t.rows(), ['Launch plan', 'Field notes', 'Lab journal', 'Try listing Paper notes again'], 'the notes it has, then Try again');
  assert.match(t.status.textContent, /^3 notes\. Paper notes could not be listed/, 'a count with the doubt, never a bare count');
  assert.equal(t.chosen(), 'Launch plan', 'Enter still picks the first note');
  t.done();
});

// (d) one message per item and no double action. Guard: retry() returns while `libraryPhase(check) === 'checking'`.
test('Enter on Try again asks the library once, says "Checking" once, then says the answer once; nothing is sent', async () => {
  const t = await boot();
  t.type('see @zebra');
  t.press('Enter');
  await t.settle();
  assert.equal(listings.length, 1, 'one Paper listing');
  assert.deepEqual(t.rows(), [PAPER_CHECKING]);
  assert.equal(t.list.querySelector('[role="option"]').getAttribute('aria-disabled'), 'true');
  t.press('Enter'); t.press('Enter');
  await t.settle();
  assert.equal(listings.length, 1, 'Enter while the library is asked asks nothing more');
  assert.equal(t.heard.filter(text => text === PAPER_CHECKING).length, 1, '"Checking" is said once');
  answerPaper(listings[0], [{ id: 'p9', title: 'Zebra crossing', paperOwner: 'o1' }]);
  await t.settle();
  assert.deepEqual(t.rows(), ['Zebra crossing'], 'the new Paper note is listed; Try again is gone');
  assert.equal(t.hint(), null);
  assert.equal(t.heard.filter(text => text === '1 note').length, 1, 'the answer is said once');
  assert.deepEqual(t.reached, [], 'no Enter reached the composer: nothing was sent');
  assert.equal(document.activeElement, t.input);
  t.done();
});

// (a) no certainty after a maybe-landed action. Guard: `unsure = answer?.status === 'unknown'` after a refresh that threw.
test('a Try again that threw after the library may have answered says it could not check, never "No note matches"', async () => {
  const t = await boot();
  t.type('see @zebra');
  t.press('Enter');
  await t.settle();
  renderThrows = true; // the library answers and clears its error, then the refresh throws: did the list land?
  answerPaper(listings[0], []);
  await t.settle();
  assert.equal(state.barkparkLibraryError, null, 'the library state says all is well');
  assert.notEqual(t.status.textContent.trim(), NO_NOTE_MATCHES);
  assert.match(t.status.textContent, /could not be checked/);
  assert.equal(t.hint(), PAPER_UNSURE);
  assert.deepEqual(t.rows(), ['Try listing Paper notes again'], 'Try again is offered again');
  t.done();
});

// (b) no stale answer overwriting newer state. Guard: `if (ask.request !== checks) return`.
test('a late answer to an older Try again (another library) does not end the newer one', async () => {
  const t = await boot();
  t.type('see @zebra');
  t.press('Enter');
  await t.settle();
  assert.equal(listings.length, 1);
  state.generation = 2; // the profile's library is replaced while the first Try again waits
  t.type('see @zebra ');
  t.type('see @zebra');
  assert.deepEqual(t.rows(), ['Try listing Paper notes again'], 'the new library has its own Try again');
  t.press('Enter');
  await t.settle();
  assert.equal(listings.length, 2, 'the new library is asked');
  answerPaper(listings[0], []); // the old library's answer comes in late
  await t.settle();
  assert.deepEqual(t.rows(), [PAPER_CHECKING], 'still checking the new library');
  t.press('Enter');
  await t.settle();
  assert.equal(listings.length, 2, 'and so no second Try again starts');
  answerPaper(listings[1], [{ id: 'p9', title: 'Zebra crossing', paperOwner: 'o1' }]);
  await t.settle();
  assert.deepEqual(t.rows(), ['Zebra crossing']);
  t.done();
});

// (c) no state writes from a closed view. Guard: `if (!open) return` after the answer.
test('an answer that lands after the person left the message box, or after the composer went, draws and says nothing', async () => {
  const t = await boot();
  t.type('see @zebra');
  t.press('Enter');
  await t.settle();
  const elsewhere = $('#bw-send');
  elsewhere.focus(); // Tab to Send: the picker closes on blur
  assert.equal(t.menu.hidden, true);
  const said = t.heard.length;
  answerPaper(listings[0], [{ id: 'p9', title: 'Zebra crossing', paperOwner: 'o1' }]);
  await t.settle();
  assert.equal(t.menu.hidden, true, 'the picker stays closed');
  assert.equal(t.input.hasAttribute('aria-expanded'), false);
  assert.equal(t.input.hasAttribute('aria-activedescendant'), false);
  assert.equal(t.heard.length, said, 'nothing is said');
  assert.equal(document.activeElement, elsewhere, 'focus stays where the person went');

  t.input.focus();
  t.type('see @zebra');
  state.barkparkLibraryError = 'boom'; state.barkparkDocs = [];
  t.type('see @zebr');
  t.press('Enter');
  await t.settle();
  t.picker.destroy(); // a side chat closed while the library is asked
  answerPaper(listings[1], [{ id: 'p9', title: 'Zebra crossing', paperOwner: 'o1' }]);
  await t.settle();
  assert.equal(t.input.hasAttribute('aria-expanded'), false, 'a destroyed picker leaves the message box alone');
  assert.equal(t.input.hasAttribute('aria-activedescendant'), false);
  t.done();
});

// (e) no focus move after an await when the person has moved on. Guard: the chosen row follows its note
// (`kept >= 0 ? kept : ...` in update()).
test('the answer keeps the screen reader on the note the person moved to while it waited', async () => {
  const t = await boot();
  t.type('see @');
  t.press('ArrowUp'); // to Try again
  assert.equal(t.chosen(), 'Try listing Paper notes again');
  t.press('Enter');
  await t.settle();
  assert.equal(t.chosen(), PAPER_CHECKING, 'the chosen row stays on the row that was pressed');
  t.press('ArrowDown'); t.press('ArrowDown'); // the person moves on, to Field notes
  assert.equal(t.chosen(), 'Field notes');
  answerPaper(listings[0], paper); // Paper notes are listed first, so every local row moves down
  await t.settle();
  assert.deepEqual(t.rows(), ['Paper roadmap', 'Launch plan', 'Field notes', 'Lab journal']);
  assert.equal(t.chosen(), 'Field notes', 'the chosen row is still Field notes');
  assert.equal(document.activeElement, t.input, 'real focus never moved either');
  t.press('Enter');
  assert.equal(t.input.value, 'see @[Field notes] ');
  t.done();
});
