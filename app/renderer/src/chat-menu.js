// The chat list in the sidebar and each chat's menu: right-click a row, or its "…" button (shown on hover or
// keyboard focus). Rename…, Pin to top / Unpin, Save as a note, Export as Markdown…, Export with side chats… (a
// main chat that has side chats), Delete…. The menu opens
// through menus.js, so Escape, arrows, outside clicks and the look match every other menu.
//
// - Rename sets `named`, so the first message never replaces a title the person chose (shared/chat-menu.js).
// - Pins are `pinnedAt` on the chat, saved with the workspace like its other fields; pinned chats list first
//   in the order they were pinned. A workspace saved before pins existed simply has none.
// - Save as a note keeps New page's rules through clip-note.js in its own slot: the request and its Markdown are
//   saved before main is asked, a retry reuses them, two quick presses make one note, and a result that lands
//   after a profile or library switch is dropped. A request main refuses for good is dropped with the reason;
//   an unconfirmed one shows in Pages with Retry and Discard. The note's Markdown is capped (shared/chat-menu.js).
// - Export as Markdown asks main for the save dialog; main writes only the file the person picked.
// - Delete… goes through chat-delete.js: one delete per chat, the row says "deleting" until main answers (or 20 s pass), and an
//   answer that may have landed is checked before anything is said. While a chat is being deleted its menu items
//   are off.
//
// From the keyboard each row is a button: Up, Down, Home and End go between chats, F2 renames, Delete deletes
// (after the same question; on a Mac laptop, whose Delete key sends Backspace, Cmd+Backspace as in Finder; plain
// Backspace does nothing), and Shift+F10 or the menu key opens the menu. A redraw keeps focus on the same row.
// After Rename, Pin or Delete focus goes back to that row (after a delete, to the next one), but only while
// focus is still in the list, in its menu, or nowhere: a person who moved on while main answered stays where
// they went.
import { el, esc, iconHtml, toast, errorMessage, basename, relativeTime } from './ui.js';
import { toggleMenu, hideMenus } from './menus.js';
import { askText, askConfirm } from './dialogs.js';
import { createClipAction } from './clip-note.js';
import { chatMarkdown, sidebarOrder } from '../../shared/chat-menu.js';

const LIMIT = 30;
const REASONS = {
  empty: ['No messages', 'This chat has no messages to save yet.'],
  running: ['Replying…', 'Save or export once the reply has finished.'],
  library: ['Library off', 'Saving a chat as a note needs this profile’s local library. Turn it on in Settings › Barkpark.'],
  deleting: ['Deleting…', 'This chat is being deleted.'],
};
const KEYS_HELP = 'Up and Down go between chats. F2 renames, Delete or Command+Backspace deletes, Shift+F10 opens chat actions.';

// deps: state, api, serialise, render, refresh (library), pages, place(note), openNote(note, chatId), deleteChat(id) (a
// promise of 'deleted' or another outcome), deleting(id), switchChat(id).
export function createChatMenu(deps) {
  const { state, api } = deps;
  let menu = null, rendered = '', listHost = null;
  const deleting = id => Boolean(deps.deleting?.(id));
  const parentTitle = chat => state.chats[chat.parent]?.title || chat.parentTitle || null;
  const sideChatsOf = chat => chat.parent ? [] : Object.values(state.chats).filter(other => other && other.parent === chat.id);
  const markdown = (chat, target, sideChats = []) => chatMarkdown(chat, { target, parentTitle: parentTitle(chat), sideChats });
  const libraryReady = () => Boolean(state.profileId && state.settings?.barkpark?.local?.enabled);
  const blocked = (chat, act) => {
    if (deleting(chat.id)) return 'deleting';
    if (act !== 'note' && act !== 'export' && act !== 'export-sides') return null;
    if (!chat.messages?.length) return 'empty';
    if (chat.runId || (act === 'export-sides' && sideChatsOf(chat).some(side => side.runId))) return 'running';
    return act === 'note' && !libraryReady() ? 'library' : null;
  };

  // The request remembers its chat, so a retry from Pages opens the note beside the chat it came from; if that
  // chat is gone, beside the current one. A press on another chat while one chat's request is kept checks that
  // request quietly (it lands in Pages; the screen stays on the chat pressed), then saves the pressed chat.
  const named = id => state.chats[id]?.title ? `“${state.chats[id].title}”` : null;
  const saveNote = createClipAction({ state, api, serialise: deps.serialise, pages: deps.pages, refresh: deps.refresh, render: deps.render, place: deps.place,
    slot: 'chatNoteCreation', lenient: true, notice: 'chat-note', unavailable: () => libraryReady() ? null : REASONS.library[1], remember: chatId => (typeof chatId === 'string' ? { chatId } : {}),
    passOn: (intent, chatId) => typeof chatId === 'string' && intent.chatId !== chatId,
    words: { earlier: 'The earlier chat note', saving: 'Saving the chat as a note', notice: 'Chat note not confirmed.', dropped: 'Dropped the unconfirmed chat note. Save as a note makes a new one.',
      held: (intent, chatId, dropped) => `${named(chatId) || 'This chat'} was not saved. Press Save as a note on ${named(chatId) || 'it'} again${dropped ? '.' : `: it checks the earlier note${named(intent.chatId) ? ' of ' + named(intent.chatId) : ''} first, then saves ${named(chatId) || 'this chat'}.`}` },
    open: (note, chatId, intent) => deps.openNote(note, [intent?.chatId, chatId, state.current].find(id => id && state.chats[id])),
    done: (note, intent, earlier, retried, quiet) => toast(!earlier ? `Saved as a note: ${note.title || intent.title || 'Untitled'}`
      : quiet ? `Saved the earlier note of ${named(intent.chatId) || 'another chat'}, which was not confirmed: ${note.title || intent.title}. It is in Pages.`
      : retried ? `Saved the earlier chat note: ${note.title || intent.title}.`
      : `Saved this chat’s earlier note, which was not confirmed: ${note.title || intent.title}.`),
    report: message => toast(message, 'error', 8000) });

  // Focus is free to move back to the list only while it is in the list, in the chat menu, or nowhere (the body,
  // or a node a redraw took away). Anywhere else, the person went there.
  const focusFree = () => {
    const active = document.activeElement;
    return !active || active === document.body || !active.isConnected || Boolean(listHost?.contains(active)) || Boolean(menu?.contains(active));
  };
  const rowButtons = () => listHost ? [...listHost.querySelectorAll('[data-context]')] : [];
  const rowOf = id => rowButtons().find(button => button.dataset.context === id) || null;
  const focusRow = id => { const row = id && rowOf(id); if (row && focusFree()) row.focus({ preventScroll: false }); };

  async function rename(chat) {
    const title = await askText({ title: 'Rename chat', value: chat.title, confirm: 'Rename' });
    if (state.chats[chat.id] !== chat) return;
    if (title === null) { focusRow(chat.id); return; }
    if (!title) { toast('A chat needs a name. The old name is kept.', 'error'); focusRow(chat.id); return; }
    chat.title = title.slice(0, 120);
    chat.named = true;
    for (const other of Object.values(state.chats)) if (other.parent === chat.id) other.parentTitle = chat.title;
    for (const favorite of state.favorites) {
      if (favorite.chatId === chat.id) favorite.chatTitle = chat.title;
      if (favorite.target?.kind === 'chat' && favorite.target.id === chat.id) favorite.label = chat.title;
    }
    deps.render();
    focusRow(chat.id);
  }

  function togglePin(chat) {
    chat.pinnedAt = chat.pinnedAt ? null : new Date().toISOString();
    deps.render();
    focusRow(chat.id);
  }

  async function exportFile(chat, withSides = false) {
    try {
      const result = await api.chats.exportMarkdown({ title: chat.title, markdown: markdown(chat, 'file', withSides ? sideChatsOf(chat) : []) });
      if (result) toast('Exported to ' + basename(result.filePath));
    } catch (error) { toast('Could not export: ' + errorMessage(error), 'error'); }
  }

  // The chat after this one in the list takes focus once it is deleted (the one before, for the last row).
  async function remove(chat) {
    const confirmed = await askConfirm(`Delete chat "${chat.title}"?`, { title: 'Delete chat?', confirm: 'Delete', danger: true });
    if (state.chats[chat.id] !== chat) return;
    if (!confirmed) { focusRow(chat.id); return; }
    const outcome = await deps.deleteChat(chat.id);
    const place = neighbour(chat.id);
    places.delete(chat.id);
    if (outcome === 'stale' || outcome === 'missing') return;
    if (outcome !== 'deleted') { if (state.chats[chat.id] === chat) focusRow(chat.id); return; }
    const ids = rowButtons().map(button => button.dataset.context);
    focusRow(ids.length ? ids[Math.min(place, ids.length - 1)] : null);
  }
  // Where the deleted chat stood among the rows when Delete was pressed: the row now at that place is the next one.
  const places = new Map();
  const neighbour = id => places.get(id) ?? 0;

  function run(chat, act) {
    const reason = blocked(chat, act);
    if (reason === 'deleting') return undefined;
    if (reason) return toast(REASONS[reason][1], 'error');
    if (act === 'delete') places.set(chat.id, Math.max(0, rowButtons().findIndex(button => button.dataset.context === chat.id)));
    if (act === 'rename') return rename(chat);
    if (act === 'pin') return togglePin(chat);
    if (act === 'note') return saveNote(async () => ({ title: chat.title, markdown: markdown(chat, 'paper') }), chat.id);
    if (act === 'export') return exportFile(chat);
    if (act === 'export-sides') return exportFile(chat, true);
    if (act === 'delete') return remove(chat);
  }

  function itemsHtml(chat) {
    const item = (act, icon, label, extra = '') => {
      const reason = blocked(chat, act);
      return `<button type="button" role="menuitem" data-chat-act="${act}" ${reason ? `disabled title="${esc(REASONS[reason][1])}"` : ''} ${extra}>${iconHtml(icon)}${esc(label)}${reason ? `<small>${esc(REASONS[reason][0])}</small>` : ''}</button>`;
    };
    return item('rename', 'square-pen', 'Rename…') + item('pin', chat.pinnedAt ? 'pin-off' : 'pin', chat.pinnedAt ? 'Unpin' : 'Pin to top')
      + '<hr>' + item('note', 'notebook-pen', 'Save as a note') + item('export', 'download', 'Export as Markdown…')
      + (sideChatsOf(chat).length ? item('export-sides', 'download', 'Export with side chats…') : '')
      + '<hr>' + item('delete', 'trash', 'Delete…', 'class="danger"');
  }

  // Open the menu for one chat against `anchor` (its "…" button). A right-click always opens it.
  function open(chatId, anchor, { reopen = false } = {}) {
    const chat = state.chats[chatId];
    if (!chat) return;
    if (!menu) { menu = el('<div class="bw-menu bw-chat-menu" role="menu" aria-label="Chat actions" hidden></div>'); document.getElementById('app').appendChild(menu); }
    if (reopen) hideMenus();
    menu.innerHTML = itemsHtml(chat);
    menu.dataset.chat = chatId;
    menu.querySelectorAll('[data-chat-act]').forEach(button => { button.onclick = () => { hideMenus(); run(chat, button.dataset.chatAct); }; });
    toggleMenu(menu, anchor);
  }

  // The rows. The list is redrawn only when it changed, so an open menu keeps its anchor; when it did change
  // under an open menu, the menu closes rather than point at a row that is gone.
  function renderList(host) {
    listHost = host;
    const html = sidebarOrder(state.order, state.chats).slice(0, LIMIT).map(chat => {
      const where = `${chat.parent ? '↳ ' + esc(parentTitle(chat) || 'deleted conversation') + ' · ' : ''}${esc(chat.folder ? basename(chat.folder) : 'no folder')}${deleting(chat.id) ? ' · deleting…' : chat.runId ? ' · working' : ''} · ${esc(relativeTime(chat.updatedAt))}`;
      const pin = chat.pinnedAt ? `<span class="bw-chat-pin" title="Pinned" aria-label="Pinned">${iconHtml('pin', 11)}</span>` : '';
      return `<div class="bw-chat-row${chat.pinnedAt ? ' pinned' : ''}"><button class="bw-nav ${chat.id === state.current && state.mode === 'chat' ? 'selected' : ''}" data-context="${esc(chat.id)}" aria-describedby="bw-chat-keys-help"${deleting(chat.id) ? ' aria-busy="true"' : ''}><span>${esc(chat.title)}<small>${where}</small></span>${pin}</button><button type="button" class="bw-chat-more" data-chat-menu="${esc(chat.id)}" aria-haspopup="menu" aria-expanded="false" aria-label="Actions for ${esc(chat.title)}" title="Chat actions">${iconHtml('ellipsis', 13)}</button></div>`;
    }).join('') + `<span class="bw-page-move-copy" id="bw-chat-keys-help">${esc(KEYS_HELP)}</span>`;
    if (html === rendered && host.childElementCount) return;
    if (menu && !menu.hidden) hideMenus();
    // A redraw (a reply's "working", the minute in "2 min ago", a rename) must not drop keyboard focus on the body.
    const active = document.activeElement;
    const mark = host.contains(active) && (active.dataset.context || active.dataset.chatMenu)
      ? { id: active.dataset.context || active.dataset.chatMenu, more: Boolean(active.dataset.chatMenu), at: rowButtons().indexOf(active.closest('.bw-chat-row')?.querySelector('[data-context]')) } : null;
    rendered = html;
    host.innerHTML = html;
    if (mark) {
      const rows = rowButtons();
      const row = rows.find(button => button.dataset.context === mark.id) || rows[Math.min(Math.max(mark.at, 0), rows.length - 1)];
      const target = mark.more && row?.dataset.context === mark.id ? row.parentElement.querySelector('[data-chat-menu]') : row;
      target?.focus({ preventScroll: true });
    }
    host.querySelectorAll('[data-context]').forEach(row => {
      row.onclick = () => deps.switchChat(row.dataset.context);
      row.oncontextmenu = event => { event.preventDefault(); open(row.dataset.context, row.parentElement.querySelector('[data-chat-menu]'), { reopen: true }); };
      row.onkeydown = event => {
        const id = row.dataset.context, chat = state.chats[id];
        // Cmd+Backspace: the Mac laptop's Delete key, as in Finder. Never plain Backspace.
        const macDelete = event.metaKey && event.key === 'Backspace' && !event.altKey && !event.ctrlKey && !event.shiftKey;
        if (macDelete && chat) { event.preventDefault(); run(chat, 'delete'); return; }
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        if ((event.shiftKey && event.key === 'F10') || event.key === 'ContextMenu') { event.preventDefault(); open(id, row.parentElement.querySelector('[data-chat-menu]'), { reopen: true }); return; }
        if (event.shiftKey || !chat) return;
        if (event.key === 'F2') { event.preventDefault(); run(chat, 'rename'); return; }
        if (event.key === 'Delete') { event.preventDefault(); run(chat, 'delete'); return; }
        const rows = rowButtons(), at = rows.indexOf(row);
        const target = { ArrowDown: rows[at + 1], ArrowUp: rows[at - 1], Home: rows[0], End: rows.at(-1) }[event.key];
        if (!(event.key in { ArrowDown: 1, ArrowUp: 1, Home: 1, End: 1 })) return;
        event.preventDefault();
        target?.focus();
      };
    });
    host.querySelectorAll('[data-chat-menu]').forEach(button => { button.onclick = () => open(button.dataset.chatMenu, button); });
  }

  return { renderList, open, saveNote };
}
