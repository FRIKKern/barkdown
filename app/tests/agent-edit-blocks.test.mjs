// An assistant's edit over blocks Markdown cannot hold: refused before anything is sent, with the blocks named.
// Real adapter and HTTP; only the server is replaced.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startFakeBarkpark } from './fixtures/sync-barkpark-fake.mjs';
import { tempFolder } from './lib/temp-folder.mjs';
const require = createRequire(import.meta.url);
const barkpark = require('../main/barkpark');
const { createStore } = require('../main/store');
const { createDocuments } = require('../main/documents');
const { createAgentEdits } = require('../main/agent-edits');
const { markdownHolds, markdownLoss } = require('../shared/markdown-holds');
const { createReadings } = require('../main/agent-readings');
const { markdownToBlocks } = require('../shared/portabledoc');

const t = value => ({ type: 'text', value });
const para = (id, value) => ({ id, type: 'paragraph', content: [t(value)] });
const title = { id: 'tpl-title', type: 'heading', level: 1, role: 'title', locked: true, text: 'Trip' };
const picture = { id: 'pic', type: 'image', src: '/media/files/map.png', alt: 'The route' };
// What Markdown cannot hold, each with something a person would miss.
const RICH = {
  image: picture,
  callout: { type: 'callout', tone: 'warning', title: 'Remember', content: [t('the pass')] },
  expandable: { type: 'expandable', summary: 'More', blocks: [para('in', 'hidden words')] },
  equation: { type: 'equation', tex: 'E=mc^2' },
  figure: { type: 'figure', caption: 'The figure', child: picture },
  diagram: { type: 'diagram', source: 'graph TD; A-->B' },
  columns: { type: 'columns', columns: [[para('l', 'left')], [para('r', 'right')]] },
  'a paragraph under a list item': { type: 'list', items: [{ content: [t('outer')], children: [para('u', 'under it')] }] },
  'a table without a header': { type: 'table', rows: [[[t('a')], [t('b')]]] },
  'a quote with its author': { type: 'blockquote', content: [t('Words')], attribution: 'Kari' },
  'a formula in a paragraph': { type: 'paragraph', content: [t('So '), { type: 'math', tex: 'a^2' }] },
};

async function note(context, blocks) {
  const server = await startFakeBarkpark({ dataset: 'library' });
  context.after(() => server.close());
  server.blockProof = true;
  const { workspace, project, dataset, token } = server;
  const config = { enabled: true, writes: true, server: server.url, workspace, project, dataset, token };
  server.put('paper', 'note', { title: 'Trip', blocks });
  const store = createStore(tempFolder('bd-agent-blocks-')), edits = createAgentEdits({ store, documents: createDocuments(store, { seed: false }) });
  const row = () => server.get('paper', 'note').blocks;
  const edit = async input => { const paper = await barkpark.getPaper(config, 'note'); return edits.apply({ id: 'bp:note', summary: 'x', baseRev: paper.rev, view: paper.view, seen: paper.blocks, ...input }, config); };
  // As agent.js and mcp-server.js do it: one reading, then edits on the numbers in it.
  const readings = createReadings(), read = async () => { const paper = await barkpark.getPaper(config, 'note'); readings.read('bp:note', paper); return barkpark.readablePaper(paper); };
  const next = async (input, method = 'apply') => { const saved = await edits[method]({ id: 'bp:note', summary: 'x', ...input, ...readings.of('bp:note') }, config); readings.saved('bp:note', saved); return saved; };
  return { server, config, edits, edit, read, next, row, writes: () => server.requests.filter(r => r.method === 'POST').length };
}

for (const [name, block] of Object.entries(RICH)) test('an assistant cannot delete ' + name + ' by rewriting the note or the block', async context => {
  const blocks = [title, para('a', 'We leave on Friday.'), { ...block, id: 'rich' }];
  const f = await note(context, blocks);
  for (const input of [{ mode: 'replace', markdown: `We leave on Saturday.\n\n<!-- ${block.type} block -->` }, { mode: 'replace_block', blockIndex: 2, markdown: 'Other words' }]) {
    await assert.rejects(f.edit(input), error => {
      assert.equal(error.status, 409, 'answered, not uncertain');
      assert.match(error.message, /^Nothing was changed\./);
      assert.ok(error.message.includes(`[2] ${block.type}`), error.message);
      assert.match(error.message, /replace_block.*append/);
      return true;
    });
  }
  assert.equal(f.writes(), 0, 'nothing is sent');
  assert.deepEqual(f.row(), blocks);
  assert.equal(f.edits.latest('bp:note', f.config), null, 'no receipt says it was saved');
  await f.edit({ mode: 'replace_block', blockIndex: 1, markdown: 'We leave on Saturday.' });
  await f.edit({ mode: 'append', markdown: 'Bring boots.' });
  assert.deepEqual(f.row()[2], blocks[2], 'the text around it can still be edited');
  assert.deepEqual([f.row()[1], f.row()[3]].map(b => b.content), [[t('We leave on Saturday.')], [t('Bring boots.')]]);
});

test('every block that would be lost is named, with its index', async context => {
  const f = await note(context, [title, picture, para('a', 'x'), { ...RICH.callout, id: 'c' }]);
  await assert.rejects(f.edit({ mode: 'replace', markdown: 'y' }), /\[1\] image, \[3\] callout\./);
});

test('a note Markdown can hold is still rewritten, and Undo brings every block back', async context => {
  const blocks = [title, { id: 'h', type: 'heading', level: 2, text: 'Plan' }, para('a', 'x'),
    { id: 'l', type: 'list', task: true, items: [{ content: [t('tent')], checked: true }, [t('stove')], 'boots'] },
    { id: 'q', type: 'blockquote', content: [t('Go '), { type: 'strong', children: [t('slow')] }, t('\nand far')] },
    { id: 'k', type: 'code', lang: 'js', value: 'const a = `|*`;\n' }, { id: 'd', type: 'divider' },
    { id: 't', type: 'table', head: [[t('Day')], [t('a | b')]], rows: [[[t('Mon')], [{ type: 'code', value: '1' }]]] },
    { id: 'w', type: 'paragraph', content: [{ type: 'link', href: 'https://example.org', children: [t('site')] }, { type: 'wikilink', target: 'List', docId: 'x', children: [t('the list')] }, { type: 'tag', name: 'trip' }] }, { id: 'e', type: 'paragraph', content: [] }];
  const f = await note(context, blocks);
  const saved = await f.edit({ mode: 'replace', markdown: 'y' });
  assert.deepEqual(f.row().map(b => b.type), ['heading', 'paragraph']);
  await f.edits.undo('bp:note', saved.id, f.config);
  assert.deepEqual(f.row(), blocks);
});

test('an assistant reads and rewrites a list with lists in it, and Undo brings it back', async context => {
  const nested = { id: 'l', type: 'list', items: [{ content: [t('Pack')], children: [{ type: 'list', task: true, items: [{ content: [t('tent')], checked: true }, { content: [t('stove')], checked: false }] }] }, [t('Go')]] };
  const blocks = [title, nested], f = await note(context, blocks), given = barkpark.readablePaper(await barkpark.getPaper(f.config, 'note'));
  assert.ok(given.endsWith('- Pack\n  - [x] tent\n  - [ ] stove\n- Go'), given);
  const saved = await f.edit({ mode: 'replace_block', blockIndex: 1, markdown: '- Pack\n  - [x] tent\n  - [x] stove\n- Go' });
  assert.deepEqual(f.row()[1].items[0].children[0].items.map(item => item.checked), [true, true]);
  await assert.rejects(f.edit({ mode: 'replace_block', blockIndex: 1, markdown: '- Pack\n\n  - tent' }), { status: 409, message: /blank line/ });
  await f.edits.undo('bp:note', saved.id, f.config);
  assert.deepEqual(f.row(), blocks);
});

test('Undo of an edit beside a picture leaves the picture and brings the words back', async context => {
  const blocks = [title, para('a', 'x'), picture], f = await note(context, blocks);
  const saved = await f.edit({ mode: 'replace_block', blockIndex: 1, markdown: 'y\n\nz' });
  assert.deepEqual(f.row().map(b => b.type), ['heading', 'paragraph', 'paragraph', 'image']);
  await f.edits.undo('bp:note', saved.id, f.config);
  assert.deepEqual(f.row(), blocks);
});

test('an ingress that gets one new paragraph stays an ingress; more than one is refused', async context => {
  const f = await note(context, [title, { id: 'i', type: 'ingress', content: [t('Old')] }]);
  await f.edit({ mode: 'replace_block', blockIndex: 1, markdown: 'New **words**' });
  assert.deepEqual(f.row()[1], { id: 'i', type: 'ingress', content: [t('New '), { type: 'strong', children: [t('words')] }] });
  await assert.rejects(f.edit({ mode: 'replace_block', blockIndex: 1, markdown: 'One\n\nTwo' }), /\[1\] ingress/);
});

test('a block whose Markdown leaves words out is not held by Markdown', () => {
  assert.equal(markdownHolds({ type: 'paragraph', content: [{ type: 'chip', text: 'Draft', note: 'since May' }] }), false);
  assert.equal(markdownHolds({ type: 'list', items: [7] }), false, 'a number item is read as an empty line');
  assert.equal(markdownHolds({ type: 'paragraph', text: 'a b', content: [t('a '), { type: 'em', children: [t('b')] }] }), true, 'the same words twice');
  assert.equal(markdownHolds({ type: 'heading', level: 2, content: [t('A_b*c')] }), true);
  assert.equal(markdownHolds(null), false);
});

// ---------- one reading, several edits ----------
const wordsOf = f => f.row().map(b => b.text ?? b.content?.map(n => n.value ?? n.children?.[0]?.value).join(''));
test('a number means the block that was read under it, also after a block above was split, or an edit added one', async context => {
  const f = await note(context, [title, para('a', 'Intro'), para('b', 'Call Kari'), para('c', 'Closing')]);
  await f.read();
  await f.next({ mode: 'replace_block', blockIndex: 1, markdown: 'Intro one\n\nIntro two' });
  const last = await f.next({ mode: 'replace_block', blockIndex: 3, markdown: 'Better closing' });
  assert.equal(last.blockIndex, 4, 'the receipt names where the block is now');
  await f.next({ mode: 'append', markdown: 'PS' });
  await f.next({ mode: 'replace_block', blockIndex: 2, markdown: 'Call Ola' });
  assert.deepEqual(wordsOf(f), ['Trip', 'Intro one', 'Intro two', 'Call Ola', 'Better closing', 'PS']);
  // Numbers it has not read, or a block it has since rewritten: read again first.
  for (const blockIndex of [1, 4, 5, -1]) await assert.rejects(f.next({ mode: 'replace_block', blockIndex, markdown: 'x' }), { status: 409, message: /Read the document again/ });
  await f.read();
  await f.next({ mode: 'replace_block', blockIndex: 1, markdown: 'One' });
  assert.equal(wordsOf(f)[1], 'One');
});
test('a block that was removed, changed or moved out since the reading is not replaced', async context => {
  const seen = [title, para('a', 'A'), para('b', 'B'), para('c', 'C')];
  for (const [now, blockIndex, want] of [[[title, seen[2], seen[3]], 2, ['Trip', 'new', 'C']], [[title, para('x', 'X'), ...seen.slice(1)], 1, ['Trip', 'X', 'new', 'B', 'C']],
    [[title, seen[2], seen[3]], 1, null], [[title, para('a', 'A, by a person'), seen[2]], 1, null]]) {
    const f = await note(context, now), input = { mode: 'replace_block', blockIndex, markdown: 'new', seen };
    if (want) { await f.edit(input); assert.deepEqual(wordsOf(f), want); continue; }
    await assert.rejects(f.edit(input), { status: 409, message: /is not in the document as you last read it/ });
    assert.deepEqual(f.row(), now); assert.equal(f.writes(), 0);
  }
  const f = await note(context, seen);
  await assert.rejects(f.edit({ mode: 'replace_block', blockIndex: 1, markdown: 'x', seen: undefined }), /Read the document before editing it/);
});
test('cells are not edited in a table the assistant has replaced since it read it', async context => {
  const table = { id: 't', type: 'table', head: [[t('A')]], rows: [[[t('1')]], [[t('2')]]] }, f = await note(context, [title, table]);
  await f.read();
  const cell = { blockId: 't', cells: [{ row: 1, column: 0, text: 'two' }] };
  await f.next(cell, 'applyTable'); await f.next(cell, 'applyTable');
  await f.read();
  await f.next({ mode: 'replace_block', blockIndex: 1, markdown: '| A |\n| --- |\n| 0 |\n| 1 |\n| 2 |' });
  await assert.rejects(f.next(cell, 'applyTable'), { status: 409, message: /not the one you last read/ });
});

// ---------- what Markdown holds ----------
const line = (...content) => ({ type: 'paragraph', content });
const NOT_HELD = {
  'a formula whose letter is in the text': [line(t('The next value of '), { type: 'math', tex: 'x' }, t(' is exact')), 'math'],
  'a block reference': [line(t('See '), { type: 'blockref', target: 'plan', anchor: 'costs' }), 'blockref'],
  'a live value without a fallback': [line(t('Price '), { type: 'valueref', target: 'product', field: 'price' }), 'valueref'],
  'a picture in the text': [line(t('See '), { type: 'image', src: '/a.png', alt: 'map' }), 'image'],
  'a link in flat marks': [line({ type: 'text', value: 'site', marks: [{ type: 'link', attrs: { href: 'https://e.org' } }] }), 'marks'],
  'a chip whose word is in the text': [line(t('Draft plan '), { type: 'chip', text: 'Draft', tone: 'danger' }), 'chip'],
  'raised text': [line(t('10'), { type: 'sup', children: [t('6')] }), 'sup'],
  'underlined text': [line({ type: 'underline', children: [t('must')] }), 'underline'],
  'who a quote is by, named in the quote': [{ type: 'blockquote', content: [t('Kari said so')], attribution: 'Kari' }, 'attribution'],
  'code in text': [{ type: 'code', lang: 'sh', text: 'rm-guard' }, 'text'], 'code in content': [{ type: 'code', content: 'abc' }, 'content'],
  'code with marked lines': [{ type: 'code', value: 'a', emphasis: [{ line: 1 }] }, 'emphasis'],
  'a fence in code': [{ type: 'code', value: 'a\n```\nb' }, 'text that Markdown reads as something else'],
  'an address the reader refuses': [line({ type: 'link', href: 'files/a.pdf', children: [t('a')] }), 'text that Markdown reads as something else'],
  'words that read as a heading': [line(t('# 1 in the queue')), 'text that Markdown reads as something else'],
  'blocks in a paragraph': [{ type: 'paragraph', content: [t('x')], blocks: [para('h', 'hidden')] }, 'blocks'],
  'other words in text than in content': [{ type: 'paragraph', content: [t('x')], text: 'y' }, 'text'],
  'a tick on an item of a plain list': [{ type: 'list', items: [{ content: [t('x')], checked: true }] }, 'checked'],
  'a field nobody knows': [{ type: 'divider', label: 'Part two' }, 'label'],
};
for (const [name, [block, reason]] of Object.entries(NOT_HELD)) test('Markdown does not hold ' + name + ', nor in a list in a list', () => {
  assert.equal(markdownLoss(block), reason);
  if (block.type === 'paragraph' && !block.blocks && !block.text && !name.includes('heading')) assert.equal(markdownHolds({ type: 'list', items: [{ content: [t('a')], children: [{ type: 'list', items: [block.content] }] }] }), false);
});
test('a block with a formula is refused with the reason, and the rest of the note can be edited', async context => {
  const f = await note(context, [title, { id: 'm', ...NOT_HELD['a formula whose letter is in the text'][0] }, para('a', 'x')]);
  await assert.rejects(f.edit({ mode: 'replace_block', blockIndex: 1, markdown: 'The next value of x is exact' }), /\[1\] paragraph \(math\)/);
  await f.edit({ mode: 'replace_block', blockIndex: 2, markdown: 'y' });
  assert.equal(f.writes(), 1);
});
test('ordinary notes are held: what an assistant or a person writes in Markdown reads back the same', () => {
  for (const markdown of ['We go at 10:30, bring 2 * 3 tents, a_b_c, MAX_FILE_SIZE and `code|x`.', '# T *a* **b**', '- a\n- b_c_d\n- [x](https://e.org/a_(b))', '1. a\n2. b', '- [ ] a\n- [x] b', '> quote **x**  \n> line',
    '> one [l](https://e.org)\n>\n> two', '| a | b |\n| --- | :---: |\n| 1 \\| 2 | `x` |', '```js\na\n```', '---', 'x ~~y~~ [z](mailto:a@b.no) #tag', '- a\n  1. b\n     - [ ] c\n  2. d\n- e', 'One\\\ntwo', '<b>html</b> & "quote" \u00a0 🙂'])
    for (const block of markdownToBlocks(markdown)) assert.equal(markdownLoss(block), null, markdown);
  assert.equal(markdownHolds({ type: 'paragraph', align: null, content: [t('a\n\nb')] }), true, 'a blank line in a paragraph reads back as two with the same words');
  assert.deepEqual(markdownToBlocks('2 * 3 * 4, my_file_name and __init__.py')[0].content, [t('2 * 3 * 4, my_file_name and __init__.py')]);
});
test('a centred paragraph stays centred when one paragraph takes its place; the whole note is not rewritten over it', async context => {
  const f = await note(context, [title, { ...para('a', 'mid'), align: 'center' }]);
  await f.edit({ mode: 'replace_block', blockIndex: 1, markdown: 'middle' });
  assert.deepEqual(f.row()[1], { ...para('a', 'middle'), align: 'center' });
  await assert.rejects(f.edit({ mode: 'replace', markdown: 'x' }), /\[1\] paragraph \(align\)/);
});

// ---------- links to notes ----------
const link = { type: 'wikilink', target: 'Plan 2026', docId: 'paper-77', children: [t('the plan')] }, plan = '[[Plan 2026|the plan]]';
test('a link to a note written as it was read is the same link, wherever it stands', async context => {
  const alias = { type: 'wikilink', target: 'Budget', docId: 'paper-8', alias: 'numbers' }, bare = { type: 'wikilink', target: 'List', docId: 'paper-9' }, tag = { type: 'tag', name: 'trip', strength: 4 };
  const blocks = [title, { id: 'a', ...line(t('We folow '), link, t(' and '), { type: 'strong', children: [bare] }, t(' '), tag) }, para('b', 'x'), { id: 'l', type: 'list', items: [{ content: [t('in')], children: [{ type: 'list', items: [[alias]] }] }] }];
  const f = await note(context, blocks), given = await f.read();
  assert.ok(given.includes(`We folow ${plan} and **[[List]]** #trip`) && given.includes('  - [[Budget|numbers]]'), given);
  await f.next({ mode: 'replace_block', blockIndex: 1, markdown: `We follow ${plan} and **[[List]]** #trip` });
  assert.deepEqual(f.row()[1].content, [t('We follow '), link, t(' and '), { type: 'strong', children: [bare] }, t(' '), tag]);
  await f.next({ mode: 'replace_block', blockIndex: 2, markdown: `## About ${plan}\n\n\`${plan}\` in code` });
  assert.deepEqual(f.row().slice(2, 4).map(b => b.content), [[t('About '), link], [{ type: 'code', value: plan }, t(' in code')]], 'a link of another block, and code as written');
  await f.read();
  await f.next({ mode: 'replace', markdown: `- ${plan}\n  - [[Budget|numbers]]` });
  assert.deepEqual(f.row()[1].items, [{ content: [link], children: [{ type: 'list', ordered: false, items: [[alias]] }] }]);
});
test('a link that was rewritten, or left as bare words, is refused; one that is gone with its words is an ordinary edit', async context => {
  const blocks = [title, { id: 'a', ...line(t('See '), link, t(' first')) }], f = await note(context, blocks);
  for (const mode of ['replace', 'replace_block']) {
    for (const markdown of ['See [[Plan 2027|the plan]] first', 'See [[Plan 2026]] first', 'See the plan first', 'The plan comes first', 'See the **plan** first', 'See Plan 2026 first', 'See [the plan](https://e.org) first', `\`${plan}\``])
      await assert.rejects(f.edit({ mode, blockIndex: 1, markdown }), error => error.status === 409 && error.message.includes(`Write it exactly as ${plan}`), markdown);
  }
  assert.deepEqual([f.row(), f.writes()], [blocks, 0]);
  await f.edit({ mode: 'replace_block', blockIndex: 1, markdown: 'Pack first' });
  assert.deepEqual(f.row()[1].content, [t('Pack first')]);
});
test('two links written alike that lead to different notes are not guessed at', async context => {
  const f = await note(context, [title, { id: 'a', ...line(link, t(' ')) }, { id: 'b', ...line({ ...link, docId: 'paper-78' }) }]);
  await assert.rejects(f.edit({ mode: 'replace', markdown: `${plan}\n\n${plan}` }), /lead to different notes/);
  await f.edit({ mode: 'replace_block', blockIndex: 2, markdown: `${plan}!` });
  assert.equal(f.row()[2].content[0].docId, 'paper-78');
});
test('a paragraph that opens with a number and a point is read and written as text', async context => {
  const date = '17. mai er en fridag', f = await note(context, [title, para('a', date), { id: 'q', type: 'blockquote', content: [t('Vi feirer\n1. mai')] }]), given = await f.read();
  assert.ok(given.endsWith('17\\. mai er en fridag\n\n> Vi feirer  \n> 1\\. mai'), given);
  await f.next({ mode: 'replace_block', blockIndex: 1, markdown: '17\\. mai er en rød dag' });
  assert.deepEqual(f.row()[1].content, [t('17. mai er en rød dag')]);
  assert.equal(markdownLoss(f.row()[2]), null);
  assert.equal(markdownLoss(para('b', '17\\. mai')), 'text that Markdown reads as something else', 'a backslash of the person\'s own is not lost');
  assert.equal(markdownToBlocks('17. mai')[0].type, 'list');
});
