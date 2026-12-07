// Cross-chat awareness. Every chat (the main conversation and its side chats) is persisted by the
// renderer in workspace.json; this module reads that file so a run can see the other conversations:
// a side chat gets the main conversation's latest exchanges as context, the main chat can list and
// read its side chats, and the document tools expose the same through list_conversations and
// read_conversation. Read-only; nothing here writes.

// `count` messages with the one at `at` in the middle (or as near as the chat's ends allow).
function aroundWindow(messages, at, count) {
  const end = Math.min(messages.length, Math.max(0, at - Math.floor((count - 1) / 2)) + count);
  return messages.slice(Math.max(0, end - count), end);
}

function createConversations(store) {

const LIST_MAX = 30;
// The window's internal chat for notes opened outside a chat; not a conversation (chat search skips it too).
const DIRECT = 'direct';

function workspace() { return store.readJson('workspace.json', null) || { chats: {}, order: [] }; }

function clip(text, max) {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  return value.length > max ? value.slice(0, max - 1) + '…' : value;
}

// '' when the time is missing or unreadable, so an undated message never reads as decades old.
function ago(iso) {
  if (!iso) return '';
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 0) return '';
  const m = Math.round(ms / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}

function describe(chat, all) {
  const messages = chat.messages || [];
  const lastUser = [...messages].reverse().find(m => m.role === 'user');
  const lastReply = [...messages].reverse().find(m => m.role === 'assistant' && m.text);
  const parent = chat.parent ? all[chat.parent] : null;
  return {
    id: chat.id,
    title: chat.title,
    kind: chat.side ? 'side chat' : 'main chat',
    parent: parent ? { id: parent.id, title: parent.title } : undefined,
    sideChats: Object.values(all).filter(c => c.side && c.parent === chat.id && c.id !== DIRECT).map(c => ({ id: c.id, title: c.title })),
    folder: chat.folder || null,
    updated: chat.updatedAt,
    messages: messages.length,
    running: Boolean(chat.runId),
    tabs: (chat.tabs || []).map(t => t.title).filter(Boolean),
    lastQuestion: lastUser ? clip(lastUser.text || (lastUser.images?.length ? '(image)' : ''), 160) : '',
    lastReply: lastReply ? clip(lastReply.text, 200) : '',
  };
}

// Every conversation, newest first, with a one-line summary of where it stands.
function listConversations() {
  const ws = workspace();
  const all = ws.chats || {};
  return Object.values(all)
    .filter(c => c && c.id !== DIRECT && Array.isArray(c.messages))
    .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
    .slice(0, LIST_MAX)
    .map(c => describe(c, all));
}

function messageLine(m, perMessage) {
  const age = ago(m.at);
  const when = age ? ` (${age})` : '';
  if (m.role === 'user') return `You${when}: ${clip(m.text || '', perMessage)}${m.images?.length ? ` [${m.images.length} image(s) attached]` : ''}`;
  const tools = (m.tools || []).map(t => t.tool).filter(Boolean);
  const events = (m.events || []).map(e => e.label).filter(Boolean);
  const notes = [];
  if (tools.length) notes.push(`tools: ${[...new Set(tools)].slice(0, 8).join(', ')}`);
  if (events.length) notes.push(`opened: ${[...new Set(events)].slice(0, 6).join('; ')}`);
  const body = clip(m.text || (m.streaming ? '(still writing)' : ''), perMessage);
  return `Barkdown${when}: ${body}${notes.length ? ` [${notes.join(' · ')}]` : ''}`;
}

// One conversation as a readable transcript: the last `limit` messages (a whole number 1-500,
// whatever a caller sends, so slice(-limit) never turns a negative limit into a head cut), each trimmed.
// With `around` (a message id, as chat search names hits), the window is centred on that message
// instead of ending at the newest one, and that message is marked; an id the chat lacks is an error.
function readConversation(id, { limit = 24, perMessage = 1500, around } = {}) {
  const wanted = Math.trunc(Number(limit));
  const count = Number.isNaN(wanted) ? 24 : Math.min(500, Math.max(1, wanted));
  const ws = workspace();
  const all = ws.chats || {};
  // Own keys only, so 'constructor' or '__proto__' is no conversation; the internal direct chat is not one either.
  const chat = id !== DIRECT && Object.hasOwn(all, id) ? all[id] : null;
  if (!chat) return null;
  const head = describe(chat, all);
  const kept = chat.messages || [];
  const at = around == null ? -1 : kept.findIndex(m => m && m.id === around);
  if (around != null && at < 0) throw new Error(`No message with id ${around} in conversation ${id}.`);
  const messages = at < 0 ? kept.slice(-count) : aroundWindow(kept, at, count);
  const lines = [
    `# ${chat.title} (${head.kind}${head.parent ? `, opened from "${head.parent.title}"` : ''})`,
    `id: ${chat.id} · ${head.messages} message(s)${ago(chat.updatedAt) ? ` · updated ${ago(chat.updatedAt)}` : ''}${chat.folder ? ` · working folder ${chat.folder}` : ''}${head.running ? ' · a run is in progress' : ''}`,
    head.tabs.length ? `open beside it: ${head.tabs.join(', ')}` : '',
    head.sideChats.length ? `side chats: ${head.sideChats.map(s => `${s.title} (${s.id})`).join(', ')}` : '',
    '',
    ...messages.map(m => (at >= 0 && m === kept[at] ? '▶ ' : '') + messageLine(m, perMessage)),
  ].filter(line => line !== undefined);
  return lines.join('\n');
}

// The note a run receives about the conversations around it. A side chat hears the main
// conversation's latest exchanges; a main chat hears what its side chats are doing. Bounded so it
// never crowds the person's own message. Empty when there is nothing to tell.
function contextNote(chatId, { budget = 3500 } = {}) {
  const ws = workspace();
  const all = ws.chats || {};
  const chat = all[chatId];
  if (!chat) return '';
  const parts = [];
  const newestFirst = list => [...list].sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  const sideLine = (side, marker) => { const d = describe(side, all); return `  ${marker}"${side.title}" (id ${side.id}, ${d.messages} message${d.messages === 1 ? '' : 's'}${ago(side.updatedAt) ? `, ${ago(side.updatedAt)}` : ''})${d.lastQuestion ? `: last question "${d.lastQuestion}"` : ': nothing said yet'}${d.lastReply ? ` · last reply "${clip(d.lastReply, 160)}"` : ''}`; };
  if (chat.side && all[chat.parent]) {
    const parent = all[chat.parent];
    const recent = (parent.messages || []).filter(m => m.text || m.images?.length).slice(-6);
    parts.push(`You are the side chat "${chat.title}" (id ${chat.id}), opened from the main conversation "${parent.title}" (id ${parent.id}). The main conversation's latest exchanges:`);
    parts.push(...recent.map(m => '  ' + messageLine(m, 500)));
    if ((parent.tabs || []).length) parts.push(`  Open beside it: ${parent.tabs.map(t => t.title).filter(Boolean).join(', ')}.`);
    const siblings = newestFirst(Object.values(all).filter(c => c.side && c.parent === parent.id && c.id !== chat.id));
    if (siblings.length) {
      parts.push(`Other side chats of the same conversation, newest first (this chat is not among them):`);
      siblings.slice(0, 4).forEach((side, i) => parts.push(sideLine(side, i === 0 ? 'most recent: ' : '')));
    } else parts.push('There are no other side chats.');
    parts.push('read_conversation with an id gives the full transcript.');
  } else {
    const sides = newestFirst(Object.values(all).filter(c => c.side && c.parent === chat.id && (c.messages || []).length));
    if (sides.length) {
      parts.push(`${sides.length} side chat${sides.length === 1 ? '' : 's'} open beside this conversation, newest first (say which one by title or id; read one with read_conversation):`);
      sides.slice(0, 4).forEach((side, i) => parts.push(sideLine(side, i === 0 ? 'most recent: ' : '')));
    }
  }
  // The Barkpark line is reserved: a long main conversation is cut, not the library status.
  const bp = barkparkLine();
  let head = parts.join('\n');
  const room = budget - bp.length - (head ? 1 : 0);
  if (room < 2) { const note = head ? `${head}\n${bp}` : bp; return note.length > budget ? note.slice(0, budget - 1) + '…' : note; }
  if (head.length > room) head = head.slice(0, room - 1) + '…';
  return head ? `${head}\n${bp}` : bp;
}

// One line on the Barkpark connection, from the flag file the main process keeps current.
function barkparkLine() {
  const bp = store.readJson('barkpark.json', null);
  if (!bp || !bp.enabled || !(bp.viaCli || bp.server)) return `Barkpark: not connected (${bp?.reason || 'see Settings › Barkpark'}). There is no library on this profile, so documents cannot be listed or created; if the person asks for one, say this and ask what to do.`;
  const where = bp.viaCli ? `the bp CLI's active server${bp.server ? ` (${bp.server})` : ''}` : bp.server;
  const how = bp.viaCli ? 'reads go through the bp CLI' : bp.hasToken ? 'direct HTTP with a stored token' : 'direct HTTP without a token, so published papers only';
  return `Barkpark: connected to ${where}, dataset ${bp.dataset || 'production'}; ${how}. Its papers are in list_documents and search_documents with ids bp:<slug>.`;
}

return { listConversations, readConversation, contextNote };
}
module.exports = { ...createConversations(require('./store')), createConversations, aroundWindow };
