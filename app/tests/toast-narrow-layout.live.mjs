// Toasts never cover the account row (WCAG 2.4.11 Focus Not Obscured), measured in the real app. The Air's
// check of #271 (train/4, 858f626e): at 390 px the toast row started at y≈704, but the open sidebar, an absolute
// grid child with grid-row:2 (end line auto, so the grid's bottom edge), still ran to the window's bottom, and the
// red toast sat on the "Barkpark · not reached" badge and the focused Try again. The unit rows
// (toast-narrow-layout.test.mjs) read the CSS; this one reads the boxes Chromium lays out.
// A Barkpark that answers 503 to everything (a library that is away) on a loopback port; the app refreshes, the
// badge says "not reached", and Try again is pressed three times (one toast: toast-once). At 390 × 760 with the
// sidebar open and at 1280 × 800, light and dark, with focus on Try again: no toast box meets the account row,
// the badge or Try again, and Try again is what is under its own centre. With no toast left, the open sidebar
// reaches the bottom of the window. No screenshots.
import { _electron as electron } from './lib/playwright.mjs';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fixtureFolder } from './lib/fixture-folder.mjs';
const require = createRequire(import.meta.url);

const sockets = new Set();
const server = http.createServer((req, res) => { req.resume(); res.writeHead(503, { 'content-type': 'application/json' }); res.end('{"error":{"message":"Service Unavailable"}}'); });
server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
const origin = `http://127.0.0.1:${server.address().port}`;

const userData = fixtureFolder('bd-toast-narrow-');
fs.mkdirSync(path.join(userData, 'barkdown'), { recursive: true });
fs.writeFileSync(path.join(userData, 'barkdown', 'settings.json'), JSON.stringify({
  provider: 'api',
  barkpark: { enabled: true, writes: false, viaCli: false, server: origin, dataset: 'production', local: { enabled: false } },
}, null, 2) + '\n');

// The boxes that matter, as the window lays them out now.
const measure = page => page.evaluate(() => {
  const box = node => { if (!node) return null; const r = node.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
  const retry = document.querySelector('#bw-connection-retry');
  const r = retry.getBoundingClientRect();
  const atCentre = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return {
    height: window.innerHeight, width: window.innerWidth,
    toasts: [...document.querySelectorAll('#bw-toasts > .bw-toast')].map(box),
    stack: box(document.querySelector('#bw-toasts')),
    sidebar: box(document.querySelector('#bw-sidebar')),
    account: box(document.querySelector('.bw-account')),
    badge: box(document.querySelector('#bw-connection')),
    retry: box(retry),
    badgeText: document.querySelector('#bw-connection').textContent,
    focused: document.activeElement === retry,
    retryOnTop: Boolean(atCentre && retry.contains(atCentre)),
  };
});
const overlap = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
const show = value => JSON.stringify(value, (k, v) => typeof v === 'number' ? Math.round(v * 10) / 10 : v);

const app = await electron.launch({ executablePath: require('electron'), args: [path.resolve('.'), '--legacy', `--user-data=${userData}`], env: { ...process.env, BARKDOWN_PROVIDER: 'api', ANTHROPIC_API_KEY: '' } });
const seen = [];
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  await page.waitForFunction(() => window.__barkdown?.state.loaded);
  await page.waitForFunction(() => document.querySelector('#bw-connection')?.textContent === 'Barkpark · not reached');

  // Three failed refreshes from Try again, by keyboard (no pointer hit test), then focus left on Try again.
  const tryAgainThrice = async () => {
    for (let i = 0; i < 3; i++) {
      await page.waitForFunction(() => { const b = document.querySelector('#bw-connection-retry'); return b && !b.hidden && b.textContent === 'Try again' && !b.hasAttribute('aria-disabled'); });
      await page.locator('#bw-connection-retry').focus();
      await page.keyboard.press('Enter');
    }
    await page.waitForFunction(() => { const b = document.querySelector('#bw-connection-retry'); return b && !b.hidden && b.textContent === 'Try again' && !b.hasAttribute('aria-disabled'); });
    await page.locator('#bw-connection-retry').focus();
    await page.locator('#bw-toasts > .bw-toast.err').first().waitFor();
  };

  for (const theme of ['light', 'dark']) {
    await page.evaluate(t => { document.documentElement.dataset.theme = t; }, theme);

    // 390 px: the sidebar is laid over the chat; the toasts take the row under it.
    await page.setViewportSize({ width: 390, height: 760 });
    await page.waitForFunction(() => window.innerWidth === 390);
    if (!(await page.evaluate(() => document.querySelector('#app').classList.contains('bw-pages-open')))) await page.locator('#bw-pages-toggle').click();
    await page.locator('#bw-sidebar .bw-account').waitFor();
    await tryAgainThrice();
    const narrow = await measure(page);
    seen.push({ theme, width: 390, ...narrow });
    assert.equal(narrow.badgeText, 'Barkpark · not reached', `${theme} 390: the badge says the library was not reached`);
    assert.ok(narrow.toasts.length >= 1, `${theme} 390: the refusal shows as a toast`);
    assert.equal(narrow.focused, true, `${theme} 390: focus is on Try again`);
    for (const toast of narrow.toasts) {
      for (const name of ['account', 'badge', 'retry']) assert.equal(overlap(toast, narrow[name]), false, `${theme} 390: toast ${show(toast)} covers ${name} ${show(narrow[name])}`);
    }
    const firstTop = Math.min(...narrow.toasts.map(t => t.top));
    assert.ok(narrow.sidebar.bottom <= narrow.stack.top + 0.5, `${theme} 390: the open sidebar ends at ${narrow.sidebar.bottom}, above the toast row at ${narrow.stack.top}`);
    assert.ok(narrow.sidebar.bottom <= firstTop + 0.5, `${theme} 390: the open sidebar ends above the first toast at ${firstTop}`);
    assert.equal(narrow.retryOnTop, true, `${theme} 390: nothing paints over the centre of the focused Try again`);

    // No toast left: the toast row is 0 px and the open sidebar reaches the bottom of the window.
    await page.locator('#bw-connection-retry').blur();
    await page.waitForFunction(() => !document.querySelector('#bw-toasts > .bw-toast'), null, { timeout: 20000 });
    const empty = await measure(page);
    seen.push({ theme, width: 390, toasts: 0, sidebar: empty.sidebar, stack: empty.stack, height: empty.height });
    assert.ok(Math.abs(empty.stack.height) < 0.5, `${theme} 390: the empty toast row takes no room (${empty.stack.height} px)`);
    assert.ok(Math.abs(empty.sidebar.bottom - empty.height) < 0.5, `${theme} 390: with no toast the open sidebar reaches the bottom (${empty.sidebar.bottom} of ${empty.height})`);

    // 1280 px: the sidebar is in the grid; the toasts float bottom-right, clear of it.
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForFunction(() => window.innerWidth === 1280);
    await page.locator('#bw-sidebar .bw-account').waitFor();
    await tryAgainThrice();
    const wide = await measure(page);
    seen.push({ theme, width: 1280, ...wide });
    assert.equal(wide.focused, true, `${theme} 1280: focus is on Try again`);
    for (const toast of wide.toasts) {
      for (const name of ['account', 'badge', 'retry']) assert.equal(overlap(toast, wide[name]), false, `${theme} 1280: toast ${show(toast)} covers ${name} ${show(wide[name])}`);
    }
    assert.equal(wide.retryOnTop, true, `${theme} 1280: nothing paints over the centre of the focused Try again`);
    await page.locator('#bw-connection-retry').blur();
    await page.waitForFunction(() => !document.querySelector('#bw-toasts > .bw-toast'), null, { timeout: 20000 });
  }
  console.log('PASS 390 and 1280, light and dark: toasts clear of the account row, badge and focused Try again; open sidebar reaches the bottom with no toast');
  for (const row of seen) console.log(show(row));
} catch (error) {
  for (const row of seen) console.error(show(row));
  throw error;
} finally {
  await app.close().catch(() => {});
  for (const socket of sockets) socket.destroy();
  await new Promise(resolve => server.close(resolve));
}
