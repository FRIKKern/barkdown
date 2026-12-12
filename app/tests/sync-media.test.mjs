// P4 A4 (#7): pictures travel with cloud sync, add only (main/sync-media.js).
// A cloud and each computer's local runtime are contract fakes on port 0 on 127.0.0.1
// (tests/fixtures/sync-barkpark-fake.mjs), with Barkpark's media routes: the v1 upload
// dedupes by sourceId and bytes within the workspace, project and dataset.
// No real or production Barkpark is contacted, and no token is real.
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
const { mediaName, localPath, cloudRef, localPictures, pictureName, sourceIdOf } = require('../main/sync-media');
const { createSyncConflicts } = require('../main/sync-conflicts');
const { createStore } = require('../main/store');

const PROFILE = '55555555-5555-4555-8555-555555555555';
const PICTURE = Buffer.from('\x89PNG\r\n\x1a\nfixture picture one');
const OTHER = Buffer.from('\x89PNG\r\n\x1a\nfixture picture two');
const MiB = 1024 * 1024;
const sha1 = bytes => crypto.createHash('sha1').update(bytes).digest('hex');
const text = (id, words) => ({ id, _type: 'block', style: 'normal', text: words });
const image = (id, src) => ({ id, _type: 'block', type: 'image', src, alt: 'A picture' });
const fields = doc => { const { _id, _type, _rev, _updatedAt, body, preview, ...rest } = doc; return structuredClone(rest); };
const mediaRequests = (server, method) => server.requests.filter(r => /\/media\//.test(r.path) && (!method || r.method === method));
const TICK_MS = 60_001;
// Any media upload route: the plain one or v1, flat or scoped.
const UPLOAD = /\/media\/(?:.*\/)?upload$/;

// One computer: its own profile store and local runtime, syncing with `cloudServer`.
async function computer(t, cloudServer, name, extra = {}) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), `bd-sync-media-${name}-`));
  const localServer = await startFakeBarkpark({ workspace: 'default', project: 'default', token: `local-token-${name}`, projectId: 'local', derive: true });
  t.after(async () => { await localServer.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const store = createStore(path.join(root, 'profile'));
  const cloudOptions = { server: cloudServer.url, token: cloudServer.token, workspace: 'acme', project: 'notes', dataset: 'production', ...extra };
  const localOptions = { server: localServer.url, token: localServer.token, workspace: 'default', project: 'default', dataset: 'production', assertOwned: async () => true, ...extra };
  let clock = 1_000_000;
  return {
    store, localServer, cloudOptions, localOptions,
    now: () => clock, tick() { clock += TICK_MS; },
    sync: () => syncOnce({ store, profileId: PROFILE, cloud: cloudTarget(cloudOptions), local: localTarget(localOptions), now: () => clock }),
    runner: (more = {}) => createSyncRunner({ store: () => store, profileId: () => PROFILE, cloud: () => cloudOptions, local: () => localOptions, now: () => clock, setTimer: () => 0, clearTimer: () => {}, ...more }),
    mediaFile: () => store.filePath(mediaName(PROFILE, cloudTarget(cloudOptions).scope)),
  };
}
async function setup(t, extra) {
  const cloudServer = await startFakeBarkpark({ workspace: 'acme', project: 'notes', token: 'cloud-token', derive: true });
  t.after(() => cloudServer.close());
  return { cloudServer, laptop: await computer(t, cloudServer, 'laptop', extra) };
}
// The bytes behind a cloud or local picture address.
const pathOf = src => decodeURIComponent(new URL(src).pathname.match(/\/media\/files\/(.+)$/)[1]);
const bytesAt = (server, src) => server.media.get(pathOf(src))?.bytes ?? null;
// No request to the cloud ever carries an address in this computer's library.
const noLocalAddress = (cloudServer, ...locals) => {
  const sent = JSON.stringify(cloudServer.requests.map(r => r.body));
  for (const local of locals) assert.ok(!sent.includes(new URL(local.localServer.url).host), 'no local address reached the cloud');
  assert.ok(!/"src":"http:\/\/(127\.0\.0\.1|localhost):\d+\/media\/files\//.test(sent), 'no loopback picture address reached the cloud');
  assert.ok(!/"src":""/.test(sent), 'no empty picture address reached the cloud');
};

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
  assert.equal(pictureName('http://127.0.0.1:9/media/files/7-beach%20day.png'), '7-beach day.png');
  const doc = { _id: 'x', blocks: [image('i1', 'http://127.0.0.1:9/media/files/a.png'), image('i2', 'https://cloud.test/media/files/b.png'), { type: 'callout', media: { type: 'image', src: 'http://localhost:9/media/files/c.png' } }, image('i4', 'http://127.0.0.1:4000/media/files/d.png')] };
  assert.deepEqual(localPictures(doc, 'http://127.0.0.1:4000'), ['http://127.0.0.1:9/media/files/a.png', 'http://localhost:9/media/files/c.png'], 'a cloud on this machine keeps its own files');
});

test('push: a new picture is uploaded before the note that shows it, and the cloud note points at the cloud file', async t => {
  const { cloudServer, laptop } = await setup(t);
  const localSrc = laptop.localServer.putMedia('beach.png', PICTURE);
  laptop.localServer.put('note', 'trip', { title: 'Trip', blocks: [text('b1', 'At the beach'), image('i1', localSrc)] });
  const result = await laptop.sync();
  assert.equal(result.status, 'synced');
  assert.equal(result.push.created, 1);
  assert.deepEqual([result.media.uploaded, result.media.skipped], [1, []]);

  // One upload, through Barkpark's v1 upload in the synced workspace and project, named by the SHA-1 of the bytes it read.
  assert.equal(cloudServer.uploads.length, 1);
  const [upload] = cloudServer.uploads;
  assert.deepEqual([upload.route, upload.workspace, upload.project, Object.keys(upload.fields), upload.sourceId, upload.name], ['/w/acme/p/notes/v1/media/production/upload', 'acme', 'notes', ['sourceId'], sourceIdOf(sha1(PICTURE)), 'beach.png']);
  assert.ok(upload.bytes.equals(PICTURE));
  const order = cloudServer.requests.map(r => r.path);
  const uploadAt = order.findIndex(p => UPLOAD.test(p)), writeAt = order.findIndex(p => /\/data\/mutate\//.test(p));
  assert.ok(uploadAt >= 0 && writeAt > uploadAt, `upload (${uploadAt}) before the note write (${writeAt})`);

  // The cloud note shows the cloud's own file; the note here keeps its local address.
  const cloudSrc = cloudServer.get('note', 'trip').blocks[1].src;
  assert.ok(cloudSrc.startsWith(cloudServer.url + '/w/acme/p/notes/media/files/'), cloudSrc);
  assert.ok(bytesAt(cloudServer, cloudSrc).equals(PICTURE));
  assert.equal(laptop.localServer.get('note', 'trip').blocks[1].src, localSrc);
  const saved = fs.readFileSync(laptop.mediaFile(), 'utf8');
  assert.ok(!saved.includes('cloud-token') && !saved.includes('local-token'), 'no token in the media state');
  noLocalAddress(cloudServer, laptop);

  // A quiet run afterwards writes nothing anywhere and reads no picture.
  laptop.tick();
  const writes = [cloudServer.requests.filter(r => r.method === 'POST').length, laptop.localServer.requests.filter(r => r.method === 'POST').length];
  const reads = mediaRequests(laptop.localServer, 'GET').length;
  assert.equal((await laptop.sync()).status, 'synced');
  assert.deepEqual([cloudServer.requests.filter(r => r.method === 'POST').length, laptop.localServer.requests.filter(r => r.method === 'POST').length], writes);
  assert.equal(mediaRequests(laptop.localServer, 'GET').length, reads);
});

test('a picture that already has a cloud address is never changed by sync: not when its file here changes, is deleted, or a text edit goes up', async t => {
  const { cloudServer, laptop } = await setup(t);
  const localSrc = laptop.localServer.putMedia('beach.png', PICTURE);
  laptop.localServer.put('note', 'trip', { title: 'Trip', blocks: [text('b1', 'At the beach'), image('i1', localSrc)] });
  assert.equal((await laptop.sync()).status, 'synced');
  const cloudSrc = cloudServer.get('note', 'trip').blocks[1].src;
  const edit = async words => {
    laptop.tick();
    laptop.localServer.put('note', 'trip', { ...fields(laptop.localServer.get('note', 'trip')), blocks: [text('b1', words), image('i1', localSrc)] });
    const run = await laptop.sync();
    assert.equal(run.status, 'synced');
    assert.equal(run.push.pushed, 1);
    return run;
  };

  // A text edit: the note goes up, the picture is neither read here nor sent.
  const reads = mediaRequests(laptop.localServer, 'GET').length;
  await edit('At the beach at noon');
  assert.equal(mediaRequests(laptop.localServer, 'GET').length, reads, 'no picture read here');
  assert.equal(cloudServer.uploads.length, 1, 'no upload');
  assert.deepEqual([cloudServer.get('note', 'trip').blocks[0].text, cloudServer.get('note', 'trip').blocks[1].src], ['At the beach at noon', cloudSrc]);

  // The file here gets other bytes at the same path: still the same cloud picture (a new picture is the editor’s job).
  laptop.localServer.media.get(pathOf(localSrc)).bytes = OTHER;
  await edit('Later');
  assert.equal(cloudServer.uploads.length, 1);
  assert.equal(cloudServer.get('note', 'trip').blocks[1].src, cloudSrc);
  assert.ok(bytesAt(cloudServer, cloudSrc).equals(PICTURE), 'the cloud file is untouched');

  // The file here is deleted: the cloud note keeps its picture, never an empty or local address.
  laptop.localServer.media.delete(pathOf(localSrc));
  await edit('Even later');
  assert.equal(cloudServer.uploads.length, 1);
  assert.equal(cloudServer.get('note', 'trip').blocks[1].src, cloudSrc);
  noLocalAddress(cloudServer, laptop);
});

test('dedupe: the same bytes in another note, and a lost record, send the same source id and the cloud keeps one file', async t => {
  const { cloudServer, laptop } = await setup(t);
  const localSrc = laptop.localServer.putMedia('beach.png', PICTURE);
  laptop.localServer.put('note', 'trip', { title: 'Trip', blocks: [image('i1', localSrc)] });
  assert.equal((await laptop.sync()).status, 'synced');
  laptop.tick();
  laptop.localServer.put('note', 'album', { title: 'Album', blocks: [image('i2', laptop.localServer.putMedia('beach-copy.png', PICTURE))] });
  assert.equal((await laptop.sync()).status, 'synced');
  assert.equal(cloudServer.uploads.at(-1).sourceId, cloudServer.uploads[0].sourceId);
  assert.equal(cloudServer.get('note', 'album').blocks[0].src, cloudServer.get('note', 'trip').blocks[0].src, 'the cloud answered with the file it had');
  laptop.tick();
  fs.rmSync(laptop.mediaFile());
  const files = cloudServer.media.size;
  laptop.localServer.put('note', 'trip', { ...fields(laptop.localServer.get('note', 'trip')), blocks: [text('b1', 'Words'), image('i1', localSrc)] });
  assert.equal((await laptop.sync()).status, 'synced');
  assert.equal(cloudServer.uploads.at(-1).sourceId, sourceIdOf(sha1(PICTURE)));
  assert.equal(cloudServer.media.size, files);
  assert.equal(cloudServer.get('note', 'trip').blocks[1].src, cloudServer.get('note', 'album').blocks[0].src);
});

test('a picture that can’t be uploaded holds its note back: nothing goes up with a local or empty address, the status names the picture, the next run sends it', async t => {
  const { cloudServer, laptop } = await setup(t);
  const gone = `${laptop.localServer.url}/media/files/gone.png`;
  laptop.localServer.put('note', 'trip', { title: 'Trip', blocks: [text('b1', 'Words'), image('i1', laptop.localServer.putMedia('good.png', PICTURE)), image('i2', gone)] });
  laptop.localServer.put('note', 'plain', { title: 'Plain', blocks: [text('p1', 'No pictures')] });
  const statuses = [];
  const runner = laptop.runner({ onStatus: s => statuses.push(s) });
  const first = await runner.run();
  assert.equal(first.status, 'synced', 'one unreadable picture does not stop the sync');
  assert.equal(cloudServer.get('note', 'trip'), null, 'the note is not sent this run');
  assert.ok(cloudServer.get('note', 'plain'), 'the other notes sync');
  assert.deepEqual(first.push.unsent, [{ type: 'note', docId: 'trip', pictures: ['gone.png'] }]);
  const last = runner.status().last;
  // Named by the note's title and the reason; a file that isn't here is lasting: the person removes the picture or adds it again.
  assert.deepEqual(last.media.held, [{ type: 'note', docId: 'trip', title: 'Trip', pictures: ['gone.png'], picture: 'gone.png', reason: 'missing', status: 404, lasting: true }]);
  assert.deepEqual(last.media.documents, [{ type: 'note', docId: 'trip', title: 'Trip', direction: 'up', picture: 'gone.png', reason: 'missing', status: 404, lasting: true }]);
  const published = JSON.stringify(statuses);
  for (const secret of ['cloud-token', 'local-token', '/media/files/', '127.0.0.1']) assert.ok(!published.includes(secret), `status carries no ${secret}`);

  // Still missing: held again and named again, though the note did not change.
  laptop.tick();
  const second = await runner.run();
  assert.deepEqual(second.push.unsent, [{ type: 'note', docId: 'trip', pictures: ['gone.png'] }]);
  assert.equal(cloudServer.get('note', 'trip'), null);

  // The file is there now: the note goes up with both pictures in cloud addresses.
  laptop.tick();
  laptop.localServer.putMedia('gone.png', OTHER);
  const third = await runner.run();
  assert.deepEqual(third.push.unsent, []);
  assert.deepEqual(runner.status().last.media.held, []);
  const blocks = cloudServer.get('note', 'trip').blocks;
  assert.ok(bytesAt(cloudServer, blocks[1].src).equals(PICTURE));
  assert.ok(bytesAt(cloudServer, blocks[2].src).equals(OTHER));
  noLocalAddress(cloudServer, laptop);
});

test('a synced note that gains a picture the cloud refuses keeps its cloud version until the picture goes up; an unreachable cloud ends the run offline', async t => {
  const { cloudServer, laptop } = await setup(t);
  laptop.localServer.put('note', 'trip', { title: 'Trip', blocks: [text('b1', 'Pack')] });
  assert.equal((await laptop.sync()).status, 'synced');
  laptop.tick();
  laptop.localServer.put('note', 'trip', { ...fields(laptop.localServer.get('note', 'trip')), blocks: [text('b1', 'Pack light'), image('i1', laptop.localServer.putMedia('huge.png', PICTURE))] });
  cloudServer.refuseNext(413, 'payload_too_large', UPLOAD);
  const refused = await laptop.sync();
  assert.equal(refused.status, 'synced');
  // A 413 is a picture too large for the cloud: lasting, not a refusal the next run may pass.
  assert.deepEqual(refused.media.skipped, [{ type: 'note', docId: 'trip', title: 'Trip', direction: 'up', picture: 'huge.png', reason: 'too_large', status: 413 }]);
  assert.deepEqual(refused.push.unsent, [{ type: 'note', docId: 'trip', pictures: ['huge.png'] }]);
  assert.deepEqual(cloudServer.get('note', 'trip').blocks.map(b => b.text), ['Pack'], 'the words wait with their picture');
  assert.equal(laptop.localServer.get('note', 'trip').blocks[0].text, 'Pack light', 'nothing here is touched');
  laptop.tick();

  cloudServer.refuseNext(503, 'unavailable', UPLOAD);
  const offline = await laptop.sync();
  assert.equal(offline.status, 'offline');
  assert.deepEqual(cloudServer.get('note', 'trip').blocks.map(b => b.text), ['Pack']);
  laptop.tick();
  const back = await laptop.sync();
  assert.equal(back.status, 'synced');
  const note = cloudServer.get('note', 'trip');
  assert.equal(note.blocks[0].text, 'Pack light');
  assert.ok(bytesAt(cloudServer, note.blocks[1].src).equals(PICTURE));
  noLocalAddress(cloudServer, laptop);
});

test('pull: a cloud picture this library lacks is fetched in, the note here points at the local file, and a second pull fetches nothing', async t => {
  const { cloudServer, laptop } = await setup(t);
  const cloudSrc = cloudServer.putMedia('harbour.png', PICTURE);
  const twinSrc = cloudServer.putMedia('harbour-copy.png', PICTURE);
  cloudServer.put('note', 'harbour', { title: 'Harbour', blocks: [text('b1', 'Boats'), image('i1', cloudSrc), image('i2', twinSrc)] });
  const result = await laptop.sync();
  assert.equal(result.status, 'synced');
  assert.equal(result.pull.written, 1);
  assert.deepEqual([result.media.downloaded, result.media.skipped], [1, []], 'the twin was one file here, not a second download');

  const here = laptop.localServer.get('note', 'harbour');
  assert.ok(here.blocks[1].src.startsWith(laptop.localServer.url + '/media/files/'), here.blocks[1].src);
  assert.ok(bytesAt(laptop.localServer, here.blocks[1].src).equals(PICTURE));
  assert.equal(here.blocks[2].src, here.blocks[1].src, 'the same bytes under a second cloud name are one file here');
  assert.deepEqual(laptop.localServer.uploads.map(u => [u.route, Object.keys(u.fields), u.sourceId]), [['/v1/media/production/upload', ['sourceId'], sourceIdOf(sha1(PICTURE))], ['/v1/media/production/upload', ['sourceId'], sourceIdOf(sha1(PICTURE))]]);
  assert.equal(result.push.pushed + result.push.created, 0, 'the cloud note is not pushed back');

  // A text edit here goes up with each block keeping its own cloud file.
  laptop.tick();
  laptop.localServer.put('note', 'harbour', { ...fields(laptop.localServer.get('note', 'harbour')), blocks: [text('b1', 'Boats at dusk'), ...laptop.localServer.get('note', 'harbour').blocks.slice(1)] });
  const reads = mediaRequests(cloudServer, 'GET').length;
  const edit = await laptop.sync();
  assert.equal(edit.push.pushed, 1);
  assert.deepEqual(cloudServer.get('note', 'harbour').blocks.map(b => b.src ?? b.text), ['Boats at dusk', cloudSrc, twinSrc]);
  assert.equal(cloudServer.uploads.length, 0);

  // A later cloud edit fetches nothing again.
  laptop.tick();
  cloudServer.put('note', 'harbour', { ...fields(cloudServer.get('note', 'harbour')), blocks: [text('b1', 'Boats at night'), image('i1', cloudSrc), image('i2', twinSrc)] });
  assert.equal((await laptop.sync()).status, 'synced');
  assert.equal(laptop.localServer.get('note', 'harbour').blocks[0].text, 'Boats at night');
  assert.equal(mediaRequests(cloudServer, 'GET').length, reads, 'nothing fetched again');
  assert.equal(laptop.localServer.uploads.length, 2);
});

test('pull never deletes or overwrites a picture here, and fetches before the text sync’s check: a note saved during the download keeps its edit', async t => {
  const { cloudServer, laptop } = await setup(t);
  const desktop = await computer(t, cloudServer, 'desktop');
  desktop.localServer.put('note', 'trip', { title: 'Trip', blocks: [text('b1', 'Pack'), image('i1', desktop.localServer.putMedia('coat.png', PICTURE))] });
  assert.equal((await desktop.sync()).status, 'synced');
  assert.equal((await laptop.sync()).status, 'synced');
  const first = laptop.localServer.get('note', 'trip').blocks[1].src;
  const library = () => new Map([...laptop.localServer.media].map(([p, f]) => [p, Buffer.from(f.bytes)]));
  const before = library();

  // On the desktop the picture block is replaced by a new picture (the editor's own upload), and the laptop saves while it downloads.
  desktop.tick(); laptop.tick();
  desktop.localServer.put('note', 'trip', { ...fields(desktop.localServer.get('note', 'trip')), blocks: [text('b1', 'Pack'), image('i2', desktop.localServer.putMedia('hat.png', OTHER))] });
  assert.equal((await desktop.sync()).status, 'synced');
  let saved = false;
  cloudServer.onMediaRead = () => {
    cloudServer.onMediaRead = null; saved = true;
    laptop.localServer.put('note', 'trip', { ...fields(laptop.localServer.get('note', 'trip')), blocks: [text('b1', 'Pack light'), image('i1', first)] });
  };
  const run = await laptop.sync();
  assert.equal(run.status, 'synced');
  assert.ok(saved, 'the note was saved here while the picture downloaded');
  assert.ok(run.pull.held.some(h => h.docId === 'trip' && h.reason === 'local_changed'), 'the text sync’s check saw the save and held the note');
  // The text sync's push then merges by block: the edit here and the new picture from the desktop.
  assert.deepEqual(cloudServer.get('note', 'trip').blocks.map(b => b.text ?? pathOf(b.src).replace(/^\d+-/, '')), ['Pack light', 'hat.png']);
  const note = laptop.localServer.get('note', 'trip');
  assert.equal(note.blocks[0].text, 'Pack light', 'the edit is still here');
  assert.ok(note.blocks[1].src.startsWith(laptop.localServer.url + '/media/files/'), note.blocks[1].src);
  assert.ok(bytesAt(laptop.localServer, note.blocks[1].src).equals(OTHER));
  // Every file the library had is still there with its bytes; the new picture was added beside them.
  for (const [p, bytes] of before) assert.ok(laptop.localServer.media.get(p)?.bytes.equals(bytes), `${p} untouched`);
  assert.equal(laptop.localServer.media.size, before.size + 1);
  noLocalAddress(cloudServer, laptop, desktop);
});

test('the conflict card: Keep the cloud version writes its pictures here with local addresses, and nothing is sent back', async t => {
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
  laptop.tick();
  const uploads = cloudServer.uploads.length;
  const after = await laptop.sync();
  assert.equal(after.status, 'synced');
  assert.equal(after.push.pushed + after.push.created, 0);
  assert.equal(cloudServer.uploads.length, uploads);
});

test('the conflict card: Keep the cloud version fetches a cloud picture this library doesn’t have yet, added after the card was shown', async t => {
  const { cloudServer, laptop } = await setup(t);
  cloudServer.put('note', 'trip', { title: 'Trip', blocks: [text('b1', 'Pack')] });
  assert.equal((await laptop.sync()).status, 'synced');
  laptop.tick();
  laptop.localServer.put('note', 'trip', { ...fields(laptop.localServer.get('note', 'trip')), blocks: [text('b1', 'Pack light')] });
  cloudServer.put('note', 'trip', { ...fields(cloudServer.get('note', 'trip')), blocks: [text('b1', 'Pack warm')] });
  assert.deepEqual((await laptop.sync()).conflicts.map(c => c.docId), ['trip']);
  // The cloud note gains a picture after the run: no pull has fetched it. The card shows the newest version first.
  cloudServer.put('note', 'trip', { ...fields(cloudServer.get('note', 'trip')), blocks: [text('b1', 'Pack warm'), image('i1', cloudServer.putMedia('coat.png', OTHER))] });
  const card = createSyncConflicts({ store: () => laptop.store, profileId: () => PROFILE, cloud: () => laptop.cloudOptions, local: () => laptop.localOptions, now: laptop.now });
  const key = JSON.stringify(['note', 'trip']);
  assert.equal((await card.resolve(key, 'theirs')).code, 'moved');
  assert.equal(laptop.localServer.uploads.length, 0, 'a card that only refreshes fetches nothing');
  const chosen = await card.resolve(key, 'theirs');
  assert.equal(chosen.ok, true, JSON.stringify(chosen));
  const note = laptop.localServer.get('note', 'trip');
  assert.equal(note.blocks[0].text, 'Pack warm');
  assert.ok(note.blocks[1].src.startsWith(laptop.localServer.url + '/media/files/'), `the picture is this library’s own copy: ${note.blocks[1].src}`);
  assert.ok(bytesAt(laptop.localServer, note.blocks[1].src).equals(OTHER));
  laptop.tick();
  const after = await laptop.sync();
  assert.equal(after.status, 'synced');
  assert.equal(after.push.pushed + after.push.created, 0, 'nothing goes back up');
  noLocalAddress(cloudServer, laptop);
});

test('the conflict card never sends a local address: Keep my version with a picture that could not go up is refused, and nothing changes', async t => {
  const { cloudServer, laptop } = await setup(t);
  cloudServer.put('note', 'trip', { title: 'Trip', blocks: [text('b1', 'Pack')] });
  assert.equal((await laptop.sync()).status, 'synced');
  laptop.tick();
  laptop.localServer.put('note', 'trip', { ...fields(laptop.localServer.get('note', 'trip')), blocks: [text('b1', 'Pack light')] });
  cloudServer.put('note', 'trip', { ...fields(cloudServer.get('note', 'trip')), blocks: [text('b1', 'Pack warm')] });
  assert.deepEqual((await laptop.sync()).conflicts.map(c => c.docId), ['trip']);
  // A picture whose file is gone is added here; the card is shown the newest version, then Keep my version.
  laptop.localServer.put('note', 'trip', { ...fields(laptop.localServer.get('note', 'trip')), blocks: [text('b1', 'Pack light'), image('i1', `${laptop.localServer.url}/media/files/gone.png`)] });
  const card = createSyncConflicts({ store: () => laptop.store, profileId: () => PROFILE, cloud: () => laptop.cloudOptions, local: () => laptop.localOptions, now: laptop.now });
  const key = JSON.stringify(['note', 'trip']);
  assert.equal((await card.resolve(key, 'mine')).code, 'moved');
  const writes = cloudServer.requests.filter(r => r.method === 'POST').length;
  const mine = await card.resolve(key, 'mine');
  assert.equal(mine.ok, false);
  assert.equal(mine.code, 'failed');
  assert.equal(cloudServer.requests.filter(r => r.method === 'POST' && !UPLOAD.test(r.path)).length, writes, 'nothing written to the cloud');
  assert.equal(cloudServer.get('note', 'trip').blocks[0].text, 'Pack warm');
  noLocalAddress(cloudServer, laptop);
});

test('a cloud picture that can’t be fetched (gone, forbidden) keeps its cloud address here and is named; the note’s words and the next notes arrive', async t => {
  const { cloudServer, laptop } = await setup(t);
  const gone = `${cloudServer.url}/media/files/deleted.png`;
  const locked = cloudServer.putMedia('locked.png', PICTURE);
  cloudServer.forbidMedia('locked.png');
  cloudServer.put('note', 'a-harbour', { title: 'Harbour', blocks: [image('i1', gone), image('i2', locked), text('b1', 'Boats')] });
  cloudServer.put('note', 'b-plain', { title: 'Plain', blocks: [text('b1', 'Words')] });
  // Automatic sync: the runner's own timer fires each run.
  const timers = [];
  const runner = laptop.runner({ setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; } });
  const fire = async () => { const n = timers.length; timers[n - 1].fn(); while (timers.length === n) await new Promise(resolve => setTimeout(resolve, 5)); };
  runner.start();
  await fire();
  assert.equal(runner.status().state, 'synced');
  assert.equal(timers.at(-1).ms, 60_000, 'the next automatic run is scheduled');
  const result = { media: { skipped: runner.status().last.media.documents }, push: runner.status().last.pushed };
  assert.deepEqual(result.media.skipped, [
    { type: 'note', docId: 'a-harbour', title: 'Harbour', direction: 'down', picture: 'deleted.png', reason: 'missing', status: 404, lasting: true },
    { type: 'note', docId: 'a-harbour', title: 'Harbour', direction: 'down', picture: 'locked.png', reason: 'refused', status: 403, lasting: false },
  ]);
  const here = laptop.localServer.get('note', 'a-harbour');
  assert.deepEqual(here.blocks.map(b => b.src ?? b.text), [gone, locked, 'Boats']);
  assert.equal(laptop.localServer.get('note', 'b-plain').blocks[0].text, 'Words');
  assert.equal(laptop.localServer.uploads.length, 0);
  // Nothing is pushed back: a cloud address stays as it is.
  assert.equal(result.push.pushed + result.push.created, 0);
  // And the next automatic run brings a new note.
  laptop.tick();
  cloudServer.put('note', 'c-later', { title: 'Later', blocks: [text('b1', 'Next')] });
  await fire();
  assert.equal(runner.status().state, 'synced');
  assert.equal(laptop.localServer.get('note', 'c-later')?.blocks[0].text, 'Next');
  runner.stop();
});

test('media answers are limited: too large while it streams, an error body is not read, a page is not a picture', async t => {
  const { cloudServer, laptop } = await setup(t, { maxMediaBytes: 1 * MiB });
  const big = cloudServer.streamMedia('huge.png', 48 * MiB);
  const broken = cloudServer.failMedia('broken.png', 404, 48 * MiB);
  const page = cloudServer.putMedia('page.png', Buffer.from('<html>sign in</html>'), 'text/html');
  cloudServer.put('note', 'harbour', { title: 'Harbour', blocks: [image('i1', big), image('i2', broken), image('i3', page), text('b1', 'Boats')] });
  const run = await laptop.sync();
  assert.equal(run.status, 'synced');
  assert.deepEqual(run.media.skipped.map(s => [s.picture, s.reason, s.status ?? null]), [['huge.png', 'too_large', null], ['broken.png', 'missing', 404], ['page.png', 'not_image', null]]);
  assert.ok(cloudServer.mediaSent.get('huge.png') < 24 * MiB, `the reader stopped early (${cloudServer.mediaSent.get('huge.png')} bytes sent)`);
  assert.ok(cloudServer.mediaSent.get('broken.png') < 24 * MiB, 'the error body was not read');
  assert.equal(laptop.localServer.uploads.length, 0);
  assert.equal(laptop.localServer.get('note', 'harbour').blocks[3].text, 'Boats');
});

test('a redirect to object storage is followed without the token, at most three hops, within the same limits', async t => {
  const { cloudServer, laptop } = await setup(t, { maxMediaBytes: 1 * MiB });
  // The signed address: another server on 127.0.0.1, as an S3 bucket would be.
  const asked = [];
  const bucket = http.createServer((req, res) => {
    asked.push({ path: req.url, authorization: req.headers.authorization ?? null });
    if (req.url.startsWith('/loop')) { res.writeHead(302, { location: '/loop' }); return res.end(); }
    if (req.url.startsWith('/huge.png')) { res.writeHead(200, { 'content-type': 'image/png', 'content-length': 2 * MiB }); return res.end(Buffer.alloc(2 * MiB, 1)); }
    res.writeHead(200, { 'content-type': 'image/png', 'content-length': PICTURE.length });
    res.end(PICTURE);
  });
  await new Promise(resolve => bucket.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { bucket.closeAllConnections?.(); bucket.close(() => resolve()); }));
  const base = `http://127.0.0.1:${bucket.address().port}`;
  cloudServer.put('note', 'a-photo', { title: 'Photo', blocks: [
    image('i1', cloudServer.redirectMedia('s3.png', `${base}/s3.png?X-Amz-Signature=abc`)),
    image('i2', cloudServer.redirectMedia('huge.png', `${base}/huge.png?X-Amz-Signature=def`)),
    image('i3', cloudServer.redirectMedia('loop.png', `${base}/loop`)),
  ] });
  cloudServer.put('note', 'b-plain', { title: 'Plain', blocks: [text('b1', 'Words')] });
  const run = await laptop.sync();
  assert.equal(run.status, 'synced', JSON.stringify(run.error));
  const here = laptop.localServer.get('note', 'a-photo');
  assert.ok(bytesAt(laptop.localServer, here.blocks[0].src)?.equals(PICTURE), here.blocks[0].src);
  assert.deepEqual(run.media.skipped.map(s => [s.picture, s.reason, s.status ?? null]), [['huge.png', 'too_large', null], ['loop.png', 'refused', 302]]);
  assert.equal(asked.filter(a => a.path === '/loop').length, 3, 'three hops, then it stops');
  assert.equal(laptop.localServer.get('note', 'b-plain').blocks[0].text, 'Words', 'the next note arrived');
  assert.ok(asked.every(a => a.authorization === null), 'the Barkpark token never goes to the bucket');
  assert.ok(cloudServer.requests.filter(r => /\/media\/files\//.test(r.path)).length >= 3, 'Barkpark itself was asked, with its token');
});

test('two computers: a picture added on one shows on the other from its own library, and nothing goes up twice', async t => {
  const { cloudServer, laptop } = await setup(t);
  const desktop = await computer(t, cloudServer, 'desktop');
  laptop.localServer.put('note', 'trip', { title: 'Trip', blocks: [image('i1', laptop.localServer.putMedia('beach.png', PICTURE))] });
  assert.equal((await laptop.sync()).status, 'synced');
  assert.equal((await desktop.sync()).status, 'synced');
  const src = desktop.localServer.get('note', 'trip').blocks[0].src;
  assert.ok(src.startsWith(desktop.localServer.url + '/media/files/'), 'the desktop’s own library, not the laptop’s address');
  assert.ok(bytesAt(desktop.localServer, src).equals(PICTURE));

  desktop.tick(); laptop.tick();
  desktop.localServer.put('note', 'trip', { ...fields(desktop.localServer.get('note', 'trip')), blocks: [image('i1', src), text('b1', 'Written on the desktop')] });
  assert.equal((await desktop.sync()).status, 'synced');
  assert.equal(cloudServer.uploads.length, 1);
  assert.equal((await laptop.sync()).status, 'synced');
  const laptopNote = laptop.localServer.get('note', 'trip');
  assert.equal(laptopNote.blocks[1].text, 'Written on the desktop');
  assert.ok(laptopNote.blocks[0].src.startsWith(laptop.localServer.url + '/media/files/beach'), laptopNote.blocks[0].src);
  assert.equal(laptop.localServer.uploads.length, 0, 'the laptop already had the picture');
  noLocalAddress(cloudServer, laptop, desktop);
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

test('the fake dedupes as Barkpark does: within one workspace, project and dataset; the plain route stores duplicates; a malformed sourceId is refused', async t => {
  const server = await startFakeBarkpark({ workspace: 'default', project: 'notes', token: 'tok' });
  t.after(() => server.close());
  const post = async (route, sourceId = sourceIdOf(sha1(PICTURE))) => {
    const form = new FormData();
    form.append('file', new Blob([PICTURE], { type: 'image/png' }), 'a.png');
    form.append('sourceId', sourceId);
    const response = await fetch(server.url + route, { method: 'POST', headers: { authorization: 'Bearer tok' }, body: form });
    return { status: response.status, data: await response.json() };
  };
  const flat = await post('/v1/media/production/upload');
  assert.equal(flat.status, 201);
  assert.equal(server.media.get(flat.data.result.path).project, 'default');
  const scoped = await post('/w/default/p/notes/v1/media/production/upload');
  assert.equal(scoped.status, 201, 'another project is another library');
  const again = await post('/w/default/p/notes/v1/media/production/upload');
  assert.deepEqual([again.status, again.data.existing, again.data.result.path], [200, true, scoped.data.result.path]);
  assert.equal((await post('/media/upload')).status, 201);
  assert.equal((await post('/media/upload')).status, 201, 'the plain route never dedupes');
  assert.equal((await post('/w/default/p/notes/v1/media/production/upload', 'bad id!')).status, 422);
});
