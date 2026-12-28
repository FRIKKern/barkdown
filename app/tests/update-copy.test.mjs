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
  const root = fixtureFolder('bd-update-copy-'), userData = path.join(root, 'app'), profiles = path.join(userData, 'profile-data'), logs = []; let clock = 0;
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const database = id => path.join(profiles, 'profiles', id, 'local-barkpark', 'runtime', 'pgdata');
  for (const id of ['one', 'two']) { fs.mkdirSync(path.join(database(id), 'global'), { recursive: true, mode: 0o700 }); fs.chmodSync(database(id), 0o700); fs.writeFileSync(path.join(database(id), 'PG_VERSION'), '18\n'); fs.writeFileSync(path.join(profiles, 'profiles', id, 'workspace.json'), id); }
  fs.symlinkSync('one', path.join(profiles, 'profiles', 'link'));
  const copy = createUpdateCopy({ userData: () => userData, profiles: () => profiles, now: () => new Date(Date.UTC(2026, 11, 23, 3, 0, clock++)).toISOString(), log: line => logs.push(line), ...over });
  const kept = () => { try { return fs.readdirSync(path.join(userData, 'update-snapshots')); } catch { return []; } };
  return { userData, profiles, database, copy, kept, logs };
}
// Not a Mac unless a test says so: then every file goes through copyFile, where the tests break things.
const files = over => ({ copyFile: fs.promises.copyFile, statfsSync: fs.statfsSync, platform: 'other', ...over });
const go = (f, options) => f.copy.take({ from: '1.0.0', to: '1.0.1' }, options);

test('every profile is copied as it is, and checked', async t => {
  const f = library(t), first = await go(f); assert.equal(first.kind, 'profiles'); assert.deepEqual(f.copy.current(), first); assert.equal(first.files, 4);
  for (const id of ['one', 'two']) { assert.equal(fs.readFileSync(path.join(first.folder, 'profiles', id, 'workspace.json'), 'utf8'), id); assert.ok(fs.existsSync(path.join(first.folder, 'profiles', id, 'local-barkpark', 'runtime', 'pgdata', 'PG_VERSION'))); }
  assert.equal(fs.statSync(path.join(first.folder, 'profiles', 'one', 'local-barkpark', 'runtime', 'pgdata')).mode & 0o777, process.platform === 'win32' ? fs.statSync(f.database('one')).mode & 0o777 : 0o700, 'Postgres refuses a folder others can read');
  assert.equal(fs.readlinkSync(path.join(first.folder, 'profiles', 'link')), 'one');
  fs.writeFileSync(path.join(f.profiles, 'profiles', 'one', 'workspace.json'), 'later'); assert.equal(fs.readFileSync(path.join(first.folder, 'profiles', 'one', 'workspace.json'), 'utf8'), 'one');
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
test('the reason a try failed is kept for the next start', async t => {
  const f = library(t); await go(f); assert.equal(f.copy.attempt().reason, null); f.copy.failed('macOS did not accept the update.'); assert.deepEqual([f.copy.attempt().to, f.copy.attempt().reason], ['1.0.1', 'macOS did not accept the update.']);
});

// Real application parts from the press on: main.js's own wiring, the runtime pool, Restart now and the copy.
function pressed(t, { broken = false } = {}) {
  const f = library(t), main = fs.readFileSync(new URL('../main/main.js', import.meta.url), 'utf8'), log = [];
  let failed = broken; const pool = { status: () => [{ profileId: 'one', phase: failed === null ? 'stopped' : failed ? 'failed' : 'ready', error: null }] };
  const line = start => { const at = main.indexOf(start); assert.ok(at >= 0, start); return at; }, from = line('const updateRestart = '), to = line('// Where Barkdown does not update itself');
  const context = { require: name => require(name.replace('./', '../main/')), app: { quit() { queueMicrotask(quit); } }, updates: { status: () => ({ version: '1.0.1', latest: '1.0.2' }), begin() {}, refuse: why => log.push(why), handed: () => false, reopenAfter() {}, handOver: ({ stopped }) => { log.push('macOS'); state.stopped = stopped; } },
    flushCookies: async () => {}, updateReady: async () => {}, updateCopy: f.copy, openAgain: () => log.push('opens again'), syncServices: new Map(), syncService: () => null, profilePool: pool, profileConnection: { server: 'http://library', token: 't', dataset: 'production' }, quitSettlement: { release() {} }, profileService: { view: () => ({ profileId: 'one' }) }, localStartupError: null, localRuntime: null, readSettings: () => ({ barkpark: { local: { enabled: true } } }), console: { error() {} }, setTimeout };
  const restart = vm.runInNewContext(`${/^function localStatus\(\).*$/m.exec(main)[0]}\n${main.slice(from, to)}\nupdateRestart`, context), state = { drained: false, draining: false, closed: false };
  const quit = () => { if (state.closed || restart.beforeQuit({ preventDefault() {} }, state)) return; if (state.drained) { state.closed = true; return; } if (state.draining) return; state.draining = true; failed = null; /* the runtime stops: from here it only says stopped */ state.drained = true; if (!restart.drained()) quit(); };
  return { ...f, log, state, quit, press: async () => { await restart.restart(); for (let i = 0; i < 400 && !log.includes('macOS') && !state.closed; i++) await new Promise(r => setTimeout(r, 10)); } };
}
// Everything a finished copy holds, with the folder itself: one that was removed, moved or made again is not the same.
const seal = folder => { const all = [fs.statSync(folder).ino]; const walk = dir => { for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1)) { const at = path.join(dir, entry.name); all.push(at); if (entry.isDirectory()) walk(at); else all.push(entry.isSymbolicLink() ? fs.readlinkSync(at) : fs.readFileSync(at, 'latin1')); } }; walk(folder); return all; };
test('a finished copy is never removed or moved, whatever happens after it, and every one stays named', async t => {
  let broken = null; const f = library(t, { files: files({ copyFile: async (from, to, mode) => { if (broken) await broken(); return fs.promises.copyFile(from, to, mode); } }) });
  const old = path.join(f.userData, 'update-snapshots', 'Before Barkdown 0.9.0 - 2026-12-01 1000'); fs.mkdirSync(old, { recursive: true }); fs.writeFileSync(path.join(old, 'manifest.json'), '{}'); fs.writeFileSync(path.join(f.userData, 'update-snapshot.json'), JSON.stringify({ version: 1, from: '0', to: '0.9.0', folder: old }));
  const sealed = new Map([[old, seal(old)]]), all = when => { for (const [folder, was] of sealed) { assert.ok(fs.existsSync(folder), `${when}: ${path.basename(folder)} is gone`); assert.deepEqual(seal(folder), was, when); } };
  // What an earlier build of this took as leave to clear away: the library answered, and its notes were counted.
  const fine = { works: true, notes: { profile: 'one', count: 3 } };
  for (let i = 1; i <= 10; i++) {
    fs.writeFileSync(path.join(f.profiles, 'profiles', i % 2 ? 'one' : 'two', 'workspace.json'), 'update ' + i); if (i === 5) fs.rmSync(path.join(f.database('two'), 'PG_VERSION')); // a profile nobody has open is damaged
    const marker = await f.copy.take({ from: '1.0.' + (i - 1), to: '1.0.' + i }, fine); all('update ' + i); sealed.set(marker.folder, seal(marker.folder));
    assert.deepEqual([marker.folder, ...marker.earlier.map(copy => copy.folder)], [...sealed.keys()].reverse(), 'all are named, newest first');
  }
  const last = f.copy.current(), stop = new AbortController();
  for (const [when, how, options] of [['the disk fills up', () => { throw Object.assign(new Error('full'), { code: 'ENOSPC' }); }, {}], ['a quit', () => stop.abort(), { signal: stop.signal }]]) { broken = how; await assert.rejects(f.copy.take({ from: '1.0.10', to: '1.0.11' }, { ...fine, ...options })); all(when); }
  broken = null; const name = path.join(f.userData, 'update-snapshot.json'); fs.renameSync(name, name + '.aside'); fs.mkdirSync(path.join(name, 'x'), { recursive: true });
  await assert.rejects(f.copy.take({ from: '1.0.10', to: '1.0.11' }, fine)); all('the record cannot be written'); fs.rmSync(name, { recursive: true }); fs.renameSync(name + '.aside', name);
  for (const folder of sealed.keys()) { fs.writeFileSync(path.join(f.userData, 'update-attempt.json'), JSON.stringify({ version: 1, from: '1', to: '2', partial: folder })); await f.copy.tidy(); } all('the next start');
  f.copy.failed('macOS did not accept the update.'); assert.deepEqual(f.copy.current(), last); assert.equal(f.kept().length, 11, 'and no half copy is left');
});
test('where Barkdown does not update itself, the export from before stays too, and both are named', async t => {
  const f = library(t), main = fs.readFileSync(new URL('../main/main.js', import.meta.url), 'utf8'), trashed = []; let n = 0;
  const context = { require, app: { getPath: () => f.userData }, updateCopy: f.copy, shell: { trashItem: async folder => { trashed.push(folder); } }, console: { error() {} }, readSettings: () => ({ barkpark: { local: { enabled: true } } }), profileService: { view: () => ({ profileId: 'one' }) },
    portable: { exportTo: async (_id, parent) => { const folder = path.join(parent, 'Before Barkdown export ' + ++n); fs.mkdirSync(folder, { recursive: true }); fs.writeFileSync(path.join(folder, 'manifest.json'), '{}'); return { folder }; } } };
  const from = main.indexOf('function updateSnapshots()'), exports = vm.runInNewContext(`${main.slice(from, main.indexOf('function installUpdates()', from))}\nupdateSnapshots()`, context);
  const copy = await go(f), first = await exports.take({ from: '1', to: '2' }), second = await exports.take({ from: '2', to: '3' });
  assert.deepEqual(trashed, []); assert.deepEqual([...second.earlier].map(item => item.folder), [first.folder, copy.folder]); assert.equal(f.kept().length, 3); assert.equal(f.copy.attempt().to, '1.0.1');
  assert.ok(!fs.readdirSync(f.userData).some(name => name.endsWith('.tmp'))); assert.match(main.slice(from, main.indexOf('function installUpdates()', from)), /updateCopy\.record\(/, 'the record is written whole or not at all');
});
test('a copy a person removed is no longer named; a record that names one that is not there falls back to the one before', async t => {
  const f = library(t), first = await go(f), second = await go(f), third = await go(f); fs.rmSync(second.folder, { recursive: true });
  assert.deepEqual((await go(f)).earlier.map(copy => copy.folder), [third.folder, first.folder]);
  fs.rmSync(f.copy.current().folder, { recursive: true }); assert.equal(f.copy.current().folder, third.folder);
});
test('a record that is damaged, or written by an older version, loses no copy and stops nothing', async t => {
  const f = library(t), first = await go(f), second = await go(f), name = path.join(f.userData, 'update-snapshot.json'), whole = JSON.parse(fs.readFileSync(name, 'utf8')), folder = path.join(f.userData, 'update-snapshots');
  const old = path.join(folder, 'Before Barkdown 9 - 2026-12-23 0800'); fs.mkdirSync(old); fs.writeFileSync(path.join(old, 'manifest.json'), '{}');
  for (const not of ['notes a person put here', 'Before Barkdown 8 - 2026-12-23 0700.partial']) fs.mkdirSync(path.join(folder, not)); fs.mkdirSync(path.join(folder, 'Before Barkdown 8 - 2026-12-23 0700.partial', 'profiles'));
  const made = [old, second.folder, first.folder];
  for (const text of ['', '{"version":1,"fol', '{"version":2}', 'null', ...[null, {}, 'x', [null, 3]].map(earlier => JSON.stringify({ ...whole, earlier })), JSON.stringify({ version: 1, from: '1', to: '9', folder: old })]) {
    fs.writeFileSync(name, text); const intact = text.includes(JSON.stringify(second.folder)); assert.equal(f.copy.current().folder, intact ? second.folder : old, text);
    const next = await go(f); assert.deepEqual(next.earlier.map(copy => copy.folder).sort(), [...made].sort(), text); assert.deepEqual(f.copy.current(), next); made.push(next.folder);
  }
  const last = f.copy.current(); assert.deepEqual([last.earlier.at(-1).folder, last.earlier.at(-1).to], [first.folder, '1.0.1'], 'newest first, and the version is read from the name');
});
test('from the press on: the good copy stays when the database is broken or its notes are gone', async t => {
  for (const [harm, broken] of [['global/pg_control', true], ['PG_VERSION', true], ['base/5/16384', false]]) {
    const p = pressed(t, { broken }), db = p.database('one'); fs.mkdirSync(path.join(db, 'base', '5'), { recursive: true }); fs.writeFileSync(path.join(db, 'global', 'pg_control'), 'x'.repeat(64)); fs.writeFileSync(path.join(db, 'base', '5', '16384'), 'the notes');
    const good = await go(p), was = seal(good.folder); if (harm.startsWith('base')) fs.truncateSync(path.join(db, harm)); else fs.rmSync(path.join(db, harm));
    await p.press(); assert.deepEqual(p.log, ['macOS'], 'the update itself goes on'); assert.deepEqual(seal(good.folder), was, harm); assert.deepEqual(p.copy.current().earlier.map(copy => copy.folder), [good.folder]);
  }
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
