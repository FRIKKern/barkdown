// What lies on disk about words that were not known to be saved (main/paper-unsaved.js): one marker a draft, with the text
// the words were written on. What the next opening makes of it is in paper-kept-words.test.mjs.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createUnsavedWords } = require('../main/paper-unsaved.js');

const fakeStore = () => { const files = new Map(); return { files, readJson: (name, fallback) => files.has(name) ? structuredClone(files.get(name)) : fallback, writeJson: (name, value) => files.set(name, structuredClone(value)) }; };
const words = (store, profileId = 'P') => createUnsavedWords({ store, profileId, readDraft: key => ({ key, retainedAt: '2026-11-18T23:00:00.000Z', content: { documentId: key.startsWith('note') ? 'note' : 'other' } }) });
const at = { id: 'note', paperOwner: 'o' }, blocks = [{ id: 'a', type: 'paragraph' }];

test('a marker keeps the text the words were written on, whatever revision the note is at, until it is cleared', () => {
  const store = fakeStore(), unsaved = words(store), marker = { note: 'o:note', session: 's', run: 1, blocks, title: 'Trip', at: '2026-11-18T23:00:00.000Z' };
  unsaved.mark({ ...at, key: 'note-draft', session: 's', run: 1, blocks, title: 'Trip' });
  assert.deepEqual(store.files.get('paper-unsaved.json').drafts, { 'note-draft': marker });
  assert.deepEqual(unsaved.find({ ...at, run: 1 }), [{ ...marker, key: 'note-draft', here: true }]);
  assert.equal(unsaved.find({ ...at, run: 2 })[0].here, false, 'another window');
  assert.deepEqual(unsaved.find({ ...at, paperOwner: null }), [], 'another library owner is another note');
  assert.deepEqual(words(store, 'Q').find(at), [], 'another profile');
  unsaved.clear({ ...at, key: 'note-draft' });
  assert.deepEqual(unsaved.find(at), []);
});

test('one marker a draft: a tab replaces only its own, and clearing one leaves the others', () => {
  const unsaved = words(fakeStore()), keys = () => unsaved.find(at).map(m => m.key).sort();
  unsaved.mark({ ...at, key: 'note-1', session: 'a', blocks }); unsaved.mark({ ...at, key: 'note-2', session: 'b', blocks }); unsaved.mark({ ...at, key: 'note-3', session: 'a', blocks });
  assert.deepEqual(keys(), ['note-2', 'note-3']);
  unsaved.clear({ ...at, session: 'b' }); assert.deepEqual(keys(), ['note-3']);
  unsaved.clear({ ...at }); assert.deepEqual(keys(), ['note-3'], 'neither a draft nor a tab is named: nothing goes');
  unsaved.clear({ ...at, paperOwner: null, key: 'note-3' }); assert.deepEqual(keys(), ['note-3'], 'another note');
});

test('a marker needs a draft of the same note', () => {
  const unsaved = words(fakeStore());
  assert.throws(() => unsaved.mark({ ...at, key: 'other-draft', blocks }), /another note/);
  assert.throws(() => unsaved.mark({ ...at, blocks }), /are required/);
});

test('a marker from before it held that text is found as it lies there', () => {
  const store = fakeStore(), old = { key: 'note-draft', rev: 3, refusedRev: 4, base: 'f'.repeat(64), at: 'x' };
  store.writeJson('paper-unsaved.json', { version: 1, profileId: 'P', notes: { 'o:note': old } });
  const unsaved = words(store); assert.deepEqual(unsaved.find(at), [old]);
  unsaved.mark({ ...at, key: 'note-new', session: 'a', blocks }); assert.equal(unsaved.find(at).length, 2, 'a new one does not take its place');
  unsaved.clear({ ...at, key: 'note-draft' }); assert.deepEqual(unsaved.find(at).map(m => m.key), ['note-new']);
});
