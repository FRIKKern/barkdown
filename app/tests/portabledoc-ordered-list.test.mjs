// Canonical decimal markers. Lezer GFM supplies list boundaries, the first
// marker and each plain item independently of both Barkdown converters.
import assert from 'node:assert/strict';
import test from 'node:test';
import { parser, GFM } from '@lezer/markdown';
import { markdownToBlocks, blocksToMarkdown, pmDocToBlocks } from '../shared/portabledoc.js';
import { markdownToDoc, docToMarkdown } from '../shared/markdown.js';

const gfm = parser.configure(GFM);

function reference(source) {
  const raw = node => source.slice(node.from, node.to);
  const list = gfm.parse(source).topNode.firstChild;
  assert.equal(list.name, 'OrderedList');
  assert.equal(list.nextSibling, null);
  const items = list.getChildren('ListItem');
  const start = Number(raw(items[0].getChild('ListMark')).slice(0, -1));
  return [{
    type: 'list', ordered: true, ...(start === 1 ? {} : { start }),
    items: items.map(item => [{ type: 'text', value: raw(item.getChild('Paragraph')) }]),
  }];
}

for (const start of [0, 1, 2, 5, 7, 9, 99, 123456789, 999999998, 999999999]) {
  test('ordered list starting at ' + start + ' survives import and export', () => {
    // GFM allows at most nine digits per marker.
    for (let length = 1; length <= Math.min(3, 1_000_000_000 - start); length++) {
      const source = ['a', 'café', 'אב'].slice(0, length).map((item, i) => `${start + i}. ${item}`).join('\n');
      const expected = reference(source);
      for (const input of new Set([source, source.replaceAll('\n', '\r\n')])) {
        const blocks = markdownToBlocks(input);
        assert.deepEqual(blocks, expected, 'import differs from GFM');
        const output = blocksToMarkdown(blocks);
        assert.equal(output, source, 'export changed ordered list');
        assert.deepEqual(markdownToBlocks(output), expected, 'reimport changed ordered list');
        assert.equal(docToMarkdown(markdownToDoc(input)), source + '\n', 'ProseMirror round trip');
      }
    }
  });
}

test('invalid structured starts cannot silently change numbering', () => {
  for (const start of [-1, 0.5, '5', Number.MAX_SAFE_INTEGER + 1]) {
    const doc = markdownToDoc('1. a');
    doc.content[0].attrs.start = start;
    assert.throws(() => pmDocToBlocks(doc), /invalid ordered list start/);
  }
});

test('a note already holding an odd start is still readable as Markdown', () => {
  // The editor stores these: pasted <ol start="-3">, or a typed number of ten digits or more.
  for (const start of [-3, 0.5, '5', NaN]) assert.equal(blocksToMarkdown([{ type: 'list', ordered: true, start, items: ['a', 'b'] }]), '1. a\n2. b', String(start));
  const orders = '2026000123. a\n\n2026000124. b';
  assert.equal(blocksToMarkdown([{ type: 'list', ordered: true, start: 2026000123, items: ['a', 'b'] }]), orders);
  assert.deepEqual(markdownToBlocks(orders).map(b => b.content[0].value), ['2026000123. a', '2026000124. b'], 'both numbers are read back');
  const doc = markdownToDoc('1. a\n2. b'); doc.content[0].attrs.start = 2026000123;
  assert.equal(docToMarkdown(doc), orders + '\n');
});

test('a pasted ordered list with a NaN start exports from one', () => {
  const doc = markdownToDoc('5. a\n6. b');
  doc.content[0].attrs.start = NaN;
  assert.equal(docToMarkdown(doc), '1. a\n2. b\n');
});

test('more than nine digits before a list delimiter remain paragraph text', () => {
  for (const source of ['12345678901234567. a', '1234567890. b', '9'.repeat(400) + ') c', '  12345678901234567. d']) {
    assert.equal(gfm.parse(source).toString(), 'Document(Paragraph)');
    const blocks = markdownToBlocks(source);
    assert.deepEqual(blocks, [{ type: 'paragraph', content: [{ type: 'text', value: source }] }]);
    assert.equal(blocksToMarkdown(blocks), source);
  }
  assert.equal(markdownToBlocks('Intro\n12345678901234567. a').length, 1);
});

test('a list starting at the largest GFM marker keeps its next item', () => {
  const source = '999999999. a\n999999999. b';
  const expected = reference(source);
  assert.deepEqual(markdownToBlocks(source), expected);
  assert.equal(blocksToMarkdown(expected), source);
  assert.equal(docToMarkdown(markdownToDoc(source)), source + '\n');
});

// ---- lists in lists ----
const w = value => [{ type: 'text', value }];
const item = (value, ...children) => ({ content: w(value), ...(children.length ? { children } : {}) });
const ul = (...items) => ({ type: 'list', ordered: false, items }), ol = (start, ...items) => ({ type: 'list', ordered: true, ...(start === 1 ? {} : { start }), items });
const tasks = (...items) => ({ type: 'list', ordered: false, task: true, items });
for (const [name, list, markdown] of [
  ['bullets three deep', ul(item('a', ul(item('b', ul(w('c'))), w('d'))), w('e')), '- a\n  - b\n    - c\n  - d\n- e'],
  ['numbers with a start of their own', ol(9, item('a', ol(0, w('b'), w('c'))), item('d', ul(w('e')))), '9. a\n   0. b\n   1. c\n10. d\n    - e'],
  ['checkboxes at both levels', tasks({ ...item('a', tasks({ content: w('b'), checked: true })), checked: false }), '- [ ] a\n  - [x] b'],
  ['two kinds under one item', ul(item('a', ul(w('b')), ol(1, w('c')))), '- a\n  - b\n  1. c'],
]) test('a nested list is written and read back as it was: ' + name, () => {
  assert.equal(blocksToMarkdown([list]), markdown);
  assert.deepEqual(markdownToBlocks(markdown), [list]);
});
test('a nested list keeps marks, links and page links as a flat one does', () => {
  const rich = ul({ content: [{ type: 'strong', children: w('a') }, ...w(' and '), { type: 'link', href: 'https://example.org', children: w('b') }], children: [ul([{ type: 'wikilink', target: 'Trip', children: w('the trip') }])] });
  assert.equal(blocksToMarkdown([rich]), '- **a** and [b](https://example.org)\n  - [[Trip|the trip]]');
});
test('a nested list that would not read back the same is refused', () => {
  for (const [name, list] of [['two lists of one kind', ul(item('a', ul(w('b')), ul(w('c'))))], ['a paragraph', ul(item('a', { type: 'paragraph', text: 'b' }))], ['a line break', ul(item('a', ul(w('b\nc'))))],
    ['stars that read as emphasis', ul(item('a', ul(w('2 *3* 4'))))], ['words that read as a checkbox', ul(item('a', ul(w('[x] b'))))], ['a number too long', ul(item('a', ol(2026000123, w('b'))))]])
    assert.throws(() => blocksToMarkdown([list]), /cannot preserve this nested list/, name);
  for (const markdown of ['- a\n\n  - b', 'Words\n  - b', '1. a\n\n   - b', '  - a']) assert.throws(() => markdownToBlocks(markdown), /nested list/, markdown);
});
