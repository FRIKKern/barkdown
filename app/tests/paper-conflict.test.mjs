// The box a Paper tab shows when someone else saved the note first, and what a save is
// compared with (renderer/src/paper-conflict.js, renderer/src/tabs/paper.js). The real tab in jsdom, with a canvas stand-in, over the
// real main/barkpark.js and main/paper-connection.js and a small library held in memory behind `fetch`; no server, browser or window.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
const require = createRequire(import.meta.url);
const barkpark = require('../main/barkpark.js'), { createPaperConnection } = require('../main/paper-connection.js');
const dom = new JSDOM('<!doctype html><body><div id="bw-toasts"></div><div id="bw-dialog" hidden></div></body>', { url: 'http://localhost', pretendToBeVisual: true });
for (const name of ['window', 'document', 'HTMLElement', 'customElements', 'CustomEvent', 'Node', 'NodeFilter']) globalThis[name] = dom.window[name];
globalThis.requestAnimationFrame = fn => setTimeout(fn, 0);
globalThis.matchMedia = () => ({ matches: false });
const copied = [];
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async text => { copied.push(text); } } } });

let library, connection;
const marks = [], drafts = [];
const CONFIG = { enabled: true, server: 'https://library.invalid', dataset: 'production', writes: true };
const json = (status, data) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url, { method = 'GET', body } = {}) => {
  const { pathname } = new URL(url);
  if (method === 'GET' && pathname === '/v1/data/doc/production/paper/trip') return library.read();
  if (method === 'POST' && pathname === '/v1/plugins/bulldocs/papers/trip/ops') { const { ops, ifRev } = JSON.parse(body); return library.apply(ops, ifRev); }
  return json(404, { error: { code: 'not_found' } });
};
window.barkdown = {
  paperDrafts: { retain: async (_token, draft) => { drafts.push(structuredClone(draft)); return { key: 'a'.repeat(64) }; }, read: async () => null, markUnsaved: async mark => { marks.push(mark); return true; }, unsaved: async () => null, clearUnsaved: async () => true },
  barkpark: {
    get: async (id, binding, _owner, rebind, shown) => { const r = await connection.read(binding, c => barkpark.getPaper(c, id), false, { rebind, shown }); return { ...r.value, view: { ...r.value.view, mode: 'blocks', bpmlView: 'a'.repeat(64) }, binding: r.binding, recoveryToken: 'token' }; }, // as a Barkpark that checks what a save was made on
    applyOps: (slug, ops, ifRev, binding) => connection.save({ binding, slug, ifRev }, (c, view) => barkpark.applyOps(c, slug, ops, ifRev, view)),
    backlinks: async () => [], history: async () => [], bundle: async () => ({}), onLocalStatus: () => () => {} },
  docs: { paperProposals: async () => [], agentEdit: async () => null },
};
class Canvas extends HTMLElement {
  pending = false;
  connectedCallback() { this.innerHTML = '<div class="ProseMirror" tabindex="0"></div>'; }
  // As the real one: taken down with the tab, it sends nothing more.
  disconnectedCallback() { this.gone = true; }
  hasPendingChanges() { return this.pending; }
  recoverySnapshot() { return { mode: 'rich', blocks: this.blocks }; }
  // Typed and not sent yet; a batch waits for the one before it.
  type(id, value) { this.blocks = this.blocks.map(b => (b.id === id ? para(id, value) : b)); this.typed = [...(this.typed || []), write(id, value)]; this.pending = true; }
  flushPendingChanges() { if (this.typed?.length && !this.sending && !this.gone) { const ops = this.typed; this.typed = []; this.sending = true; this.emit(ops); } }
  acknowledgeOps() { this.sending = false; this.pending = Boolean(this.typed?.length); this.flushPendingChanges(); }
  // As the real editor with the caret in the note: another writer's blocks wait and are not on the screen.
  applyServerBlocks(blocks) { this.waiting = blocks; }
  applyServerBlocksIfIdle(blocks) { this.blocks = blocks; return true; }
  resolveConflictWithServerBlocks(blocks) { this.blocks = blocks; this.pending = false; }
  discardInflightOps() { return true; }
  emit(ops) { this.seq = (this.seq || 0) + 1; this.pending = true; this.dispatchEvent(new CustomEvent('bp-canvas-ops', { detail: { seq: this.seq, ops } })); }
}
customElements.define('bp-paper-canvas', Canvas);
const { createUnsavedWords } = require('../main/paper-unsaved.js');
const { mountPaper } = await import('../renderer/src/tabs/paper.js');
const { createKnownBlocks, blockWords } = await import('../renderer/src/paper-conflict.js');
const { state } = await import('../renderer/src/state.js');
state.settings = { barkpark: { writes: true } };

const para = (id, value, more = {}) => ({ id, type: 'paragraph', content: [{ type: 'text', value }], ...more });
const write = (id, value) => ({ op: 'replace-block', id, block: para(id, value) });
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setTimeout(resolve, 2)); };
// A library that counts saves in `rev`, from 0, and takes a save on the newest one only. Every write gives the row a new `_rev`.
function createLibrary({ rev = 1, blocks = [para('a', 'One'), para('b', 'Two'), para('c', 'Three')] } = {}) {
  let rows = 1;
  const lib = {
    rev, blocks, title: 'Trip', writes: [], reads: 0, echo: true, away: false,
    read() {
      lib.reads++;
      if (lib.away || (!lib.echo && lib.writes.length)) throw new TypeError('fetch failed');
      return json(200, { result: { _id: 'trip', _type: 'paper', _rev: 'row-' + rows, title: lib.title, ...(lib.rev === null ? {} : { rev: lib.rev }), blocks: lib.blocks } });
    },
    put(id, value) { lib.blocks = lib.blocks.map(b => (b.id === id ? para(id, value) : b)); lib.rev = (Number(lib.rev) || 0) + 1; rows++; },
    renew() { lib.rev = null; rows++; },
    apply(ops, ifRev) {
      lib.writes.push({ ops: structuredClone(ops), rev: ifRev });
      if (ifRev !== (lib.rev ?? 0)) return json(412, { error: { code: 'precondition_failed', message: 'ifRev did not match' } });
      for (const op of ops) {
        if (op.op === 'replace-block') lib.blocks = lib.blocks.map(b => (b.id === op.id ? { ...op.block, saved: true } : b));
        if (op.op === 'append-block') lib.blocks = [...lib.blocks, op.block];
        if (op.op === 'remove-block') lib.blocks = lib.blocks.filter(b => b.id !== op.id);
      }
      lib.rev = (lib.rev ?? 0) + 1; rows++;
      return json(200, { ok: true, slug: 'trip', rev: lib.rev, op_count: ops.length });
    },
    text: () => lib.blocks.map(b => b.content[0].value),
  };
  return lib;
}
async function open(t, options) {
  library = createLibrary(options); marks.length = drafts.length = 0;
  connection = createPaperConnection({ config: () => CONFIG, cliScope: async () => [] });
  const host = document.createElement('div'); document.body.append(host);
  const controller = mountPaper({ id: 't', source: 'barkpark', path: ['trip'] }, host, { tabChanged() {}, libraryChanged() {}, userIsEditing() {}, documentChanged() {}, openTarget() {} });
  t.after(() => { controller.destroy(); host.remove(); });
  await settle();
  const box = () => host.querySelector('#conflict .bw-conflict');
  return { library, controller, box, canvas: () => host.querySelector('bp-paper-canvas'), press: async act => { box().querySelector(`[data-act="${act}"]`).click(); await settle(); },
    replaces: () => box()?.querySelector('[data-replaces]')?.textContent ?? null, theirs: () => [...box().querySelectorAll('.bw-paper-theirs p')].map(p => p.textContent) };
}

test('both wrote in the same paragraph: the box says what re-applying replaces, shows it, and copies it', async t => {
  const env = await open(t);
  env.library.put('b', 'Two, by Kim');
  env.canvas().emit([write('b', 'Two, by me')]);
  await settle();
  assert.equal(env.replaces(), 'Re-applying your edit replaces what they wrote in this paragraph.');
  assert.deepEqual(env.theirs(), ['Two, by Kim']);
  const mine = env.box().querySelector('[data-act="mine"]');
  assert.equal(document.getElementById(mine.getAttribute('aria-describedby')).textContent, env.replaces());
  copied.length = 0;
  await env.press('copy');
  assert.deepEqual(copied, ['Two, by Kim']);
  assert.equal(env.box().querySelector('[data-copied]').textContent, 'Copied.');
  assert.deepEqual(env.library.text(), ['One', 'Two, by Kim', 'Three'], 'nothing is written before the choice');
  await env.press('mine');
  assert.deepEqual(env.library.text(), ['One', 'Two, by me', 'Three']);
  assert.equal(env.box(), null);
});

test('several shared paragraphs are counted and named; a paragraph only one of you touched is not', async t => {
  const env = await open(t);
  env.library.put('a', 'One, by Kim'); env.library.put('c', 'Three, by Kim');
  env.canvas().emit([write('a', 'One, by me'), write('b', 'Two, by me'), write('c', 'Three, by me')]);
  await settle();
  assert.equal(env.replaces(), 'Re-applying your edit replaces what they wrote in 2 paragraphs.');
  assert.deepEqual(env.theirs(), ['One, by Kim', 'Three, by Kim']);
  assert.deepEqual([...env.box().querySelectorAll('.bw-sync-side-name')].map(n => n.textContent), ['What they wrote, paragraph 1', 'What they wrote, paragraph 3']);
});

test('a removed paragraph that someone else changed says that it is removed', async t => {
  const env = await open(t);
  env.library.put('b', 'Two, by Kim');
  env.canvas().emit([{ op: 'remove-block', id: 'b' }]);
  await settle();
  assert.equal(env.replaces(), 'Re-applying your edit removes what they wrote in this paragraph.');
});

test('no shared paragraph: the box says nothing about replacing, and both edits are kept', async t => {
  const env = await open(t);
  env.library.put('c', 'Three, by Kim');
  env.canvas().emit([write('b', 'Two, by me')]);
  await settle();
  assert.ok(env.box());
  assert.equal(env.replaces(), null);
  assert.equal(env.box().querySelector('[data-act="copy"]'), null);
  await env.press('mine');
  assert.deepEqual(env.library.text(), ['One', 'Two, by me', 'Three, by Kim']);
});

test('your own earlier save is not shown as someone else’s, also when its answer was never read back', async t => {
  const env = await open(t);
  env.library.echo = false;
  env.canvas().emit([write('b', 'Two, first')]);
  await settle();
  env.library.echo = true;
  env.library.put('c', 'Three, by Kim');
  env.canvas().emit([write('b', 'Two, second')]);
  await settle();
  assert.ok(env.box());
  assert.equal(env.replaces(), null);
});

const run = value => [{ type: 'text', value }];
const nested = value => ({ id: 'n', type: 'list', ordered: false, items: [{ content: run('Pack'), children: [{ type: 'list', ordered: false, items: [{ content: run(value) }] }] }] });
const table = value => ({ id: 'n', type: 'table', head: [run('A')], rows: [[{ content: run(value), align: 'left' }], [{ content: run('9'), align: 'right' }]] });
const picture = more => ({ id: 'n', type: 'image', src: 'https://e.invalid/a.png', alt: 'A tent', ...more });

test('a list in several levels and a table are shown in the box with their words', async t => {
  for (const make of [nested, table]) {
    const env = await open(t, { blocks: [para('a', 'One'), make('tent')] });
    env.library.blocks = [env.library.blocks[0], make('tent, by Kim')]; env.library.put('a', 'One');
    env.canvas().emit([{ op: 'replace-block', id: 'n', block: make('tent, by me') }]);
    await settle();
    assert.equal(env.theirs().length, 1);
    assert.match(env.theirs()[0], /tent, by Kim/);
  }
});

test('writing on in a list or a table that someone else saved in meanwhile: the box shows their words first', async t => {
  for (const make of [nested, table]) {
    const env = await open(t, { blocks: [para('a', 'One'), make('tent')] }), apply = env.library.apply, mine = value => [{ op: 'replace-block', id: 'n', block: make(value) }];
    env.canvas().applyServerBlocksIfIdle = () => false;
    env.library.apply = (...args) => { env.library.apply = apply; const answer = apply(...args); env.library.blocks = [env.library.blocks[0], make('tent, by Kim')]; env.library.put('a', 'One'); return answer; };
    env.canvas().emit(mine('tent, by me')); await settle();
    env.canvas().emit(mine('tent, by me again')); await settle();
    assert.match(env.theirs()[0], /tent, by Kim/);
    assert.match(JSON.stringify(env.library.blocks), /by Kim/);
  }
});

test('what someone else changed in a block you saved is seen in every kind of block', () => {
  const pairs = [[nested('one'), nested('one, by Kim')], [table('one'), table('one, by Kim')], [picture(), picture({ src: 'https://e.invalid/b.png' })], [picture(), picture({ alt: 'A canoe' })], [picture(), picture({ caption: 'By Kim' })],
    [{ id: 'n', type: 'list', items: [{ content: run('one'), checked: false }] }, { id: 'n', type: 'list', items: [{ content: run('one'), checked: true }] }]];
  for (const [mine, theirs] of pairs) {
    const known = createKnownBlocks(), ops = [{ op: 'replace-block', id: 'n', block: mine }];
    known.reset({ blocks: [mine] }); known.saved(ops);
    assert.deepEqual(known.shared(ops, [{ ...mine, saved: true }]), [], 'fields the library adds are not someone else');
    assert.equal(known.shared(ops, [theirs]).length, 1, JSON.stringify(theirs));
  }
});

test('formatting, a changed anchor, a zero, a tick and a number in a chart are seen as well; an empty field is not a change', () => {
  const inline = node => ({ id: 'n', type: 'paragraph', content: [node] }), chart = y => ({ id: 'n', type: 'chart', series: [{ label: 'S', points: [{ x: 1, y }] }] });
  const seen = (mine, theirs) => { const known = createKnownBlocks(), ops = [{ op: 'replace-block', id: 'n', block: mine }]; known.reset({ blocks: [mine] }); known.saved(ops); return known.shared(ops, [theirs]).length; };
  for (const [mine, theirs] of [
    [inline(run('Tent')[0]), inline({ type: 'highlight', children: run('Tent') })], [inline(run('Tent')[0]), inline({ ...run('Tent')[0], marks: [{ type: 'highlight' }] })],
    [inline({ type: 'blockref', target: 'plan', anchor: 'mine' }), inline({ type: 'blockref', target: 'plan', anchor: 'kims' })], [inline({ type: 'valueref', target: 't', field: 'title' }), inline({ type: 'valueref', target: 't', field: 'status' })],
    [{ id: 'n', type: 'stat', value: 5 }, { id: 'n', type: 'stat', value: 0 }], [{ id: 'n', type: 'stat', label: 'x' }, { id: 'n', type: 'stat', label: 'x', value: 0 }],
    [{ id: 'n', type: 'table', rows: [[0]] }, { id: 'n', type: 'table', rows: [['']] }], [{ id: 'n', type: 'table', rows: [[true]] }, { id: 'n', type: 'table', rows: [[false]] }], [{ id: 'n', type: 'field-boolean', value: true }, { id: 'n', type: 'field-boolean', value: false }],
    [chart(2), chart(3)], [chart(2), chart(0)], [{ id: 'n', type: 'gauge-list', rows: [{ label: 'a', max: 9 }] }, { id: 'n', type: 'gauge-list', rows: [{ label: 'a', max: 10 }] }],
    [{ id: 'n', type: 'blockquote', content: run('Hi'), cite: 'Kim' }, { id: 'n', type: 'blockquote', content: run('Hi') }],
  ]) { assert.equal(seen(mine, theirs), 1, JSON.stringify(theirs)); assert.equal(seen(theirs, mine), 1, JSON.stringify(mine)); }
  // The same words in another place.
  const cells = (...row) => ({ id: 'n', type: 'table', rows: [row] }), mark = (...children) => ({ type: 'highlight', children }), strong = { type: 'strong', children: run('now') };
  const columns = (...lists) => ({ id: 'n', type: 'columns', columns: lists.map(list => list.map(id => para(id, id))) }), list = items => ({ id: 'n', type: 'list', items });
  for (const [mine, theirs] of [
    [cells('Kari', '5', ''), cells('Kari', '', '5')], [cells(run('Kari'), run('5'), []), cells(run('Kari'), [], run('5'))], [cells({ text: 'Kari' }, { text: '5' }, { text: '' }), cells({ text: 'Kari' }, { text: '' }, { text: '5' })],
    [{ id: 'n', type: 'table', rows: [['a'], ['']] }, { id: 'n', type: 'table', rows: [[''], ['a']] }], [columns(['a', 'b'], ['c']), columns(['a'], ['b', 'c'])],
    [{ id: 'n', type: 'paragraph', content: [mark(...run('important '), strong)] }, { id: 'n', type: 'paragraph', content: [...run('important '), mark(strong)] }],
    [list([{ content: run('a'), children: [list([{ content: run('b') }])] }]), list([{ content: run('a') }, { content: run('b') }])],
    [{ id: 'n', type: 'localizedText', value: { nb: 'Hei' } }, { id: 'n', type: 'localizedText', value: { en: 'Hei' } }],
  ]) { assert.equal(seen(mine, theirs), 1, JSON.stringify(theirs)); assert.equal(seen(theirs, mine), 1, JSON.stringify(mine)); }
  // What the library adds by itself, and another way to say nothing, are no change.
  for (const more of [{ saved: true }, { cols: [{ width: 120 }, {}] }, { caption: '' }, { rows: [['Kari', '5', null]] }]) assert.equal(seen(cells('Kari', '5', ''), { ...cells('Kari', '5', ''), ...more }), 0, JSON.stringify(more));
  for (const empty of [null, '']) assert.equal(seen({ id: 'n', type: 'stat', label: 'x' }, { id: 'n', type: 'stat', label: 'x', value: empty }), 0);
  assert.ok(!blockWords(inline({ type: 'highlight', children: run('Tent') })).includes('highlight'), 'the box shows words, not types');
});

test('an older form that Barkpark writes anew is no change; other words in it are', () => {
  const table = (head, rows) => ({ id: 'n', type: 'table', head, rows }), list = items => ({ id: 'n', type: 'list', items }), box = more => ({ id: 'n', type: 'callout', title: 'T', ...more });
  // The block as it was, as Barkpark saves it, and with someone else's change. `mine`: this tab has saved the block too.
  const seen = (before, now, mine) => { const known = createKnownBlocks(), ops = [{ op: 'patch-block', id: 'n', patch: {} }]; known.reset({ blocks: [before] }); if (mine) known.saved(ops); return [known.shared(ops, [now]).length, known.holds({ blocks: [now] })]; };
  for (const [before, now, ...theirs] of [
    [table(['A', 'B'], [['Kari', '']]), table([run('A'), run('B')], [[run('Kari'), run('')]]), table([run('A'), run('B')], [[run(''), run('Kari')]]), table([run('A'), run('B')], [[run('Kari'), run('5')]])],
    [table([{ text: 'A' }], [[{ text: 'Kari' }]]), table([run('A')], [[run('Kari')]]), table([run('A')], [[run('Kari, by Kim')]])],
    [table([run('A')], [{ cells: ['Kari', { text: '5' }] }]), table([run('A')], [[run('Kari'), run('5')]]), table([run('A')], [[run('5'), run('Kari')]])],
    [list(['Kari', 5, null]), list([run('Kari'), run('5'), []]), list([run('Kari'), run('6'), []]), list([run('Kari'), [], run('5')])],
    [list([{ text: 'Kari' }]), list([run('Kari')]), list([{ content: run('Kari'), checked: true }])],
    [box({ text: 'Kari' }), box({ content: run('Kari') }), box({ content: run('Kari, by Kim') }), box({ text: 'Kari, by Kim' })],
    [{ id: 'n', type: 'paragraph', content: [{ type: 'text', text: 'Kari' }] }, para('n', 'Kari'), para('n', 'Kim')],
  ]) for (const mine of [false, true]) {
    assert.deepEqual(seen(before, now, mine), [0, true], JSON.stringify(now));
    for (const other of theirs) { assert.deepEqual(seen(before, other, mine), [1, false], JSON.stringify(other)); assert.deepEqual(seen(now, other, mine), [1, false], JSON.stringify(other)); }
  }
});

test('their words are shown as text, never as markup', async t => {
  const env = await open(t);
  env.library.put('b', '<img src=x onerror=alert(1)>');
  env.canvas().emit([write('b', 'Mine')]);
  await settle();
  assert.equal(env.box().querySelector('img'), null);
  assert.match(env.theirs()[0], /<img src=x/);
});

test('a new note is saved on revision 0, and then on 1', async t => {
  const env = await open(t, { rev: null });
  env.canvas().emit([write('b', 'Two, by me')]);
  await settle();
  assert.equal(env.box(), null);
  assert.deepEqual(env.library.text(), ['One', 'Two, by me', 'Three']);
  env.canvas().emit([write('b', 'Two, again')]);
  await settle();
  assert.deepEqual(env.library.writes.map(w => w.rev), [0, 1]);
});

const asksFirst = async env => {
  assert.equal(env.replaces(), 'Re-applying your edit replaces what they wrote in this paragraph.');
  assert.deepEqual(env.theirs(), ['Two, by Kim']);
  assert.doesNotMatch(env.box().textContent, /null|undefined/);
  assert.equal(env.controller.isDirty(), true, 'the edit is kept');
  assert.deepEqual(env.library.text(), ['One', 'Two, by Kim', 'Three'], 'their words are still there');
  await env.press('mine');
  assert.deepEqual(env.library.text(), ['One', 'Two, by me', 'Three']);
  assert.equal(env.box(), null);
};

test('a new note that holds other words now asks first', async t => {
  const env = await open(t, { rev: null });
  env.library.put('b', 'Two, by Kim');
  env.canvas().emit([write('b', 'Two, by me')]);
  await settle();
  assert.deepEqual(env.library.writes, [], 'nothing is sent');
  await asksFirst(env);
});

test('a new note whose save is refused asks as well', async t => {
  const env = await open(t, { rev: null });
  const apply = env.library.apply;
  env.library.apply = (...args) => { env.library.apply = apply; env.library.put('b', 'Two, by Kim'); return apply(...args); };
  env.canvas().emit([write('b', 'Two, by me')]);
  await settle();
  assert.deepEqual(env.library.writes.map(w => w.rev), [0]);
  await asksFirst(env);
});

test('a note read a while ago: with other words it asks', async t => {
  let clock = Date.now();
  t.mock.method(Date, 'now', () => clock);
  const env = await open(t);
  env.library.renew();
  env.library.put('b', 'Two, by Kim');
  assert.equal(env.library.rev, 1);
  clock += 60_000;
  env.canvas().emit([write('b', 'Two, by me')]);
  await settle();
  assert.deepEqual(env.library.writes, []);
  await asksFirst(env);
});

test('a note read a while ago: with the same words it goes through', async t => {
  let clock = Date.now();
  t.mock.method(Date, 'now', () => clock);
  const env = await open(t, { rev: 5 });
  env.library.renew();
  clock += 60_000;
  env.canvas().emit([write('b', 'Two, by me')]);
  await settle();
  assert.equal(env.box(), null);
  assert.deepEqual(env.library.writes.map(w => w.rev), [0]);
});

test('typing on does not read the note again before every save', async t => {
  const env = await open(t);
  const reads = env.library.reads;
  for (const text of ['Two, a', 'Two, ab', 'Two, abc']) { env.canvas().emit([write('b', text)]); await settle(); }
  assert.equal(env.library.reads - reads, 3, 'only the read back after each save');
});

for (const [name, change, said] of [
  ['the number cannot be read', lib => { lib.rev = 'seven'; }, /could not read which version of this note the library has, so your changes were not saved\. They stay here/],
  ['the note cannot be read again', lib => { lib.away = true; }, /Could not save/],
]) test(`${name}: nothing is sent, the box says why, and the words stay`, async t => {
  const env = await open(t, { rev: null });
  change(env.library);
  env.canvas().emit([write('b', 'Two, by me')]);
  await settle();
  assert.deepEqual(env.library.writes, []);
  assert.match(env.box().textContent, said);
  assert.equal(env.controller.isDirty(), true);
});

test('the words decide, not the row: other blocks in the same row ask first', async t => {
  let clock = Date.now();
  t.mock.method(Date, 'now', () => clock);
  for (const rev of [null, 1]) {
    const env = await open(t, { rev });
    env.library.blocks = env.library.blocks.map(b => (b.id === 'b' ? para('b', 'Two, by Kim') : b));
    clock += 60_000;
    env.canvas().emit([write('b', 'Two, by me')]);
    await settle();
    assert.deepEqual(env.library.writes, []);
    await asksFirst(env);
  }
});

for (const rev of [null, 1]) test(`a choice counts for one try: after a failed save the box comes back with all this edit touches (revision ${rev ?? 0})`, async t => {
  const env = await open(t, { rev });
  env.library.put('c', 'Three, by Kim');
  env.canvas().emit([write('b', 'Two, by me')]);
  await settle();
  const { apply } = env.library;
  env.library.apply = () => json(503, { error: { code: 'unavailable' } });
  await env.press('mine');
  assert.match(env.box().textContent, /Could not save/);
  env.library.apply = apply;
  env.canvas().emit([write('b', 'Two, by me'), write('c', 'Three, by me')]);
  await settle();
  assert.equal(env.replaces(), 'Re-applying your edit replaces what they wrote in this paragraph.');
  assert.deepEqual(env.theirs(), ['Three, by Kim']);
  assert.deepEqual(env.library.text(), ['One', 'Two', 'Three, by Kim']);
  await env.press('mine');
  assert.deepEqual(env.library.text(), ['One', 'Two, by me', 'Three, by me']);
});

test('after a saved choice the editor shows what the others wrote', async t => {
  const env = await open(t);
  env.library.put('c', 'Three, by Kim');
  env.canvas().emit([write('b', 'Two, by me')]);
  await settle();
  await env.press('mine');
  assert.deepEqual(env.canvas().blocks.map(b => b.content[0].value), ['One', 'Two, by me', 'Three, by Kim']);
});

for (const [name, hold] of [
  ['it could not be read back', env => { const { apply } = env.library; env.library.apply = (...args) => { env.library.apply = apply; const answer = apply(...args); env.library.away = true; return answer; }; }],
  ['typing went on', env => { const canvas = env.canvas(); canvas.acknowledgeOps = () => { delete canvas.acknowledgeOps; }; }],
]) test(`a saved choice the editor does not show yet, because ${name}: their paragraph is shown before it is written on`, async t => {
  const env = await open(t);
  env.library.put('c', 'Three, by Kim');
  env.canvas().emit([write('b', 'Two, by me')]);
  await settle();
  hold(env);
  await env.press('mine');
  env.library.away = false;
  assert.deepEqual(env.library.text(), ['One', 'Two, by me', 'Three, by Kim']);
  assert.deepEqual(env.canvas().blocks.map(b => b.content[0].value), ['One', 'Two', 'Three']);
  env.canvas().emit([write('c', 'Three, by me')]);
  await settle();
  assert.deepEqual(env.theirs(), ['Three, by Kim']);
  assert.deepEqual(env.library.text(), ['One', 'Two, by me', 'Three, by Kim']);
  // An edit elsewhere is saved, and brings their paragraph to the editor.
  env.canvas().emit([write('a', 'One, by me')]);
  await settle();
  assert.deepEqual(env.library.text(), ['One, by me', 'Two, by me', 'Three, by Kim']);
  assert.deepEqual(env.canvas().blocks.map(b => b.content[0].value), env.library.text());
});

test('someone writes again after the choice: the box comes back with their newest words', async t => {
  const env = await open(t);
  env.library.put('b', 'Two, by Kim');
  env.canvas().emit([write('b', 'Two, by me')]);
  await settle();
  env.library.put('b', 'Two, by Kim again');
  await env.press('mine');
  assert.equal(env.replaces(), 'Re-applying your edit replaces what they wrote in this paragraph.');
  assert.deepEqual(env.theirs(), ['Two, by Kim again']);
  await env.press('mine');
  assert.deepEqual(env.library.text(), ['One', 'Two, by me', 'Three']);
});

test('words that could not be saved without a revision are kept and marked, and the note can close', async t => {
  const env = await open(t, { rev: null });
  env.library.rev = 'seven';
  env.canvas().emit([write('b', 'Two, by me')]);
  await settle();
  assert.deepEqual(marks.map(m => [m.id, m.blocks[1].content]), [['trip', para('b', 'Two').content]]);
  assert.equal(env.box().querySelector('[data-kept]').hidden, false, 'the box says they are kept');
  const settled = await env.controller.settle({ timeoutMs: 0 });
  assert.deepEqual([settled.saved, settled.kept], [false, true]);
});

// Taken before the tab opens; `skew` moves the clock later.
const clock = t => { const now = Date.now, time = { skew: 0 }; t.mock.method(Date, 'now', () => now() + time.skew); return time; };

// Someone else saves after this tab's save and before it is read back.
for (const same of [false, true]) for (const later of [0, 60_000]) test(`words saved right after yours are on the screen before you write on (case ${same ? 2 : 1}, ${later / 1000} s later)`, async t => {
  const time = clock(t), env = await open(t), apply = env.library.apply;
  env.library.apply = (...args) => { env.library.apply = apply; const answer = apply(...args); if (same) env.library.rev--; env.library.put('b', 'Two, by Kim'); return answer; };
  env.canvas().emit([write('a', 'One, by me')]);
  await settle();
  assert.deepEqual(env.canvas().blocks[1], para('b', 'Two, by Kim'), 'shown, not waiting');
  time.skew = later;
  env.canvas().emit([write('b', 'Two, by Kim and me')]);
  await settle();
  assert.equal(env.box(), null);
  assert.deepEqual(env.library.text(), ['One, by me', 'Two, by Kim and me', 'Three']);
});

test('words saved right after yours that the editor cannot take yet: the box shows them before anything is replaced', async t => {
  const env = await open(t), apply = env.library.apply;
  env.canvas().applyServerBlocksIfIdle = () => false;
  env.library.apply = (...args) => { env.library.apply = apply; const answer = apply(...args); env.library.put('b', 'Two, by Kim'); return answer; };
  env.canvas().emit([write('a', 'One, by me')]);
  await settle();
  env.canvas().emit([write('b', 'Two, by me')]);
  await settle();
  assert.deepEqual(env.theirs(), ['Two, by Kim']);
  assert.equal(env.library.text()[1], 'Two, by Kim');
  await env.press('mine');
  assert.equal(env.library.text()[1], 'Two, by me');
});

test('a save that was not read back is compared with the note as well, a while later', async t => {
  const time = clock(t), env = await open(t);
  env.library.echo = false;
  env.canvas().emit([write('a', 'One, by me')]);
  await settle();
  env.library.echo = true; env.library.rev = 1; env.library.put('b', 'Two, by Kim');
  time.skew = 60_000;
  env.canvas().emit([write('b', 'Two, by me')]);
  await settle();
  assert.deepEqual(env.theirs(), ['Two, by Kim']);
  assert.equal(env.library.text()[1], 'Two, by Kim');
});

// A mark is what the next opening of the note finds: the words that are kept, and where the note was without them.
const foundNext = env => { let saved = null; const words = createUnsavedWords({ store: { readJson: () => saved, writeJson: (_name, value) => { saved = value; } }, profileId: 'p', readDraft: () => ({ content: { documentId: 'trip' }, retainedAt: 'now' }) }); for (const mark of marks) words.mark(mark); return words.find({ id: 'trip', paperOwner: null }); };
const close = async env => { env.controller.destroy(); await settle(); };

for (const later of [0, 60_000]) test(`the last words are sent when the tab closes (${later / 1000} s after the note was read)`, async t => {
  const time = clock(t), env = await open(t);
  time.skew = later;
  env.canvas().type('b', 'Two, last words');
  await close(env);
  assert.equal(env.library.text()[1], 'Two, last words');
  assert.equal(marks.length, 0, 'nothing is left to keep');
});

test('a new paragraph just before the tab closes: all of it is saved, and nothing says otherwise', async t => {
  const env = await open(t, { blocks: [para('a', 'One'), para('b', 'Two'), para('c', 'Three', { fieldName: 'end' })] }), canvas = env.canvas(), added = para(undefined, 'Four, last words');
  // As the real editor: the new block goes out with one id and is in the draft with another, and a field it does not know is left out.
  canvas.pending = true; canvas.blocks = [...canvas.blocks.map(({ fieldName, ...b }) => b), { ...added, id: 'draft-id' }];
  canvas.flushPendingChanges = () => canvas.emit([{ op: 'append-block', block: { ...added, id: 'sent-id' } }]);
  await close(env);
  assert.equal(env.library.text()[3], 'Four, last words');
  assert.deepEqual([marks.length, drafts.length], [0, 0]);
});

test('typed during a save, then the tab closes: what the save did not hold is kept and found again', async t => {
  const env = await open(t), post = globalThis.fetch; let go; const gate = new Promise(resolve => { go = resolve; });
  globalThis.fetch = async (url, options) => { if (options?.method === 'POST') await gate; return post(url, options); };
  t.after(() => { globalThis.fetch = post; });
  const canvas = env.canvas();
  canvas.type('a', 'One, first'); canvas.flushPendingChanges(); canvas.type('b', 'Two, last words');
  await close(env); go(); await settle();
  assert.deepEqual(env.library.text(), ['One, first', 'Two', 'Three']);
  assert.match(JSON.stringify(drafts.at(-1)), /Two, last words/);
  assert.ok(foundNext(env));
  env.library.put('c', 'Three, by Kim');
  assert.ok(foundNext(env), 'also when someone else saves before the note is opened again');
});

test('typed in a list, a table or a picture during a save, then the tab closes: it is kept and found again', async t => {
  for (const [before, after] of [[nested('one'), nested('one, last')], [table('one'), table('one, last')], [picture(), picture({ src: 'https://e.invalid/last.png' })]]) {
    const env = await open(t, { blocks: [para('a', 'One'), before] }), post = globalThis.fetch, canvas = env.canvas(); let go; const gate = new Promise(resolve => { go = resolve; });
    globalThis.fetch = async (url, options) => { if (options?.method === 'POST') await gate; return post(url, options); };
    canvas.type('a', 'One, first'); canvas.flushPendingChanges();
    canvas.blocks = [canvas.blocks[0], after]; canvas.typed = [{ op: 'replace-block', id: 'n', block: after }]; canvas.pending = true;
    await close(env); go(); await settle(); globalThis.fetch = post;
    assert.match(JSON.stringify(drafts.at(-1)), /last/);
    assert.ok(foundNext(env));
  }
});

test('typed during a save at a lower revision than the one that was open, then the tab closes: it is found again', async t => {
  const time = clock(t), env = await open(t, { rev: 5 }), post = globalThis.fetch, canvas = env.canvas(); let go; const gate = new Promise(resolve => { go = resolve; });
  env.library.rev = 1; time.skew = 60_000;
  globalThis.fetch = async (url, options) => { if (options?.method === 'POST') await gate; return post(url, options); };
  t.after(() => { globalThis.fetch = post; });
  canvas.type('a', 'One, first'); canvas.flushPendingChanges(); canvas.type('b', 'Two, last words');
  await close(env); go(); await settle();
  assert.equal(env.library.text()[0], 'One, first');
  assert.ok(foundNext(env));
});

test('the tab closes with the box open: the words are kept and found again', async t => {
  const env = await open(t), canvas = env.canvas();
  env.library.put('b', 'Two, by Kim');
  canvas.type('b', 'Two, last words'); canvas.flushPendingChanges();
  await settle();
  assert.ok(env.box());
  await close(env);
  assert.equal(env.library.text()[1], 'Two, by Kim');
  assert.match(JSON.stringify(drafts.at(-1)), /Two, last words/);
  assert.ok(foundNext(env));
});

for (const later of [0, 60_000]) test(`last words the note cannot take when the tab closes are kept and found again (${later / 1000} s after the note was read)`, async t => {
  const time = clock(t), env = await open(t);
  env.library.put('b', 'Two, by Kim');
  time.skew = later;
  env.canvas().type('b', 'Two, last words');
  await close(env);
  assert.equal(env.library.text()[1], 'Two, by Kim');
  assert.match(JSON.stringify(drafts.at(-1)), /Two, last words/);
  assert.ok(foundNext(env));
});

test('a tab without unsaved words closes without keeping anything', async t => {
  const env = await open(t), canvas = env.canvas();
  canvas.type('b', 'Two, by me'); canvas.flushPendingChanges();
  await settle();
  await close(env);
  assert.equal(env.library.text()[1], 'Two, by me');
  assert.deepEqual([marks.length, drafts.length], [0, 0]);
});
