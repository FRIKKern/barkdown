// Barkpark ops from blocks that are already parsed: Keep on a proposal (main.js) and an assistant's direct
// block edit (agent-edits.js). Every block becomes exactly one op, in the order the person read them.
const crypto = require('node:crypto');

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

module.exports = { appendOps, replaceBlockOps, replaceAllOps };
