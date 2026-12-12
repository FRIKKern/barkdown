// The account row's connection badge (renderer/src/connection-badge.js) on the real sidebar markup of
// renderer/index.html, driven by the real library refresh (renderer/src/library-refresh.js) over a fake app API
// whose Barkpark list answers only when the test says so. It checks the badge's words in each state and the five
// async rules: (a) no certainty after a refusal, (b) an answer for the old connection never stands for the new
// one, (c) nothing from a view that is closed, (d) one refresh per press and one message per recovery,
// (e) focus moves after the wait only if the person is still on Try again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';

const html = fs.readFileSync(new URL('../renderer/index.html', import.meta.url), 'utf8');
const body = html.slice(html.indexOf('<body'), html.indexOf('<script src="dist/app.js"'));
const { createLibraryRefresh } = await import('../renderer/src/library-refresh.js');
const { createConnectionBadge, connectionModel } = await import('../renderer/src/connection-badge.js');

const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const docs = n => Array.from({ length: n }, (_, i) => ({ id: `p${i}`, title: `Paper ${i}` }));
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

function fixture({ enabled = true, shown = () => true } = {}) {
  const dom = new JSDOM(`<!doctype html>${body}</body>`, { url: 'http://localhost', pretendToBeVisual: true });
  globalThis.document = dom.window.document;
  const state = { profileId: 'A', generation: 1, documents: [], barkparkDocs: [], settings: { barkpark: { enabled, server: 'https://one.example', dataset: 'production', catalogGeneration: 1 } } };
  const pending = [], toasts = [];
  const api = { docs: { list: async () => [] }, barkpark: { list: () => { const d = deferred(); pending.push(d); return d.promise; } } };
  const $ = selector => document.querySelector(selector);
  let badge = null;
  const refresh = createLibraryRefresh({ state, api, report: message => toasts.push(message), render: () => badge?.render() });
  badge = createConnectionBadge({ root: $('.bw-account'), state, refresh, isShown: shown });
  const label = $('#bw-connection'), retry = $('#bw-connection-retry'), status = $('#bw-connection-status');
  const spoken = [];
  new dom.window.MutationObserver(() => spoken.push(status.textContent)).observe(status, { childList: true, characterData: true, subtree: true });
  return { dom, state, pending, toasts, refresh, badge, label, retry, status, spoken, $ };
}
// Answer the next open Barkpark list with papers (or a refusal) and wait for the refresh to publish.
async function answer(f, index, result) {
  if (result instanceof Error) f.pending[index].reject(result); else f.pending[index].resolve(result);
  await settle();
}
async function knownThenRefused(f, count = 12) {
  const first = f.refresh(); await answer(f, 0, docs(count)); await first;
  const second = f.refresh(); await answer(f, 1, new Error('503 Service Unavailable')); await second;
}

test('the badge lives in the account row, beside the person icon, with Try again and a status line', () => {
  const f = fixture();
  assert.equal(f.label.closest('.bw-account'), f.$('.bw-account'));
  assert.equal(f.label.getAttribute('tabindex'), '-1', 'focus can land on the badge when Try again goes away');
  assert.equal(f.retry.tagName, 'BUTTON'); assert.equal(f.retry.type, 'button'); assert.equal(f.retry.hidden, true);
  assert.ok(f.retry.hasAttribute('data-keeps-sidebar'), 'Try again does not close the narrow sidebar it reports in');
  assert.equal(f.status.getAttribute('role'), 'status'); assert.equal(f.status.textContent, '');
  assert.match(f.$('#bw-avatar').innerHTML, /data-lucide="user"/, 'the person icon is untouched');
});

test('words for each state: Local, checking, a count, no papers, last known, not reached', async () => {
  const local = fixture({ enabled: false });
  assert.equal(local.label.textContent, 'Local'); assert.equal(local.label.title, 'Local library'); assert.equal(local.retry.hidden, true);
  const f = fixture();
  assert.equal(f.label.textContent, 'Barkpark · checking', 'before this connection has answered');
  assert.equal(f.label.dataset.state, 'checking');
  const first = f.refresh(); await answer(f, 0, docs(1234)); await first;
  assert.equal(f.label.textContent, 'Barkpark · 1,234'); assert.equal(f.label.title, 'https://one.example'); assert.equal(f.retry.hidden, true);
  const second = f.refresh(); await answer(f, 1, new Error('fetch failed')); await second;
  assert.equal(f.label.textContent, 'Barkpark · 1,234 last known');
  assert.equal(f.label.title, 'https://one.example did not answer. Showing the 1,234 papers from the last time it did.');
  assert.equal(f.label.dataset.state, 'stale'); assert.equal(f.retry.hidden, false); assert.equal(f.retry.textContent, 'Try again');
  const empty = fixture();
  const none = empty.refresh(); await answer(empty, 0, []); await none;
  assert.equal(empty.label.textContent, 'Barkpark · no papers');
  const away = fixture();
  const refused = away.refresh(); await answer(away, 0, new Error('ECONNREFUSED')); await refused;
  assert.equal(away.label.textContent, 'Barkpark · not reached'); assert.equal(away.label.dataset.state, 'unavailable'); assert.equal(away.retry.hidden, false);
  assert.equal(connectionModel({ settings: { barkpark: { enabled: true, viaCli: true } }, barkparkDocs: [] }).title, 'Asking via bp CLI for its papers');
});

test('(a) after a refusal the badge never says the old count as if it were current; a failed Try again stays unsure', async () => {
  const f = fixture();
  await knownThenRefused(f);
  assert.notEqual(f.label.textContent, 'Barkpark · 12', 'a refused refresh is not a current count');
  assert.equal(f.label.textContent, 'Barkpark · 12 last known');
  // Try again whose refresh itself throws: no "answered", the offer stays.
  const broken = fixture();
  await knownThenRefused(broken);
  const throwing = createConnectionBadge({ root: broken.$('.bw-account'), state: broken.state, refresh: async () => { throw new Error('bridge gone'); } });
  const warn = console.warn; console.warn = () => {};
  try { await throwing.retry(); } finally { console.warn = warn; }
  assert.equal(broken.label.textContent, 'Barkpark · 12 last known'); assert.equal(broken.retry.hidden, false); assert.equal(broken.retry.textContent, 'Try again');
  assert.equal(broken.retry.hasAttribute('aria-disabled'), false);
  assert.deepEqual(broken.spoken.filter(Boolean), [], 'nothing claims Barkpark answered');
});

test('(b) an answer for the old server, landing after the server changed, never stands for the new one', async () => {
  const f = fixture();
  const first = f.refresh(); await answer(f, 0, docs(12)); await first;
  assert.equal(f.label.textContent, 'Barkpark · 12');
  const old = f.refresh();                                   // asks one.example
  f.state.settings.barkpark.server = 'https://two.example';  // Settings saves another server…
  const fresh = f.refresh();                                 // …and asks again
  assert.equal(f.label.textContent, 'Barkpark · checking');
  await answer(f, 1, docs(12)); await old;                   // one.example answers late
  assert.equal(f.label.textContent, 'Barkpark · checking', 'the old server\'s answer is not two.example\'s');
  assert.equal(f.label.title, 'Asking https://two.example for its papers');
  await answer(f, 2, docs(3)); await fresh;
  assert.equal(f.label.textContent, 'Barkpark · 3'); assert.equal(f.label.title, 'https://two.example');
  // A late refusal from the old server does not turn the new one red either.
  const g = fixture();
  const a = g.refresh(); await answer(g, 0, docs(2)); await a;
  const stale = g.refresh(); g.state.settings.barkpark.dataset = 'staging'; const now = g.refresh();
  await answer(g, 2, docs(5)); await now;
  await answer(g, 1, new Error('503')); await stale;
  g.badge.render(); // any later redraw (a chat list change) still shows the new connection's answer
  assert.equal(g.label.textContent, 'Barkpark · 5'); assert.equal(g.retry.hidden, true); assert.deepEqual(g.toasts, []);
});

test('(c) a badge whose view is gone writes nothing and moves no focus when the refresh lands', async () => {
  const f = fixture();
  await knownThenRefused(f);
  f.retry.focus();
  const pressed = f.badge.retry();
  f.badge.destroy();
  const before = f.label.textContent;
  await answer(f, 2, docs(12)); await pressed;
  assert.equal(f.label.textContent, before, 'no label write after destroy');
  assert.deepEqual(f.spoken, [], 'no status write after destroy');
  assert.equal(document.activeElement, f.retry, 'no focus move after destroy');
  // The narrow sidebar closed while the refresh ran: focus is not sent into a layer that is not shown.
  let shown = true;
  const g = fixture({ shown: () => shown });
  await knownThenRefused(g);
  g.retry.focus();
  const run = g.badge.retry();
  shown = false;
  await answer(g, 2, docs(12)); await run;
  assert.notEqual(document.activeElement, g.label, 'focus did not move into the closed sidebar');
});

test('(d) pressing Try again twice runs one refresh; Barkpark answering again is said once', async () => {
  const f = fixture();
  await knownThenRefused(f);
  f.retry.click(); f.retry.click(); f.retry.click();
  assert.equal(f.pending.length, 3, 'one new Barkpark request for three presses');
  assert.equal(f.label.textContent, 'Barkpark · checking'); assert.equal(f.retry.textContent, 'Checking…');
  assert.equal(f.retry.getAttribute('aria-disabled'), 'true'); assert.equal(f.retry.disabled, false, 'aria-disabled keeps focus on the button');
  await answer(f, 2, docs(13)); await settle();
  assert.equal(f.label.textContent, 'Barkpark · 13'); assert.equal(f.retry.hidden, true);
  f.badge.render(); f.badge.render(); f.badge.render();
  assert.deepEqual(f.spoken, ['Barkpark answered. 13 papers.'], 'one message for one recovery, not one per render');
  assert.equal(f.toasts.length, 1, 'the refusal was one toast; the badge did not speak it again');
});

test('(e) focus goes to the badge only if the person is still on Try again when Barkpark answers', async () => {
  const f = fixture();
  await knownThenRefused(f);
  f.retry.focus();
  const run = f.badge.retry();
  await answer(f, 2, docs(12)); await run;
  assert.equal(f.retry.hidden, true);
  assert.equal(document.activeElement, f.label, 'focus is on the badge, not on a hidden Try again or the page');
  const g = fixture();
  await knownThenRefused(g);
  g.retry.focus();
  const moved = g.badge.retry();
  const elsewhere = g.$('#bw-new-chat'); elsewhere.focus();  // the person goes on while it checks
  await answer(g, 2, docs(12)); await moved;
  assert.equal(document.activeElement, elsewhere, 'focus stays where the person went');
  // Still refused: Try again stays, and so does focus on it.
  const h = fixture();
  await knownThenRefused(h);
  h.retry.focus();
  const again = h.badge.retry();
  await answer(h, 2, new Error('503')); await again;
  assert.equal(h.retry.hidden, false); assert.equal(document.activeElement, h.retry);
});
