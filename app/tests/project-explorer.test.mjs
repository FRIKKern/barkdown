// Project editor › file explorer (renderer/src/tabs/project.js) in jsdom, with the real tab and a stubbed
// window.barkdown whose files.tree / files.read are main's own files.js on realpath-ed temp folders, and whose
// errors cross "the bridge" the way preload sends them ("[CODE] message"; sometimes behind Electron's
// "Error invoking remote method"). A folder that cannot be listed says why and what to do, as an alert, with
// Try again; closing the explorer gives focus to Files; a redraw keeps focus on the same item and keeps the
// folders the person opened; the open file and unsaved files are named to a screen reader.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';

const require = createRequire(import.meta.url);
const files = require('../main/files.js');
const { wireMessage } = require('../shared/error-code.js');

const dom = new JSDOM('<!doctype html><body><div id="host"></div><div id="bw-dialog" hidden></div><div id="bw-toasts"></div></body>', { url: 'http://localhost', pretendToBeVisual: true });
for (const name of ['window', 'Window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'NodeFilter', 'Event', 'KeyboardEvent', 'MouseEvent', 'MutationObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'DOMParser', 'Range', 'Selection']) {
  try { globalThis[name] = dom.window[name]; } catch { Object.defineProperty(globalThis, name, { value: dom.window[name], configurable: true }); }
}
// CodeMirror measures the page; jsdom has no layout, so give it empty rectangles.
const noRects = () => Object.assign([], { item: () => null });
const zeroRect = () => ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 });
dom.window.Range.prototype.getClientRects ??= noRects;
dom.window.Range.prototype.getBoundingClientRect ??= zeroRect;
dom.window.HTMLElement.prototype.scrollIntoView ??= () => {};
// Chromium's focus fixup: a focused element that leaves the document, or is hidden, leaves focus on the page.
// jsdom keeps pointing at it, which would hide exactly the bug this file guards, so read focus as the window does.
const focused = () => { const active = document.activeElement; return active && active.isConnected && !active.closest('[hidden]') ? active : document.body; };

const bridged = (fn, { invoke = false } = {}) => async (...args) => {
  try { return await fn(...args); } catch (error) {
    const message = wireMessage({ code: error.code, message: error.message });
    throw new Error(invoke ? `Error invoking remote method 'files:tree': Error: ${message}` : message);
  }
};
const api = { files: { tree: bridged(root => files.tree(root)), read: bridged((root, rel) => files.read(root, rel)), write: async () => ({}) } };
window.barkdown = api;

const project = await import('../renderer/src/tabs/project.js');
const { mountProject, buffers } = project;
const treeFailureText = (...args) => project.treeFailureText(...args);

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bd-project-explorer-')));
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
let serial = 0;
function folder(layout = { 'README.md': '# hi\n', 'src/app.js': 'export {};\n', 'src/lib/util.js': 'export {};\n', 'docs/guide.md': 'guide\n' }) {
  const root = path.join(scratch, `project-${++serial}`);
  for (const [rel, text] of Object.entries(layout)) { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); }
  return fs.realpathSync(root);
}

const tick = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
function mount(root, tab = {}) {
  const host = document.getElementById('host');
  host.innerHTML = '';
  const t = { id: 'project-' + serial, type: 'project', file: '', treeOpen: true, ...tab };
  const ctx = { folder: () => root, isExpanded: () => false, toggleExpanded() {}, tabChanged() {}, startFolderChat() {}, userIsEditing() {}, dirtyChanged() {}, fileSaved() {} };
  const controller = mountProject(t, host, ctx);
  const q = sel => controller.el.querySelector(sel);
  return { controller, q, tree: () => q('#tree'), tab: t };
}
const visibleText = node => [...node.childNodes].map(n => n.nodeType === 3 ? n.textContent : n.classList?.contains('bw-tree-sr') ? '' : visibleText(n)).join('');

test('a working folder that is gone says why and what to do, as an alert, and Try again lists it once it is back', async t => {
  const root = folder();
  const moved = root + '-moved';
  fs.renameSync(root, moved);
  const view = mount(root);
  t.after(() => view.controller.destroy());
  await tick();
  const error = view.tree().querySelector('.bw-tree-error');
  assert.ok(error, 'the explorer shows an error block, not a bare line');
  assert.equal(error.getAttribute('role'), 'alert', 'a screen reader reads the failure when it appears');
  const text = error.textContent;
  assert.match(text, new RegExp(`${path.basename(root)} is no longer where it was`), 'it names the folder and says what happened');
  assert.match(text, /Put it back and press Try again, or pick another working folder/, 'it says what to do next');
  assert.doesNotMatch(text, /ENOENT|\[|stat '|Error invoking/, 'no raw code, path or bridge text');
  assert.ok(!text.includes(scratch), 'the full path is not shown');
  assert.ok(view.tree().querySelector('[data-act="close-tree"]'), 'the explorer can still be closed from its header');

  // The person presses Try again before the folder is back: still the alert, focus stays on Try again.
  const retry = view.tree().querySelector('[data-act="retry-tree"]');
  retry.focus(); retry.click(); await tick();
  assert.equal(focused().dataset.act, 'retry-tree', 'a failed retry keeps focus on Try again');
  assert.ok(view.tree().querySelector('.bw-tree-error'));

  // The folder is back: Try again lists it, and focus lands in the list instead of on the page.
  fs.renameSync(moved, root);
  view.tree().querySelector('[data-act="retry-tree"]').focus();
  view.tree().querySelector('[data-act="retry-tree"]').click(); await tick();
  assert.equal(view.tree().querySelector('.bw-tree-error'), null);
  assert.ok(view.tree().querySelector('[data-file="README.md"]'), 'the files are listed after Try again');
  assert.ok(view.tree().contains(focused()) && focused() !== document.body, `focus stays in the explorer, not on ${focused().tagName}`);
});

test('the same failure behind Electron\'s "Error invoking remote method" text reads the same', async t => {
  const root = path.join(scratch, 'never-there');
  api.files.tree = bridged(r => files.tree(r), { invoke: true });
  t.after(() => { api.files.tree = bridged(r => files.tree(r)); });
  const view = mount(root);
  t.after(() => view.controller.destroy());
  await tick();
  const text = view.tree().querySelector('.bw-tree-error')?.textContent || view.tree().textContent;
  assert.match(text, /never-there is no longer where it was/);
  assert.doesNotMatch(text, /Error invoking|ENOENT/);
});

test('treeFailureText: denied access, a working folder that is a file, any other reason, and none', () => {
  assert.equal(treeFailureText(new Error("[EACCES] EACCES: permission denied, scandir '/Users/me/locked'"), '/Users/me/locked'),
    "Barkdown is not allowed to read locked. Allow it in your computer's privacy or file settings, then press Try again.");
  assert.match(treeFailureText(new Error('Working folder is not a directory: /Users/me/notes.md'), '/Users/me/notes.md'), /^notes\.md is no longer where it was/);
  assert.equal(treeFailureText(new Error("Error invoking remote method 'files:tree': Error: [EIO] EIO: i/o error."), '/Volumes/disk/project/'),
    'The files in project could not be listed: EIO: i/o error. Press Try again.');
  assert.equal(treeFailureText(new Error(''), '/Users/me/project'), 'The files in project could not be listed: Barkdown did not say why. Press Try again.');
  // Any other reason that carries a path shows its last part only.
  assert.equal(treeFailureText(new Error("[ELOOP] ELOOP: too many symbolic links encountered, stat '/Volumes/disk/project'"), '/Volumes/disk/project'),
    "The files in project could not be listed: ELOOP: too many symbolic links encountered, stat 'project'. Press Try again.");
  assert.match(treeFailureText(new Error("[ENOENT] ENOENT: no such file or directory, stat '/Volumes/usb/project'"), '/Volumes/usb/project'), /or it is on a drive that is not connected/);
});

test('a redraw while the person types in the editor (a save, an open, an agent refresh) leaves focus in the editor', async t => {
  const view = mount(folder(), { file: 'README.md' });
  t.after(() => view.controller.destroy());
  await tick();
  view.controller.focus(); await tick();
  assert.ok(focused().closest('.cm-editor'), `focus starts in the editor, not on ${focused().tagName}`);
  await view.controller.refresh('docs/guide.md'); await tick();
  assert.ok(focused().closest('.cm-editor'), `the redraw keeps focus in the editor, not on ${focused().tagName}`);
});

test('Try again whose listing answers after the person moved away leaves focus where they put it', async t => {
  const root = folder();
  const moved = root + '-moved';
  fs.renameSync(root, moved);
  const view = mount(root);
  t.after(() => view.controller.destroy());
  await tick();
  fs.renameSync(moved, root);
  const real = api.files.tree;
  let release;
  api.files.tree = (...args) => new Promise(resolve => { release = () => resolve(real(...args)); });
  t.after(() => { api.files.tree = real; });
  const retry = view.tree().querySelector('[data-act="retry-tree"]');
  retry.focus(); retry.click(); await tick();
  const outside = document.createElement('button');
  outside.textContent = 'elsewhere';
  document.body.append(outside);
  t.after(() => outside.remove());
  outside.focus();
  release(); await tick();
  assert.ok(view.tree().querySelector('[data-file="README.md"]'), 'the files are listed');
  assert.equal(focused(), outside, `focus stays where the person put it, not on ${focused().tagName}`);
});

test('closing the explorer gives focus to Files, not to the page', async t => {
  const view = mount(folder());
  t.after(() => view.controller.destroy());
  await tick();
  const close = view.tree().querySelector('[data-act="close-tree"]');
  close.focus(); close.click();
  assert.equal(view.tree().hidden, true);
  assert.equal(focused(), view.q('[data-act="tree"]'), 'focus moves to the Files button that opens it again');
  assert.equal(view.q('[data-act="tree"]').getAttribute('aria-expanded'), 'false');
});

// Folders are found by their visible name, the way the person sees them.
const folderNamed = (tree, trail) => trail.split('/').reduce((scope, name) => scope && [...scope.querySelectorAll(':scope > details')].find(d => d.querySelector(':scope > summary')?.textContent === name), tree);

test('opening a file from the explorer keeps focus on it, and the open file is announced as current', async t => {
  const view = mount(folder());
  t.after(() => { view.controller.destroy(); buffers.clear(); });
  await tick();
  const button = view.tree().querySelector('[data-file="src/lib/util.js"]');
  button.focus(); button.click(); await tick();
  const again = view.tree().querySelector('[data-file="src/lib/util.js"]');
  assert.notEqual(again, button, 'the explorer was redrawn after the file opened');
  assert.equal(focused(), again, `focus is on the same file after the redraw, not on ${focused().tagName}`);
  assert.equal(again.getAttribute('aria-current'), 'true', 'the open file is announced as current');
  assert.equal(view.tree().querySelectorAll('[aria-current]').length, 1);

  // A focused folder heading keeps focus too when the explorer redraws (as after every save).
  folderNamed(view.tree(), 'src').querySelector(':scope > summary').focus();
  await view.controller.refresh('README.md'); await tick();
  assert.equal(focused(), folderNamed(view.tree(), 'src').querySelector(':scope > summary'));
});

test('folders the person opened or closed stay that way when the explorer redraws', async t => {
  const view = mount(folder());
  t.after(() => buffers.clear());
  await tick();
  // docs is a top-level folder (drawn open); the person closes it and opens src/lib by hand.
  folderNamed(view.tree(), 'docs').open = false;
  folderNamed(view.tree(), 'src/lib').open = true;
  view.tree().querySelector('[data-file="README.md"]').click(); await tick();
  assert.equal(folderNamed(view.tree(), 'docs').open, false, 'a folder the person closed stays closed');
  assert.equal(folderNamed(view.tree(), 'src/lib').open, true, 'a folder the person opened stays open');
  view.controller.destroy();
  // Another working folder starts afresh: top-level folders open, deeper ones closed.
  const second = mount(folder());
  t.after(() => second.controller.destroy());
  await tick();
  assert.equal(folderNamed(second.tree(), 'docs').open, true);
  assert.equal(folderNamed(second.tree(), 'src/lib').open, false);
});

test('an unsaved file is named as unsaved to a screen reader; the dot is hidden from it', async t => {
  const root = folder();
  buffers.set(`${root}::README.md`, { draft: 'changed', saved: '# hi\n', mtime: 0, selection: 0, scroll: 0 });
  const view = mount(root);
  t.after(() => { view.controller.destroy(); buffers.clear(); });
  await tick();
  const readme = view.tree().querySelector('[data-file="README.md"]');
  assert.equal(readme.querySelector('.dirty')?.getAttribute('aria-hidden'), 'true');
  assert.equal(readme.textContent, 'README.md●, unsaved');
  assert.equal(visibleText(readme), 'README.md●');
  assert.equal(view.tree().querySelector('[data-file="docs/guide.md"]').textContent, 'guide.md');
});
