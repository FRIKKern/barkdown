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

async function checkEdit(f, op, expected) {
  assert.deepEqual(f.paper.blocks, [text, image]);
  await f.save(f.paper, op);
  assert.deepEqual(f.row().blocks, expected);
  assert.equal(f.reads().length, 1);
  assert.deepEqual(f.posts(), [{ ifRev: 1, bpmlView: f.paper.view.bpmlView, ops: [op] }]);
}

for (const [name, op, expected] of [
  ['replace image', replace({ ...image, alt: 'New' }), [text, { ...image, alt: 'New' }]],
  ['remove image', { op: 'remove-block', id: image.id }, [text]],
  ['edit adjacent text', replace({ ...text, text: 'Edited' }), [{ ...text, text: 'Edited' }, image]],
]) test('unprintable Paper can ' + name, async t => {
  await checkEdit(await setup(t), op, expected);
});

test('negative control: removing the 422 fallback breaks the same image edit', async t => {
  t.mock.method(require('../main/paper-view'), 'pull', async () => null);
  const f = await setup(t);
  const changed = { ...image, alt: 'New' };
  await assert.rejects(checkEdit(f, replace(changed), [text, changed]),
    error => ['precondition_failed', 'bpml_unavailable'].includes(error.code));
  assert.deepEqual(f.row().blocks, [text, image]);
});

test('native receipts advance queued edits, null triggers a fresh read', async t => {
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

test('published and draft twins at the same revision keep their own blocks, targets and proofs', async t => {
  const f = await setup(t);
  const draftText = { ...text, text: 'Unpublished' };
  f.server.put('paper', 'drafts.note', { blocks: [draftText, image] });
  const draft = await getPaper(f.config, 'drafts.note');
  assert.equal(draft.rev, f.paper.rev);
  assert.deepEqual(draft.blocks, [draftText, image]);
  assert.notEqual(draft.view.bpmlView, f.paper.view.bpmlView);
  await assert.rejects(f.save(draft, replace(text)), { code: 'bpml_unavailable' });
  assert.equal(f.posts().length, 0);
  const edit = { ...image, alt: 'Draft only' };
  await applyOps(f.config, draft.id, [replace(edit)], draft.rev, draft.view);
  assert.deepEqual(f.row().blocks, [text, image]);
  await f.save(f.paper, { op: 'remove-block', id: 'pic' });
  assert.deepEqual(f.server.get('paper', 'drafts.note').blocks, [draftText, edit]);
  assert.deepEqual(f.posts().map(p => p.bpmlView), [draft.view.bpmlView, f.paper.view.bpmlView]);
  assert.deepEqual(f.reads().map(r => r.path.split('/').at(-1)), ['note', 'drafts.note']);
});

test('a 412 after another writer changes the image never retries or borrows a fresh proof', async t => {
  const f = await setup(t);
  const newer = { ...image, alt: 'Other writer' };
  f.server.put('paper', 'note', { blocks: [text, newer] });
  for (let i = 0; i < 2; i++) await assert.rejects(f.save(f.paper, replace(image)), { code: 'precondition_failed' });
  assert.equal(f.posts().length, 1);
  assert.deepEqual(f.row().blocks, [text, newer]);
});

test('flat identity check cannot substitute a different projection at the same revision', async t => {
  const f = await setup(t);
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (new URL(url).pathname === '/v1/data/doc/library/paper/note') {
      return Response.json({ result: { ...f.row(), blocks: [text, { ...image, private: 'invisible' }] } });
    }
    return fetch(url, options);
  });
  const visible = await getPaper(f.config, 'note');
  assert.deepEqual(visible.blocks, [text, image]);
  assert.deepEqual(visible.raw.blocks, visible.blocks);
  await f.save(visible, replace({ ...visible.blocks[1], alt: 'Visible' }));
  assert.equal(f.posts()[0].ops[0].block.private, undefined);
});

test('a broken native header pair cannot fall back to a previous proof or an unfenced append', async t => {
  const f = await setup(t);
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const response = await fetch(url, options);
    if (!url.endsWith('bpmlView=blocks')) return response;
    const headers = new Headers(response.headers);
    headers.set('x-paper-rev', '2');
    return new Response(response.body, { headers });
  });
  const unverified = await getPaper(f.config, 'note');
  assert.equal(unverified.view.bpmlView, null);
  await assert.rejects(f.save(unverified, { op: 'append-block', block: { ...text, id: 'q' } }), { code: 'bpml_unavailable' });
  assert.deepEqual(f.posts(), []);
});
