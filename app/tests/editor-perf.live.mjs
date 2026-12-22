import { openFixturePaper } from './lib/paper-fixture.mjs';
import { connectPaperFixture } from './lib/paper-fixture.mjs';
// Row 16: a 500-block paper types without lag and ops stay batched. Against the local server (so the
// network is not the variable): open a 500-block paper, type for two seconds near the end and measure
// keystroke-to-paint and how many ops batches leave the canvas, then scroll to the end and drag a block
// with the grip. Numbers are recorded in the result and in docs/EDITOR-PARITY.md.
//
// Budgets (stated here, checked below): keystroke-to-paint p95 ≤ 50 ms and max ≤ 150 ms at 500 blocks;
// no batch leaves while typing continues (the debounce resets per keystroke) and the run lands as ONE
// patch; the diff over 500 blocks (runToOps + projection) takes ≤ 150 ms; a drag lands as one batch
// and the server holds the same block order as the canvas.
import { _electron as electron } from './lib/playwright.mjs';
import { createRequire } from 'module';
import fs from 'fs'; import os from 'os'; import path from 'path';
import { publishFixture, getPaper, para } from './lib/paper-fixture.mjs';
import { fixtureFolder } from './lib/fixture-folder.mjs';
const require = createRequire(import.meta.url);
const SLUG = 'barkdown-editor-perf';
const N = 500;
const words = 'the canvas holds a long paper and every block is a row the author can reach without waiting'.split(' ');
const blocks = [{ type: 'heading', level: 1, text: 'Five hundred blocks of prose' }];
for (let i = 1; i < N; i++) {
  if (i % 40 === 0) blocks.push({ type: 'heading', level: 2, text: `Section ${i / 40}` });
  else if (i % 37 === 0) blocks.push({ type: 'blockquote', content: [{ type: 'text', value: `Quote ${i}: ${words.slice(0, 8).join(' ')}.` }] });
  else if (i % 53 === 0) blocks.push({ type: 'list', items: [{ content: [{ type: 'text', value: `item ${i} a` }] }, { content: [{ type: 'text', value: `item ${i} b` }] }] });
  else if (i % 97 === 0) blocks.push({ type: 'code', lang: 'sh', value: `echo block ${i}` });
  else blocks.push(para(`Block ${i}: ${words.slice(i % 5, (i % 5) + 10).join(' ')}.`));
}
publishFixture({ slug: SLUG, title: 'Five hundred blocks of prose', description: 'Scratch paper for Barkdown row 16: five hundred blocks the canvas must open, type into and reorder without lag, with the ops batched. Rewritten on every run of tests/editor-perf.live.mjs.', blocks });

// PROOF RUN, never merged. The caret step of row 16 exactly as it was, repeated on a fresh app each time:
// which block was the caret in when it was read, which block did the patch name, and where do the words end up?
const words2 = i => ` proof${String(i).padStart(2, '0')}x`;
const where = (blocks, t) => blocks.map((b, i) => ({ i, id: b.id, s: JSON.stringify(b) })).filter(b => b.s.includes(t.trim())).map(b => ({ index: b.i, id: b.id }));
const runs = [];
const REPS = 24;
for (let i = 0; i < REPS; i++) {
  const throttle = [1, 4, 10][i % 3], t = words2(i), r = { i, throttle };
  const userData = fixtureFolder('bd-perf-');
  const app = await electron.launch({ executablePath: require('electron'), args: [path.resolve('.'), '--legacy', `--user-data=${userData}`], env: { ...process.env, BARKDOWN_PROVIDER: 'api', ANTHROPIC_API_KEY: '' } });
  try {
    const page = await app.firstWindow();
    await page.waitForSelector('#bw-pages .bw-page-row');
    await page.setViewportSize({ width: 1400, height: 900 });
    await connectPaperFixture(page);
    await page.waitForFunction(() => window.__barkdown.state.barkparkDocs.length > 0, null, { timeout: 90000 });
    await openFixturePaper(page, SLUG);
    const pm = page.locator('.bw-paper-pane:not([hidden]) bp-paper-canvas .ProseMirror');
    await pm.waitFor({ timeout: 60000 });
    await page.waitForFunction(() => (document.querySelector('.bw-paper-pane:not([hidden]) #meta')?.textContent || '').includes('Editing live'), null, { timeout: 30000 });
    await page.evaluate(() => {
      const c = document.querySelector('.bw-paper-pane:not([hidden]) bp-paper-canvas');
      window.__proof = { ops: [], states: [] };
      c.addEventListener('bp-canvas-ops', e => window.__proof.ops.push(...(e.detail?.ops || []).map(o => ({ op: o.op, id: o.id, at: Math.round(performance.now()), text: JSON.stringify(o).slice(-160) }))));
      const s = document.querySelector('.bw-paper-pane:not([hidden]) #save-state');
      new MutationObserver(() => window.__proof.states.push([Math.round(performance.now()), s.textContent])).observe(s, { childList: true, characterData: true, subtree: true });
    });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });
    const target = pm.locator('p:has-text("Block 482:")').first();
    await target.scrollIntoViewIfNeeded();
    await target.click();
    r.caretWhenRead = await page.evaluate(() => { const ed = document.querySelector('.bw-paper-pane:not([hidden]) bp-paper-canvas')._editor; const $f = ed.state.selection.$from; const at = { index: $f.index(0), id: $f.node(1)?.attrs?.bpId ?? null, text: $f.parent.textContent.slice(0, 28) }; ed.commands.setTextSelection($f.end($f.depth)); ed.commands.focus(); return at; });
    await page.waitForTimeout(300);
    await page.keyboard.type(t, { delay: 15 });
    await page.waitForTimeout(700);
    await page.waitForFunction(() => !/Saving/.test(document.querySelector('.bw-paper-pane:not([hidden]) #save-state')?.textContent || ''), null, { timeout: 30000 }).catch(() => {});
    r.serverAtOnce = where(getPaper(SLUG).blocks, t);
    await page.waitForTimeout(3000);
    r.serverAfter3s = where(getPaper(SLUG).blocks, t);
    r.canvas = await page.evaluate(t => document.querySelector('.bw-paper-pane:not([hidden]) bp-paper-canvas')._editor.getJSON().content.map((n, i) => ({ index: i, id: n.attrs?.bpId ?? null, s: JSON.stringify(n) })).filter(n => n.s.includes(t)).map(({ index, id }) => ({ index, id })), t.trim());
    Object.assign(r, await page.evaluate(() => window.__proof));
  } catch (e) { r.error = e.message.slice(0, 300); }
  await app.close().catch(() => {}); fs.rmSync(userData, { recursive: true, force: true });
  runs.push(r); console.error(JSON.stringify(r));
}
// Nothing may be lost: every run's words are read back at the end, after every app is closed.
const last = getPaper(SLUG).blocks;
const block482 = last.findIndex(b => JSON.stringify(b).includes('Block 482:'));
for (const r of runs) r.serverAtTheEnd = where(last, words2(r.i));
const elsewhere = runs.filter(r => r.caretWhenRead && r.caretWhenRead.index !== block482), lost = runs.filter(r => !r.error && !r.serverAtTheEnd.length), late = runs.filter(r => !r.error && !r.serverAtOnce.length && r.serverAfter3s.length);
console.log(JSON.stringify({ summary: `${REPS - elsewhere.length}/${REPS} green`, block482, caretElsewhere: elsewhere.length, lost: lost.length, late: late.length, errors: runs.filter(r => r.error).length, results: runs }, null, 1));
process.exitCode = 1; // a proof, not a row: never green
