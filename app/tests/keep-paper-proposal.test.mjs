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

async function fixture(t, markdown) {
  const config = { enabled: true, writes: true, server: 'https://library.invalid' };
  const directory = tempFolder('bd-keep-');
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const documents = createDocuments(createStore(directory));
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
  const keep = (accept = true) => resolve({ slug: 'note', proposalId: proposal.id, accept, rev: 7, binding });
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

test('Keep refuses a truncated batch before sending or removing the proposal', async t => {
  const f = await fixture(t, 'A\n\nB\n\nC');
  const build = pd.replaceBlockOps;
  t.mock.method(pd, 'replaceBlockOps', (...args) => build(...args).slice(0, 2));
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
