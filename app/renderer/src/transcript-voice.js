// The chat transcript for keyboard and screen reader users.
//
// The transcript is redrawn as a whole on every streamed word (index.js#renderChat, tabs/sidechat.js). That has two
// costs this module takes away:
//  - nothing in it is a live region, so a screen reader heard nothing of a reply, a step or an approval question;
//    making the transcript itself live would read the whole conversation again on every word;
//  - a redraw replaced the element that had focus, so a step, Allow or View the person was on fell to <body>.
//
// createTranscriptVoice says each thing once, from the chat's own state rather than from the redrawn markup:
// the reply starting, each step as it starts, a step that failed, a question waiting for an answer, and the reply
// when it ends (its words, or why it stopped). Words are not read while they stream. A chat newly on screen says
// nothing about what it already holds, so switching chats never reads old replies or a reply that ended elsewhere.
//
// replaceKeepingFocus redraws a transcript and puts focus back on the same control in the new markup. It acts only
// when focus was inside the transcript just before; a control that is gone gives focus to the transcript itself.
import { inlineMarkdownHtml } from './ui.js';
import { runningLabel, describeTool } from './conversation.js';

export const REPLY_STARTED = 'Barkdown is answering.';
const REPLY_LIMIT = 600;

// The reply's words without its markdown, read off an inert template so no picture in it is fetched.
function plainText(markdown) {
  const box = document.createElement('template');
  box.innerHTML = inlineMarkdownHtml(String(markdown || ''));
  return (box.content.textContent || '').replace(/\s+/g, ' ').trim();
}
function clip(text, limit) {
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit), space = cut.lastIndexOf(' ');
  return `${(space > limit * 0.6 ? cut.slice(0, space) : cut).trim()}… The rest is in the conversation.`;
}
function approvalQuestion(a) {
  const r = a.request || {};
  if (r.kind === 'command') return 'Allow running a command?';
  if (r.outside) return `Allow ${r.tool} outside the working folder: ${r.path}?`;
  return `Allow writing ${r.path || r.tool}?`;
}

// A reply keeps its key when its id is replaced on acceptance (conversation.js#sendMessage) or when a managed chat is
// reloaded with new objects for the same turn: the turn's attempt id first, then the object it was first seen as.
const keys = new WeakMap();
function replyKey(m, index) {
  if (m.attemptId) return `turn:${m.attemptId}`;
  if (!keys.has(m)) keys.set(m, m.id ? `id:${m.id}` : `seen:${index}:${m.at || ''}`);
  return keys.get(m);
}

// Every sayable thing the chat holds, in order, as [key, words()]. A key is said at most once per chat on screen.
// The words are made only for a key not yet said: this runs on every streamed word, over the whole chat.
function* sayings(chat) {
  const messages = chat?.messages || [];
  for (let index = 0; index < messages.length; index++) {
    const m = messages[index];
    if (m.role !== 'assistant') continue;
    const base = replyKey(m, index);
    if (m.streaming) yield [`${base}:start`, () => REPLY_STARTED];
    const tools = m.tools || [];
    for (let n = 0; n < tools.length; n++) {
      const t = tools[n], step = `${base}:step:${t.id || n}`;
      // A step is said as it starts; once the reply has ended, its end says enough.
      if (m.streaming) yield [`${step}:run`, () => runningLabel(t)];
      if (t.ok === false) yield [`${step}:failed`, () => `Step failed: ${describeTool(t)}.`];
    }
    for (const a of m.approvals || []) if (a.status === 'pending') yield [`${base}:ask:${a.approvalId}`, () => `Barkdown needs your answer: ${approvalQuestion(a)} Allow and Decline are in the conversation.`];
    if (!m.streaming) {
      yield [`${base}:end`, () => {
        if (m.error) return `Barkdown stopped: ${m.error}`;
        const words = plainText(m.text);
        return words ? `Barkdown replied: ${clip(words, REPLY_LIMIT)}` : 'Barkdown finished.';
      }];
    }
  }
}

// `region`: a polite live region (aria-live="polite", not atomic) that is in the page before anything is said.
export function createTranscriptVoice(region, { keep = 3 } = {}) {
  let chatId = null;
  const said = new Set();
  function say(words) {
    const line = document.createElement('p');
    line.textContent = words;
    region.append(line);
    while (region.childElementCount > keep) region.firstElementChild.remove();
  }
  return {
    // Called after each redraw with the chat on screen.
    follow(chat) {
      if (!chat) return;
      if (chat.id !== chatId) {
        chatId = chat.id; said.clear(); region.replaceChildren();
        for (const [key] of sayings(chat)) said.add(key);
        return;
      }
      for (const [key, words] of sayings(chat)) {
        if (said.has(key)) continue;
        said.add(key);
        say(words());
      }
    },
  };
}

// Which control this is, in words that survive a redraw: its tag, its own data-, id and href attributes, and the
// step, approval or recovery card it sits in. The nth control with the same words is the same control.
function fingerprint(node) {
  const own = [...node.attributes].filter(a => a.name.startsWith('data-') || a.name === 'id' || a.name === 'href').map(a => `${a.name}=${a.value}`).sort();
  const card = node.closest('[data-step],[data-approval],[data-recovery]');
  const where = card ? ['step', 'approval', 'recovery'].map(k => card.dataset[k]).find(v => v != null) : '';
  return `${node.tagName}|${own.join('&')}|${card ? card.tagName : ''}:${where}`;
}
function sameControls(container, print, tag) {
  return [...container.querySelectorAll(tag)].filter(node => fingerprint(node) === print);
}

export function replaceKeepingFocus(container, html) {
  const doc = container.ownerDocument, active = doc.activeElement;
  const inside = active && active !== container && container.contains(active);
  let mark = null;
  if (inside) {
    const print = fingerprint(active);
    mark = { print, tag: active.tagName, nth: sameControls(container, print, active.tagName).indexOf(active) };
    if ('value' in active && active.tagName === 'TEXTAREA') { mark.value = active.value; mark.start = active.selectionStart; mark.end = active.selectionEnd; }
  }
  container.innerHTML = html;
  // A redraw of a transcript that is closed or hidden moves no focus.
  if (!mark || !container.isConnected || container.closest('[hidden]')) return null;
  const target = sameControls(container, mark.print, mark.tag)[mark.nth] || null;
  if (target) {
    if (mark.value != null) { target.value = mark.value; try { target.setSelectionRange(mark.start, mark.end); } catch {} }
    target.focus({ preventScroll: true });
    return target;
  }
  container.focus({ preventScroll: true });
  return container;
}
