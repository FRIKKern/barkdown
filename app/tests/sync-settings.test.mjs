// P4 slice 6 (#7): Settings › Barkpark › Cloud sync (renderer/src/sync-settings.js) in jsdom:
// hidden, the empty (not connected) form, connect errors with focus on the field to fix, the
// connected view with the runner's state in plain words, Sync now and Disconnect; the layout rule that
// keeps the scope fields tight at 390 px; and, with the real sync-service.js against port-0 fakes, the
// summary agreeing with the status line after connect and the first sync.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { startFakeBarkpark } from './fixtures/sync-barkpark-fake.mjs';
const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost', pretendToBeVisual: true });
for (const name of ['window', 'document', 'HTMLElement', 'customElements', 'CustomEvent', 'Node', 'NodeFilter', 'Event']) globalThis[name] = dom.window[name];
window.barkdown = {};
const { renderSyncSettings, describeSync } = await import('../renderer/src/sync-settings.js');
const require = createRequire(import.meta.url);
const { createSyncService } = require('../main/sync-service');
const { createStore } = require('../main/store');

const tick = async (n = 3) => { for (let i = 0; i < n; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
const TOKEN = 'secret-cloud-token-123';
const CLOUD = { server: 'https://library.example', workspace: 'acme', project: 'notes', dataset: 'production' };
const connected = (runner = { state: 'synced', lastSyncedAt: '2026-12-11T13:00:00Z' }, over = {}) => ({ configured: true, connected: true, available: true, unlocked: true, cloud: CLOUD, runner, lastSynced: '2026-12-11T13:00:00Z', waiting: 0, conflicts: [], ...over });
const notConnected = { configured: false, connected: false, available: true };
async function mount(sync) {
  const box = document.createElement('div'); box.hidden = true; document.body.append(box);
  const stop = await renderSyncSettings(box, sync);
  return { box, stop, state: () => box.querySelector('.bw-sync-state') };
}
const labelOf = input => document.querySelector(`label[for="${input.id}"] span`)?.textContent;
const submit = form => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

test('hidden when this profile has no library of its own to sync, and not connected', async () => {
  const { box } = await mount({ status: async () => ({ configured: false }) });
  assert.equal(box.hidden, true);
  assert.equal(box.innerHTML, '');
  const failed = await mount({ status: async () => { throw new Error('ipc'); } });
  assert.equal(failed.box.hidden, true, 'a failing status hides the section rather than showing a broken one');
  box.remove(); failed.box.remove();
});

test('empty: not connected shows one calm line and a labelled form; nothing is prefilled but the defaults', async () => {
  const { box, state } = await mount({ status: async () => notConnected });
  assert.equal(box.hidden, false);
  assert.equal(box.querySelector('h3').textContent, 'Cloud sync');
  assert.equal(box.querySelector('form').getAttribute('aria-labelledby'), box.querySelector('h3').id);
  assert.equal(state().textContent, 'Not connected. Your notes stay in the library on this computer.');
  assert.equal(state().getAttribute('role'), 'status');
  assert.equal(state().getAttribute('aria-live'), 'polite');
  const inputs = [...box.querySelectorAll('input')];
  assert.deepEqual(inputs.map(labelOf), ['Cloud address', 'Workspace', 'Project', 'Dataset', 'Token']);
  assert.deepEqual(inputs.map(i => i.value), ['', 'default', 'default', 'production', '']);
  assert.equal(box.querySelector('input[name="token"]').type, 'password');
  assert.ok(inputs.every(i => i.getAttribute('aria-describedby')?.split(' ').includes(state().id)), 'every field is described by the status line, so an error is read with it');
  const connect = box.querySelector('button[type="submit"]');
  assert.deepEqual([connect.textContent, connect.disabled, connect.tabIndex], ['Connect', false, 0]);
  box.remove();
});

test('error: a refused token is said in plain words, the token field is marked and focused, and Connect works again', async () => {
  let finish;
  const calls = [];
  const sync = { status: async () => notConnected, connect: input => { calls.push(input); return new Promise(resolve => { finish = resolve; }); } };
  const { box, state } = await mount(sync);
  box.querySelector('[name="server"]').value = CLOUD.server;
  box.querySelector('[name="token"]').value = TOKEN;
  submit(box.querySelector('form'));
  const button = box.querySelector('button[type="submit"]');
  assert.equal(button.disabled, true, 'no second Connect while one is checked');
  assert.equal(box.querySelector('form').getAttribute('aria-busy'), 'true');
  assert.equal(state().textContent, 'Checking the cloud library…');
  assert.deepEqual(calls, [{ server: CLOUD.server, workspace: 'default', project: 'default', dataset: 'production', token: TOKEN }]);
  finish({ ok: false, code: 'refused', field: 'token', message: 'The cloud library did not accept this token. Nothing was saved.' });
  await tick();
  assert.equal(state().textContent, 'The cloud library did not accept this token. Nothing was saved.');
  assert.ok(state().classList.contains('err'));
  const token = box.querySelector('[name="token"]');
  assert.equal(token.getAttribute('aria-invalid'), 'true');
  assert.equal(document.activeElement, token);
  assert.equal(button.disabled, false);
  assert.equal(box.querySelector('form').hasAttribute('aria-busy'), false);
  // Changing another field leaves the token marked; changing the token takes its mark back.
  const input = el => el.dispatchEvent(new Event('input', { bubbles: true }));
  input(box.querySelector('[name="server"]'));
  assert.equal(token.getAttribute('aria-invalid'), 'true', 'only the field that changed loses its mark');
  token.value = TOKEN + '4';
  input(token);
  assert.equal(token.hasAttribute('aria-invalid'), false, 'editing the token clears its invalid mark');
  assert.equal(cascaded(token, 'border-inline-start-width', 390), '', 'and its error border');
  assert.ok(state().classList.contains('err'), 'the status line still says what went wrong');
  token.setAttribute('aria-invalid', 'true');
  // Fixing it and trying again clears the mark.
  sync.connect = async () => ({ ok: false, code: 'offline', field: 'server', message: 'The cloud library could not be reached at that address. Check the address and your connection. Nothing was saved.' });
  submit(box.querySelector('form'));
  await tick();
  assert.equal(token.hasAttribute('aria-invalid'), false);
  const server = box.querySelector('[name="server"]');
  assert.equal(document.activeElement, server);
  assert.equal(server.getAttribute('aria-invalid'), 'true');
  assert.equal(cascaded(server, 'border-inline-start-width', 390), '3px');
  box.remove();
});

test('error: a thrown request gets the same calm message, with focus back on Connect', async () => {
  const { box, state } = await mount({ status: async () => notConnected, connect: async () => { throw new Error('[x] ipc broke'); } });
  submit(box.querySelector('form'));
  await tick();
  assert.equal(state().textContent, 'Barkdown could not connect. Nothing was saved. Try again in a moment.');
  assert.equal(document.activeElement, box.querySelector('button[type="submit"]'));
  box.remove();
});

test('connecting: the view turns to the connected library, focus moves to what happened, and the token is nowhere in the page', async () => {
  let current = notConnected;
  const sync = {
    status: async () => current, conflicts: async () => [],
    connect: async () => { current = connected({ state: 'running' }); return { ok: true, status: current }; },
  };
  const { box, state } = await mount(sync);
  box.querySelector('[name="server"]').value = CLOUD.server;
  box.querySelector('[name="token"]').value = TOKEN;
  submit(box.querySelector('form'));
  await tick(6);
  assert.equal(state().textContent, 'Connected. The first sync has started.');
  assert.equal(document.activeElement, state());
  assert.equal(box.querySelector('.bw-set small').textContent, 'library.example · acme / notes / production');
  assert.deepEqual([...box.querySelectorAll('button')].map(b => b.textContent), ['Sync now', 'Disconnect']);
  assert.ok(!box.innerHTML.includes(TOKEN), 'the token is not kept in the page');
  assert.equal(box.querySelectorAll('input').length, 0);
  // #212's summary sits below, as before.
  assert.equal(box.querySelector('.bw-sync-conflicts').hidden, false);
  assert.match(box.querySelector('.bw-sync-summary').textContent, /Nothing is waiting to be sent\. No conflicts\.$/);
  box.remove();
});

test('connected: the runner’s state in plain words, updated as it changes; Sync now and Disconnect', async () => {
  let listener = null, current = connected();
  const sync = {
    status: async () => current, conflicts: async () => [],
    onChanged: handler => { listener = handler; return () => { listener = null; }; },
    runNow: async () => connected({ state: 'synced' }),
    disconnect: async () => { current = notConnected; return { ok: true, status: notConnected }; },
  };
  const { box, state, stop } = await mount(sync);
  await tick();
  assert.equal(state().textContent, 'Up to date with the cloud library.');
  assert.ok(state().classList.contains('ok'));
  listener(connected({ state: 'offline', offlineSince: '2026-12-11T13:05:00Z', nextAttemptAt: '2026-12-11T13:06:00Z' }));
  assert.match(state().textContent, /^Offline: the cloud library can’t be reached\. Your edits are kept on this computer and sent when it can be reached \(next try at .+\)\.$/);
  assert.ok(!state().classList.contains('err'), 'offline is not an error');
  listener(connected({ state: 'refused', error: { code: 'sync_http', status: 401 } }));
  assert.match(state().textContent, /no longer accepts the token\. Nothing was lost\./);
  assert.ok(state().classList.contains('err'));
  const now = box.querySelector('[data-act="sync-now"]');
  now.click();
  assert.equal(now.disabled, true);
  assert.equal(state().textContent, 'Syncing…');
  await tick();
  assert.equal(now.disabled, false);
  assert.equal(state().textContent, 'Up to date with the cloud library.');
  assert.match(document.getElementById(box.querySelector('[data-act="sync-disconnect"]').getAttribute('aria-describedby')).textContent, /notes on this computer stay/);
  box.querySelector('[data-act="sync-disconnect"]').click();
  await tick();
  assert.equal(state().textContent, 'Disconnected. Your notes stay on this computer.');
  assert.equal(document.activeElement, box.querySelector('[name="server"]'));
  stop();
  assert.equal(listener, null, 'closing Settings stops listening');
  box.remove();
});

test('error: Sync now or Disconnect failing says so, and nothing else changes', async () => {
  const sync = { status: async () => connected(), conflicts: async () => [], runNow: async () => { throw new Error('ipc'); }, disconnect: async () => ({ ok: false }) };
  const { box, state } = await mount(sync);
  box.querySelector('[data-act="sync-now"]').click();
  await tick();
  assert.equal(state().textContent, 'Sync could not be started. Nothing was changed. Try again in a moment.');
  const off = box.querySelector('[data-act="sync-disconnect"]');
  off.click();
  await tick();
  assert.equal(state().textContent, 'Sync could not be turned off. Try again in a moment.');
  assert.equal(document.activeElement, off);
  assert.equal(off.disabled, false);
  box.remove();
});

test('locked (a profile moved here): the cloud is named and only the token is asked for; a refused token says why, then it connects again', async () => {
  const locked = connected({ state: 'off' }, { unlocked: false });
  const calls = [];
  let answers = [
    { ok: false, code: 'offline', field: 'server', message: 'The cloud library could not be reached at that address. Check the address and your connection. Nothing was saved.' },
    { ok: false, code: 'refused', field: 'token', message: 'The cloud library did not accept this token. Nothing was saved.' },
    { ok: true, status: connected({ state: 'running' }) },
  ];
  const sync = { status: async () => locked, conflicts: async () => [], runNow: async () => locked, disconnect: async () => ({ ok: true, status: notConnected }), connect: async value => { calls.push(value); return answers.shift(); } };
  const { box, state } = await mount(sync);
  await tick();
  assert.equal(state().textContent, 'This computer can’t unlock the saved token. Enter the token again to keep syncing; nothing is sent until then.');
  assert.ok(state().classList.contains('err'));
  assert.match(box.querySelector('small').textContent, /library\.example · acme \/ notes \/ production/, 'the cloud it syncs with is named');
  const form = box.querySelector('form.bw-sync-unlock');
  assert.ok(form, 'a token field to connect again');
  assert.deepEqual([...form.querySelectorAll('input')].map(i => i.name), ['token'], 'only the token is asked for');
  const token = form.querySelector('[name="token"]');
  assert.equal(token.type, 'password');
  assert.equal(labelOf(token), 'Token');
  assert.equal(form.querySelector('[type="submit"]').textContent, 'Connect again');
  token.value = TOKEN;
  submit(form);
  assert.equal(state().textContent, 'Checking the cloud library…');
  await tick();
  assert.match(state().textContent, /could not be reached/);
  assert.equal(token.hasAttribute('aria-invalid'), false, 'an unreachable cloud is not the token’s fault');
  assert.equal(cascaded(token, 'border-inline-start-width', 390), '');
  assert.equal(document.activeElement, form.querySelector('[type="submit"]'));
  submit(form);
  await tick();
  assert.equal(state().textContent, 'The cloud library did not accept this token. Nothing was saved.');
  assert.equal(token.getAttribute('aria-invalid'), 'true');
  const descriptions = token.getAttribute('aria-describedby')?.split(/\s+/).map(id => document.getElementById(id));
  assert.ok(descriptions?.includes(state()), 'the invalid token field references the status line containing the error');
  assert.equal(document.activeElement, token);
  assert.equal(cascaded(token, 'border-color', 390), 'var(--bw-delete)');
  assert.equal(cascaded(token, 'border-inline-start-width', 390), '3px');
  assert.equal(cascaded(token, 'outline-offset', 390), '2px', 'the focus ring sits outside the error border');
  assert.equal(cascaded(token, 'outline', 390, ':focus-visible'), '2px solid var(--bw-accent)', 'the focus ring still shows on the marked field');
  // Typing a new token takes the mark back; the status line keeps the error until Connect again.
  token.dispatchEvent(new Event('input', { bubbles: true }));
  assert.equal(token.hasAttribute('aria-invalid'), false, 'typing a new token clears the invalid marker');
  assert.equal(cascaded(token, 'border-inline-start-width', 390), '');
  assert.equal(state().textContent, 'The cloud library did not accept this token. Nothing was saved.');
  submit(form);
  assert.equal(token.hasAttribute('aria-invalid'), false, 'retrying clears the invalid marker');
  await tick();
  assert.deepEqual(calls, Array(3).fill({ ...CLOUD, token: TOKEN }), 'the saved cloud with the token typed, nothing else');
  assert.equal(state().textContent, 'Connected again. Sync has started.');
  assert.equal(document.activeElement, state());
  assert.equal(box.querySelector('form.bw-sync-unlock'), null, 'the token field is gone once unlocked');
  assert.ok(!box.innerHTML.includes(TOKEN), 'the token is nowhere in the page');
  box.remove();
});

test('unlocked: no token field next to Sync now and Disconnect', async () => {
  const { box } = await mount({ status: async () => connected(), conflicts: async () => [] });
  assert.equal(box.querySelector('form.bw-sync-unlock'), null);
  box.remove();
});

test('a late Connect again reply cannot undo Disconnect in Settings', async t => {
  const reply = Promise.withResolvers();
  const sync = {
    status: async () => connected({ state: 'off' }, { unlocked: false }), conflicts: async () => [],
    connect: () => reply.promise, disconnect: async () => ({ ok: true, status: notConnected }),
  };
  const { box, state, stop } = await mount(sync);
  t.after(() => { stop(); box.remove(); });
  const form = box.querySelector('form.bw-sync-unlock');
  form.querySelector('[name="token"]').value = TOKEN;
  submit(form);
  assert.equal(form.getAttribute('aria-busy'), 'true');
  box.querySelector('[data-act="sync-disconnect"]').click();
  await tick();
  assert.match(state().textContent, /^Disconnected\./);

  reply.resolve({ ok: true, status: connected() });
  await tick();
  assert.match(state().textContent, /^Disconnected\./);
  assert.equal(document.activeElement, box.querySelector('[name="server"]'));
});

test('a locked card keeps the secure storage explanation visible', async t => {
  const locked = connected({ state: 'off' }, { unlocked: false });
  const message = 'Secure storage is unavailable. Unlock your Keychain and try again.';
  let listener;
  const sync = {
    status: async () => locked, conflicts: async () => [],
    connect: async () => ({ ok: false, code: 'storage_unavailable', field: null, message }),
    onChanged: handler => { listener = handler; return () => {}; },
  };
  const { box, state, stop } = await mount(sync);
  t.after(() => { stop(); box.remove(); });
  const form = box.querySelector('.bw-sync-unlock');
  const token = form.querySelector('[name="token"]');
  token.value = TOKEN;
  submit(form);
  await tick();
  listener(locked);

  assert.equal(state().textContent, message);
  assert.equal(token.hasAttribute('aria-invalid'), false);
  assert.equal(document.activeElement, form.querySelector('[type="submit"]'));
});

test('a picture that still can’t cross is said once, not every run, and focus stays where the person is', async t => {
  let listener = null;
  const held = { uploaded: 0, downloaded: 0, held: [{ type: 'note', docId: 'trip', title: 'Trip', pictures: ['huge.png'], picture: 'huge.png', reason: 'too_large', status: 413, lasting: true }], skipped: 1, documents: [] };
  const run = media => connected({ state: 'synced', lastSyncedAt: '2026-12-11T13:00:00Z', last: { media } });
  const sync = {
    status: async () => connected(), conflicts: async () => [],
    onChanged: handler => { listener = handler; return () => { listener = null; }; },
    runNow: async () => run(held),
  };
  const { box, state, stop } = await mount(sync);
  t.after(() => { stop(); box.remove(); });
  await tick();
  const now = box.querySelector('[data-act="sync-now"]');
  now.focus();
  // What the live region is given: each write of its text, as it happens.
  const said = [];
  const watch = new window.MutationObserver(() => {});
  watch.observe(state(), { childList: true, characterData: true, subtree: true });
  const heard = () => { if (watch.takeRecords().length) said.push(state().textContent); };
  // Automatic runs: the first names the picture; the next ones, with the same picture, say nothing new.
  for (let i = 0; i < 3; i++) {
    listener(connected({ state: 'running', lastSyncedAt: '2026-12-11T13:00:00Z' }));
    heard();
    listener(run(held));
    heard();
    await tick();
  }
  watch.disconnect();
  assert.deepEqual(said, ['Syncing…', state().textContent], 'one message for the picture, then nothing while it stays the same');
  assert.match(state().textContent, /“Trip”.*“huge\.png”.*too large to sync\. Remove the picture or add a smaller one\.$/);
  assert.ok(state().classList.contains('err'), 'a picture the person has to act on reads as needing them');
  assert.equal(document.activeElement, now, 'the status line never takes focus');
  // The picture went up: the line says so once.
  listener(connected({ state: 'running', lastSyncedAt: '2026-12-11T13:00:00Z' }));
  listener(run({ uploaded: 1, downloaded: 0, held: [], skipped: 0, documents: [] }));
  assert.equal(state().textContent, 'Up to date with the cloud library.');
  assert.ok(!state().classList.contains('err'));
  // Sync now, pressed by the person: the line answers, and focus comes back to the button.
  now.click();
  await tick();
  assert.match(state().textContent, /“huge\.png”/);
  assert.equal(document.activeElement, now);
});

test('the words for each state', () => {
  const time = () => '14:06';
  const words = (runner, over) => describeSync(connected(runner, over), { time }).text;
  assert.equal(describeSync(notConnected).text, 'Not connected. Your notes stay in the library on this computer.');
  assert.equal(words({ state: 'idle' }), 'Connected. The first sync starts in a moment.');
  assert.equal(words({ state: 'running' }), 'Syncing…');
  assert.equal(words({ state: 'off' }), 'Paused until the library on this computer has started. Nothing is lost meanwhile.');
  assert.equal(words({ state: 'synced' }, { available: false }), 'Paused until the library on this computer has started. Nothing is lost meanwhile.');
  assert.equal(words({ state: 'offline', nextAttemptAt: 'x' }), 'Offline: the cloud library can’t be reached. Your edits are kept on this computer and sent when it can be reached (next try at 14:06).');
  assert.equal(words({ state: 'failed', error: { side: 'local' } }), 'Sync stopped: the library on this computer did not answer. Nothing was lost. Press Sync now to try again.');
  assert.equal(words({ state: 'failed', error: { status: 500 } }), 'Sync stopped: the cloud library answered with an error (500). Nothing was lost. Press Sync now to try again.');
  // Pictures a run could not move (main/sync-media.js): the note's title, the picture, why, and what happens next.
  // Lasting (too large, not a picture, no file): the person acts, and the line reads as needing them. Otherwise sync tries again.
  const media = (held, documents = []) => ({ state: 'synced', last: { media: { uploaded: 0, downloaded: 0, held, skipped: documents.length, documents } } });
  const kindOf = (held, documents) => describeSync(connected(media(held, documents)), { time }).kind;
  const up = (picture, reason, lasting, more = {}) => ({ type: 'note', docId: 'trip', title: 'Trip', pictures: [picture], picture, reason, lasting, ...more });
  const down = (picture, reason = 'refused', lasting = false, more = {}) => ({ type: 'note', docId: 'harbour', title: 'Harbour', direction: 'down', picture, reason, ...(reason === 'refused' ? { status: 403 } : {}), lasting, ...more });
  assert.equal(words({ state: 'synced', last: { media: { uploaded: 2, downloaded: 1, held: [], skipped: 0, documents: [] } } }), 'Up to date with the cloud library.');
  // Temporary: the cloud refused it, or the file couldn't be read now. Sync tries again; not an error.
  assert.equal(words(media([up('beach.png', 'refused', false, { status: 403 })])), 'Up to date with the cloud library, except the note “Trip”, which waits on this computer. Its picture “beach.png” couldn’t be sent: the cloud library didn’t accept it (403). Sync tries again each time.');
  assert.equal(kindOf([up('beach.png', 'refused', false)]), '');
  assert.equal(words(media([up('beach.png', 'unreadable', false)])), 'Up to date with the cloud library, except the note “Trip”, which waits on this computer. Its picture “beach.png” couldn’t be sent: its file couldn’t be read. Sync tries again each time.');
  // Lasting: no later run changes it.
  assert.equal(words(media([up('beach.png', 'missing', true, { status: 404 })])), 'Up to date with the cloud library, except the note “Trip”, which waits on this computer. Its picture “beach.png” couldn’t be sent: its file isn’t on this computer. Remove the picture or add it again.');
  assert.equal(kindOf([up('beach.png', 'missing', true)]), 'error');
  assert.equal(words(media([up('huge.png', 'too_large', true, { status: 413 })])), 'Up to date with the cloud library, except the note “Trip”, which waits on this computer. Its picture “huge.png” couldn’t be sent: it’s too large to sync. Remove the picture or add a smaller one.');
  assert.equal(words(media([up('page.png', 'not_image', true)])), 'Up to date with the cloud library, except the note “Trip”, which waits on this computer. Its picture “page.png” couldn’t be sent: its file isn’t a picture. Remove the picture or add it again.');
  // Several notes, several pictures: one line, the note the person has to act on named first.
  assert.equal(words(media([up('cat.png', 'refused', false, { docId: 'album', title: 'Album' }), up('beach.png', 'missing', true, { pictures: ['beach.png', 'dunes.png'] })])), 'Up to date with the cloud library, except 2 notes waiting on this computer. In the note “Trip”, the picture “beach.png” (and 1 more) couldn’t be sent: its file isn’t on this computer. Remove the picture or add it again.');
  assert.equal(words(media([up('beach.png', 'refused', false, { title: undefined })])), 'Up to date with the cloud library, except a note without a title, which waits on this computer. Its picture “beach.png” couldn’t be sent: the cloud library didn’t accept it. Sync tries again each time.');
  // A cloud picture not copied: its note's words synced.
  assert.equal(words(media([], [down('boats.png')])), 'Up to date with the cloud library, except the picture “boats.png” in the note “Harbour”, which couldn’t be copied from the cloud: the cloud library didn’t let this computer copy it (403). The note’s words synced. Sync tries again when the note changes.');
  assert.equal(words(media([], [down('boats.png', 'missing', true)])), 'Up to date with the cloud library, except the picture “boats.png” in the note “Harbour”, which couldn’t be copied from the cloud: the cloud library no longer has it. The note’s words synced. Remove the picture or add it again.');
  assert.equal(kindOf([], [down('boats.png', 'missing', true)]), 'error');
  assert.equal(words(media([], [down('boats.png'), down('masts.png', 'too_large', true)])), 'Up to date with the cloud library, except 2 pictures that couldn’t be copied from the cloud; their notes’ words synced. The picture “masts.png” in the note “Harbour”: it’s too large to sync. Remove the picture or add a smaller one.');
  // A note held back is named first: its words have not gone up.
  assert.equal(words(media([up('beach.png', 'refused', false)], [down('boats.png', 'missing', true)])), 'Up to date with the cloud library, except the note “Trip”, which waits on this computer. Its picture “beach.png” couldn’t be sent: the cloud library didn’t accept it. Sync tries again each time.');
  assert.equal(words({ state: 'synced' }, { unlocked: false }), 'This computer can’t unlock the saved token. Enter the token again to keep syncing; nothing is sent until then.');
  // A status from #212's handlers (configured, no `connected`) reads as connected.
  // A tag Barkpark won't publish without a review is named, with the notes that wait for it.
  const review = (unpublished, runner = { state: 'synced' }) => describeSync(connected(runner, { unpublished }), { time });
  const trip = { type: 'paper', docId: 'trip', title: 'Road trip', tags: ['travel'] }, travel = { type: 'tag', docId: 'travel', title: 'Travel', tags: ['travel'] };
  assert.equal(review([trip, travel]).text, 'Up to date with the cloud library, except the tag “travel”, which Barkpark won’t publish without a review. The note “Road trip” waits for it; its latest changes are only on this computer until then. Review and publish the tag in Barkpark, and sync tries again within an hour.');
  assert.equal(review([trip]).kind, 'error');
  assert.equal(review([travel]).text, 'Up to date with the cloud library, except the tag “travel”, which Barkpark won’t publish without a review. Review and publish the tag in Barkpark, and sync tries again within an hour.');
  assert.match(review([trip, { ...trip, docId: 'beds', title: null, tags: ['garden'] }]).text, /the tags “travel” and “garden”, .* The notes “Road trip” and a note without a title wait for them; their latest changes are only on this computer until then\./);
  assert.match(review([trip], media([up('beach.png', 'missing', true)])).text, /the tag “travel”.* Also not synced: the note “Trip”, which waits on this computer\. Its picture “beach\.png”/);
  // A tag with an unpublished draft: where it is, what the person can do with the note, and who else can end the wait.
  const drafted = (d, draft = 'cloud') => ({ ...d, draft }), beds = { ...trip, docId: 'beds', title: 'Beds', tags: ['garden'] };
  assert.equal(review([drafted(trip)]).text, 'Up to date with the cloud library, except the tag “travel”, which has an unpublished draft in the cloud library. The note “Road trip” waits for it; its latest changes are only on this computer until then. In Barkpark on this computer, use another tag on the note, or remove it if the note has others, and it goes up. Otherwise it goes up when whoever is writing the tag publishes it. If a draft is deleted, press Sync now.');
  assert.equal(review([drafted(trip, 'local')]).text, 'Up to date with the cloud library, except the tag “travel”, which has an unpublished draft in the library on this computer. The note “Road trip” waits for it; a newer version of it is in the cloud library and has not come here yet. In the cloud library’s Barkpark, use another tag on the note, or remove it if the note has others, and it arrives here. If the draft is yours, you can publish the tag in Barkpark on this computer instead, then press Sync now.');
  assert.match(review([drafted(trip), drafted(beds)]).text, /the tags “travel” and “garden”, which have unpublished drafts in the cloud library\. .* In Barkpark on this computer, use other tags on the notes, or remove them if they have others, and they go up\. Otherwise they go up when whoever is writing the tags publishes them\. If a draft is deleted, press Sync now\.$/);
  assert.match(review([drafted(trip), drafted(beds, 'local')]).text, /unpublished drafts in Barkpark\. .* In Barkpark, use other tags on the notes, or remove them if they have others, and they sync\. Otherwise they sync when whoever is writing the tags publishes them\. If a draft is deleted, press Sync now\.$/, 'drafts on both sides');
  assert.equal(review([drafted(travel)]).text, 'Up to date with the cloud library, except the tag “travel”, which has an unpublished draft in the cloud library. Sync leaves that draft as it is. Nothing was lost.');
  assert.match(review([drafted(trip), beds]).text, /the tag “travel”, which has an unpublished draft .* Also not synced: the tag “garden”, which Barkpark won’t publish without a review\. The note “Beds” waits/);
  const refused = (d, side = 'cloud') => ({ ...d, refused: side });
  assert.equal(review([refused(trip)]).text, 'Up to date with the cloud library, except the tag “travel”, which the cloud library doesn’t accept. The note “Road trip” waits for it; its latest changes are only on this computer until then. In Barkpark on this computer, use another tag on the note, or remove it if the note has others, and it goes up.');
  assert.match(review([refused(trip, 'local')]).text, /which the library on this computer doesn’t accept\. .*In the cloud library’s Barkpark, use another tag on the note, .* it arrives here\.$/);
  assert.equal(review([refused(travel)]).text, 'Up to date with the cloud library, except the tag “travel”, which the cloud library doesn’t accept. Nothing was lost. Sync tries again within an hour.');
  assert.equal(review([]).text, 'Up to date with the cloud library.');
  const unanswered = (notes, more = {}) => describeSync(connected({ state: 'synced' }, { unanswered: notes, ...more }), { time });
  assert.deepEqual(unanswered([trip]), { text: 'Up to date with the cloud library, except the note “Road trip”, which couldn’t be opened just now. Its latest changes are only on this computer until then. Sync tries again by itself.', kind: '' });
  assert.match(unanswered([{ ...trip, side: 'local' }]).text, /A newer version of it is in the cloud library and has not come here yet\. Sync tries again by itself\.$/);
  assert.match(unanswered([trip, { ...beds, side: 'local' }]).text, /Their latest changes have not reached the other side yet\./);
  assert.match(unanswered([trip, beds]).text, /except 2 notes, which couldn’t be opened just now\. Their latest changes are only on this computer until then\./);
  assert.match(unanswered([beds], { unpublished: [drafted(trip)] }).text, /the tag “travel”.* Also not synced: the note “Beds”, which couldn’t be opened/);
  assert.equal(describeSync({ configured: true }).text, 'Connected. The first sync starts in a moment.');
});

// The app's stylesheet, asked one question at a time: which value of `prop` wins for `el` in a window
// `width` px wide. jsdom does no layout, so this walks the cascade itself: rules in source order, width
// media queries evaluated (any other media feature counts as not matching), specificity counted.
// `!important` is not weighed; none of the rules asked about here uses it.
const SHEET = (() => {
  const page = new JSDOM('<!doctype html><head></head>');
  const style = page.window.document.createElement('style');
  style.textContent = fs.readFileSync(new URL('../renderer/styles.css', import.meta.url), 'utf8');
  page.window.document.head.append(style);
  return style.sheet;
})();
const mediaFits = (text, width) => text.split(',').some(query => {
  const features = [...query.matchAll(/\(([^)]*)\)/g)].map(m => m[1].replace(/\s+/g, ''));
  return features.length > 0 && features.every(feature => {
    const m = /^(max|min)-width:(\d+(?:\.\d+)?)px$/.exec(feature);
    return m ? (m[1] === 'max' ? width <= Number(m[2]) : width >= Number(m[2])) : false;
  });
});
const selectorList = text => {
  const out = []; let depth = 0, start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '(') depth++; else if (text[i] === ')') depth--;
    else if (text[i] === ',' && !depth) { out.push(text.slice(start, i).trim()); start = i + 1; }
  }
  return [...out, text.slice(start).trim()];
};
const specificity = sel => [/#[\w-]+/g, /\.[\w-]+|\[[^\]]*\]|:(?!:)[\w-]+/g, /(^|[\s>+~(])[a-z][\w-]*/gi].map(re => (sel.match(re) || []).length);
const heavier = (a, b) => { for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]; return true; };
function cascaded(el, prop, width, pseudo = '') {
  let best = null;
  const visit = (rules, fits) => {
    for (const rule of rules) {
      if (rule.media) { visit(rule.cssRules, fits && mediaFits(rule.media.mediaText, width)); continue; }
      const value = fits && rule.selectorText ? rule.style.getPropertyValue(prop) : '';
      if (!value) continue;
      for (const sel of selectorList(rule.selectorText)) {
        if (pseudo && !sel.endsWith(pseudo)) continue;
        let hit = false;
        try { hit = el.matches(pseudo ? sel.slice(0, -pseudo.length) : sel); } catch { hit = false; }
        const weight = specificity(sel);
        if (hit && (!best || heavier(weight, best.weight))) best = { weight, value: value.trim() };
      }
    }
  };
  visit(SHEET.cssRules, true);
  return best?.value ?? '';
}

// A stylesheet colour for one theme: `var(--x)` is looked up on :root, `light-dark(a, b)` picks a side.
const themeColor = (value, theme, width) => {
  const variable = /^var\((--[\w-]+)\)$/.exec(value)?.[1];
  if (variable) value = cascaded(document.documentElement, variable, width);
  const pair = /^light-dark\((#[0-9a-f]{6}),\s*(#[0-9a-f]{6})\)$/i.exec(value);
  return pair ? pair[theme === 'light' ? 1 : 2] : value;
};
const luminance = hex => {
  assert.match(hex, /^#[0-9a-f]{6}$/i);
  const [r, g, b] = hex.slice(1).match(/../g).map(byte => {
    const srgb = Number.parseInt(byte, 16) / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

test('the locked token placeholder meets 4.5:1 contrast in both themes at 390 px', async t => {
  const { box, stop } = await mount({ status: async () => connected({ state: 'off' }, { unlocked: false }), conflicts: async () => [] });
  t.after(() => { stop(); box.remove(); });
  const input = box.querySelector('.bw-sync-unlock [name="token"]');
  assert.ok(input.placeholder);
  const width = 390;
  // Chromium uses #757575 when the author does not set a placeholder color.
  const foreground = cascaded(input, 'color', width, '::placeholder') || '#757575';
  const background = cascaded(input, 'background', width);
  for (const theme of ['dark', 'light']) {
    const ratio = contrast(themeColor(foreground, theme, width), themeColor(background, theme, width));
    assert.ok(ratio >= 4.5, `${theme} placeholder contrast is ${ratio.toFixed(2)}:1`);
  }
  assert.equal(cascaded(input, 'opacity', width, '::placeholder'), '1');
});

test('a refused token field: its error border and its focus ring both reach 3:1 in both themes, at 390 px and wide', async t => {
  const { box, stop } = await mount({ status: async () => connected({ state: 'off' }, { unlocked: false }), conflicts: async () => [] });
  t.after(() => { stop(); box.remove(); });
  const input = box.querySelector('.bw-sync-unlock [name="token"]');
  input.setAttribute('aria-invalid', 'true');
  for (const width of [390, 1280]) {
    // Not colour alone: the leading edge is three times as thick as the rest.
    assert.equal(cascaded(input, 'border-inline-start-width', width), '3px');
    const border = cascaded(input, 'border-color', width), ring = /var\(--[\w-]+\)/.exec(cascaded(input, 'outline', width, ':focus-visible'))?.[0];
    assert.ok(ring, 'a focus ring colour');
    // The field sits on its own background inside the Settings sheet.
    for (const background of [cascaded(input, 'background', width), 'var(--bw-bg)', 'var(--bw-side)']) {
      for (const theme of ['dark', 'light']) {
        const edge = contrast(themeColor(border, theme, width), themeColor(background, theme, width));
        assert.ok(edge >= 3, `${theme} error border is ${edge.toFixed(2)}:1 against ${background} at ${width} px`);
        const focus = contrast(themeColor(ring, theme, width), themeColor(background, theme, width));
        assert.ok(focus >= 3, `${theme} focus ring is ${focus.toFixed(2)}:1 against ${background} at ${width} px`);
      }
    }
  }
});

// jsdom keeps `flex` as written; its basis is the third part (`none` and `auto` mean auto).
const basisOf = flex => (flex === 'none' || flex === 'auto' ? 'auto' : flex.split(/\s+/)[2] ?? '');

test('390 px: Workspace, Project and Dataset stack as tall as their label and input, with no gap; side by side when wide', async () => {
  const { box } = await mount({ status: async () => notConnected });
  const scope = box.querySelector('.bw-sync-scope');
  const fields = [...scope.querySelectorAll('.bw-sync-field')];
  assert.deepEqual(fields.map(f => f.querySelector('input').name), ['workspace', 'project', 'dataset']);
  // Narrow: Settings turns every .bw-set into a column, so a fixed flex-basis would be a fixed height.
  assert.equal(cascaded(scope, 'display', 390), 'flex');
  assert.equal(cascaded(scope, 'flex-direction', 390), 'column', 'the scope row stacks at 390 px');
  for (const f of fields) assert.equal(basisOf(cascaded(f, 'flex', 390)), 'auto', `${f.querySelector('input').name} is as tall as its content at 390 px, not 120 px`);
  // The same holds up to the 760 px switch.
  for (const f of fields) assert.equal(basisOf(cascaded(f, 'flex', 760)), 'auto');
  // Wide: a row that wraps, each field at least 120 px wide.
  for (const width of [761, 1280]) {
    assert.notEqual(cascaded(scope, 'flex-direction', width), 'column', `a row at ${width} px`);
    assert.equal(cascaded(scope, 'flex-wrap', width), 'wrap');
    for (const f of fields) assert.equal(basisOf(cascaded(f, 'flex', width)), '120px');
  }
  box.remove();
});

test('connect, then the first sync: the summary agrees with the status line (real sync-service.js, port-0 fakes)', async t => {
  const SECRET = 'cloud-token';
  const encrypt = value => 'enc:' + Buffer.from(value).toString('base64');
  const decrypt = value => (value?.startsWith('enc:') ? Buffer.from(value.slice(4), 'base64').toString('utf8') : '');
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bd-sync-settings-'));
  const cloudServer = await startFakeBarkpark({ workspace: 'acme', project: 'notes', token: SECRET, derive: true });
  const localServer = await startFakeBarkpark({ workspace: 'default', project: 'default', token: 'local-token', projectId: 'local', derive: true });
  const store = createStore(path.join(root, 'profile'));
  const localOptions = { server: localServer.url, token: localServer.token, workspace: 'default', project: 'default', dataset: 'production', assertOwned: async () => true };
  let clock = Date.parse('2026-12-11T13:00:00Z');
  const listeners = new Set();
  const service = createSyncService({
    store: () => store, profileId: () => '77777777-7777-4777-8777-777777777777', local: () => localOptions,
    encrypt, decrypt, now: () => clock,
    onStatus: status => { for (const listener of listeners) listener(status); },
    // No real timers: the first run is the one connect starts, and later runs happen when asked.
    runnerOptions: { setTimer: () => ({}), clearTimer: () => {} },
  });
  // preload.js's bridge: every answer crosses IPC, so the page gets a copy.
  const copy = value => structuredClone(value);
  const sync = {
    status: async () => copy(service.status()), conflicts: async () => copy(await service.conflicts()),
    connect: async input => copy(await service.connect(input)), runNow: async () => copy(await service.runNow()),
    disconnect: async () => copy(await service.disconnect()),
    onChanged: handler => { const listener = status => handler(copy(status)); listeners.add(listener); return () => listeners.delete(listener); },
  };
  const { box, state, stop } = await mount(sync);
  t.after(async () => { stop(); box.remove(); service.stop(); await cloudServer.close(); await localServer.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const summary = () => box.querySelector('.bw-sync-summary')?.textContent ?? '';
  const settle = async () => {
    for (let i = 0; i < 400 && service.status().runner?.state !== 'synced'; i++) await new Promise(resolve => setTimeout(resolve, 5));
    await tick(10);
  };

  // An empty library on both sides: the first sync has nothing to move, which is when the two disagreed.
  box.querySelector('[name="server"]').value = cloudServer.url;
  for (const [name, value] of Object.entries({ workspace: 'acme', project: 'notes', token: SECRET })) box.querySelector(`[name="${name}"]`).value = value;
  submit(box.querySelector('form'));
  await settle();
  assert.equal(service.status().runner.state, 'synced', 'the first sync ran after connect');
  assert.equal(state().textContent, 'Up to date with the cloud library.');
  assert.doesNotMatch(summary(), /Not synced yet/, 'no "Not synced yet." under "Up to date"');
  const at = new Date(clock).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  assert.equal(summary(), `Last synced ${at}. Nothing is waiting to be sent. No conflicts.`);
  const status = service.status();
  assert.equal(status.lastSynced, status.runner.lastSyncedAt, 'the summary’s time is the run the status line reports');

  // A later sync with nothing new moves "Last synced" on with it, from Sync now and from the runner's event alike.
  clock += 3 * 60 * 60 * 1000;
  box.querySelector('[data-act="sync-now"]').click();
  await settle();
  assert.equal(state().textContent, 'Up to date with the cloud library.');
  assert.equal(summary(), `Last synced ${new Date(clock).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}. Nothing is waiting to be sent. No conflicts.`);
  clock += 60 * 60 * 1000;
  await service.runNow();
  await tick(2);
  assert.equal(summary(), `Last synced ${new Date(clock).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}. Nothing is waiting to be sent. No conflicts.`, 'a run Settings did not start updates the summary through sync:changed');
});

test('the summary follows each status the status line shows, even while a conflict card holds focus and is not redrawn', async () => {
  let listener = null;
  const view = { key: '["note","alpha"]', type: 'note', docId: 'alpha', title: 'Alpha', reason: 'overlap', explain: 'The same part changed on both sides.', local: { rev: 'l1', deleted: false }, cloud: { rev: 'c1', deleted: false }, fields: [], blocks: [], sameBlocks: 0, choices: ['mine', 'theirs'], copyTitle: null, noCopy: null };
  const pending = { conflicts: [{ key: view.key, type: 'note', docId: 'alpha', title: 'Alpha', reason: 'overlap', at: null }] };
  const sync = {
    status: async () => connected(undefined, pending), conflicts: async () => [view],
    onChanged: handler => { listener = handler; return () => { listener = null; }; },
  };
  const { box, state, stop } = await mount(sync);
  await tick(6);
  const choice = box.querySelector('[data-choice="mine"]');
  choice.focus();
  assert.equal(document.activeElement, choice);
  const later = '2026-12-11T16:00:00Z';
  listener(connected({ state: 'running', lastSyncedAt: '2026-12-11T13:00:00Z' }, pending));
  listener(connected({ state: 'synced', lastSyncedAt: later }, { ...pending, lastSynced: later }));
  await tick();
  assert.equal(state().textContent, 'Up to date with the cloud library.');
  assert.equal(box.querySelector('.bw-sync-summary').textContent, `Last synced ${new Date(later).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}. Nothing is waiting to be sent. 1 note needs your choice.`);
  assert.equal(document.activeElement, choice, 'the card the person is in was not redrawn under them');
  stop(); box.remove();
});
