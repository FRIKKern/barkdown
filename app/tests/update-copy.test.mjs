// The copy before an update (main/update-snapshots.js) and the conditions for taking it (main/update-ready.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fixtureFolder } from './lib/fixture-folder.mjs';
const require = createRequire(import.meta.url);
const { createUpdateSnapshots } = require('../main/update-snapshots');
const { createUpdateReady, createWorking } = require('../main/update-ready');
const nodeFs = require('node:fs');

function library({ local = false } = {}) {
  const root = fixtureFolder('bd-update-copy-'), userData = path.join(root, 'app'), storeDir = path.join(userData, 'profile-data', 'p1'), trashed = [], exports = [];
  fs.mkdirSync(path.join(storeDir, 'documents'), { recursive: true });
  fs.writeFileSync(path.join(storeDir, 'workspace.json'), '{"chats":1}'); fs.writeFileSync(path.join(storeDir, 'documents', 'note.md'), 'Rhubarb');
  let clock = 0;
  const portable = { exportTo: async (id, parent, { name }) => { const folder = path.join(parent, name); fs.mkdirSync(folder, { recursive: true }); fs.writeFileSync(path.join(folder, 'manifest.json'), '{}'); exports.push(id); return { folder }; } };
  const snapshots = createUpdateSnapshots({ userData: () => userData, localEnabled: () => local, portable: () => portable, profileId: () => 'p1', storeDir: () => storeDir,
    trash: async folder => { trashed.push(folder); fs.rmSync(folder, { recursive: true }); }, now: () => new Date(Date.UTC(2026, 11, 22, 10, 0, clock++)).toISOString() });
  return { root, storeDir, snapshots, trashed, exports };
}
test('without a local library the whole profile folder is copied, and one copy is kept', async () => {
  const f = library();
  try {
    assert.equal(f.snapshots.current(), null);
    const first = await f.snapshots.take({ from: '1.0.0', to: '1.0.1' });
    assert.equal(first.kind, 'files'); assert.deepEqual(f.snapshots.current(), first);
    assert.equal(fs.readFileSync(path.join(first.folder, 'documents', 'note.md'), 'utf8'), 'Rhubarb');
    fs.writeFileSync(path.join(f.storeDir, 'workspace.json'), 'changed later');
    assert.equal(fs.readFileSync(path.join(first.folder, 'workspace.json'), 'utf8'), '{"chats":1}');
    const second = await f.snapshots.take({ from: '1.0.1', to: '1.0.2' });
    assert.deepEqual(f.trashed, [first.folder]); assert.deepEqual(f.snapshots.current(), second);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});
test('a copy that fails leaves the earlier one and its marker', async () => {
  const f = library();
  try {
    const first = await f.snapshots.take({ from: '1.0.0', to: '1.0.1' });
    fs.renameSync(f.storeDir, f.storeDir + '-away');
    await assert.rejects(f.snapshots.take({ from: '1.0.1', to: '1.0.2' }));
    assert.deepEqual(f.snapshots.current(), first); assert.deepEqual(f.trashed, []);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});
test('a local library is exported', async () => {
  const f = library({ local: true });
  try { const m = await f.snapshots.take({ from: '1.0.0', to: '1.0.1' }); assert.equal(m.kind, 'export'); assert.deepEqual(f.exports, ['p1']); assert.deepEqual(f.snapshots.current(), m); }
  finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

function readiness(over = {}) {
  const calls = [], open = { id: 'p1' }, preparation = { prepare: async () => { calls.push('prepare'); }, inspect: () => ({ phase: 'prepared' }), abort: async () => { calls.push('abort'); } };
  const update = createUpdateReady({ profileId: () => open.id, localEnabled: () => true, paused: () => false, working: () => null, check: async () => { calls.push('check'); },
    settlement: { settle: async () => { calls.push('settle'); return over.notes || []; }, release: () => calls.push('release') }, preparation: () => preparation, take: async (_versions, id) => { calls.push('take ' + id); return 'marker'; }, holdSync: () => { calls.push('hold'); return () => calls.push('sync again'); }, said: () => calls.push('said'), ...over });
  return { calls, update, open };
}
test('ready settles the notes, lets the window go and asks it once more', async () => {
  const f = readiness({ notes: [{ saved: true }] }); await f.update.ready(); assert.deepEqual(f.calls, ['settle', 'release', 'check']);
  assert.equal(await f.update.take({}), 'marker'); assert.deepEqual(f.calls.slice(3), ['hold', 'prepare', 'take p1', 'said']);
});
test('an update waits for an assistant, a paused library and anything not saved', async () => {
  for (const [over, reason, calls] of [
    [{ working: () => 'An assistant is still working.' }, /still working/, []], [{ paused: () => true }, /paused/, []],
    [{ notes: [{ saved: true }, { saved: false, kept: true }] }, /not saved yet/, ['settle', 'release']],
    [{ check: async () => { throw new Error('Save your project file buffers first.'); } }, /project file/, ['settle', 'release']],
  ]) { const f = readiness(over); await assert.rejects(f.update.ready(), reason); assert.deepEqual(f.calls, calls); }
});
test('a copy that does not start releases the prepared profile; without a local library nothing is prepared', async () => {
  const f = readiness({ take: async () => { throw new Error('disk full'); } }); await f.update.ready(); f.calls.length = 0;
  await assert.rejects(f.update.take({}), /disk full/); assert.deepEqual(f.calls, ['hold', 'prepare', 'sync again', 'abort']);
  const cloud = readiness({ localEnabled: () => false }); await cloud.update.ready(); cloud.calls.length = 0; await cloud.update.take({}); assert.deepEqual(cloud.calls, ['hold', 'take p1']);
});
test('the profile that is copied is the one that was checked', async () => {
  const f = readiness(); await f.update.ready(); f.open.id = 'p2'; f.calls.length = 0;
  await assert.rejects(f.update.take({}), /Another profile was opened/); assert.deepEqual(f.calls, ['hold', 'sync again']);
  await assert.rejects(readiness().update.take({}), /Another profile/, 'nothing is copied that was not checked');
  const during = readiness({ check: async () => { during.open.id = 'p2'; } }); await assert.rejects(during.update.ready(), /Another profile/);
});
test('work that starts between the check and the copy stops the copy', async () => {
  let work = null; const f = readiness({ working: () => work }); await f.update.ready(); work = 'Cloud sync is running.'; f.calls.length = 0;
  await assert.rejects(f.update.take({}), /Cloud sync/); assert.deepEqual(f.calls, ['hold', 'sync again']);
});
test('anything running in any profile is named in one sentence', () => {
  const idle = { runs: new Map(), profiles: { working: () => false, view: () => ({ profileId: 'B' }), workspaces: { load: () => ({}) } }, goals: { working: () => false }, syncs: () => [{ busy: () => false }], importing: () => false };
  assert.equal(createWorking(idle)(), null);
  for (const [over, words] of [[{ runs: new Map([['r', {}]]) }, 'An assistant is still working.'], [{ profiles: { ...idle.profiles, working: () => true } }, 'An assistant is still working.'], [{ goals: { working: () => true } }, 'A goal is running.'],
    [{ syncs: () => [{ busy: () => false }, { busy: () => true }] }, 'Cloud sync is running.'], [{ importing: () => true }, 'A Markdown import is running.'],
    [{ profiles: { ...idle.profiles, workspaces: { load: () => ({ ownership: { attempts: { a: { driverFinished: false } } } }) } } }, 'An interrupted answer needs review first.']]) assert.equal(createWorking({ ...idle, ...over })(), words);
});
test('a full disk leaves nothing half copied', async () => {
  const f = library(), copy = nodeFs.cpSync;
  try {
    const first = await f.snapshots.take({ from: '1.0.0', to: '1.0.1' });
    const other = path.join(f.root, 'app', 'update-snapshots', 'someone else.partial'); fs.mkdirSync(other);
    nodeFs.cpSync = (_from, to) => { fs.mkdirSync(to); fs.writeFileSync(path.join(to, 'half'), ''); throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }); };
    await assert.rejects(f.snapshots.take({ from: '1.0.1', to: '1.0.2' }), /ENOSPC/);
    assert.deepEqual(fs.readdirSync(path.dirname(other)).sort(), [path.basename(first.folder), 'someone else.partial']); assert.deepEqual(f.snapshots.current(), first);
  } finally { nodeFs.cpSync = copy; fs.rmSync(f.root, { recursive: true, force: true }); }
});
test('a marker that cannot be written keeps the earlier copy and its marker', async () => {
  const f = library(), write = nodeFs.writeFileSync;
  try {
    const first = await f.snapshots.take({ from: '1.0.0', to: '1.0.1' });
    nodeFs.writeFileSync = () => { throw new Error('ENOSPC'); };
    await assert.rejects(f.snapshots.take({ from: '1.0.1', to: '1.0.2' }), /ENOSPC/); nodeFs.writeFileSync = write;
    assert.deepEqual(f.snapshots.current(), first); assert.deepEqual(f.trashed, []); assert.deepEqual(fs.readdirSync(path.dirname(first.folder)), [path.basename(first.folder)]);
    assert.equal(f.snapshots.tried().tried, true); assert.equal(f.snapshots.current().tried, true);
  } finally { nodeFs.writeFileSync = write; fs.rmSync(f.root, { recursive: true, force: true }); }
});
