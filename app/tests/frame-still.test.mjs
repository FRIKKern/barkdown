// The visual tour holds each frame still (visual-still.mjs): hit-testing off, the pointer parked, quick open on
// its first hit (backlog 140). No browser: the page functions run in jsdom against quick open's markup
// (renderer/index.html) and a stand-in for its list that behaves as renderer/src/index.js does — the selected row
// follows pointermove, and the query field's input event selects the first hit and renders again, later. The
// stand-in is pinned to the app's source below, and the tour's source is read to show every frame uses the hold.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { STILL_STYLE_ID, PARK, holdFrame, releaseFrame } from './visual-still.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const HITS = ['Website', 'Interaction notes', 'Project editor', 'Side chat', 'Terminal'];

// Quick open's markup, and a list that selects like the app's.
function quickOpen({ open = true } = {}) {
  const dom = new JSDOM(`<!doctype html><head></head><body>
    <div class="bw-palette" id="bw-palette" role="dialog" aria-label="Quick open"${open ? '' : ' hidden'}>
      <input id="bw-palette-input" type="text"><div class="bw-palette-list" id="bw-palette-list" role="listbox"></div>
    </div></body>`, { runScripts: 'outside-only', pretendToBeVisual: true });
  const { document } = dom.window;
  const list = document.getElementById('bw-palette-list');
  let index = 0, renders = 0;
  const render = () => {
    renders++;
    list.innerHTML = HITS.map((label, n) => `<button type="button" role="option" data-palette="${n}" aria-selected="${n === index}">${label}</button>`).join('');
    list.querySelectorAll('[data-palette]').forEach(b => b.addEventListener('pointermove', () => {
      if (Number(b.dataset.palette) !== index) { index = Number(b.dataset.palette); list.querySelectorAll('[data-palette]').forEach(x => x.setAttribute('aria-selected', x === b)); }
    }));
  };
  // renderPalette is async: the list is drawn again after the input event returns.
  document.getElementById('bw-palette-input').addEventListener('input', () => { index = 0; setTimeout(render, 20); });
  render();
  return { dom, document, list, selected: () => list.querySelector('[aria-selected="true"]')?.textContent, renders: () => renders };
}

// A stand-in for Playwright's page: evaluate runs the function in the jsdom page, as page.evaluate does.
function stubPage(dom) {
  const log = [];
  const run = (fn, arg) => dom.window.eval(`(${fn})`)(arg);
  const styled = () => !!dom.window.document.getElementById(STILL_STYLE_ID);
  return {
    log,
    evaluate: async (fn, arg) => { log.push(['evaluate', fn.name]); return run(fn, arg); },
    waitForFunction: async (fn, arg, { timeout }) => {
      log.push(['wait', fn.name]);
      for (const end = Date.now() + timeout; Date.now() < end; await new Promise(r => setTimeout(r, 5))) if (run(fn, arg)) return true;
      throw Error(`waitForFunction ${fn.name} timed out`);
    },
    mouse: { move: async (x, y) => { log.push(['move', x, y, styled()]); } },
  };
}

test('a row the system cursor selected is put back to the first hit, with the pointer parked and hit-testing off', async () => {
  const { dom, document, list, selected, renders } = quickOpen();
  // The system cursor crosses the list on a real Mac window: the second row becomes the selected one.
  list.querySelectorAll('[data-palette]')[1].dispatchEvent(new dom.window.Event('pointermove'));
  assert.equal(selected(), 'Interaction notes');
  const page = stubPage(dom), before = renders();
  await holdFrame(page);
  assert.equal(selected(), 'Website', 'the first hit is selected');
  assert.equal(list.querySelectorAll('[aria-selected="true"]').length, 1, 'and only it');
  assert.equal(renders(), before + 1, "the list was drawn again by the app's own input handler");
  assert.equal(document.getElementById('bw-palette-input').value, '', 'the query is left as it was');
  const style = document.getElementById(STILL_STYLE_ID);
  assert.ok(style, 'hit-testing is off while the frame is taken');
  assert.match(style.textContent.replace(/\s/g, ''), /^\*,\*::before,\*::after\{pointer-events:none!important\}$/);
  assert.deepEqual(page.log, [
    ['evaluate', 'stillPointer'],
    ['move', PARK.x, PARK.y, true],
    ['evaluate', 'firstQuickOpenHit'],
    ['wait', 'quickOpenOnFirstHit'],
    ['evaluate', 'quickOpenAtTop'],
  ], 'hit-testing goes off before the pointer is parked, and the selection is reset after');
  await releaseFrame(page);
  assert.equal(document.getElementById(STILL_STYLE_ID), null, 'the next step gets its pointer back');
  dom.window.close();
});

test('the pointer is parked at the window corner, a place that exists at every tour width', () => {
  assert.deepEqual({ ...PARK }, { x: 0, y: 0 });
});

test('holding twice adds one style; with quick open closed nothing is dispatched or waited for', async () => {
  const { dom, document, renders } = quickOpen({ open: false });
  const page = stubPage(dom), before = renders();
  await holdFrame(page);
  await holdFrame(page);
  assert.equal(document.querySelectorAll(`#${STILL_STYLE_ID}`).length, 1);
  assert.equal(page.log.filter(([kind]) => kind === 'wait').length, 0);
  await new Promise(r => setTimeout(r, 40));
  assert.equal(renders(), before, 'a closed quick open is not drawn again');
  await releaseFrame(page);
  await releaseFrame(page);
  assert.equal(document.getElementById(STILL_STYLE_ID), null);
  dom.window.close();
});

// The stand-in above behaves as the app does; these rows fail if the app stops doing so.
test("the app's quick open: the selection follows pointermove, and the query's input event selects the first hit", () => {
  const source = fs.readFileSync(path.join(here, '../renderer/src/index.js'), 'utf8');
  assert.match(source, /b\.onpointermove = \(\) => \{ if \(Number\(b\.dataset\.palette\) !== paletteIndex\) \{ paletteIndex = Number\(b\.dataset\.palette\);/);
  assert.match(source, /paletteInput\.addEventListener\('input', \(\) => \{ paletteIndex = 0; renderPalette\(\); \}\);/);
  // The rows are drawn by quick-open.js (#233): the row at the index is the selected one.
  assert.match(source, /list\.innerHTML = quickOpenListHtml\(paletteItems, paletteIndex\);/);
  const rows = fs.readFileSync(path.join(here, '../renderer/src/quick-open.js'), 'utf8');
  assert.match(rows, /export function quickOpenListHtml\(items, index\)/);
  assert.match(rows, /aria-selected="\$\{n === index\}"/);
  const html = fs.readFileSync(path.join(here, '../renderer/index.html'), 'utf8');
  for (const id of ['bw-palette', 'bw-palette-input', 'bw-palette-list']) assert.match(html, new RegExp(`id="${id}"`));
});

test('every tour frame is held still before the check and the picture, and released right after', () => {
  const source = fs.readFileSync(path.join(here, 'visual-capture.mjs'), 'utf8');
  assert.match(source, /import \{ holdFrame, releaseFrame \} from '\.\/visual-still\.mjs';/);
  assert.match(source, /await act\(\);await holdFrame\(p\);await settled\(\);/);
  assert.match(source, /await refuseMachineText\(p\);await p\.screenshot\(\{[^}]*\}\);await releaseFrame\(p\);/);
  assert.doesNotMatch(source, /mouse\.move\(/, 'the pointer is parked only by holdFrame');
  assert.equal(source.split('screenshot(').length - 1, 1, 'the tour takes its pictures in one place');
});
