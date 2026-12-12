// P4 A4 (#7), the cross-review of #231: one test per finding, and Barkpark's v1 upload.
// A cloud and each computer's local runtime are contract fakes on port 0 on 127.0.0.1
// (tests/fixtures/sync-barkpark-fake.mjs), whose media routes behave as Barkpark's do:
// the v1 upload dedupes by `sourceId` (and bytes) within the dataset; the plain
// `/media/upload` does not. No real Barkpark is contacted, and no token is real.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startFakeBarkpark } from './fixtures/sync-barkpark-fake.mjs';
const require = createRequire(import.meta.url);
const { localTarget } = require('../main/sync-pull');
const { cloudTarget } = require('../main/sync-push');
const { syncOnce, createSyncRunner } = require('../main/sync-run');
const { mediaName, sourceIdOf } = require('../main/sync-media');
const { createSyncConflicts } = require('../main/sync-conflicts');
const { createStore } = require('../main/store');

const PROFILE = '66666666-6666-4666-8666-666666666666';
const PICTURE = Buffer.from('\x89PNG\r\n\x1a\nreview picture one');
const OTHER = Buffer.from('\x89PNG\r\n\x1a\nreview picture two');
const MiB = 1024 * 1024;
const sha1 = bytes => crypto.createHash('sha1').update(bytes).digest('hex');
const text = (id, words) => ({ id, _type: 'block', style: 'normal', text: words });
const image = (id, src) => ({ id, _type: 'block', type: 'image', src, alt: 'A picture' });
const fields = doc => { const { _id, _type, _rev, _updatedAt, body, preview, ...rest } = doc; return structuredClone(rest); };
const TICK_MS = 60_001;
const LOOPBACK = /127\.0\.0\.1|localhost/;
// Any media upload route: the plain one or v1, flat or scoped.
const UPLOAD = /\/media\/(?:.*\/)?upload$/;

// `onDisk`: the local runtime keeps its pictures in a folder sync is told about (BARKPARK_MEDIA_DIR).
async function computer(t, cloudServer, name, extra = {}, { onDisk = false } = {}) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), `bd-sync-review-${name}-`));
  const localServer = await startFakeBarkpark({ workspace: 'default', project: 'default', token: `local-token-${name}`, projectId: 'local', derive: true, ...(onDisk ? { mediaDir: path.join(root, 'media') } : {}) });
  t.after(async () => { await localServer.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const store = createStore(path.join(root, 'profile'));
  const cloudOptions = { server: cloudServer.url, token: cloudServer.token, workspace: 'acme', project: 'notes', dataset: 'production', ...extra };
  const localOptions = { server: localServer.url, token: localServer.token, workspace: 'default', project: 'default', dataset: 'production', assertOwned: async () => true, ...extra, ...(onDisk ? { mediaDir: localServer.mediaDir } : {}) };
  let clock = 1_000_000;
  return {
    store, localServer, cloudOptions, localOptions,
    now: () => clock, tick() { clock += TICK_MS; },
    sync: () => syncOnce({ store, profileId: PROFILE, cloud: cloudTarget(cloudOptions), local: localTarget(localOptions), now: () => clock }),
    runner: () => createSyncRunner({ store: () => store, profileId: () => PROFILE, cloud: () => cloudOptions, local: () => localOptions, now: () => clock, setTimer: () => 0, clearTimer: () => {} }),
    mediaFile: () => store.filePath(mediaName(PROFILE, cloudTarget(cloudOptions).scope)),
  };
}
async function setup(t, extra, fake) {
  const cloudServer = await startFakeBarkpark({ workspace: 'acme', project: 'notes', token: 'cloud-token', derive: true });
  t.after(() => cloudServer.close());
  return { cloudServer, laptop: await computer(t, cloudServer, 'laptop', extra, fake) };
}
// The bytes behind a picture address on a fake (flat or scoped).
const bytesAt = (server, src) => { const m = new URL(src).pathname.match(/\/media\/files\/(.+)$/); return m ? server.media.get(decodeURIComponent(m[1]))?.bytes ?? null : null; };
const pathOf = src => decodeURIComponent(new URL(src).pathname.match(/\/media\/files\/(.+)$/)[1]);

// ---- A: Barkpark's v1 upload ---------------------------------------------------

test('A: the picture goes up through the v1 upload with file and sourceId only, and lands in the chosen workspace and project', async t => {
  const { cloudServer, laptop } = await setup(t);
  laptop.localServer.put('note', 'trip', { title: 'Trip', blocks: [image('i1', laptop.localServer.putMedia('beach.png', PICTURE))] });
  assert.equal((await laptop.sync()).status, 'synced');
  assert.equal(cloudServer.uploads.length, 1);
  const [upload] = cloudServer.uploads;
  assert.equal(upload.route, '/w/acme/p/notes/v1/media/production/upload', 'the v1 route, in the workspace and project sync is set to');
  assert.deepEqual(Object.keys(upload.fields), ['sourceId'], 'no dedupe, source_id or dataset field: v1 always dedupes, and the dataset is in the path');
  assert.equal(upload.sourceId, `barkdown-sha1:${sha1(PICTURE)}`);
  assert.match(upload.sourceId, /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/, 'Barkpark MediaFile.valid_source_id?/1');
  // Finding 2: the file is in acme/notes, not in the Default project, and the note points there.
  const src = cloudServer.get('note', 'trip').blocks[0].src;
  assert.ok(src.startsWith(`${cloudServer.url}/w/acme/p/notes/media/files/`), src);
  assert.deepEqual(cloudServer.mediaScope(pathOf(src)), { workspace: 'acme', project: 'notes', dataset: 'production' });
});

test('A: the fake behaves as Barkpark: v1 dedupes by sourceId within the dataset, the plain route stores duplicates, a malformed sourceId is refused', async t => {
  const server = await startFakeBarkpark({ workspace: 'acme', project: 'notes', token: 'tok' });
  t.after(() => server.close());
  const post = async (route, parts) => {
    const form = new FormData();
    form.append('file', new Blob([parts.bytes], { type: 'image/png' }), 'a.png');
    for (const [k, v] of Object.entries(parts.fields || {})) form.append(k, v);
    const response = await fetch(server.url + route, { method: 'POST', headers: { authorization: 'Bearer tok' }, body: form });
    return { status: response.status, data: await response.json() };
  };
  const v1 = '/w/acme/p/notes/v1/media/production/upload';
  const first = await post(v1, { bytes: PICTURE, fields: { sourceId: 'barkdown-sha1:' + sha1(PICTURE) } });
  assert.equal(first.status, 201);
  const again = await post(v1, { bytes: OTHER, fields: { sourceId: 'barkdown-sha1:' + sha1(PICTURE) } });
  assert.deepEqual([again.status, again.data.existing, again.data.result.path], [200, true, first.data.result.path], 'the same sourceId answers with the file already there');
  assert.equal((await post('/w/acme/p/notes/v1/media/drafts/upload', { bytes: PICTURE, fields: { sourceId: 'barkdown-sha1:' + sha1(PICTURE) } })).status, 201, 'another dataset is another library');
  const plainA = await post('/media/upload', { bytes: PICTURE, fields: { dataset: 'production', dedupe: 'true', source_id: 'barkdown-sha1:' + sha1(PICTURE) } });
  const plainB = await post('/media/upload', { bytes: PICTURE, fields: { dataset: 'production', dedupe: 'true', source_id: 'barkdown-sha1:' + sha1(PICTURE) } });
  assert.deepEqual([plainA.status, plainB.status], [201, 201]);
  assert.notEqual(plainA.data.url, plainB.data.url, 'the plain route ignores dedupe and source_id');
  const bad = await post(v1, { bytes: PICTURE, fields: { sourceId: 'barkdown sha1/not valid' } });
  assert.deepEqual([bad.status, bad.data.error.code], [422, 'validation_failed']);
});

test('finding 2: a lost record re-sends the same sourceId and the cloud keeps one file (the real route’s dedupe, not the fake’s)', async t => {
  const { cloudServer, laptop } = await setup(t);
  const localSrc = laptop.localServer.putMedia('beach.png', PICTURE);
  laptop.localServer.put('note', 'trip', { title: 'Trip', blocks: [text('b1', 'At the beach'), image('i1', localSrc)] });
  assert.equal((await laptop.sync()).status, 'synced');
  const files = cloudServer.media.size;
  laptop.tick();
  // A profile moved by export (#229) carries no sync/media record.
  fs.rmSync(laptop.mediaFile());
  laptop.localServer.put('note', 'trip', { ...fields(laptop.localServer.get('note', 'trip')), blocks: [text('b1', 'At the beach, later'), image('i1', localSrc)] });
  assert.equal((await laptop.sync()).status, 'synced');
  assert.equal(cloudServer.uploads.length, 2);
  assert.equal(cloudServer.uploads[1].sourceId, cloudServer.uploads[0].sourceId);
  assert.equal(cloudServer.media.size, files, 'one file in the cloud');
});

// ---- Finding 1: a local save during a picture download is never overwritten -------

test('finding 1: a note saved here while its new cloud picture downloads keeps the edit; the pull holds it and the push merges', async t => {
  const { cloudServer, laptop } = await setup(t);
  cloudServer.put('note', 'trip', { title: 'Trip', blocks: [text('b1', 'Pack')] });
  assert.equal((await laptop.sync()).status, 'synced');
  laptop.tick();
  cloudServer.put('note', 'trip', { ...fields(cloudServer.get('note', 'trip')), blocks: [text('b1', 'Pack'), image('i1', cloudServer.putMedia('coat.png', OTHER))] });
  // The Paper saves while the picture is on its way.
  cloudServer.onMediaRead = () => {
    cloudServer.onMediaRead = null;
    laptop.localServer.put('note', 'trip', { ...fields(laptop.localServer.get('note', 'trip')), blocks: [text('b1', 'Pack light')] });
  };
  const run = await laptop.sync();
  assert.equal(run.status, 'synced');
  const here = laptop.localServer.get('note', 'trip');
  assert.equal(here.blocks[0].text, 'Pack light', 'the edit saved during the download is still here');
  assert.ok(run.pull.held.some(h => h.docId === 'trip' && h.reason === 'local_changed'), JSON.stringify(run.pull.held));
  // The push then sends the edit on top of the cloud's picture.
  assert.equal(cloudServer.get('note', 'trip').blocks[0].text, 'Pack light');
  assert.ok(cloudServer.get('note', 'trip').blocks.some(b => b.type === 'image'));
});

test('finding 1: the conflict card’s Keep the cloud version does not overwrite a note saved while its picture downloads', async t => {
  const { cloudServer, laptop } = await setup(t);
  cloudServer.put('note', 'trip', { title: 'Trip', blocks: [text('b1', 'Pack')] });
  assert.equal((await laptop.sync()).status, 'synced');
  laptop.tick();
  laptop.localServer.put('note', 'trip', { ...fields(laptop.localServer.get('note', 'trip')), blocks: [text('b1', 'Pack light')] });
  cloudServer.put('note', 'trip', { ...fields(cloudServer.get('note', 'trip')), blocks: [text('b1', 'Pack warm'), image('i1', cloudServer.putMedia('coat.png', OTHER))] });
  assert.deepEqual((await laptop.sync()).conflicts.map(c => c.docId), ['trip']);
  cloudServer.onMediaRead = () => {
    cloudServer.onMediaRead = null;
    laptop.localServer.put('note', 'trip', { ...fields(laptop.localServer.get('note', 'trip')), blocks: [text('b1', 'Pack light, and a hat')] });
  };
  const card = createSyncConflicts({ store: () => laptop.store, profileId: () => PROFILE, cloud: () => laptop.cloudOptions, local: () => laptop.localOptions, now: laptop.now });
  const chosen = await card.resolve(JSON.stringify(['note', 'trip']), 'theirs');
  assert.equal(chosen.ok, false, 'the card shows the newest versions again instead of writing');
  assert.equal(chosen.code, 'moved');
  assert.equal(laptop.localServer.get('note', 'trip').blocks[0].text, 'Pack light, and a hat');
});

// ---- Finding 3: a media answer never fills the main process's memory --------------

test('finding 3: a picture larger than the limit is refused while it streams, not after it is buffered', async t => {
  const { cloudServer, laptop } = await setup(t, { maxMediaBytes: 1 * MiB });
  const big = cloudServer.streamMedia('huge.png', 48 * MiB);
  cloudServer.put('note', 'harbour', { title: 'Harbour', blocks: [image('i1', big), text('b1', 'Boats')] });
  const run = await laptop.sync();
  assert.equal(run.status, 'synced');
  assert.deepEqual(run.media.skipped, [{ type: 'note', docId: 'harbour', direction: 'down', reason: 'too_large' }]);
  assert.ok(cloudServer.mediaSent.get('huge.png') < 24 * MiB, `the reader stopped early (${cloudServer.mediaSent.get('huge.png')} bytes sent)`);
  assert.equal(laptop.localServer.uploads.length, 0);
  assert.equal(laptop.localServer.get('note', 'harbour').blocks[1].text, 'Boats');
});

test('finding 3: an error answer is not read, and an answer that is not a picture is refused', async t => {
  const { cloudServer, laptop } = await setup(t, { maxMediaBytes: 1 * MiB });
  const broken = cloudServer.failMedia('broken.png', 404, 48 * MiB);
  const page = cloudServer.putMedia('page.png', Buffer.from('<html>sign in</html>'), 'text/html');
  cloudServer.put('note', 'harbour', { title: 'Harbour', blocks: [image('i1', broken), image('i2', page)] });
  const run = await laptop.sync();
  assert.equal(run.status, 'synced');
  assert.deepEqual(run.media.skipped.map(s => [s.reason, s.status ?? null]).sort(), [['missing', 404], ['not_image', null]]);
  assert.ok(cloudServer.mediaSent.get('broken.png') < 24 * MiB, `the error body was not read (${cloudServer.mediaSent.get('broken.png')} bytes sent)`);
  assert.equal(laptop.localServer.uploads.length, 0, 'a page is not put in the library as a picture');
});

// ---- Finding 4: a 403 for one picture skips that picture only -------------------

test('finding 4: one picture the cloud forbids (403) is skipped and reported; the run and automatic sync go on', async t => {
  const { cloudServer, laptop } = await setup(t);
  const locked = cloudServer.putMedia('locked.png', PICTURE);
  cloudServer.forbidMedia('locked.png');
  cloudServer.put('note', 'a-locked', { title: 'Locked', blocks: [image('i1', locked)] });
  cloudServer.put('note', 'b-plain', { title: 'Plain', blocks: [text('b1', 'Words')] });
  const runner = laptop.runner();
  const result = await runner.run();
  assert.equal(result.status, 'synced');
  assert.deepEqual(result.media.skipped, [{ type: 'note', docId: 'a-locked', direction: 'down', reason: 'refused', status: 403 }]);
  assert.equal(laptop.localServer.get('note', 'b-plain').blocks[0].text, 'Words', 'the next note arrived');
  assert.equal(runner.status().state, 'synced', 'automatic sync is not stopped');
});

// ---- Finding 5: the record never pins a note to old, missing or another note's bytes ----

test('finding 5: a picture whose bytes changed at the same path here is sent again', async t => {
  const { cloudServer, laptop } = await setup(t);
  const src = laptop.localServer.putMedia('beach.png', PICTURE);
  laptop.localServer.put('note', 'trip', { title: 'Trip', blocks: [text('b1', 'Beach'), image('i1', src)] });
  assert.equal((await laptop.sync()).status, 'synced');
  laptop.tick();
  laptop.localServer.putMedia('beach.png', OTHER);
  laptop.localServer.put('note', 'trip', { ...fields(laptop.localServer.get('note', 'trip')), blocks: [text('b1', 'Beach, retouched'), image('i1', src)] });
  assert.equal((await laptop.sync()).status, 'synced');
  assert.ok(bytesAt(cloudServer, cloudServer.get('note', 'trip').blocks[1].src).equals(OTHER), 'the cloud shows the new bytes');
});

test('finding 5: a picture deleted here is fetched again when the cloud note changes', async t => {
  const { cloudServer, laptop } = await setup(t);
  cloudServer.put('note', 'harbour', { title: 'Harbour', blocks: [text('b1', 'Boats'), image('i1', cloudServer.putMedia('harbour.png', PICTURE))] });
  assert.equal((await laptop.sync()).status, 'synced');
  laptop.localServer.media.delete(pathOf(laptop.localServer.get('note', 'harbour').blocks[1].src));
  laptop.tick();
  cloudServer.put('note', 'harbour', { ...fields(cloudServer.get('note', 'harbour')), blocks: [text('b1', 'Boats at dusk'), cloudServer.get('note', 'harbour').blocks[1]] });
  assert.equal((await laptop.sync()).status, 'synced');
  const here = laptop.localServer.get('note', 'harbour');
  assert.equal(here.blocks[0].text, 'Boats at dusk');
  assert.ok(bytesAt(laptop.localServer, here.blocks[1].src)?.equals(PICTURE), 'the note here shows a picture that exists');
});

test('finding 5: two cloud files with the same bytes stay each note’s own after a text edit here', async t => {
  const { cloudServer, laptop } = await setup(t);
  const first = cloudServer.putMedia('first.png', PICTURE), second = cloudServer.putMedia('second.png', PICTURE);
  cloudServer.put('note', 'a', { title: 'A', blocks: [text('b1', 'One'), image('i1', first)] });
  cloudServer.put('note', 'b', { title: 'B', blocks: [image('i2', second)] });
  assert.equal((await laptop.sync()).status, 'synced');
  laptop.tick();
  laptop.localServer.put('note', 'a', { ...fields(laptop.localServer.get('note', 'a')), blocks: [text('b1', 'One, edited'), laptop.localServer.get('note', 'a').blocks[1]] });
  assert.equal((await laptop.sync()).status, 'synced');
  const cloudA = cloudServer.get('note', 'a');
  assert.equal(cloudA.blocks[0].text, 'One, edited');
  assert.equal(cloudA.blocks[1].src, first, 'note A still shows its own cloud file');
  assert.equal(cloudServer.get('note', 'b').blocks[0].src, second);
});

// ---- Finding 6: a skipped picture never sends a local address to the cloud ---------

test('finding 6: a picture that can’t be read here is left out of the cloud note, and another computer gets no local address', async t => {
  const { cloudServer, laptop } = await setup(t);
  const desktop = await computer(t, cloudServer, 'desktop');
  const missing = `${laptop.localServer.url}/media/files/gone.png`;
  laptop.localServer.put('note', 'trip', { title: 'Trip', blocks: [image('i1', missing), text('b1', 'Words')] });
  const run = await laptop.sync();
  assert.equal(run.status, 'synced');
  assert.deepEqual(run.media.skipped, [{ type: 'note', docId: 'trip', direction: 'up', reason: 'missing', status: 404 }]);
  const cloudNote = cloudServer.get('note', 'trip');
  assert.ok(!LOOPBACK.test(JSON.stringify(cloudNote)), JSON.stringify(cloudNote.blocks));
  assert.equal(cloudNote.blocks[0].type, 'image', 'the block stays, without an address');
  assert.equal(cloudNote.blocks[0].src, '');
  assert.equal(laptop.localServer.get('note', 'trip').blocks[0].src, missing, 'the note here is not touched');
  assert.equal((await desktop.sync()).status, 'synced');
  assert.ok(!LOOPBACK.test(JSON.stringify(desktop.localServer.get('note', 'trip').blocks)));
  assert.equal(desktop.localServer.uploads.length, 0);
});

test('finding 6: a picture the cloud won’t take keeps the cloud picture the note had, or none; never the local address', async t => {
  const { cloudServer, laptop } = await setup(t);
  const src = laptop.localServer.putMedia('beach.png', PICTURE);
  laptop.localServer.put('note', 'trip', { title: 'Trip', blocks: [text('b1', 'Beach'), image('i1', src)] });
  // No cloud picture yet: the block goes up without an address.
  cloudServer.refuseNext(413, 'payload_too_large', UPLOAD);
  const first = await laptop.sync();
  assert.equal(first.status, 'synced');
  assert.deepEqual(first.media.skipped, [{ type: 'note', docId: 'trip', direction: 'up', reason: 'refused', status: 413 }]);
  assert.ok(!LOOPBACK.test(JSON.stringify(cloudServer.get('note', 'trip'))), JSON.stringify(cloudServer.get('note', 'trip').blocks));
  assert.equal(cloudServer.get('note', 'trip').blocks[0].text, 'Beach');
  laptop.tick();
  assert.equal((await laptop.sync()).status, 'synced');
  const had = cloudServer.get('note', 'trip').blocks[1].src;
  assert.ok(bytesAt(cloudServer, had)?.equals(PICTURE), 'sent by the next run: ' + had);
  laptop.tick();
  // New bytes at the same path that the cloud refuses: the cloud keeps the picture the note had.
  laptop.localServer.putMedia('beach.png', OTHER);
  laptop.localServer.put('note', 'trip', { ...fields(laptop.localServer.get('note', 'trip')), blocks: [text('b1', 'Beach, again'), image('i1', src)] });
  cloudServer.refuseNext(413, 'payload_too_large', UPLOAD);
  const third = await laptop.sync();
  assert.equal(third.status, 'synced');
  assert.equal(cloudServer.get('note', 'trip').blocks[0].text, 'Beach, again');
  assert.equal(cloudServer.get('note', 'trip').blocks[1].src, had, 'the cloud picture the note had');
  assert.deepEqual(third.media.skipped, [{ type: 'note', docId: 'trip', direction: 'up', reason: 'refused', status: 413 }]);
});

// ---- Finding 7: the status says pictures are missing until they arrive -------------

test('finding 7: a picture still missing is reported by every run until it arrives, and each run tries it again', async t => {
  const { cloudServer, laptop } = await setup(t);
  const later = `${cloudServer.url}/media/files/later.png`;
  cloudServer.put('note', 'harbour', { title: 'Harbour', blocks: [image('i1', later), text('b1', 'Boats')] });
  const runner = laptop.runner();
  assert.equal((await runner.run()).status, 'synced');
  assert.equal(runner.status().last.media.missing, 1);
  // A run with nothing new: the picture is still missing, and the status still says so.
  laptop.tick();
  assert.equal((await runner.run()).status, 'synced');
  assert.equal(runner.status().last.media.missing, 1, 'not "up to date"');
  // The picture appears in the cloud; the next run fetches it without any note changing.
  cloudServer.putMedia('later.png', PICTURE);
  laptop.tick();
  const back = await runner.run();
  assert.equal(back.status, 'synced');
  const here = laptop.localServer.get('note', 'harbour');
  assert.ok(here.blocks[0].src.startsWith(laptop.localServer.url + '/media/files/'), here.blocks[0].src);
  assert.ok(bytesAt(laptop.localServer, here.blocks[0].src).equals(PICTURE));
  assert.equal(runner.status().last.media.missing, 0);
  // Nothing goes back to the cloud for it.
  assert.equal(cloudServer.get('note', 'harbour').blocks[0].src, later);
});

test('finding 7: a picture here the cloud refused once is sent by the next run, though the note did not change', async t => {
  const { cloudServer, laptop } = await setup(t);
  laptop.localServer.put('note', 'trip', { title: 'Trip', blocks: [image('i1', laptop.localServer.putMedia('beach.png', PICTURE))] });
  cloudServer.refuseNext(429, 'rate_limited', UPLOAD);
  const runner = laptop.runner();
  assert.equal((await runner.run()).status, 'synced');
  assert.equal(runner.status().last.media.missing, 1);
  assert.equal(cloudServer.get('note', 'trip').blocks[0].src, '');
  laptop.tick();
  assert.equal((await runner.run()).status, 'synced');
  const src = cloudServer.get('note', 'trip').blocks[0].src;
  assert.ok(bytesAt(cloudServer, src)?.equals(PICTURE), src);
  assert.equal(runner.status().last.media.missing, 0);
});

// ---- Cross-review 2 of #231 ------------------------------------------------------
// One test per finding. Each fails on deec3b3f and passes with the fix.

const para = (id, value) => ({ id, type: 'paragraph', content: [{ type: 'text', value }] });
const SPINE = { title: 'Road trip', description: 'A plan for the family trip north.', style: 'article', tags: [{ tag: 'planning', strength: 80, rationale: 'the trip is part of household planning' }] };
const paperFields = doc => { const { _id, _type, _rev, _updatedAt, body, body_html, body_html_sv, preview, main_tag, rev, ...rest } = doc; return structuredClone(rest); };
// A local runtime whose reads of one note are watched: `after(response)` runs once a read has
// been answered, before the caller sees it, so a save lands between that check and the write.
const watching = (onRead) => async (url, init) => {
  const response = await fetch(url, init);
  if ((init?.method || 'GET') === 'GET' && /\/v1\/data\/doc\//.test(new URL(url).pathname)) await onRead(new URL(url).pathname);
  return response;
};

for (const kind of ['paper', 'note']) {
  test(`review 2, finding 1: a ${kind} saved here between the check and the write is never overwritten by the pull`, async t => {
    const { cloudServer, laptop } = await setup(t);
    const start = kind === 'paper' ? { ...SPINE, blocks: [para('p1', 'Pack')] } : { title: 'Trip', blocks: [para('p1', 'Pack')] };
    const strip = kind === 'paper' ? paperFields : fields;
    if (kind === 'paper') cloudServer.put('tag', 'planning', { title: 'planning' });
    cloudServer.put(kind, 'trip', start);
    assert.equal((await laptop.sync()).status, 'synced');
    assert.equal(laptop.localServer.get(kind, 'trip').blocks[0].content[0].value, 'Pack');
    laptop.tick();
    cloudServer.put(kind, 'trip', { ...strip(cloudServer.get(kind, 'trip')), blocks: [para('p1', 'Pack'), image('i1', cloudServer.putMedia('coat.png', OTHER))] });
    // The picture arrives; then the first read of the note here is answered, and the Paper saves right after it.
    let downloaded = false, saved = false;
    cloudServer.onMediaRead = () => { cloudServer.onMediaRead = null; downloaded = true; };
    const local = localTarget(laptop.localOptions, watching(async pathname => {
      if (!downloaded || saved || !pathname.endsWith(`/${kind}/trip`)) return;
      saved = true;
      laptop.localServer.put(kind, 'trip', { ...strip(laptop.localServer.get(kind, 'trip')), blocks: [para('p1', 'Pack light')] });
    }));
    const run = await syncOnce({ store: laptop.store, profileId: PROFILE, cloud: cloudTarget(laptop.cloudOptions), local, now: laptop.now });
    assert.equal(run.status, 'synced', JSON.stringify(run.error));
    assert.ok(saved, 'the save landed between the check and the write');
    assert.equal(laptop.localServer.get(kind, 'trip').blocks[0].content[0].value, 'Pack light', 'the edit saved here is still here');
    assert.ok(run.pull.held.some(h => h.docId === 'trip' && h.reason === 'local_changed'), JSON.stringify(run.pull.held));
  });
}

test('review 2, finding 2: a replacement picture the cloud refuses keeps the working picture in the cloud note', async t => {
  const { cloudServer, laptop } = await setup(t);
  laptop.localServer.put('note', 'trip', { title: 'Trip', blocks: [text('b1', 'Beach'), image('i1', laptop.localServer.putMedia('beach.png', PICTURE))] });
  assert.equal((await laptop.sync()).status, 'synced');
  const had = cloudServer.get('note', 'trip').blocks[1].src;
  assert.ok(bytesAt(cloudServer, had)?.equals(PICTURE));
  laptop.tick();
  // The same block now shows another file here; the cloud refuses it.
  const sunset = laptop.localServer.putMedia('sunset.png', OTHER);
  laptop.localServer.put('note', 'trip', { ...fields(laptop.localServer.get('note', 'trip')), blocks: [text('b1', 'Beach, at sunset'), image('i1', sunset)] });
  cloudServer.refuseNext(422, 'validation_failed', UPLOAD);
  const run = await laptop.sync();
  assert.equal(run.status, 'synced');
  assert.deepEqual(run.media.skipped, [{ type: 'note', docId: 'trip', direction: 'up', reason: 'refused', status: 422 }]);
  assert.equal(cloudServer.get('note', 'trip').blocks[0].text, 'Beach, at sunset');
  assert.equal(cloudServer.get('note', 'trip').blocks[1].src, had, 'the cloud note still shows the picture that works');
  assert.equal(laptop.localServer.get('note', 'trip').blocks[1].src, sunset, 'the note here keeps the new file');
  // The next run sends the new file.
  laptop.tick();
  assert.equal((await laptop.sync()).status, 'synced');
  assert.ok(bytesAt(cloudServer, cloudServer.get('note', 'trip').blocks[1].src)?.equals(OTHER));
});

test('review 2, finding 3: a picture waiting to go up keeps its place here through a text edit from another computer', async t => {
  const { cloudServer, laptop } = await setup(t);
  const desktop = await computer(t, cloudServer, 'desktop');
  const src = laptop.localServer.putMedia('beach.png', PICTURE);
  laptop.localServer.put('note', 'trip', { title: 'Trip', blocks: [text('b1', 'Beach'), image('i1', src)] });
  cloudServer.refuseNext(422, 'validation_failed', UPLOAD);
  assert.equal((await laptop.sync()).status, 'synced');
  assert.equal(cloudServer.get('note', 'trip').blocks[1].src, '');
  // The desktop takes the note without its picture and edits the text only.
  assert.equal((await desktop.sync()).status, 'synced');
  desktop.tick();
  desktop.localServer.put('note', 'trip', { ...fields(desktop.localServer.get('note', 'trip')), blocks: [text('b1', 'Beach, from the desk'), desktop.localServer.get('note', 'trip').blocks[1]] });
  assert.equal((await desktop.sync()).status, 'synced');
  // The laptop's next run: the pull brings the text, the picture stays, and the upload goes through.
  laptop.tick();
  const run = await laptop.sync();
  assert.equal(run.status, 'synced');
  const here = laptop.localServer.get('note', 'trip');
  assert.equal(here.blocks[0].text, 'Beach, from the desk');
  assert.equal(here.blocks[1].src, src, 'the picture waiting to go up is still in the note here');
  const cloudNote = cloudServer.get('note', 'trip');
  assert.equal(cloudNote.blocks[0].text, 'Beach, from the desk');
  assert.ok(bytesAt(cloudServer, cloudNote.blocks[1].src)?.equals(PICTURE), 'and it reached the cloud');
  assert.deepEqual(run.media.missing, []);
  desktop.tick();
  assert.equal((await desktop.sync()).status, 'synced');
  assert.ok(bytesAt(desktop.localServer, desktop.localServer.get('note', 'trip').blocks[1].src)?.equals(PICTURE), 'the desktop gets it too');
});

test('review 2, finding 4: a picture Barkpark redirects to object storage (302) is fetched there without the token, within the same limits', async t => {
  const { cloudServer, laptop } = await setup(t, { maxMediaBytes: 1 * MiB });
  // The signed address: another server on 127.0.0.1, as an S3 bucket would be.
  const asked = [];
  const bucket = http.createServer((req, res) => {
    asked.push({ path: req.url, authorization: req.headers.authorization ?? null });
    if (req.url.startsWith('/huge.png')) { res.writeHead(200, { 'content-type': 'image/png', 'content-length': 2 * MiB }); return res.end(Buffer.alloc(2 * MiB, 1)); }
    res.writeHead(200, { 'content-type': 'image/png', 'content-length': PICTURE.length });
    res.end(PICTURE);
  });
  await new Promise(resolve => bucket.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { bucket.closeAllConnections?.(); bucket.close(() => resolve()); }));
  const base = `http://127.0.0.1:${bucket.address().port}`;
  cloudServer.put('note', 'a-photo', { title: 'Photo', blocks: [image('i1', cloudServer.redirectMedia('s3.png', `${base}/s3.png?X-Amz-Signature=abc`)), image('i2', cloudServer.redirectMedia('huge.png', `${base}/huge.png?X-Amz-Signature=def`))] });
  cloudServer.put('note', 'b-plain', { title: 'Plain', blocks: [text('b1', 'Words')] });
  const run = await laptop.sync();
  assert.equal(run.status, 'synced', JSON.stringify(run.error));
  const here = laptop.localServer.get('note', 'a-photo');
  assert.ok(bytesAt(laptop.localServer, here.blocks[0].src)?.equals(PICTURE), here.blocks[0].src);
  assert.deepEqual(run.media.skipped, [{ type: 'note', docId: 'a-photo', direction: 'down', reason: 'too_large' }], 'the size limit holds behind the redirect');
  assert.equal(laptop.localServer.get('note', 'b-plain').blocks[0].text, 'Words', 'the next note arrived');
  assert.ok(asked.length >= 2);
  assert.ok(asked.every(a => a.authorization === null), 'the Barkpark token never goes to the bucket');
});

test('review 2, finding 5: a library file whose bytes are gone here is not reported as fetched while it still answers 404', async t => {
  const { cloudServer, laptop } = await setup(t);
  const cloudSrc = cloudServer.putMedia('harbour.png', PICTURE);
  cloudServer.put('note', 'harbour', { title: 'Harbour', blocks: [text('b1', 'Boats'), image('i1', cloudSrc)] });
  assert.equal((await laptop.sync()).status, 'synced');
  const localSrc = laptop.localServer.get('note', 'harbour').blocks[1].src;
  // The row stays and the bytes are gone: an upload of the same bytes dedupes to the broken file.
  laptop.localServer.loseMediaBlob(pathOf(localSrc));
  laptop.tick();
  cloudServer.put('note', 'harbour', { ...fields(cloudServer.get('note', 'harbour')), blocks: [text('b1', 'Boats at dusk'), cloudServer.get('note', 'harbour').blocks[1]] });
  const run = await laptop.sync();
  assert.equal(run.status, 'synced');
  assert.equal(laptop.localServer.get('note', 'harbour').blocks[0].text, 'Boats at dusk');
  assert.equal(run.media.downloaded, 0, 'nothing is reported as fetched');
  assert.deepEqual(run.media.skipped, [{ type: 'note', docId: 'harbour', direction: 'down', reason: 'missing', status: 404 }]);
  assert.equal(run.media.missing.length, 1, 'the note is still missing its picture');
  assert.notEqual(laptop.localServer.get('note', 'harbour').blocks[1].src, localSrc, 'the note does not point at the file that answers 404');
});

test('review 2, finding 6: two cloud files with the same bytes in one note keep their own address after a text edit here', async t => {
  const { cloudServer, laptop } = await setup(t);
  const first = cloudServer.putMedia('first.png', PICTURE), second = cloudServer.putMedia('second.png', PICTURE);
  cloudServer.put('note', 'a', { title: 'A', blocks: [text('b1', 'One'), image('i1', first), image('i2', second)] });
  assert.equal((await laptop.sync()).status, 'synced');
  laptop.tick();
  const here = laptop.localServer.get('note', 'a');
  laptop.localServer.put('note', 'a', { ...fields(here), blocks: [text('b1', 'One, edited'), here.blocks[1], here.blocks[2]] });
  assert.equal((await laptop.sync()).status, 'synced');
  const cloudA = cloudServer.get('note', 'a');
  assert.equal(cloudA.blocks[0].text, 'One, edited');
  assert.deepEqual(cloudA.blocks.slice(1).map(b => b.src), [first, second], 'each block keeps its own cloud file');
});

test('review 2, finding 7: a save here during a picture retry keeps the picture in the queue until the note is written with it', async t => {
  const { cloudServer, laptop } = await setup(t);
  const later = `${cloudServer.url}/media/files/later.png`;
  cloudServer.put('note', 'harbour', { title: 'Harbour', blocks: [image('i1', later), text('b1', 'Boats')] });
  const runner = laptop.runner();
  assert.equal((await runner.run()).status, 'synced');
  assert.equal(runner.status().last.media.missing, 1);
  // The picture appears; the retry fetches it, and the note is saved here meanwhile.
  cloudServer.putMedia('later.png', PICTURE);
  cloudServer.onMediaRead = () => {
    cloudServer.onMediaRead = null;
    const now = laptop.localServer.get('note', 'harbour');
    laptop.localServer.put('note', 'harbour', { ...fields(now), blocks: [now.blocks[0], text('b1', 'Boats at dawn')] });
  };
  laptop.tick();
  assert.equal((await runner.run()).status, 'synced');
  assert.equal(laptop.localServer.get('note', 'harbour').blocks[1].text, 'Boats at dawn', 'the save is kept');
  assert.equal(runner.status().last.media.missing, 1, 'the picture is still waiting');
  // A quiet run writes the note here with the picture.
  laptop.tick();
  assert.equal((await runner.run()).status, 'synced');
  const here = laptop.localServer.get('note', 'harbour');
  assert.ok(here.blocks[0].src.startsWith(laptop.localServer.url + '/media/files/'), here.blocks[0].src);
  assert.ok(bytesAt(laptop.localServer, here.blocks[0].src)?.equals(PICTURE));
  assert.equal(here.blocks[1].text, 'Boats at dawn');
  assert.equal(runner.status().last.media.missing, 0);
});

test('review 2, finding 8: the fake dedupes within one workspace, project and dataset, as Barkpark does', async t => {
  const server = await startFakeBarkpark({ workspace: 'default', project: 'notes', token: 'tok' });
  t.after(() => server.close());
  const post = async route => {
    const form = new FormData();
    form.append('file', new Blob([PICTURE], { type: 'image/png' }), 'a.png');
    form.append('sourceId', sourceIdOf(sha1(PICTURE)));
    const response = await fetch(server.url + route, { method: 'POST', headers: { authorization: 'Bearer tok' }, body: form });
    return { status: response.status, data: await response.json() };
  };
  const flat = await post('/v1/media/production/upload');
  assert.equal(flat.status, 201);
  assert.deepEqual(server.mediaScope(flat.data.result.path), { workspace: 'default', project: 'default', dataset: 'production' });
  // Same workspace and dataset name, another project: another library.
  const scoped = await post('/w/default/p/notes/v1/media/production/upload');
  assert.equal(scoped.status, 201, JSON.stringify(scoped.data));
  const got = await fetch(server.url + scoped.data.result.url, { headers: { authorization: 'Bearer tok' } });
  assert.equal(got.status, 200);
  assert.ok(Buffer.from(await got.arrayBuffer()).equals(PICTURE));
  assert.equal((await post('/w/default/p/notes/v1/media/production/upload')).status, 200, 'and within that project it dedupes');
});

test('review 2, cost: a text edit in a note with eight 4 MiB pictures reads none of them again; a picture changed on disk is read and sent', async t => {
  const { cloudServer, laptop } = await setup(t, {}, { onDisk: true });
  const pictures = Array.from({ length: 8 }, (_, i) => { const bytes = Buffer.alloc(4 * MiB, i + 1); bytes.write('\x89PNG\r\n\x1a\n'); return bytes; });
  const blocks = [text('b1', 'Album'), ...pictures.map((bytes, i) => image(`i${i}`, laptop.localServer.putMedia(`p${i}.png`, bytes)))];
  laptop.localServer.put('note', 'album', { title: 'Album', blocks });
  assert.equal((await laptop.sync()).status, 'synced');
  assert.equal(cloudServer.uploads.length, 8);
  laptop.tick();
  laptop.localServer.put('note', 'album', { ...fields(laptop.localServer.get('note', 'album')), blocks: [text('b1', 'Album, captioned'), ...laptop.localServer.get('note', 'album').blocks.slice(1)] });
  const before = laptop.localServer.mediaBytesServed;
  assert.equal((await laptop.sync()).status, 'synced');
  const read = laptop.localServer.mediaBytesServed - before;
  t.diagnostic(`bytes read from the local library for a text edit: ${read}`);
  assert.equal(read, 0, `read ${read} bytes`);
  assert.equal(cloudServer.get('note', 'album').blocks[0].text, 'Album, captioned');
  // One picture's bytes change on disk at the same path: its stat changes, so it is read and sent again.
  laptop.tick();
  const changed = Buffer.from(pictures[3]); changed.write('retouched', 100);
  fs.writeFileSync(path.join(laptop.localServer.mediaDir, 'p3.png'), changed);
  laptop.localServer.put('note', 'album', { ...fields(laptop.localServer.get('note', 'album')), blocks: [text('b1', 'Album, retouched'), ...laptop.localServer.get('note', 'album').blocks.slice(1)] });
  const again = laptop.localServer.mediaBytesServed;
  assert.equal((await laptop.sync()).status, 'synced');
  assert.ok(laptop.localServer.mediaBytesServed - again <= 2 * 4 * MiB, 'only the changed picture is read');
  assert.ok(bytesAt(cloudServer, cloudServer.get('note', 'album').blocks[4].src)?.equals(changed), 'and the cloud shows its new bytes');
});
