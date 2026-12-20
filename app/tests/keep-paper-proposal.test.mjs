import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const pd = require('../shared/portabledoc');

function checkReplacement(ops, paragraphs) {
  assert.equal(ops.length, paragraphs.length, 'one operation per proposed paragraph');
  assert.equal(ops[0].op, 'replace-block');
  assert.equal(ops[0].id, 'body');
  assert.equal(ops[0].block.id, 'body');
  assert.deepEqual(ops.map(op => pd.blocksToText([op.block])), paragraphs);
  for (let i = 1; i < paragraphs.length; i++) {
    assert.equal(ops[i].op, 'insert-after');
    assert.ok(ops[i].afterId);
    assert.equal(ops[i].afterId, ops[i - 1].block.id);
  }
}

for (const count of [1, 2, 3, 6]) {
  test('Keep replace_block builds a chain of ' + count, () => {
    const paragraphs = ['A', 'B', 'C', 'D', 'E', 'F'].slice(0, count);
    checkReplacement(pd.replaceBlockOps('body', paragraphs.join('\n\n')), paragraphs);
  });
}
