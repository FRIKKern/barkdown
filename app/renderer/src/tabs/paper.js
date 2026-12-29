import { agentPresence } from '../agent-presence.js';
import { renderAgentUndo } from '../agent-undo.js';
// Barkpark paper work tab: hosts Barkpark's own <bp-paper-canvas> (vendored bundle) over a real paper.
// Edits leave the canvas as bp-canvas-ops batches; each batch is applied through the fenced ops endpoint
// with the paper's revision, acknowledged on success, and the server echo is fed back so minted ids land.
import { el, esc, iconHtml, relativeTime, toast, errorCode, errorMessage, inlineMarkdownHtml } from '../ui.js';
import { state } from '../state.js';
import { askConfirm } from '../dialogs.js';
import { htmlToBlocks, blocksToMarkdown, forEditor, fromEditor, codeById, codeAfter, otherCode, blocksAfter } from '../../../shared/portabledoc.js';
import { normaliseOps, reinsertMoves } from '../../../shared/ops.js';
import { ensureCanvasBundle } from '../canvas-bundle.js';
import { focusPaperCanvas } from '../canvas-focus.js';
import { exportButton } from '../note-export-menu.js';
import { noteOutline } from '../note-outline.js';
import { asksIn, asStored } from '../../../shared/live-blocks.js';
import { arrived, canStandStill, checksNothing, checksProof, conflictBox, deletedBox, fitOps, hasOwnTitle, lostWords, sameNote, createKnownBlocks, putBack, sameWords, storedOf, uncheckedWords } from '../paper-conflict.js';
import { createSavePace } from '../save-pace.js';
import { createPaperLinks } from '../paper-links.js';
import { syncConflictCard, drawSyncWaiting } from '../sync-conflict.js';
import { paperId } from '../sync-follow.js';

const api = window.barkdown;
// What a kept draft can hold that cannot be put back into the note (paper-conflict.js `putBack`), in the person's words.
const NOT_BACK = { title: 'the title', files: 'a list of files', value: 'a picture or a reference', content: 'text in a box' };

// The Paper tabs that are open in this window, with the note each shows: words one of them waits with are not left behind.
const openTabs = new Map();
// The notes that have told, in this window, that their library does not check what a save was made on.
const toldUnchecked = new Set();
const byId = blocks => new Map((blocks || []).filter(block => block?.id).map(block => [block.id, block]));
const WAIT_MS = 2000, HOLD_MS = 2500, WATCH_MS = 500;

export function mountPaper(tab, host, ctx) {
  const pane = el(`<div class="bw-pane bw-doc-pane bw-paper-pane"><div class="bw-path" id="path"></div><div class="bw-current-pane" id="current"><div class="bw-document bw-paper-document"><div class="bw-kicker"><span id="kicker">Barkpark / Paper</span><span class="bw-doc-meta" id="meta"></span><span class="bw-save-state" id="save-state"></span></div><textarea class="bw-doc-title" id="title" rows="1" aria-label="Paper title" placeholder="Untitled"></textarea><div id="banner"></div><div id="other-code"></div><div id="agent-edit"></div><div id="proposals"></div><div id="sync-conflict"></div><div id="conflict"></div><div class="bw-find" id="find" hidden><input id="find-q" type="text" placeholder="Find" aria-label="Find in paper"><span class="bw-find-count" id="find-count"></span><button type="button" class="bw-btn" id="find-prev" title="Previous (Shift+Enter)" aria-label="Previous match">↑</button><button type="button" class="bw-btn" id="find-next" title="Next (Enter)" aria-label="Next match">↓</button><input id="find-r" type="text" placeholder="Replace with" aria-label="Replace with"><button type="button" class="bw-btn" id="find-replace">Replace</button><button type="button" class="bw-btn" id="find-replace-all">All</button><button type="button" class="bw-btn" id="find-close" title="Close (Esc)" aria-label="Close find">×</button></div><div class="bw-unchecked" id="unchecked" role="status"></div><div class="bp-paper-host" id="canvas-host"></div><div class="bw-doc-links" id="links"></div><div class="bw-doc-state" id="state"></div></div></div></div>`);
  host.appendChild(pane);
  const q = s => pane.querySelector(s);
  // The receipt shares the existing metadata line; its arrival must not move
  // the editor while a person reads, selects text or takes over an agent edit.
  q('.bw-kicker').insertBefore(q('#agent-edit'), q('#save-state'));
  const presence = agentPresence(pane, () => q('.ProseMirror'), q('#current'));
  let refreshing = false, pendingRefresh = null;
  const updateUndo = () => renderAgentUndo(q('#agent-edit'), 'bp:' + slug(), rev, async () => { if (hasUnsavedWork()) throw new Error('Finish saving your edit before Undo.'); presence.stop(); await api.docs.undoAgentEdit('bp:' + slug(), q('#agent-edit').dataset.editId, paper?.binding); await controller.refresh(); ctx.libraryChanged(); }, paper?.binding);
  let paper = null;
  // True while a marker for words this tab could not save was written by this tab (a failed save, or a refused quit).
  // When the person settles that conflict by taking the library's text or discarding, the marker goes with it, or
  // every later open would offer back words they chose to throw away.
  let markedHere = false;
  let deletionPending = false, deleted = false;
  // A cloud sync removed this note here (P4, #7): editing stops while its unsaved words are kept (removedBySync).
  let removedBySync = false, removing = false;
  let canvas = null;
  let positionReady = false, positionIntent = 0, cancelPositionRestore = () => {};
  const scroller = q('#current');
  // Loading layout is not a reading position. Explicit scrolling takes over
  // restoration, including a deliberate return to the top.
  const takePosition = () => { positionIntent++; positionReady = true; cancelPositionRestore(); };
  const positionEvents = ['wheel', 'touchstart', 'pointerdown', 'keydown', 'beforeinput'];
  for (const event of positionEvents) scroller.addEventListener(event, takePosition, { passive: true });
  const outline = noteOutline(pane, scroller, { isOpen: () => Boolean(tab.outlineOpen), setOpen: open => { tab.outlineOpen = open; ctx.tabChanged(tab); }, title: () => q('#title').value, takePosition });
  let rev = null;
  const lastAcked = createKnownBlocks();
  let destroyed = false;
  let saving = 0;
  let loadGeneration = 0;
  let mountedPath = [...tab.path];
  let mountedSource = tab.source;
  let inputVersion = 0;
  let preparationLock = null, quitLock = null;
  const recoverySession = crypto.randomUUID(), composing = new Set();
  openTabs.set(recoverySession, () => slug());
  pane.addEventListener('compositionstart', event => { composing.add(event.target); inputVersion++; }, true);
  pane.addEventListener('compositionend', event => { composing.delete(event.target); inputVersion++; }, true);
  pane.addEventListener('input', () => { inputVersion++; }, true);
  let titleDirty = false;
  let titleSaving = false;
  let pendingRetry = null;
  let latestSeq = null;
  // The library holds words the editor does not show yet.
  let mergeAfterSave = false;
  // A save had no proof to go with, also when the last read here did: the note is read again before the next try.
  let readFirst = false;
  // A save on a read without a proof was refused, and the note was as this tab knew it: this Barkpark does check it.
  let proofNeeded = false;
  // Blocks the person has written in and someone else deleted, by id: their words stand on the screen and nowhere else, and are
  // kept out of what is saved, so that the rest is saved as always (paper-conflict.js `fitOps`). `back`: the ones on their way back in.
  const gone = new Set(), back = new Set();
  // Blocks this tab moved on a Barkpark without `move-block`: taken out and put in again under an id of its own. Until the editor
  // shows the note with that id it still says the old one, and what it says is read with the new. Old id to new.
  const renamed = new Map();
  const idNow = id => renamed.get(id) ?? id;
  const withIds = blocks => (renamed.size ? blocks.map(block => (renamed.has(block?.id) ? { ...block, id: idNow(block.id) } : block)) : blocks);
  const opsWithIds = ops => ops.map(op => {
    const out = { ...op };
    for (const key of ['id', 'afterId', 'after']) if (renamed.has(op[key])) out[key] = idNow(op[key]);
    if (op.block) [out.block] = withIds([op.block]);
    return out;
  });
  // How often the library has been busy or away in a row, for the time to the next try.
  let busy = 0;
  const pace = createSavePace({ hurry: () => destroyed || quitLock });
  // What the words in the editor were written on, kept with them (main/paper-unsaved.js): the note as this tab knows it is saved.
  const writtenOn = () => ({ blocks: lastAcked.held, title: paper.title ?? null });
  // One rule for every way words can stand on the screen without being known to be saved: what has waited for two seconds is
  // held on disk (main/paper-unsaved.js), whatever it waits for, and held anew as the person writes on. A save that was
  // refused, and Markdown source, which is sent only when the person leaves it, are held at once. README.md lists the ways.
  // `held`: the words there now. `waiting`: since when something has not been saved.
  // The time is one that never goes back.
  let held = null, heldAt = -Infinity, waiting = null, watching = null, sourceKept = null;
  const inSource = () => canvas?._mode === 'source';
  const waits = () => Boolean(composing.size || saving || titleDirty || pendingRetry || gone.size || canvas?.hasPendingChanges?.());
  function watch() {
    if (destroyed) return;
    if (inSource() && held === null && canvas.hasPendingChanges?.()) holdWords();
    watching ??= setInterval(() => {
      if (destroyed) return stopWatching();
      if (!waits()) { stopWatching(); return letGoOfWords(); } // all of it is saved, or written and taken out again
      const now = performance.now(); waiting ??= now;
      if (now - waiting >= WAIT_MS && now - heldAt >= HOLD_MS) holdWords();
    }, WATCH_MS);
  }
  const stopWatching = () => { clearInterval(watching); watching = null; waiting = null; };
  for (const event of ['input', 'keydown', 'paste', 'drop']) pane.addEventListener(event, () => watch());
  function holdWords() {
    if (destroyed || preparationLock || deletionPending || !canvas) return; // the profile, or the deletion, keeps its own copy
    heldAt = performance.now();
    try {
      const draft = recoveryDraft(), next = wordsOf(draft);
      if (next !== held) putHeld(draft, next);
    } catch {} // a word being composed: at the next turn
    watch();
  }
  function putHeld(draft, next, on = writtenOn()) {
    held = next;
    Promise.resolve(api.paperDrafts.hold?.({ id: slug(), paperOwner: tab.paperOwner || null, draft, ...on })).catch(error => { if (held === next) held = null; console.warn('Paper draft:', error); });
  }
  // They are saved, kept as a draft, or given up. `kept`: that draft; only what is written after it is held then.
  function letGoOfWords(kept = null) {
    const any = held !== null; held = kept; heldAt = -Infinity;
    if (any) Promise.resolve(api.paperDrafts.letGo?.({ sessionId: recoverySession })).catch(() => {});
  }
  // The person leaves Markdown source, and the editor reads it into the note. What it could not read, or left out, is on no
  // screen after that, and no save brings it: the source is kept as it was written.
  function watchSource(editor) {
    const leave = editor._exitSourceMode;
    if (typeof leave !== 'function') return;
    editor._exitSourceMode = function (...args) {
      const written = this._mode === 'source' ? this._sourceEl?.value : null, changed = written != null && written !== this._sourceOriginalMd;
      let draft = null, on = null; if (changed) try { draft = sourceDraft(written); on = writtenOn(); } catch {}
      let failed = null, answer; try { answer = leave.apply(this, args); } catch (error) { failed = error; this._mode = 'rich'; }
      if (changed && draft) {
        let left; try { left = this.recoverySnapshot?.().blocks; } catch {}
        if (failed || !Array.isArray(left) || lostWords(written, left)) sourceKept = keepSource(draft, on);
      } else if (failed) throw failed;
      return answer;
    };
  }
  async function keepSource(draft, on) {
    try {
      const { key } = await api.paperDrafts.retain(paper.recoveryToken, draft); if (!key) return;
      await api.paperDrafts.markUnsaved({ id: slug(), paperOwner: tab.paperOwner || null, key, ...on });
      if (!destroyed) toast('Some of the Markdown source could not be read into the note. The source is kept, as you wrote it, in Retained drafts.', 'error', 15000, { label: 'View retained drafts', run: () => ctx.openRetainedDrafts?.() });
    } catch (error) { console.warn('Paper draft:', error); }
  }
  let navigationMismatch = false;
  const slug = () => mountedPath.at(-1);
  const hasUnsavedContent = () => Boolean(composing.size || deletionPending || saving || titleDirty || pendingRetry || gone.size || canvas?.hasPendingChanges?.());
  const hasUnsavedWork = () => Boolean(preparationLock || quitLock || hasUnsavedContent());
  const currentConnection = () => state.settings?.barkpark?.connectionIdentity;
  const connectionChanged = () => navigationMismatch || Boolean(paper?.connectionIdentity && paper.connectionIdentity !== currentConnection());
  const writesOn = () => Boolean(state.settings?.barkpark?.writes) && !connectionChanged() && !deletionPending && !deleted && !removedBySync;
  const writeUnavailable = () => connectionChanged() ? 'Restore this Paper’s original connection to use this action.' : 'Barkpark writes are off';

  // Send what is still pending and wait, at most timeoutMs, for it to arrive. True when nothing is left unsaved.
  // Quit settlement and a send that mentions this note both use it; neither retries a failed save here.
  // Flushing Markdown source mode turns the note back to the Paper view, so with keepSourceMode (a send) source
  // text is left as it is, unsaved, and only a save already under way is waited for.
  async function finishSaving({ timeoutMs = 6000, keepSourceMode = false } = {}) {
    if (destroyed) return false;
    if (!canvas || !paper) return true;
    const holdSource = keepSourceMode && canvas._mode === 'source';
    try { if (!holdSource && canvas.hasPendingChanges?.() && !pendingRetry && writesOn()) canvas.flushPendingChanges(); } catch {}
    const started = Date.now();
    while ((saving || !holdSource && canvas?.hasPendingChanges?.() && !pendingRetry) && Date.now() - started < timeoutMs) await new Promise(resolve => setTimeout(resolve, 50));
    return !destroyed && !hasUnsavedContent();
  }

  // Markdown source as it was written. It is never read on its way to disk: that can fail, or take for ever.
  const sourceDraft = source => ({ sessionId: recoverySession, inputVersion, baseRevision: rev, title: q('#title').value, snapshot: { mode: 'markdown', raw_source: source, blocks: [], unread: true } });
  function recoveryDraft({ requireToken = true } = {}) {
    if (destroyed || !canvas || !paper || requireToken && !paper.recoveryToken) throw new Error('Paper recovery is unavailable. Keep the editor open.');
    if (composing.size) throw new Error('Finish composing text before preparing this profile.');
    if (inSource() && canvas._sourceEl) return sourceDraft(canvas._sourceEl.value);
    let snapshot = canvas.recoverySnapshot?.();
    // Flushing the full canvas exits source mode. Retain its exact source text;
    // rich node controls can instead commit their settled debounce in place.
    if (snapshot?.mode === 'rich') {
      canvas.querySelectorAll('[data-bp-type]').forEach(node => node.dispatchEvent(new CustomEvent('bp-flush-node')));
      snapshot = canvas.recoverySnapshot?.();
    }
    if (!snapshot || snapshot.serialization_error || !Array.isArray(snapshot.blocks)) throw new Error('Paper recovery serialization failed. Keep the editor open.');
    return { sessionId: recoverySession, inputVersion, baseRevision: rev, title: q('#title').value, snapshot };
  }
  // To tell whether a draft is still what stands in the editor.
  const wordsOf = ({ snapshot, ...draft }) => JSON.stringify([draft, snapshot]);
  // The same words are kept once, however often they are refused.
  let lastKept = null;
  async function retainRecovery() {
    const draft = recoveryDraft(), token = paper.recoveryToken, editor = canvas, generation = loadGeneration;
    // Compare the live projection too: toolbar/node transactions may not emit a
    // DOM input event. The receipt never clears dirty state or says Saved.
    const fingerprint = wordsOf(draft), owner = tab.paperOwner, profile = state.profileId;
    const same = JSON.stringify([token, draft.title, draft.snapshot]);
    const before = held, on = writtenOn(), again = lastKept?.same === same ? lastKept : null;
    const receipt = again ? again.receipt : await api.paperDrafts.retain(token, draft);
    lastKept = receipt?.key ? again ?? { same, receipt, draft } : null;
    // What is held for this tab is an earlier state of these words: it becomes the draft just kept, or the next window would
    // make a second, older one of it. Not if more was held, or it was let go, while the draft was on its way.
    if (lastKept && held !== null && held === before && held !== fingerprint && !destroyed && !preparationLock && !deletionPending && editor === canvas && generation === loadGeneration) putHeld(lastKept.draft, fingerprint, on);
    const assertCurrent = () => {
      if (destroyed || editor !== canvas || generation !== loadGeneration || paper?.recoveryToken !== token || owner !== tab.paperOwner || profile !== state.profileId) return false;
      try { return fingerprint === wordsOf(recoveryDraft()); } catch { return false; }
    };
    return { ...receipt, words: fingerprint, current: assertCurrent(), assertCurrent };
  }
  async function freezeRecovery({ retain = (token, draft) => api.paperDrafts.retain(token, draft) } = {}) {
    if (quitLock) throw new Error('This note is settling for quit. Try preparation after quit is cancelled.');
    if (preparationLock) throw new Error('This Paper is already frozen for preparation.');
    // A tab showing a deleted note holds no editor and no words to keep: its snapshot is already retained
    // by the deletion. It must not stop the profile from being prepared (an export, the Paper switch).
    if (deleted && !canvas) {
      const lock = {}; preparationLock = lock;
      const release = () => { if (preparationLock !== lock) throw new Error('Paper preparation freeze ownership changed.'); preparationLock = null; };
      return Object.freeze({ profileId: state.profileId, sessionId: recoverySession, draftKeys: Object.freeze([]), assertCurrent: () => !destroyed && deleted && !canvas && preparationLock === lock, release });
    }
    // Inspect composition before inert removes focus. Never make composition
    // disappear merely to obtain a serializable recovery projection.
    const draft = recoveryDraft(), fingerprint = wordsOf(draft);
    const token = paper.recoveryToken, editor = canvas, generation = loadGeneration;
    const priorInert = pane.inert, lock = {};
    preparationLock = lock; pane.inert = true;
    renderEditState();
    const release = () => {
      if (preparationLock !== lock) throw new Error('Paper preparation freeze ownership changed.');
      preparationLock = null; pane.inert = priorInert;
      if (held !== null) held = ''; // main can have put the kept draft in its place: what stands here is held anew
      renderEditState();
    };
    const assertCurrent = () => {
      if (destroyed || preparationLock !== lock || !pane.inert || canvas !== editor || generation !== loadGeneration || paper?.recoveryToken !== token) return false;
      try { return fingerprint === wordsOf(recoveryDraft()); } catch { return false; }
    };
    lock.assertCurrent = assertCurrent;
    try {
      const receipt = retain ? await retain(token, draft, writtenOn()) : { profileId: state.profileId };
      if (!assertCurrent()) throw new Error('Paper changed during preparation. Its earlier recovery copy is retained; capture again.');
      lock.receipt = receipt; lock.draft = draft;
      return Object.freeze({ profileId: receipt.profileId, sessionId: recoverySession,
        draftKeys: Object.freeze(receipt.key ? [receipt.key] : []), assertCurrent, release });
    } catch (error) { release(); throw error; }
  }

  // Find and replace: Ctrl+F / Ctrl+H inside the pane open the bar; the canvas paints the matches and
  // does the replacing (one transaction per replace-all, so undo is one step and the save is one batch).
  const findBar = q('#find');
  const findCountEl = q('#find-count');
  const syncFind = st => { const s = st || canvas?.findState?.() || { count: 0, index: -1 }; findCountEl.textContent = s.count ? `${s.index + 1} of ${s.count}` : (q('#find-q').value ? 'No matches' : ''); findCountEl.dataset.empty = s.count ? '' : 'true'; };
  const openFind = replaceToo => { findBar.hidden = false; findBar.dataset.replace = replaceToo ? 'true' : ''; const sel = String(window.getSelection?.() || '').trim(); if (sel && !sel.includes('\n')) q('#find-q').value = sel; q('#find-q').focus(); q('#find-q').select(); syncFind(canvas?.findSet?.(q('#find-q').value)); };
  const closeFind = () => { findBar.hidden = true; canvas?.findClear?.(); q('#find-count').textContent = ''; focusPaperCanvas(canvas); };
  q('#find-q').addEventListener('input', () => syncFind(canvas?.findSet?.(q('#find-q').value)));
  q('#find-q').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); syncFind(e.shiftKey ? canvas?.findPrev?.() : canvas?.findNext?.()); } if (e.key === 'Escape') { e.preventDefault(); closeFind(); } });
  q('#find-r').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); syncFind(e.ctrlKey || e.metaKey ? canvas?.replaceAll?.(q('#find-r').value) : canvas?.replaceCurrent?.(q('#find-r').value)); } if (e.key === 'Escape') { e.preventDefault(); closeFind(); } });
  q('#find-prev').onclick = () => syncFind(canvas?.findPrev?.());
  q('#find-next').onclick = () => syncFind(canvas?.findNext?.());
  q('#find-replace').onclick = () => { if (!writesOn()) return toast(writeUnavailable(), 'error'); syncFind(canvas?.replaceCurrent?.(q('#find-r').value)); };
  q('#find-replace-all').onclick = () => { if (!writesOn()) return toast(writeUnavailable(), 'error'); const r = canvas?.replaceAll?.(q('#find-r').value); syncFind(r); if (r?.replaced) toast(`Replaced ${r.replaced}`); };
  q('#find-close').onclick = closeFind;
  pane.addEventListener('keydown', e => {
    const key = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (key === 'f' || key === 'h')) { e.preventDefault(); e.stopPropagation(); openFind(key === 'h'); }
    else if (e.key === 'Escape' && !findBar.hidden) { e.preventDefault(); e.stopPropagation(); closeFind(); }
  }, true);

  // "Saved" is only said when nothing on the screen waits for a choice.
  const saidSaved = () => (gone.size ? setSaveState('Conflict', 'error') : setSaveState('Saved · rev ' + rev, 'saved'));
  function setSaveState(text, kind = '') { q('#save-state').textContent = text; q('#save-state').dataset.kind = kind; }
  function themeAttr() { const t = document.documentElement.dataset.theme; return t || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'); }

  async function fetchPaper() { return api.barkpark.get(slug(), paper?.binding, tab.paperOwner || null); }

  function replayRefresh() {
    if (!pendingRefresh || refreshing || removing) return;
    const { changedId, checkRemoval } = pendingRefresh;
    pendingRefresh = null;
    void controller.refresh(changedId, { checkRemoval });
  }

  function renderMeta(opened = false) {
    updateUndo();
    if (!paper) return;
    renderOtherCode();
    const crumbs = ctx.pagePath ? ctx.pagePath(slug(), 'barkpark', tab.paperOwner) : [];
    q('#kicker').textContent = crumbs.length > 1 ? crumbs.join(' / ') : '';
    renderEditState();
    renderUnchecked(opened);
  }
  // A quiet line, once for each draft, while it can be written in and the library does not check. It comes only when the note is
  // opened or writing is turned on (`opened`), and leaves its place empty when it goes, so that the text never moves under someone
  // who writes. It stands until the tab leaves the note, or the library turns out to check after all. A screen reader says it when it is done with what it is saying.
  let uncheckedHere = null;
  function renderUnchecked(opened) {
    const line = q('#unchecked'), note = JSON.stringify([paper.connectionIdentity || tab.paperOwner || null, slug()]), stands = uncheckedHere === note;
    // A read that failed on the way has no proof either, and changes nothing here.
    const may = canvas && writesOn() && !proofNeeded && canStandStill(paper) && (checksNothing(paper) || (stands && line.textContent && !checksProof(paper.view)));
    if (may && opened && !stands && !toldUnchecked.has(note)) { toldUnchecked.add(note); uncheckedHere = note; }
    const words = may && uncheckedHere === note ? line.textContent || uncheckedWords(paper) : '';
    line.style.minHeight = opened || words ? '' : line.style.minHeight || (line.offsetHeight ? line.offsetHeight + 14 + 'px' : '');
    if (line.textContent !== words) line.textContent = words;
  }
  function renderEditState() {
    if (!paper) return;
    q('#meta').textContent = `${preparationLock || pane.closest('[inert]') ? 'Editing paused' : connectionChanged() ? 'Original connection required' : writesOn() ? 'Editing live' : 'Read-only'} · edited ${relativeTime(paper.updatedAt)}${paper.draft && paper.paperOrigin?.kind !== 'local' ? ' · draft' : ''}${paper.blocks ? '' : ' · HTML body'}`;
  }

  // Barkpark derives a paper's title from its first heading, so when the document opens with one the
  // heading is the title row (Notion's model) and the separate input would only duplicate it.
  function syncTitleRow() {
    const first = canvas?._editor?.state?.doc?.firstChild;
    const headed = first ? first.type.name === 'heading' : /^heading$|^h[1-6]$/.test(canvas?.blocks?.[0]?.type || '');
    q('#title').hidden = Boolean(headed);
    q('#canvas-host').classList.toggle('bp-paper-host--titled', Boolean(headed));
  }

  // Code saved beside the code a block shows: here to read and copy, until the editor can show both.
  let codeShown = '', codeSeen = new Map(), codeRead = null;
  // Every code block of this note as it was last read or saved here, by id: one that is cut and pasted again gets its other code back.
  function codeBlocks() {
    if (codeRead !== lastAcked.blocks) for (const [id, block] of codeById(codeRead = lastAcked.blocks)) codeSeen.set(id, block);
    return [...codeSeen.values()];
  }
  function renderOtherCode() {
    codeBlocks();
    const others = otherCode(paper?.blocks, canvas?.blocks, codeSeen), key = JSON.stringify(others), host = q('#other-code');
    if (key === codeShown) return;
    codeShown = key; host.innerHTML = '';
    for (const { at, words } of others) {
      const node = el(`<div class="bw-conflict"><strong>Code block ${at} has another version of its code.</strong> The note shows one. This one is saved with it and stays there.<pre class="bw-other-code" tabindex="0" role="region" aria-label="Another version of the code in code block ${at}"></pre><button data-act="copy-code">Copy</button><span role="status"></span></div>`);
      node.querySelector('pre').textContent = words; // not through HTML, which drops a first empty line
      node.querySelector('button').onclick = async () => { let said = 'Copied.'; try { await navigator.clipboard.writeText(words); } catch { said = 'Could not copy. Select the code above instead.'; } node.querySelector('[role="status"]').textContent = said; };
      host.appendChild(node);
    }
  }

  function renderBanner() {
    const banner = q('#banner');
    banner.innerHTML = '';
    q('#conflict [data-act="open-current"]')?.remove();
    if (connectionChanged()) {
      const conflict = pendingRetry?.connectionChanged && q('#conflict .bw-conflict');
      const node = conflict || el('<div class="bw-conflict"><strong>Connection changed.</strong> This Paper is still open from the previous library. </div>');
      if (state.settings?.barkpark?.enabled) {
        const button = el('<button type="button" data-act="open-current">Open from current connection</button>');
        button.onclick = async () => {
          button.disabled = true;
          const id = slug(), connection = currentConnection(), generation = loadGeneration;
          try {
            const fresh = await api.barkpark.get(id);
            if (!destroyed && generation === loadGeneration && connection === currentConnection()) {
              ctx.openTarget({ kind: 'doc', id, title: fresh.title, source: 'barkpark', paperOwner: fresh.paperOwner });
            }
          } catch (error) {
            if (!destroyed && generation === loadGeneration) toast('Could not open this Paper. ' + errorMessage(error), 'error');
          } finally { button.disabled = false; }
        };
        node.appendChild(button);
      }
      if (!conflict) banner.appendChild(node);
    } else if (!writesOn()) {
      const node = el(`<div class="bw-conflict"><strong>Read-only.</strong> Barkpark writes are off, so edits stay in this window. <button data-act="enable">Enable live editing</button></div>`);
      node.querySelector('[data-act="enable"]').onclick = async () => { try { state.settings = await api.settings.set({ barkpark: { writes: true } }); toast('Live editing enabled for Barkpark papers'); if (canvas && paper?.blocks) { canvas.setAttribute('editable', 'true'); q('#title').disabled = false; renderBanner(); renderMeta(true); sendUnsent(); } else load(); } catch (error) { toast(error.message, 'error'); } };
      banner.appendChild(node);
    } else if (paper && !paper.blocks && paper.html) {
      const node = el(`<div class="bw-conflict"><strong>This paper is stored as HTML.</strong> Converting it to blocks makes it editable here; the conversion keeps headings, paragraphs, lists, quotes and code and drops other markup. <button data-act="convert">Convert to blocks</button></div>`);
      node.querySelector('[data-act="convert"]').onclick = async () => {
        if (!await askConfirm(`Convert "${paper.title}" to PortableDoc blocks on the server? This replaces its HTML body.`, { title: 'Convert to blocks?', confirm: 'Convert' })) return;
        try { await api.barkpark.publish({ binding: paper?.binding, slug: slug(), title: paper.title, blocks: htmlToBlocks(paper.html), description: paper.description || undefined }); toast('Converted to blocks'); load(); } catch (error) { toast('Could not convert: ' + error.message, 'error'); }
      };
      banner.appendChild(node);
    }
  }

  function renderPath() {
    const bar = q('#path');
    bar.innerHTML = `<span class="bw-muted">${paper?.paperOrigin?.kind === 'local' ? 'Local note' : 'Barkpark paper · ' + esc(slug())}</span>`;
    const actions = el('<div class="bw-doc-actions"></div>');
    const ask = el(`<button title="Ask the assistant about this paper">${iconHtml('sparkles')} Ask</button>`);
    ask.onclick = () => { if (connectionChanged()) return toast('Restore this Paper’s original connection before asking about it.', 'error'); ctx.askAbout(`About the Barkpark paper "${paper?.title || slug()}" (id bp:${slug()}): `); };
    const open = el(`<button title="Open in Barkpark">${iconHtml('external-link')}</button>`);
    open.onclick = () => { if (connectionChanged()) return toast('Restore this Paper’s original connection before opening it in Barkpark.', 'error'); const server = state.settings?.barkpark?.effectiveServer || state.settings?.barkpark?.server; if (!server) { toast('No server address is available.', 'error'); return; } api.app.openExternal(`${server.replace(/\/$/, '')}/papers/${slug()}`); };
    const copy = el(`<button title="Import a local copy">${iconHtml('download')}</button>`);
    copy.onclick = async () => { try { const local = await ctx.importPaper(slug(), paper?.binding); toast('Imported as ' + local.title); ctx.openLinked(tab, local.id, 'local', true); } catch (error) { toast(error.message, 'error'); } };
    const reload = el(`<button title="Reload from server">${iconHtml('rotate-cw')}</button>`);
    reload.onclick = () => load({ rebind: connectionChanged() && Boolean(paper?.binding) });
    const exporter = exportButton(() => connectionChanged() ? 'Restore this Paper’s original connection before exporting it.' : hasUnsavedWork() ? 'Finish saving this note before exporting it.' : !paper?.blocks ? 'This paper is stored as HTML. Convert it to blocks before exporting it.' : { id: slug(), binding: paper?.binding, paperOwner: tab.paperOwner || null });
    actions.append(ask, open, copy, exporter, outline.button, reload);
    if (paper?.paperOrigin?.kind === 'local' && slug().startsWith('drafts.') && !deleted) {
      const remove = el(`<button title="Delete note" aria-label="Delete note">${iconHtml('trash')}</button>`);
      remove.disabled = !writesOn();
      remove.onclick = async () => {
        if (hasUnsavedWork()) return toast('Finish saving this note before deleting it.', 'error');
        const captured = paper, beforeInput = inputVersion, beforeRev = rev;
        if (!await askConfirm('A retained snapshot can be recovered as a separate copy. Existing links and page placement stay with this note.', { title: `Delete “${paper.title}”?`, confirm: 'Delete note', danger: true })) return;
        if (destroyed || paper !== captured || rev !== beforeRev || inputVersion !== beforeInput || hasUnsavedWork()) return toast('The note changed. Review it before deleting.', 'error');
        try {
          const result = await ctx.deletePaper(captured);
          toast(result.status === 'deleted' ? 'Note deleted. Its snapshot is retained.' : 'Deletion is unconfirmed. Check Deleted notes.');
        } catch (error) { toast(errorMessage(error), 'error'); }
      };
      actions.appendChild(remove);
    }
    const daily = ctx.dailyNav?.(tab, id => ctx.openLinked(tab, id, 'barkpark', true));
    if (daily) bar.appendChild(daily);
    bar.appendChild(actions);
  }

  // Backlinks and History under the note (paper-links.js): an unreachable library says so, with Try again.
  const links = createPaperLinks({ host: q('#links'), api, read: () => ({ id: slug(), binding: paper?.binding }),
    follow: id => { if (connectionChanged()) return toast('Restore this Paper’s original connection before following its links.', 'error'); ctx.openLinked(tab, id, 'barkpark'); } });
  const renderLinks = () => links.load();

  function renderProposals() {
    const host = q('#proposals');
    host.innerHTML = '';
    for (const p of paper?.proposals || []) {
      const node = el(`<div class="bw-proposal" data-id="${esc(p.id)}"><small>Proposed by the assistant · ${esc(p.mode)} · ${esc(relativeTime(p.createdAt))}</small><div class="bw-proposal-head"><strong>${esc(p.summary || 'Change')}</strong><span><button class="primary" data-act="keep" ${writesOn() && !p.ownershipUnavailable ? '' : 'disabled'}>Keep</button><button data-act="discard" ${connectionChanged() || p.ownershipUnavailable ? 'disabled' : ''}>Discard</button></span></div>${p.ownershipUnavailable ? `<p>${esc(p.ownershipUnavailable)}</p>` : ''}<details><summary>Show the change</summary><div class="body">${inlineMarkdownHtml(p.markdown || '')}</div></details></div>`);
      node.querySelector('[data-act="keep"]').onclick = () => resolveProposal(p.id, true);
      node.querySelector('[data-act="discard"]').onclick = () => resolveProposal(p.id, false);
      host.appendChild(node);
    }
  }

  async function resolveProposal(id, accept) {
    try {
      if (accept && hasUnsavedWork()) throw new Error('Finish saving your edit before Keep.');
      const result = await api.docs.resolvePaperProposal(slug(), id, accept, rev, paper?.binding);
      if (result.conflict) { toast('The paper changed on the server; reloading before applying.', 'error'); await load(); return; }
      toast(accept ? 'Change applied on Barkpark' : 'Proposal discarded');
      await load();
      ctx.libraryChanged();
    } catch (error) { toast(error.message, 'error'); }
  }

  function clearOwnMark() {
    if (!markedHere) return;
    markedHere = false;
    api.paperDrafts.clearUnsaved?.({ id: slug(), paperOwner: tab.paperOwner || null, session: recoverySession }).catch(() => {});
  }
  // The box about deleted text stands on its own: it goes when that is settled, not when another save is.
  const emptyBox = () => q('#conflict').replaceChildren(...q('#conflict').querySelectorAll('[data-gone]'));
  function drawGone() {
    const box = q('#conflict'), old = box.querySelector('[data-gone]'), ids = JSON.stringify([...gone]);
    if (old?.dataset.gone === ids || (!old && !gone.size)) return;
    old?.remove(); if (!gone.size) return;
    const node = deletedBox({ blocks: withIds(canvas.blocks || []).filter(block => gone.has(block?.id)), onTheirs: () => takeTheirs(node, fetchPaper), onMine: putGoneBack });
    node.dataset.gone = ids; box.append(node);
  }
  const lose = ids => { for (const id of ids) gone.add(id); drawGone(); };
  // The editor counts the deleted blocks as saved. Taken out of what it knows, they are new to it, and it sends them as they stand
  // on the screen now, in their place, like any other new block.
  async function putGoneBack() {
    const editor = canvas;
    canvas.flushPendingChanges?.();
    while (saving && !destroyed) await new Promise(resolve => setTimeout(resolve, 50));
    if (destroyed || editor !== canvas || !gone.size) return;
    if (!writesOn()) return toast(writeUnavailable(), 'error');
    if (pendingRetry || canvas.hasPendingChanges?.()) return toast('Another change of yours waits to be saved. Settle that first.', 'error');
    canvas._blocks = canvas._blocks.filter(block => !gone.has(idNow(block?.id))); canvas._debounceBaselineBlocks = null;
    for (const id of gone) back.add(id);
    gone.clear(); drawGone(); mergeAfterSave = true; // the note is read before they are sent
    if (!canvas.resendPendingOps?.()) { back.clear(); saidSaved(); }
  }
  // Only the library's text from here on. Markdown source that is open is closed as if nobody had written in it: read into the note
  // when it is left, it would replace what others wrote since it was opened.
  function showOnly(blocks) {
    if (inSource() && canvas._sourceEl) { canvas._sourceEl.value = canvas._sourceOriginalMd; canvas._exitSourceMode(); }
    renamed.clear(); canvas.resolveConflictWithServerBlocks(forEditor(blocks || []));
  }
  // The library's text in place of the person's. All that stands unsaved on the screen is a retained draft first, with a marker
  // of its own, which no later save of this tab takes away: the note says so when it is opened next.
  async function takeTheirs(node, read) {
    const editor = canvas, generation = loadGeneration, buttons = node.querySelectorAll('button');
    for (const button of buttons) button.disabled = true;
    try {
      while (saving && !destroyed) await new Promise(resolve => setTimeout(resolve, 50));
      const server = await read(), receipt = await retainRecovery();
      if (!receipt?.key) throw new Error('No draft was made.');
      await api.paperDrafts.markUnsaved({ id: slug(), paperOwner: tab.paperOwner || null, key: receipt.key, ...writtenOn() });
      if (destroyed || editor !== canvas || generation !== loadGeneration || !node.isConnected) return;
      if (saving || !receipt.assertCurrent()) throw new Error('You wrote more meanwhile. Press the button again.');
      clearOwnMark(); letGoOfWords(); gone.clear(); back.clear();
      paper = { ...paper, ...server, proposals: paper.proposals }; rev = server.rev; lastAcked.reset(server); showOnly(server.blocks);
      pendingRetry = null; mergeAfterSave = false; q('#conflict').innerHTML = '';
      setSaveState(rev == null ? 'Loaded' : 'Loaded rev ' + rev); syncTitleRow(); renderMeta();
    } catch (error) { if (!destroyed) toast('The server version was not loaded, and your words are still on screen. ' + errorMessage(error), 'error'); }
    finally { for (const button of buttons) button.disabled = false; }
  }
  // `unasked`: what is left of the save when the deleted blocks are out of it may be sent again without a choice.
  function showConflict(server, unasked = true) {
    const { ops, seq } = pendingRetry ?? {}, fitted = fitOps(ops, { note: server, gone, back, blocks: withIds(canvas?.blocks || lastAcked.blocks) });
    if ([...fitted.lost].some(id => !gone.has(id)) && (unasked || !fitted.ops.length)) {
      lose(fitted.lost); emptyBox(); pendingRetry = null; mergeAfterSave = true;
      return void applyOps(ops, seq);
    }
    emptyBox();
    const node = conflictBox({
      title: lastAcked.titled(server) ? null : server.title, replaced: !checksProof(server.view), shared: lastAcked.shared(fitted.ops, server), revs: { server: server.rev, mine: rev }, copy: text => navigator.clipboard.writeText(text),
      onTheirs: () => takeTheirs(node, async () => server),
      onMine: async () => {
        emptyBox();
        if (!pendingRetry) return;
        const { ops, seq } = pendingRetry;
        pendingRetry = null;
        // From now on their code counts as the note's, also for what is saved after this and for a new try.
        codeBlocks(); for (const [id, block] of codeById(server.blocks)) codeSeen.set(id, block);
        await applyOps(ops, seq, server);
      },
    });
    q('#conflict').prepend(node);
  }

  // Blocks as the editor gives them back, in which kept words are written. Null when it cannot take them.
  function asEdited(blocks) {
    const node = document.createElement('bp-paper-canvas'), hidden = el('<div hidden></div>');
    try {
      node.setAttribute('editable', 'false'); node.blocks = forEditor(blocks); hidden.append(node); pane.append(hidden);
      const shown = node.recoverySnapshot?.();
      return shown?.mode === 'rich' && Array.isArray(shown.blocks) ? shown.blocks : null;
    } catch { return null; } finally { hidden.remove(); }
  }
  // The note as Markdown source, to compare with source that was kept: nothing is read for it.
  function asSource(blocks) {
    const node = document.createElement('bp-paper-canvas'), hidden = el('<div hidden></div>');
    try { node.setAttribute('editable', 'true'); node.blocks = forEditor(blocks); hidden.append(node); pane.append(hidden); node.toggleSourceMode?.(); return node._sourceEl?.value.trimEnd() ?? null; }
    catch { return null; } finally { hidden.remove(); }
  }
  // `landed`: every change in the kept words is on the note. `moved`: the note is not what they were written on.
  // What cannot be told, as for a marker from before it held that text, counts as not landed, and as moved.
  async function compareKept(entry, note) {
    if (!Array.isArray(entry.blocks)) return { landed: false, moved: true };
    const stored = storedOf(note), now = asEdited(stored), base = asEdited(entry.blocks);
    if (!now || !base) return { landed: false, moved: !sameNote(entry.blocks, stored) };
    // A title someone gave it since counts as well: what is put back can replace it.
    const moved = !sameNote(base, now) || ((entry.title ?? null) !== (note.title ?? null) && !hasOwnTitle(note));
    try {
      const { title, snapshot } = (await api.paperDrafts.read(entry.key)).content.draft, written = String(title ?? '').trim();
      const titled = !written || written === entry.title || written === note.title;
      return { landed: titled && (snapshot.unread ? snapshot.raw_source.trimEnd() === asSource(note.blocks || []) : arrived(asStored(snapshot.blocks, asksIn(entry.blocks)), base, now)), moved };
    } catch { return { landed: false, moved }; }
  }

  // Words written while writes were off are sent when they are on again, from here or from Settings.
  function sendUnsent() {
    if (!pendingRetry?.off || saving || !canvas || !writesOn()) return;
    const { ops, seq, discarded } = pendingRetry; pendingRetry = null;
    if (!discarded) return void applyOps(ops, seq);
    setSaveState('Saving…', 'saving');
    if (!canvas.resendPendingOps?.()) saidSaved();
  }

  // Puts what others wrote on the screen, also with the caret in the note. False while the editor holds words of its
  // own, or cannot take them now: then they do not count as shown, and the next save looks for them.
  function showServer(blocks) {
    if (canvas.hasPendingChanges?.()) return false;
    if (canvas.applyServerBlocksIfIdle) return canvas.applyServerBlocksIfIdle(withGone(blocks));
    canvas.resolveConflictWithServerBlocks(withGone(blocks)); return true;
  }
  // The note's blocks for the editor, with the deleted ones the person wrote in where they stand on the screen.
  function withGone(blocks) {
    const out = [...forEditor(blocks)], at = id => out.findIndex(block => block?.id === id);
    if (!gone.size) return out;
    const screen = withIds(canvas.recoverySnapshot?.().blocks || []);
    screen.forEach((block, i) => {
      if (!gone.has(block?.id)) return;
      let before = i - 1; while (before >= 0 && at(screen[before].id) < 0) before--;
      if (at(block.id) >= 0) out[at(block.id)] = block; else out.splice(before < 0 ? 0 : at(screen[before].id) + 1, 0, block);
    });
    return out;
  }

  // Words still on their way when the tab closed, as a retained draft if they did not all reach the library. The editor is
  // gone by then, so nothing more can be sent. Whether they are on the note after all is found out when it is opened again.
  let lastWords = null;
  // What the editor held when it sent its last batch: a tab that closes is compared with it. A word still being composed was not sent.
  let sent = null, savedTitle = null;
  const inEditor = () => canvas?._editor?.state?.doc ?? JSON.stringify(canvas?.recoverySnapshot?.().blocks);
  // A new paragraph gets its id while it is sent: ids alone are no difference.
  const words = held => JSON.stringify(held, (key, value) => (key === 'bpId' ? undefined : value));
  const wasSent = (seq, held) => sent?.seq === seq && (held?.eq?.(sent.held) || words(held) === words(sent.held));
  // The tab is closed and its last save, of the text or the title, has had its answer.
  async function settleLastWords() {
    if (!destroyed || saving || !lastWords) return;
    if (lastWords.landed && (lastWords.title === null || lastWords.title === savedTitle)) { lastWords = null; letGoOfWords(); }
    else await keepLastWords();
  }
  async function keepLastWords() {
    const last = lastWords; lastWords = null;
    if (!last) return;
    try {
      const { key } = await api.paperDrafts.retain(last.token, last.draft);
      if (key) await api.paperDrafts.markUnsaved?.({ id: last.id, paperOwner: last.owner, key, session: recoverySession, ...last.on });
      if (key) letGoOfWords();
    } catch (error) { console.warn('Paper draft:', error); }
  }

  // `agreed`: the version the person chose, in the box above, to put this edit on top of. It counts for this one try.
  // `tries`: how often in a row this save was sent again because its proof was old and nothing else.
  async function applyOps(ops, seq, agreed = null, tries = 0) {
    if (!ops?.length) return;
    const id = slug(), editor = canvas, generation = loadGeneration;
    const here = () => generation === loadGeneration && editor === canvas && id === slug(), current = () => !destroyed && here();
    const before = { rev, paper };
    let read = null, asked = false, light = false, sentOn = null, sentWith = null;
    const from = performance.now(); watch();
    // Whether the note read has nothing this save must ask about first.
    const asKnown = (seen, titles = true) => (agreed ? sameWords(seen, agreed) : mergeAfterSave ? !lastAcked.shared(fitted.ops, seen).length && (!titles || lastAcked.titled(seen)) : lastAcked.holds(seen));
    // As Barkpark takes them, on what the editor had when it sent them.
    const known = canvas?.blocks || lastAcked.blocks; let moves = [], movedOps = null, unseen = [];
    for (const [old, now] of renamed) if (!back.has(now) && !known.some(block => block?.id === old)) renamed.delete(old); // the editor has the new one
    const baseline = withIds(known); ops = opsWithIds(ops); let inShape = null, fitted;
    const fit = note => { fitted = fitOps(ops, { note, gone, back, blocks: baseline }); inShape = null; };
    fit(null);
    const shaped = () => (inShape ??= normaliseOps(fromEditor(fitted.ops, codeBlocks(), { editor: baseline }), fitted.blocks));
    // The words are on the note, at `newRev`. `server`: the note as it was read, when the answer to the save itself was lost.
    const onNote = async (landed, newRev, server = null) => {
      busy = 0;
      rev = newRev ?? rev;
      lastAcked.saved(landed, agreed?.blocks, unseen);
      for (const [old, now] of moves) {
        for (const [first, then] of renamed) if (then === old) renamed.set(first, now);
        renamed.set(old, now);
      }
      for (const [id, block] of codeById(codeAfter(shaped().ops, codeBlocks()))) codeSeen.set(id, block);
      // The tab closed during this save: what was typed since is kept.
      if (destroyed) { if (lastWords) { lastWords.landed = !gone.size && lastWords.whole && wasSent(seq, lastWords.held); if (lastWords.landed) clearOwnMark(); } return; }
      if (agreed || (server && !lastAcked.holds(server))) mergeAfterSave = true;
      canvas.acknowledgeOps(seq, true);
      // What was written during this save waits still: held anew if it was held, or stands in the source. The rest is let go.
      waiting = waiting === null ? null : Math.max(waiting, from);
      for (const { id, block } of landed) for (const there of [id, block?.id]) { gone.delete(there); back.delete(there); }
      drawGone();
      if (gone.size || canvas.hasPendingChanges?.() && (held !== null || inSource())) holdWords(); else letGoOfWords();
      // "Saved" only when nothing newer is queued: acknowledging may flush the next batch at once, and an edit made
      // during this request is still debouncing in the canvas. Either way the paper is not saved yet.
      if (seq === latestSeq && !canvas.hasPendingChanges?.()) saidSaved();
      if (pendingRetry?.seq !== seq) { pendingRetry = null; for (const node of [...q('#conflict').children]) if (!node.matches('[data-unsaved-words], [data-gone]')) node.remove(); }
      if (!gone.size) clearOwnMark();
      renderMeta();
      // Echo: minted ids for new blocks come back on the paper itself.
      try {
        const echoRev = rev;
        const fresh = await api.barkpark.get(id, paper?.binding, tab.paperOwner || null, false, false, checksNothing(paper));
        // An older echo may arrive after the next acknowledged batch. Never roll its baseline back.
        // Their blocks go into the editor once nothing is pending there; until then the next save looks for them (above).
        if (current() && echoRev === rev && seq === latestSeq && fresh?.blocks) {
          // Someone else saved too: their words count as known here only once the editor shows them.
          if (fresh.rev !== rev || !lastAcked.holds(fresh)) mergeAfterSave = true;
          if (!mergeAfterSave) canvas.applyServerBlocks(withGone(fresh.blocks));
          if (!mergeAfterSave || showServer(fresh.blocks)) {
            mergeAfterSave = false; rev = fresh.rev ?? rev;
            lastAcked.reset(fresh, gone);
            paper = { ...paper, ...fresh, proposals: paper.proposals };
            renderMeta();
            if (paper.title && tab.title !== paper.title) { tab.title = paper.title; q('#title').value = paper.title; ctx.tabChanged(tab); ctx.libraryChanged(); }
            syncTitleRow();
          }
        }
      } catch {}
      if (current()) ctx.documentChanged({ id: 'bp:' + id, title: paper.title });
    };
    // The words of this batch are on the note `server`, whatever became of the answer to it.
    const isThere = server => { if ([...fitted.lost].some(id => !gone.has(id))) return false; const base = lastAcked.held, after = blocksAfter(base, shaped().ops); return Boolean(after) && arrived(after, base, storedOf(server)); };
    const takeOver = async server => {
      pendingRetry = null; paper = { ...paper, ...server, proposals: paper.proposals };
      if (!moves.every(([, now]) => server.blocks?.some(block => block?.id === now))) { moves = []; movedOps = null; } // that try did not land
      await onNote(movedOps ?? shaped().ops, server.rev, server);
    };
    saving++;
    setSaveState('Saving…', 'saving');
    try {
      await pace();
      if (!here()) return;
      // Read again when the last read is a while ago (paper-conflict.js `stale` and `holds`).
      // While `mergeAfterSave` is set the editor does not show all of it yet: then only the blocks this edit touches count.
      // A Barkpark that does not check what a save was made on is read before every save, and nothing is sent without that.
      // Such a read is one request (main/paper-view.js `light`), so that writing does not use up the reads a minute allows.
      const unchecked = !checksProof(paper?.view);
      if (agreed || mergeAfterSave || rev == null || unchecked || readFirst || lastAcked.stale(rev)) {
        let seen = null; light = !readFirst && !proofNeeded && checksNothing(paper);
        try { seen = await api.barkpark.get(id, paper?.binding, tab.paperOwner || null, false, true, light); } catch (error) { if (agreed || mergeAfterSave || !rev || unchecked || readFirst) throw error; }
        // A tab closed meanwhile still sends its last words.
        if (!here()) return;
        if (seen) fit(seen);
        if (seen && !asKnown(seen, unchecked)) {
          throw Object.assign(new Error('This note changed since it was opened.'), { code: 'precondition_failed', reread: seen });
        }
        read = seen;
        if (seen) { readFirst = false; rev = seen.rev ?? null; paper = { ...paper, ...seen, proposals: paper.proposals }; if (!agreed && !mergeAfterSave) lastAcked.reset(seen, gone); }
        if (rev == null) throw Object.assign(new Error('Barkdown could not read which version of this note the library has, so your changes were not saved. They stay here. Reload the note before you try again.'), { code: 'paper_rev_unreadable' });
      }
      for (const id of fitted.settled) gone.delete(id);
      lose(fitted.lost);
      if (!shaped().ops.length) return await onNote([], rev); // all of it is in text that someone deleted, or moves nothing without it
      let result, landed = shaped().ops;
      asked = true; sentOn = rev; sentWith = paper?.view?.rev === rev ? paper.view.bpmlView ?? null : undefined; // undefined: the one from the last save
      try {
        result = await api.barkpark.applyOps(id, landed, rev, paper?.binding);
      } catch (error) {
        // Older servers reject move-block; re-express the reorder as remove + re-insert and try once more.
        // What is put in again is what the note holds now, not what the editor had: someone can have written there since.
        const there = byId(read ? asStored(read.blocks || [], read.asks, true) : lastAcked.held);
        const alt = /known DocPatchOp/.test(error.message) && landed.some(o => o.op === 'move-block') ? reinsertMoves(landed, baseline.map(block => there.get(block.id) ?? block)) : null;
        if (!alt) throw error;
        // What it takes out and puts in again beside what the editor asked for: the moved blocks, both times in the same order.
        const out = alt.filter(o => o.op === 'remove-block' && !landed.some(was => was.op === o.op && was.id === o.id)), put = alt.filter(o => o.op === 'insert-after' && !landed.some(was => was.block === o.block));
        out.forEach((o, i) => moves.push([o.id, put[i].block.id]));
        // Someone wrote in a block that is only moved: the box did not show that, so its new id does not count as seen.
        unseen = moves.filter(([old]) => read && !landed.some(o => o.id === old && o.op !== 'move-block') && lastAcked.shared([{ op: 'patch-block', id: old }], read).length).map(([, now]) => now);
        landed = movedOps = alt;
        result = await api.barkpark.applyOps(id, alt, rev, paper?.binding);
      }
      if (!here()) return;
      await onNote(landed, result.rev);
    } catch (error) {
      let code = errorCode(error), refused = code === 'precondition_failed' || error.status === 412, server = null;
      if (code === 'bpml_unavailable' || code === 'paper_block_proof_required') readFirst = true;
      if (code === 'paper_block_proof_required') proofNeeded = true;
      if (destroyed && here()) return void await keepLastWords();
      if (!current()) return;
      // The choice is spent: back to what the person last saw, so the next try asks again.
      // The proof that belongs to the choice is still at hand, and must not go with a save that knows nothing of it.
      if (agreed) { ({ rev, paper } = before); readFirst = true; }
      // Someone may save again while their note is read, and that read then fails: a moment later it goes through.
      const readTheirs = async () => {
        for (let tries = 1; ; tries++) {
          try { return await api.barkpark.get(id, paper?.binding, tab.paperOwner || null); } catch { if (tries === 3 || !current()) return null; }
          await new Promise(resolve => setTimeout(resolve, 200 * tries));
        }
      };
      if (refused) {
        server = error.reread ?? null;
        // Set before their note is read: the tab can close meanwhile, and nothing sends these words again by itself.
        pendingRetry = { ops, seq }; holdWords();
        server ??= await readTheirs();
        if (!current()) return;
        // The words are there already: an earlier save landed, and its answer was lost. They are nobody else's.
        if (server && isThere(server)) return void await takeOver(server);
        // The note is as it was, number and all: only the proof was missing or old. This Barkpark was updated while the note was
        // open, it is read through an older `bp`, or a task in a list changed, which the proof covers. Sent again with the proof
        // there is now, on what the person has seen or chosen. Refused with that very proof, or
        // with a new one that nothing here explains: then it is something else, and is not sent again without being asked for.
        const explained = light || Object.keys({ ...server?.asks, ...asksIn(server?.blocks) }).length > 0;
        if (server && asked && explained && server.rev === sentOn && asKnown(server) && !(server.view?.bpmlView && server.view.bpmlView === sentWith)) {
          readFirst = true; proofNeeded ||= light;
          if (server.view?.bpmlView && tries < 3) { pendingRetry = null; return void await applyOps(ops, seq, agreed && server, tries + 1); }
          if (server.view?.bpmlView || server.view?.mode === 'blocks') { refused = false; code = 'bpml_unavailable'; } // the read for it failed on the way
          else {
            // None can be had, as for a note with a picture through a `bp` from before 1.26.36.
            setSaveState('Not saved', 'error');
            const node = el('<div class="bw-conflict"><strong>Could not save:</strong> this Barkpark asks for a check of the note that the installed <code>bp</code> cannot make, for example because the note has a picture. Nobody else has changed the note. Update <code>bp</code> and try again. Your unsaved edits are still on screen. <button data-act="retry">Retry</button></div>');
            node.querySelector('[data-act="retry"]').onclick = async () => { const p = pendingRetry; node.remove(); pendingRetry = null; if (p) await applyOps(p.ops, p.seq); };
            emptyBox(); return void q('#conflict').prepend(node);
          }
        }
      }
      if (refused) {
        setSaveState('Conflict', 'error');
        if (server) showConflict(server); else {
          // Without a box nothing more is saved, and nothing on the screen says how to go on.
          const box = q('#conflict'), node = el('<div class="bw-conflict"><strong>Someone else changed this paper</strong>, and what they wrote could not be read. Your unsaved edits are still on screen. <button data-act="read-again">Try again</button></div>');
          node.querySelector('[data-act="read-again"]').onclick = async event => {
            event.target.disabled = true;
            const theirs = await readTheirs();
            if (!current() || !box.contains(node)) return;
            if (theirs) showConflict(theirs); else event.target.disabled = false;
          };
          emptyBox(); box.prepend(node);
        }
      } else if (code === 'writes_disabled') {
        setSaveState('Read-only', 'error');
        // Out of the editor's way, so that it can all be sent when writes are on again (`sendUnsent`).
        pendingRetry = { ops, seq, off: true, discarded: canvas.discardInflightOps?.(seq) === true };
        toast(errorMessage(error), 'error');
        renderBanner();
      } else {
        setSaveState('Not saved', 'error');
        // No answer, or the server failed: the library is away. One on this computer restarts by itself, and this save is sent again then.
        const away = (!code || code === 'paper_save_unconfirmed' || /^\d+$/.test(code)) && /^5\d\d\b|fetch failed|terminated|ECONNREFUSED|ECONNRESET|socket hang up|timed out|timeout|is not running|stopped answering/i.test(errorMessage(error));
        // Too many requests, or a read that failed on the way. Nothing of this was saved: it can be sent again without asking.
        const full = code === 'rate_limited' || /^429\b/.test(errorMessage(error));
        const unverified = code === 'bpml_unavailable', again = full || unverified || (away && !asked);
        // Sent, and no answer that can be trusted: the words can be on the note or not. The editor keeps this batch as sent until the
        // note has told, so that what is written meanwhile is measured from the right text.
        // An answer that was no answer (a sign-in page, say) is only looked into: the words are not sent again unasked.
        const lost = asked && (away || code === 'paper_save_unconfirmed'); // main/paper-view.js `canHaveLanded`
        const waiting = pendingRetry = { ops, seq, connectionChanged: code === 'paper_connection_changed', away };
        // The words are made durable now, not at quit: a retained draft outlives this window.
        let words = null;
        // Not at each of many tries: then they are held in one place, as behind a conflict box.
        if (again) holdWords(); else retainRecovery().then(receipt => { if (!receipt?.key || !current()) return; words = receipt.words; markedHere = true; return api.paperDrafts.markUnsaved?.({ id, paperOwner: tab.paperOwner || null, key: receipt.key, session: recoverySession, ...writtenOn() }); })
          .then(marked => { if (marked) letGoOfWords(words); const kept = q('#conflict [data-kept]'); if (kept) kept.hidden = false; }).catch(() => {});
        // Tell the canvas the batch was refused, or every later edit stays queued behind it. It keeps the author's
        // state and, on the next edit, diffs against the last saved blocks, so the refused change rides along —
        // a vetoed batch (say, one that would empty the paper) then saves as soon as the author writes again.
        let discarded = !lost && canvas.discardInflightOps?.(seq) === true;
        const box = q('#conflict');
        emptyBox();
        const message = /known DocPatchOp/.test(error.message) && ops.some(o => o.op === 'move-block') ? 'Moving blocks needs the newer Barkpark server (move-block landed on main; this server predates it). Your edit is still on screen.' : unverified ? 'Barkdown could not verify this note. Your edits were not saved. Your draft stays here while Barkdown tries to read it again.' : full ? 'The library is busy, so this is not saved yet. Your words stay here, and are sent again by themselves in a moment.' : lost ? 'It is not known whether this was saved. The note is read in a moment, to find out.' + (away ? '' : ' ' + errorMessage(error)) : away ? 'The library did not answer. Your words are sent again when it does.' : errorMessage(error);
        const node = el(`<div class="bw-conflict"><strong>Could not save:</strong> <span data-why>${esc(message)}</span> <span data-kept hidden>Your words are kept as a retained draft.</span> <button data-act="retry">Retry</button><button data-act="discard">Discard unsaved edits</button></div>`);
        // After a discard the canvas re-diffs on Retry (resending the old ops would land an insert twice); an older
        // canvas without the seam keeps the batch in flight and Retry resends it as before.
        node.querySelector('[data-act="retry"]').onclick = async () => { if (lost) return void await lookUp(); emptyBox(); const p = pendingRetry; pendingRetry = null; if (discarded) { setSaveState('Saving…', 'saving'); if (!canvas.resendPendingOps?.()) saidSaved(); } else if (p) await applyOps(p.ops, p.seq); };
        node.querySelector('[data-act="discard"]').onclick = async () => {
          if (saving || !await askConfirm('Discard the unsaved edits and load the saved paper? This cannot be undone.', { title: 'Discard unsaved edits?', confirm: 'Discard edits' })) return;
          if (!current() || saving) return;
          // Fetch before discarding; an offline read must leave the draft and Retry available.
          const expected = latestSeq, expectedInput = inputVersion;
          try {
            const fresh = await api.barkpark.get(id, paper?.binding, tab.paperOwner || null);
            if (!current() || saving || latestSeq !== expected || inputVersion !== expectedInput) return;
            showOnly(fresh.blocks);
            paper = fresh; rev = fresh.rev; lastAcked.reset(fresh); mergeAfterSave = false; pendingRetry = null; gone.clear(); back.clear(); clearOwnMark(); letGoOfWords(); drawGone();
            emptyBox(); setSaveState('Loaded rev ' + rev); syncTitleRow(); renderMeta();
          } catch (failure) { toast('Could not load the saved paper: ' + errorMessage(failure), 'error'); }
        };
        box.prepend(node);
        renderBanner();
        // Reads the note to see whether the words are there. `send`: the person pressed Retry; then they are sent if they are not.
        const lookUp = async (send = true) => {
          if (!current() || pendingRetry !== waiting || saving) return;
          saving++; setSaveState('Saving…', 'saving'); let note = null;
          try { note = await api.barkpark.get(id, paper?.binding, tab.paperOwner || null, false, true); } catch {} finally { saving--; }
          if (destroyed) return void await settleLastWords();
          if (!current() || pendingRetry !== waiting) return;
          if (!note) { setSaveState('Not saved', 'error'); if (!discarded) { later(); busy++; } return; }
          const last = latestSeq;
          if (!discarded) {
            if (isThere(note)) return void await takeOver(note);
            // A new number, and not these words: someone can have taken them out after they landed. They do not come back unasked.
            if (note.rev !== sentOn) { pendingRetry = { ops, seq }; holdWords(); setSaveState('Conflict', 'error'); return void showConflict(note, false); }
            if (send) pendingRetry = null;
            // What was written meanwhile goes out at once here, with these words, as after any save that failed.
            discarded = canvas.discardInflightOps?.(seq) === true;
            if (!discarded && send) { emptyBox(); return void await applyOps(ops, seq); }
          }
          if (latestSeq !== last) return;
          if (!send) { setSaveState('Not saved', 'error'); node.querySelector('[data-why]').textContent = (away ? '' : errorMessage(error) + ' ') + 'Your last words were not on the note when it was read. They stay here. Press Retry to send them again.'; return; }
          pendingRetry = null; emptyBox();
          // With nothing to send the words were taken out again: "Saved" only if that is what the note has.
          if (!canvas.resendPendingOps?.()) {
            if (lastAcked.holds(note)) saidSaved();
            else { mergeAfterSave = true; setSaveState(''); void controller.refresh(); }
          }
        };
        const later = () => setTimeout(() => {
          if (!current() || pendingRetry !== waiting) return;
          if (saving || quitLock || preparationLock || (!lost && !writesOn())) return later();
          if (lost) void lookUp(false); else node.querySelector('[data-act="retry"]').click();
        }, Math.min(2000 * 2 ** busy, 30_000));
        if (again || lost) { later(); busy++; }
      }
    } finally { saving--; await settleLastWords(); }
  }

  function mountCanvas(blocks, editable, current) {
    if (!current()) return;
    const hostEl = q('#canvas-host');
    hostEl.innerHTML = '';
    hostEl.dataset.theme = themeAttr();
    canvas = document.createElement('bp-paper-canvas'); renamed.clear();
    canvas.setAttribute('editable', editable ? 'true' : 'false');
    watchSource(canvas);
    canvas.acknowledgedSaves = true;
    canvas.blocks = forEditor(blocks);
    canvas.wikilinkSource = async query => { try { return (await api.barkpark.search(query, paper?.binding)).slice(0, 8).map(d => ({ title: d.title, id: d.id, type: 'paper' })); } catch { return []; } };
    canvas.tagSource = async () => [];
    // The link hover card: a wikilink's title and first line come from the connected Barkpark; Open
    // goes to a paper tab for a wikilink and to the system browser for an address (plan #23).
    canvas.linkPreviewSource = async info => {
      if (info?.kind !== 'wikilink') return null;
      const id = info.docId || info.target;
      if (!id) return null;
      try {
        const p = await api.barkpark.get(id, paper?.binding, tab.paperOwner || null);
        // The first line is the first paragraph, not the title again; the summary's excerpt is the fallback.
        const inline = nodes => (Array.isArray(nodes) ? nodes : []).map(n => typeof n === 'string' ? n : (n?.value ?? n?.text ?? inline(n?.children || n?.content))).join('');
        const first = (p.blocks || []).find(b => b?.type === 'paragraph');
        const firstLine = first ? inline(first.content || (first.text ? [first.text] : [])).trim() : '';
        return { title: p.title, excerpt: firstLine || p.excerpt || p.description || '', href: 'bp:' + (p.slug || p.id) };
      } catch { return null; }
    };
    canvas.addEventListener('bp-canvas-open-link', event => {
      const d = event.detail || {};
      event.preventDefault();
      if (d.kind === 'wikilink') { if (connectionChanged()) return toast('Restore this Paper’s original connection before following its links.', 'error'); const id = d.docId || d.target; if (id) ctx.openLinked(tab, id, 'barkpark'); return; }
      if (/^https?:/.test(d.href || '')) api.app.openExternal(d.href);
    });
    // A pasted or dropped picture uploads to the connected Barkpark's media; the node shows the outcome.
    canvas.mediaUploader = async file => {
      if (!writesOn()) throw new Error(writeUnavailable());
      const dataUrl = await new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = () => reject(r.error); r.readAsDataURL(file); });
      return api.barkpark.uploadMedia({ binding: paper?.binding, name: file.name, mime: file.type, dataUrl });
    };
    canvas.addEventListener('bp-canvas-ops', event => {
      const { ops, seq } = event.detail || {};
      if (!Array.isArray(ops) || !ops.length) return;
      inputVersion++;
      latestSeq = seq; sent = composing.size ? null : { seq, held: inEditor() };
      ctx.userIsEditing();
      syncTitleRow();
      applyOps(ops, seq);
    });
    canvas.addEventListener('keyup', () => syncTitleRow());
    canvas.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || event.isComposing || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey || !writesOn()) return;
      const editor = canvas?._editor, doc = editor?.state.doc, selection = editor?.state.selection;
      const title = doc?.firstChild, body = doc?.maybeChild(1);
      // A template title cannot be split into another locked title. Enter at
      // its end enters the existing body using Paper's native selection API.
      if (title?.attrs.role !== 'title' || title.attrs.locked !== true || !selection?.empty || selection.from !== title.nodeSize - 1 || !body?.isTextblock) return;
      event.preventDefault(); event.stopPropagation();
      editor.commands.setTextSelection(title.nodeSize + 1);
    }, true);
    canvas.addEventListener('beforeinput', () => { inputVersion++; });
    canvas.addEventListener('focusin', () => ctx.userIsEditing());
    hostEl.appendChild(canvas);
    outline.watch(canvas);
  }

  // This note among those that wait for a tag (the sync status's `unpublished`): said above the text, gone once it syncs.
  function showSyncWaiting(status) {
    if (destroyed) return;
    drawSyncWaiting(q('#sync-conflict'), deleted ? null : status?.unpublished?.find(d => d.type === 'paper' && paperId(d.docId) === paperId(slug())));
  }

  let loadFailed = false;
  // The removed state a deleted note shows: no editor, no edits, a notice with what can be recovered.
  function showRemoved(notice) {
    const focus = document.activeElement;
    const moveFocus = q('#canvas-host').contains(focus) || q('#title') === focus
      || q('#save-state') === focus || q('#sync-conflict').contains(focus);
    deleted = true; presence.stop(); canvas?.remove(); canvas = null; outline.watch(null);
    q('#title').disabled = true;
    q('#agent-edit').innerHTML = ''; q('#proposals').innerHTML = ''; links.clear();
    q('#banner').innerHTML = ''; q('#meta').textContent = ''; q('#unchecked').textContent = ''; q('#unchecked').style.minHeight = '';
    setSaveState('Deleted');
    q('#conflict').innerHTML = ''; q('#sync-conflict').innerHTML = '';
    q('#canvas-host').innerHTML = `<div class="bw-reference-notice" role="status" tabindex="-1">${notice}</div>`;
    const recovery = q('[data-deleted-notes]');
    if (recovery) recovery.onclick = () => ctx.openDeletedNotes?.();
    renderPath();
    if (moveFocus) q('#canvas-host .bw-reference-notice').focus({ preventScroll: true });
  }

  async function load({ rebind = false, readOwner, quiet = false } = {}) {
    if (hasUnsavedWork()) {
      tab.path = [...mountedPath]; tab.source = mountedSource;
      ctx.tabChanged(tab);
      toast('Finish saving this paper before reloading or opening another paper.', 'error');
      return false;
    }
    cancelPositionRestore();
    const generation = ++loadGeneration, path = [...tab.path], source = tab.source, id = path.at(-1);
    const connection = currentConnection();
    const restorePosition = tab.scroll || 0, restoreIntent = positionIntent;
    const beforeInput = inputVersion, beforeRev = rev;
    const current = () => !destroyed && generation === loadGeneration;
    loadFailed = false;
    let fetched;
    try { fetched = await api.barkpark.get(id, readOwner ? undefined : paper?.binding, readOwner || tab.paperOwner || null, rebind, true); } catch (error) {
      if (current()) {
        if (quiet) return false;
        loadFailed = true;
        if (canvas) { tab.path = [...mountedPath]; tab.source = mountedSource; ctx.tabChanged(tab); toast('Could not open ' + id + ': ' + errorMessage(error), 'error'); }
        else {
          q('.bw-paper-document').classList.add('bw-paper-unavailable');
          q('#title').value = tab.title || id; q('#title').disabled = true;
          q('#canvas-host').innerHTML = `<div class="bw-reference-notice" role="status"><p class="bw-error">${esc(errorMessage(error))}</p>${tab.paperOwner ? '<button class="bw-btn" data-navigation-retry>Retry original library</button>' : ''}</div>`;
          const retry = q('[data-navigation-retry]');
          if (retry) retry.onclick = () => load();
          navigationMismatch = errorCode(error) === 'paper_navigation_owner';
          if (navigationMismatch) renderBanner();
          if (state.settings?.barkpark?.catalogKind === 'local') {
            const recovery = el('<button class="bw-btn" data-deleted-notes>Deleted notes</button>');
            recovery.onclick = () => ctx.openDeletedNotes?.();
            q('#canvas-host').appendChild(recovery);
          }
        }
      }
      return false;
    }
    if (!current() || !fetched || connection !== currentConnection()) return false;
    try { fetched.proposals = await api.docs.paperProposals(id, fetched.binding); } catch { fetched.proposals = []; }
    // Resolve every asynchronous prerequisite before changing the mounted document identity.
    try { await ensureCanvasBundle(); } catch (e) { if (current()) setSaveState('Editor bundle failed to load: ' + (e?.message || e), 'error'); return false; }
    if (!current() || connection !== currentConnection()) return false;
    // The old editor remains usable while the read is pending; a new human edit wins over the load.
    if (hasUnsavedWork() || inputVersion !== beforeInput || rev !== beforeRev) { tab.path = [...mountedPath]; tab.source = mountedSource; ctx.tabChanged(tab); return false; }
    presence.stop();
    navigationMismatch = false;
    q('#conflict').innerHTML = '';
    q('#sync-conflict').innerHTML = '';
    setSaveState('');
    q('.bw-paper-document').classList.remove('bw-paper-unavailable');
    paper = fetched; mountedPath = path; mountedSource = source;
    if (rebind || readOwner) {
      if (tab.paperOwner !== fetched.paperOwner && readOwner) tab.path = mountedPath = [id];
      tab.paperOwner = fetched.paperOwner;
      markedHere = false;
    }
    api.paperDrafts.unsaved?.({ id, paperOwner: tab.paperOwner || null }).then(async entries => {
      for (const entry of entries || []) if (current()) await tellAbout(entry);
    }).catch(() => {});
    const tellAbout = async entry => {
      // Another tab of this note waits with these words itself.
      if (entry.here && entry.session !== recoverySession && openTabs.get(entry.session)?.() === id) return;
      const box = q('#conflict');
      // A marker says that these words were not known to be saved. The note says whether they are: then it goes without a word.
      const { landed, moved: newer } = await compareKept(entry, fetched);
      if (!current()) return;
      if (landed) { await api.paperDrafts.clearUnsaved({ id, paperOwner: tab.paperOwner || null, key: entry.key }); return; }
      if ([...box.children].some(node => !node.matches('[data-unsaved-words]'))) return;
      // The note has moved on since these words were written (a conflict, or a writer after it): putting them back
      // replaces text the person has not seen here, so the notice says so before the press, and that newer text is
      // kept as a retained draft (the same store and viewer as quit retention) before anything is written.
      const MOVED = 'This note has changed since. Putting your words back replaces the newer text; it is kept in Retained drafts.';
      const shownRev = fetched.rev;
      const node = el(`<div class="bw-conflict" data-unsaved-words><strong>Words were not saved:</strong> the last time this note was open, a save did not reach the library. What you had written is kept as a retained draft from ${esc(new Date(entry.at).toLocaleString())}. <span data-moved${newer ? '' : ' hidden'}>${esc(MOVED)} </span><button data-act="restore">Put the words back</button><button data-act="drafts">View retained drafts</button><button data-act="dismiss">Dismiss</button></div>`);
      // Putting the words back is one revision-checked write: the note's present text goes to its history.
      node.querySelector('[data-act="restore"]').onclick = async event => {
        const button = event.currentTarget;
        if (!button.dataset.armed) { button.dataset.armed = '1'; button.textContent = 'Confirm: replace this note’s text with the kept words'; return; }
        button.disabled = true;
        try {
          if (!current() || hasUnsavedWork()) throw new Error('Finish saving your edit first.');
          if (!writesOn()) throw new Error(writeUnavailable());
          const record = await api.paperDrafts.read(entry.key), snapshot = record.content.draft.snapshot;
          if (!Array.isArray(snapshot?.blocks)) throw new Error('These words cannot be read. Copy them from the retained drafts.');
          // Checked against the note as the library has it now: other writers may have moved it on since it opened.
          const now = await api.barkpark.get(id, paper.binding, tab.paperOwner || null, false, true);
          if (!current() || hasUnsavedWork()) throw new Error('Finish saving your edit first.');
          // Changed while the notice was open: nothing is written over text not shown here. The note reloads with
          // its newest text and the notice is drawn again for it, so the person decides on what they can see.
          if (now.rev !== shownRev || !lastAcked.holds(now)) {
            node.remove();
            toast('This note changed while this notice was open. It now shows the newest text; decide again.', 'error', 8000);
            await load();
            return;
          }
          const moved = newer;
          if (moved) {
            try {
              await api.paperDrafts.retain(now.recoveryToken, { sessionId: recoverySession, inputVersion, baseRevision: now.rev, title: now.title || paper.title, snapshot: { mode: 'rich', blocks: now.blocks || [] } });
            } catch (failure) { throw new Error('The newer text could not be kept in Retained drafts, so the note was not changed: ' + errorMessage(failure)); }
            if (!current() || hasUnsavedWork()) throw new Error('Finish saving your edit first.');
          }
          // Markdown source comes back as source, exactly as it was written. It is saved when the person leaves it, as always.
          if (snapshot.mode === 'markdown') {
            if (canvas._mode !== 'source') canvas.toggleSourceMode?.();
            const area = canvas.querySelector('textarea.bp-canvas-source');
            if (!area) throw new Error('Markdown source did not open. Copy the words from the retained drafts.');
            area.value = snapshot.raw_source; area.dispatchEvent(new Event('input', { bubbles: true }));
            await api.paperDrafts.clearUnsaved({ id, paperOwner: tab.paperOwner || null, key: entry.key });
            node.remove(); toast('Your words are back in Markdown source, as you wrote them. They are saved when you leave the source.', 'info', 10000);
            return;
          }
          const shown = canvas.recoverySnapshot?.();
          if (shown?.mode !== 'rich' || !Array.isArray(shown.blocks)) throw new Error('Leave Markdown source first, then put the words back.');
          const stored = asStored(now.blocks || [], now.asks, true), asks = asksIn(stored), left = [], back = putBack(asStored(snapshot.blocks, asks), asStored(shown.blocks, asks), stored, left), written = String(record.content.draft.title ?? '').trim();
          if (written && written !== now.title && !q('#title').hidden) left.push('title');
          const title = block => block?.role === 'title', stamp = Date.now().toString(36);
          const ops = [...(now.blocks || []).filter(b => b?.id && !title(b)).map(b => ({ op: 'remove-block', id: b.id })),
            ...fromEditor(back.filter(b => !title(b)).map(block => ({ op: 'append-block', block })), now.blocks, { kept: true }).map((op, i) => ({ ...op, block: { ...op.block, id: `kept-${stamp}-${i}` } }))];
          if (!ops.length) throw new Error('The retained draft holds no words.');
          const saved = await api.barkpark.applyOps(id, ops, now.rev, now.binding);
          // Something is still missing: the marker stays, on the note as it is now.
          if (left.length) await api.paperDrafts.markUnsaved({ id, paperOwner: tab.paperOwner || null, key: entry.key });
          else await api.paperDrafts.clearUnsaved({ id, paperOwner: tab.paperOwner || null, key: entry.key });
          node.remove();
          if (left.length) toast(`Not everything could be put back. Still missing from the note: ${[...new Set(left.map(name => NOT_BACK[name] || 'a field'))].join(', ')}. Your version is in Retained drafts.`, 'error', 15000, { label: 'View retained drafts', run: () => ctx.openRetainedDrafts?.() });
          else if (moved) toast('The kept words are back in the note. The newer text they replaced is kept in Retained drafts.', 'info', 10000, { label: 'View retained drafts', run: () => ctx.openRetainedDrafts?.() });
          else toast('The kept words are back in the note. The text they replaced is in its history.');
          await load();
        } catch (error) { button.disabled = false; delete button.dataset.armed; button.textContent = 'Put the words back'; toast(errorMessage(error), 'error'); }
      };
      node.querySelector('[data-act="drafts"]').onclick = () => ctx.openRetainedDrafts?.();
      node.querySelector('[data-act="dismiss"]').onclick = () => { node.remove(); api.paperDrafts.clearUnsaved?.({ id, paperOwner: tab.paperOwner || null, key: entry.key }).catch(() => {}); };
      box.appendChild(node);
    };
    // Sync kept two versions of this note (P4 slice 3, #7): the card shows both until the person chooses. It has its
    // own slot, so a save that clears the save-conflict notices in #conflict leaves it in place.
    api.sync?.conflict('paper', id).then(view => {
      if (!view || !current() || q('#sync-conflict [data-sync-conflict]')) return;
      q('#sync-conflict [data-sync-waiting]')?.remove();
      q('#sync-conflict').append(syncConflictCard(view, {
        resolve: (key, choice) => api.sync.resolve(key, choice),
        done: (result, message) => {
          if (!current()) return;
          toast(message);
          if (result.deleted) void controller.removedBySync(id);
          else void load({ quiet: true });
        },
      }));
    }).catch(() => {});
    api.sync?.status?.().then(status => { if (current()) showSyncWaiting(status); }).catch(() => {});
    deleted = false; removedBySync = false;
    rev = paper.rev;
    lastAcked.reset(paper); mergeAfterSave = false; codeSeen = new Map();
    tab.title = paper.title;
    ctx.tabChanged(tab);
    q('#title').value = paper.title;
    q('#title').disabled = !writesOn();
    q('#title').oninput = () => {
      const field = q('#title');
      // Retain the old single-line title contract while allowing visual wrapping.
      if (/[\r\n]/.test(field.value)) { const caret = field.value.slice(0, field.selectionStart).replace(/[\r\n]/g, '').length; field.value = field.value.replace(/[\r\n]/g, ''); field.setSelectionRange(caret, caret); }
      inputVersion++; savedTitle = null; titleDirty = field.value.trim() !== paper.title;
    };
    q('#title').onkeydown = event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); q('#title').blur(); } };
    q('#title').onchange = async () => {
      if (titleSaving) return;
      const title = q('#title').value.trim() || paper.title;
      if (title === paper.title) { q('#title').value = paper.title; titleDirty = false; return; }
      inputVersion++;
      const ownerCanvas = canvas, ownsTitle = () => !destroyed && slug() === id && canvas === ownerCanvas;
      let succeeded = false; titleDirty = true; titleSaving = true; saving++; watch();
      try { await api.barkpark.patchTitle(id, title, paper?.binding); if (slug() === id) savedTitle = title; if (!ownsTitle()) return; succeeded = true; paper.title = title; lastAcked.renamed(title); tab.title = title; titleDirty = q('#title').value.trim() !== title; q('#title-error')?.remove(); ctx.tabChanged(tab); ctx.libraryChanged(); toast('Title saved'); }
      catch (error) { if (ownsTitle()) {
        q('#title-error')?.remove();
        const message = el(`<div class="bw-conflict" id="title-error"><strong>Title not saved:</strong> ${esc(errorMessage(error))} <button data-act="retry-title">Retry</button><button data-act="discard-title">Discard title edit</button></div>`);
        message.querySelector('[data-act="retry-title"]').onclick = () => q('#title').onchange();
        message.querySelector('[data-act="discard-title"]').onclick = () => { if (titleSaving) return; q('#title').value = paper.title; titleDirty = false; message.remove(); };
        q('#title').after(message);
      } }
      finally { saving--; titleSaving = false; await settleLastWords(); if (succeeded && ownsTitle() && titleDirty) q('#title').onchange(); }
    };
    const editable = writesOn() && Boolean(paper.blocks);
    const blocks = paper.blocks || (paper.html ? htmlToBlocks(paper.html) : []);
    positionReady = positionIntent !== restoreIntent;
    mountCanvas(blocks, editable, current);
    if (!current()) return false;
    syncTitleRow();
    requestAnimationFrame(() => { if (!destroyed) syncTitleRow(); });
    q('#state').textContent = editable
      ? 'Changes save automatically. If another edit conflicts, you can review both versions here.'
      : paper.blocks ? 'Read-only view of the Barkpark paper. Enable live editing above to edit in place.' : 'Preview converted from the paper\'s HTML body.';
    renderMeta(true); renderBanner(); renderPath(); renderProposals();
    const linksReady = renderLinks();
    replayRefresh();
    if (positionIntent === restoreIntent) scroller.scrollTop = restorePosition;
    else return true;
    // The editor and image dimensions can arrive after its custom element mounts.
    // Keep the saved value authoritative until that initial layout is usable.
    // A note deleted or removed while this waits has no editor left to measure: the restore stops there.
    const restoring = () => current() && !deleted && Boolean(canvas);
    void (async () => {
      const cancelled = new Promise(resolve => { cancelPositionRestore = () => resolve(false); });
        const ready = (async () => {
          await new Promise(resolve => requestAnimationFrame(resolve));
          if (!restoring()) return;
          await Promise.all([linksReady, ...[...canvas.querySelectorAll('img')].map(image => {
            // Offscreen lazy media must not delay the visible editor.
            if (image.complete || image.loading === 'lazy' || !image.decode) return;
            return image.decode().catch(() => {});
          })]);
          await new Promise(resolve => requestAnimationFrame(resolve));
          return true;
        })();
        const settled = await Promise.race([ready, cancelled]);
        if (!restoring() || positionIntent !== restoreIntent) return;
        // This task never blocks load. Slow successful media can still restore
        // the saved position; any human engagement cancels that late movement.
        if (!settled) return;
        scroller.scrollTop = restorePosition;
        positionReady = true;
    })();
    return true;
  }

  let readReplacement = null;

  const controller = {
    el: pane, type: 'doc', tab,
    retainRecovery,
    freezeRecovery,
    setDeletionPending(value) {
      if (destroyed) return;
      deletionPending = value;
      canvas?.setAttribute('editable', String(writesOn()));
      q('#title').disabled = !writesOn();
      renderPath();
    },
    showDeletion(result) {
      if (destroyed) return;
      if (result.status !== 'deleted') {
        q('#banner').innerHTML = '<div class="bw-conflict">Deletion is unconfirmed. Open Deleted notes to check it or recover a separate copy.</div>';
        return;
      }
      showRemoved('<p>This note was deleted. Its snapshot is retained; you can recover a separate copy.</p><button class="bw-btn" data-deleted-notes>Deleted notes</button>');
    },
    // A cloud sync removed this note from this computer's library (P4, #7; renderer/src/sync-follow.js). The tab
    // shows the removed state a local deletion shows. Words not saved yet are kept first, as a retained draft (the
    // store a failed save and quit use), and editing stops before that, so nothing is typed into a note that is gone.
    // Until the words are kept nothing on screen goes: if keeping them fails, they stay, read-only, and the tab will
    // not close. A later sync that brings the note back reloads it (refresh).
    async removedBySync(changedId) {
      if (destroyed || deleted || removing || !canvas || !paper || connectionChanged()) return;
      if (changedId && changedId !== 'bp:' + slug() && changedId !== slug()) return;
      const id = slug(), generation = loadGeneration, editor = canvas;
      const current = () => !destroyed && generation === loadGeneration && canvas === editor && id === slug() && !connectionChanged();
      removing = true;
      try {
        // The run names what it removed; a later run may already have brought the note back.
        let present = true;
        try { present = Boolean(await fetchPaper()); } catch { present = false; }
        if (!current()) return;
        if (present) { removing = false; return controller.refresh(changedId); }
        removedBySync = true;
        const focus = document.activeElement;
        const hadEditorFocus = canvas.contains(focus) || q('#title') === focus;
        canvas.setAttribute('editable', 'false'); q('#title').disabled = true; renderEditState(); renderPath();
        setSaveState('Removed by sync', 'error');
        // Disabling the editor may blur it before the recovery write can finish.
        if (hadEditorFocus && document.activeElement === document.body) {
          const notice = q('#save-state');
          notice.tabIndex = -1;
          notice.focus({ preventScroll: true });
        }
        // A save already under way fails now (its note is gone); let it finish before the words are read.
        const started = Date.now();
        while (saving && current() && Date.now() - started < 6000) await new Promise(resolve => setTimeout(resolve, 50));
        if (!current()) return;
        const unsaved = Boolean(composing.size || titleDirty || pendingRetry || saving || gone.size || canvas.hasPendingChanges?.());
        let kept = false;
        if (unsaved) {
          try {
            const receipt = await retainRecovery();
            if (!receipt?.key || !receipt.current) throw new Error('The words changed while they were being kept.');
            kept = true;
          } catch (error) {
            if (!current()) return;
            q('#banner').innerHTML = `<div class="bw-conflict" data-removed-by-sync><strong>This note was deleted on another device, and sync removed it here.</strong> Your unsaved words could not be kept as a retained draft (${esc(errorMessage(error))}). They stay on screen, read-only: copy them before you close this tab.</div>`;
            return;
          }
          if (!current()) return;
        }
        pendingRetry = null; titleDirty = false; gone.clear(); back.clear(); letGoOfWords();
        showRemoved(`<p>This note was deleted on another device, and sync removed it here.${kept ? ' Your unsaved words are kept as a retained draft.' : ''}</p>${kept ? '<button class="bw-btn" data-retained-drafts>View retained drafts</button>' : ''}`);
        q('[data-retained-drafts]')?.addEventListener('click', () => ctx.openRetainedDrafts?.());
      } finally { removing = false; replayRefresh(); }
    },
    async renameTitle(title) {
      if (destroyed || !paper || !canvas) throw new Error('Wait for this Paper to open before renaming it.');
      if (hasUnsavedWork()) throw new Error('Finish saving your Paper edits before renaming the tab.');
      // Use the same captured owner, pending-write guard and retained failure
      // draft as the document title field. Never obtain a fresh ambient binding.
      const field = q('#title');
      field.value = title;
      await field.onchange();
      if (titleDirty || paper.title !== title) throw new Error('Title was not saved. Your title edit remains in the Paper for retry or discard.');
      return paper.title;
    },
    syncStatus: showSyncWaiting,
    connectionChanged() {
      renderBanner(); renderMeta(true); renderProposals(); sendUnsent();
      if (connectionChanged() && paper?.binding && !hasUnsavedWork() && !deleted) return load({ rebind: true, quiet: true });
    },
    localReady() {
      if (destroyed) return;
      if (connectionChanged() && paper?.binding) return controller.connectionChanged();
      if (loadFailed) return load();
      if (canvas && !saving && !pendingRetry && !canvas.hasPendingChanges?.()) return controller.refresh();
      // Retry an unanswered save only on its original connection and revision.
      if (canvas && !saving && pendingRetry?.away) q('#conflict [data-act="retry"]')?.click();
    },
    async openReadPaper(target) {
      if (destroyed || !target.paperOwner || target.id !== slug() || target.id !== tab.path.at(-1) || hasUnsavedWork() || deleted) return false;
      if (readReplacement?.id === target.id && readReplacement.owner === target.paperOwner) return readReplacement.result;
      // An inactive tab restored from disk may still be opening under its saved owner.
      if (paper ? !connectionChanged() : tab.paperOwner === target.paperOwner) return false;
      const pending = { id: target.id, owner: target.paperOwner, result: load({ readOwner: target.paperOwner, quiet: true }) };
      readReplacement = pending;
      try { return await pending.result; }
      finally { if (readReplacement === pending) readReplacement = null; }
    },
    canClose() {
      if (preparationLock) { toast('This paper is held for profile preparation. Keep it open until preparation is resolved.', 'error'); return false; }
      if (!hasUnsavedWork()) return true;
      canvas?.flushPendingChanges?.(); toast('Finish saving this paper before closing it. If saving failed, retry or discard the unsaved edits.', 'error'); return false;
    },
    async refresh(changedId, { checkRemoval = false } = {}) {
      if (destroyed || (changedId && changedId !== 'bp:' + slug() && changedId !== slug())) return;
      // Replay after mounting, an in-flight refresh, or the retention of unsaved words after removal.
      if (refreshing || removing || (!canvas && !deleted)) {
        if (!pendingRefresh?.checkRemoval || checkRemoval) pendingRefresh = { changedId, checkRemoval };
        return;
      }
      if (deleted && !canvas) return load({ quiet: true });
      if (hasUnsavedWork() && !checkRemoval) return;
      refreshing = true;
      const id = slug(), beforeRev = rev, generation = loadGeneration;
      const current = () => !destroyed && generation === loadGeneration && slug() === id;
      try {
        let fresh;
        try { fresh = await fetchPaper(); }
        catch (error) {
          if (checkRemoval && current() && (error?.status === 404 || errorCode(error) === 'not_found')) {
            return await controller.removedBySync(id);
          }
          throw error;
        }
        if (!current() || !fresh || removing || deleted || hasUnsavedWork()) return;
        const proposals = await api.docs.paperProposals(id, paper?.binding).catch(() => []);
        const edit = await api.docs.agentEdit('bp:' + id, paper?.binding);
        const allowed = () => current() && !removing && !deleted && rev === beforeRev && !hasUnsavedWork();
        const apply = () => {
          if ((fresh.rev !== rev || mergeAfterSave) && canvas) {
            // A focused canvas may queue applyServerBlocks while retaining its
            // old baseline. Never stamp that old content with a newer revision.
            if (!canvas.applyServerBlocksIfIdle?.(forEditor(fresh.blocks || []))) return false;
            rev = fresh.rev; mergeAfterSave = false; lastAcked.reset(fresh); setSaveState('Saved · rev ' + rev, 'saved');
          }
          paper = { ...fresh, proposals };
          if (fresh.title && fresh.title !== tab.title) {
            tab.title = fresh.title;
            q('#title').value = fresh.title;
            ctx.tabChanged(tab);
          }
          syncTitleRow(); return true;
        };
        // Older bundles have no synchronous acceptance contract. Keep their
        // revision pinned so subsequent input remains protected by server 412.
        if (fresh.rev !== rev && !canvas?.applyServerBlocksIfIdle) {
          if (allowed()) setSaveState('Update available · reload');
          return;
        }
        if (edit && !edit.undoUnavailable && !edit.undone && edit.beforeRev === beforeRev && edit.afterRev === fresh.rev) await presence.run(edit, apply, allowed);
        else if (allowed()) apply();
        if (current() && !removing && !deleted) { renderProposals(); renderMeta(); renderLinks(); renderPath(); }
      } catch (error) { console.warn('Paper refresh:', error); }
      finally { refreshing = false; replayRefresh(); }
    },
    navigate() { presence.stop(); return load(); },
    savePosition() { if (positionReady && !destroyed) tab.scroll = scroller.scrollTop; },
    focus() { focusPaperCanvas(canvas); },
    isDirty: hasUnsavedWork,
    lockForQuit() {
      if (quitLock) throw new Error('This note is already settling for quit.');
      if (composing.size) throw new Error('Finish composing text before quitting.');
      const lock = {}, priorInert = pane.inert;
      quitLock = lock; pane.inert = true;
      return () => { if (quitLock === lock) { quitLock = null; pane.inert = priorInert || Boolean(preparationLock); } };
    },
    // Before the app quits: send what is still pending, wait briefly, and keep as a retained draft what did not arrive.
    async settle({ timeoutMs = 6000 } = {}) {
      const prove = (result, assertCurrent) => Object.defineProperty(result, 'assertCurrent', { value: assertCurrent });
      if (destroyed) return { saved: false, kept: false, error: 'The note closed before its words were checked.' };
      if (!canvas || !paper) return prove({ saved: true }, () => !destroyed && !canvas);
      await finishSaving({ timeoutMs });
      await sourceKept; // leaving the source for this can keep it as a draft
      // Preparation keeps navigation frozen until restart even when every edit
      // is saved. Its lock alone must not trigger a write through closed admission.
      try {
        if (!hasUnsavedContent() && (!preparationLock || preparationLock.assertCurrent?.())) {
          // Legacy development tours have no profile recovery capability. A
          // saved note still has a verifiable projection; unsaved retention does
          // continue to require its owning profile's token.
          const fingerprint = JSON.stringify(recoveryDraft({ requireToken: false })), editor = canvas, token = paper.recoveryToken, owner = tab.paperOwner, profile = state.profileId, generation = loadGeneration;
          return prove({ saved: true }, () => { try { return !destroyed && canvas === editor && paper?.recoveryToken === token && owner === tab.paperOwner && profile === state.profileId && generation === loadGeneration && !hasUnsavedContent() && fingerprint === JSON.stringify(recoveryDraft({ requireToken: false })); } catch { return false; } });
        }
        // Preparation already made an immutable copy before admission closed.
        // Read it through the owning store; a key or an old notice alone is not proof.
        if (preparationLock?.receipt?.key && preparationLock.assertCurrent()) {
          const lock = preparationLock, record = await api.paperDrafts.read(lock.receipt.key);
          const stable = value => JSON.stringify(value, (_, v) => v && !Array.isArray(v) && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v);
          if (preparationLock !== lock || !lock.assertCurrent() || record.key !== lock.receipt.key || record.content?.profileId !== state.profileId ||
            record.content.documentId !== slug() || record.content.paperOwner !== tab.paperOwner || stable(record.content.draft) !== stable(lock.draft))
            throw new Error('The retained preparation copy no longer matches this note. Keep it open.');
          return prove({ saved: false, kept: true }, lock.assertCurrent);
        }
        const receipt = await retainRecovery();
        if (!receipt.current) throw new Error('The note changed while retaining its words. Keep it open and retry.');
        await api.paperDrafts.markUnsaved({ id: slug(), paperOwner: tab.paperOwner || null, key: receipt.key, session: recoverySession, ...writtenOn() });
        // Written now, so the next save that lands clears it even if this quit is refused and the window stays.
        markedHere = true; letGoOfWords(receipt.words);
        if (!receipt.assertCurrent()) throw new Error('The note changed while marking its retained words. Keep it open and retry.');
        return prove({ saved: false, kept: true }, receipt.assertCurrent);
      }
      catch (error) { return { saved: false, kept: false, error: String(error?.message || error) }; }
    },
    // A send that mentions this note waits for its edits to arrive (shared/note-mention.js#settleMentionedNotes).
    finishSaving,
    // The note the editor holds now. During an in-tab navigation tab.path already names the next note while this
    // one is still mounted (and may still be saving); a mention of it must find this pane.
    mountedId: () => slug(),
    flush: () => canvas?.flushPendingChanges?.(),
    markdown: () => blocksToMarkdown(canvas?.blocks || paper?.blocks || []),
    destroy() {
      if (!waits()) letGoOfWords(); else if (saving) holdWords(); // the answer can take a while, and the window can go
      stopWatching();
      try { if (hasUnsavedContent()) lastWords = { id: slug(), owner: tab.paperOwner || null, token: paper.recoveryToken, draft: recoveryDraft(), held: inEditor(), whole: true, landed: !pendingRetry && !gone.size && !canvas.hasPendingChanges?.(), title: titleDirty ? q('#title').value.trim() : null, on: writtenOn() }; } catch {}
      // What stands in Markdown source is not in the editor until it is taken in below.
      if (lastWords && lastWords.draft.snapshot.mode !== 'rich') lastWords.whole = false;
      destroyed = true; openTabs.delete(recoverySession); cancelPositionRestore(); for (const event of positionEvents) scroller.removeEventListener(event, takePosition); presence.destroy(); outline.destroy(); links.destroy(); try { canvas?.flushPendingChanges?.(); } catch {}
      if (lastWords && !lastWords.whole && canvas._mode === 'rich') Object.assign(lastWords, { held: inEditor(), whole: true });
      pane.remove();
      // Words that wait for a choice or a new try are not on their way: they are kept now, also while the other's note is read.
      if (!saving || pendingRetry) void keepLastWords();
    },
  };
  void load();
  return controller;
}
