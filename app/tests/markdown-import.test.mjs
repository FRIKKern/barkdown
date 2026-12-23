// Markdown import planning and the per-selection journal, against a temporary folder (no Electron).
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { tempFolder } from './lib/temp-folder.mjs';
const require = createRequire(import.meta.url);
const { planImport, readNote, noteBlocks, resolveImage, titleAndBody } = require('../main/markdown-import.js');
const { importOne, readJournal, writeJournal, assignRequests } = require('../main/markdown-import-ipc.js');
const { createStore } = require('../main/store.js');
const { toMarkdown } = require('../main/note-export.js');
const { markdownToDoc } = require('../shared/markdown.js');

for (const markdown of ['-   \n  x\n', '- \n  x\n']) {
  test(`a list item keeps its first indented text in ${JSON.stringify(markdown)}`, () => {
    assert.deepEqual(markdownToDoc(markdown), {
      type: 'doc',
      content: [{
        type: 'bulletList',
        content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x' }] }] }],
      }],
    });
  });
}

const HEX = '0123456789abcdef0123456789abcdef';
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
function fixture() {
  const base = tempFolder('bd-md-import-'), root = path.join(base, 'Vault');
  const write = (rel, body) => { const file = path.join(root, rel); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, body); };
  write('a.md', '---\ntitle: Alpha note\ntags: [x]\n---\n# Alpha note\n\nSee ![a pic](img/a.png) and [[Bee|the bee]].\n\n![[missing.png]]\n\n![](../../etc/passwd.png)\n\n- one\n  - nested\n');
  write('img/a.png', PNG);
  write('sub/b.md', '# Bee\n\nBody of b links [back](../a.md).');
  write(`Page ${HEX}.md`, '# Page\n\nNotion page.');
  write(`Page ${HEX}/child ${HEX}.md`, 'No heading here.');
  write('.obsidian/workspace.md', '# hidden');
  write('node_modules/x.md', '# dependency');
  write('big.md', '# Big\n' + 'x'.repeat(5000));
  write('bin.md', Buffer.from([0x23, 0x20, 0, 1, 2, 3]));
  write('latin.md', Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
  write('only-front.md', '---\ntitle: "Just front"\n---\n');
  write('notes.txt', 'not markdown');
  fs.writeFileSync(path.join(base, 'secret.png'), PNG);
  return { base, root };
}

test('the plan gives notes parents-first with titles, nesting, images and skips', () => {
  const { root } = fixture();
  const plan = planImport([root], { fileBytes: 1024, imageBytes: 1e6, notes: 100, entries: 1000, depth: 8 });
  const rows = plan.notes.map(n => [n.relPath, n.title, n.parentKey && plan.notes.find(p => p.key === n.parentKey).relPath]);
  assert.deepEqual(rows, [
    ['Vault', 'Vault', null],
    ['Vault/a.md', 'Alpha note', 'Vault'],
    ['Vault/latin.md', 'latin', 'Vault'],
    ['Vault/only-front.md', 'Just front', 'Vault'],
    [`Vault/Page ${HEX}.md`, 'Page', 'Vault'],
    [`Vault/Page ${HEX}/child ${HEX}.md`, 'child', `Vault/Page ${HEX}.md`],
    ['Vault/sub', 'sub', 'Vault'],
    ['Vault/sub/b.md', 'Bee', 'Vault/sub'],
  ]);
  assert.deepEqual(plan.skipped.map(s => [s.path, s.reason]).sort(), [['Vault/big.md', 'larger than 0 MB'], ['Vault/bin.md', 'not a text file'], ['Vault/node_modules', 'skipped folder']]);
  assert(!plan.notes.some(n => n.relPath.includes('.obsidian')));

  const a = plan.notes[1], parsed = readNote(a, plan);
  assert.equal(parsed.title, 'Alpha note');
  assert(!parsed.body.includes('title:') && !parsed.body.includes('# Alpha'), 'front matter and the duplicate H1 stay out of the body');
  assert.deepEqual(parsed.images.map(i => [i.ref, i.file ? path.basename(i.file) : i.reason]), [['img/a.png', 'a.png'], ['missing.png', 'missing'], ['../../etc/passwd.png', 'outside the chosen folder']]);
  assert.equal(resolveImage('../secret.png', a, plan).reason, 'outside the chosen folder');
  assert.deepEqual(resolveImage('//cdn.example.com/a.png', a, plan), { remote: 'https://cdn.example.com/a.png' });
  assert.equal(readNote(plan.notes[2], plan).encoding, 'windows-1252');
  assert.equal(readNote(plan.notes[2], plan).body.trim(), 'café');
  assert.equal(readNote(plan.notes[3], plan).body, '');

  const docId = note => 'drafts.bd-note-' + note.relPath.length;
  const { blocks, missing } = noteBlocks(parsed, a, plan, { media: { [parsed.images[0].file]: 'http://127.0.0.1/media/files/a.png' }, docId });
  assert.equal(missing, 2);
  assert.deepEqual(blocks[0], { id: 'tpl-title', type: 'heading', level: 1, role: 'title', locked: true, text: 'Alpha note' });
  assert.equal(blocks.filter(b => b.type === 'heading').length, 1);
  assert.deepEqual(blocks.find(b => b.type === 'image'), { type: 'image', src: 'http://127.0.0.1/media/files/a.png', alt: 'a pic', id: blocks.find(b => b.type === 'image').id });
  const bee = plan.notes.find(n => n.title === 'Bee');
  const link = JSON.stringify(blocks).match(/\{"type":"wikilink"[^}]*\}/)[0];
  assert.deepEqual(JSON.parse(link + ']}'), { type: 'wikilink', target: 'Bee', docId: docId(bee), children: [{ type: 'text', value: 'the bee' }] });
  assert(JSON.stringify(blocks).includes('missing image: missing.png'));
  assert(blocks.some(b => b.type === 'list' && b.items[0].children), 'nested lists keep their nesting');
  const back = noteBlocks(readNote(bee, plan), bee, plan, { docId });
  assert(JSON.stringify(back.blocks).includes(`"type":"wikilink","target":"Alpha note","docId":"${docId(a)}"`), 'a relative .md link becomes a link to the imported note');
});

test('a second run with a journal that marks two files done creates only the rest', async () => {
  const { base, root } = fixture();
  const store = createStore(fs.mkdtempSync(path.join(base, 'profile-')));
  const plan = planImport([root], { fileBytes: 1024, imageBytes: 1e6, notes: 100, entries: 1000, depth: 8 });
  const journal = readJournal(store, 'profile-a', plan.selection);
  let n = 0; assignRequests(journal, plan, () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`); writeJournal(store, journal);
  const created = [], uploads = [];
  const run = async (stopAfter = Infinity) => {
    const again = readJournal(store, 'profile-a', plan.selection);
    assert.equal(assignRequests(again, plan), false, 'requests are stable across runs');
    const results = [];
    for (const note of plan.notes) {
      if (results.filter(r => !r.done).length >= stopAfter) break;
      results.push(await importOne({ plan, note, journal: again, connection: {}, save: () => writeJournal(store, again),
        upload: async (_c, file) => { uploads.push(file.name); return { src: 'http://127.0.0.1/media/files/' + file.name }; },
        create: async (_c, requestId, title, blocks) => { created.push(requestId); return { id: 'drafts.bd-note-' + requestId, paperOwner: 'o', title, raw: {}, blocks }; } }));
    }
    return results;
  };
  await run(2); // interrupted after two notes
  assert.equal(created.length, 2);
  const second = await run();
  assert.equal(second.filter(r => r.done).length, 2);
  assert.equal(created.length, plan.notes.length);
  assert.equal(new Set(created).size, created.length, 'no file is created twice');
  assert.deepEqual(uploads, ['a.png']);
  assert.throws(() => readJournal(store, 'profile-b', plan.selection), /another profile/);
});

test('a note the server refused fails alone: the rerun reports it and still creates the notes after it', async () => {
  const { createDraftNotes } = require('../main/draft-notes.js');
  const PROFILE = '00000000-0000-4000-8000-0000000000aa';
  const base = tempFolder('bd-md-refused-'), root = path.join(base, 'Vault');
  fs.mkdirSync(root); for (const name of ['a', 'b', 'c']) fs.writeFileSync(path.join(root, name + '.md'), `# ${name.toUpperCase()}`);
  const store = createStore(fs.mkdtempSync(path.join(base, 'profile-'))), plan = planImport([root]), rows = new Map(), refuse = new Set(['B']);
  let quitAfterB = false;
  const request = async (_c, method, route, body) => {
    if (method === 'POST') {
      const doc = body.mutations[0].create, id = 'drafts.' + doc._id;
      if (refuse.has(doc.title)) throw Object.assign(Error('Refused'), { status: 422 });
      if (rows.has(id)) throw Object.assign(Error('Conflict'), { status: 409 });
      rows.set(id, { ...doc, _id: id, _draft: true, _publishedId: doc._id, _rev: 'r1', _type: 'paper' }); return {};
    }
    const id = decodeURIComponent(route.split('?')[0].split('/').at(-1));
    if (!rows.has(id)) throw Object.assign(Error('Missing'), { status: 404 });
    return { result: structuredClone(rows.get(id)) };
  };
  const notes = createDraftNotes({ store, profileId: PROFILE, paperOwner: 'a'.repeat(64), config: { enabled: true, writes: true, server: 'http://x', dataset: 't' }, assertOwned: () => {}, request });
  const run = async () => {
    const journal = readJournal(store, PROFILE, plan.selection); if (assignRequests(journal, plan)) writeJournal(store, journal);
    const out = [];
    for (const note of plan.notes) {
      if (quitAfterB && note.title === 'C') break;
      try { out.push([note.title, (await importOne({ plan, note, journal, connection: {}, save: () => writeJournal(store, journal), upload: async () => assert.fail(),
        create: (_c, requestId, title, blocks) => notes.create(requestId, { title }, { blocks }) })).done ? 'done' : 'created']); }
      catch (error) { out.push([note.title, error.code]); }
    }
    return out;
  };
  quitAfterB = true; // the first run is interrupted after B was refused
  assert.deepEqual(await run(), [['Vault', 'created'], ['A', 'created'], ['B', 'import_note_refused']]);
  refuse.clear(); quitAfterB = false;
  assert.deepEqual(await run(), [['Vault', 'done'], ['A', 'done'], ['B', 'import_note_refused'], ['C', 'created']]);
  assert.equal(rows.size, 3);
});

// A selection run the way the window runs it: choose, then one request per note. A fake library answers
// POST (create) and GET (readback); `answer` decides each create.
function harness(files, answer, uploadMedia = async () => assert.fail('no pictures here')) {
  const { createDraftNotes } = require('../main/draft-notes.js');
  const { registerMarkdownImportIpc } = require('../main/markdown-import-ipc.js');
  const PROFILE = '00000000-0000-4000-8000-0000000000bb';
  const base = tempFolder('bd-md-run-'), root = path.join(base, 'Vault');
  fs.mkdirSync(root); for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(root, name), body);
  const store = createStore(fs.mkdtempSync(path.join(base, 'profile-'))), rows = new Map(), posts = [];
  const request = async (_c, method, route, body) => {
    if (method === 'POST') {
      const doc = body.mutations[0].create, id = 'drafts.' + doc._id;
      posts.push(doc.title);
      answer(doc);
      if (rows.has(id)) throw Object.assign(Error('Conflict'), { status: 409 });
      rows.set(id, { ...doc, _id: id, _draft: true, _publishedId: doc._id, _rev: 'r1', _type: 'paper' }); return {};
    }
    const id = decodeURIComponent(route.split('?')[0].split('/').at(-1));
    if (!rows.has(id)) throw Object.assign(Error('Missing'), { status: 404 });
    return { result: structuredClone(rows.get(id)) };
  };
  const notes = createDraftNotes({ store, profileId: PROFILE, paperOwner: 'b'.repeat(64), config: { enabled: true, writes: true, server: 'http://x', dataset: 't' }, assertOwned: () => {}, request });
  const handlers = {};
  registerMarkdownImportIpc({ handle: (name, fn) => { handlers[name] = fn; }, platform: 'linux', window: () => null,
    dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [root] }) }, profileStore: () => ({ profileId: PROFILE, store }),
    paperConnection: { read: async (_b, fn) => { fn({}); return { binding: 'b' }; }, write: async (_b, fn) => fn({}) },
    draftNotes: () => notes, uploadMedia });
  // Like the window: one note at a time, and a stop code ends the run.
  const errors = [];
  const run = async (stop = new Set()) => {
    const plan = await handlers['barkpark:importMarkdownChoose']({ kind: 'folder' }), out = [];
    for (const note of plan.notes) {
      try { const r = await handlers['barkpark:importMarkdownNote']({ importId: plan.importId, key: note.key }); out.push([note.title, r.done ? 'done' : 'created']); }
      catch (error) { out.push([note.title, error.code]); errors.push(error.message); if (stop.has(error.code)) break; }
    }
    return out;
  };
  const seedLegacyRefusal = (title, refused, media = {}) => {
    const plan = planImport([root]), key = plan.notes.find(note => note.title === title).key;
    const journal = readJournal(store, PROFILE, plan.selection);
    const { requestId } = journal.entries[key];
    // Before PR 148 both records were marked refused. The import journal kept only the message.
    journal.entries[key] = { requestId, refused };
    for (const [name, result] of Object.entries(media)) journal.media[path.join(root, name)] = result;
    writeJournal(store, journal);
    const file = 'paper-creation/' + requestId + '.json';
    const record = JSON.parse(fs.readFileSync(store.filePath(file), 'utf8'));
    store.writeJson(file, { ...record, status: 'refused' });
    return record.id;
  };
  return { root, rows, posts, run, errors, seedLegacyRefusal, choose: () => handlers['barkpark:importMarkdownChoose']({ kind: 'folder' }), send: handlers['barkpark:importMarkdownNote'], store };
}

test('re-importing exported newline-leading list text and aliases keeps the list and its children', async () => {
  const text = value => ({ type: 'text', value });
  const child = value => ({ type: 'list', ordered: false, items: [[text(value)]] });
  const markdown = toMarkdown([{
    type: 'list', ordered: true, items: [
      { content: [text('\nx')], children: [child('nested under x')] },
      [{ type: 'wikilink', target: 'Other note', alias: '\ny' }],
      { content: [], children: [child('nested under an empty item')] },
    ],
  }], { title: 'A' });
  const h = harness({ 'a.md': markdown }, () => {});
  assert.deepEqual(await h.run(), [['Vault', 'created'], ['A', 'created']]);
  const list = [...h.rows.values()].find(row => row.title === 'A').blocks.find(block => block.type === 'list');
  assert.equal(list.ordered, true);
  assert.deepEqual(list.items, [
    { content: [text('x')], children: [child('nested under x')] },
    [text('y')],
    { content: [], children: [child('nested under an empty item')] },
  ]);
});

test('a link or picture link to javascript:, data: or file: imports as its text, never as a link', async () => {
  const h = harness({ 'a.md': '# A\n\nRun [this](javascript:alert(1)), [that](data:text/html,x) and [file](file:///etc/passwd); keep [web](https://example.com) and [mail](mailto:a@b.c).\n\nSee [Bee](b.md) and [[B]].', 'b.md': '# B' }, () => {});
  assert.deepEqual(await h.run(), [['Vault', 'created'], ['A', 'created'], ['B', 'created']]);
  const a = [...h.rows.values()].find(r => r.title === 'A'), json = JSON.stringify(a.blocks);
  const hrefs = [...json.matchAll(/"href":"([^"]*)"/g)].map(m => m[1]);
  assert.deepEqual(hrefs, ['https://example.com', 'mailto:a@b.c']);
  assert.match(json, /Run this, that and file; keep /, 'the words stay');
  assert.equal((json.match(/"type":"wikilink","target":"B"/g) || []).length, 2, 'links to imported notes still point at them');
});

test('a 401 or 403 from the library stops the import at the first note, and nothing is refused for good', async () => {
  let allowed = false;
  const h = harness({ 'a.md': '# A', 'b.md': '# B', 'c.md': '# C' }, () => { if (!allowed) throw Object.assign(Error('[forbidden] This token cannot write notes.'), { status: 403 }); });
  const stop = new Set(['import_forbidden']);
  assert.deepEqual(await h.run(stop), [['Vault', 'import_forbidden']]);
  assert.match(h.errors.at(-1), /^Barkdown is not allowed to write notes here: This token cannot write notes\. Nothing more was imported\.$/, 'one full stop, not two');
  assert.equal(h.posts.length, 1, 'one request, then nothing more is sent');
  // Even a window that went on would send nothing more for this import.
  assert.deepEqual((await h.run()).map(r => r[1]), ['import_forbidden', 'import_forbidden', 'import_forbidden', 'import_forbidden']);
  assert.equal(h.posts.length, 2);
  allowed = true; // the person fixes the library's permissions and imports the same folder again
  assert.deepEqual((await h.run()).map(r => r[1]), ['created', 'created', 'created', 'created']);
  assert.equal(h.rows.size, 4);
});

test('legacy 401 refusals recover the original requests without duplicating an already landed note', async () => {
  let denied = true;
  const reason = 'missing or invalid token';
  const h = harness({ 'a.md': '# Landed', 'b.md': '# Retry\n\nOriginal content.' }, doc => {
    if (denied && doc.title === 'Retry') throw Object.assign(Error(reason), { status: 401 });
  });
  assert.deepEqual(await h.run(), [['Vault', 'created'], ['Landed', 'created'], ['Retry', 'import_forbidden']]);
  const landedId = h.seedLegacyRefusal('Landed', reason);
  const retryId = h.seedLegacyRefusal('Retry', reason);
  const landed = structuredClone(h.rows.get(landedId));
  fs.writeFileSync(path.join(h.root, 'a.md'), '# Landed\n\nChanged after creation.');
  denied = false;
  h.posts.length = 0;
  assert.deepEqual(await h.run(), [['Vault', 'done'], ['Landed', 'done'], ['Retry', 'created']]);
  assert.deepEqual(await h.run(), [['Vault', 'done'], ['Landed', 'done'], ['Retry', 'done']]);
  assert.deepEqual(h.posts, ['Retry']);
  assert.equal(h.rows.size, 3);
  assert.deepEqual(h.rows.get(landedId), landed);
  assert.match(JSON.stringify(h.rows.get(retryId)?.blocks), /Original content/);
});

test('retrying a legacy refused note recovers its auth-refused images and keeps permanent media refusals', async () => {
  const files = { 'a.md': '# Retry', 'b.md': '# After\n\n![](permanent.png)',
    'expired.png': PNG, 'denied.png': PNG, 'saved.png': PNG, 'invalid.png': PNG, 'permanent.png': PNG };
  const uploads = [], mediaUrl = name => `http://127.0.0.1/media/${name}`;
  let denied = true;
  const h = harness(files, doc => {
    if (denied && doc.title === 'Retry') throw Object.assign(Error('missing or invalid token'), { status: 401 });
  }, async (_connection, { name }) => {
    uploads.push(name);
    if (name === 'permanent.png') throw Object.assign(Error('Forbidden'), { status: 422 });
    return { src: mediaUrl(name) };
  });
  assert.deepEqual(await h.run(new Set(['import_forbidden'])), [['Vault', 'created'], ['Retry', 'import_forbidden']]);
  const retryId = h.seedLegacyRefusal('Retry', 'missing or invalid token', {
    'expired.png': { error: 'Missing or invalid token.' },
    'denied.png': { error: '403 Forbidden' },
    'saved.png': mediaUrl('saved.png'),
    'invalid.png': { error: 'Unsupported image' },
  });
  fs.writeFileSync(path.join(h.root, 'a.md'), '# Retry\n\n' +
    ['expired.png', 'denied.png', 'saved.png', 'invalid.png', 'permanent.png'].map(name => `![](${name})`).join('\n\n'));
  denied = false;
  assert.deepEqual(await h.run(), [['Vault', 'done'], ['Retry', 'created'], ['After', 'created']]);
  assert.deepEqual(uploads, ['expired.png', 'denied.png', 'permanent.png']);
  const { blocks } = h.rows.get(retryId);
  assert.deepEqual(blocks.filter(block => block.type === 'image').map(block => block.src),
    ['expired.png', 'denied.png', 'saved.png'].map(mediaUrl));
  assert.match(JSON.stringify(blocks), /missing image: invalid\.png/);
  assert.match(JSON.stringify(blocks), /missing image: permanent\.png/);
});

test('a legacy 403 refusal gets at most one recovery write even if permission is refused again', async () => {
  let denied = true;
  const reason = 'token lacks required permission';
  const h = harness({ 'a.md': '# Retry', 'b.md': '# After' }, doc => {
    if (denied && doc.title === 'Retry') throw Object.assign(Error(reason), { status: 403 });
  });
  assert.deepEqual(await h.run(), [['Vault', 'created'], ['Retry', 'import_forbidden'], ['After', 'import_forbidden']]);
  const retryId = h.seedLegacyRefusal('Retry', reason);
  h.posts.length = 0;
  assert.deepEqual(await h.run(), [['Vault', 'done'], ['Retry', 'import_forbidden'], ['After', 'import_forbidden']]);
  denied = false;
  assert.deepEqual(await h.run(), [['Vault', 'done'], ['Retry', 'import_note_refused'], ['After', 'created']]);
  assert.deepEqual(h.posts, ['Retry', 'After']);
  assert.equal(h.rows.has(retryId), false);
});

test('a file whose create was held and that was edited before the rerun imports its new content as the same note', async () => {
  let held = true;
  const h = harness({ 'a.md': '# A\n\nfirst words', 'b.md': '# B' }, doc => { if (held && doc.title === 'A') throw Object.assign(Error('[storage_unavailable] held'), { status: 503, code: 'storage_unavailable' }); });
  assert.deepEqual(await h.run(), [['Vault', 'created'], ['A', 'storage_unavailable'], ['B', 'created']]);
  fs.writeFileSync(path.join(h.root, 'a.md'), '# A\n\nsecond words');
  held = false;
  assert.deepEqual(await h.run(), [['Vault', 'done'], ['A', 'created'], ['B', 'done']]);
  const a = [...h.rows.values()].filter(r => r.title === 'A');
  assert.equal(a.length, 1);
  assert.match(JSON.stringify(a[0].blocks), /second words/);
  assert.doesNotMatch(JSON.stringify(a[0].blocks), /first words/);
});

// The window's own summary (renderer/src/markdown-import.js) over the real import.
async function summary(h) {
  globalThis.window ??= { barkdown: { state: { save: async () => {} } } };
  const { createMarkdownImport } = await import('../renderer/src/markdown-import.js');
  const said = [];
  const state = { profileId: 'p', generation: 1, documents: [], barkparkDocs: [], pages: { roots: [], children: {} }, settings: { barkpark: { enabled: true, server: 'http://x', dataset: 't', local: { enabled: true } } } };
  const api = { barkpark: { importMarkdownChoose: h.choose, importMarkdownNote: h.send } };
  await createMarkdownImport({ state, api, refresh: async () => {}, progress() {}, report: text => said.push(['report', text]), finish: (text, trouble) => said.push([trouble ? 'trouble' : 'done', text]) })('folder');
  assert.equal(said.length, 1, JSON.stringify(said));
  return said[0];
}

test('a file changed after its note was made is named: the import says the note was left as it was', async () => {
  // A was sent and landed, but the window never heard; B was imported. Then the import was cut off before C.
  let cut = true;
  const h = harness({ 'a.md': '# A\n\nfirst words', 'b.md': '# B\n\nfirst words', 'c.md': '# C' }, doc => { if (cut && doc.title === 'C') throw Object.assign(Error('held'), { status: 503, code: 'storage_unavailable' }); });
  await h.run();
  const journalFile = fs.readdirSync(h.store.filePath('markdown-import')).find(name => name.endsWith('.json'));
  const journal = h.store.readJson('markdown-import/' + journalFile);
  for (const [key, entry] of Object.entries(journal.entries)) if (entry.title === 'A') journal.entries[key] = { requestId: entry.requestId };
  h.store.writeJson('markdown-import/' + journalFile, journal);
  const before = h.posts.length;
  cut = false;
  for (const name of ['a', 'b', 'c']) fs.appendFileSync(path.join(h.root, name + '.md'), '\n\nsecond words');
  assert.deepEqual(await summary(h), ['trouble', 'Imported 1 note, 3 already imported. 2 notes no longer match their files and were left as they are: A, B.']);
  assert.deepEqual(h.posts.slice(before), ['C'], 'nothing is sent for the notes that are there');
  assert.match(JSON.stringify([...h.rows.values()].find(r => r.title === 'C').blocks), /second words/);
  // Still true the next time the same files are chosen, and a file put back as it was is not named.
  fs.writeFileSync(path.join(h.root, 'a.md'), '# A\n\nfirst words');
  assert.deepEqual(await summary(h), ['trouble', 'Imported 0 notes, 4 already imported. 1 note no longer matches its file and was left as it is: B.']);
  fs.writeFileSync(path.join(h.root, 'b.md'), '# B\n\nfirst words');
  assert.deepEqual(await summary(h), ['done', 'Imported 0 notes, 4 already imported.']);
});

test('a cut-off import that a newer version reads differently is not called changed when the file is the same', async () => {
  const h = harness({ 'a.md': '# A\n\n#### Four' }, () => {});
  await h.run();
  const forget = change => {
    const journalFile = 'markdown-import/' + fs.readdirSync(h.store.filePath('markdown-import')).find(name => name.endsWith('.json'));
    const journal = h.store.readJson(journalFile), key = Object.keys(journal.entries).find(k => k.endsWith('a.md'));
    const { requestId } = journal.entries[key]; journal.entries[key] = { requestId };
    h.store.writeJson(journalFile, journal);
    const file = `paper-creation/${requestId}.json`;
    h.store.writeJson(file, change(h.store.readJson(file)));
  };
  // The version that sent it made other blocks of the same file.
  forget(record => ({ ...record, contentHash: '0'.repeat(64) }));
  assert.deepEqual(await summary(h), ['done', 'Imported 0 notes, 2 already imported.']);
  // A version that did not record the file cannot vouch for it, so the note is named.
  forget(({ sourceHash, ...record }) => ({ ...record, contentHash: '0'.repeat(64) }));
  assert.deepEqual(await summary(h), ['trouble', 'Imported 0 notes, 2 already imported. 1 note no longer matches its file and was left as it is: A.']);
});

test('a note taken out to a file and in again stays the same, however often', () => {
  const t = value => ({ type: 'text', value });
  const words = ['my_var and other_var', '*not bold* **nor this** ~~nor this~~', 'C:\\temp\\_new\\', 'a \\_b\\_ c', '[x](https://example.com) [[Other]] ![p](q.png)', '`tick` and ``two``',
    '# no heading', 'Ranked #', '- no item', '+ no item', '1. no item', '12) no item', '> no quote', '--- ***', '| a | b |', '<b>x</b> &amp; &#58; & <br>', '```', '[!note] no callout', '[ ] no box', '=== ==='];
  for (const value of words) {
    const list = extra => ({ type: 'list', ordered: false, ...extra });
    const blocks = [
      { type: 'paragraph', content: [t(value)] }, { type: 'heading', level: 2, text: value }, { type: 'blockquote', content: [t(value)] },
      list({ items: [{ content: [t(value)], children: [list({ items: [[t(value)]] })] }, [t('end')]] }),
      list({ task: true, items: [{ content: [t(value)], checked: true }] }),
      { type: 'table', head: [[t(value)], [t('h')]], rows: [[[t(value)], [{ type: 'code', value: 'a\\_b' }]]] },
      { type: 'paragraph', content: [t('before '), { type: 'strong', children: [t('my_var *x*')] }, t(' '), { type: 'code', value: '\\_ kept \\*' }, t(' '), { type: 'link', href: 'https://example.com/my_page', children: [t('a_b]c')] }, t('\n'), t(value)] },
      { type: 'code', lang: 'js', value: (value === '```' ? '' : value) + '\n\\_ kept' }, // a fence inside a code block is not read back yet
    ];
    let file = toMarkdown(blocks, { title: value });
    for (let round = 1; round <= 3; round++) {
      const plan = { notes: [] }, { title, body } = titleAndBody(file, 'x.md');
      assert.equal(title, value.trim(), `title, round ${round}`);
      const read = noteBlocks({ title, body, images: [] }, { kind: 'file', file: '/x.md' }, plan, { docId: () => 'x' }).blocks.slice(1).map(({ id, ...block }) => block);
      assert.deepEqual(read.map(b => b.type), blocks.map(b => b.type), `${JSON.stringify(value)}, round ${round}\n${file}`);
      assert.deepEqual(read, blocks, `${JSON.stringify(value)}, round ${round}`);
      const next = toMarkdown(read, { title });
      assert.equal(next, file, `the file is the same, round ${round}`);
      file = next;
    }
  }
});

test('a backslash before punctuation is read as the character itself, except in code', () => {
  const read = (body, images = []) => noteBlocks({ title: 'T', body, images }, { kind: 'file', file: '/x.md' }, { notes: [{ kind: 'file', file: '/b.md', title: 'my_note', key: 'b' }] }, { docId: () => 'b' }).blocks.slice(1).map(({ id, ...block }) => block);
  assert.deepEqual(read('my\\_var \\*x\\* C:\\temp'), [{ type: 'paragraph', content: [{ type: 'text', value: 'my_var *x* C:\\temp' }] }]);
  assert.deepEqual(read('`a\\_b` ``c`\\_d``')[0].content[0], { type: 'code', value: 'a\\_b' });
  assert.deepEqual(read('```\na\\_b\n```'), [{ type: 'code', value: 'a\\_b' }]);
  assert.deepEqual(read('ends \\\\\nnext')[0].content.map(n => n.value).join(''), 'ends \\ next', 'an escaped backslash is no line break');
  assert.deepEqual(read('\\# no heading'), [{ type: 'paragraph', content: [{ type: 'text', value: '# no heading' }] }]);
  // The check on a link sees the address as it will be stored.
  assert.deepEqual(read('[x](javascript\\:alert\\(1\\)) [y](https://e.com/a\\_b)')[0].content.filter(n => n.type === 'link').map(n => n.href), ['https://e.com/a_b']);
  assert.doesNotMatch(JSON.stringify(read('[x](javascript\\:x) [z](data\\:text/html,x)')), /"href"/);
  assert.equal(read('| a |\n| --- |\n| [[my\\_note\\|Label]] |')[0].rows[0][0][0].type, 'wikilink');
  assert.equal(titleAndBody('# my\\_\\_init\\_\\_ `a\\_b`', 'x.md').title, 'my__init__ a\\_b');
});

test('a picture whose name is written with a backslash is found', () => {
  const base = tempFolder('bd-md-escape-'), root = path.join(base, 'Vault'); fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, 'my_pic.png'), 'png'); fs.writeFileSync(path.join(root, 'a.md'), '# A\n\n![my\\_pic](my\\_pic.png)');
  const plan = planImport([root]), note = plan.notes.find(n => n.title === 'A'), parsed = readNote(note, plan), file = fs.realpathSync(path.join(root, 'my_pic.png'));
  assert.equal(parsed.images[0].file, file);
  assert.deepEqual(noteBlocks(parsed, note, plan, { media: { [file]: 'http://x/p.png' }, docId: () => 'a' }).blocks[1], { type: 'image', src: 'http://x/p.png', alt: 'my_pic', id: 'import-0' });
});

test('code in a fence and in a code span is stored byte for byte', async () => {
  const fence = '[[B]] and [c](b.md) and [x](#bdimport-00000000-0)';
  const h = harness({ 'a.md': `# A\n\nInline \`[[B]] or [c](b.md)\` stays.\n\n\`\`\`\n${fence}\n\`\`\`\n\nProse [[B]] links.`, 'b.md': '# B' }, () => {});
  await h.run();
  const json = JSON.stringify([...h.rows.values()].find(r => r.title === 'A').blocks);
  assert.ok(json.includes(JSON.stringify(fence)), 'the fence is stored as written: ' + json);
  assert.ok(json.includes('"[[B]] or [c](b.md)"'), 'the code span is stored as written: ' + json);
  assert.doesNotMatch(json, /\.\/b\.md|bdimport-(?!00000000)/);
  assert.equal((json.match(/"type":"wikilink","target":"B"/g) || []).length, 1, 'the wiki link in prose still links');
});

test('a ``` block holding a ~~~ line is stored as written, and the prose after it still links', async () => {
  const code = '~~~\n[[B]] inside';
  const h = harness({ 'a.md': `# A\n\n\`\`\`\n${code}\n\`\`\`\n\nAfter [[B]].`, 'b.md': '# B' }, () => {});
  await h.run();
  const json = JSON.stringify([...h.rows.values()].find(r => r.title === 'A').blocks);
  assert.ok(json.includes(JSON.stringify(code)), 'the code is stored as written: ' + json);
  assert.doesNotMatch(json, /bdimport-/, 'no placeholder left anywhere');
  assert.equal((json.match(/"type":"wikilink","target":"B"/g) || []).length, 1, 'exactly one wiki link, the prose one');
});

test('a ~~~ "fence" and an indented ``` pair are prose to the converter, so their links resolve', async () => {
  const h = harness({ 'a.md': '# A\n\n~~~\nTilde [[B]].\n~~~\n\n   ```\nIndented [[B]].\n   ```', 'b.md': '# B' }, () => {});
  await h.run();
  const json = JSON.stringify([...h.rows.values()].find(r => r.title === 'A').blocks);
  assert.doesNotMatch(json, /"type":"codeBlock"/, 'neither is code: ' + json);
  assert.equal((json.match(/"type":"wikilink","target":"B"/g) || []).length, 2, 'both links resolve: ' + json);
});

test('a ```md block holding an indented ``` pair is stored as written, and the prose after it still links', async () => {
  const code = '   ```\ninner [[B]]\n   ```';
  const h = harness({ 'a.md': `# A\n\n\`\`\`md\n${code}\n\`\`\`\n\nAfter [[B]].`, 'b.md': '# B' }, () => {});
  await h.run();
  const json = JSON.stringify([...h.rows.values()].find(r => r.title === 'A').blocks);
  assert.ok(json.includes(JSON.stringify(code)), 'the code is stored as written: ' + json);
  assert.doesNotMatch(json, /bdimport-/);
  assert.equal((json.match(/"type":"wikilink","target":"B"/g) || []).length, 1, 'exactly one wiki link, the prose one');
});

test('the importer and the converter agree on which fence-like lines hold code', async () => {
  const { markdownToDoc } = require('../shared/markdown.js');
  const tick = '```', fences = [tick, tick + 'md', '~~~', ' ' + tick, '  ' + tick, '   ' + tick, '````', '````md'];
  const cases = [...fences.map(f => [f, `${f}\ninside [[B]]\n${f}`]), ['> ' + tick, `> ${tick}\n> inside [[B]]\n> ${tick}`], ['> ~~~', '> ~~~\n> inside [[B]]\n> ~~~']];
  const files = { 'b.md': '# B' };
  cases.forEach(([, body], n) => { files[`c${n}.md`] = `# C${n}\n\n${body}\n\nafter [[B]]`; });
  const h = harness(files, () => {});
  await h.run();
  const codeTexts = node => node?.type === 'codeBlock' ? [(node.content || []).map(t => t.text).join('')] : (node?.content || []).flatMap(codeTexts);
  const isCode = body => codeTexts(markdownToDoc(body)).some(text => text.includes('inside [[B]]'));
  assert.deepEqual([...new Set(cases.map(([, body]) => isCode(body)))].sort(), [false, true], 'the list holds both code and prose');
  const disagree = cases.flatMap(([line, body], n) => {
    const converter = isCode(body);
    const json = JSON.stringify([...h.rows.values()].find(r => r.title === `C${n}`).blocks);
    const links = (json.match(/"type":"wikilink","target":"B"/g) || []).length;
    const importer = links === 1 && json.includes('inside [[B]]') && !/bdimport-/.test(json);
    return converter === importer && links === (converter ? 1 : 2) ? [] : [`${JSON.stringify(line)}: converter ${converter ? 'code' : 'prose'}, importer ${links} links`];
  });
  assert.deepEqual(disagree, []);
});

test('a code block holding ~~~ lines around a picture is stored whole, and a picture in prose still splits', () => {
  const root = tempFolder('bd-md-pic-');
  fs.mkdirSync(path.join(root, 'img')); fs.writeFileSync(path.join(root, 'img', 'p.png'), PNG);
  const code = '~~~\n![p](img/p.png)\n~~~';
  fs.writeFileSync(path.join(root, 'a.md'), `# A\n\n\`\`\`\n${code}\n\`\`\`\n\nAfter ![q](img/p.png) here.`);
  const plan = planImport([root], { fileBytes: 1024, imageBytes: 1e6, notes: 100, entries: 1000, depth: 8 }), a = plan.notes.find(n => n.title === 'A');
  const parsed = readNote(a, plan);
  assert.deepEqual(parsed.images.map(i => i.alt), ['q'], 'only the picture in prose is one to upload');
  const { blocks } = noteBlocks(parsed, a, plan, { media: { [parsed.images[0].file]: 'http://127.0.0.1/media/files/p.png' }, docId: n => 'doc-' + n.title });
  const json = JSON.stringify(blocks);
  assert.ok(json.includes(JSON.stringify(code)), 'the code block is stored whole: ' + json);
  assert.equal(blocks.filter(b => b.type === 'image').length, 1, 'the prose picture is its own block');
});

test('a ``` block holding an unclosed ~~~, a picture and a wiki link is one code block: nothing in it is uploaded or linked', () => {
  // A picture written in code is code: the note shows it as text, so uploading it would leave media no block uses.
  const root = tempFolder('bd-md-pic2-');
  fs.writeFileSync(path.join(root, 'p.png'), PNG); fs.writeFileSync(path.join(root, 'b.md'), '# B');
  const code = '~~~\n![p](p.png)\n[[B]] in code';
  fs.writeFileSync(path.join(root, 'a.md'), `# A\n\n\`\`\`\n${code}\n\`\`\`\n\nAfter [[B]].`);
  const plan = planImport([root], { fileBytes: 1024, imageBytes: 1e6, notes: 100, entries: 1000, depth: 8 }), a = plan.notes.find(n => n.title === 'A');
  const parsed = readNote(a, plan);
  assert.deepEqual(parsed.images, [], 'no upload from inside code');
  const blocks = noteBlocks(parsed, a, plan, { media: { [path.join(root, 'p.png')]: '/media/p' }, docId: n => 'doc-' + n.title }).blocks.slice(1);
  const json = JSON.stringify(blocks);
  assert.equal(blocks.filter(b => b.type === 'code').length, 1, 'one code block: ' + json);
  assert.ok(json.includes(JSON.stringify(code)), 'stored as written: ' + json);
  assert.equal(blocks.filter(b => b.type === 'image').length, 0);
  assert.equal((json.match(/"type":"wikilink","target":"B"/g) || []).length, 1, 'one wiki link, the prose one');
});

test('a code line that looks like "# Title" is never taken as the title', () => {
  const root = tempFolder('bd-md-title-');
  fs.writeFileSync(path.join(root, 'notes.md'), '```\n~~~\n# Fake title\n~~~\n```\n\nBody.');
  const plan = planImport([root], { fileBytes: 1024, imageBytes: 1e6, notes: 100, entries: 1000, depth: 8 });
  const note = plan.notes.find(n => n.relPath.endsWith('notes.md'));
  assert.equal(note.title, 'notes', 'the file name, not the code line');
  const parsed = readNote(note, plan);
  assert.equal(parsed.title, 'notes'); assert.ok(parsed.body.includes('# Fake title'), 'the code line stays in the body');
});

test('the same file gives the same blocks in a fresh process', () => {
  const root = tempFolder('bd-md-same-');
  fs.writeFileSync(path.join(root, 'a.md'), '# A\n\nSee [[Missing note]] and [[B]].\n\n```\n[[B]]\n```');
  fs.writeFileSync(path.join(root, 'b.md'), '# B');
  const blocksOnce = () => {
    const file = require.resolve('../main/markdown-import.js'); delete require.cache[file];
    const fresh = require(file), plan = fresh.planImport([root], { fileBytes: 1024, imageBytes: 1e6, notes: 100, entries: 1000, depth: 8 }), a = plan.notes.find(n => n.title === 'A');
    return JSON.stringify(fresh.noteBlocks(fresh.readNote(a, plan), a, plan, { docId: n => 'doc-' + n.title }).blocks);
  };
  assert.equal(blocksOnce(), blocksOnce());
});

test('a create that landed but whose reply was lost is linked up again after a restart', () => {
  const { execFileSync } = require('node:child_process');
  const base = tempFolder('bd-md-restart-'), root = path.join(base, 'Vault');
  fs.mkdirSync(root); fs.mkdirSync(path.join(base, 'profile'));
  fs.writeFileSync(path.join(root, 'a.md'), '# A\n\nWrite wiki links like this:\n\n```\n[[Other note]]\n```\n\nor `[c](b.md)`.');
  fs.writeFileSync(path.join(base, 'rows.json'), '{}');
  const run = phase => JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL('./fixtures/markdown-import-restart.mjs', import.meta.url)), base, phase], { encoding: 'utf8' }).trim().split('\n').at(-1));
  const first = run('1');
  assert.deepEqual(first.out, [['Vault', 'created'], ['A', 'draft_creation_uncertain']], 'the create landed, its reply did not');
  const second = run('2');
  assert.deepEqual(second.out, [['Vault', 'done'], ['A', 'created']], 'the restart finds the note that landed');
  assert.deepEqual(second.rows.filter(t => t === 'A'), ['A'], 'one note A');
});

// One exception to the reader's URL rule, legacy notes only (shared/safe-url.js): barkdown://doc/<id> is a retired
// store's note reference. Paper content (this import) never keeps it as a link.
test('imported barkdown-doc link stores plain text', async () => {
  const h = harness({ 'a.md': '# A\n\nSee [x](barkdown://doc/abc) here.' }, () => {});
  await h.run();
  const json = JSON.stringify([...h.rows.values()].find(r => r.title === 'A').blocks);
  assert.doesNotMatch(json, /barkdown:\/\/|"type":"link"/);
  assert.match(json, /See x here\./);
});
test('a URL with parentheses two deep stays one link', () => {
  const { markdownToBlocks } = require('../shared/portabledoc.js');
  assert.deepEqual(markdownToBlocks('[x](https://e.com/a((b))) after'), [{ type: 'paragraph', content: [{ type: 'link', href: 'https://e.com/a((b))', children: [{ type: 'text', value: 'x' }] }, { type: 'text', value: ' after' }] }]);
});
test('legacy markdownToDoc keeps barkdown-doc link', () => {
  const { markdownToDoc } = require('../shared/markdown.js');
  const { markdownToBlocks } = require('../shared/portabledoc.js');
  const [node] = markdownToDoc('[x](barkdown://doc/abc)').content[0].content;
  assert.deepEqual(node, { type: 'text', text: 'x', marks: [{ type: 'link', attrs: { href: 'barkdown://doc/abc', target: '_blank' } }] });
  assert.deepEqual(markdownToBlocks('[x](barkdown://doc/abc)'), [{ type: 'paragraph', content: [{ type: 'text', value: 'x' }] }], 'the strict Paper path does not');
});

test('an Obsidian note embed ![[b]] imports as a wiki link to that note, not a missing picture', () => {
  const root = tempFolder('bd-md-embed-');
  fs.writeFileSync(path.join(root, 'a.md'), '# A\n\n![[b]]\n\nAlso ![[Elsewhere|the other]].');
  fs.writeFileSync(path.join(root, 'b.md'), '# B');
  const plan = planImport([root], { fileBytes: 1024, imageBytes: 1e6, notes: 100, entries: 1000, depth: 8 }), a = plan.notes.find(n => n.title === 'A');
  const { blocks, missing } = noteBlocks(readNote(a, plan), a, plan, { docId: n => 'doc-' + n.title });
  const json = JSON.stringify(blocks);
  assert.equal(missing, 0);
  assert.ok(json.includes('"type":"wikilink","target":"B","docId":"doc-B"'), json);
  assert.ok(json.includes('"value":"the other"') && !json.includes('missing image'), 'a note outside the import keeps its label: ' + json);
});

test('a quoted front matter title reads the way YAML does', () => {
  assert.equal(titleAndBody("---\ntitle: 'It''s done'\n---\nx", 'a.md').title, "It's done");
  assert.equal(titleAndBody('---\ntitle: "Say \\"hi\\" \\\\ bye"\n---\nx', 'a.md').title, 'Say "hi" \\ bye');
});

test('a wiki link to a front matter alias points at the aliased note; a title equal to the alias wins', () => {
  const root = tempFolder('bd-md-alias-');
  fs.writeFileSync(path.join(root, 'a.md'), '# A\n\nSee [[Roadmap]], [[plan|the plan]], [[Later]] and [[Kept]].');
  fs.writeFileSync(path.join(root, 'b.md'), '---\naliases: [Roadmap, "Plan", Kept]\n---\n# B');
  fs.writeFileSync(path.join(root, 'c.md'), '---\nalias:\n  - Later\n---\n# C');
  fs.writeFileSync(path.join(root, 'd.md'), '# Kept');
  const plan = planImport([root], { fileBytes: 1024, imageBytes: 1e6, notes: 100, entries: 1000, depth: 8 }), a = plan.notes.find(n => n.title === 'A');
  assert.deepEqual(plan.notes.find(n => n.title === 'B').aliases, ['Roadmap', 'Plan', 'Kept']);
  const json = JSON.stringify(noteBlocks(readNote(a, plan), a, plan, { docId: n => 'doc-' + n.title }).blocks);
  assert.equal((json.match(/"type":"wikilink","target":"B","docId":"doc-B"/g) || []).length, 2, 'both aliases of B link to B: ' + json);
  assert.ok(json.includes('"type":"wikilink","target":"C","docId":"doc-C"'), 'a dash-list alias: links: ' + json);
  assert.ok(json.includes('"type":"wikilink","target":"Kept","docId":"doc-Kept"'), 'the note titled Kept keeps the link: ' + json);
  assert.ok(!json.includes('[['), 'no link stays plain text: ' + json);
});

test('a Markdown file keeps all six heading levels under its locked title, including marked headings', () => {
  const root = tempFolder('bd-md-headings-');
  const source = '# Title\n\n# One\n\n## Two\n\n### Three\n\n#### Four\n\n##### **Five**\n\n###### Six\n';
  fs.writeFileSync(path.join(root, 'a.md'), source);
  const plan = planImport([root]), note = plan.notes.find(n => n.kind === 'file');
  const { blocks } = noteBlocks(readNote(note, plan), note, plan, { docId: n => 'doc-' + n.title });
  assert.equal(blocks[0].locked, true);
  assert.deepEqual(blocks.map(b => b.level), [1, 1, 2, 3, 4, 5, 6]);
  assert.equal(toMarkdown(blocks), source);
});

test('a Markdown file keeps the first number of each numbered list, zero included, and exports it again', () => {
  const root = tempFolder('bd-md-numbers-');
  const source = '# Title\n\n5. Five\n6. Six\n\nThen\n\n0. Zero\n1. One\n\nThen\n\n1. First\n2. Second\n\nThen\n\n999999999. Last\n';
  fs.writeFileSync(path.join(root, 'a.md'), source);
  const plan = planImport([root]), note = plan.notes.find(n => n.kind === 'file');
  const { blocks } = noteBlocks(readNote(note, plan), note, plan, { docId: n => 'doc-' + n.title });
  assert.deepEqual(blocks.filter(b => b.type === 'list').map(b => b.start), [5, 0, undefined, 999999999]);
  assert.equal(toMarkdown(blocks), source);
});

for (const [name, list, blocks] of [
  ['a checkbox under a checkbox', '- [ ] A\n  - [x] B\n    - [ ] C\n- [x] D',
    ['task', [false, 'A', ['task', [true, 'B', ['task', [false, 'C']]]]], [true, 'D']]],
  ['checkboxes under a bullet', '- A\n  - [ ] B\n  - [x] C\n- D', ['bullet', [null, 'A', ['task', [false, 'B'], [true, 'C']]], [null, 'D']]],
  ['a checkbox under a number', '3. A\n   - [x] B\n4. C', ['ordered', [null, 'A', ['task', [true, 'B']]], [null, 'C']]],
  ['a bullet and a number under a checkbox', '- [x] A\n  - B\n  1. C', ['task', [true, 'A', ['bullet', [null, 'B']], ['ordered', [null, 'C']]]]],
]) test('a Markdown file keeps ' + name + ' and exports it again', () => {
  const root = tempFolder('bd-md-nested-tasks-'), source = '# Title\n\n' + list + '\n';
  fs.writeFileSync(path.join(root, 'a.md'), source);
  const plan = planImport([root]), note = plan.notes.find(n => n.kind === 'file');
  const imported = noteBlocks(readNote(note, plan), note, plan, { docId: n => 'doc-' + n.title }).blocks;
  // [kind, ...items], an item as [checked or null, words, ...its lists].
  const words = item => (Array.isArray(item) ? item : item.content).map(part => part.value).join('');
  const shape = block => [block.task ? 'task' : block.ordered ? 'ordered' : 'bullet',
    ...block.items.map(item => [item.checked ?? null, words(item), ...(item.children || []).map(shape)])];
  assert.deepEqual(imported.slice(1).map(shape), [blocks]);
  assert.equal(toMarkdown(imported), source);
});

test('a checkbox beside a plain item keeps its box, and a wrapped line stays with its checkbox', () => {
  const items = markdownToDoc('- a\n- [x] b\n  more\n- [ ] c').content;
  assert.deepEqual(items.map(list => [list.type, list.content.map(item => [item.attrs?.checked ?? null, item.content[0].content.map(n => n.text).join('')])]),
    [['bulletList', [[null, 'a']]], ['taskList', [[true, 'b more'], [false, 'c']]]]);
});

test('a heading indented by up to three spaces is the note title', () => {
  const { title, body } = titleAndBody('  # Plan\n\ntext', 'x.md');
  assert.equal(title, 'Plan');
  assert.ok(!body.includes('# Plan'), body);
});

test('a Notion database .csv imports as a table note and its _all twin is skipped', () => {
  const base = tempFolder('bd-md-csv-'), root = path.join(base, 'Export');
  const write = (rel, body) => { const file = path.join(root, rel); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, body); };
  const csv = '﻿Name,Notes,Tags\r\nAlpha,"one, two",x\r\n"Say ""hi""","line one\r\nline two"\r\n';
  write(`Tasks ${HEX}.csv`, csv);
  write(`Tasks ${HEX}_all.csv`, csv);
  write(`Tasks ${HEX}/Alpha ${HEX}.md`, '# Alpha\n\nA row page.');
  write('Huge.csv', 'n\n' + '1\n'.repeat(1001));
  const plan = planImport([root]);
  assert.deepEqual(plan.notes.map(n => [n.relPath, n.kind, n.title, n.parentKey && plan.notes.find(p => p.key === n.parentKey).relPath]), [
    ['Export', 'folder', 'Export', null],
    [`Export/Tasks ${HEX}.csv`, 'csv', 'Tasks', 'Export'],
    [`Export/Tasks ${HEX}/Alpha ${HEX}.md`, 'file', 'Alpha', `Export/Tasks ${HEX}.csv`],
  ]);
  assert.deepEqual(plan.skipped.map(s => [s.path, s.reason]), [['Export/Huge.csv', 'more than 1000 rows']]);
  const note = plan.notes[1], parsed = readNote(note, plan);
  assert.equal(parsed.title, 'Tasks');
  const cell = value => value ? [{ type: 'text', value }] : [];
  assert.deepEqual(noteBlocks(parsed, note, plan, { docId: n => 'doc-' + n.title }).blocks, [
    { id: 'tpl-title', type: 'heading', level: 1, role: 'title', locked: true, text: 'Tasks' },
    { id: 'import-0', type: 'table', head: ['Name', 'Notes', 'Tags'].map(cell), rows: [['Alpha', 'one, two', 'x'].map(cell), ['Say "hi"', 'line one\nline two', ''].map(cell)] },
  ]);
});

test('an Obsidian [!warning] callout imports as a callout with its title and body', () => {
  const root = tempFolder('bd-md-callout-');
  fs.writeFileSync(path.join(root, 'a.md'), '# A\n\n> [!warning] Mind the gap\n> Keep a **copy** first.\n>\n> Then [[B]].\n\n'
    + '> [!NOTE]\n> GitHub style.\n\n> [!tip]- Folded\n> Hidden.\n\n> [!custom] Odd\n\n> A plain quote.\n\n```\n> [!note] Code\n```\n');
  fs.writeFileSync(path.join(root, 'b.md'), '# B');
  const plan = planImport([root], { fileBytes: 4096, imageBytes: 1e6, notes: 100, entries: 1000, depth: 8 }), a = plan.notes.find(n => n.title === 'A');
  const body = noteBlocks(readNote(a, plan), a, plan, { docId: n => 'doc-' + n.title }).blocks.slice(1).map(({ id, ...block }) => block);
  assert.deepEqual(body[0], { type: 'callout', tone: 'warning', title: 'Mind the gap', content: [{ type: 'text', value: 'Keep a ' },
    { type: 'strong', children: [{ type: 'text', value: 'copy' }] }, { type: 'text', value: ' first.' }, { type: 'text', value: '\n' }, { type: 'text', value: '\n' },
    { type: 'text', value: 'Then ' }, { type: 'wikilink', target: 'B', docId: 'doc-B', children: [{ type: 'text', value: 'B' }] }, { type: 'text', value: '.' }] });
  assert.deepEqual(body[1], { type: 'callout', tone: 'info', content: [{ type: 'text', value: 'GitHub style.' }] }, 'a GitHub alert has no title');
  assert.deepEqual(body[2], { type: 'callout', tone: 'success', title: 'Folded', collapsible: true, collapsed: true, content: [{ type: 'text', value: 'Hidden.' }] });
  assert.deepEqual(body[3], { type: 'callout', tone: 'info', title: 'Odd', content: [] }, 'an unknown type is still a callout');
  assert.equal(body[4].type, 'blockquote');
  assert.equal(body[5].type, 'code');
  assert.ok(JSON.stringify(body[5]).includes('> [!note] Code'), 'a callout written in code stays code');
  assert.equal(body.length, 6);
});

// Only a leading H1 is the note title. One further down is body content: it stays where it is and
// the title falls back to the file name.
test('a leading H1 is the title, after any blank lines, and leaves the body', () => {
  for (const [text, body] of [['# Plan\n\ntext', 'text'], ['\n\n\n# Plan\n\ntext\n', 'text\n'], ['   # Plan #\ntext', 'text'],
    ['---\ntags: [a]\n---\n\n# Plan\n\ntext', 'text']]) {
    assert.deepEqual(titleAndBody(text, 'file.md'), { title: 'Plan', aliases: [], body }, JSON.stringify(text));
  }
});

test('an H1 after a paragraph stays in the body and the file name is the title', () => {
  for (const text of ['Intro paragraph.\n\n# Section\n\nMore text.', '\n\nIntro\n# Section', '- item\n\n# Section\n',
    '## Sub\n\n# Section\n\ntext', '> quote\n\n# Section']) {
    assert.deepEqual(titleAndBody(text, 'Meeting notes.md'), { title: 'Meeting notes', aliases: [], body: text.replace(/^\n+/, '') }, JSON.stringify(text));
  }
  assert.equal(titleAndBody('Intro\n\n# Section', '').title, 'Untitled', 'no file name falls back to Untitled');
});

test('an H1 after a code block stays in the body', () => {
  for (const text of ['```\nx\n```\n\n# Section', '    code\n\n# Section']) {
    assert.deepEqual(titleAndBody(text, 'a.md'), { title: 'a', aliases: [], body: text }, JSON.stringify(text));
  }
  const fenced = '```\n# not a title\n```\n\n# Section';
  assert.deepEqual(titleAndBody(fenced, 'a.md'), { title: 'a', aliases: [], body: fenced }, 'an H1 inside a fence is code');
});

test('a mid-note H1 after front matter stays in the body, even with the title text', () => {
  const plain = '---\ntags: [a]\n---\nIntro\n\n# Section';
  assert.deepEqual(titleAndBody(plain, 'a.md'), { title: 'a', aliases: [], body: 'Intro\n\n# Section' });
  const titled = '---\ntitle: Section\n---\nIntro\n\n# Section';
  assert.deepEqual(titleAndBody(titled, 'a.md'), { title: 'Section', aliases: [], body: 'Intro\n\n# Section' }, 'only a leading duplicate is dropped');
  assert.deepEqual(titleAndBody('---\ntitle: Plan\n---\n\n# plan\n\ntext', 'a.md'), { title: 'Plan', aliases: [], body: 'text' }, 'a leading duplicate still goes');
  assert.deepEqual(titleAndBody('---\ntitle: Plan\n---\n# Other\n\ntext', 'a.md'), { title: 'Plan', aliases: [], body: '# Other\n\ntext' }, 'a leading H1 unlike the title stays');
});

test('an empty front matter block (--- then ---, as Jekyll and Obsidian write it) is metadata, not two dividers', () => {
  for (const eol of ['\n', '\r\n']) {
    const text = ['---', '---', '# Real title', '', 'Body text', ''].join(eol);
    assert.deepEqual(titleAndBody(text, 'a.md'), { title: 'Real title', aliases: [], body: 'Body text\n' }, JSON.stringify(text));
  }
  assert.deepEqual(titleAndBody('---\n...\nBody', 'a.md'), { title: 'a', aliases: [], body: 'Body' }, 'YAML\'s ... closes it too');
  assert.deepEqual(titleAndBody('---\n---', 'a.md'), { title: 'a', aliases: [], body: '' }, 'a file that is only the block');
  const later = '---\n---\n# Plan\n\nIntro\n\n---\n\nMore';
  assert.deepEqual(titleAndBody(later, 'a.md'), { title: 'Plan', aliases: [], body: 'Intro\n\n---\n\nMore' }, 'a divider further down stays in the body');
  const root = tempFolder('bd-md-empty-front-');
  fs.writeFileSync(path.join(root, 'post.md'), '---\n---\n# Launch notes\n\nShipped.\n');
  const plan = planImport([root], { fileBytes: 4096, imageBytes: 1e6, notes: 100, entries: 1000, depth: 8 });
  const note = plan.notes.find(n => n.kind === 'file');
  assert.equal(note.title, 'Launch notes');
  const blocks = noteBlocks(readNote(note, plan), note, plan, { docId: n => 'doc-' + n.title }).blocks;
  assert.deepEqual(blocks.slice(1).map(b => b.type), ['paragraph'], JSON.stringify(blocks));
});

test('an imported note keeps its mid-note H1 as a heading block', () => {
  const root = tempFolder('bd-md-mid-h1-');
  fs.writeFileSync(path.join(root, 'Notes.md'), 'Intro paragraph.\n\n# Section\n\nMore text.\n');
  fs.writeFileSync(path.join(root, 'Lead.md'), '\n# Lead title\n\nBody.\n');
  const plan = planImport([root], { fileBytes: 4096, imageBytes: 1e6, notes: 100, entries: 1000, depth: 8 });
  assert.deepEqual(plan.notes.filter(n => n.kind === 'file').map(n => n.title).sort(), ['Lead title', 'Notes']);
  const note = plan.notes.find(n => n.title === 'Notes'), parsed = readNote(note, plan);
  assert.equal(parsed.title, 'Notes');
  assert.equal(parsed.body, 'Intro paragraph.\n\n# Section\n\nMore text.\n');
  const blocks = noteBlocks(parsed, note, plan, { docId: n => 'doc-' + n.title }).blocks;
  assert.deepEqual(blocks[0], { id: 'tpl-title', type: 'heading', level: 1, role: 'title', locked: true, text: 'Notes' });
  const headings = blocks.slice(1).filter(b => b.type === 'heading');
  assert.equal(headings.length, 1, JSON.stringify(blocks));
  assert.equal(headings[0].level, 1);
  assert.ok(JSON.stringify(headings[0]).includes('Section'), JSON.stringify(headings[0]));
  const lead = plan.notes.find(n => n.title === 'Lead title'), leadBlocks = noteBlocks(readNote(lead, plan), lead, plan, { docId: n => 'doc-' + n.title }).blocks;
  assert.equal(leadBlocks.filter(b => b.type === 'heading').length, 1, 'a leading H1 is only the title: ' + JSON.stringify(leadBlocks));
});
