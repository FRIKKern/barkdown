// Trial only, never merged. The cases of installing an update that a person may meet, with real builds, a real
// Squirrel.Mac and a throwaway certificate, on a disposable GitHub Mac. Each case has its own copy of the application
// and its own library with one note. The window of an application that opened itself again is reached over its port.
import assert from 'node:assert/strict'; import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os'; import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chromium, _electron as electron } from './lib/playwright.mjs'; import { fixtureFolder } from './lib/fixture-folder.mjs';
if (process.env.CI !== 'true') throw new Error('Only on a disposable Mac');
const { TRIAL_A, TRIAL_PARTITIONS, TRIAL_FROM: A, TRIAL_TO: B } = process.env, sleep = ms => new Promise(r => setTimeout(r, ms));
const out = path.resolve('../docs/cycles/evidence/C086/live', new Date().toISOString().replace(/[:.]/g, '-') + '-update-cases'); fs.mkdirSync(out, { recursive: true });
const report = { host: `${process.platform} ${os.release()} ${process.arch}`, cases: [] }, persist = () => fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify(report, null, 2) + '\n');
let port = 9330;
async function world(name, feed) {
  const root = fixtureFolder('bd-case-'), bundle = path.join(root, 'Barkdown.app'), exe = path.join(bundle, 'Contents', 'MacOS', 'Barkdown'), user = path.join(root, 'user-data'), said = [], w = { name, bundle, exe, said, facts: {} }; fs.mkdirSync(user);
  execFileSync('ditto', [TRIAL_A, bundle]);
  const debug = ++port, appName = 'Barkdown Rehearsal ' + path.basename(root).slice(-6), args = ['--profiles', `--user-data=${user}`, `--app-name=${appName}`, `--remote-debugging-port=${debug}`];
  const env = { HOME: os.homedir(), USER: process.env.USER, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TMPDIR: process.env.TMPDIR, BARKDOWN_PROVIDER: 'api', BARKDOWN_TEST_FOREGROUND: '1', BARKDOWN_UPDATE_URL: feed };
  const ready = async page => { page.setDefaultTimeout(60000); await page.waitForFunction(() => window.__barkdown?.state.loaded, null, { timeout: 120000 }); for (let i = 0; i < 900; i++) { const s = await page.evaluate(() => window.barkdown.barkpark.localStatus()).catch(() => ({})); if (s.phase === 'ready') break; await sleep(200); } await page.waitForFunction(() => document.querySelector('.bw-paper-pane:not([hidden]) bp-paper-canvas'), null, { timeout: 60000 }).catch(() => {}); return page; };
  w.version = () => execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', path.join(bundle, 'Contents', 'Info.plist')], { encoding: 'utf8' }).trim();
  w.main = () => spawnSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8', maxBuffer: 1e8 }).stdout.split('\n').filter(l => l.includes(exe) && !/--type=/.test(l)).map(l => Number(l.trim().split(' ')[0]));
  w.launch = async () => { w.app = await electron.launch({ executablePath: exe, args, env }); w.app.process().stderr?.on('data', c => said.push(...String(c).split('\n').filter(l => /updat|squirrel|quit|shutdown|error/i.test(l) && !/gl_|viz_|EGL/.test(l)))); w.closed = new Promise(r => w.app.once('close', r)); return w.page = await ready(await w.app.firstWindow({ timeout: 300000 })); };
  // The application that opened itself, or that was opened by hand: the window is there and can be reached.
  w.attach = async () => { for (let i = 0; i < 120; i++) { try { w.browser = await chromium.connectOverCDP(`http://127.0.0.1:${debug}`); const page = w.browser.contexts()[0]?.pages().find(p => /index\.html/.test(p.url())); if (page) return w.page = await ready(page); await w.browser.close(); } catch {} await sleep(1000); } throw new Error('no window came'); };
  w.open = () => spawn(exe, args, { env, detached: true, stdio: 'ignore' }).unref();
  w.saved = () => w.page.waitForFunction(() => { const p = document.querySelector('.bw-paper-pane:not([hidden])'); return p?.querySelector('#save-state')?.textContent.startsWith('Saved · rev') && !p.querySelector('bp-paper-canvas')?.hasPendingChanges(); }, null, { timeout: 60000 });
  w.write = async text => { const p = w.page.locator('.bw-paper-pane:not([hidden]) .ProseMirror'); await p.click({ timeout: 60000 }); await w.page.keyboard.press('Meta+ArrowDown'); await w.page.keyboard.press('Enter'); await w.page.keyboard.type(text); await w.saved(); };
  w.reads = async text => { const all = await w.page.evaluate(async () => { const l = await window.barkdown.barkpark.list(); return Promise.all(l.map(p => window.barkdown.barkpark.get(p.id, undefined, p.paperOwner))); }); assert.ok(all.some(p => p.markdown.includes(text)), `the note holds «${text}»`); };
  w.waiting = async () => { for (let i = 0; i < 180; i++) { const s = await w.page.evaluate(() => window.barkdown.updates.status()); if (s.phase === 'downloaded') return s; await sleep(1000); } throw new Error('the update never arrived'); };
  w.askQuit = () => w.app.evaluate(({ app }) => { setImmediate(() => app.quit()); });
  w.end = async () => { for (const pid of w.main()) try { process.kill(pid, 'SIGTERM'); } catch {} for (let i = 0; i < 40 && w.main().length; i++) await sleep(1000); for (const pid of w.main()) try { process.kill(pid, 'SIGKILL'); } catch {} };
  w.shot = file => w.page.screenshot({ path: path.join(out, file) });
  await w.launch(); await w.page.locator('#bw-new-page').click(); await w.page.locator('.bw-paper-pane:not([hidden]) .ProseMirror h1').click({ timeout: 60000 }); await w.page.keyboard.type('Case note'); await w.saved(); await w.write('Rhubarb before the update.');
  execFileSync('security', ['set-generic-password-partition-list', '-S', TRIAL_PARTITIONS, '-s', appName + ' Safe Storage', '-k', 'x'], { stdio: 'ignore', timeout: 20000 });
  return w;
}
async function run(name, feed, fn) {
  let w; const entry = { name, status: 'failed' }; report.cases.push(entry);
  try { w = await world(name, feed); await fn(w, entry); entry.status = 'passed'; } catch (error) { entry.error = String(error?.stack || error).slice(0, 1500); process.exitCode = 1; await w?.shot(`failed-${report.cases.length}.png`).catch(() => {}); }
  entry.log = w?.said.slice(-25); await w?.end(); persist(); console.log(JSON.stringify(entry, null, 1));
}
const good = 'http://127.0.0.1:18080', wrong = 'http://127.0.0.1:18081';
await run('macOS refuses the update after Restart now: the same version opens once, says so and can be written in', wrong, async (w, e) => {
  await w.waiting(); const old = w.main(); await w.page.locator('#bw-update button').click(); const at = Date.now(); await w.closed; e.closedAfterMs = Date.now() - at;
  await w.attach(); e.reopenedAfterMs = Date.now() - at; assert.equal(w.version(), A); const now = w.main(); assert.equal(now.length, 1, 'one application'); assert.notDeepEqual(now, old);
  await w.page.locator('#bw-update').filter({ hasText: 'The update did not install.' }).waitFor(); await w.shot('refused-reopened.png'); assert.equal(await w.page.locator('.bw-preparation-notice').count(), 0);
  await w.reads('Rhubarb before the update.'); await w.write('Written after the refusal.'); await w.reads('Written after the refusal.');
  const s = await w.waiting(); assert.equal(s.atQuit, false); await w.shot('refused-ready-again.png'); await sleep(20000); assert.deepEqual(w.main(), now, 'nothing restarts by itself');
  await w.browser.close(); process.kill(now[0], 'SIGTERM'); const quitAt = Date.now(); for (let i = 0; i < 90 && w.main().length; i++) await sleep(500); e.ordinaryQuitMs = Date.now() - quitAt; await sleep(8000); assert.deepEqual(w.main(), [], 'a later quit closes'); assert.equal(w.version(), A, 'and does not try again');
});
await run('macOS refuses the update at quit: the application closes and stays closed', wrong, async (w, e) => {
  await w.waiting(); const at = Date.now(); await w.askQuit(); await w.closed; e.closedAfterMs = Date.now() - at; await sleep(10000); assert.deepEqual(w.main(), []); assert.equal(w.version(), A);
  await w.launch(); await w.reads('Rhubarb before the update.');
});
await run('opened again the moment it has closed to update: one window comes, on one version', good, async (w, e) => {
  await w.waiting(); await w.askQuit(); await w.closed; w.open(); await w.attach(); const s = await w.page.evaluate(() => window.barkdown.updates.status()); e.openedOn = s.version; e.bundleAtOpen = w.version(); assert.equal(w.main().length, 1, 'one application'); await w.shot('opened-at-once.png');
  await w.reads('Rhubarb before the update.'); await w.write('Written right after.'); await w.browser.close(); await sleep(15000); assert.equal(w.main().length, 1); e.bundleLater = w.version();
  process.kill(w.main()[0], 'SIGTERM'); for (let i = 0; i < 90 && w.main().length; i++) await sleep(500); for (let i = 0; i < 40 && w.version() !== B; i++) await sleep(1000); e.bundleAfterQuit = w.version();
  await w.launch(); await w.reads('Written right after.');
});
await run('opened again while macOS takes the update: the new version comes back by itself', good, async (w, e) => {
  await w.waiting(); await w.app.evaluate(({ app, BrowserWindow }) => { setImmediate(() => app.quit()); const t = setInterval(() => { for (const x of BrowserWindow.getAllWindows()) x.webContents.executeJavaScript("document.querySelector('.bw-update-progress')?.textContent || ''").then(text => { if (/Installing/.test(text)) { clearInterval(t); app.emit('activate', {}, true); } }).catch(() => {}); }, 100); });
  await w.closed; for (let i = 0; i < 60 && w.version() !== B; i++) await sleep(1000); assert.equal(w.version(), B); for (let i = 0; i < 60 && !w.main().length; i++) await sleep(1000); assert.equal(w.main().length, 1, 'it opened again'); await w.end(); // Squirrel opens it on the Mac's own library
  await w.launch(); await w.reads('Rhubarb before the update.');
});
await run('the Mac shuts down: the quit is not held up and nothing is installed', good, async (w, e) => {
  await w.waiting(); const at = Date.now(); await w.app.evaluate(({ app, powerMonitor }) => { setImmediate(() => { powerMonitor.emit('shutdown', { preventDefault() {} }); app.quit(); }); }); await w.closed; e.closedAfterMs = Date.now() - at; await sleep(10000); assert.equal(w.version(), A); assert.deepEqual(w.main(), []);
  await w.launch(); await w.reads('Rhubarb before the update.');
});
persist();
process.exit(process.exitCode || 0);
