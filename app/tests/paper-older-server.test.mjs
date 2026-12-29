// A Barkpark from before barkpark#37256 does not check what a save was made on, only the note's number, and a draft that is
// patched keeps its number. The tab then reads the note before every save (renderer/src/tabs/paper.js, paper-conflict.js
// `checksProof`). The real tab and editor (lib/paper-tab.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { disk, lab, open, restart, wait } from './lib/paper-tab.mjs';
import { checksProof, createKnownBlocks } from '../renderer/src/paper-conflict.js';
const require = createRequire(import.meta.url), paperView = require('../main/paper-view.js'), barkpark = require('../main/barkpark.js');
const para = (id, value) => ({ id, type: 'paragraph', content: [{ type: 'text', value }] });
const NOTE = () => [para('p1', 'one'), para('p2', 'two'), para('p3', 'three')];
const words = () => lab.library.blocks.map(b => b.content.map(x => x.value).join(''));
const plain = b => b.content.map(x => x.value).join('');
const box = env => env.host.querySelector('#conflict').textContent;
function type(env, find, add) { const e = env.editor(); let at = null; e.state.doc.descendants((n, pos) => { if (at === null && n.isText && n.text.includes(find)) at = pos + n.text.indexOf(find) + find.length; }); assert.notEqual(at, null, find); e.view.dispatch(e.state.tr.insertText(add, at)); }
// Someone else's words, and the number stands still.
const patched = (id, value) => { lab.library.blocks = lab.library.blocks.map(b => (b.id === id ? para(id, value) : b)); };
const older = async (t, blocks = NOTE()) => { lab.older = true; const env = await open(t, blocks); type(env, 'one', ' MINE'); await env.save(); assert.deepEqual([words()[0], box(env)], ['one MINE', '']); return env; };

test('someone patched the paragraph and the number stands still: the box shows their words, and they stay', async t => {
  const env = await older(t); patched('p1', 'one KIM'); type(env, 'MINE', ' MORE'); await env.save();
  assert.equal(words()[0], 'one KIM'); assert.match(box(env), /one KIM/);
  env.host.querySelector('#conflict [data-act="mine"]').click(); await wait(200);
  assert.deepEqual([words()[0], box(env)], ['one MINE MORE', '']);
});
test('someone patched another paragraph: their words stay', async t => {
  const env = await older(t); patched('p3', 'three KIM'); type(env, 'MINE', ' MORE'); await env.save();
  env.host.querySelector('#conflict [data-act="mine"]')?.click(); await wait(200);
  assert.deepEqual(words(), ['one MINE MORE', 'two', 'three KIM']);
});
test('nobody else writes: no box, and every word is saved', async t => {
  const env = await older(t);
  for (const word of ['a', 'b', 'c', 'd']) { type(env, 'MINE', ' ' + word); await env.save(); assert.equal(box(env), ''); }
  assert.equal(words()[0], 'one MINE d c b a');
});
test('the note cannot be read: nothing is sent, and the words stay in the editor', async t => {
  const env = await older(t); lab.library.readFails = true; const sent = lab.library.ops.length;
  type(env, 'MINE', ' MORE'); await env.save();
  assert.equal(lab.library.ops.length, sent); assert.match(box(env), /Could not save|did not answer/); assert.match(JSON.stringify(env.editor().getJSON()), /MINE MORE/);
});

// A 429 or a 5xx while the note is read gives a read that says nothing about the server and has no proof to save with.
const unproven = (t, times, { after = 0, status = 503 } = {}) => { const real = barkpark.getPaper; t.after(() => { barkpark.getPaper = real; }); const seen = { reads: 0 }; barkpark.getPaper = async (config, id) => { seen.reads++; const paper = await real(config, id); if (seen.reads > after && times-- > 0) paper.view = { ...paper.view, ...paperView.failedRead(id, status) }; return paper; }; return seen; };
const retry = async env => { env.host.querySelector('#conflict [data-act="retry"]').click(); await wait(150); };
for (const status of [429, 503]) test(`one ${status} during the read after a save: the next save asks nothing`, async t => {
  const env = await older(t), seen = unproven(t, 1, { after: 1, status });
  for (const word of [' MORE', ' AND']) { type(env, 'MINE', word); await env.save(); assert.equal(box(env), ''); }
  assert.ok(seen.reads >= 3); assert.equal(words()[0], 'one MINE AND MORE');
});
for (const status of [429, 503]) test(`one ${status} during the read before a save: nothing is sent, and the next Retry saves`, async t => {
  const env = await older(t); unproven(t, 1, { status }); type(env, 'MINE', ' MORE'); await env.save();
  assert.equal(words()[0], 'one MINE'); assert.match(box(env), /is busy|could not verify/);
  await retry(env); assert.deepEqual([words()[0], box(env)], ['one MINE MORE', '']);
});
test('after that 5xx the note is read before Retry: their words are asked about, and a read that fails sends nothing', async t => {
  const env = await older(t); unproven(t, 1); type(env, 'MINE', ' MORE'); await env.save();
  const sent = lab.library.ops.length; lab.library.readFails = true; await retry(env);
  assert.equal(lab.library.ops.length, sent); assert.match(box(env), /Could not save/);
  lab.library.readFails = false; patched('p1', 'one KIM'); await retry(env);
  assert.equal(words()[0], 'one KIM'); assert.match(box(env), /one KIM/);
});
test('a Barkpark that checks saves, and no read after a save goes through: the next Retry reads the note, and saves', async t => {
  const env = await open(t, NOTE()), save = barkpark.applyOps, get = window.barkdown.barkpark.get; t.after(() => { barkpark.applyOps = save; window.barkdown.barkpark.get = get; });
  let away = true;
  barkpark.applyOps = async (...args) => { const saved = await save(...args); return away ? { ...saved, view: { id: 'trip', rev: saved.rev, bpmlView: null, mode: 'blocks' } } : saved; };
  window.barkdown.barkpark.get = async (...args) => { if (away) throw new Error('429 too many requests'); return get(...args); };
  type(env, 'one', ' A'); await env.save(); assert.equal(words()[0], 'one A');
  type(env, 'one A', ' B'); await env.save(); assert.equal(words()[0], 'one A'); assert.match(box(env), /is busy|could not verify/);
  away = false; await retry(env); assert.deepEqual([words()[0], box(env)], ['one A B', '']);
});
test('the extra read ends with the first one that has a proof', async t => {
  const env = await open(t, NOTE()), seen = unproven(t, 1);
  // A Barkpark that checks saves: the read after a save fails once, then the note is read before one save only.
  type(env, 'one', ' A'); await env.save(); type(env, 'one', ' B'); await env.save();
  if (env.host.querySelector('#conflict [data-act="retry"]')) await retry(env);
  assert.equal(words()[0], 'one B A'); const before = seen.reads;
  type(env, 'one', ' C'); await env.save(); assert.deepEqual([words()[0], seen.reads - before], ['one C B A', 1]);
});

// That Barkpark takes the title from the note at every save (block_ops.ex `paper_title`).
const titled = t => { const inner = globalThis.fetch; t.after(() => { globalThis.fetch = inner; }); globalThis.fetch = async (u, o) => { await wait(60); const r = await inner(u, o); if (o?.method === 'POST' && r.ok) lab.library.title = lab.library.blocks.filter(b => b.type === 'heading').map(b => b.text || (b.content || []).map(x => x.value ?? x.children.map(y => y.value).join('')).join('').trim()).find(Boolean) || 'trip'; await wait(60); return r; }; };
const HEAD = { id: 'h', type: 'heading', level: 1, text: 'Trip' };
for (const [name, blocks, first] of [['in the heading', [HEAD, para('p1', 'one')], 'Trip'], ['in a heading with bold letters', [{ id: 'h', type: 'heading', level: 1, content: [{ type: 'text', value: 'Tr' }, { type: 'strong', children: [{ type: 'text', value: 'ip' }] }] }, para('p1', 'one')], 'ip'], ['in a note without a heading', [para('p1', 'one')], 'one']])
  test(`the title follows the note, someone writes on ${name}: no box, and every word is saved`, async t => {
    lab.older = true; const env = await open(t, blocks); titled(t); let at = first;
    // Writing on during each save, so that no read after it reaches the screen in between.
    for (const word of ['a', 'b', 'c', 'd']) { type(env, at, ' ' + word); at = word; await wait(10); env.host.querySelector('bp-paper-canvas').flushPendingChanges(); type(env, at, '.'); at += '.'; await wait(300); assert.equal(box(env), ''); }
    await env.save(); await wait(600); assert.equal(box(env), ''); assert.match(JSON.stringify(lab.library.blocks), /a\. b\. c\. d\./);
  });
test('someone else gives the note another title: the box comes', async t => {
  lab.older = true; const env = await open(t, [HEAD, para('p1', 'one')]); titled(t); type(env, 'Trip', ' north'); await env.save(); await wait(400); assert.equal(box(env), '');
  lab.library.title = 'Kim’s trip'; type(env, 'one', ' MINE'); await env.save(); await wait(300); assert.match(box(env), /Someone else changed/); assert.equal(plain(lab.library.blocks[1]), 'one');
});
test('a title counts as the note’s own only after a save from this tab, and only as Barkpark would write it', () => {
  const at = (title, { saved = true, blocks = [HEAD, para('p1', 'one')], id = 'drafts.trip' } = {}) => { const known = createKnownBlocks(); known.reset({ title: 'Old', blocks }); if (saved) known.saved([{ op: 'patch-block', id: 'p1', patch: {} }]); return known.holds({ id, title, blocks }); };
  assert.deepEqual([at('Old'), at('Trip'), at('Kim'), at('trip'), at(null)], [true, true, false, false, false]);
  assert.equal(at('Trip', { saved: false }), false, 'someone else set it');
  assert.deepEqual([at('trip', { blocks: [para('p1', 'one')] }), at('one', { blocks: [para('p1', 'one')] })], [true, false]);
  assert.equal(at('Second', { blocks: [{ ...HEAD, text: '' }, { ...HEAD, id: 'h2', text: 'Second' }, para('p1', 'one')] }), true, 'an empty heading gives no title');
});

// The sign, over the reads of main/paper-view.js: which answers tell that this Barkpark checks a save.
const config = { token: 't', workspace: 'w', project: 'p' }, proof = 'a'.repeat(64), document = { _id: 'n', rev: 1, blocks: [] };
const answers = (native, source) => async (_c, _m, route, _b, { onHeaders } = {}) => {
  const found = route.includes('/source?') ? source : native;
  if (found instanceof Error) throw found;
  if (route.includes('/source?')) return new Headers(found);
  onHeaders(new Headers(found)); return { result: document };
};
const status = code => Object.assign(new Error('refused'), { status: code });
for (const [name, native, source, checks] of [
  ['a proof of the blocks', { 'x-paper-rev': '1', 'x-bpml-view': proof }, status(404), true],
  ['a proof of the text only', {}, { 'x-paper-rev': '1', 'x-bpml-view': proof }, false],
  ['a number and no proof', {}, { 'x-paper-rev': '1' }, false],
  ['no such routes', status(404), status(404), false],
  ['too many requests', status(429), status(429), false],
  ['the server failed', status(503), status(503), false],
  ['too many requests for the text only', {}, status(429), false],
]) test(`the answer to a read says whether saves are checked: ${name}`, async () => assert.equal(checksProof(await paperView.pull(answers(native, source), config, 'n')), checks));

// A key may read 300 times and save 60 times a minute. Each save cost up to twelve reads.
const counted = t => { const inner = globalThis.fetch, n = { reads: 0, saves: 0 }; t.after(() => { globalThis.fetch = inner; }); globalThis.fetch = (u, o) => { o?.method === 'POST' ? n.saves++ : n.reads++; return inner(u, o); }; return n; };
const busy = (t, what, times) => { const inner = globalThis.fetch; t.after(() => { globalThis.fetch = inner; }); globalThis.fetch = (u, o) => ((o?.method === 'POST') === (what === 'saves') && times-- > 0 ? new Response(JSON.stringify({ error: { code: 'rate_limited', message: 'too many requests' } }), { status: 429 }) : inner(u, o)); };
test('such a read is one request, and the save after it asks for no proof', async t => {
  const c = { server: 'https://library.invalid', dataset: 'production', token: 't', workspace: 'w', project: 'p', writes: true }, row = { _id: 'n', _type: 'paper', _rev: 'r', title: 'N', rev: 3, blocks: [para('p1', 'one')] };
  const asked = [], real = globalThis.fetch; t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = async (u, o) => { asked.push(o.method); return new URL(u).pathname.endsWith('/source') ? new Response('', { headers: { 'x-paper-rev': '3', 'x-bpml-view': proof } }) : Response.json(o.method === 'POST' ? { ok: true, slug: 'n', rev: 4, op_count: 1 } : { result: row }); };
  const full = await barkpark.getPaper(c, 'n'); assert.deepEqual([asked.splice(0).length, full.view.bpmlView], [4, proof]);
  const light = await barkpark.getPaper(c, 'n', { light: true }); assert.equal(asked.splice(0).length, 1);
  assert.deepEqual([light.blocks, light.title, light.rev, light.view], [full.blocks, full.title, full.rev, { id: 'n', rev: 3, bpmlView: null, light: true }]);
  const saved = await barkpark.applyOps(c, 'n', [{ op: 'patch-block', id: 'p1', patch: {} }], 3, light.view); assert.deepEqual([asked, saved.view], [['POST'], { id: 'n', rev: 4, bpmlView: null, light: true, scope: { workspace: 'w', project: 'p' } }]);
});
test('writing on costs two such reads a save: one before it and one after', async t => {
  const env = await older(t), n = counted(t), get = window.barkdown.barkpark.get, light = []; t.after(() => { window.barkdown.barkpark.get = get; });
  window.barkdown.barkpark.get = (...args) => { light.push(args[5]); return get(...args); };
  for (const word of ['a', 'b', 'c', 'd']) { type(env, 'MINE', ' ' + word); await env.save(); assert.equal(box(env), ''); }
  assert.deepEqual(n, { reads: 8, saves: 4 }); assert.ok(light.length === 8 && light.every(Boolean));
});
for (const what of ['reads', 'saves']) test(`too many ${what} in a minute: said, nothing is lost, and it is sent again without a press`, async t => {
  const env = await older(t); busy(t, what, 2); type(env, 'MINE', ' MORE'); await env.save();
  assert.equal(words()[0], 'one MINE'); assert.match(box(env), /busy.*sent again by themselves/); assert.equal(lab.kept.length, 0, 'no draft for each try');
  await wait(7000); assert.deepEqual([words()[0], box(env)], ['one MINE MORE', '']); assert.deepEqual([lab.kept.length, disk.held.tabs], [0, {}]);
});
test('busy, and the app dies before the next try: told at the next opening', async t => {
  const env = await older(t); busy(t, 'saves', 99); type(env, 'MINE', ' MORE'); await env.save(); restart(); assert.ok((await open(t)).told());
});
test('busy, and the app quits before the next try: told at the next opening', async t => {
  const env = await older(t); busy(t, 'saves', 99); type(env, 'MINE', ' MORE'); await env.save(); assert.equal((await env.controller.settle({ timeoutMs: 50 })).kept, true); assert.ok((await open(t)).told());
});
test('the Barkpark is updated while the note is open, and now checks what a save was made on: no box, and the words are saved', async t => {
  const env = await older(t), save = barkpark.applyOps; t.after(() => { barkpark.applyOps = save; }); lab.older = false; let first = true;
  barkpark.applyOps = async (...args) => { if (first) { first = false; throw Object.assign(new Error('no proof'), { code: 'precondition_failed', status: 412 }); } return save(...args); };
  type(env, 'MINE', ' MORE'); await env.save(); await wait(200); assert.deepEqual([words()[0], box(env)], ['one MINE MORE', '']);
});
test('someone gives the note a title while their words are not shown here yet: the box comes, with the title', async t => {
  lab.older = true; const env = await open(t, [HEAD, para('p1', 'one'), para('p2', 'two')]), base = globalThis.fetch; titled(t); const inner = globalThis.fetch; let once = true;
  globalThis.fetch = async (u, o) => { const r = await inner(u, o); if (o?.method === 'POST' && once) { once = false; lab.library.blocks = lab.library.blocks.map(b => (b.id === 'p2' ? para('p2', 'two KIM') : b)); } return r; }; t.after(() => { globalThis.fetch = base; });
  type(env, 'one', ' A'); env.host.querySelector('bp-paper-canvas').flushPendingChanges(); for (let i = 0; i < 60 && !/Saved/.test(env.host.querySelector('#save-state').textContent); i++) await wait(10); type(env, 'one', '.'); await wait(250);
  assert.ok(!JSON.stringify(env.editor().getJSON()).includes('KIM')); lab.library.title = 'Kim’s trip'; await env.save(); await wait(400);
  assert.equal(lab.library.title, 'Kim’s trip'); assert.match(box(env), /They gave this paper the title “Kim’s trip”\. Re-applying your edit can replace it\./);
});
test('a tag or a reference in the heading is no part of the title', () => {
  const heading = { id: 'h', type: 'heading', level: 1, content: [{ type: 'text', value: 'Trip ' }, { type: 'tag', name: 'plan' }, { type: 'valueref', fallback: '12' }] }, known = createKnownBlocks(); known.reset({ title: 'Old', blocks: [heading] }); known.saved([{ op: 'patch-block', id: 'h', patch: {} }]);
  assert.deepEqual(['Trip', 'Trip #plan', 'Trip #plan12'].map(title => known.holds({ id: 'trip', title, blocks: [heading] })), [true, false, false]);
});

// A proof of the text says two things: a Barkpark that checks nothing, or one that checks, read through a CLI from before
// 1.26.36. The first refused save tells which.
const fullReads = t => { const real = barkpark.getPaper, full = []; t.after(() => { barkpark.getPaper = real; }); barkpark.getPaper = async (c, id, o = {}) => { if (!o.light) full.push(1); return real(c, id, o); }; return full; };
test('a Barkpark that checks, and only a proof of the text: written alone, no box, and every word is saved', async t => {
  lab.textOnly = true; const full = fullReads(t), env = await open(t, NOTE());
  for (const word of [' a', ' b', ' c']) { type(env, 'one', word); await env.save(); await wait(150); assert.equal(box(env), ''); } assert.equal(words()[0], 'one c b a');
  const before = full.length; type(env, 'one', ' d'); await env.save(); await wait(150); assert.equal(full.length - before, 1, 'from then on the read before the save has the proof');
});
test('the same when someone else wrote first: one press on Re-apply', async t => {
  lab.older = lab.textOnly = true; const env = await open(t, NOTE()); type(env, 'one', ' a'); await env.save(); lab.older = false;
  lab.library.blocks = [lab.library.blocks[0], para('p2', 'two KIM'), lab.library.blocks[2]]; lab.library.rev++; type(env, 'one', ' b'); await env.save(); assert.match(box(env), /Someone else/);
  env.host.querySelector('#conflict [data-act="mine"]').click(); await wait(400); assert.deepEqual([words().slice(0, 2), box(env)], [['one b a', 'two KIM'], '']);
});
test('the same when someone writes while the proof is fetched: their words are asked about', async t => {
  lab.textOnly = true; const env = await open(t, NOTE()), save = barkpark.applyOps; let once = true;
  barkpark.applyOps = async (...args) => { try { return await save(...args); } finally { if (once) { once = false; patched('p1', 'one KIM'); } } };
  type(env, 'one', ' a'); await env.save(); await wait(200); assert.equal(words()[0], 'one KIM'); assert.match(box(env), /one KIM/);
});

// Every way in one list: a library that checks, the same through an older CLI, one that does not, and one that starts to.
const LIVE = { id: 'tl', type: 'task-list', query: { status: 'open' } };
const KINDS = { 'checks': [{}], 'checks, older CLI': [{ textOnly: true }], 'does not check': [{ older: true }], 'is updated': [{ older: true }, { older: false }], 'is updated, older CLI': [{ older: true, textOnly: true }, { older: false }] };
for (const [name, [first, then]] of Object.entries(KINDS)) test(`written alone in a note with a list of tasks, which change by themselves; the library ${name}: no box, and every word is saved`, async t => {
  Object.assign(lab, first); const env = await open(t, [...NOTE(), LIVE]); let at = 'one';
  for (const word of ['a', 'b', 'c', 'd', 'e']) { if (word === 'c') Object.assign(lab, then); lab.tasks++; type(env, at, ' ' + word); at = word; await env.save(); lab.tasks++; await wait(150); assert.equal(box(env), ''); }
  assert.equal(words3()[0], 'one a b c d e'); assert.deepEqual(lab.library.blocks.at(-1), LIVE);
});
const words3 = () => lab.library.blocks.slice(0, 3).map(plain);
test('an answer is told from rows written by hand by the plain read, and everything else in the block is still a change', () => {
  const holds = (a, b, asks = [{ tl: LIVE.query, c: {} }, { tl: LIVE.query, c: {} }]) => { const known = createKnownBlocks(); known.reset({ title: 'T', blocks: a, asks: asks[0] }); return known.holds({ title: 'T', blocks: b, asks: asks[1] }); }, answer = { id: 'tl', type: 'task-list', snapshot: [{ id: 'x' }] }, other = { ...answer, snapshot: [{ id: 'y' }] }, chart = { id: 'c', type: 'chart', series: [1] };
  assert.deepEqual([holds([LIVE], [answer]), holds([answer], [LIVE]), holds([answer], [other]), holds([{ id: 's', type: 'section', blocks: [LIVE] }], [{ id: 's', type: 'section', blocks: [answer] }]), holds([{ id: 'c', type: 'chart', query: {} }], [chart]), holds([chart], [{ ...chart, series: [2] }])], [true, true, true, true, true, true]);
  assert.deepEqual([holds([LIVE], [{ ...LIVE, query: { status: 'done' } }]), holds([answer], [answer], [{ tl: {} }, { tl: { a: 1 } }]), holds([LIVE], [{ ...answer, title: 'Mine' }]), holds([LIVE], [{ ...answer, type: 'roadmap' }]), holds([answer, chart], [chart, answer])], [false, false, false, false, false]);
  for (const asks of [[null, null], [{ tl: LIVE.query }, null], [null, { tl: LIVE.query }]]) assert.equal(holds([answer], [other], asks), false, 'rows by hand, or a question that became rows');
});
const PIN = title => ({ id: 'tl', type: 'task-list', snapshot: [{ id: 'a', title, status: 'open' }] });
const remove = env => { let at = null, size = 0; env.editor().state.doc.forEach((node, pos) => { if (JSON.stringify(node.attrs).includes('"tl"')) { at = pos; size = node.nodeSize; } }); assert.notEqual(at, null); env.editor().view.dispatch(env.editor().state.tr.delete(at, at + size)); };
for (const [name, kind] of [['checks', {}], ['checks, older CLI', { textOnly: true }], ['does not check', { older: true }]]) for (const still of [true, false]) test(`rows of tasks written by hand, someone changes one, and the list is removed here: asked (${name}, ${still ? 'the same number' : 'a new one'})`, async t => {
  Object.assign(lab, kind); const env = await open(t, [...NOTE(), PIN('Buy milk')]); type(env, 'one', ' a'); await env.save(); await wait(100); lab.library.blocks = [...lab.library.blocks.slice(0, 3), PIN('KIM: call the doctor')]; if (!still) lab.library.rev++;
  remove(env); await env.save(); await wait(200); assert.match(JSON.stringify(lab.library.blocks), /KIM/); assert.match(box(env), /KIM/);
});
test('an update and a read that fails: nobody is told to update the CLI, and it is sent again by itself', async t => {
  lab.older = true; const env = await open(t, NOTE()); type(env, 'one', ' a'); await env.save(); lab.older = false; const real = globalThis.fetch; let bad = false; t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = async (u, o) => { if (o?.method === 'POST') { const r = await real(u, o); bad = r.status === 412; return r; } if (bad && String(u).includes('bpmlView')) { bad = false; return new Response('{}', { status: 503 }); } return real(u, o); };
  type(env, ' a', ' b'); await env.save(); await wait(150); assert.doesNotMatch(box(env), /Update b[p]|Someone else/); await wait(3500); assert.deepEqual([words()[0], box(env)], ['one a b', '']);
});
test('a save without an answer is looked up, and said to wait for Retry when it is not there', async t => {
  const env = await open(t, NOTE()), real = globalThis.fetch; t.after(() => { globalThis.fetch = real; }); globalThis.fetch = async (u, o) => (o?.method === 'POST' ? new Response('', { status: 503 }) : real(u, o));
  type(env, 'one', ' a'); await env.save(); assert.match(box(env), /not known whether this was saved. The note is read/);
  globalThis.fetch = real; await wait(2400); assert.match(box(env), /last words were not on the note.*Press Retry/); assert.equal(words3()[0], 'one'); env.host.querySelector('#conflict [data-act="retry"]').click(); await wait(300); assert.equal(words3()[0], 'one a'); assert.equal(box(env), '');
});
for (const kind of [{}, { textOnly: true }, { older: true }]) for (const still of [true, false]) test(`the choice could not be sent, because the note could not be read: their words are asked about again (${JSON.stringify(kind)}, ${still ? 'the same number' : 'a new one'})`, async t => {
  Object.assign(lab, kind); const env = await open(t, NOTE()); type(env, 'one', ' a'); await env.save(); patched('p3', 'three KIM'); if (!still) lab.library.rev++; type(env, ' a', ' b'); await env.save(); assert.match(box(env), /Someone else/);
  const real = globalThis.fetch; t.after(() => { globalThis.fetch = real; }); globalThis.fetch = (u, o) => (o?.method === 'POST' ? real(u, o) : new Response(JSON.stringify({ error: { code: 'rate_limited', message: 'too many requests' } }), { status: 429 }));
  env.host.querySelector('#conflict [data-act="mine"]').click(); await wait(150); assert.match(box(env), /busy/); globalThis.fetch = real; type(env, 'three', ' MINE'); await env.save(); await wait(200);
  assert.match(plain(lab.library.blocks[2]), /KIM/); if (!/MINE/.test(plain(lab.library.blocks[2]))) assert.match(box(env), /three KIM/);
});
test('a proof is wanted and cannot be had, as with a picture through an older CLI: said, and nobody is blamed', async t => {
  lab.textOnly = true; const env = await open(t, [...NOTE(), { id: 'im', type: 'image', src: 'https://library.invalid/a.png', alt: 'map' }]); type(env, 'one', ' a'); await env.save(); await wait(150);
  assert.match(box(env), /Nobody else has changed the note\. Update b[p]/); assert.doesNotMatch(box(env), /Someone else/); lab.textOnly = false; env.host.querySelector('#conflict [data-act="retry"]').click(); await wait(300); assert.deepEqual([plain(lab.library.blocks[0]), box(env)], ['one a', '']);
});

const ASKING = [{ type: 'task-list', query: {} }, { type: 'chart', query: {} }, { type: 'stat', query: {} }, { type: 'stat', query: { over: 'day' } }, { type: 'heatmap', query: {} }];
for (const block of ASKING) for (const updated of [false, true]) test(`written alone${updated ? ', and the library is updated' : ''}, while what ${JSON.stringify(block)} is filled with changes: no box, and every word is saved`, async t => {
  lab.older = updated; const asking = { id: 'n', ...block }, env = await open(t, [...NOTE(), asking]); let at = 'one';
  for (const word of ['a', 'b', 'c']) { if (word === 'b') lab.older = false; lab.tasks++; type(env, at, ' ' + word); at = word; await env.save(); await wait(150); assert.equal(box(env), ''); }
  assert.equal(words3()[0], 'one a b c'); assert.deepEqual(lab.library.blocks.at(-1), asking);
});
