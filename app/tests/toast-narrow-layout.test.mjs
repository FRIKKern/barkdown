// Toasts never cover the account row (WCAG 2.4.11 Focus Not Obscured). At 390 px the red toasts ("The library did
// not answer…") floated bottom-right over the open sidebar and hid its account row: the connection badge and a
// focused Try again (connection-badge.js). No browser: renderer/styles.css is read as the window would apply it at
// a given width (top-level rules plus the max-/min-width media blocks that match), and the boxes of the toast stack
// and the account row are worked out from those declarations. Fails on train/5's CSS, where the stack is
// position:absolute at every width.
// The open sidebar is an absolute box in the app grid. Its box is its grid area only along the lines it names: CSS
// Grid 2, "Absolutely-positioned grid items", an `auto` line is the grid container's padding edge. #271 gave it
// grid-row:2 alone (end line auto), so in the real app (the Air, 390 px, 858f626e) it still ran to the bottom of
// the window, under the toast row, though arithmetic that took grid-row:2 as "row 2" passed. The boxes below
// resolve the lines as the spec does, and the guard reads the end line itself. Measured in Electron:
// tests/toast-narrow-layout.live.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

const css = fs.readFileSync(new URL('../renderer/styles.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const html = fs.readFileSync(new URL('../renderer/index.html', import.meta.url), 'utf8');

// [{ media, selectors, decls }] in source order; media is '' for a top-level rule. One level of @media nesting,
// which is all styles.css uses.
function rules(text) {
  const out = [];
  let i = 0;
  const block = (from) => { let depth = 0; for (let j = from; j < text.length; j++) { if (text[j] === '{') depth++; else if (text[j] === '}' && --depth === 0) return j; } return text.length; };
  const plain = (body, media) => {
    for (const match of body.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const decls = {};
      for (const part of match[2].split(';')) { const at = part.indexOf(':'); if (at > 0) decls[part.slice(0, at).trim()] = part.slice(at + 1).trim().replace(/!important$/, ''); }
      out.push({ media, selectors: match[1].split(',').map(s => s.trim()), decls });
    }
  };
  while (i < text.length) {
    const open = text.indexOf('{', i);
    if (open < 0) break;
    const head = text.slice(i, open).trim();
    const end = block(open);
    if (head.startsWith('@media')) plain(text.slice(open + 1, end), head.slice(6).trim());
    else if (!head.startsWith('@')) plain(text.slice(i, end + 1), '');
    i = end + 1;
  }
  return out;
}
const ALL = rules(css);

// Does a media query hold in a window `width` px wide? Only width features count; a query that also asks for
// anything else (motion, hover, colour scheme) is left out, as none of those place the toasts or the sidebar.
function holds(media, width) {
  if (!media) return true;
  return media.split(',').some(query => {
    const features = [...query.matchAll(/\(([^)]*)\)/g)].map(m => m[1].replace(/\s/g, ''));
    if (!features.length) return false;
    return features.every(feature => {
      const [name, value] = feature.split(':');
      if (name === 'max-width') return width <= parseFloat(value);
      if (name === 'min-width') return width >= parseFloat(value);
      return false;
    });
  });
}
// What one of the given exact selectors ends up with at that width, later rules winning (the selectors passed are
// listed from least to most specific, so a later one also wins over an earlier one).
function computed(width, ...selectors) {
  const result = {};
  for (const selector of selectors) for (const rule of ALL) if (rule.selectors.includes(selector) && holds(rule.media, width)) Object.assign(result, rule.decls);
  return result;
}
const px = value => { const v = String(value).trim(); if (v === '0') return 0; const m = /^(-?[\d.]+)px$/.exec(v); return m ? parseFloat(m[1]) : null; };
const vh = (value, height) => { const m = /^([\d.]+)vh$/.exec(String(value || '').trim()); return m ? parseFloat(m[1]) * height / 100 : (px(value) ?? Infinity); };
const overlap = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

// grid-row / grid-row-start / grid-row-end (and grid-column) as longhands: { start, end }, each a line number, a
// `span n`, or 'auto'. "2" is 2 / auto; "2/3" is 2 / 3; later declarations win over earlier ones.
function lines(decls, axis) {
  const out = { start: 'auto', end: 'auto' };
  for (const [name, value] of Object.entries(decls)) {
    const v = String(value).trim().replace(/\s+/g, ' ');
    if (name === `grid-${axis}`) { const [a, b] = v.split('/').map(x => x.trim()); out.start = a; out.end = b ?? (/^-?\d+$/.test(a) ? 'auto' : a); }
    else if (name === `grid-${axis}-start`) out.start = v;
    else if (name === `grid-${axis}-end`) out.end = v;
  }
  return out;
}
// Where an absolutely positioned grid child's containing block ends along the rows: the end line it names (or
// start + span), or, for an `auto` end, the grid container's bottom padding edge (CSS Grid 2, §9.1). A negative
// line counts back from the last of the `count` rows' lines (-1 is line count + 1).
function absoluteRowEnd({ start, end }, count) {
  if (/^-?\d+$/.test(end)) return Number(end) < 0 ? count + 2 + Number(end) : Number(end);
  const span = /^span (\d+)$/.exec(end);
  if (span && /^\d+$/.test(start)) return Number(start) + Number(span[1]);
  return 'padding-edge';
}

// The toast stack and the open sidebar's account row in a window `width` × `height` with `count` toasts, each
// `toastHeight` px (a red library toast wraps to three lines at 390 px). Boxes are { left, right, top, bottom }.
function layout(width, height, count = 3, toastHeight = 58) {
  const app = computed(width, '.bw');
  const stack = computed(width, '.bw-toasts');
  const sidebar = computed(width, '.bw-sidebar', '.bw.bw-pages-open .bw-sidebar');
  const tracks = (app['grid-template-rows'] || '').match(/minmax\([^)]*\)|\S+/g) || [];
  const gap = px(stack.gap) ?? 0;
  const content = count * toastHeight + Math.max(0, count - 1) * gap + (count ? 8 + 12 : 0);
  const floating = ['absolute', 'fixed'].includes(stack.position);
  let toasts, rowTwoBottom = height;
  // Line n of the rows is at lineAt[n - 1]: the header, then row 2 up to the toast row, then the window's bottom.
  let lineAt = [0, px(tracks[0]) ?? 40, height, height];
  if (floating) {
    const right = px(stack.right) ?? 0, bottom = px(stack.bottom) ?? 0;
    const toastWidth = Math.min(px(computed(width, '.bw-toast')['max-width']) ?? Infinity, width - right);
    toasts = { left: width - right - toastWidth, right: width - right, top: height - bottom - content, bottom: height - bottom };
  } else {
    // In the flow of the app grid: its own row, the last track, as tall as its toasts up to its max-height.
    assert.equal(stack['grid-row'], String(tracks.length), 'the stack sits in the last row of the app grid');
    assert.equal(tracks.at(-1), 'auto', 'the last row is as tall as the toasts in it');
    const rowHeight = Math.min(content, vh(stack['max-height'], height));
    rowTwoBottom = height - rowHeight;
    lineAt = [0, px(tracks[0]) ?? 40, rowTwoBottom, height];
    toasts = { left: 0, right: width, top: rowTwoBottom, bottom: height };
  }
  // The open sidebar, laid over the chat at narrow widths, is absolute in the app grid: its bottom is the end line
  // it names, or the bottom of the window (the grid's padding edge) when that line is auto.
  const header = px(tracks[0]) ?? 40;
  const rowEnd = sidebar.position === 'absolute' ? absoluteRowEnd(lines(sidebar, 'row'), tracks.length) : 'padding-edge';
  const sidebarBottom = (typeof rowEnd === 'number' ? lineAt[rowEnd - 1] ?? NaN : height) - (px(sidebar.bottom) ?? 0);
  const sidebarWidth = sidebar.width ? Math.min(300, 0.86 * width) : 200;
  // The account row is the last thing in the sidebar (margin-top:auto), above its 10 px bottom padding, about
  // 44 px tall at 390 px where Try again wraps under the badge.
  const account = { left: 10, right: sidebarWidth - 10, top: sidebarBottom - 10 - 44, bottom: sidebarBottom - 10 };
  assert.ok(Number.isFinite(sidebarBottom), `the open sidebar's end line ${rowEnd} is a line of the grid`);
  return { toasts, account, rowTwoBottom, sidebarBottom, header, floating, stack, sidebar };
}

test('#bw-toasts is a child of the app grid, so a grid row places it', () => {
  const doc = new JSDOM(html).window.document;
  assert.equal(doc.getElementById('bw-toasts').parentElement, doc.getElementById('app'));
  assert.ok(doc.getElementById('app').classList.contains('bw'));
  assert.ok(doc.querySelector('#bw-sidebar .bw-account #bw-connection-retry'), 'Try again is in the account row of the sidebar');
});

for (const width of [390, 320, 560, 760]) {
  test(`${width} px, sidebar open, three toasts: no toast covers the account row, its badge or Try again`, () => {
    const { toasts, account } = layout(width, 844);
    assert.equal(overlap(toasts, account), false, `toasts ${JSON.stringify(toasts)} cover the account row ${JSON.stringify(account)}`);
  });
}

test('390 px: the toasts start where row 2 ends, so nothing in row 2 (sidebar, chat, composer) is under them', () => {
  const { toasts, rowTwoBottom, sidebarBottom, floating, stack, sidebar } = layout(390, 844);
  assert.equal(floating, false, 'the stack does not float over the window at narrow widths');
  assert.ok(toasts.top >= rowTwoBottom, 'the stack begins below row 2');
  assert.equal(sidebar.position, 'absolute', 'the open sidebar is laid over the chat');
  assert.ok(sidebarBottom <= toasts.top, `the open sidebar ends at ${sidebarBottom}, above the toasts at ${toasts.top}`);
  assert.ok(Number(stack['z-index']) > 6, 'the toasts paint above the open sidebar and its dimming layer');
});

// The guard on the rule itself: what an absolute grid child's box is, read from the declarations that make it.
for (const width of [390, 320, 760]) {
  test(`${width} px: the open sidebar and its dimming layer name the end of row 2, so their box is not the whole grid`, () => {
    const tracks = (computed(width, '.bw')['grid-template-rows'] || '').match(/minmax\([^)]*\)|\S+/g) || [];
    const toastRow = Number(computed(width, '.bw-toasts')['grid-row']);
    assert.equal(toastRow, tracks.length, 'the toasts are the last row');
    for (const selectors of [['.bw-sidebar', '.bw.bw-pages-open .bw-sidebar'], ['.bw.bw-pages-open::before']]) {
      const box = computed(width, ...selectors);
      const name = selectors.at(-1);
      assert.equal(box.position, 'absolute', `${name} is laid over the chat`);
      const rows = lines(box, 'row');
      assert.equal(rows.start, '2', `${name} starts at row 2, under the 40 px header`);
      assert.equal(absoluteRowEnd(rows, tracks.length), toastRow, `${name} names its end line (grid-row: ${box['grid-row'] ?? 'none'}); an auto end is the grid's bottom edge, under the toasts`);
      const bottom = box.bottom ?? (box.inset ? box.inset.split(/\s+/)[2] ?? box.inset.split(/\s+/)[0] : undefined);
      assert.equal(px(bottom), 0, `${name} reaches the end of row 2, so with no toast it reaches the window's bottom`);
    }
    // The chat and the work tab are not laid over anything: in the grid's flow, they end with row 2.
    for (const name of ['.bw-chat', '.bw-workspace']) {
      const box = computed(width, name);
      assert.ok(!['absolute', 'fixed'].includes(box.position), `${name} stays in the grid's flow`);
      assert.equal(lines(box, 'row').start, '2', `${name} is in row 2`);
    }
  });
}

test('390 px: many toasts cannot squeeze the app away; the stack stops at 40% of the window and scrolls', () => {
  const { rowTwoBottom, stack } = layout(390, 844, 12);
  assert.ok(rowTwoBottom >= 844 * 0.6, `row 2 keeps at least 60% of the window: ends at ${rowTwoBottom}`);
  assert.equal(stack['overflow-y'], 'auto');
  assert.equal(stack['pointer-events'], 'auto', 'the stack can be scrolled; nothing else is under it in its own row');
});

test('an empty stack takes no room at narrow widths, and the open sidebar then reaches the bottom of the window', () => {
  const stack = computed(390, '.bw-toasts');
  assert.equal(px(stack['padding']?.split(' ')[0]) ?? 0, 0, 'no top padding on the empty row');
  for (const name of ['padding-top', 'padding-bottom', 'border', 'border-top', 'border-bottom', 'min-height', 'height']) assert.equal(stack[name], undefined, `no ${name} on the stack`);
  assert.equal(computed(390, '.bw')['row-gap'] ?? computed(390, '.bw').gap, undefined, 'no gap between the app\'s rows');
  const empty = layout(390, 844, 0);
  assert.equal(empty.rowTwoBottom, 844);
  assert.equal(empty.sidebarBottom, 844, 'no strip under the open sidebar');
});

for (const width of [1280, 761]) {
  test(`${width} px: toasts still float bottom-right and stay clear of the widest sidebar`, () => {
    const { toasts, floating } = layout(width, 800);
    assert.equal(floating, true, 'wide windows keep the floating stack');
    // The sidebar is clamp(160px, preferred, min(420px, 100vw - 520px)) wide (.bw in styles.css).
    const widest = Math.min(420, width - 520);
    assert.ok(toasts.left > widest, `the stack starts at ${toasts.left}, right of the sidebar's ${widest} px`);
  });
}
