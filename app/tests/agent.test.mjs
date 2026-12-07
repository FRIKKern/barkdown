// Unit checks for the agent loop with a fake Claude client: tool execution, proposals, approval gating, cancellation.
import { createRequire } from 'module';
import fs from 'fs';
import os from 'os';
import path from 'path';

const require = createRequire(import.meta.url);
const store = require('../main/store.js');
const documents = require('../main/documents.js');
const agent = require('../main/agent.js');
const { markdownToDoc, docToMarkdown } = require('../shared/markdown.js');

const assert = (ok, message) => { if (!ok) throw new Error(message); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'barkdown-agent-'));
store.init(tmp);
documents.loadAll();
const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'barkdown-agent-repo-'));
fs.writeFileSync(path.join(repo, 'notes.txt'), 'hello\n');
const browserOwners = [];
agent.useBrowser((chatId, scope) => { browserOwners.push({ chatId, profileId: scope.profileId, storeDir: scope.storeDir }); return null; });

// A scripted client: each call to messages.stream pops the next scripted turn.
function fakeClient(turns) {
  return { messages: { stream(params) {
    const turn = turns.shift();
    if (!turn) throw new Error('no more scripted turns');
    const handlers = {};
    const message = typeof turn === 'function' ? turn(params) : turn;
    return { on(event, fn) { handlers[event] = fn; return this; }, async finalMessage() { for (const block of message.content) if (block.type === 'text') handlers.text?.(block.text); return message; } };
  } } };
}
const text = t => ({ type: 'text', text: t });
const use = (id, name, input) => ({ type: 'tool_use', id, name, input });

async function runScenario(turns, { context = {}, respond } = {}) {
  const events = [];
  let scenarioFailure = null;
  // A model-fixture assertion must fail the test even when the production loop
  // correctly converts the thrown transport error into an error event.
  const checkedTurns = turns.map(turn => typeof turn !== 'function' ? turn : params => {
    try { return turn(params); } catch (error) { scenarioFailure = error; throw error; }
  });
  agent.setClientFactory(() => fakeClient(checkedTurns));
  const done = new Promise(resolve => {
    agent.start({ chatId: 'c1', messages: [{ role: 'user', content: 'go' }], context, settings: { apiKey: 'test', model: 'claude-opus-5', forceOnline: true }, send: event => { events.push(event); if (respond) respond(event); if (event.type === 'done' || event.type === 'error') resolve(); } });
  });
  await done;
  if (scenarioFailure) throw scenarioFailure;
  return events;
}

// 1. Read, then an edit the tool refuses: legacy notes are read-only since the retirement (C087 R4).
const overview = documents.list().find(d => d.title === 'Overview');
let events = await runScenario([
  { stop_reason: 'tool_use', content: [text('Looking.'), use('t1', 'read_document', { id: overview.id })] },
  params => { const last = params.messages.at(-1); assert(last.role === 'user' && last.content[0].type === 'tool_result' && last.content[0].content.includes('# Overview'), 'tool_result missing document markdown'); return { stop_reason: 'tool_use', content: [use('t2', 'edit_document', { id: overview.id, mode: 'append', markdown: 'Proposed text.', summary: 'Add a section' })] }; },
  params => { const last = params.messages.at(-1); assert(last.content[0].type === 'tool_result' && last.content[0].is_error && /read-only|Paper/.test(String(last.content[0].content)), 'the legacy edit was not refused: ' + JSON.stringify(last.content[0]).slice(0, 200)); return { stop_reason: 'end_turn', content: [text('Could not edit.')] }; },
]);
assert(events.some(e => e.type === 'activity' && e.target.kind === 'doc' && e.label.startsWith('Opened')), 'read_document did not emit an activity');
assert(!events.some(e => e.type === 'activity' && e.agentEdit), 'no edit activity for a refused legacy edit');
const doc = documents.get(overview.id);
assert(doc.rev === 1 && !doc.markdown.includes('Proposed text.'), 'the legacy note changed');
console.log('scenario 1 ok: read + refused legacy edit');

// 2. write_file waits for approval; declined writes do not touch disk; approved writes do.
events = await runScenario([
  { stop_reason: 'tool_use', content: [use('w1', 'write_file', { path: 'notes.txt', contents: 'changed\n', summary: 'Change notes' })] },
  params => { const declined = params.messages.at(-1).content[0]; assert(declined.is_error === true && declined.content.includes('declined'), 'declined result not reported as a tool error'); return { stop_reason: 'tool_use', content: [use('w2', 'write_file', { path: 'sub/new.txt', contents: 'created\n', summary: 'Create file' })] }; },
  { stop_reason: 'end_turn', content: [text('Done.')] },
], { context: { folder: repo }, respond: event => { if (event.type === 'approval') setTimeout(() => agent.respondApproval(event.runId, event.approvalId, event.request.path !== 'notes.txt'), 5); } });
assert(fs.readFileSync(path.join(repo, 'notes.txt'), 'utf8') === 'hello\n', 'declined write changed the file');
assert(fs.readFileSync(path.join(repo, 'sub', 'new.txt'), 'utf8') === 'created\n', 'approved write did not happen');
assert(events.filter(e => e.type === 'approval').length === 2, 'two approvals expected');
console.log('scenario 2 ok: approval gate');

// An unknown document id is a tool error, as in the signed-in providers' tool server.
events = await runScenario([
  { stop_reason: 'tool_use', content: [use('m1', 'read_document', { id: 'nope' })] },
  params => { const result = params.messages.at(-1).content[0]; assert(result.is_error === true && /No document with id nope/.test(result.content), 'missing document was not a tool error: ' + JSON.stringify(result)); return { stop_reason: 'end_turn', content: [text('Not found.')] }; },
]);
assert(events.some(e => e.type === 'tool_result' && e.tool === 'read_document' && e.ok === false), 'missing document tool_result was not ok false');
console.log('scenario 2b ok: missing document is a tool error');

// An unknown chat id is a tool error too, not a transcript.
events = await runScenario([
  { stop_reason: 'tool_use', content: [use('c1', 'read_conversation', { id: 'nochat' })] },
  params => { const result = params.messages.at(-1).content[0]; assert(result.is_error === true && /No conversation with id nochat/.test(result.content), 'missing chat was not a tool error: ' + JSON.stringify(result)); return { stop_reason: 'end_turn', content: [text('Not found.')] }; },
]);
assert(events.some(e => e.type === 'tool_result' && e.tool === 'read_conversation' && e.ok === false), 'missing chat tool_result was not ok false');
console.log('scenario 2c ok: missing chat is a tool error');

// API chat search_conversations returns the side chat hit and nothing from the direct chat;
// read_conversation around that hit centres the transcript on it.
{
  const filler = n => Array.from({ length: n }, (_, i) => ({ id: `user-f${n}${i}`, role: 'user', text: `filler ${i}` }));
  store.writeJson('workspace.json', { order: ['main9'], chats: {
    main9: { id: 'main9', title: 'Planning', messages: [{ id: 'user-1', role: 'user', text: 'Hello there' }], updatedAt: '2026-11-01T10:00:00Z' },
    side9: { id: 'side9', title: 'Birds', side: true, parent: 'main9', updatedAt: '2026-11-02T10:00:00Z', messages: [...filler(30), { id: 'assistant-7', role: 'assistant', text: 'The zebrafinch sings at dawn.' }, ...filler(30)] },
    direct: { id: 'direct', title: 'Direct', messages: [{ id: 'user-9', role: 'user', text: 'zebrafinch in the direct chat' }], updatedAt: '2026-11-03T10:00:00Z' },
  } });
  await runScenario([
    { stop_reason: 'tool_use', content: [use('q1', 'search_conversations', { query: 'zebrafinch' })] },
    params => {
      const result = params.messages.at(-1).content[0];
      assert(!result.is_error, 'search_conversations failed: ' + JSON.stringify(result).slice(0, 200));
      const hits = JSON.parse(result.content);
      assert(hits.length === 1 && hits[0].chatId === 'side9' && hits[0].title === 'Birds' && hits[0].role === 'assistant' && hits[0].messageId === 'assistant-7' && hits[0].snippet.includes('zebrafinch'), 'search hits: ' + result.content);
      return { stop_reason: 'tool_use', content: [use('q2', 'read_conversation', { id: 'side9', around: 'assistant-7', limit: 5 })] };
    },
    params => {
      const result = params.messages.at(-1).content[0];
      const lines = String(result.content).split('\n').filter(line => /^(▶ )?(You|Barkdown)/.test(line));
      assert(!result.is_error && lines.length === 5 && lines[2].startsWith('▶ Barkdown') && lines[2].includes('zebrafinch') && lines[0].includes('filler 28') && lines[4].includes('filler 1'), 'around window: ' + result.content);
      return { stop_reason: 'tool_use', content: [use('q3', 'search_conversations', { query: 'nothing-matches-this' })] };
    },
    params => { const result = params.messages.at(-1).content[0]; assert(!result.is_error && /^No message/.test(result.content), 'empty search: ' + JSON.stringify(result)); return { stop_reason: 'end_turn', content: [text('Found it.')] }; },
  ]);
  fs.rmSync(store.filePath('workspace.json'));
  console.log('API chat search_conversations returns the side chat hit and nothing from the direct chat');
}

// 3. Path confinement: the agent cannot read outside the working folder.
events = await runScenario([
  { stop_reason: 'tool_use', content: [use('r1', 'read_file', { path: '../../outside.txt' })] },
  params => { const result = params.messages.at(-1).content[0]; assert(result.is_error && /escapes/.test(result.content), 'path escape was not rejected'); return { stop_reason: 'end_turn', content: [text('Blocked.')] }; },
], { context: { folder: repo } });
console.log('scenario 3 ok: path confinement');

// Missing or inaccessible selected folders are tool errors, not empty search results.
const missingFolder = path.join(repo, 'missing-working-folder');
const fileFolder = path.join(repo, 'notes.txt');
const emptyFolder = path.join(repo, 'empty-working-folder');
fs.mkdirSync(emptyFolder);
for (const [folder, code] of [[missingFolder, 'Working folder is not a directory'], [fileFolder, 'Working folder is not a directory'], [emptyFolder, null]]) {
  await runScenario([
    { stop_reason: 'tool_use', content: [use('search-root', 'search_files', { query: 'hello' })] },
    params => {
      const result = params.messages.at(-1).content[0];
      assert(code ? result.is_error && result.content.includes(code) && !/ENOENT|ENOTDIR/.test(result.content) : !result.is_error && result.content === 'No line in the working folder contains "hello".', `search root ${code || 'empty'} reported incorrectly: ${JSON.stringify(result)}`);
      return { stop_reason: 'end_turn', content: [text('Search handled.')] };
    },
  ], { context: { folder } });
}
assert(!fs.existsSync(missingFolder), 'search must not recreate a missing folder');
const originalReadDir = fs.readdirSync;
try {
  fs.readdirSync = (dir, ...args) => {
    if (path.resolve(dir) === emptyFolder) throw Object.assign(new Error('EACCES: controlled root enumeration denial'), { code: 'EACCES' });
    return originalReadDir(dir, ...args);
  };
  await runScenario([
    { stop_reason: 'tool_use', content: [use('search-denied', 'search_files', { query: 'hello' })] },
    params => {
      const result = params.messages.at(-1).content[0];
      assert(result.is_error && result.content.includes('EACCES'), 'denied root must reach the model as a tool error');
      return { stop_reason: 'end_turn', content: [text('Access unavailable.')] };
    },
  ], { context: { folder: emptyFolder } });
} finally { fs.readdirSync = originalReadDir; }
console.log('working-folder search roots ok: missing, non-directory, empty and controlled denial');

// list_files: './src' lists src, and a folder that does not exist says so instead of '(empty)'.
fs.mkdirSync(path.join(repo, 'src'));
fs.writeFileSync(path.join(repo, 'src', 'a.txt'), 'a\n');
await runScenario([
  { stop_reason: 'tool_use', content: [use('l1', 'list_files', { dir: './src' })] },
  params => { const result = params.messages.at(-1).content[0]; assert(!result.is_error && result.content === 'a.txt', './src did not list a.txt: ' + JSON.stringify(result)); return { stop_reason: 'tool_use', content: [use('l2', 'list_files', { dir: 'nope' })] }; },
  params => { const result = params.messages.at(-1).content[0]; assert(result.content === 'No folder nope in the working folder.', 'missing folder answer: ' + JSON.stringify(result)); return { stop_reason: 'end_turn', content: [text('Listed.')] }; },
], { context: { folder: repo } });
console.log('list_files ok: ./src and a missing folder');

// read_file with from and to returns only those lines, numbered, and the total; a whole long file comes back cut.
fs.writeFileSync(path.join(repo, 'four.txt'), 'one\ntwo\nthree\nfour\n');
fs.writeFileSync(path.join(repo, 'long.txt'), Array.from({ length: 2500 }, (_, i) => `row ${i + 1}`).join('\n') + '\n');
await runScenario([
  { stop_reason: 'tool_use', content: [use('rf1', 'read_file', { path: 'four.txt', from: 2, to: 3 })] },
  params => { const result = params.messages.at(-1).content[0]; assert(!result.is_error && result.content === '2\ttwo\n3\tthree\nlines 2-3 of 4', 'read_file range: ' + JSON.stringify(result)); return { stop_reason: 'tool_use', content: [use('rf2', 'read_file', { path: 'four.txt', from: 9, to: 12 })] }; },
  params => { const result = params.messages.at(-1).content[0]; assert(!result.is_error && result.content === 'four.txt has 4 lines; line 9 is past the end.', 'read_file past end: ' + JSON.stringify(result)); return { stop_reason: 'tool_use', content: [use('rf3', 'read_file', { path: 'long.txt' })] }; },
  params => { const result = String(params.messages.at(-1).content[0].content); assert(result.includes('\nrow 2000\n(cut at line 2,000 of 2,500;') && !result.includes('row 2001'), 'read_file cut: ' + result.slice(-200)); return { stop_reason: 'tool_use', content: [use('rf4', 'read_file', { path: 'four.txt' })] }; },
  params => { const result = params.messages.at(-1).content[0]; assert(result.content === 'one\ntwo\nthree\nfour\n', 'read_file whole: ' + JSON.stringify(result)); return { stop_reason: 'end_turn', content: [text('Read.')] }; },
], { context: { folder: repo } });
console.log('read_file from and to return numbered lines and the total');

// A model that still asks for tools on the 24th turn ends with a note, not a reply that looks finished.
// Exactly 24 scripted turns: a 25th call would end the run with an error event instead of done.
events = await runScenario(Array.from({ length: 24 }, (_, i) => ({ stop_reason: 'tool_use', content: [use('s' + i, 'list_conversations', {})] })));
const capped = events.at(-1);
assert(capped.type === 'done' && !capped.cancelled, 'step cap did not finish as done: ' + JSON.stringify(capped).slice(0, 200));
assert(capped.text.endsWith('(Stopped after 24 steps; send again to continue.)'), 'step cap note missing: ' + JSON.stringify(capped.text.slice(-120)));
assert(events.filter(e => e.type === 'tool_start').length === 24, 'expected 24 tool steps');
console.log('step cap ok: stopped after 24 steps says so');

// open_website on a page that answers 404 says so before the text it read.
{
  const http = require('http');
  const server = http.createServer((req, res) => { res.writeHead(404, { 'content-type': 'text/html' }); res.end('<title>Missing</title><p>Nothing here</p>'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    await runScenario([
      { stop_reason: 'tool_use', content: [use('o1', 'open_website', { url: `http://127.0.0.1:${server.address().port}/gone` })] },
      params => { const result = params.messages.at(-1).content[0]; assert(String(result.content).startsWith('The site answered 404 Not Found.') && String(result.content).includes('Nothing here'), 'open_website 404 result: ' + JSON.stringify(result).slice(0, 200)); return { stop_reason: 'end_turn', content: [text('Seen.')] }; },
    ]);
  } finally { server.close(); }
  console.log('open_website ok: an HTTP error status leads the result');
}

// open_website decodes each HTML entity once: a page's literal '&lt;b&gt;' stays text, and quotes are decoded.
{
  const http = require('http');
  const server = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<title>Entities</title><p>a &amp;lt;b&amp;gt; &quot;c&quot;</p>'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    await runScenario([
      { stop_reason: 'tool_use', content: [use('e1', 'open_website', { url: `http://127.0.0.1:${server.address().port}/` })] },
      params => { const result = params.messages.at(-1).content[0]; assert(String(result.content).includes('a &lt;b&gt; "c"'), 'open_website entities: ' + JSON.stringify(result).slice(0, 300)); return { stop_reason: 'end_turn', content: [text('Read.')] }; },
    ]);
  } finally { server.close(); }
  console.log('open_website ok: each entity decoded once');
}

// A tool name the loop does not know is a tool error, not a result that reads as success.
await runScenario([
  { stop_reason: 'tool_use', content: [use('x1', 'no_such_tool', {})] },
  params => { const result = params.messages.at(-1).content[0]; assert(result.is_error === true && String(result.content).startsWith('Error: Unknown tool'), 'unknown tool result: ' + JSON.stringify(result)); return { stop_reason: 'end_turn', content: [text('Unknown.')] }; },
]);
console.log('unknown tool ok: reported as a tool error');

// list_files and git_diff say when they were cut short, so a cut answer does not read as the whole.
{
  const many = fs.mkdtempSync(path.join(os.tmpdir(), 'barkdown-agent-many-'));
  for (let i = 0; i < 700; i++) fs.writeFileSync(path.join(many, `f${String(i).padStart(3, '0')}.txt`), '');
  await runScenario([
    { stop_reason: 'tool_use', content: [use('lc', 'list_files', {})] },
    params => { const result = params.messages.at(-1).content[0]; assert(!result.is_error && /\(listing cut at 600 entries; name a dir to see more\)$/.test(result.content), 'list_files cut line: ' + String(result.content).slice(-200)); return { stop_reason: 'end_turn', content: [text('Listed.')] }; },
  ], { context: { folder: many } });
  const big = fs.mkdtempSync(path.join(os.tmpdir(), 'barkdown-agent-diff-'));
  const gitIn = (...args) => require('child_process').execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: big });
  gitIn('init', '-q'); fs.writeFileSync(path.join(big, 'big.txt'), 'start\n'); gitIn('add', 'big.txt'); gitIn('commit', '-q', '-m', 'start');
  fs.writeFileSync(path.join(big, 'big.txt'), ('x'.repeat(99) + '\n').repeat(500));
  await runScenario([
    { stop_reason: 'tool_use', content: [use('gd', 'git_diff', {})] },
    params => { const result = params.messages.at(-1).content[0]; assert(!result.is_error && String(result.content).includes('\n(diff cut at 40,000 of '), 'git_diff cut line: ' + String(result.content).slice(-200)); return { stop_reason: 'end_turn', content: [text('Reviewed.')] }; },
  ], { context: { folder: big } });
  fs.rmSync(many, { recursive: true, force: true }); fs.rmSync(big, { recursive: true, force: true });
  console.log('list_files and git_diff ok: a cut answer says so');
}

// git_log lists recent commits of a temp repository and refuses outside one.
{
  const history = fs.mkdtempSync(path.join(os.tmpdir(), 'barkdown-agent-log-'));
  const gitIn = (...args) => require('child_process').execFileSync('git', ['-c', 'user.name=Test Author', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: history });
  gitIn('init', '-q');
  for (const [file, subject] of [['a.txt', 'Add a'], ['b.txt', 'Add b'], ['a.txt', 'Change a']]) { fs.appendFileSync(path.join(history, file), subject + '\n'); gitIn('add', file); gitIn('commit', '-q', '-m', subject); }
  const lines = result => String(result.content).split('\n');
  await runScenario([
    { stop_reason: 'tool_use', content: [use('gl', 'git_log', {})] },
    params => { const result = params.messages.at(-1).content[0]; const got = lines(result); assert(!result.is_error && got.length === 3 && /^[0-9a-f]{4,} \d{4}-\d{2}-\d{2} Test Author: Change a$/.test(got[0]) && got[2].endsWith(': Add a'), 'git_log lists commits newest first: ' + result.content); return { stop_reason: 'tool_use', content: [use('gl2', 'git_log', { limit: 1 })] }; },
    params => { const result = params.messages.at(-1).content[0]; assert(!result.is_error && lines(result).length === 1, 'git_log honours limit: ' + result.content); return { stop_reason: 'tool_use', content: [use('gl3', 'git_log', { path: 'a.txt' })] }; },
    params => { const result = params.messages.at(-1).content[0]; const got = lines(result); assert(!result.is_error && got.length === 2 && got.every(l => /: (Add|Change) a$/.test(l)), 'git_log filters by path: ' + result.content); return { stop_reason: 'tool_use', content: [use('gl4', 'git_log', { path: '--output=x' })] }; },
    params => { const result = params.messages.at(-1).content[0]; assert(!fs.existsSync(path.join(history, 'x')) && !String(result.content).includes('Add'), 'git_log reads a dashed path as a path: ' + result.content); return { stop_reason: 'end_turn', content: [text('Logged.')] }; },
  ], { context: { folder: history } });
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'barkdown-agent-nolog-'));
  await runScenario([
    { stop_reason: 'tool_use', content: [use('gl5', 'git_log', {})] },
    params => { const result = params.messages.at(-1).content[0]; assert(!result.is_error && result.content === 'The working folder is not a git repository.', 'git_log outside a repository: ' + result.content); return { stop_reason: 'end_turn', content: [text('No history.')] }; },
  ], { context: { folder: plain } });
  fs.rmSync(history, { recursive: true, force: true }); fs.rmSync(plain, { recursive: true, force: true });
  console.log('git_log ok: recent commits of a repository, refused outside one');
}

// 4. Cancellation stops the loop and resolves pending approvals as declined.
let cancelledEvents = [];
agent.setClientFactory(() => fakeClient([{ stop_reason: 'tool_use', content: [use('w3', 'write_file', { path: 'x.txt', contents: 'x', summary: 'x' })] }, { stop_reason: 'end_turn', content: [text('after cancel')] }]));
await new Promise(resolve => {
  let runId = null;
  agent.start({ chatId: 'c2', messages: [{ role: 'user', content: 'go' }], context: { folder: repo }, settings: { apiKey: 'test', forceOnline: true }, send: event => { cancelledEvents.push(event); runId = event.runId; if (event.type === 'approval') agent.cancel(runId); if (event.type === 'done' || event.type === 'error') resolve(); } });
});
assert(cancelledEvents.at(-1).type === 'done' && cancelledEvents.at(-1).cancelled, 'cancelled run did not finish as cancelled');
assert(!fs.existsSync(path.join(repo, 'x.txt')), 'cancelled approval still wrote the file');
console.log('scenario 4 ok: cancellation');

// 5. Offline mode still opens named targets.
events = await runScenario([], { context: { folder: repo } , respond: null });
// forceOnline was set, so this ran online with no turns -> error. Run the real offline branch:
const offline = [];
await new Promise(resolve => agent.start({ chatId: 'c3', messages: [{ role: 'user', content: 'Open the Overview and barkpark.cloud' }], context: {}, settings: { apiKey: '' }, send: e => { offline.push(e); if (e.type === 'done') resolve(); } }));
assert(offline.some(e => e.type === 'activity' && e.target.kind === 'doc') && offline.some(e => e.type === 'activity' && e.target.kind === 'web'), 'offline mode did not open targets');
assert(offline.at(-1).offline === true, 'offline done flag missing');
const settingsKey = process.platform === 'darwin' ? 'Cmd+,' : 'Ctrl+,';
assert(offline.at(-1).text.includes(`Settings (${settingsKey})`), 'offline reply must name the platform Settings shortcut');
const quietOffline = [];
await new Promise(resolve => agent.start({ chatId: 'folderless-history', messages: [{ role: 'user', content: 'Hello' }], context: { folder: repo }, settings: { apiKey: '' }, send: e => { quietOffline.push(e); if (e.type === 'done') resolve(); } }));
assert(!quietOffline.some(e => e.type === 'activity'), 'offline fallback must not execute navigation suggested only by injected folder guidance');
console.log('scenario 5 ok: offline fallback');

// 6b. A switched provider gets the turns its session missed, newest kept, oldest dropped past the budget.
{
  const turns = [{ role: 'user', text: 'Hey!' }, { role: 'assistant', text: 'Hey! What would you like to work on?', provider: 'Claude Code' }, { role: 'user', text: 'What model are you?' }];
  const p = agent.withCatchUp({ provider: 'codex', prompt: 'Tell me what we discussed', context: { catchUp: turns } });
  assert(p.prompt.startsWith('[Earlier in this conversation]') && p.prompt.includes('Person: Hey!\nAssistant (Claude Code): Hey! What would you like to work on?\nPerson: What model are you?') && p.prompt.endsWith('[End of earlier turns]\n\nTell me what we discussed'), 'catch-up prompt: ' + p.prompt);
  assert(agent.withCatchUp({ provider: 'api', prompt: 'x', context: { catchUp: turns } }).prompt === 'x' && agent.withCatchUp({ provider: 'claude', prompt: 'x', context: {} }).prompt === 'x', 'api loop and empty catch-up untouched');
  const long = Array.from({ length: 40 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: `turn ${i} ` + 'x'.repeat(600) }));
  const clipped = agent.withCatchUp({ provider: 'claude', prompt: 'go', context: { catchUp: long } }).prompt;
  assert(clipped.includes('… earlier turns omitted') && clipped.includes('turn 39') && !clipped.includes('turn 0 '), 'budget keeps the newest turns');
  console.log('scenario 6b ok: provider catch-up');
}

// 6. Markdown round trip keeps structure.
const md = '# Title\n\nPara with **bold**.\n\n- one\n- two\n\n- [x] done\n\n> quote\n\n| Mode | What it does |\n| --- | --- |\n| Append | Adds blocks at the end |\n| Replace | Rewrites it, a \\| escaped pipe |\n\n```js\ncode();\n```\n';
const table = markdownToDoc(md).content.find(n => n.type === 'table');
assert(table && table.content.length === 3 && table.content[0].content[0].type === 'tableHeader' && table.content[2].content[1].content[0].content[0].text === 'Rewrites it, a | escaped pipe', 'table parsed: ' + JSON.stringify(table));
assert(docToMarkdown(markdownToDoc(md)).trim() === md.trim(), 'markdown round trip changed the document');
console.log('scenario 6 ok: markdown round trip');
assert(browserOwners.some(owner => owner.chatId === 'c1') && browserOwners.some(owner => owner.chatId === 'c2') && browserOwners.every(owner => owner.profileId === null && owner.storeDir === tmp), 'Browser factory must receive each chat and its captured run scope');
agent.useBrowser(null);

fs.rmSync(tmp, { recursive: true, force: true });
fs.rmSync(repo, { recursive: true, force: true });
console.log('Agent checks passed.');
