// No socket or CLI: exercise the HTTP adapter down to the serialized request.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import vm from 'node:vm';
import { tempFolder } from './lib/temp-folder.mjs';
const require = createRequire(import.meta.url);
const barkpark = require('../main/barkpark');
const { createPaperConnection } = require('../main/paper-connection');
const { createDraftNotes } = require('../main/draft-notes');
const { createAgentEdits } = require('../main/agent-edits');
const { createStore } = require('../main/store');
const { savedView } = require('../main/paper-view');
const a = 'a'.repeat(64), b = 'b'.repeat(64), c = 'c'.repeat(64);
const ops = [{ op: 'remove-block', id: 'word' }];

function fixture(t) {
  const config = { enabled: true, writes: true, server: 'https://library.invalid', dataset: 'production', token: 'fixture' };
  const notices = [], posts = [], pulls = [];
  const connection = createPaperConnection({ config: () => config, notify: text => notices.push(text) });
  const state = { rev: 2, hash: a, sourceRev: null, status: 200 };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const { pathname, searchParams } = new URL(url);
    const id = decodeURIComponent(pathname.split('/').at(pathname.endsWith('/source') || pathname.endsWith('/ops') ? -2 : -1));
    if (options.method === 'POST') {
      posts.push({ pathname, body: JSON.parse(options.body) });
      state.rev++;
      state.hash = state.afterSave ?? c;
      return Response.json({ ok: true, rev: state.rev });
    }
    if (pathname.endsWith('/source')) {
      pulls.push({ pathname, query: Object.fromEntries(searchParams), authenticated: options.headers.authorization === 'Bearer fixture' });
      if (state.offline) throw new Error('Offline');
      return new Response('BPML bytes', { status: state.status, headers: {
        'x-paper-rev': String(state.sourceRev ?? state.rev), ...(state.hash ? { 'x-bpml-view': state.hash } : {}),
      } });
    }
    return Response.json({ result: { _id: id, _type: 'paper', _rev: 'unrelated', _draft: id.startsWith('drafts.'),
      _publishedId: id.replace(/^drafts\./, ''), rev: state.rev, blocks: [{ id: state.blockId || 'word', type: 'paragraph', content: [] }] } });
  });
  // Exercise the actual IPC registrations without starting Electron.
  const source = fs.readFileSync(new URL('../main/main.js', import.meta.url), 'utf8');
  const handlers = {};
  const start = source.indexOf("  handle('barkpark:get',");
  const end = source.indexOf("  handle('barkpark:uploadMedia',", start);
  vm.runInNewContext(source.slice(start, end), {
    handle: (name, fn) => { handlers[name] = fn; }, input: value => value, profileService: null,
    paperConnection: connection, paperNavigation: { identify: () => 'owner' }, barkpark,
  });
  const read = (id = 'note', binding) => handlers['barkpark:get']({ id, binding });
  const save = (binding, ifRev = state.rev, slug = 'note') => handlers['barkpark:applyOps']({ binding, slug, ifRev, ops });
  return { config, state, notices, posts, pulls, read, save, connection };
}

test('same-rev reread replaces the hash, server still gets the same batch plus bpmlView', async t => {
  const f = fixture(t);
  const first = await f.read();
  f.state.hash = b;
  const second = await f.read('note', first.binding);
  assert.deepEqual(f.pulls[1], { pathname: '/papers/note/source', query: { format: 'bpml', perspective: 'raw', dataset: 'production' }, authenticated: true });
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
  const reviewed = await f.read('note', again.binding);
  await assert.rejects(f.save(again.binding), { code: 'precondition_failed' });
  assert.equal(f.posts.length, 0);
  await f.save(reviewed.binding);
  assert.equal(f.posts[0].body.bpmlView, b);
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
  unavailable: { offline: true }, refused: { status: 422 }, unsupported: { status: 404 },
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
  const next = await savedView(assert.fail, f.config, 'note', { ok: true, slug: 'note', rev: '3', bpml: 'saved text', bpmlView: b });
  await barkpark.applyOps(f.config, 'note', ops, 3, next);
  assert.deepEqual(f.posts[0].body, { ifRev: 3, bpmlView: b, ops });
});

test('the exact managed draft binds its own revision zero and refreshes after save', async t => {
  const f = fixture(t);
  f.state.rev = 0;
  const service = createDraftNotes({ config: f.config, store: createStore(tempFolder('bd-view-')),
    profileId: crypto.randomUUID(), paperOwner: '1'.repeat(64), assertOwned() {} });
  const doc = await service.read('drafts.note');
  const result = await service.apply(doc.id, ops, doc.rev, doc.view);
  assert.deepEqual(f.posts[0].body, { ifRev: 0, bpmlView: a, ops });
  assert.equal(result.view.bpmlView, c);
  assert.deepEqual(f.pulls.map(p => p.pathname), ['/papers/drafts.note/source', '/papers/drafts.note/source']);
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

for (const [reason, body, type = 'application/json'] of [
  ['HTML', '<html>Sign in</html>', 'text/html'],
  ['empty body', ''], ['invalid JSON', '<html>Sign in</html>'],
  ['wrong content type', '{"ok":true,"rev":4}', 'text/plain'],
  ['invalid count', '{"ok":true,"rev":4,"op_count":-1}'], ['invalid flag', '{"rev":4,"unchanged":"false"}'],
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
