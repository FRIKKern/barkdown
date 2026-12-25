// Words kept when a tab closes, and put back later. The vendored editor cannot give every field back as it was: a picture
// field's address becomes `[object Object]`, a list of files one line. The real tab and editor (lib/paper-tab.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { lab, open, wait } from './lib/paper-tab.mjs';
import { putBack } from '../renderer/src/paper-conflict.js';

const t = value => [{ type: 'text', value }], p = (id, value) => ({ id, type: 'paragraph', content: t(value) });
// One or more of every kind of block, with the fields other tools write as well.
const KINDS = {
  heading: { level: 2, text: 'Head' }, headingc: { type: 'heading', level: 2, content: t('Head') }, paragraph: { content: [...t('A '), { type: 'link', href: 'https://a.no', children: t('ln') }, { type: 'wikilink', target: 'x', alias: 'al', children: t('al') }, { type: 'tag', name: 'tg' }, { type: 'blockref', target: 'pp', anchor: 'anc' }, { type: 'valueref', target: 'task-1', field: 'title', fallback: 'fb' }, { type: 'code', value: 'cd' }, { type: 'strong', children: t('bo') }] },
  list: { items: [t('one'), t('two')] }, listn: { type: 'list', items: [{ content: t('one'), children: [{ id: 'l2', type: 'list', items: [t('inner')] }] }] }, task: { type: 'list', task: true, items: [{ content: t('do'), checked: true }, { content: t('do2'), checked: false }] }, ordered: { type: 'list', ordered: true, start: 3, items: [t('a')] },
  blockquote: { content: t('Quote'), cite: 'Kim' }, quoteattr: { type: 'blockquote', content: t('Quote'), attribution: 'Kim' }, quoteboth: { type: 'blockquote', content: t('Quote'), attribution: 'Kim', cite: 'Book' }, quotetext: { type: 'blockquote', text: 'Quote' },
  callout: { title: 'T', tone: 'info', content: t('Body') }, callouttext: { type: 'callout', title: 'T', text: 'Body' }, calloutcol: { type: 'callout', title: 'T', content: t('Body'), collapsible: true, collapsed: true }, calloutslots: { type: 'callout', title: 'T', slots: { body: [p('cb', 'Slot body')] } },
  note: { label: 'Lab', lead: 'Lead', text: 'Body' }, notec: { type: 'note', label: 'L', content: t('Body') }, code: { value: 'a()', lang: 'js' }, codecode: { type: 'code', code: 'a()', language: 'js' }, divider: {},
  table: { head: ['A', 'B'], rows: [['1', '2'], [t('x'), 'y']] }, tablenum: { type: 'table', head: ['A'], rows: [[1], [0], [true]] }, tablecols: { type: 'table', columns: [{ key: 'a', label: 'A' }], rows: [['x']] }, tablecells: { type: 'table', rows: [{ cells: [{ text: 'x' }] }] },
  image: { src: 'https://a.no/x.png', alt: 'Alt', caption: 'Cap', width: 100 }, figure: { caption: 'Cap', child: { id: 'fi', type: 'image', src: 'https://a.no/x.png', alt: 'Alt' } }, diagram: { source: 'graph TD', caption: 'Cap' }, equation: { tex: 'x^2', display: true },
  embed: { target: 'tgt' }, sheet: { ref: 'rf', tab: 1 }, action: { label: 'Go', href: 'https://a.no', priority: 'primary' }, diff: { diff: '+a', file: 'f.js', lang: 'js' }, terminal: { title: 'T', footer: 'F', live: true, blocks: [p('tb', 'out')] }, filetree: { text: 'a/b', legend: 'leg' },
  section: { title: 'Sec', variant: 'wide', blocks: [p('sb', 'In sec')] }, expandable: { summary: 'Sum', open: true, blocks: [p('eb', 'In exp')] }, tabs: { tabs: [{ label: 'One', blocks: [p('t1', 'In tab')] }] }, steps: { steps: [{ title: 'St', blocks: [p('s1', 'In step')] }] }, columns: { columns: [[p('c1', 'L')], [p('c2', 'R')]] },
  card: { tone: 'info', span: 2, slots: { title: [p('ct', 'CT')], body: [p('cbb', 'CB')], action: [{ id: 'ca', type: 'action', label: 'Go', href: '/x' }] } }, cardold: { type: 'card', title: 'CT', content: t('CB') }, cards: { items: [{ title: 'a', text: 'b', href: '/x' }] },
  stage: { kind: 'Build', title: 'St', detail: 'Det', source: 'src', files: ['a.js'] }, eyebrow: { text: 'Eye' }, byline: { items: ['A', 'B'] }, bylinet: { type: 'byline', text: 'By me' }, ingress: { content: t('Ing') }, pullquote: { content: t('PQ') },
  stat: { label: 'L', value: 5, denom: 10, unit: '%', body: 'bd', source: 's', max: 10, dots: { on: 1, of: 3 }, spark: [1, 2] }, stats: { items: [{ label: 'L', value: '5', unit: '%', max: 4, dots: { on: 1, of: 3 } }] }, 'stat-grid': { items: [{ label: 'L', value: '5' }] }, chart: { kind: 'line', caption: 'Cap', series: [{ label: 'S', points: [{ x: 1, y: 2 }], data: [1, 2] }], axes: { x: { label: 'X', min: 0 } } }, 'bar-chart': { bars: [{ label: 'a', value: 3 }], max: 5 }, heatmap: { cells: [[1, 2]], rowLabels: ['r'], colLabels: ['c'] }, 'gauge-list': { title: 'T', rows: [{ label: 'a', value: 3, max: 9 }] },
  duel: { legendA: 'A', legendB: 'B', rows: [{ label: 'r', valueA: 1, valueB: 2, a: 1, b: 2 }] }, 'criteria-progress': { detail: 'd', rows: [{ label: 'a', done: 1, total: 3 }] }, pipeline: { nodes: [{ label: 'a', detail: 'b' }] }, lineage: { nodes: [{ label: 'a', source: 'b', id: 'n1', parents: ['n0'] }] }, notes: { items: [{ label: 'a', text: 'b' }] }, footnote: { notes: [{ id: 'f1', text: 'b' }] }, roadmap: { start: '2026-01-01', end: '2026-02-01', today: '2026-01-10', scale: ['x'] },
  route: { caption: 'Cap', distance: '3', duration: '2', elevation: '1', polyline: 'zz', sport: 'run' }, video: { src: '/v.mp4', poster: '/p.png', captions: [{ label: 'nb', src: '/c.vtt', lang: 'nb' }] }, asciicast: { src: '/a', caption: 'c', poster: 'p', rows: 3 }, 'code-tabs': { tabs: [{ label: 'a', code: 'x', lang: 'js' }] }, toc: { items: [{ text: 'a', href: '#a', level: 2 }] }, 'api-endpoint': { method: 'GET', path: '/x', params: [{ name: 'a', type: 'string', required: true, description: 'd' }] }, 'paper-links': { title: 'T', description: 'D', refs: ['a', { slug: 'b', title: 'c' }], reasons: { a: 'why' } }, 'task-list': { title: 'T', query: { status: 'open' }, snapshot: [{ id: 't1', title: 'x', status: 'open' }] },
  'field-string': { label: 'L', value: 'v' }, 'field-text': { label: 'L', value: 'v' }, 'field-number': { label: 'L', value: 5, unit: 'kg' }, 'field-boolean': { label: 'L', value: true }, 'field-select': { label: 'L', value: 'a', options: ['a', 'b'] }, 'field-datetime': { label: 'L', value: '2026-01-01' }, 'field-color': { label: 'L', value: '#fff' }, 'field-slug': { label: 'L', value: 'x' }, 'field-image': { label: 'L', value: { url: '/x', asset: { _ref: 'img-1' } } }, 'field-reference': { label: 'L', refType: 'post', value: { _ref: 'r' } }, codelist: { label: 'L', codelistId: 'c', value: 3 }, localizedText: { label: 'L', languages: ['nb'], value: { nb: 'a' } }, composite: { label: 'L', fields: [{ name: 'a' }], value: { a: 'b' } }, arrayOf: { label: 'L', value: ['a'] }, form: { questions: [{ id: 'q1', question: 'Q', options: ['a'], answer: 'a' }] }, questionnaire: { questions: [{ id: 'q1', question: 'Q', options: [{ label: 'a', value: 'b' }] }] }, 'chat-todo': { todos: [{ content: 'a', status: 'done' }] }, 'master-ref': { master: 'm', version: '1' }, 'unknown-x': { foo: 'bar', text: 'x' },
};
const all = Object.entries(KINDS).map(([name, form], i) => ({ id: 'n' + i, type: name, ...form }));
const blockOf = name => all[Object.keys(KINDS).indexOf(name)];
const note = (...blocks) => [p('first', 'Start'), ...blocks, p('last', 'End')];
const canvasOf = env => env.host.querySelector('bp-paper-canvas');
const write = (env, find, words) => { const e = env.editor(); let at = null; e.state.doc.descendants((n, pos) => { if (at === null && n.isText && n.text.includes(find)) at = pos + n.text.indexOf(find) + find.length; }); assert.notEqual(at, null, find); e.view.dispatch(e.state.tr.insertText(words, at)); };
const set = (env, type, key, value) => { const e = env.editor(); let at = null; e.state.doc.descendants((n, pos) => { if (at === null && n.type.name === type) at = pos; }); assert.notEqual(at, null, type); e.view.dispatch(e.state.tr.setNodeAttribute(at, key, value)); };
const title = (env, value, leave) => { const field = env.host.querySelector('#title'); field.value = value; for (const type of ['input', ...(leave ? ['change'] : [])]) field.dispatchEvent(new window.Event(type, { bubbles: true })); };

// The first paragraph is being saved; `change` happens meanwhile, and then the tab closes.
async function closeDuringSave(t, blocks, change = () => {}) {
  const env = await open(t, blocks); let go; lab.gate = new Promise(resolve => { go = resolve; });
  write(env, 'Start', ' one'); await wait(20); canvasOf(env).flushPendingChanges(); await wait(20);
  change(env); env.controller.destroy(); go(); await wait(100);
  assert.equal(lab.library.blocks[0].content[0].value, 'Start one');
  return lab.marks.length;
}
const toasts = () => document.querySelector('#bw-toasts').textContent;
// A later opening, with what that tab kept.
async function restore(t, blocks, snapshot, draft = {}) {
  document.querySelector('#bw-toasts').textContent = '';
  lab.unsaved = { key: 'a'.repeat(64), rev: 1, at: 0 }; lab.draft = { content: { draft: { ...draft, snapshot: { mode: 'rich', blocks: snapshot } } } };
  const env = await open(t, blocks), button = env.host.querySelector('[data-act="restore"]');
  button.click(); button.click(); await wait(200);
  assert.deepEqual(lab.library.ops.length > 0, true, toasts());
  return lab.library.blocks.map(({ id, ...block }) => block);
}
const plain = blocks => blocks.map(({ id, ...block }) => block);

test('a tab that closes while everything in it is being saved says nothing about lost words, whatever the note holds', async t => {
  assert.equal(await closeDuringSave(t, note(...all)), 0);
});

test('a new paragraph and more in a list, written just before the tab closes, are saved, and nothing is kept', async t => {
  const env = await open(t, note(blockOf('list'))), e = env.editor(); let at = null;
  e.state.doc.descendants((n, pos) => { if (n.isText && n.text === 'Start') at = pos + n.nodeSize; });
  e.commands.setTextSelection(at); e.commands.splitBlock(); e.commands.insertContent('NEW'); write(env, 'one', ' more');
  env.controller.destroy(); await wait(100);
  assert.match(JSON.stringify(lab.library.blocks), /NEW.*one more/);
  assert.equal(lab.marks.length, 0);
});

const CHANGES = {
  'a source is removed': ['blockquote', 'blockquote', 'cite', ''], 'a source under its other name is removed': ['quoteattr', 'blockquote', 'cite', ''], 'the words for a picture are removed': ['image', 'bpImage', 'alt', ''],
  'a picture gets another width': ['image', 'bpImage', 'width', 40], 'a callout gets another colour': ['callout', 'callout', 'tone', 'warning'], 'a list of files is changed': ['stage', 'bpStage', 'files', 'b.js'], 'a label beside a picture address is changed': ['field-image', 'bpField', 'label', 'New'],
};
for (const [what, [name, type, key, value]] of Object.entries(CHANGES)) test(`${what} during a save, then the tab closes: it is kept`, async t => {
  assert.equal(await closeDuringSave(t, note(blockOf(name)), env => set(env, type, key, value)), 1);
});

test('a list that asks for its tasks cannot be taken out and put in again on a Barkpark that checks: said, nothing is changed, and the words are kept', async t => {
  const blocks = note(blockOf('paragraph'), { id: 'live', type: 'task-list', query: { status: 'open' } }), env = await open(t, blocks); write(env, 'Start', ' again'); const { blocks: words } = canvasOf(env).recoverySnapshot(); env.controller.destroy(); await wait(60);
  await assert.rejects(restore(t, blocks, words), /hidden content/); assert.deepEqual(lab.library.blocks, blocks); assert.ok(lab.unsaved);
});
test('words put back into a note leave every other block as it was', async t => {
  lab.older = true; const blocks = note(...all); let env = await open(t, blocks);
  write(env, 'Start', ' again'); const { blocks: words } = canvasOf(env).recoverySnapshot(); env.controller.destroy(); await wait(60);
  const saved = await restore(t, blocks, words);
  assert.equal(saved[0].content[0].value, 'Start again');
  assert.deepEqual(saved.slice(1), plain(blocks).slice(1));
  assert.match(toasts(), /The kept words are back/); assert.deepEqual([lab.unsaved, lab.marks], [null, []]);
});

test('putting words back keeps what the editor has no form for, also in a block with other words', async t => {
  const reference = blockOf('field-reference'), picture = blockOf('field-image'), stage = blockOf('stage'), callout = blockOf('calloutslots'), byline = blockOf('bylinet');
  const blocks = note(picture, reference, { ...stage, files: ['a.js', 'b.js'] }, callout, byline, { id: 'tabs', type: 'tabs', tabs: [{ label: 'One', blocks: [{ ...picture, id: 'inner' }] }] });
  let env = await open(t, blocks);
  set(env, 'bpField', 'label', 'New'); set(env, 'bpStage', 'title', 'New'); set(env, 'bpStage', 'files', 'other.js'); set(env, 'callout', 'title', 'New');
  const { blocks: words } = canvasOf(env).recoverySnapshot(); env.controller.destroy(); await wait(60);
  const saved = await restore(t, blocks, words);
  assert.ok(!JSON.stringify(saved).includes('[object Object]'));
  assert.deepEqual([saved[1].label, saved[1].value], ['New', picture.value]);
  assert.deepEqual(saved[2].value, reference.value);
  assert.deepEqual([saved[3].title, saved[3].files], ['New', ['a.js', 'b.js']]);
  assert.deepEqual([saved[4].title, saved[4].slots], ['New', callout.slots]);
  assert.equal(saved[5].text, 'By me');
  assert.deepEqual(saved[6], plain(blocks)[6]);
  // The changed list of files is not in the note: that is said, and the words can still be found.
  assert.match(toasts(), /Not everything could be put back\. Still missing from the note: a list of files\./); assert.doesNotMatch(toasts(), /words are back/);
  assert.deepEqual(lab.marks.map(m => [m.key, m.blocks]), [['a'.repeat(64), undefined]]);
  lab.unsaved = lab.draft = null; assert.match((await open(t)).told(), /Words were not saved/, 'and the next opening says so again');
});

test('text written in a box that keeps its text in slots, and a title, are named when they are not put back', async t => {
  const blocks = note(blockOf('calloutslots')); const env = await open(t, blocks);
  write(env, 'Slot body', ' and more'); const { blocks: words } = canvasOf(env).recoverySnapshot(); env.controller.destroy(); await wait(60);
  await restore(t, blocks, words, { title: 'Trip to the north' });
  assert.match(toasts(), /Still missing from the note: text in a box, the title\./);
  assert.equal(lab.marks.length, 1);
});

// Markdown source: the editor behind it does not hold the words until the tab takes them in.
for (const [when, busy] of [['while the note is saved', true], ['and nothing else is on its way', false]]) for (const written of [true, false])
  test(`Markdown source ${written ? 'written in' : 'open'} ${when}, then the tab closes: ${written ? 'the words are saved or kept' : 'nothing is kept'}`, async t => {
    const env = await open(t, note()), canvas = canvasOf(env); let go; lab.gate = new Promise(resolve => { go = resolve; });
    if (busy) { write(env, 'Start', ' one'); await wait(20); canvas.flushPendingChanges(); await wait(20); }
    canvas.toggleSourceMode(); await wait(20);
    const area = env.host.querySelector('textarea.bp-canvas-source'); assert.ok(area);
    if (written) { area.value += '\n\nLAST WORDS'; area.dispatchEvent(new window.Event('input', { bubbles: true })); }
    env.controller.destroy(); go(); await wait(150);
    const saved = JSON.stringify(lab.library.blocks).includes('LAST WORDS');
    assert.deepEqual([saved, lab.marks.length], [written && !busy, written && busy ? 1 : 0]);
    if (written && busy) assert.match(lab.kept.at(-1).snapshot.raw_source, /LAST WORDS/);
  });

test('a block that is gone from the note comes back without the value the editor lost', () => {
  assert.deepEqual(putBack([{ id: 'x', type: 'field-image', label: 'L', value: '[object Object]' }], [], []), [{ id: 'x', type: 'field-image', label: 'L', value: undefined }]);
});

for (const [when, busy, leave, fails, marks] of [['while the text is saved', true, false, false, 1], ['and nothing else', false, false, false, 1], ['and left while the text is saved', true, true, false, 0], ['and left', false, true, false, 0], ['and left, but it cannot be saved', false, true, true, 1], ['and left while the text is saved, but it cannot be saved', true, true, true, 1]])
  test(`a title written ${when}, then the tab closes: ${marks ? 'it is kept' : 'it is saved, and nothing is kept'}`, async t => {
    const env = await open(t, note()); let go; lab.gate = new Promise(resolve => { go = resolve; }); lab.noTitle = fails; t.after(() => { lab.noTitle = false; });
    if (busy) { write(env, 'Start', ' one'); await wait(20); canvasOf(env).flushPendingChanges(); await wait(20); }
    title(env, 'Trip to the north', leave); env.controller.destroy(); go(); await wait(100);
    assert.deepEqual([lab.marks.length, lab.kept.at(-1)?.title, lab.library.title], marks ? [1, 'Trip to the north', 'Trip'] : [0, undefined, 'Trip to the north']);
  });
