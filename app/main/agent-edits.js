// Direct, revision-checked document edits shared by the API and signed-in providers.
const crypto = require('crypto');
const fs = require('node:fs');
const path = require('node:path');
const barkpark = require('./barkpark');
const { markdownToDoc } = require('../shared/markdown');
const { blocksToText, blocksAfter } = require('../shared/portabledoc');
const { isDeepStrictEqual } = require('node:util');
const { markdownHolds, markdownLoss, markdownWithLinks } = require('../shared/markdown-holds');
const { replaceBlockOps } = require('./paper-block-ops');
const paperView = require('./paper-view');

function createAgentEdits({ store, documents, retiredLegacyWrites = false }) {
const writer = documents.writer || require('./writer-admission').writerForStore(store);
const legacyRetired = () => Object.assign(new Error('Notes live on Paper now. This legacy note is read-only; open it as a Paper (bp:) or enable the profile’s local runtime.'), { code: 'BARKDOWN_LEGACY_RETIRED' });
const ownership = require('./paper-evidence-owner').createPaperEvidenceOwner(store);
const receiptPath = id => 'agent-edits/' + crypto.createHash('sha256').update(id).digest('hex') + '.json';
const ownedPath = (id, owner) => 'agent-edits/remote-' + crypto.createHash('sha256').update(JSON.stringify([id, owner])).digest('hex') + '.json';
// A refusal before anything is sent carries a 409, so the writer fence records it as answered, not as an
// uncertain write that would hold back an export or the Paper switch until the process ends (C095).
const refused = message => Object.assign(new Error(message), { status: 409 });
const unacknowledged = () => new Error('Barkpark did not confirm the complete edit. Read the paper before retrying.');
// Markdown conversion and cell patches are pure and run before anything is sent, so their errors are refusals too.
const unsent = convert => { try { return convert(); } catch (error) { throw refused(error.message); } };
async function withReceipt(id, config, operation) {
  const owner = id.startsWith('bp:') ? ownership.identify(config, { create: true }) : null;
  const name = owner ? ownedPath(id, owner) : receiptPath(id), file = store.filePath(name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const busy = 'Another agent edit is running for this document. Read it again before retrying.';
  let lease;
  try { lease = require('./file-lease').acquireFileLease(store.filePath(name + '.lock'), { completeOwner: true, busy }); }
  catch (error) { if (error.message === busy) error.status = 409; throw error; }
  try {
    let previous = null;
    try { previous = fs.readFileSync(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    return await operation(receipt => require('./atomic-write').atomicWrite(file, Buffer.from(JSON.stringify(receipt, null, 2) + '\n'), {
      expectedBytes: previous, assertOwned: () => { store.filePath(name); lease.assertOwned(); },
    }));
  } finally { lease.release(); }
}
function latest(id, config) {
  if (!id.startsWith('bp:')) return store.readJson(receiptPath(id), null);
  const owner = config ? ownership.identify(config) : null;
  const owned = owner && store.readJson(ownedPath(id, owner), null);
  if (owned) { ownership.assert(owned, config); if (owned.documentId !== id) throw require('./paper-evidence-owner').ownerError(); return owned; }
  const legacy = store.readJson(receiptPath(id), null);
  return legacy ? { ...legacy, undoUnavailable: require('./paper-evidence-owner').unavailable } : null;
}
function remote(config) {
  if (!config?.enabled || !config.writes) throw refused('Live editing is off. Enable Barkpark live editing before changing this paper.');
  const notes = require('./draft-notes').ownedDraftNotes(store, config);
  return {
    get: slug => notes && slug.startsWith('drafts.') ? notes.read(slug) : config.viaCli ? barkpark.cliGetPaper(slug, config.cliRouting) : barkpark.getPaper(config, slug),
    apply: (slug, ops, rev, view) => notes && slug.startsWith('drafts.') ? notes.apply(slug, ops, rev, view) : config.viaCli ? barkpark.cliApplyOps(slug, ops, rev, config.cliRouting, view) : barkpark.applyOps(config, slug, ops, rev, view),
  };
}
function validate(input, blocks) {
  if (!['append', 'replace', 'replace_block'].includes(input.mode) || typeof input.markdown !== 'string') throw refused('Invalid document edit.');
  if (input.mode === 'replace_block' && (!Number.isInteger(input.blockIndex) || !(input.blockIndex in (input.seen || blocks)))) throw refused('Block no longer exists. Read the document again.');
}
function guard(actual, expected) {
  if (expected == null) throw refused('Read the document before editing it.');
  if (actual !== expected) throw refused('Document changed since it was read. Read it again before editing.');
}
// An edit is made on the text that was read.
const guardBlocks = (view, blocks) => { if (!paperView.sameBlocks(view, blocks)) throw refused('Document changed since it was read. Read it again before editing.'); };
// Whether a note read back holds the text that was read with this edit in it, and nothing else. The library may add
// fields of its own to a block an edit wrote: its type and words tell it is the same.
function isEdit(before, ops, saved) {
  const expected = blocksAfter(before, ops), own = new Set(ops.map(op => op.id ?? op.block?.id));
  const same = (block, there) => block.type === there?.type && blocksToText([block]) === blocksToText([there]) && (block.id ? block.id === there.id && own.has(block.id) : true);
  return expected !== null && expected.length === saved.length && expected.every((block, i) => paperView.digest(block) === paperView.digest(saved[i]) || same(block, saved[i]));
}
// The note as a saved edit left it: what the next edit, or Undo, is compared with. null when it cannot be read back,
// or when it holds words nobody has read yet.
async function readBack(api, slug, result, before, ops) {
  try {
    const saved = await api.get(slug);
    if (saved.rev !== result.rev || !Array.isArray(saved.blocks) || !isEdit(before || [], ops, saved.blocks)) return null;
    paperView.remember({ view: result.view, blocks: saved.blocks });
    return paperView.digest(saved.blocks);
  } catch { return null; }
}
// The block an assistant means is the one it read under that number, found again by its ID: an earlier edit may have
// moved it. Gone, or no longer as it was read, and the edit is refused.
function readTarget(input, blocks) {
  if (input.mode !== 'replace_block') return -1;
  if (!Array.isArray(input.seen)) throw refused('Read the document before editing it.');
  const read = input.seen[input.blockIndex], at = read?.id ? blocks.findIndex(block => block?.id === read.id) : -1;
  if (at < 0 || blocks.findLastIndex(block => block?.id === read.id) !== at || !isDeepStrictEqual(blocks[at], read)) {
    throw refused(`Nothing was changed. Block ${input.blockIndex} is not in the document as you last read it. Read the document again and use its new numbers.`);
  }
  return at;
}
// Paragraphs with a look of their own. One new paragraph in place of one of them keeps that look.
const STYLED = new Set(['eyebrow', 'ingress', 'pullquote']);
// One new block in place of one of its kind keeps what Markdown has no sign for: that look, and its alignment.
function restyled(block, added) {
  const type = STYLED.has(block?.type) ? 'paragraph' : block?.type, { align, ...bare } = block || {};
  if (added.length !== 1 || added[0].type !== type || !['paragraph', 'heading'].includes(type) || (type === block.type && !align)) return null;
  return markdownHolds({ ...bare, type }) ? [{ ...added[0], type: block.type, ...(align ? { align } : {}) }] : null;
}
// The assistant reads a note as Markdown. What Markdown cannot hold (a picture, a callout, a formula in a line) is not in
// what it writes back, so an edit over it would delete it and still be reported as saved. Refused before anything is sent.
function keepUnwritten(input, blocks, over, added) {
  const same = input.mode === 'replace_block' && restyled(over[0], added);
  if (same) return same;
  // Named by the number the assistant read; a block added since has none.
  const number = block => { const read = input.seen && block?.id ? input.seen.findIndex(b => b?.id === block.id) : blocks.indexOf(block); return read < 0 ? 'new' : read; };
  const lost = over.map(block => [block, markdownLoss(block)]).filter(([, loss]) => loss !== null)
    .map(([block, loss]) => `[${number(block)}] ${block?.type || 'unknown'}${loss ? ` (${loss})` : ''}`);
  if (!lost.length) return added;
  const named = lost.slice(0, 12).join(', ') + (lost.length > 12 ? ` and ${lost.length - 12} more` : '');
  throw refused(`Nothing was changed. This edit would delete content that Markdown cannot hold: ${named}. `
    + 'Leave those blocks in place: edit the text blocks around them one at a time with replace_block, or add text with append. '
    + 'To change cells in a table, use edit_table. To change or remove those blocks themselves, ask the person to do it in the note.');
}
async function apply(input, config, persist) {
  const { id, baseRev } = input;
  config = config && structuredClone(config);
  const paperOwner = id.startsWith('bp:') ? ownership.identify(config, { create: true }) : undefined;
  let before, afterRev, view, afterBlocks, at = input.blockIndex, rewrote;
  if (id.startsWith('bp:')) {
    const api = remote(config), slug = id.slice(3);
    before = await api.get(slug);
    guard(before.rev, baseRev);
    const blocks = before.blocks;
    if (!Array.isArray(blocks)) throw refused('This paper has no editable blocks.');
    guardBlocks(input.view, blocks);
    validate(input, blocks);
    if (input.cut != null && (input.mode === 'replace' || (input.mode === 'replace_block' && input.blockIndex >= input.cut))) {
      throw refused(`Nothing was changed. This document is too long to be read whole: ${input.cut ? `only blocks 0 to ${input.cut - 1} were shown in full` : 'no block was shown in full'}, and this edit would delete words that were cut off. `
        + (input.cut ? 'Edit those blocks one at a time with replace_block, or add text with append. ' : 'You can add text with append. ') + 'To change the rest, ask the person to do it in the note.');
    }
    if (input.mode === 'replace_block') at = readTarget(input, blocks);
    const over = input.mode === 'replace' ? require('./paper-edit-ops').editableBody(blocks) : input.mode === 'replace_block' ? [blocks[at]] : [];
    const written = unsent(() => markdownWithLinks(input.markdown, { over, note: blocks, met: input.met })).map(block => ({ ...block, id: 'agent-' + crypto.randomUUID() }));
    if (input.mode === 'replace_block' && over[0].locked) throw refused('This block is locked. Agent body edits preserve the title and locked slots.');
    const added = keepUnwritten(input, blocks, over, written);
    let ops;
    if (input.mode === 'append') ops = added.map(block => ({ op: 'append-block', block }));
    else if (input.mode === 'replace') ops = require('./paper-edit-ops').replaceBody(blocks, added);
    else ops = replaceBlockOps(rewrote = blocks[at].id, added);
    // The guard read above builds ops. It cannot replace the view that the
    // assistant saw when it chose the edit, even at an identical revision.
    const result = await api.apply(slug, ops, baseRev, input.view);
    view = result.view;
    if (!Number.isFinite(result.rev) || !paperView.confirmed(result, ops)) throw unacknowledged();
    afterRev = result.rev;
    afterBlocks = await readBack(api, slug, result, before.blocks, ops);
  } else {
    // What the retired app wrote (legacy retirement R4): reachable only from fixtures that build
    // libraries of that era, through `retiredLegacyWrites`; the app never passes it.
    documents.reload(id);
    before = structuredClone(documents.get(id));
    if (!before) throw new Error('Document not found.');
    guard(before.rev, baseRev);
    const blocks = before.content.content || [];
    validate(input, blocks);
    const added = markdownToDoc(input.markdown).content;
    const content = input.mode === 'replace' ? added : input.mode === 'append' ? [...blocks, ...added] : [...blocks.slice(0, input.blockIndex), ...added, ...blocks.slice(input.blockIndex + 1)];
    const result = documents.save({ id, baseRev, content: { type: 'doc', content }, actor: 'agent', summary: input.summary || 'Assistant edit' });
    if (result.conflict) throw new Error('Document changed. Read it again before editing.');
    afterRev = result.doc.rev;
  }
  const receipt = { id: crypto.randomUUID(), documentId: id, ...(paperOwner ? { paperOwner } : {}), beforeRev: before.rev, afterRev, ...(afterBlocks !== undefined ? { afterBlocks } : {}), mode: input.mode, blockIndex: at, summary: input.summary, at: new Date().toISOString(), before: id.startsWith('bp:') ? { blocks: before.blocks } : { content: before.content, title: before.title } };
  persist(receipt);
  // For the next edit in this run (agent-readings.js), not for the receipt on disk.
  return { ...receipt, ...(view ? { view } : {}), ...(rewrote ? { rewrote } : {}) };
}
async function applyTable(input, config, persist) {
  if (typeof input.id !== 'string' || !input.id.startsWith('bp:')) throw refused('Structured table edits require a Barkpark paper.');
  config = structuredClone(config);
  const paperOwner = ownership.identify(config, { create: true });
  const api = remote(config), slug = input.id.slice(3), before = await api.get(slug);
  guard(before.rev, input.baseRev);
  guardBlocks(input.view, before.blocks);
  const matches = (before.blocks || []).map((block, index) => ({ block, index })).filter(item => item.block.id === input.blockId);
  if (typeof input.blockId !== 'string' || !input.blockId || matches.length !== 1) throw refused('Table identity no longer resolves uniquely. Read it again.');
  if (input.seen && !input.seen.some(block => block?.id === input.blockId)) throw refused('Nothing was changed. This table is not the one you last read. Read the document again before editing its cells.');
  const { block, index } = matches[0];
  const patch = unsent(() => require('../shared/table-edits').tablePatch(block, input.cells));
  const ops = [{ op: 'patch-block', id: block.id, patch }];
  const result = await api.apply(slug, ops, input.baseRev, input.view);
  if (!Number.isFinite(result.rev) || !paperView.confirmed(result, ops)) throw unacknowledged();
  const afterBlocks = await readBack(api, slug, result, before.blocks, ops);
  const receipt = { id: crypto.randomUUID(), documentId: input.id, beforeRev: before.rev, afterRev: result.rev, afterBlocks, mode: 'replace_block', blockIndex: index, blockId: block.id, summary: input.summary || 'Edited table cells', at: new Date().toISOString(), before: { blocks: before.blocks } };
  receipt.paperOwner = paperOwner;
  persist(receipt);
  return result.view ? { ...receipt, view: result.view } : receipt;
}
async function undo(id, editId, config, persist) {
  config = config && structuredClone(config);
  const edit = latest(id, config);
  const gone = () => refused('This edit is no longer available to undo.');
  if (!edit) throw gone();
  if (id.startsWith('bp:')) ownership.assert(edit, config);
  if (edit.id !== editId || edit.undone) throw gone();
  let result;
  if (id.startsWith('bp:')) {
    const api = remote(config), slug = id.slice(3), current = await api.get(slug);
    guard(current.rev, edit.afterRev);
    // Receipts written before `afterBlocks` have none.
    if (edit.afterBlocks === null) throw refused('This edit could not be compared with the note as it is now, so Undo changed nothing.');
    if (edit.afterBlocks && edit.afterBlocks !== paperView.digest(current.blocks)) throw refused('Document changed since this edit, so Undo changed nothing.');
    const ops = require('./paper-edit-ops').restoreBlocks(current.blocks, edit.before.blocks);
    result = await api.apply(slug, ops, current.rev, current.view);
    if (!Number.isSafeInteger(result.rev) || result.rev < current.rev || !paperView.confirmed(result, ops)) throw new Error('Undo was not acknowledged. Read the paper before retrying.');
    result = { ...result, afterBlocks: await readBack(api, slug, result, current.blocks, ops) };
  } else {
    documents.reload(id);
    guard(documents.get(id)?.rev, edit.afterRev);
    result = documents.save({ id, baseRev: edit.afterRev, ...edit.before, actor: 'you', summary: 'Undid assistant edit' });
    if (result.conflict) throw new Error('Document changed; Undo was not applied.');
  }
  persist({ ...edit, undone: true });
  return result;
}
return {
  // Legacy retirement R4: a legacy note is refused before the writer is asked, so nothing is left uncertain.
  apply: async (input, config) => { if (!String(input?.id || '').startsWith('bp:') && !retiredLegacyWrites) throw legacyRetired(); return writer.run('agent-edit.apply', () => withReceipt(input.id, config, persist => apply(input, config, persist))); },
  applyTable: async (input, config) => writer.run('agent-edit.table', () => withReceipt(input.id, config, persist => applyTable(input, config, persist))),
  undo: async (id, editId, config) => { if (!String(id || '').startsWith('bp:') && !retiredLegacyWrites) throw legacyRetired(); return writer.run('agent-edit.undo', () => withReceipt(id, config, persist => undo(id, editId, config, persist))); }, latest,
};
}
module.exports = { ...createAgentEdits({ store: require('./store'), documents: require('./documents') }), createAgentEdits };
