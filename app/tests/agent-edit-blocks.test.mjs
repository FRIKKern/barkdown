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
const { markdownHolds } = require('../shared/portabledoc');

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
  const edit = async input => { const paper = await barkpark.getPaper(config, 'note'); return edits.apply({ id: 'bp:note', summary: 'x', baseRev: paper.rev, view: paper.view, ...input }, config); };
  return { server, config, edits, edit, row, writes: () => server.requests.filter(r => r.method === 'POST').length };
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
