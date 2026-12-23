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
const { attachMentionPicker, readMentionedNotes, provideOpenPanes, mentionLibraryLanded, NO_NOTE_MATCHES, PAPER_CHECKING, PAPER_FAILED, PAPER_UNSURE } = await import('../renderer/src/note-mention.js');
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
  // As in index.js: the refresh's render redraws Pages and the badge, then tells the open mention pickers.
  render: () => { if (renderThrows) { renderThrows = false; throw new Error('render failed after the library answered'); } mentionLibraryLanded?.(); } });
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

// One listing, not two. Guard: retry() asks `refreshLibrary({ join: true })` (library-refresh.js returns the listing
// already in flight instead of starting another, whose start would throw the earlier one away as superseded).
test('Try again while a badge, Pages or sync refresh is in flight joins that listing: one Paper listing, one answer', async () => {
  const t = await boot();
  const badge = refreshLibrary(); // the account badge's Try again (or Pages, or sync follow) is asking the library
  assert.equal(listings.length, 1);
  t.type('see @zebra');
  t.press('Enter');
  await t.settle();
  assert.equal(listings.length, 1, 'Try again joined the listing in flight: exactly one api.barkpark.list() call');
  assert.deepEqual(t.rows(), [PAPER_CHECKING]);
  answerPaper(listings[0], [{ id: 'p9', title: 'Zebra crossing', paperOwner: 'o1' }]);
  assert.equal((await badge).status, 'ready', 'the badge keeps its own answer: it was not superseded');
  await t.settle();
  assert.deepEqual(t.rows(), ['Zebra crossing'], 'the picker shows what that listing found; no Try again row');
  assert.deepEqual(t.heard.slice(t.heard.indexOf(PAPER_CHECKING)), [PAPER_CHECKING, '1 note'], '"Checking" once, the answer once');
  t.done();
});

// No final answer from a superseded listing. Guard: library-refresh.js `follow()` waits for the refresh that superseded
// a joined one (or takes the answer it already gave), so the picker stays "Checking" and settles on the newest answer.
for (const order of ['the background refresh answers first', 'the Try again listing answers first']) {
  test(`Try again superseded by a background refresh that succeeds shows its notes, said once (${order})`, async () => {
    const t = await boot();
    t.type('see @zebra');
    t.press('Enter');
    await t.settle();
    assert.equal(listings.length, 1);
    const background = refreshLibrary(); // e.g. sync follow saw the library change: Try again's listing is superseded
    assert.equal(listings.length, 2);
    if (order.startsWith('the background')) {
      answerPaper(listings[1], [{ id: 'p9', title: 'Zebra crossing', paperOwner: 'o1' }]); await background; await t.settle();
      assert.deepEqual(t.rows(), [PAPER_CHECKING], 'the picker that asked keeps saying Checking until its own answer');
      listings[0].reject(new Error('503 Service Unavailable')); await t.settle();
    } else {
      listings[0].reject(new Error('503 Service Unavailable')); await t.settle();
      assert.deepEqual(t.rows(), [PAPER_CHECKING], 'a superseded listing is not the answer: still Checking');
      assert.equal(t.hint(), null, 'and the old failure is not shown');
      answerPaper(listings[1], [{ id: 'p9', title: 'Zebra crossing', paperOwner: 'o1' }]); await background; await t.settle();
    }
    assert.equal(state.barkparkLibraryError, null);
    assert.deepEqual(t.rows(), ['Zebra crossing'], 'the newer listing\'s note is shown and Try again is gone');
    assert.equal(t.hint(), null);
    assert.deepEqual(t.heard.slice(t.heard.indexOf(PAPER_CHECKING)), [PAPER_CHECKING, '1 note'], 'one announcement for the answer');
    assert.equal(listings.length, 2, 'nothing asked again');
    assert.equal(document.activeElement, t.input);
    t.done();
  });
}

// Guard: the landed hook (`mentionLibraryLanded()` → landed()) redraws an open picker after any refresh.
test('an open picker shows what a background refresh listed, and says it once', async () => {
  const t = await boot();
  t.type('see @zebra');
  assert.deepEqual(t.rows(), ['Try listing Paper notes again']);
  await t.settle(); // the status region's first sentence is heard before the refresh starts
  const said = t.heard.length;
  const background = refreshLibrary();
  answerPaper(listings[0], [{ id: 'p9', title: 'Zebra crossing', paperOwner: 'o1' }]); await background; await t.settle();
  assert.deepEqual(t.rows(), ['Zebra crossing'], 'no Try again row once the library answered');
  assert.equal(t.chosen(), 'Zebra crossing');
  assert.deepEqual(t.heard.slice(said), ['1 note'], 'one message');
  t.done();
});

// Guards: retry() joins (one listing), and landed() / retry() draw nothing in a closed picker.
test('a picker closed while its Try again waits on a background refresh draws and says nothing when it lands', async () => {
  const t = await boot();
  const badge = refreshLibrary();
  t.type('see @zebra');
  t.press('Enter');
  await t.settle();
  assert.equal(listings.length, 1, 'joined the badge listing');
  const elsewhere = $('#bw-send');
  elsewhere.focus(); // the person left the message box: the picker closes
  assert.equal(t.menu.hidden, true);
  await t.settle();
  const said = t.heard.length, drawn = t.list.innerHTML;
  const background = refreshLibrary(); // and a newer refresh supersedes the joined one
  answerPaper(listings[1], [{ id: 'p9', title: 'Zebra crossing', paperOwner: 'o1' }]); await background;
  listings[0].reject(new Error('503 Service Unavailable')); await badge; await t.settle();
  assert.equal(t.menu.hidden, true, 'the picker stays closed');
  assert.equal(t.list.innerHTML, drawn, 'nothing is drawn');
  assert.equal(t.input.hasAttribute('aria-expanded'), false);
  assert.equal(t.heard.length, said, 'nothing is said');
  assert.equal(document.activeElement, elsewhere, 'focus stays where the person went');
  assert.equal(listings.length, 2);
  t.input.focus();
  t.type('see @zebra');
  assert.deepEqual(t.rows(), ['Zebra crossing'], 'opened again, it shows the library as the newest refresh left it');
  t.done();
});

test('a mentioned note with a checkbox under a checkbox is read, not called unavailable', async () => {
  const { createRequire } = await import('node:module');
  const { markdownView } = createRequire(import.meta.url)('../main/barkpark');
  const box = (value, checked, children) => ({ content: [{ type: 'text', value }], checked, ...(children ? { children } : {}) });
  const blocks = [{ type: 'list', task: true, items: [box('Pack', false, [{ type: 'list', task: true, items: [box('Tent', true)] }])] }];
  window.barkdown.barkpark = { get: async id => ({ id, title: 'Trip', blocks, ...markdownView(blocks) }) };
  const [note] = await readMentionedNotes([{ source: 'barkpark', id: 'trip', title: 'Trip' }]);
  assert.equal(note.missing, undefined);
  assert.equal(note.text, '- [ ] Pack\n  - [x] Tent\n');
});
