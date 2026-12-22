import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createUpdates: createPlatformUpdates, channelOf } = require('../main/updates');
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
  // Signed: the install proceeds. A rehearsal feed (generic provider) is used when given, even unpackaged.
  const u = fakeUpdater(); const updates = createUpdates({ app: { isPackaged: false }, autoUpdater: u, version: '0.6.0', feedUrl: 'http://127.0.0.1:9/feed', signed: true });
  assert.deepEqual(u.feed, { provider: 'generic', url: 'http://127.0.0.1:9/feed', channel: 'latest' }); assert.equal(u.forceDevUpdateConfig, true);
  await updates.check(); await settled(); await updates.install(); assert.equal(u.installs, 1); assert.equal(u.reopens, true);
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
  const updates = createUpdates({ app: { isPackaged: false }, autoUpdater: u, version: '0.6.0', feedUrl: 'http://127.0.0.1:9/feed', signed: true, snapshots });
  assert.equal(updates.status().snapshots, true); assert.equal(updates.status().snapshot, null);
  await updates.check(); await settled();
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
const copies = ({ failing = false, marker = null } = {}) => { const taken = []; let last = marker; return { taken, current: () => last, take: async versions => { if (failing) throw new Error('disk full'); taken.push(versions); return last = { ...versions, folder: '/copy' }; } }; };
{
  // The background check downloads what it finds, once; the quit copies the profile, installs and does not open again.
  const u = fakeUpdater(), snapshots = copies(), updates = signedCopy(u, { snapshots }); let quits = 0;
  assert.equal(updates.status().auto, true); assert.equal(updates.readyAtQuit(), false, 'nothing to install yet');
  await updates.check({ background: true }); await settled();
  assert.equal(updates.status().phase, 'downloaded'); assert.equal(u.downloads, 1); assert.equal(u.installs, 0, 'a download installs nothing by itself');
  await updates.check({ background: true }); assert.equal(u.checks, 1);
  assert.equal(updates.readyAtQuit(), true);
  const order = [];
  assert.equal(await updates.installAtQuit({ quit: () => quits++, ready: async () => order.push('saved'), take: async versions => { order.push('copied'); assert.equal(u.installs, 0); return snapshots.take(versions); } }), true);
  assert.deepEqual(order, ['saved', 'copied']); assert.deepEqual(snapshots.taken, [{ from: '0.6.0-nightly.20261001.1', to: newest }]);
  assert.equal(u.installs, 1); assert.equal(u.reopens, false); assert.equal(updates.status().phase, 'installing');
  assert.equal(quits, 0, 'the updater quits the application when macOS has the update'); assert.equal(updates.readyAtQuit(), false);
}
for (const [name, options] of [['something is not saved', { ready: async () => { throw new Error('A note is not saved yet.'); } }], ['the copy fails', { take: async () => { throw new Error('disk full'); } }]]) {
  // Nothing is installed, and the person's quit goes on.
  const u = fakeUpdater(), updates = signedCopy(u, { snapshots: copies() }); let quits = 0;
  await updates.check({ background: true }); await settled();
  assert.equal(await updates.installAtQuit({ quit: () => quits++, ...options }), false, name);
  assert.equal(u.installs, 0, name); assert.equal(quits, 1, name); assert.match(updates.status().message, /Nothing was installed\.$/); assert.equal(updates.status().phase, 'downloaded');
  // Restart now answers with the reason and keeps the application open.
  const kept = await updates.install(options); assert.equal(u.installs, 0); assert.match(kept.message, /Nothing was installed\.$/); assert.equal(quits, 1);
}
{
  // macOS refuses the update, or does not take it in time: the quit goes on, once.
  for (const stop of [(u, clock) => u.emit('error', new Error('read-only volume')), (u, clock) => clock.fire()]) {
    const clock = { fire: null, setTimeout(fn) { this.fire = fn; return 1; }, clearTimeout() {} };
    const u = fakeUpdater(), updates = signedCopy(u, { snapshots: copies(), timers: clock }); let quits = 0;
    await updates.check({ background: true }); await settled();
    await updates.installAtQuit({ quit: () => quits++ }); assert.equal(quits, 0);
    stop(u, clock); clock.fire(); assert.equal(quits, 1); assert.equal(updates.status().phase, 'downloaded');
  }
}
{
  // A version that was tried and did not install is left to Restart now; the next version is tried again.
  const tried = copies({ marker: { from: '0.6.0-nightly.20261001.1', to: newest } });
  const u = fakeUpdater(), updates = signedCopy(u, { snapshots: tried }); await updates.check({ background: true }); await settled();
  assert.equal(updates.status().phase, 'downloaded'); assert.equal(updates.readyAtQuit(), false);
  await updates.install(); assert.equal(u.installs, 1); assert.equal(u.reopens, true);
  u.emit('error', new Error('refused')); assert.equal(updates.status().phase, 'downloaded'); assert.match(updates.status().message, /did not install: refused/);
  const next = signedCopy(fakeUpdater(), { snapshots: copies({ marker: { from: '0.6.0-nightly.20261001.1', to: '0.6.0-nightly.20261001.9' } }) });
  await next.check({ background: true }); await settled(); assert.equal(next.readyAtQuit(), true);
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
console.log('Self-update: background download, copy before every install, install at quit without reopening, Restart now, refusals that let the quit go on and quiet trouble passed.');
