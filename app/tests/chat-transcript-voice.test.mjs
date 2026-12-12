// The main chat transcript for screen reader and keyboard users (renderer/src/transcript-voice.js, its wiring in
// renderer/src/index.js#renderChat, and the composer's Send and Stop in renderer/src/composer.js), run against the
// real index.html with a fake app API:
//  - a reply, each step, a failed step, a question and the reply's end are said once each, in a polite region;
//    streamed words are not said one by one; a chat brought on screen says nothing about what it already holds;
//  - a redraw puts focus back on the same control; a control that is gone gives focus to the transcript;
//    focus the person moved elsewhere, or that sits in a hidden transcript, is left alone;
//  - Send and Stop give focus to the message box when they are disabled or hidden while focused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';

const html = fs.readFileSync(new URL('../renderer/index.html', import.meta.url), 'utf8');
const body = html.slice(html.indexOf('<body'), html.indexOf('<script src="dist/app.js"'));
const dom = new JSDOM(`<!doctype html>${body}</body>`, { url: 'http://localhost', pretendToBeVisual: true });
for (const name of ['window', 'document', 'HTMLElement', 'customElements', 'CustomEvent', 'Event', 'InputEvent', 'KeyboardEvent', 'Node', 'MutationObserver', 'getComputedStyle', 'innerWidth', 'innerHeight']) globalThis[name] = dom.window[name];

// The fake app API: a run starts when the test says so, and an approval answer lands when the test says so.
const later = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
let start = null, approve = null;
window.barkdown = {
  state: { save: async () => {} },
  agent: {
    start: async () => { start = later(); return start.promise; },
    approve: async () => { approve = later(); return approve.promise; },
    cancel: async () => {},
  },
};
const { state, newChat } = await import('../renderer/src/state.js');
const { transcriptHtml, handleAgentEvent, respondApproval, sendMessage } = await import('../renderer/src/conversation.js');
const { createTranscriptVoice, replaceKeepingFocus, REPLY_STARTED } = await import('../renderer/src/transcript-voice.js');
const { mountComposer } = await import('../renderer/src/composer.js');
const { esc } = await import('../renderer/src/ui.js');
state.settings = { provider: 'api', providers: { api: { hasKey: true } } };

// index.js's own transcript code, run as it is: the voice it creates, bindTranscript, renderChatViews and renderChat.
const source = fs.readFileSync(new URL('../renderer/src/index.js', import.meta.url), 'utf8');
const from = source.indexOf('const closedSteps = new Set();'), to = source.indexOf('// Delete a note everywhere', from);
assert(from > 0 && to > from, 'index.js has the transcript code');
const voiceLine = source.split('\n').find(line => /^const transcriptVoice = /.test(line)) || '';
const $ = selector => document.querySelector(selector);
const context = vm.createContext({
  document, window, console, Number, String, Map, Set,
  q: $, state, esc, transcriptHtml, respondApproval, replaceKeepingFocus, createTranscriptVoice,
  currentChat: () => state.chats[state.current], controllers: new Map(), mainComposer: null,
});
// Without the wiring index.js said nothing: the stand-in below.
vm.runInContext(`${voiceLine || 'const transcriptVoice = { follow() {} };'}\n${source.slice(from, to)}\nthis.renderChat = renderChat;`, context);
const renderChat = () => context.renderChat();
const composer = mountComposer($('#bw-compose'), () => state.chats[state.current], { render: renderChat, changed() {} }, true);
context.mainComposer = composer;

// Everything said, in order, read off the live region as lines are added.
const region = $('#bw-transcript-voice');
// Records are taken at once (takeRecords), not when the observer's microtask runs, so each test hears only its own.
const said = [];
const take = records => { for (const r of records) for (const n of r.addedNodes) if (n.nodeType === 1) said.push(n.textContent); };
const listener = new MutationObserver(take);
listener.observe(region, { childList: true });
const heard = () => { take(listener.takeRecords()); return said; };
const quiet = () => { heard(); said.length = 0; };
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const hooks = { render: renderChat, renderDelta: renderChat, runChanged: renderChat, tool() {}, activity() {}, attention() {}, libraryChanged() {} };
const event = (chat, e) => handleAgentEvent({ chatId: chat.id, assistantId: 'reply-1', ...e }, hooks);

function freshChat() {
  const chat = newChat();
  state.current = chat.id;
  renderChat();
  return chat;
}
async function send(chat, text = 'Run the tests') {
  $('#bw-prompt').value = chat.draft = text;
  $('#bw-compose').requestSubmit();
  await settle();
  start.resolve({ runId: 'run-1', assistantId: 'reply-1' }); // the reply's id is replaced on acceptance
  await settle(); await settle();
}

test('the region is polite and not atomic, so each line is read once by itself', () => {
  assert.equal(region.getAttribute('aria-live'), 'polite');
  assert.equal(region.getAttribute('aria-atomic'), 'false');
  assert.equal(region.getAttribute('role'), null, 'role=status would make the region atomic');
  assert.ok(region.classList.contains('bw-sr-only'));
  assert.equal($('#bw-transcript').getAttribute('aria-live'), null, 'the redrawn transcript itself is not live');
  assert.equal($('#bw-transcript').tabIndex, 0, 'the scrolling transcript can be reached with Tab');
});

test('(d) a streamed reply is said once: its start, each step, a failed step and its end, never word by word', async () => {
  const chat = freshChat(); quiet();
  await send(chat);
  for (const word of ['**Tests** ', 'are ', 'green.']) event(chat, { type: 'text_delta', text: word });
  event(chat, { type: 'tool_start', tool: 'Bash', toolUseId: 't1', input: { command: 'npm test', description: 'Run the tests' } });
  event(chat, { type: 'tool_result', toolUseId: 't1', ok: true });
  event(chat, { type: 'tool_start', tool: 'Edit', toolUseId: 't2', input: { file_path: 'a.txt' } });
  event(chat, { type: 'tool_result', toolUseId: 't2', ok: false });
  event(chat, { type: 'done', provider: 'api' });
  renderChat(); renderChat();
  assert.deepEqual(heard(), [REPLY_STARTED, 'Run the tests…', 'Editing a.txt…', 'Step failed: Could not edit a.txt.', 'Barkdown replied: Tests are green.']);
  assert.ok(region.childElementCount <= 3, 'old lines are taken out of the region');
});

test('(a) a send whose outcome is unknown says what the app said, never that it was or was not sent', async () => {
  const chat = freshChat(); quiet();
  $('#bw-prompt').value = chat.draft = 'Maybe sent';
  $('#bw-compose').requestSubmit();
  await settle();
  start.reject(new Error('IPC acknowledgement lost'));
  await settle(); await settle();
  assert.deepEqual(heard(), [REPLY_STARTED, 'Barkdown stopped: IPC acknowledgement lost']);
});

test('(b)(c) a chat brought on screen says nothing it already holds, and a reply that ended off screen stays quiet', async () => {
  const a = freshChat();
  await send(a);
  event(a, { type: 'tool_start', tool: 'Bash', toolUseId: 't1', input: { command: 'ls' } });
  const b = newChat(); b.messages.push({ role: 'user', text: 'Old question', at: new Date().toISOString() }, { role: 'assistant', text: 'Old answer', at: new Date().toISOString(), tools: [], events: [], approvals: [] });
  quiet();
  state.current = b.id; renderChat();
  event(a, { type: 'text_delta', text: 'Done elsewhere.' });
  event(a, { type: 'done', provider: 'api' });
  state.current = a.id; renderChat();
  assert.deepEqual(heard(), [], 'no old reply, and no stale end of the chat that was off screen');
  event(a, { type: 'error_note', message: 'later note' });
  assert.deepEqual(heard(), []);
});

test('(d) a question is said once while it waits, and answering it says nothing certain', async () => {
  const chat = freshChat(); quiet();
  await send(chat);
  event(chat, { type: 'approval', approvalId: 'ap1', runId: 'run-1', request: { kind: 'command', command: 'rm -rf build' } });
  renderChat();
  assert.deepEqual(heard(), [REPLY_STARTED, 'Barkdown needs your answer: Allow running a command? Allow and Decline are in the conversation.']);
  quiet();
  $('#bw-transcript [data-approve="1"]').click();
  approve.reject(new Error('The run is gone')); await settle(); await settle();
  assert.deepEqual(heard(), [], 'no "Allowed": the answer may not have landed');
});

test('a redraw while a reply streams keeps focus on the same step', async () => {
  const chat = freshChat();
  await send(chat);
  event(chat, { type: 'tool_start', tool: 'Bash', toolUseId: 't1', input: { command: 'npm test' } });
  const step = $('#bw-transcript details.bw-step summary');
  step.focus();
  event(chat, { type: 'text_delta', text: 'More words' });
  const now = document.activeElement;
  assert.notEqual(now, step, 'the transcript was redrawn');
  assert.ok(now.isConnected && now.matches('details[data-step] > summary'), `focus is on a step, not ${now.tagName}`);
  assert.equal(now.parentElement.dataset.step, step.parentElement.dataset.step);
});

test('(e) an approval answered after the person moved to the message box leaves focus there; else the transcript takes it', async () => {
  const chat = freshChat();
  await send(chat);
  event(chat, { type: 'approval', approvalId: 'ap1', runId: 'run-1', request: { kind: 'command', command: 'ls' } });
  $('#bw-transcript [data-approve="1"]').click();
  $('#bw-prompt').focus();
  approve.resolve(); await settle(); await settle();
  assert.equal(document.activeElement, $('#bw-prompt'), 'focus stays where the person went');

  event(chat, { type: 'approval', approvalId: 'ap2', runId: 'run-1', request: { kind: 'command', command: 'pwd' } });
  $('#bw-transcript [data-approve="0"]').focus();
  $('#bw-transcript [data-approve="0"]').click();
  approve.resolve(); await settle(); await settle();
  assert.equal(document.activeElement, $('#bw-transcript'), 'the answered card is gone; focus is on the transcript, not the page');
});

test('a note typed in the recovery card keeps its words and focus through a redraw', () => {
  const chat = freshChat();
  chat.messages.push({ role: 'user', text: 'Hi', at: new Date().toISOString() });
  chat.interruption = { attemptId: 'x1', shutdownVerified: true };
  renderChat();
  const note = $('#bw-transcript [data-recovery-note]');
  note.focus(); note.value = 'Checked the files'; note.setSelectionRange(3, 3);
  renderChat();
  const now = document.activeElement;
  assert.ok(now.matches('[data-recovery-note]') && now !== note);
  assert.equal(now.value, 'Checked the files');
  assert.equal(now.selectionStart, 3);
});

test('(c) a hidden transcript (a side chat tab not shown) moves no focus', () => {
  const pane = document.createElement('div'), box = document.createElement('div');
  pane.append(box); document.body.append(pane);
  box.innerHTML = '<details data-step="0:0"><summary>Step</summary></details>';
  box.querySelector('summary').focus();
  pane.hidden = true;
  assert.equal(replaceKeepingFocus(box, '<details data-step="0:0"><summary>Step</summary></details>'), null);
  assert.notEqual(document.activeElement, box.querySelector('summary'));
  pane.remove();
});

test('Send pressed from the keyboard gives focus to the message box; focus elsewhere stays', async () => {
  const chat = freshChat();
  $('#bw-prompt').value = chat.draft = 'From the button';
  $('#bw-send').focus();
  $('#bw-compose').requestSubmit();
  assert.equal($('#bw-send').disabled, true);
  assert.equal(document.activeElement, $('#bw-prompt'), 'not the disabled Send');
  start.resolve({ runId: 'run-2', assistantId: 'reply-1' }); await settle(); await settle();

  const other = freshChat();
  $('#bw-prompt').value = other.draft = 'From the box';
  $('#bw-folder-context').focus();
  $('#bw-compose').requestSubmit();
  assert.equal(document.activeElement, $('#bw-folder-context'), '(e) focus the person chose is left alone');
  start.resolve({ runId: 'run-3', assistantId: 'reply-1' }); await settle(); await settle();
});

test('(e) Stop hidden when the run ends gives focus to the message box only if Stop still had it', async () => {
  const chat = freshChat();
  await send(chat);
  assert.equal($('#bw-stop').hidden, false);
  $('#bw-stop').focus();
  event(chat, { type: 'done', provider: 'api' });
  assert.equal($('#bw-stop').hidden, true);
  assert.equal(document.activeElement, $('#bw-prompt'));

  const next = freshChat();
  await send(next);
  $('#bw-folder-context').focus();
  event(next, { type: 'done', provider: 'api' });
  assert.equal(document.activeElement, $('#bw-folder-context'));
});

test.after(() => { composer.destroy(); dom.window.close(); });
