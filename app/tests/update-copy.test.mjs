// The copy of the profiles before an update (main/update-copy.js), and when Restart now may start (main/update-ready.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fixtureFolder } from './lib/fixture-folder.mjs';
const require = createRequire(import.meta.url);
const { createUpdateCopy } = require('../main/update-copy');
const { createUpdateReady, createWorking } = require('../main/update-ready');

function library(t, over = {}) {
  const root = fixtureFolder('bd-update-copy-'), userData = path.join(root, 'app'), profiles = path.join(userData, 'profile-data'), trashed = [], logs = []; let clock = 0;
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const database = id => path.join(profiles, 'profiles', id, 'local-barkpark', 'runtime', 'pgdata');
  for (const id of ['one', 'two']) { fs.mkdirSync(path.join(database(id), 'global'), { recursive: true, mode: 0o700 }); fs.chmodSync(database(id), 0o700); fs.writeFileSync(path.join(database(id), 'PG_VERSION'), '18\n'); fs.writeFileSync(path.join(profiles, 'profiles', id, 'workspace.json'), id); }
  fs.symlinkSync('one', path.join(profiles, 'profiles', 'link'));
  const copy = createUpdateCopy({ userData: () => userData, profiles: () => profiles, trash: async folder => { trashed.push(folder); fs.rmSync(folder, { recursive: true }); }, now: () => new Date(Date.UTC(2026, 11, 23, 3, 0, clock++)).toISOString(), log: line => logs.push(line), ...over });
  const kept = () => { try { return fs.readdirSync(path.join(userData, 'update-snapshots')); } catch { return []; } };
  return { userData, profiles, database, copy, kept, trashed, logs };
}
// Not a Mac unless a test says so: then every file goes through copyFile, where the tests break things.
const files = over => ({ copyFile: fs.promises.copyFile, statfsSync: fs.statfsSync, platform: 'other', ...over });
const go = (f, options) => f.copy.take({ from: '1.0.0', to: '1.0.1' }, options);

test('every profile is copied as it is, checked, and one copy is kept', async t => {
  const f = library(t), first = await go(f); assert.equal(first.kind, 'profiles'); assert.deepEqual(f.copy.current(), first); assert.equal(first.files, 4);
  for (const id of ['one', 'two']) { assert.equal(fs.readFileSync(path.join(first.folder, 'profiles', id, 'workspace.json'), 'utf8'), id); assert.ok(fs.existsSync(path.join(first.folder, 'profiles', id, 'local-barkpark', 'runtime', 'pgdata', 'PG_VERSION'))); }
  assert.equal(fs.statSync(path.join(first.folder, 'profiles', 'one', 'local-barkpark', 'runtime', 'pgdata')).mode & 0o777, process.platform === 'win32' ? fs.statSync(f.database('one')).mode & 0o777 : 0o700, 'Postgres refuses a folder others can read');
  assert.equal(fs.readlinkSync(path.join(first.folder, 'profiles', 'link')), 'one');
  fs.writeFileSync(path.join(f.profiles, 'profiles', 'one', 'workspace.json'), 'later'); assert.equal(fs.readFileSync(path.join(first.folder, 'profiles', 'one', 'workspace.json'), 'utf8'), 'one');
  const second = await f.copy.take({ from: '1.0.1', to: '1.0.2' }); assert.deepEqual(f.kept(), [path.basename(second.folder)]); assert.deepEqual(f.trashed, []);
});
test('the copy waits for a database to stop; one that does not stop in time means no copy', async t => {
  let up = true; const f = library(t, { running: () => up, stopMs: 5000 }); fs.writeFileSync(path.join(f.database('two'), 'postmaster.pid'), '4242\n');
  setTimeout(() => { up = false; }, 300); await go(f); assert.equal(up, false);
  const stuck = library(t, { running: () => true, stopMs: 0 }); fs.writeFileSync(path.join(stuck.database('one'), 'postmaster.pid'), '4242\n'); await assert.rejects(go(stuck), /did not stop in time/); assert.deepEqual(stuck.kept(), []);
});
test('a copy that is not complete, or a source that changed, does not count', async t => {
  let n = 0; const short = library(t, { files: files({ copyFile: async (from, to, mode) => { if (++n === 2) return fs.writeFileSync(to, ''); return fs.promises.copyFile(from, to, mode); } }) }); await assert.rejects(go(short), /not complete/); assert.deepEqual(short.kept(), []); assert.equal(short.copy.current(), null);
  const moving = library(t, { files: files({ copyFile: async (from, to, mode) => { await fs.promises.copyFile(from, to, mode); fs.writeFileSync(path.join(moving.profiles, 'new'), 'x'); } }) }); await assert.rejects(go(moving), /changed while they were copied/); assert.deepEqual(moving.kept(), []);
});
test('a disk that clones needs little room; another needs room for a whole copy, and otherwise there is no copy', async t => {
  const disk = (gib, type) => p => ({ bavail: gib * 1024, bsize: 1024 * 1024, type: p === '/' ? 26 : type }), used = [];
  const at = over => library(t, { files: files({ platform: 'darwin', cloneTree: async (from, to) => { used.push('clone'); fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true }); }, copyFile: async (...args) => { used.push('copy'); return fs.promises.copyFile(...args); }, ...over }) });
  const big = f => fs.truncateSync(path.join(f.profiles, 'profiles', 'one', 'workspace.json'), 1024 ** 3), ways = () => [...new Set(used.splice(0))];
  const apfs = at({ statfsSync: disk(1.5, 26), cloneTree: async (from, to) => { used.push('clone'); fs.mkdirSync(to); throw new Error('stop here'); } }); big(apfs); await assert.rejects(go(apfs), /could not be made/); assert.deepEqual(ways(), ['clone'], '1.5 GB free is enough to clone 1 GB'); assert.deepEqual(apfs.kept(), []);
  const usb = at({ statfsSync: disk(1.5, 7) }); big(usb); await assert.rejects(go(usb), /not enough free space/); assert.deepEqual(ways(), []); assert.deepEqual(usb.kept(), []);
  const roomy = at({ statfsSync: disk(50, 7) }); await go(roomy); assert.deepEqual(ways(), ['copy']); const small = at({ statfsSync: disk(1.5, 26) }); await go(small); assert.deepEqual(ways(), ['clone']);
  const low = at({ statfsSync: disk(0.5, 26) }); await assert.rejects(go(low), /not enough free space/); assert.deepEqual(ways(), []);
});
test('on a Mac the copy takes no room', { skip: process.platform !== 'darwin' }, async t => {
  const f = library(t), room = () => { const s = fs.statfsSync(f.userData); return s.bavail * s.bsize / 1048576; }, one = path.join(f.profiles, 'filler');
  fs.writeFileSync(one, Buffer.alloc(200 * 1048576, 7)); const before = room(), marker = await go(f); assert.ok(before - room() < 100, `${Math.round(before - room())} MB used for a copy of 200 MB`); assert.ok(fs.readFileSync(path.join(marker.folder, 'filler')).equals(fs.readFileSync(one))); assert.equal(fs.readlinkSync(path.join(marker.folder, 'profiles', 'link')), 'one');
});
test('a disk that fills up, a quit and the time limit leave no half copy, and the earlier copy stays', async t => {
  let broken = null; const f = library(t, { limitMs: 60000, files: files({ copyFile: async (from, to, mode) => { if (broken) await broken(); return fs.promises.copyFile(from, to, mode); } }) });
  const first = await go(f); const stop = new AbortController();
  for (const [how, words, options] of [[async () => { throw Object.assign(new Error('full'), { code: 'ENOSPC' }); }, /not enough free space/, {}], [async () => { stop.abort(); }, /closed before it was done/, { signal: stop.signal }]]) {
    broken = how; await assert.rejects(f.copy.take({ from: '1.0.1', to: '1.0.2' }, options), words); assert.deepEqual(f.kept(), [path.basename(first.folder)]); assert.deepEqual(f.copy.current(), first); }
  const slow = library(t, { limitMs: 30, files: files({ copyFile: async (from, to, mode) => { await new Promise(r => setTimeout(r, 40)); return fs.promises.copyFile(from, to, mode); } }) }); await assert.rejects(go(slow), /took too long/); assert.deepEqual(slow.kept(), []);
});
test('a half copy left by a power cut is removed at the next start, and nothing else is', async t => {
  const f = library(t), first = await go(f), folder = path.join(f.userData, 'update-snapshots'), half = path.join(folder, 'Before Barkdown 1.0.2 - 2026-12-23 040000.partial'), other = path.join(folder, 'Before Barkdown 1.0.3 - x.partial');
  fs.mkdirSync(half); fs.mkdirSync(other); fs.writeFileSync(path.join(f.userData, 'update-attempt.json'), JSON.stringify({ version: 1, from: '1.0.1', to: '1.0.2', partial: half, reason: null }));
  await f.copy.tidy(); assert.deepEqual(f.kept().sort(), [path.basename(first.folder), path.basename(other)].sort());
  for (const outside of [f.profiles, path.join(folder, '..', 'profile-data'), path.join(f.profiles, 'Before Barkdown x.partial')]) { fs.mkdirSync(outside, { recursive: true }); fs.writeFileSync(path.join(f.userData, 'update-attempt.json'), JSON.stringify({ version: 1, partial: outside })); await f.copy.tidy(); assert.ok(fs.existsSync(outside), outside); }
});
test('the reason a try failed is kept for the next start; an export from an older version goes to the trash', async t => {
  const f = library(t), old = path.join(f.userData, 'update-snapshots', 'Before Barkdown 0.9.0 - 2026-12-01 1000'); fs.mkdirSync(old, { recursive: true }); fs.writeFileSync(path.join(old, 'manifest.json'), '{}'); fs.writeFileSync(path.join(f.userData, 'update-snapshot.json'), JSON.stringify({ version: 1, from: '0', to: '0.9.0', folder: old }));
  assert.equal(f.copy.current().folder, old); await go(f); assert.deepEqual(f.trashed, [old]); assert.equal(f.copy.attempt().reason, null); f.copy.failed('macOS did not accept the update.'); assert.deepEqual([f.copy.attempt().to, f.copy.attempt().reason], ['1.0.1', 'macOS did not accept the update.']);
});

const readiness = over => { const calls = []; return { calls, ready: createUpdateReady({ profileId: () => 'p1', paused: () => false, working: () => null, check: async () => { calls.push('check'); }, settlement: { settle: async () => { calls.push('settle'); return over.notes || [{ saved: true }]; }, release: () => calls.push('release') }, ...over }) }; };
test('Restart now waits for work, a paused library and anything not saved, and holds nothing', async () => {
  const f = readiness({}); await f.ready(); assert.deepEqual(f.calls, ['settle', 'release', 'check']);
  for (const [over, reason] of [[{ working: () => 'A goal is running.' }, /goal/], [{ paused: () => true }, /paused/], [{ notes: [{ saved: false, kept: true }] }, /not saved yet/], [{ check: async () => { throw new Error('Save your project file buffers first.'); } }, /project file/]]) await assert.rejects(readiness(over).ready(), reason);
  let n = 0; await assert.rejects(readiness({ working: () => n++ ? 'Cloud sync is running.' : null }).ready(), /Cloud sync/, 'work that started meanwhile');
});
test('anything running in any profile is named in one sentence; old answers in an imported profile are not work', () => {
  const idle = { runs: new Map(), profiles: { working: () => false, workspaces: { load: () => ({ ownership: { attempts: { old: { driverFinished: false } } } }) }, view: () => ({ profileId: 'imported' }) }, goals: { working: () => false }, syncs: () => [{ busy: () => false }], importing: () => false, moving: () => false };
  assert.equal(createWorking(idle)(), null);
  for (const [over, words] of [[{ runs: new Map([['r', {}]]) }, 'An assistant is still working.'], [{ profiles: { ...idle.profiles, working: () => true } }, 'An assistant is still working.'], [{ goals: { working: () => true } }, 'A goal is running.'], [{ syncs: () => [{ busy: () => false }, { busy: () => true }] }, 'Cloud sync is running.'], [{ importing: () => true }, 'A Markdown import is running.'], [{ moving: () => true }, 'A profile is being imported or exported.']]) assert.equal(createWorking({ ...idle, ...over })(), words);
});
