// On a library that does not check what a save was made on, a draft says once, quietly, that someone else's words can be
// replaced (README, known rests, 11). The real tab and editor (lib/paper-tab.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { lab, open, wait } from './lib/paper-tab.mjs';
import { state } from '../renderer/src/state.js';
const para = (id, value) => ({ id, type: 'paragraph', content: [{ type: 'text', value }] }), title = { id: 'h', type: 'heading', level: 1, text: 'Trip' };
const NOTE = () => [title, para('p1', 'one'), para('p2', 'two')];
const line = env => env.host.querySelector('#unchecked')?.textContent ?? '', connection = {};
const CANNOT = 'This library cannot always tell when someone else changes the same paragraph at the same moment. Their words can then be replaced without a warning.', MAY_NOT = CANNOT.replace('cannot always', 'may not be able to');
// Each test has a note of its own: the connection is part of what tells notes apart.
let n = 0; const get = window.barkdown.barkpark.get;
const DRAFT = { _draft: true }, PUBLISHED = { _draft: false };
const fresh = (t, row = DRAFT) => { lab.row = row; const id = connection.id = 'library-' + ++n, on = state.settings; state.settings = { ...on, barkpark: { ...on.barkpark, connectionIdentity: id } }; window.barkdown.barkpark.get = async (...a) => ({ ...(await get(...a)), connectionIdentity: id }); t.after(() => { state.settings = on; window.barkdown.barkpark.get = get; }); };
const writes = on => { state.settings = { ...state.settings, barkpark: { ...state.settings.barkpark, writes: on } }; };
const write = async (env, find, add) => { const ed = env.editor(); let at = null; ed.state.doc.descendants((node, pos) => { if (node.isText && node.text.includes(find)) at = pos + node.text.indexOf(find) + find.length; }); ed.view.dispatch(ed.state.tr.insertText(add, at)); await env.save(); await wait(150); };

test('a library that does not check: one quiet line above the text, with nothing to press, and it stays while the note is written in', async t => {
  fresh(t); lab.older = true; const env = await open(t, NOTE()), slot = env.host.querySelector('#unchecked');
  assert.equal(line(env), CANNOT); assert.equal(slot.getAttribute('role'), 'status'); assert.equal(slot.children.length, 0); assert.equal(env.host.querySelector('#conflict').textContent, '');
  assert.ok(slot.compareDocumentPosition(env.host.querySelector('#canvas-host')) & 4);
  // It is said once: nothing puts the same words there again.
  let said = 0; const seen = new window.MutationObserver(list => { said += list.length; }); seen.observe(slot, { childList: true, characterData: true, subtree: true }); t.after(() => seen.disconnect());
  await write(env, 'one', ' a'); await write(env, 'two', ' b'); assert.match(JSON.stringify(lab.library.blocks), /two b/); assert.equal(line(env), CANNOT); assert.equal(said, 0);
});
test('the same draft on a library that checks: never, also after a save, when a read fails on the way, and through the CLI', async t => {
  fresh(t); lab.older = true; assert.equal(line(await open(t, NOTE())), CANNOT);
  for (const cli of [false, true]) for (const row of [DRAFT, {}]) {
    fresh(t, row); lab.older = false; lab.cli = cli; const env = await open(t, NOTE()); assert.equal(line(env), ''); await write(env, 'one', ' a'); assert.equal(line(env), '');
    lab.library.readFails = true; await write(env, 'two', ' b'); assert.equal(line(env), ''); lab.library.readFails = false;
  }
});
test('a published note says nothing, also after a save; when it turns into a draft while it is open, the line waits until it is opened again', async t => {
  fresh(t, PUBLISHED); lab.older = true; const env = await open(t, NOTE()); assert.equal(line(env), ''); await write(env, 'one', ' a'); assert.equal(line(env), '');
  lab.row = DRAFT; await env.controller.refresh(); await wait(100); assert.equal(line(env), ''); lab.row = PUBLISHED; await write(env, 'two', ' b'); assert.equal(line(env), '');
  fresh(t, PUBLISHED); const other = await open(t, NOTE()); assert.equal(line(other), ''); lab.row = DRAFT; await write(other, 'one', ' a'); assert.equal(line(other), ''); assert.equal(line(await open(t)), CANNOT);
});
test('the read does not say whether the note is a draft: "may not"', async t => { fresh(t, {}); lab.older = true; assert.equal(line(await open(t, NOTE())), MAY_NOT); });
test('once for each note: not in a second tab, nor when it is opened again; another note has its own', async t => {
  fresh(t); lab.older = true; const one = await open(t, NOTE()), two = await open(t, null, { beside: true });
  assert.equal(line(one), CANNOT); assert.equal(line(two), ''); one.controller.destroy(); await wait(50); assert.equal(line(await open(t, null, { beside: true })), '');
  fresh(t); lab.older = true; assert.equal(line(await open(t, NOTE())), CANNOT);
});
test('writing is off: nothing, until it is turned on; and off again: gone', async t => {
  fresh(t); lab.older = true; writes(false); const env = await open(t, NOTE()); assert.equal(line(env), '');
  writes(true); env.controller.connectionChanged(); assert.equal(line(env), CANNOT); writes(false); env.controller.connectionChanged(); assert.equal(line(env), '');
});
test('a note with only a title says nothing about the library: the line does not come while they are written, but when it is opened again', async t => {
  fresh(t); lab.older = true; const env = await open(t, [title]); assert.equal(line(env), '');
  const ed = env.editor(); ed.commands.setTextSelection(ed.state.doc.content.size - 1); ed.commands.splitBlock(); ed.commands.insertContent('WORDS'); await env.save(); await wait(300);
  assert.match(JSON.stringify(lab.library.blocks), /WORDS/); assert.equal(line(env), ''); assert.equal(line(await open(t)), CANNOT);
});
test('through the CLI it says "may not", and it goes when a refused save shows that the library checks', async t => {
  fresh(t); lab.cli = lab.textOnly = true; const env = await open(t, NOTE()); assert.equal(line(env), MAY_NOT);
  await write(env, 'one', ' a'); await wait(300); assert.match(JSON.stringify(lab.library.blocks), /one a/); assert.equal(line(env), '');
});
test('the library is updated while the note is open: the line goes', async t => {
  fresh(t); lab.older = true; const env = await open(t, NOTE()); assert.equal(line(env), CANNOT); lab.older = false; await write(env, 'one', ' a'); await wait(300); assert.equal(line(env), ''); assert.match(JSON.stringify(lab.library.blocks), /one a/);
});
test('it goes while someone writes: its place stays, so that the text does not move', async t => {
  fresh(t); lab.older = true; const env = await open(t, NOTE()), slot = env.host.querySelector('#unchecked'); Object.defineProperty(slot, 'offsetHeight', { value: 18 }); assert.equal(slot.style.minHeight, '');
  lab.older = false; await write(env, 'one', ' a'); await wait(300); assert.equal(line(env), ''); assert.equal(slot.style.minHeight, '32px'); await write(env, 'two', ' b'); assert.equal(slot.style.minHeight, '32px');
});
test('the note is deleted: the line goes with it', async t => {
  fresh(t); lab.older = true; const env = await open(t, NOTE()); assert.equal(line(env), CANNOT); env.controller.showDeletion({ status: 'deleted' }); assert.match(env.host.textContent, /This note was deleted/); assert.equal(line(env), '');
});
test('a read with no proof at all does not tell which library it is: "may not"', async t => {
  fresh(t); lab.older = true; assert.equal(line(await open(t, [...NOTE(), { id: 'i', type: 'image', src: 'https://x.invalid/a.png' }])), MAY_NOT);
});
