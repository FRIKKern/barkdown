// Measurement only, on its own branch: the first typed save of tests/paper.live.mjs, once per process, with a
// record of what the window sent, what it showed and what the server held. Started by tests/paper.live.mjs here.
//   WHY_MARKER  the exact marker to type (default: the row's own, from the clock)
//   WHY_PLAIN   1: no recording, the row's exact steps, so its timing can be compared with an earlier run
//   WHY_PAUSE   milliseconds to wait halfway through the marker
import { connectPaperFixture, openFixturePaper, resetPaperFixture, readFixturePaper, getPaper } from './lib/paper-fixture.mjs';
import { _electron as electron } from './lib/playwright.mjs';
import { createRequire } from 'module';
import fs from 'fs'; import path from 'path';
import { fixtureFolder } from './lib/fixture-folder.mjs';

const require = createRequire(import.meta.url);
const SLUG = 'barkdown-editor-test';
const PANE = '.bw-paper-pane:not([hidden])';
const plain = process.env.WHY_PLAIN === '1';
const pause = Number(process.env.WHY_PAUSE) || 0;
const readScratch = async () => await readFixturePaper(SLUG) ?? getPaper(SLUG);
const say = (kind, value) => console.log('WHY ' + JSON.stringify({ kind, at: Date.now(), ...value }));
const lineOf = blocks => blocks.filter(b => b.type === 'paragraph').map(b => (b.content || []).map(n => n.value ?? n.text ?? '').join('') || b.text || '');

const userData = fixtureFolder('bd-paper-');
const app = await electron.launch({ executablePath: require('electron'), args: [path.resolve('.'), '--legacy', `--user-data=${userData}`], env: { ...process.env, BARKDOWN_PROVIDER: 'api', ANTHROPIC_API_KEY: '' } });
const page = await app.firstWindow();
const errors = [];
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
await page.waitForSelector('#bw-documents .bw-nav');
await page.setViewportSize({ width: 1400, height: 900 });
const step = (name, ok) => { say('step', { name, ok }); if (!ok) throw new Error('Failed: ' + name); };
try {
  await resetPaperFixture({ slug: SLUG, title: 'Fenced ops round trip', description: 'Scratch paper for the Barkdown paper tab: a typed change lands through the fenced ops endpoint under a revision guard, an injected external edit forces a 412 and the conflict card keeps both edits; rewritten on every run of tests/paper.live.mjs.', blocks: [{ type: 'heading', level: 1, text: 'Barkdown editor test' }, { type: 'paragraph', content: [{ type: 'text', value: 'Type here; the change lands through the fenced ops endpoint with a revision guard.' }] }, { type: 'list', ordered: false, items: [[{ type: 'text', value: 'Cross-block caret and Enter split' }], [{ type: 'text', value: 'Server-acknowledged saves' }], [{ type: 'text', value: 'Conflicts surface instead of overwriting' }]] }] });
  await connectPaperFixture(page);
  await page.evaluate(() => window.__barkdown.expandArchive());
  await page.waitForSelector('#bw-pages [data-source="barkpark"], #bw-cloud-archive [data-source="barkpark"]', { timeout: 90000 });
  const before = await readScratch();
  await openFixturePaper(page, SLUG);
  await page.waitForSelector(`${PANE} bp-paper-canvas .ProseMirror`, { timeout: 60000 });
  await page.waitForFunction(() => (document.querySelector('.bw-paper-pane:not([hidden]) #meta')?.textContent || '').includes('Editing live'), null, { timeout: 30000 });
  if (!plain) await page.evaluate(() => {
    const pane = document.querySelector('.bw-paper-pane:not([hidden])'), log = window.__why = [];
    pane.addEventListener('keydown', e => log.push({ at: Date.now(), key: e.key }), true);
    pane.addEventListener('bp-canvas-ops', e => log.push({ at: Date.now(), seq: e.detail?.seq, ops: JSON.stringify(e.detail?.ops) }), true);
    const state = pane.querySelector('#save-state');
    new MutationObserver(() => log.push({ at: Date.now(), state: state.textContent })).observe(state, { childList: true, characterData: true, subtree: true });
  });
  if (!(await page.locator(`${PANE} bp-paper-canvas .ProseMirror`).innerText()).includes('Barkdown editor test')) throw new Error('the paper did not open');
  await page.screenshot({ path: 'test-results/11-paper-canvas.png' });

  const marker = process.env.WHY_MARKER || 'live-' + Date.now().toString(36);
  say('marker', { marker });
  const para = page.locator(`${PANE} bp-paper-canvas .ProseMirror > p`).first();
  await para.click();
  await page.keyboard.press('End');
  if (pause) {
    const half = Math.ceil(marker.length / 2);
    await page.keyboard.type(' ' + marker.slice(0, half));
    await page.waitForTimeout(pause);
    await page.keyboard.type(marker.slice(half));
  } else await page.keyboard.type(' ' + marker);
  const typed = Date.now();
  await page.waitForFunction(() => /Saved · rev \d+/.test(document.querySelector('.bw-paper-pane:not([hidden]) #save-state')?.textContent || ''), null, { timeout: 30000 });
  const saved = Date.now();
  const after = await readScratch();
  const landed = JSON.stringify(after.blocks).includes(marker);
  if (!plain) {
    const look = async (server, second) => {
      const shown = await page.evaluate(() => {
        const pane = document.querySelector('.bw-paper-pane:not([hidden])'), canvas = pane.querySelector('bp-paper-canvas'), active = document.activeElement;
        return { window: canvas.querySelector('.ProseMirror > p')?.textContent, state: pane.querySelector('#save-state').textContent, pending: canvas.hasPendingChanges?.(), focus: active?.className || active?.tagName, conflict: pane.querySelector('#conflict').innerText };
      });
      say('look', { second, rev: server.rev, held: JSON.stringify(server.blocks).includes(marker), server: lineOf(server.blocks)[0], ...shown });
    };
    await look(after, 0);
    if (!landed) for (let second = 1; second <= 30; second++) { await page.waitForTimeout(1000); await look(await readScratch(), second); }
    const log = await page.evaluate(() => window.__why);
    const keys = log.filter(e => e.key && e.key.length === 1).map(e => e.at);
    say('window', { marker, before: before.rev, after: after.rev, typed, saved, longestKeyGap: Math.max(...keys.slice(1).map((at, i) => at - keys[i])), batches: log.filter(e => e.ops), states: log.filter(e => e.state !== undefined), errors: errors.slice(0, 6) });
  }
  step('server revision advanced after the edit', after.rev > before.rev);
  step('typed text landed on the server', landed);
} finally {
  await app.close();
  fs.rmSync(userData, { recursive: true, force: true });
}
