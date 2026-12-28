// What counts as someone else's change (renderer/src/paper-conflict.js), over random pairs of notes: two that say something
// different bring the box, also when each is stored in an older form, and two that say the same never do. Then the whole tab.
import test from 'node:test';
import assert from 'node:assert/strict';
import { lab, open, wait } from './lib/paper-tab.mjs';
import { createKnownBlocks } from '../renderer/src/paper-conflict.js';
let seed = 7; const rnd = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
const pick = a => a[rnd(a.length)], txt = v => ({ type: 'text', value: v });
const PAIRS = 1500;
// A model of what stands where; the forms are ways to store it. Two models that differ must bring the box, in every pair of forms.
const inl = c => (c.w === '' ? [] : [c.m ? { type: c.m, children: [txt(c.w)] } : txt(c.w)]);
const old = c => c.m ? pick([inl(c), { content: inl(c) }]) : c.w === '' ? pick([[], null]) : pick([c.w, inl(c), { content: inl(c) }, { text: c.w }, [{ type: 'text', text: c.w }], ...(/^\d+$/.test(c.w) ? [Number(c.w)] : [])]);
const cell = () => ({ w: pick(['', '5', '6', 'Kari', 'Ola', '0']), m: pick([null, null, null, 'strong', 'highlight', 'underline']) });
const clean = c => (c.w === '' ? { w: '', m: null } : c);
const KIND = {
  table: { make: () => Array.from({ length: 3 }, () => Array.from({ length: 3 }, () => clean(cell()))), form: m => ({ type: 'table', head: m[0].map(old), rows: m.slice(1).map(r => pick([r.map(old), { cells: r.map(old) }])) }) },
  headless: { make: () => Array.from({ length: 2 }, () => Array.from({ length: 3 }, () => clean(cell()))), form: m => ({ type: 'table', rows: m.map(r => pick([r.map(old), { cells: r.map(old) }])) }) },
  list: { make: () => [Array.from({ length: 4 }, () => clean(cell()))], form: m => ({ type: 'list', items: m[0].map(old) }) },
  task: { make: () => [Array.from({ length: 3 }, () => ({ ...clean(cell()), done: rnd(2) === 1 }))], form: m => ({ type: 'list', task: true, items: m[0].map(c => ({ content: inl(c), checked: c.done })) }) },
  columns: { make: () => Array.from({ length: 2 }, () => Array.from({ length: 2 }, () => clean(cell()))), form: m => ({ type: 'columns', columns: m.map((col, i) => [{ id: 'l' + i, type: 'list', items: col.map(old) }]) }) },
  paragraph: { make: () => [[clean({ ...cell(), w: 'Pack' }), clean(cell()), clean({ ...cell(), w: 'tent' })]], form: m => ({ type: 'paragraph', content: m[0].flatMap(c => (c.m || rnd(2) ? inl(c) : c.w ? [{ type: 'text', text: c.w }] : [])) }) },
};
const change = m => { const n = structuredClone(m), r = pick(n), i = rnd(r.length), r2 = pick(n), j = rnd(r2.length);
  switch (rnd(5)) { case 0: [r[i], r2[j]] = [r2[j], r[i]]; break; case 1: r[i] = { ...r[i], w: '', m: null }; break; case 2: r[i] = { ...r[i], ...clean(cell()) }; break; case 3: if (r[i].w) r[i].m = pick([null, 'strong', 'highlight', 'underline']); break; case 4: if ('done' in r[i]) r[i].done = !r[i].done; else r[i] = { w: r[i].w + 'x', m: r[i].m }; }
  return n; };
for (const [name, k] of Object.entries(KIND)) test(`random pairs, ${name}: every real change is seen, and nothing else`, () => {
  const missed = [], noise = [];
  for (let i = 0; i < PAIRS; i++) {
    const m = k.make(), n = rnd(4) ? change(m) : m, a = { id: 'n', ...k.form(m) }, b = { id: 'n', ...k.form(n) }, own = rnd(2) === 1;
    const known = createKnownBlocks(), ops = [{ op: 'replace-block', id: 'n', block: a }]; known.reset({ title: null, blocks: [a] }); if (own) known.saved(ops);
    const seen = known.shared(ops, [b]).length === 1, holds = known.holds({ title: null, blocks: [b] }); assert.equal(holds, !seen);
    const key = v => JSON.stringify(name === 'paragraph' ? v[0].filter(c => c.w) : v);
    if (key(m) !== key(n)) { if (!seen) missed.push([own, a, b]); } else if (seen) noise.push([own, a, b]);
  }
  assert.deepEqual([missed.length, noise.length], [0, 0], JSON.stringify([missed[0], noise[0]]));
});
// The whole tab, over a library that rewrites the older form, and Kim right after my save while I write on.
const run = v => [txt(v)], place = v => typeof v === 'string' || typeof v === 'number' ? run(String(v)) : v === null ? [] : v && !Array.isArray(v) && Object.keys(v).length === 1 ? (v.content ?? run(v.text)) : v;
const saved = b => b.type === 'list' ? { ...b, items: b.items.map(place) } : b.type === 'table' ? { ...b, head: b.head.map(place), rows: b.rows.map(r => r.map(place)) } : b;
const T = { type: 'table', headCol: true, head: ['Name', 'Paid', 'Unpaid'], rows: [['Kari', '5', ''], ['Ola', '', '7']] };
const L = { type: 'list', items: ['Kari', 'two', 5] };
const CASES = {
  'a number moved': [T, b => { b.rows[0] = [b.rows[0][0], [], run('5')]; }], 'a cell emptied': [T, b => { b.rows[1][2] = []; }], 'another number': [T, b => { b.rows[0][1] = 6; }], 'highlighted': [T, b => { b.rows[1][2] = [{ type: 'highlight', children: run('7') }]; }], 'bold in an older form': [T, b => { b.rows[1][0] = { content: [{ type: 'strong', children: run('Ola') }] }; }], 'the header': [T, b => { b.head = ['Name', 'Unpaid', 'Paid']; }],
  'a list in another order': [L, b => { b.items = [b.items[0], b.items[2], b.items[1]]; }], 'a bold list item': [L, b => { b.items[1] = [{ type: 'strong', children: run('two') }]; }], 'a list item emptied': [L, b => { b.items[1] = null; }], 'no change': [T, () => {}],
};
for (const [name, [form, kim]] of Object.entries(CASES)) test(`in the tab, ${name}`, async t2 => {
  const env = await open(t2, [{ id: 'first', type: 'paragraph', content: run('Start') }, { id: 'n', ...structuredClone(form) }]), g = window.barkdown.barkpark.get, inner = globalThis.fetch; let once = true;
  t2.after(() => { window.barkdown.barkpark.get = g; globalThis.fetch = inner; });
  globalThis.fetch = async (u, o) => { const r = await inner(u, o); if (o?.method === 'POST' && r.ok) lab.library.blocks = lab.library.blocks.map(saved); return r; };
  const write = (find, words) => { const e = env.editor(); let at = null; e.state.doc.descendants((n, pos) => { if (at === null && n.isText && n.text.includes(find)) at = pos + n.text.indexOf(find) + find.length; }); assert.notEqual(at, null); e.view.dispatch(e.state.tr.insertText(words, at)); };
  write('Kari', ' one'); await wait(20); let after;
  window.barkdown.barkpark.get = async (...a) => { if (once) { once = false; lab.library.blocks = structuredClone(lab.library.blocks); kim(lab.library.blocks[1]); if (name !== 'no change') lab.library.rev++; after = JSON.stringify(lab.library.blocks[1]); write('Kari one', ' two'); } return g(...a); };
  env.host.querySelector('bp-paper-canvas').flushPendingChanges(); await wait(1200);
  const asked = /Someone else changed/.test(env.host.querySelector('#conflict').textContent); assert.equal(asked, name !== 'no change'); if (asked) assert.equal(JSON.stringify(lab.library.blocks[1]), after);
});
