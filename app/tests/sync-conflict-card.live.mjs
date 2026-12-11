// P4 slice 3 (#7): the sync conflict card in the real app, light and dark, at 390 px and desktop width.
// A real conflict is made by the real pull and push (main/sync-pull.js, main/sync-push.js) between two contract
// fakes on port 0 (tests/fixtures/sync-barkpark-fake.mjs): no real or production Barkpark is contacted. Inside
// the app, the sync IPC runs the real main/sync-conflicts.js against those fakes, and the Paper tab reads the
// note from the fake local runtime. Checked here, with a picture of each:
// - the card on the open note: both versions, by field and by block (card-*);
// - keyboard: Tab from the heading reaches the first choice, which has a name and a description (focus-*, the whole card);
// - a refused resolve: nothing local changes (state file byte-identical, local copy unchanged), the card says
//   so and keeps both versions, focus stays on the pressed choice (error-*, the whole card);
// - a paper has no "Keep both" (a real Barkpark refuses the copy as a near-duplicate): two choices and one line why;
// - a choice that lands: "Keep my version" (one batch of block ops, fenced on the shown rev) and the card leaves the note;
// - Settings with nothing in conflict: the one-line sync status (empty-*).
// Teardown closes the app (and kills it if closing hangs) and both fakes, on success, failure or timeout.
import { _electron as electron } from './lib/playwright.mjs';
import { fixtureFolder } from './lib/fixture-folder.mjs';
import { createRequire } from 'node:module';
import fs from 'node:fs'; import path from 'node:path';
import assert from 'node:assert/strict';
import { startFakeBarkpark } from './fixtures/sync-barkpark-fake.mjs';
const require = createRequire(import.meta.url);
const { pullChanges, localTarget, stateName } = require('../main/sync-pull');
// Time between two runs. Sync keeps no re-read window, so any step will do.
const TICK_MS = 60_001;
const { pushChanges, cloudTarget } = require('../main/sync-push');
const { createStore } = require('../main/store');

const appDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const out = path.resolve(process.env.SYNC_CARD_SHOTS || path.join(appDir, '..', 'docs', 'images', 'sync-conflict'));
fs.mkdirSync(out, { recursive: true });
const PROFILE = '44444444-4444-4444-8444-444444444444';
const userData = fixtureFolder('bd-sync-card-');
const para = (id, value) => ({ id, type: 'paragraph', content: [{ type: 'text', value }] });
const fields = doc => { const { _id, _type, _rev, _updatedAt, ...rest } = doc; return rest; };
const servers = [];
let app = null;
const deadline = setTimeout(() => { console.error('sync-conflict-card.live: timed out'); teardown().finally(() => process.exit(1)); }, 300_000);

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

// One paper edited offline here and, meanwhile, in the cloud: the same block. The push keeps both. The paper
// carries a description and a registered, weighted tag, as the publish wall wants, and only its blocks change,
// so "Keep my version" goes up as block ops (sync-paper.js).
async function freshConflict(n) {
  const cloudServer = await startFakeBarkpark({ workspace: 'acme', project: 'notes', token: 'cloud-token' });
  const localServer = await startFakeBarkpark({ workspace: 'default', project: 'default', token: 'local-token', projectId: 'local' });
  servers.push(cloudServer, localServer);
  const storeDir = path.join(userData, 'sync-' + n);
  const store = createStore(storeDir);
  const cloudOptions = { server: cloudServer.url, token: cloudServer.token, workspace: 'acme', project: 'notes', dataset: 'production' };
  const localOptions = { server: localServer.url, token: localServer.token, workspace: 'default', project: 'default', dataset: 'production' };
  const cloud = cloudTarget(cloudOptions), local = localTarget({ ...localOptions, assertOwned: async () => true });
  let clock = Date.now() - 4 * 60_000;
  const now = () => clock;
  const id = 'cabin-trip-' + n;
  cloudServer.put('tag', 'travel', { title: 'travel' });
  cloudServer.put('paper', id, { title: 'Cabin trip', slug: id, description: 'Plans for the weekend at the cabin.', tags: [{ tag: 'travel', strength: 80, rationale: 'the cabin weekend is a trip' }], blocks: [para('p1', 'We leave on Friday morning.'), para('p2', 'Book the cabin for three nights and bring the blue tent.'), para('p3', 'Ask Sam about the canoe.')] });
  await pullChanges({ store, profileId: PROFILE, cloud, local, now });
  clock += TICK_MS;
  const mine = fields(localServer.get('paper', id)), theirs = fields(cloudServer.get('paper', id));
  localServer.put('paper', id, { ...mine, blocks: [mine.blocks[0], para('p2', 'Book the cabin for two nights and bring the blue tent.'), mine.blocks[2], para('p4', 'Pack the camera and the spare batteries.')] });
  cloudServer.put('paper', id, { ...theirs, blocks: [theirs.blocks[0], para('p2', 'Book the cabin for three nights and bring the green tent.'), theirs.blocks[2]] });
  const pushed = await pushChanges({ store, profileId: PROFILE, cloud, local, now });
  assert.deepEqual(pushed.conflicts.map(c => [c.docId, c.reason]), [[id, 'overlap']], 'the push leaves the note in conflict');
  return { id, storeDir, profile: PROFILE, cloudServer, localServer, cloudOptions, localOptions, statePath: store.filePath(stateName(PROFILE, cloud.scope)) };
}

// The sync IPC runs the real module against this conflict's fakes; the Paper tab reads the fake local runtime.
async function wire(c) {
  await app.evaluate(({ ipcMain, app: electronApp }, c) => {
    const req = process.getBuiltinModule('module').createRequire(electronApp.getAppPath() + '/main/main.js');
    const { createSyncConflicts } = req('./sync-conflicts');
    const { createStore } = req('./store');
    const { localTarget } = req('./sync-pull');
    const assertOwned = async () => true;
    const service = createSyncConflicts({ store: () => createStore(c.storeDir, { create: false }), profileId: () => c.profile, cloud: () => c.cloudOptions, local: () => ({ ...c.localOptions, assertOwned }) });
    const local = localTarget({ ...c.localOptions, assertOwned });
    const arg = value => (value && value.owner && Array.isArray(value.args) ? value.args[0] : value);
    const ok = fn => async (_event, value) => { try { return { ok: true, value: await fn(arg(value)) }; } catch (error) { return { ok: false, error: error.message, code: error.code }; } };
    for (const channel of ['sync:status', 'sync:conflict', 'sync:conflicts', 'sync:resolve', 'barkpark:get']) ipcMain.removeHandler(channel);
    ipcMain.handle('sync:status', ok(() => service.status()));
    ipcMain.handle('sync:conflict', ok(({ type, id }) => service.conflict(type, id)));
    ipcMain.handle('sync:conflicts', ok(() => service.conflicts()));
    ipcMain.handle('sync:resolve', ok(({ key, choice }) => service.resolve(key, choice)));
    ipcMain.handle('barkpark:get', ok(async ({ id }) => {
      const doc = await local.getDocument('paper', id);
      if (!doc) throw Object.assign(new Error('Paper not found'), { code: 'not_found' });
      return { id: doc._id, slug: doc.slug, title: doc.title, rev: 1, revision: doc._rev, blocks: doc.blocks, html: null, tags: doc.tags || [], source: 'barkpark', binding: 'sync-fixture', paperOwner: null };
    }));
  }, { storeDir: c.storeDir, profile: c.profile, cloudOptions: c.cloudOptions, localOptions: c.localOptions });
}

const SIZES = [['desktop', 1280, 820], ['390', 390, 844]];
const THEMES = ['dark', 'light'];
const shots = [];
// A window picture shows where the card sits; a card picture shows all of it, its message and focus included.
const shoot = async (target, name) => { const file = path.join(out, name + '.png'); await target.screenshot({ path: file }); shots.push(file); };
// The window only paints what it shows, so it is made tall enough for the whole card, then put back.
async function shootCard(page, card, name, [width, height]) {
  await page.setViewportSize({ width, height: 1800 });
  await card.scrollIntoViewIfNeeded();
  await shoot(card, name);
  await page.setViewportSize({ width, height });
}

try {
  app = await electron.launch({ executablePath: require('electron'), args: [appDir, '--legacy', `--user-data=${userData}`], env: { ...process.env, BARKDOWN_PROVIDER: 'api', ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '' } });
  const page = await app.firstWindow(), errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.waitForFunction(() => window.__barkdown?.state.loaded);
  // An unfocused capture window throttles its timers, so toasts would outlive their 3.5 s; let them run on time.
  await app.evaluate(({ BrowserWindow }) => { for (const w of BrowserWindow.getAllWindows()) w.webContents.setBackgroundThrottling(false); });
  await app.evaluate(({ ipcMain }) => { ipcMain.removeHandler('agent:start'); ipcMain.handle('agent:start', () => { throw Error('This journey must not invoke providers'); }); });
  let n = 0;
  for (const theme of THEMES) {
    for (const [size, width, height] of SIZES) {
      const tag = `${theme}-${size}`;
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      await page.evaluate(t => { document.documentElement.dataset.theme = t; }, theme);
      await page.setViewportSize({ width, height });
      const c = await freshConflict(++n);
      await wire(c);
      // Toasts from the round before expire on their own first; nothing is hidden for the picture.
      await page.waitForFunction(() => !document.querySelector('#bw-toasts')?.children.length, null, { timeout: 15_000 });
      // At phone width the note is expanded to the full width (the tab's Expand); on a desktop it sits beside the chat.
      // Each round closes the round before's tab (its close button), so the note opens in its own tab.
      await page.evaluate(() => { for (const close of document.querySelectorAll('#bw-tabs [data-close]')) close.click(); });
      await page.waitForFunction(() => !document.querySelector('#bw-tabs [data-close]'), null, { timeout: 10_000 });
      await page.evaluate(([id, narrow]) => { const s = window.__barkdown.state; s.chats[s.current].editorExpanded = narrow; window.__barkdown.openTarget({ kind: 'doc', id, source: 'barkpark', title: 'Cabin trip' }); }, [c.id, width < 761]);
      const opened = await page.evaluate(() => { const s = window.__barkdown.state, chat = s.chats[s.current], tab = chat.tabs.find(t => t.id === chat.active); return { path: tab?.path, expanded: Boolean(chat.editorExpanded), mode: document.querySelector('#app').dataset.mode }; });
      assert.deepEqual(opened.path, [c.id], 'the note opens in its own tab');
      assert.equal(opened.mode, width < 761 ? 'editor' : 'chat');
      const card = page.locator('.bw-paper-pane:visible .bw-sync-card');
      await card.waitFor({ timeout: 20_000 });
      await card.scrollIntoViewIfNeeded();
      await page.evaluate(() => document.fonts.ready);
      // Both versions are on screen, by field and by block.
      assert.equal(await card.getByRole('heading', { name: 'Two versions of this note' }).count(), 1);
      for (const text of ['two', 'green', 'Pack the camera and the spare batteries.']) assert.ok((await card.innerText()).includes(text), `the card shows “${text}”`);
      assert.deepEqual(await card.locator('.bw-sync-what b').allInnerTexts(), ['Paragraph 2', 'Paragraph 4']);
      assert.equal(await card.getAttribute('aria-labelledby'), await card.locator('h3').getAttribute('id'));
      await shoot(page, `card-${tag}`);

      // Keyboard: from the heading, Tab reaches the first choice; every choice has a name and a description.
      const choices = [['Keep my version', /Sends your version to the cloud/], ['Keep the cloud version', /Your changes here are not kept/]];
      for (const [name, description] of choices) {
        const button = card.getByRole('button', { name, exact: true });
        assert.equal(await button.count(), 1, `${name} is a named button`);
        const described = await button.evaluate(b => document.getElementById(b.getAttribute('aria-describedby'))?.textContent || '');
        assert.match(described, description);
      }
      assert.equal(await card.getByRole('button', { name: 'Keep both' }).count(), 0, 'a paper has no "Keep both"');
      assert.equal(await card.locator('.bw-sync-nocopy').innerText(), 'There is no “Keep both” for a paper: the cloud library won’t keep a second paper this close to the first.');
      await card.locator('h3').focus();
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Keep my version', 'Tab reaches the first choice');
      assert.equal(await page.evaluate(() => document.activeElement?.matches(':focus-visible')), true, 'the focus ring shows');
      await shootCard(page, card, `focus-${tag}`, [width, height]);

      // The resolve is refused by the cloud: nothing local changes and the card says so.
      const stateBefore = fs.readFileSync(c.statePath, 'utf8'), localBefore = c.localServer.get('paper', c.id), localPosts = c.localServer.requests.filter(r => r.method === 'POST').length;
      c.cloudServer.refuseNext(500, 'internal', /\/bulldocs\/papers\/[^/]+\/ops$/);
      await page.keyboard.press('Enter');
      const status = card.locator('.bw-sync-status[data-kind="error"]');
      await status.waitFor({ timeout: 15_000 });
      assert.match(await status.innerText(), /The cloud answered with an error \(500\)\. Nothing was changed on this computer\./);
      assert.equal(fs.readFileSync(c.statePath, 'utf8'), stateBefore, 'the sync state is byte-identical');
      assert.deepEqual(c.localServer.get('paper', c.id), localBefore, 'the local copy is unchanged');
      assert.equal(c.localServer.requests.filter(r => r.method === 'POST').length, localPosts, 'no local write');
      assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Keep my version', 'focus stays on the pressed choice');
      assert.equal(await card.getByRole('button', { name: 'Keep my version' }).isEnabled(), true);
      assert.ok((await card.innerText()).includes('green tent'), 'both versions are still shown');
      await shootCard(page, card, `error-${tag}`, [width, height]);

      // Keep my version lands: one batch of block ops fenced on the shown paper's rev, and the card leaves.
      const mineBlocks = fields(c.localServer.get('paper', c.id)).blocks, opsBefore = c.cloudServer.requests.filter(r => r.method === 'POST' && /\/ops$/.test(r.path)).length;
      await card.getByRole('button', { name: 'Keep my version' }).click();
      await page.locator('.bw-paper-pane:visible .bw-sync-card').waitFor({ state: 'detached', timeout: 15_000 });
      assert.equal(c.cloudServer.requests.filter(r => r.method === 'POST' && /\/ops$/.test(r.path)).length - opsBefore, 1, 'one batch of ops');
      assert.ok(!c.cloudServer.requests.some(r => r.method === 'POST' && r.path.includes('/v2021-06-07/')), 'no exact-id write of the paper');
      assert.deepEqual(c.cloudServer.get('paper', c.id).blocks, mineBlocks, 'my version is in the cloud');
      assert.deepEqual(JSON.parse(fs.readFileSync(c.statePath, 'utf8')).conflicts, {});

      // Settings with nothing in conflict: the one-line sync status.
      await page.evaluate(() => document.querySelector('#bw-settings').click());
      await page.locator('.bw-settings-nav [data-pane="barkpark"]').click();
      const sync = page.locator('#bp-sync');
      await sync.locator('.bw-sync-summary').waitFor();
      assert.match(await sync.innerText(), /Last synced .+\. Nothing is waiting to be sent\. No conflicts\./);
      await sync.scrollIntoViewIfNeeded();
      await shoot(page, `empty-${tag}`);
      await page.keyboard.press('Escape');
      await page.locator('#bp-sync').waitFor({ state: 'detached', timeout: 5_000 }).catch(() => {});
    }
  }
  assert.deepEqual(errors, [], 'no page errors');
  console.log(JSON.stringify({ pass: true, shots: shots.map(f => path.relative(path.join(appDir, '..'), f)) }, null, 2));
} catch (error) {
  process.exitCode = 1;
  console.error(error);
  // What the window showed when it failed, kept outside the evidence folder.
  try { const page = app && (await app.windows())[0]; if (page) { console.error('toasts at failure:', await page.evaluate(() => [...document.querySelectorAll('#bw-toasts > *')].map(n => n.outerHTML.slice(0, 200)))); const file = path.join(userData, 'failure.png'); await page.screenshot({ path: file }); console.error('failure picture:', file); fs.copyFileSync(file, path.join(process.env.SYNC_CARD_FAILURE_DIR || userData, 'failure-copy.png')); } } catch {}
} finally {
  await teardown();
}
