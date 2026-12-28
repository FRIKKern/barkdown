// Real HTTP and writer, with only the server replaced. No parity adapter.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { normaliseOps } from '../shared/ops.js';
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

for (const shaped of [false, true]) test('Enter before an image, ' + (shaped ? 'normalized' : 'raw canvas batch'), async t => {
  const f = await setup(t);
  const paragraph = { id: 'c-1', type: 'paragraph', text: 'inal' };
  const raw = [
    { op: 'patch-block', id: 'p', patch: { text: 'Orig' } },
    { op: 'insert-after', afterId: 'pic', block: paragraph },
    { op: 'move-block', id: 'c-1', after: 'p' },
  ];
  const ops = shaped ? normaliseOps(raw, f.paper.blocks).ops : raw;
  await assert.rejects(f.save(f.paper, { op: 'insert-block', block: paragraph }), /only block/i);
  await f.save(f.paper, ...ops);
  assert.deepEqual(f.posts(), [{ ifRev: 1, bpmlView: f.paper.view.bpmlView, ops }]);
  assert.deepEqual(f.row().blocks, [{ ...text, text: 'Orig' }, paragraph, image]);
});

// A note that holds only text when it is opened.
async function textNote(t, blockProof) {
  const f = await setup(t);
  f.server.blockProof = blockProof;
  f.server.put('paper', 'plain', { blocks: [text] });
  const open = () => getPaper(f.config, 'plain');
  return { ...f, open, save: (paper, ...ops) => applyOps(f.config, 'plain', ops, paper.rev, paper.view), blocks: () => f.server.get('paper', 'plain').blocks };
}

test('the first picture in a text note is saved with the proof of the blocks, and so is the next edit', async t => {
  const f = await textNote(t, true), paper = await f.open();
  assert.equal(paper.view.mode, 'blocks');
  assert.ok(!f.server.requests.some(r => r.path.endsWith('/source')), 'the text is not asked for');
  const next = await f.save(paper, { op: 'append-block', block: image });
  await f.save(next, replace({ ...text, text: 'Edited' }));
  assert.deepEqual(f.blocks(), [{ ...text, text: 'Edited' }, image]);
});

test('negative control: the same picture with the proof of the text is refused', async t => {
  const f = await textNote(t, true), paper = await f.open();
  await assert.rejects(f.save({ ...paper, view: { id: 'plain', rev: paper.rev, bpmlView: 'b'.repeat(64) } }, { op: 'append-block', block: image }), { status: 422, code: 'bpml_unprintable' });
  assert.deepEqual(f.blocks(), [text]);
});

test('without a proof of the blocks, the proof of the text is used', async t => {
  const f = await textNote(t, false), paper = await f.open();
  assert.deepEqual([paper.view.mode, paper.view.bpmlView], [undefined, 'b'.repeat(64)]);
  await f.save(paper, { op: 'append-block', block: image });
  assert.deepEqual(f.blocks(), [text, image]);
});

test('sync adds the first picture with the proof of the blocks', async t => {
  const f = await textNote(t, true);
  const getDocument = async (type, id) => f.server.get(type, id);
  const writer = paperWriter({ scope: f.config, token: f.config.token, fetchImpl: fetch, getDocument });
  const { current, view } = await writer.readForEdit('plain');
  assert.equal(view.mode, 'blocks');
  await writer.edit(current, { blocks: [text, image] }, null, { view });
  assert.deepEqual(f.blocks(), [text, image]);
});

// A block property left out of the proof view.
const partial = { id: 's', type: 'paragraph', text: 'Budget', note: 'Only in the whole row' };
async function partialNote(t) {
  const f = await textNote(t, true);
  f.server.leftOut = ['note'];
  f.server.put('paper', 'plain', { blocks: [text, partial] });
  return f;
}

test('block property left out of the proof view: an edit beside it and a move keep it', async t => {
  const f = await partialNote(t), paper = await f.open();
  assert.ok(!('note' in paper.blocks[1]));
  const next = await f.save(paper, { op: 'patch-block', id: 'p', patch: { text: 'Edited' } });
  await f.save(next, { op: 'move-block', id: 's', after: null });
  assert.deepEqual(f.blocks(), [partial, { ...text, text: 'Edited' }]);
});

test('block property left out of the proof view: a refused edit is reported as not saved', async t => {
  const f = await partialNote(t), paper = await f.open();
  await assert.rejects(f.save(paper, { op: 'patch-block', id: 's', patch: { text: 'Budget, edited' } }), { code: 'bpml_unshown', message: /not saved/i });
  assert.deepEqual(f.blocks(), [text, partial]);
});

test('block property left out of the proof view: sync compares the whole row and sends only what changed', async t => {
  const f = await partialNote(t);
  const writer = paperWriter({ scope: f.config, token: f.config.token, fetchImpl: fetch, getDocument: async (type, id) => f.server.get(type, id) });
  const edited = { ...text, text: 'Edited on the laptop' };
  const { current, view } = await writer.readForEdit('plain');
  assert.equal(current.blocks[1].note, partial.note);
  await writer.edit(current, { blocks: [edited, partial] }, null, { view });
  assert.deepEqual(f.blocks(), [edited, partial]);
  assert.deepEqual(f.posts().at(-1).ops, [replace(edited)]);
});

test('negative control: removing the pull breaks the same image edit', async t => {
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

for (const race of [false, true]) test('native mixed sync ' + (race ? 'preserves a concurrent field edit' : 'fences metadata after blocks'), async t => {
  const f = await setup(t);
  f.server.put('tag', 'travel', { title: 'Travel' });
  const tags = [{ tag: 'travel', strength: 90, rationale: 'The photo illustrates a trip.' }];
  const description = 'A photo from the family trip.';
  const blocks = [text, { ...image, alt: 'New' }];
  let afterOps;
  const writer = paperWriter({ fetchImpl: fetch, scope: f.config, token: f.config.token,
    getDocument(type, id) {
      if (type !== 'paper') return f.server.get(type, id);
      if (afterOps || !f.posts().length) return f.row();
      afterOps = f.row();
      if (race && f.posts().length) f.server.put('paper', 'note', { blocks, description: 'Another writer changed this field.' });
      return afterOps;
    },
  });
  const { current, view } = await writer.readForEdit('note');
  const save = writer.edit(current, { blocks, description, tags }, 'mixed', { view });
  if (race) await assert.rejects(save, { status: 412, moved: true });
  else await save;
  assert.notEqual(afterOps._rev, current._rev);
  assert.deepEqual(f.posts(), [
    { ifRev: current.rev, bpmlView: view.bpmlView, ops: [replace(blocks[1])], dataset: 'library' },
    { mutations: [{ patch: { id: 'note', ifRevisionID: afterOps._rev, set: { description, tags } } }] },
  ]);
  assert.deepEqual(f.row().blocks, blocks);
  assert.equal(f.row().description, race ? 'Another writer changed this field.' : description);
  assert.deepEqual(f.row().tags, race ? undefined : tags);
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

test('a concurrent change between the native read and the flat check asks for a fresh read', async t => {
  const f = await setup(t);
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (new URL(url).pathname === '/v1/data/doc/library/paper/note') {
      f.server.put('paper', 'note', { blocks: [text, { ...image, alt: 'Newer' }] });
    }
    return fetch(url, options);
  });
  await assert.rejects(getPaper(f.config, 'note'), { code: 'precondition_failed', message: /changed while.*opening/i });
  assert.deepEqual(f.posts(), []);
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
