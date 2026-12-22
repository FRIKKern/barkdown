// The order of a quit that installs an update (main/update-quit.js): copied, shut down, and only then given to macOS.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { createUpdateQuit } = createRequire(import.meta.url)('../main/update-quit');
const tick = () => new Promise(resolve => setImmediate(resolve));

// An application that quits as main.js does: before-quit, a shutdown that takes a while and may be refused, the end.
function fixture({ waiting = true, copy = async () => true, shutdown = async () => {}, now = () => 0 } = {}) {
  const log = [], state = { drained: false, draining: false, closed: false, handed: false, stop: null, reopen: null };
  const updates = { readyAtQuit: () => waiting, status: () => ({ phase: 'x' }), prepareInstall: async () => { log.push('copy'); return copy(); }, keep: () => log.push('keep'), handed: () => state.handed,
    handOver: ({ reopen, stopped }) => { log.push('macOS'); state.reopen = reopen; state.stop = how => { state.stop = null; stopped(how); }; }, reopenAfter: on => { state.reopen = on; }, giveUp: () => { log.push('give up'); state.stop?.({ handed: false }); } };
  const app = { quit() {
    if (state.closed) return;
    const event = { preventDefault() {} };
    if (quit.beforeQuit(event, { drained: state.drained, draining: state.draining })) { log.push('wait'); return; }
    if (state.drained) { state.closed = true; log.push('closed'); return; }
    if (state.draining) return;
    state.draining = true;
    shutdown().then(() => { log.push('shut down'); state.drained = true; if (!quit.drained()) app.quit(); }, () => { log.push('refused'); state.draining = false; quit.refused(); });
  } };
  const quit = createUpdateQuit({ app, updates: () => updates, ready: () => ({}), relaunch: () => log.push('opens again'), now });
  const mac = () => { state.handed = true; if (state.reopen) log.push('new version opens'); app.quit(); };
  return { log, state, app, quit, mac };
}
const settle = async () => { for (let i = 0; i < 5; i++) await tick(); };

test('a quit copies, shuts down, gives macOS the update and stays closed', async () => {
  const f = fixture(); f.app.quit(); await settle(); assert.deepEqual(f.log, ['copy', 'wait', 'shut down', 'macOS']); assert.equal(f.state.closed, false);
  f.mac(); assert.deepEqual(f.log.slice(4), ['closed']);
});
test('Restart now goes the same way and opens the new version', async () => {
  const f = fixture(); await f.quit.restart(); await settle(); assert.deepEqual(f.log, ['copy', 'shut down', 'macOS']); f.mac(); assert.deepEqual(f.log.slice(3), ['new version opens', 'closed']);
});
test('another quit while the copy is taken or macOS works waits, and changes nothing', async () => {
  const f = fixture(); f.app.quit(); f.app.quit(); await settle(); f.app.quit(); assert.equal(f.state.closed, false); assert.equal(f.log.at(-1), 'wait'); f.mac(); assert.equal(f.log.at(-1), 'closed'); assert.equal(f.log.filter(l => l === 'copy').length, 1);
});
test('refused or not answered: Restart now opens this version once, a quit only closes', async () => {
  const again = fixture(); await again.quit.restart(); await settle(); again.state.stop({ handed: false }); assert.deepEqual(again.log.slice(3), ['opens again', 'closed']);
  const quit = fixture(); quit.app.quit(); await settle(); quit.state.stop({ handed: false }); assert.equal(quit.log.at(-1), 'closed'); assert.ok(!quit.log.includes('opens again'));
  const late = fixture(); await late.quit.restart(); await settle(); late.state.stop({ handed: true }); assert.ok(!late.log.includes('opens again'), 'macOS has it: this version is not started beside the new one');
});
test('a refused shutdown leaves macOS with nothing and nothing closes later; the next quit tries again', async () => {
  let fail = true; const f = fixture({ shutdown: async () => { if (fail) throw new Error('not saved'); } });
  f.app.quit(); await settle(); assert.deepEqual(f.log, ['copy', 'wait', 'refused', 'keep']); assert.equal(f.quit.busy(), false); assert.equal(f.state.stop, null);
  fail = false; f.app.quit(); await settle(); assert.equal(f.log.at(-1), 'macOS');
});
test('a copy that is not taken: the quit goes on, Restart now stays open', async () => {
  const q = fixture({ copy: async () => false }); q.app.quit(); await settle(); assert.deepEqual(q.log, ['copy', 'wait', 'shut down', 'closed']);
  const r = fixture({ copy: async () => { throw new Error('x'); } }); await r.quit.restart(); await settle(); assert.deepEqual(r.log, ['copy']); assert.equal(r.quit.busy(), false);
});
test('a quit during Restart now is a quit', async () => {
  let done; const f = fixture({ copy: () => new Promise(resolve => { done = resolve; }) }); const pressed = f.quit.restart(); f.app.quit(); done(true); await pressed; await settle(); assert.equal(f.state.reopen, false);
});
test('opened again while it closes to update: it comes back, new or as before', async () => {
  const f = fixture(); assert.equal(f.quit.wake(), false, 'an ordinary click opens a window as always');
  f.app.quit(); await settle(); assert.equal(f.quit.wake(), true); f.mac(); assert.deepEqual(f.log.slice(-2), ['new version opens', 'closed']);
  const refused = fixture(); refused.app.quit(); await settle(); refused.quit.wake(); refused.state.stop({ handed: false }); assert.deepEqual(refused.log.slice(-2), ['opens again', 'closed']);
});
test('a Mac that shuts down waits for no update and starts none', async () => {
  const before = fixture(); before.quit.powerOff(); before.app.quit(); await settle(); assert.deepEqual(before.log, ['shut down', 'closed']);
  const during = fixture(); await during.quit.restart(); await settle(); during.quit.powerOff(); assert.deepEqual(during.log.slice(-2), ['give up', 'closed']); assert.ok(!during.log.includes('opens again'));
  let done; const copying = fixture({ copy: () => new Promise(resolve => { done = resolve; }) }); copying.app.quit(); copying.quit.powerOff(); done(true); await settle(); assert.ok(!copying.log.includes('macOS')); assert.equal(copying.log.at(-1), 'closed');
  let time = 0; const cancelled = fixture({ now: () => time }); cancelled.quit.powerOff(); time = 6 * 60 * 1000; cancelled.app.quit(); await settle(); assert.ok(cancelled.log.includes('macOS'), 'a shutdown the person cancelled is forgotten');
});
