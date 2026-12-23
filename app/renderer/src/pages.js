// Notion-like page tree for the sidebar. Pages are local documents or Barkpark papers (ids "bp:<slug>");
// the tree itself (order, nesting, expansion) belongs to Barkdown and persists with the workspace.
// Everything in the library that is not placed in the tree lives in the Archive below it.
import { el, esc, iconHtml, toast } from './ui.js';
import { state, save } from './state.js';
import { bindPageMoves } from './page-move.js';
import { reducedReport } from './note-export-menu.js';
import { toggleMenu, hideMenus, menuOpen, moveMenuAnchor } from './menus.js';

export function ensurePages() {
  if (!state.pages) state.pages = { layoutVersion: 2, roots: [], children: {}, expanded: {}, archiveOpen: false, archiveFilter: '', cloudArchiveOpen: false, cloudArchiveFilter: '' };
  const pages = state.pages;
  if (!(Number.isInteger(pages.layoutVersion) && pages.layoutVersion >= 2)) {
    // Legacy roots mixed automatic discoveries with manual placements. The user chose
    // to archive loose cloud roots while preserving every nested group and its order.
    const roots = Array.isArray(pages.roots) ? pages.roots : [];
    const moved = roots.filter(key => typeof key === 'string' && key.startsWith('bp:') && !pages.children?.[key]?.length);
    if (moved.length) {
      pages.cloudLayoutMigration = { previousRoots: [...roots], moved: [...moved] };
      const loose = new Set(moved);
      pages.roots = roots.filter(key => !loose.has(key));
    }
    pages.cloudArchiveOpen = false;
    pages.cloudArchiveFilter = '';
    pages.layoutVersion = 2;
    save();
  }
  return state.pages;
}

export function pageKey(id, source, paperOwner) { return source === 'barkpark' ? (/^[a-f0-9]{64}$/.test(paperOwner || '') ? `bp:v1:${paperOwner}:${encodeURIComponent(id)}` : 'bp:' + id) : id; }
export function splitKey(key) {
  const owned = /^bp:v1:([a-f0-9]{64}):(.*)$/.exec(key);
  if (owned) { try { return { id: decodeURIComponent(owned[2]), source: 'barkpark', paperOwner: owned[1] }; } catch {} }
  return key.startsWith('bp:') ? { id: key.slice(3), source: 'barkpark', paperOwner: null } : { id: key, source: 'local' };
}

function allKeys() {
  return [...state.documents.map(d => d.id), ...state.barkparkDocs.map(d => pageKey(d.id, 'barkpark', d.paperOwner))];
}

function summaryFor(key) {
  const { id, source, paperOwner } = splitKey(key);
  return source === 'barkpark' ? state.barkparkDocs.find(d => d.id === id && (d.paperOwner || null) === paperOwner) : state.documents.find(d => d.id === id);
}

function cloudPaper(key) {
  const { source, paperOwner } = splitKey(key);
  if (source !== 'barkpark') return false;
  const origin = summaryFor(key)?.paperOrigin;
  return !(paperOwner && origin?.kind === 'local' && origin.profileId && origin.profileId === state.profileId);
}

export function parentOf(key) {
  const pages = ensurePages();
  for (const [parent, kids] of Object.entries(pages.children)) if (kids.includes(key)) return parent;
  return null;
}

export function pagePath(key) {
  const path = [];
  let current = key;
  let guard = 0;
  while (current && guard++ < 20) { const s = summaryFor(current); path.unshift(s ? s.title : ensurePages().labels?.[current] || splitKey(current).id); current = parentOf(current); }
  return path;
}

export function inTree(key) { const pages = ensurePages(); return pages.roots.includes(key) || Object.values(pages.children).some(kids => kids.includes(key)); }

export function removeFromTree(key) {
  const pages = ensurePages();
  pages.roots = pages.roots.filter(k => k !== key);
  for (const parent of Object.keys(pages.children)) pages.children[parent] = pages.children[parent].filter(k => k !== key);
}

export function addPage(key, parent = null, index = null) {
  const pages = ensurePages();
  if (key === parent) return;
  const summary = summaryFor(key);
  if (summary) (pages.labels ||= {})[key] = summary.title;
  if (parent && !inTree(parent)) pages.roots.push(parent);
  removeFromTree(key);
  const list = parent ? (pages.children[parent] = pages.children[parent] || []) : pages.roots;
  if (index == null || index > list.length) list.push(key); else list.splice(index, 0, key);
  if (parent) pages.expanded[parent] = true;
  save();
}

// Drop existing seeded documents at the root the first time, so the tree is not empty.
export function seedTree() {
  const pages = ensurePages();
  if (pages.seeded) return;
  for (const d of state.documents) if (!inTree(d.id)) pages.roots.push(d.id);
  pages.seeded = true;
  save();
}

// Prune pages whose document no longer exists.
function prune() {
  const pages = ensurePages();
  const known = new Set(allKeys());
  // A remote listing (or disconnect) is not evidence that a deliberately placed paper was deleted.
  const keep = key => known.has(key) || key.startsWith('bp:');
  pages.roots = pages.roots.filter(keep);
  for (const parent of Object.keys(pages.children)) { pages.children[parent] = pages.children[parent].filter(keep); if (!keep(parent) || !pages.children[parent].length) delete pages.children[parent]; }
}

export function renderPages(host, deps) {
  const pages = ensurePages();
  prune();
  const { openKey, isOpen, onNewPage, onNewSubpage, onDelete } = deps;
  const row = (key, depth) => {
    const s = summaryFor(key);
    const kids = pages.children[key] || [];
    const expanded = Boolean(pages.expanded[key]);
    const { source } = splitKey(key);
    const title = s?.title || pages.labels?.[key] || splitKey(key).id;
    return `<div class="bw-page" data-page="${esc(key)}" data-depth="${depth}" draggable="true" style="--depth:${depth}">
      <div class="bw-page-line">
        <button class="bw-nav bw-page-row ${isOpen(key) ? 'selected' : ''}" data-open="${esc(key)}" data-source="${source}" title="${esc(s?.excerpt || title)}"${kids.length ? ` aria-expanded="${expanded}"` : ''} aria-describedby="bw-page-keys-help">
        <span class="bw-page-toggle ${kids.length ? '' : 'empty'}" data-toggle="${esc(key)}" aria-hidden="true">${iconHtml(expanded ? 'chevron-down' : 'chevron-right', 12)}</span>
        ${iconHtml(cloudPaper(key) ? 'cloud' : 'file-text', 13)}<span class="bw-page-title">${esc(title)}</span>${s?.retained ? `<span class="bw-retained" title="Retained original: this profile’s notes live on Paper since the library switch">${iconHtml('lock', 10)}</span>` : ''}${s?.proposals ? '<span class="bw-dot" title="Pending proposal"></span>' : ''}
        <span class="bw-page-actions"><span data-add="${esc(key)}" title="Add a sub-page">${iconHtml('plus', 12)}</span><span data-more="${esc(key)}" title="Options">${iconHtml("ellipsis", 12)}</span></span>
        </button>
        <button class="bw-page-move" type="button" data-move="${esc(key)}" aria-label="Move ${esc(title)}" aria-describedby="bw-page-move-help" aria-pressed="false" title="Move page">${iconHtml('grip-vertical', 14)}</button>
      </div>
      ${expanded && kids.length ? `<div class="bw-page-children">${kids.map(k => row(k, depth + 1)).join('')}</div>` : ''}
    </div>`;
  };
  const treeHtml = pages.roots.length ? pages.roots.map(k => row(k, 0)).join('') : '<p class="bw-small bw-muted bw-page-empty">No pages yet. Add one with +, or pull a document up from the archive.</p>';
  const placed = new Set([...pages.roots, ...Object.values(pages.children).flat()]);
  const unplaced = allKeys().filter(k => !placed.has(k));
  const archiveSection = cloud => {
    const prefix = cloud ? 'bw-cloud-archive' : 'bw-archive';
    const open = cloud ? pages.cloudArchiveOpen : pages.archiveOpen;
    const filter = (cloud ? pages.cloudArchiveFilter : pages.archiveFilter) || '';
    const entries = unplaced.filter(k => cloudPaper(k) === cloud);
    const matches = entries.map(key => ({ key, s: summaryFor(key) })).filter(({ key, s }) => (s?.title || key).toLowerCase().includes(filter.toLowerCase()));
    const label = cloud ? 'Cloud archive' : 'Archive';
    const unavailable = cloud === (state.settings?.barkpark?.catalogKind !== 'local') && state.barkparkLibraryError && !state.barkparkDocs.length;
    if (cloud && !state.settings?.barkpark?.enabled && !entries.length) return '';
    return `<div class="bw-label bw-archive-label"><button class="bw-archive-toggle" id="${prefix}-toggle" aria-expanded="${Boolean(open)}">${iconHtml(open ? 'chevron-down' : 'chevron-right', 12)} ${label} <span class="bw-muted">${unavailable ? '—' : entries.length}</span></button></div>
      ${open ? `<div class="bw-archive" id="${prefix}"><input id="${prefix}-filter" type="search" placeholder="${unavailable ? 'Library unavailable' : 'Filter ' + entries.length + ' unplaced…'}" value="${esc(filter)}" aria-label="Filter ${label.toLowerCase()}">${matches.slice(0, 200).map(({ key, s }) => `<div class="bw-page" data-page="${esc(key)}" draggable="true"><button class="bw-nav bw-page-row bw-archive-row ${isOpen(key) ? 'selected' : ''}" data-open="${esc(key)}" data-source="${splitKey(key).source}" data-archive aria-describedby="bw-archive-keys-help" title="${esc(s?.excerpt || s?.title || '')}">${iconHtml(cloud ? 'cloud' : 'file-text', 13)}<span class="bw-page-title">${esc(s?.title || key)}</span><span class="bw-page-actions"><span data-place="${esc(key)}" title="Add to Pages">${iconHtml('arrow-left', 12)}</span>${splitKey(key).source === 'barkpark' ? `<span data-more="${esc(key)}" title="Options">${iconHtml('ellipsis', 12)}</span>` : ''}</span></button></div>`).join('')}${matches.length > 200 ? '<p class="bw-small bw-muted">Filter to see more.</p>' : ''}${!matches.length ? `<p class="bw-small bw-muted">${unavailable ? 'The library could not be loaded.' : entries.length ? 'No matching pages.' : 'No unplaced pages.'}</p>` : ''}</div>` : ''}`;
  };
  const libraryNotice = state.settings?.barkpark?.enabled && state.barkparkLibraryError ? `<div class="bw-library-notice" role="status" title="${esc(state.barkparkLibraryError)}"><span>${state.barkparkDocs.length ? 'Showing last known papers.' : 'Paper library unavailable.'}</span><button id="bw-library-retry" type="button">Retry</button></div>` : '';
  const creationNotice = (pages.noteCreation ? '<div class="bw-library-notice" role="status"><span>New page not confirmed.</span><button id="bw-note-retry" type="button">Retry</button></div>' : '')
    // A kept clip or chat-note request (clip-note.js): Retry checks the same note, Discard drops the request.
    + (deps.kept || []).filter(action => action.kept()).map(action => `<div class="bw-library-notice bw-kept-notice" role="status"><span>${esc(action.words.notice)}</span><button id="bw-${action.notice}-retry" type="button">Retry</button><button id="bw-${action.notice}-discard" type="button">Discard</button></div>`).join('');
  const importNotice = deps.importStatus ? `<div class="bw-library-notice" id="bw-import-status" role="status"><span>${esc(deps.importStatus)}</span></div>` : '';
  // Keep the live region mounted when a drop rebuilds the rows.
  let content = host.querySelector('.bw-pages-content');
  if (!content) {
    host.innerHTML = `<div class="bw-pages-content"></div>
      <span class="bw-page-move-copy" id="bw-page-move-help">Press Space or Enter to pick up and drop. Use Up and Down to reorder, Right to nest, Left to move out, or Escape to cancel.</span>
      <span class="bw-page-move-copy" id="bw-page-keys-help">Up and Down go between pages. Right shows sub-pages, Left hides them. Shift+F10 opens page actions.</span>
      <span class="bw-page-move-copy" id="bw-archive-keys-help">Up and Down go between pages. Shift+F10 opens page actions.</span>
      <div class="bw-page-move-copy" id="bw-page-move-status" role="status" aria-live="polite" aria-atomic="true"></div>`;
    content = host.querySelector('.bw-pages-content');
  }
  // A rebuild (a library refresh, a toggle, a menu action) must not drop keyboard focus on the body. An open
  // page menu moves to its page's new row; when the page is gone it closes and focus inside it goes back to
  // where the page was.
  const menuFocus = Boolean(pageMenu?.menu.contains(document.activeElement));
  const mark = focusMark(content, menuFocus ? pageMenu.row : document.activeElement);
  content.innerHTML = `<div class="bw-label bw-pages-label"><span>Pages</span><span class="bw-spacer"></span>${state.profileId && state.settings?.barkpark?.catalogKind === 'local' ? '<button class="bw-icon-button" id="bw-deleted-notes" title="Deleted notes" aria-label="Deleted notes">' + iconHtml('trash', 13) + '</button>' : ''}${state.profileId && state.settings?.barkpark?.catalogKind === 'local' ? '<button class="bw-icon-button" id="bw-import-markdown" title="Import Markdown files or a folder" aria-label="Import Markdown">' + iconHtml('folder-input', 13) + '</button>' : ''}${state.profileId && state.settings?.barkpark?.enabled && state.settings?.barkpark?.local?.enabled ? '<button class="bw-icon-button" id="bw-today-note" title="Today’s note" aria-label="Today’s note">' + iconHtml('calendar', 13) + '</button>' : ''}<button class="bw-icon-button" id="bw-new-page" title="New page" aria-label="New page">${iconHtml('plus', 13)}</button></div><div class="bw-pages" id="bw-pages">${treeHtml}</div>${importNotice}${creationNotice}${archiveSection(false)}${archiveSection(true)}${libraryNotice}`;
  const retry = host.querySelector('#bw-library-retry');
  if (pageMenu) {
    const again = menuOpen(pageMenu.menu) && findRow(content, mark?.open === pageMenu.key ? mark : { open: pageMenu.key, list: pageMenu.list });
    if (again && moveMenuAnchor(pageMenu.menu, again)) pageMenu.row = again;
    else closePageMenu();
  }
  if (!(pageMenu && menuFocus)) restoreFocus(content, mark);
  if (retry) retry.onclick = async () => { retry.disabled = true; retry.textContent = 'Refreshing…'; try { await deps.onRefresh?.(); } finally { retry.disabled = false; retry.textContent = 'Retry'; } };

  const setExpanded = (key, open) => { pages.expanded[key] = open; save(); renderPages(host, deps); };
  host.querySelectorAll('[data-open]').forEach(b => {
    b.onclick = e => {
      const t = e.target.closest('[data-toggle],[data-add],[data-more],[data-place]');
      if (t?.dataset.more == null && menuOpen('.bw-page-menu')) closePageMenu();
      if (t?.dataset.toggle != null) { setExpanded(t.dataset.toggle, !pages.expanded[t.dataset.toggle]); return; }
      if (t?.dataset.add != null) { onNewSubpage(t.dataset.add); return; }
      if (t?.dataset.place != null) { delete (ensurePages().archived ||= {})[t.dataset.place]; addPage(t.dataset.place, null); renderPages(host, deps); toast('Added to pages'); return; }
      if (t?.dataset.more != null) { showMenu(b, t.dataset.more, host, deps, t); return; }
      const { id, source, paperOwner } = splitKey(b.dataset.open);
      openKey(id, source, paperOwner);
    };
    b.oncontextmenu = e => { e.preventDefault(); showMenu(b, b.dataset.open, host, deps); };
    // The tree from the keyboard: Up/Down/Home/End go between visible rows of the same list, Right shows a
    // page's sub-pages and then enters them, Left hides them and then goes up to the parent, and Shift+F10
    // (or the menu key) opens the same actions as a right-click.
    b.onkeydown = e => {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const key = b.dataset.open;
      if ((e.shiftKey && e.key === 'F10') || e.key === 'ContextMenu') { e.preventDefault(); showMenu(b, key, host, deps); return; }
      if (e.shiftKey) return;
      const list = [...(b.closest('#bw-pages, .bw-archive') || host).querySelectorAll('[data-open]')];
      const at = list.indexOf(b);
      const inPages = Boolean(b.closest('#bw-pages'));
      const hasKids = inPages && (pages.children[key] || []).length > 0;
      let target = null;
      if (e.key === 'ArrowDown') target = list[at + 1];
      else if (e.key === 'ArrowUp') target = list[at - 1];
      else if (e.key === 'Home') target = list[0];
      else if (e.key === 'End') target = list.at(-1);
      else if (e.key === 'ArrowRight' && inPages) {
        if (hasKids && !pages.expanded[key]) { e.preventDefault(); setExpanded(key, true); return; }
        if (hasKids) target = b.closest('.bw-page').querySelector('.bw-page-children [data-open]');
      } else if (e.key === 'ArrowLeft' && inPages) {
        if (hasKids && pages.expanded[key]) { e.preventDefault(); setExpanded(key, false); return; }
        target = b.closest('.bw-page-children')?.closest('.bw-page')?.querySelector(':scope > .bw-page-line [data-open]') || null;
      } else return;
      e.preventDefault();
      target?.focus();
    };
  });
  host.querySelector('#bw-deleted-notes')?.addEventListener('click', () => deps.onDeletedNotes?.());
  host.querySelector('#bw-import-markdown')?.addEventListener('click', () => deps.onImportMarkdown?.());
  host.querySelector('#bw-today-note')?.addEventListener('click', () => deps.onTodayNote?.());
  host.querySelector('#bw-new-page').onclick = () => onNewPage(null);
  const retryNote = host.querySelector('#bw-note-retry');
  if (retryNote) retryNote.onclick = () => onNewPage(null);
  for (const action of deps.kept || []) {
    const retryKept = host.querySelector(`#bw-${action.notice}-retry`), discardKept = host.querySelector(`#bw-${action.notice}-discard`);
    if (retryKept) retryKept.onclick = () => action.retry();
    if (discardKept) discardKept.onclick = async () => { if (await action.discard()) toast(action.words.dropped); };
  }
  for (const [prefix, openKey, filterKey] of [['bw-archive', 'archiveOpen', 'archiveFilter'], ['bw-cloud-archive', 'cloudArchiveOpen', 'cloudArchiveFilter']]) {
    const toggle = host.querySelector(`#${prefix}-toggle`);
    if (!toggle) continue;
    toggle.onclick = () => { pages[openKey] = !pages[openKey]; save(); renderPages(host, deps); if (pages[openKey]) host.querySelector(`#${prefix}-filter`)?.focus(); };
    const input = host.querySelector(`#${prefix}-filter`);
    if (input) input.oninput = () => { pages[filterKey] = input.value; const pos = input.selectionStart; renderPages(host, deps); const again = host.querySelector(`#${prefix}-filter`); again.focus(); if (pos != null) again.setSelectionRange(pos, pos); };
  }

  bindPageMoves(host, { pages, parentOf, addPage, render: () => renderPages(host, deps) });
}

// The page and its sub-pages as main's exportTree reads them (main/note-export.js). A local document has no
// Paper note, so main skips it (and what sits under it) and names it in the report.
function pageTree(key, seen = new Set()) {
  seen.add(key);
  const { id, source, paperOwner } = splitKey(key);
  const kids = (ensurePages().children[key] || []).filter(k => !seen.has(k));
  return { id, title: summaryFor(key)?.title || id, ...(source === 'local' ? { local: true } : {}), ...(paperOwner ? { paperOwner } : {}), children: kids.map(k => pageTree(k, seen)) };
}
function treeExportReport(result) {
  if (!result) return null;
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  let text = `Exported ${plural(result.notes, 'note')} to ${String(result.folder).split(/[\\/]/).pop()}`;
  if (result.images) text += ` · ${plural(result.images, 'picture')}`;
  if (result.missing) text += ` · ${plural(result.missing, 'picture')} could not be fetched and stay links`;
  if (result.skipped?.length) text += ` · skipped ${result.skipped.join(', ')}`;
  return text + reducedReport(result.reduced);
}

// Where keyboard focus sits in the Pages content, by what it means rather than by node, so a rebuild can put it
// back: a row by its key and list, a grip by its key, anything else by its id.
function focusMark(content, active) {
  if (!active || !content.contains(active)) return null;
  if (active.dataset?.open != null) {
    const list = active.closest('#bw-pages, .bw-archive');
    return { open: active.dataset.open, list: list?.id || null, index: list ? [...list.querySelectorAll('[data-open]')].indexOf(active) : -1 };
  }
  if (active.dataset?.move != null) return { move: active.dataset.move };
  return active.id ? { id: active.id } : null;
}

// The same row in the same list; else the same page where it moved to (Archive ⇄ Pages); else the row now at
// its place in that list; else the list's own toggle or New page. Never nothing while something is focusable.
const byData = (root, attr, value) => root ? [...root.querySelectorAll(`[data-${attr}]`)].find(node => node.dataset[attr] === value) || null : null;
const findRow = (content, mark) => byData(mark.list ? content.querySelector('#' + mark.list) : null, 'open', mark.open) || byData(content, 'open', mark.open);

function restoreFocus(content, mark) {
  if (!mark || content.contains(document.activeElement)) return;
  let target = null;
  if (mark.id) target = content.querySelector('#' + mark.id);
  else if (mark.move != null) target = byData(content, 'move', mark.move);
  else if (mark.open != null) {
    const rows = mark.list ? [...(content.querySelector('#' + mark.list)?.querySelectorAll('[data-open]') || [])] : [];
    target = findRow(content, mark)
      || (rows.length && mark.index >= 0 ? rows[Math.min(mark.index, rows.length - 1)] : null)
      || (mark.list ? content.querySelector(`#${mark.list}-toggle`) : null);
  }
  (target || content.querySelector('#bw-new-page'))?.focus({ preventScroll: true });
}

// The one page menu: its node and the row it belongs to. It opens through menus.js like the chat menu, so it
// takes focus, moves with Up and Down, closes on Escape (focus back on the row) and on a click elsewhere.
let pageMenu = null;
function closePageMenu() {
  if (!pageMenu) return;
  const { menu, onEscape } = pageMenu;
  pageMenu = null;
  window.removeEventListener('keydown', onEscape, true);
  if (menuOpen(menu)) hideMenus();
  menu.remove();
}

function showMenu(row, key, host, deps, at = null) {
  closePageMenu();
  document.querySelector('.bw-page-menu')?.remove();
  const { source } = splitKey(key);
  const placed = inTree(key);
  const title = summaryFor(key)?.title || ensurePages().labels?.[key] || splitKey(key).id;
  const item = (act, icon, label, extra = '') => `<button type="button" role="menuitem" data-act="${act}"${extra}>${iconHtml(icon)}${label}</button>`;
  const menu = el(`<div class="bw-menu bw-page-menu" role="menu" aria-label="Actions for ${esc(title)}" hidden>${item('sub', 'plus', 'New sub-page')}${placed ? item('archive', 'minus', 'Move to archive') : item('place', 'arrow-left', 'Add to pages')}${item('side', 'file-text', 'Open beside chat')}${source === 'barkpark' ? item('import', 'download', 'Import a local copy') : ''}${source === 'barkpark' && ensurePages().children[key]?.length ? item('export-tree', 'folder-output', 'Export with sub-pages…') : ''}${source === 'local' ? item('delete', 'trash', 'Delete document', ' class="bw-negative"') : ''}</div>`);
  document.getElementById('app').appendChild(menu);
  // Every action first gives focus back to the row, so what the action rebuilds or opens starts from the page
  // and not from the body.
  const close = () => { const back = pageMenu?.menu === menu ? pageMenu.row : row; closePageMenu(); if (back.isConnected) back.focus({ preventScroll: true }); };
  // Escape closes the innermost thing first: the menu, before the phone-width Pages drawer that listens for
  // Escape while capturing on the document.
  const onEscape = e => { if (e.key !== 'Escape' || !menuOpen(menu)) return; e.preventDefault(); e.stopPropagation(); close(); };
  pageMenu = { menu, row, key, list: row.closest('#bw-pages, .bw-archive')?.id || null, onEscape };
  window.addEventListener('keydown', onEscape, true);
  toggleMenu(menu, row, { at: at || row, expands: false });
  const on = (act, run) => { const button = menu.querySelector(`[data-act="${act}"]`); if (button) button.onclick = () => { close(); run(); }; };
  on('import', () => deps.onImport(splitKey(key).id, splitKey(key).paperOwner));
  on('export-tree', async () => { try { const report = treeExportReport(await window.barkdown.barkpark.exportTree(pageTree(key))); if (report) toast(report); } catch (error) { toast('Could not export: ' + (error?.message || error), 'error'); } });
  on('sub', () => deps.onNewSubpage(key));
  on('archive', () => { const pages = ensurePages(); const kids = pages.children[key] || []; const parent = parentOf(key); removeFromTree(key); for (const k of kids) addPage(k, parent); delete pages.children[key]; (pages.archived ||= {})[key] = true; save(); renderPages(host, deps); });
  on('place', () => { delete (ensurePages().archived ||= {})[key]; addPage(key, null); renderPages(host, deps); });
  on('side', () => { const { id, source: s, paperOwner } = splitKey(key); deps.openBeside(id, s, paperOwner); });
  on('delete', () => deps.onDelete(splitKey(key).id));
}
