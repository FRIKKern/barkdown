// Code blocks written by other tools keep their code in `code`, `content` or `text` instead of `value`
// (shared/portabledoc.js). The real Paper tab and the vendored editor in jsdom, over the real main/barkpark.js and
// main/paper-connection.js and a small library held in memory behind `fetch`; no server, browser or window.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startFakeBarkpark } from './fixtures/sync-barkpark-fake.mjs';
import { copied, lab, open, realFetch, wait } from './lib/paper-tab.mjs';
import { tempFolder } from './lib/temp-folder.mjs';
const require = createRequire(import.meta.url);
const barkpark = require('../main/barkpark.js');
const { toMarkdown, toHtml } = require('../main/note-export.js'), { blockText } = require('../main/sync-conflicts.js');
const { blocksToMarkdown, blocksToText } = require('../shared/portabledoc.js');
const { localTarget } = require('../main/sync-pull.js'), { cloudTarget } = require('../main/sync-push.js'), { syncOnce } = require('../main/sync-run.js'), { createStore } = require('../main/store.js');

const CODE = '\n  const pack = ["tent"];\n\n\n// two empty lines above, spaces after   \n', run = value => [{ type: 'text', value }];
const FORMS = { code: { code: CODE, language: 'js' }, content: { content: [{ type: 'text', value: '\n  const pack = ["tent"];\n\n' }, { type: 'text', value: '\n// two empty lines above, spaces after   \n' }], lang: 'js' }, text: { text: CODE, lang: 'js' } };
const note = form => [{ id: 'p', type: 'paragraph', content: run('Pack') }, { id: 'c', type: 'code', ...form }];
const type = env => { const e = env.editor(); e.view.dispatch(e.state.tr.insertText(' it', 1 + e.state.doc.child(0).content.size)); };

for (const [name, form] of Object.entries(FORMS)) {
  test(`code in \`${name}\` is shown, and nothing is written when the note is only opened`, async t => {
    const env = await open(t, note(form));
    assert.equal(env.area().value, CODE);
    assert.equal(env.lang().value, 'js');
    await env.save();
    assert.deepEqual(lab.library.ops, []);
    assert.deepEqual(env.other(), []);
  });

  test(`code in \`${name}\` stays as it was saved when something else is written`, async t => {
    const env = await open(t, note(form));
    type(env); await env.save();
    assert.equal(lab.library.blocks[0].content[0].value, 'Pack it');
    assert.deepEqual(lab.library.blocks[1], note(form)[1]);
    assert.equal(env.area().value, CODE, 'and is still shown after the save');
  });

  test(`code in \`${name}\` that is edited is saved in \`value\` alone, every character of it`, async t => {
    const env = await open(t, note(form));
    env.field(env.area(), CODE + 'more'); await env.save();
    const [, block] = lab.library.blocks;
    assert.equal(block.value, CODE + 'more');
    assert.equal(block.lang, 'js');
    for (const field of ['code', 'content', 'text', 'language']) assert.ok(!block[field]?.length, field);
    assert.deepEqual(env.other(), []);
    env.field(env.lang(), 'ts'); await env.save();
    assert.deepEqual([lab.library.blocks[1].value, lab.library.blocks[1].lang], [CODE + 'more', 'ts']);
    env.field(env.area(), ''); await env.save();
    assert.equal(env.area().value, '', 'code the person removed does not come back');
  });

  test(`a copy of a block with code in \`${name}\` has the code`, async t => {
    const env = await open(t, note(form)), e = env.editor(), node = e.state.doc.child(1);
    e.view.dispatch(e.state.tr.insert(e.state.doc.content.size, node.type.create({ ...node.attrs, bpId: null }))); await env.save();
    assert.equal(lab.library.blocks.length, 3);
    assert.equal(lab.library.blocks[2].value, CODE);
  });

  for (const words of [CODE, '']) test(`code in \`${name}\` is in the note after its words are put back${words ? '' : ', also from a draft that lacks it'}`, async t => {
    lab.unsaved = { key: 'a'.repeat(64), rev: 1, at: 0 };
    lab.draft = { content: { draft: { snapshot: { mode: 'rich', blocks: [{ id: 'p', type: 'paragraph', content: run('Pack all') }, { id: 'c', type: 'code', value: words, lang: 'js' }] } } } };
    const env = await open(t, note(form)), button = env.host.querySelector('[data-act="restore"]');
    button.click(); button.click(); await wait(150);
    assert.equal(lab.library.blocks[0].content[0].value, 'Pack all');
    assert.equal(env.area().value, CODE);
    assert.deepEqual(env.other(), []);
  });

  test(`code in \`${name}\` is in exports, in what the assistant reads and in the words of a note`, () => {
    const [, block] = note(form), fenced = '```js\n' + CODE + '\n```';
    assert.equal(blocksToMarkdown([block]), fenced);
    assert.equal(toMarkdown([block]).trimEnd(), fenced);
    assert.match(toHtml([block], { title: 'Trip' }), /const pack = \[&quot;tent&quot;\];/);
    for (const text of [blocksToText([block]), blockText(block), barkpark.paperToSummary({ _id: 'trip', blocks: [block] }).excerpt]) assert.match(text, /const pack = \["tent"\]; \/\/ two/);
  });
}

const inside = (code, words) => ({ tabs: [{ id: 'n', type: 'tabs', tabs: [{ label: 'One', blocks: [{ id: 'x', type: 'paragraph', content: run(words) }, code] }] }], steps: [{ id: 'n', type: 'steps', steps: [{ title: 'One', blocks: [{ id: 'x', type: 'paragraph', content: run(words) }, code] }] }],
  expandable: [{ id: 'n', type: 'expandable', summary: 'More', blocks: [{ id: 'x', type: 'paragraph', content: run(words) }, code] }], section: [{ id: 'n', type: 'section', blocks: [{ id: 'x', type: 'paragraph', content: run(words) }, code] }], columns: [{ id: 'n', type: 'columns', columns: [[{ id: 'x', type: 'paragraph', content: run(words) }, code], [{ id: 'y', type: 'paragraph', content: run('Side') }]] }] });
const typeBeside = (env, words) => { const e = env.editor(); let at = null; e.state.doc.descendants((n, p) => { if (at === null && n.isText && n.text === words) at = p + n.nodeSize; }); assert.notEqual(at, null, words); e.view.dispatch(e.state.tr.insertText(' it', at)); };
const codesIn = value => { const out = []; const walk = v => { if (Array.isArray(v)) v.forEach(walk); else if (v && typeof v === 'object') { if (v.type === 'code') out.push(v); else Object.values(v).forEach(walk); } }; walk(value); return out; };
for (const container of Object.keys(inside())) test(`code inside ${container} is kept when someone writes beside it`, async t => {
  for (const [name, form] of [...Object.entries(FORMS), ['two', { value: 'new()', code: CODE, lang: 'js' }]]) {
    const code = { id: 'c', type: 'code', ...form }, blocks = inside(code, 'Pack')[container], env = await open(t, blocks);
    // The editor does not draw the code of a block inside columns, of any kind; it has to come through all the same.
    if (container !== 'columns') assert.equal(env.area().value, name === 'two' ? 'new()' : CODE, name);
    await env.save();
    assert.deepEqual([lab.library.ops, lab.library.blocks], [[], blocks]);
    typeBeside(env, 'Pack'); await env.save();
    assert.match(JSON.stringify(lab.library.blocks), /Pack it/);
    const [saved] = codesIn(lab.library.blocks), forms = ['value', 'code', 'content', 'text'].map(f => saved[f]).filter(Boolean).map(v => (Array.isArray(v) ? v.map(n => n.value).join('') : v));
    assert.deepEqual([...new Set(forms)], name === 'two' ? ['new()', CODE] : [CODE], `${container} ${name}`);
    if (container !== 'columns') assert.equal(env.area().value, name === 'two' ? 'new()' : CODE);
  }
});

test('a block that is cut, and pasted after a save, comes back with its code', async t => {
  for (const form of [...Object.values(FORMS), { value: 'new()', code: CODE, lang: 'js' }]) {
    const env = await open(t, [...note(form), { id: 'z', type: 'paragraph', content: run('End') }]), e = env.editor(), node = e.state.doc.child(1), at = e.state.doc.child(0).nodeSize;
    const slice = e.state.doc.slice(at, at + node.nodeSize);
    e.view.dispatch(e.state.tr.delete(at, at + node.nodeSize)); await env.save();
    assert.deepEqual(codesIn(lab.library.blocks), []);
    e.view.dispatch(e.state.tr.replace(at, at, slice)); await env.save();
    const [saved] = codesIn(lab.library.blocks);
    assert.equal(saved.value, form.value ?? CODE);
    if (form.value) assert.equal(saved.code, CODE, 'the other code comes back as well');
  }
});

const two = { value: 'new()', code: CODE, lang: 'js' }, places = { 'at the top': code => note(code), 'in tabs': code => inside({ id: 'c', type: 'code', ...code }, 'Pack').tabs };
for (const [place, blocks] of Object.entries(places)) {
  test(`a block with two codes ${place}: cleared, saved and written again, the other code stays and is shown all the time`, async t => {
    const env = await open(t, blocks(two)), put = async value => { env.area().focus(); env.area().value = value; env.area().dispatchEvent(new window.Event('input', { bubbles: true })); await env.save(); };
    for (const words of ['', 'again()', '', 'more()']) {
      await put(words);
      assert.deepEqual([codesIn(lab.library.blocks)[0].value, codesIn(lab.library.blocks)[0].code, env.area().value, env.other()], [words, CODE, words, [CODE]]);
    }
  });

  for (const name of Object.keys(FORMS)) test(`code in \`${name}\` ${place} that someone else changed: after Re-apply both codes are in the note and shown`, async t => {
    const env = await open(t, blocks(FORMS[name])), theirs = structuredClone(lab.library.blocks);
    codesIn(theirs)[0][name] = name === 'content' ? run('theirs()') : 'theirs()'; lab.library.blocks = theirs; lab.library.rev++;
    env.field(env.area(), 'mine()'); await env.save();
    env.host.querySelector('#conflict [data-act="mine"]').click(); await wait(150);
    const [saved] = codesIn(lab.library.blocks);
    assert.deepEqual([saved.value, saved[name]], ['mine()', name === 'content' ? run('theirs()') : 'theirs()']);
    assert.deepEqual([env.area().value, env.other()], ['mine()', ['theirs()']]);
    env.field(env.area(), 'mine(2)'); await env.save();
    const [next] = codesIn(lab.library.blocks);
    assert.deepEqual([next.value, next[name], env.host.querySelector('#conflict').textContent], ['mine(2)', saved[name], ''], 'and writing on does not ask about it again');
  });

  test(`code ${place} edited twice while the note cannot be read is saved once, when it can`, async t => {
    const env = await open(t, blocks(FORMS.code)); lab.library.readFails = true;
    for (const words of ['one()', 'two()']) { env.field(env.area(), words); await env.save(); }
    // This library checks what a change was made on: without a read the second one waits, and nothing says it is saved.
    assert.doesNotMatch(env.host.querySelector('#save-state').textContent, /Saved/); assert.equal(env.area().value, 'two()');
    lab.library.readFails = false; await wait(4500); assert.equal(env.host.querySelector('#conflict').textContent, '');
    const [saved] = codesIn(lab.library.blocks);
    assert.deepEqual([saved.value, saved.code || ''], ['two()', '']);
  });
}

// Someone else changed the code, and an edit was put on top of their note. What is written after that must not remove it.
const mine = async env => { for (let i = 0; i < 4; i++) { const button = env.host.querySelector('#conflict [data-act="mine"]'); if (!button) return; button.click(); await wait(450); } assert.fail('the box keeps coming back'); };
const both = (env, name) => {
  const theirs = name === 'content' ? run('theirs()') : 'theirs()', [saved] = codesIn(lab.library.blocks);
  assert.deepEqual([saved.value, saved[name], env.area().value, env.other()], ['mine()', theirs, 'mine()', ['theirs()']]);
};
for (const [name, form] of Object.entries(FORMS)) {
  const change = () => { const blocks = structuredClone(lab.library.blocks); codesIn(blocks)[0][name] = name === 'content' ? run('theirs()') : 'theirs()'; lab.library.blocks = blocks; lab.library.rev++; };
  for (const [place, blocks] of [['at the top', note(form)], ...['tabs', 'steps', 'section'].map(place => ['in ' + place, [{ id: 'q', type: 'paragraph', content: run('Top') }, ...inside({ id: 'c', type: 'code', ...form }, 'Pack')[place]]])])
    test(`code in \`${name}\` ${place}: written while the box about another paragraph is open, then Re-apply: both codes are kept`, async t => {
      const env = await open(t, blocks); change();
      type(env); await env.save();
      assert.ok(env.host.querySelector('#conflict [data-act="mine"]'));
      env.field(env.area(), 'mine()'); await wait(450);
      await mine(env); both(env, name);
    });
  test(`code in \`${name}\`: written after a Re-apply that was not read back: both codes are kept`, async t => {
    const env = await open(t, note(form)), save = window.barkdown.barkpark.applyOps; change();
    type(env); await env.save();
    window.barkdown.barkpark.applyOps = async (...args) => { const done = await save(...args); lab.library.readFails = true; return done; };
    t.after(() => { window.barkdown.barkpark.applyOps = save; });
    env.host.querySelector('#conflict [data-act="mine"]').click(); await wait(150);
    window.barkdown.barkpark.applyOps = save; lab.library.readFails = false;
    env.field(env.area(), 'mine()'); await env.save();
    await mine(env); both(env, name);
  });
  test(`code in \`${name}\`: Re-apply gets no answer, then Retry: both codes are kept`, async t => {
    const env = await open(t, note(form)), save = window.barkdown.barkpark.applyOps; change();
    env.field(env.area(), 'mine()'); await env.save();
    window.barkdown.barkpark.applyOps = async () => { window.barkdown.barkpark.applyOps = save; throw new Error('503 Service Unavailable'); };
    t.after(() => { window.barkdown.barkpark.applyOps = save; });
    env.host.querySelector('#conflict [data-act="mine"]').click(); await wait(150);
    env.host.querySelector('#conflict [data-act="retry"]').click(); await wait(300);
    await mine(env); both(env, name);
  });
}

test('code that someone else changed, read into the note and then edited, is saved once', async t => {
  const env = await open(t, note(FORMS.code));
  type(env); await env.save(); env.editor().commands.blur(); await wait(30);
  const blocks = structuredClone(lab.library.blocks); blocks[1].code = 'theirs()'; lab.library.blocks = blocks; lab.library.rev++;
  await env.controller.refresh();
  assert.equal(env.area().value, 'theirs()');
  env.field(env.area(), 'theirs(1)'); await env.save();
  assert.deepEqual([lab.library.blocks[1].value, lab.library.blocks[1].code, env.other()], ['theirs(1)', '', []]);
});

test('code in `content` that holds more than plain text stays when the block is edited', async t => {
  for (const node of [{ type: 'wikilink', title: 'Trip to Oslo' }, { type: 'link', href: 'https://a.no', children: run('b') }, { type: 'text', value: 'b', marks: [{ type: 'bold' }] }]) {
    for (const place of Object.values(places)) {
      const content = [{ type: 'text', value: 'a(' }, node, { type: 'text', value: ')' }], env = await open(t, place({ content, lang: 'js' }));
      env.field(env.area(), 'a(1)'); await env.save();
      const [saved] = codesIn(lab.library.blocks);
      assert.deepEqual([saved.value, saved.content], ['a(1)', content]);
    }
  }
});

test('a block that is cut inside tabs, and pasted after a save, comes back with both codes', async t => {
  const env = await open(t, places['in tabs'](two)), e = env.editor(); let at = null, node;
  e.state.doc.descendants((n, p) => { if (n.type.name === 'bpCode') { at = p; node = n; } });
  e.view.dispatch(e.state.tr.delete(at, at + node.nodeSize)); await env.save();
  assert.deepEqual(codesIn(lab.library.blocks), []);
  e.view.dispatch(e.state.tr.insert(at, node)); await env.save();
  const [saved] = codesIn(lab.library.blocks);
  assert.deepEqual([saved.value, saved.code, env.other()], ['new()', CODE, [CODE]]);
});

test('a block with two codes: both can be read, and neither is removed by an edit or by putting words back', async t => {
  const two = note({ value: 'new()', code: CODE, lang: 'js' });
  let env = await open(t, two);
  assert.equal(env.area().value, 'new()');
  assert.deepEqual(env.other(), [CODE]);
  assert.match(env.host.querySelector('#other-code').textContent, /Code block 1 has another version of its code/);
  env.host.querySelector('[data-act="copy-code"]').click(); await wait(5);
  assert.deepEqual(copied, [CODE]);
  await env.save();
  assert.deepEqual([lab.library.ops, lab.library.blocks], [[], two], 'untouched as it was saved');
  env.field(env.area(), 'new(1)'); await env.save();
  assert.deepEqual([lab.library.blocks[1].value, lab.library.blocks[1].code], ['new(1)', CODE]);
  assert.deepEqual(env.other(), [CODE]);
  for (const text of [blocksToMarkdown(two), toMarkdown(two), blockText(two[1])]) assert.ok(text.includes('new()') && text.includes('const pack'));

  lab.unsaved = { key: 'a'.repeat(64), rev: 1, at: 0 };
  lab.draft = { content: { draft: { snapshot: { mode: 'rich', blocks: [two[0], { id: 'c', type: 'code', value: 'mine()', lang: 'js' }] } } } };
  env = await open(t, two);
  const button = env.host.querySelector('[data-act="restore"]'); button.click(); button.click(); await wait(150);
  assert.deepEqual([env.area().value, env.other()], ['mine()', [CODE]]);
});

test('a block with the same code twice, or with a blank `value`, shows it once', async t => {
  for (const form of [{ value: CODE, code: CODE, lang: 'js' }, { value: '  \n', code: CODE, lang: 'js' }]) {
    const env = await open(t, note(form));
    assert.deepEqual([env.area().value, env.other()], [CODE, []]);
    env.field(env.area(), CODE + '1'); await env.save();
    assert.deepEqual([lab.library.blocks[1].value, lab.library.blocks[1].code, env.other()], [CODE + '1', '', []]);
  }
});

test('sync carries every kind of code block both ways, as it is saved', async t => {
  const root = tempFolder('bd-code-sync-'), direct = globalThis.fetch; globalThis.fetch = realFetch; t.after(() => { globalThis.fetch = direct; });
  const cloudServer = await startFakeBarkpark({ workspace: 'acme', project: 'notes', token: 'cloud-token', derive: true }), localServer = await startFakeBarkpark({ workspace: 'default', project: 'default', token: 'local-token', projectId: 'local', derive: true });
  t.after(async () => { await cloudServer.close(); await localServer.close(); });
  const cloud = cloudTarget({ server: cloudServer.url, token: 'cloud-token', workspace: 'acme', project: 'notes', dataset: 'production' }), local = localTarget({ server: localServer.url, token: 'local-token', workspace: 'default', project: 'default', dataset: 'production', assertOwned: async () => true });
  let clock = 1_000_000_000; const store = createStore(root), run = async () => { clock += 60_001; assert.equal((await syncOnce({ store, profileId: '77777777-7777-4777-8777-777777777777', cloud, local, now: () => clock })).status, 'synced'); };
  const blocks = [...Object.values(FORMS), { value: 'new()', code: CODE, lang: 'js' }].map((form, i) => ({ id: 'c' + i, type: 'code', ...form })), from = [cloudServer, localServer];
  const paper = { title: 'Trip', description: 'A plan for the family trip north.', style: 'article', tags: [{ tag: 'planning', strength: 80, rationale: 'the paper is about planning' }] };
  for (const server of from) server.put('tag', 'planning', { title: 'planning' });
  for (const [i, server] of from.entries()) server.put('paper', 'trip' + i, { ...paper, blocks });
  await run();
  for (const [i, server] of from.entries()) { const other = from[1 - i], id = 'trip' + i; assert.deepEqual(other.get('paper', id).blocks, blocks); other.put('paper', id, { ...paper, blocks: [...blocks, { id: 'p', type: 'paragraph', content: [{ type: 'text', value: 'Beside' }] }] }); }
  await run();
  for (const [i, server] of from.entries()) assert.deepEqual(server.get('paper', 'trip' + i).blocks.slice(0, 4), blocks);
});

test('our own code blocks are sent as before', async t => {
  const env = await open(t, note({ value: 'a()', lang: 'js' }));
  env.field(env.area(), 'a(1)'); await env.save();
  assert.deepEqual(lab.library.ops, [{ op: 'patch-block', id: 'c', patch: { value: 'a(1)', lang: 'js' } }]);
});
