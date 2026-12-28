// Quitting with project files that are not saved. Real: main.js's before-quit, both halves of the settlement, the
// question, the unsaved files and the file writes. Stand-ins: Electron's app, the window's messages and the dialog's answer.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { tempFolder } from './lib/temp-folder.mjs';
import { installQuitSettlement } from '../renderer/src/quit-settlement.js';
import { createUnsavedFiles } from '../renderer/src/unsaved-files.js';
const require = createRequire(new URL('../main/main.js', import.meta.url)), files = require('./files');
const main = fs.readFileSync(new URL('../main/main.js', import.meta.url), 'utf8');

function fixture(answers, { write = files.write, check = null, shutdown = async () => {} } = {}) {
  const root = tempFolder('bd-quit-files-'), buffers = new Map(), asked = [], stops = [], body = { inert: false }, surface = { inert: false, ownerDocument: { body } };
  const open = (name, saved, draft) => { fs.writeFileSync(path.join(root, name), saved); const b = { saved, draft, mtime: fs.statSync(path.join(root, name)).mtimeMs }; buffers.set(`${root}::${name}`, b); return b; };
  const disk = name => fs.readFileSync(path.join(root, name), 'utf8');
  let handler, settle, release, closed = false, shown = 0; const log = [], part = (from, to) => { const i = main.indexOf(from), j = main.indexOf(to, i); assert.ok(i >= 0 && j > i, from); return main.slice(i, j); };
  const app = { on(name, fn) { if (name === 'before-quit') handler = fn; }, relaunch() {}, quit() { let held = false; handler({ preventDefault() { held = true; } }); if (!held) closed = true; } };
  const win = { isDestroyed: () => false, webContents: { isDestroyed: () => false, send(channel, id, choice) { queueMicrotask(() => channel === 'app:settle' ? settle(id, structuredClone(choice ?? null)) : release(id)); } } };
  const context = vm.createContext({ require, app, win, bootBusy: false, browserSessions: new Map([['web', {}]]), session: { fromPartition: () => ({ cookies: { flushStore: async () => { log.push('cookies'); } } }) }, terminal: { shutdown: async () => { stops.push('terminal'); await shutdown(); } }, providerLogin: null, goalService: null, profileService: null, profilePool: null, localRuntime: null, agent: {}, relaunchArgs: () => [],
    updateReady: null, syncServices: new Map([['p', { stop: () => log.push('sync stops') }]]), syncService: () => ({ resume: () => log.push('sync goes on') }), updateCopy: { take: async () => log.push('copy'), failed() {} },
    updates: { status: () => ({ version: '1', latest: '2' }), begin() {}, refuse: why => log.push('refuse ' + why), handed: () => false, reopenAfter() {}, handOver: () => log.push('macOS') },
    dialog: { showMessageBox: async (_w, box) => { asked.push(box); await new Promise(resolve => setTimeout(resolve, 5)); assert.equal(body.inert, false, 'the window is let go while it asks'); const next = answers.shift(); assert.ok(next, 'asked more often than expected: ' + box.message); return { response: box.buttons.indexOf(typeof next === 'function' ? await next() : next) }; } }, console: { error() {} }, setTimeout, clearTimeout });
  installQuitSettlement({ api: { app: { onSettle: fn => { settle = fn; }, onSettleRelease: fn => { release = fn; }, settled: async (id, result) => { context.answer = [id, structuredClone(result)]; vm.runInContext('quitSettlement.reply(answer[0], answer[1])', context); } } },
    root: surface, state: { loaded: true, profileId: 'p', generation: 'g' }, controllers: new Map(), savePositions() {}, save: { settle: async () => ({ assertCurrent: () => true }) }, unsavedFiles: createUnsavedFiles({ buffers, write: async (...args) => write(...args), saved: () => { shown++; } }) });
  vm.runInContext(part('const updateRestart = ', '// Where Barkdown does not update itself') + part('let localQuitDone = false', "app.on('will-quit'"), context);
  context.checked = async () => { if (check) await check(); }; vm.runInContext("updateReady = require('./update-ready').createUpdateReady({ profileId: () => 'p', paused: () => false, working: () => null, settlement: quitSettlement, check: () => checked() })", context);
  const quit = async () => { const before = asked.length; app.quit(); for (let i = 0; i < 300 && !closed && (asked.length === before || body.inert || vm.runInContext('localQuitting', context)); i++) await new Promise(resolve => setTimeout(resolve, 10)); return closed; };
  return { root, buffers, open, disk, asked, stops, quit, body, log, shown: () => shown, press: () => vm.runInContext('updateRestart.restart()', context), busy: () => vm.runInContext('updateRestart.busy()', context) };
}
test('nothing unsaved: the quit asks nothing', async () => {
  const f = fixture([]); f.open('a.js', 'same', 'same'); assert.equal(await f.quit(), true); assert.equal(f.asked.length, 0);
});
test('Save writes every file, in every folder, and closes', async () => {
  const f = fixture(['Save']); f.open('a.js', 'old', 'new a'); f.open('b.js', 'old', 'new b'); f.open('c.js', 'old', 'old');
  assert.equal(await f.quit(), true); assert.deepEqual([f.disk('a.js'), f.disk('b.js'), f.disk('c.js')], ['new a', 'new b', 'old']);
  assert.equal(f.asked.length, 1); assert.match(f.asked[0].message, /Save 2 project files/); assert.match(f.asked[0].detail, /a\.js[\s\S]*b\.js/); assert.doesNotMatch(f.asked[0].detail, /c\.js/); assert.ok(!f.asked[0].detail.includes(f.root), 'no full path');
});
test('Cancel keeps Barkdown open with the edits, stops nothing, says nothing more, and it can be quit again', async () => {
  const f = fixture(['Cancel', 'Don’t Save']), b = f.open('a.js', 'old', 'new'); assert.equal(await f.quit(), false);
  assert.deepEqual([b.draft, f.disk('a.js'), f.body.inert, f.stops.length, f.asked.length], ['new', 'old', false, 0, 1]); assert.equal(f.asked[0].cancelId, f.asked[0].buttons.indexOf('Cancel'));
  assert.equal(await f.quit(), true, 'the second time without saving'); assert.equal(f.disk('a.js'), 'old');
});
test('a file that changed or went away on disk is never replaced on the way out', async () => {
  for (const [harm, words, check] of [[file => { fs.writeFileSync(file, 'someone else'); fs.utimesSync(file, 1, 1); }, /changed on disk/, f => assert.equal(f.disk('a.js'), 'someone else')], [file => fs.rmSync(file), /was removed from disk/, f => assert.ok(!fs.existsSync(path.join(f.root, 'a.js')))]]) {
    const f = fixture(['Save', 'Cancel']), b = f.open('a.js', 'old', 'mine'), other = f.open('b.js', 'old', 'saved'); harm(path.join(f.root, 'a.js'));
    assert.equal(await f.quit(), false); check(f); assert.equal(b.draft, 'mine'); assert.ok(b.disk, 'the editor shows the choice'); assert.match(f.asked[1].detail, words); assert.match(f.asked[1].message, /a\.js/);
    assert.deepEqual([other.saved, f.disk('b.js')], ['saved', 'saved']); assert.equal(f.shown(), 1, 'the window shows what was saved');
  }
});
test('a save that fails says why and asks again', async () => {
  const f = fixture(['Save', 'Don’t Save'], { write: () => { throw new Error('[EACCES] permission denied'); } }); f.open('a.js', 'old', 'new'); assert.equal(await f.quit(), true); assert.match(f.asked[1].detail, /a\.js could not be saved: permission denied\./);
});
test('Don’t Save covers only the files that were named', async () => {
  let f; f = fixture([() => { f.open('late.js', 'old', 'new'); return 'Don’t Save'; }, 'Save']); f.open('a.js', 'old', 'new'); assert.equal(await f.quit(), true); assert.match(f.asked[1].message, /late\.js/); assert.deepEqual([f.disk('a.js'), f.disk('late.js')], ['old', 'new']);
});
test('a save under way is waited for', async () => {
  const f = fixture([]), b = f.open('a.js', 'old', 'new'); b.saving = true; setTimeout(() => { b.saved = b.draft; b.saving = false; }, 100); assert.equal(await f.quit(), true); assert.equal(f.asked.length, 0);
});
test('Restart now, a file edited after the last check, Cancel: everything is let go, and the next quit only closes', async () => {
  let f; f = fixture(['Cancel', 'Don’t Save'], { check: () => { f.open('a.js', 'old', 'new'); } }); await f.press(); for (let i = 0; i < 300 && (f.asked.length < 1 || f.busy() || f.body.inert); i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(f.busy(), false); assert.equal(f.body.inert, false); assert.equal(f.asked.length, 1, 'a cancelled quit is not an error'); assert.deepEqual(f.log, ['cookies', 'sync stops', 'refuse null', 'sync goes on'], 'and Settings does not say that Barkdown could not close');
  f.log.length = 0; assert.equal(await f.quit(), true); assert.deepEqual(f.log, ['cookies'], 'no copy and nothing to macOS; sign-ins made since are written');
});
test('after a quit that was cancelled or failed, the next one writes the sign-ins again', async () => {
  const f = fixture(['Cancel', 'Don’t Save']); f.open('a.js', 'old', 'new'); await f.quit(); await f.quit(); assert.equal(f.log.filter(line => line === 'cookies').length, 2);
  let fail = true; const g = fixture([() => 'Keep open'], { shutdown: async () => { if (fail) throw new Error('still running'); } }); assert.equal(await g.quit(), false); fail = false; assert.equal(await g.quit(), true); assert.equal(g.log.filter(line => line === 'cookies').length, 2);
});
test('Save says why when the file already waits for an answer in the window, or an earlier save hangs', async () => {
  for (const [asking, words] of [[true, /already asking about .*a\.js in the window/], [false, /earlier save of .*a\.js has not finished/]]) {
    const f = fixture(['Save', 'Cancel']), b = f.open('a.js', 'old', 'new'); Object.assign(b, { saving: true, asking }); assert.equal(await f.quit(), false); assert.match(f.asked[1].detail, words); assert.equal(f.disk('a.js'), 'old');
  }
});
test('a reason that carries a path shows only its last part', async () => {
  const f = fixture(['Save', 'Cancel']); f.open('a.js', 'old', 'new'); fs.renameSync(f.root, f.root + '-gone'); assert.equal(await f.quit(), false); assert.match(f.asked[1].detail, /a\.js could not be saved/); assert.ok(!f.asked[1].detail.includes(path.dirname(f.root)), f.asked[1].detail);
});
