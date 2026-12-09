// The declared quote-Backspace contract without a backend: declaration, expected documents and
// the server-identity check. The live half runs in editor-gaps.live.mjs (parity row `gaps`).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  QUOTE_BACKSPACE_ENV, declaredQuoteBackspace, expectedQuoteBackspace, assertQuoteBackspace, assertServerQuoteBackspace,
} from './lib/quote-backspace-contract.mjs';

const link = { type: 'link', attrs: { href: 'https://example.invalid/', target: '_blank' } };
const before = { type: 'doc', content: [
  { type: 'heading', attrs: { bpId: 'heading', level: 1 }, content: [{ type: 'text', text: 'Gap probe' }] },
  { type: 'paragraph', attrs: { bpId: 'previous', bpType: 'paragraph' }, content: [
    { type: 'text', text: 'rich', marks: [{ type: 'bold' }, link] }, { type: 'text', text: ' end' },
  ] },
  { type: 'blockquote', attrs: { bpId: 'quote', bpType: 'blockquote' }, content: [
    { type: 'text', text: 'quo' }, { type: 'text', text: 'ted', marks: [{ type: 'italic' }] },
  ] },
  { type: 'taskList', attrs: { bpId: 'sibling' }, content: [{ type: 'taskItem', attrs: { checked: true }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'todo' }] }] }] },
] };
const paragraphAttrs = { bpId: null, bpType: 'paragraph', textAlign: null };
const opts = { paragraphAttrs, quoteText: 'quoted' };
const serverBefore = [{ id: 'heading', type: 'heading' }, { id: 'previous', type: 'paragraph' }, { id: 'quote', type: 'blockquote' }, { id: 'sibling', type: 'task' }];

test('the contract is declared: missing, empty or unknown values fail loudly, never default', () => {
  for (const env of [{}, { [QUOTE_BACKSPACE_ENV]: '' }]) {
    assert.throws(() => declaredQuoteBackspace(env), error => error.message.includes(`${QUOTE_BACKSPACE_ENV} is not set`) && error.message.includes('paragraph') && error.message.includes('join'));
  }
  for (const value of ['anything', 'Paragraph', ' join', 'paragraph ', 'auto']) {
    assert.throws(() => declaredQuoteBackspace({ [QUOTE_BACKSPACE_ENV]: value }), /is not a known quote-Backspace contract/);
  }
  assert.equal(declaredQuoteBackspace({ [QUOTE_BACKSPACE_ENV]: 'paragraph' }), 'paragraph');
  assert.equal(declaredQuoteBackspace({ [QUOTE_BACKSPACE_ENV]: 'join' }), 'join');
  assert.throws(() => expectedQuoteBackspace(before, undefined, opts), /Unknown quote-Backspace contract/);
  assert.throws(() => assertServerQuoteBackspace(serverBefore, serverBefore, 'auto', 'quote'), /Unknown quote-Backspace contract/);
});

test('paragraph keeps the quote identity and inline content and leaves every other block alone', () => {
  const original = structuredClone(before);
  const { expected, index, quoteId, ids } = expectedQuoteBackspace(before, 'paragraph', opts);
  assert.deepEqual(before, original, 'the input document is not mutated');
  assert.equal(index, 2);
  assert.equal(quoteId, 'quote');
  assert.deepEqual(ids, ['heading', 'previous', 'quote', 'sibling']);
  assert.deepEqual(expected.content[2], { type: 'paragraph', attrs: { bpId: 'quote', bpType: 'paragraph', textAlign: null }, content: before.content[2].content });
  for (const i of [0, 1, 3]) assert.deepEqual(expected.content[i], before.content[i]);
  assert.throws(() => expectedQuoteBackspace(before, 'paragraph', { quoteText: 'quoted' }), /schema paragraph attributes/);
  const anonymous = structuredClone(before); anonymous.content[2].attrs.bpId = null;
  assert.throws(() => expectedQuoteBackspace(anonymous, 'paragraph', opts), /must have an identity/);
});

test('join appends the quote to the preceding paragraph, keeping rich marks, links and sibling identity', () => {
  const { expected, ids } = expectedQuoteBackspace(before, 'join', opts);
  assert.deepEqual(ids, ['heading', 'previous', 'sibling']);
  assert.deepEqual(expected.content[1].content, [
    { type: 'text', text: 'rich', marks: [{ type: 'bold' }, link] }, { type: 'text', text: ' endquo' }, { type: 'text', text: 'ted', marks: [{ type: 'italic' }] },
  ]);
  assert.deepEqual(expected.content[2], before.content[3]);
  const heading = structuredClone(before); heading.content[1] = { type: 'heading', attrs: { bpId: 'previous', level: 2 }, content: [] };
  assert.throws(() => expectedQuoteBackspace(heading, 'join', opts), /paragraph before the quote/);
});

test('the declared contract decides the expectation; the observed result never does', () => {
  const asParagraph = expectedQuoteBackspace(before, 'paragraph', opts).expected;
  const asJoin = expectedQuoteBackspace(before, 'join', opts).expected;
  assert.doesNotThrow(() => assertQuoteBackspace(structuredClone(asParagraph), before, 'paragraph', opts));
  assert.doesNotThrow(() => assertQuoteBackspace(structuredClone(asJoin), before, 'join', opts));
  assert.throws(() => assertQuoteBackspace(structuredClone(asJoin), before, 'paragraph', opts), /paragraph: top-level block count/);
  assert.throws(() => assertQuoteBackspace(structuredClone(asParagraph), before, 'join', opts), /join: top-level block count/);
});

test('identity, marks and links are each part of the assertion', () => {
  const expected = expectedQuoteBackspace(before, 'paragraph', opts).expected;
  const newId = structuredClone(expected); newId.content[2].attrs.bpId = 'c-regenerated';
  assert.throws(() => assertQuoteBackspace(newId, before, 'paragraph', opts), /block 2 keeps identity quote/);
  const neighbour = structuredClone(expected); neighbour.content[3].attrs.bpId = 'c-other';
  assert.throws(() => assertQuoteBackspace(neighbour, before, 'paragraph', opts), /block 3 keeps identity sibling/);
  const lostMark = structuredClone(expected); delete lostMark.content[2].content[1].marks;
  assert.throws(() => assertQuoteBackspace(lostMark, before, 'paragraph', opts), /whole document/);
  const lostLink = structuredClone(expectedQuoteBackspace(before, 'join', opts).expected); lostLink.content[1].content[0].marks = [{ type: 'bold' }];
  assert.throws(() => assertQuoteBackspace(lostLink, before, 'join', opts), /whole document/);
  const stillQuote = structuredClone(expected); stillQuote.content[2].type = 'blockquote';
  assert.throws(() => assertQuoteBackspace(stillQuote, before, 'paragraph', opts), /the quote is now a paragraph/);
  // A neighbour without an identity before the keypress may receive one on save.
  const unsaved = structuredClone(before); unsaved.content[3].attrs.bpId = null;
  const saved = structuredClone(expectedQuoteBackspace(unsaved, 'paragraph', opts).expected); saved.content[3].attrs.bpId = 'c-assigned';
  const ignoreGenerated = value => JSON.parse(JSON.stringify(value, (key, child) => key === 'bpId' && (child === null || /^c-/.test(child)) ? undefined : child));
  assert.doesNotThrow(() => assertQuoteBackspace(saved, unsaved, 'paragraph', { ...opts, normalize: ignoreGenerated }));
});

test('the server acknowledgement keeps identities as declared', () => {
  const paragraph = serverBefore.map(block => block.id === 'quote' ? { ...block, type: 'paragraph' } : block);
  const joined = serverBefore.filter(block => block.id !== 'quote');
  assert.doesNotThrow(() => assertServerQuoteBackspace(paragraph, serverBefore, 'paragraph', 'quote'));
  assert.doesNotThrow(() => assertServerQuoteBackspace(joined, serverBefore, 'join', 'quote'));
  assert.throws(() => assertServerQuoteBackspace(joined, serverBefore, 'paragraph', 'quote'), /server keeps every block identity/);
  assert.throws(() => assertServerQuoteBackspace(paragraph, serverBefore, 'join', 'quote'), /server drops only the quote block/);
  assert.throws(() => assertServerQuoteBackspace(serverBefore, serverBefore, 'paragraph', 'quote'), /server holds the quote identity as a paragraph/);
  const renamed = paragraph.map(block => block.id === 'quote' ? { ...block, id: 'c-new' } : block);
  assert.throws(() => assertServerQuoteBackspace(renamed, serverBefore, 'paragraph', 'quote'), /server keeps every block identity/);
  assert.throws(() => assertServerQuoteBackspace(paragraph, serverBefore, 'paragraph', null), /needs the quote identity/);
});

test('the live suite and the parity workflow declare the contract explicitly', () => {
  const live = fs.readFileSync(new URL('./editor-gaps.live.mjs', import.meta.url), 'utf8');
  const declared = live.indexOf('declaredQuoteBackspace(process.env)');
  assert.ok(declared > 0, 'editor-gaps.live.mjs reads the declaration');
  assert.ok(declared < live.indexOf('ownedServer();'), 'the declaration is read before any server request');
  assert.doesNotMatch(live, /BARKDOWN_PARITY_QUOTE_BACKSPACE\s*(\|\||\?\?)/, 'the live suite does not default the declaration');
  const workflow = fs.readFileSync(new URL('../../.github/workflows/parity.yml', import.meta.url), 'utf8');
  assert.match(workflow, /quote_backspace:[\s\S]*?options: \[paragraph, join\]/, 'dispatch offers both contracts');
  assert.match(workflow, /\n {10}BARKDOWN_PARITY_QUOTE_BACKSPACE: \$\{\{ github\.event\.inputs\.quote_backspace \|\| 'paragraph' \}\}\n/, 'the rows step declares the pinned contract');
});
