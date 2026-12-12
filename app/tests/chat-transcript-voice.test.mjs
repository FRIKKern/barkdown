// The chat transcript for screen reader and keyboard users (renderer/src/transcript-voice.js, its wiring in
// renderer/src/index.js#renderChat and renderer/src/tabs/sidechat.js, and the composer's Send and Stop in
// renderer/src/composer.js), run against the real index.html with a fake app API:
//  - a reply, each step, a failed step, a question and the reply's end are said once each, in a polite region;
//    streamed words are not said one by one; a chat brought on screen says nothing about what it already holds;
//  - the end is short: no code blocks (said once as "… (code not read)"), about 300 characters cut between words
//    (at the limit when the last space is before 60% of it, never inside an emoji), the first sentence of why it
//    stopped, and "could not confirm" when the send may have started;
//  - a question asked while the main chat is hidden (document or editor mode) is said once on return to chat;
//  - a side chat speaks the same way, only while it is shown; a chat in the main transcript and a side chat at once
//    is said once; a hidden side chat says nothing, and a closed one writes nothing;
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
const { createTranscriptVoice, replaceKeepingFocus, REPLY_STARTED, CODE_NOT_READ, REPLY_LIMIT, REASON_LIMIT } = await import('../renderer/src/transcript-voice.js');
const { mountSideChat } = await import('../renderer/src/tabs/sidechat.js');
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
  q: $, root: $('#app'), state, esc, transcriptHtml, respondApproval, replaceKeepingFocus, createTranscriptVoice,
  currentChat: () => state.chats[state.current], controllers: new Map(), mainComposer: null,
});
// Without the wiring index.js said nothing: the stand-in below.
vm.runInContext(`${voiceLine || 'const transcriptVoice = { follow() {} };'}\n${source.slice(from, to)}\nthis.renderChat = renderChat;`, context);
const renderChat = () => context.renderChat();
const composer = mountComposer($('#bw-compose'), () => state.chats[state.current], { render: renderChat, changed() {} }, true);
context.mainComposer = composer;

// Everything said, in order, read off the live regions as lines are added: the main one, and a side chat's as
// "side: …".
const region = $('#bw-transcript-voice');
// Records are taken at once (takeRecords), not when the observer's microtask runs, so each test hears only its own.
const said = [];
const voiceOf = node => node.id === 'bw-transcript-voice' ? '' : node.classList?.contains('bw-side-voice') ? 'side: ' : null;
const take = records => { for (const r of records) { const where = voiceOf(r.target); if (where != null) for (const n of r.addedNodes) if (n.nodeType === 1) said.push(where + n.textContent); } };
const listener = new MutationObserver(take);
listener.observe(document.body, { childList: true, subtree: true });
const heard = () => { take(listener.takeRecords()); return said; };
const quiet = () => { heard(); said.length = 0; };
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
// index.js's own event hooks: the chat's views are redrawn, main and side (renderChatViews).
const views = chat => context.renderChatViews(chat);
const hooks = { render: views, renderDelta: views, runChanged: renderChat, tool() {}, activity() {}, attention() {}, libraryChanged() {} };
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

async function failedSend(text, fail) {
  const chat = freshChat(); quiet();
  $('#bw-prompt').value = chat.draft = text;
  $('#bw-compose').requestSubmit();
  await settle();
  fail();
  await settle(); await settle();
  return heard();
}
test('(a) a send whose outcome is unknown is not called stopped: Barkdown could not confirm the reply', async () => {
  assert.deepEqual(await failedSend('Maybe sent', () => start.reject(new Error('IPC acknowledgement lost'))),
    [REPLY_STARTED, 'Barkdown could not confirm the reply: IPC acknowledgement lost']);
  // A refusal without the not-started code may have started too (preload.js: an attachment refusal).
  assert.deepEqual(await failedSend('Maybe sent', () => start.resolve({ accepted: false, notStarted: false, error: { code: 'BARKDOWN_ATTACHMENT_UNAVAILABLE', message: 'An image could not be attached.' } })),
    [REPLY_STARTED, 'Barkdown could not confirm the reply: An image could not be attached.']);
});

test('(a) a send the app says never started, or that failed before it was sent, is said as stopped', async () => {
  assert.deepEqual(await failedSend('Not sent', () => start.resolve({ accepted: false, notStarted: true, error: { code: 'BARKDOWN_SEND_NOT_STARTED', message: 'No API key. Add one in Settings.' } })),
    [REPLY_STARTED, 'Barkdown stopped: No API key.']);
  // A managed profile's send stops when the workspace cannot be saved, before anything is sent.
  const { save } = window.barkdown.state;
  state.profileId = 'profile-1';
  window.barkdown.state.save = async () => { throw new Error('The disk is full. Free some space.'); };
  try {
    const chat = freshChat(); quiet();
    await sendMessage(chat, 'Never sent', { render: renderChat, runChanged: renderChat });
    assert.deepEqual(heard(), [REPLY_STARTED, 'Barkdown stopped: The disk is full.']);
  } finally { state.profileId = undefined; window.barkdown.state.save = save; }
});

test('(d) the end leaves code blocks out, said once, and is cut between words at about 300 characters', async () => {
  const chat = freshChat(); quiet();
  await send(chat);
  event(chat, { type: 'text_delta', text: 'Here is the fix:\n\n```js\nconst secret = readFile();\n```\n\nThen run it:\n\n```sh\nnpm test\n```\n\nDone.' });
  event(chat, { type: 'done', provider: 'api' });
  assert.deepEqual(heard(), [REPLY_STARTED, `Barkdown replied: Here is the fix: ${CODE_NOT_READ} Then run it: Done.`]);

  const long = freshChat(); quiet();
  await send(long);
  const words = Array.from({ length: 80 }, (_, n) => `word${n}`).join(' ');
  event(long, { type: 'text_delta', text: `${words}\n\n\`\`\`\nlater code\n\`\`\`` });
  event(long, { type: 'done', provider: 'api' });
  const end = heard()[1];
  const body = end.slice('Barkdown replied: '.length, end.indexOf(' (code not read)… The rest is in the conversation.'));
  assert.ok(end.endsWith(' (code not read)… The rest is in the conversation.'), end);
  assert.ok(body.length <= REPLY_LIMIT && body.length > REPLY_LIMIT - 10, `${body.length} characters`);
  assert.match(body, /^word0 .* word\d+$/, 'cut between words');
  assert.ok(words.startsWith(`${body} `));
});

async function replyEnd(text) {
  const chat = freshChat(); quiet();
  await send(chat);
  event(chat, { type: 'text_delta', text });
  event(chat, { type: 'done', provider: 'api' });
  const end = heard()[1];
  assert.ok(end.startsWith('Barkdown replied: ') && end.endsWith('… The rest is in the conversation.'), end);
  return end.slice('Barkdown replied: '.length, -'… The rest is in the conversation.'.length);
}
test('(d) a short first word before text without spaces is not all that is said: the cut is at the limit', async () => {
  const cjk = '这是一个很长的回答没有空格'.repeat(30).slice(0, 300);
  const body = await replyEnd(`OK ${cjk}`);
  assert.ok(body.length > REPLY_LIMIT - 10, `${body.length} characters: ${body}`);
  assert.ok(`OK ${cjk}`.startsWith(body));
  // A space past about 60% of the limit is still where it is cut.
  const late = await replyEnd(`${'a'.repeat(250)} ${'b'.repeat(100)}`);
  assert.equal(late, 'a'.repeat(250));
});

test('(d) an emoji at the limit is kept whole, never split', async () => {
  const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  const smile = await replyEnd(`${'x'.repeat(REPLY_LIMIT - 1)}😀${'y'.repeat(20)}`);
  assert.doesNotMatch(smile, lone, 'no half of a surrogate pair');
  assert.equal(smile, `${'x'.repeat(REPLY_LIMIT - 1)}😀`);
  const family = '👨‍👩‍👧';
  const whole = await replyEnd(`${'x'.repeat(REPLY_LIMIT - 1)}${family}${'y'.repeat(20)}`);
  assert.equal(whole, `${'x'.repeat(REPLY_LIMIT - 1)}${family}`, 'the family emoji is one character');
});

test('(d) why a reply stopped is its first sentence, at most about 160 characters', async () => {
  const chat = freshChat(); quiet();
  await send(chat);
  event(chat, { type: 'error', message: 'The provider refused the request. Details: 429 Too Many Requests, retry after 30 s.' });
  const long = freshChat();
  await send(long);
  const reason = Array.from({ length: 40 }, (_, n) => `part${n}`).join(' ');
  event(long, { type: 'error', message: `${reason}. Second sentence.` });
  const [, first, , second] = heard();
  assert.equal(first, 'Barkdown stopped: The provider refused the request.');
  const cut = second.slice('Barkdown stopped: '.length);
  assert.ok(cut.endsWith('…') && cut.length <= REASON_LIMIT + 1 && cut.length > REASON_LIMIT - 10, cut);
  assert.ok(reason.startsWith(`${cut.slice(0, -1)} `), 'cut between words');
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

// A side chat tab, mounted as index.js mounts it, with index.js's own bindTranscript.
let sides = 0;
function openSide(chat) {
  const tab = { id: `side-${++sides}`, type: 'chat', sideChatId: chat.id, title: 'Side' };
  const ctx = { bindTranscript: context.bindTranscript, chatChanged: changed => { if (state.current === changed.id) renderChat(); }, folderChanged() {}, openChatTarget() {}, startFolderChat() {}, switchChat() {} };
  const side = mountSideChat(tab, $('#bw-workspace'), ctx);
  context.controllers.set(tab.id, side);
  return side;
}
function closeSide(side) { context.controllers.delete(side.tab.id); side.destroy(); }
async function sendFromSide(side, text = 'Side question') {
  const box = side.el.querySelector('textarea');
  box.value = text; box.dispatchEvent(new window.Event('input', { bubbles: true }));
  side.el.querySelector('form').requestSubmit();
  await settle();
}
test('a side chat shown beside another chat says its own reply, step and end once', async () => {
  const main = freshChat(), other = newChat();
  state.current = main.id;
  const side = openSide(other); quiet();
  await sendFromSide(side);
  start.resolve({ runId: 'side-run', assistantId: 'reply-1' }); await settle(); await settle();
  event(other, { type: 'tool_start', tool: 'Bash', toolUseId: 's1', input: { command: 'ls', description: 'List files' } });
  event(other, { type: 'text_delta', text: 'Listed.' });
  event(other, { type: 'done', provider: 'api' });
  side.render();
  assert.deepEqual(heard(), ['side: ' + REPLY_STARTED, 'side: List files…', 'side: Barkdown replied: Listed.']);
  closeSide(side);
});

test('(d) a chat open in the main transcript and in a side chat at once is said once', async () => {
  const chat = freshChat();
  const side = openSide(chat); quiet();
  await send(chat);
  event(chat, { type: 'tool_start', tool: 'Bash', toolUseId: 't1', input: { command: 'npm test', description: 'Run the tests' } });
  event(chat, { type: 'approval', approvalId: 'ap1', runId: 'run-1', request: { kind: 'command', command: 'ls' } });
  event(chat, { type: 'text_delta', text: 'Green.' });
  event(chat, { type: 'done', provider: 'api' });
  side.render(); renderChat();
  const lines = heard().map(line => line.replace(/^side: /, ''));
  assert.deepEqual(lines, [REPLY_STARTED, 'Run the tests…', 'Barkdown needs your answer: Allow running a command? Allow and Decline are in the conversation.', 'Barkdown replied: Green.']);
  closeSide(side);
});

test('(b)(c) a hidden side chat says nothing, and shown again says nothing it gained while hidden', async () => {
  const main = freshChat(), other = newChat();
  state.current = main.id;
  const side = openSide(other);
  await sendFromSide(side);
  start.resolve({ runId: 'side-run', assistantId: 'reply-1' }); await settle(); await settle();
  quiet();
  side.el.hidden = true; // another work tab is shown (index.js#renderWorkspace)
  event(other, { type: 'tool_start', tool: 'Bash', toolUseId: 's1', input: { command: 'ls', description: 'List files' } });
  event(other, { type: 'done', provider: 'api' });
  assert.deepEqual(heard(), [], 'hidden: silent');
  side.el.hidden = false; side.render();
  assert.deepEqual(heard(), [], 'shown again: no stale end over what is on screen');
  event(other, { type: 'error_note', message: 'note' });
  other.messages.push({ role: 'assistant', text: '', at: new Date().toISOString(), streaming: true, tools: [], events: [], approvals: [] });
  side.render();
  assert.deepEqual(heard(), ['side: ' + REPLY_STARTED], 'what comes after is said');
  closeSide(side);
});

test('(c) the main chat hidden by document mode says nothing, and nothing it gained when shown again', async () => {
  const chat = freshChat();
  await send(chat); quiet();
  $('#app').dataset.mode = 'document';
  try {
    event(chat, { type: 'tool_start', tool: 'Bash', toolUseId: 't1', input: { command: 'ls', description: 'List files' } });
    event(chat, { type: 'done', provider: 'api' });
    assert.deepEqual(heard(), []);
  } finally { $('#app').dataset.mode = 'chat'; }
  renderChat();
  assert.deepEqual(heard(), []);
});

test('(c)(d) a question asked in document mode is said once on return to chat; one already heard is not said again', async () => {
  const chat = freshChat();
  await send(chat); quiet();
  $('#app').dataset.mode = 'document';
  try {
    event(chat, { type: 'approval', approvalId: 'ap-doc', runId: 'run-1', request: { kind: 'command', command: 'ls' } });
    assert.deepEqual(heard(), [], 'hidden: silent');
  } finally { $('#app').dataset.mode = 'chat'; }
  renderChat(); renderChat();
  const question = 'Barkdown needs your answer: Allow running a command? Allow and Decline are in the conversation.';
  assert.deepEqual(heard(), [question], 'said once on return');

  const asked = freshChat();
  await send(asked);
  event(asked, { type: 'approval', approvalId: 'ap-chat', runId: 'run-1', request: { kind: 'command', command: 'pwd' } });
  assert.deepEqual(heard().slice(-1), [question]);
  quiet();
  $('#app').dataset.mode = 'editor';
  try { renderChat(); } finally { $('#app').dataset.mode = 'chat'; }
  renderChat();
  assert.deepEqual(heard(), [], 'heard in chat mode: not said again');
});

test('(c) a closed side chat writes nothing to its tab or the chat, and a closed voice says nothing', async () => {
  const main = freshChat(), other = newChat();
  state.current = main.id;
  const side = openSide(other);
  await sendFromSide(side, 'Asked before closing');
  const sideVoice = side.el.querySelector('.bw-side-voice'), lines = [];
  new MutationObserver(records => records.forEach(r => r.addedNodes.forEach(n => lines.push(n.textContent)))).observe(sideVoice, { childList: true });
  other.chatScroll = 120;
  closeSide(side);
  other.title = 'Renamed after closing';
  start.reject(new Error('IPC acknowledgement lost')); await settle(); await settle();
  side.savePosition();
  assert.equal(side.tab.title, 'Asked before closing', 'the closed tab keeps its title');
  assert.equal(other.chatScroll, 120, 'the closed view does not overwrite the scroll position');
  await settle();
  assert.deepEqual(lines, []);
  assert.equal(other.messages.at(-1).error, 'IPC acknowledgement lost', 'the chat itself still records the outcome');

  // The voice itself: a region taken out of the page is silent.
  const box = document.createElement('div'), gone = document.createElement('div');
  box.append(gone); document.body.append(box);
  const voice = createTranscriptVoice(gone), chat = { id: 'gone', messages: [] };
  voice.follow(chat);
  box.remove();
  chat.messages.push({ role: 'assistant', text: 'Late', at: 'x', streaming: false, tools: [], approvals: [] });
  voice.follow(chat);
  assert.equal(gone.childElementCount, 0);
});

test('(e) a side chat approval answered after the person moved to the main message box leaves focus there', async () => {
  const main = freshChat(), other = newChat();
  state.current = main.id;
  const side = openSide(other);
  await sendFromSide(side);
  start.resolve({ runId: 'side-run', assistantId: 'reply-1' }); await settle(); await settle();
  event(other, { type: 'approval', approvalId: 'sap', runId: 'side-run', request: { kind: 'command', command: 'ls' } });
  side.el.querySelector('[data-approve="1"]').click();
  $('#bw-prompt').focus();
  approve.resolve(); await settle(); await settle();
  assert.equal(document.activeElement, $('#bw-prompt'));
  event(other, { type: 'done', provider: 'api' });
  closeSide(side);
});

test.after(() => { composer.destroy(); dom.window.close(); });
