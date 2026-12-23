// The copy of the profiles before an update (main/update-copy.js), and when Restart now may start (main/update-ready.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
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
const go = (f, options) => f.copy.take({ from: '1.0.0', to: '1.0.1' }, { works: true, ...options });

test('every profile is copied as it is, checked, and one copy is kept', async t => {
  const f = library(t), first = await go(f); assert.equal(first.kind, 'profiles'); assert.deepEqual(f.copy.current(), first); assert.equal(first.files, 4);
  for (const id of ['one', 'two']) { assert.equal(fs.readFileSync(path.join(first.folder, 'profiles', id, 'workspace.json'), 'utf8'), id); assert.ok(fs.existsSync(path.join(first.folder, 'profiles', id, 'local-barkpark', 'runtime', 'pgdata', 'PG_VERSION'))); }
  assert.equal(fs.statSync(path.join(first.folder, 'profiles', 'one', 'local-barkpark', 'runtime', 'pgdata')).mode & 0o777, process.platform === 'win32' ? fs.statSync(f.database('one')).mode & 0o777 : 0o700, 'Postgres refuses a folder others can read');
  assert.equal(fs.readlinkSync(path.join(first.folder, 'profiles', 'link')), 'one');
  fs.writeFileSync(path.join(f.profiles, 'profiles', 'one', 'workspace.json'), 'later'); assert.equal(fs.readFileSync(path.join(first.folder, 'profiles', 'one', 'workspace.json'), 'utf8'), 'one');
  const second = await f.copy.take({ from: '1.0.1', to: '1.0.2' }, { works: true }); assert.deepEqual(f.kept(), [path.basename(second.folder)]); assert.deepEqual(f.trashed, []);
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

// Real application parts from the press on: main.js's own wiring, the runtime pool, Restart now and the copy.
function pressed(t, { over = {}, broken = false, trash, notes = 3 } = {}) {
  const f = library(t, trash ? { trash } : {}), main = fs.readFileSync(new URL('../main/main.js', import.meta.url), 'utf8'), log = [];
  let failed = broken; const pool = { status: () => [{ profileId: 'one', phase: failed === null ? 'stopped' : failed ? 'failed' : 'ready', error: null }], ...over };
  const line = start => { const at = main.indexOf(start); assert.ok(at >= 0, start); return at; }, from = line('const updateRestart = '), to = line('// Where Barkdown does not update itself');
  const context = { require: name => require(name.replace('./', '../main/')), app: { quit() { queueMicrotask(quit); } }, updates: { status: () => ({ version: '1.0.1', latest: '1.0.2' }), begin() {}, refuse: why => log.push(why), handed: () => false, reopenAfter() {}, handOver: ({ stopped }) => { log.push('macOS'); state.stopped = stopped; } },
    updateReady: async () => {}, updateCopy: f.copy, openAgain: () => log.push('opens again'), syncServices: new Map(), syncService: () => null, profilePool: pool, profileConnection: { server: 'http://library', token: 't', dataset: 'production' }, countNotes: async () => { if (notes instanceof Error) throw notes; return { papers: notes, drafts: 0 }; }, quitSettlement: { release() {} }, profileService: { view: () => ({ profileId: 'one' }) }, localStartupError: null, localRuntime: null, readSettings: () => ({ barkpark: { local: { enabled: true } } }), console: { error() {} }, setTimeout };
  const restart = vm.runInNewContext(`${/^function localStatus\(\).*$/m.exec(main)[0]}\n${main.slice(from, to)}\nupdateRestart`, context), state = { drained: false, draining: false, closed: false };
  const quit = () => { if (state.closed || restart.beforeQuit({ preventDefault() {} }, state)) return; if (state.drained) { state.closed = true; return; } if (state.draining) return; state.draining = true; failed = null; /* the runtime stops: from here it only says stopped */ state.drained = true; if (!restart.drained()) quit(); };
  return { ...f, log, state, quit, press: async () => { await restart.restart(); for (let i = 0; i < 400 && !log.includes('macOS') && !state.closed; i++) await new Promise(r => setTimeout(r, 10)); } };
}
test('a library that did not work when Restart now was pressed never costs the good copy, all the way from the press', async t => {
  const p = pressed(t, { broken: true }), good = await go(p); await p.press(); assert.deepEqual(p.log, ['macOS'], 'the update itself goes on');
  assert.ok(fs.existsSync(good.folder), 'the last good copy is still there'); const marker = p.copy.current(); assert.notEqual(marker.folder, good.folder); assert.equal(marker.works, false); assert.deepEqual(marker.earlier.map(copy => copy.folder), [good.folder]);
  const more = await p.copy.take({ from: '1.0.2', to: '1.0.3' }, { works: false }); assert.deepEqual(more.earlier.map(copy => copy.folder), [marker.folder, good.folder]); assert.equal(p.kept().length, 3);
  const healed = await p.copy.take({ from: '1.0.3', to: '1.0.4' }, { works: true }); assert.deepEqual(p.kept(), [path.basename(healed.folder)], 'an update from a library that works clears them'); assert.deepEqual(p.copy.current().earlier, []);
  const fine = pressed(t), old = await go(fine); await fine.press(); assert.ok(!fs.existsSync(old.folder)); assert.equal(fine.kept().length, 1);
  const unsaid = library(t), first = await go(unsaid); await unsaid.copy.take({ from: '1.0.1', to: '1.0.2' }); assert.ok(fs.existsSync(first.folder), 'not told means kept');
});
test('a library that answers, but has lost its notes or cannot list them, never costs the good copy', async t => {
  for (const [notes, why] of [[0, 'every note is gone: an emptied file, or a new database in the place of a lost one'], [new Error('could not read block'), 'the notes cannot be read']]) {
    const p = pressed(t, { notes }), good = await p.copy.take({ from: '1.0.0', to: '1.0.1' }, { works: true, notes: { profile: 'one', count: 3 } }); await p.press();
    assert.deepEqual(p.log, ['macOS']); assert.ok(fs.existsSync(good.folder), why); assert.equal(p.copy.current().works, false, why);
  }
  const empty = pressed(t, { notes: 0 }), first = await empty.copy.take({ from: '1.0.0', to: '1.0.1' }, { works: true, notes: { profile: 'one', count: 0 } }); await empty.press(); assert.ok(!fs.existsSync(first.folder), 'a library that never had a note works');
  const other = pressed(t, { notes: 0 }), elsewhere = await other.copy.take({ from: '1.0.0', to: '1.0.1' }, { works: true, notes: { profile: 'two', count: 3 } }); await other.press(); assert.ok(!fs.existsSync(elsewhere.folder), 'another profile was counted then');
});
test('a database without its control file, its version or its notes: the good copy stays', async t => {
  for (const harm of ['global/pg_control', 'PG_VERSION', 'base/5/16384']) {
    const p = pressed(t, { broken: harm !== 'base/5/16384', notes: 0 }), db = p.database('one'); fs.mkdirSync(path.join(db, 'base', '5'), { recursive: true }); fs.writeFileSync(path.join(db, 'global', 'pg_control'), 'x'.repeat(64)); fs.writeFileSync(path.join(db, 'base', '5', '16384'), 'the notes');
    const good = await p.copy.take({ from: '1.0.0', to: '1.0.1' }, { works: true, notes: { profile: 'one', count: 3 } }); if (harm.startsWith('base')) fs.truncateSync(path.join(db, harm)); else fs.rmSync(path.join(db, harm));
    await p.press(); assert.ok(fs.existsSync(path.join(good.folder, 'profiles', 'one', 'local-barkpark', 'runtime', 'pgdata', harm)), harm); assert.equal(p.kept().length, 2);
  }
});
test('an old export that cannot be cleared away does not hold a quit, and stays named', { timeout: 20000 }, async t => {
  const p = pressed(t, { trash: () => new Promise(() => {}) }), old = path.join(p.userData, 'update-snapshots', 'old'); fs.mkdirSync(old, { recursive: true }); fs.writeFileSync(path.join(old, 'manifest.json'), '{}'); fs.writeFileSync(path.join(p.userData, 'update-snapshot.json'), JSON.stringify({ version: 1, from: '0', to: '1', folder: old }));
  void p.press(); for (let i = 0; i < 400 && p.copy.current()?.kind !== 'profiles'; i++) await new Promise(r => setTimeout(r, 10)); p.quit(); for (let i = 0; i < 100 && !p.state.closed; i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(p.state.closed, true); assert.ok(!p.log.includes('opens again')); assert.deepEqual(p.copy.current().earlier.map(copy => copy.folder), [old]);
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
