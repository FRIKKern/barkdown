// Settings › Save that fails (renderer/src/settings.js) in jsdom, with the real sheet and a stubbed window.barkdown:
// the sheet stays open with every change still in it, a line in the footer says in plain words what went wrong
// and what to do (no "Error invoking remote method" or "[code]"), it is read once (through Save's description when
// focus comes back to Save, as an alert only when focus is somewhere else), focus comes back to Save instead of
// falling to the page but is not taken from a field the person moved to during the save, and a save that wrote the
// settings but not the approvals choice says so. Settings opened again during the save is the same sheet (dialogs.js).
// A renderer error after a full save is not blamed on Approvals. A second Save that works closes the sheet.
// The footer may wrap at 390 px.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><body><textarea id="composer" aria-label="Message"></textarea><div id="bw-dialog" hidden></div><div id="bw-toasts"></div></body>', { url: 'http://localhost', pretendToBeVisual: true });
for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'customElements', 'CustomEvent', 'Node', 'NodeFilter', 'Event', 'KeyboardEvent', 'getComputedStyle']) {
  try { globalThis[name] = dom.window[name]; } catch { Object.defineProperty(globalThis, name, { value: dom.window[name], configurable: true }); }
}
if (!dom.window.HTMLElement.prototype.scrollIntoView) dom.window.HTMLElement.prototype.scrollIntoView = () => {};
// Chromium's focus fixup: a focused control that becomes disabled loses focus to the page. jsdom keeps it focused,
// which would hide exactly the bug this file guards, so do what the app's window does.
for (const Type of [dom.window.HTMLButtonElement, dom.window.HTMLInputElement, dom.window.HTMLSelectElement, dom.window.HTMLTextAreaElement]) {
  const own = Object.getOwnPropertyDescriptor(Type.prototype, 'disabled');
  Object.defineProperty(Type.prototype, 'disabled', { ...own, set(value) { if (value && this.ownerDocument.activeElement === this) this.blur(); own.set.call(this, value); } });
}

// Every bridge call answers with a calm empty value; on* calls return an unsubscribe. Tests replace what they need.
const handlers = {};
const bridge = (prefix = []) => new Proxy(function () {}, {
  get: (_, key) => (typeof key === 'symbol' || key === 'then') ? undefined : bridge([...prefix, key]),
  apply: (_, __, args) => {
    const name = prefix.join('.');
    if (handlers[name]) return handlers[name](...args);
    if (/^on[A-Z]/.test(prefix.at(-1))) return () => {};
    if (/(^|\.)(list|places|permissions|sources)$/.test(name)) return Promise.resolve([]);
    return Promise.resolve({});
  },
});
window.barkdown = bridge();

const { state } = await import('../renderer/src/state.js');
const { openSettings } = await import('../renderer/src/settings.js');

// A realpath-ed folder of our own for userData, so the sheet shows a real path.
const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bd-settings-save-')));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

const tick = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
// The sheet puts focus on its navigation 30 ms after it opens; let that happen before the person acts.
const settle = () => new Promise(resolve => setTimeout(resolve, 60));
const baseSettings = () => ({ userData: scratch, theme: 'system', chatWidth: 60, provider: 'claude', model: 'claude-opus-5', approvals: 'none', providers: {}, providerBinary: {}, browser: {}, barkpark: { enabled: false, server: '', dataset: 'production', writes: false, local: { enabled: false, source: '' } } });

function open({ onChange } = {}) {
  state.settings = baseSettings();
  const changes = [];
  openSettings((patch, preview) => { changes.push({ patch, preview }); onChange?.(patch, preview); }, { pane: 'assistant' });
  const sheet = document.querySelector('.bw-settings');
  const q = sel => sheet.querySelector(sel);
  return { sheet, q, changes, save: q('[data-act="save"]'), footer: q('.bw-settings-foot') };
}
// Sheets close through the dialog layer (dialogs.js keeps a stack), as Escape closes them; clearing the host by hand
// would leave the stack holding a sheet that is gone.
const closeAll = () => {
  const host = document.getElementById('bw-dialog');
  for (let i = 0; i < 5 && host.firstElementChild; i++) document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(host.firstElementChild, null, 'every sheet closed');
  for (const toast of document.querySelectorAll('.bw-toast')) toast.remove();
};
// The person types a path, then presses Save with the keyboard (focus is on Save when it fails).
async function typeAndSave({ q, save }) {
  const binary = q('#claude-binary');
  binary.value = 'claude';
  binary.dispatchEvent(new Event('input', { bubbles: true }));
  save.focus();
  save.click();
  await tick();
  return binary;
}

test('a failed save keeps the sheet and the changes, says why and what to do, and gives focus back to Save', async () => {
  handlers['settings.set'] = async () => { throw new Error("Error invoking remote method 'settings:set': Error: The Claude Code path must be absolute"); };
  handlers['settings.setApprovals'] = undefined;
  const view = open();
  await settle();
  const binary = await typeAndSave(view);
  assert.ok(document.body.contains(view.sheet), 'the sheet stays open');
  assert.equal(binary.value, 'claude', 'the typed change is still there');
  assert.equal(view.q('#dirty').hidden, false, '"Unsaved changes" is still shown');
  const line = view.q('#settings-save-error');
  assert.ok(line, 'the footer has a save-error line');
  assert.equal(line.hasAttribute('role'), false, 'not an alert as well: focus on Save reads it once, through its description');
  assert.equal(line.textContent, 'Settings were not saved: The Claude Code path must be absolute. Your changes are still here. Fix that and press Save again, or press Cancel to leave without saving.');
  assert.doesNotMatch(line.textContent, /invoking remote method|Error:|\[/);
  assert.equal(document.activeElement, view.save, 'focus is back on Save, not on the page');
  assert.equal(view.save.disabled, false);
  assert.equal(view.save.textContent, 'Save');
  assert.equal(view.sheet.hasAttribute('aria-busy'), false);
  assert.ok(view.save.getAttribute('aria-describedby')?.split(' ').includes(line.id), 'Save is described by the error, so it is read again on focus');
  assert.equal(document.querySelector('.bw-toast'), null, 'no toast on top of the inline line (it would be read twice)');
  closeAll();
});

test('the next Save clears the line while it works, and a Save that works closes the sheet', async () => {
  let fail = true;
  handlers['settings.set'] = async patch => { if (fail) throw new Error('[store_write] The settings file could not be written.'); return { ...baseSettings(), ...patch }; };
  const view = open();
  await settle();
  await typeAndSave(view);
  const line = view.q('#settings-save-error');
  assert.equal(line.textContent, 'Settings were not saved: The settings file could not be written. Your changes are still here. Fix that and press Save again, or press Cancel to leave without saving.', 'the [code] is not shown');
  fail = false;
  view.save.click();
  assert.equal(line.textContent, '', 'the old reason is gone while saving');
  await tick();
  assert.equal(document.body.contains(view.sheet), false, 'saved: the sheet closes');
  assert.ok(view.changes.some(c => c.preview === false && c.patch.providerBinary?.claude === 'claude'));
  closeAll();
});

test('settings written but the approvals choice refused: says which part was not saved', async () => {
  handlers['settings.set'] = async patch => ({ ...baseSettings(), ...patch });
  handlers['settings.setApprovals'] = async () => { throw new Error("Error invoking remote method 'settings:setApprovals': Error: Choose No approvals or Ask first."); };
  const view = open();
  await settle();
  view.q('#approvals [data-value="ask"]').click();
  view.save.focus();
  view.save.click();
  await tick();
  assert.ok(document.body.contains(view.sheet), 'the sheet stays open');
  assert.equal(view.q('#settings-save-error').textContent, 'Your other settings were saved, but Approvals was not: Choose No approvals or Ask first. Press Save to try again, or Cancel to leave it as it was.');
  assert.equal(document.activeElement, view.save);
  closeAll();
});

// A save the test answers when it likes.
const pending = () => { let settle; const promise = new Promise((resolve, reject) => { settle = { resolve, reject }; }); return { promise, ...settle }; };

test('focus moved to a textarea during a slow save stays there when it fails, and the line is then an alert', async () => {
  const answer = pending();
  handlers['settings.set'] = () => answer.promise;
  handlers['settings.setApprovals'] = undefined;
  const view = open();
  await settle();
  await typeAndSave(view);
  const sheetAreas = [...view.sheet.querySelectorAll('textarea')];
  assert.ok(sheetAreas.length >= 2, 'the Browser pane has its textareas');
  assert.ok(sheetAreas.every(area => area.disabled), 'the sheet\'s textareas are locked while saving, like its inputs');
  // The person tabs out of the sheet to the composer behind it while the save takes its time.
  const composer = document.getElementById('composer');
  composer.focus();
  assert.equal(document.activeElement, composer);
  answer.reject(new Error('[store_write] The settings file could not be written.'));
  await tick();
  assert.equal(document.activeElement, composer, 'focus is not taken back to Save');
  const line = view.q('#settings-save-error');
  assert.equal(line.getAttribute('role'), 'alert', 'focus is not on Save, so the line announces itself');
  assert.match(line.textContent, /^Settings were not saved: The settings file could not be written\./);
  assert.ok(sheetAreas.every(area => !area.disabled), 'the textareas are usable again');
  assert.equal(document.querySelector('.bw-toast'), null);
  composer.blur();
  closeAll();
});

test('Settings opened again during the save shows the same sheet, and its failure lands on that sheet\'s line, not in a toast', async () => {
  const answer = pending();
  handlers['settings.set'] = () => answer.promise;
  handlers['settings.setApprovals'] = undefined;
  const first = open();
  await settle();
  await typeAndSave(first);
  const second = open();
  assert.equal(second.sheet, first.sheet, 'one sheet: opened again, it is reused, not stacked or replaced (dialogs.js reuseDialog)');
  answer.reject(new Error("Error invoking remote method 'settings:set': Error: The Claude Code path must be absolute"));
  await tick();
  assert.equal(document.querySelector('.bw-toast'), null, 'no toast: the sheet is still there to say it');
  assert.match(first.q('#settings-save-error').textContent, /^Settings were not saved: The Claude Code path must be absolute\./);
  closeAll();
});

test('a renderer error after a full save is not blamed on Approvals: the sheet closes and a toast says the window did not refresh', async () => {
  let approvalsCalls = 0;
  handlers['settings.set'] = async patch => ({ ...baseSettings(), ...patch });
  handlers['settings.setApprovals'] = async () => { approvalsCalls++; return baseSettings(); };
  const view = open({ onChange: (patch, preview) => { if (preview === false) throw new Error('applySettings: theme is not a function'); } });
  await settle();
  await typeAndSave(view);
  assert.equal(approvalsCalls, 0, 'Approvals was unchanged, so it was not sent');
  assert.equal(document.body.contains(view.sheet), false, 'saved: the sheet closes');
  const toasts = [...document.querySelectorAll('.bw-toast')].map(t => t.textContent);
  assert.deepEqual(toasts, ['Saved, but the window could not refresh: applySettings: theme is not a function.']);
  assert.ok(toasts.every(t => !/Approvals|press Save|not saved/i.test(t)));
  closeAll();
});

test('390 px: the footer wraps, and the error line takes its own row and breaks long words', () => {
  const css = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../renderer/styles.css'), 'utf8');
  assert.ok(/\.bw-settings-foot\{[^}]*flex-wrap:wrap/.test(css), 'the footer wraps');
  const rule = /\.bw-settings-save-error\{([^}]*)\}/.exec(css)?.[1] || '';
  assert.match(rule, /flex-basis:100%/);
  assert.match(rule, /overflow-wrap:anywhere/);
  assert.ok(/\.bw-settings-save-error:empty\{display:none\}/.test(css), 'an empty line takes no room');
});

test('the reason is plain: no bridge prefix, no "Error:", no [code]; and an empty one still says what to do', async () => {
  const { saveFailureText } = await import('../renderer/src/settings.js');
  assert.equal(saveFailureText(new Error("Error invoking remote method 'settings:set': Error: [local_source refused] Choose a Barkpark folder that exists.")),
    'Settings were not saved: Choose a Barkpark folder that exists. Your changes are still here. Fix that and press Save again, or press Cancel to leave without saving.');
  assert.equal(saveFailureText(new Error('')), 'Settings were not saved: Barkdown did not say why. Your changes are still here. Fix that and press Save again, or press Cancel to leave without saving.');
});
