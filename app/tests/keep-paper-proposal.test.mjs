import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import { tempFolder } from './lib/temp-folder.mjs';

const main = new URL('../main/main.js', import.meta.url);
const require = createRequire(main);
const { createDocuments } = require('./documents');
const { createStore } = require('./store');
const { controller } = require('./writer-admission');
const realBarkpark = require('./barkpark');
const { createPaperConnection } = require('./paper-connection');
const { batch } = require('./paper-view');
const blockOps = require('./paper-block-ops');
const pd = require('../shared/portabledoc');
const source = fs.readFileSync(main, 'utf8');
const start = source.indexOf("  handle('docs:resolvePaperProposal',");
const end = source.indexOf("  handle('docs:exportMarkdown',", start);

const block = (id, value) => ({ id, type: 'paragraph', content: [{ type: 'text', value }] });

// `position` stores what proposals held before they recorded their text: a place in the Paper and no more.
async function fixture(t, markdown, mode = 'replace_block', viewOptions = {}, { position = false } = {}) {
  const config = { enabled: true, writes: true, server: 'https://library.invalid' };
  const directory = tempFolder('bd-keep-');
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const store = createStore(directory), documents = createDocuments(store);
  const unsettled = () => controller(store).inspect().pending;
  const blocks = [block('title', 'Title'), block('body', 'Body'), block('tail', 'Tail')];
  const before = structuredClone(mode === 'replace' ? blocks : [blocks[1]]);
  const proposal = documents.addPaperProposal('note', { mode, blockIndex: 1, markdown, ...(position || mode === 'append' ? {} : { before }) }, config);
  const pending = () => documents.paperProposals('note', config);
  const paperConnection = createPaperConnection({ config: () => config });
  const view = { id: 'note', rev: 7, bpmlView: 'a'.repeat(64), ...viewOptions };
  const paper = { id: 'note', rev: 7, blocks, view };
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
  // main.js runs every channel in noteMutationChannels as one admitted write, so the handler does here too.
  // Exercise the registered Keep handler without starting Electron (as in paper-view.test.mjs).
  let resolve;
  vm.runInNewContext(source.slice(start, end), {
    handle: (channel, fn) => { resolve = input => documents.writer.run(channel, () => fn(input)); }, require, documents, paperConnection, barkpark,
  });
  const reload = async () => {
    const read = await paperConnection.read(binding, () => barkpark.getPaper());
    binding = read.binding;
    rev = read.value.rev;
  };
  const keep = (accept = true, input = {}) => resolve({ slug: 'note', proposalId: proposal.id, accept, rev, binding, ...input });
  return { keep, pending, proposal, posts, barkpark, view, reload, config, unsettled };
}

// Send Keep through the app's own applyOps to a Barkpark that applies whole batches, as the real one does.
// `answer` changes its reply, or drops the connection after the batch has landed.
async function library(t, f) {
  const paper = { id: 'note', rev: 7, blocks: [block('title', 'Title'), block('body', 'Body'), block('tail', 'Tail')] };
  const it = { paper, sent: [], answer: receipt => receipt, text: () => paper.blocks.map(b => pd.blocksToText([b])),
    // Another save, from this window or elsewhere.
    write(blocks) { paper.blocks = blocks; paper.rev++; } };
  const server = http.createServer((request, response) => {
    let body = '';
    request.on('data', chunk => { body += chunk; });
    request.on('end', () => {
      const { ops, ifRev } = JSON.parse(body);
      it.sent.push(ops);
      response.setHeader('content-type', 'application/json');
      if (ifRev !== paper.rev) { response.statusCode = 412; return response.end('{"error":{"code":"precondition_failed"}}'); }
      for (const op of ops) {
        const at = paper.blocks.findIndex(b => b.id === (op.afterId ?? op.id));
        if (op.op === 'replace-block') paper.blocks[at] = op.block;
        else if (op.op === 'insert-after') paper.blocks.splice(at + 1, 0, op.block);
        else if (op.op === 'remove-block') paper.blocks.splice(at, 1);
        else paper.blocks.push(op.block);
      }
      paper.rev++;
      const reply = it.answer({ ok: true, slug: 'note', rev: paper.rev, op_count: ops.length });
      if (reply) response.end(JSON.stringify(reply)); else response.destroy();
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  f.barkpark.getPaper = async () => ({ ...structuredClone(paper), view: { id: 'note', rev: paper.rev, bpmlView: 'a'.repeat(64) } });
  f.barkpark.applyOps = (c, ...rest) => realBarkpark.applyOps({ ...c, server: 'http://127.0.0.1:' + server.address().port }, ...rest);
  return it;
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

test('Keep needs a known revision, from the window and from Barkpark', async t => {
  for (const unknown of ['window', 'Barkpark']) {
    const f = await fixture(t, 'A', 'append');
    if (unknown === 'Barkpark') f.barkpark.getPaper = async () => ({ rev: null, blocks: [] });
    await assert.rejects(f.keep(true, unknown === 'window' ? { rev: null } : {}), { code: 'paper_rev_unknown' });
    assert.equal(f.posts.length, 0);
    assert.deepEqual(f.pending(), [f.proposal]);
    assert.deepEqual(f.unsettled(), []);
  }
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
    assert.equal(view.bpmlView, f.view.bpmlView);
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
  await assert.rejects(f.keep(), { code: 'proposal_target_changed' });
  assert.equal(attempts.length, 1, 'the second Keep sent nothing');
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

// The writer fence settles an error that carries a status and keeps any other as a write that may have landed.
const lostRead = () => { throw new TypeError('fetch failed'); };
for (const [name, markdown, view, prepare, error] of [
  ['a nested quote', '> > Nested quote', {}, () => {}, /nested blockquote/],
  ['a nested list with a blank line in it', '- one\n\n  - two', {}, () => {}, /nested/i],
  ['unverified blocks', 'A', { mode: 'blocks', bpmlView: null }, () => {}, { code: 'bpml_unavailable' }],
  ['a failed read of the Paper', 'A', {}, f => { f.barkpark.getPaper = lostRead; }, /fetch failed/],
  ['writes turned off', 'A', {}, f => { f.config.writes = false; }, /writes are off/],
]) {
  test('Keep refused before sending leaves no unsettled write: ' + name, async t => {
    const f = await fixture(t, markdown, 'replace_block', view);
    prepare(f);
    await assert.rejects(f.keep(), error);
    assert.equal(f.posts.length, 0, 'nothing was sent');
    assert.deepEqual(f.unsettled(), []);
    assert.deepEqual(f.pending(), [f.proposal]);
  });
}

test('a batch with an op this view cannot carry is refused before sending', () => {
  const view = { id: 'note', rev: 7, bpmlView: 'a'.repeat(64), mode: 'blocks' };
  assert.throws(() => batch('note', [{ op: 'set-title' }], 7, view), { code: 'paper_blocks_only', status: 409 });
});

test('a connection lost after Keep was sent stays an uncertain write', async t => {
  const f = await fixture(t, 'A\n\nB\n\nC');
  const received = [];
  const server = http.createServer((request, response) => {
    let body = '';
    request.on('data', chunk => { body += chunk; });
    request.on('end', () => { received.push(JSON.parse(body)); response.destroy(); });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  f.barkpark.applyOps = (c, ...rest) => realBarkpark.applyOps({ ...c, server: 'http://127.0.0.1:' + server.address().port }, ...rest);
  await assert.rejects(f.keep(), /fetch failed/);
  assert.equal(received.length, 1);
  assert.equal(received[0].ops.length, 3);
  assert.deepEqual(f.unsettled().map(p => [p.operation, p.status]), [['docs:resolvePaperProposal', 'uncertain']]);
  assert.deepEqual(f.pending(), [f.proposal]);
});

test('a receipt that does not confirm every op stays an uncertain write', async t => {
  const f = await fixture(t, 'A\n\nB\n\nC');
  f.barkpark.applyOps = async () => ({ rev: 8, opCount: 2 });
  await assert.rejects(f.keep(), /did not confirm the complete change/);
  assert.deepEqual(f.unsettled().map(p => p.status), ['uncertain']);
});

test('a paragraph added above the proposal cannot send Keep to the wrong one', async t => {
  const f = await fixture(t, 'Better body'), lib = await library(t, f);
  lib.write([block('title', 'Title'), block('new', 'Mine, just written'), ...lib.paper.blocks.slice(1)]);
  assert.equal((await f.keep()).conflict, true);
  await f.reload();
  assert.equal((await f.keep()).ok, true);
  assert.deepEqual(lib.text(), ['Title', 'Mine, just written', 'Better body', 'Tail']);
  assert.deepEqual(lib.paper.blocks.map(b => b.id), ['title', 'new', 'body', 'tail']);
  assert.deepEqual(f.pending(), []);
});

test('Keep after a lost reply does not overwrite what was written since', async t => {
  const f = await fixture(t, 'Better body'), lib = await library(t, f);
  lib.answer = () => null;
  await assert.rejects(f.keep(), /fetch failed/);
  assert.deepEqual(lib.text(), ['Title', 'Better body', 'Tail'], 'the first Keep did land');
  lib.answer = receipt => receipt;
  lib.write([lib.paper.blocks[0], block('body', 'Better body, and my own words'), lib.paper.blocks[2]]);
  await f.reload();
  await assert.rejects(f.keep(), { code: 'proposal_target_changed', message: /your text is kept and the proposal is still pending/ });
  assert.deepEqual(lib.text(), ['Title', 'Better body, and my own words', 'Tail']);
  assert.equal(lib.sent.length, 1);
  assert.deepEqual(f.pending(), [f.proposal]);
});

for (const mode of ['replace_block', 'replace']) {
  test('Keep ' + mode + ' refuses text that changed after the proposal, and leaves nothing uncertain', async t => {
    const f = await fixture(t, 'Better body', mode), lib = await library(t, f);
    lib.write([lib.paper.blocks[0], block('body', 'My own words'), lib.paper.blocks[2]]);
    await f.reload();
    await assert.rejects(f.keep(), { code: 'proposal_target_changed' });
    assert.deepEqual(lib.text(), ['Title', 'My own words', 'Tail']);
    assert.equal(lib.sent.length, 0);
    assert.deepEqual(f.pending(), [f.proposal]);
    assert.deepEqual(f.unsettled(), []);
  });

  test('Keep ' + mode + ' refuses an older proposal that stored only a position', async t => {
    const f = await fixture(t, 'Better body', mode, {}, { position: true }), lib = await library(t, f);
    await assert.rejects(f.keep(), { code: 'proposal_target_unknown', message: /does not say which text/ });
    assert.equal(lib.sent.length, 0);
    assert.deepEqual(f.pending(), [f.proposal]);
    assert.deepEqual(f.unsettled(), []);
    await f.keep(false);
    assert.deepEqual(f.pending(), []);
  });
}

for (const [reason, answer] of [
  ['no count', ({ op_count, ...receipt }) => receipt],
  ['too few ops', receipt => ({ ...receipt, op_count: 1 })],
  ['unchanged', receipt => ({ ...receipt, unchanged: true })],
]) {
  test('Keep keeps the proposal when Barkpark answers with ' + reason, async t => {
    const f = await fixture(t, 'A\n\nB\n\nC'), lib = await library(t, f);
    lib.answer = answer;
    await assert.rejects(f.keep(), /did not confirm/);
    assert.equal(lib.sent.length, 1);
    assert.deepEqual(f.pending(), [f.proposal]);
    assert.deepEqual(f.unsettled().map(p => p.status), ['uncertain']);
  });
}

for (const [reason, prepare, error] of [
  ['the proposal is already gone', f => f.keep(false), /Proposal not found/],
  ['the Paper belongs to another connection', f => { f.config.token = 'another'; }, { code: 'paper_connection_changed' }],
]) {
  test('a refused Discard leaves no unsettled write: ' + reason, async t => {
    const f = await fixture(t, 'A');
    await prepare(f);
    await assert.rejects(f.keep(false), error);
    assert.deepEqual(f.unsettled(), []);
  });
}
