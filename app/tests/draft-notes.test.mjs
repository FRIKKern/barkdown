import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { tempFolder } from './lib/temp-folder.mjs';
const require = createRequire(import.meta.url);
const { createDraftNotes, withoutTitleHeading } = require('../main/draft-notes');
const { createStore } = require('../main/store');

function fixture() {
  const store = createStore(tempFolder('bd-note-intent-'));
  const requestId = crypto.randomUUID(), profileId = crypto.randomUUID(), paperOwner = 'a'.repeat(64);
  const requests = [], rows = new Map(); let drop = false, offline = false, refusal = null, refusalCode = null, owned = true;
  const options = { store, profileId, paperOwner, config: { enabled: true, writes: true, server: 'http://fixture', workspace: 'one', project: 'notes', token: 'fixture', dataset: 'test' },
    assertOwned: () => { if (!owned) throw Error('Profile lease lost'); },
    request: async (_config, method, route, body) => {
      requests.push({ method, route, body });
      if (offline) throw Error('Offline');
      if (method === 'POST') {
        if (refusal) throw Object.assign(Error('Refused'), { status: refusal, ...(refusalCode ? { code: refusalCode } : {}) });
        const d = body.mutations[0].create, id = 'drafts.' + d._id;
        assert(!rows.has(id), 'Must never replay create');
        rows.set(id, { ...d, _id: id, _draft: true, _publishedId: d._id, _rev: 'opaque-revision',
          blocks: d.blocks.length ? d.blocks : [{ id: 'tpl-title', role: 'title', locked: true, type: 'heading', level: 1, text: d.title }, { id: 'tpl-body', type: 'paragraph', content: [] }] });
        if (drop) throw Error('Response lost after commit');
        return { results: [{ document: rows.get(id) }] };
      }
      const id = decodeURIComponent(route.split('?')[0].split('/').at(-1));
      if (!rows.has(id)) throw Object.assign(Error('Missing'), { status: 404 });
      return { result: structuredClone(rows.get(id)) };
    } };
  return { store, options, requestId, rows, requests, service: () => createDraftNotes(options),
    drop: () => { drop = true; }, offline: value => { offline = value; }, refuse: (status, code = null) => { refusal = status; refusalCode = code; }, loseLease: () => { owned = false; } };
}
test('ordinary empty create keeps exact row, distinct revisions and durable read-only replay', async () => {
  const f = fixture();
  const [a, b] = await Promise.all([f.service().create(f.requestId), f.service().create(f.requestId)]);
  assert.equal(a.id, 'drafts.bd-note-' + f.requestId); assert.deepEqual(a, b);
  assert.equal(a.rev, 0); assert.equal(a.revision, 'opaque-revision'); assert.equal(a.title, 'Untitled');
  f.rows.get(a.id).title = 'Later human title';
  assert.equal((await f.service().create(f.requestId)).title, 'Later human title');
  assert.equal(f.requests.filter(r => r.method === 'POST').length, 1);
  assert.deepEqual([...new Set(f.requests.filter(r => r.method === 'GET').map(r => r.route))], [
    `/w/one/p/notes/v1/data/doc/test/paper/${a.id}?perspective=raw&bpmlView=blocks`,
    `/w/one/p/notes/papers/${a.id}/source?format=bpml&perspective=raw&dataset=test`,
    `/v1/data/doc/test/paper/${a.id}?perspective=drafts`,
  ]);
});
test('lost response reconciles once without duplicate create', async () => {
  const f = fixture(); f.drop();
  const result = await f.service().create(f.requestId);
  assert.equal(result.id, 'drafts.bd-note-' + f.requestId);
  assert.equal(f.requests.filter(r => r.method === 'POST').length, 1);
});

test('agent initial content is one create with a locked title; replay cannot change intent or later human content', async () => {
  const f = fixture(), input = { title: 'An agent note', markdown: 'Original **words**.' };
  f.drop();
  const paper = await f.service().create(f.requestId, input);
  assert.equal(paper.title, input.title); assert.equal(paper.blocks[0].locked, true);
  assert.match(paper.markdown, /Original \*\*words\*\*/);
  await assert.rejects(f.service().create(f.requestId, { ...input, title: 'Changed' }), /different content/);
  f.rows.get(paper.id).blocks[1].content = [{ type: 'text', value: 'Later human words' }];
  assert.match((await f.service().create(f.requestId, input)).markdown, /Later human words/);
  assert.equal(f.requests.filter(r => r.method === 'POST').length, 1);
});

test('an import cut off after it was sent finishes in a version that reads the file into other blocks', async () => {
  const f = fixture(), title = 'Field notes', heading = level => ({ blocks: [{ id: 'import-0', type: 'heading', level, text: 'Four' }] });
  f.offline(true);
  await assert.rejects(f.service().create(f.requestId, { title }, heading(3)), { code: 'draft_creation_uncertain' });
  // Nothing landed: the request stays open and can be asked again. It is not refused for good.
  f.offline(false);
  const missing = await f.service().create(f.requestId, { title }, heading(4)).catch(error => error);
  assert.equal(missing.status, 404); assert.notEqual(missing.refused, true); assert.notEqual(missing.code, 'draft_identity');
  // It had landed: the note this request made is the answer, and nothing is written again.
  const sent = JSON.parse(fs.readFileSync(f.store.filePath(`paper-creation/${f.requestId}.json`)));
  f.rows.set(sent.id, { _id: sent.id, _type: 'paper', _draft: true, _publishedId: sent.id.slice(7), _rev: 'opaque-revision', title, blocks: heading(3).blocks, barkdownCreation: sent.nonce });
  const posts = f.requests.filter(r => r.method === 'POST').length, landed = await f.service().create(f.requestId, { title }, heading(4));
  assert.equal(landed.id, sent.id); assert.equal(landed.importAlreadyLanded, true); assert.equal(landed.blocks[0].level, 3);
  assert.equal(f.requests.filter(r => r.method === 'POST').length, posts);
  assert.equal((await f.service().create(f.requestId, { title }, heading(5))).blocks[0].level, 3, 'also when the note was found but not yet written down as imported');
  assert.equal(f.requests.filter(r => r.method === 'POST').length, posts);
});

test('agent creation removes the normalized opening title and keeps the body and later headings', async () => {
  const f = fixture();
  const paper = await f.service().create(f.requestId, {
    title: 'Bug reporting for Barkdown',
    markdown: '\r\n  # **Bug reporting**  for Barkdown ##  \r\n\r\nFirst line  \r\nSecond line\r\n\r\n# Bug reporting for Barkdown',
  });
  assert.deepEqual(paper.blocks, [
    { id: 'tpl-title', type: 'heading', level: 1, role: 'title', locked: true, text: 'Bug reporting for Barkdown' },
    { id: 'initial-0', type: 'paragraph', content: [
      { type: 'text', value: 'First line' }, { type: 'text', value: '\n' }, { type: 'text', value: 'Second line' },
    ] },
    { id: 'initial-1', type: 'heading', level: 1, text: 'Bug reporting for Barkdown' },
  ]);
});

test('a cooperating process holding the request lease prevents any network mutation', async () => {
  const f = fixture(), file = f.store.filePath(`paper-creation/${f.requestId}.json.lock`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lease = require('../main/file-lease').acquireFileLease(file, { completeOwner: true });
  try { await assert.rejects(f.service().create(f.requestId), /already running/); assert.equal(f.requests.length, 0); }
  finally { lease.release(); }
  assert.equal((await f.service().create(f.requestId)).rev, 0);
});

test('replacement and Undo retain locked title; append Undo retains other locked slots', () => {
  const { replaceBody, restoreBlocks } = require('../main/paper-edit-ops');
  const title = { id: 'title', type: 'heading', role: 'title', locked: true, text: 'Keep title' };
  const body = { id: 'body', type: 'paragraph', content: [{ type: 'text', value: 'Original' }] };
  const added = { ...body, id: 'new' }, featured = { id: 'featured', role: 'featured', locked: true, type: 'image' };
  assert.deepEqual(replaceBody([title, body], [added]), [{ op: 'remove-block', id: 'body' }, { op: 'append-block', block: added }]);
  assert.deepEqual(restoreBlocks([title, added], [title, body]), [{ op: 'remove-block', id: 'new' }, { op: 'append-block', block: body }]);
  assert.deepEqual(restoreBlocks([title, featured, body, added], [title, featured, body]), [{ op: 'remove-block', id: 'new' }]);
  assert.throws(() => replaceBody([title, featured, body], [added]), /additional locked/);
  assert.throws(() => restoreBlocks([{ ...title, text: 'Human title' }, added], [title, body]), /title changed/);
});

test('owned tool access refuses a foreign runtime profile and disabled creation without legacy fallback', async () => {
  const f = fixture(), { createPaperTools } = require('../main/paper-tools');
  const connection = { ...f.options.config, token: 'fixture-only', managedProfileId: f.options.profileId };
  const foreign = createPaperTools({ store: f.store, connection, profileId: crypto.randomUUID() });
  await assert.rejects(foreign.create({ title: 'Refused', markdown: '' }), /another profile/);
  const disabled = createPaperTools({ store: f.store, connection: { ...connection, writes: false }, profileId: f.options.profileId });
  await assert.rejects(disabled.create({ title: 'Refused', markdown: '' }), /Enable local Paper writes/);
  assert.equal(f.store.list('documents', '.json').length, 0);
  assert.equal(f.store.list('paper-creation', '.json').length, 0);
});

test('MCP creation activity follows the acknowledged exact Paper ID, never a title lookup', () => {
  const { activityForTool } = require('../main/providers/runs');
  const profileId = crypto.randomUUID(), id = 'drafts.bd-note-' + crypto.randomUUID();
  const run = { context: {}, scope: { profileId, connection: { managedProfileId: profileId }, documents: {} } };
  const event = activityForTool(run, 'mcp__barkdown__create_document', { title: 'Same title' }, `Created document bp:${id} ("Same title") at rev 0.`);
  assert.equal(event.target.id, id); assert.equal(event.target.source, 'barkpark');
  assert.equal(activityForTool(run, 'mcp__barkdown__create_document', { title: 'Same title' }, 'Creation unconfirmed'), null);
});
test('uncertain missing row stays read-only on retry after restart', async () => {
  const f = fixture(); f.offline(true);
  await assert.rejects(f.service().create(f.requestId), { code: 'draft_creation_uncertain' });
  f.offline(false);
  await assert.rejects(f.service().create(f.requestId), /Missing/);
  assert.equal(f.requests.filter(r => r.method === 'POST').length, 1);
});
test('a refused connection sent nothing, so the same request is sent again (a Markdown import interrupted by quit)', async () => {
  const f = fixture(), request = f.options.request; let down = true;
  f.options.request = async (...args) => { if (down && args[1] === 'POST') throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); return request(...args); };
  await assert.rejects(f.service().create(f.requestId), /fetch failed/);
  down = false;
  const note = await f.service().create(f.requestId);
  assert.equal(note.id, 'drafts.bd-note-' + f.requestId); assert.equal(f.rows.size, 1);
});
test('a rate-limited create (429) wrote nothing, so the same request is sent again', async () => {
  const f = fixture(); f.refuse(429);
  await assert.rejects(f.service().create(f.requestId), /Refused/);
  f.refuse(null);
  assert.equal((await f.service().create(f.requestId)).id, 'drafts.bd-note-' + f.requestId);
  assert.equal(f.requests.filter(r => r.method === 'POST').length, 2); assert.equal(f.rows.size, 1);
});
test('published twins, wrong row, lost nonce and invalid revisions are refused', async () => {
  for (const mutate of [d => { d._id = d._publishedId; }, d => { d._publishedId = 'other'; }, d => { d._draft = false; },
    d => { d.rev = 'opaque'; }, d => { d.blocks = null; }, d => { d.barkdownCreation = 'other'; }]) {
    const f = fixture(), a = await f.service().create(f.requestId); mutate(f.rows.get(a.id));
    await assert.rejects(f.service().create(f.requestId), { code: 'draft_identity' });
    assert.equal(f.requests.filter(r => r.method === 'POST').length, 1);
  }
});
test('corrupt journal and owner change cannot create or open a replacement', async () => {
  const f = fixture(); await f.service().create(f.requestId);
  await assert.rejects(createDraftNotes({ ...f.options, paperOwner: 'b'.repeat(64) }).create(f.requestId), /another or unknown owner/);
  const file = f.store.filePath(`paper-creation/${f.requestId}.json`);
  fs.writeFileSync(file, '{broken');
  await assert.rejects(f.service().create(f.requestId), /unreadable/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{broken');
  assert.equal(f.requests.filter(r => r.method === 'POST').length, 1);
});
test('refused creation, read-only mode and lost lease do not write again', async () => {
  const f = fixture(); f.refuse(409);
  // The first refusal is marked refused for good beside the server's own code (shared/error-code.js), so a
  // caller drops the request at once and still sees why; a refusal without a code gets one to carry the mark.
  await assert.rejects(f.service().create(f.requestId), { message: /Refused/, code: 'creation_refused', refused: true });
  await assert.rejects(f.service().create(f.requestId), /refused this creation/);
  assert.equal(f.requests.length, 1);
  // A body over the server's document cap (413 document_too_large) wrote nothing: refused, not "unconfirmed" forever.
  const big = fixture(); big.refuse(413, 'document_too_large');
  await assert.rejects(big.service().create(big.requestId), { code: 'document_too_large', refused: true });
  await assert.rejects(big.service().create(big.requestId), /refused this creation/);
  assert.equal(big.requests.length, 1, 'no readback of a note that was never written');
  const off = fixture(); off.options.config.writes = false;
  await assert.rejects(off.service().create(off.requestId), { code: 'writes_disabled' });
  assert.equal(off.requests.length, 0);
  off.loseLease(); await assert.rejects(off.service().create(off.requestId), /lease lost/);
});
test('draft discovery uses complete pagination and rejects malformed identities and envelopes', async () => {
  const f = fixture();
  const rows = Array.from({ length: 201 }, (_, n) => ({ _id: `drafts.note-${n}`, _publishedId: `note-${n}`, _draft: true, _type: 'paper', _rev: 'opaque', title: `Note ${n}` }));
  const offsets = [];
  const request = async (_c, _method, route) => {
    const u = new URL('http://fixture' + route), offset = Number(u.searchParams.get('offset')), limit = Number(u.searchParams.get('limit'));
    assert.equal(u.searchParams.get('perspective'), 'drafts'); offsets.push(offset);
    const documents = rows.slice(offset, offset + limit), hasMore = offset + limit < rows.length;
    return { documents, perspective: 'drafts', offset, limit, count: documents.length, total: rows.length, hasMore, ...(hasMore ? { nextOffset: offset + limit } : {}) };
  };
  assert.equal((await createDraftNotes({ ...f.options, request }).list()).length, 201);
  assert.deepEqual(offsets, [0, 199]);
  rows[0]._publishedId = 'wrong';
  await assert.rejects(createDraftNotes({ ...f.options, request }).list(), { code: 'draft_identity' });
  await assert.rejects(createDraftNotes({ ...f.options, request: async () => ({ documents: [] }) }).list(), { code: 'catalog_incomplete' });
  await assert.rejects(createDraftNotes({ ...f.options, request: async () => ({}) }).search('text'), { code: 'draft_identity' });
});
test('draft ops require an exact row and integer Paper revision, and reject invalid acknowledgements', async () => {
  const f = fixture(), calls = [], ops = [{ op: 'patch-block', id: 'tpl-title', patch: { text: 'Title' } }];
  const service = createDraftNotes({ ...f.options, request: async (...args) => { calls.push(args); return { rev: 1, op_count: 1 }; } });
  for (const [id, rev] of [['bare-id', 0], ['drafts.good', 'opaque'], ['drafts.good', null], ['drafts.good', -1]]) {
    await assert.rejects(service.apply(id, ops, rev), { code: 'draft_identity' });
  }
  assert.equal(calls.length, 0);
  const view = { id: 'drafts.good', rev: 0, bpmlView: 'a'.repeat(64) };
  await assert.rejects(service.apply('drafts.good', ops, 0), { code: 'bpml_unavailable' });
  assert.equal((await service.apply('drafts.good', ops, 0, view)).rev, 1);
  assert.equal(calls[0][2], '/v1/plugins/bulldocs/papers/drafts.good/ops?dataset=test');
  assert.deepEqual(calls[0][3], { ifRev: 0, bpmlView: view.bpmlView, ops });
  await assert.rejects(createDraftNotes({ ...f.options, request: async () => ({ rev: '1' }) }).apply('drafts.good', ops, 0, view), /acknowledge/);
  for (const answer of [{ rev: 1 }, { rev: 1, op_count: 0 }, { rev: 1, op_count: 2 }]) {
    await assert.rejects(createDraftNotes({ ...f.options, request: async () => answer }).apply('drafts.good', ops, 0, view),
      { code: 'paper_save_unconfirmed', message: /did not confirm that every change was saved/ }, JSON.stringify(answer));
  }
});

test('a body opening with the title as H1 drops it; another H1 stays (#127)', () => {
  assert.equal(withoutTitleHeading('# Plan\n\nBody', 'Plan'), 'Body');
  assert.equal(withoutTitleHeading('\n# plan #\nBody', 'Plan'), 'Body');
  assert.equal(withoutTitleHeading('#\u00a0Plan\nBody', 'Plan'), 'Body');
  assert.equal(withoutTitleHeading('\t\r\n#\tProject   Plan ### \r\n \r\nBody  \r\nNext', '  Project Plan  '), 'Body  \r\nNext');
  assert.equal(withoutTitleHeading('# Plan', 'Plan'), '');
  assert.equal(withoutTitleHeading('# Batch_1_schedule\nBody', 'Batch_1_schedule'), 'Body');
  assert.equal(withoutTitleHeading('# Learn C#\nBody', 'Learn C#'), 'Body');
  assert.equal(withoutTitleHeading('# Other\n\nBody', 'Plan'), '# Other\n\nBody');
  assert.equal(withoutTitleHeading('## Plan\n\nBody', 'Plan'), '## Plan\n\nBody');
  assert.equal(withoutTitleHeading('    # Plan\n\nBody', 'Plan'), '    # Plan\n\nBody');
  assert.equal(withoutTitleHeading('```md\n# Plan\n```', 'Plan'), '```md\n# Plan\n```');
  assert.equal(withoutTitleHeading('Intro\n# Plan', 'Plan'), 'Intro\n# Plan');
});
