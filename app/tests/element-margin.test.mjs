// An element's picture keeps 8 px of the page around it (lib/element-margin.mjs), so the Token field's focus ring
// in Settings › Cloud sync (2 px outline + 2 px offset, the field as wide as #bp-sync) is whole in
// shots:sync-locked (backlog 139). No browser: the clip is plain arithmetic, the call is checked on stand-ins, and
// the screenshot check's source is read to show every element picture goes through it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { MARGIN, marginClip, pageExtent, withMargin } from './lib/element-margin.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const page = (width, height, scrollX = 0, scrollY = 0) => ({ width, height, scrollX, scrollY });
// The focus ring reaches 4 px outside the field (outline 2 px + offset 2 px, renderer/styles.css).
const RING = 4;

test('the margin is at least the focus ring and 4 px more', () => {
  assert.equal(MARGIN, 8);
  assert.ok(MARGIN >= RING + 4);
});

test('#bp-sync at 390 px: the clip is 8 px wider on every side, so the ring around a full-width field is inside it', () => {
  // .bw-settings-body has 28 px padding; the Token field is as wide as #bp-sync.
  const sync = { x: 28, y: 120, width: 334, height: 260 };
  const clip = marginClip(sync, page(390, 1800));
  assert.deepEqual(clip, { x: 20, y: 112, width: 350, height: 276 });
  const field = { left: sync.x, right: sync.x + sync.width };
  assert.ok(clip.x <= field.left - RING - 4, 'room left of the ring');
  assert.ok(clip.x + clip.width >= field.right + RING + 4, 'room right of the ring');
  // Before: the picture was the element's own box, and the ring fell outside it.
  assert.ok(sync.x > field.left - RING && sync.x + sync.width < field.right + RING, 'the bare box cuts the ring');
});

test('a box in fractional pixels is enclosed in whole pixels before the margin', () => {
  assert.deepEqual(marginClip({ x: 30.4, y: 40.6, width: 100.2, height: 20.1 }, page(800, 600)), { x: 22, y: 32, width: 117, height: 37 });
});

test('a scrolled page: the box is moved by the scroll into page coordinates', () => {
  assert.deepEqual(marginClip({ x: 50, y: 10, width: 100, height: 40 }, page(1000, 3000, 0, 900)), { x: 42, y: 902, width: 116, height: 56 });
});

test("the margin is cut at the page's edges, never below 0 or past the page", () => {
  assert.deepEqual(marginClip({ x: 0, y: 3, width: 390, height: 50 }, page(390, 844)), { x: 0, y: 0, width: 390, height: 61 });
  assert.deepEqual(marginClip({ x: 300, y: 800, width: 90, height: 44 }, page(390, 844)), { x: 292, y: 792, width: 98, height: 52 });
});

test('no clip for an element with no box, no size, or nothing on the page', () => {
  assert.equal(marginClip(null, page(100, 100)), null);
  assert.equal(marginClip({ x: 10, y: 10, width: 0, height: 10 }, page(100, 100)), null);
  assert.equal(marginClip({ x: 200, y: 10, width: 10, height: 10 }, page(100, 100), 0), null);
});

test('withMargin brings the element into view, then sends a whole-page picture with the clip and the same options', async () => {
  const calls = [];
  const element = { scrollIntoViewIfNeeded: async o => { calls.push(['scroll', o]); }, boundingBox: async () => { calls.push(['box']); return { x: 28, y: 120, width: 334, height: 260 }; } };
  const tab = { evaluate: async fn => { calls.push(['extent', fn === pageExtent]); return page(390, 1800); } };
  const params = { timeout: 30000, type: 'png', caret: 'hide', animations: 'disabled' };
  const [target, args] = await withMargin(element, tab, params);
  assert.deepEqual(calls, [['scroll', { timeout: 30000 }], ['box'], ['extent', true]]);
  assert.equal(target, tab, 'the picture is taken of the page');
  assert.deepEqual(args, { ...params, fullPage: true, clip: { x: 20, y: 112, width: 350, height: 276 } });
});

test("an element with no box is left to Playwright's own element picture, and its error", async () => {
  const element = { scrollIntoViewIfNeeded: async () => {}, boundingBox: async () => null };
  const params = { timeout: 1000 };
  const [target, args] = await withMargin(element, { evaluate: async () => page(10, 10) }, params);
  assert.equal(target, element);
  assert.equal(args, params);
});

test('pageExtent runs in a page on its own globals and gives the scroll and a size', () => {
  const { window } = new JSDOM('<!doctype html><body><p>x</p></body>', { runScripts: 'outside-only' });
  const extent = window.eval(`(${pageExtent})`)();
  assert.deepEqual(Object.keys(extent), ['scrollX', 'scrollY', 'width', 'height']);
  for (const value of Object.values(extent)) assert.equal(typeof value, 'number');
  window.close();
});

test("the screenshot check sends every element's picture through withMargin", () => {
  const helper = fs.readFileSync(path.join(here, 'lib/playwright.mjs'), 'utf8');
  assert.match(helper, /import \{ withMargin \} from '\.\/element-margin\.mjs';/);
  assert.match(helper, /object\._type === 'ElementHandle' \? await withMargin\(object, page, params\) : \[object, params\]/);
  assert.match(helper, /send\.call\(this, target, method, args, options\)/);
});
