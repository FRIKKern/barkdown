// The assistant's edits to a Paper, and their Undo, are made on the text that was read (main/agent-edits.js,
// main/paper-view.js, `note edit` in renderer/src/control.js). A small library in memory behind `fetch`.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { tempFolder } from './lib/temp-folder.mjs';
const require = createRequire(import.meta.url);
const barkpark = require('../main/barkpark');
const { createAgentEdits } = require('../main/agent-edits');
const { createStore } = require('../main/store');

const config = { enabled: true, writes: true, server: 'https://library.invalid', dataset: 'production' };
const para = (id, value) => ({ id, type: 'paragraph', content: [{ type: 'text', value }] });
const table = cell => ({ id: 'table', type: 'table', head: ['First', 'Second'], rows: [[cell, 'B']] });
const reversed = value => (Array.isArray(value) ? value.map(reversed)
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).reverse().map(([k, v]) => [k, reversed(v)])) : value);
const CHANGED = { status: 409, message: /changed since (it was read|this edit)/ };

function setup(t, rev = 3) {
  const lib = { rev, blocks: [para('a', 'One'), table('A')], writes: [], away: false };
  t.mock.method(globalThis, 'fetch', async (url, { method = 'GET', body } = {}) => {
    const { pathname } = new URL(url);
    if (method === 'GET' && pathname === '/v1/data/doc/production/paper/note') {
      if (lib.away) throw new TypeError('fetch failed');
      return Response.json({ _id: 'note', _rev: 'row', title: 'Note', ...(lib.rev === null ? {} : { rev: lib.rev }), blocks: lib.reversed ? reversed(lib.blocks) : lib.blocks });
    }
    if (method === 'POST' && pathname === '/v1/plugins/bulldocs/papers/note/ops') {
      const { ops, ifRev } = JSON.parse(body);
      if (ifRev !== (lib.rev ?? 0)) return Response.json({ error: { code: 'precondition_failed' } }, { status: 412 });
      lib.writes.push(ifRev);
      for (const op of ops) {
        if (op.op === 'append-block') lib.blocks = [...lib.blocks, op.block];
        else if (op.op === 'remove-block') lib.blocks = lib.blocks.filter(b => b.id !== op.id);
        else if (op.op === 'patch-block') lib.blocks = lib.blocks.map(b => (b.id === op.id ? { ...b, ...op.patch } : b));
        else if (op.op === 'replace-block') lib.blocks = lib.blocks.map(b => (b.id === op.id ? op.block : b));
        else throw new Error('Unexpected op ' + op.op);
      }
      lib.rev = (lib.rev ?? 0) + 1;
      return Response.json({ ok: true, rev: lib.rev, op_count: ops.length });
    }
    return Response.json({}, { status: 404 });
  });
  const store = createStore(tempFolder('bd-agent-paper-')), edits = createAgentEdits({ store, documents: {} });
  const read = async () => { const p = await barkpark.getPaper(config, 'note'); return { baseRev: p.rev, view: p.view }; };
  const append = (from, markdown = 'From the assistant') => edits.apply({ id: 'bp:note', mode: 'append', markdown, ...from }, config);
  return { lib, store, edits, read, append };
}

test('an edit and its Undo work as before, also on a note without a revision', async t => {
  for (const rev of [3, null]) {
    const env = setup(t, rev), before = env.lib.blocks;
    const edit = await env.append(await env.read());
    assert.equal(env.lib.blocks.length, 3);
    await env.edits.undo('bp:note', edit.id, config);
    assert.deepEqual(env.lib.blocks, before);
    assert.deepEqual(env.lib.writes, [rev ?? 0, (rev ?? 0) + 1]);
    t.mock.restoreAll();
  }
});

for (const [name, act] of [
  ['an edit', (env, from) => env.edits.apply({ id: 'bp:note', mode: 'replace', markdown: 'New body', ...from }, config)],
  ['a table edit', (env, from) => env.edits.applyTable({ id: 'bp:note', blockId: 'table', cells: [{ row: 0, column: 0, text: 'C' }], ...from }, config)],
]) test(`${name} is made on the text that was read`, async t => {
  const env = setup(t), from = await env.read();
  env.lib.blocks = [para('a', 'Theirs'), table('Theirs')];
  const theirs = structuredClone(env.lib.blocks);
  await assert.rejects(act(env, from), CHANGED);
  assert.deepEqual([env.lib.writes, env.lib.blocks], [[], theirs]);
  await act(env, await env.read());
  assert.equal(env.lib.writes.length, 1, 'read again, it goes through');
});

test('the next edit and Undo follow the note as the last edit left it', async t => {
  const env = setup(t);
  const first = await env.append(await env.read());
  const second = await env.append({ baseRev: first.afterRev, view: first.view }, 'One more');
  assert.equal(env.lib.writes.length, 2, 'the assistant can go on without reading again');
  env.lib.blocks = [para('a', 'Theirs')];
  await assert.rejects(env.append({ baseRev: second.afterRev, view: second.view }), CHANGED);
  await assert.rejects(env.edits.undo('bp:note', second.id, config), CHANGED);
  assert.deepEqual(env.lib.blocks, [para('a', 'Theirs')]);
});

test('the order of keys in the answer does not matter', async t => {
  const env = setup(t), from = await env.read();
  env.lib.reversed = true;
  const edit = await env.append(from);
  env.lib.reversed = false;
  await env.edits.undo('bp:note', edit.id, config);
  assert.equal(env.lib.writes.length, 2);
});

test('an edit that cannot be read back is reported saved, and the note is read again before the next', async t => {
  const env = setup(t), from = await env.read(), fetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => { const answer = await fetch(url, options); if (options.method === 'POST') env.lib.away = true; return answer; });
  const edit = await env.append(from);
  assert.equal(edit.afterRev, 4);
  env.lib.away = false;
  await assert.rejects(env.append({ baseRev: edit.afterRev, view: edit.view }), CHANGED);
  await assert.rejects(env.edits.undo('bp:note', edit.id, config), { status: 409, message: /could not be compared/ });
  assert.equal(env.lib.writes.length, 1);
  await env.append(await env.read());
  assert.equal(env.lib.writes.length, 2);
});

test('Undo still works for an edit an earlier version saved', async t => {
  const env = setup(t), edit = await env.append(await env.read());
  const folder = path.join(env.store.dir(), 'agent-edits');
  for (const name of fs.readdirSync(folder).filter(name => /\.json$/.test(name) && name !== 'paper-owner-key.json')) {
    const { afterBlocks, ...earlier } = JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8'));
    assert.ok(afterBlocks);
    fs.writeFileSync(path.join(folder, name), JSON.stringify(earlier));
  }
  await env.edits.undo('bp:note', edit.id, config);
  assert.equal(env.lib.blocks.length, 2);
});

for (const [name, act] of [
  ['the next edit', (env, edit) => env.edits.apply({ id: 'bp:note', mode: 'replace', markdown: 'New body', baseRev: edit.afterRev, view: edit.view }, config)],
  ['Undo', (env, edit) => env.edits.undo('bp:note', edit.id, config)],
]) test(`${name} asks for a read when the note holds more than the last edit`, async t => {
  const env = setup(t), from = await env.read(), fetch = globalThis.fetch;
  let once = true;
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => { const answer = await fetch(url, options); if (options.method === 'POST' && once) { once = false; env.lib.blocks = env.lib.blocks.map(b => (b.id === 'a' ? para('a', 'Theirs') : b)); } return answer; });
  const edit = await env.append(from);
  await assert.rejects(act(env, edit), { status: 409 });
  assert.deepEqual([env.lib.blocks[0], env.lib.writes.length], [para('a', 'Theirs'), 1]);
});

test('fields the library adds to an edited block do not ask for a new read', async t => {
  const env = setup(t), from = await env.read(), fetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => { const answer = await fetch(url, options); if (options.method === 'POST') env.lib.blocks = env.lib.blocks.map(b => (/^agent-/.test(b.id) ? { ...b, saved: true } : b)); return answer; });
  const first = await env.append(from), second = await env.append({ baseRev: first.afterRev, view: first.view }, 'One more');
  await env.edits.undo('bp:note', second.id, config);
  assert.equal(env.lib.blocks.length, 3);
});
