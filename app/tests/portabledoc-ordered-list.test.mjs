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

test('a legacy note whose list starts below zero is read as a list from 1', () => {
  const doc = markdownToDoc('1. a\n2. b');
  for (const start of [-3, 0.5, '5']) { doc.content[0].attrs.start = start; assert.equal(docToMarkdown(doc), '1. a\n2. b\n', String(start)); }
});
