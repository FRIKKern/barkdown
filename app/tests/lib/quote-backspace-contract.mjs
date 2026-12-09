// The quote-Backspace contract an editor regression run targets (D-quote-backspace in docs/DESIGN-DECISIONS.md).
// The run DECLARES it in BARKDOWN_PARITY_QUOTE_BACKSPACE; nothing here reads the observed result to
// pick one, and a missing or unknown declaration fails before any server request or Electron launch.
//
//   paragraph  Barkpark 694b4d290 (#21524) and later: Backspace at a quote's start turns it into a
//              paragraph in place. Same bpId, same inline content; the preceding block is untouched.
//   join       Barkpark before 694b4d290 (e.g. the 944a57a1e baseline of the C097 matrix): the quote's
//              inline content joins the preceding paragraph and the quote block is removed.
//
// Removal: the `join` mode, the variable and parity.yml's `quote_backspace` input exist only for runs
// against a Barkpark older than 694b4d290. app/BARKPARK_REF has descended from 694b4d290 since the pin
// moved to 1482fb67 (26 October 2026), so the pinned baseline already has the paragraph behaviour.
// Delete them, and hard-code `paragraph`, in the change that stops dispatching parity runs against
// pre-694b4d290 Barkpark refs; until then a run against such a ref must declare `join`.
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';

export const QUOTE_BACKSPACE_ENV = 'BARKDOWN_PARITY_QUOTE_BACKSPACE';
export const QUOTE_BACKSPACE_CONTRACTS = Object.freeze(['paragraph', 'join']);
// First Barkpark commit with the paragraph behaviour (FRIKKern/barkpark#21524).
export const PARAGRAPH_SINCE = '694b4d2901965bb13da0f14e7c652e34bd6e90de';

export function declaredQuoteBackspace(env = process.env) {
  const value = env[QUOTE_BACKSPACE_ENV];
  if (value === undefined || value === '') {
    throw new Error(`${QUOTE_BACKSPACE_ENV} is not set. Declare the backend's quote-Backspace contract: 'paragraph' for Barkpark ${PARAGRAPH_SINCE.slice(0, 9)} or later (app/BARKPARK_REF), 'join' for an older Barkpark. A run never infers it from the result.`);
  }
  if (!QUOTE_BACKSPACE_CONTRACTS.includes(value)) {
    throw new Error(`${QUOTE_BACKSPACE_ENV}=${JSON.stringify(value)} is not a known quote-Backspace contract; use one of ${QUOTE_BACKSPACE_CONTRACTS.join(', ')}.`);
  }
  return value;
}

function knownContract(contract) {
  if (!QUOTE_BACKSPACE_CONTRACTS.includes(contract)) throw new Error(`Unknown quote-Backspace contract ${JSON.stringify(contract)}`);
}
const textOf = node => node.text || (node.content || []).map(textOf).join('');
const idOf = node => node?.attrs?.bpId ?? null;

// The whole document the declared contract predicts from the document before the keypress.
// `paragraphAttrs` are the editor schema's attributes for a fresh paragraph (bpType 'paragraph'),
// which the in-place conversion gives the quote before restoring its bpId.
export function expectedQuoteBackspace(before, contract, { paragraphAttrs, quoteText = 'quoted' } = {}) {
  knownContract(contract);
  const expected = structuredClone(before);
  const index = expected.content.findIndex(node => node.type === 'blockquote' && textOf(node) === quoteText);
  assert.ok(index > 0, `fixture needs a quote reading ${JSON.stringify(quoteText)} after another block`);
  const quote = expected.content[index];
  const quoteId = idOf(quote);
  if (contract === 'paragraph') {
    assert.ok(paragraphAttrs && paragraphAttrs.bpType === 'paragraph', 'paragraph contract needs the schema paragraph attributes');
    assert.equal(typeof quoteId, 'string', 'the quote must have an identity before Backspace for the paragraph contract to keep it');
    expected.content[index] = { type: 'paragraph', attrs: { ...paragraphAttrs, bpId: quoteId }, ...(quote.content ? { content: quote.content } : {}) };
  } else {
    const previous = expected.content[index - 1];
    assert.equal(previous.type, 'paragraph', 'join contract needs a paragraph before the quote');
    previous.content ||= [];
    for (const inline of quote.content || []) {
      const last = previous.content.at(-1);
      if (last?.type === 'text' && inline.type === 'text' && isDeepStrictEqual(last.marks || [], inline.marks || [])) last.text += inline.text;
      else previous.content.push(inline);
    }
    expected.content.splice(index, 1);
  }
  return { expected, index, quoteId, ids: expected.content.map(idOf) };
}

// The canvas document after Backspace. `normalize` is the suite's identity filter for IDs that
// native history may regenerate; block identities are checked separately and exactly, so a
// neighbour that had an identity keeps it and the paragraph contract keeps the quote's.
export function assertQuoteBackspace(doc, before, contract, { paragraphAttrs, quoteText, normalize = value => value } = {}) {
  const { expected, index, quoteId, ids } = expectedQuoteBackspace(before, contract, { paragraphAttrs, quoteText });
  assert.equal(doc.content.length, expected.content.length, `${contract}: top-level block count`);
  ids.forEach((id, i) => { if (id !== null) assert.equal(idOf(doc.content[i]), id, `${contract}: block ${i} keeps identity ${id}`); });
  if (contract === 'paragraph') {
    assert.equal(doc.content[index].type, 'paragraph', 'paragraph: the quote is now a paragraph');
    assert.equal(idOf(doc.content[index]), quoteId, 'paragraph: the conversion keeps the quote identity');
  }
  assert.deepEqual(normalize(doc), normalize(expected), `${contract}: whole document, rich marks, links and siblings`);
  return { index, quoteId, ids };
}

// The acknowledged server blocks, against the server blocks before the keypress. The suite already
// requires the server to hold exactly the canvas snapshot; this pins the identities and the type.
export function assertServerQuoteBackspace(afterBlocks, beforeBlocks, contract, quoteId) {
  knownContract(contract);
  assert.equal(typeof quoteId, 'string', 'server check needs the quote identity');
  const beforeIds = beforeBlocks.map(block => block.id);
  const afterIds = afterBlocks.map(block => block.id);
  const quote = beforeBlocks.find(block => block.id === quoteId);
  assert.ok(quote, `server held quote ${quoteId} before Backspace`);
  assert.notEqual(quote.type, 'paragraph', 'server block was a quote before Backspace');
  if (contract === 'paragraph') {
    assert.deepEqual(afterIds, beforeIds, 'paragraph: server keeps every block identity and order');
    assert.equal(afterBlocks.find(block => block.id === quoteId).type, 'paragraph', 'paragraph: server holds the quote identity as a paragraph');
  } else {
    assert.deepEqual(afterIds, beforeIds.filter(id => id !== quoteId), 'join: server drops only the quote block');
  }
}
