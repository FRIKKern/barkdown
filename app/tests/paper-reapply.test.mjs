// *Re-apply my edit on top* while others keep writing: in the same paragraph or another one, before, during and after the
// save. The real tab and editor (lib/paper-tab.mjs). `other` is someone else's save.
import test from 'node:test';
import assert from 'node:assert/strict';
import { disk, lab, open, wait } from './lib/paper-tab.mjs';
const para = (id, value) => ({ id, type: 'paragraph', content: [{ type: 'text', value }] });
const NOTE = () => [{ id: 'h', type: 'heading', level: 1, text: 'Trip' }, para('p1', 'one'), para('p2', 'two'), para('p3', 'three')];
const canvas = env => env.host.querySelector('bp-paper-canvas');
function type(env, find, add) { const ed = env.editor(); let at = null; ed.state.doc.descendants((n, pos) => { if (n.isText && n.text.includes(find)) at = pos + n.text.indexOf(find) + find.length; }); assert.ok(at, find); ed.view.dispatch(ed.state.tr.insertText(add, at)); }
function untype(env, words) { const ed = env.editor(); let at = null; ed.state.doc.descendants((n, pos) => { if (n.isText && n.text.includes(words)) at = pos + n.text.indexOf(words); }); assert.ok(at, words); ed.view.dispatch(ed.state.tr.delete(at, at + words.length)); }
const state = env => env.host.querySelector('#save-state').textContent;
const flush = async (env, ms = 150) => { await wait(20); canvas(env).flushPendingChanges(); await wait(ms); };
const lib = () => lab.library.blocks.map(b => b.text ?? b.content.map(x => x.value).join(''));
const other = (id, value) => { lab.library.blocks = lab.library.blocks.map(b => (b.id === id ? para(id, value) : b)); lab.library.rev++; };
const box = env => env.host.querySelector('#conflict').textContent;
const press = (env, act) => { const b = env.host.querySelector(`#conflict [data-act="${act}"]`); assert.ok(b, act + ': ' + box(env)); b.click(); };
const conflict = async env => { type(env, 'one', ' MINE'); other('p1', 'one THEIRS'); await flush(env); assert.match(box(env), /one THEIRS/); };

test('the answer to Re-apply is lost, someone writes in two paragraphs, then Retry: their words stay', async t => {
  const env = await open(t, NOTE()); await conflict(env);
  const real = globalThis.fetch; let lost = 0; t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = async (u, r) => { const a = await real(u, r); if (r?.method === 'POST' && a.ok && !lost++) throw new TypeError('fetch failed'); return a; };
  press(env, 'mine'); await wait(200); assert.equal(lost, 1);
  assert.deepEqual(lib(), ['Trip', 'one MINE', 'two', 'three']);
  other('p2', 'two LATER'); other('p1', 'one MINE + THEIRS2');
  press(env, 'retry'); await wait(250);
  assert.deepEqual(lib(), ['Trip', 'one MINE + THEIRS2', 'two LATER', 'three'], box(env));
  assert.match(box(env), /THEIRS2/); assert.match(JSON.stringify(env.editor().getJSON()), /MINE/);
});
for (const same of [false, true]) test(`a save waits behind Re-apply while someone changes its paragraph${same ? ', without a new number' : ''}: asked before theirs is replaced`, async t => {
  const env = await open(t, NOTE()); await conflict(env);
  let go; lab.gate = new Promise(r => { go = r; });
  const real = globalThis.fetch; let n = 0; t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = async (u, r) => { const a = await real(u, r); if (r?.method === 'POST' && a.ok && !n++) { other('p2', 'two THEIRS2'); if (same) lab.library.rev--; } return a; };
  press(env, 'mine'); await wait(60); type(env, 'two', ' MY2'); canvas(env).flushPendingChanges(); await wait(20);
  lab.gate = null; go();
  await wait(700);
  assert.equal(lib()[1], 'one MINE');
  if (n) assert.equal(lib()[2], 'two THEIRS2', box(env));
  assert.match(box(env), /two THEIRS2/);
  press(env, 'mine'); await wait(300); assert.equal(lib()[2], 'two MY2'); assert.equal(lib()[1], 'one MINE');
});
test('two saves of one paragraph, someone writes in it between them: their words stay, and the box shows them', async t => {
  const env = await open(t, NOTE()); await conflict(env);
  const real = globalThis.fetch; let n = 0; t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = async (u, r) => { const a = await real(u, r); if (r?.method === 'POST' && a.ok && !n++) { type(env, 'one MINE', ' MORE'); other('p1', 'one MINE THEIRS3'); } return a; };
  press(env, 'mine'); await wait(700); await flush(env, 300);
  assert.equal(lib()[1], 'one MINE THEIRS3', box(env)); assert.match(box(env), /THEIRS3/);
});
test('someone writes again between the box and the choice: asked again, about their newest words', async t => {
  const env = await open(t, NOTE()); await conflict(env);
  other('p3', 'three THEIRS'); other('p1', 'one THEIRS AGAIN'); press(env, 'mine'); await wait(200);
  assert.deepEqual(lib(), ['Trip', 'one THEIRS AGAIN', 'two', 'three THEIRS']); assert.match(box(env), /THEIRS AGAIN/);
  press(env, 'mine'); await wait(300); assert.deepEqual(lib(), ['Trip', 'one MINE', 'two', 'three THEIRS']);
  await flush(env, 200); type(env, 'three', ' X'); await flush(env, 300);
  assert.match(lib()[3], /THEIRS/, 'their words in the third paragraph stay');
});
test('someone writes between the read and the save of Re-apply: refused, and asked again', async t => {
  const env = await open(t, NOTE()); await conflict(env);
  const real = globalThis.fetch; let n = 0; t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = async (u, r) => { if (r?.method === 'POST' && !n++) other('p1', 'one THEIRS RACE'); return real(u, r); };
  press(env, 'mine'); await wait(250);
  assert.equal(lib()[1], 'one THEIRS RACE'); assert.match(box(env), /THEIRS RACE/);
  type(env, 'three', ' X'); await flush(env, 300); assert.equal(lib()[1], 'one THEIRS RACE');
});

for (const [name, fails] of [['once: the box comes all the same', 1], ['for a while: the box says so, and Try again shows their words', 3]])
  test(`a refused save, and their note cannot be read ${name}`, async t => {
    const env = await open(t, NOTE()), real = window.barkdown.barkpark.get; let left = fails; t.after(() => { window.barkdown.barkpark.get = real; });
    window.barkdown.barkpark.get = async (...args) => { if (left) { left--; throw new Error('[precondition_failed] This Paper changed while it was opening.'); } return real(...args); };
    type(env, 'one', ' MINE'); other('p1', 'one THEIRS'); await flush(env, 900);
    if (fails === 3) { assert.match(box(env), /could not be read/); press(env, 'read-again'); await wait(100); }
    assert.match(box(env), /one THEIRS/); assert.equal(lib()[1], 'one THEIRS');
    press(env, 'mine'); await wait(200); assert.equal(lib()[1], 'one MINE'); assert.equal(box(env), '');
  });

// The refusal is known before their note is read. A tab that closes then (its chat is deleted), or an app that quits, keeps
// the words with a marker that the next opening shows, whatever that read ends in.
const read = window.barkdown.barkpark.get;
const reads = (t, answer) => { const real = window.barkdown.barkpark.get; t.after(() => { window.barkdown.barkpark.get = real; }); window.barkdown.barkpark.get = (...args) => answer(() => real(...args)); };
const told = async t => { assert.match(JSON.stringify(lab.kept.at(-1)?.snapshot.blocks), /MINE/); window.barkdown.barkpark.get = read; const next = await open(t); assert.match(next.told() ?? '', /Words were not saved/); next.controller.destroy(); };
const leave = { 'the tab closes': async env => { env.controller.destroy(); await wait(30); }, 'the app quits': async env => assert.equal((await env.controller.settle({ timeoutMs: 100 })).kept, true) };
for (const [how, away] of Object.entries(leave)) {
  test(`a refused save, and ${how} while their note is read: the next opening says so`, async t => {
    const env = await open(t, NOTE()); reads(t, async read => { await wait(500); return read(); });
    type(env, 'one', ' MINE'); other('p1', 'one THEIRS'); await flush(env, 60); await away(env); await told(t);
  });
  test(`Re-apply, and ${how} while their note is read again: the next opening says so`, async t => {
    const env = await open(t, NOTE()); await conflict(env); reads(t, async () => { await wait(300); throw new Error('503 down'); });
    press(env, 'mine'); await wait(30); await away(env); await wait(500); await told(t);
  });
}
test('Re-apply fails while their note is read again, and the app quits later: the next opening says so', async t => {
  const env = await open(t, NOTE()); await conflict(env); reads(t, async () => { throw new Error('503 down'); });
  press(env, 'mine'); await wait(100); await leave['the app quits'](env); await told(t);
});
test('the tab closes during Re-apply and the words arrive: nothing is kept', async t => {
  const env = await open(t, NOTE()); await conflict(env); reads(t, async read => { await wait(100); return read(); });
  press(env, 'mine'); await wait(30); env.controller.destroy(); await wait(400);
  assert.equal(lib()[1], 'one MINE'); assert.deepEqual(lab.marks, []);
});
test('a refused quit, then Re-apply lands: the marker is cleared', async t => {
  const env = await open(t, NOTE()); await conflict(env); await leave['the app quits'](env); assert.equal(Object.keys(disk.file.drafts).length, 1);
  press(env, 'mine'); await wait(250); assert.equal(lib()[1], 'one MINE'); assert.deepEqual(disk.file.drafts, {});
});

// A Barkpark from before `move-block` takes a moved paragraph out and puts it in again: with the words it has now.
const noMove = t => { const real = globalThis.fetch, seen = { moves: 0 }; t.after(() => { globalThis.fetch = real; }); globalThis.fetch = async (u, r) => { if (r?.method === 'POST') { const { ops, ifRev } = JSON.parse(r.body); if (ifRev === lab.library.rev && ops.some(o => o.op === 'move-block')) { seen.moves++; return new Response(JSON.stringify({ error: { message: 'every op must name a known DocPatchOp' } }), { status: 422 }); } } return real(u, r); }; return seen; };
const moveDown = env => { const doc = env.editor().state.doc, from = doc.child(0).nodeSize, node = doc.child(1), tr = env.editor().state.tr.delete(from, from + node.nodeSize); tr.insert(from + doc.child(2).nodeSize, node); env.editor().view.dispatch(tr); };
for (const older of [true, false]) for (const id of ['p1', 'p2']) test(`a paragraph is moved while someone writes in ${id === 'p1' ? 'it' : 'the one beside it'}, on a Barkpark without move-block, then Re-apply: their words stay (${older ? 'does not check' : 'checks'})`, async t => {
  lab.older = older; const env = await open(t, NOTE()), seen = noMove(t); moveDown(env); other(id, id + ' THEIRS'); await flush(env, 250); press(env, 'mine'); await wait(400);
  assert.equal(seen.moves, 1); assert.deepEqual(lib(), id === 'p1' ? ['Trip', 'two', 'p1 THEIRS', 'three'] : ['Trip', 'p2 THEIRS', 'one', 'three']); assert.equal(box(env), '');
});
test('a paragraph is moved before their words are shown here: they stay', async t => {
  const env = await open(t, NOTE()); noMove(t); type(env, 'three', ' MINE'); other('p1', 'p1 THEIRS'); await flush(env, 250); let go; lab.gate = new Promise(r => { go = r; }); press(env, 'mine'); await wait(60); moveDown(env); canvas(env).flushPendingChanges(); lab.gate = null; go(); await wait(700);
  if (box(env)) { press(env, 'mine'); await wait(400); } assert.deepEqual(lib(), ['Trip', 'two', 'p1 THEIRS', 'three MINE']);
});

// A save that landed without an answer: the words are there, and they are not someone else's.
const lose = t => { const real = globalThis.fetch; let n = 0; t.after(() => { globalThis.fetch = real; }); globalThis.fetch = async (u, r) => { const a = await real(u, r); if (r?.method === 'POST' && a.ok && !n++) throw new TypeError('fetch failed'); return a; }; };
const split = env => { const ed = env.editor(); ed.commands.setTextSelection(ed.state.doc.content.size - 1); ed.commands.splitBlock(); ed.commands.insertContent('NEW'); };
for (const older of [false, true]) for (const [what, write, want] of [['words in a paragraph', env => type(env, 'one', ' MINE'), ['Trip', 'one MINE', 'two', 'three']], ['a new paragraph', split, ['Trip', 'one', 'two', 'three', 'NEW']]]) test(`${what} landed and the answer was lost, then Retry: no box, and there once (${older ? 'does not check' : 'checks'})`, async t => {
  lab.older = older; const env = await open(t, NOTE()); lose(t); write(env); await flush(env); assert.deepEqual(lib(), want); press(env, 'retry'); await wait(400); assert.equal(box(env), ''); assert.deepEqual(lib(), want);
  assert.match(env.host.querySelector('#save-state').textContent, /Saved/); type(env, 'two', ' ON'); await flush(env, 250); assert.equal(lib()[2], 'two ON'); assert.equal(box(env), ''); assert.ok(env.controller.canClose());
});
for (const [where, id, asked] of [['another paragraph: no box, and their words are shown', 'p3', false], ['the same paragraph: asked', 'p1', true]]) test(`the answer was lost, and someone wrote in ${where}`, async t => {
  const env = await open(t, NOTE()); lose(t); type(env, 'one', ' MINE'); await flush(env); other(id, 'THEIRS'); press(env, 'retry'); await wait(400); assert.equal(Boolean(box(env)), asked); if (asked) assert.match(box(env), /THEIRS/); else assert.match(JSON.stringify(env.editor().getJSON()), /THEIRS/);
  type(env, 'two', ' ON'); await flush(env, 250); assert.match(lib().join(), /THEIRS/);
});
// The answer was lost, and the person writes on without a look at the box.
for (const older of [false, true]) for (const pressed of [false, true]) test(`a save landed and its answer was lost, and more is written${pressed ? ', then Retry' : ''}: no box, and each word there once (${older ? 'does not check' : 'checks'})`, async t => {
  lab.older = older; const env = await open(t, NOTE()); lose(t); type(env, 'one', ' MINE'); split(env); await flush(env);
  assert.deepEqual(lib(), ['Trip', 'one MINE', 'two', 'three', 'NEW']); type(env, 'one MINE', ' MORE'); type(env, 'NEW', 'ER'); await flush(env);
  assert.doesNotMatch(box(env), /Someone else/); if (pressed) press(env, 'retry'); await wait(pressed ? 500 : 2600);
  assert.equal(box(env), ''); assert.deepEqual(lib(), ['Trip', 'one MINE MORE', 'two', 'three', 'NEWER']); assert.match(state(env), /Saved/); assert.ok(env.controller.canClose());
});
for (const sent of ['Retry', 'writes turned on again']) test(`a save landed and its answer was lost, and the words are taken out again, then ${sent}: "Saved" is true`, async t => {
  const { state: app } = await import('../renderer/src/state.js');
  const env = await open(t, NOTE()); lose(t); type(env, 'one', ' MINE'); await flush(env); assert.equal(lib()[1], 'one MINE');
  const on = app.settings; t.after(() => { app.settings = on; });
  if (sent !== 'Retry') { app.settings = { ...on, barkpark: { ...on.barkpark, writes: false } }; type(env, 'two', ' ON'); await flush(env); untype(env, ' ON'); untype(env, ' MINE'); await wait(20); } else { untype(env, ' MINE'); await flush(env); }
  if (sent !== 'Retry') { app.settings = on; env.controller.connectionChanged(); await wait(2600); } else press(env, 'retry');
  await wait(500); assert.match(state(env), /Saved/); assert.deepEqual(lib(), ['Trip', 'one', 'two', 'three']); assert.equal(box(env), '');
});
test('the answer was lost, someone writes in the same paragraph, and the words are taken out again: "Saved" stands with what the note has', async t => {
  const env = await open(t, NOTE()); lose(t); type(env, 'one', ' MINE'); await flush(env); other('p1', 'one MINE THEIRS'); untype(env, ' MINE'); await flush(env);
  press(env, 'retry'); await wait(500); assert.equal(lib()[1], 'one MINE THEIRS');
  if (/Saved/.test(state(env))) assert.match(JSON.stringify(env.editor().getJSON()), /THEIRS/); else assert.match(box(env), /THEIRS/);
});
test('the answer was lost, someone writes in another paragraph, and more is written: no box, and nothing is lost', async t => {
  const env = await open(t, NOTE()); lose(t); type(env, 'one', ' MINE'); split(env); await flush(env); other('p2', 'two THEIRS'); type(env, 'one MINE', ' MORE'); await flush(env); await wait(2600);
  assert.equal(box(env), ''); assert.deepEqual(lib(), ['Trip', 'one MINE MORE', 'two THEIRS', 'three', 'NEW']); assert.match(JSON.stringify(env.editor().getJSON()), /THEIRS/);
});
test('the save never landed, and more is written: sent once, all of it', async t => {
  const env = await open(t, NOTE()), real = globalThis.fetch; t.after(() => { globalThis.fetch = real; }); let n = 0; globalThis.fetch = async (u, r) => { if (r?.method === 'POST' && !n++) throw new TypeError('fetch failed'); return real(u, r); };
  split(env); await flush(env); type(env, 'NEW', 'ER'); await flush(env); await wait(2600); assert.deepEqual(lib(), ['Trip', 'one', 'two', 'three', 'NEWER']); assert.equal(box(env), ''); assert.match(state(env), /Saved/);
});
