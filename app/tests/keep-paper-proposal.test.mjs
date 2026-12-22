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
const blockOps = require('./paper-block-ops');
const pd = require('../shared/portabledoc');
const source = fs.readFileSync(main, 'utf8');
const start = source.indexOf("  handle('docs:resolvePaperProposal',");
const end = source.indexOf("  handle('docs:exportMarkdown',", start);

async function fixture(t, markdown, mode = 'replace_block') {
  const config = { enabled: true, writes: true, server: 'https://library.invalid' };
  const directory = tempFolder('bd-keep-');
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const documents = createDocuments(createStore(directory));
  const proposal = documents.addPaperProposal('note', { mode, blockIndex: 1, markdown }, config);
  const pending = () => documents.paperProposals('note', config);
  const paperConnection = createPaperConnection({ config: () => config });
  const view = { id: 'note', rev: 7, bpmlView: 'a'.repeat(64) };
  const paper = { id: 'note', rev: 7, blocks: [{ id: 'title' }, { id: 'body' }, { id: 'tail' }], view };
  let { binding } = await paperConnection.read(undefined, () => paper);
  let rev = paper.rev;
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
  const reload = async () => {
    const read = await paperConnection.read(binding, () => barkpark.getPaper());
    binding = read.binding;
    rev = read.value.rev;
  };
  const keep = (accept = true) => resolve({ slug: 'note', proposalId: proposal.id, accept, rev, binding });
  return { keep, pending, proposal, posts, barkpark, view, reload };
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
  test('Keep replace_block sends a chain of ' + count, async t => {
    const paragraphs = ['A', 'B', 'C', 'D', 'E', 'F'].slice(0, count);
    const f = await fixture(t, paragraphs.join('\n\n'));
    const result = await f.keep();
    assert.equal(f.posts.length, 1);
    const [{ ops, ifRev, bpmlView }] = f.posts;
    checkReplacement(ops, paragraphs);
    assert.ok(ops.every(op => op.block.id));
    assert.equal(new Set(ops.map(op => op.block.id)).size, count);
    assert.equal(ifRev, f.view.rev);
    assert.equal(bpmlView, f.view.bpmlView);
    assert.equal(result.ok, true);
    assert.deepEqual(f.pending(), []);
  });
}

test('the main-process builder turns 1, 2, 3 and 6 paragraphs into one chained op each', () => {
  for (const count of [1, 2, 3, 6]) {
    const paragraphs = ['A', 'B', 'C', 'D', 'E', 'F'].slice(0, count);
    const parsed = pd.markdownToBlocks(paragraphs.join('\n\n'));
    // Parsed Markdown has no IDs; Keep and direct edits set them first. Neither may shorten the chain.
    for (const blocks of [parsed, parsed.map((block, i) => ({ ...block, id: 'given-' + i }))]) {
      const ops = blockOps.replaceBlockOps('body', blocks);
      checkReplacement(ops, paragraphs);
      assert.equal(new Set(ops.map(op => op.block.id)).size, count);
      if (blocks !== parsed) assert.deepEqual(ops.slice(1).map(op => op.block.id), blocks.slice(1).map(b => b.id));
    }
  }
});

test('Keep refuses a truncated batch before sending or removing the proposal', async t => {
  const f = await fixture(t, 'A\n\nB\n\nC');
  const build = blockOps.replaceBlockOps;
  t.mock.method(blockOps, 'replaceBlockOps', (...args) => build(...args).slice(0, 2));
  await assert.rejects(f.keep(), /Nothing was sent/);
  assert.equal(f.posts.length, 0);
  assert.deepEqual(f.pending(), [f.proposal]);
});

test('Keep retains a proposal when Barkpark confirms only two of three operations', async t => {
  const f = await fixture(t, 'A\n\nB\n\nC');
  f.barkpark.applyOps = async (c, slug, ops) => {
    assert.equal(ops.length, 3);
    assert.deepEqual(f.pending(), [f.proposal]);
    return { rev: 8, opCount: 2 };
  };
  await assert.rejects(f.keep(), /did not confirm the complete change/);
  assert.deepEqual(f.pending(), [f.proposal]);
  await f.keep(false);
  assert.deepEqual(f.pending(), []);
});

test('Keep excludes another Keep or Discard until confirmation', async t => {
  const f = await fixture(t, 'A\n\nB\n\nC');
  const send = f.barkpark.applyOps;
  f.barkpark.applyOps = async (...args) => {
    f.barkpark.applyOps = send;
    await assert.rejects(f.keep(), /already being applied/);
    await assert.rejects(f.keep(false), /already being applied/);
    assert.deepEqual(f.pending(), [f.proposal]);
    return send(...args);
  };
  await f.keep();
  assert.equal(f.posts.length, 1);
  assert.deepEqual(f.pending(), []);
});

test('Keep leaves a conflicted proposal available for Discard', async t => {
  const f = await fixture(t, 'A');
  f.barkpark.getPaper = async () => ({ rev: 8 });
  assert.equal((await f.keep()).conflict, true);
  assert.deepEqual(f.pending(), [f.proposal]);
  await f.keep(false);
  assert.deepEqual(f.pending(), []);
  assert.equal(f.posts.length, 0);
});

test('Keep cannot append a replacement when the target vanished', async t => {
  const f = await fixture(t, 'A');
  f.barkpark.getPaper = async () => ({ rev: 7, blocks: [] });
  await assert.rejects(f.keep(), /no longer exists/);
  assert.deepEqual(f.pending(), [f.proposal]);
  assert.equal(f.posts.length, 0);
});

test('Keep after a lost reply cannot insert B and C twice', async t => {
  const f = await fixture(t, 'A\n\nB\n\nC');
  const paper = await f.barkpark.getPaper();
  const attempts = [];
  f.barkpark.getPaper = async () => structuredClone(paper);
  f.barkpark.applyOps = async (c, slug, ops, rev, view) => {
    assert.equal(rev, paper.rev);
    assert.equal(view.bpmlView, attempts.length ? paper.view.bpmlView : f.view.bpmlView);
    attempts.push(ops.map(op => op.block.id));
    const next = paper.blocks.slice();
    for (const op of ops) {
      if (op.op === 'replace-block') next[next.findIndex(b => b.id === op.id)] = op.block;
      else {
        if (next.some(b => b.id === op.block.id)) throw Object.assign(new Error('Duplicate block ID'), { code: 'duplicate_id' });
        next.splice(next.findIndex(b => b.id === op.afterId) + 1, 0, op.block);
      }
    }
    paper.blocks = next;
    paper.rev++;
    paper.view = { id: slug, rev: paper.rev, bpmlView: 'c'.repeat(64) };
    throw new Error('Reply lost');
  };

  await assert.rejects(f.keep(), /Reply lost/);
  assert.deepEqual(f.pending(), [f.proposal]);
  assert.equal((await f.keep()).conflict, true);
  await f.reload();
  await assert.rejects(f.keep(), { code: 'duplicate_id', message: /previous save may have succeeded/ });
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[1], attempts[0]);
  assert.deepEqual(paper.blocks.slice(1, -1).map(b => pd.blocksToText([b])), ['A', 'B', 'C']);
  assert.equal(paper.rev, 8);
  assert.deepEqual(f.pending(), [f.proposal]);
});

for (const mode of ['replace', 'append']) {
  test('Keep ' + mode + ' sends every new block', async t => {
    const f = await fixture(t, 'A\n\nB\n\nC', mode);
    await f.keep();
    const [{ ops }] = f.posts;
    const removed = mode === 'replace' ? ['title', 'body', 'tail'] : [];
    assert.deepEqual(ops.filter(op => op.op === 'remove-block').map(op => op.id), removed);
    assert.deepEqual(ops.slice(removed.length).map(op => op.op), Array(3).fill('append-block'));
    assert.deepEqual(ops.slice(removed.length).map(op => pd.blocksToText([op.block])), ['A', 'B', 'C']);
    assert.deepEqual(f.pending(), []);
  });
}

test('Keep an empty Markdown replacement preserves the target as a blank paragraph', async t => {
  const f = await fixture(t, '');
  await f.keep();
  const [{ ops }] = f.posts;
  assert.deepEqual(ops, [{ op: 'replace-block', id: 'body', block: { id: 'body', type: 'paragraph', content: [] } }]);
  assert.deepEqual(f.pending(), []);
});
