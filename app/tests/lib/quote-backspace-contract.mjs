// The quote-Backspace contract editor regression runs assert (D-quote-backspace in docs/DESIGN-DECISIONS.md).
// Owner ruling 2026-10-03, Barkpark 694b4d290 (#21524): Backspace at a quote's start turns it into a paragraph
// in place. Same bpId, same inline content with its marks and links; the preceding block is untouched.
//
// There is one contract and no setting. Draft PR78 carried a `join` mode for Barkpark before 694b4d290;
// it was removed once app/BARKPARK_REF (1482fb67 since 26 October 2026) had the paragraph behaviour.
// The run does not infer the backend from the result: before the suite runs, assertParagraphBackend()
// proves from the booted Barkpark checkout's history that it descends from 694b4d290, and refuses otherwise.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

// First Barkpark commit with the paragraph behaviour (FRIKKern/barkpark#21524).
export const PARAGRAPH_SINCE = '694b4d2901965bb13da0f14e7c652e34bd6e90de';
const SHA = /^[0-9a-f]{40}$/;
const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// The Barkpark checkout and commit this run booted. app/tests/ci/boot-barkpark.sh writes them into the
// runtime record. app/tests/status-shots-isolated.mjs passes the commit it verified (and a packaged
// release's folder) in the environment and resolves its checkout as below, from BARKDOWN_TEST_BP_SOURCE.
export function bootedBarkpark(env = process.env) {
  const file = env.BARKDOWN_OWNED_RUNTIME;
  if (!file) throw new Error('Quote-Backspace contract: this run has no runtime record (BARKDOWN_OWNED_RUNTIME), so the booted Barkpark cannot be checked.');
  let record;
  try { record = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (error) { throw new Error(`Quote-Backspace contract: the runtime record ${file} cannot be read (${error.message}).`); }
  if (record?.barkpark) return record.barkpark;
  if (env.BARKDOWN_SHOTS_BP_COMMIT) {
    const release = env.BARKDOWN_SHOTS_BP_RELEASE || '';
    return { source: release || path.resolve(env.BARKDOWN_TEST_BP_SOURCE || path.join(APP_DIR, '../../barkpark-editor')), commit: env.BARKDOWN_SHOTS_BP_COMMIT, release: Boolean(release) };
  }
  return {};
}

// Refuses, before the suite runs, a Barkpark that predates the paragraph behaviour or whose history
// cannot show it. A packaged release carries no history, so it cannot be proven either.
export function assertParagraphBackend({ source, commit, release } = {}, { since = PARAGRAPH_SINCE } = {}) {
  const fix = `Boot a Barkpark checkout at ${since.slice(0, 9)} or later (app/BARKPARK_REF is one).`;
  if (release) throw new Error(`Quote-Backspace contract: the booted Barkpark is a packaged release with no history to prove it descends from ${since.slice(0, 9)}. ${fix}`);
  if (typeof source !== 'string' || !source || typeof commit !== 'string' || !SHA.test(commit)) {
    throw new Error(`Quote-Backspace contract: the runtime record names no Barkpark checkout and commit (got ${JSON.stringify({ source, commit })}). ${fix}`);
  }
  const result = spawnSync('git', ['-C', source, 'merge-base', '--is-ancestor', since, commit], { encoding: 'utf8' });
  if (result.status === 0) return { source, commit, since };
  if (result.status === 1) {
    throw new Error(`Quote-Backspace contract: Barkpark ${commit.slice(0, 9)} does not descend from ${since.slice(0, 9)} (#21524), so it lacks the owner-ruled paragraph behaviour this suite asserts. ${fix}`);
  }
  throw new Error(`Quote-Backspace contract: cannot prove Barkpark ${commit.slice(0, 9)} descends from ${since.slice(0, 9)} in ${source} (git exit ${result.status ?? result.error?.code}: ${(result.stderr || '').trim()}). A shallow checkout needs its commit history. ${fix}`);
}

const textOf = node => node.text || (node.content || []).map(textOf).join('');
const idOf = node => node?.attrs?.bpId ?? null;

// Inline runs of a ProseMirror node: [{ text, marks: [type], href }].
export function canvasRuns(node) {
  if (node.type === 'text') return [{ text: node.text, marks: (node.marks || []).map(mark => mark.type), href: node.marks?.find(mark => mark.type === 'link')?.attrs?.href ?? null }];
  return (node.content || []).flatMap(canvasRuns);
}
// Inline runs of a server (PortableDoc) block. Marks are wrapper nodes (strong, em, link with href and
// children) around text leaves; leaf `marks` arrays are read too.
export function serverRuns(nodes, wrappers = [], href = null) {
  return (nodes || []).flatMap(node => {
    const leafMarks = (node.marks || []).map(mark => typeof mark === 'string' ? mark : mark?.type);
    const leafHref = (node.marks || []).find(mark => mark?.type === 'link')?.href ?? (node.marks || []).find(mark => mark?.type === 'link')?.attrs?.href;
    if (typeof node.value === 'string' || typeof node.text === 'string') return [{ text: node.value ?? node.text, marks: [...wrappers, ...leafMarks, ...(node.type === 'code' ? ['code'] : [])], href: leafHref ?? href }];
    const children = node.children || node.content;
    return serverRuns(children, [...wrappers, node.type], node.type === 'link' ? node.href ?? node.attrs?.href ?? href : href);
  });
}
const SYNONYMS = { bold: ['bold', 'strong'], italic: ['italic', 'em'], link: ['link'] };
// `required`: [{ text, mark, href? }]. Each must be one run carrying that mark (and link target).
export function assertRichRuns(runs, required, where) {
  for (const { text, mark, href } of required) {
    const names = SYNONYMS[mark] || [mark];
    const run = runs.find(r => r.text === text && r.marks.some(m => names.includes(m)) && (!href || r.href === href));
    assert.ok(run, `${where}: "${text}" carries ${mark}${href ? ` to ${href}` : ''} (runs: ${JSON.stringify(runs)})`);
  }
}

// The whole document the contract predicts from the document before the keypress.
// `paragraphAttrs` are the editor schema's attributes for a fresh paragraph (bpType 'paragraph'),
// which the in-place conversion gives the quote before restoring its bpId.
export function expectedQuoteBackspace(before, { paragraphAttrs, quoteText } = {}) {
  assert.equal(typeof quoteText, 'string', 'the fixture quote text is required');
  assert.ok(paragraphAttrs && paragraphAttrs.bpType === 'paragraph', 'the schema paragraph attributes are required');
  const expected = structuredClone(before);
  const index = expected.content.findIndex(node => node.type === 'blockquote' && textOf(node) === quoteText);
  assert.ok(index > 0, `fixture needs a quote reading ${JSON.stringify(quoteText)} after another block`);
  const quote = expected.content[index];
  const quoteId = idOf(quote);
  assert.equal(typeof quoteId, 'string', 'the quote must have an identity before Backspace for the conversion to keep it');
  expected.content[index] = { type: 'paragraph', attrs: { ...paragraphAttrs, bpId: quoteId }, ...(quote.content ? { content: quote.content } : {}) };
  return { expected, index, quoteId, ids: expected.content.map(idOf) };
}

// The canvas document after Backspace. `normalize` is the suite's filter for IDs native history may
// regenerate; block identities are checked separately and exactly, so a neighbour that had an identity
// keeps it and the quote keeps its own. `rich` lists the marks and links the quote must carry throughout.
export function assertQuoteBackspace(doc, before, { paragraphAttrs, quoteText, rich = [], normalize = value => value } = {}) {
  const { expected, index, quoteId, ids } = expectedQuoteBackspace(before, { paragraphAttrs, quoteText });
  assertRichRuns(canvasRuns(before.content[index]), rich, 'canvas quote before Backspace');
  assert.equal(doc.content.length, expected.content.length, 'no block is added or removed (the quote does not join the block above)');
  ids.forEach((id, i) => { if (id !== null) assert.equal(idOf(doc.content[i]), id, `block ${i} keeps identity ${id}`); });
  assert.equal(doc.content[index].type, 'paragraph', 'the quote is now a paragraph');
  assert.equal(idOf(doc.content[index]), quoteId, 'the conversion keeps the quote identity');
  assertRichRuns(canvasRuns(doc.content[index]), rich, 'canvas paragraph after Backspace');
  assert.deepEqual(normalize(doc), normalize(expected), 'whole document, rich marks, links and siblings');
  return { index, quoteId, ids };
}

// The acknowledged server blocks against the server blocks before the keypress. The suite already
// requires the server to hold exactly the canvas snapshot; this pins identities, type and saved content.
export function assertServerQuoteBackspace(afterBlocks, beforeBlocks, quoteId, { rich = [] } = {}) {
  assert.equal(typeof quoteId, 'string', 'server check needs the quote identity');
  const quote = beforeBlocks.find(block => block.id === quoteId);
  assert.ok(quote, `server held quote ${quoteId} before Backspace`);
  assert.equal(quote.type, 'blockquote', 'server block was a quote before Backspace');
  assertRichRuns(serverRuns(quote.content), rich, 'saved quote before Backspace');
  assert.deepEqual(afterBlocks.map(block => block.id), beforeBlocks.map(block => block.id), 'server keeps every block identity and order');
  const turned = afterBlocks.find(block => block.id === quoteId);
  assert.equal(turned.type, 'paragraph', 'server holds the quote identity as a paragraph');
  assert.deepEqual(turned.content, quote.content, 'server keeps the quote inline content');
  assertRichRuns(serverRuns(turned.content), rich, 'saved paragraph after Backspace');
}
