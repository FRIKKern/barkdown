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
// The main transcript and each side chat have a voice of their own. Only a voice on screen speaks: a side chat tab
// not shown, or closed, says nothing, and one shown again says nothing it gained while hidden. A chat on screen
// twice (main and side) is said once: the voices share what each chat has said. One thing gained while hidden is
// said when the transcript is shown again (back from document or editor mode, or the side chat tab shown again): a
// question still waiting for Allow or Decline that no voice has said.
//
// The end of a reply is kept short: its words without code blocks (said once as "… (code not read)"), about
// REPLY_LIMIT characters cut between words; or the first sentence of why it stopped, about REASON_LIMIT characters.
// A send the app never acknowledged may still be running (conversation.js#sendUnconfirmed), so it is not called
// stopped: "Barkdown could not confirm the reply: …".
//
// replaceKeepingFocus redraws a transcript and puts focus back on the same control in the new markup. It acts only
// when focus was inside the transcript just before; a control that is gone gives focus to the transcript itself.
import { inlineMarkdownHtml } from './ui.js';
import { runningLabel, describeTool, sendUnconfirmed } from './conversation.js';

export const REPLY_STARTED = 'Barkdown is answering.';
export const CODE_NOT_READ = '… (code not read)';
export const REPLY_LIMIT = 300;
export const REASON_LIMIT = 160;
const REST = '… The rest is in the conversation.';
const CODE = '\uE000'; // stands for CODE_NOT_READ while the words are cut: one word, kept whole or left out

// The reply's words without its markdown, read off an inert template so no picture in it is fetched. Code blocks
// are not read: the first becomes CODE, the others go.
function plainText(markdown) {
  const box = document.createElement('template');
  box.innerHTML = inlineMarkdownHtml(String(markdown || ''));
  box.content.querySelectorAll('pre').forEach((pre, n) => pre.replaceWith(n ? ' ' : ` ${CODE} `));
  return (box.content.textContent || '').replace(/\s+/g, ' ').trim();
}
// What a person sees as one character (an emoji, a letter with its accents), with where it starts in the text.
// Without Intl.Segmenter, a code point: a cut never splits a surrogate pair.
const graphemes = typeof Intl === 'object' && typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
function* characters(text) {
  if (graphemes) { yield* graphemes.segment(text); return; }
  let index = 0;
  for (const segment of text) { yield { segment, index }; index += segment.length; }
}
// At most `limit` characters, never inside one. Cut at the last space when it lies past 60% of the limit, else at
// the limit: a short first word followed by text without spaces (Chinese, Japanese) is not cut down to that word.
function cut(text, limit) {
  if (text.length <= limit) return { text, cut: false };
  let n = 0, end = -1, space = -1;
  for (const { segment, index } of characters(text)) {
    if (n === limit) end = index;
    if (segment === ' ' && n > limit * 0.6) space = index;
    if (n++ === limit) break;
  }
  if (end < 0) return { text, cut: false };
  return { text: text.slice(0, space >= 0 ? space : end).trim(), cut: true };
}
// A cut that left the code out still says it was there, once.
function replied(words) {
  const short = cut(words, REPLY_LIMIT);
  const said = short.text.replace(CODE, CODE_NOT_READ);
  if (!short.cut) return said;
  const codeCut = words.includes(CODE) && !short.text.includes(CODE);
  return `${said}${codeCut ? ` ${CODE_NOT_READ.slice(2)}` : ''}${REST}`;
}
// Why a reply stopped: its first sentence, at most about REASON_LIMIT characters.
function reason(error) {
  const text = String(error || '').replace(/\s+/g, ' ').trim();
  const first = /^.*?[.!?](?=\s|$)/.exec(text)?.[0] || text;
  const short = cut(first, REASON_LIMIT);
  return short.cut ? `${short.text}…` : short.text;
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

// Every sayable thing the chat holds, in order, as [key, words(), waiting]: waiting is a question still waiting for
// an answer. A key is said at most once per chat on screen.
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
    for (const a of m.approvals || []) if (a.status === 'pending') yield [`${base}:ask:${a.approvalId}`, () => `Barkdown needs your answer: ${approvalQuestion(a)} Allow and Decline are in the conversation.`, true];
    if (!m.streaming) {
      yield [`${base}:end`, () => {
        if (m.error) return `${sendUnconfirmed(m) ? 'Barkdown could not confirm the reply' : 'Barkdown stopped'}: ${reason(m.error)}`;
        const words = plainText(m.text);
        return words ? `Barkdown replied: ${replied(words)}` : 'Barkdown finished.';
      }];
    }
  }
}

// What each chat has said, by any voice, so a chat on screen in two places is said once.
const spokenByChat = new Map();
function spoken(chatId) {
  if (!spokenByChat.has(chatId)) spokenByChat.set(chatId, new Set());
  return spokenByChat.get(chatId);
}

// `region`: a polite live region (aria-live="polite", not atomic) that is in the page before anything is said, inside
// what hides its transcript. `visible`: false while the transcript is hidden another way (the main chat in document
// mode is hidden by style, not by [hidden]).
export function createTranscriptVoice(region, { keep = 3, visible = () => true } = {}) {
  // The chat this voice last saw on screen, and what it held then or has gained since. null after the transcript
  // was hidden or closed: whatever the chat holds when it is next on screen is known, not said.
  let chatId = null;
  // The chat that was on screen while the transcript was hidden (document or editor mode, another work tab).
  let away = null;
  const known = new Set();
  function say(words) {
    const line = document.createElement('p');
    line.textContent = words;
    region.append(line);
    while (region.childElementCount > keep) region.firstElementChild.remove();
  }
  const onScreen = () => region.isConnected && !region.closest('[hidden]') && visible();
  return {
    // Called after each redraw with the chat on screen.
    follow(chat) {
      if (!chat) return;
      if (!onScreen()) { chatId = null; away = chat.id; return; }
      const said = spoken(chat.id);
      if (chat.id !== chatId) {
        const back = chat.id === away;
        chatId = chat.id; away = null; known.clear(); region.replaceChildren();
        for (const [key, words, waiting] of sayings(chat)) {
          known.add(key);
          // Back on screen: a question asked while hidden that still waits, and no voice has said, is said now.
          if (back && waiting && !said.has(key)) { said.add(key); say(words()); }
        }
        return;
      }
      for (const [key, words] of sayings(chat)) {
        if (known.has(key)) continue;
        known.add(key);
        if (said.has(key)) continue; // the same chat on screen elsewhere said it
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
