// Replay the bytes through the desktop clients. No listeners, CLI, or live fallback.
// See fixtures/barkpark-contract.md for the route inventory and known gaps.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { tempFolder } from './lib/temp-folder.mjs';

const require = createRequire(import.meta.url);
const barkpark = require('../main/barkpark');
const { createStore } = require('../main/store');
const { createDraftNotes } = require('../main/draft-notes');
const { createPaperDeletions } = require('../main/paper-deletions');
const { cloudTarget } = require('../main/sync-push');
const { pullChanges, stateName, internals } = require('../main/sync-pull');
const { mediaClient, localUploadRoute } = require('../main/sync-media');
const { stageMedia } = require('../main/migration-media');
const { createUpstreamAdmission } = require('../main/upstream-admission');
const canvas = require('../main/canvas-bundle');
const replies = require('./fixtures/barkpark-responses.json');
const config = { server: 'https://fixture.invalid', workspace: 'team', project: 'books', dataset: 'production',
  enabled: true, writes: true, token: 'fixture' };
const profileId = '11111111-2222-4333-8444-555555555555';
const papers = '/v1/plugins/bulldocs/papers';
const scope = '/w/team/p/books';
const hold = '/v1/admin/write-admission';
const response = ({ body, status, type, headers }) => [body, status, type, headers];
const ops = [{ op: 'remove-block', id: 'p' }];

const source = (id, reply) => [`GET ${scope}/papers/${id}/source`, ...response(reply)];
// The first read, answered here with the plain row and no fingerprint.
const blocks = (id, row, status = 200) => [`GET ${scope}/v1/data/doc/production/paper/${id}`, row, status];
const digest = reply => createHash('sha256').update(reply.body).digest('hex');
const paperScope = { workspace: 'team', project: 'books' };
const readPaper = (bpml = replies.paperSource, row = replies.paper) => [
  blocks('field', row),
  source('field', bpml),
  ['GET /v1/data/doc/production/paper/field', row],
  [`GET ${scope}/v1/data/doc/production/paper/field`, row],
];
const readDraft = (bpml = replies.draftSource, row = replies.draft, status = 200) => [
  blocks('drafts.field', row, status),
  source('drafts.field', bpml),
  ['GET /v1/data/doc/production/paper/drafts.field', row, status],
];

function folder(t) {
  const dir = tempFolder('barkdown-contract-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function library(t) {
  return { store: createStore(folder(t)), config, profileId, paperOwner: 'a'.repeat(64), assertOwned() {} };
}

// Assert the complete dispatch list outside fetch too. Some clients turn a transport
// error into a fallback, which must never hide a wrong route, version or retry.
function replay(t, ...steps) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
    const url = new URL(input);
    const step = steps[calls.length];
    const route = `${init.method || 'GET'} ${url.pathname}`;
    calls.push({ route, origin: url.origin, query: url.searchParams, body: init.body,
      authenticated: new Headers(init.headers).get('authorization') === 'Bearer ' + config.token });
    if (!step || step[0] !== route) throw new Error('Unexpected request to ' + url.pathname);
    const [, body, status = 200, type = 'application/json', headers] = step;
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': type, ...headers } });
  });
  t.after(() => {
    assert.deepEqual(calls.map(c => c.route), steps.map(([route]) => route));
    assert.ok(calls.every(c => c.origin === config.server));
    for (const call of calls) {
      if (call.route.endsWith('/source')) {
        assert.ok(call.authenticated);
        assert.deepEqual([...call.query].sort(), [['dataset', 'production'], ['format', 'bpml'], ['perspective', 'raw']]);
      }
      if (call.route === 'GET /v1/data/doc/production/paper/drafts.field') {
        assert.equal(call.query.get('perspective'), 'drafts');
      }
    }
  });
  return calls;
}

test('catalog, paper and discovery keep identity, both revisions and the server’s search evidence', async t => {
  const calls = replay(t,
    ['GET /v1/data/query/production/paper', replies.catalog],
    ...readPaper(),
    ['GET /v1/data/search/production', replies.search],
    ['GET /v1/data/backlinks/production/field', replies.backlinks],
    ['GET /v1/data/related/production/field', replies.related],
    ['GET /v1/data/history/production/paper/field', replies.history]);
  assert.deepEqual((await barkpark.listAllPapers(config)).map(p => [p.id, p.title]), [['field', 'Field notes']]);
  assert.equal(calls[0].query.get('perspective'), 'published');
  const paper = await barkpark.getPaper(config, 'field');
  for (const call of calls.slice(1, 5)) assert.equal(call.query.get('perspective'), 'raw');
  assert.equal(calls[1].query.get('bpmlView'), 'blocks');
  assert.deepEqual(paper.view, { id: 'field', rev: 3, bpmlView: digest(replies.paperSource), scope: paperScope });
  assert.deepEqual([paper.id, paper.revision, paper.rev, paper.markdown], ['field', 'row-3', 3, 'Birch']);
  assert.deepEqual((await barkpark.search(config, 'Birch')).map(p => [p.id, p.snippet, p.score]), [['field', 'Birch', 2]]);
  assert.deepEqual((await barkpark.backlinks(config, 'field')).map(p => p.id), ['index']);
  assert.deepEqual((await barkpark.related(config, 'field')).map(p => [p.id, p.reasons]), [['hill', ['tag']]]);
  assert.deepEqual((await barkpark.history(config, 'field')).map(r => [r.rev, r.actor]), [['row-3', 'editor']]);
});

test('Bulldocs sends the verified view on flat ops and refreshes it before the next write', async t => {
  const edit = `POST ${papers}/field/ops`;
  const calls = replay(t,
    ...readPaper(),
    [edit, ...response(replies.ops)],
    ...readPaper(replies.savedSource, replies.savedPaper),
    [edit, replies.conflict, 412],
    [`POST ${papers}/field/proposals`, replies.missing, 404],
    [`POST ${papers}/field/create`, replies.created, 201],
    [`GET ${scope}/v1/data/doc/production/paper/field`, replies.paper]);
  const paper = await barkpark.getPaper(config, 'field');
  const saved = await barkpark.applyOps(config, 'field', ops, paper.rev, paper.view);
  assert.deepEqual(saved, { ok: true, rev: 4, opCount: 1, unchanged: false,
    view: { id: 'field', rev: 4, bpmlView: digest(replies.savedSource), scope: paperScope } });
  await assert.rejects(barkpark.applyOps(config, 'field', ops, saved.rev, saved.view), { status: 412, code: 'precondition_failed' });
  assert.deepEqual(calls.filter(c => c.route === edit).map(c => JSON.parse(c.body)), [
    { ifRev: 3, bpmlView: digest(replies.paperSource), ops },
    { ifRev: 4, bpmlView: digest(replies.savedSource), ops },
  ]);
  const sent = calls.length;
  for (const payload of [{ slug: 'field' }, { slug: 'field', bpml: 'Birch' }, { slug: 'field', body_html: '<p>Birch</p>' }])
    await assert.rejects(barkpark.publish(config, payload), { message: 'Publish requires native blocks for a new Paper.' });
  assert.equal(calls.length, sent, 'nothing is sent without blocks');
  // Exported adapter only. No current caller or assumed success shape for proposals.
  await assert.rejects(barkpark.propose(config, 'field', {}), { status: 404, code: 'not_found' });
  // Read back at a later revision than it made: someone wrote in between, and that revision is not this write's.
  assert.equal(await cloudTarget(config).papers.create('field', { title: 'Field notes', blocks: [] }), 'past:1');
  assert.equal(JSON.parse(calls.at(-2).body).dataset, 'production');
});

test('an HTML 200 cannot acknowledge a direct Paper edit', async t => {
  const calls = replay(t, ...readPaper(), [`POST ${papers}/field/ops`, replies.html, 200, 'text/html']);
  const paper = await barkpark.getPaper(config, 'field');
  await assert.rejects(barkpark.applyOps(config, 'field', ops, paper.rev, paper.view),
    { code: 'paper_save_unconfirmed', message: /did not acknowledge a valid Paper revision/ });
  assert.deepEqual(JSON.parse(calls.at(-1).body), { ifRev: 3, bpmlView: digest(replies.paperSource), ops });
});

test('transport probe only: a missing legacy Paperflow alias cannot acknowledge an edit', async t => {
  const path = '/v1/paperflow/papers/field/ops';
  replay(t, [`POST ${path}`, ...response(replies.alias)], [`POST ${path}`, replies.missing, 404]);
  const send = () => barkpark.request(config, 'POST', path, { ifRev: 3, ops });
  assert.equal((await send()).rev, 4);
  await assert.rejects(send(), { status: 404, code: 'not_found' });
});

test('draft writes refuse missing, renamed, stale and non-JSON revisions without retrying', async t => {
  const edit = `POST ${papers}/drafts.field/ops`;
  const invalid = [[edit, { ok: true }], [edit, { revision: 4 }], [edit, { rev: 2 }],
    [edit, { version: 2, result: { rev: 4 } }], [edit, replies.html, 200, 'text/html']];
  const calls = replay(t, ...readDraft(), [edit, ...response(replies.ops)], blocks('drafts.field', replies.draft), source('drafts.field', replies.savedSource), ...invalid);
  const notes = createDraftNotes(library(t));
  const draft = await notes.read('drafts.field');
  const saved = await notes.apply('drafts.field', ops, draft.rev, draft.view);
  assert.equal(saved.rev, 4);
  assert.deepEqual(saved.view, { id: 'drafts.field', rev: 4, bpmlView: digest(replies.savedSource) });
  for (const [, body] of invalid) await assert.rejects(notes.apply('drafts.field', ops, saved.rev, saved.view),
    { code: 'paper_save_unconfirmed', message: /did not acknowledge a valid Paper revision/ }, JSON.stringify(body));
  assert.deepEqual(calls.filter(c => c.route === edit).map(c => JSON.parse(c.body)), [
    { ifRev: 3, bpmlView: digest(replies.draftSource), ops },
    ...invalid.map(() => ({ ifRev: 4, bpmlView: digest(replies.savedSource), ops })),
  ]);
});

test('older catalogs and substitute draft identities are refused before a write', async t => {
  replay(t, ['GET /v1/data/query/production/paper', { documents: [] }],
    ...readDraft(replies.draftSource, replies.paper));
  await assert.rejects(barkpark.listAllPapers(config), { code: 'catalog_incomplete' });
  await assert.rejects(createDraftNotes(library(t)).read('drafts.field'), /exact draft note/);
});

test('an HTML delete receipt keeps the snapshot until matching history proves deletion, without replay', async t => {
  const missing = readDraft({ body: replies.missing, status: 404 }, replies.missing, 404);
  const history = 'GET /v1/data/history/production/paper/drafts.field';
  const calls = replay(t, ...readDraft(), ['POST /v1/data/mutate/production', replies.html, 200, 'text/html'],
    ...missing, [history, { revisions: [] }],
    ...missing, [history, replies.deletions], ['GET /v1/data/revision/production/d3', replies.detail]);
  const options = library(t);
  const deletions = createPaperDeletions(options);
  const receipt = await deletions.remove('drafts.field', 'draft-3');
  assert.equal(receipt.status, 'sent');
  assert.equal(JSON.parse(calls[3].body).mutations[0].deleteExactDraft.ifRevisionID, 'draft-3');
  const snapshot = () => options.store.readJson(`paper-deletions/${receipt.key}.json`).snapshot;
  assert.deepEqual(snapshot(), replies.draft.result);
  assert.equal((await createPaperDeletions(options).reconcile(receipt.key)).status, 'deleted');
  assert.deepEqual(snapshot(), replies.draft.result);
});

test('scoped sync distinguishes the draft-first route from the dated exact-id API', async t => {
  const calls = replay(t,
    [`GET ${scope}/v1/data/changes/production`, replies.changes],
    [`GET ${scope}/v1/data/query/production/paper`, replies.catalog],
    [`GET ${scope}/v1/data/doc/production/paper/field`, replies.paper],
    [`GET ${scope}/v1/data/history/production/paper/field`, replies.history],
    [`POST ${scope}/v1/data/mutate/production`, replies.registered],
    [`POST ${scope}/v2021-06-07/data/mutate/production`, replies.patched]);
  const cloud = cloudTarget(config);
  const page = await cloud.changes('0', 100);
  assert.equal(internals.validatePage(page, '0', null), 'books');
  assert.equal(page.cursor, 'c1.x');
  assert.deepEqual(await cloud.revs('paper'), new Map([['field', 'row-3']]));
  assert.equal((await cloud.getDocument('paper', 'field'))._rev, 'row-3');
  assert.deepEqual((await cloud.history('paper', 'field', 'row-2')).map(r => r.id), ['r3']);
  assert.equal(calls[3].query.get('sinceRev'), 'row-2');
  await cloud.papers.registerTag({ _type: 'tag', _id: 'trees', title: 'Trees' });
  assert.equal(JSON.parse(calls[4].body).mutations[1].publish.id, 'trees');
  const patch = { id: 'field', ifRevisionID: 'row-3', set: { title: 'Trees' } };
  const result = await cloud.mutate([{ patch }], 'one-edit');
  assert.equal(calls[5].query.get('returnDocuments'), 'true');
  assert.deepEqual(JSON.parse(calls[5].body), { mutations: [{ patch }] });
  assert.equal(result.results[0].document._rev, 'row-4');
});

test('an unreadable changes page leaves the previous checkpoint intact and never calls the local writer', async t => {
  const feed = `GET ${scope}/v1/data/changes/production`;
  const calls = replay(t, [feed, { changes: [], cursor: 'c1.previous', has_more: false }],
    [`GET ${scope}/v1/data/query/production/paper`, { result: { documents: [], hasMore: false } }],
    [feed, { ...replies.changes, cursor: 42 }], [feed, replies.html, 200, 'text/html']);
  const store = createStore(folder(t)), cloud = cloudTarget(config);
  const pull = () => pullChanges({ profileId, store, cloud, local: {} });
  assert.equal((await pull()).cursor, 'c1.previous');
  const checkpoint = () => fs.readFileSync(store.filePath(stateName(profileId, cloud.scope)));
  const before = checkpoint();
  for (let i = 0; i < 2; i++) {
    await assert.rejects(pull(), { code: 'sync_invalid_response' });
    assert.equal(calls.at(-1).query.get('since'), 'c1.previous');
    assert.deepEqual(checkpoint(), before);
  }
});

test('ordinary and scoped uploads keep their distinct paths and resolve bytes inside the right library', async t => {
  const upload = `POST ${scope}/v1/media/production/upload`;
  const calls = replay(t, ['POST /media/upload', replies.uploaded, 201], [upload, replies.scopedUpload],
    [`GET ${scope}/media/files/leaf.png`, replies.picture, 200, 'image/png'],
    [upload, { result: { href: '/media/files/leaf.png' } }], [upload, replies.html, 200, 'text/html']);
  const file = path.join(folder(t), 'leaf.png');
  fs.writeFileSync(file, replies.picture);
  const own = await barkpark.uploadMedia(config, { filePath: file, mime: 'image/png' });
  assert.equal(calls[0].body.get('dataset'), 'production');
  assert.deepEqual([own.id, own.src], ['leaf', 'https://fixture.invalid/media/files/leaf.png']);
  const { media } = cloudTarget(config);
  const send = () => media.upload({ file, mime: 'image/png', name: 'leaf.png', sourceId: 'test-leaf' });
  const saved = await send();
  assert.deepEqual(saved, { path: `${scope}/media/files/leaf.png`, existing: true });
  assert.equal(calls[1].body.get('sourceId'), 'test-leaf');
  const image = await media.read(saved.path);
  try { assert.equal(fs.readFileSync(image.file, 'utf8'), 'leaf'); } finally { image.dispose(); }
  await assert.rejects(send(), { code: 'sync_invalid_response' });
  await assert.rejects(send(), { code: 'sync_invalid_response' });
  assert.equal(fs.readFileSync(file, 'utf8'), 'leaf');
});

test('flat sync upload accepts a stored path and refuses an unknown response without losing the file', async t => {
  const upload = 'POST /v1/media/production/upload';
  replay(t, [upload, { result: { path: replies.media.path } }, 201], [upload, { version: 2, files: [] }]);
  const local = mediaClient({ ...config, uploadRoute: localUploadRoute(config) }, fetch);
  const file = path.join(folder(t), 'leaf.png');
  fs.writeFileSync(file, replies.picture);
  const send = () => local.upload({ file, mime: 'image/png', name: 'leaf.png', sourceId: 'test-leaf' });
  assert.deepEqual(await send(), { path: '/media/files/leaf.png', existing: false });
  await assert.rejects(send(), /no file in this library/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'leaf');
});

test('migration confirms a flat upload by metadata and bytes before recording a receipt', async t => {
  const store = createStore(folder(t));
  const asset = { path: 'leaf.png', bytes: 4, sha256: createHash('sha256').update(replies.picture).digest('hex') };
  fs.mkdirSync(store.filePath('source'));
  fs.writeFileSync(store.filePath('source/leaf.png'), replies.picture);
  // The random filename belongs to the client's durable intent. Echo just that
  // value from the multipart request, leaving all other response fields fixed.
  const uploaded = { result: { ...replies.media } };
  const calls = replay(t, ['GET /v1/media/production', replies.emptyMedia],
    ['POST /v1/media/production/upload', uploaded, 201],
    ['GET /v1/media/production/11111111-2222-4333-8444-555555555555', uploaded],
    ['GET /media/files/leaf.png', replies.picture, 200, 'image/png']);
  const captured = { binding: { server: config.server }, fetch(route, init) {
    if (init?.body) uploaded.result.originalName = init.body.get('file').name;
    return fetch(config.server + route, init);
  } };
  const result = await stageMedia({ store, captured, manifest: { sourceHash: 'fixture', documents: [{ images: [asset] }] },
    unchanged() {}, checkpoint() {}, beforeNetwork() {} });
  assert.equal(calls[0].query.get('q') + '.png', uploaded.result.originalName);
  assert.equal(result.urls['leaf.png'], 'https://fixture.invalid/media/files/leaf.png');
  assert.equal(store.readJson('media/complete.json').receipts[0].sha256, asset.sha256);
});

test('write admission needs a known phase and uses the capability returned by the hold', async t => {
  const calls = replay(t, [`GET ${hold}`, replies.instance], [`POST ${hold}/recover`, replies.recovered],
    [`POST ${hold}/hold`, replies.closing, 202], [`GET ${hold}/hold/cap-field`, replies.held],
    [`DELETE ${hold}/hold/cap-field`, replies.open], [`GET ${hold}`, { phase: 'new_phase' }]);
  const admission = createUpstreamAdmission();
  const view = await admission.instance(config);
  assert.equal(view.phase, 'recovery_required');
  assert.equal((await admission.recover(config, view)).phase, 'open');
  assert.deepEqual(JSON.parse(calls[1].body), { generation: 2, pending: 0 });
  const start = await admission.hold(config, 'field');
  assert.equal(start.phase, 'closing');
  assert.equal((await admission.status(config, start.capability)).phase, 'held');
  assert.equal((await admission.reopen(config, start.capability)).generation, 4);
  await assert.rejects(admission.instance(config), { code: 'upstream_response' });
});

test('editor assets retain their bytes and an absent server version stays unknown', async t => {
  const js = ['GET /assets/bp-paper-editor.bundle.js', replies.script, 200, 'text/javascript'];
  const css = ['GET /assets/bp-paper-editor.css', replies.style, 200, 'text/css'];
  replay(t, js, css, ['GET /status.json', replies.status], js, css, ['GET /status.json', { build: 'legacy' }]);
  const cacheDir = folder(t);
  const resolve = () => canvas.resolve({ config, cacheDir, vendorDir: cacheDir });
  const current = await resolve();
  assert.equal(current.source, 'server');
  assert.equal(current.version, 'fixture-1');
  assert.equal(fs.readFileSync(current.js, 'utf8'), '/* fixture editor */');
  assert.equal(fs.readFileSync(current.css, 'utf8'), '/* fixture styles */');
  const legacy = await resolve();
  assert.equal(legacy.source, 'server');
  assert.equal(legacy.version, null);
});

test('runtime health requires all three operational components, even on HTTP 200', async t => {
  const { SourceDriver } = require('../main/local-barkpark-source');
  const dataDir = folder(t);
  fs.writeFileSync(path.join(dataDir, 'boot-ready'), 'fixture');
  const driver = { server: config.server, dataDir, bootId: 'fixture', config: {}, checkFailure() {}, run() {} };
  replay(t, ['GET /status.json', replies.status], ['GET /status.json', { version: 'fixture-2', services: [] }],
    ['GET /status.json', replies.html, 200, 'text/html']);
  const healthy = () => SourceDriver.prototype.healthy.call(driver, new AbortController().signal);
  assert.equal(await healthy(), true);
  assert.equal(await healthy(), false);
  assert.equal(await healthy(), false);
});
