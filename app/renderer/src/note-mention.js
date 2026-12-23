// @ in the chat composer: a small picker of the current profile's notes (the Paper notes and local ones quick
// open lists). Picking one puts a token, `@[Note title]`, in the text and keeps which note it names beside the
// draft (chat.draftMentions). Backspace at the end of a token removes it whole. On send a mentioned note open in a
// tab first finishes saving (a few seconds at most), then the notes' saved text is read through main's
// profile-bound reads (barkpark:get with the note's paperOwner, docs:get) and goes to the provider in a fenced
// block (shared/note-mention.js); the transcript shows each token as a chip that opens the note. Only a token picked
// in this draft and still in it names a note: one typed by hand stays text, even where a pick of that label was
// deleted or when an earlier message used it (only a paste, drop or Undo that brings a deleted token back brings its
// note back). History Up brings back a message's text with its mention records (composer-history.js), so a recalled
// token still names its note. For a screen reader the picker works like quick open (quick-open.js): focus stays in
// the composer, which names the chosen row with aria-activedescendant, and a status region says each search's count,
// or that no note matches, once. When Paper notes could not be listed the picker never says "No note matches": it
// says the list may be missing notes and offers a Try again row, which asks the library once and shows only the
// newest answer, in an open picker, without moving the chosen row off the note the person is on.
import { esc, iconHtml, toast } from './ui.js';
import { createListAccess } from './quick-open.js';
import { state } from './state.js';
import { libraryScope } from './library-refresh.js';
import { placeMenu } from './menus.js';
import { composerDraft } from './composer-history.js';
import { docToMarkdown } from '../../shared/markdown.js';
import { MAX_NOTES, mentionToken, noteKey, parseMentions, keptMentions, mentionBefore, resolveMentions, uniqueLabel, normaliseMentions, settleMentionedNotes, unsavedMentionNotice } from '../../shared/note-mention.js';
const api = window.barkdown;
const ROWS = 8;
export const NO_NOTE_MATCHES = 'No note matches. Escape keeps the @.';
export const mentionSummary = count => count ? `${count} ${count === 1 ? 'note' : 'notes'}` : NO_NOTE_MATCHES;
let pickers = 0; // numbers each picker's ids
// How long a send waits for an open mentioned note to finish saving before it goes with the last saved text.
const SAVE_WAIT_MS = 4000;
// The mounted tab controllers (index.js owns them); a send asks the ones showing a mentioned note to finish saving.
let openPanes = () => [];
// The library refresh (library-refresh.js; index.js owns it): the picker's Try again joins a listing already in flight
// ({ join: true }), or asks once.
let refreshLibrary = null;
// Every attached picker's redraw. index.js calls `mentionLibraryLanded()` from the library refresh's render, the hook
// Pages and the account badge redraw from, so an open picker shows what any refresh listed.
const landedHooks = new Set();
// A picker that fails to redraw never breaks the refresh that Pages and the badge are waiting on.
export function mentionLibraryLanded() { for (const hook of landedHooks) { try { hook(); } catch (error) { console.warn('Mention picker redraw failed', error); } } }
export const provideOpenPanes = (list, { refresh } = {}) => { openPanes = list; if (refresh) refreshLibrary = refresh; };
export const PAPER_CHECKING = 'Checking Paper notes…';
export const PAPER_FAILED = 'Paper notes could not be listed, so some may be missing.';
export const PAPER_UNSURE = 'Paper notes could not be checked, so some may be missing.';
// What the picker can say about this profile's Paper notes: 'ready' (the list is the library's), 'failed' (the last
// listing failed: Pages says so too) or, for this picker only, 'checking' and 'unsure' (a Try again that threw: it may
// or may not have listed anything).
export function libraryPhase(check) {
  const mine = check && check.scope === libraryScope(state); // a check of another profile or library says nothing here
  if (mine && check.checking) return 'checking';
  if (mine && check.unsure) return 'unsure';
  return state.settings?.barkpark?.enabled && state.barkparkLibraryError ? 'failed' : 'ready';
}
export function mentionStatus(count, phase = 'ready') {
  const notes = count ? `${count} ${count === 1 ? 'note' : 'notes'}` : '';
  if (phase === 'checking') return notes ? `${notes}. ${PAPER_CHECKING}` : PAPER_CHECKING;
  if (phase === 'failed' || phase === 'unsure') return `${notes ? notes + '. ' : 'None of the listed notes match. '}${phase === 'failed' ? PAPER_FAILED : PAPER_UNSURE} ${notes ? 'Try again is the last row.' : 'Enter tries again; Escape keeps the @.'}`;
  return mentionSummary(count);
}
// "@" at the start or after white space/an opening bracket, then what is typed since (no brackets, no new line).
const TRIGGER = /(^|[\s([{])@([^\[\]@\r\n]{0,40})$/;

// What quick open lists for the current profile: Paper notes first, then local ones.
export function mentionCandidates(query) {
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  const all = [
    ...(state.barkparkDocs || []).map(d => ({ id: d.id, title: d.title || 'Untitled', source: 'barkpark', paperOwner: d.paperOwner || null })),
    ...(state.documents || []).map(d => ({ id: d.id, title: d.title || 'Untitled', source: 'local', paperOwner: null })),
  ].filter(d => typeof d.id === 'string' && d.id);
  const hits = all.filter(d => words.every(w => d.title.toLowerCase().includes(w)));
  const starts = d => words.length && d.title.toLowerCase().startsWith(words[0]) ? 0 : 1;
  return hits.sort((a, b) => starts(a) - starts(b)).slice(0, ROWS);
}

// The mentions earlier messages of this chat named: a newly picked note's label stays distinct from their chips.
const earlierMentions = chat => (chat?.messages || []).filter(m => m.role === 'user' && Array.isArray(m.mentions)).reverse().flatMap(m => m.mentions);
// The notes a text names, as the send will read them: only the tokens picked in this draft.
export const mentionsFor = (chat, text) => resolveMentions(text, chat?.draftMentions || []);

// A chat title from a first message: "@[Launch plan]" reads "@Launch plan".
export const plainMentions = text => String(text || '').replace(/(^|[\s([{])@\[([^\[\]\r\n]{1,120})\]/g, '$1@$2');

// A sent message: escaped text with each named token as a chip that opens its note. Never the note's text.
export function userTextHtml(message) {
  const text = String(message.text || ''), records = normaliseMentions(message.mentions);
  if (!records.length) return esc(text);
  let html = '', at = 0;
  for (const token of parseMentions(text)) {
    const note = records.find(r => r.label === token.label);
    if (!note) continue;
    html += esc(text.slice(at, token.start)) + `<button type="button" class="bw-mention" data-view-doc="${esc(note.id)}" data-doc-source="${esc(note.source)}"${note.paperOwner ? ` data-paper-owner="${esc(note.paperOwner)}"` : ''} title="Open ${esc(note.title)}">${iconHtml(note.source === 'barkpark' ? 'cloud' : 'file-text', 12)}${esc(token.label)}</button>`;
    at = token.end;
  }
  return html + esc(text.slice(at));
}

// Reads each mentioned note's saved text for a send, after any open tab of it has finished saving. Returns null when
// the profile or library changed meanwhile: the caller then sends nothing. A note that is gone or unreadable becomes
// { missing: true } and a toast says so; so does a note whose open edits could not be saved in time (it goes with
// its last saved text).
export async function readMentionedNotes(refs) {
  const scope = libraryScope(state);
  let unsaved = [];
  try { unsaved = await settleMentionedNotes(refs, [...openPanes()], { timeoutMs: SAVE_WAIT_MS }); } catch {}
  if (libraryScope(state) !== scope) return null;
  const read = async ref => {
    try {
      if (ref.source === 'barkpark') {
        const paper = await api.barkpark.get(ref.id, undefined, ref.paperOwner || null);
        const text = paper?.markdown ?? paper?.readingMarkdown;
        if (typeof text !== 'string') return { ...ref, missing: true };
        return { ...ref, title: paper.title || ref.title, text };
      }
      const doc = await api.docs.get(ref.id);
      if (!doc) return { ...ref, missing: true };
      return { ...ref, title: doc.title || ref.title, text: docToMarkdown(doc.content) };
    } catch { return { ...ref, missing: true }; }
  };
  const notes = [...await Promise.all(refs.slice(0, MAX_NOTES).map(read)), ...refs.slice(MAX_NOTES).map(ref => ({ ...ref, missing: true }))];
  if (libraryScope(state) !== scope) return null;
  const missing = notes.slice(0, MAX_NOTES).filter(n => n.missing);
  if (missing.length) toast(`${missing.map(n => `"${n.title}"`).join(', ')} ${missing.length === 1 ? 'is' : 'are'} not available; the message says so instead.`, 'error', 6000);
  const late = unsaved.filter(n => !missing.some(m => noteKey(m) === noteKey(n)));
  if (late.length) toast(unsavedMentionNotice(late), 'error', 8000);
  if (refs.length > MAX_NOTES) toast(`A message carries at most ${MAX_NOTES} notes; the first ${MAX_NOTES} were sent.`, 'error', 6000);
  return notes;
}

// The picker for one composer textarea. Its keydown runs before the composer's (history Up, Enter to send).
// The textarea keeps its own role (a multi-line message box, not a combobox) and focus; while the picker is open it
// names the chosen row with aria-activedescendant, so a screen reader reads each row as Up and Down move. A status
// region beside the menu, in the page while the picker is closed too, says once per search how many notes it lists,
// or that none matches; the arrows say nothing more.
export function attachMentionPicker(input, getChat, onChange) {
  const id = `bw-mention-${++pickers}`;
  const menu = document.createElement('div');
  menu.className = 'bw-menu bw-mention-menu'; menu.hidden = true;
  menu.innerHTML = `<h3 id="${id}-title">Mention a note</h3><div role="listbox" id="${id}-list" aria-labelledby="${id}-title"></div><p class="bw-menu-hint" hidden>${esc(NO_NOTE_MATCHES)}</p>`;
  // This picker's own Try again, for one library scope: `checking` ({ request }) while the library is asked, `unsure`
  // after one that threw. It outlives a close: a picker opened again while the library is asked says it is checking.
  let check = { scope: null, checking: null, unsure: false }, checks = 0;
  const list = menu.querySelector('[role="listbox"]'), hint = menu.querySelector('.bw-menu-hint');
  const status = document.createElement('p');
  status.className = 'bw-mention-status'; status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); status.setAttribute('aria-atomic', 'true');
  document.getElementById('app').append(menu, status);
  // Typing "@" says how many notes it lists: nothing else tells a screen reader the picker opened.
  const access = createListAccess({ input, list, status, summary: count => mentionStatus(count, libraryPhase(check)), sayEmptyQuery: true });
  let open = null; // { chat, scope, start, query, items, index }
  let dismissed = -1; // the "@" Escape closed, until the person types another
  // Picks of this draft whose token an edit removed, per chat: the draft keeps only the records it still shows a token
  // for. A paste, drop, Undo or Redo that adds a token back brings its pick back; hand typing never does, and neither
  // does such an edit elsewhere in a draft that already shows a hand-typed token: a label comes back only when the edit
  // made it appear more often than in the text before. Within one draft a label names exactly one note for the
  // draft's whole life, deleted picks included (pick numbers a second "Twin plan"), so what comes back is the note
  // whose token is on screen. The list belongs to one draft: when chat.draftMentions is replaced from outside (a send,
  // history, a restore, a load), it is forgotten, so a pick from another draft never comes back.
  const removed = new WeakMap(); // chat -> { draft: the draftMentions array it belongs to, list, value: the text it last saw }
  const RESTORES = /^(insertFromPaste|insertFromDrop|historyUndo|historyRedo)$/;
  let before = null; // the text just before this edit, when the browser says (beforeinput)
  const own = chat => { const entry = removed.get(chat); return entry && entry.draft === chat.draftMentions ? entry.list : []; };
  const count = (text, label) => parseMentions(text).filter(t => t.label === label).length;
  const sameRecord = (a, b) => noteKey(a) === noteKey(b) && a.label === b.label;
  const remember = records => records.filter((r, n) => records.findIndex(x => sameRecord(x, r)) === n);
  function noteBefore() { before = input.value; }
  function prune(e) {
    const chat = getChat(), prior = before;
    before = null;
    if (!chat) return;
    const entry = removed.get(chat), now = chat.draftMentions || [], gone = own(chat);
    const was = prior ?? (entry && entry.draft === chat.draftMentions ? entry.value : '');
    const back = RESTORES.test(e?.inputType || '') ? gone.filter(r => !now.some(n => n.label === r.label) && count(input.value, r.label) > count(was, r.label)) : [];
    const kept = keptMentions(input.value, [...now, ...back]);
    if (kept.length !== now.length || back.length) chat.draftMentions = kept;
    removed.set(chat, { draft: chat.draftMentions, list: remember([...gone, ...now].filter(r => !kept.some(k => sameRecord(k, r)))), value: input.value });
  }
  // A closed picker forgets an unsure answer (the next @ reads the library as it is then); an asked library stays asked.
  const close = () => { menu.hidden = true; open = null; check.unsure = false; input.removeAttribute('aria-expanded'); access.reset(); };
  const owned = () => open && getChat() === open.chat && libraryScope(state) === open.scope;
  function trigger() {
    if (input.selectionStart !== input.selectionEnd) return null;
    const before = input.value.slice(0, input.selectionStart), m = TRIGGER.exec(before);
    return m ? { start: before.length - m[2].length - 1, query: m[2] } : null;
  }
  // The rows: the notes, then, while Paper notes are in doubt, one row that tries again (or says it is checking).
  const rowCount = () => open.items.length + (open.phase === 'ready' || !refreshLibrary ? 0 : 1);
  function draw() {
    const { items, index, phase } = open;
    const action = rowCount() > items.length ? `<button type="button" role="option" class="bw-mention-retry" id="${id}-option-retry" data-pick="${items.length}" aria-selected="${index === items.length}"${phase === 'checking' ? ' aria-disabled="true"' : ''}>${iconHtml(phase === 'checking' ? 'loader' : 'rotate-cw', 13)}<span>${phase === 'checking' ? esc(PAPER_CHECKING) : 'Try listing Paper notes again'}</span></button>` : '';
    list.innerHTML = items.map((d, n) => `<button type="button" role="option" id="${id}-option-${n}" data-pick="${n}" aria-selected="${n === index}">${iconHtml(d.source === 'barkpark' ? 'cloud' : 'file-text', 13)}<span>${esc(d.title)}</span><small>${d.source === 'barkpark' ? 'Paper' : 'Local'}</small></button>`).join('') + action;
    // The visible sentence matches what a screen reader hears; a doubtful list never says "No note matches".
    hint.textContent = phase === 'failed' ? PAPER_FAILED : phase === 'unsure' ? PAPER_UNSURE : NO_NOTE_MATCHES;
    hint.title = phase === 'failed' ? String(state.barkparkLibraryError || '') : '';
    hint.hidden = phase === 'checking' || (phase === 'ready' && items.length > 0);
    menu.hidden = false; input.setAttribute('aria-expanded', 'true');
    access.select(index);
    access.painted(items.length, `${open.query}\u0001${phase}`);
    // Above the composer, at its left edge where the text starts (placeMenu would align a wide composer's right edge).
    placeMenu(menu, input, { side: 'above' });
    const box = input.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(box.left, innerWidth - menu.offsetWidth - 8)) + 'px';
  }
  function update() {
    const found = trigger(), chat = getChat();
    if (!found || !chat || found.start === dismissed) { if (!found) dismissed = -1; close(); return; }
    const items = mentionCandidates(found.query);
    // A space typed after a query that matches nothing ends the mention: it was an ordinary "@".
    if (!items.length && /\s$/.test(found.query)) { close(); return; }
    const same = open && open.start === found.start && open.chat === chat;
    // The chosen row follows its note when the list changes under it (a new search or a library answer): the
    // person's place in the list is never moved to another note. On the Try again row it stays there while it shows
    // and the query is unchanged; a new query starts at its first row.
    const prior = same ? open.index : 0, onAction = same && prior >= open.items.length && open.query === found.query;
    const was = same && !onAction ? open.items[prior] : null, kept = was ? items.findIndex(d => noteKey(d) === noteKey(was)) : -1;
    open = { chat, scope: libraryScope(state), start: found.start, query: found.query, items, phase: libraryPhase(check), index: 0 };
    const rows = rowCount();
    open.index = kept >= 0 ? kept : onAction ? (rows > items.length ? items.length : 0) : was ? Math.min(prior, Math.max(0, rows - 1)) : 0;
    draw();
  }
  // Any library refresh landed (Pages, sync, the badge, another picker): an open picker shows the library as it is now.
  // A picker that is asking says nothing until its own answer settles (one message); a closed one draws nothing.
  function landed() {
    if (!open || menu.hidden || libraryPhase(check) === 'checking') return;
    if (!owned()) { close(); return; }
    if (check.unsure) check = { ...check, unsure: false }; // a refresh that finished answers what the throw left open
    update();
  }
  landedHooks.add(landed);
  // Try again: joins the listing already in flight, or asks the library once (a second Enter while it is asked does
  // nothing), then shows the newest refresh's answer (library-refresh.js waits for a refresh that superseded it) in the
  // picker that asked, if it is still open on the same chat and library. The answer never moves focus.
  async function retry() {
    if (!owned() || libraryPhase(check) === 'checking' || !refreshLibrary) return;
    const ask = { request: ++checks };
    check = { scope: open.scope, checking: ask, unsure: false };
    update();
    let answer;
    try { answer = await refreshLibrary({ join: true }); } catch { answer = { status: 'unknown' }; }
    if (ask.request !== checks) return; // an older Try again's late answer never replaces a newer one
    const unsure = answer?.status === 'unknown';
    check = { scope: check.scope, checking: null, unsure };
    // A closed picker (Escape, focus elsewhere, its composer gone) draws and says nothing; one now on another chat or
    // library closes.
    if (!owned()) { if (open) close(); return; }
    // A refresh that threw may have listed the notes or not: the picker says it could not check, never "No note
    // matches" or a count as if the list were whole.
    update();
  }
  function pick(n) {
    if (!owned()) { close(); return; }
    if (n === open.items.length && rowCount() > n) { retry(); return; }
    const note = open.items[n], chat = open.chat;
    if (!note) return;
    const end = input.selectionStart, keep = composerDraft(chat) + '\n' + input.value;
    const records = (chat.draftMentions || []).filter(r => keep.includes(mentionToken(r.label)) && noteKey(r) !== noteKey(note));
    const list = remember([...own(chat), ...(chat.draftMentions || []).filter(r => !records.includes(r))]);
    // Deleted picks keep their labels: a second note titled alike is numbered, never handed the first one's label.
    const label = uniqueLabel(note.title, note, [...records, ...list, ...earlierMentions(chat)]);
    const token = mentionToken(label) + ' ';
    input.setRangeText(token, open.start, end, 'end');
    chat.draftMentions = [...records, { label, title: note.title, id: note.id, source: note.source, paperOwner: note.paperOwner }];
    removed.set(chat, { draft: chat.draftMentions, list, value: input.value }); // still this draft
    close();
    input.dispatchEvent(new Event('input', { bubbles: true }));
    onChange?.();
  }
  function keydown(e) {
    if (e.isComposing || e.keyCode === 229) return;
    if (open && !menu.hidden) {
      if (!owned()) { close(); return; }
      const count = rowCount();
      if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && count) { e.preventDefault(); e.stopImmediatePropagation(); open.index = (open.index + (e.key === 'ArrowDown' ? 1 : -1) + count) % count; access.select(open.index); return; }
      // Tab on the Try again row is an ordinary Tab: it leaves the message box (the picker closes on blur).
      if ((e.key === 'Enter' || (e.key === 'Tab' && open.index < open.items.length)) && !e.shiftKey && count) { e.preventDefault(); e.stopImmediatePropagation(); pick(open.index); return; }
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); dismissed = open.start; close(); return; }
      // Enter on "No note matches" only closes the picker: the draft stays, nothing is sent. With Paper notes in doubt
      // there is always a row: Enter on it tries again.
      if (e.key === 'Enter' && !e.shiftKey && !count) { e.preventDefault(); e.stopImmediatePropagation(); dismissed = open.start; close(); return; }
    }
    if (e.key === 'Backspace' && !e.altKey && !e.metaKey && !e.ctrlKey && input.selectionStart === input.selectionEnd) {
      const token = mentionBefore(input.value, input.selectionStart), chat = getChat();
      if (token && mentionsFor(chat, mentionToken(token.label)).length) {
        e.preventDefault(); e.stopImmediatePropagation();
        input.setRangeText('', token.start, token.end, 'end');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }
  }
  menu.addEventListener('pointerdown', e => { const b = e.target.closest('[data-pick]'); e.preventDefault(); if (b) pick(Number(b.dataset.pick)); });
  input.addEventListener('keydown', keydown);
  input.addEventListener('beforeinput', noteBefore);
  input.addEventListener('input', prune);
  input.addEventListener('input', update);
  input.addEventListener('click', update);
  input.addEventListener('blur', close);
  return { close, destroy() { close(); landedHooks.delete(landed); input.removeEventListener('keydown', keydown); input.removeEventListener('beforeinput', noteBefore); input.removeEventListener('input', prune); input.removeEventListener('input', update); input.removeEventListener('click', update); input.removeEventListener('blur', close); menu.remove(); status.remove(); for (const name of ['aria-autocomplete', 'aria-controls', 'aria-activedescendant', 'aria-expanded']) input.removeAttribute(name); } };
}
