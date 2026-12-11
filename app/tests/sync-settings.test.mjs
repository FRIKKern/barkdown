// P4 slice 6 (#7): Settings › Barkpark › Cloud sync (renderer/src/sync-settings.js) in jsdom:
// hidden, the empty (not connected) form, connect errors with focus on the field to fix, the
// connected view with the runner's state in plain words, Sync now and Disconnect.
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost', pretendToBeVisual: true });
for (const name of ['window', 'document', 'HTMLElement', 'customElements', 'CustomEvent', 'Node', 'NodeFilter', 'Event']) globalThis[name] = dom.window[name];
window.barkdown = {};
const { renderSyncSettings, describeSync } = await import('../renderer/src/sync-settings.js');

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
  // Fixing it and trying again clears the mark.
  sync.connect = async () => ({ ok: false, code: 'offline', field: 'server', message: 'The cloud library could not be reached at that address. Check the address and your connection. Nothing was saved.' });
  submit(box.querySelector('form'));
  await tick();
  assert.equal(token.hasAttribute('aria-invalid'), false);
  assert.equal(document.activeElement, box.querySelector('[name="server"]'));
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
  assert.equal(words({ state: 'synced' }, { unlocked: false }), 'This computer can’t unlock the saved token. Disconnect, then connect again with the token.');
  // A status from #212's handlers (configured, no `connected`) reads as connected.
  assert.equal(describeSync({ configured: true }).text, 'Connected. The first sync starts in a moment.');
});
