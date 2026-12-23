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
let nth = 0; const part = process.env.TRIAL_PART, first = [1, 2, 4];
async function run(name, feed, fn) {
  nth++; if (process.arch === 'x64' && first.includes(nth) !== (part === '1')) return;
  let w; const entry = { name, status: 'failed' }; report.cases.push(entry);
  try { w = await world(name, feed); await fn(w, entry); entry.status = 'passed'; } catch (error) { entry.error = String(error?.stack || error).slice(0, 1500); process.exitCode = 1; await w?.shot(`failed-${report.cases.length}.png`).catch(() => {}); }
  entry.log = w?.said.slice(-25); await w?.end(); persist(); console.log(JSON.stringify(entry, null, 1));
}
const good = 'http://127.0.0.1:18080', wrong = 'http://127.0.0.1:18081';
const press = w => w.page.locator('#bw-update button').click(), userData = w => path.join(path.dirname(w.bundle), 'user-data'), has = f => fs.existsSync(f), read = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const stays = async (w, seconds = 12) => { await sleep(seconds * 1000); assert.deepEqual(w.main(), [], 'Barkdown stays closed'); };
const copies = w => { try { return fs.readdirSync(path.join(userData(w), 'update-snapshots')); } catch { return []; } };
// The moment a file is there, without giving the application time to go on.
const caught = async (test, ms = 120000) => { const until = Date.now() + ms; while (Date.now() < until) { for (let i = 0; i < 400; i++) if (test()) return true; await sleep(1); } return false; };
const count = w => w.page.evaluate(async () => (await window.barkdown.barkpark.list()).length), version = async w => (await w.page.evaluate(() => window.barkdown.updates.status())).version;
const wayBack = (...args) => execFileSync('bash', ['../scripts/profiles-way-back.sh', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
await run('the way back in RELEASE.md: the older version opens the copy, and undo brings the newer notes back', good, async (w, e) => {
  const user = userData(w), filler = path.join(user, 'profile-data', 'filler.bin'), room = () => { const s = fs.statfsSync(user); return s.bavail * s.bsize; };
  execFileSync('dd', ['if=/dev/urandom', 'of=' + filler, 'bs=1m', 'count=900'], { stdio: 'ignore' });
  await w.waiting(); const before = await count(w); await press(w); e.caught = await caught(() => has(path.join(user, 'update-attempt.json'))); const free = room(); await caught(() => has(path.join(user, 'update-snapshot.json'))); e.copyTookMb = Math.round((free - room()) / 1048576);
  await w.closed; e.cloned = w.said.some(l => /cloning/.test(l)); for (let i = 0; i < 90 && w.version() !== B; i++) await sleep(1000); assert.equal(w.version(), B); for (let i = 0; i < 30 && !w.main().length; i++) await sleep(1000); assert.equal(w.main().length, 1, 'the new version opened'); await sleep(5000); await w.end(); // Squirrel opens it on the Mac's own library
  assert.ok(e.cloned && e.copyTookMb < 500, `900 MB were cloned, not copied: ${e.copyTookMb} MB`);
  await w.launch(); assert.equal(await version(w), B); await w.reads('Rhubarb before the update.'); await w.write('Written in the new version.');
  const copy = read(path.join(user, 'update-snapshot.json')).folder; assert.throws(() => wayBack('back', user, copy), error => /Barkdown is open/.test(error.stderr)); await w.askQuit(); await w.closed; await sleep(2000);
  e.said = wayBack('back', user, copy); const aside = /checked: (.*)/.exec(e.said)[1];
  fs.renameSync(w.bundle, w.bundle + '.newer'); execFileSync('ditto', [TRIAL_A, w.bundle]); assert.equal(w.version(), A);
  await w.launch(); assert.equal(await version(w), A); await w.reads('Rhubarb before the update.'); await assert.rejects(w.reads('Written in the new version.')); e.notes = [before, await count(w)]; assert.equal(e.notes[1], before, 'the same number of notes'); await w.write('Written after the way back.'); await w.reads('Written after the way back.'); await w.shot('way-back.png'); await w.askQuit(); await w.closed; await sleep(2000);
  fs.renameSync(w.bundle, w.bundle + '.older'); fs.renameSync(w.bundle + '.newer', w.bundle); wayBack('undo', user, aside); await w.launch(); assert.equal(await version(w), B); await w.reads('Written in the new version.'); await w.askQuit(); await w.closed; await sleep(2000);
  fs.rmSync(filler); execFileSync('tar', ['czf', path.join(out, 'library.tgz'), '--exclude=*credentials*', '--exclude=settings.json', '-C', user, 'profile-data']); // invented notes, for rehearsing the swap
});
await run('macOS refuses the update: the same version opens once, says why and can be written in', wrong, async (w, e) => {
  await w.waiting(); const old = w.main(); await press(w); const at = Date.now(); await w.closed; e.closedAfterMs = Date.now() - at;
  await w.attach(); e.reopenedAfterMs = Date.now() - at; assert.equal(w.version(), A); const now = w.main(); assert.equal(now.length, 1, 'one application'); assert.notDeepEqual(now, old);
  await w.page.locator('#bw-update').filter({ hasText: 'The update did not install. macOS did not accept the update.' }).waitFor(); await w.shot('refused-reopened.png'); assert.equal(await w.page.locator('.bw-preparation-notice').count(), 0);
  await w.reads('Rhubarb before the update.'); await w.write('Written after the refusal.'); await w.reads('Written after the refusal.');
  await w.waiting(); await w.shot('refused-ready-again.png'); await sleep(15000); assert.deepEqual(w.main(), now, 'nothing restarts by itself'); assert.equal(copies(w).length, 1);
});
await run('an ordinary quit with an update waiting: closes as always and installs nothing', good, async (w, e) => {
  await w.waiting(); const at = Date.now(); await w.askQuit(); await w.closed; e.closedAfterMs = Date.now() - at; await stays(w); assert.equal(w.version(), A); assert.ok(!has(path.join(userData(w), 'update-attempt.json'))); assert.deepEqual(copies(w), []);
  await w.launch(); await w.reads('Rhubarb before the update.');
});
await run('the power goes while the profiles are copied: the next start is an ordinary one', good, async (w, e) => {
  await w.waiting(); const pid = w.main()[0]; await press(w); e.caught = await caught(() => copies(w).some(name => name.endsWith('.partial'))); process.kill(pid, 'SIGKILL'); await w.closed; e.left = copies(w); await stays(w, 5); assert.equal(w.version(), A);
  await w.launch(); await w.page.locator('#bw-update').filter({ hasText: 'The update did not install. It was interrupted.' }).waitFor(); assert.equal(await w.page.locator('.bw-preparation-notice').count(), 0, 'nothing to answer'); e.after = copies(w); assert.ok(!e.after.some(name => name.endsWith('.partial')));
  await w.reads('Rhubarb before the update.'); await w.write('Written after the power came back.'); await w.waiting(); await press(w); await w.closed; for (let i = 0; i < 60 && w.version() !== B; i++) await sleep(1000); assert.equal(w.version(), B, 'and Restart now works'); await sleep(8000);
});
await run('a quit after the copy, while macOS takes the update: Barkdown stays closed', good, async (w, e) => {
  await w.waiting(); const app = w.app; await press(w); e.caught = await caught(() => has(path.join(userData(w), 'update-snapshot.json'))); await app.evaluate(({ app: running }) => { setImmediate(() => running.quit()); }).catch(error => { e.late = String(error.message).slice(0, 80); }); await w.closed; await stays(w, 20); e.version = w.version(); assert.equal(copies(w).length, 1);
  await w.launch(); await w.reads('Rhubarb before the update.');
});
await run('the Mac shuts down while it installs: Barkdown closes and stays closed', good, async (w, e) => {
  await w.waiting(); const app = w.app; await press(w); e.caught = await caught(() => has(path.join(userData(w), 'update-attempt.json'))); const at = Date.now(); await app.evaluate(({ app: running, powerMonitor }) => { setImmediate(() => { powerMonitor.emit('shutdown', { preventDefault() {} }); running.quit(); }); }).catch(error => { e.late = String(error.message).slice(0, 80); }); await w.closed; e.closedAfterMs = Date.now() - at; await stays(w, 20); e.version = w.version();
  await w.launch(); await w.reads('Rhubarb before the update.');
});
persist();
process.exit(process.exitCode || 0);
