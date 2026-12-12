// The work-tab strip from the keyboard (renderer/src/tab-strip.js): focus survives a repaint, a closed tab hands
// focus to the open one, one Tab stop for the strip, arrow keys between tabs, F2 renames and Delete closes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
const dom = new JSDOM('<!doctype html><body><nav class="bw-tabs" id="bw-tabs" aria-label="Work tabs"></nav><button id="bw-plus">+</button><textarea id="prompt"></textarea></body>', { url: 'http://localhost', pretendToBeVisual: true });
for (const name of ['window', 'document', 'HTMLElement', 'Node', 'KeyboardEvent']) globalThis[name] = dom.window[name];
const { tabStop, stopIndex, paintTabStrip, installTabStripKeys, newWorkButton } = await import('../renderer/src/tab-strip.js');

const nav = document.getElementById('bw-tabs'), plus = document.getElementById('bw-plus');
// The same markup shape index.js renderTabs() makes, with its Tab stop rule.
const strip = (tabs, active) => {
  const stop = tabStop(nav, tabs, active);
  return tabs.map(t => `<div class="bw-tab ${t.id === active ? 'active' : ''}"><button data-tab="${t.id}" tabindex="${stopIndex(t.id, stop)}" aria-current="${t.id === active ? 'page' : 'false'}"><span class="bw-tab-label">${t.title}</span></button><div class="bw-tab-actions"><button data-fav="${t.id}" tabindex="${stopIndex(t.id, stop)}" aria-label="Add to favorites"></button><button data-close="${t.id}" tabindex="${stopIndex(t.id, stop)}" aria-label="Close ${t.title}"></button></div></div>`).join('');
};
const TABS = [{ id: 'a', title: 'Plan' }, { id: 'b', title: 'Site' }, { id: 'c', title: 'Notes' }];
const paint = (tabs, active) => paintTabStrip(nav, strip(tabs, active), { fallback: () => plus });
const tabButton = id => nav.querySelector(`[data-tab="${id}"]`);
const press = (target, key, init = {}) => { const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }); target.dispatchEvent(event); return event; };
const tabbable = () => [...nav.querySelectorAll('button')].filter(b => b.getAttribute('tabindex') === '0').map(b => Object.keys(b.dataset)[0] + ':' + Object.values(b.dataset)[0]);
const reset = () => { nav.innerHTML = ''; document.getElementById('prompt').focus(); };

test('opening a tab from the keyboard keeps focus on that tab after the strip repaints', () => {
  reset();
  paint(TABS, 'a');
  tabButton('b').focus();
  assert.equal(paint(TABS, 'b'), true, 'the open tab changed, so the strip was repainted');
  assert.notEqual(tabButton('b'), null);
  assert.equal(document.activeElement, tabButton('b'), 'focus is on the new button for the same tab, not the page body');
  assert.equal(tabButton('b').getAttribute('aria-current'), 'page');
});

test('the star and close buttons keep focus too when their tab repaints', () => {
  reset();
  paint(TABS, 'a');
  nav.querySelector('[data-fav="a"]').focus();
  paint(TABS.map(t => t.id === 'a' ? { ...t, title: 'Plan v2' } : t), 'a');
  assert.equal(document.activeElement, nav.querySelector('[data-fav="a"]'));
});

test('a repaint while focus is elsewhere leaves focus where it is', () => {
  reset();
  paint(TABS, 'a');
  const prompt = document.getElementById('prompt');
  prompt.focus();
  paint(TABS, 'c');
  assert.equal(document.activeElement, prompt);
  assert.equal(paint(TABS, 'c'), false, 'unchanged markup is not replaced');
});

test('closing the focused tab hands focus to the tab that opens; closing the last one to New work tab', () => {
  reset();
  paint(TABS, 'b');
  nav.querySelector('[data-close="b"]').focus();
  paint(TABS.filter(t => t.id !== 'b'), 'c');
  assert.equal(document.activeElement, tabButton('c'), 'the neighbour that opened takes focus');
  assert.deepEqual(tabbable(), ['tab:c', 'fav:c', 'close:c']);
  paint([], null);
  assert.equal(document.activeElement, plus, 'an empty strip hands focus to New work tab');
});

test('the strip is one Tab stop: only the open tab and its star and close buttons are tabbable', () => {
  reset();
  paint(TABS, 'b');
  assert.deepEqual(tabbable(), ['tab:b', 'fav:b', 'close:b']);
  assert.equal(tabStop(nav, TABS, null), 'a', 'with no open tab the first tab carries the stop');
  assert.equal(tabStop(nav, [], 'a'), null);
});

test('arrow keys, Home and End move focus and the Tab stop between tabs, wrapping at the ends', () => {
  reset();
  const off = installTabStripKeys(nav, { rename: () => {}, close: () => {} });
  try {
    paint(TABS, 'a');
    tabButton('a').focus();
    assert.equal(press(tabButton('a'), 'ArrowRight').defaultPrevented, true);
    assert.equal(document.activeElement, tabButton('b'));
    assert.deepEqual(tabbable(), ['tab:b', 'fav:b', 'close:b'], 'the Tab stop follows focus');
    assert.equal(tabButton('a').getAttribute('aria-current'), 'page', 'moving focus does not open the tab');
    press(tabButton('b'), 'ArrowRight'); press(tabButton('c'), 'ArrowRight');
    assert.equal(document.activeElement, tabButton('a'), 'Right on the last tab wraps to the first');
    press(tabButton('a'), 'ArrowLeft');
    assert.equal(document.activeElement, tabButton('c'), 'Left on the first tab wraps to the last');
    press(tabButton('c'), 'Home');
    assert.equal(document.activeElement, tabButton('a'));
    press(tabButton('a'), 'End');
    assert.equal(document.activeElement, tabButton('c'));
    // A repaint after arrowing keeps the moved stop: the strip markup and the stop agree, so nothing is replaced.
    assert.equal(paint(TABS, 'a'), false);
    assert.equal(document.activeElement, tabButton('c'));
  } finally { off(); }
});

test('F2 renames and Delete closes the focused tab; Backspace, modifiers and the action buttons do nothing', () => {
  reset();
  const calls = [];
  const off = installTabStripKeys(nav, { rename: id => calls.push(['rename', id]), close: id => calls.push(['close', id]) });
  try {
    paint(TABS, 'a');
    tabButton('b').focus();
    assert.equal(press(tabButton('b'), 'F2').defaultPrevented, true);
    assert.equal(press(tabButton('b'), 'Delete').defaultPrevented, true);
    assert.deepEqual(calls, [['rename', 'b'], ['close', 'b']]);
    calls.length = 0;
    press(tabButton('b'), 'Backspace');
    press(tabButton('b'), 'Delete', { metaKey: true });
    press(tabButton('b'), 'ArrowRight', { altKey: true });
    press(tabButton('b'), 'F2', { shiftKey: true });
    press(nav.querySelector('[data-close="b"]'), 'Delete');
    press(nav.querySelector('[data-fav="b"]'), 'ArrowRight');
    assert.deepEqual(calls, []);
    assert.equal(document.activeElement, tabButton('b'));
  } finally { off(); }
});

test('the app wires the strip: renderTabs paints through it, the keys are installed, and status dots are read aloud', () => {
  const source = readFileSync(new URL('../renderer/src/index.js', import.meta.url), 'utf8');
  const renderTabs = source.slice(source.indexOf('function renderTabs()'), source.indexOf('function focusTab('));
  assert.match(renderTabs, /const stop = tabStop\(nav, /);
  assert.equal((renderTabs.match(/tabindex="\$\{stopIndex\(t\.id, stop\)\}"/g) || []).length, 3, 'the tab, star and close buttons carry the stop');
  assert.match(renderTabs, /paintTabStrip\(nav, html, \{ fallback: \(\) => newWorkButton\(root\) \}\)/);
  // bw-nowork is set before the strip paints, so the fallback must read it at call time.
  assert.ok(renderTabs.indexOf("root.classList.toggle('bw-nowork'") < renderTabs.indexOf('paintTabStrip('));
  assert.doesNotMatch(renderTabs, /nav\.innerHTML = html/);
  assert.match(source, /installTabStripKeys\(q\('#bw-tabs'\), \{ rename: id => startRenameTab\(workspaceChat\(\), id\), close: id => closeTab\(workspaceChat\(\), id\) \}\)/);
  // A label on a plain span is not read; the dot is hidden and the words ride in the button's name.
  assert.doesNotMatch(renderTabs, /class="bw-dot[^"]*" aria-label=/);
  assert.match(renderTabs, /<span class="bw-tab-status">, updated by the assistant<\/span>/);
  assert.match(renderTabs, /<span class="bw-tab-status">, unsaved edits<\/span>/);
  const css = readFileSync(new URL('../renderer/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.bw-tab-status\{position:absolute;width:1px;height:1px;[^}]*clip-path:inset\(50%\)/, 'the status words are visually hidden, not display:none');
});

test('closing the last tab in chat view hands focus to the visible Open a work tab button, not the hidden +', () => {
  const app = new JSDOM('<!doctype html><div class="bw" id="app"><div class="bw-context"><button id="bw-open-work">open</button></div><div class="bw-workbar"><nav id="bw-tabs"></nav><button id="bw-plus">+</button></div></div>').window.document.getElementById('app');
  assert.equal(newWorkButton(app).id, 'bw-plus', 'with the work bar shown, + is the fallback');
  app.classList.add('bw-nowork');
  assert.equal(newWorkButton(app).id, 'bw-open-work', 'bw-nowork hides the work bar (styles.css), so the chat header button takes focus');
  const css = readFileSync(new URL('../renderer/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.bw\.bw-nowork \.bw-workbar[^{]*\{display:none\}/, 'the + button really is hidden in bw-nowork');
  assert.match(css, /\.bw\.bw-nowork \.bw-open-work\{display:inline-flex\}/, 'and the header button is shown');
});

test('a held F2 or Delete acts once: auto-repeat does not close tab after tab', () => {
  reset();
  const calls = [];
  const off = installTabStripKeys(nav, { rename: id => calls.push(['rename', id]), close: id => calls.push(['close', id]) });
  try {
    paint(TABS, 'a');
    tabButton('a').focus();
    press(tabButton('a'), 'Delete');
    assert.equal(press(tabButton('a'), 'Delete', { repeat: true }).defaultPrevented, true, 'the repeat is swallowed');
    press(tabButton('a'), 'F2', { repeat: true });
    assert.deepEqual(calls, [['close', 'a']]);
    calls.length = 0;
    press(tabButton('b'), 'ArrowRight', { repeat: true });
    assert.equal(document.activeElement, tabButton('c'), 'arrow keys still repeat');
  } finally { off(); }
});
