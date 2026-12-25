// The real Paper tab and the vendored editor in jsdom, over the real main/barkpark.js and main/paper-connection.js and a
// small library held in memory behind `fetch`; no server, browser or window. `lab.library` is the note as it is saved.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { JSDOM } from 'jsdom';
const require = createRequire(import.meta.url);
const barkpark = require('../../main/barkpark.js'), { createPaperConnection } = require('../../main/paper-connection.js'), { createUnsavedWords } = require('../../main/paper-unsaved.js'), paperView = require('../../main/paper-view.js'), { wireMessage } = require('../../shared/error-code.js');

const dom = new JSDOM('<!doctype html><body><div id="bw-toasts"></div><div id="bw-dialog" hidden></div></body>', { url: 'http://localhost/', pretendToBeVisual: true }), { window } = dom;
for (const name of ['customElements', 'CustomEvent', 'document', 'DOMParser', 'Element', 'Event', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'KeyboardEvent', 'MouseEvent', 'MutationObserver', 'Node', 'NodeFilter', 'Selection', 'Text', 'Range', 'DocumentFragment', 'SVGElement', 'ShadowRoot']) if (window[name]) globalThis[name] = window[name];
globalThis.window = window;
export const copied = [];
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'node', platform: 'MacIntel', vendor: '', maxTouchPoints: 0, clipboard: { writeText: async text => { copied.push(text); } } } });
for (const name of ['getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) globalThis[name] = window[name].bind(window);
globalThis.matchMedia = window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
window.Range.prototype.getClientRects = () => [];
window.Range.prototype.getBoundingClientRect = () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 });
document.elementFromPoint ||= () => null;
window.BP_PAPER_EDITOR_NO_INJECT = true;
vm.runInThisContext(fs.readFileSync(new URL('../../renderer/vendor/bp-paper-editor.bundle.js', import.meta.url), 'utf8'));

export const realFetch = globalThis.fetch;
// The library is one of three, as Barkpark is, and refuses a save as that one does: one that checks what a save was made on, by
// a proof of the blocks; the same read through a CLI from before 1.26.36 (`textOnly`), which gives a proof of the text; and one
// that gives that proof too and looks at nothing but the number (`older`).
// A read that failed on the way (main/paper-view.js `failedRead`) has a mode and no proof, and stays as it is.
// `unsaved` and `draft`: the marker and the kept words this tab finds. `kept` and `marks`: what it kept itself. `gate`: a save waits for it.
export const lab = { library: null, older: false, textOnly: false, cli: false, row: {}, tasks: 0, unsaved: null, draft: null, kept: [], marks: [], gate: null };
// What lies on disk: the kept words by key, and the markers under the real rules (main/paper-unsaved.js).
const disk = { drafts: {}, file: null, held: null }, slot = name => (name === 'paper-held.json' ? 'held' : 'file');
const retain = words => { const key = String(Object.keys(disk.drafts).length + 1).padStart(64, '0'); disk.drafts[key] = structuredClone(words); return { key }; };
const onDisk = createUnsavedWords({ retain: ({ draft }) => retain(draft), store: { readJson: name => structuredClone(disk[slot(name)]), writeJson: (name, value) => { disk[slot(name)] = structuredClone(value); } }, profileId: 'p', readDraft: key => ({ key, retainedAt: '2026-11-18T23:00:00.000Z', content: { documentId: 'trip', draft: disk.drafts[key] } }) });
// The window is loaded anew, or the app starts again: nothing of what ran before is left but the disk.
let run = 1; const restart = () => { run++; };
export { disk, restart };
let connection;
// A save through the CLI (main/barkpark.js `cliApplyOps`), as its run.go answers: `request_failed` when there was no answer, and
// otherwise what the server said, without the status that older ones leave out. `lab.cli`. `lab.row`: more of what a read gives, such as whether the note is a draft.
const throughCli = async (_config, slug, ops, ifRev, view) => {
  const said = (code, message) => Object.assign(new Error(message), { code });
  const result = await paperView.send(slug, ops, ifRev, view, async body => {
    let answer, text; try { answer = await fetch('https://library.invalid/papers/' + slug + '/ops', { method: 'POST', body: JSON.stringify(body) }); text = await answer.text(); } catch { throw said('request_failed', 'request failed: Post "https://library.invalid": EOF'); }
    let data = null; try { data = JSON.parse(text); } catch {}
    if (answer.ok) return data ?? { raw: text };
    const error = said(data?.error?.code, data?.error?.message || text || 'HTTP ' + answer.status); if (error.code === 'precondition_failed') error.status = 412; throw error;
  });
  return { ok: true, rev: result.rev, opCount: result.op_count, view: await paperView.savedView(slug, result, async () => null, view) };
};
const json = (status, data) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
// What Barkpark fills in when it gives the blocks with their proof: the tasks of a list that asks for
// them, in place of the question (task_resolver.ex). `lab.tasks`: how often a task has changed, which gives the note no new number.
const NUMBERS = { chart: n => ({ series: [{ label: 'count', points: [n] }] }), stat: (n, block) => ({ value: n, ...(block.query.over ? { spark: [1, n] } : {}) }), heatmap: n => ({ cells: [[n]], max: n, rowLabels: ['row ' + n], colLabels: ['column ' + n] }) };
const filled = blocks => blocks.map(block => { if (!block?.query) return block; const { query: _query, ...rest } = block, n = lab.tasks; if (NUMBERS[block.type]) return { ...rest, ...NUMBERS[block.type](n, block) }; return { ...rest, snapshot: [{ id: 'task', title: 'A task', status: lab.tasks % 2 ? 'done' : 'open', changes: lab.tasks }] }; });
globalThis.fetch = async (url, { method = 'GET', body } = {}) => {
  const { pathname } = new URL(url);
  if (method === 'GET' && lab.library.readFails) return json(503, {});
  const checks = !lab.older, native = checks && !lab.textOnly, { rev, title, blocks } = lab.library;
  const proof = kind => crypto.createHash('sha256').update(JSON.stringify([kind, rev, title, kind === 'blocks' ? filled(blocks) : blocks])).digest('hex');
  if (method === 'GET' && pathname.endsWith('/v1/data/doc/production/paper/trip')) {
    const proven = native && new URL(url).searchParams.get('bpmlView') === 'blocks', answer = json(200, { result: { _id: 'trip', _type: 'paper', _rev: 'row-' + proof('row'), title, rev, blocks: proven ? filled(blocks) : blocks, ...lab.row } });
    if (proven) { answer.headers.set('x-paper-rev', String(rev)); answer.headers.set('x-bpml-view', proof('blocks')); }
    return answer;
  }
  if (method === 'GET' && pathname.endsWith('/papers/trip/source')) return blocks.some(block => block.type === 'image') ? json(422, { error: { code: 'bpml_unprintable', message: 'a picture' } }) : new Response('', { headers: { 'x-paper-rev': String(rev), 'x-bpml-view': proof('text') } });
  if (method !== 'POST' || !pathname.endsWith('/papers/trip/ops')) return json(404, {});
  if (lab.gate) await lab.gate;
  const { ops, ifRev, bpmlView } = JSON.parse(body), now = lab.library, refuse = message => json(412, { error: { code: 'precondition_failed', message } });
  if (ifRev !== now.rev) return refuse('the note is newer');
  if (checks) {
    const proofs = ['blocks', 'text'].map(kind => crypto.createHash('sha256').update(JSON.stringify([kind, now.rev, now.title, kind === 'blocks' ? filled(now.blocks) : now.blocks])).digest('hex'));
    if (bpmlView ? !proofs.includes(bpmlView) : ops.some(op => ['patch-block', 'replace-block', 'remove-block'].includes(op.op))) return refuse(bpmlView ? 'the proof is of another version' : 'a change needs a proof');
    // What the read did not show, the question, may not be changed or taken away (write_wall.ex).
    if (ops.some(op => ['patch-block', 'replace-block', 'remove-block'].includes(op.op) && now.blocks.some(block => block.id === op.id && block.query))) return json(422, { error: { code: 'bpml_unshown', message: 'the question is not shown' } });
  }
  // A block that is not there is refused, and nothing of the save is taken (block_ops.ex).
  const known = new Set(JSON.stringify(now.blocks).match(/"id":"[^"]*"/g)?.map(found => found.slice(6, -1)));
  for (const op of ops) { const id = op.id ?? op.afterId; if (id && !known.has(id)) return json(422, { error: { code: 'block_not_found', message: 'no block ' + id } }); if (op.block?.id) known.add(op.block.id); }
  lab.library.ops.push(...ops);
  // An op finds its block at any depth.
  const at = (value, id, change) => (Array.isArray(value) ? value.flatMap(item => (item?.id === id ? change(item) : [at(item, id, change)]))
    : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, at(item, id, change)])) : value);
  for (const op of ops) {
    if (op.op === 'replace-block') lab.library.blocks = at(lab.library.blocks, op.id, () => [op.block]);
    else if (op.op === 'patch-block') lab.library.blocks = at(lab.library.blocks, op.id, block => [{ ...block, ...op.patch }]);
    else if (op.op === 'insert-after') lab.library.blocks = at(lab.library.blocks, op.afterId, block => [block, op.block]);
    else if (op.op === 'move-block') { const list = lab.library.blocks.filter(block => block.id !== op.id), block = lab.library.blocks.find(item => item.id === op.id); list.splice(op.after == null ? 0 : list.findIndex(item => item.id === op.after) + 1, 0, block); lab.library.blocks = list; }
    else if (op.op === 'append-block') lab.library.blocks = [...lab.library.blocks, op.block];
    else if (op.op === 'remove-block') lab.library.blocks = at(lab.library.blocks, op.id, () => []);
    else throw new Error('Unexpected op ' + op.op);
  }
  lab.library.rev++;
  return json(200, { ok: true, slug: 'trip', rev: lab.library.rev, op_count: ops.length });
};
window.barkdown = {
  paperDrafts: { retain: async (_token, words) => { lab.kept.push(structuredClone(words)); return retain(words); }, hold: async input => onDisk.hold({ ...structuredClone(input), run }), letGo: async input => onDisk.letGo(input), read: async key => lab.draft ?? { content: { draft: structuredClone(disk.drafts[key]) } }, markUnsaved: async mark => { lab.marks.push(mark); return onDisk.mark({ ...mark, run }); }, unsaved: async input => (lab.unsaved ? [lab.unsaved] : onDisk.find({ ...input, run })), clearUnsaved: async input => { lab.unsaved = null; return onDisk.clear(input); } },
  barkpark: {
    get: async (id, binding, _owner, rebind, shown, light) => { const r = await connection.read(binding, c => barkpark.getPaper(c, id, { light }), false, { rebind, shown }); if (lab.cli) r.value.view.cli = true; return { ...r.value, binding: r.binding, recoveryToken: 'token' }; },
    // Only the message crosses the bridge, with the code in it (shared/error-code.js).
    applyOps: async (slug, ops, ifRev, binding) => { try { return await connection.save({ binding, slug, ifRev }, (c, view) => (lab.cli ? throughCli : barkpark.applyOps)(c, slug, ops, ifRev, view)); } catch (error) { throw new Error(wireMessage(error)); } },
    patchTitle: async (_id, title) => { if (lab.gate) await lab.gate; if (lab.noTitle) throw new Error('no answer'); lab.library.title = title; },
    backlinks: async () => [], history: async () => [], bundle: async () => ({}), onLocalStatus: () => () => {} },
  docs: { paperProposals: async () => [], agentEdit: async () => null },
};
const { mountPaper } = await import('../../renderer/src/tabs/paper.js');
const { state } = await import('../../renderer/src/state.js');
state.settings = { barkpark: { writes: true } };

export const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
// Without `blocks`: the window is loaded anew, and the note opened as it is now, with what lies on disk. `beside`: a second
// tab in the window that stands, beside the ones that are open.
export async function open(t, blocks, { beside = false } = {}) {
  if (!blocks && !beside) restart();
  if (blocks) { Object.assign(lab, { kept: [], marks: [], gate: null }); Object.assign(disk, { drafts: {}, file: null, held: null }); lab.library = { rev: 1, title: 'Trip', blocks: structuredClone(blocks), ops: [] }; }
  if (blocks || !connection) connection = createPaperConnection({ config: () => ({ enabled: true, token: 't', workspace: 'default', project: 'default', server: 'https://library.invalid', dataset: 'production', writes: true }), cliScope: async () => [] });
  const host = document.createElement('div'); document.body.append(host);
  const controller = mountPaper({ id: 't', source: 'barkpark', path: ['trip'] }, host, { tabChanged() {}, libraryChanged() {}, userIsEditing() {}, documentChanged() {}, openTarget() {} });
  // What a closing tab still sends or keeps is done before the next test begins.
  t.after(() => { controller.destroy(); return wait(40).then(() => { host.remove(); lab.unsaved = lab.draft = null; lab.tasks = 0; lab.older = lab.textOnly = lab.cli = false; lab.row = {}; }); });
  await wait(60);
  const editor = () => host.querySelector('bp-paper-canvas')._editor;
  const area = (n = 0) => host.querySelectorAll('textarea.bp-canvas-code-area')[n];
  const field = (input, value) => { input.focus(); input.value = value; for (const type of ['input', 'change', 'blur']) input.dispatchEvent(new window.Event(type, { bubbles: true })); };
  const save = async () => { await wait(20); host.querySelector('bp-paper-canvas').flushPendingChanges(); await wait(120); };
  return { told: () => host.querySelector('[data-unsaved-words]')?.textContent ?? null, host, controller, editor, area, field, save, lang: () => host.querySelector('input.bp-canvas-code-lang'), other: () => [...host.querySelectorAll('.bw-other-code')].map(n => n.textContent) };
}
