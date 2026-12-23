import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createUpdates: createPlatformUpdates, channelOf, HANDOVER_MS } = require('../main/updates');
const createUpdates = options => createPlatformUpdates({ platform: 'darwin', ...options });
import { EventEmitter } from 'node:events';
function fakeUpdater() { const u = new EventEmitter();
  // As in electron-updater: naming a channel turns downgrades on.
  Object.defineProperty(u, 'channel', { set(v) { this.named = v; this.allowDowngrade = true; }, get() { return this.named; } });
  Object.assign(u, { feed: null, setFeedURL(f) { this.feed = f; }, checks: 0, downloads: 0, installs: 0, async checkForUpdates() { this.checks++; this.emit('checking-for-update'); this.emit('update-available', { version: '0.6.0-nightly.20261002.1' }); }, async downloadUpdate() { this.downloads++; this.emit('download-progress', { percent: 50 }); this.emit('update-downloaded', { version: '0.6.0-nightly.20261002.1' }); }, quitAndInstall() { this.installs++; this.reopens = this.autoRunAppAfterInstall; } }); return u; }
const settled = () => new Promise(resolve => setImmediate(resolve));
const newest = '0.6.0-nightly.20261002.1';
assert.equal(channelOf('0.6.0-nightly.20261001.1'), 'nightly'); assert.equal(channelOf('0.6.0'), 'latest');
{
  // Not packaged, no feed: off, and every action is a no-op.
  const u = fakeUpdater(); const updates = createUpdates({ app: { isPackaged: false }, autoUpdater: u, version: '0.6.0', repository: { owner: 'o', repo: 'r' } });
  assert.equal(updates.status().phase, 'off'); await updates.check(); assert.equal(u.checks, 0);
}
{
  // Packaged on the nightly channel against GitHub: the feed is the prerelease channel; a check finds a version, nothing downloads by itself.
  const u = fakeUpdater(); const changes = [];
  const updates = createUpdates({ app: { isPackaged: true }, autoUpdater: u, version: '0.6.0-nightly.20261001.1', repository: { owner: 'FRIKKern', repo: 'barkdown' }, signed: false, onChange: s => changes.push(s.phase) });
  assert.deepEqual(u.feed, { provider: 'github', owner: 'FRIKKern', repo: 'barkdown', releaseType: 'prerelease', channel: 'nightly' });
  assert.equal(u.autoDownload, false); assert.equal(u.allowPrerelease, true); assert.equal(updates.status().auto, false);
  assert.equal(u.allowDowngrade, false, 'an older version is never offered'); assert.equal(u.autoInstallOnAppQuit, false);
  const after = await updates.check(); assert.equal(after.phase, 'available'); assert.equal(after.latest, '0.6.0-nightly.20261002.1'); assert.equal(u.downloads, 0);
  const got = await updates.download(); assert.equal(got.phase, 'downloaded'); assert.equal(got.percent, 100);
  // Ad hoc signed: the install is refused with the reason, and nothing restarts.
  const refused = await updates.install(); assert.equal(u.installs, 0); assert.match(refused.message, /^This copy is signed ad hoc and cannot replace itself/);
  assert.deepEqual(changes, ['checking', 'available', 'downloading', 'downloading', 'downloaded', 'downloaded']);
  // A later check (the background one, a minute after launch or every six hours) keeps the download ready to install.
  const checks = u.checks; const later = await updates.check();
  assert.equal(later.phase, 'downloaded'); assert.equal(u.checks, checks, 'no check while a download waits to install');
}
{
  // Asked for where the platform allows it: the install proceeds. A rehearsal feed (generic provider) is used when given, even unpackaged.
  const u = fakeUpdater(); const updates = createUpdates({ platform: 'win32', app: { isPackaged: false }, autoUpdater: u, version: '0.6.0', feedUrl: 'http://127.0.0.1:9/feed', signed: true });
  assert.deepEqual(u.feed, { provider: 'generic', url: 'http://127.0.0.1:9/feed', channel: 'latest' }); assert.equal(u.forceDevUpdateConfig, true);
  await updates.check(); await updates.download(); await updates.install(); assert.equal(u.installs, 1);
}
{
  // A failing check reports the error and stays usable; the timer starts only when enabled.
  const u = fakeUpdater(); u.checkForUpdates = async () => { throw new Error('ENOTFOUND feed.example'); };
  const timers = { calls: 0, setTimeout(fn, ms) { this.calls++; return { unref() {} }; }, clearTimeout() {} };
  const updates = createUpdates({ app: { isPackaged: true }, autoUpdater: u, version: '0.6.0', repository: { owner: 'o', repo: 'r' }, timers });
  assert.equal((await updates.check()).phase, 'error'); assert.match(updates.status().message, /ENOTFOUND/);
  const retried = await updates.download(); assert.equal(u.downloads, 0, 'no download after a failed check'); assert.equal(retried.phase, 'error'); assert.match(retried.message, /Check for updates first/);
  updates.start(); assert.equal(timers.calls, 1); updates.stop();
}
{
  // Signed with the snapshot collaborator: the copy is taken before the install; a copy that cannot be taken installs nothing.
  const u = fakeUpdater(); const taken = []; let failing = true;
  const snapshots = { current: () => taken.at(-1) || null, take: async ({ from, to }) => { if (failing) throw new Error('pg_dump failed'); const m = { from, to, folder: '/snap/' + to }; taken.push(m); return m; } };
  const updates = createUpdates({ platform: 'win32', app: { isPackaged: false }, autoUpdater: u, version: '0.6.0', feedUrl: 'http://127.0.0.1:9/feed', signed: true, snapshots });
  assert.equal(updates.status().snapshots, true); assert.equal(updates.status().snapshot, null);
  await updates.check(); await updates.download();
  const kept = await updates.install(); assert.equal(u.installs, 0); assert.equal(kept.phase, 'downloaded'); assert.match(kept.message, /could not be taken: pg_dump failed\. Nothing was installed\.$/);
  failing = false; const went = await updates.install(); assert.equal(u.installs, 1); assert.deepEqual(went.snapshot, { from: '0.6.0', to: went.latest, folder: '/snap/' + went.latest });
}
console.log('Updates: off without a feed, GitHub channel feeds, check without download, download without install, ad hoc refusal, signed install, the copy before the install, errors and the schedule passed.');
for (const platform of ['win32', 'linux']) {
  const u = fakeUpdater(); let copied = false;
  const updates = createUpdates({ platform, app: { isPackaged: true }, autoUpdater: u, version: '0.6.0', repository: { owner: 'o', repo: 'r' }, signed: false,
    snapshots: { take: async () => { copied = true; return { folder: '/fixture/export' }; } } });
  await updates.check(); await updates.download(); await updates.install();
  assert.equal(copied, true, `${platform} keeps the profile export gate`);
  assert.equal(u.installs, 1, `${platform} has no macOS ad hoc signature restriction`);
}

// A signed copy keeps itself up to date.
const signedCopy = (u, options = {}) => createUpdates({ app: { isPackaged: true }, autoUpdater: u, version: '0.6.0-nightly.20261001.1', repository: { owner: 'o', repo: 'r' }, signed: true, ...options });
const tries = last => ({ current: () => null, attempt: () => last });
// As MacUpdater does: it listens for macOS taking the update and then quits the application.
function withMac(u) { const native = new EventEmitter(); u.quitAndInstall = function () { this.installs++; native.on('update-downloaded', () => { this.closed = this.autoRunAppAfterInstall ? 'reopens' : 'stays closed'; }); }; return native; }
const clock = () => ({ fns: new Map(), n: 0, setTimeout(fn, ms) { this.fns.set(++this.n, { fn, ms }); return this.n; }, clearTimeout(id) { this.fns.delete(id); }, pass(ms) { for (const [id, t] of [...this.fns]) if (t.ms <= ms) { this.fns.delete(id); t.fn(); } } });
{
  // The background check downloads what it finds, once, and installs nothing. macOS gets the update only when it is handed over.
  const u = fakeUpdater(), native = withMac(u), timers = clock(), updates = signedCopy(u, { snapshots: tries(null), native, timers }), stopped = [];
  assert.equal(updates.status().auto, true); await updates.check({ background: true }); await settled();
  assert.equal(updates.status().phase, 'downloaded'); assert.equal(u.downloads, 1); assert.equal(u.autoInstallOnAppQuit, false);
  await updates.check({ background: true }); assert.equal(u.checks, 1); await updates.install(); assert.equal(u.installs, 0, 'only update-restart.js installs here');
  updates.begin(); assert.equal(updates.status().phase, 'installing'); updates.refuse('A note is not saved yet.'); assert.deepEqual([updates.status().phase, updates.status().message], ['downloaded', 'A note is not saved yet.']);
  updates.begin(); updates.handOver({ reopen: true, stopped: how => stopped.push(how) }); assert.equal(u.installs, 1); assert.equal(updates.handed(), false);
  updates.reopenAfter(false); native.emit('update-downloaded'); assert.equal(updates.handed(), true); assert.equal(u.closed, 'stays closed');
  timers.pass(Infinity); assert.deepEqual(stopped, [], 'no time limit after macOS has the update');
}
for (const [stop, reason] of [[u => u.emit('error', new Error('read-only volume')), 'macOS did not accept the update.'], [(_u, timers) => timers.pass(HANDOVER_MS), 'macOS did not answer in time.'], [(_u, _t, updates) => updates.giveUp('The Mac was shutting down.'), 'The Mac was shutting down.']]) {
  // Refused, never answered or given up: the same end, once, and a late answer closes and opens nothing.
  const u = fakeUpdater(), native = withMac(u), timers = clock(), updates = signedCopy(u, { snapshots: tries(null), native, timers }), stopped = [];
  await updates.check({ background: true }); await settled(); updates.begin(); updates.handOver({ reopen: true, stopped: how => stopped.push(how) });
  stop(u, timers, updates); timers.pass(Infinity); native.emit('update-downloaded'); assert.deepEqual(stopped, [{ reason, handed: false }]); assert.equal(u.closed, undefined);
}
{
  // The next start after a try that left this version running says why. An update that did install says nothing.
  const from = '0.6.0-nightly.20261001.1', u = fakeUpdater(), updates = signedCopy(u, { snapshots: tries({ from, to: newest, reason: 'No room.' }) });
  assert.deepEqual([updates.status().missed, updates.status().why], [true, 'No room.']); await updates.check({ background: true }); await settled(); assert.equal(updates.status().again, true);
  assert.equal(signedCopy(fakeUpdater(), { snapshots: tries({ from, to: newest, reason: null }) }).status().why, 'It was interrupted.');
  const other = signedCopy(fakeUpdater(), { snapshots: tries({ from, to: '0.6.0-nightly.20261001.9', reason: 'No room.' }) }); await other.check({ background: true }); await settled(); assert.equal(other.status().again, false);
  assert.equal(signedCopy(fakeUpdater(), { snapshots: tries({ from: '0.6.0-nightly.20260930.1', to: from, reason: null }) }).status().missed, false);
}
{
  // Background trouble is counted, never announced; an answer clears the count. A check a person asked for says why.
  const u = fakeUpdater(), find = u.checkForUpdates; u.checkForUpdates = async function () { this.emit('checking-for-update'); const e = new Error('offline'); this.emit('error', e); throw e; };
  const updates = signedCopy(u);
  for (const n of [1, 2, 3]) { const s = await updates.check({ background: true }); assert.deepEqual([s.phase, s.message, s.failures, s.trouble], ['idle', null, n, 'offline']); }
  assert.equal((await updates.check()).phase, 'error'); assert.equal(updates.status().message, 'offline');
  // A download that breaks is offered again and tried at the next check.
  u.checkForUpdates = find; const fetch = u.downloadUpdate; u.downloadUpdate = async function () { this.downloads++; const e = new Error('reset'); this.emit('error', e); throw e; };
  await updates.check({ background: true }); await settled(); assert.deepEqual([updates.status().phase, updates.status().message, updates.status().trouble], ['available', null, 'reset']);
  u.downloadUpdate = fetch; await updates.check({ background: true }); await settled(); assert.deepEqual([updates.status().phase, updates.status().failures], ['downloaded', 0]);
}
console.log('Self-update: background download, nothing installed by itself, a refusal, silence and giving up that end alike, why the last try failed, and quiet trouble passed.');
