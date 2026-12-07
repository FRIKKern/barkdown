// Electron, the vendored Paper canvas and real IPC over disposable HTTP fixtures.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { _electron as electron } from './lib/playwright.mjs';
import { fixtureFolder } from './lib/fixture-folder.mjs';
import { createToolFixture } from './fixtures/anthropic-tools-http.mjs';

const require = createRequire(import.meta.url);
const appDir = fileURLToPath(new URL('../', import.meta.url));
const id = 'connection-note', title = 'A note across connections';
const token = 'fixture-library-key';
const libraries = {
  production: { rev: 7, text: 'The original revision.' },
  other: { rev: 22, text: 'The other library’s Paper.' },
};
const requests = [];
async function endpoint() {
  const server = createServer((req, res) => {
    const [, , , route, dataset] = req.url.split('/');
    if (!req.url.startsWith('/v1/data/')) { res.writeHead(404).end(); return; }
    requests.push({ port: server.address().port, route, dataset });
    const entry = libraries[dataset];
    const paper = entry && { _id: id, _rev: String(entry.rev), slug: id, title, rev: entry.rev, _updatedAt: '2026-12-07T00:00:00Z', blocks: [
      { id: 'body', type: 'paragraph', content: [{ type: 'text', value: entry.text }] },
    ] };
    const query = new URL(req.url, 'http://127.0.0.1').searchParams;
    const payload = route === 'doc' && paper ? { document: paper } : route === 'query' && paper
      ? { documents: [paper], count: 1, total: 1, limit: Number(query.get('limit')), offset: 0, hasMore: false }
      : { documents: [] };
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(payload));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { url: 'http://127.0.0.1:' + server.address().port, close: () => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }) };
}
const original = await endpoint(), moved = await endpoint();
const agent = await createToolFixture((body, index) => {
  if (index % 2 === 0) return { name: 'read_document', input: { id: 'bp:' + id, format: 'structured' } };
  const result = body.messages.at(-1).content.find(block => block.type === 'tool_result');
  assert.ok(result && !result.is_error);
  assert.equal(JSON.parse(result.content).rev, libraries.production.rev);
  return { text: 'I read the Paper.' };
});
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'paper-connection-ui-'));
let app, page;
try {
  app = await electron.launch({ executablePath: require('electron'), args: [appDir, '--legacy', '--user-data=' + fixtureFolder('bd-paper-rebind-')],
    env: { ...process.env, BARKDOWN_PROVIDER: 'api', ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '', ANTHROPIC_BASE_URL: agent.url } });
  page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.waitForFunction(() => window.__barkdown?.state.loaded);
  const pane = page.locator('.bw-paper-pane:not([hidden])');
  const visible = text => page.waitForFunction(text => document.querySelector('.bw-paper-pane:not([hidden]) .ProseMirror')?.textContent.includes(text), text);
  const active = () => page.evaluate(() => { const s = window.__barkdown.state; const chat = s.chats[s.current]; return chat.tabs.find(t => t.id === chat.active); });
  const configure = (server, dataset) => page.evaluate(async ({ server, dataset, token }) => {
    const b = window.__barkdown;
    b.state.settings = await window.barkdown.settings.set({ theme: 'dark', apiKey: 'fixture-sdk-key', provider: 'api', barkpark: { enabled: true, writes: true, server, dataset, token } });
    document.documentElement.dataset.theme = 'dark';
    b.state.chats[b.state.current].provider = 'api';
    for (const c of b.controllers.values()) await c.connectionChanged?.();
  }, { server, dataset, token });
  const sendRead = async () => {
    await page.locator('#bw-prompt').fill('Read the Paper again.');
    await page.locator('#bw-prompt').press('Enter');
    await page.waitForFunction(() => !window.__barkdown.state.chats[window.__barkdown.state.current].runId);
  };
  await configure(original.url, 'production');
  await page.evaluate(async id => {
    const paper = await window.barkdown.barkpark.get(id);
    window.__barkdown.openTarget({ kind: 'doc', id, source: 'barkpark', paperOwner: paper.paperOwner, title: paper.title });
  }, id);
  await visible(libraries.production.text);
  const first = await active();
  libraries.production = { rev: 14, text: 'The latest revision after the port moved.' };
  await configure(moved.url, 'production');
  await visible(libraries.production.text);
  const rebound = await active();
  assert.equal(rebound.id, first.id);
  assert.notEqual(rebound.paperOwner, first.paperOwner);
  assert.equal(await pane.locator('[data-act="open-current"]').count(), 0);

  await configure(moved.url, 'other');
  assert.equal((await active()).id, first.id);
  assert.equal(requests.filter(r => r.route === 'doc' && r.dataset === 'other').length, 0);
  await page.setViewportSize({ width: 820, height: 900 });
  await page.screenshot({ path: path.join(out, 'connection-banner.png') });
  await pane.getByRole('button', { name: 'Open from current connection' }).click();
  await visible(libraries.other.text);
  const other = await active();
  assert.notEqual(other.id, first.id);
  assert.notEqual(other.paperOwner, rebound.paperOwner);
  await page.setViewportSize({ width: 1100, height: 900 });
  await page.locator(`[data-tab="${first.id}"]`).hover();
  await page.locator(`[data-close="${first.id}"]`).click();
  await page.locator(`[data-tab="${first.id}"]`).waitFor({ state: 'detached' });
  // Leave the foreign tab as the only open view of this slug.
  libraries.production = { rev: 15, text: 'Latest words from the assistant’s connection.' };
  await configure(original.url, 'production');
  await sendRead();
  await visible(libraries.production.text);
  assert.equal((await active()).id, other.id, 'the read replaces the clean stale view');
  libraries.production = { rev: 16, text: 'A later read refreshes the same open Paper.' };
  await sendRead();
  await visible(libraries.production.text);
  assert.equal((await active()).id, other.id);
  assert.deepEqual(errors, []);
  assert.deepEqual(agent.errors, []);
  assert.equal(agent.requests.length, 4);
  console.log('PASS Paper port rebind, banner switch and two read_document refreshes. Narrow banner screenshot:', out);
} catch (error) {
  console.error(await page?.locator('.bw-paper-pane:not([hidden])').allTextContents());
  console.error(requests);
  throw error;
} finally {
  await app?.close();
  await Promise.all([agent.close(), original.close(), moved.close()]);
}
