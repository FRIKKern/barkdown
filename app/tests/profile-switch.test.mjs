// Settings › Library profile › Switch (renderer/src/profile-switch.js, wired in settings.js) against a fake app
// API: it says what it is doing while it saves and opens the other profile; one press switches once; a failed
// select whose answer may have been lost asks main before calling anything certain; a redraw of the profile box
// or a late list answer does not undo a newer state; a closed sheet gets one toast and nothing else; focus comes
// back to Switch only when the person has not moved elsewhere.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost', pretendToBeVisual: true });
for (const name of ['window', 'document', 'HTMLElement', 'Node', 'Event']) globalThis[name] = dom.window[name];
const { createProfileSwitch } = await import('../renderer/src/profile-switch.js');

const PROFILES = [{ id: 'p1', name: 'First' }, { id: 'p2', name: 'Second' }];
const later = () => { let resolve, reject; const promise = new Promise((y, n) => { resolve = y; reject = n; }); return { promise, resolve, reject }; };
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

// The profile box as settings.js draws it, plus another control in the sheet to move focus to.
function draw(sheet) {
  sheet.innerHTML = `<select id="profile-choice">${PROFILES.map(p => `<option value="${p.id}">${p.name}</option>`).join('')}</select>
    <button type="button" id="profile-switch">Switch</button><span id="profile-switch-status" role="status"></span><button type="button" id="elsewhere">Cancel</button>`;
  return { select: sheet.querySelector('#profile-choice'), button: sheet.querySelector('#profile-switch'), status: sheet.querySelector('#profile-switch-status'), elsewhere: sheet.querySelector('#elsewhere') };
}

function boot({ ready = async () => true, dirty = null } = {}) {
  document.body.innerHTML = '<div id="sheet"></div>';
  const sheet = document.querySelector('#sheet');
  const t = { open: true, selects: [], statuses: [], toasts: [], reloads: 0, select: null, status: null };
  const api = { profiles: {
    select: id => { t.selects.push(id); t.select = later(); return t.select.promise; },
    status: () => { t.status = later(); t.statuses.push(t.status); return t.status.promise; },
  } };
  t.switcher = createProfileSwitch({ api, beforeSwitch: ready, blocked: () => dirty, reload: () => { t.reloads++; }, toast: (text, kind) => t.toasts.push([text, kind]),
    plain: error => error.message, isOpen: () => t.open });
  t.nodes = () => ({ select: t.selectNode, button: t.button, status: t.statusNode, currentId: 'p1', profiles: PROFILES });
  t.attach = () => { const n = draw(sheet); t.selectNode = n.select; t.button = n.button; t.statusNode = n.status; t.elsewhere = n.elsewhere; t.switcher.attach(t.nodes()); };
  t.attach();
  t.press = async () => { t.selectNode.value = 'p2'; t.button.focus(); t.button.click(); await flush(); };
  return t;
}

test('while switching it says what it is doing, on Switch, and focus stays there', async () => {
  const saving = later();
  const t = boot({ ready: () => saving.promise });
  await t.press();
  assert.equal(t.statusNode.textContent, 'Saving open work before switching to “Second”…');
  assert.equal(t.button.getAttribute('aria-busy'), 'true');
  assert.equal(t.button.getAttribute('aria-disabled'), 'true');
  assert.equal(t.button.disabled, false, 'a disabled button would drop focus to the page');
  assert.equal(document.activeElement, t.button);
  saving.resolve(true); await flush();
  assert.equal(t.statusNode.textContent, 'Opening “Second”… Barkdown reloads when it is ready.');
  t.select.resolve({ profileId: 'p2' }); await flush();
  assert.equal(t.reloads, 1);
  assert.deepEqual(t.toasts, []);
});

test('(d) a second press while switching does not switch again', async () => {
  const t = boot();
  await t.press();
  t.button.click(); t.button.click(); await flush();
  assert.deepEqual(t.selects, ['p2']);
  t.select.resolve({}); await flush();
  assert.equal(t.reloads, 1);
});

test('(a) a select that failed without a word from main is not called “not switched”', async () => {
  const t = boot();
  await t.press();
  t.select.reject(new Error('The window lost its answer.')); await flush();
  assert.equal(t.statusNode.textContent, 'Checking whether “Second” opened…');
  t.status.reject(new Error('no answer')); await flush();
  assert.doesNotMatch(t.statusNode.textContent, /Not switched/);
  assert.equal(t.statusNode.textContent, 'Barkdown could not confirm whether “Second” opened: The window lost its answer. Restart Barkdown to see which profile is open.');
  assert.equal(t.button.getAttribute('aria-busy'), 'false');
});

test('(a) after a failed select, main decides: still the old profile is “not switched”, the new one reloads', async () => {
  const t = boot();
  await t.press();
  t.select.reject(new Error('The other profile is held by another Barkdown.')); await flush();
  t.status.resolve({ profileId: 'p1' }); await flush();
  assert.equal(t.statusNode.textContent, 'Not switched: The other profile is held by another Barkdown. “First” is still open.');
  assert.match(t.statusNode.className, /\berr\b/);
  assert.equal(t.reloads, 0);
  await t.press();
  t.select.reject(new Error('The answer was lost.')); await flush();
  t.status.resolve({ profileId: 'p2' }); await flush();
  assert.equal(t.reloads, 1, 'it did switch: the window reloads into it');
});

test('(b) a redraw of the profile box mid-switch keeps the switch, and does not re-arm Switch', async () => {
  const t = boot();
  await t.press();
  t.attach(); // a list answer redraws the box: a fresh Switch, the select back on the open profile
  assert.equal(t.button.getAttribute('aria-disabled'), 'true');
  assert.equal(t.selectNode.value, 'p2');
  assert.equal(t.selectNode.disabled, true);
  assert.equal(t.statusNode.textContent, 'Opening “Second”… Barkdown reloads when it is ready.');
  t.button.click(); await flush();
  assert.deepEqual(t.selects, ['p2']);
});

test('(b) an earlier profile list answering late does not redraw over the newer one', async () => {
  const t = boot();
  const shown = [];
  const first = t.switcher.load(status => shown.push(status.tag)); const older = t.status;
  const second = t.switcher.load(status => shown.push(status.tag)); const newer = t.status;
  newer.resolve({ tag: 'newer' }); await second;
  older.resolve({ tag: 'older' }); await first;
  assert.deepEqual(shown, ['newer']);
});

test('(c) a sheet closed mid-switch gets no status text and no focus, only one toast', async () => {
  const t = boot();
  await t.press();
  const before = t.statusNode.textContent;
  t.open = false; t.button.blur();
  t.select.reject(new Error('Refused.')); await flush();
  t.status.resolve({ profileId: 'p1' }); await flush();
  assert.equal(t.statusNode.textContent, before);
  assert.notEqual(document.activeElement, t.button);
  assert.deepEqual(t.toasts, [['Not switched: Refused. “First” is still open.', 'error']]);
});

test('(c) a sheet closed before the select is sent does not switch', async () => {
  const saving = later();
  const t = boot({ ready: () => saving.promise });
  await t.press();
  t.open = false;
  saving.resolve(true); await flush();
  assert.deepEqual(t.selects, []);
  assert.equal(t.reloads, 0);
  assert.equal(t.toasts.length, 1);
});

test('(d) one message per outcome: in the sheet, a failure is said in the status line, not also in a toast', async () => {
  const t = boot();
  await t.press();
  t.select.reject(new Error('Refused.')); await flush();
  t.status.resolve({ profileId: 'p1' }); await flush();
  assert.deepEqual(t.toasts, []);
  const u = boot({ ready: async () => 'Save your project files before switching profiles.' });
  await u.press();
  assert.equal(u.statusNode.textContent, 'Not switched. Save your project files before switching profiles.');
  assert.deepEqual(u.toasts, []);
  const v = boot({ ready: async () => false }); // the tab that cannot close has said why itself
  await v.press();
  assert.equal(v.statusNode.textContent, '');
  assert.deepEqual(v.toasts, []);
  const w = boot({ dirty: 'Save or cancel Settings changes before switching profiles.' });
  await w.press();
  assert.equal(w.statusNode.textContent, 'Save or cancel Settings changes before switching profiles.');
  assert.deepEqual(w.selects, []);
});

test('(e) after a failure focus comes back to Switch only if the person stayed', async () => {
  const t = boot();
  await t.press();
  t.elsewhere.focus();
  t.select.reject(new Error('Refused.')); await flush();
  t.status.resolve({ profileId: 'p1' }); await flush();
  assert.equal(document.activeElement, t.elsewhere, 'the person moved to Cancel: focus stays there');
  await t.press();
  t.attach(); // a redraw took the Switch focus was on: focus fell to the page
  assert.equal(document.activeElement, document.body);
  t.select.reject(new Error('Refused.')); await flush();
  t.status.resolve({ profileId: 'p1' }); await flush();
  assert.equal(document.activeElement, t.button, 'focus back on the redrawn Switch');
});
