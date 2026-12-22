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
import { waitForPaperCaret } from './helpers/native-paper-caret.mjs';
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
// LOGGING RUN, never merged. Row 16 as it is, with a trace: which element has focus and takes each key, which block the
// caret is in, what is sent, what the page and the server hold. Part A types on purpose into known blocks to learn the
// grip's height for each; part B repeats the ordinary row on a fresh app and a fresh paper until the time is used.
const began = Date.now(), ROOM_MS = 33 * 60 * 1000;
const letters = 'bcdfghjklmnprstv', vowels = 'aeiou';
const fake = n => Array.from({ length: n }, (_, k) => (k % 2 ? vowels[Math.floor(Math.random() * 5)] : letters[Math.floor(Math.random() * 16)])).join('');
const plain = b => { const out = []; const walk = v => { if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') { if (typeof v.value === 'string') out.push(v.value); else if (typeof v.text === 'string') out.push(v.text); for (const k of ['content', 'items', 'children']) if (v[k]) walk(v[k]); } }; walk(b); return out.join(''); };
const text = ' typed for two seconds while five hundred blocks sit in the same paper';
const CANVAS = '.bw-paper-pane:not([hidden]) bp-paper-canvas';

async function once(n, place) {
  const r = { n, place: place ?? 'the row itself' }, slug = `barkdown-editor-perf-${n}-${fake(5)}`;
  publishFixture({ slug, title: `${fake(4)} ${fake(7)} ${fake(6)} of prose`, description: 'Scratch paper for Barkdown row 16: five hundred blocks the canvas must open, type into and reorder without lag, with the ops batched.', blocks });
  const original = getPaper(slug).blocks.map(b => ({ id: b.id, t: plain(b) }));
  const changed = () => { const now = getPaper(slug).blocks; return { count: now.length, changed: now.map((b, i) => ({ i, id: b.id, t: plain(b) })).filter(b => (original.find(o => o.id === b.id) || {}).t !== b.t) }; };
  const userData = fixtureFolder('bd-perf-');
  const start = () => electron.launch({ executablePath: require('electron'), args: [path.resolve('.'), '--legacy', `--user-data=${userData}`], env: { ...process.env, BARKDOWN_PROVIDER: 'api', ANTHROPIC_API_KEY: '' } });
  const app = await start();
  try {
    const page = await app.firstWindow(); const errors = [];
    page.on('pageerror', e => errors.push('PAGE ' + e.message)); page.on('console', m => { if (m.type() === 'error') errors.push('CONSOLE ' + m.text().slice(0, 200)); });
    await page.waitForSelector('#bw-pages .bw-page-row');
    await page.setViewportSize({ width: 1400, height: 900 });
    await connectPaperFixture(page);
    await page.waitForFunction(() => window.__barkdown.state.barkparkDocs.length > 0, null, { timeout: 90000 });
    await openFixturePaper(page, slug);
    await page.waitForSelector(CANVAS + ' .ProseMirror', { timeout: 60000 });
    await page.waitForFunction(() => (document.querySelector('.bw-paper-pane:not([hidden]) #meta')?.textContent || '').includes('Editing live'), null, { timeout: 30000 });
    const pm = page.locator(CANVAS + ' .ProseMirror');
    await page.evaluate(sel => {
      const c = document.querySelector(sel), ed = c._editor, name = e => e ? e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (typeof e.className === 'string' && e.className ? '.' + e.className.split(' ')[0] : '') : null;
      const T = window.__t = { log: [], ops: [], states: [], keys: 0 }, at = () => Math.round(performance.now());
      const note = (kind, extra) => { const $f = ed.state.selection.$from, line = [kind, 'focus ' + name(document.activeElement), 'editor focus ' + ed.view.hasFocus(), 'caret in ' + $f.index(0), extra || ''].join(' | '); const last = T.log.at(-1); if (last && last.line === line) { last.times++; last.to = at(); } else T.log.push({ line, times: 1, from: at(), to: at() }); };
      T.note = note;
      window.addEventListener('keydown', e => { T.keys++; note('key', 'taken by ' + name(e.target) + (e.defaultPrevented ? ', stopped' : '')); }, true);
      window.addEventListener('focusin', e => note('focus moved to ' + name(e.target)), true);
      ed.on('transaction', ({ transaction }) => { if (transaction.docChanged) note('text changed'); });
      c.addEventListener('bp-canvas-ops', e => T.ops.push({ at: at(), seq: e.detail?.seq, ops: (e.detail?.ops || []).map(o => ({ op: o.op, id: o.id, json: JSON.stringify(o).slice(0, 700) })) }));
      const s = document.querySelector('.bw-paper-pane:not([hidden]) #save-state');
      new MutationObserver(() => T.states.push([at(), s.textContent])).observe(s, { childList: true, characterData: true, subtree: true });
    }, CANVAS);
    // The row's own steps from here.
    const target = pm.locator('p:has-text("Block 482:")').first();
    await target.scrollIntoViewIfNeeded();
    // The disturbance, right after the click: the caret stays in the title, or comes to the clicked block a second late.
    const disturb = async () => { if (place.includes('undisturbed')) return; await page.waitForTimeout(300); await page.evaluate(([sel, late]) => { const ed = document.querySelector(sel)._editor, clicked = ed.state.selection.from; let mid = 0; ed.state.doc.forEach((node, at) => { if (node.textContent.startsWith('Block 482:')) mid = at + 12; }); ed.commands.setTextSelection(1); window.__t.note('caret put in the title on purpose, was ' + clicked); if (late) setTimeout(() => { ed.commands.setTextSelection(mid); window.__t.note('the late click arrives'); }, 1000); }, [CANVAS, place.includes('late')]); };
    if (place.startsWith('first version')) {
  await target.click(); await disturb();
  // The click may not have reached the editor's own selection yet, so the caret is never read back from it: the
  // paragraph is found in the document and the caret put at its end. Then wait until page and editor agree.
  const typedInto = await page.evaluate(() => {
    const ed = document.querySelector('.bw-paper-pane:not([hidden]) bp-paper-canvas')._editor; let found = null;
    ed.state.doc.forEach((node, at) => { if (!found && node.textContent.startsWith('Block 482:')) found = { id: node.attrs.bpId, end: at + node.nodeSize - 1, text: node.textContent }; });
    ed.commands.setTextSelection(found.end); ed.commands.focus(); return found;
  });
  await waitForPaperCaret(page, { text: typedInto.text, edge: 'end', position: typedInto.end });
    } else {
  // The paragraph is read from the document; the caret is left alone until the click itself has landed there. A click
  // that leaves the caret in another block, the title say, fails here. Only then is the caret moved to the end.
  const typedInto = await page.evaluate(() => {
    const ed = document.querySelector('.bw-paper-pane:not([hidden]) bp-paper-canvas')._editor; let found = null;
    ed.state.doc.forEach((node, at) => { if (!found && node.textContent.startsWith('Block 482:')) found = { id: node.attrs.bpId, end: at + node.nodeSize - 1, text: node.textContent }; });
    return found;
  });
  await target.click(); await disturb();
  await waitForPaperCaret(page, { type: 'paragraph', text: typedInto.text });
  await page.evaluate(end => { const ed = document.querySelector('.bw-paper-pane:not([hidden]) bp-paper-canvas')._editor; ed.commands.setTextSelection(end); ed.commands.focus(); }, typedInto.end);
  await waitForPaperCaret(page, { type: 'paragraph', text: typedInto.text, edge: 'end', position: typedInto.end });
    }
    await page.waitForTimeout(300);
    await page.evaluate(() => window.__t.note('before typing'));
    await page.keyboard.type(text, { delay: 28 });
    await page.waitForTimeout(700);
    await page.waitForFunction(() => !/Saving/.test(document.querySelector('.bw-paper-pane:not([hidden]) #save-state')?.textContent || ''), null, { timeout: 30000 }).catch(() => {}); await page.waitForTimeout(400);
    let has = false; for (let k = 0; k < 20 && !has; k++) { const b = getPaper(slug).blocks.find(x => plain(x).startsWith('Block 482:')); has = !!b && plain(b).endsWith(text); }
    r.serverHasText = has;
    r.server = changed();
    r.page = await page.evaluate(([sel, orig]) => { const doc = document.querySelector(sel)._editor.state.doc; const out = []; doc.forEach((node, _, i) => { if (node.textContent !== (orig[i] || {}).t && !(node.type.name.includes('List') || node.type.name === 'bulletList')) out.push({ i, id: node.attrs.bpId ?? null, t: node.textContent }); }); return { count: doc.childCount, differs: out.slice(0, 12) }; }, [CANVAS, original]);
    r.pending = await page.evaluate(sel => !!document.querySelector(sel).hasPendingChanges?.(), CANVAS);
    // The grip, measured as the drag check does.
    const src = pm.locator('p:has-text("Block 496:")').first(), dst = pm.locator('p:has-text("Block 494:")').first();
    await src.scrollIntoViewIfNeeded(); await page.waitForTimeout(200);
    const sb = await src.boundingBox(); await dst.boundingBox();
    await page.mouse.move(sb.x + 40, sb.y + sb.height / 2); await page.waitForTimeout(250);
    r.gripY = (await page.locator('body .bp-block-handle__grip, .bw-paper-pane:not([hidden]) .bp-block-handle__grip').first().boundingBox())?.y;
    r.blockY = sb.y;
    Object.assign(r, await page.evaluate(() => { const { log, ops, states, keys } = window.__t; return { keys, log, ops, states }; })); r.errors = errors;
    if (place === undefined && !has) {
      await page.waitForTimeout(10000); r.serverAfter10s = changed();
      r.wholePage = await page.evaluate(sel => { const out = []; document.querySelector(sel)._editor.state.doc.forEach((n, _, i) => out.push(i + ' ' + n.textContent)); return out; }, CANVAS);
      await app.close(); const again = await start(); const p2 = await again.firstWindow(); await p2.waitForSelector('#bw-pages .bw-page-row'); await p2.waitForTimeout(5000); r.serverAfterRestart = changed(); await again.close();
    }
  } catch (e) { r.error = e.message.slice(0, 400); }
  await app.close().catch(() => {}); fs.rmSync(userData, { recursive: true, force: true });
  const ordinary = place === undefined && r.serverHasText && r.server?.changed.length === 1;
  console.error(JSON.stringify(ordinary ? { ...r, ops: r.ops.map(o => ({ ...o, ops: o.ops.map(({ op, id }) => ({ op, id })) })), page: undefined } : r));
  return r;
}
const out = []; let n = 0;
const plan = [...Array(3).fill(['first version, stays in the title', 'new version, stays in the title', 'first version, late click', 'new version, late click']).flat(), ...Array(12).fill('new version, undisturbed')];
for (const place of plan) out.push(await once(n++, place));
console.log(JSON.stringify({ summary: 'proof, read the runs', runs: out.map(r => ({ steps: r.place, wordsAtEndOf482: r.serverHasText, changed: r.server?.changed.map(c => [c.i, c.t.slice(0, 160)]), firstKey: r.log?.find(l => l.line.startsWith('key'))?.line, error: r.error?.split('\n')[0] })), results: [] }, null, 1));
process.exitCode = 1; // a proof, not a row: never green
