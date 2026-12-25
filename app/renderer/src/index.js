import '@xterm/xterm/css/xterm.css'; // the terminal's stylesheet rides in dist/app.css (C090)
import { mountComposer } from './composer.js';
import { installQuitSettlement } from './quit-settlement.js';
import { installProfilePreparation } from './profile-preparation.js';
import { installSwitchNotice } from './switch-notice.js';
import { installUpdateNotice } from './update-notice.js';
import { createLibraryRefresh, libraryScope } from './library-refresh.js';
import { createConnectionBadge } from './connection-badge.js';
import { createNoteAction } from './note-creation.js';
import { createMarkdownImport } from './markdown-import.js';
import { createClipAction } from './clip-note.js';
import { createDailyNotes, dayNav, dayKey, shiftDay, dailyUnavailable } from './daily-note.js';
import { createChatMenu } from './chat-menu.js';
import { createChatDeletion } from './chat-delete.js';
import { openProviderLogin } from './provider-login.js';
import { restoreFailedMessage } from './submission-state.js';
import { openGoalView } from './goals.js';
import { captureManagedView, mergeManagedView } from './managed-workspace.js';
// Barkdown desktop renderer: app-wide navigation, per-chat workspaces, agent runs, pins, quick open.
import { el, esc, iconHtml, renderIcons, toast, basename, errorMessage } from './ui.js';
import { state, load, save, pauseWorkspaceSaves, serialise, newChat, newTab, currentChat, activeTab, touch, chatTitleFrom } from './state.js';
import { transcriptHtml, handleAgentEvent, respondApproval, providerFor, formatDuration, sendMessage, cancelRun } from './conversation.js';
import { createTranscriptVoice, replaceKeepingFocus } from './transcript-voice.js';
import { provideOpenPanes, mentionLibraryLanded } from './note-mention.js';
import { mountDocument } from './tabs/document.js';
import { mountPaper } from './tabs/paper.js';
import { openDeletedNotes } from './paper-recovery.js';
import { openRetainedDrafts } from './retained-drafts.js';
import { mountWebsite } from './tabs/website.js';
import { mountReview } from './tabs/review.js';
import { mountProject, buffers, dirtyCount } from './tabs/project.js';
import { createUnsavedFiles } from './unsaved-files.js';
import { mountSideChat } from './tabs/sidechat.js';
import { mountTerminal } from './tabs/terminal.js';
import { tabStop, stopIndex, paintTabStrip, installTabStripKeys, newWorkButton } from './tab-strip.js';
import { openSettings as openSettingsSheet } from './settings.js';
import { ensureCanvasBundle } from './canvas-bundle.js';
import { toggleMenu, hideMenus as closeMenus, installMenuDismissal } from './menus.js';
import { askText, askConfirm } from './dialogs.js';
import { renderPages, seedTree, addPage, pagePath, pageKey, ensurePages, inTree } from './pages.js';
import { tabToTarget, favoriteKey } from './state.js';
import { mountControl } from './control.js';
import { chatHitItems, revealMessage } from './chat-search.js';
import { createSyncFollower } from './sync-follow.js';
import { createQuickOpenAccess, quickOpenListHtml } from './quick-open.js';
import { textSearchRows, TEXT_SEARCH_MIN } from './text-search.js';

const api = window.barkdown;
const root = document.getElementById('app');
const q = s => root.querySelector(s);
const TYPE_ICON = { doc: 'file-text', web: 'globe', review: 'git-pull-request', project: 'folder-code', chat: 'message-circle', terminal: 'terminal' };

let mainComposer;
const controllers = new Map(); // tab.id -> mounted controller
// A send waits for an open mentioned note to finish saving; the @ picker's Try again lists the library again.
provideOpenPanes(() => controllers.values(), { refresh: options => refreshLibrary(options) });
const profilePreparation = installProfilePreparation({ api, root, state, controllers, serialise, savePositions, dirtyCount, pauseSaves: pauseWorkspaceSaves,
  beforeSwitch: paused => readyToSwitch({ paused }), unsaved: paused => paused ? dirtyCount() > 0 : unsavedWork() });
const DIRECT = 'direct';
let managedRefreshRequest = 0;
async function refreshManagedChats() {
  if (!state.profileId) return;
  const request = ++managedRefreshRequest, profileId = state.profileId;
  const before = captureManagedView(state);
  const data = await api.state.load();
  if (request !== managedRefreshRequest || data.profileId !== profileId || state.profileId !== profileId) return;
  mergeManagedView(state, data, before);
  render();
  for (const controller of controllers.values()) if (controller.type === 'chat') controller.render?.();
}
async function openConversationGoals() {
  const chat = currentChat();
  if (!state.profileId || !chat || chat.goalId) return;
  try {
    await api.state.save(serialise());
    openGoalView({ owner: { profileId: state.profileId, generation: state.generation, chatId: chat.id }, service: api.goals,
      openAuthentication: (owner, provider) => {
        if (owner.profileId !== state.profileId || owner.generation !== state.generation) return toast('Return to the goal’s profile to update authentication.', 'error');
        if (provider === 'api') openSettings(() => render(), {pane:'assistant'});
        else openProviderLogin(provider);
      },
      onSaved: () => refreshManagedChats().catch(error => toast(error.message, 'error')),
      openChat: async (owner, id) => { if (owner.profileId !== state.profileId) return; await refreshManagedChats(); switchChat(id); } });
  } catch (error) { toast(error.message, 'error'); }
}
function openSettings(onChange, options = {}) {
  return openSettingsSheet(onChange, { ...options, beforeProfileSwitch: () => readyToSwitch(),
  // Asked again right before the reload into the other profile, without a word: a second guard behind the inert
  // workspace (profile-switch.js). Unsaved work then can no longer be saved, and a reload would drop it.
  unsavedWork: () => unsavedWork() });
}
// Asked before every switch to another profile, from Settings, the assistant and the preparation notice: the window is
// loaded anew after it. True, or false when a tab that cannot close has said why itself, or a reason to say once.
// paused: a preparation holds the profile. Its drafts are kept already, and main refuses to save the view.
async function readyToSwitch({ paused = false } = {}) {
  if (!paused && [...controllers.values()].some(controller => controller.canClose?.() === false)) return false;
  if (dirtyCount()) return 'Save your project files before switching profiles.';
  if (!paused) await api.state.save(serialise());
  return true;
}

// ---------- helpers ----------
function directChat() {
  if (!state.chats[DIRECT]) {
    const temp = newChat({ title: 'Documents', side: true });
    delete state.chats[temp.id];
    state.chats[DIRECT] = { ...temp, id: DIRECT };
  }
  return state.chats[DIRECT];
}
function workspaceChat() { return state.mode === 'document' ? directChat() : currentChat(); }
function documentSummary(id, source, paperOwner) {
  const documents = source === 'barkpark' ? state.barkparkDocs : state.documents;
  return documents.find(d => d.id === id && (source !== 'barkpark' || paperOwner === undefined || (d.paperOwner || null) === paperOwner)) || null;
}
function pauseFollow(chat = currentChat()) { if (chat) chat.following = false; }

// ---------- tab context passed to tab controllers ----------
function tabContext(chat) {
  return {
    chatId: chat.id,
    folder: () => chat.folder || null,
    bindTranscript,
    switchChat,
    chatChanged: changed => { if (state.current === changed.id) renderChat(); renderSidebar(); renderTabs(); save(); },
    openChatTarget: (owner, target) => openConversationTarget(target, owner),
    folderChanged: owner => { for (const c of controllers.values()) if (owner.tabs.some(t => t.id === c.tab.id)) c.navigate?.(); },
    tabChanged: tab => { renderTabs(); save(); },
    // A link from a page's context menu opens a tab right after the one that asked.
    openBeside: (url, from) => { const owner = Object.values(state.chats).find(ch => ch.tabs.some(t => t.id === from.id)); if (owner && /^https?:/.test(url)) openTarget({ kind: 'web', url, title: hostname(url) }, owner, true, { beside: from.id }); },
    documentSummary,
    pagePath: (id, source, paperOwner) => pagePath(pageKey(id, source, paperOwner)),
    // A daily note's path bar steps to other days (daily-note.js); go(id) opens one in this tab.
    dailyNav: (tab, go) => { const day = tab.source === 'barkpark' && dailyNotes.dayOf(pageKey(tab.path.at(-1), 'barkpark', tab.paperOwner || null)); return day ? dayNav(dailyNotes, day, note => go(note.id)) : null; },
    openLinked: (fromTab, id, source = 'local', replace = false) => {
      pauseFollow(chat);
      // A copy in another engine gets its own controller; keep the original
      // Paper and any pending human edit mounted under its original owner.
      if (source !== (fromTab.source || 'local')) { openDocTab(chat, id, source); return; }
      if (replace) { fromTab.path = [id]; fromTab.source = source; if (source !== 'barkpark') delete fromTab.paperOwner; }
      else if (fromTab.type === 'doc' && fromTab.source === (source || 'local') && !fromTab.path.includes(id)) fromTab.path = [...fromTab.path, id];
      else if (fromTab.type === 'doc' && fromTab.source !== source) { openDocTab(chat, id, source); return; }
      else if (fromTab.path.includes(id)) fromTab.path = fromTab.path.slice(0, fromTab.path.indexOf(id) + 1);
      controllers.get(fromTab.id)?.navigate();
      renderTabs(); save();
    },
    openWebsite: url => openTarget({ kind: 'web', url, title: hostname(url) }, chat, true),
    askAbout: text => { q('#bw-prompt').value = text; q('#bw-prompt').focus(); if (state.mode !== 'chat') { state.mode = 'chat'; render(); } },
    libraryChanged: () => refreshLibrary(),
    openDeletedNotes: showDeletedNotes,
    openRetainedDrafts: () => openRetainedDrafts({ api, owner: { profileId: state.profileId, generation: state.generation }, isCurrent: owner => owner.profileId === state.profileId && owner.generation === state.generation }),
    deletePaper,
    importPaper,
    closeTab: tab => closeTab(chat, tab.id),
    documentChanged: doc => { refreshLibrary(); for (const c of controllers.values()) if (c.type === 'doc' && c.tab.path.at(-1) === String(doc.id).replace(/^bp:/, '')) c.refresh?.(doc.id); },
    userIsEditing: () => pauseFollow(chat),
    isExpanded: () => Boolean(chat.editorExpanded),
    toggleExpanded: () => { chat.editorExpanded = !chat.editorExpanded; render(); },
    startFolderChat: folder => startFolderChat(folder),
    dirtyChanged: () => renderTabs(),
    fileSaved: file => { for (const c of controllers.values()) if (c.type === 'review') c.refresh(); },
    openProjectFile: file => openTarget({ kind: 'project', path: file, title: basename(file) }, chat, true),
    openTarget: target => openTarget(target, chat, true),
    saveClip,
  };
}

function hostname(url) { try { return new URL(url).hostname; } catch { return url; } }

// ---------- mounting ----------
function mountTab(chat, tab) {
  if (controllers.has(tab.id)) return controllers.get(tab.id);
  const host = q('#bw-workspace');
  const ctx = tabContext(chat);
  const controller = tab.type === 'doc' ? (tab.source === 'barkpark' ? mountPaper(tab, host, ctx) : mountDocument(tab, host, ctx)) : tab.type === 'web' ? mountWebsite(tab, host, ctx) : tab.type === 'review' ? mountReview(tab, host, ctx) : tab.type === 'project' ? mountProject(tab, host, ctx) : tab.type === 'terminal' ? mountTerminal(tab, host, ctx) : mountSideChat(tab, host, ctx);
  controller.chatId = chat.id;
  controllers.set(tab.id, controller);
  return controller;
}

function unmountTab(tabId) { const c = controllers.get(tabId); if (c) { c.destroy(); controllers.delete(tabId); } }

function renderWorkspace() {
  const chat = workspaceChat();
  const host = q('#bw-workspace');
  const active = activeTab(chat);
  for (const c of controllers.values()) c.el.hidden = true;
  host.querySelector('.bw-empty')?.remove();
  if (!active) {
    const empty = el(`<div class="bw-pane bw-empty"><span>${chat?.tabs.length ? 'Choose a tab.' : 'Open something beside the conversation.'}</span><button data-show-new>New work tab +</button></div>`);
    empty.querySelector('[data-show-new]').onclick = () => toggleMenu('#bw-new-menu', '#bw-plus');
    host.appendChild(empty);
    return;
  }
  const controller = mountTab(chat, active);
  controller.el.hidden = false;
  if (controller.type === 'chat') controller.render?.();
  q('#bw-splitter').hidden = state.mode !== 'chat' || Boolean(chat.editorExpanded);
}

// ---------- tabs ----------
function renderTabs() {
  const chat = workspaceChat();
  const nav = q('#bw-tabs');
  // The work panel is something you open: with no tabs in a chat it stays collapsed and the chat takes the width.
  root.classList.toggle('bw-nowork', state.mode !== 'document' && !chat?.editorExpanded && !(chat?.tabs?.length));
  // One Tab stop for the strip (tab-strip.js): the focused tab while focus is in the strip, else the open one.
  const stop = tabStop(nav, chat?.tabs || [], chat?.active);
  const html = (chat?.tabs || []).map(t => {
    const dirty = t.type === 'project' && chat.folder && dirtyCount(chat.folder) > 0;
    if (t.type === 'chat' && state.chats[t.sideChatId]?.title) t.title = state.chats[t.sideChatId].title;
    const title = t.type === 'doc' ? t.path.map((id, i) => documentSummary(id, t.source, t.paperOwner || null)?.title || (i === t.path.length - 1 && t.title) || id).join(' → ') : t.type === 'web' ? t.url || t.title : t.title;
    return `<div class="bw-tab ${t.id === chat.active ? 'active' : ''} ${t.agent ? 'bw-tab-agent' : ''}"><button data-tab="${t.id}" tabindex="${stopIndex(t.id, stop)}" aria-current="${t.id === chat.active ? 'page' : 'false'}" aria-keyshortcuts="F2 Delete" title="${esc(title)}${t.agent ? ' · opened by the assistant' : ''}">${iconHtml(TYPE_ICON[t.type])}<span class="bw-tab-label">${esc(t.title)}</span>${t.unread ? '<span class="bw-dot" aria-hidden="true"></span><span class="bw-tab-status">, updated by the assistant</span>' : dirty ? '<span class="bw-dot bw-dot-dirty" aria-hidden="true"></span><span class="bw-tab-status">, unsaved edits</span>' : ''}</button><div class="bw-tab-actions"><button data-fav="${t.id}" tabindex="${stopIndex(t.id, stop)}" class="${favoriteFor(t) ? 'on' : ''}" aria-label="${favoriteFor(t) ? 'Remove from favorites' : 'Add to favorites'}" title="${favoriteFor(t) ? 'Remove from favorites' : 'Add to favorites'}">${iconHtml('star', 12)}</button><button data-close="${t.id}" tabindex="${stopIndex(t.id, stop)}" aria-label="Close ${esc(t.title)}">${iconHtml('x', 12)}</button></div></div>`;
  }).join('');
  // Only touch the DOM when the strip changed: keeps double-clicks (rename) and hover states intact. Focus stays
  // on the same control, or moves to the open tab (or New work tab) when its tab closed.
  paintTabStrip(nav, html, { fallback: () => newWorkButton(root) });
  pushBrowserTabs();
  requestAnimationFrame(() => { const b = nav.querySelector(`[data-tab="${chat?.active}"]`); if (b) { const o = nav.getBoundingClientRect(), i = b.getBoundingClientRect(); if (i.right > o.right) nav.scrollLeft += i.right - o.right; else if (i.left < o.left) nav.scrollLeft -= o.left - i.left; } });
}

function focusTab(chat, id, manual = true) {
  savePositions();
  if (manual) pauseFollow(chat);
  chat.active = id;
  const tab = activeTab(chat);
  if (tab) tab.unread = false;
  hideMenus();
  renderTabs(); renderWorkspace(); save();
}

async function closeTab(chat, id) {
  savePositions();
  pauseFollow(chat);
  const index = chat.tabs.findIndex(t => t.id === id);
  if (index < 0) return;
  const controller = controllers.get(id);
  if (controller?.canClose?.() === false) return;
  if (controller?.beforeClose && !await controller.beforeClose()) return;
  // Another close may have completed while native shutdown was being verified.
  if (chat.tabs[index]?.id !== id) return;
  const [removed] = chat.tabs.splice(index, 1);
  if (controller?.isDirty?.() && removed.type === 'doc') controller.flush?.();
  if (removed.type === 'project' && chat.folder && dirtyCount(chat.folder)) toast('Unsaved file edits stay in this session. Reopen the project editor to save them.');
  unmountTab(id);
  chat.closedTargets.push(targetKey(tabTarget(removed)));
  if (chat.active === id) chat.active = chat.tabs[Math.min(index, chat.tabs.length - 1)]?.id || null;
  if (removed.type === 'project' && chat.editorExpanded) chat.editorExpanded = false;
  render();
}

function tabTarget(tab) {
  if (tab.type === 'doc') return tabToTarget(tab);
  if (tab.type === 'web') return { kind: 'web', url: tab.url };
  if (tab.type === 'project') return { kind: 'project' };
  if (tab.type === 'review') return { kind: 'review' };
  return { kind: 'chat', id: tab.sideChatId };
}
function targetKey(target) { return target.kind === 'doc' ? favoriteKey(target) : target.kind === 'web' ? 'web:' + hostname(target.url || '') : target.kind === 'chat' ? `chat:${target.id}` : target.kind; }

function findTabForTarget(chat, target) {
  if (target.kind === 'doc') return chat.tabs.find(t => t.type === 'doc' && (t.source || 'local') === (target.source || 'local') && (target.source !== 'barkpark' || (t.paperOwner || null) === (target.paperOwner || null)) && t.path.includes(target.id));
  if (target.kind === 'web') return chat.tabs.find(t => t.type === 'web' && hostname(t.url) === hostname(target.url));
  if (target.kind === 'chat') return chat.tabs.find(t => t.type === 'chat' && t.sideChatId === target.id);
  return chat.tabs.find(t => t.type === target.kind);
}

// Open (or reuse) the tab for a target. manual=true means the person asked for it; false means agent activity.
function openTarget(target, chat = currentChat(), manual = true, options = {}) {
  if (!chat) return null;
  savePositions();
  if (manual) pauseFollow(chat);
  // options.beside names a tab: a new tab is made right after it even when a tab for that host exists
  // (a link that asked for a new tab wants a second tab, not the first one navigated away).
  let tab = options.beside || options.fresh ? null : findTabForTarget(chat, target);
  if (!tab && !manual && !options.fresh && chat.closedTargets.includes(targetKey(target))) return null; // deliberately closed during this run (an explicit agent request for a fresh tab is not that)
  if (!tab) {
    if (target.kind === 'doc') tab = newTab('doc', { title: target.title || documentSummary(target.id, target.source, target.paperOwner || null)?.title || 'Document', path: [target.id], source: target.source || 'local', ...(target.source === 'barkpark' ? { paperOwner: target.paperOwner || null } : {}) });
    else if (target.kind === 'web') tab = newTab('web', { title: target.title || (target.url ? hostname(target.url) : 'Website'), url: target.url || '' });
    else if (target.kind === 'project') tab = newTab('project', { title: target.path ? basename(target.path) : 'Project', file: target.path || '', treeOpen: !target.path });
    else if (target.kind === 'review') tab = newTab('review', { title: 'Review', path: target.path || '' });
    else if (target.kind === 'chat') tab = newTab('chat', { title: target.title || 'New chat', sideChatId: target.id });
    else if (target.kind === 'terminal') tab = newTab('terminal', { title: 'Terminal' });
    if (options.agent) tab.agent = true; // before it mounts: the webview's partition depends on it
    const after = options.beside ? chat.tabs.findIndex(t => t.id === options.beside) : -1;
    chat.tabs.splice(after >= 0 ? after + 1 : chat.tabs.length, 0, tab);
  } else {
    if (target.kind === 'doc' && tab.path.at(-1) !== target.id) {
      tab.path = tab.path.slice(0, tab.path.indexOf(target.id) + 1);
      controllers.get(tab.id)?.navigate();
    }
    if (target.kind === 'web' && target.url && tab.url !== target.url) { tab.url = target.url; controllers.get(tab.id)?.navigate(target.url); }
    if (target.kind === 'project' && target.path) { tab.file = target.path; tab.title = basename(target.path); controllers.get(tab.id)?.openFile?.(target.path); }
    if (target.kind === 'review') controllers.get(tab.id)?.refresh();
  }
  const shouldFocus = manual || options.focus || (chat.following && chat.id === state.current && state.mode === 'chat' && !userIsTyping());
  if (shouldFocus) { chat.active = tab.id; tab.unread = false; }
  else tab.unread = true;
  if (manual && state.mode !== 'chat' && chat.id !== DIRECT) state.mode = 'chat';
  if (options.expand) chat.editorExpanded = true;
  render();
  if (manual && shouldFocus) controllers.get(tab.id)?.focus?.();
  return tab;
}

function attachImages(files) { return mainComposer.attachImages(files); }

function userIsTyping() { const a = document.activeElement; return Boolean(a && a.closest('#bw-workspace') && (a.matches('textarea, input, [contenteditable="true"], .cm-content') || a.closest('.ProseMirror'))); }

function openDocTab(chat, id, source = 'local', paperOwner = null) { return openTarget({ kind: 'doc', id, source, ...(source === 'barkpark' ? { paperOwner } : {}) }, chat, true); }

function openNewTab(type) {
  const chat = currentChat();
  if (state.mode === 'document') { state.mode = 'chat'; }
  if (type === 'chat') { const side = newChat({ title: 'Side chat', folder: chat.folder, side: true, parent: chat.id }); Object.assign(side, { parentTitle: chat.title, provider: providerFor(chat), model: chat.model || null, effort: chat.effort || null }); return openTarget({ kind: 'chat', id: side.id, title: 'Side chat' }, chat, true); }
  if (type === 'doc') { savePositions(); pauseFollow(chat); const tab = newTab('doc', { title: 'Choose a document', path: [], source: 'local' }); chat.tabs.push(tab); chat.active = tab.id; render(); return openPalette('documents '); }
  if (type === 'web') { savePositions(); pauseFollow(chat); const tab = newTab('web', { title: 'Website', url: '' }); chat.tabs.push(tab); chat.active = tab.id; render(); controllers.get(tab.id)?.focus(); return tab; }
  if (type === 'project') return openProject(true);
  if (type === 'review') return openTarget({ kind: 'review' }, chat, true);
  if (type === 'terminal') return openTarget({ kind: 'terminal' }, chat, true);
}

function openProject(expand = false) {
  const chat = currentChat();
  if (!chat.folder) { toast('Give this chat a working folder first.'); return chooseFolder(); }
  return openTarget({ kind: 'project' }, chat, true, { expand });
}

function savePositions() {
  const chat = workspaceChat();
  for (const c of controllers.values()) c.savePosition?.();
  if (chat && chat.id !== DIRECT) { chat.chatScroll = q('#bw-transcript').scrollTop; chat.draft = q('#bw-prompt').value; }
}

// ---------- chats ----------
function switchChat(id) {
  if (!state.chats[id]) return;
  savePositions();
  pauseFollow();
  state.current = id;
  state.mode = 'chat';
  hideMenus();
  render();
  q('#bw-transcript').scrollTop = state.chats[id].chatScroll || 0;
}

function createChat({ folder = null, title = 'New chat' } = {}) {
  savePositions();
  const chat = newChat({ title, folder });
  state.current = chat.id;
  state.mode = 'chat';
  render();
  q('#bw-prompt').focus();
  return chat;
}

function startFolderChat(folder) {
  savePositions();
  const chat = createChat({ folder, title: 'New chat' });
  api.settings.set({ recentFolder: folder }).then(s => { state.settings = s; }).catch(() => {});
  toast(`New chat working in ${basename(folder)}`);
  return chat;
}

async function chooseFolder() { return mainComposer.chooseFolder(); }

// What the main transcript says to a screen reader: each reply, step and question once (transcript-voice.js).
// Document and editor modes hide the main chat by style; it says nothing then.
const transcriptVoice = createTranscriptVoice(q('#bw-transcript-voice'), { visible: () => root.dataset.mode === 'chat' });
const closedSteps = new Set();
function openConversationTarget(target, chat, manual = true) {
  if (state.current !== chat.id) switchChat(chat.id);
  return openTarget(target, chat, manual);
}
function bindTranscript(transcript, chat) {
  transcript.querySelectorAll('[data-auth-help]').forEach(button => { button.onclick = () => {
    if (state.chats[chat.id] !== chat) return;
    const provider = chat.messages[Number(button.dataset.authHelp)]?.authProvider;
    if (provider === 'api') openSettings(() => renderChatViews(chat), {pane:'assistant'});
    else if (['claude','codex'].includes(provider)) openProviderLogin(provider, () => renderChatViews(chat));
  }; });
  transcript.querySelectorAll('[data-auth-restore]').forEach(button => { button.onclick = () => {
    if (state.chats[chat.id] !== chat) return;
    if (!restoreFailedMessage(chat, Number(button.dataset.authRestore))) return toast('Finish the current turn or save your current draft first. The original message is still above.', 'error');
    touch(chat); save(); renderChatViews(chat);
  }; });
  transcript.querySelectorAll('[data-recover]').forEach(button => button.addEventListener('click', async () => {
    const card = button.closest('[data-recovery]'); button.disabled = true;
    try {
      await api.agent.recover({ chatId: chat.id, attemptId: card.dataset.recovery, action: button.dataset.recover, note: card.querySelector('[data-recovery-note]')?.value });
      await refreshManagedChats(); renderChatViews(chat);
    } catch (error) { toast(error.message, 'error'); button.disabled = false; }
  }));
  transcript.querySelectorAll('[data-event]').forEach(b => { b.onclick = () => { const [mi, ei] = b.dataset.event.split(':').map(Number); const entry = chat.messages[mi]?.events?.[ei]; if (entry) openConversationTarget(entry.target, chat, true); }; });
  transcript.querySelectorAll('[data-approval]').forEach(node => node.querySelectorAll('[data-approve]').forEach(b => { b.onclick = async () => { await respondApproval(chat, node.dataset.approval, b.dataset.approve === '1'); renderChatViews(chat); }; }));
  const latest = transcript.querySelector('#bw-latest');
  if (latest) latest.onclick = () => { const last = chat.events.at(-1); if (last) { chat.following = true; openConversationTarget(last.target, chat, false); focusTab(chat, findTabForTarget(chat, last.target)?.id || chat.active, false); chat.following = true; renderChat(); } };
  transcript.querySelectorAll('a[href]').forEach(a => { a.onclick = e => { e.preventDefault(); openConversationTarget({ kind: 'web', url: a.href, title: hostname(a.href) }, chat, true); }; });
  transcript.querySelectorAll('[data-view-file]').forEach(b => { b.onclick = () => openConversationTarget({ kind: 'project', path: b.dataset.viewFile, title: basename(b.dataset.viewFile) }, chat, true); });
  transcript.querySelectorAll('[data-view-doc]').forEach(b => { b.onclick = () => openConversationTarget({ kind: 'doc', id: b.dataset.viewDoc, source: b.dataset.docSource || 'local', paperOwner: b.dataset.paperOwner || null }, chat, true); });
  transcript.querySelectorAll('[data-undo-file]').forEach(b => { b.onclick = async () => { const rel = b.dataset.undoFile; if (!chat.folder) { toast('No working folder on this chat.', 'error'); return; } if (!await askConfirm(`Undo the assistant's change to ${rel}? A tracked file goes back to the last commit; a new file is removed.`, { title: 'Undo this change?', confirm: 'Undo', danger: true })) return; try { const r = await api.git.revertFile(chat.folder, rel); toast(r.action === 'restored' ? `Restored ${r.path} from git` : r.action === 'removed' ? `Removed ${r.path}` : `${r.path} was already gone`); controllers.forEach(c => { if (c.type === 'project') c.refresh(rel); if (c.type === 'review') c.refresh(); }); } catch (error) { toast(errorMessage(error), 'error'); } }; });
  // Remember which steps the person opened across re-renders while a run streams.
  transcript.querySelectorAll('details.bw-step').forEach(d => {
    const key = chat.id + ':' + d.dataset.step;
    if (closedSteps.has(key)) d.open = false;
    const remember = () => { if (d.open) closedSteps.delete(key); else closedSteps.add(key); };
    // Native toggle is queued: a streaming render may replace this element
    // first. Commit the person's click/keyboard activation synchronously.
    d.querySelector('summary').addEventListener('click', event => { event.preventDefault(); d.open = !d.open; remember(); });
    d.addEventListener('toggle', () => { if (d.isConnected) remember(); });
  });
}
function renderChatViews(chat) {
  if (!chat || chat.id === state.current) renderChat();
  if (chat) for (const c of controllers.values()) if (c.type === 'chat' && c.tab.sideChatId === chat.id) c.render?.();
}
function renderChat() {
  const chat = currentChat();
  if (!chat) return;
  q('#bw-chat-title').textContent = chat.title;
  const transcript = q('#bw-transcript');
  const footer = chat.events.length && !chat.following ? `<button class="bw-follow-action" id="bw-latest">Go to latest activity →</button>` : '';
  const atBottom = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 80;
  replaceKeepingFocus(transcript, (chat.parent ? `<div class="bw-chat-parent"><button data-parent="${esc(chat.parent)}" ${state.chats[chat.parent] ? '' : 'disabled'}>From ${esc(state.chats[chat.parent]?.title || chat.parentTitle || 'deleted conversation')}</button></div>` : '') + transcriptHtml(chat, { footer }));
  transcript.querySelector('[data-parent]')?.addEventListener('click', () => switchChat(chat.parent));
  bindTranscript(transcript, chat);
  if (atBottom || chat.runId) transcript.scrollTop = transcript.scrollHeight;
  mainComposer?.render();
  q('#bw-run-state').hidden = !chat.runId;
  transcriptVoice.follow(chat);
}


// Delete a note everywhere it is open (the note's own button and the control surface's `note delete`).
async function deletePaper(paper) {
  const sameNote = c => c.tab?.source === 'barkpark' && c.tab.paperOwner === paper.paperOwner && c.tab.path.at(-1) === paper.id;
  const panes = [...controllers.values()].filter(sameNote);
  if (panes.some(c => c.isDirty?.())) throw new Error('Finish saving this note in every open tab before deleting it.');
  panes.forEach(c => c.setDeletionPending?.(true));
  try {
    const result = await api.barkpark.deleteNote(paper.id, paper.revision, paper.binding);
    for (const c of controllers.values()) if (sameNote(c)) c.showDeletion?.(result);
    await refreshLibrary();
    return result;
  } finally { panes.forEach(c => c.setDeletionPending?.(false)); }
}
function showDeletedNotes() { return openDeletedNotes({ refresh: refreshLibrary, openPaper: paper => openDirect(paper.id, 'barkpark', paper.paperOwner) }); }

// Pages wait for the first library answer: seeding from an empty library would skip the person's notes.
let libraryKnown = false;
let importStatus = null;
function renderPageTree() {
  seedTree();
  renderPages(q('#bw-documents'), {
    onRefresh: () => refreshLibrary(),
    onDeletedNotes: showDeletedNotes,
    onImportMarkdown: () => importMarkdown(), importStatus, onTodayNote: () => openDay(dayKey()),
    openKey: (id, source, paperOwner) => openDirect(id, source, paperOwner),
    openBeside: (id, source, paperOwner) => openDocTab(currentChat(), id, source, paperOwner),
    isOpen: key => { const chat = workspaceChat(); const tab = activeTab(chat); return tab?.type === 'doc' && pageKey(tab.path.at(-1), tab.source, tab.paperOwner) === key; },
    onNewPage: parent => createDocument(parent),
    kept: [clipAction, chatMenu.saveNote],
    onNewSubpage: parent => createDocument(parent),
    onImport: async (id, paperOwner) => { try { const bound = await api.barkpark.get(id, undefined, paperOwner || null); const doc = await importPaper(id, bound.binding); openDirect(doc.id); toast('Imported as ' + doc.title); } catch (error) { toast(error.message, 'error'); } },
    onDelete: async id => { const d = state.documents.find(x => x.id === id); if (!d || !await askConfirm(`Delete "${d.title}"? This cannot be undone.`, { title: 'Delete page?', confirm: 'Delete', danger: true })) return; throw new Error('Legacy notes are read-only now; retained originals stay for reading and rollback.'); for (const c of [...controllers.values()]) if (c.type === 'doc' && c.tab.path.at(-1) === id) closeTab(workspaceChat(), c.tab.id); refreshLibrary(); },
  });
}

function renderSidebar() {
  if (libraryKnown) renderPageTree();
  chatMenu.renderList(q('#bw-recent-chats'));
  connectionBadge().render();
}
// A function declaration, so renderSidebar may run before this line is reached.
function connectionBadge() { return connectionBadge.view ||= createConnectionBadge({ root: q('.bw-account'), state, refresh: () => refreshLibrary(), isShown: () => q('#bw-sidebar').getClientRects().length > 0 }); }

function isOpenDoc(id) { const chat = workspaceChat(); const tab = activeTab(chat); return tab?.type === 'doc' && tab.path.at(-1) === id; }

// Deleting a chat (chat-delete.js): one delete per chat, main first, a lost answer checked before anything is said,
// and a late answer after a profile switch dropped. removeChatHere takes a chat main has deleted out of this window.
function deleteChat(id) { return chatDeletion.deleteChat(id); }
function removeChatHere(id) {
  const chat = state.chats[id];
  if (!chat) return;
  for (const t of chat.tabs) unmountTab(t.id);
  for (const owner of Object.values(state.chats)) {
    const removed = owner.tabs.filter(t => t.type === 'chat' && t.sideChatId === id);
    for (const t of removed) unmountTab(t.id);
    owner.tabs = owner.tabs.filter(t => !removed.includes(t));
    if (removed.some(t => t.id === owner.active)) owner.active = owner.tabs.at(-1)?.id || null;
    if (owner.parent === id) owner.parentTitle = chat.title;
  }
  delete state.chats[id];
  state.order = state.order.filter(x => x !== id);
  if (state.current === id) state.current = state.order[0] || createChat().id;
  render();
}

function openDirect(id, source = 'local', paperOwner = null) {
  savePositions();
  const direct = directChat();
  direct.folder = currentChat()?.folder || null;
  const target = { kind: 'doc', id, source, ...(source === 'barkpark' ? { paperOwner } : {}) };
  let tab = findTabForTarget(direct, target);
  if (!tab) { tab = newTab('doc', { title: documentSummary(id, source, paperOwner)?.title || id, path: [id], source, ...(source === 'barkpark' ? { paperOwner } : {}) }); direct.tabs.push(tab); }
  if (tab.path.at(-1) !== id) { tab.path = tab.path.slice(0, tab.path.indexOf(id) + 1); controllers.get(tab.id)?.navigate(); }
  direct.active = tab.id;
  state.mode = 'document';
  state.directTab = tab.id;
  hideMenus();
  render();
}

// ---------- rendering ----------
function render() {
  const chat = currentChat();
  root.dataset.mode = state.mode === 'document' ? 'document' : chat?.editorExpanded ? 'editor' : 'chat';
  renderSidebar(); renderChat(); renderTabs(); renderWorkspace(); renderProjectMenu();
  save();
}

// ---------- menus ----------
// Every popup closes together: the menus (menus.js) and quick open.
function hideMenus() {
  closeMenus();
  const palette = q('#bw-palette');
  if (!palette.hidden) { palette.hidden = true; quickOpen().closed({ restore: true }); }
}

function renderNewMenu() {
  q('#bw-new-menu').innerHTML = `<h3>Open in this workspace</h3><button data-new="project">${iconHtml('folder-code')}Project editor</button><button data-new="chat">${iconHtml('message-circle')}New side chat</button><button data-new="web">${iconHtml('globe')}Website</button><button data-new="doc">${iconHtml('file-text')}Document</button><button data-new="review">${iconHtml('git-pull-request')}Code review</button><button data-new="terminal">${iconHtml('terminal')}Terminal</button><p class="bw-menu-hint"><kbd>Ctrl</kbd>+<kbd>K</kbd> quick open · <kbd>Alt</kbd>+<kbd>N</kbd> this menu · <kbd>Alt</kbd>+<kbd>1–9</kbd> switch tab</p>`;
  q('#bw-new-menu').querySelectorAll('[data-new]').forEach(b => { b.onclick = () => { hideMenus(); openNewTab(b.dataset.new); }; });
}

function renderProjectMenu() { mainComposer?.renderProjectMenu(); }

// ---------- favorites ----------
// A favorite is a bookmark for one tab: the document, website, file, review, terminal or side chat it
// showed. It reopens later in whatever chat is current (or in its own chat when it needs that
// chat's working folder), even after the tab was closed.
const FAVORITE_KIND = { doc: 'Document', web: 'Website', project: 'File', review: 'Review', chat: 'Side chat', terminal: 'Terminal' };
function favoriteFor(tab) { const key = favoriteKey(tabToTarget(tab)); return state.favorites.find(f => favoriteKey(f.target) === key); }

function renderFavorites() {
  const menu = q('#bw-fav-menu');
  menu.innerHTML = '<h3>Favorites</h3>' + (state.favorites.length ? state.favorites.map(f => `<div class="bw-fav-row"><button data-open="${f.id}" title="Open ${esc(f.label)}">${iconHtml(TYPE_ICON[f.target.kind] || 'sparkles', 12)}<span><span class="bw-fav-label">${esc(f.label)}</span><small>${esc(FAVORITE_KIND[f.target.kind] || f.target.kind)}${f.target.kind === 'chat' && f.chatTitle ? ' · from ' + esc(f.chatTitle) : f.target.kind === 'doc' && f.target.source === 'barkpark' ? ' · Barkpark' : ''}${f.target.url ? ' · ' + esc(hostname(f.target.url)) : f.target.path ? ' · ' + esc(f.target.path) : ''}</small></span></button><button data-rename="${f.id}" aria-label="Rename" title="Rename">${iconHtml('square-pen', 12)}</button><button data-unfav="${f.id}" aria-label="Remove from favorites" title="Remove">×</button></div>`).join('') : '<p class="bw-small bw-muted" style="padding:4px 9px">Star a tab to keep it here. Favorites reopen later in any chat, even after the tab is closed.</p>');
  menu.querySelectorAll('[data-open]').forEach(b => { b.onclick = () => openFavorite(b.dataset.open); });
  menu.querySelectorAll('[data-rename]').forEach(b => { b.onclick = async () => { const f = state.favorites.find(x => x.id === b.dataset.rename); hideMenus(); const v = await askText({ title: 'Rename favorite', value: f?.label || '', confirm: 'Rename' }); if (f && v) { f.label = v; renderFavorites(); save(); } }; });
  menu.querySelectorAll('[data-unfav]').forEach(b => { b.onclick = () => { state.favorites = state.favorites.filter(f => f.id !== b.dataset.unfav); renderFavorites(); renderTabs(); save(); }; });
}

function toggleFavorite(tabId) {
  const chat = workspaceChat();
  const tab = chat?.tabs.find(t => t.id === tabId);
  if (!tab) return;
  const existing = favoriteFor(tab);
  if (existing) { state.favorites = state.favorites.filter(f => f.id !== existing.id); toast(`Removed “${existing.label}” from favorites`); }
  else {
    state.favorites.unshift({ id: crypto.randomUUID(), label: tab.title, target: tabToTarget(tab), chatId: chat.id, chatTitle: chat.title, folder: chat.folder || null, at: new Date().toISOString() });
    toast(`Added “${tab.title}” to favorites`);
  }
  renderTabs(); renderFavorites(); save();
}

function openFavorite(id) {
  const f = state.favorites.find(x => x.id === id);
  if (!f) return;
  const target = { ...f.target };
  let chat = currentChat();
  const needsFolder = ['project', 'review', 'terminal'].includes(target.kind);
  if (target.kind === 'chat' && !state.chats[target.id]) { toast('That side chat no longer exists.', 'error'); return; }
  if (needsFolder && (!chat?.folder || (f.folder && chat.folder !== f.folder))) {
    const home = state.chats[f.chatId];
    if (home) { state.current = home.id; state.mode = 'chat'; chat = home; }
    else if (!chat?.folder) { toast('This favorite needs a working folder. Choose one for the chat first.', 'error'); return; }
  }
  if (state.mode === 'document') state.mode = 'chat';
  const tab = openTarget(target, chat, true);
  if (tab && f.label) { tab.title = f.label; if (tab.type === 'chat' && state.chats[tab.sideChatId]) state.chats[tab.sideChatId].title = f.label; }
  hideMenus();
  render();
}

// Rename a tab in place (double-click its label). A side chat's rename is the chat's own title.
async function renameTab(chat, tabId, value) {
  const tab = chat?.tabs.find(t => t.id === tabId);
  const title = String(value || '').trim();
  if (!tab || !title || title === tab.title) return;
  // A document tab's name is the document's title, so renaming the tab renames the document.
  if (tab.type === 'doc' && tab.path.at(-1)) {
    const id = tab.path.at(-1);
    try {
      if (tab.source === 'barkpark') {
        const controller = controllers.get(tabId);
        if (!controller?.renameTitle) throw new Error('Open this Paper before renaming its tab.');
        await controller.renameTitle(title);
      } else {
        throw new Error('Legacy notes are read-only now; notes live on Paper.');
      }
      refreshLibrary();
    } catch (error) { toast(errorMessage(error), 'error'); renderTabs(); return; }
  }
  tab.title = title;
  if (tab.type === 'chat' && state.chats[tab.sideChatId]) Object.assign(state.chats[tab.sideChatId], { title, named: true });
  const key = favoriteKey(tabToTarget(tab));
  for (const f of state.favorites) if (favoriteKey(f.target) === key) f.label = title;
  controllers.get(tabId)?.refresh?.();
  render();
}

function startRenameTab(chat, tabId) {
  const label = q(`#bw-tabs [data-tab="${tabId}"] .bw-tab-label`);
  const tab = chat?.tabs.find(t => t.id === tabId);
  if (!label || !tab) return;
  const input = document.createElement('input');
  input.className = 'bw-tab-rename';
  input.value = tab.title;
  input.setAttribute('aria-label', 'Tab name');
  label.closest('.bw-tab')?.classList.add('renaming');
  label.replaceWith(input);
  input.focus(); input.select();
  let done = false;
  const finish = commit => { if (done) return; done = true; if (commit) renameTab(chat, tabId, input.value); else renderTabs(); };
  input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); finish(true); } else if (e.key === 'Escape') { e.preventDefault(); finish(false); } e.stopPropagation(); });
  input.addEventListener('blur', () => finish(true));
  input.addEventListener('click', e => e.stopPropagation());
}

// ---------- palette ----------
let paletteItems = [];
let paletteIndex = 0;
// The field, list and status region as a screen reader meets them (quick-open.js); made on first use.
let quickOpenAccess = null;
const quickOpen = () => quickOpenAccess ||= createQuickOpenAccess({ palette: q('#bw-palette'), input: q('#bw-palette-input'), list: q('#bw-palette-list'), status: q('#bw-palette-status'), fallback: () => q('#bw-prompt') });
async function collectPalette(query) {
  const chat = currentChat();
  const items = [];
  const ws = workspaceChat();
  (ws?.tabs || []).forEach(t => items.push({ group: 'Work tabs', icon: TYPE_ICON[t.type], label: t.type === 'doc' ? t.path.map(id => documentSummary(id, t.source, t.paperOwner || null)?.title || id).join(' → ') : t.title, hint: t.id === ws.active ? 'Current' : 'Switch', run: () => focusTab(ws, t.id) }));
  state.documents.forEach(d => items.push({ group: 'Documents', icon: 'file-text', label: d.title, hint: 'Open beside chat', run: () => openDocTab(chat, d.id, 'local'), alt: { hint: 'Open alone', run: () => openDirect(d.id, 'local') } }));
  state.barkparkDocs.forEach(d => items.push({ group: 'Barkpark papers', icon: 'cloud', label: d.title, hint: 'Open', run: () => openDocTab(chat, d.id, 'barkpark', d.paperOwner || null) }));
  state.order.map(id => state.chats[id]).filter(Boolean).forEach(c => items.push({ group: 'Recent chats', icon: 'message-circle', label: c.title, hint: c.id === state.current ? 'Current' : (c.folder ? basename(c.folder) : 'Switch'), run: () => switchChat(c.id) }));
  const MOD = /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl';
  items.push({ group: 'New', icon: 'message-circle-plus', label: 'New chat', hint: `${MOD}+N`, run: () => createChat() });
  items.push({ group: 'New', icon: 'file-plus', label: 'New document', hint: `${MOD}+Shift+N`, run: () => createDocument() });
  if (!dailyUnavailable(state)) items.push({ group: 'New', icon: 'calendar', label: 'Today’s note', hint: `${MOD}+Shift+D`, run: () => openDay(dayKey()) });
  if (!dailyUnavailable(state) && query.length >= 3 && 'yesterday'.startsWith(query)) items.push({ group: 'New', icon: 'calendar', label: 'Yesterday’s note', hint: 'Daily notes', run: () => openDay(shiftDay(dayKey(), -1)) });
  if (state.profileId) { items.push({ group: 'New', icon: 'folder-input', label: 'Import Markdown…', hint: MOD === '⌘' ? 'Files or a folder' : 'A folder', run: () => importMarkdown('folder') }); if (MOD !== '⌘') items.push({ group: 'New', icon: 'folder-input', label: 'Import Markdown files…', hint: 'Files', run: () => importMarkdown('files') }); }
  [['project', 'Project editor'], ['chat', 'Side chat'], ['web', 'Website'], ['review', 'Code review'], ['terminal', 'Terminal']].forEach(([type, label]) => items.push({ group: 'New work tab', icon: TYPE_ICON[type], label, hint: 'New', run: () => openNewTab(type) }));
  items.push({ group: 'Actions', icon: 'folder-open', label: chat?.folder ? 'Change working folder' : 'Choose working folder', hint: chat?.folder ? basename(chat.folder) : '', run: () => chooseFolder() });
  if (activeTab(ws)) items.push({ group: 'Actions', icon: 'star', label: favoriteFor(activeTab(ws)) ? 'Remove this tab from favorites' : 'Add this tab to favorites', hint: activeTab(ws).title, run: () => toggleFavorite(ws.active) });
  state.favorites.forEach(f => items.push({ group: 'Favorites', icon: TYPE_ICON[f.target.kind] || 'sparkles', label: f.label, hint: FAVORITE_KIND[f.target.kind] || f.target.kind, run: () => openFavorite(f.id) }));
  items.push({ group: 'Actions', icon: 'settings-2', label: 'Settings', hint: `${MOD}+,`, run: () => openSettings(applySettings) });
  if (state.profileId && chat && !chat.goalId) items.push({ group: 'Actions', icon: 'list-checks', label: 'Conversation goals', hint: 'Plan three workers', run: openConversationGoals });
  items.push({ group: 'Actions', icon: 'columns-2', label: 'Reset conversation width to 60%', hint: (state.settings?.chatWidth || 60) + '% now', run: () => setChatWidth(60) });
  // Words inside files, chats, documents and Papers (text-search.js): side by side; a failed one is a Try again row.
  if (query.length >= TEXT_SEARCH_MIN) items.push(...await textSearchRows([
    chat?.folder && { group: 'Files in ' + basename(chat.folder), name: 'files in ' + basename(chat.folder),
      run: async () => (await api.files.search(chat.folder, query)).slice(0, 8).map(h => ({ group: 'Files in ' + basename(chat.folder), icon: 'file-code', label: `${h.path}:${h.line}  ${h.text}`, hint: 'Open', run: () => openTarget({ kind: 'project', path: h.path, title: basename(h.path) }, chat, true), noFilter: true })) },
    api.chats && { group: 'In chats', name: 'chats', run: async () => chatHitItems(await api.chats.search(query), openChatHit) },
    { group: 'Document text', name: 'document text',
      run: async () => (await api.docs.search(query)).slice(0, 6).map(h => ({ group: 'Document text', icon: 'search', label: `${h.title}: ${h.snippet}`, hint: 'Open', run: () => openDocTab(chat, h.id, 'local'), noFilter: true })) },
    state.settings?.barkpark?.enabled && { group: 'Paper text', name: 'Paper text',
      run: async () => (await api.barkpark.search(query)).slice(0, 8).map(h => ({ group: 'Paper text', icon: 'search', label: `${h.title}: ${h.snippet || h.excerpt || ''}`, hint: 'Open', run: () => openDocTab(chat, h.id, 'barkpark', h.paperOwner), noFilter: true })) },
  ].filter(Boolean), retryPalette));
  return items;
}

// Only the newest search paints (paletteRun): an older one, even for the same words or from before a close and
// reopen, never replaces it. `paintedQuery` is the query the rows on screen answer; `pending` the newest search.
let paletteRun = 0, paintedQuery = null, pending = null;
const paletteQuery = () => q('#bw-palette-input').value.trim().toLowerCase();
function renderPalette() {
  const run = ++paletteRun, query = paletteQuery();
  quickOpen().select(paletteIndex); // typing chose the first row: the rows still on screen show that too
  const search = paintPalette(run, query).finally(() => { if (pending?.run === run) pending = null; });
  pending = { run, query, search };
  return search;
}
async function paintPalette(run, query) {
  const input = q('#bw-palette-input');
  const list = q('#bw-palette-list');
  const scope = libraryScope(state);
  const all = await collectPalette(query);
  if (run !== paletteRun || q('#bw-palette').hidden || paletteQuery() !== query || libraryScope(state) !== scope) return;
  paletteItems = all.filter(i => i.noFilter || !query || (i.label + ' ' + i.group + ' ' + i.hint).toLowerCase().includes(query));
  paletteIndex = Math.min(paletteIndex, Math.max(0, paletteItems.length - 1));
  paintedQuery = query;
  list.innerHTML = quickOpenListHtml(paletteItems, paletteIndex);
  list.querySelectorAll('[data-palette]').forEach(b => { b.onclick = () => runPalette(Number(b.dataset.palette)); b.onpointermove = () => { if (Number(b.dataset.palette) !== paletteIndex) { paletteIndex = Number(b.dataset.palette); quickOpen().select(paletteIndex); } }; });
  quickOpen().select(paletteIndex);
  const failed = paletteItems.filter(i => i.failed).map(i => i.failed);
  quickOpen().painted(paletteItems.length - failed.length, query, failed);
  return true;
}
// A failed search's Try again: searches once more, joining a search for these words that is still running.
// Its answer is said even when it is the same as before: the person asked.
function retryPalette() { if (pending?.query === paletteQuery()) return pending.search; quickOpen().forget(); return renderPalette(); }
// Enter: the rows on screen when they answer the field's words; else the newest search for them, and only while quick
// open is still open with focus in its field (moved elsewhere meanwhile, Enter does nothing). Enters pressed while one
// search runs act once: only the last one pressed (paletteEnter).
let paletteEnter = 0;
async function paletteReady() {
  const input = q('#bw-palette-input'), query = paletteQuery(), enter = ++paletteEnter;
  if (q('#bw-palette').hidden) return false;
  if (paintedQuery === query) return true;
  const ok = await (pending?.query === query ? pending.search : renderPalette());
  return Boolean(ok) && enter === paletteEnter && !q('#bw-palette').hidden && document.activeElement === input && paletteQuery() === query;
}
// A chosen In chats hit: open that chat and bring the message into view (chat-search.js).
function openChatHit(hit) {
  if (!state.chats[hit.chatId]) return toast('That chat is no longer in this profile.');
  // The hit names its message by id: one deleted since the search is said so, never a neighbour highlighted.
  if (!state.chats[hit.chatId].messages.some(m => m.id === hit.messageId)) { switchChat(hit.chatId); return toast('That message was deleted.'); }
  switchChat(hit.chatId);
  if (!revealMessage(q('#bw-transcript'), hit.messageId)) toast('That message is not shown in this chat.');
}
function openPalette(prefill = '') { hideMenus(); const palette = q('#bw-palette'); quickOpen().opened(); palette.hidden = false; q('#bw-palette-input').value = prefill; paletteIndex = 0; paintedQuery = null; renderPalette(); q('#bw-palette-input').focus(); }
// A Try again row (`stay`) runs with quick open still open; every other row closes it first.
// A click puts focus on the row, and the repaint after Try again removes that row: focus goes back to the field first.
function runPalette(n, alt = false) { const item = paletteItems[n]; if (!item) return; if (!item.stay) { q('#bw-palette').hidden = true; quickOpen().closed(); } else q('#bw-palette-input').focus(); (alt && item.alt ? item.alt.run : item.run)(); }

// ---------- documents ----------
const refreshLibrary = createLibraryRefresh({ state, api, render: () => { renderSidebar(); renderTabs(); mentionLibraryLanded(); }, report: (message, options) => toast(message, 'error', undefined, null, options) });
const createLocalPaper = createNoteAction({
  state, api, serialise, pages: ensurePages, refresh: refreshLibrary, render: renderSidebar,
  place: (note, parent) => addPage(pageKey(note.id, 'barkpark', note.paperOwner), parent),
  captureDestination: () => ({ mode: state.mode, chat: currentChat()?.id }),
  open: (note, destination) => {
    if (state.mode !== destination.mode || currentChat()?.id !== destination.chat) return;
    if (state.mode === 'document') openDirect(note.id, 'barkpark', note.paperOwner);
    else openDocTab(currentChat(), note.id, 'barkpark', note.paperOwner);
  },
  report: message => toast(message, 'error'),
});

// Markdown import (markdown-import.js): progress is one Pages line (importStatus), the summary a toast.
const importMarkdown = createMarkdownImport({ state, api, refresh: refreshLibrary, report: message => toast(message, 'error'),
  progress: text => { importStatus = text; const line = q('#bw-import-status span'); if (line && text) line.textContent = text; else renderSidebar(); },
  render: renderSidebar, finish: (message, trouble) => { renderSidebar(); toast(message, trouble ? 'error' : 'info', 10000); } });
// Save to notes from a website tab: the note lands in Pages and opens beside the page that was clipped,
// in the chat that owns that tab (not whichever chat is on screen when the save settles).
const clipAction = createClipAction({
  state, api, serialise, pages: ensurePages, refresh: refreshLibrary, render: renderSidebar,
  place: note => addPage(pageKey(note.id, 'barkpark', note.paperOwner)),
  open: (note, from) => {
    const owner = from && Object.values(state.chats).find(ch => ch.tabs.some(t => t.id === from.id));
    if (owner) openTarget({ kind: 'doc', id: note.id, source: 'barkpark', paperOwner: note.paperOwner, title: note.title }, owner, true, { beside: from.id });
  },
  done: (note, intent, earlier) => toast(earlier ? `Saved the earlier clip to notes: ${note.title || intent.title}. Save again for this page.` : `Saved to notes: ${note.title || intent.title || 'Untitled'}`),
  report: message => toast(message, 'error', 8000),
  unavailable: () => !state.profileId || !state.settings?.barkpark?.local?.enabled ? 'Saving to notes needs this profile’s local library. Turn it on in Settings › Barkpark.' : null,
});
// Daily notes (daily-note.js): "today" is the local date at the press; the note opens where the press was made.
const dailyNotes = createDailyNotes({ state, api, serialise, pages: ensurePages, refresh: refreshLibrary, render: renderSidebar,
  keyOf: note => pageKey(note.id, 'barkpark', note.paperOwner), place: (key, parent, index) => addPage(key, parent, index),
  childrenOf: key => ensurePages().children[key] || [], placed: inTree, report: message => toast(message, 'error', 8000) });
function openDay(day) {
  const to = { mode: state.mode, chat: currentChat()?.id };
  return dailyNotes.open(day, { open: note => {
    if (state.mode !== to.mode || currentChat()?.id !== to.chat) return;
    if (state.mode === 'document') openDirect(note.id, 'barkpark', note.paperOwner);
    else openDocTab(currentChat(), note.id, 'barkpark', note.paperOwner);
  } });
}
const chatDeletion = createChatDeletion({ state, api, toast, render: () => render(), removeLocal: removeChatHere,
  canDelete: chat => !chat.tabs.some(t => controllers.get(t.id)?.canClose?.() === false) });
// The chat list and each chat's menu (chat-menu.js). A chat saved as a note opens beside that chat.
const chatMenu = createChatMenu({ state, api, serialise, render: () => render(), refresh: refreshLibrary, pages: ensurePages, deleteChat, deleting: chatDeletion.deleting, switchChat,
  place: note => addPage(pageKey(note.id, 'barkpark', note.paperOwner)),
  openNote: (note, chatId) => { const chat = state.chats[chatId]; if (chat) openConversationTarget({ kind: 'doc', id: note.id, source: 'barkpark', paperOwner: note.paperOwner, title: note.title }, chat, true); } });
function saveClip(capture, from) { return clipAction(capture, from); }

async function importPaper(id, binding) {
  const doc = await api.barkpark.import(id, binding);
  addPage(doc.id);
  await refreshLibrary();
  return doc;
}

async function createDocument(parent = null) {
  if (state.profileId && state.settings?.barkpark?.local?.enabled) return createLocalPaper(parent);
  // Legacy retirement R4: a new page is a Paper or nothing.
  toast('Notes live on Paper now. Enable this profile’s local runtime in Settings › Barkpark to write a new note.', 'error');
  return;
}

// ---------- agent events ----------
async function openAgentPaper(chat, target) {
  const generation = state.generation;
  const current = () => state.generation === generation && state.chats[chat.id] === chat;
  // A successful agent read can replace the stale view of this same Paper in
  // its chat. The controller fetches under the exact owner and guards human edits.
  if (!findTabForTarget(chat, target) && !chat.closedTargets.includes(targetKey(target))) {
    const candidates = [activeTab(chat), ...chat.tabs.filter(tab => tab.id !== chat.active)];
    for (const tab of candidates) {
      if (!current()) return;
      if (findTabForTarget(chat, target) || chat.closedTargets.includes(targetKey(target))) break;
      if (tab?.source !== 'barkpark' || tab.path.at(-1) !== target.id || !chat.tabs.includes(tab)) continue;
      let controller = controllers.get(tab.id);
      if (!controller) {
        controller = mountTab(chat, tab);
        controller.el.hidden = true;
      }
      if (await controller.openReadPaper(target)) {
        if (current() && chat.tabs.includes(tab) && chat.active !== tab.id) openTarget(target, chat, false);
        return;
      }
    }
  }
  if (!current()) return;
  openTarget(target, chat, false);
  refreshAgentDocument(target);
}

function refreshAgentDocument(target) {
  controllers.forEach(c => {
    if (c.type === 'doc' && c.tab.path.at(-1) === target.id && (c.tab.source || 'local') === (target.source || 'local') &&
        (target.source !== 'barkpark' || (c.tab.paperOwner || null) === (target.paperOwner || null))) c.refresh(target.id);
  });
}

api.agent.onEvent(event => handleAgentEvent(event, {
  tool: (chat, ev) => controllers.forEach(c => { if (c.type === 'terminal' && c.chatId === chat.id) c.agentEvent(ev); }),
  render: chat => { renderChatViews(chat); renderSidebar(); },
  renderDelta: renderChatViews,
  activity: (chat, entry, event) => {
    const target = event.target;
    if (target.kind === 'doc' && event.libraryChanged) refreshLibrary();
    if (target.kind === 'doc' && (target.source || 'local') === 'local' && /^Created/.test(event.label || '')) { addPage(target.id); renderSidebar(); }
    if (event.paperRead) void openAgentPaper(chat, target);
    else {
      openTarget(target, chat, false);
      if (target.kind === 'doc') refreshAgentDocument(target);
    }
    if (target.kind === 'doc' && event.proposalId) setTimeout(() => refreshAgentDocument(target), 400);
    if (event.fileChanged) controllers.forEach(c => { if (c.type === 'project') c.refresh(event.fileChanged); if (c.type === 'review') c.refresh(); });
    if (target.kind === 'doc' && event.proposalId) refreshLibrary();
  },
  attention: chat => { if (chat.id !== state.current) toast(`"${chat.title}" needs your approval`); },
  libraryChanged: () => refreshLibrary(),
  runChanged: chat => { renderChat(); renderSidebar(); },
}));

// Resize the app-wide navigation independently of each conversation's work split.
function sidebarMaxWidth() { return Math.max(160, Math.min(420, root.clientWidth - 520)); }
function applySidebarWidth(value) {
  const width = Number.isFinite(value) ? Math.min(420, Math.max(160, Math.round(value))) : 200;
  root.style.setProperty('--bw-sidebar-preferred', width + 'px');
  const grip = q('#bw-sidebar-resizer');
  grip.setAttribute('aria-valuemax', sidebarMaxWidth());
  grip.setAttribute('aria-valuenow', Math.round(q('.bw-sidebar').getBoundingClientRect().width));
}
function wireSidebarResize() {
  const grip = q('#bw-sidebar-resizer');
  const width = () => q('.bw-sidebar').getBoundingClientRect().width;
  const change = value => {
    state.settings.sidebarWidth = Math.max(160, Math.min(sidebarMaxWidth(), Math.round(value)));
    applySidebarWidth(state.settings.sidebarWidth);
  };
  const save = () => api.settings.set({ sidebarWidth: state.settings.sidebarWidth }).catch(() => toast('Could not remember the sidebar width.'));
  grip.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    const startX = e.clientX, startWidth = width();
    root.classList.add('sidebar-resizing');
    const move = ev => change(startWidth + ev.clientX - startX);
    const stop = () => {
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', stop);
      grip.removeEventListener('pointercancel', stop);
      grip.removeEventListener('lostpointercapture', stop);
      root.classList.remove('sidebar-resizing');
      if (grip.hasPointerCapture(e.pointerId)) grip.releasePointerCapture(e.pointerId);
      save();
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', stop);
    grip.addEventListener('pointercancel', stop);
    grip.addEventListener('lostpointercapture', stop);
  });
  grip.addEventListener('dblclick', () => { change(200); save(); });
  grip.addEventListener('keydown', e => {
    const delta = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!delta && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    change(delta ? width() + delta * (e.shiftKey ? 40 : 10) : e.key === 'Home' ? 200 : sidebarMaxWidth());
    save();
  });
  new ResizeObserver(() => applySidebarWidth(state.settings.sidebarWidth)).observe(root);
}

// ---------- splitter & settings ----------
function applyChatWidth(value) { root.style.setProperty('--bw-chat', value + 'fr'); root.style.setProperty('--bw-work', (100 - value) + 'fr'); q('#bw-splitter').setAttribute('aria-valuenow', value); }
function setChatWidth(value) { const width = Math.min(70, Math.max(30, Math.round(value))); state.settings.chatWidth = width; applyChatWidth(width); persistWidth(); }
let widthTimer = null;
function persistWidth() { clearTimeout(widthTimer); widthTimer = setTimeout(() => api.settings.set({ chatWidth: state.settings.chatWidth }).catch(() => {}), 500); }
function applyTheme(theme) { document.documentElement.dataset.theme = theme === 'system' ? '' : theme; }
function applySettings(patch, live) { if (patch.chatWidth != null) { state.settings.chatWidth = patch.chatWidth; applyChatWidth(patch.chatWidth); } if (patch.theme) applyTheme(patch.theme); if (!live) { refreshLibrary(); renderChat(); for (const c of controllers.values()) { if (c.type === 'chat') c.render?.(); c.connectionChanged?.(); } } }

function wireSplitter() {
  const splitter = q('#bw-splitter');
  splitter.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    e.preventDefault(); pauseFollow(); splitter.setPointerCapture(e.pointerId);
    const chat = q('.bw-chat').getBoundingClientRect(), right = root.getBoundingClientRect().right;
    root.classList.add('resizing');
    const move = ev => setChatWidth((ev.clientX - chat.left) / (right - chat.left) * 100);
    const stop = () => { splitter.removeEventListener('pointermove', move); root.classList.remove('resizing'); };
    splitter.addEventListener('pointermove', move); splitter.addEventListener('pointerup', stop, { once: true }); splitter.addEventListener('pointercancel', stop, { once: true });
  });
  splitter.addEventListener('dblclick', () => setChatWidth(60));
  splitter.addEventListener('keydown', e => { const d = { ArrowLeft: -5, ArrowRight: 5 }[e.key]; if (d) { e.preventDefault(); setChatWidth(state.settings.chatWidth + d); } else if (e.key === 'Home') setChatWidth(60); });
}

// ---------- events ----------
function wire() {
  wireSidebarResize();
  renderNewMenu();
  q('#bw-plus').onclick = () => toggleMenu('#bw-new-menu', '#bw-plus');
  q('#bw-open-work').onclick = () => toggleMenu('#bw-new-menu', '#bw-open-work');
  q('#bw-favorites').onclick = () => { renderFavorites(); toggleMenu('#bw-fav-menu', '#bw-favorites'); };
  q('#bw-settings').onclick = () => openSettings(applySettings);
  q('#bw-new-chat').onclick = () => createChat();
  q('#bw-new-doc').onclick = () => createDocument();
  mainComposer = mountComposer(q('#bw-compose'), currentChat, {
    render: () => { renderChat(); renderSidebar(); }, changed: renderSidebar,
    folderChanged: chat => { for (const c of controllers.values()) if (chat.tabs.some(t => t.id === c.tab.id)) c.navigate?.(); },
    openProject: () => openProject(true), startFolderChat,
  }, true);
  q('#bw-go-chat').onclick = () => { pauseFollow(); root.classList.add('mobile-chat'); q('#bw-prompt').focus(); };
  // Narrow layout: the sidebar is a layer over the chat, opened from the context bar, closed by the same
  // button, Escape, the backdrop, or choosing something in it.
  const pagesToggle = q('#bw-pages-toggle');
  const setPagesOpen = open => { root.classList.toggle('bw-pages-open', open); pagesToggle.setAttribute('aria-expanded', String(open)); if (open) q('#bw-sidebar')?.querySelector('button, a, [tabindex]')?.focus(); else pagesToggle.focus(); };
  pagesToggle.onclick = () => setPagesOpen(!root.classList.contains('bw-pages-open'));
  root.addEventListener('click', e => {
    if (!root.classList.contains('bw-pages-open') || e.defaultPrevented) return;
    const inside = e.target.closest('#bw-sidebar');
    if (!inside && !e.target.closest('#bw-pages-toggle')) setPagesOpen(false);
    else if (inside && e.target.closest('button, a') && !e.target.closest('[data-keeps-sidebar]')) setTimeout(() => setPagesOpen(false), 0);
  });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || !root.classList.contains('bw-pages-open')) return;
    if (e.target.closest?.('.bw-page-move[aria-pressed="true"]')) return;
    e.stopPropagation();
    setPagesOpen(false);
  }, true);
  q('#bw-mobile-back').onclick = () => { if (state.mode === 'document') { state.mode = 'chat'; render(); } root.classList.toggle('mobile-chat'); };
  document.addEventListener('click', e => { const img = e.target.closest('[data-lightbox]'); const box = q('#bw-lightbox'); if (img) { box.querySelector('img').src = img.dataset.lightbox; box.hidden = false; } else if (!box.hidden) box.hidden = true; });
  q('#bw-tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; const chat = workspaceChat(); if (b.dataset.tab) focusTab(chat, b.dataset.tab); else if (b.dataset.close) closeTab(chat, b.dataset.close); else if (b.dataset.fav) toggleFavorite(b.dataset.fav); });
  installTabStripKeys(q('#bw-tabs'), { rename: id => startRenameTab(workspaceChat(), id), close: id => closeTab(workspaceChat(), id) });
  q('#bw-tabs').addEventListener('dblclick', e => { const b = e.target.closest('[data-tab]'); if (b) { e.preventDefault(); startRenameTab(workspaceChat(), b.dataset.tab); } });
  q('#bw-tabs').addEventListener('auxclick', e => { const b = e.target.closest('[data-tab]'); if (e.button === 1 && b) { e.preventDefault(); closeTab(workspaceChat(), b.dataset.tab); } });
  q('#bw-tabs').addEventListener('pointerdown', e => { if (e.button === 1) e.preventDefault(); });
  installMenuDismissal();
  setInterval(() => { document.querySelectorAll('.bw-elapsed[data-since]').forEach(n => { n.textContent = formatDuration(Date.now() - new Date(n.dataset.since).getTime()); }); }, 1000);
  root.addEventListener('pointerdown', e => { const palette = q('#bw-palette'); if (!palette.hidden && !e.target.closest('.bw-palette')) { palette.hidden = true; quickOpen().closed(); } });
  const paletteInput = q('#bw-palette-input');
  paletteInput.addEventListener('input', () => { paletteIndex = 0; renderPalette(); });
  paletteInput.addEventListener('keydown', async e => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (!paletteItems.length) return; paletteIndex = (paletteIndex + (e.key === 'ArrowDown' ? 1 : paletteItems.length - 1)) % paletteItems.length; quickOpen().select(paletteIndex); } else if (e.key === 'Enter') { e.preventDefault(); if (await paletteReady()) runPalette(paletteIndex, e.shiftKey); } else if (e.key === 'Escape') { hideMenus(); } });
  document.addEventListener('keydown', e => {
    if (root.inert) return;
    const key = e.key.toLowerCase();
    // Inside an editor the editor owns Ctrl+K (link) and friends; quick open stays available from everywhere else.
    const inEditor = e.target?.closest?.('bp-paper-canvas, .ProseMirror, .cm-content, textarea.bp-canvas-code-area');
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && key === 'k') { if (inEditor && q('#bw-palette').hidden) return; e.preventDefault(); q('#bw-palette').hidden ? openPalette() : hideMenus(); return; }
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && key === ',') {
      // Ctrl+, belongs to Paper's subscript command; Cmd+, on macOS still opens Settings.
      if (e.ctrlKey && !e.metaKey && e.target?.closest?.('bp-paper-canvas')) return;
      e.preventDefault(); openSettings(applySettings); return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && key === 'n') { e.preventDefault(); createChat(); return; }
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && key === 'n') { e.preventDefault(); createDocument(); return; }
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && key === 'd') { e.preventDefault(); openDay(dayKey()); return; }
    if (e.key === 'Escape') { hideMenus(); return; }
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const chat = workspaceChat();
    if (/^[1-9]$/.test(e.key)) { const t = e.key === '9' ? chat.tabs.at(-1) : chat.tabs[Number(e.key) - 1]; if (t) { e.preventDefault(); focusTab(chat, t.id); } }
    else if (key === 'w') { const t = activeTab(chat); if (t) { e.preventDefault(); closeTab(chat, t.id); } }
    else if (key === 'n') { e.preventDefault(); toggleMenu('#bw-new-menu', '#bw-plus'); }
  });
  api.onMenu(command => { if (root.inert || document.querySelector('.bw-retained-drafts[open]')) return; if (command === 'new-chat') createChat(); if (command === 'new-document') createDocument(); if (command === 'palette') openPalette(); if (command === 'settings') openSettings(applySettings); if (command === 'close-tab') { const chat = workspaceChat(); if (chat?.active) { closeTab(chat, chat.active); render(); } } });
  window.addEventListener('beforeunload', () => { savePositions(); save.flush(); });
  // The network is back: an offline cloud sync tries at once instead of waiting for its next retry (P4, #7).
  window.addEventListener('online', () => { api.sync?.online().catch(() => {}); });
  // What a sync run or a saved conflict choice changed on this computer: Pages and the open papers it names follow;
  // an open paper the sync removed shows the removed state, with its unsaved words kept as a retained draft.
  const followSync = createSyncFollower({ refreshLibrary,
    openPapers: () => [...controllers.values()].filter(c => c.type === 'doc' && c.tab.source === 'barkpark').map(c => ({
      id: c.tab.path.at(-1), refresh: (id, options) => c.refresh?.(id, options), removed: id => c.removedBySync?.(id), status: status => c.syncStatus?.(status),
    })) });
  api.sync?.onChanged?.(status => { try { followSync(status); } catch (error) { console.warn('Sync follow:', error.message); } });
  installQuitSettlement({ api, root, state, controllers, savePositions, save, unsavedFiles: createUnsavedFiles({ buffers, write: (folder, file, text, mtime) => api.files.write(folder, file, text, mtime),
    saved: () => { for (const controller of controllers.values()) controller.showSaved?.(); renderTabs(); } }) });
  wireSplitter();
}

// ---------- boot ----------
(async () => {
  renderIcons(root);
  state.settings = await api.settings.get();
  let localStatusVersion = 0;
  api.barkpark.onLocalStatus(async status => {
    const version = ++localStatusVersion;
    if (status.phase !== 'ready') return;
    try {
      const settings = await api.settings.get();
      if (version !== localStatusVersion || settings.userData !== state.settings.userData) return;
      const changed = settings.barkpark.connectionIdentity !== state.settings.barkpark.connectionIdentity;
      state.settings.barkpark = settings.barkpark;
      for (const controller of controllers.values()) controller.localReady?.();
      if (changed) void refreshLibrary();
    } catch (error) { console.warn('Barkpark readiness:', error.message); }
  });
  // When a Barkpark is connected, its canvas bundle starts loading now so the first paper tab finds
  // <bp-paper-canvas> defined; unconnected, the first paper tab resolves it (a custom element cannot
  // be redefined, so the bundle must not be pinned to the vendored copy before the connection is known).
  if (state.settings?.barkpark?.enabled) ensureCanvasBundle().catch(() => {});
  applySidebarWidth(state.settings.sidebarWidth);
  applyChatWidth(state.settings.chatWidth || 60);
  applyTheme(state.settings.theme || 'system');
  await load();
  await profilePreparation.status().catch(error => console.warn('Preparation status:', error.message));
  installSwitchNotice({ api, state, prepareProfile: profilePreparation.prepare });
  if (api.updates) installUpdateNotice({ api, root, prepareProfile: profilePreparation.prepare });
  // The browser (C089): a link that wants a new tab opens beside the tab that asked, in that tab's chat.
  api.browser.onOpenBeside(({ url, openerId }) => {
    const owner = [...controllers.entries()].find(([, c]) => c.type === 'web' && c.webContentsId?.() === openerId);
    const chat = owner ? Object.values(state.chats).find(ch => ch.tabs.some(t => t.id === owner[0])) : currentChat();
    if (!chat || !/^https?:/.test(url)) return;
    openTarget({ kind: 'web', url, title: hostname(url) }, chat, true, { beside: owner?.[0] || chat.active });
  });
  // Keys that landed inside a page, and the page's context menu, come back from main for the tab they belong to.
  const webController = webContentsId => [...controllers.values()].find(c => c.type === 'web' && c.webContentsId?.() === webContentsId);
  api.browser.onShortcut(({ webContentsId, key }) => webController(webContentsId)?.shortcut?.(key));
  api.browser.onContextMenu(detail => webController(detail.webContentsId)?.contextMenu?.(detail));
  // Downloads: one card per file, with progress, then Open and Show in Finder; gone twenty seconds after it finishes.
  const downloadCards = new Map();
  api.browser.onDownload(d => {
    let card = downloadCards.get(d.id);
    if (!card) { card = el(`<div class="bw-permission bw-download" role="status"><span class="bw-download-text"></span><div></div></div>`); downloadCards.set(d.id, card); document.body.appendChild(card); }
    const pct = d.total > 0 ? Math.round(d.received / d.total * 100) : null;
    const mb = n => (n / 1048576).toFixed(n > 10485760 ? 0 : 1) + ' MB';
    card.querySelector('.bw-download-text').innerHTML = d.state === 'completed' ? `<b>${esc(d.filename)}</b> downloaded (${mb(d.received)}).` : d.state === 'progressing' || d.state === 'started' ? `Downloading <b>${esc(d.filename)}</b>… ${pct !== null ? pct + '%' : mb(d.received)}` : `<b>${esc(d.filename)}</b>: download ${esc(d.state)}.`;
    const actions = card.querySelector('div');
    if (d.state === 'completed' && !actions.children.length) { actions.innerHTML = '<button type="button" class="bw-btn" data-act="show">Show in Finder</button><button type="button" class="bw-btn bw-primary" data-act="open">Open</button>'; actions.querySelector('[data-act="show"]').onclick = () => api.browser.downloadShow(d.id); actions.querySelector('[data-act="open"]').onclick = () => api.browser.downloadOpen(d.id); }
    if (d.state !== 'progressing' && d.state !== 'started') setTimeout(() => { card.remove(); downloadCards.delete(d.id); }, 20000);
  });
  // An agent in a chat asks for a tab of its own: opened beside the chat's active tab, badged, answered with its id.
  api.browser.onAgentOpen(({ requestId, chatId, url }) => {
    const chat = state.chats[chatId];
    if (!chat) { api.browser.agentOpened({ requestId, error: 'That chat no longer exists' }).catch(() => {}); return; }
    // The agent's tab becomes the active one: only the active tab is mounted, and the person watches the agent work.
    const tab = openTarget({ kind: 'web', url: url || '', title: url ? hostname(url) : 'Website' }, chat, false, { beside: chat.active || undefined, fresh: true, focus: true, agent: true });
    if (!tab) { api.browser.agentOpened({ requestId, error: 'The tab could not be opened' }).catch(() => {}); return; }
    renderTabs(); save();
    api.browser.agentOpened({ requestId, tabId: tab.id }).catch(() => {});
  });
  api.browser.onAgentClose(({ chatId, tabId }) => { const chat = state.chats[chatId]; if (chat) closeTab(chat, tabId); });
  // Acting on a tab needs it painted: the agent's target becomes the active tab of its chat.
  api.browser.onAgentFocus(({ chatId, tabId }) => { const chat = state.chats[chatId]; if (chat && chat.tabs.some(t => t.id === tabId) && chat.active !== tabId) { focusTab(chat, tabId, false); render(); } });
  // The assistant is about to do something the person wants to be asked about (a purchase, a message, a
  // password, a deletion, an account change, a site off the list, or everything in ask mode).
  api.browser.onPause(request => {
    const where = request.url ? ` on ${esc(String(request.url).replace(/^https?:\/\//, '').split('/')[0])}` : '';
    const card = el(`<div class="bw-permission bw-pause" role="alertdialog" aria-live="assertive"><span><b>The assistant wants ${esc(request.reason)}</b>${where}: ${esc(request.action)} ${esc(request.target || '')}${request.value !== undefined ? ` with “${esc(String(request.value))}”` : ''}. Allow it this once?</span><div><button type="button" class="bw-btn" data-decision="deny">Block</button><button type="button" class="bw-btn bw-primary" data-decision="allow">Allow</button></div></div>`);
    card.querySelectorAll('[data-decision]').forEach(b => { b.onclick = () => { api.browser.answerPause(request.id, b.dataset.decision); card.remove(); }; });
    document.body.appendChild(card); card.querySelector('[data-decision="deny"]').focus();
  });
  // A site asks for the camera, the microphone, notifications or the location: the person decides, once per site.
  api.browser.onPermission(request => {
    const what = request.permission === 'media' ? ((request.mediaTypes || []).includes('video') ? ((request.mediaTypes || []).includes('audio') ? 'your camera and microphone' : 'your camera') : 'your microphone') : request.permission === 'notifications' ? 'to show notifications' : 'your location';
    const card = el(`<div class="bw-permission" role="alertdialog" aria-live="assertive"><span>${esc(request.origin.replace(/^https?:\/\//, ''))} asks for ${esc(what)}. Your answer is kept for this site; change it in Settings › Browser.</span><div><button type="button" class="bw-btn" data-decision="deny">Block</button><button type="button" class="bw-btn bw-primary" data-decision="allow">Allow</button></div></div>`);
    card.querySelectorAll('[data-decision]').forEach(b => { b.onclick = () => { api.browser.answerPermission(request.id, b.dataset.decision); card.remove(); }; });
    document.body.appendChild(card); card.querySelector('[data-decision="allow"]').focus();
  });
  if (state.profileId) {
    let refreshTimer;
    api.goals.subscribe({ profileId: state.profileId }, () => { clearTimeout(refreshTimer); refreshTimer = setTimeout(() => refreshManagedChats().catch(error => console.warn('Goal transcript refresh:', error)), 80); });
  }
  if (!state.chats[DIRECT]) directChat();
  wire();
  // Navigation and unload can save the prompt while library requests are pending.
  // Restore its owned draft before the first asynchronous library refresh.
  mainComposer.render();
  // Chats and the tab strip are the person's own and already loaded: show them now. Pages and the open tab's
  // pane wait for the library (a pane draws references and page paths from it once, when it mounts).
  renderSidebar(); renderChat(); renderTabs();
  await refreshLibrary();
  libraryKnown = true;
  render();
  if (state.mode === 'chat') q('#bw-transcript').scrollTop = currentChat()?.chatScroll || 0;
  const p = state.settings.providers || {};
  // First run on a clean computer: no Claude Code, no Codex, no key. Settings › Assistant says what is missing,
  // with the install link and the sign-in command for each; the toast leads there.
  if (!p.claude?.loggedIn && !p.codex?.loggedIn && !state.settings.hasApiKey) setTimeout(() => toast('No assistant is set up yet. Barkdown works with Claude Code, Codex or a Claude API key.', 'info', 10000, { label: 'Set up an assistant', run: () => openSettings(applySettings, { pane: 'assistant', section: 'providers' }) }), 800);
})();

// Test and debugging hooks (no UI depends on these).
// The agents' view of the website tabs (C089): every chat's web tabs, with the web contents id once the tab
// is mounted, pushed to main whenever the strip renders or a tab finishes mounting.
let pushedTabs = '';
function pushBrowserTabs() {
  const snapshot = {};
  for (const chat of Object.values(state.chats)) {
    const tabs = (chat.tabs || []).filter(t => t.type === 'web').map(t => ({ id: t.id, url: t.url || '', title: t.title || '', active: chat.active === t.id, agent: Boolean(t.agent), webContentsId: controllers.get(t.id)?.webContentsId?.() ?? null }));
    if (tabs.length) snapshot[chat.id] = tabs;
  }
  const key = JSON.stringify(snapshot);
  if (key === pushedTabs) return; pushedTabs = key;
  for (const [chatId, tabs] of Object.entries(snapshot)) api.browser.tabs({ chatId, tabs }).catch(() => {});
  for (const chatId of Object.keys(state.chats)) if (!snapshot[chatId]) api.browser.tabs({ chatId, tabs: [] }).catch(() => {});
}
// Favorites from an import (Settings › Browser): the bookmarks bar, each once, opening in the current chat.
function addFavorites(items) {
  const chat = currentChat(); let added = 0;
  for (const item of Array.isArray(items) ? items : []) {
    if (!/^https?:/.test(item?.url || '') || state.favorites.some(f => f.target.kind === 'web' && f.target.url === item.url)) continue;
    state.favorites.push({ id: crypto.randomUUID(), label: String(item.title || hostname(item.url)).slice(0, 120), target: { kind: 'web', url: item.url }, chatId: chat?.id || null, chatTitle: chat?.title || null, folder: chat?.folder || null, at: new Date().toISOString(), imported: true });
    added++;
  }
  if (added) { renderFavorites(); renderTabs(); save(); }
  return added;
}
// Barkdown controlling itself (C094): commands the main process allowed, carried out by the functions above.
const beforeProfileSwitch = async () => await readyToSwitch() === true;
// Asked again right before the assistant's switch reloads the window: a second guard behind the inert app root
// (control.js). Unsaved work then can no longer be saved, and a reload would drop it. Can share profile-switch.js's
// check once #263 lands.
function unsavedWork() { return dirtyCount() > 0 || [...controllers.values()].some(controller => controller.isDirty?.()); }
if (api.control) mountControl({ api, root, state, controllers, DIRECT, currentChat, createChat, switchChat, deleteChat, openTarget, openDirect, focusTab, closeTab, renameTab, addPage, pageKey, openPalette, refreshLibrary, render, save, serialise, toast, providerFor, respondApproval, cancelRun, applySettings, beforeProfileSwitch, unsavedWork,
  send: (chat, text, images = []) => { const hooks = { render: () => { renderChatViews(chat); renderSidebar(); }, runChanged: () => { renderChat(); renderSidebar(); } }; return sendMessage(chat, text, hooks, images); },
  deletePaper, prepareProfile: () => profilePreparation.prepare(), preparationStatus: () => profilePreparation.status(), refreshManagedChats,
  openGoals: chat => { if (state.current !== chat.id) switchChat(chat.id); return openConversationGoals(); },
  openSide: (parent, title) => { const side = newChat({ title, folder: parent.folder, side: true, parent: parent.id }); Object.assign(side, { parentTitle: parent.title, provider: providerFor(parent), model: parent.model || null, effort: parent.effort || null }); openTarget({ kind: 'chat', id: side.id, title }, parent, true); save(); return side; },
  favorite: (chat, tab) => { const existing = favoriteFor(tab); if (existing) return existing.label; state.favorites.unshift({ id: crypto.randomUUID(), label: tab.title, target: tabToTarget(tab), chatId: chat.id, chatTitle: chat.title, folder: chat.folder || null, at: new Date().toISOString() }); renderTabs(); renderFavorites(); save(); return tab.title; },
  openSettings: pane => { const open = document.querySelector('.bw-settings'); if (open) open.querySelector(`nav [data-pane="${pane}"]`)?.click(); else openSettings(applySettings, { pane }); },
  showSidebar: () => { if (!root.classList.contains('bw-pages-open')) q('#bw-pages-toggle')?.click(); },
});
window.__barkdown = { prepareProfile: profilePreparation.prepare, addFavorites, pushBrowserTabs, preparationStatus: profilePreparation.status, openGoalView, attachImages,  state, controllers, openTarget, render, refreshLibrary, expandArchive: () => { ensurePages().archiveOpen = true; ensurePages().cloudArchiveOpen = true; renderSidebar(); }, addPage, pagePath, setFolder: folder => { const chat = currentChat(); chat.folder = folder; chat.sessions = {}; for (const c of controllers.values()) if (chat.tabs.some(t => t.id === c.tab.id)) c.navigate?.(); render(); }, openProject, openDirect, openPalette, createChat, switchChat };
