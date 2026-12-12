// P4 (#7): an open Paper whose note a cloud sync removed shows the removed state a local deletion shows
// (renderer/src/tabs/paper.js `removedBySync`, renderer/src/sync-follow.js). Unsaved words are kept first, as a
// retained draft with their exact text; editing stops; a later sync that brings the note back makes the tab normal.
// The real Paper tab runs in jsdom with a canvas stand-in (as tests/paper-host.test.mjs does); its library reads
// the port-0 local fake the real sync service writes, and its retained drafts go to the real paper-draft store.
// No real or production Barkpark is contacted; no browser or window is opened.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
import { startFakeBarkpark } from './fixtures/sync-barkpark-fake.mjs';
const require = createRequire(import.meta.url);
const { createSyncService } = require('../main/sync-service');
const { createStore } = require('../main/store');
const { createPaperDraftStore } = require('../main/paper-draft-store');

const dom = new JSDOM('<!doctype html><body><div id="bw-toasts"></div><div id="bw-dialog" hidden></div></body>', { url: 'http://localhost', pretendToBeVisual: true });
for (const name of ['window', 'document', 'HTMLElement', 'customElements', 'CustomEvent', 'Node', 'NodeFilter']) globalThis[name] = dom.window[name];
globalThis.requestAnimationFrame = fn => setTimeout(fn, 0);
globalThis.matchMedia = () => ({ matches: false });

// What main.js answers over IPC, for the test that is running: the library is the local fake, drafts the real store.
let library = null;
window.barkdown = {
  paperDrafts: {
    retain: (token, draft) => library.retain(token, draft),
    read: key => Promise.resolve(library.drafts.read(key)),
    markUnsaved: async () => true, unsaved: async () => null, clearUnsaved: async () => true,
  },
  barkpark: {
    get: id => library.get(id),
    applyOps: () => Promise.reject(Object.assign(new Error('not found'), { status: 404 })),
    patchTitle: () => Promise.reject(new Error('not in this test')),
    backlinks: async () => [], history: async () => [], bundle: async () => ({}), onLocalStatus: () => () => {},
  },
  docs: { paperProposals: async () => [], agentEdit: async () => null },
};
// The canvas: what the tab asks of <bp-paper-canvas>. `type()` leaves words on it that have not reached the library.
class Canvas extends HTMLElement {
  pending = false;
  connectedCallback() { this.innerHTML = '<div class="ProseMirror" tabindex="0"></div>'; }
  hasPendingChanges() { return this.pending; }
  recoverySnapshot() { return { mode: 'rich', blocks: structuredClone(this.blocks) }; }
  flushPendingChanges() {}
  acknowledgeOps() { this.pending = false; }
  applyServerBlocks(blocks) { this.blocks = blocks; }
  applyServerBlocksIfIdle(blocks) { if (this.pending) return false; this.blocks = blocks; return true; }
  resolveConflictWithServerBlocks(blocks) { this.blocks = blocks; this.pending = false; }
  discardInflightOps() { return true; }
  type(id, text) { this.blocks = this.blocks.map(b => b.id === id ? { ...b, content: [{ type: 'text', value: text }] } : b); this.pending = true; }
  text() { return this.blocks.map(b => b.content[0].value); }
}
customElements.define('bp-paper-canvas', Canvas);
const { mountPaper } = await import('../renderer/src/tabs/paper.js');
const { state } = await import('../renderer/src/state.js');
const { createSyncFollower } = await import('../renderer/src/sync-follow.js');
state.settings = { barkpark: { writes: true } };

const PROFILE = '99999999-9999-4999-8999-999999999999';
const OWNER = 'c'.repeat(64);
const SECRET = 'cloud-token-removed';
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)); };
const until = async (done, what) => { const end = Date.now() + 3000; while (!done()) { if (Date.now() > end) assert.fail('timed out waiting: ' + what); await new Promise(r => setTimeout(r, 10)); } };
const block = (id, text) => ({ id, _type: 'block', style: 'normal', text });
const encrypt = value => 'enc:' + Buffer.from(value).toString('base64');
const decrypt = value => (value?.startsWith('enc:') ? Buffer.from(value.slice(4), 'base64').toString('utf8') : '');

async function setup(t, { retain } = {}) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'bd-sync-removed-'));
  const cloudServer = await startFakeBarkpark({ workspace: 'acme', project: 'notes', token: SECRET, derive: true });
  const localServer = await startFakeBarkpark({ workspace: 'default', project: 'default', token: 'local-token', projectId: 'local', derive: true });
  const store = createStore(path.join(root, 'profile'));
  const drafts = createPaperDraftStore({ store: createStore(path.join(root, 'drafts')), profileId: PROFILE });
  // The library's integer revision for each `_rev` the local fake gives a note, as main's paper read reports it.
  const revs = new Map();
  library = {
    drafts,
    retain: retain || ((token, draft) => Promise.resolve(drafts.retain(token, draft))),
    async get(id) {
      const doc = localServer.get('note', id);
      if (!doc) throw Object.assign(new Error(`Paper ${id} not found`), { status: 404 });
      if (!revs.has(doc._rev)) revs.set(doc._rev, revs.size + 1);
      return { id, slug: id, title: doc.title, rev: revs.get(doc._rev), binding: 'local-binding', paperOwner: OWNER, recoveryToken: drafts.open({ id, paperOwner: OWNER }),
        blocks: doc.blocks.map(b => ({ id: b.id, type: 'paragraph', content: [{ type: 'text', value: b.text }] })) };
    },
  };
  const localOptions = { server: localServer.url, token: localServer.token, workspace: 'default', project: 'default', dataset: 'production', assertOwned: async () => true };
  let clock = Date.parse('2026-12-12T09:00:00Z');

  // The window: one Paper tab, wired to sync:changed as index.js wires it.
  const host = document.createElement('div'); document.body.append(host);
  const tab = { id: 'tab-alpha', source: 'barkpark', path: ['alpha'], paperOwner: OWNER };
  const opened = [];
  const controller = mountPaper(tab, host, { tabChanged() {}, libraryChanged() {}, userIsEditing() {}, documentChanged() {}, openTarget() {}, openRetainedDrafts: () => opened.push('retained drafts') });
  const controllers = new Map([[tab.id, controller]]);
  const follow = createSyncFollower({ refreshLibrary: async () => {},
    openPapers: () => [...controllers.values()].filter(c => c.type === 'doc' && c.tab.source === 'barkpark').map(c => ({ id: c.tab.path.at(-1), refresh: id => c.refresh?.(id), removed: id => c.removedBySync?.(id) })) });
  const service = createSyncService({
    store: () => store, profileId: () => PROFILE, local: () => localOptions, encrypt, decrypt, now: () => clock,
    onStatus: status => follow(structuredClone(status)),
    runnerOptions: { setTimer: () => ({}), clearTimer: () => {} },
  });
  t.after(async () => { service.stop(); controller.destroy(); host.remove(); await cloudServer.close(); await localServer.close(); fs.rmSync(root, { recursive: true, force: true }); });
  assert.equal((await service.connect({ server: cloudServer.url, workspace: 'acme', project: 'notes', dataset: 'production', token: SECRET })).ok, true);
  await service.runNow();

  const q = s => host.querySelector(s);
  const env = {
    cloudServer, localServer, drafts, controller, opened, q,
    canvas: () => q('bp-paper-canvas'),
    saveState: () => q('#save-state').textContent,
    notice: () => q('#canvas-host .bw-reference-notice')?.textContent || '',
    async run() { clock += 60_001; await service.runNow(); await flush(); },
  };
  // A note both sides hold, open in the tab.
  cloudServer.put('note', 'alpha', { title: 'Alpha', blocks: [block('b1', 'One'), block('b2', 'Two')] });
  await env.run();
  assert.equal(localServer.get('note', 'alpha').blocks[1].text, 'Two');
  controller.navigate();
  await until(() => env.canvas()?.blocks, 'the paper opens');
  assert.deepEqual(env.canvas().text(), ['One', 'Two']);
  return env;
}

test('a note sync removes while its Paper is clean: the tab shows the removed state and cannot be edited', async t => {
  const env = await setup(t);
  env.cloudServer.remove('note', 'alpha');
  await env.run();
  assert.equal(env.localServer.get('note', 'alpha'), null);
  await until(() => env.saveState() === 'Deleted', 'the removed state');
  assert.equal(env.canvas(), null, 'no editor: nothing can be typed into a note that is gone');
  assert.equal(env.q('#title').disabled, true);
  assert.match(env.notice(), /This note was deleted on another device, and sync removed it here\./);
  assert.doesNotMatch(env.notice(), /retained draft/, 'nothing was unsaved, so nothing is claimed kept');
  assert.deepEqual(env.drafts.list(), []);
  assert.equal(env.controller.isDirty(), false);
  assert.equal(env.controller.canClose(), true);
});

test('a note sync removes while its Paper has unsaved words: they are kept as a retained draft, exactly, before the tab shows the removed state', async t => {
  const env = await setup(t);
  env.canvas().type('b2', 'Two, typed here and not saved yet');
  assert.equal(env.controller.isDirty(), true);
  env.cloudServer.remove('note', 'alpha');
  await env.run();
  assert.equal(env.localServer.get('note', 'alpha'), null);
  await until(() => env.saveState() === 'Deleted', 'the removed state');
  assert.equal(env.canvas(), null);
  assert.equal(env.q('#title').disabled, true);
  assert.match(env.notice(), /sync removed it here\. Your unsaved words are kept as a retained draft\./);

  const kept = env.drafts.list();
  assert.equal(kept.length, 1, 'one retained draft');
  const record = env.drafts.read(kept[0].key);
  assert.equal(record.content.documentId, 'alpha');
  assert.equal(record.content.draft.title, 'Alpha');
  assert.deepEqual(record.content.draft.snapshot.blocks.map(b => b.content[0].value), ['One', 'Two, typed here and not saved yet'], 'the exact unsaved text');

  env.q('[data-retained-drafts]').click();
  assert.deepEqual(env.opened, ['retained drafts'], 'the notice opens Retained drafts');
  assert.equal(env.controller.isDirty(), false, 'kept, so the tab may close');
});

test('unsaved words that cannot be kept stay on screen, read-only, and the tab does not close', async t => {
  const env = await setup(t, { retain: () => Promise.reject(new Error('the drafts store is away')) });
  env.canvas().type('b2', 'Two, still only on screen');
  env.cloudServer.remove('note', 'alpha');
  await env.run();
  await until(() => env.q('[data-removed-by-sync]'), 'the removed notice');
  assert.deepEqual(env.canvas().text(), ['One', 'Two, still only on screen'], 'the words stay');
  assert.equal(env.canvas().getAttribute('editable'), 'false', 'editing stops');
  assert.equal(env.q('#title').disabled, true);
  assert.match(env.q('[data-removed-by-sync]').textContent, /could not be kept as a retained draft \(the drafts store is away\)/);
  assert.equal(env.controller.canClose(), false);
});

test('a note sync removed, then brought back by a later sync: the Paper is normal again', async t => {
  const env = await setup(t);
  env.cloudServer.remove('note', 'alpha');
  await env.run();
  await until(() => env.saveState() === 'Deleted', 'the removed state');

  env.cloudServer.put('note', 'alpha', { title: 'Alpha', blocks: [block('b1', 'One'), block('b2', 'Two, back again')] });
  await env.run();
  assert.equal(env.localServer.get('note', 'alpha').blocks[1].text, 'Two, back again');
  await until(() => env.canvas()?.blocks, 'the paper opens again');
  assert.deepEqual(env.canvas().text(), ['One', 'Two, back again']);
  assert.equal(env.canvas().getAttribute('editable'), 'true', 'editable again');
  assert.equal(env.q('#title').disabled, false);
  assert.notEqual(env.saveState(), 'Deleted');
  assert.equal(env.notice(), '');
});

test('a removal heard after the note is back in the library leaves the Paper open', async t => {
  const env = await setup(t);
  // The tab checks the library before it shows anything: a later run may already have brought the note back.
  await env.controller.removedBySync('alpha');
  assert.ok(env.canvas(), 'still open');
  assert.notEqual(env.saveState(), 'Deleted');
});
