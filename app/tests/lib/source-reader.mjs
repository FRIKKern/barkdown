// Runs apart from the test (source-guard.test.mjs), which stops it when one text takes too long: a reader that never comes back
// cannot be stopped from within. Each text is written out before it is read. `way`: how it gets into the vendored editor.
import fs from 'node:fs';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';
import { guardSource } from '../../renderer/src/source-guard.js';
const { texts, guard, way, edit } = JSON.parse(fs.readFileSync(0, 'utf8')), say = value => fs.writeSync(1, JSON.stringify(value) + '\n');
const dom = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/', pretendToBeVisual: true }), { window } = dom;
for (const name of ['customElements', 'CustomEvent', 'document', 'DOMParser', 'Element', 'Event', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'KeyboardEvent', 'MouseEvent', 'MutationObserver', 'Node', 'NodeFilter', 'Selection', 'Text', 'Range', 'DocumentFragment', 'SVGElement', 'ShadowRoot']) if (window[name]) globalThis[name] = window[name];
globalThis.window = window;
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'node', platform: 'MacIntel', vendor: '', maxTouchPoints: 0 } });
for (const name of ['getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) globalThis[name] = window[name].bind(window);
globalThis.matchMedia = window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
window.Range.prototype.getClientRects = () => [];
window.Range.prototype.getBoundingClientRect = () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 });
document.elementFromPoint ||= () => null;
window.BP_PAPER_EDITOR_NO_INJECT = true;
vm.runInThisContext(fs.readFileSync(new URL('../../renderer/vendor/bp-paper-editor.bundle.js', import.meta.url), 'utf8'));
if (guard) { guardSource(customElements.get('bp-paper-canvas')); guardSource(customElements.get('bp-paper-canvas')); }
const wait = ms => new Promise(resolve => setTimeout(resolve, ms)), strip = blocks => JSON.parse(JSON.stringify(blocks, (key, value) => (key === 'id' ? undefined : value)));
for (const text of texts) {
  const canvas = document.createElement('bp-paper-canvas');
  canvas.setAttribute('editable', 'true'); canvas.blocks = [{ id: 'p1', type: 'paragraph', content: [{ type: 'text', value: 'one' }] }]; document.body.append(canvas); await wait(0);
  say({ text });
  if (way === 'open') { // a note that is stored with `text` in a quote, a callout, a paragraph and a code block, and its source is looked at
    const run = [{ type: 'text', value: text }], stored = [{ id: 'q', type: 'blockquote', content: run }, { id: 'c', type: 'callout', tone: 'note', content: run }, { id: 'p', type: 'paragraph', content: run }, { id: 'k', type: 'code', value: text }, { id: 'z', type: 'paragraph', content: [{ type: 'text', value: 'last' }] }];
    const ops = []; canvas.addEventListener('bp-canvas-ops', event => ops.push(...event.detail.ops)); canvas.blocks = stored; await wait(0);
    const before = canvas.recoverySnapshot().blocks; canvas.toggleSourceMode(); await wait(0); const pending = canvas.hasPendingChanges();
    if (edit) canvas._sourceEl.value = canvas._sourceEl.value.replace('last', 'last WORD');
    canvas.toggleSourceMode(); await wait(700); say({ pending, ops, before, after: canvas.recoverySnapshot().blocks });
  } else if (way === 'paste') {
    canvas._pasteMarkdown(canvas._editor.view, { clipboardData: { getData: type => (type === 'text/plain' ? text : '') }, preventDefault() {} });
    say({ blocks: strip(canvas.recoverySnapshot().blocks) });
  } else {
    canvas.toggleSourceMode(); const area = canvas.querySelector('textarea.bp-canvas-source'); area.value = text; const written = area.value;
    const read = canvas.recoverySnapshot(), kept = read.raw_source === written && area.value === written;
    canvas.toggleSourceMode(); say({ kept, blocks: strip(read.blocks ?? null), left: strip(canvas.recoverySnapshot().blocks ?? null) });
  }
  canvas.remove();
}
process.exit(0);
