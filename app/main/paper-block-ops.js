// Barkpark ops from blocks that are already parsed: Keep on a proposal (main.js) and an assistant's direct
// block edit (agent-edits.js). Every block becomes exactly one op, in the order the person read them.
const crypto = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');

function appendOps(blocks) { return blocks.map(block => ({ op: 'append-block', block })); }
// The first block takes the target's place and keeps its ID. Each later one goes after the block before it.
function replaceBlockOps(id, blocks) {
  const [first, ...rest] = blocks;
  if (!first) return [{ op: 'remove-block', id }];
  const ops = [{ op: 'replace-block', id, block: { ...first, id } }];
  let afterId = id;
  for (const block of rest) {
    // An insert can anchor the next one only if its ID is known before sending.
    const inserted = block.id ? block : { ...block, id: 'agent-' + crypto.randomUUID() };
    ops.push({ op: 'insert-after', afterId, block: inserted });
    afterId = inserted.id;
  }
  return ops;
}
function replaceAllOps(existing, blocks) {
  return [...(existing || []).filter(b => b?.id).map(b => ({ op: 'remove-block', id: b.id })), ...appendOps(blocks)];
}

// Keep may replace text only when the proposal proves which text it was made for: `proposal.before` holds those
// blocks as they were then (every block for replace, otherwise the one target). A position alone is no
// proof, because a paragraph added above moves it. Returns the blocks to replace, or refuses before anything is sent.
function provenTarget(proposal, blocks) {
  const refuse = (code, message) => { throw Object.assign(new Error(message), { code, status: 409 }); };
  const { mode, before } = proposal, one = mode !== 'replace';
  if (!Array.isArray(before) || (one && (before.length !== 1 || !before[0]?.id))) {
    refuse('proposal_target_unknown', 'This proposal does not say which text it was made for, so Keep could replace something else. Nothing was changed. Copy what you need from the proposal, then discard it.');
  }
  const target = one ? blocks.filter(block => block?.id === before[0].id) : blocks;
  if (one && !target.length) refuse('proposal_target_missing', 'The proposed block no longer exists. Nothing was changed. The proposal is still pending.');
  if (!isDeepStrictEqual(target, before)) {
    refuse('proposal_target_changed', 'The text changed after this proposal was made. Nothing was changed: your text is kept and the proposal is still pending.');
  }
  return target;
}

module.exports = { appendOps, replaceBlockOps, replaceAllOps, provenTarget };
