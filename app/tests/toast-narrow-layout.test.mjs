// Toasts never cover the account row (WCAG 2.4.11 Focus Not Obscured). At 390 px the red toasts ("The library did
// not answer…") floated bottom-right over the open sidebar and hid its account row: the connection badge and a
// focused Try again (connection-badge.js). No browser: renderer/styles.css is read as the window would apply it at
// a given width (top-level rules plus the max-/min-width media blocks that match), and the boxes of the toast stack
// and the account row are worked out from those declarations with plain arithmetic. Fails on train/5's CSS, where
// the stack is position:absolute at every width.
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
const px = value => { const m = /^(-?[\d.]+)px$/.exec(String(value).trim()); return m ? parseFloat(m[1]) : null; };
const vh = (value, height) => { const m = /^([\d.]+)vh$/.exec(String(value || '').trim()); return m ? parseFloat(m[1]) * height / 100 : (px(value) ?? Infinity); };
const overlap = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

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
    toasts = { left: 0, right: width, top: rowTwoBottom, bottom: height };
  }
  // The open sidebar, laid over the chat at narrow widths, is absolute in the app grid. With an explicit grid-row
  // its box is that grid area, row 2: from the 40 px header to where row 2 ends.
  const header = px(tracks[0]) ?? 40;
  const inRowTwo = sidebar['grid-row'] === '2';
  const sidebarBottom = sidebar.position === 'absolute' && inRowTwo ? rowTwoBottom : height;
  const sidebarWidth = sidebar.width ? Math.min(300, 0.86 * width) : 200;
  // The account row is the last thing in the sidebar (margin-top:auto), above its 10 px bottom padding, about
  // 44 px tall at 390 px where Try again wraps under the badge.
  const account = { left: 10, right: sidebarWidth - 10, top: sidebarBottom - 10 - 44, bottom: sidebarBottom - 10 };
  return { toasts, account, rowTwoBottom, header, floating, stack, sidebar };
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
  const { toasts, rowTwoBottom, floating, stack, sidebar } = layout(390, 844);
  assert.equal(floating, false, 'the stack does not float over the window at narrow widths');
  assert.ok(toasts.top >= rowTwoBottom, 'the stack begins below row 2');
  assert.equal(sidebar.position, 'absolute', 'the open sidebar is laid over the chat');
  assert.equal(sidebar['grid-row'], '2', 'and stays in row 2, which ends above the toasts');
  assert.ok(Number(stack['z-index']) > 6, 'the toasts paint above the open sidebar and its dimming layer');
});

test('390 px: many toasts cannot squeeze the app away; the stack stops at 40% of the window and scrolls', () => {
  const { rowTwoBottom, stack } = layout(390, 844, 12);
  assert.ok(rowTwoBottom >= 844 * 0.6, `row 2 keeps at least 60% of the window: ends at ${rowTwoBottom}`);
  assert.equal(stack['overflow-y'], 'auto');
  assert.equal(stack['pointer-events'], 'auto', 'the stack can be scrolled; nothing else is under it in its own row');
});

test('an empty stack takes no room at narrow widths', () => {
  const stack = computed(390, '.bw-toasts');
  assert.equal(px(stack['padding']?.split(' ')[0]) ?? 0, 0, 'no top padding on the empty row');
  assert.equal(layout(390, 844, 0).rowTwoBottom, 844);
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
