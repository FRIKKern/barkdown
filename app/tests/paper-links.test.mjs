// The Backlinks and History panel under a Paper note (renderer/src/paper-links.js), with a fake app API whose
// answers the test releases one by one. A library that cannot be asked says so, with Try again, never "no links";
// only the newest answer is drawn; a closed panel stays quiet; Try again runs and speaks once; focus moves only
// when it is still in the panel. The last test mounts the real Paper tab (tabs/paper.js) on that API.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><body><div id="bw-toasts"></div><div id="bw-dialog" hidden></div><input id="elsewhere"></body>', { url: 'http://localhost', pretendToBeVisual: true });
for (const name of ['window', 'document', 'HTMLElement', 'customElements', 'CustomEvent', 'Event', 'KeyboardEvent', 'Node', 'NodeFilter', 'getComputedStyle']) globalThis[name] = dom.window[name];
globalThis.CSS = dom.window.CSS?.escape ? dom.window.CSS : { escape: value => String(value).replace(/["\\]/g, '\\$&') };
globalThis.requestAnimationFrame = fn => setTimeout(fn, 0);
globalThis.cancelAnimationFrame = id => clearTimeout(id);
globalThis.matchMedia = () => ({ matches: false });

// Every backlinks and history read is a call the test answers by hand.
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const calls = { backlinks: [], history: [] };
const api = { barkpark: {
  backlinks: (id, binding) => { const d = deferred(); calls.backlinks.push({ id, binding, ...d }); return d.promise; },
  history: (id, binding) => { const d = deferred(); calls.history.push({ id, binding, ...d }); return d.promise; },
} };
window.barkdown = { ...api };
const { createPaperLinks, LINKS_EMPTY, linksCountText } = await import('../renderer/src/paper-links.js');

const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const refused = () => new Error('[library_unavailable] The library is not running');
const A = [{ id: 'plan', title: 'Launch plan' }, { id: 'notes', title: 'Field notes' }];

function panel(id = 'A') {
  calls.backlinks.length = 0; calls.history.length = 0;
  const host = document.createElement('div'); document.body.append(host);
  const followed = [], note = { id, binding: 'conn' };
  const links = createPaperLinks({ host, api: window.barkdown, read: () => ({ id: note.id, binding: note.binding }), follow: target => followed.push(target) });
  return {
    host, links, followed, note,
    text: () => [...host.querySelector('.bw-links-body').children].map(node => node.textContent).join(' ').replace(/\s+/g, ' ').trim(),
    rows: () => [...host.querySelectorAll('[data-open]')].map(b => b.dataset.open),
    retry: () => host.querySelector('[data-links-retry]'),
    status: () => host.querySelector('[role="status"]').textContent,
    async answer(n, backlinks, history = []) {
      const b = calls.backlinks[n], h = calls.history[n];
      backlinks instanceof Error ? b.reject(backlinks) : b.resolve(backlinks);
      history instanceof Error ? h.reject(history) : h.resolve(history);
      await tick(); await tick();
    },
    done() { links.destroy(); host.remove(); },
  };
}

test('(a) a library that cannot be asked says it could not check, with Try again, never that nothing links here', async () => {
  const p = panel();
  const loaded = p.links.load();
  await p.answer(0, refused(), refused());
  await loaded;
  assert.doesNotMatch(p.text(), /No other note links here/);
  assert.match(p.text(), /Could not check which notes link here: The library is not running\. Make sure the library is running, then try again\./);
  assert.match(p.text(), /Could not load this note's history/);
  assert.ok(p.retry(), 'Try again is offered');
  assert.equal(p.retry().getAttribute('aria-describedby').split(' ').every(id => document.getElementById(id)), true, 'Try again is described by the messages it would clear');
  p.done();
});

test('(a) a check that fails after an earlier answer keeps that list, marked as maybe out of date', async () => {
  const p = panel();
  p.links.load(); await p.answer(0, A);
  assert.deepEqual(p.rows(), ['plan', 'notes']);
  p.links.load(); await p.answer(1, refused());
  assert.deepEqual(p.rows(), ['plan', 'notes'], 'the last known rows stay');
  assert.match(p.text(), /Could not check again: The library is not running\. This list may be out of date\./);
  // Another note never inherits them.
  p.note.id = 'B'; p.links.load(); await p.answer(2, refused());
  assert.deepEqual(p.rows(), []);
  assert.match(p.text(), /Could not check which notes link here/);
  p.done();
});

test('(a) after a rebind the same note id never inherits the earlier library\'s list', async () => {
  const p = panel();
  p.links.load(); await p.answer(0, A);
  assert.deepEqual(p.rows(), ['plan', 'notes']);
  p.note.binding = 'other'; p.links.load(); await p.answer(1, refused());
  assert.deepEqual(p.rows(), [], 'no rows from the earlier library');
  assert.match(p.text(), /Could not check which notes link here/);
  assert.doesNotMatch(p.text(), /may be out of date/);
  // An answer asked of the earlier library and landing after the rebind is old news too.
  p.note.binding = 'conn'; p.links.load(); p.note.binding = 'other';
  await p.answer(2, A);
  assert.deepEqual(p.rows(), []);
  p.done();
});

test('an answer with no backlinks says so in words', async () => {
  const p = panel();
  p.links.load(); await p.answer(0, []);
  assert.match(p.text(), /^Backlinks No other note links here yet\.$/);
  assert.equal(p.retry(), null);
  p.done();
});

test('(b) a slow early answer never overwrites a newer one', async () => {
  const p = panel();
  p.links.load(); p.links.load();
  await p.answer(1, [A[0]]);
  assert.deepEqual(p.rows(), ['plan']);
  await p.answer(0, A, [{ rev: 'old', summary: 'old', at: Date.now() }]);
  assert.deepEqual(p.rows(), ['plan'], 'the older answer was dropped');
  assert.doesNotMatch(p.text(), /History/);
  // And an answer for a note no longer shown is dropped too.
  p.links.load(); p.note.id = 'B';
  await p.answer(2, A);
  assert.deepEqual(p.rows(), ['plan']);
  p.done();
});

test('(c) a closed or cleared panel writes nothing, says nothing and moves no focus', async () => {
  const p = panel();
  p.links.load(); await p.answer(0, refused());
  p.retry().focus();
  p.retry().click();
  assert.equal(p.status(), 'Checking links…');
  const before = p.host.querySelector('.bw-links-body').innerHTML;
  p.links.destroy();
  await p.answer(1, A);
  assert.equal(p.host.querySelector('.bw-links-body').innerHTML, before, 'no redraw after close');
  assert.equal(p.status(), 'Checking links…', 'no message after close');
  assert.equal(calls.backlinks.length, 2);
  p.retry().click(); await tick();
  assert.equal(calls.backlinks.length, 2, 'Try again does nothing on a closed panel');
  assert.equal(await p.links.load(), null);
  assert.equal(calls.backlinks.length, 2, 'load does nothing on a closed panel');
  p.host.remove();

  // A deleted note clears the panel; an answer still on its way does not fill it again.
  const q = panel();
  q.links.load(); q.links.clear();
  await q.answer(0, A);
  assert.equal(q.text(), '');
  q.done();
});

test('(d) Try again runs one check at a time and says its result once; a backlink opens once', async () => {
  const p = panel();
  p.links.load(); await p.answer(0, refused());
  p.retry().click(); p.retry().click(); p.retry().click();
  assert.equal(calls.backlinks.length, 2, 'one check for three presses');
  assert.equal(p.retry().getAttribute('aria-disabled'), 'true');
  const said = [];
  new window.MutationObserver(() => said.push(p.status())).observe(p.host.querySelector('[role="status"]'), { childList: true, characterData: true, subtree: true });
  await p.answer(1, A);
  assert.equal(p.status(), linksCountText(2));
  // A refresh after a save draws the panel again without speaking.
  p.links.load(); await p.answer(2, A);
  await tick();
  assert.deepEqual(said, [linksCountText(2)], 'one message for the one Try again');
  const row = p.host.querySelector('[data-open="plan"]');
  row.click(); row.click();
  assert.deepEqual(p.followed, ['plan'], 'two presses follow once');
  p.done();
});

test('(d) a Try again that finds nothing says so', async () => {
  const p = panel();
  p.links.load(); await p.answer(0, refused());
  p.retry().click(); await p.answer(1, []);
  assert.equal(p.status(), LINKS_EMPTY);
  p.done();
});

test('(e) focus moves after the answer only when it is still in the panel', async () => {
  const p = panel();
  p.links.load(); await p.answer(0, refused());
  // Still on Try again when the answer lands: focus goes to the first row, not to the page.
  p.retry().focus(); p.retry().click();
  await p.answer(1, A);
  assert.equal(document.activeElement, p.host.querySelector('[data-open="plan"]'));
  // A refresh while a row has focus keeps that row.
  p.host.querySelector('[data-open="notes"]').focus();
  p.links.load(); await p.answer(2, A);
  assert.equal(document.activeElement, p.host.querySelector('[data-open="notes"]'));
  // No rows to land on: the Backlinks heading takes focus.
  p.links.load(); await p.answer(3, refused());
  p.note.id = 'B'; p.links.load(); await p.answer(4, refused());
  p.retry().focus(); p.retry().click();
  await p.answer(5, []);
  assert.equal(document.activeElement, p.host.querySelector('h3'));
  // Moved elsewhere while the check ran: focus stays there.
  p.links.load(); await p.answer(6, refused());
  p.retry().focus(); p.retry().click();
  document.getElementById('elsewhere').focus();
  await p.answer(7, A);
  assert.equal(document.activeElement, document.getElementById('elsewhere'));
  p.done();
});

// The real Paper tab (tabs/paper.js) on the same fake API, with a stand-in editor element.
async function paperTab() {
  const { state } = await import('../renderer/src/state.js');
  state.settings = { barkpark: { writes: true } };
  Object.assign(window.barkdown, {
    paperDrafts: { retain: async () => ({}), read: async () => null, markUnsaved: async () => {}, unsaved: async () => null, clearUnsaved: async () => true },
    barkpark: { ...api.barkpark, get: async id => ({ id, slug: id, title: id, rev: 1, binding: 'conn', blocks: [{ id: 'p', type: 'paragraph', content: [{ type: 'text', value: id }] }] }), applyOps: async () => ({}), patchTitle: async () => ({}), bundle: async () => ({}), onLocalStatus: () => () => {} },
    docs: { paperProposals: async () => [], agentEdit: async () => null },
  });
  class Canvas extends HTMLElement {
    connectedCallback() { this.innerHTML = '<div class="ProseMirror" tabindex="0"></div>'; }
    hasPendingChanges() { return false; } flushPendingChanges() {} applyServerBlocks(blocks) { this.blocks = blocks; } applyServerBlocksIfIdle(blocks) { this.blocks = blocks; return true; }
  }
  if (!customElements.get('bp-paper-canvas')) customElements.define('bp-paper-canvas', Canvas);
  return import('../renderer/src/tabs/paper.js');
}

test('the Paper tab shows that it could not check its backlinks, with Try again', async () => {
  const { mountPaper } = await paperTab();
  calls.backlinks.length = 0; calls.history.length = 0;
  const host = document.createElement('div'); document.body.append(host);
  const controller = mountPaper({ id: 't', source: 'barkpark', path: ['A'] }, host, { tabChanged() {}, libraryChanged() {}, userIsEditing() {}, documentChanged() {}, openTarget() {} });
  try {
    for (let i = 0; i < 20 && !calls.backlinks.length; i++) await tick();
    assert.equal(calls.backlinks.length, 1, 'the tab asked for its backlinks');
    calls.backlinks[0].reject(refused()); calls.history[0].resolve([]);
    await tick(); await tick();
    const links = host.querySelector('#links');
    assert.match(links.textContent, /Could not check which notes link here/);
    assert.ok(links.querySelector('[data-links-retry]'));
    links.querySelector('[data-links-retry]').click();
    assert.equal(calls.backlinks.length, 2, 'Try again asks again');
    calls.backlinks[1].resolve([]); calls.history[1].resolve([]);
    await tick(); await tick();
    assert.match(links.textContent, /No other note links here yet\./);
  } finally { controller.destroy(); host.remove(); }
});

// The rest mount the real Paper tab and delete or sync-remove its note while the backlinks check is still out.
async function mountTab({ missing = () => false } = {}) {
  const { mountPaper } = await paperTab();
  calls.backlinks.length = 0; calls.history.length = 0;
  const get = window.barkdown.barkpark.get;
  window.barkdown.barkpark.get = async (id, ...rest) => { if (missing()) throw Object.assign(new Error('not found'), { status: 404 }); return get(id, ...rest); };
  const host = document.createElement('div'); document.body.append(host);
  const controller = mountPaper({ id: 't', source: 'barkpark', path: ['A'] }, host, { tabChanged() {}, libraryChanged() {}, userIsEditing() {}, documentChanged() {}, openTarget() {} });
  for (let i = 0; i < 20 && !calls.backlinks.length; i++) await tick();
  assert.equal(calls.backlinks.length, 1, 'the tab asked for its backlinks');
  return { host, controller, done() { window.barkdown.barkpark.get = get; controller.destroy(); host.remove(); } };
}
const linkedHistory = [{ rev: 'r2', summary: 'Edited', actor: 'me', at: Date.now() }];

for (const how of ['deleted here', 'removed by sync']) {
  test(`a note ${how} while its backlinks are still being checked keeps an empty panel`, async () => {
    let gone = false;
    const tab = await mountTab({ missing: () => gone });
    try {
      // Let the position restore reach its wait on the backlinks check first.
      for (let i = 0; i < 4; i++) await tick();
      if (how === 'deleted here') tab.controller.showDeletion({ status: 'deleted' });
      else { gone = true; await tab.controller.removedBySync('A'); }
      assert.ok(tab.host.querySelector('.bw-reference-notice'), 'the removed state is shown');
      // History may be asked together with backlinks or only after them; answer both once asked.
      calls.backlinks[0].resolve([{ id: 'plan', title: 'Launch plan' }]);
      for (let i = 0; i < 4 && !calls.history.length; i++) await tick();
      calls.history[0].resolve(linkedHistory);
      for (let i = 0; i < 4; i++) await tick();
      const links = tab.host.querySelector('#links');
      assert.equal(links.querySelector('[data-open]'), null, 'no backlink row for a removed note');
      assert.doesNotMatch(links.textContent, /History/);
    } finally { tab.done(); }
  });
}

test('a note deleted before its position is restored throws nothing', async () => {
  const errors = [], caught = error => errors.push(error);
  process.on('unhandledRejection', caught);
  try {
    const tab = await mountTab();
    try {
      // No wait: the position restore is still waiting for a frame when the note goes.
      tab.controller.showDeletion({ status: 'deleted' });
      calls.backlinks[0].resolve([]); calls.history[0].resolve([]);
      for (let i = 0; i < 6; i++) await tick();
    } finally { tab.done(); }
    for (let i = 0; i < 2; i++) await tick();
  } finally { process.off('unhandledRejection', caught); }
  assert.deepEqual(errors.map(String), []);
});
