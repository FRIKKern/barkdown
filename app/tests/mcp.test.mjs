// The Barkdown document MCP server, driven by a real MCP client over stdio against a throwaway store.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import fs from 'fs'; import os from 'os'; import path from 'path';
import { tempFolder } from './lib/temp-folder.mjs';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const assert = (ok, message) => { if (!ok) throw new Error(message); };
const storeDir = tempFolder('barkdown-mcp-');
// The legacy launch seeds a brand-new library; the MCP server never does (C087, C088): the fixture is seeded here.
require('../main/documents').createDocuments(require('../main/store').createStore(storeDir)).loadAll();

const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(here, '..', 'main', 'mcp-server.js'), storeDir] });
const client = new Client({ name: 'barkdown-test', version: '0.0.0' });
await client.connect(transport);

const tools = (await client.listTools()).tools.map(t => t.name).sort();
assert(['edit_table', 'edit_document', 'list_conversations', 'list_documents', 'open_project_file', 'open_website', 'read_conversation', 'read_document', 'search_conversations', 'search_documents'].every(t => tools.includes(t)), 'tools missing: ' + tools.join(','));
// Without a library no note can be created, so the tool is not offered (C089 F1); the old edit name is only for resumed sessions (F6).
assert(!tools.includes('create_document') && !tools.includes('propose_document_edit'), 'tools that could only refuse are offered: ' + tools.join(','));
{
  fs.writeFileSync(path.join(storeDir, 'workspace.json'), JSON.stringify({ version: 1, chats: {
    main1: { id: 'main1', title: 'Trip to Bergen', side: false, parent: null, updatedAt: '2026-09-18T10:00:00Z', tabs: [{ title: 'Overview' }], messages: [{ role: 'user', text: 'Plan a weekend in Bergen.', at: '2026-09-18T09:58:00Z' }, { role: 'assistant', text: 'Two days: Bryggen and Fløyen first.', at: '2026-09-18T09:59:00Z', tools: [{ tool: 'read_document' }], events: [{ label: 'Opened Overview' }] }] },
    side1: { id: 'side1', title: 'Side chat', side: true, parent: 'main1', updatedAt: '2026-09-18T10:05:00Z', tabs: [], messages: [{ role: 'user', text: 'Is Fløyen worth it?', at: '2026-09-18T10:04:00Z' }] },
  }, order: ['main1'] }));
  const rows = JSON.parse((await client.callTool({ name: 'list_conversations', arguments: {} })).content[0].text);
  assert(rows.length === 2 && rows[0].id === 'side1' && rows[0].kind === 'side chat' && rows[0].parent?.id === 'main1', 'list_conversations rows wrong: ' + JSON.stringify(rows).slice(0, 200));
  const transcript = (await client.callTool({ name: 'read_conversation', arguments: { id: 'main1' } })).content[0].text;
  assert(transcript.includes('# Trip to Bergen') && transcript.includes('Bryggen') && transcript.includes('opened: Opened Overview'), 'read_conversation transcript wrong: ' + transcript.slice(0, 200));
  const unknown = await client.callTool({ name: 'read_conversation', arguments: { id: 'nope' } });
  assert(unknown.isError === true && unknown.content[0].text.startsWith('No conversation'), 'unknown id should be a tool error');
  // A missing document and a paper read with no Barkpark connection (none in this fixture) are tool errors, not normal reads.
  const missingDoc = await client.callTool({ name: 'read_document', arguments: { id: 'nope' } });
  assert(missingDoc.isError === true && missingDoc.content[0].text.startsWith('No document with id'), 'unknown document id should be a tool error');
  const offline = await client.callTool({ name: 'read_document', arguments: { id: 'bp:x' } });
  assert(offline.isError === true && offline.content[0].text.startsWith('Barkpark is not connected'), 'paper read without a connection should be a tool error');
  // search_conversations finds a word in a side chat reply, and read_conversation around that message id includes it.
  {
    const ws = JSON.parse(fs.readFileSync(path.join(storeDir, 'workspace.json'), 'utf8'));
    ws.chats.side1.messages = [
      { id: 'user-1', role: 'user', text: 'Is Fløyen worth it?', at: '2026-09-18T10:04:00Z' },
      { id: 'assistant-1', role: 'assistant', text: 'Yes: take the funicular up at sunset.', at: '2026-09-18T10:04:30Z' },
      { id: 'user-2', role: 'user', text: 'And the fish market?', at: '2026-09-18T10:05:00Z' },
    ];
    ws.chats.direct = { id: 'direct', title: 'Direct', messages: [{ id: 'assistant-9', role: 'assistant', text: 'funicular in the direct chat' }] };
    fs.writeFileSync(path.join(storeDir, 'workspace.json'), JSON.stringify(ws));
    const hits = JSON.parse((await client.callTool({ name: 'search_conversations', arguments: { query: 'funicular' } })).content[0].text);
    assert(hits.length === 1 && hits[0].chatId === 'side1' && hits[0].side === true && hits[0].parentTitle === 'Trip to Bergen' && hits[0].messageId === 'assistant-1' && hits[0].role === 'assistant' && hits[0].snippet.includes('funicular'), 'search_conversations hits wrong: ' + JSON.stringify(hits));
    const near = (await client.callTool({ name: 'read_conversation', arguments: { id: hits[0].chatId, around: hits[0].messageId, limit: 1 } })).content[0].text;
    assert(near.includes('▶ Barkdown') && near.includes('funicular') && !near.includes('fish market'), 'read_conversation around wrong: ' + near);
    const lost = await client.callTool({ name: 'read_conversation', arguments: { id: 'side1', around: 'nope' } });
    assert(lost.isError === true && lost.content[0].text.startsWith('No message with id'), 'an unknown around id should be a tool error');
    const none = (await client.callTool({ name: 'search_conversations', arguments: { query: 'zeppelin' } })).content[0].text;
    assert(none.startsWith('No message'), 'a search without hits should say so: ' + none);
  }
  for (const limit of [0, -5]) {
    const refused = await client.callTool({ name: 'read_conversation', arguments: { id: 'main1', limit } }).then(r => r.isError === true, () => true);
    assert(refused, `read_conversation limit ${limit} should be a schema error`);
  }
}
const list = JSON.parse((await client.callTool({ name: 'list_documents', arguments: {} })).content[0].text);
assert(list.length === 2, 'the seeded library has its two documents and the server added none');
const overview = list.find(d => d.title === 'Overview');
const read = (await client.callTool({ name: 'read_document', arguments: { id: overview.id } })).content[0].text;
assert(read.includes('# Overview') && read.includes('Top-level blocks'), 'read_document did not return markdown with block indexes');
// Legacy retirement R4: the legacy library is read-only for the tools; reads still work.
const edited = await client.callTool({ name: 'edit_document', arguments: { id: overview.id, mode: 'append', markdown: '## From MCP\n\nAdded via the tool.', summary: 'Add a section' } });
assert(edited.isError && /read-only|Paper/.test(edited.content[0].text), 'legacy edit was not refused: ' + edited.content[0].text);
const search = JSON.parse((await client.callTool({ name: 'search_documents', arguments: { query: 'overview' } })).content[0].text);
assert(search.some(d => d.id === overview.id), 'search does not find the seeded document');
const store = require('../main/store.js'); const documents = require('../main/documents.js');
store.init(storeDir); documents.loadAll();
assert(documents.get(overview.id).rev === 1 && !documents.get(overview.id).markdown.includes('Added via the tool.'), 'the legacy note changed');
assert(documents.get('mcp-made-this') == null, 'a legacy document was created');
const unseen = await client.callTool({name:'edit_document', arguments:{id:'interaction-notes',mode:'append',markdown:'unsafe',summary:'unsafe'}});
assert(unseen.isError, 'unread document accepted an edit');

await client.close();
fs.rmSync(storeDir, { recursive: true, force: true });
console.log('MCP server checks passed.');
