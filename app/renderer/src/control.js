// The window's half of Barkdown's control surface (C094). The main process has already decided a command
// may run (main/control.js); this carries it out through the functions a person's click reaches, so a
// command and a click cannot drift apart. Nothing here decides permission, and nothing here can switch
// Full YOLO: that is the Settings switch alone.
import { blocksToMarkdown, blocksToText, markdownToBlocks } from '../../shared/portabledoc.js';
import { outlineRows, countWords, readingMinutes, outlineSummary } from './note-outline-model.js';
import { isSubmitting } from './submission-state.js';
import { libraryScope } from './library-refresh.js';
import { sameWords } from './paper-conflict.js';
import { showSwitchHold, holdText } from './switch-hold.js';

const fail = (code, message) => Object.assign(new Error(message), { code });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
// Inert on the app root while main opens the other profile, as profile-preparation.js does for its capture: a root
// inert already is left as it is. The returned function gives it back and puts focus where it was, if inert took
// it from there and that element is still in the page. The attribute, not the property, so it reads the same in
// every DOM.
function holdInert(root) {
  if (!root || root.hasAttribute('inert')) return () => {};
  const doc = root.ownerDocument, focused = doc.activeElement;
  root.setAttribute('inert', '');
  let given = false;
  return () => {
    if (given) return;
    given = true;
    root.removeAttribute('inert');
    const here = doc.activeElement;
    if (focused && focused !== doc.body && focused.isConnected && (!here || here === doc.body)) focused.focus();
  };
}
// The one thing to say when work turned unsaved during a switch anyway: once main has opened the other profile,
// this window's saves are refused (its profile view is stale), so saving is not the way out.
const stranded = name => `“${name}” is open, but this window still shows unsaved text from the previous profile that can no longer be saved here. Copy it somewhere safe, then restart Barkdown.`;
const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
// One of a list by id, exact name, or a name only one of them contains.
function pick(list, ref, nameOf, what) {
  const exact = list.find(item => item.id === ref) || list.find(item => same(nameOf(item), ref));
  if (exact) return exact;
  const near = list.filter(item => String(nameOf(item) || '').toLowerCase().includes(String(ref).trim().toLowerCase()));
  if (near.length === 1) return near[0];
  throw fail('not_found', near.length ? `"${ref}" matches ${near.length} ${what}s: ${near.slice(0, 5).map(item => `"${nameOf(item)}" (${item.id})`).join(', ')}. Use the id.` : `There is no ${what} "${ref}".`);
}

export function mountControl(ctx) {
  const { api, state, controllers, DIRECT } = ctx;
  const assertOwner = context => { const owner = context?.profileOwner; if (owner && (owner.profileId !== state.profileId || owner.generation !== state.generation)) throw fail('profile_changed', 'The assistant’s profile view is no longer active.'); };
  const chats = () => state.order.map(id => state.chats[id]).filter(chat => chat && chat.id !== DIRECT);
  const allChats = () => Object.values(state.chats).filter(chat => chat.id !== DIRECT);
  // The chat a command means: the one named, else the caller's own (an assistant's command), else the one in view.
  const chatOf = (ref, context) => { if (ref) return pick(allChats(), ref, chat => chat.title, 'chat'); const chat = (context?.chatId && state.chats[context.chatId]) || ctx.currentChat(); if (!chat || chat.id === DIRECT) throw fail('not_found', 'There is no chat open. Start one with: barkdown chat new'); return chat; };
  const tabOf = (chat, ref) => { const n = Number(ref); if (Number.isInteger(n) && n >= 1 && n <= chat.tabs.length && !chat.tabs.some(tab => tab.id === ref)) return chat.tabs[n - 1]; return pick(chat.tabs, ref, tab => tab.title, 'tab'); };
  // Right after a start or a profile switch the cached list can still be empty: ask the library before saying a note is not there.
  const noteOf = async ref => {
    const id = String(ref).replace(/^bp:/, '');
    try { return pick(state.barkparkDocs, id, note => note.title, 'note'); } catch (error) { if (error.code !== 'not_found') throw error; }
    // A save can start a newer refresh of the same library meanwhile; only a changed profile or connection refuses.
    const scope = libraryScope(state);
    for (let attempt = 0; attempt < 3; attempt++) {
      const catalog = await ctx.refreshLibrary();
      if (libraryScope(state) !== scope) break;
      if (!catalog?.isCurrent?.() || catalog.status === 'superseded') continue;
      if (catalog.status !== 'ready') throw fail('catalog_unavailable', catalog.error || 'The library could not be refreshed. Try again.');
      return pick(catalog.documents, id, note => note.title, 'note');
    }
    throw fail('catalog_changed', 'The library changed while looking for the note. Try again.');
  };
  const show = chat => { if (state.current !== chat.id || state.mode !== 'chat') { if (chat.side && chat.parent && state.chats[chat.parent]) { ctx.switchChat(chat.parent); ctx.openTarget({ kind: 'chat', id: chat.id, title: chat.title }, state.chats[chat.parent], true); } else ctx.switchChat(chat.id); } };
  const busy = chat => Boolean(chat.runId) || isSubmitting(chat);
  const lastReply = chat => [...chat.messages].reverse().find(m => m.role === 'assistant') || null;
  const pendingApproval = chat => (lastReply(chat)?.approvals || []).find(a => a.status === 'pending') || null;
  const chatRow = chat => ({ id: chat.id, title: chat.title, current: chat.id === state.current, running: busy(chat), provider: ctx.providerFor(chat), model: chat.model || null, effort: chat.effort || null, folder: chat.folder || null, side: Boolean(chat.side), tabs: chat.tabs.length, updated: chat.updatedAt });
  const tabRow = (chat, tab, index) => ({ n: index + 1, id: tab.id, type: tab.type, title: tab.title, active: chat.active === tab.id, ...(tab.type === 'web' ? { url: tab.url } : {}), ...(tab.type === 'project' && tab.file ? { file: tab.file } : {}), ...(tab.type === 'doc' ? { note: tab.path.at(-1) || null } : {}) });
  const settled = async () => { ctx.save(); try { await api.state.save(ctx.serialise()); } catch {} };

  // Until the run is over, or until it stops to ask: an approval card is an answer the caller must give.
  async function waitFor(chat) {
    await sleep(150);
    for (;;) {
      if (!state.chats[chat.id]) throw fail('not_found', 'The chat was deleted while waiting.');
      const approval = pendingApproval(chat);
      if (approval) return { chat: chat.id, title: chat.title, waiting: 'approval', request: approval.request, text: 'The assistant is waiting for an approval. Answer with: barkdown chat approve (or --decline).' };
      if (chat.interruption) return { chat: chat.id, title: chat.title, waiting: 'interrupted', text: 'This turn was interrupted; a person must review it in the window.' };
      if (!busy(chat)) { const reply = lastReply(chat); if (!reply || !reply.streaming) return { chat: chat.id, title: chat.title, ...(reply?.error ? { error: reply.error } : {}), text: reply?.text || (reply?.error ? '' : '(no reply)') }; }
      await sleep(250);
    }
  }
  // Images named by path become attachments as a pasted image does; the main process reads only images.
  const attach = async files => { const images = []; for (const file of files || []) images.push(await api.attachments.fromFile(file)); return images; };
  async function send(chat, message, wait, images = []) {
    const text = String(message || '').trim();
    if (!text) throw fail('usage', 'The message is empty.');
    if (chat.interruption) throw fail('busy', 'This chat has an interrupted turn a person must review first.');
    if (busy(chat)) throw fail('busy', `"${chat.title}" is still answering. Wait for it (barkdown chat wait) or stop it (barkdown chat stop). An assistant cannot message its own chat while it is answering.`);
    const accepted = await ctx.send(chat, text, images);
    if (accepted === false) { const reply = lastReply(chat); throw fail('failed', reply?.error || 'The message was not sent.'); }
    return wait ? waitFor(chat) : { chat: chat.id, title: chat.title, sent: true, text: 'Sent. Read the reply with: barkdown chat wait' };
  }
  async function terminalOf(chat) {
    show(chat);
    const tab = chat.tabs.find(t => t.type === 'terminal') || ctx.openTarget({ kind: 'terminal' }, chat, true);
    if (chat.active !== tab.id) ctx.focusTab(chat, tab.id);
    for (let i = 0; i < 100; i++) { const controller = controllers.get(tab.id); if (controller?.session?.()) return controller; await sleep(200); }
    throw fail('failed', 'The terminal did not start a shell within 20 s. Give the chat a working folder, or look at the tab.');
  }
  const tail = (text, lines) => lines ? text.split('\n').slice(-lines).join('\n') : text;
  // A dotted key and a value become the patch Settings would save. Only what Settings itself can change.
  const SETTABLE = { theme: v => ['system', 'light', 'dark'].includes(v), chatWidth: v => Number.isFinite(v) && v >= 30 && v <= 70, sidebarWidth: v => Number.isFinite(v), provider: v => ['claude', 'codex', 'api'].includes(v), model: v => typeof v === 'string', claudeModel: v => typeof v === 'string', codexModel: v => typeof v === 'string', 'providerBinary.codex': v => typeof v === 'string',
    'browser.mode': v => typeof v === 'string', 'browser.loggedOut': v => typeof v === 'boolean', 'browser.blocking.enabled': v => typeof v === 'boolean', 'browser.blocking.allow': Array.isArray, 'browser.sites.mode': v => ['all', 'list'].includes(v), 'browser.sites.list': Array.isArray,
    'barkpark.enabled': v => typeof v === 'boolean', 'barkpark.writes': v => typeof v === 'boolean', 'barkpark.dataset': v => typeof v === 'string', 'barkpark.server': v => typeof v === 'string', 'barkpark.local.enabled': v => typeof v === 'boolean' };

  // The read behind the revision a note command printed: `note edit --rev` is made on that text. When two reads at one
  // revision showed different texts, nobody can tell which of them an edit means, so it asks for a new read.
  const reads = new Map(), readKey = note => JSON.stringify([note.paperOwner || null, note.id]);
  const keepRead = (note, paper) => {
    const key = readKey(note), last = reads.get(key);
    if (!paper?.binding || !Number.isSafeInteger(paper.rev)) reads.delete(key);
    else reads.set(key, { rev: paper.rev, binding: paper.binding, paper, unclear: last?.rev === paper.rev && (last.unclear || !sameWords(last.paper, paper)) });
  };
  // An edit and Undo answer with a read that holds that change and nothing else (`read`), or null. The next `--rev` can
  // go on from it when the text before it was read (`known`).
  const keepEdit = (note, done, known) => { reads.delete(readKey(note)); if (known) keepRead(note, done?.read); };
  const panesOf = note => [...controllers.values()].filter(c => c.type === 'doc' && c.tab?.source === 'barkpark' && c.tab.path.at(-1) === note.id);
  const openNote = (note, context) => { const chat = (context?.chatId && state.chats[context.chatId]) || ctx.currentChat(); if (chat && chat.id !== DIRECT && state.mode === 'chat') ctx.openTarget({ kind: 'doc', id: note.id, source: 'barkpark', paperOwner: note.paperOwner }, chat, !context?.chatId, { focus: true }); else if (!context?.chatId) ctx.openDirect(note.id, 'barkpark', note.paperOwner); };
  // Goals belong to a chat in a profile; the main process checks this owner on every call.
  const goalOwner = chat => { if (!state.profileId) throw fail('failed', 'Goals need an owned profile.'); return { profileId: state.profileId, generation: state.generation, chatId: chat.id }; };
  const goalRow = goal => ({ id: goal.id, objective: goal.objective, status: goal.status, deadline: goal.deadline ? new Date(goal.deadline).toISOString() : null, tasks: (goal.tasks || []).map(task => ({ id: task.id, title: task.title || task.chatTitle || task.id, status: task.status, chat: task.chatId || null })) });
  async function goalCommand(ref, chatRef, context, action) {
    const chat = chatOf(chatRef, context), owner = goalOwner(chat);
    const goal = pick(await api.goals.list(owner), ref, g => g.objective, 'goal');
    const after = await api.goals.command(owner, goal.id, action);
    await ctx.refreshManagedChats().catch(() => {});
    return { ...goalRow(after || goal), text: `${{ start: 'Started', pause: 'Paused', cancel: 'Cancelled' }[action]} "${goal.objective}".` };
  }
  // The library switch as the Settings buttons run it: prepare the profile, act under the hold, reload.
  async function switchLibrary(action) {
    if (Object.values(state.chats).some(busy)) throw fail('busy', 'A chat is still answering. Stop it or wait first.');
    const before = await api.migration.status();
    if (!before) throw fail('failed', 'The Paper switch needs an owned profile and its local runtime.');
    await ctx.prepareProfile();
    const value = action === 'switch' ? await api.migration.switch() : await api.migration.rollback();
    setTimeout(() => window.location.reload(), 300); // after this answer has left
    return { status: value?.selection?.status || null, text: (action === 'switch' ? 'Notes now live on Paper.' : 'Back on legacy notes.') + ' The window is reloading; editing resumes after a person restarts Barkdown.' };
  }

  const commands = {
    'window.summary': () => { const chat = ctx.currentChat(); return { mode: state.mode, chat: chat && chat.id !== DIRECT ? { id: chat.id, title: chat.title, running: busy(chat), tabs: chat.tabs.length } : null, chats: chats().length, notes: state.barkparkDocs.length }; },

    'chat.list': () => chats().map(chatRow),
    'chat.read': ({ chat: ref, last }, context) => { const chat = chatOf(ref, context); const messages = chat.messages.filter(m => m.text || m.error); const shown = last ? messages.slice(-last) : messages; return { chat: chat.id, title: chat.title, messages: messages.length, text: shown.map(m => `${m.role === 'user' ? 'You' : 'Assistant'}: ${m.text || ''}${m.error ? ` [failed: ${m.error}]` : ''}`).join('\n\n') || '(no messages yet)' }; },
    'chat.new': async ({ title, folder, provider, model, effort, message, image, wait }, context) => {
      if (provider && !['claude', 'codex', 'api'].includes(provider)) throw fail('usage', 'provider is one of: claude, codex, api');
      if (image && !message) throw fail('usage', 'An image goes with a first message: add --message.');
      const images = await attach(image);
      if (folder && !(await api.files.exists(folder, '.').catch(() => false))) throw fail('usage', `The folder ${folder} does not exist. Give an absolute path to a folder that does.`);
      // A person's new chat comes to the front. An assistant's helper does not take the view from the person.
      const before = context?.chatId ? { current: state.current, mode: state.mode } : null;
      const chat = ctx.createChat({ folder: folder || null, title: title || 'New chat' });
      if (before && state.chats[before.current]) { state.current = before.current; state.mode = before.mode; }
      if (provider) chat.provider = provider; if (model) chat.model = model; if (effort) chat.effort = effort;
      ctx.render(); await settled();
      if (!message) return { chat: chat.id, title: chat.title, folder: chat.folder, text: `Started "${chat.title}" (${chat.id}).` };
      return { created: chat.id, ...await send(chat, message, wait, images) };
    },
    'chat.open': ({ chat: ref }) => { const chat = chatOf(ref); show(chat); return { chat: chat.id, title: chat.title }; },
    'chat.rename': ({ chat: ref, title }) => { const chat = chatOf(ref); chat.title = String(title).trim().slice(0, 120); chat.named = true; ctx.render(); ctx.save(); return { chat: chat.id, title: chat.title }; },
    'chat.set': async ({ chat: ref, folder, provider, model, effort }, context) => {
      const chat = chatOf(ref, context);
      if (busy(chat)) throw fail('busy', 'Wait for the run to finish before changing the chat.');
      if (provider !== undefined) { if (!['claude', 'codex', 'api'].includes(provider)) throw fail('usage', 'provider is one of: claude, codex, api'); if (provider !== ctx.providerFor(chat)) { chat.provider = provider; chat.sessions = {}; chat.model = null; } }
      if (model !== undefined) chat.model = same(model, 'default') ? null : model;
      if (effort !== undefined) chat.effort = same(effort, 'default') ? null : effort;
      if (folder !== undefined) { const next = same(folder, 'none') ? null : folder; if (next && !(await api.files.exists(next, '.').catch(() => false))) throw fail('usage', `The folder ${next} does not exist.`); chat.folder = next; chat.sessions = {}; for (const c of controllers.values()) if (chat.tabs.some(t => t.id === c.tab.id)) c.navigate?.(); }
      ctx.render(); ctx.save(); return chatRow(chat);
    },
    'chat.send': async ({ message, chat: ref, image, wait }, context) => { if (!ref && context?.chatId) throw fail('usage', 'Name the chat to message with --chat: an assistant does not message its own chat.'); const chat = chatOf(ref, context); return send(chat, message, wait, await attach(image)); },
    'chat.wait': ({ chat: ref }, context) => { const chat = chatOf(ref, context); if (context?.chatId === chat.id) throw fail('usage', 'An assistant cannot wait for its own chat. Name another with the chat argument.'); return waitFor(chat); },
    'chat.stop': async ({ chat: ref }, context) => { const chat = chatOf(ref, context); if (!chat.runId) return { chat: chat.id, text: 'Nothing is running in this chat.' }; await ctx.cancelRun(chat); return { chat: chat.id, text: 'Stop requested.' }; },
    'chat.approve': async ({ chat: ref, decline }, context) => { const chat = chatOf(ref, context); const approval = pendingApproval(chat); if (!approval) throw fail('not_found', 'No approval is waiting in this chat.'); await ctx.respondApproval(chat, approval.approvalId, !decline); ctx.render(); return { chat: chat.id, text: decline ? 'Declined.' : 'Allowed.' }; },
    'chat.side': ({ title }, context) => { const parent = chatOf(null, context); const side = ctx.openSide(parent, title || 'Side chat'); return { chat: side.id, title: side.title, parent: parent.id }; },
    'chat.delete': async ({ chat: ref }, context) => { const chat = chatOf(ref); if (context?.chatId === chat.id) throw fail('forbidden', 'An assistant does not delete the chat it is answering in.'); if (busy(chat)) throw fail('busy', 'Stop the run before deleting the chat.'); const outcome = await ctx.deleteChat(chat.id); if (outcome === 'unknown') throw fail('failed', 'Could not confirm whether the chat was deleted: the workspace did not answer. Check the chat list before trying again.'); if (outcome === 'stale') throw fail('profile_changed', 'The profile changed while the chat was being deleted.'); if (state.chats[chat.id]) throw fail('failed', 'The chat was not deleted: one of its tabs has unsaved work, or the workspace refused.'); return { deleted: chat.id, title: chat.title }; },

    'note.list': async () => {
      const catalog = await ctx.refreshLibrary();
      if (!catalog?.isCurrent?.() || catalog.status === 'superseded') throw fail('catalog_changed', 'The library changed while listing notes. Try again.');
      if (catalog.status !== 'ready') throw fail('catalog_unavailable', catalog.error || 'The library could not be refreshed. Try again.');
      return catalog.documents.map(note => ({ id: note.id, title: note.title, updated: note.updatedAt || note.updated || null }));
    },
    'note.search': async ({ query }) => (await api.barkpark.search(query)).map(hit => ({ id: hit.id || hit.slug, title: hit.title, snippet: hit.snippet || hit.excerpt || '' })),
    'note.read': async ({ note: ref }) => { const note = await noteOf(ref); const open = [...controllers.values()].find(c => c.type === 'doc' && c.tab.source === 'barkpark' && c.tab.path.at(-1) === note.id && c.markdown); const paper = await api.barkpark.get(note.id, undefined, note.paperOwner), typing = Boolean(open?.isDirty?.()); keepRead(note, paper); return { id: note.id, title: paper?.title || note.title, rev: paper?.rev ?? null, ...(typing ? { unsaved: true } : {}), text: typing ? open.markdown() : paper.readingMarkdown ?? blocksToMarkdown(paper.blocks || []) }; },
    // The Outline panel's numbers: the first heading is the note's title, not a section, and not counted.
    'note.outline': async ({ note: ref }) => {
      const note = await noteOf(ref); const open = [...controllers.values()].find(c => c.type === 'doc' && c.tab.source === 'barkpark' && c.tab.path.at(-1) === note.id && c.markdown); const paper = await api.barkpark.get(note.id, undefined, note.paperOwner), typing = Boolean(open?.isDirty?.());
      const blocks = (typing ? markdownToBlocks(open.markdown()) : paper?.blocks) || [], body = blocks[0]?.type === 'heading' ? blocks.slice(1) : blocks;
      const rows = outlineRows(body.filter(block => block?.type === 'heading').map(block => ({ level: block.level, text: blocksToText([block]) })));
      const words = countWords(blocksToText(body));
      return { id: note.id, title: paper?.title || note.title, words, minutes: readingMinutes(words), ...(typing ? { unsaved: true } : {}), text: [...rows.map(row => '  '.repeat(row.depth) + row.text), outlineSummary(words, 0).text].join('\n') };
    },
    'note.new': async ({ markdown, title }, context) => {
      if (!state.profileId || !state.settings?.barkpark?.local?.enabled) throw fail('failed', 'Notes need this profile\'s local library, which is off. See: barkdown library status');
      let body = String(markdown || ''), name = String(title || '').trim();
      const heading = /^\s*#\s+(.+?)\s*(?:\n|$)/.exec(body);
      if (!name && heading) { name = heading[1]; body = body.slice(heading[0].length); }
      const note = await api.barkpark.createNoteWith({ requestId: crypto.randomUUID(), title: name, markdown: body });
      await ctx.refreshLibrary();
      if (!state.barkparkDocs.some(d => d.id === note.id && d.paperOwner === note.paperOwner)) state.barkparkDocs.push(note);
      ctx.addPage(ctx.pageKey(note.id, 'barkpark', note.paperOwner));
      const chat = (context?.chatId && state.chats[context.chatId]) || ctx.currentChat();
      if (chat && chat.id !== DIRECT && state.mode === 'chat') ctx.openTarget({ kind: 'doc', id: note.id, source: 'barkpark', paperOwner: note.paperOwner, title: note.title || name }, chat, !context?.chatId, { focus: true }); else ctx.openDirect(note.id, 'barkpark', note.paperOwner);
      ctx.render(); await settled();
      return { id: note.id, title: note.title || name || 'Untitled', text: `Created the note "${note.title || name || 'Untitled'}" (${note.id}).` };
    },
    'note.open': async ({ note: ref }, context) => { const note = await noteOf(ref); const chat = (context?.chatId && state.chats[context.chatId]) || ctx.currentChat(); if (chat && chat.id !== DIRECT) ctx.openTarget({ kind: 'doc', id: note.id, source: 'barkpark', paperOwner: note.paperOwner }, chat, !context?.chatId, { focus: true }); else ctx.openDirect(note.id, 'barkpark', note.paperOwner); return { id: note.id, title: note.title }; },
    'note.page': async ({ note: ref }) => { const note = await noteOf(ref); ctx.addPage(ctx.pageKey(note.id, 'barkpark', note.paperOwner)); ctx.render(); ctx.save(); return { id: note.id, title: note.title, text: `"${note.title}" is in Pages.` }; },

    'note.edit': async ({ note: ref, markdown, mode = 'append', rev, summary }) => {
      if (!['append', 'replace'].includes(mode)) throw fail('usage', 'mode is append or replace');
      if (mode === 'replace' && rev === undefined) throw fail('usage', 'replace rewrites the whole note: give --rev with the revision note read printed, so a note changed since is not overwritten.');
      const note = await noteOf(ref), open = panesOf(note);
      if (open.some(c => c.isDirty?.())) throw fail('busy', `"${note.title}" has unsaved typing in a tab. Let it save first.`);
      const read = rev === undefined ? await api.barkpark.get(note.id, undefined, note.paperOwner) : reads.get(readKey(note));
      if (rev !== undefined && read?.unclear) { reads.delete(readKey(note)); throw fail('failed', `"${note.title}" has changed since revision ${rev} was first read. Read the note again: barkdown note read "${note.title}"`); }
      if (rev !== undefined && read?.rev !== rev) throw fail('failed', `Revision ${rev} is not the one read last. Read the note again: barkdown note read "${note.title}"`);
      const edit = await api.docs.applyEdit({ id: 'bp:' + note.id, mode, markdown: String(markdown), summary: summary || (mode === 'replace' ? 'Replaced the text from the command line' : 'Added text from the command line'), baseRev: read.rev, binding: read.binding });
      keepEdit(note, edit, rev !== undefined);
      await Promise.all(open.map(c => c.refresh?.())); await ctx.refreshLibrary();
      return { id: note.id, title: note.title, rev: edit.afterRev, edit: edit.id, text: `Saved to "${note.title}" at revision ${edit.afterRev}. Undo: barkdown note undo "${note.title}"` };
    },
    'note.undo': async ({ note: ref }) => {
      const note = await noteOf(ref), open = panesOf(note);
      if (open.some(c => c.isDirty?.())) throw fail('busy', `"${note.title}" has unsaved typing in a tab. Let it save first.`);
      const paper = await api.barkpark.get(note.id, undefined, note.paperOwner), edit = await api.docs.agentEdit('bp:' + note.id, paper.binding);
      if (!edit || edit.undone || edit.undoUnavailable) throw fail('not_found', `"${note.title}" has no edit to undo.`);
      const known = reads.get(readKey(note)), result = await api.docs.undoAgentEdit('bp:' + note.id, edit.id, paper.binding);
      keepEdit(note, result, known?.rev === edit.afterRev && !known.unclear);
      await Promise.all(open.map(c => c.refresh?.())); await ctx.refreshLibrary();
      return { id: note.id, title: note.title, rev: result?.rev ?? null, text: `Undid "${edit.summary}" in "${note.title}".` };
    },
    'note.deleted': async () => (await api.barkpark.deletedNotes()).records.map(r => ({ key: r.key, title: r.title, status: r.status, at: r.at, recovered: r.copyId || null })),
    'note.recover': async ({ note: ref }, context) => {
      const { records, binding } = await api.barkpark.deletedNotes();
      const record = pick(records.map(r => ({ ...r, id: r.key })), ref, r => r.title, 'deleted note');
      const paper = await api.barkpark.recoverNote(record.key, binding);
      await ctx.refreshLibrary();
      openNote({ id: paper.id, paperOwner: paper.paperOwner }, context);
      return { id: paper.id, title: paper.title, text: record.copyId ? `Opened the copy recovered earlier (${paper.id}).` : `Recovered a copy of "${record.title}" (${paper.id}).` };
    },
    'note.delete': async ({ note: ref }) => {
      const note = await noteOf(ref), paper = await api.barkpark.get(note.id, undefined, note.paperOwner);
      if (paper.paperOrigin?.kind !== 'local' || !note.id.startsWith('drafts.')) throw fail('failed', 'Only notes in this profile\'s local library can be deleted.');
      const result = await ctx.deletePaper({ ...paper, id: note.id, paperOwner: note.paperOwner });
      return { deleted: note.id, title: note.title, status: result.status, text: result.status === 'deleted' ? `Deleted "${note.title}". Its snapshot is kept: barkdown note recover "${note.title}"` : 'The deletion is unconfirmed. See: barkdown note deleted' };
    },

    'goal.list': async ({ chat: ref }, context) => (await api.goals.list(goalOwner(chatOf(ref, context)))).map(goalRow),
    'goal.new': async ({ objective, minutes, chat: ref, start = true }, context) => {
      const chat = chatOf(ref, context);
      if (context?.chatId === chat.id) throw fail('forbidden', 'An assistant does not give its own chat a goal: a goal starts more workers. Start a helper chat (barkdown agent add) and give it the goal.');
      if (chat.goalId) throw fail('usage', 'A goal\'s worker chat cannot have a goal of its own.');
      if (!(minutes >= 1 && minutes <= 10080)) throw fail('usage', 'minutes is 1 to 10080');
      await api.state.save(ctx.serialise());
      const owner = goalOwner(chat); let goal = await api.goals.create(owner, { objective: String(objective).trim(), durationMinutes: minutes, mode: 'coordinated' });
      if (start) goal = await api.goals.command(owner, goal.id, 'start');
      await ctx.refreshManagedChats().catch(() => {});
      return { ...goalRow(goal), text: `${start ? 'Started' : 'Created'} the goal "${goal.objective}" (${goal.id}) in "${chat.title}".` };
    },
    'goal.start': ({ goal, chat }, context) => goalCommand(goal, chat, context, 'start'),
    'goal.pause': ({ goal, chat }, context) => goalCommand(goal, chat, context, 'pause'),
    'goal.cancel': ({ goal, chat }, context) => goalCommand(goal, chat, context, 'cancel'),
    'goal.open': async ({ chat: ref }, context) => { const chat = chatOf(ref, context); if (chat.goalId) throw fail('usage', 'This is a goal\'s worker chat. Open its coordinator chat\'s goals.'); await ctx.openGoals(chat); return { chat: chat.id, text: `The goals of "${chat.title}" are open in the window.` }; },

    'tab.list': ({ chat: ref }, context) => { const chat = chatOf(ref, context); return chat.tabs.map((tab, index) => tabRow(chat, tab, index)); },
    'tab.open': async ({ kind, target }, context) => {
      const chat = chatOf(null, context), manual = !context?.chatId, options = { focus: true };
      let tab;
      if (kind === 'web') { if (!target) throw fail('usage', 'Give the address: barkdown tab open web https://example.com'); const url = /^https?:\/\//i.test(target) ? target : 'https://' + target; tab = ctx.openTarget({ kind: 'web', url }, chat, manual, { ...options, fresh: true }); }
      else if (kind === 'terminal' || kind === 'review') tab = ctx.openTarget({ kind }, chat, manual, options);
      else if (kind === 'project') { if (!chat.folder) throw fail('usage', 'This chat has no working folder. Set one: barkdown chat set --folder <path>'); tab = ctx.openTarget({ kind: 'project', ...(target ? { path: target } : {}) }, chat, manual, { ...options, expand: !target }); }
      else if (kind === 'note') { if (!target) throw fail('usage', 'Name the note: barkdown tab open note "Release plan"'); const note = await noteOf(target); tab = ctx.openTarget({ kind: 'doc', id: note.id, source: 'barkpark', paperOwner: note.paperOwner }, chat, manual, options); }
      else throw fail('usage', 'kind is one of: web, terminal, project, review, note');
      if (!tab) throw fail('failed', 'The tab did not open.');
      return tabRow(chat, tab, chat.tabs.indexOf(tab));
    },
    'tab.activate': ({ tab: ref }, context) => { const chat = chatOf(null, context); const tab = tabOf(chat, ref); show(chat); ctx.focusTab(chat, tab.id); return tabRow(chat, tab, chat.tabs.indexOf(tab)); },
    'tab.rename': async ({ tab: ref, title }, context) => { const chat = chatOf(null, context); const tab = tabOf(chat, ref); await ctx.renameTab(chat, tab.id, title); if (tab.title !== String(title).trim()) throw fail('failed', 'The tab was not renamed (a note must be open and saved before its title changes).'); ctx.save(); return tabRow(chat, tab, chat.tabs.indexOf(tab)); },
    'tab.close': async ({ tab: ref }, context) => { const chat = chatOf(null, context); const tab = tabOf(chat, ref); await ctx.closeTab(chat, tab.id); if (chat.tabs.includes(tab)) throw fail('failed', 'The tab stayed open: it has unsaved work or a shell that could not be verified stopped.'); return { closed: tab.id, title: tab.title }; },

    'terminal.run': async ({ command, wait, until }, context) => {
      let pattern = null;
      if (until !== undefined) {
        if (!String(until)) throw fail('usage', 'until needs a pattern, e.g. --until "passing|failing"');
        try { pattern = new RegExp(String(until)); } catch (error) { throw fail('usage', `until is not a regular expression: ${error.message}`); }
      }
      const chat = chatOf(null, context); const controller = await terminalOf(chat); const line = String(command);
      const before = controller.text();
      await api.term.write(controller.session(), line + '\r');
      if (!pattern) { await sleep(Math.min(110, Math.max(0, wait ?? 2)) * 1000); return { chat: chat.id, text: tail(controller.text(), 40) }; }
      // Only output after the typed line counts, so an earlier run's "passing" on screen does not end this one.
      // A line the terminal wrapped is not found; then the whole changed screen is searched.
      const fresh = text => { const at = text.lastIndexOf(line); return at >= 0 ? text.slice(at + line.length) : text; };
      const deadline = Date.now() + Math.min(590, Math.max(0, wait ?? 110)) * 1000;
      for (;;) {
        const text = controller.text();
        if (text !== before && pattern.test(fresh(text))) return { chat: chat.id, matched: true, text: tail(text, 40) };
        if (Date.now() >= deadline) return { chat: chat.id, matched: false, text: tail(text, 40) };
        await sleep(Math.min(200, Math.max(0, deadline - Date.now())));
      }
    },
    'terminal.read': ({ lines }, context) => { const chat = chatOf(null, context); const tab = chat.tabs.find(t => t.type === 'terminal'); const controller = tab && controllers.get(tab.id); if (!controller) throw fail('not_found', 'This chat has no terminal tab on screen. Open one: barkdown tab open terminal'); return { chat: chat.id, text: tail(controller.text(), lines) }; },

    'favorite.list': () => state.favorites.map(f => ({ id: f.id, label: f.label, kind: f.target.kind, where: f.target.url || f.target.path || f.target.id || '' })),
    'favorite.add': (_args, context) => { const chat = chatOf(null, context); const tab = chat.tabs.find(t => t.id === chat.active); if (!tab) throw fail('not_found', 'This chat has no active tab to bookmark.'); const label = ctx.favorite(chat, tab); return { label, text: `"${label}" is in Favorites.` }; },
    'ui.show': ({ what, pane }) => { if (what === 'settings') { if (pane && !['general', 'assistant', 'barkpark', 'browser', 'shortcuts', 'about'].includes(pane)) throw fail('usage', 'pane is one of: general, assistant, barkpark, browser, shortcuts, about'); ctx.openSettings(pane || 'general'); } else if (what === 'palette') ctx.openPalette(); else if (what === 'sidebar') ctx.showSidebar(); else throw fail('usage', 'what is one of: settings, palette, sidebar'); return { shown: what, ...(pane ? { pane } : {}) }; },
    'ui.notify': ({ text }) => { ctx.toast(String(text).slice(0, 300)); return { shown: true }; },

    'settings.set': async ({ key, value }) => {
      const check = SETTABLE[key];
      if (!check) throw fail('usage', `"${key}" is not a setting this command changes. It changes: ${Object.keys(SETTABLE).join(', ')}.`);
      if (!check(value)) throw fail('usage', `${JSON.stringify(value)} is not a value "${key}" takes.`);
      const patch = {}; key.split('.').reduce((at, part, index, parts) => (at[part] = index === parts.length - 1 ? value : {}), patch);
      if (patch.barkpark) patch.barkpark = { ...patch.barkpark, ...(patch.barkpark.local ? { local: { ...state.settings.barkpark.local, ...patch.barkpark.local } } : {}) };
      state.settings = await api.settings.set(patch); window.dispatchEvent(new Event('barkdown:approvals')); ctx.applySettings(patch, false);
      return { key, value, text: `${key} is now ${JSON.stringify(value)}.` };
    },
    'profile.create': async ({ name }) => { const profile = await api.profiles.create(String(name).trim()); return { id: profile.id, name: profile.name, text: `Created the profile "${profile.name}". Switch with: barkdown profile switch "${profile.name}"` }; },
    'profile.switch': async ({ profile: ref }, context) => {
      const status = await api.profiles.status(); if (!status.enabled) throw fail('failed', 'Profiles are unavailable in this launch.');
      assertOwner(context);
      const profile = pick(status.profiles, ref, p => p.name, 'profile');
      if (profile.id === status.profileId) return { id: profile.id, name: profile.name, text: 'That profile is already selected.' };
      if (Object.values(state.chats).some(busy)) throw fail('busy', 'A chat is still answering. Stop it or wait before switching profiles.');
      if (!await ctx.beforeProfileSwitch()) throw fail('failed', 'There is unsaved work. Save it before switching profiles.');
      assertOwner(context);
      // After the select main rotates the profile generation: this window's owned calls (files.write, Paper saves,
      // state:save) are refused as a stale view, and project buffers live only in memory. So nothing may turn
      // unsaved from here on: the app is inert from just before the select until the reload, including the moment
      // between this answer and the reload. A failed select gives the app back, focus where it was.
      const appRoot = ctx.root || globalThis.document?.getElementById('app');
      // No sheet says it here: the line over the window speaks from the start (switch-hold.js).
      const inert = holdInert(appRoot), banner = showSwitchHold(appRoot?.ownerDocument || globalThis.document, holdText.opening(profile.name));
      const thaw = () => { inert(); banner.end(); };
      try { await api.profiles.select(profile.id); }
      catch (error) { thaw(); throw error; }
      // A second guard, asked without a word right before the reload. Unsure counts as unsaved. Should it fire,
      // the app is given back so the text can be copied out, and it says what is true.
      const unsaved = () => { try { return Boolean(ctx.unsavedWork?.()); } catch { return true; } };
      const stay = () => { thaw(); ctx.toast?.(stranded(profile.name), 'error', 8000); };
      if (unsaved()) {
        stay();
        return { id: profile.id, name: profile.name, reloaded: false, reason: 'unsaved text from the previous profile: copy it somewhere safe, then restart Barkdown',
          text: `Switched to "${profile.name}", but the window did not reload: it still shows unsaved text from the previous profile that can no longer be saved here. Copy it somewhere safe, then restart Barkdown.` };
      }
      banner.say(holdText.reloading(profile.name));
      setTimeout(() => { if (unsaved()) stay(); else window.location.reload(); }, 200); // after this answer has left; still inert
      return { id: profile.id, name: profile.name, reloaded: true, text: `Switched to "${profile.name}". The window is reloading.` };
    },
    'profile.export': async ({ folder }) => {
      if (Object.values(state.chats).some(busy)) throw fail('busy', 'A chat is still answering. Stop it or wait before exporting.');
      await ctx.prepareProfile();
      let done; try { done = await api.portable.exportTo(folder); } finally { await ctx.preparationStatus().catch(() => {}); }
      return { ...done, text: `Exported ${done.papers} Paper${done.papers === 1 ? '' : 's'} to ${done.folder}. Editing is paused until a person restarts Barkdown.` };
    },
    'profile.import': async ({ folder }) => { const done = await api.portable.importFrom(folder); return { ...done, text: `Imported "${done.profile.name}" with ${done.papers} Paper${done.papers === 1 ? '' : 's'}. Switch to it with: barkdown profile switch "${done.profile.name}"` }; },
    'paper.switch': () => switchLibrary('switch'),
    'paper.rollback': () => switchLibrary('rollback'),
    'library.retry': async () => { const status = await api.barkpark.localRetry(); await ctx.refreshLibrary(); return { phase: status?.phase || null, error: status?.error || null }; },
    'browser.permissions': () => api.browser.permissions(),
    'browser.forget': async ({ site }) => { const forgotten = await api.browser.forgetPermission(site); if (!forgotten) throw fail('not_found', `Nothing is remembered for ${site}.`); return { forgotten: site }; },
    'updates.check': () => api.updates.check(),
  };

  return api.control.onInvoke(async ({ id, command, args, context }) => {
    let answer;
    try { assertOwner(context); const run = commands[command]; if (!run) throw fail('unknown_command', `The window has no handler for "${command}".`); answer = { id, ok: true, result: (await run(args || {}, context || {})) ?? null }; }
    catch (error) { answer = { id, ok: false, error: error.displayMessage || error.message || String(error), code: error.code && !/^\d+$/.test(String(error.code)) ? error.code : 'failed' }; }
    api.control.result(answer).catch(() => {});
  });
}
