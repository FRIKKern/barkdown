// Deleting a chat: the sidebar's Delete… (chat-menu.js) and an assistant's chat.delete (control.js) both come here.
//
// - One delete per chat at a time. A second press while the first is out gets the same answer: one request to
//   main and one message.
// - With profiles, main deletes the chat first. Only then does the chat leave this window, with one "Deleted" message.
// - An answer that never came back, or came back as an error after the request was sent, may still have
//   deleted the chat. Barkdown reads the workspace again before it says anything: gone means deleted, still
//   there means not deleted, and a second failed read says it could not confirm. It never says "deleted" or
//   "not deleted" without knowing.
// - An answer that lands after a profile switch, or after the chat was replaced by a reload, belongs to a view
//   that is gone: it changes nothing here and says nothing.
// - Each call to main gets ANSWER_MS (20 s, longer than website.js's 15 s page answer: a delete waits on main's
//   workspace write). A delete request with no answer by then counts as an answer that never came back (checked as
//   above), so the row always leaves "deleting…". An answer that lands after that is stale: it changes nothing and
//   says nothing.
//
// deps: state, api, toast(message, kind, timeout), canDelete(chat) (false: a tab has unsaved work),
// removeLocal(id) (takes the chat out of this window and redraws), render().
import { errorMessage } from './ui.js';

export const ANSWER_MS = 20000;

// The call's answer, or an error once `ms` have passed. A late answer (or late error) goes nowhere.
function bounded(call, ms) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('The app did not answer in time')), ms); });
  return Promise.race([Promise.resolve(call).finally(() => clearTimeout(timer)), late]);
}

export function createChatDeletion({ state, api, toast, canDelete = () => true, removeLocal, render = () => {} }) {
  const load = () => bounded(api.state.load(), ANSWER_MS);
  const pending = new Map(); // chatId -> { chat, outcome }

  function deleteChat(id) {
    const chat = state.chats[id];
    const out = pending.get(id);
    if (out && out.chat === chat) return out.outcome;
    if (!chat) return Promise.resolve('missing');
    if (!canDelete(chat)) return Promise.resolve('kept');
    if (!state.profileId) { removeLocal(id); return Promise.resolve('deleted'); }
    const entry = { chat };
    const done = () => { if (pending.get(id) === entry) pending.delete(id); };
    entry.outcome = attempt(id, chat, done).then(result => {
      done();
      // A kept chat drops its "deleting" mark. A stale answer belongs to a closed view: no redraw (a redraw saves).
      if (result === 'refused' || result === 'unknown') render();
      return result;
    }, error => { done(); throw error; });
    pending.set(id, entry);
    render();
    return entry.outcome;
  }

  async function attempt(id, chat, done) {
    const profileId = state.profileId, title = chat.title || 'Untitled chat';
    const current = () => state.profileId === profileId && state.chats[id] === chat;
    let sent = false, failure = null;
    try {
      const latest = await load();
      if (!current()) return 'stale';
      sent = true;
      await bounded(api.state.command({ type: 'delete-chat', chatId: id, expectedRevision: latest.ownership.revision }), ANSWER_MS);
    } catch (error) { failure = error; }
    if (!current()) return 'stale';
    if (!failure) { done(); removeLocal(id); toast(`Deleted “${title}”.`); return 'deleted'; }
    if (!sent) return settle(`“${title}” was not deleted: ${errorMessage(failure)}`, 'refused');
    // The request reached main and its answer was an error, or no answer: read the workspace before saying anything.
    let gone;
    try {
      const latest = await load();
      if (!current()) return 'stale';
      gone = !latest?.chats?.[id];
    } catch {
      if (!current()) return 'stale';
      return settle(`Could not confirm whether “${title}” was deleted (${errorMessage(failure)}). It stays in the list until Barkdown can check; Delete… checks first.`, 'unknown');
    }
    if (gone) { done(); removeLocal(id); toast(`Deleted “${title}”.`); return 'deleted'; }
    return settle(`“${title}” was not deleted: ${errorMessage(failure)}`, 'refused');
  }

  function settle(message, outcome) {
    toast(message, 'error', 8000);
    return outcome;
  }

  return { deleteChat, deleting: id => Boolean(state.chats[id]) && pending.get(id)?.chat === state.chats[id] };
}
