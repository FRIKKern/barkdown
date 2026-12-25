// Barkpark writes some older forms of a list, a table or a callout anew when it saves (block_ops.ex `normalize_render_shapes`).
// Writing on in one while the answer is on its way must not bring the box: nobody else wrote. The real tab and editor
// (lib/paper-tab.mjs), over a library that does the same. `tests/paper-conflict.test.mjs` has the comparison itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import { lab, open, wait } from './lib/paper-tab.mjs';
const run = value => [{ type: 'text', value }], para = (id, value) => ({ id, type: 'paragraph', content: run(value) });
const only = (value, key) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 1 && key in value;
const place = v => (typeof v === 'string' || typeof v === 'number' ? run(String(v)) : v === null ? [] : only(v, 'text') ? run(v.text) : only(v, 'content') ? v.content : v);
const saved = block => {
  if (block.type === 'list') return { ...block, items: block.items.map(place) };
  if (block.type === 'table') return { ...block, head: block.head.map(place), rows: block.rows.map(row => (only(row, 'cells') ? row.cells : row).map(place)) };
  if (block.type === 'columns') return { ...block, columns: block.columns.map(column => column.map(saved)) };
  if (block.content?.some(node => node.type === 'text' && 'text' in node)) return { ...block, content: block.content.map(node => (node.text ? { type: 'text', value: node.text } : node)) };
  return block;
};
const FORMS = {
  'a table with cells as text': { type: 'table', head: ['Name', 'Sum'], rows: [['Kari', '5'], ['Ola', '']] },
  'a table with cells as { content }': { type: 'table', head: ['Name'], rows: [[{ content: run('Kari') }], ['Ola']] },
  'a list with items as text and numbers': { type: 'list', items: ['Kari', 5, null] },
  'a list with items as { text }': { type: 'list', items: [{ text: 'Kari' }, { text: 'Ola' }] },
  'a list with items as { content }': { type: 'list', items: [{ content: run('Kari') }] },
  'a list in a column': { type: 'columns', columns: [[{ id: 'l', type: 'list', items: ['Kari'] }], [para('r', 'Right')]] },
  'a paragraph with `text` for `value`': { type: 'paragraph', content: [{ type: 'text', text: 'Kari' }] },
};
for (const [name, form] of Object.entries(FORMS)) test(`writing on in ${name}: no box, and all of it is saved`, async t => {
  const env = await open(t, [para('first', 'Start'), { id: 'n', ...form }]), real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = async (url, request) => { await wait(100); const answer = await real(url, request); if (request?.method === 'POST' && answer.ok) lab.library.blocks = lab.library.blocks.map(saved); await wait(100); return answer; };
  const said = { Start: 'Start', Kari: 'Kari' }, box = () => env.host.querySelector('#conflict').textContent;
  const type = async (where, words) => { for (const letter of words) {
    const editor = env.editor(); let at = null;
    editor.state.doc.descendants((node, pos) => { if (at === null && node.isText && node.text.includes(said[where])) at = pos + node.text.indexOf(said[where]) + said[where].length; });
    assert.notEqual(at, null, said[where]); editor.view.dispatch(editor.state.tr.insertText(letter, at)); said[where] += letter; await wait(20);
  } };
  for (const word of [' and', ' the', ' tent']) {
    await type('Start', word); await wait(120); assert.equal(box(), '');
    await type('Kari', word); await wait(330); assert.equal(box(), '');
  }
  await wait(1500); assert.equal(box(), '');
  assert.deepEqual([lab.library.blocks[0].content[0].value, env.host.querySelector('bp-paper-canvas').textContent.includes(said.Kari)], [said.Start, true]);
  const words = value => (Array.isArray(value) ? value.map(words).join('') : value && typeof value === 'object' ? value.value ?? Object.values(value).map(words).join('') : '');
  assert.ok(words(lab.library.blocks[1]).includes(said.Kari), JSON.stringify(lab.library.blocks[1]));
});
