// Every text field a Barkpark block can have is compared and shown in the box about someone else's edit, or is listed here as form only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { textFields } from './fixtures/paper-text-fields.mjs';
import { createKnownBlocks, blockWords } from '../renderer/src/paper-conflict.js';
const { text, open } = JSON.parse(fs.readFileSync(new URL('./fixtures/paper-text-fields.json', import.meta.url), 'utf8'));

// Not words anyone writes: field name, or `type.field`, and why.
const FORM = {
  '(every block).id': 'which block it is', '(every block).role': 'how it looks', '(every block).binding.field': 'which field it shows', '(text).marks[].type': 'bold, italic and the like, seen in the Markdown',
  align: 'where it stands', height: 'size', width: 'size', tone: 'colour', variant: 'how it looks', layout: 'how it looks', priority: 'how a button looks', lang: 'colours in the text; a code block shows it in its Markdown', syncKey: 'which tabs follow each other', sport: 'which icon a route has',
  approval_status: 'a state, not words', groupBy: 'how tasks are grouped', codelistId: 'which list the value is from', plugin: 'which list the value is from', refType: 'what kind of document it points to', doc_type: 'what kind of document it points to', 'field-ref.id': 'which block it is',
  'section.layout.grid.gap': 'size', 'section.layout.grid.row': 'size', 'section.layout.relations[].block': 'which block stands where', 'section.layout.frames.compact.pin.by': 'who placed it', 'section.layout.frames.wide.pin.by': 'who placed it',
  'stat.query': 'which tasks are counted',
};
// Fields whose contents Barkpark's list does not describe: the names its reader takes text from, or why there are none.
const OPEN = {
  '(text).marks[].attrs': ['href'], 'api-endpoint.params[]': ['name', 'description'], 'arrayOf.value': [''], 'bar-chart.bars[]': ['label', 'value', 'source'], 'byline.items': ['[]'], 'cards.items[]': ['title', 'text', 'body', 'href'],
  'chart.annotations': ['points[].label', 'refLines[].label'], 'chart.axes': ['x.label', 'y.label'], 'chart.series[]': ['label', 'name'], 'chat-question.questions[]': ['question', 'options[].label', 'options[].description'], 'chat-todo.todos[]': ['content', 'active_form'],
  'chat-tool-diff.input': ['file_path', 'old_string', 'new_string', 'edits[].old_string', 'edits[].new_string'], 'code-tabs.tabs[]': ['label', 'code', 'value'], 'composite.fields[]': ['name', 'label'], 'composite.value': ['anything'], 'criteria-progress.rows[]': ['label'],
  'duel.rows[]': ['label', 'valueA', 'valueB', 'source'], 'field-image.value': ['url'], 'field-reference.value': ['_ref'], 'field-select.options': ['[]', '[].label', '[].value'], 'footnote.notes[]': ['text'], 'form.questions[]': ['question', 'options[]', 'rationale', 'recommendation'],
  'gauge-list.rows[]': ['label', 'value'], 'lineage.nodes[]': ['label', 'source'], 'localizedText.value': ['nb'], 'notes.items[]': ['label', 'text'], 'paper-links.reasons': ['trip'], 'paper-links.refs': ['[]', '[].slug', '[].title', '[].description', '[].reason', '[].eyebrow', '[].meta'],
  'pipeline.nodes[]': ['label', 'detail'], 'questionnaire.questions[]': ['question', 'options[]', 'rationale', 'recommendation'], 'stage.files': ['[]'], 'stat-grid.items[]': ['label', 'value', 'denom', 'unit', 'body', 'source'],
  'table.columns[].label': ['[]', 'text'], 'table.columns[].text': ['[]', 'text'], 'table.head': ['[]', '[].text', '[].content'], 'table.header': ['[]', '[].text', '[].content'], 'table.rows': ['[][]', '[][].text', '[][].content', '[].cells[]', '[].cells[].text'], 'toc.items[]': ['text'], 'video.captions[]': ['label', 'src'],
  'chart.query': 'which tasks are counted', 'heatmap.query': 'which tasks are counted', 'roadmap.query': 'which tasks are shown', 'task-board.query': 'which tasks are shown', 'task-detail.query': 'which tasks are shown', 'task-list.query': 'which tasks are shown', 'task-list.config': 'how it looks',
  'heatmap.cells[]': 'numbers', 'stat.dots': 'numbers', 'gauge-list.snapshot': 'filled in by the library', 'roadmap.snapshot[]': 'filled in by the library', 'task-board.snapshot[]': 'filled in by the library', 'task-detail.task': 'filled in by the library', 'task-list.snapshot[]': 'filled in by the library',
  'section.layout.frames.compact.places': 'which block stands where', 'section.layout.frames.wide.places': 'which block stands where',
};
const join = (path, name) => path + (!name || name.startsWith('[') ? '' : '.') + name;
const formOnly = path => FORM[path] ?? FORM[path.replaceAll('[]', '').split('.').at(-1)] ?? (path.startsWith('stat.query.') ? FORM['stat.query'] : undefined);

// A block that holds `words` in that field only.
function holding(path, words) {
  const [type, ...keys] = path.split('.');
  const fields = keys.reduceRight((inner, key) => ({ [key.replaceAll('[]', '')]: (key.match(/\[\]/g) || []).reduce(list => [list], inner) }), words);
  return { type: type.startsWith('(') ? 'paragraph' : type, ...fields, id: 'n' };
}
function seen(path) {
  const [mine, theirs] = ['Mine', 'By Kim'].map(words => holding(path, words)), known = createKnownBlocks(), ops = [{ op: 'replace-block', id: 'n', block: mine }];
  known.reset({ blocks: [mine] }); known.saved(ops);
  assert.deepEqual(known.shared(ops, [{ ...mine }]), [], path);
  return known.shared(ops, [theirs]).length === 1 && blockWords(theirs).includes('By Kim');
}

test('what someone else wrote is seen and shown in every text field of every kind of block', () => {
  assert.ok(text.length > 100);
  assert.deepEqual(text.filter(path => !formOnly(path) && !seen(path)), [], 'add the field to SAYS in paper-conflict.js, or to FORM here with the reason');
});

test('and in the fields where the list does not say what they hold', () => {
  assert.deepEqual(open.filter(path => !OPEN[path]), [], 'add the field to OPEN with the names of its text fields');
  assert.deepEqual(open.filter(path => Array.isArray(OPEN[path])).flatMap(path => OPEN[path].map(name => join(path, name))).filter(path => !seen(path)), []);
});

test('the two lists here hold nothing that is gone', () => {
  assert.deepEqual(Object.keys(FORM).filter(name => !text.some(path => path === name || path.startsWith(name + '.') || path.replaceAll('[]', '').split('.').at(-1) === name)), []);
  assert.deepEqual(Object.keys(OPEN).filter(path => !open.includes(path)), []);
});

test('a number in a cell counts as words, and one that is the same does not', () => {
  const cells = (...row) => ({ id: 'n', type: 'table', rows: [row] }), known = createKnownBlocks(), ops = [{ op: 'replace-block', id: 'n', block: cells(1, 2) }];
  known.reset({ blocks: [cells(1, 2)] }); known.saved(ops);
  assert.deepEqual(known.shared(ops, [cells(1, 2)]), []);
  assert.equal(known.shared(ops, [cells(1, 99)]).length, 1);
  assert.match(blockWords(cells(1, 99)), /99/);
});

test('a new field in Barkpark’s list is found when the file is made again', () => {
  const list = more => `defmodule Fields do\n  @fields %{\n    # A comment.\n    "note" => %{\n      "text" => :string,${more}\n      "open" => :boolean\n    }\n  }\n\n  def common,\n    do: %{\n      "id" => :string\n    }\n\n  def inline, do: %{"marks" => {:array, :string}}\nend\n`;
  assert.deepEqual(textFields(list('')), { text: ['(every block).id', '(text).marks[]', 'note.text'], open: [] });
  assert.deepEqual(textFields(list('\n      "aside" => {:array, {:object, %{"by" => :scalar}}},')).text, ['(every block).id', '(text).marks[]', 'note.aside[].by', 'note.text']);
  assert.equal(formOnly('note.aside[].by'), undefined);
});

test('the file holds the fields of the Barkpark that is given', { skip: !process.env.BARKPARK_FIELDS && 'BARKPARK_FIELDS is not set' }, () => {
  assert.deepEqual(textFields(fs.readFileSync(process.env.BARKPARK_FIELDS, 'utf8')), { text, open });
});
