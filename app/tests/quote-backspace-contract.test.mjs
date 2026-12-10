// The quote-Backspace contract without a running Barkpark: the backend-history guard, the expected
// document and the rich-content and server checks. The live half runs in editor-gaps.live.mjs (parity row `gaps`).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  PARAGRAPH_SINCE, bootedBarkpark, assertParagraphBackend, canvasRuns, serverRuns, assertRichRuns,
  expectedQuoteBackspace, assertQuoteBackspace, assertServerQuoteBackspace,
} from './lib/quote-backspace-contract.mjs';

const href = 'https://example.invalid/q';
const link = { type: 'link', attrs: { href, target: '_blank' } };
const quoteText = 'quoted qbold and qitalic and https://example.invalid/q end';
const rich = [{ text: 'qbold', mark: 'bold' }, { text: 'qitalic', mark: 'italic' }, { text: 'https://example.invalid/q', mark: 'link', href }];
const quoteInline = [
  { type: 'text', text: 'quoted ' }, { type: 'text', text: 'qbold', marks: [{ type: 'bold' }] }, { type: 'text', text: ' and ' },
  { type: 'text', text: 'qitalic', marks: [{ type: 'italic' }] }, { type: 'text', text: ' and ' }, { type: 'text', text: 'https://example.invalid/q', marks: [link] }, { type: 'text', text: ' end' },
];
const before = { type: 'doc', content: [
  { type: 'heading', attrs: { bpId: 'heading', level: 1 }, content: [{ type: 'text', text: 'Gap probe' }] },
  { type: 'paragraph', attrs: { bpId: 'previous', bpType: 'paragraph' }, content: [{ type: 'text', text: 'rich', marks: [{ type: 'bold' }] }, { type: 'text', text: ' end' }] },
  { type: 'blockquote', attrs: { bpId: 'quote', bpType: 'blockquote' }, content: quoteInline },
  { type: 'taskList', attrs: { bpId: 'sibling' }, content: [{ type: 'taskItem', attrs: { checked: true }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'todo' }] }] }] },
] };
const paragraphAttrs = { bpId: null, bpType: 'paragraph', textAlign: null };
const opts = { paragraphAttrs, quoteText, rich };
// Server (PortableDoc) inline content: marks are wrapper nodes around text leaves.
const savedInline = [
  { type: 'text', value: 'quoted ' }, { type: 'strong', children: [{ type: 'text', value: 'qbold' }] }, { type: 'text', value: ' and ' },
  { type: 'em', children: [{ type: 'text', value: 'qitalic' }] }, { type: 'text', value: ' and ' },
  { type: 'link', href, children: [{ type: 'text', value: 'https://example.invalid/q' }] }, { type: 'text', value: ' end' },
];
const serverBefore = [{ id: 'heading', type: 'heading' }, { id: 'previous', type: 'paragraph' }, { id: 'quote', type: 'blockquote', content: savedInline }, { id: 'sibling', type: 'task' }];
const serverParagraph = serverBefore.map(block => block.id === 'quote' ? { ...block, type: 'paragraph' } : block);

// A throwaway history: root -> since -> after, and root -> older (a branch without `since`).
function history() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-quote-history-'));
  const git = (...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  const commit = message => { git('commit', '-q', '--allow-empty', '-m', message); return git('rev-parse', 'HEAD'); };
  const root = commit('root'), since = commit('paragraph behaviour'), after = commit('later');
  git('switch', '-q', '-c', 'old', root);
  const older = commit('older branch');
  return { dir, root, since, after, older };
}

test('the guard refuses a Barkpark whose history does not show the paragraph behaviour', () => {
  const h = history();
  assert.deepEqual(assertParagraphBackend({ source: h.dir, commit: h.after }, { since: h.since }), { source: h.dir, commit: h.after, since: h.since });
  assert.doesNotThrow(() => assertParagraphBackend({ source: h.dir, commit: h.since }, { since: h.since }));
  for (const commit of [h.root, h.older]) {
    assert.throws(() => assertParagraphBackend({ source: h.dir, commit }, { since: h.since }), /does not descend from .*lacks the owner-ruled paragraph behaviour/);
  }
  assert.throws(() => assertParagraphBackend({ source: h.dir, commit: 'f'.repeat(40) }, { since: h.since }), /cannot prove .*shallow checkout needs its commit history/);
  assert.throws(() => assertParagraphBackend({ source: os.tmpdir(), commit: h.after }, { since: h.since }), /cannot prove/);
  assert.throws(() => assertParagraphBackend({ source: h.dir, commit: h.after, release: true }, { since: h.since }), /packaged release with no history/);
  for (const record of [undefined, {}, { source: h.dir }, { commit: h.after }, { source: h.dir, commit: 'main' }]) {
    assert.throws(() => assertParagraphBackend(record, { since: h.since }), /names no Barkpark checkout and commit/);
  }
  assert.equal(PARAGRAPH_SINCE, '694b4d2901965bb13da0f14e7c652e34bd6e90de');
});

test('the guard reads the booted checkout from the runtime record and fails loudly without one', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-quote-record-'));
  const file = path.join(dir, 'owned-runtime.json');
  fs.writeFileSync(file, JSON.stringify({ server: 'http://127.0.0.1:4000', barkpark: { source: '/checkout', commit: 'a'.repeat(40) } }));
  assert.deepEqual(bootedBarkpark({ BARKDOWN_OWNED_RUNTIME: file }), { source: '/checkout', commit: 'a'.repeat(40) });
  fs.writeFileSync(file, JSON.stringify({ server: 'http://127.0.0.1:4000' }));
  assert.throws(() => assertParagraphBackend(bootedBarkpark({ BARKDOWN_OWNED_RUNTIME: file })), /names no Barkpark checkout and commit/);
  // The isolated harness names the booted commit and checkout in the environment instead.
  const shots = { BARKDOWN_OWNED_RUNTIME: file, BARKDOWN_SHOTS_BP_COMMIT: 'b'.repeat(40), BARKDOWN_TEST_BP_SOURCE: '/elsewhere/barkpark' };
  assert.deepEqual(bootedBarkpark(shots), { source: path.resolve('/elsewhere/barkpark'), commit: 'b'.repeat(40), release: false });
  assert.deepEqual(bootedBarkpark({ ...shots, BARKDOWN_SHOTS_BP_RELEASE: '/runtime' }), { source: '/runtime', commit: 'b'.repeat(40), release: true });
  assert.deepEqual(bootedBarkpark({ BARKDOWN_OWNED_RUNTIME: file, BARKDOWN_SHOTS_BP_COMMIT: 'b'.repeat(40) }).source, path.resolve(fileURLToPath(new URL('../../../barkpark-editor', import.meta.url))));
  assert.throws(() => assertParagraphBackend(bootedBarkpark({ ...shots, BARKDOWN_SHOTS_BP_RELEASE: '/runtime' })), /packaged release/);
  assert.throws(() => bootedBarkpark({}), /has no runtime record/);
  assert.throws(() => bootedBarkpark({ BARKDOWN_OWNED_RUNTIME: path.join(dir, 'missing.json') }), /cannot be read/);
});

test('the quote becomes a paragraph keeping its identity, inline content, marks and links; nothing else moves', () => {
  const original = structuredClone(before);
  const { expected, index, quoteId, ids } = expectedQuoteBackspace(before, opts);
  assert.deepEqual(before, original, 'the input document is not mutated');
  assert.equal(index, 2);
  assert.equal(quoteId, 'quote');
  assert.deepEqual(ids, ['heading', 'previous', 'quote', 'sibling']);
  assert.deepEqual(expected.content[2], { type: 'paragraph', attrs: { bpId: 'quote', bpType: 'paragraph', textAlign: null }, content: quoteInline });
  for (const i of [0, 1, 3]) assert.deepEqual(expected.content[i], before.content[i]);
  assert.doesNotThrow(() => assertQuoteBackspace(structuredClone(expected), before, opts));
  assert.throws(() => expectedQuoteBackspace(before, { quoteText }), /schema paragraph attributes/);
  assert.throws(() => expectedQuoteBackspace(before, { paragraphAttrs }), /quote text is required/);
  const anonymous = structuredClone(before); anonymous.content[2].attrs.bpId = null;
  assert.throws(() => expectedQuoteBackspace(anonymous, opts), /must have an identity/);
});

test('a join, a plain-text rebuild, a new identity or a lost mark or link all fail', () => {
  const expected = expectedQuoteBackspace(before, opts).expected;
  const joined = structuredClone(before); joined.content[1].content.push(...structuredClone(quoteInline)); joined.content.splice(2, 1);
  assert.throws(() => assertQuoteBackspace(joined, before, opts), /no block is added or removed/);
  // The reviewer's case: rebuilt from plain text with the bpId kept.
  const plain = structuredClone(expected); plain.content[2].content = [{ type: 'text', text: quoteText }];
  assert.throws(() => assertQuoteBackspace(plain, before, opts), /canvas paragraph after Backspace: "qbold" carries bold/);
  const newId = structuredClone(expected); newId.content[2].attrs.bpId = 'c-regenerated';
  assert.throws(() => assertQuoteBackspace(newId, before, opts), /block 2 keeps identity quote/);
  const neighbour = structuredClone(expected); neighbour.content[3].attrs.bpId = 'c-other';
  assert.throws(() => assertQuoteBackspace(neighbour, before, opts), /block 3 keeps identity sibling/);
  const lostItalic = structuredClone(expected); delete lostItalic.content[2].content[3].marks;
  assert.throws(() => assertQuoteBackspace(lostItalic, before, opts), /"qitalic" carries italic/);
  const otherTarget = structuredClone(expected); otherTarget.content[2].content[5].marks = [{ type: 'link', attrs: { href: 'https://example.invalid/elsewhere' } }];
  assert.throws(() => assertQuoteBackspace(otherTarget, before, opts), /carries link to https:\/\/example.invalid\/q/);
  const neighbourMark = structuredClone(expected); delete neighbourMark.content[1].content[0].marks;
  assert.throws(() => assertQuoteBackspace(neighbourMark, before, opts), /whole document/);
  const stillQuote = structuredClone(expected); stillQuote.content[2].type = 'blockquote';
  assert.throws(() => assertQuoteBackspace(stillQuote, before, opts), /the quote is now a paragraph/);
  const plainBefore = structuredClone(before); plainBefore.content[2].content = [{ type: 'text', text: quoteText }];
  assert.throws(() => assertQuoteBackspace(structuredClone(expected), plainBefore, opts), /canvas quote before Backspace/);
  // A neighbour without an identity before the keypress may receive one on save.
  const unsaved = structuredClone(before); unsaved.content[3].attrs.bpId = null;
  const saved = structuredClone(expectedQuoteBackspace(unsaved, opts).expected); saved.content[3].attrs.bpId = 'c-assigned';
  const ignoreGenerated = value => JSON.parse(JSON.stringify(value, (key, child) => key === 'bpId' && (child === null || /^c-/.test(child)) ? undefined : child));
  assert.doesNotThrow(() => assertQuoteBackspace(saved, unsaved, { ...opts, normalize: ignoreGenerated }));
});

test('inline runs read canvas marks and server wrapper or leaf marks', () => {
  assert.deepEqual(canvasRuns(before.content[2]).map(r => [r.text, r.marks, r.href]).filter(([, marks]) => marks.length), [['qbold', ['bold'], null], ['qitalic', ['italic'], null], ['https://example.invalid/q', ['link'], href]]);
  assert.deepEqual(serverRuns(savedInline).filter(r => r.marks.length).map(r => [r.text, r.marks, r.href]), [['qbold', ['strong'], null], ['qitalic', ['em'], null], ['https://example.invalid/q', ['link'], href]]);
  assert.doesNotThrow(() => assertRichRuns(serverRuns(savedInline), rich, 'wrappers'));
  const leaves = [{ type: 'text', value: 'qbold', marks: ['strong'] }, { type: 'text', value: 'qitalic', marks: [{ type: 'em' }] }, { type: 'text', value: 'https://example.invalid/q', marks: [{ type: 'link', href }] }];
  assert.doesNotThrow(() => assertRichRuns(serverRuns(leaves), rich, 'leaves'));
  assert.throws(() => assertRichRuns(serverRuns([{ type: 'text', value: quoteText }]), rich, 'plain'), /plain: "qbold" carries bold/);
});

test('the saved server blocks keep identities, the quote becomes a paragraph and its rich content stays', () => {
  assert.doesNotThrow(() => assertServerQuoteBackspace(serverParagraph, serverBefore, 'quote', { rich }));
  const joined = serverBefore.filter(block => block.id !== 'quote');
  assert.throws(() => assertServerQuoteBackspace(joined, serverBefore, 'quote', { rich }), /server keeps every block identity/);
  assert.throws(() => assertServerQuoteBackspace(serverBefore, serverBefore, 'quote', { rich }), /server holds the quote identity as a paragraph/);
  const renamed = serverParagraph.map(block => block.id === 'quote' ? { ...block, id: 'c-new' } : block);
  assert.throws(() => assertServerQuoteBackspace(renamed, serverBefore, 'quote', { rich }), /server keeps every block identity/);
  const flattened = serverParagraph.map(block => block.id === 'quote' ? { ...block, content: [{ type: 'text', value: quoteText }] } : block);
  assert.throws(() => assertServerQuoteBackspace(flattened, serverBefore, 'quote', { rich }), /server keeps the quote inline content/);
  const plainBefore = serverBefore.map(block => block.id === 'quote' ? { ...block, content: [{ type: 'text', value: quoteText }] } : block);
  assert.throws(() => assertServerQuoteBackspace(serverParagraph, plainBefore, 'quote', { rich }), /saved quote before Backspace/);
  assert.throws(() => assertServerQuoteBackspace(serverParagraph, serverBefore, null), /needs the quote identity/);
});

test('the live suite checks the booted Barkpark first, and no quote-Backspace setting remains', () => {
  const live = fs.readFileSync(new URL('./editor-gaps.live.mjs', import.meta.url), 'utf8');
  const guard = live.indexOf('assertParagraphBackend(bootedBarkpark(process.env))');
  assert.ok(guard > 0, 'editor-gaps.live.mjs checks the booted Barkpark');
  assert.ok(guard < live.indexOf('publishFixture({'), 'the check runs before the fixture is published');
  assert.match(live, /QUOTE_TYPED = '> quoted \*\*qbold\*\* and \*qitalic\* and https:\/\/example\.com\/q end'/, 'the live quote carries bold, italic and a link');
  const boot = fs.readFileSync(new URL('./ci/boot-barkpark.sh', import.meta.url), 'utf8');
  assert.match(boot, /--filter=tree:0 --unshallow origin "\$barkpark_commit"/, 'a shallow CI checkout gets its commit history');
  assert.match(boot, /"barkpark":\{"source":"%s","commit":"%s"\}/, 'the CI record names the booted checkout');
  const shots = fs.readFileSync(new URL('./status-shots-isolated.mjs', import.meta.url), 'utf8');
  assert.match(shots, /const source = path\.resolve\(process\.env\.BARKDOWN_TEST_BP_SOURCE \|\| path\.join\(appDir, '\.\.\/\.\.\/barkpark-editor'\)\);/, 'the guard resolves the same checkout as the isolated harness');
  assert.match(shots, /BARKDOWN_SHOTS_BP_COMMIT: commit, BARKDOWN_SHOTS_BP_DIRTY: 'false', BARKDOWN_SHOTS_BP_RELEASE: release \? source : ''/, 'the isolated harness passes the booted commit and release folder');
  for (const file of ['./editor-gaps.live.mjs', './lib/quote-backspace-contract.mjs', '../../.github/workflows/parity.yml']) {
    assert.doesNotMatch(fs.readFileSync(new URL(file, import.meta.url), 'utf8'), /QUOTE_BACKSPACE|quote_backspace/, `${file} has no quote-Backspace setting`);
  }
});
