import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs'; import path from 'node:path';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { tempFolder } from './lib/temp-folder.mjs';

// Import the real renderer helper and pane in a DOM; no Electron, browser or input window is needed.
const dom = new JSDOM('<body><div id="host"></div><div id="bw-toasts"></div><div id="bw-dialog" hidden></div></body>', { pretendToBeVisual: true });
const barkdown = {};
dom.window.barkdown = barkdown;
globalThis.window = dom.window; globalThis.document = dom.window.document;
// CodeMirror reaches these as globals while it measures; jsdom keeps them on its window.
for (const name of ['Window', 'Node', 'HTMLElement', 'MutationObserver', 'getComputedStyle']) globalThis[name] ??= dom.window[name];
// jsdom has no layout; CodeMirror measures text ranges, which here are empty.
dom.window.Range.prototype.getClientRects = () => [];
dom.window.Range.prototype.getBoundingClientRect = () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 });
const { buffers, dirtyCount, followDisk, mountProject } = await import('../renderer/src/tabs/project.js');
const first = 'C:/fixture/first', second = 'C:/fixture/second';
try {
  buffers.set(`${first}::note.md`, { saved: 'first saved', draft: 'first unsaved' });
  buffers.set(`${first}::clean.md`, { saved: 'unchanged', draft: 'unchanged' });
  buffers.set(`${second}::note.md`, { saved: 'second saved', draft: 'second unsaved' });
  buffers.set(`${first}-other::note.md`, { saved: 'other saved', draft: 'other unsaved' });
  assert.equal(dirtyCount(), 3, 'profile switch must count dirty buffers in every folder');
  assert.equal(dirtyCount(first), 1, 'tab-specific checks retain their exact folder boundary');
  assert.equal(dirtyCount(second), 1);
  assert.equal(dirtyCount('C:/fixture/missing'), 0);
  const before = structuredClone([...buffers]);
  dirtyCount(); dirtyCount(first);
  assert.deepEqual([...buffers], before, 'checking cannot save, discard or rewrite a draft');
  buffers.get(`${first}::note.md`).saved = 'first unsaved';
  assert.equal(dirtyCount(first), 0);
  assert.equal(dirtyCount(), 2, 'saving one folder must not unblock another dirty folder');
  buffers.clear();
  assert.equal(dirtyCount(), 0);
  console.log('PASS global and exact-root project buffer counts preserve unsaved text without mutation');
} finally { buffers.clear(); }

// A file can change on disk while its buffer is kept: an agent, another editor or git. Without unsaved edits the
// buffer follows the disk; with unsaved edits it keeps them, says so once, and nothing is ever written for it.
test('followDisk: a clean buffer follows the disk, a dirty one keeps its edits and reports each change once', () => {
  const clean = { saved: 'old', draft: 'old', mtime: 1 };
  assert.equal(followDisk(clean, { text: 'new', mtime: 2 }), 'reloaded');
  assert.deepEqual([clean.saved, clean.draft, clean.mtime], ['new', 'new', 2]);
  const dirty = { saved: 'old', draft: 'mine', mtime: 1 };
  assert.equal(followDisk(dirty, { text: 'theirs', mtime: 2 }), 'changed');
  assert.deepEqual([dirty.saved, dirty.draft, dirty.mtime], ['old', 'mine', 1], 'unsaved edits stay and Save still checks the old mtime');
  assert.equal(followDisk(dirty, { text: 'theirs', mtime: 2 }), 'known', 'the same change is not news twice');
  assert.equal(followDisk(dirty, { text: 'again', mtime: 3 }), 'changed', 'a later change is news again');
  assert.equal(followDisk(dirty, { text: 'old', mtime: 4 }), 'same', 'back to the saved text: nothing to report');
  assert.equal(dirty.mtime, 4); assert.equal(dirty.disk, null); assert.equal(dirty.draft, 'mine');
  assert.equal(followDisk({ saved: 'a', draft: 'a', mtime: 1 }, { missing: true }), 'gone');
  const kept = { saved: 'a', draft: 'b', mtime: 1 };
  assert.equal(followDisk(kept, { missing: true }), 'changed'); assert.equal(kept.disk.missing, true); assert.equal(kept.draft, 'b');
  const saving = { saved: 'a', draft: 'a', mtime: 1, saving: true };
  assert.equal(followDisk(saving, { text: 'b', mtime: 2 }), 'changed', 'a buffer being saved is never replaced');
  assert.equal(saving.draft, 'a');
});

const require = createRequire(import.meta.url), files = require('../main/files');
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
function mount(root, file) {
  const writes = [], editing = [], reads = [];
  barkdown.files = {
    tree: async () => ({ name: 'Fixture', children: [] }),
    read: async (r, f) => { reads.push(f); return files.read(r, f); },
    write: async (r, f, text, mtime) => { writes.push({ f, text, mtime }); return files.write(r, f, text, mtime); },
  };
  const host = document.querySelector('#host'); host.innerHTML = '';
  const tab = { file };
  const pane = mountProject(tab, host, { folder: () => root, tabChanged() {}, isExpanded: () => false, startFolderChat() {}, toggleExpanded() {}, userIsEditing: () => editing.push(1), dirtyChanged() {}, fileSaved() {} });
  const q = s => pane.el.querySelector(s);
  const messages = [];
  new dom.window.MutationObserver(() => messages.push(q('#status').textContent)).observe(q('#status'), { childList: true, characterData: true, subtree: true });
  return { pane, q, writes, editing, reads, messages, shown: () => q('.cm-content')?.textContent ?? null };
}
const settle = async () => { for (let i = 0; i < 20; i++) await tick(); };
// Every write gets a later mtime, so an mtime check sees each change even within one millisecond.
let clock = Date.now() / 1000;
const write = (root, f, text) => { const file = path.join(root, f); fs.writeFileSync(file, text); clock += 5; fs.utimesSync(file, clock, clock); };

test('reopening a kept clean buffer shows the file as it is on disk now', async () => {
  const root = tempFolder('bd-project-disk-');
  try {
    write(root, 'a.md', 'first version'); write(root, 'b.md', 'other file');
    const t = mount(root, 'a.md'); await settle();
    assert.equal(t.shown(), 'first version');
    await t.pane.openFile('b.md'); await settle();
    write(root, 'a.md', 'agent version');
    t.messages.length = 0;
    await t.pane.openFile('a.md'); await settle();
    assert.equal(t.shown(), 'agent version', 'a kept buffer must not show text older than the file');
    assert.equal(buffers.get(`${root}::a.md`).saved, 'agent version');
    assert.equal(t.q('#status').textContent, 'a.md changed on disk · reloaded');
    assert.equal(t.q('#disk-notice').hidden, true, 'nothing unsaved: no notice to settle');
    assert.deepEqual(t.writes, []); assert.deepEqual(t.editing, [], 'a disk reload is not the person editing');
    t.pane.destroy();
  } finally { buffers.clear(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('an agent change to the open file reloads it in place when nothing is unsaved', async () => {
  const root = tempFolder('bd-project-disk-');
  try {
    write(root, 'a.md', 'first version');
    const t = mount(root, 'a.md'); await settle();
    write(root, 'a.md', 'agent version');
    await t.pane.refresh('a.md'); await settle();
    assert.equal(t.shown(), 'agent version');
    assert.equal(t.q('#status').textContent, 'a.md changed on disk · reloaded');
    assert.equal(t.pane.isDirty(), false);
    assert.deepEqual(t.editing, [], 'a reload in place is not the person editing, so agent follow is not paused');
    // Another editor changed it while Barkdown was in the background: coming back checks the open file.
    write(root, 'a.md', 'editor version');
    window.dispatchEvent(new window.Event('focus')); await settle();
    assert.equal(t.shown(), 'editor version');
    t.pane.destroy();
    write(root, 'a.md', 'after close');
    const before = t.reads.length;
    window.dispatchEvent(new window.Event('focus')); await settle();
    assert.equal(t.reads.length, before, 'a closed pane no longer reads on window focus');
    assert.equal(buffers.get(`${root}::a.md`).saved, 'editor version', 'a closed pane stops following the window');
  } finally { buffers.clear(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('unsaved edits survive a disk change: one notice, one message, and only the person chooses', async () => {
  const root = tempFolder('bd-project-disk-');
  try {
    write(root, 'a.md', 'base');
    const key = `${root}::a.md`;
    const t = mount(root, 'a.md'); await settle();
    // The person's unsaved edit, as the editor keeps it.
    Object.assign(buffers.get(key), { draft: 'my words' });
    await t.pane.openFile('a.md'); await settle();
    assert.equal(t.shown(), 'my words');
    write(root, 'a.md', 'agent words');
    t.messages.length = 0;
    await t.pane.refresh('a.md'); await settle();
    assert.equal(t.shown(), 'my words', 'unsaved edits are never replaced by a disk change');
    assert.equal(t.q('#disk-notice').hidden, false);
    assert.match(t.q('#disk-notice-text').textContent, /^a\.md changed on disk\. Your unsaved edits are still here/);
    assert.equal(t.q('#disk-notice').getAttribute('role'), 'group');
    assert.equal(t.q('#disk-notice').hasAttribute('aria-live'), false, 'the status line speaks; the notice does not repeat it');
    assert.deepEqual(t.messages, ['a.md changed on disk · your edits are kept']);
    await t.pane.refresh('a.md'); window.dispatchEvent(new window.Event('focus')); await settle();
    assert.deepEqual(t.messages, ['a.md changed on disk · your edits are kept'], 'the same change is announced once');

    // Keep my edits: the notice goes, focus is not dropped on the page, and Save still asks before overwriting.
    t.q('[data-act="keep-mine"]').focus();
    t.q('[data-act="keep-mine"]').click(); await settle();
    assert.equal(t.q('#disk-notice').hidden, true);
    assert.ok(t.q('.cm-editor').contains(document.activeElement), 'focus moves to the editor, not the page, when the notice goes');
    await t.pane.refresh('a.md'); await settle();
    assert.equal(t.q('#disk-notice').hidden, true, 'a dismissed change does not come back');
    const saving = t.q('[data-act="save"]').onclick(); await settle();
    const ask = document.querySelector('#bw-dialog [role="alertdialog"]');
    assert.ok(ask, 'Save must ask before replacing the changed file');
    ask.querySelector('[data-cancel]').click(); await saving; await settle();
    assert.equal(fs.readFileSync(path.join(root, 'a.md'), 'utf8'), 'agent words', 'a refused overwrite writes nothing');
    assert.equal(t.writes.length, 1); assert.equal(t.writes[0].text, 'my words');
    assert.equal(t.q('#disk-notice').hidden, false, 'after a refused save the disk version is offered again');

    // Load disk version: asks, reads the disk now, writes nothing.
    write(root, 'a.md', 'agent words, later');
    const loading = t.q('[data-act="load-disk"]').onclick(); await settle();
    document.querySelector('#bw-dialog [data-ok]').click(); await loading; await settle();
    assert.equal(t.shown(), 'agent words, later');
    assert.equal(t.pane.isDirty(), false);
    assert.equal(t.q('#disk-notice').hidden, true);
    assert.equal(t.q('#status').textContent, 'Loaded the disk version of a.md');
    assert.equal(t.writes.length, 1, 'loading the disk version never writes');
    assert.equal(fs.readFileSync(path.join(root, 'a.md'), 'utf8'), 'agent words, later');
    t.pane.destroy();
  } finally { buffers.clear(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('a file removed from disk: a clean buffer says unavailable, unsaved edits stay with a notice', async () => {
  const root = tempFolder('bd-project-disk-');
  try {
    write(root, 'a.md', 'base'); write(root, 'b.md', 'other');
    const t = mount(root, 'a.md'); await settle();
    fs.rmSync(path.join(root, 'a.md'));
    await t.pane.refresh('a.md'); await settle();
    assert.equal(t.shown(), null, 'a removed clean file is not shown as if it were there');
    assert.equal(buffers.has(`${root}::a.md`), false);
    assert.match(t.q('#empty').textContent, /no longer available/);
    write(root, 'a.md', 'base');
    await t.pane.refresh('a.md'); await settle();
    assert.equal(t.shown(), 'base', 'the file coming back opens it');
    Object.assign(buffers.get(`${root}::a.md`), { draft: 'my words' });
    await t.pane.openFile('a.md'); await settle();
    fs.rmSync(path.join(root, 'a.md'));
    await t.pane.refresh('a.md'); await settle();
    assert.equal(t.shown(), 'my words');
    assert.equal(t.q('#disk-notice').hidden, false);
    assert.equal(t.q('[data-act="load-disk"]').hidden, true, 'there is no disk version to load');
    assert.match(t.q('#disk-notice-text').textContent, /was removed from disk/);
    assert.equal(fs.existsSync(path.join(root, 'a.md')), false, 'nothing recreates the file without Save');
    t.pane.destroy();
  } finally { buffers.clear(); fs.rmSync(root, { recursive: true, force: true }); }
});
