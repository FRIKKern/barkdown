// The copy before an update (main/update-snapshots.js) and the conditions for taking it (main/update-ready.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fixtureFolder } from './lib/fixture-folder.mjs';
const require = createRequire(import.meta.url);
const { createUpdateSnapshots } = require('../main/update-snapshots');
const { createUpdateReady } = require('../main/update-ready');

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
  const calls = [], preparation = { prepare: async () => { calls.push('prepare'); }, inspect: () => ({ phase: 'prepared' }), abort: async () => { calls.push('abort'); } };
  const update = createUpdateReady({ profileId: () => 'p1', localEnabled: () => true, paused: () => false, working: () => null, check: async () => { calls.push('check'); },
    settlement: { settle: async () => { calls.push('settle'); return over.notes || []; }, release: () => calls.push('release') }, preparation: () => preparation, take: async () => { calls.push('take'); return 'marker'; }, said: () => calls.push('said'), ...over });
  return { calls, update };
}
test('ready settles the notes, lets the window go and asks it once more', async () => {
  const f = readiness({ notes: [{ saved: true }] }); await f.update.ready(); assert.deepEqual(f.calls, ['settle', 'release', 'check']);
  assert.equal(await f.update.take({}), 'marker'); assert.deepEqual(f.calls.slice(3), ['prepare', 'take', 'said']);
});
test('an update waits for an assistant, a paused library and anything not saved', async () => {
  for (const [over, reason, calls] of [
    [{ working: () => 'An assistant is still working.' }, /still working/, []], [{ paused: () => true }, /paused/, []],
    [{ notes: [{ saved: true }, { saved: false, kept: true }] }, /not saved yet/, ['settle', 'release']],
    [{ check: async () => { throw new Error('Save your project file buffers first.'); } }, /project file/, ['settle', 'release']],
  ]) { const f = readiness(over); await assert.rejects(f.update.ready(), reason); assert.deepEqual(f.calls, calls); }
});
test('a copy that does not start releases the prepared profile; without a local library nothing is prepared', async () => {
  const f = readiness({ take: async () => { throw new Error('disk full'); } });
  await assert.rejects(f.update.take({}), /disk full/); assert.deepEqual(f.calls, ['prepare', 'abort']);
  const cloud = readiness({ localEnabled: () => false }); await cloud.update.take({}); assert.deepEqual(cloud.calls, ['take']);
});
