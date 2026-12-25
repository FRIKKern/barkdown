// `note edit --rev` is made on the text `note read` printed at that revision (renderer/src/control.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mountControl } from '../renderer/src/control.js';

function fixture() {
  const state = { profileId: 'A', generation: 1, documents: [], barkparkDocs: [{ id: 'plan', title: 'Release plan' }], pages: { roots: [], children: {} }, settings: {} };
  const answers = new Map(), sent = [], paper = { rev: 4, text: 'One', alone: true };
  let invoke, id = 0, reads = 0;
  const read = () => ({ id: 'plan', title: 'Release plan', rev: paper.rev, blocks: [{ id: 'a', type: 'paragraph', content: [{ type: 'text', value: paper.text }] }], binding: 'read ' + ++reads });
  const after = () => { paper.rev++; return paper.alone ? read() : null; };
  const api = {
    docs: { list: async () => [], applyEdit: async edit => { sent.push(edit); const now = after(); return { id: 'edit', afterRev: paper.rev, read: now }; }, agentEdit: async () => ({ id: 'edit', summary: 'Added', afterRev: paper.rev }), undoAgentEdit: async () => { const now = after(); return { rev: paper.rev, read: now }; } },
    barkpark: { get: async () => read() },
    control: { onInvoke(fn) { invoke = fn; }, result: async answer => { answers.set(answer.id, answer); } },
  };
  mountControl({ state, api, controllers: new Map(), DIRECT: 'direct', refreshLibrary: async () => {} });
  const run = async (command, args) => { const key = ++id; await invoke({ id: key, command, args: { note: 'plan', ...args } }); return answers.get(key); };
  return { run, sent, paper };
}

test('note edit --rev is made on the text note read printed', async () => {
  const { run, sent } = fixture();
  const read = await run('note.read');
  const edit = await run('note.edit', { markdown: 'New', mode: 'replace', rev: read.result.rev });
  assert.equal(edit.ok, true, edit.error);
  assert.deepEqual([sent[0].baseRev, sent[0].binding], [4, 'read 1']);
});

test('note edit --rev goes on from the revision the last edit or Undo printed', async () => {
  const { run, sent } = fixture();
  await run('note.read');
  const first = await run('note.edit', { markdown: 'One', rev: 4 });
  assert.equal((await run('note.edit', { markdown: 'Two', rev: first.result.rev })).ok, true);
  const undone = await run('note.undo');
  assert.equal((await run('note.edit', { markdown: 'Three', rev: undone.result.rev })).ok, true);
  assert.deepEqual(sent.map(edit => edit.baseRev), [4, 5, 7]);
});

test('note edit --rev asks for the note to be read when that revision was not', async () => {
  const { run, sent, paper } = fixture();
  assert.match((await run('note.edit', { markdown: 'New', rev: 4 })).error, /Read the note again/);
  await run('note.read');
  paper.rev = 5;
  assert.match((await run('note.edit', { markdown: 'New', rev: 5 })).error, /Read the note again/);
  assert.deepEqual(sent, []);
});

test('note edit without --rev adds to the note as it is now', async () => {
  const { run, sent } = fixture();
  assert.equal((await run('note.edit', { markdown: 'New' })).ok, true);
  assert.deepEqual([sent[0].baseRev, sent[0].binding], [4, 'read 1']);
});

test('note edit --rev asks for a new read when two reads showed different text', async () => {
  const { run, sent, paper } = fixture();
  await run('note.read');
  paper.text = 'Two';
  await run('note.read');
  assert.match((await run('note.edit', { markdown: 'New', mode: 'replace', rev: 4 })).error, /Read the note again/);
  assert.deepEqual(sent, []);
  await run('note.read');
  assert.equal((await run('note.edit', { markdown: 'New', mode: 'replace', rev: 4 })).ok, true);
  assert.equal(sent[0].binding, 'read 3');
});

test('note edit --rev goes on only from text that was read', async () => {
  const { run, sent, paper } = fixture();
  const added = await run('note.edit', { markdown: 'Added' });
  assert.match((await run('note.edit', { markdown: 'New', mode: 'replace', rev: added.result.rev })).error, /Read the note again/, 'an edit without --rev did not read the note');
  await run('note.read');
  paper.alone = false;
  const edited = await run('note.edit', { markdown: 'More', rev: paper.rev });
  assert.match((await run('note.edit', { markdown: 'New', mode: 'replace', rev: edited.result.rev })).error, /Read the note again/, 'the note holds more than that edit');
  assert.equal(sent.length, 2);
});
