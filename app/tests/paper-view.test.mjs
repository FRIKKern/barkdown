// No socket or CLI: exercise the HTTP adapter down to the serialized request.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { tempFolder } from './lib/temp-folder.mjs';
const require = createRequire(import.meta.url);
const barkpark = require('../main/barkpark');
const { createPaperConnection } = require('../main/paper-connection');
const { createDraftNotes } = require('../main/draft-notes');
const { createAgentEdits } = require('../main/agent-edits');
const { createStore } = require('../main/store');
const { savedView, send } = require('../main/paper-view');
const a = 'a'.repeat(64), b = 'b'.repeat(64), c = 'c'.repeat(64);
const ops = [{ op: 'remove-block', id: 'word' }];

function fixture(t, client = barkpark) {
  const config = { enabled: true, writes: true, server: 'https://library.invalid', workspace: 'one', project: 'notes', dataset: 'production', token: 'fixture' };
  const notices = [], posts = [], pulls = [];
  const connection = createPaperConnection({ config: () => config, cliScope: c => client.cliScope(c), notify: text => notices.push(text) });
  const state = { rev: 2, hash: a, sourceRev: null, status: 200 };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const { pathname, searchParams } = new URL(url);
    const id = decodeURIComponent(pathname.split('/').at(pathname.endsWith('/source') || pathname.endsWith('/ops') ? -2 : -1));
    if (options.method === 'POST') {
      const body = JSON.parse(options.body);
      posts.push({ pathname, body });
      if (state.refuse) return Response.json({ error: { code: 'precondition_failed', message: state.message, details: state.details } }, { status: 412 });
      const verified = body.bpmlView === state.hash && body.ifRev === state.rev;
      state.rev++;
      state.hash = (verified && state.receipt) || state.afterSave || c;
      return Response.json({ ok: true, rev: state.rev, op_count: body.ops?.length, bpmlView: verified ? state.receipt : null, ...state.answer });
    }
    if (pathname.endsWith('/source')) {
      pulls.push({ pathname, query: Object.fromEntries(searchParams), authenticated: options.headers.authorization === 'Bearer fixture' });
      if (id.startsWith('drafts.') && (!pathname.startsWith('/w/one/p/notes/papers/') ||
          options.headers.authorization !== 'Bearer fixture' || !['drafts', 'raw'].includes(searchParams.get('perspective')))) {
        return new Response('', { status: 404 });
      }
      if (state.offline) throw new Error('Offline');
      return new Response('BPML bytes', { status: state.status, headers: {
        'x-paper-rev': String(state.sourceRev ?? state.rev), ...(state.hash ? { 'x-bpml-view': state.hash } : {}),
      } });
    }
    if (searchParams.get('bpmlView') === 'blocks' && state.native) {
      if (state.nativeError instanceof Error) throw state.nativeError;
      if (state.nativeError) return Response.json({}, { status: state.nativeError });
      const headers = { 'x-paper-rev': String(state.nativeRev ?? state.rev), 'x-bpml-view': state.hash };
      return Response.json({ result: { _id: id, _type: 'paper', _rev: 'unrelated', rev: state.rev,
        _draft: id.startsWith('drafts.'), _publishedId: id.replace(/^drafts\./, ''), blocks: state.native } }, { headers });
    }
    if (state.flatError) throw new Error('Read interrupted');
    return Response.json({ result: { _id: id, _type: 'paper', _rev: state.flatRev ?? 'unrelated', _draft: id.startsWith('drafts.'),
      _publishedId: id.replace(/^drafts\./, ''), rev: state.rev, ...(state.html ? { body_html: state.html, body: state.nested } : { blocks: state.blocks ?? [{ id: state.blockId || 'word', type: 'paragraph', content: [] }] }) } }, { headers: state.link ? { link: state.link } : {} });
  });
  // Exercise the actual IPC registrations without starting Electron.
  const source = fs.readFileSync(new URL('../main/main.js', import.meta.url), 'utf8');
  const handlers = {};
  const start = source.indexOf("  handle('barkpark:get',");
  const end = source.indexOf("  handle('barkpark:patchTitle',", start);
  vm.runInNewContext(source.slice(start, end), {
    handle: (name, fn) => { handlers[name] = fn; }, input: value => value, profileService: null, paperOrigin: () => ({ kind: 'cloud' }),
    paperConnection: connection, paperNavigation: { identify: () => 'owner' }, barkpark: client,
  });
  const read = (id = 'note', binding, light = false) => handlers['barkpark:get']({ id, binding, light });
  const save = (binding, ifRev = state.rev, slug = 'note') => handlers['barkpark:applyOps']({ binding, slug, ifRev, ops });
  return { config, state, notices, posts, pulls, read, save, connection, apply: handlers['barkpark:applyOps'], convert: handlers['barkpark:publish'] };
}

test('same-rev reread replaces the hash, server still gets the same batch plus bpmlView', async t => {
  const f = fixture(t);
  const first = await f.read();
  f.state.hash = b;
  const second = await f.read('note', first.binding);
  assert.deepEqual(f.pulls[1], { pathname: '/w/one/p/notes/papers/note/source', query: { format: 'bpml', perspective: 'raw', dataset: 'production' }, authenticated: true });
  await f.save(second.binding);
  assert.deepEqual(f.posts, [{ pathname: '/v1/plugins/bulldocs/papers/note/ops', body: { ifRev: 2, bpmlView: b, ops } }]);
  assert.equal(f.pulls.length, 3, 'refresh the proof after /ops');
  await f.save(second.binding, 3);
  assert.deepEqual(f.posts[1].body, { ifRev: 3, bpmlView: c, ops }, 'queued edit before the JSON echo');
  assert.deepEqual(f.notices, []);
});

test('same-rev idle refresh cannot authorize old canvas contents with a newer proof', async t => {
  const f = fixture(t), first = await f.read();
  Object.assign(f.state, { hash: b, blockId: 'newly-visible' });
  const fresh = await f.read('note', first.binding);
  const again = await f.read('note', fresh.binding);
  await assert.rejects(f.save(again.binding), { code: 'precondition_failed' });
  await f.read('note', again.binding);
  assert.equal(f.posts.length, 0);
  await f.save(again.binding);
  assert.equal(f.posts[0].body.bpmlView, b);
});

test('a library without either fingerprint still saves a paragraph', async t => {
  const f = fixture(t);
  f.state.hash = null;
  const paper = await f.read();
  const edit = [{ op: 'patch-block', id: 'word', patch: { text: 'Mine' } }];
  await f.apply({ binding: paper.binding, slug: 'note', ifRev: 2, ops: edit });
  assert.deepEqual(f.posts.map(p => p.body), [{ ifRev: 2, ops: edit }]);
});

for (const status of [200, 422]) test('after a block proof, a weaker read cannot authorize an append: ' + status, async t => {
  const f = fixture(t);
  const earlier = await f.read();
  f.state.native = [{ id: 'word', type: 'paragraph', content: [] }];
  const proven = await f.read();
  assert.equal(proven.view.mode, 'blocks');
  // A different tab still has its old text proof. The next read also
  // lacks block headers, although its integer revision has not moved.
  Object.assign(f.state, { native: null, status });
  const next = await f.read('note', proven.binding);
  const add = [{ op: 'append-block', block: { id: 'new', type: 'paragraph', text: 'Mine' } }];
  for (const { binding } of [earlier, next]) {
    await assert.rejects(f.apply({ binding, slug: 'note', ifRev: 2, ops: add }),
      { code: 'paper_block_proof_required', message: /not saved.*update Barkpark/i });
  }
  assert.deepEqual(f.posts, []);
  f.state.native = [{ id: 'word', type: 'paragraph', content: [] }];
  const fresh = await f.read('note', next.binding);
  await f.apply({ binding: fresh.binding, slug: 'note', ifRev: 2, ops: add });
  assert.equal(f.posts[0].body.bpmlView, a);
});

test('after a block proof even a light request must read the blocks, and a timeout cannot authorize a save', async t => {
  const f = fixture(t);
  f.state.native = [{ id: 'word', type: 'paragraph', content: [] }];
  const first = await f.read();
  f.state.nativeError = new DOMException('Timed out', 'TimeoutError');
  const failed = await f.read('note', first.binding, true);
  await assert.rejects(f.save(failed.binding), { code: 'bpml_unavailable' });
  assert.deepEqual(f.posts, []);
  delete f.state.nativeError;
  f.state.hash = b;
  const fresh = await f.read('note', failed.binding, true);
  await f.save(fresh.binding);
  assert.deepEqual(f.posts.map(p => p.body.bpmlView), [b]);
});

test('a permanent refusal of the submitted proof asks for an update', async () => {
  await assert.rejects(send('note', ops, 2, { id: 'note', rev: 2, mode: 'blocks', bpmlView: a }, async () => {
    throw Object.assign(new Error('Unsupported'), { code: 'bpml_unavailable', status: 422 });
  }), { code: 'paper_block_proof_required', message: /update Barkpark and bp/i });
});

test('a parallel read cannot lend its view to another tab, document, revision or connection', async t => {
  const f = fixture(t), first = await f.read();
  f.state.hash = b;
  const other = await f.read();
  await f.save(first.binding);
  assert.equal(f.posts[0].body.bpmlView, a);
  await f.save(other.binding, 2, 'elsewhere');
  await f.save(other.binding, 4);
  for (const post of f.posts.slice(1)) assert.ok(!('bpmlView' in post.body));
  f.config.dataset = 'different';
  await assert.rejects(f.save(first.binding), { code: 'paper_connection_changed' });
  assert.equal(f.posts.length, 3);
});

for (const [reason, patch] of Object.entries({
  missing: { hash: null }, malformed: { hash: 'A'.repeat(64) }, stale: { sourceRev: '1' },
  refused: { status: 422 }, unsupported: { status: 404 },
})) test(reason + ' view does not inherit a prior hash, sends the original batch and warns', async t => {
  const f = fixture(t), first = await f.read();
  Object.assign(f.state, patch);
  const next = await f.read('note', first.binding);
  const result = await f.save(next.binding);
  assert.equal(result.rev, 3, 'a missing follow-up view cannot un-save the write');
  assert.deepEqual(f.posts.map(p => p.body), [{ ifRev: 2, ops }]);
  assert.match(f.notices[0], /fingerprint.*may reject/i);
});

test('an older binding and a mismatched post-save source never manufacture a proof', async t => {
  const f = fixture(t), legacy = await f.connection.read(undefined, () => ({ id: 'note', rev: 2 }));
  await f.save(legacy.binding);
  assert.deepEqual(f.posts[0].body, { ifRev: 2, ops });
  const fresh = await f.read();
  f.state.sourceRev = 5;
  await f.save(fresh.binding, 3);
  await f.save(fresh.binding, 4);
  assert.deepEqual(f.posts[2].body, { ifRev: 4, ops });
});

test('a /sync receipt supplies its own next view without pulling or hashing JSON', async t => {
  const f = fixture(t);
  const next = await savedView('note', { ok: true, slug: 'note', rev: '3', bpml: 'saved text', bpmlView: b }, assert.fail);
  await barkpark.applyOps(f.config, 'note', ops, 3, next);
  assert.deepEqual(f.posts[0].body, { ifRev: 3, bpmlView: b, ops });
});

test('flat Bearer and anonymous scoped reads of a draft return 404 without proof', async t => {
  const f = fixture(t);
  for (const [prefix, headers] of [['', { authorization: 'Bearer fixture' }], ['/w/one/p/notes', {}]]) {
    const response = await fetch(f.config.server + prefix + '/papers/drafts.note/source?format=bpml&perspective=raw', { method: 'GET', headers });
    assert.equal(response.status, 404);
    assert.equal(response.headers.has('x-paper-rev'), false);
    assert.equal(response.headers.has('x-bpml-view'), false);
  }
});

test('a null receipt after a proof-free batch requires a fresh source read', async t => {
  const f = fixture(t);
  f.state.hash = null;
  f.state.receipt = b;
  const paper = await f.read();
  await f.save(paper.binding);
  assert.equal(f.pulls.length, 2);
  await f.save(paper.binding, 3);
  assert.deepEqual(f.posts.map(p => p.body.bpmlView), [undefined, c]);
});

test('the exact managed draft binds its own revision zero and refreshes after save', async t => {
  const f = fixture(t);
  f.state.rev = 0;
  const service = createDraftNotes({ config: f.config, store: createStore(tempFolder('bd-view-')),
    profileId: crypto.randomUUID(), paperOwner: '1'.repeat(64), assertOwned() {} });
  const doc = await service.read('drafts.note');
  assert.deepEqual(f.pulls[0], { pathname: '/w/one/p/notes/papers/drafts.note/source',
    query: { format: 'bpml', perspective: 'raw', dataset: 'production' }, authenticated: true });
  const result = await service.apply(doc.id, ops, doc.rev, doc.view);
  assert.deepEqual(f.posts[0].body, { ifRev: 0, bpmlView: a, ops });
  assert.equal(result.view.bpmlView, c);
  assert.deepEqual(f.pulls.map(p => p.pathname), ['/w/one/p/notes/papers/drafts.note/source', '/w/one/p/notes/papers/drafts.note/source']);
});

test('an empty Paper without a fingerprint accepts its first paragraph and warns once', async t => {
  const f = fixture(t);
  Object.assign(f.state, { status: 422, blocks: [] });
  const paper = await f.read();
  assert.deepEqual(paper.blocks, []);
  const ops = [{ op: 'append-block', block: { id: 'first', type: 'paragraph', text: 'First line' } }];
  const result = await f.apply({ binding: paper.binding, slug: paper.id, ifRev: paper.rev, ops });
  assert.equal(result.rev, 3);
  assert.deepEqual(f.posts.map(p => p.body), [{ ifRev: 2, ops }]);
  assert.equal(f.notices.length, 1);
  assert.match(f.notices[0], /fingerprint/i);
});

test('native managed draft takes the exact image and revision zero from the scoped read', async t => {
  const f = fixture(t);
  const image = { id: 'pic', type: 'image', src: 'https://example.org/a.png' };
  Object.assign(f.state, { status: 422, native: [image], rev: 0, receipt: b });
  const service = createDraftNotes({ config: f.config, store: createStore(tempFolder('bd-native-')),
    profileId: crypto.randomUUID(), paperOwner: '1'.repeat(64), assertOwned() {} });
  const doc = await service.read('drafts.note');
  assert.deepEqual(doc.blocks, [image]);
  const ops = [{ op: 'replace-block', id: 'pic', block: { ...image, alt: 'Draft only' } }];
  const saved = await service.apply(doc.id, ops, doc.rev, doc.view);
  assert.deepEqual(f.posts, [{ pathname: '/v1/plugins/bulldocs/papers/drafts.note/ops', body: { ifRev: 0, bpmlView: a, ops } }]);
  assert.equal(saved.view.bpmlView, b);
  assert.equal(saved.view.mode, 'blocks');
});

const unavailable = { code: 'bpml_unavailable', message: /not saved.*draft/i };
for (const failure of [new DOMException('Timeout', 'TimeoutError'), new TypeError('Offline'), 503, 408, 429]) {
  test('transient native read failure stops before dispatch: ' + failure, async t => {
    const f = fixture(t);
    Object.assign(f.state, { status: 422, native: [], nativeError: failure });
    const paper = await f.read();
    await assert.rejects(f.save(paper.binding), unavailable);
    assert.deepEqual(f.posts, []);
    assert.deepEqual(f.notices, []);
  });
}

test('an interrupted source reread cannot authorize an edit or reuse the earlier proof', async t => {
  const f = fixture(t), old = await f.read();
  f.state.offline = true;
  const paper = await f.read('note', old.binding);
  await assert.rejects(f.save(paper.binding), unavailable);
  assert.deepEqual(f.posts, []);
});

for (const status of [401, 403, 409, 423, 425]) test('native refusal ' + status + ' cannot authorize a legacy save', async t => {
  const f = fixture(t);
  Object.assign(f.state, { status: 422, native: [], nativeError: status });
  await assert.rejects(f.save((await f.read()).binding), unavailable);
  assert.deepEqual(f.posts, []);
});

for (const status of [400, 404, 405]) test('older native route ' + status + ' still warns and sends the original edit', async t => {
  const f = fixture(t);
  Object.assign(f.state, { status: 422, native: [], nativeError: status });
  const paper = await f.read();
  await f.save(paper.binding);
  assert.deepEqual(f.posts.map(p => p.body), [{ ifRev: 2, ops }]);
  assert.equal(f.notices.length, 1);
});

// In the last two the proof of the text is used, and fails.
for (const failure of [{ nativeError: 502 }, { flatError: true }, { offline: true }, { status: 503 }]) {
  test('a null receipt followed by a failed read stops only the queued edit: ' + JSON.stringify(failure), async t => {
    const f = fixture(t);
    Object.assign(f.state, failure.offline || failure.status ? { receipt: null } : { status: 422, native: [], receipt: null });
    const paper = await f.read();
    Object.assign(f.state, failure);
    const saved = await f.save(paper.binding);
    assert.equal(saved.rev, 3);
    await assert.rejects(f.save(paper.binding, 3), unavailable);
    assert.deepEqual(f.posts.map(p => p.body), [{ ifRev: 2, bpmlView: a, ops }]);
  });
}

test('a concurrent opaque revision change at equal integer rev asks to reopen the Paper', async t => {
  const f = fixture(t);
  Object.assign(f.state, { status: 422, native: [], flatRev: 'next' });
  await assert.rejects(f.read(), { code: 'precondition_failed', message: /changed while.*opening/i });
});

test('legacy 412 revision mismatch is distinct from an unverified block edit', async t => {
  const f = fixture(t);
  Object.assign(f.state, { status: 404, refuse: true, details: { expected: 2, actual: 3 } });
  const paper = await f.read();
  await assert.rejects(f.save(paper.binding), { code: 'precondition_failed', message: /revision.*changed/i });
  delete f.state.details;
  const other = await f.read();
  await assert.rejects(f.save(other.binding), { code: 'precondition_failed', message: /could not verify/i });
});

test('legacy 412 without details still reports an explicit ifRev mismatch', async t => {
  const f = fixture(t);
  Object.assign(f.state, { status: 404, refuse: true, message: 'ifRev did not match' });
  await assert.rejects(f.save((await f.read()).binding), { code: 'precondition_failed', message: /revision changed/i });
});

test('fingerprints in 412 details are not integer Paper revisions', async t => {
  const f = fixture(t);
  Object.assign(f.state, { status: 404, refuse: true, details: { expected: a, actual: b } });
  await assert.rejects(f.save((await f.read()).binding), { code: 'precondition_failed', message: /could not verify/i });
});

test('a mismatched native revision stops locally without a server warning', async t => {
  const f = fixture(t);
  Object.assign(f.state, { status: 422, native: [], nativeRev: 1 });
  const paper = await f.read();
  await assert.rejects(f.save(paper.binding), { code: 'bpml_unavailable', message: /not saved/i });
  assert.deepEqual(f.posts, []);
  assert.deepEqual(f.notices, []);
});

test('a save with a proof that is newer than its revision is a conflict, not an unverified view', async t => {
  const f = fixture(t);
  Object.assign(f.state, { status: 422, native: [], rev: 3 });
  const paper = await f.read();
  await assert.rejects(f.save(paper.binding, 2), { code: 'precondition_failed', message: /revision changed.*not saved/i });
  assert.deepEqual(f.posts, []);
  // The next read is the one the person reviews, and it can be saved on.
  const now = await f.read('note', paper.binding);
  await f.save(paper.binding, now.rev);
  assert.equal(f.posts.length, 1);
});

test('an agent guard read cannot silently replace the view behind its edit', async t => {
  const f = fixture(t);
  const first = await barkpark.getPaper(f.config, 'note');
  const edits = createAgentEdits({ store: createStore(tempFolder('bd-view-edit-')), documents: {} });
  f.state.hash = b;
  const edit = await edits.apply({ id: 'bp:note', mode: 'append', markdown: 'Addition', baseRev: first.rev, view: first.view }, f.config);
  assert.equal(f.posts[0].body.bpmlView, a);
  assert.equal(edit.view.bpmlView, c);
  assert.equal(edits.latest('bp:note', f.config).view, undefined, 'no view stored in the durable Undo receipt');
});

// JSON drops an undefined op_count, so that answer has no count at all.
for (const [reason, answer] of Object.entries({
  'no count': { op_count: undefined }, 'too few ops': { op_count: 1 }, 'no ops at a new revision': { op_count: 0 }, 'unchanged': { unchanged: true },
})) test('an assistant edit is not saved when Barkpark answers with ' + reason, async t => {
  const f = fixture(t);
  const blocks = [{ id: 'word', type: 'paragraph', content: [] }, { id: 'table', type: 'table', rows: [['A', 'B']] }];
  // The note holds the first edit once it is sent.
  Object.defineProperty(f.state, 'blocks', { get: () => [...blocks, ...(f.posts[0]?.body.ops ?? []).map(op => op.block)] });
  const edits = createAgentEdits({ store: createStore(tempFolder('bd-count-edit-')), documents: {} });
  const view = async () => (await barkpark.getPaper(f.config, 'note')).view;
  const append = async () => edits.apply({ id: 'bp:note', mode: 'append', markdown: 'One\n\nTwo', baseRev: f.state.rev, view: await view() }, f.config);
  const saved = await append();

  f.state.answer = answer;
  await assert.rejects(edits.undo('bp:note', saved.id, f.config), /not acknowledged|did not confirm/);
  await assert.rejects(append(), /did not confirm/);
  // One op here, so "too few" would be a correct count.
  if (answer.op_count !== 1) await assert.rejects(edits.applyTable({ id: 'bp:note', blockId: 'table', baseRev: f.state.rev, view: await view(), cells: [{ row: 0, column: 0, text: 'C' }] }, f.config), /did not confirm/);
  const latest = edits.latest('bp:note', f.config);
  assert.equal(latest.id, saved.id, 'no receipt claims the unconfirmed edits');
  assert.equal(latest.undone, undefined);
});

const notConfirmed = { code: 'paper_save_unconfirmed', message: /did not confirm that every change was saved/ };
for (const op_count of [undefined, null, '1', 0, 2]) test('an ordinary save is not confirmed by the count ' + op_count, async t => {
  const f = fixture(t), paper = await f.read();
  f.state.answer = { op_count };
  await assert.rejects(f.save(paper.binding), notConfirmed);
  assert.equal(f.posts.length, 1, 'never sent twice');
});

test('HTML conversion is not confirmed without a count', async t => {
  const f = fixture(t);
  f.state.html = '<p>Words</p>';
  const paper = await f.read();
  f.state.answer = { op_count: undefined };
  await assert.rejects(f.convert({ binding: paper.binding, slug: 'note', blocks: [{ id: 'one', type: 'paragraph', content: [] }] }), notConfirmed);
});

for (const [name, answer] of Object.entries({ 'no count': { op_count: undefined }, 'another count': { op_count: 2 }, 'a count of 0': { op_count: 0 } })) {
  test('a CLI save is not confirmed by ' + name, async t => {
    const f = cliFixture(t), paper = await f.read();
    f.state.answer = answer;
    await assert.rejects(f.save(paper.binding, 2), notConfirmed);
    assert.equal(f.writes.length, 1);
  });
}

test('a CLI save with the count Barkpark sent is saved', async t => {
  const f = cliFixture(t), paper = await f.read(), saved = await f.save(paper.binding, 2);
  assert.equal(saved.rev, 3);
  assert.equal(saved.opCount, 1);
});

test('a count of 0 is saved only for ops that may change nothing, at the known revision', async () => {
  const answer = (batch, op_count, rev, ifRev = 2) => send('note', batch, ifRev, null, async () => ({ ok: true, rev, op_count }));
  const cells = { op: 'patch-table-cells', id: 'table', shape: {}, cells: [] }, structure = { op: 'patch-table-structure', id: 'table', shape: {}, action: {} };
  const empty = { op: 'patch-block', id: 'word', patch: {} }, words = { op: 'patch-block', id: 'word', patch: { text: 'New' } };
  for (const batch of [[], [cells], [structure], [empty], [cells, structure, empty]]) {
    assert.equal((await answer(batch, 0, 2)).rev, 2);
    await assert.rejects(answer(batch, 0, 3), notConfirmed, 'a new revision');
    await assert.rejects(answer(batch, 0, 2, null), { code: 'paper_rev_unreadable', status: 409 }, 'an unknown revision: nothing is sent');
  }
  for (const batch of [ops, [...ops, ...ops], [words], [cells, words]]) await assert.rejects(answer(batch, 0, 2), notConfirmed);
  assert.equal((await answer([...ops, ...ops], 2, 3)).rev, 3);
  for (const count of [1, 3, -1]) await assert.rejects(answer([...ops, ...ops], count, 3), notConfirmed);
});

for (const [name, answer] of Object.entries({ 'no count': {}, 'too few': { op_count: 0 } })) test('sync does not take an edit as sent with ' + name, async () => {
  const { paperWriter } = require('../main/sync-paper');
  const writer = paperWriter({ scope: { server: 'https://sync.invalid', workspace: 'team', project: 'notes', dataset: 'test' }, token: 'fixture',
    getDocument: async (type, id) => ({ _id: id, _type: type, rev: 2, blocks: [{ id: 'word', type: 'paragraph' }] }),
    fetchImpl: async (url, options) => url.endsWith('bpmlView=blocks') ? Response.json({ result: { _id: 'note', rev: 2, blocks: [] } }) : options.method === 'GET'
      ? new Response('BPML', { headers: { 'x-paper-rev': '2', 'x-bpml-view': b } })
      : Response.json({ ok: true, rev: 3, ...answer }) });
  const { current, view } = await writer.readForEdit('note');
  await assert.rejects(writer.edit(current, { blocks: [] }, null, { view }), notConfirmed);
});

for (const [reason, body, type = 'application/json'] of [
  ['HTML', '<html>Sign in</html>', 'text/html'],
  ['empty body', ''], ['invalid JSON', '<html>Sign in</html>'],
  ['wrong content type', '{"ok":true,"rev":4}', 'text/plain'],
  ['invalid flag', '{"rev":4,"unchanged":"false"}'],
  ['error object', '{"rev":4,"error":{"message":"refused"}}'],
  ['missing revision', '{"ok":true}'], ['nested revision', '{"result":{"rev":4}}'],
  ['stale revision', '{"ok":true,"rev":2}'], ['coerced revision', '{"ok":true,"rev":"4"}'],
  ['explicit refusal', '{"ok":false,"rev":4}'], ['foreign slug', '{"ok":true,"rev":4,"slug":"other"}'],
]) test('invalid save receipt: ' + reason, async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    calls.push(options.method);
    return new Response(body, { status: 200, headers: { 'content-type': type } });
  });
  await assert.rejects(barkpark.applyOps({ server: 'https://library.invalid' }, 'note', ops, 3),
    { code: 'paper_save_unconfirmed', message: /did not acknowledge a valid Paper revision/ });
  assert.deepEqual(calls, ['POST']);
});

test('batch receipt with bpmlView advances the editor without a second pull', async t => {
  const f = fixture(t), first = await f.read();
  f.state.receipt = b;
  await f.save(first.binding);
  await f.save(first.binding);
  assert.deepEqual(f.posts.map(p => p.body.bpmlView), [a, b]);
  assert.equal(f.pulls.length, 1);
});

// Exercise the installed CLI adapter (including stdin and pull's private
// state.json) with no executable, ambient profile or socket.
function cliFixture(t) {
  const server = 'https://library.invalid', scope = { server, workspace: 'one', project: 'notes', dataset: 'production' };
  const routing = ['-s', server, '-d', 'production', '-w', 'one', '-p', 'notes'];
  const dirs = [], writes = [], commands = [], state = { rev: 2, hash: a };
  const module = { exports: {} }, localRequire = createRequire(new URL('../main/barkpark.js', import.meta.url));
  function spawn(_, args, options) {
    const child = new EventEmitter();
    for (const name of ['stdin', 'stdout', 'stderr']) child[name] = Object.assign(new EventEmitter(), { setEncoding() {} });
    child.stdin.end = body => writes.push(JSON.parse(body));
    queueMicrotask(() => {
      let response = scope;
      if (!args.includes('whoami')) {
        assert.deepEqual([...args.slice(0, routing.length)], routing);
        const [verb, action, id, flag] = args.slice(routing.length);
        commands.push(verb + ' ' + action + (flag === '--blocks' ? ' --blocks' : ''));
        // Without state.image the proof of the text is used.
        const failure = flag !== '--blocks' ? state.pullStderr : state.blockStderr ?? (state.image ? null : 'bp: paper pull ' + id + ': no matching block read and fingerprint for ' + id);
        if (verb === 'paper' && failure) {
          child.stderr.emit('data', failure);
          child.emit('close', 1);
          return;
        }
        if (verb === 'paper' && state.image) {
          const document = { _id: id, rev: state.rev, blocks: [state.image] };
          response = flag === '--blocks' ? { ok: true, slug: id, rev: String(state.rev), bpmlView: state.hash, document }
            : { ok: false, error: { code: 'bpml_unprintable' } };
          if (flag === '--blocks' && state.nativeError) response = { ok: false, error: state.nativeError };
        } else if (verb === 'paper') {
          const dir = options.env.BARKPARK_PAPER_DIR;
          assert.ok(dir && !dirs.includes(dir));
          dirs.push(dir);
          const rev = String(state.rev);
          assert.equal(action, 'pull');
          fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ papers: { [id]: state.noAnchor ? undefined : { server, rev, view: state.hash, ...state.anchor } } }));
          response = { ok: true, slug: id, rev, ...state.result };
        } else if (verb === 'doc') {
          response = { _id: args[routing.length + 3], rev: state.rev, ...(state.html ? { body_html: state.html } : { blocks: [] }) };
        } else {
          state.hash = c;
          response = state.refuse ? { ok: false, error: { code: 'precondition_failed' } }
            : { ok: true, slug: id, rev: ++state.rev, op_count: writes.at(-1).ops.length, bpmlView: state.receipt, ...state.answer };
        }
      }
      child.stdout.emit('data', JSON.stringify(response));
      child.emit('close', response.ok === false ? 1 : 0);
    });
    return child;
  }
  vm.runInNewContext(fs.readFileSync(new URL('../main/barkpark.js', import.meta.url), 'utf8'), {
    module, process: { env: {} }, Buffer, URL, setTimeout, clearTimeout,
    require: name => name === 'child_process' ? { spawn }
      : name === './cli-spawn' ? { cliSpawn: args => ({ args, options: {} }) } : localRequire(name),
  });
  const f = fixture(t, module.exports);
  f.config.viaCli = true;
  t.after(() => { for (const dir of dirs) assert.ok(!fs.existsSync(dir)); });
  return { ...f, state, writes, commands };
}

for (const message of [
  'bp: unknown command "paper" "pull"\nUsage: ...',
  'bp: paper pull note: paper pull note: server sent no x-paper-rev anchor',
]) test('legacy CLI warns once and keeps revision guards for ' + message.split('\n')[0], async t => {
  const f = cliFixture(t);
  f.state.pullStderr = message;
  const paper = await f.read();
  await f.save(paper.binding, 2);
  await f.save(paper.binding, 3);
  assert.deepEqual(f.writes, [{ ifRev: 2, ops }, { ifRev: 3, ops }]);
  assert.equal(f.notices.length, 1);
  assert.match(f.notices[0], /fingerprint.*may reject.*CLI.*server/i);
  assert.ok(f.commands.includes('paper pull --blocks'));
});

for (const [reason, state] of [
  ['wrong slug', { result: { slug: 'elsewhere' } }],
  ['missing success flag', { result: { ok: undefined } }],
  ['missing record', { noAnchor: true }],
  ['wrong revision', { anchor: { rev: '1' } }],
  ['wrong server', { anchor: { server: 'https://elsewhere.invalid' } }],
  ['explicit refusal', { pullStderr: JSON.stringify({ ok: false, error: { status: 403, message: 'server sent no x-paper-rev anchor' } }) }],
]) test('invalid CLI pull stops dispatch: ' + reason, async t => {
  const f = cliFixture(t);
  Object.assign(f.state, state);
  await assert.rejects(f.save((await f.read()).binding, 2), unavailable);
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.notices, []);
});

for (const queued of [false, true]) test('initial CLI pull failure stops ' + (queued ? 'a queued edit' : 'the first edit'), async t => {
  const f = cliFixture(t);
  if (!queued) f.state.pullStderr = 'paper pull note: dial tcp: connection reset';
  const paper = await f.read();
  if (queued) {
    f.state.pullStderr = 'The CLI timed out after 60 seconds';
    assert.equal((await f.save(paper.binding, 2)).rev, 3);
  }
  await assert.rejects(f.save(paper.binding, queued ? 3 : 2), unavailable);
  assert.deepEqual(f.writes, queued ? [{ ifRev: 2, bpmlView: a, ops }] : []);
  assert.deepEqual(f.notices, []);
});

for (const [message, allowed] of [
  ['not_found (404): missing', true], ['http_405: method not allowed', true], ['not_found: document not found', true],
  ['forbidden (403): denied', false], ['server_error (503): unavailable', false],
]) test('native CLI stderr ' + message, async t => {
  const f = cliFixture(t);
  f.state.pullStderr = 'paper pull note: bpml_unprintable (422): image';
  f.state.blockStderr = 'bp: paper pull note --blocks: ' + message;
  const paper = await f.read();
  assert.ok(f.commands.includes('paper pull --blocks'));
  const save = f.save(paper.binding, 2);
  if (allowed) await save;
  else await assert.rejects(save, unavailable);
  assert.deepEqual(f.writes, allowed ? [{ ifRev: 2, ops }] : []);
});

test('CLI status takes precedence over a compatibility hint in the message', async t => {
  const f = cliFixture(t);
  f.state.image = { id: 'pic', type: 'image', src: 'https://example.org/a.png' };
  f.state.nativeError = { status: 403, message: 'Access denied. Check for an unknown flag --blocks.' };
  await assert.rejects(f.save((await f.read()).binding, 2), unavailable);
  assert.deepEqual(f.writes, []);
});

test('CLI native timeout cannot silently authorize the queued patch after a null receipt', async t => {
  const f = cliFixture(t);
  f.state.image = { id: 'word', type: 'image', src: 'https://example.org/a.png' };
  const paper = await f.read();
  f.state.nativeError = { message: 'The CLI timed out after 60 seconds' };
  const saved = await f.save(paper.binding, 2);
  assert.equal(saved.rev, 3);
  await assert.rejects(f.save(paper.binding, 3), unavailable);
  assert.deepEqual(f.writes, [{ ifRev: 2, bpmlView: a, ops }]);
});

test('CLI pulls the exact native document and patches it with its own proof and receipt', async t => {
  const f = cliFixture(t);
  f.state.image = { id: 'pic', type: 'image', src: 'https://example.org/a.png' };
  const paper = await f.read('drafts.note');
  assert.deepEqual(structuredClone(paper.blocks), [f.state.image]);
  const ops = [{ op: 'replace-block', id: 'pic', block: { ...f.state.image, alt: 'New' } }];
  const save = ifRev => f.apply({ binding: paper.binding, slug: paper.id, ifRev, ops });
  f.state.receipt = b;
  await save(2);
  f.state.receipt = null;
  await save(3);
  f.state.receipt = a;
  await save(4);
  assert.deepEqual(f.writes, [{ ifRev: 2, bpmlView: a, ops }, { ifRev: 3, bpmlView: b, ops }, { ifRev: 4, bpmlView: c, ops }]);
  assert.equal(f.commands.filter(cmd => cmd === 'paper pull --blocks').length, 2);
  assert.ok(!f.commands.includes('doc get'));
  assert.deepEqual(f.posts, []);
});

const converted = [{ type: 'paragraph', content: [{ type: 'text', value: 'My draft' }] }];
const append = [{ op: 'append-block', block: converted[0] }];

test('native fixture publishing uses the create-only route even for an occupied slug', async t => {
  const f = fixture(t);
  await barkpark.publish(f.config, { slug: 'note', blocks: converted });
  assert.deepEqual(f.posts.map(p => p.pathname), ['/v1/plugins/bulldocs/papers/note/create']);
});

test('HTML conversion uses only its own mounted proof and refreshes a null receipt', async t => {
  const f = fixture(t);
  Object.assign(f.state, { html: '<p>My draft</p>', receipt: null });
  const first = await f.read();
  f.state.hash = b;
  await f.read(); // Another tab sees a different view at the same revision.
  f.state.hash = a;
  const input = { binding: first.binding, slug: 'note', blocks: structuredClone(converted), ifRev: 9, bpmlView: b };
  const result = await f.convert(input);
  assert.deepEqual(f.posts, [{ pathname: '/v1/plugins/bulldocs/papers/note/ops', body: { ifRev: 2, bpmlView: a, ops: append } }]);
  assert.equal(f.pulls.length, 3);
  assert.equal(result.view.bpmlView, c);
  assert.deepEqual(input.blocks, converted);
  await assert.rejects(f.convert(input), { code: 'bpml_unavailable' });
  assert.equal(f.posts.length, 1);
});

test('HTML conversion rejects an unavailable view, a mismatched slug and an existing block list before POST', async t => {
  const f = fixture(t);
  const convert = (paper, slug = 'note') => f.convert({ binding: paper.binding, slug, blocks: converted, bpmlView: a, ifRev: 2 });
  await assert.rejects(convert(await f.read()), /fingerprint/);
  f.state.html = '<p>My draft</p>';
  await assert.rejects(convert(await f.read(), 'other'), /fingerprint/);
  f.state.nested = { blocks: converted };
  await assert.rejects(convert(await f.read()), /fingerprint/);
  f.state.nested = undefined;
  f.state.status = 422; // A real HTML-only source returns bpml_unavailable.
  await assert.rejects(convert(await f.read()), { code: 'bpml_unavailable', message: /fingerprint/ });
  assert.deepEqual(f.posts, []);
});

test('HTML conversion on 412 refreshes once, keeps the draft and cannot replay it', async t => {
  const f = fixture(t);
  Object.assign(f.state, { html: '<p>My draft</p>', refuse: true });
  const input = { binding: (await f.read()).binding, slug: 'note', blocks: structuredClone(converted) };
  f.state.hash = b;
  await assert.rejects(f.convert(input), { code: 'precondition_failed' });
  assert.equal(f.pulls.length, 2);
  assert.deepEqual(input.blocks, converted);
  await assert.rejects(f.convert(input), { code: 'bpml_unavailable' });
  assert.deepEqual(f.posts.map(p => p.body), [{ ifRev: 2, bpmlView: a, ops: append }]);
});

test('CLI HTML conversion uses the captured pull and patch instead of publishing a whole row', async t => {
  const f = cliFixture(t);
  Object.assign(f.state, { html: '<p>My draft</p>', receipt: null });
  const first = await f.read();
  await f.convert({ slug: 'note', blocks: converted, binding: first.binding });
  assert.deepEqual(f.commands, ['paper pull --blocks', 'paper pull', 'doc get', 'bulldocs patch', 'paper pull --blocks', 'paper pull']);
  assert.deepEqual(f.writes, [{ ifRev: 2, bpmlView: a, ops: append }]);
  assert.deepEqual(f.posts, []);
});

test('installed CLI writes its own pull anchor, refreshes a missing receipt and uses a returned view', async t => {
  const f = cliFixture(t);
  const old = await f.read();
  f.state.hash = b;
  const fresh = await f.read('note', old.binding);
  await f.save(fresh.binding, 2);
  assert.deepEqual(f.commands, ['paper pull --blocks', 'paper pull', 'doc get', 'paper pull --blocks', 'paper pull', 'doc get', 'bulldocs patch', 'paper pull --blocks', 'paper pull']);
  f.state.receipt = a;
  await f.save(fresh.binding, 3);
  await f.save(fresh.binding, 4);
  assert.deepEqual(f.writes, [{ ifRev: 2, bpmlView: b, ops }, { ifRev: 3, bpmlView: c, ops }, { ifRev: 4, bpmlView: a, ops }]);
  assert.equal(f.commands.filter(c => c === 'paper pull').length, 3);
  assert.deepEqual(f.posts, [], 'never switch to HTTP with another identity');
});

test('CLI passes the exact draft and the captured workspace and project to its own pull', async t => {
  const f = cliFixture(t);
  const paper = await f.read('drafts.note');
  await f.save(paper.binding, 2, 'drafts.note');
  assert.deepEqual(f.writes, [{ ifRev: 2, bpmlView: a, ops }]);
  assert.deepEqual(f.commands, ['paper pull --blocks', 'paper pull', 'doc get', 'bulldocs patch', 'paper pull --blocks', 'paper pull']);
});

test('CLI 412 requires the conflict read before re-applying on the draft binding', async t => {
  const f = cliFixture(t), first = await f.read();
  f.state.refuse = true;
  await assert.rejects(f.save(first.binding, 2), { code: 'precondition_failed' });
  f.state.refuse = false;
  await assert.rejects(f.save(first.binding, 2), { code: 'precondition_failed' });
  assert.equal(f.writes.length, 1);
  await f.read('note', first.binding);
  await f.save(first.binding, 2);
  assert.deepEqual(f.writes.map(body => body.bpmlView), [a, c]);
});

test('CLI missing anchor warns and cannot borrow another read at the same revision', async t => {
  const f = cliFixture(t), old = await f.read();
  f.state.hash = undefined;
  const next = await f.read('note', old.binding);
  await f.save(next.binding, 2);
  assert.deepEqual(f.writes, [{ ifRev: 2, ops }]);
  assert.match(f.notices[0], /fingerprint/);
  assert.equal(f.commands.at(-1), 'paper pull');
});

test('unprintable source warns once across queued saves and their JSON echoes', async t => {
  const f = fixture(t);
  f.state.status = 422;
  const first = await f.read();
  await f.save(first.binding);
  await f.save(first.binding);
  const echo = await f.read('note', first.binding);
  await f.save(echo.binding);
  assert.equal(f.notices.length, 1);
  assert.ok(f.posts.every(p => !('bpmlView' in p.body)));
  await f.save((await f.read()).binding);
  assert.equal(f.notices.length, 2, 'a different editor gets its own warning');
});

for (const missing of ['workspace', 'project', 'token']) test('no guessed scope or anonymous view without ' + missing, async t => {
  const f = fixture(t);
  delete f.config[missing];
  f.state.link = '</w/one/p/:project_slug/v1/data/doc/production/paper/note>; rel="successor-version"';
  const first = await f.read();
  await f.save(first.binding);
  assert.deepEqual(f.pulls, []);
  assert.deepEqual(f.posts[0].body, { ifRev: 2, ops });
});

test('legacy HTTP connection can use the document response’s resolved tenant for read and refresh', async t => {
  const f = fixture(t);
  delete f.config.workspace; delete f.config.project;
  f.state.link = '</w/team/p/library/v1/data/doc/production/paper/note>; rel="successor-version"';
  const first = await f.read();
  await f.save(first.binding);
  await f.save(first.binding);
  assert.deepEqual(f.posts.map(p => p.body.bpmlView), [a, c]);
  assert.deepEqual(f.pulls.map(p => p.pathname), Array(3).fill('/w/team/p/library/papers/note/source'));
});

test('a successor link for another document cannot supply a missing tenant', async t => {
  const f = fixture(t);
  delete f.config.workspace;
  f.state.link = '</w/one/p/notes/v1/data/doc/production/paper/other>; rel="successor-version"';
  const paper = await f.read();
  await f.save(paper.binding);
  assert.deepEqual(f.pulls, []);
  assert.deepEqual(f.posts[0].body, { ifRev: 2, ops });
});

test('sync gets its own scoped view before editing and refreshes a proof-free receipt', async () => {
  const { paperWriter } = require('../main/sync-paper');
  const scope = { server: 'https://sync.invalid', workspace: 'team', project: 'notes', dataset: 'test' };
  const calls = [];
  const writer = paperWriter({ scope, token: 'fixture',
    async getDocument(type, id) {
      calls.push('doc');
      return { _id: id, _type: type, rev: 2, blocks: [{ id: 'word', type: 'paragraph' }] };
    },
    async fetchImpl(url, options) {
      assert.equal(options.headers.authorization === 'Bearer fixture', true);
      if (options.method === 'GET') {
        if (url === scope.server + '/w/team/p/notes/v1/data/doc/test/paper/note?perspective=raw&bpmlView=blocks') {
          calls.push('blocks');
          return Response.json({ result: { _id: 'note', rev: 2, blocks: [] } });
        }
        calls.push('source');
        assert.equal(url, scope.server + '/w/team/p/notes/papers/note/source?format=bpml&perspective=raw&dataset=test');
        return new Response('BPML', { headers: { 'x-paper-rev': '2', 'x-bpml-view': b } });
      }
      calls.push(JSON.parse(options.body));
      return Response.json({ ok: true, rev: 3, op_count: 1 });
    },
  });
  const { current, view } = await writer.readForEdit('note');
  await writer.edit(current, { blocks: [] }, null, { view });
  assert.deepEqual(calls, ['blocks', 'source', 'doc', { ifRev: 2, bpmlView: b, ops, dataset: 'test' }, 'blocks', 'source', 'doc']);
});

for (const queued of [false, true]) test('scoped comparison timeout stops ' + (queued ? 'a queued edit' : 'the first edit'), async t => {
  const f = fixture(t), fetchFixture = globalThis.fetch;
  let offline = !queued;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (offline && url.includes('/w/one/p/notes/v1/data/doc/')) throw new DOMException('Timeout', 'TimeoutError');
    return fetchFixture(url, options);
  });
  const paper = await f.read();
  offline = true;
  if (queued) assert.equal((await f.save(paper.binding, 2)).rev, 3);
  await assert.rejects(f.save(paper.binding, queued ? 3 : 2), unavailable);
  assert.equal(f.posts.length, queued ? 1 : 0);
});

for (const scenario of ['unique', 'ambiguous', 'wrong workspace', 'different document', 'unavailable', 'offline', 'row outage', 400, 404, 405]) {
  test('unresolved project in the document Link: ' + scenario, async t => {
    const f = fixture(t);
    delete f.config.workspace;
    delete f.config.project;
    f.state.link = '</w/team/p/:project_slug/v1/data/doc/production/paper/note>; rel="successor-version"';
    const fetchFixture = globalThis.fetch, lookups = [];
    t.mock.method(globalThis, 'fetch', async (url, options) => {
      const { pathname } = new URL(url);
      if (pathname === '/api/workspaces/team/projects') {
        lookups.push(pathname);
        assert.equal(options.headers.authorization === 'Bearer fixture', true);
        if (typeof scenario === 'number') return new Response(null, { status: scenario });
        if (scenario === 'unavailable') return new Response(null, { status: 403 });
        if (scenario === 'offline') throw new TypeError('Offline');
        return Response.json({ workspace: { slug: scenario === 'wrong workspace' ? 'other' : 'team' },
          projects: scenario === 'ambiguous' ? [{ slug: 'first' }, { slug: 'library' }] : [{ slug: 'library' }] });
      }
      if (pathname === '/w/team/p/library/v1/data/doc/production/paper/note') {
        lookups.push(pathname);
        if (scenario === 'row outage') return new Response(null, { status: 503 });
        if (scenario === 'different document') return Response.json({ _id: 'note', _rev: 'different', rev: 2, blocks: [] });
      }
      return fetchFixture(url, options);
    });
    const paper = await f.read();
    assert.equal(lookups[0], '/api/workspaces/team/projects');
    if (['unavailable', 'offline', 'row outage'].includes(scenario)) {
      await assert.rejects(f.save(paper.binding), unavailable);
      assert.deepEqual(f.posts, []);
      return;
    }
    await f.save(paper.binding);
    if (typeof scenario === 'number') assert.equal(f.notices.length, 1);
    if (scenario === 'unique') {
      assert.equal(lookups[1], '/w/team/p/library/v1/data/doc/production/paper/note');
      assert.deepEqual(f.pulls.map(p => p.pathname), Array(2).fill('/w/team/p/library/papers/note/source'));
      assert.deepEqual(f.posts[0].body, { ifRev: 2, bpmlView: a, ops });
    } else {
      assert.deepEqual(f.pulls, []);
      assert.deepEqual(f.posts[0].body, { ifRev: 2, ops });
    }
  });
}

test('settings keep an explicit workspace and project together only for their direct connection', async () => {
  const source = fs.readFileSync(new URL('../main/main.js', import.meta.url), 'utf8');
  const handlers = {};
  let settings = { barkpark: {} };
  vm.runInNewContext(source.slice(source.indexOf("  handle('settings:set',"), source.indexOf("  handle('app:pickFolder',")), {
    handle: (name, fn) => { handlers[name] = fn; }, profileService: null, catalogGeneration: 0,
    readSettings: () => structuredClone(settings), writeSettings: value => { settings = value; }, publicSettings: () => ({}),
    catalogSettingsKey: JSON.stringify, syncBarkparkEnv() {}, reconcileLocal: async () => {},
    require: createRequire(new URL('../main/main.js', import.meta.url)),
  });
  const save = barkpark => handlers['settings:set']({ barkpark });
  const scope = () => [settings.barkpark.workspace, settings.barkpark.project];
  await save({ server: 'https://example.invalid', workspace: 'team', project: 'library' });
  await save({ writes: true });
  assert.deepEqual(scope(), ['team', 'library']);
  await save({ server: 'https://other.invalid' });
  assert.deepEqual(scope(), [undefined, undefined]);
  await save({ workspace: 'team', project: ':project_slug' });
  assert.deepEqual(scope(), [undefined, undefined]);
});

for (const [mismatch, revision, text] of [
  ['row and blocks', 'library-row', 'Library only'],
  ['row only', 'library-row', 'Default only'],
  ['visible blocks only', 'default-row', 'Library only'],
]) test('an explicit project cannot lend its view at the same slug and rev: ' + mismatch, async t => {
  const f = fixture(t);
  Object.assign(f.config, { workspace: 'default', project: 'library' });
  const original = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const { pathname } = new URL(url);
    if (pathname === '/w/default/p/library/v1/data/doc/production/paper/note') {
      return Response.json({ _id: 'note', _type: 'paper', _rev: revision, rev: f.state.rev,
        blocks: [{ id: 'word', type: 'paragraph', text }] });
    }
    if (pathname === '/v1/data/doc/production/paper/note') {
      return Response.json({ _id: 'note', _type: 'paper', _rev: 'default-row', rev: f.state.rev,
        blocks: [{ id: 'word', type: 'paragraph', text: 'Default only' }] });
    }
    return original(url, options);
  });
  const paper = await f.read();
  assert.equal(paper.rev, 2);
  assert.equal(paper.revision, 'default-row');
  assert.equal(paper.view.bpmlView, null);
  const saved = await f.save(paper.binding, 2);
  assert.equal(saved.view.bpmlView, null, 'an unverified receipt cannot reintroduce the other project’s view');
  await f.save(paper.binding, 3);
  assert.deepEqual(f.posts.map(p => p.body), [{ ifRev: 2, ops }, { ifRev: 3, ops }]);
});

test('a read through the CLI says so, and a direct one does not: an old CLI and an old Barkpark give the same read', async t => {
  assert.equal((await cliFixture(t).read()).view.cli, true); assert.equal('cli' in (await fixture(t).read()).view, false);
});

test('a block that is there already is a refusal, also without a status: accepting a proposal explains it by this code (main.js)', async () => {
  const { send } = createRequire(import.meta.url)('../main/paper-view'), add = [{ op: 'append-block', block: { id: 'one', type: 'paragraph', content: [] } }];
  for (const status of [undefined, 422]) await assert.rejects(send('note', add, 2, null, async () => { throw Object.assign(new Error('duplicate'), { code: 'duplicate_id', status }); }), { code: 'duplicate_id' });
  await assert.rejects(send('note', add, 2, null, async () => { throw Object.assign(new Error('gone'), { code: 'request_failed' }); }), { code: 'paper_save_unconfirmed' });
});
