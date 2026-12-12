import { agentPresence } from '../agent-presence.js';
import { renderAgentUndo } from '../agent-undo.js';
// Barkpark paper work tab: hosts Barkpark's own <bp-paper-canvas> (vendored bundle) over a real paper.
// Edits leave the canvas as bp-canvas-ops batches; each batch is applied through the fenced ops endpoint
// with the paper's revision, acknowledged on success, and the server echo is fed back so minted ids land.
import { el, esc, iconHtml, relativeTime, toast, errorCode, errorMessage, inlineMarkdownHtml } from '../ui.js';
import { state } from '../state.js';
import { askConfirm } from '../dialogs.js';
import { htmlToBlocks, blocksToMarkdown } from '../../../shared/portabledoc.js';
import { normaliseOps, reinsertMoves } from '../../../shared/ops.js';
import { ensureCanvasBundle } from '../canvas-bundle.js';
import { focusPaperCanvas } from '../canvas-focus.js';
import { exportButton } from '../note-export-menu.js';
import { noteOutline } from '../note-outline.js';
import { syncConflictCard } from '../sync-conflict.js';

const api = window.barkdown;

export function mountPaper(tab, host, ctx) {
  const pane = el(`<div class="bw-pane bw-doc-pane bw-paper-pane"><div class="bw-path" id="path"></div><div class="bw-current-pane" id="current"><div class="bw-document bw-paper-document"><div class="bw-kicker"><span id="kicker">Barkpark / Paper</span><span class="bw-doc-meta" id="meta"></span><span class="bw-save-state" id="save-state"></span></div><textarea class="bw-doc-title" id="title" rows="1" aria-label="Paper title" placeholder="Untitled"></textarea><div id="banner"></div><div id="agent-edit"></div><div id="proposals"></div><div id="sync-conflict"></div><div id="conflict"></div><div class="bw-find" id="find" hidden><input id="find-q" type="text" placeholder="Find" aria-label="Find in paper"><span class="bw-find-count" id="find-count"></span><button type="button" class="bw-btn" id="find-prev" title="Previous (Shift+Enter)" aria-label="Previous match">↑</button><button type="button" class="bw-btn" id="find-next" title="Next (Enter)" aria-label="Next match">↓</button><input id="find-r" type="text" placeholder="Replace with" aria-label="Replace with"><button type="button" class="bw-btn" id="find-replace">Replace</button><button type="button" class="bw-btn" id="find-replace-all">All</button><button type="button" class="bw-btn" id="find-close" title="Close (Esc)" aria-label="Close find">×</button></div><div class="bp-paper-host" id="canvas-host"></div><div class="bw-doc-links" id="links"></div><div class="bw-doc-state" id="state"></div></div></div></div>`);
  host.appendChild(pane);
  const q = s => pane.querySelector(s);
  // The receipt shares the existing metadata line; its arrival must not move
  // the editor while a person reads, selects text or takes over an agent edit.
  q('.bw-kicker').insertBefore(q('#agent-edit'), q('#save-state'));
  const presence = agentPresence(pane, () => q('.ProseMirror'), q('#current'));
  let refreshing = false, pendingRefresh = null;
  const updateUndo = () => renderAgentUndo(q('#agent-edit'), 'bp:' + slug(), rev, async () => { if (hasUnsavedWork()) throw new Error('Finish saving your edit before Undo.'); presence.stop(); await api.docs.undoAgentEdit('bp:' + slug(), q('#agent-edit').dataset.editId, paper?.binding); await controller.refresh(); ctx.libraryChanged(); }, paper?.binding);
  let paper = null, unsavedMarked = false;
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
  let lastAcked = [];
  let destroyed = false;
  let saving = 0;
  let loadGeneration = 0;
  let mountedPath = [...tab.path];
  let mountedSource = tab.source;
  let inputVersion = 0;
  let preparationLock = null, quitLock = null;
  const recoverySession = crypto.randomUUID(), composing = new Set();
  pane.addEventListener('compositionstart', event => { composing.add(event.target); inputVersion++; }, true);
  pane.addEventListener('compositionend', event => { composing.delete(event.target); inputVersion++; }, true);
  pane.addEventListener('input', () => { inputVersion++; }, true);
  let titleDirty = false;
  let titleSaving = false;
  let pendingRetry = null;
  let latestSeq = null;
  let mergeAfterSave = false;
  let navigationMismatch = false;
  const slug = () => mountedPath.at(-1);
  const hasUnsavedContent = () => Boolean(composing.size || deletionPending || saving || titleDirty || pendingRetry || canvas?.hasPendingChanges?.());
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

  function recoveryDraft({ requireToken = true } = {}) {
    if (destroyed || !canvas || !paper || requireToken && !paper.recoveryToken) throw new Error('Paper recovery is unavailable. Keep the editor open.');
    if (composing.size) throw new Error('Finish composing text before preparing this profile.');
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
  async function retainRecovery() {
    const draft = recoveryDraft(), token = paper.recoveryToken, editor = canvas, generation = loadGeneration;
    // Compare the live projection too: toolbar/node transactions may not emit a
    // DOM input event. The receipt never clears dirty state or says Saved.
    const fingerprint = JSON.stringify(draft), owner = tab.paperOwner, profile = state.profileId;
    const receipt = await api.paperDrafts.retain(token, draft);
    const assertCurrent = () => {
      if (destroyed || editor !== canvas || generation !== loadGeneration || paper?.recoveryToken !== token || owner !== tab.paperOwner || profile !== state.profileId) return false;
      try { return fingerprint === JSON.stringify(recoveryDraft()); } catch { return false; }
    };
    return { ...receipt, current: assertCurrent(), assertCurrent };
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
    const draft = recoveryDraft(), fingerprint = JSON.stringify(draft);
    const token = paper.recoveryToken, editor = canvas, generation = loadGeneration;
    const priorInert = pane.inert, lock = {};
    preparationLock = lock; pane.inert = true;
    renderEditState();
    const release = () => {
      if (preparationLock !== lock) throw new Error('Paper preparation freeze ownership changed.');
      preparationLock = null; pane.inert = priorInert;
      renderEditState();
    };
    const assertCurrent = () => {
      if (destroyed || preparationLock !== lock || !pane.inert || canvas !== editor || generation !== loadGeneration || paper?.recoveryToken !== token) return false;
      try { return fingerprint === JSON.stringify(recoveryDraft()); } catch { return false; }
    };
    lock.assertCurrent = assertCurrent;
    try {
      const receipt = retain ? await retain(token, draft) : { profileId: state.profileId };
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

  function setSaveState(text, kind = '') { q('#save-state').textContent = text; q('#save-state').dataset.kind = kind; }
  function themeAttr() { const t = document.documentElement.dataset.theme; return t || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'); }

  async function fetchPaper() { return api.barkpark.get(slug(), paper?.binding, tab.paperOwner || null); }

  function replayRefresh() {
    if (!pendingRefresh || refreshing || removing) return;
    const { changedId, checkRemoval } = pendingRefresh;
    pendingRefresh = null;
    void controller.refresh(changedId, { checkRemoval });
  }

  function renderMeta() {
    updateUndo();
    if (!paper) return;
    const crumbs = ctx.pagePath ? ctx.pagePath(slug(), 'barkpark', tab.paperOwner) : [];
    q('#kicker').textContent = crumbs.length > 1 ? crumbs.join(' / ') : '';
    renderEditState();
  }
  function renderEditState() {
    if (!paper) return;
    q('#meta').textContent = `${preparationLock || pane.closest('[inert]') ? 'Editing paused' : connectionChanged() ? 'Original connection required' : writesOn() ? 'Editing live' : 'Read-only'} · edited ${relativeTime(paper.updatedAt)}${paper.draft && paper.paperOrigin?.kind !== 'local' ? ' · draft' : ''}${paper.blocks ? '' : ' · HTML body'}`;
  }

  // Barkpark derives a paper's title from its first heading, so when the document opens with one the
  // heading is the title row (Notion's model) and the separate input would only duplicate it.
  function syncTitleRow() {
    const first = canvas?._editor?.state?.doc?.firstChild;
    const headed = first ? first.type.name === 'heading' : /^heading$|^h[1-3]$/.test(canvas?.blocks?.[0]?.type || '');
    q('#title').hidden = Boolean(headed);
    q('#canvas-host').classList.toggle('bp-paper-host--titled', Boolean(headed));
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
      node.querySelector('[data-act="enable"]').onclick = async () => { try { state.settings = await api.settings.set({ barkpark: { writes: true } }); toast('Live editing enabled for Barkpark papers'); if (canvas && paper?.blocks) { canvas.setAttribute('editable', 'true'); q('#title').disabled = false; renderBanner(); renderMeta(); } else load(); } catch (error) { toast(error.message, 'error'); } };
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

  async function renderLinks() {
    const host = q('#links');
    const id = slug(), generation = loadGeneration;
    let backlinks = [];
    let history = [];
    try { backlinks = await api.barkpark.backlinks(id, paper?.binding); } catch {}
    try { history = await api.barkpark.history(id, paper?.binding); } catch {}
    if (destroyed || generation !== loadGeneration || id !== slug()) return;
    host.innerHTML = [
      backlinks.length ? `<h3>Backlinks</h3>${backlinks.map(d => `<button data-open="${esc(d.id)}">${iconHtml('file-text')}<span>${esc(d.title)}</span><small>links here</small></button>`).join('')}` : '',
      history.length ? `<h3>History</h3>${history.slice(0, 8).map(r => `<div class="bw-rev"><span>rev ${esc(String(r.rev).slice(0, 8))}</span><span>${esc(r.summary || '')}</span><span>${esc(r.actor || '')} · ${esc(relativeTime(r.at))}</span></div>`).join('')}` : '',
    ].join('');
    host.querySelectorAll('[data-open]').forEach(b => { b.onclick = () => { if (connectionChanged()) return toast('Restore this Paper’s original connection before following its links.', 'error'); ctx.openLinked(tab, b.dataset.open, 'barkpark'); }; });
  }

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
      if (accept && canvas) canvas.flushPendingChanges();
      const result = await api.docs.resolvePaperProposal(slug(), id, accept, rev, paper?.binding);
      if (result.conflict) { toast('The paper changed on the server; reloading before applying.', 'error'); await load(); return; }
      toast(accept ? 'Change applied on Barkpark' : 'Proposal discarded');
      await load();
      ctx.libraryChanged();
    } catch (error) { toast(error.message, 'error'); }
  }

  function clearOwnMark() {
    if (!markedHere) return;
    markedHere = false; unsavedMarked = false;
    api.paperDrafts.clearUnsaved?.({ id: slug(), paperOwner: tab.paperOwner || null }).catch(() => {});
  }
  function showConflict(server) {
    const box = q('#conflict');
    box.innerHTML = '';
    const node = el(`<div class="bw-conflict"><strong>Someone else changed this paper</strong> (server is at rev ${esc(server.rev)}, you were editing rev ${esc(rev)}). Your unsaved edits are still on screen.<div><button data-act="theirs">Load the server version</button><button data-act="mine">Re-apply my edit on top</button></div></div>`);
    node.querySelector('[data-act="theirs"]').onclick = () => { clearOwnMark(); paper = server; rev = server.rev; lastAcked = server.blocks || []; canvas?.resolveConflictWithServerBlocks(server.blocks || []); pendingRetry = null; mergeAfterSave = false; box.innerHTML = ''; setSaveState('Loaded rev ' + rev); renderMeta(); };
    node.querySelector('[data-act="mine"]').onclick = async () => { box.innerHTML = ''; if (pendingRetry) { const { ops, seq } = pendingRetry; pendingRetry = null; rev = server.rev; mergeAfterSave = true; await applyOps(ops, seq); } };
    box.appendChild(node);
  }

  async function applyOps(ops, seq) {
    if (!ops?.length) return;
    const id = slug(), editor = canvas, generation = loadGeneration;
    const current = () => !destroyed && generation === loadGeneration && editor === canvas && id === slug();
    saving++;
    setSaveState('Saving…', 'saving');
    try {
      const baseline = canvas?.blocks || lastAcked;
      const shaped = normaliseOps(ops, baseline);
      let result;
      try {
        result = await api.barkpark.applyOps(id, shaped.ops, rev, paper?.binding);
      } catch (error) {
        // Older servers reject move-block; re-express the reorder as remove + re-insert and try once more.
        const alt = /known DocPatchOp/.test(error.message) && shaped.ops.some(o => o.op === 'move-block') ? reinsertMoves(shaped.ops, baseline) : null;
        if (!alt) throw error;
        result = await api.barkpark.applyOps(id, alt, rev, paper?.binding);
      }
      if (!current()) return;
      rev = result.rev ?? rev;
      canvas.acknowledgeOps(seq, true);
      // "Saved" only when nothing newer is queued: acknowledging may flush the next batch at once, and an edit made
      // during this request is still debouncing in the canvas. Either way the paper is not saved yet.
      if (seq === latestSeq && !canvas.hasPendingChanges?.()) setSaveState('Saved · rev ' + rev, 'saved');
      if (pendingRetry?.seq !== seq) { pendingRetry = null; q('#conflict').innerHTML = ''; }
      if (unsavedMarked) { unsavedMarked = false; markedHere = false; api.paperDrafts.clearUnsaved?.({ id, paperOwner: tab.paperOwner || null }).catch(() => {}); }
      renderMeta();
      // Echo: minted ids for new blocks come back on the paper itself.
      try {
        const echoRev = rev;
        const fresh = await api.barkpark.get(id, paper?.binding, tab.paperOwner || null);
        // An older echo may arrive after the next acknowledged batch. Never roll its baseline back.
        if (current() && echoRev === rev && seq === latestSeq && fresh?.blocks) {
          lastAcked = fresh.blocks;
          paper = { ...paper, ...fresh, proposals: paper.proposals };
          // After a conflict re-apply the server holds another writer's blocks too; with nothing pending locally, take the server truth.
          if (mergeAfterSave && !canvas.hasPendingChanges()) canvas.resolveConflictWithServerBlocks(fresh.blocks);
          else canvas.applyServerBlocks(fresh.blocks);
          mergeAfterSave = false;
          renderMeta();
          if (paper.title && tab.title !== paper.title) { tab.title = paper.title; q('#title').value = paper.title; ctx.tabChanged(tab); ctx.libraryChanged(); }
          syncTitleRow();
        }
      } catch {}
      if (current()) ctx.documentChanged({ id: 'bp:' + id, title: paper.title });
    } catch (error) {
      if (!current()) return;
      const code = errorCode(error);
      if (code === 'precondition_failed' || error.status === 412) {
        let server = null;
        try { server = await api.barkpark.get(id, paper?.binding, tab.paperOwner || null); } catch {}
        if (!current()) return;
        // The refusal proves these words are not on the note, which is already past rev (main/paper-unsaved.js).
        pendingRetry = { ops, seq, refusedRev: Math.max(Number(server?.rev) || 0, rev + 1) };
        setSaveState('Conflict', 'error');
        if (server) showConflict(server); else toast('Conflict, and the server copy could not be fetched.', 'error');
      } else if (code === 'writes_disabled') {
        setSaveState('Read-only', 'error');
        toast(errorMessage(error), 'error');
        renderBanner();
      } else {
        setSaveState('Not saved', 'error');
        // No answer, or the server failed: the library is away. It restarts by itself and this save is sent again then.
        const away = !code && /^5\d\d\b|fetch failed|ECONNREFUSED|ECONNRESET|socket hang up|timed out|timeout|is not running|stopped answering/i.test(errorMessage(error));
        pendingRetry = { ops, seq, connectionChanged: code === 'paper_connection_changed', away };
        // The words are made durable now, not at quit: a retained draft outlives this window.
        const failedRev = rev;
        retainRecovery().then(receipt => { if (!receipt?.key || !current()) return; unsavedMarked = true; markedHere = true; return api.paperDrafts.markUnsaved?.({ id, paperOwner: tab.paperOwner || null, key: receipt.key, rev: failedRev }); })
          .then(() => { const kept = q('#conflict [data-kept]'); if (kept) kept.hidden = false; }).catch(() => {});
        // Tell the canvas the batch was refused, or every later edit stays queued behind it. It keeps the author's
        // state and, on the next edit, diffs against the last saved blocks, so the refused change rides along —
        // a vetoed batch (say, one that would empty the paper) then saves as soon as the author writes again.
        const discarded = canvas.discardInflightOps?.(seq) === true;
        const box = q('#conflict');
        box.innerHTML = '';
        const message = /known DocPatchOp/.test(error.message) && ops.some(o => o.op === 'move-block') ? 'Moving blocks needs the newer Barkpark server (move-block landed on main; this server predates it). Your edit is still on screen.' : away ? 'The library did not answer. It restarts by itself and your words are sent again then.' : errorMessage(error);
        const node = el(`<div class="bw-conflict"><strong>Could not save:</strong> ${esc(message)} <span data-kept hidden>Your words are kept as a retained draft.</span> <button data-act="retry">Retry</button><button data-act="discard">Discard unsaved edits</button></div>`);
        // After a discard the canvas re-diffs on Retry (resending the old ops would land an insert twice); an older
        // canvas without the seam keeps the batch in flight and Retry resends it as before.
        node.querySelector('[data-act="retry"]').onclick = async () => { box.innerHTML = ''; const p = pendingRetry; pendingRetry = null; if (discarded) { setSaveState('Saving…', 'saving'); if (!canvas.resendPendingOps?.()) setSaveState('Saved · rev ' + rev, 'saved'); } else if (p) await applyOps(p.ops, p.seq); };
        node.querySelector('[data-act="discard"]').onclick = async () => {
          if (saving || !await askConfirm('Discard the unsaved edits and load the saved paper? This cannot be undone.', { title: 'Discard unsaved edits?', confirm: 'Discard edits' })) return;
          if (!current() || saving) return;
          // Fetch before discarding; an offline read must leave the draft and Retry available.
          const expected = latestSeq, expectedInput = inputVersion;
          try {
            const fresh = await api.barkpark.get(id, paper?.binding, tab.paperOwner || null);
            if (!current() || saving || latestSeq !== expected || inputVersion !== expectedInput) return;
            editor.resolveConflictWithServerBlocks(fresh.blocks || []);
            paper = fresh; rev = fresh.rev; lastAcked = fresh.blocks || []; pendingRetry = null; clearOwnMark();
            box.innerHTML = ''; setSaveState('Loaded rev ' + rev); syncTitleRow(); renderMeta();
          } catch (failure) { toast('Could not load the saved paper: ' + errorMessage(failure), 'error'); }
        };
        box.appendChild(node);
        renderBanner();
      }
    } finally { saving--; }
  }

  function mountCanvas(blocks, editable, current) {
    if (!current()) return;
    const hostEl = q('#canvas-host');
    hostEl.innerHTML = '';
    hostEl.dataset.theme = themeAttr();
    canvas = document.createElement('bp-paper-canvas');
    canvas.setAttribute('editable', editable ? 'true' : 'false');
    canvas.acknowledgedSaves = true;
    canvas.blocks = blocks;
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
      latestSeq = seq;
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

  let loadFailed = false;
  // The removed state a deleted note shows: no editor, no edits, a notice with what can be recovered.
  function showRemoved(notice) {
    const focus = document.activeElement;
    const moveFocus = q('#canvas-host').contains(focus) || q('#title') === focus
      || q('#save-state') === focus || q('#sync-conflict').contains(focus);
    deleted = true; presence.stop(); canvas?.remove(); canvas = null; outline.watch(null);
    q('#title').disabled = true;
    q('#agent-edit').innerHTML = ''; q('#proposals').innerHTML = ''; q('#links').innerHTML = '';
    q('#banner').innerHTML = ''; q('#meta').textContent = '';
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
    try { fetched = await api.barkpark.get(id, readOwner ? undefined : paper?.binding, readOwner || tab.paperOwner || null, rebind); } catch (error) {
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
      markedHere = unsavedMarked = false;
    }
    api.paperDrafts.unsaved?.({ id, paperOwner: tab.paperOwner || null, rev: fetched.rev }).then(entry => {
      if (!entry || !current() || q('#conflict').children.length) return;
      unsavedMarked = true;
      // The note has moved on since these words were written (a conflict, or a writer after it): putting them back
      // replaces text the person has not seen here, so the notice says so before the press, and that newer text is
      // kept as a retained draft (the same store and viewer as quit retention) before anything is written.
      const MOVED = 'This note has changed since. Putting your words back replaces the newer text; it is kept in Retained drafts.';
      const shownRev = fetched.rev;
      const node = el(`<div class="bw-conflict" data-unsaved-words><strong>Words were not saved:</strong> the last time this note was open, a save did not reach the library. What you had written is kept as a retained draft from ${esc(new Date(entry.at).toLocaleString())}. <span data-moved${shownRev > entry.rev ? '' : ' hidden'}>${esc(MOVED)} </span><button data-act="restore">Put the words back</button><button data-act="drafts">View retained drafts</button><button data-act="dismiss">Dismiss</button></div>`);
      // Putting the words back is one revision-checked write: the note's present text goes to its history.
      node.querySelector('[data-act="restore"]').onclick = async event => {
        const button = event.currentTarget;
        if (!button.dataset.armed) { button.dataset.armed = '1'; button.textContent = 'Confirm: replace this note’s text with the kept words'; return; }
        button.disabled = true;
        try {
          if (!current() || hasUnsavedWork()) throw new Error('Finish saving your edit first.');
          if (!writesOn()) throw new Error(writeUnavailable());
          const record = await api.paperDrafts.read(entry.key), snapshot = record.content.draft.snapshot;
          if (!Array.isArray(snapshot?.blocks) || snapshot.mode === 'markdown') throw new Error('These words were kept as source text. Copy them from the retained drafts.');
          // Checked against the note as the library has it now: other writers may have moved it on since it opened.
          const now = await api.barkpark.get(id, paper.binding, tab.paperOwner || null);
          if (!current() || hasUnsavedWork()) throw new Error('Finish saving your edit first.');
          // Changed while the notice was open: nothing is written over text not shown here. The note reloads with
          // its newest text and the notice is drawn again for it, so the person decides on what they can see.
          if (now.rev !== shownRev) {
            node.remove();
            toast('This note changed while this notice was open. It now shows the newest text; decide again.', 'error', 8000);
            await load();
            return;
          }
          const moved = now.rev > entry.rev;
          if (moved) {
            try {
              await api.paperDrafts.retain(now.recoveryToken, { sessionId: recoverySession, inputVersion, baseRevision: now.rev, title: now.title || paper.title, snapshot: { mode: 'rich', blocks: now.blocks || [] } });
            } catch (failure) { throw new Error('The newer text could not be kept in Retained drafts, so the note was not changed: ' + errorMessage(failure)); }
            if (!current() || hasUnsavedWork()) throw new Error('Finish saving your edit first.');
          }
          const title = block => block?.role === 'title', stamp = Date.now().toString(36);
          const ops = [...(now.blocks || []).filter(b => b?.id && !title(b)).map(b => ({ op: 'remove-block', id: b.id })),
            ...snapshot.blocks.filter(b => !title(b)).map((b, i) => ({ op: 'append-block', block: { ...b, id: `kept-${stamp}-${i}` } }))];
          if (!ops.length) throw new Error('The retained draft holds no words.');
          await api.barkpark.applyOps(id, ops, now.rev, paper.binding);
          await api.paperDrafts.clearUnsaved({ id, paperOwner: tab.paperOwner || null });
          unsavedMarked = false; node.remove();
          if (moved) toast('The kept words are back in the note. The newer text they replaced is kept in Retained drafts.', 'info', 10000, { label: 'View retained drafts', run: () => ctx.openRetainedDrafts?.() });
          else toast('The kept words are back in the note. The text they replaced is in its history.');
          await load();
        } catch (error) { button.disabled = false; delete button.dataset.armed; button.textContent = 'Put the words back'; toast(errorMessage(error), 'error'); }
      };
      node.querySelector('[data-act="drafts"]').onclick = () => ctx.openRetainedDrafts?.();
      node.querySelector('[data-act="dismiss"]').onclick = () => { node.remove(); unsavedMarked = false; api.paperDrafts.clearUnsaved?.({ id, paperOwner: tab.paperOwner || null }).catch(() => {}); };
      q('#conflict').appendChild(node);
    }).catch(() => {});
    // Sync kept two versions of this note (P4 slice 3, #7): the card shows both until the person chooses. It has its
    // own slot, so a save that clears the save-conflict notices in #conflict leaves it in place.
    api.sync?.conflict('paper', id).then(view => {
      if (!view || !current() || q('#sync-conflict [data-sync-conflict]')) return;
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
    deleted = false; removedBySync = false;
    rev = paper.rev;
    lastAcked = paper.blocks || [];
    tab.title = paper.title;
    ctx.tabChanged(tab);
    q('#title').value = paper.title;
    q('#title').disabled = !writesOn();
    q('#title').oninput = () => {
      const field = q('#title');
      // Retain the old single-line title contract while allowing visual wrapping.
      if (/[\r\n]/.test(field.value)) { const caret = field.value.slice(0, field.selectionStart).replace(/[\r\n]/g, '').length; field.value = field.value.replace(/[\r\n]/g, ''); field.setSelectionRange(caret, caret); }
      inputVersion++; titleDirty = field.value.trim() !== paper.title;
    };
    q('#title').onkeydown = event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); q('#title').blur(); } };
    q('#title').onchange = async () => {
      if (titleSaving) return;
      const title = q('#title').value.trim() || paper.title;
      if (title === paper.title) { q('#title').value = paper.title; titleDirty = false; return; }
      inputVersion++;
      const ownerCanvas = canvas, ownsTitle = () => !destroyed && slug() === id && canvas === ownerCanvas;
      let succeeded = false; titleDirty = true; titleSaving = true; saving++;
      try { await api.barkpark.patchTitle(id, title, paper?.binding); if (!ownsTitle()) return; succeeded = true; paper.title = title; tab.title = title; titleDirty = q('#title').value.trim() !== title; q('#title-error')?.remove(); ctx.tabChanged(tab); ctx.libraryChanged(); toast('Title saved'); }
      catch (error) { if (ownsTitle()) {
        q('#title-error')?.remove();
        const message = el(`<div class="bw-conflict" id="title-error"><strong>Title not saved:</strong> ${esc(errorMessage(error))} <button data-act="retry-title">Retry</button><button data-act="discard-title">Discard title edit</button></div>`);
        message.querySelector('[data-act="retry-title"]').onclick = () => q('#title').onchange();
        message.querySelector('[data-act="discard-title"]').onclick = () => { if (titleSaving) return; q('#title').value = paper.title; titleDirty = false; message.remove(); };
        q('#title').after(message);
      } }
      finally { saving--; titleSaving = false; if (succeeded && ownsTitle() && titleDirty) q('#title').onchange(); }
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
    renderMeta(); renderBanner(); renderPath(); renderProposals();
    const linksReady = renderLinks();
    replayRefresh();
    if (positionIntent === restoreIntent) scroller.scrollTop = restorePosition;
    else return true;
    // The editor and image dimensions can arrive after its custom element mounts.
    // Keep the saved value authoritative until that initial layout is usable.
    void (async () => {
      const cancelled = new Promise(resolve => { cancelPositionRestore = () => resolve(false); });
        const ready = (async () => {
          await new Promise(resolve => requestAnimationFrame(resolve));
          if (!current()) return;
          await Promise.all([linksReady, ...[...canvas.querySelectorAll('img')].map(image => {
            // Offscreen lazy media must not delay the visible editor.
            if (image.complete || image.loading === 'lazy' || !image.decode) return;
            return image.decode().catch(() => {});
          })]);
          await new Promise(resolve => requestAnimationFrame(resolve));
          return true;
        })();
        const settled = await Promise.race([ready, cancelled]);
        if (!current() || positionIntent !== restoreIntent) return;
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
        const unsaved = Boolean(composing.size || titleDirty || pendingRetry || saving || canvas.hasPendingChanges?.());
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
        pendingRetry = null; titleDirty = false;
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
    connectionChanged() {
      renderBanner(); renderMeta(); renderProposals();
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
          if (fresh.rev !== rev && canvas) {
            // A focused canvas may queue applyServerBlocks while retaining its
            // old baseline. Never stamp that old content with a newer revision.
            if (!canvas.applyServerBlocksIfIdle?.(fresh.blocks || [])) return false;
            rev = fresh.rev; lastAcked = fresh.blocks || []; setSaveState('Saved · rev ' + rev, 'saved');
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
        await api.paperDrafts.markUnsaved({ id: slug(), paperOwner: tab.paperOwner || null, key: receipt.key, rev, ...(pendingRetry?.refusedRev ? { refusedRev: pendingRetry.refusedRev } : {}) });
        // Written now, so the next save that lands clears it even if this quit is refused and the window stays.
        unsavedMarked = true; markedHere = true;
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
    destroy() { destroyed = true; cancelPositionRestore(); for (const event of positionEvents) scroller.removeEventListener(event, takePosition); presence.destroy(); outline.destroy(); try { canvas?.flushPendingChanges?.(); } catch {} pane.remove(); },
  };
  void load();
  return controller;
}
