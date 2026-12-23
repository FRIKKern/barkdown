// The line that says a new version is ready (renderer/src/update-notice.js), on the real sidebar markup.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';
const html = fs.readFileSync(new URL('../renderer/index.html', import.meta.url), 'utf8');
const body = html.slice(html.indexOf('<body'), html.indexOf('<script src="dist/app.js"'));
const { installUpdateNotice, selfUpdateText, restartToUpdate } = await import('../renderer/src/update-notice.js');
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const base = { auto: true, phase: 'idle', version: '1.0.0', latest: null, channel: 'nightly', failures: 0, trouble: null, message: null, missed: false, again: false, why: null };
const ready = { ...base, phase: 'downloaded', latest: '1.0.1' };

async function fixture(first, install) {
  const dom = new JSDOM(`<!doctype html>${body}</body>`, { url: 'http://localhost', pretendToBeVisual: true }); globalThis.document = dom.window.document;
  const calls = []; let change;
  const api = { updates: { status: async () => first, install: async () => { calls.push('install'); return install?.() || { ...ready, phase: 'installing' }; }, onChange: f => { change = f; return () => {}; } } };
  installUpdateNotice({ api, root: document.querySelector('#app'), prepareProfile: async () => calls.push('prepare') });
  await tick();
  return { calls, change: u => change(u), line: document.querySelector('#bw-update'), spoken: document.querySelector('#bw-update-status'), busy: () => document.querySelector('.bw-update-progress'), api };
}
test('the line shows only when a version is ready, and says what happens', async () => {
  const f = await fixture(base); assert.equal(f.line.hidden, true);
  for (const phase of ['checking', 'available', 'downloading', 'current', 'error']) { f.change({ ...base, phase, message: 'offline', failures: 5 }); assert.equal(f.line.hidden, true, phase); }
  f.change(ready); assert.equal(f.line.hidden, false); assert.equal(f.line.querySelector('span').textContent, 'A new version is ready.'); assert.doesNotMatch(f.line.textContent, /quit/);
  f.change({ ...ready, auto: false }); assert.equal(f.line.hidden, true, 'a copy that cannot replace itself says it in Settings only');
});
test('Restart now installs once per press and answers why when it did not', async () => {
  const f = await fixture(ready, () => ({ ...ready, message: 'An assistant is still working. Nothing was installed.' })), button = f.line.querySelector('button');
  button.click(); button.click(); await tick(); await tick();
  assert.deepEqual(f.calls, ['install']); assert.match(f.line.textContent, /still working/); assert.equal(button.hasAttribute('aria-disabled'), false);
});
test('while it installs, one notice says what happens', async () => {
  const f = await fixture(ready); f.change({ ...ready, phase: 'installing' }); assert.equal(f.line.hidden, true); assert.match(f.busy().textContent, /Your notes are copied first, and Barkdown opens again/);
  f.change({ ...ready, phase: 'installing' }); assert.equal(document.querySelectorAll('.bw-update-progress').length, 1); f.change(ready); assert.equal(f.busy(), null); assert.equal(f.line.hidden, false);
});
test('Settings stays quiet about one missed check and says it plainly after three', () => {
  assert.equal(selfUpdateText({ ...base, failures: 2, trouble: 'offline' }), null);
  assert.equal(selfUpdateText({ ...base, failures: 3, trouble: 'offline' }), 'Version 1.0.0 on the nightly channel. The last 3 tries to get a newer one did not succeed (offline). Barkdown keeps trying.');
  assert.match(selfUpdateText({ ...base, failures: 3, trouble: 'net::ERR_INTERNET_DISCONNECTED' }), /did not succeed because the network did not answer\. Barkdown keeps trying\.$/);
  assert.equal(selfUpdateText(ready), 'Barkdown 1.0.1 is ready. Restart now installs it.'); assert.equal(selfUpdateText({ ...ready, auto: false }), null);
});
test('a copy that is not updated by itself is prepared by the window first', async () => {
  const f = await fixture({ ...ready, auto: false, snapshots: true }, () => ({ ...ready, auto: false }));
  await restartToUpdate({ api: f.api, prepareProfile: async () => f.calls.push('prepare') }); assert.deepEqual(f.calls, ['prepare', 'install']);
});
test('one line outside the workspace, there from the start and without a button, is spoken', async () => {
  const f = await fixture(base); assert.equal(f.spoken.getAttribute('role'), 'status'); assert.equal(f.spoken.querySelector('button'), null); assert.equal(f.spoken.closest('#app'), null); assert.equal(f.line.hasAttribute('role'), false);
  const node = f.spoken; f.change(ready); assert.equal(node.textContent, 'A new version is ready.');
  f.change({ ...ready, phase: 'installing' }); assert.match(node.textContent, /Installing the update/); assert.equal(document.querySelectorAll('#bw-update-status').length, 1);
});
test('after a try that did not install the next start says why', async () => {
  const why = 'There is not enough free space for a copy of your notes.', f = await fixture({ ...base, missed: true, why });
  assert.equal(f.line.querySelector('span').textContent, 'The update did not install. ' + why); assert.equal(f.line.querySelector('button').hidden, true);
  f.change({ ...ready, missed: true, again: true, why }); assert.equal(f.line.querySelector('span').textContent, 'A new version is ready. It did not install last time: ' + why); assert.equal(f.line.querySelector('button').hidden, false);
  assert.match(selfUpdateText({ ...ready, again: true, why }), /did not install last time: There is not enough.*Restart now tries again/);
});
