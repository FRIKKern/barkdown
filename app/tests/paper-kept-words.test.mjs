// What the next opening of a note says about words that were not known to be saved when they were left: a failed save, a
// closed tab, a quit, an app that died. The words are compared with the note as it is then (tabs/paper.js `compareKept`).
import test from 'node:test';
import assert from 'node:assert/strict';
import { disk, lab, open, restart, wait } from './lib/paper-tab.mjs';
import { arrived } from '../renderer/src/paper-conflict.js';
const para = (id, value) => ({ id, type: 'paragraph', content: [{ type: 'text', value }] });
const NOTE = () => [{ id: 'h', type: 'heading', level: 1, text: 'Trip' }, para('p1', 'one'), para('p2', 'two'), para('p3', 'three')];
const canvas = env => env.host.querySelector('bp-paper-canvas');
function type(env, find, add) { const ed = env.editor(); let at = null; ed.state.doc.descendants((n, pos) => { if (n.isText && n.text.includes(find)) at = pos + n.text.indexOf(find) + find.length; }); assert.ok(at, find); ed.view.dispatch(ed.state.tr.insertText(add, at)); }
const flush = async (env, ms = 150) => { await wait(20); canvas(env).flushPendingChanges(); await wait(ms); };
const lib = () => lab.library.blocks.map(b => b.text ?? b.content.map(x => x.value).join(''));
const other = (id, value) => { lab.library.blocks = lab.library.blocks.map(b => (b.id === id ? para(id, value) : b)); lab.library.rev++; };
const box = env => env.host.querySelector('#conflict').textContent;
const press = (env, act) => { const b = env.host.querySelector(`#conflict [data-act="${act}"]`); assert.ok(b, act + ': ' + box(env)); b.click(); };
const conflict = async env => { type(env, 'one', ' MINE'); other('p1', 'one THEIRS'); await flush(env); assert.match(box(env), /one THEIRS/); };
// The note is opened again, over the same library and what lies on disk. The network is back.
const direct = globalThis.fetch, read = window.barkdown.barkpark.get;
const markers = () => [...Object.values(disk.file?.notes ?? {}), ...Object.entries(disk.file?.drafts ?? {})];
const store = t => ({ get mark() { return JSON.stringify(markers()); }, shown: async () => { const [f, g] = [globalThis.fetch, window.barkdown.barkpark.get]; Object.assign(globalThis, { fetch: direct }); window.barkdown.barkpark.get = read; const env = await open(t); const told = env.told(); globalThis.fetch = f; window.barkdown.barkpark.get = g; env.controller.destroy(); return told; } });
const net = (t, answer) => { const real = globalThis.fetch; t.after(() => { globalThis.fetch = real; }); globalThis.fetch = (u, r) => answer(r?.method === 'POST', () => real(u, r)); };
const status = (code, body = {}) => new Response(JSON.stringify(body), { status: code, headers: { 'content-type': 'application/json' } });
const quit = async env => { const r = await env.controller.settle({ timeoutMs: 100 }); assert.equal(r.kept, true, JSON.stringify(r)); };
const close = async env => { env.controller.destroy(); await wait(150); };

const fails = { '503': () => status(503), '429': () => status(429), '422': () => status(422, { error: { message: 'no' } }), 'no answer': () => { throw new TypeError('fetch failed'); } };
for (const [name, fail] of Object.entries(fails)) for (const [how, leave] of [['the app quits', quit], ['the tab closes', close]])
  test(`Re-apply, and its save fails (${name}), then ${how}: told at the next opening`, async t => {
    const s = store(t), env = await open(t, NOTE()); await conflict(env); net(t, async (post, go) => (post ? fail() : go()));
    press(env, 'mine'); await wait(150); assert.equal(lib()[1], 'one THEIRS'); assert.match(box(env), /Could not save|did not answer/);
    await leave(env); assert.match(await s.shown() ?? '', /Words were not saved/, s.mark); assert.match(JSON.stringify(Object.values(disk.drafts).at(-1)), /MINE/);
  });
test('writes are turned off as Re-apply is pressed: told at the next opening', async t => {
  const s = store(t), env = await open(t, NOTE()); await conflict(env);
  const b = window.barkdown.barkpark, real = b.applyOps; t.after(() => { b.applyOps = real; }); b.applyOps = async () => { throw new Error('[writes_disabled] Barkpark writes are off.'); };
  press(env, 'mine'); await wait(150); await quit(env); assert.equal(lib()[1], 'one THEIRS'); assert.ok(await s.shown(), s.mark);
});
test('the answer to Re-apply is lost, but the words arrived: nothing is said', async t => {
  const s = store(t), env = await open(t, NOTE()); await conflict(env); net(t, async (post, go) => { const r = await go(); if (post) throw new TypeError('fetch failed'); return r; });
  press(env, 'mine'); await wait(150); assert.equal(lib()[1], 'one MINE'); await quit(env); assert.equal(await s.shown(), null, s.mark);
});
test('Re-apply fails, Retry, Re-apply, and the tab closes during the save that lands: nothing is said', async t => {
  const s = store(t), env = await open(t, NOTE()); await conflict(env);
  let down = true, slow = false; net(t, async (post, go) => { if (!post && down) return status(503); if (post && slow) await wait(80); return go(); });
  press(env, 'mine'); await wait(150); assert.match(box(env), /Could not save|did not answer/);
  down = false; press(env, 'retry'); await wait(250); assert.match(box(env), /THEIRS/);
  slow = true; press(env, 'mine'); await wait(40); env.controller.destroy(); await wait(300);
  assert.equal(lib()[1], 'one MINE'); assert.equal(await s.shown(), null, s.mark);
});
test('a quit that is called off, Re-apply, and the tab closes during the save that lands: nothing is said', async t => {
  const s = store(t), env = await open(t, NOTE()); await conflict(env); await quit(env);
  let slow = true; net(t, async (post, go) => { if (post && slow) await wait(80); return go(); });
  press(env, 'mine'); await wait(40); env.controller.destroy(); await wait(300);
  assert.equal(lib()[1], 'one MINE'); assert.equal(await s.shown(), null, s.mark);
});
test('refused for the number alone, more is written, and the tab closes before all of it lands: nothing is said', async t => {
  lab.older = true; const s = store(t), env = await open(t, NOTE());
  net(t, async (post, go) => { if (post && !net.done) { net.done = true; lab.library.rev++; } return go(); }); net.done = false;
  type(env, 'one', ' MINE'); await flush(env, 200); assert.match(box(env), /Someone else changed/);
  const g = window.barkdown.barkpark, real = g.get; t.after(() => { g.get = real; }); g.get = async () => { throw new Error('503 down'); };
  press(env, 'mine'); await wait(100);
  g.get = async (...a) => { await wait(80); return real(...a); };
  type(env, 'two', ' MORE'); await flush(env, 20); env.controller.destroy(); await wait(500);
  assert.deepEqual(lib(), ['Trip', 'one MINE', 'two MORE', 'three']); assert.equal(await s.shown(), null, s.mark);
});
for (const older of [false, true]) for (const [how, leave] of [['the tab closes', close], ['the app quits', quit]])
  test(`refused, their note is slow to read, ${how}${older ? ' (older server)' : ''}: told, also when the note goes on`, async t => {
    lab.older = older; const s = store(t), env = await open(t, NOTE()); const g = window.barkdown.barkpark, real = g.get; let n = 0; t.after(() => { g.get = real; });
    net(t, async (post, go) => { if (post) other('p1', 'one THEIRS'); return go(); });
    g.get = async (...a) => { if (n++ >= (older ? 1 : 0)) await wait(700); return real(...a); };
    type(env, 'one', ' MINE'); await flush(env, 60); await leave(env); other('p2', 'two LATER'); assert.ok(await s.shown(), s.mark); await wait(800); assert.equal(lib()[1], 'one THEIRS');
  });
test('refused after the quit stopped waiting: told at the next opening', async t => {
  const s = store(t), env = await open(t, NOTE()); other('p1', 'one THEIRS'); net(t, async (post, go) => { if (post) await wait(400); return go(); });
  type(env, 'one', ' MINE'); await flush(env, 20); await quit(env); await wait(500); assert.ok(await s.shown(), s.mark);
});

// Someone else writes after words whose answer was lost.
for (const [where, id, told] of [['in another paragraph: nothing is said', 'p3', false], ['in the same paragraph: it cannot be told, so the notice says the note changed', 'p1', true]])
  test(`the words arrived and the answer was lost; someone else writes ${where}`, async t => {
    const s = store(t), env = await open(t, NOTE()); net(t, async (post, go) => { const r = await go(); if (post) throw new TypeError('fetch failed'); return r; });
    type(env, 'one', ' MINE'); await flush(env); await quit(env); env.controller.destroy(); assert.equal(lib()[1], 'one MINE'); other(id, 'THEIRS');
    const said = await s.shown(); if (told) assert.match(said, /changed since/); else assert.equal(said, null, s.mark);
  });
test('the words did not arrive, and someone else writes in another paragraph: told, and that the note changed', async t => {
  const s = store(t), env = await open(t, NOTE()); net(t, async (post, go) => (post ? status(503) : go()));
  type(env, 'one', ' MINE'); await flush(env); await quit(env); env.controller.destroy(); other('p3', 'THEIRS'); assert.match(await s.shown(), /changed since/);
});
test('a marker goes when its words are found in the note', async t => {
  const s = store(t), env = await open(t, NOTE()); net(t, async (post, go) => { const r = await go(); if (post) throw new TypeError('fetch failed'); return r; });
  type(env, 'one', ' MINE'); await flush(env); await quit(env); env.controller.destroy(); assert.notEqual(s.mark, '[]'); assert.equal(await s.shown(), null); assert.equal(s.mark, '[]');
});

// The app dies: nothing more runs in that tab, neither a close nor a quit.
test('the app dies after a save failed: told at the next opening', async t => {
  const s = store(t), env = await open(t, NOTE()); net(t, async (post, go) => (post ? status(503) : go())); type(env, 'one', ' MINE'); await flush(env); assert.ok(await s.shown(), s.mark);
});
test('the app dies after Re-apply failed: told at the next opening', async t => {
  const s = store(t), env = await open(t, NOTE()); await conflict(env); net(t, async (post, go) => (post ? status(503) : go())); press(env, 'mine'); await wait(150); assert.ok(await s.shown(), s.mark);
});

// Markers that lie on disk from before they held the text the words were written on.
const OLD = { 'refused by a conflict': { rev: 1, refusedRev: 2, base: 'f'.repeat(64) }, 'with a revision only': { rev: 1 }, 'on another revision': { rev: 7, base: 'f'.repeat(64) }, 'without a revision': { rev: null } };
for (const [name, fields] of Object.entries(OLD)) for (const there of [false, true]) test(`an older marker, ${name}${there ? ', and its words are in the note' : ''}: told, never dropped`, async t => {
  const s = store(t); await open(t, NOTE()); const key = '1'.repeat(64), words = NOTE(); words[1] = para('p1', 'one MINE'); if (there) lab.library.blocks = words; lab.library.rev = 5;
  disk.drafts[key] = { title: 'Trip', snapshot: { mode: 'rich', blocks: words } }; disk.file = { version: 1, profileId: 'p', notes: { 'unowned:trip': { key, ...fields, at: '2026-11-18T23:00:00.000Z' } } };
  assert.match(await s.shown() ?? '', /Words were not saved.*changed since/); assert.match(s.mark, /1111/);
});
test('a draft that cannot be read: told', async t => {
  const s = store(t), env = await open(t, NOTE()); net(t, async (post, go) => (post ? status(503) : go())); type(env, 'one', ' MINE'); await flush(env); await quit(env); env.controller.destroy(); disk.drafts = {}; assert.ok(await s.shown());
});

test('whether every change is in the note, block by block', () => {
  const base = NOTE(), change = (id, value) => list => list.map(b => (b.id === id ? para(id, value) : b)), mine = change('p1', 'one MINE')(base);
  const rows = [
    ['all there', mine, mine, true], ['not there', mine, base, false], ['others wrote elsewhere', mine, change('p3', 'KIM')(mine), true], ['others wrote in the same block', mine, change('p1', 'one MINE KIM')(mine), false],
    ['a word taken out, not there', change('p1', '')(base), change('p1', 'one KIM')(base), false], ['removed', base.slice(0, 3), base.slice(0, 3), true], ['removed, still there', base.slice(0, 3), change('p1', 'KIM')(base), false],
    ['new, with the id of the library', [...base, { ...para('x', 'NEW'), id: undefined }], [...change('p1', 'KIM')(base), para('srv', 'NEW')], true], ['new, not there', [...base, para('x', 'NEW')], change('p1', 'KIM')(base), false],
    ['the same new words twice, there once', [...base, para('x', 'NEW'), para('y', 'NEW')], [...change('p1', 'KIM')(base), para('x', 'NEW')], false],
    ['moved', [base[0], base[2], base[1], base[3]], [base[0], base[2], base[1], para('p3', 'KIM')], true], ['moved, not there', [base[0], base[2], base[1], base[3]], change('p3', 'KIM')(base), false],
    ['another heading level', base.map(b => (b.id === 'h' ? { ...b, level: 2 } : b)), change('p3', 'KIM')(base), false],
  ];
  for (const [name, m, now, want] of rows) assert.equal(arrived(m, base, now), want, name);
});

// A conflict box can stand for hours. The words behind it are held on disk, in one place a tab, and are no retained draft yet.
const tabs = () => Object.values(disk.held?.tabs ?? {}), drafts = () => Object.keys(disk.drafts).length;
const blocksIn = value => JSON.stringify(value.snapshot.blocks);
test('the app dies while the conflict box stands: told at the next opening, with one draft', async t => {
  const env = await open(t, NOTE()); await conflict(env); assert.deepEqual([tabs().length, drafts()], [1, 0]);
  restart(); const next = await open(t); assert.match(next.told(), /Words were not saved.*changed since/); assert.deepEqual([tabs().length, drafts()], [0, 1]); assert.match(blocksIn(Object.values(disk.drafts)[0]), /one MINE/);
  restart(); assert.ok((await open(t)).told()); assert.equal(drafts(), 1, 'opened once more, still one');
});
test('the app dies while their note is still being read: told', async t => {
  const env = await open(t, NOTE()), g = window.barkdown.barkpark; t.after(() => { g.get = read; }); g.get = async () => { await wait(2000); throw new Error('503'); };
  type(env, 'one', ' MINE'); other('p1', 'one THEIRS'); await flush(env, 80); restart(); g.get = read; assert.ok((await open(t)).told());
});
test('what is written while the box stands is held in the same place', async t => {
  const env = await open(t, NOTE()); await conflict(env); type(env, 'two', ' LATER'); await wait(3300);
  assert.deepEqual([tabs().length, drafts()], [1, 0]); assert.match(blocksIn(tabs()[0].draft), /one MINE.*two LATER/);
  restart(); assert.ok((await open(t)).told()); assert.match(blocksIn(Object.values(disk.drafts)[0]), /two LATER/);
});
for (const act of ['mine', 'theirs']) test(`ten conflicts in a row, each answered with ${act}: ${act === 'mine' ? 'no draft' : 'one draft each'}, and nothing left held`, async t => {
  const env = await open(t, NOTE());
  for (let i = 0; i < 10; i++) { const now = lib()[1]; other('p1', 'THEIRS ' + i); type(env, now, ' m' + i); await flush(env, 150); assert.match(box(env), new RegExp('THEIRS ' + i)); assert.deepEqual([tabs().length, drafts()], [1, act === 'mine' ? 0 : i]); press(env, act); await wait(250); assert.equal(box(env), ''); }
  const n = act === 'mine' ? 0 : 10; assert.deepEqual([tabs().length, drafts(), lab.marks.length], [0, n, n]); restart(); assert.equal(Boolean((await open(t)).told()), n > 0);
});
test('ten conflicts, one after the other, that nobody answers: one place, and one draft when the app has died', async t => {
  const env = await open(t, NOTE()); await conflict(env);
  for (let i = 0; i < 10; i++) { other('p1', 'THEIRS ' + i); press(env, 'mine'); await wait(120); assert.match(box(env), new RegExp('THEIRS ' + i)); assert.deepEqual([tabs().length, drafts()], [1, 0]); }
  restart(); assert.ok((await open(t)).told()); assert.equal(drafts(), 1);
});
for (const [how, leave] of [['the tab closes', close], ['the app quits', quit]]) test(`a conflict box, and ${how}: one draft, and nothing left held`, async t => {
  const env = await open(t, NOTE()); await conflict(env); await leave(env); assert.deepEqual([tabs().length, drafts()], [0, 1]); restart(); assert.ok((await open(t)).told()); assert.equal(drafts(), 1);
});
test('a quit that is called off: what is written after it is held again', async t => {
  const env = await open(t, NOTE()); await conflict(env); await quit(env); type(env, 'two', ' LATER'); await wait(3300); assert.equal(tabs().length, 1); restart(); assert.ok((await open(t)).told()); assert.ok(Object.values(disk.drafts).some(d => /two LATER/.test(blocksIn(d))));
});
test('two tabs of one note, both in conflict, and the app dies: both drafts are there, and it is told', async t => {
  const one = await open(t, NOTE()), two = await open(t, null, { beside: true }); type(one, 'one', ' MINE'); type(two, 'two', ' ALSO'); lab.library.blocks = lab.library.blocks.map((b, i) => (i ? para(b.id, 'THEIRS' + i) : b)); lab.library.rev++;
  await flush(one); await flush(two); assert.equal(tabs().length, 2); assert.equal(two.told(), null, 'another tab that is alive is not told about');
  restart(); assert.ok((await open(t)).told()); assert.deepEqual([tabs().length, drafts()], [0, 2]);
});
test('words that cannot be kept as a draft stay held', async t => {
  const env = await open(t, NOTE()); await conflict(env); const [id] = Object.keys(disk.held.tabs), words = (await import('../main/paper-unsaved.js')).default.createUnsavedWords({ profileId: 'p', readDraft() {}, retain() { throw new Error('Disk full'); }, store: { readJson: name => (name === 'paper-held.json' ? structuredClone(disk.held) : null), writeJson() { assert.fail('nothing is written'); } } });
  words.adopt('next'); assert.ok(disk.held.tabs[id]);
});

// One marker a draft: what another tab, or a later save, does says nothing about it.
const second = t => open(t, null, { beside: true });
const refusedOnce = t => net(t, async (post, go) => (post ? status(503) : go()));
test('a second tab of a note opens while the first waits with a failed save: nothing is said there, and after a reload it is', async t => {
  const one = await open(t, NOTE()); refusedOnce(t); type(one, 'one', ' MINE'); await flush(one); assert.match(box(one), /Could not save/); assert.equal(markers().length, 1);
  assert.equal((await second(t)).told(), null, 'the first tab has them on screen'); assert.equal(markers().length, 1);
  globalThis.fetch = direct; assert.match((await open(t)).told(), /not saved/);
});
test('the same, but the first tab has closed: the second is told', async t => {
  const one = await open(t, NOTE()); refusedOnce(t); type(one, 'one', ' MINE'); await flush(one); await close(one); assert.match((await second(t)).told(), /not saved/);
});
test('words of two tabs, neither saved: both are told, and each goes by itself', async t => {
  const one = await open(t, NOTE()), two = await second(t); refusedOnce(t); type(one, 'one', ' MINE'); type(two, 'three', ' ALSO'); await flush(one); await flush(two); await quit(one); await quit(two); globalThis.fetch = direct;
  assert.equal(markers().length, 2); const next = await open(t), notices = () => next.host.querySelectorAll('[data-unsaved-words]'); assert.equal(notices().length, 2);
  notices()[0].querySelector('[data-act="dismiss"]').click(); await wait(20); assert.deepEqual([notices().length, markers().length], [1, 1]); assert.match((await open(t)).told(), /not saved/);
});
test('another tab saves: the marker of a tab that closed stays', async t => {
  const one = await open(t, NOTE()), two = await second(t); refusedOnce(t); type(one, 'one', ' MINE'); await flush(one); await close(one); globalThis.fetch = direct;
  type(two, 'three', ' ALSO'); await flush(two); assert.equal(lib()[3], 'three ALSO'); assert.equal(markers().length, 1); assert.match((await open(t)).told(), /not saved/);
});
test('something else is saved while the notice stands: the notice stays, on the screen and at the next opening', async t => {
  const one = await open(t, NOTE()); refusedOnce(t); type(one, 'one', ' MINE'); await flush(one); await quit(one); globalThis.fetch = direct;
  const next = await open(t); type(next, 'three', ' MORE'); await flush(next, 250); assert.equal(lib()[3], 'three MORE'); assert.ok(next.told()); assert.match((await open(t)).told(), /changed since/);
});
test('a tab that marks its words again has one marker, and none when they are saved', async t => {
  const env = await open(t, NOTE()); refusedOnce(t); type(env, 'one', ' MINE'); await flush(env); type(env, 'two', ' MORE'); await flush(env); assert.equal(markers().length, 1);
  globalThis.fetch = direct; press(env, 'retry'); await wait(250); assert.match(lib()[1] + lib()[2], /MINE.*MORE/); assert.equal(markers().length, 0);
});
test('an older marker beside a new one: both are told, and dismissing one leaves the other', async t => {
  const env = await open(t, NOTE()); refusedOnce(t); type(env, 'one', ' MINE'); await flush(env); await quit(env); globalThis.fetch = direct;
  const key = '9'.repeat(64); disk.drafts[key] = { title: 'Trip', snapshot: { mode: 'rich', blocks: NOTE() } }; disk.file.notes = { 'unowned:trip': { key, rev: 1, refusedRev: 2, at: '2025-01-01T00:00:00.000Z' } };
  const next = await open(t), all = next.host.querySelectorAll('[data-unsaved-words]'); assert.equal(all.length, 2); all[1].querySelector('[data-act="dismiss"]').click(); await wait(20); assert.deepEqual([Object.keys(disk.file.notes).length, markers().length], [0, 1]);
});

// Markdown source is sent only when the person leaves it: until then the words are in the window alone.
const source = async (env, change) => { canvas(env).toggleSourceMode(); await wait(20); const area = env.host.querySelector('textarea.bp-canvas-source'); assert.ok(area); area.value = change(area.value); area.dispatchEvent(new window.Event('input', { bubbles: true })); await wait(20); return area; };
const inDrafts = words => Object.values(disk.drafts).some(d => d.snapshot.raw_source?.includes(words) && !d.snapshot.blocks.length);
for (const [what, change] of [['a new paragraph', v => v + '\n\nSOURCE\n'], ['words in a paragraph', v => v.replace('two', 'two SOURCE')]]) {
  test(`${what} in Markdown source, and the window is reloaded: told, with one draft`, async t => {
    const env = await open(t, NOTE()); await source(env, change); await wait(3300); assert.ok(!lib().join().includes('SOURCE')); assert.deepEqual([tabs().length, drafts()], [1, 0]);
    assert.match((await open(t)).told(), /not saved/); assert.equal(drafts(), 1); assert.ok(inDrafts('SOURCE'));
  });
  test(`${what} in Markdown source behind a conflict box, and the app quits: kept, and told`, async t => {
    const env = await open(t, NOTE()); await conflict(env); await source(env, change); await quit(env); assert.ok(inDrafts('SOURCE')); env.controller.destroy(); restart(); assert.ok((await open(t)).told());
  });
}
test('Markdown source that is left is saved, and nothing is held or kept', async t => {
  const env = await open(t, NOTE()); await source(env, v => v + '\n\nSOURCE\n'); assert.equal(tabs().length, 1); canvas(env).toggleSourceMode(); await flush(env, 250);
  assert.ok(lib().join().includes('SOURCE')); assert.deepEqual([tabs().length, drafts()], [0, 0]); assert.equal((await open(t)).told(), null);
});
test('words written in Markdown source while a save is on its way are held after it lands', async t => {
  const env = await open(t, NOTE()); let go; lab.gate = new Promise(r => { go = r; }); type(env, 'one', ' MINE'); await flush(env, 20); await source(env, v => v + '\n\nSOURCE\n'); lab.gate = null; go(); await wait(200);
  assert.equal(lib()[1], 'one MINE'); assert.equal(tabs().length, 1); assert.ok((await open(t)).told()); assert.ok(inDrafts('SOURCE'));
});
test('Markdown source that is opened and closed without a change leaves nothing', async t => {
  const env = await open(t, NOTE()); await source(env, v => v); canvas(env).toggleSourceMode(); await wait(3300); assert.deepEqual([tabs().length, drafts()], [0, 0]);
});
const HALF = 'one\n\n```js\nlet x = [\n\n| a | b\n|--\n\n<div\n\n**two SOURCE  \r\n\t- [ ';
// Source the editor cannot read into blocks, whatever makes it so.
const unreadable = env => { const c = canvas(env), real = c.recoverySnapshot.bind(c); c.recoverySnapshot = () => { const s = real(); return s.mode === 'markdown' ? { mode: 'markdown', raw_source: s.raw_source, serialization_error: 'no' } : s; }; };
for (const cannot of [false, true]) test(`half-written Markdown source${cannot ? ' that cannot be read into blocks' : ''}, and the window is reloaded: it comes back exactly as it was`, async t => {
  const env = await open(t, NOTE()); if (cannot) unreadable(env); const area = await source(env, () => HALF), written = area.value; await wait(3300);
  const next = await open(t); assert.ok(next.told()); const button = next.host.querySelector('[data-act="restore"]'); button.click(); button.click(); await wait(100);
  assert.equal(next.host.querySelector('textarea.bp-canvas-source').value, written); assert.deepEqual([next.told(), markers().length, tabs().length], [null, 0, 1]); assert.deepEqual(lib(), ['Trip', 'one', 'two', 'three'], 'nothing is sent before it is left');
  assert.ok((await open(t)).told(), 'and once more, if this window goes as well');
});
test('Markdown source that cannot be read, behind a conflict box, and the app quits: kept', async t => {
  const env = await open(t, NOTE()); await conflict(env); unreadable(env); await source(env, () => HALF); await quit(env); assert.ok(Object.values(disk.drafts).some(d => d.snapshot.raw_source?.includes('two SOURCE')));
});
test('the editor cannot read the source when it is left: it is kept as a draft, and told', async t => {
  const env = await open(t, NOTE()); await source(env, () => HALF); const c = canvas(env); c._rt = () => { throw new Error('unreadable'); }; c.toggleSourceMode(); delete c._rt; await wait(700);
  assert.deepEqual([tabs().length, drafts(), markers().length], [0, 1, 1]); assert.ok((await open(t)).told());
});
test('two tabs of a note with Markdown source open: each keeps its own, and neither takes the other’s', async t => {
  const one = await open(t, NOTE()), two = await second(t); await source(one, v => v + '\n\nFIRST\n'); await source(two, v => v + '\n\nOTHER\n'); await wait(3300); assert.equal(tabs().length, 2);
  canvas(two).toggleSourceMode(); await flush(two, 250); assert.match(lib().join(), /OTHER/); assert.equal(tabs().length, 1); assert.match(tabs()[0].draft.snapshot.raw_source, /FIRST/);
  const next = await open(t); assert.match(next.told(), /changed since/); assert.equal(next.host.querySelectorAll('[data-unsaved-words]').length, 1); assert.deepEqual(Object.values(disk.drafts).map(d => /FIRST/.test(d.snapshot.raw_source) && !/OTHER/.test(d.snapshot.raw_source)), [true]);
});
test('someone gave the note a title since the words were kept: said before they are put back, and kept', async t => {
  const env = await open(t, NOTE()); refusedOnce(t); type(env, 'one', ' MINE'); await flush(env); await quit(env); globalThis.fetch = direct; lab.library.title = 'Kim’s trip';
  const next = await open(t), notice = next.host.querySelector('[data-unsaved-words]'), button = notice.querySelector('[data-act="restore"]'); assert.equal(notice.querySelector('[data-moved]').hidden, false);
  button.click(); button.click(); await wait(200); assert.equal(lib()[1], 'one MINE'); assert.ok(Object.values(disk.drafts).some(d => d.title === 'Kim’s trip'));
});

// One rule for every way words wait: after two seconds they are on disk, whatever they wait for, and gone from there when saved.
const holds = t => { const p = window.barkdown.paperDrafts, real = p.hold, seen = []; p.hold = input => { seen.push(structuredClone(input.draft)); return real(input); }; t.after(() => { p.hold = real; }); return seen; };
const never = () => new Promise(() => {}), nothingLeft = async t => { assert.deepEqual([tabs().length, drafts(), markers().length], [0, 0, 0]); assert.equal((await open(t)).told(), null); };
const inKept = words => Object.values(disk.drafts).some(d => JSON.stringify(d).includes(words));
for (const older of [false, true]) test(`a save gets no answer${older ? ' (older server)' : ''}, more is written, and the window is reloaded: told, with all of it`, async t => {
  lab.older = older; const env = await open(t, NOTE()); globalThis.fetch = never; t.after(() => { globalThis.fetch = direct; }); type(env, 'one', ' FIRST'); await flush(env); type(env, 'two', ' SECOND'); await wait(5000); globalThis.fetch = direct;
  lab.older = older; assert.match((await open(t)).told() ?? '', /not saved/); assert.ok(inKept('FIRST') && inKept('SECOND')); assert.equal(drafts(), 1);
});
test('a tab is closed while its save gets no answer, and the window is reloaded: told', async t => {
  const env = await open(t, NOTE()); globalThis.fetch = never; t.after(() => { globalThis.fetch = direct; }); type(env, 'one', ' MINE'); await flush(env, 50); await close(env); globalThis.fetch = direct; assert.ok((await open(t)).told()); assert.ok(inKept('MINE'));
});
test('someone writes on without a pause, so that nothing is sent, and the window is reloaded: told', async t => {
  const env = await open(t, NOTE()); let words = 'one'; const from = Date.now(); while (Date.now() - from < 4000) { env.host.querySelector('.ProseMirror').dispatchEvent(new window.Event('input', { bubbles: true })); type(env, words, 'x'); words += 'x'; await wait(40); }
  assert.equal(lib()[1], 'one', 'nothing was sent yet'); assert.ok((await open(t)).told()); assert.ok(inKept('x'.repeat(40)));
});
for (const [name, ms] of [['a library where every save takes three seconds', 3000], ['a quick library', 5]]) test(`ordinary writing on ${name}: few writes to disk, and nothing is left`, async t => {
  const env = await open(t, NOTE()), seen = holds(t); net(t, async (post, go) => { if (post) await wait(ms); return go(); }); let words = 'one', keys = 0; const from = Date.now();
  while (Date.now() - from < 9000) { type(env, words, 'x'); words += 'x'; keys++; await wait(keys % 9 ? 40 : 420); }
  await wait(ms * 3 + 1200); assert.equal(lib()[1], words); if (ms === 5) assert.ok(seen.length <= 1, `${seen.length} holds`); else { assert.ok(seen.length >= 2 && seen.length <= 8, `${seen.length} holds, ${keys} keys`); }
  globalThis.fetch = direct; await nothingLeft(t);
});
const field = (env, value, leave = true) => { const f = env.host.querySelector('#title'); f.value = value; f.dispatchEvent(new window.Event('input', { bubbles: true })); if (leave) f.dispatchEvent(new window.Event('change', { bubbles: true })); };
const PLAIN = () => [para('p1', 'one'), para('p2', 'two')];
for (const [what, leave, fails] of [['a title that could not be saved', true, true], ['a title that is written and not left', false, false]]) test(`${what}, and the window is reloaded: told, and kept`, async t => {
  const env = await open(t, PLAIN()); lab.noTitle = fails; t.after(() => { lab.noTitle = false; }); field(env, 'MY TITLE', leave); await wait(3000); assert.equal(tabs().length, 1); lab.noTitle = false;
  assert.ok((await open(t)).told()); assert.ok(Object.values(disk.drafts).some(d => d.title === 'MY TITLE'));
});
test('a title that is saved, or given up after it failed, leaves nothing', async t => {
  const env = await open(t, PLAIN()); lab.noTitle = true; t.after(() => { lab.noTitle = false; }); field(env, 'MY TITLE'); await wait(3000); assert.equal(tabs().length, 1); env.host.querySelector('[data-act="discard-title"]').click(); await wait(700); assert.equal(tabs().length, 0);
  lab.noTitle = false; field(env, 'NEW'); await wait(300); assert.equal(lab.library.title, 'NEW'); await wait(700); await nothingLeft(t);
});
test('Markdown source is open, and theirs is loaded: the source is closed, and is a draft that is told about', async t => {
  const env = await open(t, NOTE()); await conflict(env); await source(env, v => v + '\n\nSOURCE\n'); await wait(3000); press(env, 'theirs'); await wait(700);
  assert.equal(env.host.querySelector('textarea.bp-canvas-source'), null); assert.match(env.editor().getText(), /one THEIRS/); assert.deepEqual([tabs().length, drafts()], [0, 1]); assert.ok((await open(t)).told()); assert.ok(inDrafts('SOURCE'));
});
test('Markdown source is not read on its way to disk, at a quit or when the tab closes', async t => {
  const env = await open(t, NOTE()), c = canvas(env); await conflict(env); await source(env, v => v + '\n\nSOURCE\n'); c.recoverySnapshot = () => assert.fail('read'); await wait(3000); assert.equal(tabs().length, 1); await quit(env); delete c.recoverySnapshot; assert.ok(inDrafts('SOURCE'));
});
test('a line in the source that froze the editor: held, left and saved', async t => {
  const env = await open(t, NOTE()); await source(env, v => v + '\n\n> [!note]Milk\n'); assert.equal(tabs().length, 1); canvas(env).toggleSourceMode(); await flush(env, 250); assert.match(JSON.stringify(lab.library.blocks), /\[!note\]Milk/); await wait(700); await nothingLeft(t);
});
const TABLE = () => [...NOTE(), { id: 't', type: 'table', head: [[{ type: 'text', value: 'Name' }]], rows: [[[{ type: 'text', value: 'Kim' }]]] }];
test('the editor leaves words of the source out when it is left: said, and the source is kept', async t => {
  const env = await open(t, NOTE()); await source(env, v => v + '\n\n| Name |\n|---|\n| Kim | OSLO |\n'); canvas(env).toggleSourceMode(); await flush(env, 300); assert.ok(!JSON.stringify(lab.library.blocks).includes('OSLO')); assert.ok(inDrafts('OSLO')); assert.equal(markers().length, 1); assert.ok((await open(t)).told());
});
test('source that says the same in another way leaves nothing', async t => {
  for (const change of [v => v.replace(/\n\n/g, '\n\n\n'), v => v + '\n\n* a\n* __b__\n\n1) c\n2) d\n\n~~e~~ [f](http://g.no/h%20i)\n\n```js\nlet x\n```\n\n> [!warning]- Heads\n> body\n\n- [x] done\n']) { const env = await open(t, TABLE()); await source(env, change); canvas(env).toggleSourceMode(); await flush(env, 300); await wait(700); await nothingLeft(t); }
});
test('a tab with source open is closed, its words are saved and the answer is lost: nothing is said', async t => {
  const env = await open(t, NOTE()); await source(env, v => v + '\n\nSOURCE\n'); net(t, async (post, go) => { const r = await go(); if (post) throw new TypeError('fetch failed'); return r; }); await close(env); globalThis.fetch = direct; assert.ok(lib().includes('SOURCE')); assert.equal((await open(t)).told(), null);
});
test('writes are turned off, or the connection changes, while words are unsent: kept', async t => {
  const { state } = await import('../renderer/src/state.js'), was = state.settings, real = window.barkdown.barkpark.applyOps; t.after(() => { state.settings = was; window.barkdown.barkpark.applyOps = real; });
  for (const [settings, message] of [[{ barkpark: { writes: false } }, '[writes_disabled] Barkpark writes are off.'], [{ barkpark: { writes: true, connectionIdentity: 'other' } }, '[paper_connection_changed] This Paper is open from another connection.']]) {
    const env = await open(t, NOTE()); state.settings = settings; window.barkdown.barkpark.applyOps = async () => { throw new Error(message); }; type(env, 'one', ' MINE'); await flush(env); type(env, 'two', ' MORE'); await wait(5200); state.settings = was; window.barkdown.barkpark.applyOps = real;
    assert.ok((await open(t)).told()); assert.ok(Object.values(disk.drafts).some(d => /MINE.*MORE/.test(blocksIn(d)))); env.controller.destroy(); await wait(80);
  }
});
test('the clock of the computer is set back while a save waits: held all the same', async t => {
  const env = await open(t, NOTE()), real = Date.now; t.after(() => { Date.now = real; globalThis.fetch = direct; }); globalThis.fetch = never; type(env, 'one', ' MINE'); await flush(env, 50); Date.now = () => real() - 3600_000; await wait(3500); assert.equal(tabs().length, 1);
});

// What people write, and what the editor makes of it. `lost`: the editor leaves words or signs out.
const FORMS = { link: '[text](https://a.no/x?b=%C3%A6%20c "Title")', bare: '<https://a.no/b> https://a.no/b_c', ref: '[a][1]\n\n[1]: https://a.no', picture: '![Words](https://a.no/b.png)', 'picture with a title': '![Words](https://a.no/b.png "tit")', entities: 'Tom &amp; Jerry &nbsp; &copy;', table: '| Name | City |\n|:-----|---:|\n| Kim | Oslo – x |', code: '```python\nprint(1) # - 1. x\n```', 'code with words': '```js title="x.js"\nlet a\n```', diagram: '```mermaid caption=a%20b%20%E2%9C%93\ngraph TD\n```', callout: '> [!warning]- Look out\n> text', 'callout in capitals': '> [!CAUTION]\n> text', tasks: '- [x] done\n- [ ] left', numbers: '3) three\n4) four', nested: '- a\n  - b\n    - c\n1. x\n   2. y', html: '<div class="a">hi</div>', footnote: 'text[^1]\n\n[^1]: note', wiki: '[[My page|shown]] [[Other]]', tags: '#tag and #to/three', escaped: '\\*not\\* 1\\. hi - there', setext: 'Title\n======', marks: '~~gone~~ ==kept== **a** __b__ _c_ `d` ***e***', maths: '$x^2$ $$y$$', 'hard break': 'line  \nnext', front: '---\ntitle: Hi\n---', tildes: '~~~js\nx\n~~~', composed: 'cafe\u0301 a\u030a', signs: '😀 1️⃣ ½ ² ① ✓ € 50 % – "x" + 3,14', heading: '## a ##', rule: 'a\n\n***\n\nb', other: '+ a\n+ b', stars: '* a\n* b' };
const LOST = { 'a column more in the rows': '| Day | Kim |\n|---|---|\n| Mon | yes | no |\n| Tue | no | yes |', 'a sign': '| a |\n|---|\n| x | ✓ |', 'a sign that is elsewhere': '✓\n\n| a |\n|---|\n| ✓ | ✓ |', 'a dash': '| a | b |\n|---|---|\n| x | y | - |', 'a word of the note': '| a | b |\n|---|---|\n| x | y | three |', 'a number': '| a |\n|---|\n| 1 | 2 |', 'the word text': '| a |\n|---|\n| b | text |' };
for (const [forms, lost] of [[FORMS, false], [LOST, true]]) for (const [name, form] of Object.entries(forms)) test(`Markdown source, ${name}: ${lost ? 'something is left out, so the source is kept and it is said' : 'nothing is left out, and no draft is made'}`, async t => {
  const env = await open(t, NOTE()); await source(env, v => v + '\n\n' + form + '\n'); canvas(env).toggleSourceMode(); await flush(env, 60); assert.equal(drafts(), lost ? 1 : 0, JSON.stringify(lab.library.blocks));
});

for (const [how, on] of [['Enable live editing', env => env.host.querySelector('[data-act="enable"]').click()], ['Settings', (env, state) => { state.settings = { barkpark: { writes: true } }; env.controller.connectionChanged(); }]]) for (const older of [false, true]) test(`words written while writes were off are sent when they are on again, from ${how} (${older ? 'does not check' : 'checks'})`, async t => {
  const { state } = await import('../renderer/src/state.js'), was = state.settings, b = window.barkdown.barkpark, real = b.applyOps, settings = window.barkdown.settings; t.after(() => { state.settings = was; b.applyOps = real; window.barkdown.settings = settings; });
  lab.older = older; const env = await open(t, NOTE()); window.barkdown.settings = { set: async () => ({ barkpark: { writes: true } }) }; b.applyOps = async (...args) => { if (!state.settings.barkpark.writes) throw new Error('[writes_disabled] Barkpark writes are off.'); return real(...args); };
  state.settings = { barkpark: { writes: false } }; env.controller.connectionChanged(); type(env, 'one', ' MINE'); await flush(env); type(env, 'two', ' TOO'); await flush(env); assert.deepEqual(lib(), ['Trip', 'one', 'two', 'three']); assert.match(env.host.querySelector('#save-state').textContent, /Read-only/);
  on(env, state); await wait(400); assert.deepEqual(lib(), ['Trip', 'one MINE', 'two TOO', 'three']); assert.match(env.host.querySelector('#save-state').textContent, /Saved/); assert.equal(box(env), '');
  type(env, 'three', ' MORE'); await flush(env, 250); assert.equal(lib()[3], 'three MORE'); assert.ok(env.controller.canClose()); await wait(700); assert.equal(tabs().length, 0);
});
test('a note renamed from its tab, and the title cannot be saved: held', async t => {
  const env = await open(t, PLAIN()); lab.noTitle = true; t.after(() => { lab.noTitle = false; }); await assert.rejects(env.controller.renameTitle('MY TITLE')); await wait(3000); assert.equal(tabs().length, 1); lab.noTitle = false;
  assert.ok((await open(t)).told()); assert.ok(Object.values(disk.drafts).some(d => d.title === 'MY TITLE'));
});

// The words a tab holds are kept as a draft by someone who does not mark it: what is held is that draft, not an older one.
test('words are held, more is written and kept as a draft, and the app dies: nothing older is made of what was held', async t => {
  const env = await open(t, NOTE()); await conflict(env); assert.equal(tabs().length, 1); type(env, 'two', ' LAST'); const receipt = await env.controller.retainRecovery(); await wait(20);
  assert.deepEqual([receipt.current, tabs().length], [true, 1]); assert.deepEqual(tabs()[0].draft, disk.drafts[receipt.key]);
  assert.ok((await open(t)).told()); assert.ok(Object.values(disk.drafts).every(d => /MINE.*LAST/.test(blocksIn(d))));
});
test('more is written while the draft is made: what is held then stays', async t => {
  const env = await open(t, NOTE()), p = window.barkdown.paperDrafts, real = p.retain; t.after(() => { p.retain = real; }); await conflict(env);
  let go; p.retain = async (...args) => { await new Promise(resolve => { go = resolve; }); return real(...args); };
  type(env, 'two', ' EARLY'); const kept = env.controller.retainRecovery(); type(env, 'three', ' LATE'); await wait(3300); assert.match(blocksIn(tabs()[0].draft), /LATE/); go(); await kept; await wait(20);
  assert.match(blocksIn(tabs()[0].draft), /EARLY.*LATE/);
});
test('nothing is held: a draft that is kept holds nothing', async t => {
  const env = await open(t, NOTE()); type(env, 'one', ' MINE'); await env.controller.retainRecovery(); await wait(20); assert.equal(tabs().length, 0);
});
test('a preparation puts the newest words in the place of the held ones, is cancelled, and they are taken back: held as they stand', async t => {
  const env = await open(t, NOTE()); await conflict(env); const before = structuredClone(tabs()[0]); type(env, 'two', ' BOLD'); let on;
  const lease = await env.controller.freezeRecovery({ retain: async (_token, draft, writtenOn) => { on = writtenOn; Object.values(disk.held.tabs)[0].draft = structuredClone(draft); return { profileId: 'p', key: 'k' }; } });
  assert.deepEqual(on, { blocks: before.blocks, title: before.title }); lease.release();
  const ed = env.editor(); let at; ed.state.doc.descendants((n, pos) => { if (n.isText && n.text.includes(' BOLD')) at = pos + n.text.indexOf(' BOLD'); }); ed.view.dispatch(ed.state.tr.delete(at, at + 5)); await wait(3300);
  assert.deepEqual(tabs()[0].draft.snapshot.blocks, before.draft.snapshot.blocks);
});
