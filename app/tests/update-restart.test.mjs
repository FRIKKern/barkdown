// Restart now (main/update-restart.js): saved, shut down, copied, given to macOS, opened again. No other quit touches it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../main/main.js', import.meta.url));
const { createUpdateRestart } = require('./update-restart');
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve)); };

// An application that quits as main.js does: before-quit, a shutdown that takes a while and may be refused, the end.
function fixture({ ready = async () => {}, take = async () => {}, shutdown = async () => {} } = {}) {
  const log = [], state = { drained: false, draining: false, closed: false, handed: false, stop: null, reopen: null };
  const updates = { status: () => ({ version: '1', latest: '2' }), begin: () => log.push('says so'), refuse: why => log.push('refuse ' + why), handed: () => state.handed, reopenAfter: on => { state.reopen = on; },
    handOver: ({ reopen, stopped }) => { log.push('macOS'); state.reopen = reopen; state.stop = stopped; }, giveUp: reason => state.stop({ reason, handed: false }) };
  const app = { quit() {
    if (state.closed) return;
    if (restart.beforeQuit({ preventDefault() {} }, { drained: state.drained, draining: state.draining })) { log.push('wait'); return; }
    if (state.drained) { state.closed = true; log.push('closed'); return; }
    if (state.draining) return;
    state.draining = true;
    shutdown().then(() => { log.push('shut down'); state.drained = true; if (!restart.drained()) app.quit(); }, () => { log.push('stays open'); state.draining = false; restart.refused(); });
  } };
  const copy = { take: async (versions, options) => { log.push('copy'); await take(versions, options); }, failed: why => log.push('why: ' + why) };
  const restart = createUpdateRestart({ app, updates: () => updates, ready, copy, hold: () => { log.push('sync held'); return () => log.push('sync again'); }, relaunch: () => log.push('opens again'), log() {}, pause: async () => {} });
  return { log, state, app, restart, mac: () => { state.handed = true; log.push(state.reopen ? 'new version opens' : 'installed'); app.quit(); } };
}
const cancellable = () => { let started; const running = new Promise(resolve => { started = resolve; }); return { running, take: (_v, { signal }) => new Promise((_resolve, reject) => { started(); signal.addEventListener('abort', () => reject(new Error('Barkdown was closed before it was done.'))); }) }; };

test('an ordinary quit has nothing to do with an update', async () => {
  const f = fixture(); f.app.quit(); await settle(); assert.deepEqual(f.log, ['shut down', 'closed']);
});
test('Restart now: everything is shut down before the copy, and the copy is done before macOS gets anything', async () => {
  const f = fixture(); await f.restart.restart(); await settle(); assert.deepEqual(f.log, ['says so', 'sync held', 'shut down', 'copy', 'macOS']); f.mac(); assert.deepEqual(f.log.slice(5), ['new version opens', 'closed']);
});
test('nothing is waited for between the last check of what runs and the shutdown', async () => {
  const f = fixture({ ready: async () => { setImmediate(() => f.log.push('time for new work')); } }); await f.restart.restart(); await settle(); assert.ok(f.log.indexOf('sync held') < f.log.indexOf('time for new work'), String(f.log));
});
test('something unsaved or running: the application stays open and says why', async () => {
  const f = fixture({ ready: async () => { throw new Error('Cloud sync is running.'); } }); await f.restart.restart(); await settle();
  assert.deepEqual(f.log, ['says so', 'refuse Cloud sync is running. Nothing was installed.']); assert.equal(f.restart.busy(), false);
});
test('a shutdown that is refused copies nothing, gives macOS nothing and can be tried again', async () => {
  let fail = true; const f = fixture({ shutdown: async () => { if (fail) throw new Error('still running'); } }); await f.restart.restart(); await settle();
  assert.deepEqual(f.log.slice(1), ['sync held', 'stays open', 'refuse Barkdown could not close completely. Nothing was installed.', 'sync again']);
  fail = false; await f.restart.restart(); await settle(); assert.equal(f.log.at(-1), 'macOS');
});
test('a copy that fails, a refusal and silence: this version opens again, once, with the reason kept', async () => {
  const f = fixture({ take: async () => { throw new Error('There is not enough free space.'); } }); await f.restart.restart(); await settle(); assert.deepEqual(f.log.slice(3), ['copy', 'why: There is not enough free space.', 'opens again', 'closed']);
  const m = fixture(); await m.restart.restart(); await settle(); m.state.stop({ reason: 'macOS did not answer in time.', handed: false }); m.state.stop({ reason: 'again', handed: false });
  assert.deepEqual(m.log.slice(4), ['macOS', 'why: macOS did not answer in time.', 'opens again', 'closed']);
  const late = fixture(); await late.restart.restart(); await settle(); late.state.stop({ reason: 'x', handed: true }); assert.ok(!late.log.includes('opens again'), 'macOS has it: this version is not started beside the new one');
});
test('a quit gives it up and Barkdown stays closed, at every step', async () => {
  let answer; const asking = fixture({ ready: () => new Promise(resolve => { answer = resolve; }) }); const pressed = asking.restart.restart(); await settle(); asking.app.quit(); answer(); await pressed; await settle(); assert.deepEqual(asking.log, ['says so', 'shut down', 'closed']);
  let done; const closing = fixture({ shutdown: () => new Promise(resolve => { done = resolve; }) }); await closing.restart.restart(); closing.app.quit(); done(); await settle(); assert.deepEqual(closing.log.slice(2), ['shut down', 'closed']);
  const c = cancellable(), copying = fixture({ take: c.take }); await copying.restart.restart(); await c.running; copying.app.quit(); await settle(); assert.deepEqual(copying.log.slice(3), ['copy', 'wait', 'why: Barkdown was closed before it was done.', 'closed']);
  const handing = fixture(); await handing.restart.restart(); await settle(); handing.app.quit(); assert.equal(handing.log.at(-1), 'wait'); handing.mac(); assert.deepEqual(handing.log.slice(-2), ['installed', 'closed']);
});
test('a quit while it asks, whose shutdown is refused, leaves the application as it was', async () => {
  let answer; const f = fixture({ ready: () => new Promise(resolve => { answer = resolve; }), shutdown: async () => { throw new Error('not saved'); } }); const pressed = f.restart.restart(); await settle(); f.app.quit(); answer(); await pressed; await settle();
  assert.equal(f.log.at(-1), 'refuse null'); assert.equal(f.restart.busy(), false);
});
test('a Mac that shuts down waits for nothing', async () => {
  const c = cancellable(), copying = fixture({ take: c.take }); await copying.restart.restart(); await c.running; copying.restart.powerOff(); await settle(); assert.equal(copying.log.at(-1), 'closed'); assert.ok(!copying.log.includes('macOS') && !copying.log.includes('opens again'));
  const handing = fixture(); await handing.restart.restart(); await settle(); handing.restart.powerOff(); assert.deepEqual(handing.log.slice(-2), ['why: The Mac was shutting down.', 'closed']);
  const none = fixture(); none.restart.powerOff(); await none.restart.restart(); await settle(); assert.equal(none.log.at(-1), 'macOS', 'a shutdown that was cancelled is forgotten');
});
test('opened again on the way: it comes back, also after a quit gave it up', async () => {
  const idle = fixture(); assert.equal(idle.restart.wake(), false, 'an ordinary click opens a window as always');
  const c = cancellable(), f = fixture({ take: c.take }); await f.restart.restart(); await c.running; assert.equal(f.restart.wake(), true); f.app.quit(); assert.equal(f.restart.wake(), true); await settle(); assert.deepEqual(f.log.slice(-2), ['opens again', 'closed']);
  const handing = fixture(); await handing.restart.restart(); await settle(); handing.app.quit(); handing.restart.wake(); handing.mac(); assert.equal(handing.log.at(-2), 'new version opens');
});

// The real thing from main.js: its before-quit, its wiring of Restart now, the real settlement and the real question.
function real({ answers = 400, cookies = true, flush = null, working = () => null } = {}) {
  const main = fs.readFileSync(new URL('../main/main.js', import.meta.url), 'utf8'), log = [], part = (from, to) => { const i = main.indexOf(from), j = main.indexOf(to, i); assert.ok(i >= 0 && j > i, from); return main.slice(i, j); };
  let handler; const state = { closed: false };
  const app = { on(name, fn) { if (name === 'before-quit') handler = fn; }, relaunch() { log.push('opens again'); }, quit() { let held = false; handler({ preventDefault() { held = true; } }); if (!held) state.closed = true; } };
  const win = { isDestroyed: () => false, webContents: { isDestroyed: () => false, send(channel, id) { if (channel === 'app:settle') log.window?.('asked to save'); if (channel === 'app:settle') setTimeout(() => vm.runInContext(`quitSettlement.reply(${JSON.stringify(id)}, [{ saved: true }])`, context), answers); } } };
  const context = vm.createContext({ require, app, win, bootBusy: false, updateReady: null, browserSessions: new Map(flush ? [['persist:web', {}]] : []), session: { fromPartition: () => ({ cookies: { flushStore: async () => { await flush(); log.window?.('cookies written'); } } }) }, working, relaunchArgs: () => [], agent: {}, terminal: { shutdown: async () => {} }, providerLogin: null, goalService: null, profileService: null, profilePool: null, localRuntime: null, localStartupError: null, profileConnection: null, syncServices: new Map(), syncService: () => null, readSettings: () => ({ barkpark: {} }),
    updates: { status: () => ({ version: '1', latest: '2' }), begin() {}, refuse: why => log.push('refuse ' + why), handed: () => false, reopenAfter() {}, handOver: () => log.push('macOS') }, updateCopy: { take: async () => log.push('copy'), failed() {} }, dialog: { showMessageBox: async (_w, box) => log.push('DIALOG ' + box.title) }, console: { error() {} }, setTimeout, clearTimeout });
  vm.runInContext(part('function localStatus()', '\n') + '\n' + part('const updateRestart = ', '// Where Barkdown does not update itself') + part('let localQuitDone = false', "app.on('will-quit'") + `\ncookiesFlushed = ${cookies};
    updateReady = require('./update-ready').createUpdateReady({ profileId: () => 'p', paused: () => false, working, settlement: quitSettlement, check: async () => {} });`, context);
  return { log, state, app, press: () => vm.runInContext('updateRestart.restart()', context), powerOff: () => vm.runInContext('updateRestart.powerOff()', context) };
}
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
test('a quit or a shutdown right after Restart now closes at the first try, while the window is still being asked', async () => {
  for (const [at, power, cookies] of [[50, false, true], [400, false, true], [400, true, true], [50, true, true], [400, false, false]]) {
    const f = real({ cookies }), name = `${at} ms, ${power ? 'shutdown' : 'quit'}${cookies ? '' : ', cookies first'}`; void f.press(); await pause(at); if (power) f.powerOff(); f.app.quit(); for (let i = 0; i < 200 && !f.state.closed; i++) await pause(10);
    assert.equal(f.state.closed, true, name); assert.ok(!f.log.some(line => /DIALOG|opens again|macOS/.test(line)), name + ': ' + f.log);
  }
  const f = real(); void f.press(); for (let i = 0; i < 300 && !f.log.includes('macOS'); i++) await pause(10); assert.deepEqual(f.log, ['copy', 'macOS'], 'without a quit it goes on as before');
});
test('cookies are written before the last check, so words written after it are never closed over', async () => {
  const steps = []; let asked = 0; const f = real({ answers: 5, cookies: false, flush: () => pause(60), working: () => { asked++; steps.push('checked'); setImmediate(() => steps.push('time for new words')); return null; } }); f.log.window = step => steps.push(step);
  void f.press(); for (let i = 0; i < 300 && !f.log.includes('macOS'); i++) await pause(10); assert.deepEqual(f.log.slice(), ['copy', 'macOS']);
  const last = steps.lastIndexOf('checked'); assert.equal(asked, 2); assert.equal(steps[last + 1], 'asked to save', steps.join(', ')); assert.equal(steps.filter(step => step === 'cookies written').length, 1);
  // Refused: the application stays open, and the quit that comes later writes the cookies again.
  steps.length = 0; const g = real({ answers: 5, cookies: false, flush: () => pause(5), working: () => 'A goal is running.' }); g.log.window = step => steps.push(step);
  await g.press(); assert.match(g.log[0], /A goal is running/); g.app.quit(); for (let i = 0; i < 200 && !g.state.closed; i++) await pause(10); assert.equal(steps.filter(step => step === 'cookies written').length, 2);
});
test('a shutdown of the Mac that is cancelled leaves an application that can be used and asked again', async () => {
  const f = real(); const pressed = f.press(); await pause(400); f.powerOff(); await pressed; assert.deepEqual(f.log, ['refuse null']); void f.press(); for (let i = 0; i < 300 && !f.log.includes('macOS'); i++) await pause(10); assert.equal(f.log.at(-1), 'macOS');
});
