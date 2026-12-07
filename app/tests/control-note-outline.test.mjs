import test from 'node:test';
import assert from 'node:assert/strict';
import { mountControl } from '../renderer/src/control.js';

const text = value => [{ type: 'text', value }];
function fixture(blocks, controllers = new Map()) {
  const state = { profileId: 'A', generation: 1, documents: [], barkparkDocs: [{ id: 'plan', title: 'Release plan' }], pages: { roots: [], children: {} }, settings: {} };
  const answers = new Map(); let invoke, id = 0;
  const api = { docs: { list: async () => [] }, barkpark: { get: async note => ({ id: note, rev: 4, blocks }) }, control: { onInvoke(fn) { invoke = fn; }, result: async answer => { answers.set(answer.id, answer); } } };
  mountControl({ state, api, controllers, DIRECT: 'direct', refreshLibrary: async () => { throw new Error('the cached library holds the note'); } });
  return async note => { const key = ++id; await invoke({ id: key, command: 'note.outline', args: { note } }); return answers.get(key); };
}

test('note outline of a note with h1, h2, h3 prints them nested with the word count and reading minutes', async () => {
  const outline = fixture([
    { type: 'paragraph', content: text('Read this before the release.') },
    { type: 'heading', level: 1, text: 'Plan' },
    { type: 'heading', level: 2, text: 'Scope' },
    { type: 'paragraph', content: [{ type: 'text', value: 'Nothing ' }, { type: 'strong', children: text('big') }] },
    { type: 'heading', level: 3, content: [{ type: 'em', children: text('Risks') }] },
    { type: 'paragraph', content: text('word '.repeat(450).trim()) },
  ]);
  const answer = await outline('Release plan');
  assert.equal(answer.ok, true, answer.error);
  // 5 + Plan + Scope + 2 + Risks + 450 words; 460 / 230 is 2 minutes.
  assert.deepEqual(answer.result, { id: 'plan', title: 'Release plan', words: 460, minutes: 2, text: 'Plan\n  Scope\n    Risks\n460 words · 2 min read' });
});

test('note outline leaves out the title heading, and reads unsaved typing from an open tab', async () => {
  const saved = [{ type: 'heading', level: 1, text: 'Release plan' }, { type: 'heading', level: 2, text: 'Old' }];
  assert.equal((await fixture(saved)('plan')).result.text, 'Old\n1 word · 1 min read');
  const tab = { type: 'doc', tab: { source: 'barkpark', path: ['plan'] }, isDirty: () => true, markdown: () => '# Release plan\n\n## Typed\n\nOne two\n\n### Deeper' };
  const answer = await fixture(saved, new Map([['tab', tab]]))('Release plan');
  assert.deepEqual(answer.result, { id: 'plan', title: 'Release plan', words: 4, minutes: 1, unsaved: true, text: 'Typed\n  Deeper\n4 words · 1 min read' });
});
