// Someone else deletes the paragraph a person writes in, and "Load the server version": no words go without being said, and
// kept. The real tab, editor and request (lib/paper-tab.mjs), on a library that checks what a save was made on and one that does not.
import test from 'node:test';
import assert from 'node:assert/strict';
import { disk, lab, open, wait } from './lib/paper-tab.mjs';
import { fitOps } from '../renderer/src/paper-conflict.js';
const para = (id, value) => ({ id, type: 'paragraph', content: [{ type: 'text', value }] });
const NOTE = () => [{ id: 'h', type: 'heading', level: 1, text: 'Trip' }, para('p1', 'one'), para('p2', 'two'), para('p3', 'three')];
const canvas = env => env.host.querySelector('bp-paper-canvas'), box = env => env.host.querySelector('#conflict').textContent, status = env => env.host.querySelector('#save-state').textContent;
const at = (env, find) => { let pos = null; env.editor().state.doc.descendants((n, p) => { if (pos === null && n.isText && n.text.includes(find)) pos = p + n.text.indexOf(find) + find.length; }); assert.ok(pos !== null, find); return pos; };
const type = (env, find, add) => env.editor().view.dispatch(env.editor().state.tr.insertText(add, at(env, find)));
const save = async (env, ms = 250) => { await env.save(); await wait(ms); };
const press = async (env, act) => { const button = env.host.querySelector(`#conflict [data-act="${act}"]`); assert.ok(button, act + ': ' + box(env)); button.click(); await wait(350); };
const lib = () => lab.library.blocks.map(b => b.text ?? b.content.map(x => x.value).join(''));
const other = blocks => { lab.library.blocks = blocks(lab.library.blocks); lab.library.rev++; };
const del = (...ids) => other(list => list.filter(b => !ids.includes(b.id))), set = (id, value) => other(list => list.map(b => (b.id === id ? para(id, value) : b)));
const kept = () => Object.values(disk.drafts).map(draft => JSON.stringify(draft)), shown = env => env.editor().getText();
const DELETED = /Someone else deleted the paragraph you wrote in/;

for (const older of [false, true]) { const kind = older ? 'does not check' : 'checks';
  test(`the paragraph is deleted under me: said, the rest is saved meanwhile, and Re-apply puts it back in its place, once (${kind})`, async t => {
    lab.older = older; const env = await open(t, NOTE()); type(env, 'one', ' MINE'); del('p1'); await save(env);
    assert.match(box(env), DELETED); assert.match(status(env), /Conflict/); assert.match(shown(env), /one MINE/); assert.deepEqual(lib(), ['Trip', 'two', 'three']);
    type(env, 'two', ' LATER'); await save(env); assert.deepEqual(lib(), ['Trip', 'two LATER', 'three']); assert.match(box(env), DELETED); assert.match(status(env), /Conflict/); assert.match(shown(env), /one MINE/);
    type(env, 'MINE', ' MORE'); await save(env); set('p3', 'three KIM'); type(env, 'LATER', ' STILL'); await save(env); assert.match(box(env), /Someone else changed this paper/); assert.match(box(env), DELETED); await press(env, 'mine'); assert.deepEqual(lib(), ['Trip', 'two LATER STILL', 'three KIM']); assert.match(shown(env), /one MINE MORE[^]*three KIM/);
    assert.equal(env.controller.isDirty(), true); await press(env, 'mine');
    assert.deepEqual(lib(), ['Trip', 'one MINE MORE', 'two LATER STILL', 'three KIM']); assert.equal(box(env), ''); assert.match(status(env), /Saved/); assert.equal(kept().length, 0);
    type(env, 'MORE', ' END'); await save(env); assert.equal(lib()[1], 'one MINE MORE END'); assert.equal(box(env), ''); assert.equal(env.controller.canClose(), true);
  });
  test(`the paragraph is split after it was deleted: the new one is saved, the deleted one waits (${kind})`, async t => {
    lab.older = older; const env = await open(t, NOTE()); type(env, 'one', ' MINE'); del('p1'); await save(env);
    const ed = env.editor(); ed.commands.setTextSelection(at(env, 'MINE')); ed.commands.splitBlock(); ed.commands.insertContent('NEW'); await save(env);
    assert.deepEqual(lib(), ['Trip', 'NEW', 'two', 'three']); assert.match(box(env), DELETED); await press(env, 'mine'); assert.deepEqual(lib(), ['Trip', 'one MINE', 'NEW', 'two', 'three']); assert.match(status(env), /Saved/);
  });
  test(`two paragraphs in a row and the one before them are deleted, and another is changed: each is asked about (${kind})`, async t => {
    lab.older = older; const env = await open(t, NOTE()); type(env, 'one', ' A'); type(env, 'two', ' B'); type(env, 'three', ' C'); del('p1', 'p2'); set('p3', 'three KIM'); await save(env);
    assert.match(box(env), /Someone else deleted 2 paragraphs you wrote in/); assert.match(box(env), /three KIM/); assert.deepEqual(lib(), ['Trip', 'three KIM']);
    await press(env, 'mine'); assert.deepEqual(lib(), ['Trip', 'three C']); assert.doesNotMatch(box(env), /three KIM/); await press(env, 'mine'); assert.deepEqual(lib(), ['Trip', 'one A', 'two B', 'three C']); assert.equal(box(env), '');
  });
  test(`the first block, and the only one, is deleted: it comes back first (${kind})`, async t => {
    lab.older = older; const env = await open(t, [para('p1', 'one'), para('p2', 'two')]); type(env, 'one', ' MINE'); del('p1'); await save(env); await press(env, 'mine'); assert.deepEqual(lib(), ['one MINE', 'two']);
    del('p1', 'p2'); type(env, 'MINE', ' MORE'); await save(env); assert.match(box(env), DELETED); await press(env, 'mine'); assert.deepEqual(lib(), ['one MINE MORE']); assert.equal(box(env), '');
  });
  test(`the deleted paragraph is there again when I re-apply: what they wrote in it is shown first (${kind})`, async t => {
    lab.older = older; const env = await open(t, NOTE()); type(env, 'one', ' MINE'); del('p1'); await save(env); other(list => [list[0], para('p1', 'one KIM'), ...list.slice(1)]);
    type(env, 'two', ' LATER'); await save(env); await press(env, 'mine'); assert.deepEqual(lib(), ['Trip', 'one KIM', 'two LATER', 'three']); assert.match(shown(env), /one MINE/); await press(env, 'mine'); assert.match(box(env), /one KIM/); assert.equal(lib()[1], 'one KIM'); await press(env, 'mine'); assert.deepEqual(lib(), ['Trip', 'one MINE', 'two LATER', 'three']); assert.equal(box(env), '');
  });
  test(`the library is away when I re-apply: nothing is lost or comes twice (${kind})`, async t => {
    lab.older = older; const env = await open(t, NOTE()); type(env, 'one', ' MINE'); del('p1'); await save(env); lab.library.readFails = true; await press(env, 'mine'); assert.doesNotMatch(status(env), /Saved/); assert.match(shown(env), /one MINE/); assert.match(JSON.stringify([disk.held, disk.drafts]), /one MINE/);
    lab.library.readFails = false; await wait(2600); assert.deepEqual(lib(), ['Trip', 'one MINE', 'two', 'three']); assert.equal(box(env), ''); assert.match(status(env), /Saved/);
  });
  for (const how of ['the tab closes', 'the window goes']) test(`${how} while the box stands: one draft, told about when the note is opened (${kind})`, async t => {
    lab.older = older; const env = await open(t, NOTE()); type(env, 'one', ' MINE'); del('p1'); await save(env); type(env, 'two', ' LATER'); await save(env);
    if (how === 'the tab closes') { env.controller.destroy(); await wait(80); } const next = await open(t); assert.match(next.told() ?? '', /Words were not saved/); assert.equal(kept().length, 1); assert.match(kept()[0], /one MINE/); assert.equal(lib()[1], 'two LATER');
  });
  test(`I take the deleted paragraph out as well: nothing waits any more (${kind})`, async t => {
    lab.older = older; const env = await open(t, NOTE()); type(env, 'one', ' MINE'); del('p1'); await save(env); const ed = env.editor(), end = at(env, 'MINE'); ed.view.dispatch(ed.state.tr.delete(end - 'one MINE'.length - 1, end + 1)); await save(env);
    assert.equal(box(env), ''); assert.match(status(env), /Saved/); assert.deepEqual(lib(), ['Trip', 'two', 'three']);
  });
  test(`"Load the server version" keeps all that is not saved as one draft, says so by the button, and when the note is opened (${kind})`, async t => {
    lab.older = older; const env = await open(t, NOTE()); type(env, 'one', ' MINE'); set('p1', 'one KIM'); await save(env); type(env, 'two', ' LATER'); await wait(400);
    assert.match(box(env), /Load the server version Your words will be kept as a draft\./); await press(env, 'theirs'); assert.match(shown(env), /one KIM/); assert.doesNotMatch(shown(env), /MINE|LATER/); assert.equal(box(env), '');
    assert.equal(kept().length, 1); assert.match(kept()[0], /one MINE/); assert.match(kept()[0], /two LATER/);
    // A save after it does not take the marker away.
    type(env, 'three', ' ON'); await save(env); assert.equal(lib()[3], 'three ON'); env.controller.destroy(); await wait(50); const next = await open(t); assert.match(next.told() ?? '', /kept as a retained draft/);
  });
  test(`"Load the server version" in the box about deleted text: the same (${kind})`, async t => {
    lab.older = older; const env = await open(t, NOTE()); type(env, 'one', ' MINE'); del('p1'); await save(env); set('p2', 'two KIM'); assert.match(box(env), /Your words will be kept as a draft/); await press(env, 'theirs');
    assert.match(shown(env), /two KIM/); assert.doesNotMatch(shown(env), /MINE/); assert.equal(box(env), ''); assert.equal(kept().length, 1); assert.match(kept()[0], /one MINE/); assert.equal(env.controller.canClose(), true); assert.match((await open(t)).told() ?? '', /Words were not saved/);
  });
}
for (const older of [false, true]) { const kind = older ? 'does not check' : 'checks';
  const source = (env, find, add) => { const c = canvas(env); if (c._mode !== 'source') c.toggleSourceMode(); const area = c._sourceEl; assert.ok(area.value.includes(find), area.value); area.value = area.value.replace(find, find + add); area.dispatchEvent(new window.Event('input', { bubbles: true })); };
  const left = async env => { const c = canvas(env); if (c._mode === 'source') c.toggleSourceMode(); await save(env, 400); };
  for (const written of [true, false]) for (const gone of [false, true]) test(`Markdown source is open${written ? ' and written in' : ''}, and "Load the server version" is pressed${gone ? ' in the box about deleted text' : ''}: their words stay, mine are the draft (${kind})`, async t => {
    lab.older = older; const env = await open(t, NOTE()); type(env, 'one', ' MINE'); if (gone) del('p1'); else { set('p1', 'one KIM'); set('p3', 'three KIM'); } await save(env); if (gone) set('p3', 'three KIM');
    if (written) source(env, 'two', ' SOURCE'); else canvas(env).toggleSourceMode();
    await press(env, 'theirs'); assert.equal(box(env), ''); const mode = canvas(env)._mode; await left(env);
    assert.deepEqual(lib(), gone ? ['Trip', 'two', 'three KIM'] : ['Trip', 'one KIM', 'two', 'three KIM']); assert.doesNotMatch(shown(env), /MINE|SOURCE/); assert.equal(mode, 'rich');
    assert.equal(kept().length, 1); assert.match(kept()[0], /one MINE/); if (written) assert.match(kept()[0], /two SOURCE/);
    type(env, 'two', ' ON'); await save(env, 400); assert.deepEqual(lib(), gone ? ['Trip', 'two ON', 'three KIM'] : ['Trip', 'one KIM', 'two ON', 'three KIM']);
  });
  test(`Markdown source is open and written in, and the unsaved edits are discarded: their words stay (${kind})`, async t => {
    lab.older = older; const env = await open(t, NOTE()), real = globalThis.fetch; t.after(() => { globalThis.fetch = real; }); globalThis.fetch = async (url, init) => (init?.method === 'POST' ? new Response(JSON.stringify({ error: { code: 'invalid', message: 'No.' } }), { status: 422 }) : real(url, init));
    type(env, 'one', ' MINE'); await save(env); globalThis.fetch = real; set('p3', 'three KIM'); source(env, 'two', ' SOURCE'); await press(env, 'discard');
    const sure = [...document.querySelectorAll('#bw-dialog button')].find(button => button.textContent === 'Discard edits'); assert.ok(sure); sure.click(); await wait(350);
    const mode = canvas(env)._mode; await left(env); assert.deepEqual(lib(), ['Trip', 'one', 'two', 'three KIM']); assert.equal(mode, 'rich'); assert.match(shown(env), /three KIM/); assert.doesNotMatch(shown(env), /MINE|SOURCE/); assert.equal(box(env), '');
  });
}
// A Barkpark without `move-block`: the tab takes the block out and puts it in again, under an id of its own.
const noMoves = t => { const real = globalThis.fetch; t.after(() => { globalThis.fetch = real; }); globalThis.fetch = async (url, init) => (init?.method === 'POST' && JSON.parse(init.body).ops?.some(op => op.op === 'move-block') ? new Response(JSON.stringify({ error: { code: 'invalid', message: 'move-block is not a known DocPatchOp' } }), { status: 422 }) : real(url, init)); };
const move = (env, find, before) => { const ed = env.editor(), at = words => { let found; ed.state.doc.forEach((n, p) => { if (n.textContent.startsWith(words)) found = [n, p]; }); assert.ok(found, words); return found; }, [node, from] = at(find), tr = ed.state.tr.delete(from, from + node.nodeSize); ed.view.dispatch(tr.insert(tr.mapping.map(before ? at(before)[1] : ed.state.doc.content.size), node)); };
// Written while the save is on its way.
const during = async (env, write) => { let go; lab.gate = new Promise(resolve => { go = resolve; }); canvas(env).flushPendingChanges(); await wait(60); write(); lab.gate = null; go(); await wait(700); await save(env, 400); };
for (const older of [false, true]) { const kind = older ? 'does not check' : 'checks';
  test(`I move a paragraph and write on in it at once, on a Barkpark without move-block: nobody deleted it, and it is there once (${kind})`, async t => {
    lab.older = older; noMoves(t); const env = await open(t, NOTE()); move(env, 'one'); await during(env, () => type(env, 'one', ' MORE'));
    assert.equal(box(env), ''); assert.deepEqual(lib(), ['Trip', 'two', 'three', 'one MORE']); assert.match(status(env), /Saved/);
    type(env, 'MORE', ' END'); await save(env, 400); assert.equal(box(env), ''); assert.deepEqual(lib(), ['Trip', 'two', 'three', 'one MORE END']);
  });
  test(`the answer to the move is lost, and I write on: nobody else is said to have written, and it is there once (${kind})`, async t => {
    lab.older = older; noMoves(t); const env = await open(t, NOTE()), real = globalThis.fetch; let lost = false; globalThis.fetch = async (url, init) => { const answer = await real(url, init); if (init?.method === 'POST' && answer.ok && !lost) { lost = true; throw new TypeError('fetch failed'); } return answer; };
    move(env, 'one'); await during(env, () => type(env, 'one', ' MORE')); await wait(3000); assert.ok(lost); assert.equal(box(env), ''); assert.deepEqual(lib(), ['Trip', 'two', 'three', 'one MORE']); assert.match(status(env), /Saved/);
  });
  test(`I move it, and again while that is saved, and write in it and split it (${kind})`, async t => {
    lab.older = older; noMoves(t); const env = await open(t, NOTE()); move(env, 'one'); await during(env, () => { move(env, 'one', 'three'); type(env, 'one', ' MORE'); const ed = env.editor(); ed.commands.setTextSelection(at(env, 'MORE')); ed.commands.splitBlock(); ed.commands.insertContent('NEW'); });
    assert.equal(box(env), ''); assert.deepEqual(lib(), ['Trip', 'two', 'one MORE', 'NEW', 'three']); move(env, 'one'); await during(env, () => type(env, 'one', ' A')); assert.equal(box(env), ''); assert.deepEqual(lib(), ['Trip', 'two', 'NEW', 'three', 'one A MORE']);
  });
  test(`I move it, write on in it, and someone does delete it: said, and Re-apply puts it back once (${kind})`, async t => {
    lab.older = older; noMoves(t); const env = await open(t, NOTE()); move(env, 'one');
    const real = globalThis.fetch; let done = false; globalThis.fetch = async (url, init) => { const answer = await real(url, init); if (init?.method === 'POST' && answer.ok && !done) { done = true; other(list => list.filter(b => b.content?.[0].value !== 'one')); } return answer; };
    await during(env, () => type(env, 'one', ' MORE')); assert.ok(done); assert.match(box(env), DELETED); assert.deepEqual(lib(), ['Trip', 'two', 'three']); assert.match(shown(env), /one MORE/);
    await press(env, 'mine'); await wait(300); assert.deepEqual(lib(), ['Trip', 'two', 'three', 'one MORE']); assert.equal(box(env), ''); assert.match(status(env), /Saved/);
  });
  test(`I move it and write on, and someone else writes in it: asked about, and never twice (${kind})`, async t => {
    lab.older = older; noMoves(t); const env = await open(t, NOTE()); move(env, 'one'); const real = globalThis.fetch; let done = false; globalThis.fetch = async (url, init) => { const answer = await real(url, init); if (init?.method === 'POST' && answer.ok && !done) { done = true; other(list => list.map(b => (b.content?.[0].value === 'one' ? para(b.id, 'one KIM') : b))); } return answer; };
    await during(env, () => type(env, 'one', ' MORE')); assert.match(box(env), /one KIM/); assert.doesNotMatch(box(env), DELETED); assert.equal(lib().at(-1), 'one KIM'); await press(env, 'mine'); assert.deepEqual(lib(), ['Trip', 'two', 'three', 'one MORE']); assert.equal(box(env), '');
  });
}
// What the editor sends then is a move of the paragraph beside it, and with the deleted one gone that moves nothing: no save is left to send.
for (const older of [false, true]) for (const moves of [true, false]) test(`I move a paragraph past the next one and write in it, and someone deleted it: said at once, nothing empty is sent, and Re-apply puts it where I moved it (${older ? 'does not check' : 'checks'}, ${moves ? 'with' : 'without'} move-block)`, async t => {
  lab.older = older; if (!moves) noMoves(t); const env = await open(t, NOTE()), real = globalThis.fetch, sent = []; t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = async (url, init) => { if (init?.method === 'POST') sent.push(JSON.parse(init.body).ops?.length ?? 0); return real(url, init); };
  move(env, 'one', 'three'); type(env, 'one', ' MINE'); del('p1'); await save(env, 400);
  assert.match(box(env), DELETED); assert.doesNotMatch(box(env), /Could not save|did not confirm/); assert.match(status(env), /Conflict/); assert.deepEqual(lib(), ['Trip', 'two', 'three']); assert.match(shown(env), /two[^]*one MINE[^]*three/);
  await press(env, 'mine'); await wait(300); assert.deepEqual(lib(), ['Trip', 'two', 'one MINE', 'three']); assert.equal(box(env), ''); assert.match(status(env), /Saved/); assert.ok(sent.length && !sent.includes(0), String(sent));
  type(env, 'MINE', ' END'); await save(env, 400); assert.deepEqual(lib(), ['Trip', 'two', 'one MINE END', 'three']); assert.equal(box(env), ''); assert.equal(env.controller.canClose(), true);
});
for (const older of [false, true]) for (const ms of [5, 30, 80]) test(`someone wrote in the paragraph I move, on a Barkpark without move-block, and I write on in it ${ms} ms after Re-apply: their words are shown before they are replaced (${older ? 'does not check' : 'checks'})`, async t => {
  lab.older = older; noMoves(t); const env = await open(t, NOTE()), real = globalThis.fetch; globalThis.fetch = async (url, init) => { await wait(25); return real(url, init); };
  move(env, 'one'); set('p1', 'one KIM'); await save(env, 400); assert.match(box(env), /Someone else changed this paper/); assert.doesNotMatch(box(env), /KIM/);
  env.host.querySelector('#conflict [data-act="mine"]').click(); await wait(ms); assert.doesNotMatch(shown(env), /KIM/); type(env, 'one', ' MORE'); await save(env, 700);
  assert.deepEqual(lib(), ['Trip', 'two', 'three', 'one KIM']); assert.match(box(env), /one KIM/); assert.doesNotMatch(box(env), DELETED); assert.match(shown(env), /one MORE/);
  await press(env, 'mine'); await wait(300); assert.deepEqual(lib(), ['Trip', 'two', 'three', 'one MORE']); assert.equal(box(env), ''); assert.match(status(env), /Saved/);
});
for (const older of [false, true]) test(`I write in the paragraph and move it, and someone wrote in it: asked about once, not about my own words after that (${older ? 'does not check' : 'checks'})`, async t => {
  lab.older = older; noMoves(t); const env = await open(t, NOTE()); type(env, 'one', ' MINE'); move(env, 'one'); set('p1', 'one KIM'); await save(env, 400); assert.match(box(env), /one KIM/);
  let go; lab.gate = new Promise(resolve => { go = resolve; }); env.host.querySelector('#conflict [data-act="mine"]').click(); await wait(60); type(env, 'MINE', ' MORE'); lab.gate = null; go(); await wait(700); await save(env, 400);
  assert.equal(box(env), ''); assert.deepEqual(lib(), ['Trip', 'two', 'three', 'one MINE MORE']); assert.match(status(env), /Saved/);
});
test('the draft cannot be made: the server version is not loaded, and the words stay', async t => {
  const env = await open(t, NOTE()), { retain } = window.barkdown.paperDrafts; t.after(() => { window.barkdown.paperDrafts.retain = retain; }); type(env, 'one', ' MINE'); set('p1', 'one KIM'); await save(env);
  window.barkdown.paperDrafts.retain = async () => { throw new Error('the disk is full'); }; await press(env, 'theirs'); assert.match(shown(env), /one MINE/); assert.match(box(env), /one KIM/); assert.match(document.body.textContent, /was not loaded.*disk is full/); assert.equal(env.host.querySelector('[data-act="theirs"]').disabled, false);
});
test('a save that is refused again and again leaves one draft of the same words', async t => {
  const env = await open(t, NOTE()), real = globalThis.fetch; t.after(() => { globalThis.fetch = real; }); globalThis.fetch = async (url, init) => (init?.method === 'POST' ? new Response(JSON.stringify({ error: { code: 'invalid', message: 'No.' } }), { status: 422 }) : real(url, init));
  type(env, 'one', ' MINE'); await save(env); for (let i = 0; i < 3; i++) await press(env, 'retry'); assert.match(box(env), /No\./); assert.equal(kept().length, 1);
});
test('a part of a list of blocks that someone deleted belongs to the block around it', () => {
  const blocks = [para('a', 'a'), { id: 'box', type: 'expandable', children: [para('in', 'x'), para('in2', 'y')] }, para('b', 'b')], patch = id => ({ op: 'patch-block', id, patch: {} });
  const all = fitOps([patch('in'), { op: 'insert-after', afterId: 'in', block: para('n', 'n') }, patch('b')], { note: { blocks: [blocks[0], blocks[2]] }, blocks });
  assert.deepEqual([[...all.lost], all.ops], [['box'], [patch('b')]]);
  const one = fitOps([patch('in'), patch('in2')], { note: { blocks: [blocks[0], { ...blocks[1], children: [para('in2', 'y')] }, blocks[2]] }, blocks }); assert.deepEqual([[...one.lost], one.ops], [['box'], [patch('in2')]]);
  assert.deepEqual(fitOps([patch('a')], { note: { blocks: null }, blocks }).ops, [patch('a')]); // stored as HTML: nothing can be told
});
