// A tab whose note could not be opened has no editor and nothing unsaved. It must not keep Restart now from starting
// (main/update-ready.js asks the window: settle, then check). Real Paper host over a controlled transport.
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
const dom = new JSDOM('<!doctype html><body><div id="bw-toasts"></div><div id="bw-dialog" hidden></div></body>', { url: 'http://localhost', pretendToBeVisual: true });
for (const name of ['window','document','HTMLElement','customElements','CustomEvent','Node','NodeFilter']) globalThis[name] = dom.window[name];
globalThis.requestAnimationFrame = fn => setTimeout(fn, 0);
globalThis.matchMedia = () => ({ matches: false });
let transport;
window.barkdown = {
  paperDrafts: { retain: (...args) => transport.retain(...args), read: (...args) => transport.readDraft ? transport.readDraft(...args) : Promise.reject(new Error('Profile is preparing')), markUnsaved: (...args) => transport.markUnsaved?.(...args), unsaved: (...args) => Promise.resolve(transport.unsaved?.(...args) ?? null), clearUnsaved: (...args) => Promise.resolve(transport.clearUnsaved?.(...args) ?? true) },
  barkpark: { get: (...args) => transport.get(...args), applyOps: (...args) => transport.applyOps(...args), patchTitle: (...args) => transport.patchTitle(...args), backlinks: async () => [], history: () => transport.history?.() || Promise.resolve([]), bundle: () => transport.bundle?.() || Promise.resolve({}), onLocalStatus: () => () => {} },
  docs: { paperProposals: id => transport.proposals?.(id) || Promise.resolve([]), agentEdit: async () => null, resolvePaperProposal: (...args) => transport.resolveProposal(...args) },
};
class Canvas extends HTMLElement {
  pending = false; acknowledgements = []; echoes = [];
  connectedCallback() {
    this.innerHTML = '<div class="ProseMirror" tabindex="0"></div>';
    if (transport.imageReady) {
      const image = document.createElement('img'); Object.defineProperty(image, 'complete', { value: false });
      if (transport.lazyImage) image.loading = 'lazy';
      image.decode = () => transport.imageReady; this.querySelector('.ProseMirror').append(image);
    }
  }
  hasPendingChanges() { return this.pending; }
  recoverySnapshot() { return this.snapshot || { mode: 'rich', blocks: this.blocks }; }
  flushPendingChanges() { this.flushed = true; }
  acknowledgeOps(seq) { this.acknowledgements.push(seq); this.pending = false; this.onAck?.(); }
  applyServerBlocks(blocks) { this.echoes.push(blocks); this.blocks = blocks; }
  applyServerBlocksIfIdle(blocks) { if (this.rejectExternal) return false; this.applyServerBlocks(blocks); return true; }
  resolveConflictWithServerBlocks(blocks) { this.blocks=blocks;this.pending=false; }
  discardInflightOps() { return true; }
  emit(seq = 1) { this.pending = true; this.dispatchEvent(new CustomEvent('bp-canvas-ops', { detail: { seq, ops: [{ op: 'patch-block', id: this.blocks[0].id, patch: { text: 'edited' } }] } })); }
}
customElements.define('bp-paper-canvas', Canvas);
const { mountPaper } = await import('../renderer/src/tabs/paper.js');
const { state } = await import('../renderer/src/state.js');
state.settings = { barkpark: { writes: true } };
const tick = () => new Promise(resolve => setTimeout(resolve, 5));
const deferred = () => { let resolve, reject; const promise = new Promise((a,b) => { resolve=a; reject=b; }); return { promise, resolve, reject }; };
const paper = (id, rev = 1) => ({ id, slug: id, title: id, rev, binding: 'connection-A', blocks: [{ id: id + '-p', type: 'paragraph', content: [{ type: 'text', value: id }] }] });
const mount = (tabState = {}) => {
  const host = document.createElement('div'); document.body.append(host);
  const tab = { id: 'test', source: 'barkpark', path: ['A'], ...tabState };
  const changes = [], opened = [];
  const controller = mountPaper(tab, host, { tabChanged() {}, libraryChanged() {}, userIsEditing() {}, documentChanged: d => changes.push(d.id), openTarget: target => opened.push(target) });
  return { host, tab, changes, opened, controller, canvas: () => host.querySelector('bp-paper-canvas'), close() { controller.destroy(); host.remove(); } };
};
const { installProfilePreparation } = await import('../renderer/src/profile-preparation.js');
transport = { get: async () => { throw new Error('This note was not found.'); } };
const m = mount(); await tick(); await tick();
assert.match(m.host.textContent, /This note was not found\./);
assert.equal(m.controller.isDirty(), false);
const settled = await m.controller.settle(); assert.ok(!settled || settled.saved === true, JSON.stringify(settled));
state.loaded = true; state.profileId = 'P'; state.generation = 'g';
let request; const root = document.createElement('div'); document.body.append(root);
const controllers = new Map([['t', m.controller]]);
installProfilePreparation({ api: { preparation: { onRequest: fn => { request = fn; }, saveView: async () => {}, retain: async () => ({}) } }, root, state, controllers, serialise: () => ({ chats: {} }), savePositions() {}, dirtyCount: () => 0 });
const check = () => request({ id: '1', profileId: 'P', generation: 'g', method: 'check' });
assert.equal(await check(), true); assert.equal(Boolean(root.inert), false, 'the window is not held');
controllers.set('u', { isDirty: () => true }); await assert.rejects(check(), /not saved|Save them/);
console.log('A tab without an editor does not stop Restart now; an unsaved one does.'); process.exit(0);
