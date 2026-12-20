import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import { tempFolder } from './lib/temp-folder.mjs';

const main = new URL('../main/main.js', import.meta.url);
const require = createRequire(main);
const { createDocuments } = require('./documents');
const { createStore } = require('./store');
const { createPaperConnection } = require('./paper-connection');
const { batch } = require('./paper-view');
const pd = require('../shared/portabledoc');
const source = fs.readFileSync(main, 'utf8');
const start = source.indexOf("  handle('docs:resolvePaperProposal',");
const end = source.indexOf("  handle('docs:exportMarkdown',", start);

async function fixture(markdown) {
  const config = { enabled: true, writes: true, server: 'https://library.invalid' };
  const documents = createDocuments(createStore(tempFolder('bd-keep-')));
  const proposal = documents.addPaperProposal('note', { mode: 'replace_block', blockIndex: 1, markdown }, config);
  const pending = () => documents.paperProposals('note', config);
  const paperConnection = createPaperConnection({ config: () => config });
  const view = { id: 'note', rev: 7, bpmlView: 'a'.repeat(64) };
  const paper = { id: 'note', rev: 7, blocks: [{ id: 'title' }, { id: 'body' }, { id: 'tail' }], view };
  const { binding } = await paperConnection.read(undefined, () => paper);
  const posts = [];
  const barkpark = {
    // A fresh guard read must not lend its fingerprint to the original proposal.
    getPaper: async () => ({ ...paper, view: { ...view, bpmlView: 'b'.repeat(64) } }),
    applyOps: async (c, slug, ops, rev, proof) => {
      posts.push(batch(slug, ops, rev, proof));
      return { rev: 8, opCount: ops.length };
    },
  };
  // Exercise the registered Keep handler without starting Electron (as in paper-view.test.mjs).
  let resolve;
  vm.runInNewContext(source.slice(start, end), {
    handle: (_, fn) => { resolve = fn; }, require, documents, paperConnection, barkpark,
  });
  const keep = () => resolve({ slug: 'note', proposalId: proposal.id, accept: true, rev: 7, binding });
  return { keep, pending, proposal, posts, barkpark, view };
}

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
  test('Keep replace_block sends a chain of ' + count, async () => {
    const paragraphs = ['A', 'B', 'C', 'D', 'E', 'F'].slice(0, count);
    const f = await fixture(paragraphs.join('\n\n'));
    const result = await f.keep();
    assert.equal(f.posts.length, 1);
    const [{ ops, ifRev, bpmlView }] = f.posts;
    checkReplacement(ops, paragraphs);
    assert.equal(ifRev, f.view.rev);
    assert.equal(bpmlView, f.view.bpmlView);
    assert.equal(result.ok, true);
    assert.deepEqual(f.pending(), []);
  });
}
