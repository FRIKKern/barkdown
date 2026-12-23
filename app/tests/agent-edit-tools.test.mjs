// The tools an assistant is given, over both paths (the MCP server of Claude Code and Codex, and the API loop): one
// reading, then several edits on the numbers in it. Only the Barkpark server and the model are replaced.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { startFakeBarkpark } from './fixtures/sync-barkpark-fake.mjs';
import { tempFolder } from './lib/temp-folder.mjs';
const require = createRequire(import.meta.url), here = path.dirname(fileURLToPath(import.meta.url));
const { createStore } = require('../main/store');
const agent = require('../main/agent');

const t = value => ({ type: 'text', value }), p = (id, value) => ({ id, type: 'paragraph', content: [t(value)] });
const title = { id: 'tpl-title', type: 'heading', level: 1, role: 'title', locked: true, text: 'Trip' };
const link = { type: 'wikilink', target: 'Plan 2026', docId: 'paper-77', children: [t('the plan')] };
const blocks = [title, p('a', 'Intro'), p('b', 'Call Kari at 99 88 77'), { id: 'c', type: 'paragraph', content: [t('We folow '), link, t('.')] }];

async function library(context, given) {
  const server = await startFakeBarkpark({ dataset: 'library' });
  context.after(() => server.close());
  server.blockProof = true;
  const { workspace, project, dataset, token } = server;
  server.put('paper', 'note', { title: 'Trip', blocks: given });
  return { config: { enabled: true, writes: true, server: server.url, workspace, project, dataset, token }, row: () => server.get('paper', 'note').blocks };
}
async function overMcp(context, config) {
  const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(here, '..', 'main', 'mcp-server.js'), tempFolder('bd-edit-tools-')], env: { ...process.env, BARKDOWN_RUN_CONNECTION: JSON.stringify(config) } });
  const client = new Client({ name: 'edit-tools', version: '1' });
  await client.connect(transport);
  context.after(() => client.close());
  return async calls => { const out = []; for (const [name, args] of calls) { const r = await client.callTool({ name, arguments: args }); out.push({ text: r.content[0].text, error: Boolean(r.isError) }); } return out; };
}
async function overApi(context, config) {
  const storeDir = tempFolder('bd-edit-tools-');
  createStore(storeDir);
  return async calls => {
    const out = [];
    let turn = 0;
    agent.setClientFactory(() => ({ messages: { stream(params) {
      if (turn) { const [result] = params.messages.at(-1).content; out.push({ text: String(result.content), error: Boolean(result.is_error) }); }
      const call = calls[turn++];
      return { on() { return this; }, finalMessage: async () => call ? { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't' + turn, name: call[0], input: call[1] }] } : { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done.' }] } };
    } } }));
    await new Promise((resolve, reject) => agent.start({ chatId: 'c', messages: [{ role: 'user', content: 'go' }], context: {}, storeDir, connection: config, settings: { apiKey: 'test', forceOnline: true },
      send: event => { if (event.type === 'done') resolve(); if (event.type === 'error') reject(new Error(event.message)); } }));
    return out;
  };
}
const read = ['read_document', { id: 'bp:note' }], edit = (blockIndex, markdown) => ['edit_document', { id: 'bp:note', mode: 'replace_block', blockIndex, markdown, summary: 'x' }];

for (const [name, open] of [['the MCP server', overMcp], ['the API loop', overApi]]) {
  test('three edits after one reading change the three blocks that were read: ' + name, async context => {
    const f = await library(context, blocks), run = await open(context, f.config);
    const out = await run([read, edit(1, 'Intro one\n\nIntro two'), edit(3, 'We follow [[Plan 2026|the plan]].'), edit(2, 'Call Kari at 11 22 33'), edit(1, 'Intro again')]);
    assert.match(out[0].text, /We folow \[\[Plan 2026\|the plan\]\]\./);
    assert.deepEqual(out.map(o => o.error), [false, false, false, false, true], JSON.stringify(out));
    assert.match(out[4].text, /Block 1 is not in the document as you last read it\. Read the document again/);
    assert.deepEqual(f.row().map(b => b.content ?? b.text), ['Trip', [t('Intro one')], [t('Intro two')], [t('Call Kari at 11 22 33')], [t('We follow '), link, t('.')]]);
    const again = await run([read, edit(2, 'Second')]);
    assert.equal(again[1].error, false, again[1].text);
    assert.deepEqual(f.row()[2].content, [t('Second')]);
  });
}

const append = markdown => ['edit_document', { id: 'bp:note', mode: 'append', markdown, summary: 'x' }];
for (const [name, open] of [['the MCP server', overMcp], ['the API loop', overApi]]) test('a link taken out of one block is the same link when it is put into another: ' + name, async context => {
  const f = await library(context, blocks), run = await open(context, f.config);
  const out = await run([read, edit(3, 'We go.'), edit(1, 'Intro, see [[Plan 2026]]'), edit(1, 'Intro, see [[Plan 2026|the plan]]'), read, append('Also [[Plan 2026|the plan]]'), edit(1, 'Intro'), edit(4, 'Bye'), read, append('PS [[Plan 2026|the plan]]')]);
  assert.deepEqual(out.map(o => o.error), [false, false, true, false, false, false, false, true, false, false], JSON.stringify(out));
  assert.match(out[2].text, /Write it exactly as \[\[Plan 2026\|the plan\]\]/);
  assert.deepEqual(f.row().slice(3).map(b => b.content), [[t('We go.')], [t('Also '), link], [t('PS '), link]]);
});

for (const [name, format, extra] of [['as Markdown', undefined, []], ['as blocks', 'structured', []], ['as blocks, because of a table', undefined, [{ id: 'z', type: 'table', rows: [['no header']] }]]]) test('a block that was not given whole is not replaced: ' + name, async context => {
  const f = await library(context, [title, p('a', 'Intro'), p('b', 'Second'), p('long', 'word '.repeat(13000) + 'END'), p('last', 'Last'), ...extra]), before = f.row(), run = await overApi(context, f.config);
  const out = await run([['read_document', { id: 'bp:note', format }], ['edit_document', { id: 'bp:note', mode: 'replace', markdown: 'Short', summary: 'x' }], edit(3, 'word fixed'), edit(4, 'Better last'), edit(2, 'Better second'), append('PS')]);
  assert.ok(!out[0].text.slice(0, 60000).includes('END'), 'the model is given only the first part');
  for (const refused of out.slice(1, 4)) assert.match(refused.text, /only blocks 0 to 2 were shown in full/);
  assert.deepEqual(out.map(o => o.error), [false, true, true, true, false, false], out[4].text);
  assert.deepEqual(f.row().slice(3, -1), before.slice(3));
});
