// Real HTTP and writer, with only the server replaced. No parity adapter.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startFakeBarkpark } from './fixtures/sync-barkpark-fake.mjs';
const require = createRequire(import.meta.url);
const { getPaper, applyOps } = require('../main/barkpark');
const { paperWriter } = require('../main/sync-paper');
const image = { id: 'pic', type: 'image', src: 'https://example.org/a.png', alt: 'First' };
const text = { id: 'p', type: 'paragraph', text: 'Original' };
const replace = block => ({ op: 'replace-block', id: block.id, block });

async function setup(t) {
  const server = await startFakeBarkpark({ dataset: 'library' });
  t.after(() => server.close());
  const { workspace, project, dataset, token } = server;
  const config = { server: server.url, workspace, project, dataset, token };
  server.put('paper', 'note', { blocks: [text, image] });
  const row = () => server.get('paper', 'note');
  const reads = () => server.requests.filter(r => r.search.includes('bpmlView=blocks'));
  const posts = () => server.requests.filter(r => r.method === 'POST').map(r => r.body);
  const save = (paper, ...ops) => applyOps(config, 'note', ops, paper.rev, paper.view);
  return { server, config, row, reads, posts, save, paper: await getPaper(config, 'note') };
}

for (const [name, op, expected] of [
  ['replace image', replace({ ...image, alt: 'New' }), [text, { ...image, alt: 'New' }]],
  ['remove image', { op: 'remove-block', id: image.id }, [text]],
  ['edit adjacent text', replace({ ...text, text: 'Edited' }), [{ ...text, text: 'Edited' }, image]],
]) test('unprintable Paper can ' + name, async t => {
  const f = await setup(t);
  assert.deepEqual(f.paper.blocks, [text, image]);
  await f.save(f.paper, op);
  assert.deepEqual(f.row().blocks, expected);
  assert.equal(f.reads().length, 1);
  assert.deepEqual(f.posts(), [{ ifRev: 1, bpmlView: f.paper.view.bpmlView, ops: [op] }]);
});

test('native receipts advance queued edits, null triggers a fresh read, stale proof fails', async t => {
  const f = await setup(t);
  const first = await f.save(f.paper, replace({ ...image, alt: 'New' }));
  assert.notEqual(first.view.bpmlView, f.paper.view.bpmlView);
  assert.equal(f.reads().length, 1);
  f.server.nullView = true;
  const next = await f.save(first, replace({ ...text, text: 'Second' }));
  assert.equal(f.reads().length, 2);
  assert.notEqual(next.view.bpmlView, first.view.bpmlView);
  f.server.nullView = false;
  await f.save(next, { op: 'remove-block', id: image.id });
  assert.deepEqual(f.posts().map(p => p.bpmlView), [f.paper, first, next].map(p => p.view.bpmlView));
  assert.equal(f.reads().length, 2);
});

test('a native receipt cannot authorize metadata, even beside a block edit', async t => {
  const f = await setup(t);
  const saved = await f.save(f.paper, replace({ ...image, alt: 'New' }));
  await assert.rejects(f.save(saved, replace(text), { op: 'set-title', title: 'Other' }), /only block/i);
  assert.equal(f.posts().length, 1);
});

test('sync accepts native block edits and refuses mixed targets before writing either part', async t => {
  const f = await setup(t);
  const writer = paperWriter({ fetchImpl: fetch, scope: f.config, token: f.config.token, getDocument: f.row });
  const { current, view } = await writer.readForEdit('note');
  const blocks = [text, { ...image, alt: 'New' }];
  await assert.rejects(writer.edit(current, { blocks, description: 'Other' }, null, { view }), /only block/i);
  assert.equal(f.posts().length, 0);
  await writer.edit(current, { blocks }, null, { view });
  assert.deepEqual(f.row().blocks, blocks);
});
