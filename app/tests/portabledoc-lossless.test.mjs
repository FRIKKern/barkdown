// shared/portabledoc.js (tableCellSignature) promises that Markdown export preserves
// every cell or refuses. portabledoc.test.mjs and structured-table.test.mjs also
// pin mixed documents, quotes, hard breaks, escaped pipes and column alignment.
//
// K is the canonical Markdown generated below. For x in K, import(x) must equal
// the independent Lezer GFM reading, export(import(x)) must equal x with LF line
// endings, and reimport must preserve those exact ordered blocks, marks and values.
// This includes strong, em, strikethrough, inline code and link href inside
// paragraphs, quotes and table cells, plus H1–H3, fence lang and column align.
// No trimming, Unicode normalization or sorting. Empty input is one empty paragraph
// (shared/markdown.js, markdownToDoc). Blank lines between blocks are separators.
//
// Outside K: arbitrary CommonMark, stacked marks, nested lists, multiple empty
// paragraphs, IDs, metadata, unsafe links, HTML, file import/title rewriting,
// the separate note-export renderer, editor saves and sync. H4–H6 are promised
// by docs/DESIGN-DECISIONS.md (D-headings) but currently fail; see the repro below.
import assert from 'node:assert/strict';
import test from 'node:test';
import { parser, GFM } from '@lezer/markdown';
import { markdownToBlocks, blocksToMarkdown } from '../shared/portabledoc.js';

const gfm = parser.configure(GFM);
const text = value => ({ type: 'text', value });
const marks = { StrongEmphasis: 'strong', Emphasis: 'em', Strikethrough: 'strikethrough' };

// Read only the grammar we generate. Lezer supplies block boundaries, delimiter
// positions, mark kinds and URL ranges independently of both Barkdown directions.
function reference(md) {
  const raw = node => md.slice(node.from, node.to);

  function inline(node) {
    const content = [];
    let start = node.from;
    const plain = end => {
      if (end > start) content.push(text(md.slice(start, end).replaceAll('\\|', '|')));
    };
    for (let part = node.firstChild; part; part = part.nextSibling) {
      if (part.name === 'Escape') continue; // only an escaped table pipe in K
      plain(part.from);
      if (part.name === 'HardBreak') content.push(text('\n'));
      else {
        const value = md.slice(part.firstChild.to, part.firstChild.nextSibling.from);
        if (part.name === 'InlineCode') content.push({ type: 'code', value });
        else if (part.name === 'Link') content.push({ type: 'link', href: raw(part.getChild('URL')), children: [text(value)] });
        else {
          assert.ok(marks[part.name], 'unexpected inline ' + part.name);
          content.push({ type: marks[part.name], children: [text(value)] });
        }
      }
      start = part.to;
    }
    plain(node.to);
    return content;
  }

  function table(node) {
    const align = raw(node.getChild('TableDelimiter')).split('|').slice(1, -1).map(s => s.trim());
    function row(line) {
      // Lezer omits empty TableCell nodes. Count delimiters to retain their positions.
      const cells = [];
      for (let part = line.firstChild; part; part = part.nextSibling) {
        if (part.name !== 'TableDelimiter' || !part.nextSibling) continue;
        const content = part.nextSibling.name === 'TableCell' ? inline(part.nextSibling) : [];
        const marker = align[cells.length];
        assert.ok(['---', ':---:', '---:'].includes(marker));
        cells.push(marker === '---' ? content : { content, align: marker === ':---:' ? 'center' : 'right' });
      }
      assert.equal(cells.length, align.length);
      return cells;
    }
    return { type: 'table', head: row(node.getChild('TableHeader')), rows: node.getChildren('TableRow').map(row) };
  }

  const blocks = [];
  for (let node = gfm.parse(md).topNode.firstChild; node; node = node.nextSibling) {
    if (node.name === 'Paragraph') blocks.push({ type: 'paragraph', content: inline(node) });
    else if (node.name === 'Blockquote') {
      const body = node.getChild('Paragraph');
      blocks.push({ type: 'blockquote', content: body ? inline(body) : [] });
    } else if (node.name === 'Table') blocks.push(table(node));
    else if (node.name === 'HorizontalRule') blocks.push({ type: 'divider' });
    else if (node.name.startsWith('ATXHeading')) {
      blocks.push({ type: 'heading', level: raw(node.firstChild).length, text: md.slice(node.firstChild.to + 1, node.to) });
    } else if (node.name === 'FencedCode') {
      const info = node.getChild('CodeInfo');
      blocks.push({ type: 'code', ...(info && { lang: raw(info) }), value: md.slice((info || node.firstChild).to + 1, node.lastChild.from - 1) });
    } else assert.fail('unexpected block ' + node.name);
  }
  return md === '' ? [{ type: 'paragraph', content: [] }] : blocks;
}

function verify(source, read = markdownToBlocks, write = blocksToMarkdown) {
  const canonical = source.replaceAll('\r\n', '\n');
  const expected = reference(canonical);
  const blocks = read(source);
  assert.deepEqual(blocks, expected, 'import differs from GFM');
  const exported = write(blocks);
  assert.equal(exported, canonical, 'export changed canonical Markdown');
  assert.deepEqual(read(exported), expected, 'reimport changed the document');
}

const words = ['x', 'x  x', 'e\u0301', '👩‍💻', 'אב'];
const spans = words.flatMap(w => [w, '**' + w + '**', '*' + w + '*', '~~' + w + '~~', '`' + w + '`', '[' + w + '](https://example.org/a)']);
const small = [
  ...spans.flatMap(s => [s, '> ' + s, '| x |\n| --- |\n| ' + s + ' |']),
  '> ', '|  |\n| --- |\n|  |', '### x', '---', '```\n\n```', '**x**  \n*x*',
  '| a | b |\n| :---: | ---: |\n| x \\| x |  |',
];

test('lossless PortableDoc import/export for empty input and every one- and two-block document in the small alphabet', t => {
  verify('');
  let count = 1;
  for (const first of small) {
    verify(first);
    count++;
    for (const second of small) {
      const pair = first + '\n\n' + second;
      verify(pair);
      verify(pair.replaceAll('\n', '\r\n'));
      count += 2;
    }
  }
  assert.equal(count, 18_916);
  t.diagnostic(count + ' cases including LF and CRLF pairs');
});

test('a table export refuses cells that would lose whitespace or nested marks', () => {
  const nested = { type: 'strong', children: [{ type: 'em', children: [text('x')] }] };
  for (const leaf of [text(' x'), text('x '), text('x\r\nx'), nested]) {
    assert.throws(() => blocksToMarkdown([{ type: 'table', head: ['x'], rows: [[[leaf]]] }]), /cannot preserve/);
  }
});

// Blocks are the generator's atoms. At most nine, so search all subsequences
// for the fewest blocks reproducing the same failure, breaking ties by length.
function minimize(blocks, eol, check, failure) {
  const candidates = [[]];
  for (const block of blocks) candidates.push(...candidates.map(prefix => [...prefix, block]));
  candidates.sort((a, b) => a.length - b.length || a.join('').length - b.join('').length);
  for (const parts of candidates) {
    const source = parts.join('\n\n').replaceAll('\n', eol);
    try { check(source); }
    catch (error) {
      if (error.name === failure.name && error.message.split('\n')[0] === failure.message.split('\n')[0]) return source;
    }
  }
  throw failure;
}

const seed = 0x20261220;
function* documents() {
  let state = seed;
  const pick = items => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return items[Math.floor(state / 2 ** 32 * items.length)];
  };
  const alphabet = [...small, '# x', '## x', '```js\nx  x\n```', '**x** and *x*', '[x](https://example.org/b)',
    '| **x** |  |\n| ---: | :---: |\n| *x* | x |\n| x | *x* |'];
  for (let i = 0; i < 512; i++) {
    const blocks = Array.from({ length: pick([3, 4, 5, 6, 7, 8, 9]) }, () => pick(alphabet));
    yield { i, blocks, eol: pick(['\n', '\r\n']) };
  }
}

test('seeded mixed documents preserve block and inline order', t => {
  t.diagnostic('seed=0x' + seed.toString(16) + ', 512 documents of 3–9 blocks');
  for (const { i, blocks, eol } of documents()) {
    try { verify(blocks.join('\n\n').replaceAll('\n', eol)); }
    catch (error) {
      const minimal = minimize(blocks, eol, verify, error);
      throw new Error('seed=0x' + seed.toString(16) + ', case=' + i + ', minimal=' + JSON.stringify(minimal), { cause: error });
    }
  }
});

// Fixed witnesses. A broken adapter must fail the same assertion a real regression
// would trip. Swapping identical JSON is unobservable, so both paragraphs say x
// but carry different marks. Only the adapter's own freshly parsed copy changes.
const dropStrong = source => markdownToBlocks(source.replaceAll('**', ''));
const mutants = [
  ['drop strong', '| x |\n| --- |\n| **x** |', dropStrong],
  ['collapse spaces', 'x  x', source => markdownToBlocks(source.replaceAll('  ', ' '))],
  ['swap equal-text paragraphs', '**x**\n\n*x*', source => markdownToBlocks(source).reverse()],
  ['lose empty paragraph', '', source => markdownToBlocks(source).filter(b => b.type !== 'paragraph' || b.content.length)],
  ['copy instead of parse', '**x**', source => source],
  ['empty export', 'x', undefined, () => ''],
  ['constant export', 'אב', undefined, () => 'x'],
];
for (const [name, source, read, write] of mutants) {
  test('rejects mutant / ' + name, () => {
    verify(source);
    assert.throws(() => verify(source, read, write), {
      name: 'AssertionError', message: write ? /export changed canonical Markdown/ : /import differs from GFM/,
    });
  });
}

test('the first seeded document shrinks to the single lost mark', () => {
  const { blocks, eol } = documents().next().value;
  const check = source => verify(source, dropStrong);
  assert.throws(() => check(blocks.join('\n\n').replaceAll('\n', eol)), error => {
    assert.equal(minimize(blocks, eol, check, error), '**אב**');
    return true;
  });
});

test('D-headings / H4 survives import and export', t => {
  // Minimal reproduction. pmDocToBlocks caps levels at 3 even for noteBlocks.
  const source = '#### x';
  const blocks = markdownToBlocks(source);
  if (blocks[0]?.level === 3) {
    assert.deepEqual(blocks, [{ type: 'heading', level: 3, text: 'x' }]);
    t.todo('H4–H6 currently import as H3');
  }
  verify(source);
});
