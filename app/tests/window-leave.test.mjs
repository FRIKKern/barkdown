// Closing the window on a Mac and View > Reload, with project files that are not saved. Real: main.js's window close
// handler, its Reload item, its quit part, both halves of the settlement, the question and the file writes.
// Stand-ins: Electron's app, the window with its messages, and the dialog's answers.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { tempFolder } from './lib/temp-folder.mjs';
import { installQuitSettlement } from '../renderer/src/quit-settlement.js';
import { createUnsavedFiles } from '../renderer/src/unsaved-files.js';
const require = createRequire(new URL('../main/main.js', import.meta.url)), files = require('./files');
const main = fs.readFileSync(new URL('../main/main.js', import.meta.url), 'utf8');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms)), part = (from, to) => { const i = main.indexOf(from), j = main.indexOf(to, i + 1); assert.ok(i >= 0 && j > i, from); return main.slice(i, j); };

function fixture(answers, { note = null, platform = 'darwin', crashed = false, loads = 'did-finish-load', flush = null } = {}) {
  const root = tempFolder('bd-window-leave-'), buffers = new Map(), asked = [], log = []; let page = null, handler = null, close = null;
  const open = (name, draft) => { fs.writeFileSync(path.join(root, name), 'old'); const b = { saved: 'old', draft, mtime: fs.statSync(path.join(root, name)).mtimeMs }; buffers.set(`${root}::${name}`, b); return b; };
  // A page: loading it anew drops what it held, as the real one does.
  const load = () => { const body = { inert: false }; page = { body }; const surface = { inert: false, ownerDocument: { body } };
    installQuitSettlement({ api: { app: { onSettle: fn => { page.settle = fn; }, onSettleRelease: fn => { page.release = fn; }, settled: async (id, result) => { context.answer = [id, structuredClone(result)]; vm.runInContext('quitSettlement.reply(answer[0], answer[1])', context); } } },
      root: surface, state: { loaded: true, profileId: 'p', generation: 'g' }, controllers: new Map(note ? [['n', { settle: note }]] : []), savePositions() {}, save: { settle: async () => ({ assertCurrent: () => true }) }, unsavedFiles: createUnsavedFiles({ buffers, write: async (...args) => files.write(...args) }) }); };
  const contents = new EventEmitter();
  const win = { gone: false, isDestroyed: () => win.gone, getBounds: () => ({}), on(name, fn) { if (name === 'close') close = fn; },
    close() { let held = false; close({ preventDefault() { held = true; } }); if (!held) { win.gone = true; context.win = null; buffers.clear(); log.push('closed'); } },
    webContents: Object.assign(contents, { isDestroyed: () => false, isCrashed: () => crashed, reload() { log.push('reloaded'); buffers.clear(); page = null; if (loads) setTimeout(() => { load(); contents.emit(loads); }, 50); }, send(channel, id, choice) { const to = page; assert.ok(to, 'a page that is loading is not asked'); queueMicrotask(() => channel === 'app:settle' ? to.settle(id, structuredClone(choice ?? null)) : to.release(id)); } }) };
  const app = { on(name, fn) { if (name === 'before-quit') handler = fn; }, quit() { let held = false; handler({ preventDefault() { held = true; } }); if (!held) log.push('quit'); } };
  const context = vm.createContext({ require, app, win, process: { platform }, readSettings: () => ({}), writeSettings() {}, bootBusy: false, browserSessions: new Map(flush ? [['web', {}]] : []), session: { fromPartition: () => ({ cookies: { flushStore: flush } }) }, terminal: { shutdown: async () => {} }, providerLogin: null, goalService: null, profileService: null, profilePool: null, localRuntime: null, agent: {}, relaunchArgs: () => [],
    updateRestart: { beforeQuit: () => false, drained: () => false, refused() {}, busy: () => context.updating }, updating: false,
    dialog: { showMessageBox: async (_w, box) => { asked.push(box); const next = answers.shift(); assert.ok(next, 'asked more often than expected: ' + box.message); return { response: box.buttons.indexOf(typeof next === 'function' ? await next() : next) }; } }, console: { error() {} }, setTimeout, clearTimeout });
  load(); vm.runInContext(part('let localQuitDone = false', "app.on('will-quit'") + part("  win.on('close', event =>", '\n'), context);
  const item = vm.runInContext(`(${/\{ label: 'Reload'.*?\} \}/.exec(main)[0]})`, context);
  const settled = async () => { await pause(20); for (let i = 0; i < 200 && (vm.runInContext('windowLeave.leaving() || localQuitting && !localQuitDone', context) || page?.body.inert && !win.gone); i++) await pause(10); };
  return { root, buffers, open, asked, log, win, app, context, disk: name => fs.readFileSync(path.join(root, name), 'utf8'), inert: () => page.body.inert, contents, leaving: () => vm.runInContext('windowLeave.leaving()', context), close: async () => { win.close(); await settled(); }, reload: async focused => { item.click(item, focused === undefined ? win : focused); await settled(); }, quit: async () => { app.quit(); await settled(); } };
}
for (const [how, done, words] of [['close', 'closed', /before closing the window\?/], ['reload', 'reloaded', /before reloading\?/]]) {
  test(`${how}: nothing unsaved asks nothing`, async () => { const f = fixture([]); f.open('a.js', 'old'); await f[how](); assert.deepEqual([f.log, f.asked.length], [[done], 0]); });
  test(`${how}: Save writes the file first`, async () => { const f = fixture(['Save']); f.open('a.js', 'new'); await f[how](); assert.deepEqual([f.log, f.disk('a.js')], [[done], 'new']); assert.match(f.asked[0].message, words); assert.doesNotMatch(f.asked[0].detail, /Barkdown closes/); });
  test(`${how}: Don’t Save leaves the file`, async () => { const f = fixture(['Don’t Save']); f.open('a.js', 'new'); await f[how](); assert.deepEqual([f.log, f.disk('a.js')], [[done], 'old']); });
  test(`${how}: Cancel keeps the window and the edits, and it can be asked again`, async () => { const f = fixture(['Cancel', 'Save']), b = f.open('a.js', 'new'); await f[how](); assert.deepEqual([f.log, b.draft, f.inert()], [[], 'new', false]); await f[how](); assert.deepEqual([f.log, f.disk('a.js')], [[done], 'new']); });
  test(`${how}: a note that cannot be verified is said, and the person decides`, async () => {
    const f = fixture(['Keep Open', how === 'close' ? 'Close Anyway' : 'Reload Anyway'], { note: async () => ({ saved: false, kept: false, error: 'The note is not saved.' }) }); await f[how](); assert.deepEqual([f.log, f.inert()], [[], false]); assert.match(f.asked[0].detail, /The note is not saved\./); assert.equal(f.asked[0].cancelId, 0); await f[how](); assert.deepEqual(f.log, [done]);
  });
  test(`${how}: a crashed page is not asked`, async () => { const f = fixture([], { crashed: true }); f.open('a.js', 'new'); await f[how](); assert.deepEqual(f.log, [done]); });
}
test('a page that was loaded anew can be typed in, and a quit after it asks as always', async () => {
  const f = fixture(['Save', 'Save']); f.open('a.js', 'one'); await f.reload(); assert.equal(f.inert(), false); f.open('b.js', 'two'); await f.quit(); assert.deepEqual([f.log, f.disk('b.js')], [['reloaded', 'quit'], 'two']);
});
test('one question at a time: a quit, a second close and a reload while it asks change nothing', async () => {
  let f; f = fixture([async () => { f.app.quit(); f.win.close(); await pause(30); return 'Cancel'; }, 'Don’t Save']); f.open('a.js', 'new'); await f.close(); assert.deepEqual([f.log, f.asked.length], [[], 1]); await f.quit(); assert.deepEqual(f.log, ['quit']);
});
test('while Restart now works the window stays; after a finished shutdown it closes without a question', async () => {
  const f = fixture([]); f.open('a.js', 'new'); f.context.updating = true; await f.close(); await f.reload(); assert.deepEqual([f.log, f.asked.length], [[], 0]); f.context.updating = false; vm.runInContext('localQuitDone = true', f.context); f.win.close(); assert.deepEqual(f.log, ['closed']);
});
test('Reload in another window reloads that one, and closing the window elsewhere than on a Mac quits', async () => {
  const f = fixture([]); let other = 0; await f.reload({ webContents: { reload() { other++; } } }); assert.deepEqual([other, f.log], [1, []]);
  const g = fixture(['Save'], { platform: 'win32' }); g.open('a.js', 'new'); await g.close(); assert.deepEqual([g.log, g.disk('a.js')], [['quit'], 'new']); assert.match(g.asked[0].message, /before quitting\?/);
});
test('Reload twice in a row loads the page once; a quit meanwhile waits, and the next one closes', async () => {
  const f = fixture(['Don’t Save']); f.open('a.js', 'new'); const first = f.reload(); await pause(35); assert.deepEqual(f.log, ['reloaded']); assert.equal(f.leaving(), true);
  void f.reload(); f.app.quit(); f.contents.emit('did-fail-load', {}, -3, '', 'about:blank', false); assert.equal(f.leaving(), true, 'a frame inside the page says nothing about the page');
  await first; await pause(80); assert.deepEqual([f.log, f.asked.length, f.leaving(), f.contents.eventNames().length], [['reloaded'], 1, false, 0]); await f.quit(); assert.deepEqual(f.log, ['reloaded', 'quit']);
});
test('a page that does not come, or never answers, does not hold a quit for good', async () => {
  const f = fixture([], { loads: 'did-fail-load' }); await f.reload(); assert.equal(f.leaving(), false); await f.quit(); assert.deepEqual(f.log, ['reloaded', 'quit']);
  const { createWindowLeave } = require('./window-leave'), silent = Object.assign(new EventEmitter(), { isCrashed: () => false, reload() {} }), window = { isDestroyed: () => false, webContents: silent };
  const leave = createWindowLeave({ ask: async () => {}, settlement: { done() {} }, dialog: null, getWindow: () => window, limitMs: 40 }); const going = leave.reload(); await pause(10); assert.equal(leave.leaving(), true); await going; assert.equal(leave.leaving(), false); assert.deepEqual(silent.eventNames(), []);
});
test('the red button right after a quit: the quit gives way, and the next one writes the sign-ins again', async () => {
  let written = 0; const f = fixture([async () => { await pause(80); return 'Cancel'; }, 'Don’t Save'], { flush: async () => { await pause(20); written++; } }); f.open('a.js', 'new'); f.app.quit(); await f.close();
  assert.deepEqual([f.log, written, f.asked.length], [[], 1, 1], 'the quit came back while the window asked'); await f.quit(); await pause(60); assert.deepEqual([f.log, written], [['quit'], 2]);
});
