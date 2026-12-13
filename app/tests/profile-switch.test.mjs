// Settings › Library profile › Switch (renderer/src/profile-switch.js, wired in settings.js) against a fake app
// API: it says what it is doing while it saves and opens the other profile; one press switches once; a failed
// select whose answer may have been lost asks main before calling anything certain; a redraw of the profile box
// or a late list answer does not undo a newer state; a closed sheet gets one toast and nothing else; focus comes
// back to Switch only when the person has not moved elsewhere; the workspace behind Settings is inert while main
// opens the other profile, and work that turned unsaved anyway is not reloaded away nor promised a save.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost', pretendToBeVisual: true });
for (const name of ['window', 'document', 'HTMLElement', 'Node', 'Event']) globalThis[name] = dom.window[name];
const { createProfileSwitch, workspaceRegions } = await import('../renderer/src/profile-switch.js');

const PROFILES = [{ id: 'p1', name: 'First' }, { id: 'p2', name: 'Second' }];
const later = () => { let resolve, reject; const promise = new Promise((y, n) => { resolve = y; reject = n; }); return { promise, resolve, reject }; };
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
// The one honest word when work turned unsaved during a switch: it cannot be saved here any more.
const STRANDED = '“Second” is open, but this window still shows unsaved text from the previous profile that can no longer be saved here. Copy it somewhere safe, then restart Barkdown.';

// The profile box as settings.js draws it, plus another control in the sheet to move focus to.
function draw(sheet) {
  sheet.innerHTML = `<select id="profile-choice">${PROFILES.map(p => `<option value="${p.id}">${p.name}</option>`).join('')}</select>
    <button type="button" id="profile-switch">Switch</button><span id="profile-switch-status" role="status"></span><button type="button" id="elsewhere">Cancel</button>`;
  return { select: sheet.querySelector('#profile-choice'), button: sheet.querySelector('#profile-switch'), status: sheet.querySelector('#profile-switch-status'), elsewhere: sheet.querySelector('#elsewhere') };
}

function boot({ ready = async () => true, dirty = null, unsaved = () => false, app = false } = {}) {
  // app: the sheet inside the app root's dialog host, as index.html has it, behind it the workspace with one open
  // project buffer; the switch makes the workspace inert as settings.js wires it.
  document.body.innerHTML = app ? `<div id="app"><aside id="bw-sidebar"><button id="doc">Notes</button></aside><div class="bw-workbar"><nav id="bw-tabs"><button id="tab">notes.md</button></nav></div>
    <section class="bw-chat"><textarea id="bw-prompt"></textarea></section><section id="bw-workspace"><textarea id="buffer">draft</textarea></section><div id="bw-dialog"><div id="sheet"></div></div></div>` : '<div id="sheet"></div>';
  const sheet = document.querySelector('#sheet');
  const t = { open: true, selects: [], statuses: [], toasts: [], reloads: 0, select: null, status: null, unsavedAsked: [] };
  const api = { profiles: {
    select: id => { t.selects.push(id); t.select = later(); return t.select.promise; },
    status: () => { t.status = later(); t.statuses.push(t.status); return t.status.promise; },
  } };
  t.switcher = createProfileSwitch({ api, beforeSwitch: ready, blocked: () => dirty, unsaved: () => { t.unsavedAsked.push(t.selects.length); return unsaved(); }, reload: () => { t.reloads++; }, toast: (text, kind) => t.toasts.push([text, kind]),
    plain: error => error.message, isOpen: () => t.open, ...(app ? { workspace: () => workspaceRegions(document.getElementById('app')) } : {}) });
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
  assert.equal(t.button.hasAttribute('aria-busy'), false, 'idle is the attribute removed, not "false"');
  assert.equal(t.button.hasAttribute('aria-disabled'), false);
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

// The second guard, forced: work that turns unsaved while the select is pending can no longer be saved (main has
// rotated the generation; owned saves are refused), and the reload would drop it.
test('(f) work unsaved after the select anyway: no reload, the status line says copy it and restart, not save', async () => {
  let typed = false;
  const t = boot({ unsaved: () => typed });
  await t.press();
  typed = true; // Escape would not stop main; the person types into an open project file meanwhile
  t.select.resolve({ profileId: 'p2' }); await flush();
  assert.equal(t.reloads, 0, 'the unsaved edit is not reloaded away');
  assert.equal(t.statusNode.textContent, STRANDED);
  assert.doesNotMatch(t.statusNode.textContent, /save your files/i);
  assert.match(t.statusNode.className, /\berr\b/);
  assert.equal(t.button.hasAttribute('aria-busy'), false);
  assert.equal(document.activeElement, t.button, 'focus stays on Switch');
  assert.deepEqual(t.toasts, []);
});

test('(f) the same with the sheet closed mid-switch: one toast, no reload, no focus', async () => {
  let typed = false;
  const t = boot({ unsaved: () => typed });
  await t.press();
  t.open = false; t.button.blur(); typed = true; // Switch → Escape → typing in a project file
  t.select.resolve({ profileId: 'p2' }); await flush();
  assert.equal(t.reloads, 0);
  assert.deepEqual(t.toasts, [[STRANDED, 'error']]);
  assert.notEqual(document.activeElement, t.button);
});

test('(f) work typed while a select fails but main says it opened after all: no reload', async () => {
  let typed = false;
  const t = boot({ unsaved: () => typed });
  await t.press();
  t.select.reject(new Error('The answer was lost.')); await flush();
  typed = true;
  t.status.resolve({ profileId: 'p2' }); await flush();
  assert.equal(t.reloads, 0);
  assert.equal(t.statusNode.textContent, STRANDED);
  assert.equal(document.activeElement, t.button);
  // Closed sheet on the same path: one toast.
  const u = boot({ unsaved: () => typed });
  await u.press();
  u.open = false; u.button.blur();
  u.select.reject(new Error('The answer was lost.')); await flush();
  u.status.resolve({ profileId: 'p2' }); await flush();
  assert.equal(u.reloads, 0);
  assert.deepEqual(u.toasts, [[STRANDED, 'error']]);
});

test('(f) nothing typed meanwhile: unsaved work is asked again after the select, then it reloads as before', async () => {
  const t = boot();
  await t.press();
  assert.deepEqual(t.unsavedAsked, [], 'not asked before main has answered');
  t.select.resolve({ profileId: 'p2' }); await flush();
  assert.deepEqual(t.unsavedAsked, [1], 'asked once, after the select');
  assert.equal(t.reloads, 1);
  const u = boot();
  await u.press();
  u.select.reject(new Error('The answer was lost.')); await flush();
  u.status.resolve({ profileId: 'p2' }); await flush();
  assert.deepEqual(u.unsavedAsked, [1]);
  assert.equal(u.reloads, 1);
});

// A browser gives an inert subtree no focus and no input; jsdom does not implement inert, so typing here follows
// the browser: keys reach a buffer only when no ancestor is inert. The project buffer turns dirty on input.
function buffers() {
  const buffer = document.querySelector('#buffer');
  let dirty = 0;
  buffer.addEventListener('input', () => { dirty = 1; });
  const type = (node, text) => { if (node.closest('[inert]')) return false; node.focus(); node.value += text; node.dispatchEvent(new Event('input', { bubbles: true })); return true; };
  return { buffer, type, dirtyCount: () => dirty };
}
const regions = () => workspaceRegions(document.getElementById('app'));

test('(g) while the select is pending the workspace is inert, the sheet is not: typing into a project buffer is impossible', async () => {
  let work;
  const saving = later();
  const t = boot({ app: true, ready: () => saving.promise, unsaved: () => work.dirtyCount() > 0 });
  work = buffers();
  await t.press();
  assert.equal(document.querySelector('[inert]'), null, 'not inert while the open work is being saved');
  saving.resolve(true); await flush();
  assert.deepEqual(regions().map(node => node.hasAttribute('inert')), regions().map(() => true), 'every region but the dialog host');
  assert.ok(['#bw-sidebar', '.bw-workbar', '.bw-chat', '#bw-workspace'].every(sel => document.querySelector(sel).closest('[inert]')));
  assert.equal(document.querySelector('#bw-dialog').hasAttribute('inert'), false);
  assert.equal(document.activeElement, t.button, 'focus stays on Switch, in the sheet');
  assert.equal(work.type(work.buffer, ' typed meanwhile'), false);
  assert.equal(work.buffer.value, 'draft');
  assert.equal(work.dirtyCount(), 0);
  t.select.resolve({ profileId: 'p2' }); await flush();
  assert.equal(t.reloads, 1, 'nothing unsaved: it reloads');
  assert.ok(document.querySelector('#bw-workspace').hasAttribute('inert'), 'still inert up to the reload');
});

test('(g) the select fails: the workspace is given back as it was and focus is on Switch', async () => {
  const t = boot({ app: true });
  const work = buffers();
  document.querySelector('.bw-workbar').setAttribute('inert', ''); // inert for its own reason before the switch
  await t.press();
  assert.ok(document.querySelector('#bw-workspace').hasAttribute('inert'));
  t.select.reject(new Error('Refused.')); await flush();
  assert.ok(document.querySelector('#bw-workspace').hasAttribute('inert'), 'still inert while main is asked whether it opened');
  t.status.resolve({ profileId: 'p1' }); await flush();
  assert.equal(t.statusNode.textContent, 'Not switched: Refused. “First” is still open.');
  assert.deepEqual(regions().filter(node => node.hasAttribute('inert')).map(node => node.className), ['bw-workbar'], 'only what was inert before');
  assert.equal(document.activeElement, t.button);
  assert.equal(work.type(work.buffer, '!'), true, 'the buffer takes typing again');
  // A sheet closed mid-switch gives the workspace back too, with its one toast.
  const u = boot({ app: true });
  await u.press();
  u.open = false; u.button.blur();
  u.select.reject(new Error('Refused.')); await flush();
  u.status.resolve({ profileId: 'p1' }); await flush();
  assert.equal(document.querySelector('[inert]'), null);
  assert.deepEqual(u.toasts, [['Not switched: Refused. “First” is still open.', 'error']]);
});

test('(g) the unsaved guard fires anyway: no reload, the workspace is given back to copy from, and it says copy and restart', async () => {
  const t = boot({ app: true, unsaved: () => true }); // forced: something turned unsaved without a key reaching it
  await t.press();
  t.select.resolve({ profileId: 'p2' }); await flush();
  assert.equal(t.reloads, 0);
  assert.equal(document.querySelector('[inert]'), null, 'the text can be selected and copied');
  assert.equal(t.statusNode.textContent, STRANDED);
  assert.match(t.statusNode.textContent, /Copy it somewhere safe, then restart Barkdown\.$/);
  assert.doesNotMatch(t.statusNode.textContent, /save your files/i);
  assert.equal(document.activeElement, t.button);
});
