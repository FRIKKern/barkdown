// A save whose answer is lost, in every way it can be: the tab reads the note before it sends, asks or says "Saved". The real tab,
// editor and request (lib/paper-tab.mjs), directly and through the CLI.
import test from 'node:test';
import assert from 'node:assert/strict';
import { lab, open, wait } from './lib/paper-tab.mjs';
// The tab looks two seconds after the save failed; here that is 300 ms.
const later = globalThis.setTimeout; globalThis.setTimeout = (run, ms, ...rest) => later(run, ms === 2000 ? 300 : ms, ...rest);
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
const split = env => { const ed = env.editor(); ed.commands.setTextSelection(ed.state.doc.content.size - 1); ed.commands.splitBlock(); ed.commands.insertContent('NEW'); };
const reply = (status, body, type = 'application/json') => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': type } });
const cut = failure => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"ok":tr')); }, pull(c) { c.error(failure()); } }), { headers: { 'content-type': 'application/json' } });
// All of them directly on a library that checks and through the CLI on one that does not; every fifth on the other two.
const LOST = [
  ['the time limit', () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); }],
  ['the time limit, in the middle of the answer', () => cut(() => new DOMException('The operation was aborted due to timeout', 'TimeoutError'))],
  ['an answer that is cut', () => cut(() => new TypeError('terminated', { cause: new Error('other side closed') }))],
  ['no connection', () => { throw new TypeError('fetch failed', { cause: Object.assign(new Error('reset'), { code: 'ECONNRESET' }) }); }],
  ['a 502 that is no JSON', () => reply(502, '<html>Bad gateway</html>', 'text/html')],
  ['a 500 with words and no code', () => reply(500, { error: { message: 'Internal server error' } })],
  ['a 504 with nothing in it', () => reply(504, '')],
  ['a 408', () => reply(408, {})],
  ['a 500 with a code', () => reply(500, { error: { code: 'internal_error', message: 'Something went wrong' } })],
  ['a 503 with a code', () => reply(503, { error: { code: 'unavailable', message: 'Try later' } })],
  ['a sign-in page', () => reply(200, '<html>Login</html>', 'text/html')],
  ['half an answer that ends well', () => reply(200, '{"ok":tr')],
  ['an answer without the number of changes', () => reply(200, { ok: true, rev: 2 })],
];
// The first save gets `answer`; it lands first if `landed`.
const answers = (t, answer, landed) => { const real = globalThis.fetch, seen = { posts: 0 }; t.after(() => { globalThis.fetch = real; }); globalThis.fetch = async (u, r) => { if (r?.method !== 'POST' || seen.posts++) return real(u, r); if (landed) assert.ok((await real(u, r)).ok); return answer(); }; return seen; };
for (const [kind, set] of [['checks', {}], ['does not check', { older: true }], ['through the CLI', { cli: true }], ['through the CLI, does not check', { cli: true, older: true }]]) for (const [what, answer] of LOST.filter((_, i) => !set.cli === !set.older || i % 5 === 0)) {
  test(`${what}, the save landed, the words are taken out again, then Retry: "Saved" is true (${kind})`, async t => {
    Object.assign(lab, set); const env = await open(t, NOTE()); answers(t, answer, true); type(env, 'one', ' MINE'); await flush(env); assert.equal(lib()[1], 'one MINE'); assert.doesNotMatch(state(env), /Saved/);
    untype(env, ' MINE'); await flush(env, 40); env.host.querySelector('#conflict [data-act="retry"]')?.click(); await wait(400);
    assert.equal(box(env), ''); assert.match(state(env), /Saved/); assert.deepEqual(lib(), ['Trip', 'one', 'two', 'three']); assert.ok(env.controller.canClose());
  });
  test(`${what}, the save landed, and more is written: no box, and each word there once (${kind})`, async t => {
    Object.assign(lab, set); const env = await open(t, NOTE()); answers(t, answer, true); type(env, 'one', ' MINE'); split(env); await flush(env, 20); type(env, 'one MINE', ' MORE'); type(env, 'NEW', 'ER'); await flush(env); assert.doesNotMatch(box(env), /Someone else/);
    await wait(600); assert.equal(box(env), ''); assert.match(state(env), /Saved/); assert.deepEqual(lib(), ['Trip', 'one MINE MORE', 'two', 'three', 'NEWER']);
  });
  test(`${what}, and the save did not land: said, not sent unasked, and sent once at Retry (${kind})`, async t => {
    Object.assign(lab, set); const env = await open(t, NOTE()), seen = answers(t, answer, false); split(env); await flush(env); assert.match(box(env), /not known whether/); await wait(600);
    assert.equal(seen.posts, 1); assert.match(box(env), /last words were not on the note/); assert.doesNotMatch(state(env), /Saved/); press(env, 'retry'); await wait(300);
    assert.equal(seen.posts, 2); assert.equal(box(env), ''); assert.match(state(env), /Saved/); assert.deepEqual(lib(), ['Trip', 'one', 'two', 'three', 'NEW']);
  });
  test(`${what}, the save did not land, and more is written: sent, once (${kind})`, async t => {
    Object.assign(lab, set); const env = await open(t, NOTE()); answers(t, answer, false); split(env); await flush(env); type(env, 'NEW', 'ER'); await flush(env); await wait(600);
    assert.equal(box(env), ''); assert.match(state(env), /Saved/); assert.deepEqual(lib(), ['Trip', 'one', 'two', 'three', 'NEWER']);
  });
  for (const pressed of [false, true]) test(`${what}, the save landed, and someone takes the words out before the look${pressed ? ' at Retry' : ''}: asked (${kind})`, async t => {
    Object.assign(lab, set); const env = await open(t, NOTE()); let post = 0; const real = globalThis.fetch; t.after(() => { globalThis.fetch = real; });
    globalThis.fetch = async (u, r) => { if (r?.method !== 'POST' || post++) return real(u, r); await real(u, r); other('p1', 'one'); return answer(); };
    type(env, 'one', ' MINE'); await flush(env); if (pressed) press(env, 'retry'); await wait(pressed ? 400 : 600);
    assert.match(box(env), /Someone else/); assert.equal(lib()[1], 'one'); assert.equal(post, 1); press(env, 'mine'); await wait(300); assert.equal(lib()[1], 'one MINE'); assert.equal(box(env), ''); assert.match(state(env), /Saved/);
  });
}
for (const [what, answer] of [['too many requests', () => reply(429, { error: { code: 'rate_limited', message: 'busy' } })], ['a refusal', () => reply(422, { error: { code: 'invalid', message: 'No.' } })]]) test(`${what} is an answer: nothing is looked up`, async t => {
  const env = await open(t, NOTE()), seen = answers(t, answer, false); type(env, 'one', ' MINE'); await flush(env); assert.doesNotMatch(box(env), /not known whether/); assert.equal(seen.posts, 1); press(env, 'retry'); await wait(300); assert.equal(lib()[1], 'one MINE'); assert.match(state(env), /Saved/);
});
// An older CLI gives no status, so a refusal it names can be one this app does not know: the note is read, and the reason stays.
test('a refusal through the CLI that is not known: what the library said is still there after the look', async t => {
  lab.cli = true; const env = await open(t, NOTE()), seen = answers(t, () => reply(409, { error: { code: 'block_locked', message: 'This block is locked.' } }), false); type(env, 'one', ' MINE'); await flush(env);
  assert.match(box(env), /This block is locked\./); await wait(600); assert.match(box(env), /This block is locked\. Your last words were not on the note/); assert.equal(seen.posts, 1); assert.equal(lib()[1], 'one');
});
// The library had not finished the save when the note was read, and finishes it after that.
for (const out of [false, true]) for (const older of [false, true]) test(`the save lands after the look${out ? ', and the words are taken out again' : ''}, then Retry: there once, and "Saved" is what the screen shows (${older ? 'does not check' : 'checks'})`, async t => {
  lab.older = older; const env = await open(t, NOTE()), real = globalThis.fetch; let finish; t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = async (u, r) => { if (r?.method !== 'POST' || finish) return real(u, r); finish = () => real(u, r); return reply(504, ''); };
  type(env, 'one', ' MINE'); split(env); await flush(env); await wait(600); assert.match(box(env), /last words were not on the note/); assert.ok((await finish()).ok); assert.deepEqual(lib(), ['Trip', 'one MINE', 'two', 'three', 'NEW']);
  if (out) { untype(env, ' MINE'); await flush(env); await wait(300); if (/Someone else/.test(box(env))) { assert.doesNotMatch(state(env), /Saved/); return; } }
  env.host.querySelector('#conflict [data-act="retry"]')?.click(); await wait(500); assert.equal(box(env), ''); assert.match(state(env), /Saved/); assert.deepEqual(lib(), ['Trip', 'one MINE', 'two', 'three', 'NEW']);
  assert.match(env.editor().getText(), /one MINE/); // a word taken out in between is shown again: README, known rests
});
