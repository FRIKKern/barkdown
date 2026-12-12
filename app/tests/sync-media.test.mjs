// P4 A4 (#7): pictures travel with cloud sync (main/sync-media.js).
// A cloud and two computers' local runtimes are contract fakes on port 0
// (tests/fixtures/sync-barkpark-fake.mjs), with Barkpark's media routes (the v1 upload
// dedupes by sourceId and bytes within the dataset). The review's findings: sync-media-review.test.mjs.
// No real or production Barkpark is contacted, and no token is real.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startFakeBarkpark } from './fixtures/sync-barkpark-fake.mjs';
const require = createRequire(import.meta.url);
const { localTarget } = require('../main/sync-pull');
const { cloudTarget } = require('../main/sync-push');
const { syncOnce, createSyncRunner } = require('../main/sync-run');
const { mediaName, localPath, cloudRef, sourceIdOf } = require('../main/sync-media');
const { createSyncConflicts } = require('../main/sync-conflicts');
const { createStore } = require('../main/store');

const PROFILE = '55555555-5555-4555-8555-555555555555';
const PICTURE = Buffer.from('\x89PNG\r\n\x1a\nfixture picture one');
const OTHER = Buffer.from('\x89PNG\r\n\x1a\nfixture picture two');
const sha1 = bytes => crypto.createHash('sha1').update(bytes).digest('hex');
const text = (id, words) => ({ id, _type: 'block', style: 'normal', text: words });
const image = (id, src) => ({ id, _type: 'block', type: 'image', src, alt: 'A picture' });
const fields = doc => { const { _id, _type, _rev, _updatedAt, body, preview, ...rest } = doc; return structuredClone(rest); };
const mediaRequests = (server, method) => server.requests.filter(r => r.path.startsWith('/media/') && (!method || r.method === method));
const TICK_MS = 60_001;
// Any media upload route: the plain one or v1, flat or scoped.
const UPLOAD = /\/media\/(?:.*\/)?upload$/;

// One computer: its own profile store and local runtime, syncing with `cloudServer`.
async function computer(t, cloudServer, name) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), `bd-sync-media-${name}-`));
  const localServer = await startFakeBarkpark({ workspace: 'default', project: 'default', token: `local-token-${name}`, projectId: 'local', derive: true });
  t.after(async () => { await localServer.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const store = createStore(path.join(root, 'profile'));
  const cloudOptions = { server: cloudServer.url, token: cloudServer.token, workspace: 'acme', project: 'notes', dataset: 'production' };
  const localOptions = { server: localServer.url, token: localServer.token, workspace: 'default', project: 'default', dataset: 'production', assertOwned: async () => true };
  let clock = 1_000_000;
  return {
    store, localServer, cloudOptions, localOptions,
    now: () => clock, tick() { clock += TICK_MS; },
    sync: () => syncOnce({ store, profileId: PROFILE, cloud: cloudTarget(cloudOptions), local: localTarget(localOptions), now: () => clock }),
    mediaState: () => JSON.parse(fs.readFileSync(store.filePath(mediaName(PROFILE, cloudTarget(cloudOptions).scope)), 'utf8')),
  };
}
async function setup(t) {
  const cloudServer = await startFakeBarkpark({ workspace: 'acme', project: 'notes', token: 'cloud-token', derive: true });
  t.after(() => cloudServer.close());
  return { cloudServer, laptop: await computer(t, cloudServer, 'laptop') };
}
// The bytes behind a cloud or local picture address.
const bytesAt = (server, src) => { const m = new URL(src).pathname.match(/\/media\/files\/(.+)$/); return m ? server.media.get(decodeURIComponent(m[1]))?.bytes ?? null : null; };

test('addresses: only this library’s files and the cloud’s own files are pictures to move', () => {
  assert.equal(localPath('http://127.0.0.1:53123/media/files/a.png'), '/media/files/a.png');
  assert.equal(localPath('http://localhost:9/media/files/x/y.png'), '/media/files/x/y.png');
  assert.equal(localPath('https://example.test/media/files/a.png'), null, 'not loopback');
  assert.equal(localPath('http://127.0.0.1:53123/other/a.png'), null, 'not a media file');
  assert.equal(localPath('data:image/png;base64,AAAA'), null);
  assert.equal(cloudRef('https://cloud.test/media/files/a.png', 'https://cloud.test'), 'https://cloud.test/media/files/a.png');
  assert.equal(cloudRef('https://cdn.test/media/files/a.png', 'https://cloud.test'), null, 'another server’s file is left as it is');
  assert.equal(cloudRef('https://cloud.test/w/acme/p/notes/media/files/a.png', 'https://cloud.test'), 'https://cloud.test/w/acme/p/notes/media/files/a.png', 'a workspace’s own address');
  assert.match(sourceIdOf(sha1(PICTURE)), /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/, 'a valid Barkpark source id');
});

test('push: a picture is uploaded to the cloud before the note that shows it, and the cloud note points at the cloud file', async t => {
  const { cloudServer, laptop } = await setup(t);
  const localSrc = laptop.localServer.putMedia('beach.png', PICTURE);
  laptop.localServer.put('note', 'trip', { title: 'Trip', blocks: [text('b1', 'At the beach'), image('i1', localSrc)] });
  const result = await laptop.sync();
  assert.equal(result.status, 'synced');
  assert.equal(result.push.created, 1);
  assert.deepEqual([result.media.uploaded, result.media.skipped], [1, []]);

  // One upload, through Barkpark's v1 upload in the synced workspace and project, named by a stable source id.
  assert.equal(cloudServer.uploads.length, 1);
  const [upload] = cloudServer.uploads;
  assert.deepEqual([upload.route, Object.keys(upload.fields), upload.sourceId, upload.name], ['/w/acme/p/notes/v1/media/production/upload', ['sourceId'], sourceIdOf(sha1(PICTURE)), 'beach.png']);
  assert.ok(upload.bytes.equals(PICTURE));
  // The upload came before the write that names it.
  const order = cloudServer.requests.map(r => r.path);
  const uploadAt = order.findIndex(p => UPLOAD.test(p)), writeAt = order.findIndex(p => /\/data\/mutate\//.test(p));
  assert.ok(uploadAt >= 0 && writeAt > uploadAt, `upload (${uploadAt}) before the note write (${writeAt})`);

  // The cloud note shows the cloud's own file; the note here keeps its local address.
  const cloudSrc = cloudServer.get('note', 'trip').blocks[1].src;
  assert.ok(cloudSrc.startsWith(cloudServer.url + '/w/acme/p/notes/media/files/'), cloudSrc);
  assert.ok(bytesAt(cloudServer, cloudSrc).equals(PICTURE));
  assert.equal(laptop.localServer.get('note', 'trip').blocks[1].src, localSrc);
  // Neither the cloud nor the local token is written into the media state.
  const saved = JSON.stringify(laptop.mediaState());
  assert.ok(!saved.includes('cloud-token') && !saved.includes('local-token'));

  // A quiet run afterwards writes nothing anywhere: a picture is not an edit by itself.
  laptop.tick();
  const writes = [cloudServer.requests.filter(r => r.method === 'POST').length, laptop.localServer.requests.filter(r => r.method === 'POST').length];
  const quiet = await laptop.sync();
  assert.equal(quiet.status, 'synced');
  assert.deepEqual([cloudServer.requests.filter(r => r.method === 'POST').length, laptop.localServer.requests.filter(r => r.method === 'POST').length], writes);
});

test('dedupe: syncing again uploads nothing, the same picture in another note uploads nothing, and a lost record sends the same source id', async t => {
  const { cloudServer, laptop } = await setup(t);
  const localSrc = laptop.localServer.putMedia('beach.png', PICTURE);
  laptop.localServer.put('note', 'trip', { title: 'Trip', blocks: [text('b1', 'At the beach'), image('i1', localSrc)] });
  assert.equal((await laptop.sync()).status, 'synced');
  assert.equal(cloudServer.uploads.length, 1);
  laptop.tick();

  // An edit to the words of the note re-sends the note, not the picture; the picture here is read once, to check its bytes.
  const localReads = mediaRequests(laptop.localServer, 'GET').length;
  laptop.localServer.put('note', 'trip', { ...fields(laptop.localServer.get('note', 'trip')), blocks: [text('b1', 'At the beach at noon'), image('i1', localSrc)] });
  const again = await laptop.sync();
  assert.equal(again.status, 'synced');
  assert.equal(again.push.pushed, 1);
  assert.equal(cloudServer.uploads.length, 1, 'no new upload');
  assert.equal(mediaRequests(laptop.localServer, 'GET').length, localReads + 1, 'the picture was read once in the run, to check its bytes');
  assert.equal(cloudServer.get('note', 'trip').blocks[0].text, 'At the beach at noon');
  laptop.tick();

  // The same bytes under another name here: the cloud already holds them.
  const copySrc = laptop.localServer.putMedia('beach-copy.png', PICTURE);
  laptop.localServer.put('note', 'album', { title: 'Album', blocks: [image('i2', copySrc)] });
  assert.equal((await laptop.sync()).status, 'synced');
  assert.equal(cloudServer.uploads.length, 1, 'no upload for bytes already sent');
  assert.equal(cloudServer.get('note', 'album').blocks[0].src, cloudServer.get('note', 'trip').blocks[1].src);
  laptop.tick();

  // The record is lost (a new store, say): the upload repeats with the same source id and the cloud keeps one file.
  fs.rmSync(laptop.store.filePath(mediaName(PROFILE, cloudTarget(laptop.cloudOptions).scope)));
  const files = cloudServer.media.size;
  laptop.localServer.put('note', 'trip', { ...fields(laptop.localServer.get('note', 'trip')), blocks: [text('b1', 'At the beach, later'), image('i1', localSrc)] });
  assert.equal((await laptop.sync()).status, 'synced');
  assert.equal(cloudServer.uploads.at(-1).sourceId, cloudServer.uploads[0].sourceId);
  assert.equal(cloudServer.media.size, files, 'the cloud answered with the file it had');
});

test('a picture that can’t be read here is skipped and reported; the note and the other notes still sync', async t => {
  const { cloudServer, laptop } = await setup(t);
  const good = laptop.localServer.putMedia('good.png', PICTURE);
  const missing = `${laptop.localServer.url}/media/files/gone.png`;
  laptop.localServer.put('note', 'trip', { title: 'Trip', blocks: [image('i1', missing), image('i2', good), text('b1', 'Words')] });
  laptop.localServer.put('note', 'plain', { title: 'Plain', blocks: [text('p1', 'No pictures')] });
  const result = await laptop.sync();
  assert.equal(result.status, 'synced', 'one unreadable picture does not stop the sync');
  assert.equal(result.push.created, 2);
  assert.equal(result.media.uploaded, 1);
  assert.deepEqual(result.media.skipped, [{ type: 'note', docId: 'trip', direction: 'up', reason: 'missing', status: 404 }]);
  const cloudNote = cloudServer.get('note', 'trip');
  assert.equal(cloudNote.blocks[0].src, '', 'the unreadable picture goes up without an address, never this computer’s');
  assert.ok(cloudNote.blocks[1].src.startsWith(cloudServer.url + '/w/acme/p/notes/media/files/'));
  assert.equal(cloudNote.blocks[2].text, 'Words');
  assert.ok(cloudServer.get('note', 'plain'));
});

test('a picture the cloud won’t take is skipped and reported; an unreachable cloud ends the run offline and the next run sends it', async t => {
  const { cloudServer, laptop } = await setup(t);
  laptop.localServer.put('note', 'trip', { title: 'Trip', blocks: [image('i1', laptop.localServer.putMedia('huge.png', PICTURE))] });
  cloudServer.refuseNext(413, 'payload_too_large', UPLOAD);
  const refused = await laptop.sync();
  assert.equal(refused.status, 'synced');
  assert.deepEqual(refused.media.skipped, [{ type: 'note', docId: 'trip', direction: 'up', reason: 'refused', status: 413 }]);
  laptop.tick();

  laptop.localServer.put('note', 'later', { title: 'Later', blocks: [image('i2', laptop.localServer.putMedia('later.png', OTHER))] });
  cloudServer.refuseNext(503, 'unavailable', UPLOAD);
  const offline = await laptop.sync();
  assert.equal(offline.status, 'offline');
  assert.equal(cloudServer.get('note', 'later'), null, 'no note lands with a picture that is not there');
  laptop.tick();
  const back = await laptop.sync();
  assert.equal(back.status, 'synced');
  const src = cloudServer.get('note', 'later').blocks[0].src;
  assert.ok(bytesAt(cloudServer, src).equals(OTHER));
});

test('pull: a cloud picture is fetched into this library, the note here points at the local file, and a second pull fetches nothing', async t => {
  const { cloudServer, laptop } = await setup(t);
  const cloudSrc = cloudServer.putMedia('harbour.png', PICTURE);
  cloudServer.put('note', 'harbour', { title: 'Harbour', blocks: [text('b1', 'Boats'), image('i1', cloudSrc)] });
  cloudServer.put('note', 'again', { title: 'Again', blocks: [image('i2', cloudServer.putMedia('harbour-copy.png', PICTURE))] });
  const result = await laptop.sync();
  assert.equal(result.status, 'synced');
  assert.equal(result.pull.written, 2);
  assert.deepEqual([result.media.downloaded, result.media.skipped], [1, []]);

  const localSrc = laptop.localServer.get('note', 'harbour').blocks[1].src;
  assert.ok(localSrc.startsWith(laptop.localServer.url + '/media/files/'), localSrc);
  assert.ok(bytesAt(laptop.localServer, localSrc).equals(PICTURE));
  // The same bytes under a second cloud name: one file here (SHA-1).
  assert.equal(laptop.localServer.get('note', 'again').blocks[0].src, localSrc);
  assert.equal(laptop.localServer.uploads.length, 1);
  assert.deepEqual([laptop.localServer.uploads[0].route, Object.keys(laptop.localServer.uploads[0].fields), laptop.localServer.uploads[0].sourceId], ['/v1/media/production/upload', ['sourceId'], sourceIdOf(sha1(PICTURE))]);
  // The cloud note is untouched, and is not pushed back.
  assert.equal(cloudServer.get('note', 'harbour').blocks[1].src, cloudSrc);
  assert.equal(result.push.pushed + result.push.created, 0);

  laptop.tick();
  const reads = mediaRequests(cloudServer).length;
  cloudServer.put('note', 'harbour', { ...fields(cloudServer.get('note', 'harbour')), blocks: [text('b1', 'Boats at dusk'), image('i1', cloudSrc)] });
  const again = await laptop.sync();
  assert.equal(again.status, 'synced');
  assert.equal(laptop.localServer.get('note', 'harbour').blocks[0].text, 'Boats at dusk');
  assert.equal(laptop.localServer.get('note', 'harbour').blocks[1].src, localSrc);
  assert.equal(mediaRequests(cloudServer).length, reads, 'nothing fetched again');
  assert.equal(laptop.localServer.uploads.length, 1);
});

test('two computers: a picture added on one shows on the other from its own library', async t => {
  const { cloudServer, laptop } = await setup(t);
  const desktop = await computer(t, cloudServer, 'desktop');
  laptop.localServer.put('note', 'trip', { title: 'Trip', blocks: [image('i1', laptop.localServer.putMedia('beach.png', PICTURE))] });
  assert.equal((await laptop.sync()).status, 'synced');
  const pulled = await desktop.sync();
  assert.equal(pulled.status, 'synced');
  const src = desktop.localServer.get('note', 'trip').blocks[0].src;
  assert.ok(src.startsWith(desktop.localServer.url + '/media/files/'), 'the desktop’s own library, not the laptop’s address');
  assert.ok(bytesAt(desktop.localServer, src).equals(PICTURE));

  // An edit on the desktop goes back without a new upload, and the laptop keeps its own address.
  desktop.tick(); laptop.tick();
  desktop.localServer.put('note', 'trip', { ...fields(desktop.localServer.get('note', 'trip')), blocks: [image('i1', src), text('b1', 'Written on the desktop')] });
  assert.equal((await desktop.sync()).status, 'synced');
  assert.equal(cloudServer.uploads.length, 1);
  assert.equal((await laptop.sync()).status, 'synced');
  const laptopNote = laptop.localServer.get('note', 'trip');
  assert.equal(laptopNote.blocks[1].text, 'Written on the desktop');
  assert.ok(laptopNote.blocks[0].src.startsWith(laptop.localServer.url + '/media/files/beach'), laptopNote.blocks[0].src);
  assert.equal(laptop.localServer.uploads.length, 0, 'the laptop already had the picture');
});

test('a cloud picture that is gone is skipped and reported; the note still arrives', async t => {
  const { cloudServer, laptop } = await setup(t);
  const gone = `${cloudServer.url}/media/files/deleted.png`;
  cloudServer.put('note', 'harbour', { title: 'Harbour', blocks: [image('i1', gone), text('b1', 'Boats')] });
  const result = await laptop.sync();
  assert.equal(result.status, 'synced');
  assert.deepEqual(result.media.skipped, [{ type: 'note', docId: 'harbour', direction: 'down', reason: 'missing', status: 404 }]);
  assert.equal(laptop.localServer.get('note', 'harbour').blocks[0].src, gone);
  assert.equal(laptop.localServer.get('note', 'harbour').blocks[1].text, 'Boats');
});

test('not connected: no request reaches the cloud or the library, pictures included', async t => {
  const { cloudServer, laptop } = await setup(t);
  laptop.localServer.put('note', 'trip', { title: 'Trip', blocks: [image('i1', laptop.localServer.putMedia('beach.png', PICTURE))] });
  const before = laptop.localServer.requests.length;
  const runner = createSyncRunner({ store: () => laptop.store, profileId: () => PROFILE, cloud: () => null, local: () => laptop.localOptions, setTimer: () => 0, clearTimer: () => {} });
  assert.deepEqual(await runner.run(), { status: 'off' });
  assert.equal(cloudServer.requests.length, 0);
  assert.equal(laptop.localServer.requests.length, before);
});

test('the runner reports moved and skipped pictures by id, without addresses or tokens', async t => {
  const { cloudServer, laptop } = await setup(t);
  laptop.localServer.put('note', 'trip', { title: 'Trip', blocks: [image('i1', laptop.localServer.putMedia('beach.png', PICTURE)), image('i2', `${laptop.localServer.url}/media/files/gone.png`)] });
  const statuses = [];
  const runner = createSyncRunner({ store: () => laptop.store, profileId: () => PROFILE, cloud: () => laptop.cloudOptions, local: () => laptop.localOptions, now: laptop.now, setTimer: () => 0, clearTimer: () => {}, onStatus: s => statuses.push(s) });
  assert.equal((await runner.run()).status, 'synced');
  const last = runner.status().last;
  const gone = { type: 'note', docId: 'trip', direction: 'up', reason: 'missing', status: 404 };
  assert.deepEqual(last.media, { uploaded: 1, downloaded: 0, skipped: 1, documents: [gone], missing: 1, missingDocuments: [gone] });
  const published = JSON.stringify(statuses);
  for (const secret of ['cloud-token', 'local-token', '/media/files/']) assert.ok(!published.includes(secret), `status carries no ${secret}`);
  assert.ok(cloudServer.uploads.length === 1);
});

test('the conflict card: keeping the cloud version writes its pictures here with local addresses', async t => {
  const { cloudServer, laptop } = await setup(t);
  cloudServer.put('note', 'trip', { title: 'Trip', blocks: [text('b1', 'Pack')] });
  assert.equal((await laptop.sync()).status, 'synced');
  laptop.tick();
  // The same block edited on both sides; the cloud also gains a picture.
  laptop.localServer.put('note', 'trip', { ...fields(laptop.localServer.get('note', 'trip')), blocks: [text('b1', 'Pack light')] });
  cloudServer.put('note', 'trip', { ...fields(cloudServer.get('note', 'trip')), blocks: [text('b1', 'Pack warm'), image('i1', cloudServer.putMedia('coat.png', OTHER))] });
  const run = await laptop.sync();
  assert.deepEqual(run.conflicts.map(c => c.docId), ['trip']);
  const card = createSyncConflicts({ store: () => laptop.store, profileId: () => PROFILE, cloud: () => laptop.cloudOptions, local: () => laptop.localOptions, now: laptop.now });
  const chosen = await card.resolve(JSON.stringify(['note', 'trip']), 'theirs');
  assert.equal(chosen.ok, true, JSON.stringify(chosen));
  const note = laptop.localServer.get('note', 'trip');
  assert.equal(note.blocks[0].text, 'Pack warm');
  assert.ok(note.blocks[1].src.startsWith(laptop.localServer.url + '/media/files/'), note.blocks[1].src);
  assert.ok(bytesAt(laptop.localServer, note.blocks[1].src).equals(OTHER));
  // And the next run sees nothing to send back.
  laptop.tick();
  const uploads = cloudServer.uploads.length;
  const after = await laptop.sync();
  assert.equal(after.status, 'synced');
  assert.equal(after.push.pushed + after.push.created, 0);
  assert.equal(cloudServer.uploads.length, uploads);
});
