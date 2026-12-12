// The chat list in the sidebar (renderer/src/chat-menu.js) and deleting a chat (renderer/src/chat-delete.js), against
// the real sidebar of renderer/index.html and a fake app API whose answers the test holds back and lets go:
// one delete per chat however often Delete is pressed; a delete whose answer was lost is checked before anything is
// said, and says "could not confirm" when it cannot check; an answer after a profile switch changes nothing and says
// nothing; a delete main never answers is checked after 20 s and a late answer then says nothing; focus goes to the
// next chat after a delete only while the person has not gone elsewhere; and the list works from the keyboard
// (Up/Down, F2, Delete or Cmd+Backspace, Shift+F10) with focus kept through redraws.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

const html = fs.readFileSync(new URL('../renderer/index.html', import.meta.url), 'utf8');
const body = html.slice(html.indexOf('<body'), html.indexOf('<script src="dist/app.js"'));
const dom = new JSDOM(`<!doctype html>${body}</body>`, { url: 'http://localhost', pretendToBeVisual: true });
for (const name of ['window', 'document', 'HTMLElement', 'customElements', 'CustomEvent', 'Event', 'InputEvent', 'KeyboardEvent', 'Node', 'getComputedStyle', 'innerWidth', 'innerHeight']) globalThis[name] = dom.window[name];
window.barkdown = {};
const { createChatMenu } = await import('../renderer/src/chat-menu.js');
const { createChatDeletion, ANSWER_MS } = await import('../renderer/src/chat-delete.js');
const { installMenuDismissal } = await import('../renderer/src/menus.js');
installMenuDismissal();

const $ = selector => document.querySelector(selector);
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const settle = async (n = 6) => { for (let i = 0; i < n; i++) await tick(); };
// A promise the test answers later: the app API's answer that has not come back yet.
// An outcome the test waits for, or 'still waiting' when the fake API holds an answer it never lets go (so a
// broken guard fails one test instead of hanging the file).
const within = promise => Promise.race([promise, settle(12).then(() => 'still waiting')]);
const held = () => { let resolve, reject; const promise = new Promise((y, n) => { resolve = y; reject = n; }); return { promise, resolve, reject }; };

// One app: the state index.js keeps, a fake api.state whose calls queue up for the test to answer, and the same
// wiring index.js does (removeLocal takes the chat out and redraws; a redraw also saves, so redraws are counted).
function boot({ ids = ['a', 'b', 'c'], profileId = 'p1' } = {}) {
  $('#bw-toasts').innerHTML = ''; $('#bw-dialog').innerHTML = ''; $('#bw-dialog').hidden = true;
  document.querySelectorAll('.bw-chat-menu').forEach(menu => menu.remove());
  // A fresh list host and toast log per test: a test that failed midway leaves answers that land later, and those
  // go to its own (now detached) list and log, not the next test's.
  const old = $('#bw-recent-chats'), host = old.cloneNode(false);
  old.replaceWith(host);
  const said = [];
  const at = '2026-12-12T10:00:00.000Z';
  const state = { profileId, current: ids[0], mode: 'chat', order: [...ids], favorites: [], settings: {},
    chats: Object.fromEntries(ids.map(id => [id, { id, title: `Chat ${id.toUpperCase()}`, messages: [], tabs: [], updatedAt: at }])) };
  const calls = { load: [], command: [] };
  const api = { state: {
    load: () => { const call = held(); calls.load.push(call); return call.promise; },
    command: command => { const call = held(); call.command = command; calls.command.push(call); return call.promise; },
  } };
  let renders = 0;
  const render = () => { renders++; menu.renderList(host); };
  const toasts = () => [...said];
  const deletion = createChatDeletion({ state, api, render, toast: message => said.push(message),
    removeLocal: id => { delete state.chats[id]; state.order = state.order.filter(x => x !== id); if (state.current === id) state.current = state.order[0]; render(); } });
  const menu = createChatMenu({ state, api, serialise: () => ({}), render, refresh: async () => {}, pages: () => ({}), place: () => {}, openNote: () => {},
    deleteChat: deletion.deleteChat, deleting: deletion.deleting, switchChat: id => { state.current = id; render(); } });
  render();
  const row = id => host.querySelector(`[data-context="${id}"]`);
  const key = (node, k, extra = {}) => node.dispatchEvent(new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...extra }));
  const confirmDelete = async () => { await tick(); const ok = $('#bw-dialog [data-ok]'); assert(ok, 'the delete question is open'); ok.click(); await tick(); };
  // The workspace main holds, as state.load answers it.
  const workspace = (gone = []) => ({ ownership: { revision: 7 }, chats: Object.fromEntries(ids.filter(id => !gone.includes(id)).map(id => [id, { id }])) });
  return { state, api, calls, host, row, key, toasts, deletion, confirmDelete, workspace, renders: () => renders };
}

test('(d) Delete pressed twice while the first delete is out: one request to main, one message, the row says deleting', async () => {
  const app = boot();
  app.row('b').focus();
  app.key(app.row('b'), 'Delete');
  await app.confirmDelete();
  assert.equal(app.calls.load.length, 1);
  assert.match(app.row('b').textContent, /deleting…/, 'the row says it is being deleted');
  assert.equal(app.row('b').getAttribute('aria-busy'), 'true');
  // The same chat again, from the keyboard and from the menu: no second question, no second request.
  app.key(app.row('b'), 'Delete');
  await tick();
  assert.equal($('#bw-dialog').hidden, true, 'a chat being deleted is not asked about again');
  app.key(app.row('b'), 'F10', { shiftKey: true });
  const del = $('.bw-chat-menu [data-chat-act="delete"]');
  assert(del.disabled, 'Delete… is off while the chat is being deleted');
  assert.match(del.textContent, /Deleting…/);
  // An assistant's chat.delete at the same time gets the same answer.
  const second = app.deletion.deleteChat('b');
  app.calls.load[0].resolve(app.workspace());
  await settle();
  assert.equal(app.calls.command.length, 1, 'one delete request reached main');
  app.calls.command[0].resolve({ revision: 8 });
  assert.equal(await within(second), 'deleted');
  await settle();
  assert.equal(app.calls.command.length, 1);
  assert.deepEqual(app.toasts(), ['Deleted “Chat B”.'], 'one message for one delete');
  assert.equal(app.row('b'), null);
});

test('(a) a delete whose answer was lost is checked before anything is said: gone means deleted', async () => {
  const app = boot();
  const outcome = app.deletion.deleteChat('a');
  app.calls.load[0].resolve(app.workspace());
  await settle();
  app.calls.command[0].reject(new Error('The app did not answer in time'));
  await settle();
  assert(app.state.chats.a, 'nothing is decided before the check');
  assert.deepEqual(app.toasts(), [], 'nothing is said before the check');
  assert.equal(app.calls.load.length, 2, 'the workspace is read again');
  app.calls.load[1].resolve(app.workspace(['a']));
  assert.equal(await within(outcome), 'deleted');
  assert.equal(app.state.chats.a, undefined);
  assert.deepEqual(app.toasts(), ['Deleted “Chat A”.']);
});

test('(a) a lost answer that cannot be checked says "could not confirm", never deleted or not deleted', async () => {
  const app = boot();
  const outcome = app.deletion.deleteChat('a');
  app.calls.load[0].resolve(app.workspace());
  await settle();
  app.calls.command[0].reject(new Error('The app did not answer in time'));
  await settle();
  app.calls.load[1].reject(new Error('The app did not answer in time'));
  assert.equal(await within(outcome), 'unknown');
  const said = app.toasts();
  assert.equal(said.length, 1, said.join(' | '));
  assert.match(said[0], /^Could not confirm whether “Chat A” was deleted/);
  assert.doesNotMatch(said[0], /was not deleted|^Deleted/);
  assert(app.state.chats.a, 'the chat stays in the list until Barkdown can check');
  assert.doesNotMatch(app.row('a').textContent, /deleting/, 'the row no longer says deleting');
});

test('a refusal that main answered and the check confirms says not deleted, once', async () => {
  const app = boot();
  const outcome = app.deletion.deleteChat('a');
  app.calls.load[0].resolve(app.workspace());
  await settle();
  app.calls.command[0].reject(new Error('Wait for the conversation run to finish'));
  await settle();
  app.calls.load[1].resolve(app.workspace());
  assert.equal(await within(outcome), 'refused');
  assert.deepEqual(app.toasts(), ['“Chat A” was not deleted: Wait for the conversation run to finish']);
  assert(app.state.chats.a);
});

test('(c) an answer that lands after the profile view closed changes nothing, says nothing and moves no focus', async () => {
  const app = boot();
  app.row('a').focus();
  app.key(app.row('a'), 'Delete');
  await app.confirmDelete();
  app.calls.load[0].resolve(app.workspace());
  await settle();
  // The person switches profile: this view is closing (its profile id has moved on) while main answers.
  app.state.profileId = 'p2';
  $('#bw-prompt').focus();
  const renders = app.renders();
  app.calls.command[0].resolve({ revision: 8 });
  await settle();
  assert(app.state.chats.a, 'the closed view’s state is not written');
  assert.equal(app.renders(), renders, 'no redraw (a redraw saves) from the closed view');
  assert.deepEqual(app.toasts(), [], 'nothing said from the closed view');
  assert.equal(document.activeElement, $('#bw-prompt'));
});

test('(b) a late delete answer does not remove a newer chat with the same id', async () => {
  const app = boot();
  const outcome = app.deletion.deleteChat('a');
  app.calls.load[0].resolve(app.workspace());
  await settle();
  // The workspace reloads (same profile) while main answers: chat "a" is a newer object now.
  const newer = { id: 'a', title: 'Chat A, reloaded', messages: [], tabs: [] };
  app.state.chats.a = newer;
  app.calls.command[0].resolve({ revision: 8 });
  assert.equal(await within(outcome), 'stale');
  assert.equal(app.state.chats.a, newer, 'the newer chat stays');
  assert.deepEqual(app.toasts(), []);
  assert.equal(app.deletion.deleting('a'), false, 'the newer chat is not marked as being deleted');
});

test('(c) a profile switch while the workspace is read: the delete is never sent', async () => {
  const app = boot();
  const outcome = app.deletion.deleteChat('a');
  app.state.profileId = 'p2';
  app.calls.load[0].resolve(app.workspace());
  assert.equal(await within(outcome), 'stale');
  assert.equal(app.calls.command.length, 0);
  assert.deepEqual(app.toasts(), []);
});

test('(e) after a delete focus goes to the next chat, but stays where the person went while main answered', async () => {
  const app = boot();
  app.row('b').focus();
  app.key(app.row('b'), 'Delete');
  await app.confirmDelete();
  app.calls.load[0].resolve(app.workspace());
  await settle();
  app.calls.command[0].resolve({ revision: 8 });
  await settle();
  assert.equal(document.activeElement, app.row('c'), 'the chat after the deleted one has focus');

  // Again, but the person goes to the message box while the delete is out.
  app.key(app.row('c'), 'Delete');
  await app.confirmDelete();
  $('#bw-prompt').focus();
  app.calls.load[1].resolve(app.workspace(['b']));
  await settle();
  app.calls.command[1].resolve({ revision: 9 });
  await settle();
  assert.equal(app.state.chats.c, undefined);
  assert.equal(document.activeElement, $('#bw-prompt'), 'focus stays in the message box');
});

test('(c) the delete question answered after its profile view closed: nothing is sent, nothing redrawn, focus stays', async () => {
  const app = boot();
  app.row('a').focus();
  app.key(app.row('a'), 'Delete');
  await tick();
  // A profile switch while the question is open: the new workspace has its own chat "a".
  app.state.profileId = 'p2';
  app.state.chats = { a: { id: 'a', title: 'Other profile’s A', messages: [], tabs: [] } };
  app.state.order = ['a'];
  $('#bw-prompt').focus();
  const renders = app.renders();
  $('#bw-dialog [data-ok]').click();
  await settle();
  assert.equal(app.calls.load.length, 0, 'no delete request for the other profile’s chat');
  assert.equal(app.renders(), renders);
  assert.equal(document.activeElement, $('#bw-prompt'));
});

test('from the keyboard: arrows go between chats, F2 renames and keeps focus on the row, a redraw keeps focus', async () => {
  const app = boot({ profileId: null });
  assert.match($('#bw-chat-keys-help').textContent, /F2 renames, Delete or Command\+Backspace deletes, Shift\+F10/);
  assert.equal(app.row('a').getAttribute('aria-describedby'), 'bw-chat-keys-help');
  app.row('a').focus();
  app.key(app.row('a'), 'ArrowDown');
  assert.equal(document.activeElement, app.row('b'));
  app.key(app.row('b'), 'End');
  assert.equal(document.activeElement, app.row('c'));
  app.key(app.row('c'), 'Home');
  assert.equal(document.activeElement, app.row('a'));
  app.key(app.row('a'), 'F2');
  await tick();
  const input = $('#bw-dialog input');
  assert(input, 'F2 asks for the new name');
  input.value = 'Badger plans';
  $('#bw-dialog form').dispatchEvent(new window.Event('submit', { cancelable: true }));
  await settle();
  assert.equal(app.state.chats.a.title, 'Badger plans');
  assert.equal(document.activeElement, app.row('a'), 'focus is back on the renamed chat');
  // A redraw that changes the row (a reply starts; the press makes it the current chat) keeps focus on it.
  app.row('b').focus();
  const before = app.row('b');
  app.state.chats.b.runId = 'r1';
  app.row('b').click();
  assert.notEqual(app.row('b'), before, 'the row was rebuilt');
  assert.equal(document.activeElement, app.row('b'), 'focus stayed on the same chat through the redraw');
});

// The timeout tests run on fake timers (setTimeout only), so they wait with setImmediate, which stays real.
const flush = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise(resolve => setImmediate(resolve)); };
const soon = promise => Promise.race([promise, flush().then(() => 'still waiting')]);

test('(a) main never answers the delete: after 20 s the workspace is read again; still there says not deleted, and a late answer says nothing', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  assert.equal(ANSWER_MS, 20000);
  const app = boot();
  const outcome = app.deletion.deleteChat('a');
  app.calls.load[0].resolve(app.workspace());
  await flush();
  assert.equal(app.calls.command.length, 1, 'the delete was sent');
  t.mock.timers.tick(ANSWER_MS - 1);
  await flush();
  assert.equal(app.calls.load.length, 1, 'nothing is checked before 20 s');
  assert.equal(app.deletion.deleting('a'), true);
  assert.deepEqual(app.toasts(), []);
  t.mock.timers.tick(1);
  await flush();
  assert.equal(app.calls.load.length, 2, 'no answer in 20 s: the workspace is read again');
  assert.deepEqual(app.toasts(), [], 'nothing is said before the check');
  app.calls.load[1].resolve(app.workspace());
  assert.equal(await soon(outcome), 'refused');
  assert.deepEqual(app.toasts(), ['“Chat A” was not deleted: The app did not answer in time']);
  assert.equal(app.deletion.deleting('a'), false);
  assert.doesNotMatch(app.row('a').textContent, /deleting/, 'the row leaves deleting…');
  // main's answer lands after all: it is stale.
  const renders = app.renders();
  app.calls.command[0].resolve({ revision: 8 });
  await flush();
  assert(app.state.chats.a, 'a late answer removes nothing');
  assert.equal(app.renders(), renders, 'a late answer redraws nothing');
  assert.equal(app.toasts().length, 1, 'a late answer says nothing');
});

test('(a) main never answers the delete: gone on the re-read says deleted; a re-read that never answers says could not confirm', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const app = boot();
  const gone = app.deletion.deleteChat('a');
  const unsure = app.deletion.deleteChat('b');
  app.calls.load[0].resolve(app.workspace());
  app.calls.load[1].resolve(app.workspace());
  await flush();
  assert.equal(app.calls.command.length, 2);
  t.mock.timers.tick(ANSWER_MS);
  await flush();
  assert.equal(app.calls.load.length, 4, 'both chats are checked');
  app.calls.load[2].resolve(app.workspace(['a']));
  assert.equal(await soon(gone), 'deleted');
  assert.equal(app.state.chats.a, undefined);
  // b's re-read never answers either: after another 20 s it could not be confirmed, and the row leaves deleting….
  t.mock.timers.tick(ANSWER_MS);
  assert.equal(await soon(unsure), 'unknown');
  const said = app.toasts();
  assert.equal(said.length, 2, said.join(' | '));
  assert.equal(said[0], 'Deleted “Chat A”.');
  assert.match(said[1], /^Could not confirm whether “Chat B” was deleted \(The app did not answer in time\)/);
  assert(app.state.chats.b);
  assert.doesNotMatch(app.row('b').textContent, /deleting/);
  app.calls.command[1].resolve({ revision: 8 });
  app.calls.load[3].resolve(app.workspace(['b']));
  await flush();
  assert(app.state.chats.b, 'late answers change nothing');
  assert.equal(app.toasts().length, 2, 'late answers say nothing');
});

test('on a Mac keyboard: Cmd+Backspace on a row asks "Delete chat?" and deletes; plain Backspace does nothing', async () => {
  const app = boot({ profileId: null });
  app.row('b').focus();
  const plain = new window.KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true });
  app.row('b').dispatchEvent(plain);
  await tick();
  assert.equal(plain.defaultPrevented, false, 'plain Backspace is left alone');
  assert.equal($('#bw-dialog').hidden, true, 'plain Backspace asks nothing');
  app.key(app.row('b'), 'Backspace', { ctrlKey: true });
  await tick();
  assert.equal($('#bw-dialog').hidden, true, 'Ctrl+Backspace asks nothing');
  assert(app.row('b'));
  app.key(app.row('b'), 'Backspace', { metaKey: true });
  await tick();
  assert.match($('#bw-dialog').textContent, /Delete chat\?/, 'Cmd+Backspace asks the same question as Delete');
  await app.confirmDelete();
  await settle();
  assert.equal(app.row('b'), null, 'the chat is deleted');
  assert.equal(document.activeElement, app.row('c'), 'focus goes to the next chat');
});
