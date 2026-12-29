// A Paper note's Outline (renderer/src/note-outline.js) from the keyboard and to a screen reader, in jsdom
// against the real noteOutline: the panel is one Tab stop; Enter on the Outline button goes into the list;
// a redraw keeps focus on the same row but never pulls it back from somewhere else; Escape goes back to the
// note (to the heading just chosen) or closes the narrow panel onto its button; a jump is said once, only
// when its scroll has landed, only for the newest jump, and never from a closed tab.
// The fake app is the Paper tab's side (tabs/paper.js): its pane and scroller, an editor with a view and
// commands, and the tab's options (isOpen, setOpen, title, takePosition), which record every write.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><body><textarea id="composer"></textarea><main id="tabs"></main></body>', { url: 'http://localhost', pretendToBeVisual: true });
const w = dom.window;
for (const name of ['window', 'document', 'HTMLElement', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'MutationObserver', 'requestAnimationFrame', 'cancelAnimationFrame']) globalThis[name] = w[name];
globalThis.ResizeObserver = w.ResizeObserver = class { observe() {} disconnect() {} };
let reducedMotion = false, narrow = false;
globalThis.matchMedia = w.matchMedia = query => ({ matches: /reduce/.test(query) && reducedMotion });
// The narrow layout's container query, as getComputedStyle reports it.
globalThis.getComputedStyle = w.getComputedStyle = node => ({ position: narrow && node.classList?.contains('bw-outline') ? 'absolute' : 'static' });
// Laid out: every element has a box; a heading's top is its data-top less the scroller's scroll.
w.Element.prototype.getClientRects = function () { return [{}]; };
w.Element.prototype.getBoundingClientRect = function () {
  const top = this.dataset?.top != null ? Number(this.dataset.top) - (this.closest('.scroller')?.scrollTop || 0) : 0;
  return { top, bottom: top + 20, left: 0, right: 0, width: 0, height: 20 };
};
const { noteOutline } = await import('../renderer/src/note-outline.js');

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const frame = () => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
const key = (target, name, extra = {}) => target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...extra }));

let last = null;
function mount({ open = true, levels = [], headings = ['Gear', 'Tent', 'Food'] } = {}) {
  last?.close();
  reducedMotion = false; narrow = false;
  const pane = document.createElement('section'), scroller = document.createElement('div');
  scroller.className = 'scroller'; pane.append(scroller); document.getElementById('tabs').append(pane);
  let scrollTop = 0;
  const scrolls = [];
  Object.defineProperties(scroller, {
    scrollTop: { configurable: true, get: () => scrollTop, set: value => { scrollTop = value; } },
    clientHeight: { configurable: true, value: 600 }, scrollHeight: { configurable: true, value: 5000 },
  });
  // A smooth scroll only starts; the test lands it (or not) with land(). An instant one is there at once.
  scroller.scrollTo = ({ top, behavior }) => { scrolls.push({ top, behavior }); if (behavior === 'auto') scrollTop = top; };
  const land = top => { scrollTop = top; scroller.dispatchEvent(new Event('scrollend')); };

  const canvas = document.createElement('div'), pm = document.createElement('div');
  pm.className = 'ProseMirror'; pm.tabIndex = 0; canvas.append(pm); scroller.append(canvas);
  const selections = [];
  const positions = new Map();
  canvas._editor = {
    view: { dom: pm, posAtDOM: node => positions.get(node), focus: () => pm.focus() },
    commands: { setTextSelection: pos => selections.push(pos) },
    state: {},
  };
  const setHeadings = list => {
    pm.replaceChildren();
    const title = document.createElement('h1'); title.textContent = 'Trip'; title.dataset.top = '0'; pm.append(title);
    list.forEach((text, i) => {
      const h = document.createElement('h' + (levels[i] ?? 2)); h.textContent = text; h.dataset.top = String(1000 + i * 250); positions.set(h, 10 + i * 100);
      const p = document.createElement('p'); p.textContent = 'some words here';
      pm.append(h, p);
    });
  };
  setHeadings(headings);

  const tab = { outlineOpen: open }, writes = [];
  const outline = noteOutline(pane, scroller, {
    isOpen: () => tab.outlineOpen,
    setOpen: value => { writes.push(value); tab.outlineOpen = value; },
    title: () => 'Trip', takePosition: () => {},
  });
  pane.prepend(outline.button);
  outline.watch(canvas);
  const status = pane.querySelector('.bw-outline-status'), said = [];
  new MutationObserver(() => { if (status.textContent) said.push(status.textContent); }).observe(status, { childList: true, characterData: true, subtree: true });
  let closed = false;
  return last = {
    pane, scroller, canvas, pm, outline, tab, writes, scrolls, selections, status, said, land, setHeadings,
    panel: outline.panel, button: outline.button,
    rows: () => [...pane.querySelectorAll('.bw-outline-title, .bw-outline-row')],
    row: text => [...pane.querySelectorAll('.bw-outline-row')].find(node => node.textContent === text),
    heading: text => [...pm.querySelectorAll('h2')].find(node => node.textContent === text),
    close() { if (closed) return; closed = true; outline.destroy(); pane.remove(); },
  };
}

test('the outline includes H4, H5 and H6 in document order under the title', () => {
  const t = mount({ headings: ['Four', 'Five', 'Six'], levels: [4, 5, 6] });
  assert.deepEqual(t.rows().map(row => row.textContent), ['Trip', 'Four', 'Five', 'Six']);
  assert.deepEqual(t.rows().slice(1).map(row => row.dataset.depth), ['0', '1', '2']);
  t.close();
});

test('the panel is one Tab stop: the section being read holds it, arrows move it, and the redraw keeps it', async () => {
  const t = mount();
  await frame();
  const stops = () => t.rows().filter(node => node.tabIndex === 0).map(node => node.textContent);
  assert.deepEqual(stops(), ['Trip'], 'at the top of the note the title row is the only stop');
  t.scroller.scrollTop = 1260; t.scroller.dispatchEvent(new Event('scroll'));
  await frame();
  assert.deepEqual(stops(), ['Tent'], 'the stop follows the section being read');
  t.row('Tent').focus();
  key(t.row('Tent'), 'ArrowDown');
  assert.equal(document.activeElement, t.row('Food'));
  assert.deepEqual(stops(), ['Food'], 'the row last focused is the stop');
  t.close();
});

test('Enter or Space on the Outline button opens it with focus on the section being read; a mouse click leaves focus on the button', async () => {
  const t = mount({ open: false });
  t.scroller.scrollTop = 2000;
  t.button.focus();
  t.button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
  assert.equal(t.tab.outlineOpen, true);
  await frame();
  // The section mark lands a frame later; the keyboard person is in the list already.
  assert.equal(t.panel.contains(document.activeElement), true, 'focus went into the outline');
  t.button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
  assert.equal(t.tab.outlineOpen, false);
  t.button.focus();
  t.button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
  assert.equal(t.tab.outlineOpen, true);
  assert.equal(document.activeElement, t.button, 'a pointer click does not move focus');
  t.close();
});

test('a redraw (an agent adds a heading) keeps focus on the same row instead of dropping it to the page', async () => {
  const t = mount();
  t.row('Tent').focus();
  t.setHeadings(['Gear', 'Tent', 'Water', 'Food']);
  await delay(260); // the outline's 200 ms debounce
  assert.equal(t.row('Water') != null, true, 'the list was redrawn');
  assert.notEqual(document.activeElement, document.body, 'focus is not lost to <body>');
  assert.equal(document.activeElement, t.row('Tent'), 'focus is on the same row');
  assert.equal(t.row('Tent').tabIndex, 0);
  // A redraw that removes every heading puts focus on the title row.
  t.setHeadings([]);
  await delay(260);
  assert.equal(document.activeElement, t.panel.querySelector('.bw-outline-title'));
  t.close();
});

test('(e) a redraw after the person went to the composer leaves focus in the composer', async () => {
  const t = mount();
  t.row('Tent').focus();
  t.setHeadings(['Gear', 'Tent', 'Water', 'Food']);
  const composer = document.getElementById('composer');
  composer.focus(); // before the debounced redraw runs
  await delay(260);
  assert.equal(t.row('Water') != null, true, 'the list was redrawn');
  assert.equal(document.activeElement, composer, 'the outline did not take focus back');
  t.close();
});

test('Escape after a jump puts the caret at that heading in the note; without a jump the caret stays', async () => {
  const t = mount();
  reducedMotion = true;
  t.row('Food').focus();
  t.row('Food').click();
  assert.equal(document.activeElement, t.row('Food'), 'a docked jump keeps focus in the outline');
  key(t.row('Food'), 'Escape');
  assert.equal(document.activeElement, t.pm, 'focus is in the note');
  assert.deepEqual(t.selections, [210], 'the caret is at the start of Food');
  t.row('Gear').focus();
  key(t.row('Gear'), 'Escape');
  assert.equal(document.activeElement, t.pm);
  assert.deepEqual(t.selections, [210], 'Escape alone does not move the caret');
  t.close();
});

test('Escape after the chosen heading was deleted from the note leaves the caret where it was', async () => {
  const t = mount();
  reducedMotion = true;
  t.row('Food').focus();
  t.row('Food').click();
  const food = t.heading('Food');
  t.setHeadings(['Gear', 'Tent']); // an agent deletes Food after it was chosen
  assert.equal(food.isConnected, false, 'the chosen heading is gone from the note');
  await delay(260); // the outline's 200 ms debounce
  assert.equal(t.row('Food'), undefined, 'the list was redrawn without Food');
  t.row('Gear').focus();
  key(t.row('Gear'), 'Escape');
  assert.equal(document.activeElement, t.pm, 'focus is in the note');
  assert.deepEqual(t.selections, [], 'the caret was not moved into the deleted heading');
  t.close();
});

test('a heading chosen on an earlier visit is forgotten: Escape on a new visit leaves the caret where it was', async () => {
  const t = mount();
  reducedMotion = true;
  // Same visit: arrowing to another row keeps the jump, so Escape lands at its heading.
  t.row('Food').focus();
  t.row('Food').click();
  key(t.row('Food'), 'ArrowUp');
  assert.equal(document.activeElement, t.row('Tent'));
  key(t.row('Tent'), 'Escape');
  assert.deepEqual(t.selections, [210], 'within one visit the caret goes to Food');
  // Earlier visit: jump to Food, then leave for the composer without Escape.
  t.row('Food').focus();
  t.row('Food').click();
  const composer = document.getElementById('composer');
  composer.focus();
  // New visit, from outside the panel.
  t.row('Tent').focus();
  key(t.row('Tent'), 'Escape');
  assert.equal(document.activeElement, t.pm, 'focus is in the note');
  assert.deepEqual(t.selections, [210], 'the earlier visit\'s jump did not move the caret');
  t.close();
});

test('narrow: a jump and Escape close the panel onto its button and never touch the caret', async () => {
  const t = mount();
  narrow = true; reducedMotion = true;
  t.row('Food').focus();
  t.row('Food').click();
  assert.equal(t.tab.outlineOpen, false);
  assert.equal(document.activeElement, t.button);
  assert.deepEqual(t.selections, []);
  t.button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
  assert.equal(t.panel.contains(document.activeElement), true);
  key(document.activeElement, 'Escape');
  assert.equal(t.tab.outlineOpen, false);
  assert.equal(document.activeElement, t.button);
  assert.deepEqual(t.selections, []);
  t.close();
});

test('closing with the shortcut while on a row gives focus back to the note, not to the page', () => {
  const t = mount();
  t.row('Tent').focus();
  t.pane.dispatchEvent(new KeyboardEvent('keydown', { key: 'O', code: 'KeyO', shiftKey: true, ctrlKey: true, metaKey: true, bubbles: true, cancelable: true }));
  assert.equal(t.tab.outlineOpen, false);
  assert.equal(document.activeElement, t.pm);
  t.close();
});

test('(a) a jump is said only once its scroll has landed with the heading in view', async () => {
  const t = mount();
  t.row('Food').click();
  assert.deepEqual(t.said, [], 'nothing is said while the scroll is under way');
  t.land(200); // the reader scrolled elsewhere; Food (at 1500) is not in view
  await delay(0);
  assert.deepEqual(t.said, [], 'a scroll that did not land says nothing');
  t.row('Food').click();
  t.land(t.scrolls.at(-1).top);
  await delay(0);
  assert.deepEqual(t.said, ['Showing “Food”, heading 3 of 3']);
  t.close();
});

test('(b) an older jump that ends after a newer one says nothing', async () => {
  const t = mount();
  t.row('Tent').click(); // smooth: its end is checked after 1 s at the latest
  reducedMotion = true;
  t.row('Gear').click(); // instant, so it lands and is said first; Tent is in view too once it has
  await delay(1100);
  assert.deepEqual(t.said, ['Showing “Gear”, heading 1 of 3'], 'the older jump\'s late end said nothing');
  assert.equal(t.status.textContent, 'Showing “Gear”, heading 1 of 3');
  t.close();
});

test('(c) a closed tab says nothing, writes nothing to the workspace and moves no focus', async () => {
  const t = mount();
  t.row('Tent').click();
  const composer = document.getElementById('composer');
  composer.focus();
  t.outline.destroy();
  t.land(t.scrolls.at(-1).top);
  await delay(0);
  assert.deepEqual(t.said, [], 'nothing is said from a closed tab');
  const writes = t.writes.length;
  t.outline.toggle(false);
  t.outline.toggle(true);
  assert.equal(t.writes.length, writes, 'no open state is written back for a closed tab');
  t.outline.watch(null);
  assert.equal(document.activeElement, composer);
  t.close();
});

test('(d) one message per jump, though its end is heard twice; one scroll per press', async () => {
  const t = mount();
  reducedMotion = true; // instant: the fallback check runs on the next turn
  t.row('Tent').click();
  assert.equal(t.scrolls.length, 1, 'one press, one scroll');
  t.scroller.dispatchEvent(new Event('scrollend'));
  await delay(5);
  t.scroller.dispatchEvent(new Event('scrollend'));
  assert.deepEqual(t.said, ['Showing “Tent”, heading 2 of 3']);
  t.close();
});

test('the button names what it controls and its shortcut; the status region sits outside the panel', () => {
  const t = mount();
  assert.equal(t.button.getAttribute('aria-controls'), t.panel.id);
  assert.match(t.button.getAttribute('aria-keyshortcuts'), /Shift\+O$/);
  assert.equal(t.status.getAttribute('role'), 'status');
  assert.equal(t.panel.contains(t.status), false, 'a closed narrow panel would hide it');
  t.close();
});
