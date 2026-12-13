import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from './lib/playwright.mjs';
import { fixtureFolder } from './lib/fixture-folder.mjs';

const require = createRequire(import.meta.url);
const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function launch(t) {
  const userData = fixtureFolder('bd-page-move-');
  const app = await electron.launch({
    executablePath: require('electron'),
    args: [appDir, '--legacy', `--user-data=${userData}`],
    env: { ...process.env, BARKDOWN_PROVIDER: 'api', BARKDOWN_SHELL_ENV: 'off', ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '' },
  });
  t.after(async () => {
    const shutdown = setTimeout(() => app.process().kill(), 8000);
    try { await app.close(); } finally { clearTimeout(shutdown); }
  });
  const page = await app.firstWindow();
  page.on('pageerror', error => t.diagnostic(error.stack || error.message));
  page.setDefaultTimeout(8000);
  const roots = page.locator('#bw-pages > .bw-page');
  // The first render after a cold Electron start took 2.4-7.4 s on hosted Windows and once passed 8 s
  // (train/2, run 49023417933); give startup its own allowance and keep the 8 s default for each step.
  await roots.nth(1).waitFor({ timeout: 60000 });
  const [first, second] = await roots.evaluateAll(nodes => nodes.map(node => node.dataset.page));
  const row = key => page.locator(`#bw-pages [data-open="${key}"]`);
  const title = await row(first).locator('.bw-page-title').textContent();
  const grip = page.getByRole('button', { name: `Move ${title}`, exact: true });
  const status = page.locator('#bw-page-move-status');
  const readTree = () => page.evaluate(() => {
    const { roots, children, expanded } = window.__barkdown.state.pages;
    return { roots, children, expanded };
  });
  const rootOrder = () => roots.evaluateAll(nodes => nodes.map(node => node.dataset.page));
  const saved = (roots, children) => page.waitForFunction(async ({ roots, children }) => {
    const stored = (await window.barkdown.state.load())?.pages;
    return JSON.stringify(stored?.roots) === JSON.stringify(roots) &&
      JSON.stringify(stored?.children || {}) === JSON.stringify(children);
  }, { roots, children });
  return { page, first, second, row, grip, status, readTree, rootOrder, saved };
}

test('keyboard pickup, reorder, nest, cancel and restore from the saved workspace', async t => {
  const { page, first, second, row, grip, status, readTree, rootOrder, saved } = await launch(t);
  const original = await readTree();
  await row(first).focus();
  await page.keyboard.press('Tab');
  assert(await grip.evaluate(node => node === document.activeElement), 'the grip follows the page button in tab order');
  await page.keyboard.press('Space');
  assert.match(await status.textContent(), /Picked up/);
  assert.equal(await status.getAttribute('role'), 'status');
  assert.equal(await status.getAttribute('aria-atomic'), 'true');
  assert.equal(await grip.getAttribute('aria-pressed'), 'true');
  await page.keyboard.press('ArrowDown');
  assert.match(await status.textContent(), /position 2/);
  assert.deepEqual(await readTree(), original, 'preview leaves the workspace intact');
  await page.keyboard.press('Enter');
  assert.match(await status.ariaSnapshot(), /status:.*Dropped/);
  assert.deepEqual(await rootOrder(), [second, first]);
  assert(await grip.evaluate(node => node === document.activeElement), 'drop returns focus to the moved page');
  await saved([second, first], {});

  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowRight');
  assert.match(await status.textContent(), /under/);
  await page.keyboard.press('Space');
  assert.match(await status.textContent(), /Dropped/);
  await saved([second], { [second]: [first] });
  await page.reload();
  await row(first).waitFor();
  assert.equal(await row(first).evaluate(node => node.closest('[data-depth]').dataset.depth), '1');
  assert.deepEqual(await rootOrder(), [second]);

  const nested = await readTree();
  await grip.focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowLeft');
  assert.match(await status.textContent(), /top level/);
  await page.keyboard.press('Escape');
  assert.match(await status.textContent(), /cancelled/);
  assert.equal(await grip.getAttribute('aria-pressed'), 'false');
  assert.equal(await page.locator('#bw-pages [class*="drop-"]').count(), 0);
  assert.deepEqual(await readTree(), nested);
  assert(await grip.evaluate(node => node === document.activeElement), 'Escape keeps focus on the page');
  await saved([second], { [second]: [first] });

  const parent = row(second);
  const parentBox = await parent.boundingBox();
  await row(first).dragTo(parent, { targetPosition: { x: parentBox.width / 2, y: parentBox.height - 3 } });
  assert.deepEqual(await rootOrder(), [second, first], 'desktop pointer drag can still move the child to the top level');
  await saved([second, first], {});
});

test('phone-width touch drags reorder and nest through the Pages drawer', async t => {
  const { page, first, second, row, grip, status, rootOrder, readTree, saved } = await launch(t);
  await page.setViewportSize({ width: 390, height: 720 });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  const touch = (type, ...touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
  const drawer = page.locator('#bw-pages-toggle');
  const openDrawer = () => drawer.click();
  await openDrawer();
  await grip.waitFor();
  assert.equal(await page.evaluate(() => innerWidth), 390);
  assert.equal(await page.evaluate(() => navigator.maxTouchPoints), 1);

  async function preview(fraction) {
    const handle = await grip.boundingBox();
    const target = await row(second).boundingBox();
    assert(handle && target, 'the grip and target are visible in the drawer');
    await touch('touchStart', { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 });
    assert.match(await status.textContent(), /Picked up/);
    await touch('touchMove', { x: target.x + target.width / 2, y: target.y + target.height * fraction });
  }

  const original = await readTree();
  await preview(0.875);
  assert.match(await status.textContent(), /position 2/);
  await page.keyboard.press('Escape');
  await touch('touchEnd');
  assert.match(await status.textContent(), /cancelled/);
  assert.equal(await drawer.getAttribute('aria-expanded'), 'true');
  assert.deepEqual(await readTree(), original);

  await preview(0.875);
  await touch('touchEnd');
  assert.match(await status.textContent(), /Dropped/);
  assert.deepEqual(await rootOrder(), [second, first]);
  await saved([second, first], {});

  await preview(0.5);
  assert.match(await status.textContent(), /under/);
  await touch('touchEnd');
  assert.match(await status.textContent(), /Dropped/);
  assert.equal(await drawer.getAttribute('aria-expanded'), 'true');
  await saved([second], { [second]: [first] });
  await page.reload();
  await row(first).waitFor({ state: 'attached' });
  await openDrawer();
  await row(first).waitFor();
  assert.equal(await row(first).evaluate(node => node.closest('[data-depth]').dataset.depth), '1');
  assert.deepEqual(await rootOrder(), [second]);
});
