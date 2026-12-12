// The Deleted notes sheet (renderer/src/paper-recovery.js#openDeletedNotes) against a fake app API, in the real
// dialog layer of renderer/index.html: a status line says each answer once; a recovery whose answer failed says a
// copy may have been made and that pressing again is safe; only the newest list answer is drawn; a closed sheet
// writes nothing and moves no focus; one action per note at a time, even across a redraw; and focus goes back to
// the note's button after a redraw only when the user has not moved it elsewhere.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

const html = fs.readFileSync(new URL('../renderer/index.html', import.meta.url), 'utf8');
const body = html.slice(html.indexOf('<body'), html.indexOf('<script src="dist/app.js"'));
const dom = new JSDOM(`<!doctype html>${body}<button id="outside">Outside</button></body>`, { url: 'http://localhost', pretendToBeVisual: true });
for (const name of ['window', 'document', 'HTMLElement', 'Node', 'Event', 'KeyboardEvent', 'getComputedStyle']) globalThis[name] = dom.window[name];

// Every call of the fake API waits until the test answers it, so the test sets the order answers arrive in.
const calls = { deletedNotes: [], checkDeletion: [], recoverNote: [] };
const pending = name => (...args) => new Promise((resolve, reject) => calls[name].push({ args, resolve, reject }));
window.barkdown = { barkpark: { deletedNotes: pending('deletedNotes'), checkDeletion: pending('checkDeletion'), recoverNote: pending('recoverNote') } };
const { openDeletedNotes } = await import('../renderer/src/paper-recovery.js');
const { state } = await import('../renderer/src/state.js');
state.profileId = 'p1'; state.generation = 1; state.settings = { barkpark: { enabled: true } };

const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setTimeout(r, 0)); };
const A = { key: 'a', title: 'Launch plan', status: 'sent', at: new Date().toISOString(), copyId: null };
const B = { key: 'b', title: 'Field notes', status: 'deleted', at: new Date().toISOString(), copyId: null };
const $ = s => document.querySelector(s);

async function open(records = [A, B]) {
  $('.bw-paper-recovery [data-close]')?.click();
  for (const list of Object.values(calls)) list.length = 0;
  const opened = { refresh: 0, papers: [] };
  void openDeletedNotes({ refresh: async () => { opened.refresh++; }, openPaper: p => opened.papers.push(p) });
  const status = $('.bw-recovery-status'), said = [];
  new window.MutationObserver(() => { if (status.textContent) said.push(status.textContent); }).observe(status, { childList: true, characterData: true, subtree: true });
  calls.deletedNotes.shift().resolve({ records, binding: 'bind-1' });
  await flush();
  return { ...opened, opened, status, said, row: key => [...document.querySelectorAll('.bw-recovery-row')].find(n => n.dataset.key === key) };
}

test('the sheet opens with focus on its heading, describes every button by its note, and says the count once', async () => {
  const t = await open();
  assert.equal(document.activeElement, $('.bw-paper-recovery h2'));
  assert.equal($('.bw-recovery-list').hasAttribute('aria-live'), false, 'a redraw is not read again as a whole');
  assert.equal(t.status.getAttribute('role'), 'status');
  assert.deepEqual(t.said, ['2 deleted notes.']);
  assert.equal($('.bw-recovery-list [role="list"]').children.length, 2);
  const described = button => document.getElementById(button.getAttribute('aria-describedby'))?.textContent;
  assert.equal(described(t.row('a').querySelector('[data-check]')), 'Launch plan');
  assert.equal(described(t.row('b').querySelector('[data-recover]')), 'Field notes');
  assert.equal(t.row('b').querySelector('[data-recover]').textContent, 'Recover a copy', 'the name live tests and voice control use stays short');
});

test('a list that cannot be read says so with Try again, and Try again lands on the first note', async () => {
  $('.bw-paper-recovery [data-close]')?.click();
  void openDeletedNotes({ refresh: async () => {}, openPaper: () => {} });
  calls.deletedNotes.shift().reject(new Error('Local Paper is not running'));
  await flush();
  assert.match($('.bw-recovery-list').textContent, /Could not list deleted notes: Local Paper is not running\./);
  assert.equal($('.bw-recovery-status').textContent, 'Could not list deleted notes.');
  $('[data-retry]').click();
  calls.deletedNotes.shift().resolve({ records: [B], binding: 'bind-1' });
  await flush();
  assert.equal(document.activeElement, $('.bw-recovery-row [data-recover]'));
});

test('(a) a recovery whose answer failed never says it worked: a copy may exist, and pressing again is safe', async () => {
  const t = await open();
  t.row('b').querySelector('[data-recover]').click();
  calls.recoverNote.shift().reject(new Error('The app stopped answering'));
  await flush();
  assert.match(t.status.textContent, /^Could not confirm a copy of “Field notes”: The app stopped answering\. A copy may have been made\. Press the button again: it opens that copy and never makes a second one\.$/);
  assert.equal(t.opened.papers.length, 0);
  assert.equal($('#bw-toasts').textContent, '', 'no toast says it was recovered');
  assert.equal(calls.deletedNotes.length, 1, 'the list is read again, so a copy that did land shows as Open recovered copy');
});

test('(b) an older list answer that arrives late does not draw over a newer one', async () => {
  const t = await open();
  t.row('a').querySelector('[data-check]').click();
  calls.checkDeletion.shift().resolve({ ...A, status: 'sent' });
  await flush();
  t.row('a').querySelector('[data-check]').click();
  calls.checkDeletion.shift().resolve({ ...A, status: 'deleted' });
  await flush();
  const [older, newer] = calls.deletedNotes.splice(0);
  newer.resolve({ records: [{ ...A, status: 'deleted' }, B], binding: 'bind-1' });
  await flush();
  older.resolve({ records: [A, B], binding: 'bind-1' });
  await flush();
  assert.equal(t.row('a').querySelector('[data-check]'), null, 'the confirmed deletion stays confirmed');
  assert.doesNotMatch(t.row('a').textContent, /Deletion unconfirmed/);
});

test('(c) a sheet closed while a recovery runs writes nothing and moves no focus when the answer comes', async () => {
  const t = await open();
  t.row('b').querySelector('[data-recover]').click();
  $('.bw-paper-recovery [data-close]').click();
  $('#outside').focus();
  calls.recoverNote.shift().resolve({ id: 'drafts.copy' });
  await flush();
  assert.equal(t.opened.refresh, 0, 'the library is not refreshed from a closed sheet');
  assert.equal(t.opened.papers.length, 0, 'no tab opens from a closed sheet');
  assert.equal(document.activeElement, $('#outside'));
  assert.equal(calls.deletedNotes.length, 0);
});

test('(d) one recovery per note, even when the list is redrawn under it, and one message for one check', async () => {
  const t = await open();
  t.row('b').querySelector('[data-recover]').click();
  t.row('b').querySelector('[data-recover]').click();
  t.row('a').querySelector('[data-check]').click();
  calls.checkDeletion.shift().resolve({ ...A, status: 'deleted' });
  await flush();
  calls.deletedNotes.shift().resolve({ records: [{ ...A, status: 'deleted' }, B], binding: 'bind-1' });
  await flush();
  const redrawn = t.row('b').querySelector('[data-recover]');
  assert.equal(redrawn.getAttribute('aria-disabled'), 'true', 'the redrawn row of a note at work stays inert');
  redrawn.click();
  await flush();
  assert.equal(calls.recoverNote.length, 1, 'one recovery request for one note');
  assert.deepEqual(t.said, ['2 deleted notes.', 'Deletion of “Launch plan” is confirmed.'], 'the check says its result once; the redraw says nothing');
  calls.recoverNote.shift().resolve({ id: 'drafts.copy' });
  await flush();
  assert.equal(t.opened.papers.length, 1);
  assert.equal(document.querySelectorAll('#bw-toasts .bw-toast').length, 1);
});

test('(e) focus comes back to the note after a redraw only when the user has not moved it', async () => {
  let t = await open();
  let check = t.row('a').querySelector('[data-check]');
  check.focus(); check.click();
  assert.equal(document.activeElement, check, 'a pressed button keeps focus while it works');
  $('.bw-paper-recovery [data-close]').focus();
  calls.checkDeletion.shift().resolve({ ...A, status: 'sent' });
  await flush();
  calls.deletedNotes.shift().resolve({ records: [A, B], binding: 'bind-1' });
  await flush();
  assert.equal(document.activeElement, $('.bw-paper-recovery [data-close]'), 'focus stays where the user took it');

  t = await open();
  check = t.row('a').querySelector('[data-check]');
  check.focus(); check.click();
  calls.checkDeletion.shift().resolve({ ...A, status: 'sent' });
  await flush();
  calls.deletedNotes.shift().resolve({ records: [A, B], binding: 'bind-1' });
  await flush();
  assert.equal(document.activeElement, t.row('a').querySelector('[data-check]'), 'focus follows the note into the redrawn row');
});
