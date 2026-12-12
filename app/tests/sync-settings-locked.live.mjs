// #229: Settings › Barkpark › Cloud sync for a profile moved here from another computer, in the real app, light
// and dark, at 390 px and desktop width. The moved connection is made the way an import makes it: the old
// computer's sync-cloud.json goes through the real profile-import-content.js, which keeps the cloud and empties
// the token. Inside the app, the sync IPC runs the real main/sync-service.js on that profile store against two
// contract fakes on port 0 (tests/fixtures/sync-barkpark-fake.mjs): no real token, no real or production cloud.
// Checked here, with a picture of each:
// - locked, nothing typed: the cloud is named, the status line says the token can't be unlocked and nothing is
//   sent until then, one Token field and Connect again; the cloud has had no request (locked-*, the window);
// - keyboard: Tab from Disconnect reaches the Token field, which has a label and a description, and its focus
//   ring shows (locked-focus-*, the whole section);
// - a refused token: the status line says so, the field is marked invalid and keeps focus, nothing is saved
//   (locked-refused-*, the whole section);
// - an unreachable cloud: the status line says so, the field is not marked, focus goes to Connect again,
//   nothing is saved (locked-offline-*, the whole section);
// - then the right token connects again: the field goes away and the saved connection holds a token.
// Pictures go to app/test-results/sync-settings-locked, or to SYNC_SETTINGS_SHOTS (docs/images/sync-settings
// for the PR's pictures). Teardown closes the app (and kills it if closing hangs) and both fakes, on success,
// failure or timeout; a run that fails keeps one picture through failureShot, outside the evidence folder.
import { _electron as electron } from './lib/playwright.mjs';
import { failureShot } from './lib/failure-shot.mjs';
import { fixtureFolder } from './lib/fixture-folder.mjs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs'; import path from 'node:path';
import assert from 'node:assert/strict';
import { startFakeBarkpark } from './fixtures/sync-barkpark-fake.mjs';
const require = createRequire(import.meta.url);
const { createStore } = require('../main/store');
const { transformContent } = require('../main/profile-import-content');

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(process.env.SYNC_SETTINGS_SHOTS || path.join(appDir, 'test-results', 'sync-settings-locked'));
fs.mkdirSync(out, { recursive: true });
const OLD_PROFILE = '55555555-5555-4555-8555-555555555555', PROFILE = '66666666-6666-4666-8666-666666666666';
const userData = fixtureFolder('bd-sync-locked-');
const FILE = 'sync-cloud.json';
const LOCKED = 'This computer can’t unlock the saved token. Enter the token again to keep syncing; nothing is sent until then.';
const REFUSED = 'The cloud library did not accept this token. Nothing was saved.';
const OFFLINE = /^The cloud library could not be reached at that address\. Check the address and your connection\. Nothing was saved\.$/;
const WRONG = 'not-the-cloud-token';
const servers = [];
let app = null, page = null;

async function teardown() {
  clearTimeout(deadline);
  if (app) {
    const child = app.process();
    await Promise.race([app.close().catch(() => {}), new Promise(resolve => setTimeout(resolve, 10_000))]);
    if (child && child.exitCode === null && !child.killed) child.kill('SIGKILL');
    app = null;
  }
  await Promise.all(servers.splice(0).map(s => s.close().catch(() => {})));
}
// failureShot ends the run at once (exit 1), so the app is killed on the way out if it is still there.
const killApp = () => { const child = app?.process(); if (child && child.exitCode === null && !child.killed) child.kill('SIGKILL'); };
process.once('exit', killApp);
async function fail(file, why) {
  if (page) await failureShot(page, path.join(userData, file), why);
  console.error(why); process.exitCode = 1; await teardown();
}
const deadline = setTimeout(() => { fail('stuck.png', 'sync-settings-locked.live: timed out').catch(() => {}); }, 300_000);

// The profile as it arrives on this computer: its cloud named, its token left behind on the old one.
async function movedProfile(n) {
  const cloudServer = await startFakeBarkpark({ workspace: 'acme', project: 'notes', token: 'fixture-cloud-token' });
  const localServer = await startFakeBarkpark({ workspace: 'default', project: 'default', token: 'fixture-local-token', projectId: 'local' });
  servers.push(cloudServer, localServer);
  const storeDir = path.join(userData, 'moved-' + n);
  const store = createStore(storeDir);
  const onTheOldComputer = { version: 1, server: cloudServer.url, workspace: 'acme', project: 'notes', dataset: 'production', tokenEncrypted: 'old-computer:unreadable-here', connectedAt: '2026-12-10T09:00:00.000Z' };
  const { value } = transformContent(FILE, JSON.stringify(onTheOldComputer), { profileId: OLD_PROFILE, owner: null }, { profileId: PROFILE, owner: null });
  assert.equal(value.tokenEncrypted, '', 'the import leaves the token behind');
  store.writeJson(FILE, value);
  const localOptions = { server: localServer.url, token: localServer.token, workspace: 'default', project: 'default', dataset: 'production' };
  return { storeDir, cloudServer, localServer, localOptions, saved: () => JSON.parse(fs.readFileSync(path.join(storeDir, FILE), 'utf8')) };
}

// The sync IPC runs the real sync-service.js on the moved profile's store. A stand-in for safeStorage keeps the
// machine's keychain out of it: reversible, never the token in plain text, '' for what it can't unlock.
async function wire(m) {
  await app.evaluate(({ ipcMain, BrowserWindow, app: electronApp }, m) => {
    const req = process.getBuiltinModule('module').createRequire(electronApp.getAppPath() + '/main/main.js');
    const { createSyncService } = req('./sync-service');
    const { createStore } = req('./store');
    const encrypt = value => 'enc:' + Buffer.from(value).reverse().toString('base64');
    const decrypt = value => (typeof value === 'string' && value.startsWith('enc:') ? Buffer.from(value.slice(4), 'base64').reverse().toString('utf8') : '');
    globalThis.__lockedSync?.stop();
    const service = globalThis.__lockedSync = createSyncService({
      store: () => createStore(m.storeDir, { create: false }), profileId: () => m.profile,
      local: () => ({ ...m.localOptions, assertOwned: async () => true }), encrypt, decrypt,
      onStatus: status => { for (const w of BrowserWindow.getAllWindows()) if (!w.webContents.isDestroyed()) w.webContents.send('sync:changed', status); },
      runnerOptions: { setTimer: () => ({}), clearTimer: () => {} },
    });
    const arg = value => (value && value.owner && Array.isArray(value.args) ? value.args[0] : value);
    const ok = fn => async (_event, value) => { try { return { ok: true, value: await fn(arg(value)) }; } catch (error) { return { ok: false, error: error.message, code: error.code }; } };
    for (const channel of ['sync:status', 'sync:conflict', 'sync:conflicts', 'sync:resolve', 'sync:connect', 'sync:disconnect', 'sync:runNow', 'sync:online']) ipcMain.removeHandler(channel);
    ipcMain.handle('sync:status', ok(() => service.status()));
    ipcMain.handle('sync:conflict', ok(({ type, id }) => service.conflict(type, id)));
    ipcMain.handle('sync:conflicts', ok(() => service.conflicts()));
    ipcMain.handle('sync:resolve', ok(({ key, choice }) => service.resolve(key, choice)));
    ipcMain.handle('sync:connect', ok(input => service.connect(input)));
    ipcMain.handle('sync:disconnect', ok(() => service.disconnect()));
    ipcMain.handle('sync:runNow', ok(() => service.runNow()));
    ipcMain.handle('sync:online', ok(() => { service.online(); return true; }));
  }, { storeDir: m.storeDir, profile: PROFILE, localOptions: m.localOptions });
}

const SIZES = [['desktop', 1280, 820], ['390', 390, 844]];
const THEMES = ['dark', 'light'];
const shots = [];
const shoot = async (target, name) => { const file = path.join(out, name + '.png'); await target.screenshot({ path: file }); shots.push(file); };
// The window only paints what it shows, so it is made tall enough for the whole section, then put back.
async function shootSection(section, name, [width, height]) {
  await page.setViewportSize({ width, height: 1800 });
  await section.scrollIntoViewIfNeeded();
  await shoot(section, name);
  await page.setViewportSize({ width, height });
}
const focused = () => page.evaluate(() => ({ name: document.activeElement?.getAttribute('name'), text: document.activeElement?.textContent, visible: document.activeElement?.matches(':focus-visible') }));

try {
  app = await electron.launch({ executablePath: require('electron'), args: [appDir, '--legacy', `--user-data=${userData}`], env: { ...process.env, BARKDOWN_PROVIDER: 'api', BARKDOWN_MOCK_KEYCHAIN: '1', ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '' } });
  page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.waitForFunction(() => window.__barkdown?.state.loaded);
  await app.evaluate(({ BrowserWindow }) => { for (const w of BrowserWindow.getAllWindows()) w.webContents.setBackgroundThrottling(false); });
  await app.evaluate(({ ipcMain }) => { ipcMain.removeHandler('agent:start'); ipcMain.handle('agent:start', () => { throw Error('This journey must not invoke providers'); }); });
  let n = 0;
  for (const theme of THEMES) {
    for (const [size, width, height] of SIZES) {
      const tag = `${theme}-${size}`;
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      await page.evaluate(t => { document.documentElement.dataset.theme = t; }, theme);
      await page.setViewportSize({ width, height });
      const m = await movedProfile(++n);
      await wire(m);

      // Locked, nothing typed.
      assert.equal(await page.locator('.bw-settings').count(), 0, 'Settings opens fresh');
      await page.evaluate(() => document.querySelector('#bw-settings').click());
      await page.locator('.bw-settings-nav [data-pane="barkpark"]').click();
      const sync = page.locator('#bp-sync');
      const form = sync.locator('form.bw-sync-unlock');
      await form.waitFor({ timeout: 15_000 });
      await page.evaluate(() => document.fonts.ready);
      const state = sync.locator('.bw-sync-state');
      assert.equal(await state.innerText(), LOCKED);
      assert.equal(await state.evaluate(e => e.classList.contains('err')), true, 'the status line is an error');
      assert.equal(await sync.getByRole('heading', { name: 'Cloud sync' }).count(), 1);
      assert.match(await sync.locator('.bw-set-text small').first().innerText(), /^127\.0\.0\.1:\d+ · acme \/ notes \/ production$/, 'the cloud it syncs with is named');
      assert.deepEqual(await form.locator('input').evaluateAll(inputs => inputs.map(i => [i.name, i.type, i.value])), [['token', 'password', '']], 'only an empty Token field');
      assert.equal(await form.getByRole('button', { name: 'Connect again', exact: true }).count(), 1);
      assert.equal(m.cloudServer.requests.length, 0, 'nothing reaches the cloud while locked');
      await sync.scrollIntoViewIfNeeded();
      await shoot(page, `locked-${tag}`);

      // Keyboard: Tab from Disconnect reaches the Token field; it has a name and a description.
      const token = form.getByLabel('Token', { exact: true });
      assert.equal(await token.count(), 1, 'Token is a labelled field');
      const described = await token.evaluate(i => i.getAttribute('aria-describedby').split(' ').map(id => document.getElementById(id)?.textContent || ''));
      assert.deepEqual(described, ['The same cloud library, again on this computer. Kept encrypted here and never shown again.', LOCKED], 'the hint and the status line describe the field');
      await sync.getByRole('button', { name: 'Disconnect', exact: true }).focus();
      await page.keyboard.press('Tab');
      assert.deepEqual(await focused(), { name: 'token', text: '', visible: true }, 'Tab reaches the Token field and its focus ring shows');
      await shootSection(sync, `locked-focus-${tag}`, [width, height]);

      // A refused token: said in words, the field is marked and keeps focus, nothing is saved.
      const before = fs.readFileSync(path.join(m.storeDir, FILE), 'utf8');
      await page.keyboard.type(WRONG);
      await page.keyboard.press('Enter');
      await page.waitForFunction(([want]) => document.querySelector('#bp-sync .bw-sync-state')?.textContent === want, [REFUSED], { timeout: 15_000 });
      assert.equal(await token.getAttribute('aria-invalid'), 'true');
      assert.equal((await focused()).name, 'token', 'focus stays on the Token field');
      assert.equal(fs.readFileSync(path.join(m.storeDir, FILE), 'utf8'), before, 'nothing was saved');
      assert.ok(!(await page.content()).includes(WRONG), 'the typed token is in no attribute or text of the page');
      await shootSection(sync, `locked-refused-${tag}`, [width, height]);

      // An unreachable cloud: said in words, not the field's fault, focus on Connect again, nothing is saved.
      m.cloudServer.setUnreachable(true);
      await token.fill(m.cloudServer.token);
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => /could not be reached/.test(document.querySelector('#bp-sync .bw-sync-state')?.textContent || ''), null, { timeout: 30_000 });
      assert.match(await state.innerText(), OFFLINE);
      assert.equal(await token.getAttribute('aria-invalid'), null, 'an unreachable cloud is not the token’s fault');
      assert.equal((await focused()).text, 'Connect again', 'focus goes to Connect again');
      assert.equal(fs.readFileSync(path.join(m.storeDir, FILE), 'utf8'), before, 'nothing was saved');
      await shootSection(sync, `locked-offline-${tag}`, [width, height]);

      // The right token, with the cloud back: connected again, the field goes away, the token is saved here.
      m.cloudServer.setUnreachable(false);
      await form.getByRole('button', { name: 'Connect again', exact: true }).click();
      await form.waitFor({ state: 'detached', timeout: 15_000 });
      assert.notEqual(await state.evaluate(e => e.classList.contains('err')), true, 'no error once connected again');
      const saved = m.saved();
      assert.deepEqual([saved.server, saved.workspace, saved.project, saved.dataset], [m.cloudServer.url, 'acme', 'notes', 'production'], 'the same cloud');
      assert.equal(saved.tokenEncrypted, 'enc:' + Buffer.from(m.cloudServer.token).reverse().toString('base64'), 'the secure-storage stub was used');
      assert.ok(!(await page.content()).includes(m.cloudServer.token), 'the token is nowhere in the page');

      // Settings closes, so the next round draws Cloud sync afresh from its own moved profile.
      await page.keyboard.press('Escape');
      await page.locator('.bw-settings').waitFor({ state: 'detached', timeout: 5_000 });
    }
  }
  assert.deepEqual(errors, [], 'no page errors');
  console.log(JSON.stringify({ pass: true, shots: shots.map(f => path.relative(path.join(appDir, '..'), f)) }, null, 2));
} catch (error) {
  await fail('failure.png', error);
} finally {
  await teardown();
}
