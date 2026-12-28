// A Paper note's Outline: a narrow panel beside the note listing its headings (h1–h6) nested by level, the
// note's title on top and "1,234 words · 5 min read" below. It follows the editor while it is open (one
// MutationObserver, debounced), never edits the note or moves its caret: a row scrolls the note's scroller
// so the heading sits near the top and briefly highlights it with a CSS highlight, which ProseMirror never
// sees. The open state is the tab's (tab.outlineOpen in workspace.json); closed it observes nothing.
// From the keyboard the panel is one Tab stop (arrows, Home and End move inside it); opening it with the
// button's Enter or Space puts focus on the section being read; a redraw keeps focus on the same row; Escape
// goes back to the note (at the start of the heading last chosen here, if one was) or, laid over a narrow
// note, closes the panel onto its button. A jump is said once, and only when its scroll has landed.
import { el, iconHtml } from './ui.js';
import { outlineRows, countWords, outlineSummary, currentSection, readingLine } from './note-outline-model.js';

const HEADINGS = 'h1, h2, h3, h4, h5, h6';
const DEBOUNCE_MS = 200;
const TOP_MARGIN = 16; // a chosen heading lands this far below the top edge
const READING_LINE = 40; // a heading this close to the top counts as the section being read
const FLASH = 'bw-outline-flash';
const SETTLE_MS = 1000; // a smooth scroll that never reports its end is checked this long after it began
const MAC = /Mac/.test(navigator.platform);
const SOURCE_NOTE = `The outline follows the Paper view. Press ${MAC ? '⌘⇧M' : 'Ctrl+Shift+M'} to return to it.`;
const isHeading = node => /^H[1-6]$/.test(node?.tagName || '');

// options: isOpen(), setOpen(open) to remember it, title() for a note without a heading title,
// takePosition() so a jump counts as the reader's own scroll (a late position restore must not undo it).
let mounted = 0;
export function noteOutline(pane, scroller, options) {
  const id = `bw-outline-${++mounted}`;
  const panel = el(`<aside class="bw-outline" id="${id}" aria-label="Outline" hidden><button type="button" class="bw-outline-title" data-outline-title tabindex="0"></button><ol class="bw-outline-list"></ol><p class="bw-outline-empty" hidden></p><footer class="bw-outline-footer"></footer></aside>`);
  // Outside the panel: a narrow panel closes on a jump, and a hidden region says nothing.
  const status = el('<p class="bw-outline-status" role="status" aria-live="polite" aria-atomic="true"></p>');
  pane.append(panel, status);
  const button = el(`<button type="button" data-act="outline" aria-pressed="false" aria-controls="${id}" aria-label="Outline" aria-keyshortcuts="${MAC ? 'Meta+Shift+O' : 'Control+Shift+O'}" title="Outline (${MAC ? '⇧⌘O' : 'Ctrl+Shift+O'})">${iconHtml('list-tree')}</button>`);
  const titleRow = panel.querySelector('.bw-outline-title'), list = panel.querySelector('.bw-outline-list');
  const empty = panel.querySelector('.bw-outline-empty'), footer = panel.querySelector('.bw-outline-footer');
  let canvas = null, open = false, destroyed = false, observer = null, timer = 0, frame = 0, flashTimer = 0;
  let targets = [], rows = [], tops = null, current = null, signature = '', stale = false, resize = null;
  let jump = 0, chosen = null;
  const onResize = () => { tops = null; if (stale) schedule(); else pick(); };

  const root = () => canvas?._editor?.view?.dom || canvas?.querySelector('.ProseMirror') || null;
  function bodyText(rootEl, titleEl) {
    // The editor's own model gives words with block boundaries; marks never split a word.
    const doc = canvas?._editor?.state?.doc;
    if (doc?.textBetween) return doc.textBetween(doc.firstChild?.type?.name === 'heading' ? doc.firstChild.nodeSize : 0, doc.content.size, '\n', ' ');
    return [...rootEl.children].filter(node => node !== titleEl).map(node => node.innerText || node.textContent || '').join('\n');
  }

  // The outline only reads; a failure here must never break the note it sits beside (watch() renders
  // synchronously while the pane mounts an editor).
  function render() {
    timer = 0;
    if (!open || destroyed) return;
    try { renderNow(); } catch (error) { console.warn('Outline could not read the note', error); }
  }
  function renderNow() {
    // A tab in the background lays nothing out, so its headings cannot be told from hidden ones. Its list
    // waits; the editor's resize when the tab shows again renders it.
    if (!pane.getClientRects().length) { stale = true; return; }
    stale = false;
    const rootEl = root();
    // Markdown source mode hides the Paper view; its headings are not on screen to jump to. Adding and
    // removing the source textarea is a mutation, so the outline renders again on either switch.
    if (rootEl && (canvas?._mode === 'source' || !rootEl.getClientRects().length)) {
      const hadFocus = list.contains(document.activeElement);
      signature = ''; targets = []; rows = []; current = null; list.replaceChildren(); rove(titleRow);
      if (hadFocus) titleRow.focus({ preventScroll: true });
      panel.querySelectorAll('[aria-current]').forEach(node => node.removeAttribute('aria-current'));
      empty.hidden = false; empty.textContent = SOURCE_NOTE;
      footer.textContent = ''; footer.title = '';
      return;
    }
    // Barkpark takes a note's title from its first heading; that heading is the title row, not a section.
    const first = rootEl?.firstElementChild, titleEl = isHeading(first) ? first : null;
    titleRow.textContent = (titleEl ? titleEl.textContent : options.title())?.trim() || 'Untitled';
    targets = rootEl ? [...rootEl.querySelectorAll(HEADINGS)].filter(h => h !== titleEl && h.getClientRects().length) : [];
    rows = outlineRows(targets.map(h => ({ level: Number(h.tagName[1]), text: h.textContent })));
    const next = JSON.stringify(rows.map(r => [r.depth, r.level, r.text, r.empty]));
    if (next !== signature) {
      signature = next;
      // A redraw replaces the rows; the person reading them from the keyboard stays on the same one. Only
      // focus that is on a row now moves: by the time this debounced redraw runs they may have gone on.
      const focusedRow = list.contains(document.activeElement) ? document.activeElement : null;
      const keep = focusedRow ? Number(focusedRow.dataset.index) : (stop()?.dataset.index ?? null);
      list.replaceChildren(...rows.map(row => {
        const item = document.createElement('li'), jump = document.createElement('button');
        jump.type = 'button'; jump.className = 'bw-outline-row'; jump.dataset.index = row.index; jump.dataset.depth = row.depth;
        jump.style.setProperty('--depth', row.depth);
        if (row.empty) jump.dataset.empty = 'true';
        jump.textContent = row.text; jump.title = row.text; jump.tabIndex = -1;
        item.append(jump);
        return item;
      }));
      current = null;
      const back = keep == null || keep === '' ? null : list.querySelector(`[data-index="${Math.min(Number(keep), rows.length - 1)}"]`) || titleRow;
      rove(back || titleRow);
      if (focusedRow) (back || titleRow).focus({ preventScroll: true });
    }
    empty.hidden = rows.length > 0;
    empty.textContent = rootEl ? 'No headings yet' : 'Nothing to outline';
    const text = rootEl ? bodyText(rootEl, titleEl) : '';
    const summary = outlineSummary(countWords(text), [...text.replace(/\n/g, '')].length);
    footer.textContent = rootEl ? summary.text : ''; footer.title = rootEl ? summary.title : '';
    tops = null; pick();
  }
  const schedule = () => { if (open && !timer) timer = setTimeout(render, DEBOUNCE_MS); };

  // Mark the section being read: the last heading at or above the reading line; the title above the first.
  function pick() {
    if (!open || frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (!open || destroyed) return;
      if (!tops) { const base = scroller.getBoundingClientRect().top - scroller.scrollTop; tops = targets.map(h => h.getBoundingClientRect().top - base); }
      const at = currentSection(tops, readingLine(scroller.scrollTop, scroller.clientHeight, scroller.scrollHeight), READING_LINE);
      if (at === current) return;
      current = at;
      panel.querySelectorAll('[aria-current]').forEach(node => node.removeAttribute('aria-current'));
      const row = at < 0 ? titleRow : list.querySelector(`[data-index="${at}"]`);
      if (!row) return;
      row.setAttribute('aria-current', 'location');
      // The Tab stop follows the section being read unless the person is moving through the rows.
      if (!panel.contains(document.activeElement)) rove(row);
      // Keep the marked row in view inside the list without scrolling anything else.
      if (row !== titleRow) {
        const top = row.offsetTop - list.offsetTop, bottom = top + row.offsetHeight;
        if (top < list.scrollTop) list.scrollTop = top; else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
      }
    });
  }
  const onScroll = () => pick();

  function flash(heading) {
    if (!globalThis.CSS?.highlights || !window.Highlight) return;
    const range = document.createRange(); range.selectNodeContents(heading);
    CSS.highlights.set(FLASH, new Highlight(range));
    clearTimeout(flashTimer); flashTimer = setTimeout(() => CSS.highlights.delete(FLASH), 1400);
  }
  // One element of the panel is in the Tab order: the row last focused, or the section being read.
  const stop = () => panel.querySelector('.bw-outline-title[tabindex="0"], .bw-outline-row[tabindex="0"]');
  function rove(row) {
    if (!row) return;
    for (const node of [titleRow, ...list.querySelectorAll('.bw-outline-row')]) node.tabIndex = node === row ? 0 : -1;
  }
  // A jump is said when its scroll has ended with the heading in view: never for a newer jump's scroll, a
  // scroll the reader took over, a heading that left the note, or a closed tab; and once, though its end
  // can be heard twice (scrollend, then the fallback timer).
  function announceWhenLanded(heading, text, wait) {
    const token = ++jump;
    let fallback = 0;
    const end = () => {
      clearTimeout(fallback); scroller.removeEventListener('scrollend', end); // the first end disarms the other
      if (token !== jump || destroyed) return;
      if (heading && !heading.isConnected) return;
      const box = scroller.getBoundingClientRect(), top = heading ? heading.getBoundingClientRect().top - box.top : -scroller.scrollTop;
      if (top < -TOP_MARGIN || top > scroller.clientHeight - TOP_MARGIN) return;
      status.textContent = text;
    };
    scroller.addEventListener('scrollend', end);
    fallback = setTimeout(end, wait);
  }
  function go(index) {
    const heading = index < 0 ? null : targets[index];
    if (index >= 0 && !heading?.isConnected) return;
    chosen = heading;
    const text = heading ? `Showing “${rows[index]?.text || heading.textContent}”, heading ${index + 1} of ${rows.length}` : 'Showing the top of the note';
    options.takePosition?.();
    // Laid over a narrow note, the panel steps aside once a heading is chosen. It closes before the scroll:
    // the pane's layout change would otherwise cancel a smooth scroll that had just started.
    // Focus goes to the button first, so closing does not hand it to the note and its caret.
    if (getComputedStyle(panel).position === 'absolute') { if (panel.contains(document.activeElement)) button.focus({ preventScroll: true }); chosen = null; setOpen(false); }
    const top = heading ? scroller.scrollTop + heading.getBoundingClientRect().top - scroller.getBoundingClientRect().top - TOP_MARGIN : 0;
    const target = Math.max(0, top);
    status.textContent = '';
    scroller.scrollTo({ top: target, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    if (heading) flash(heading);
    // An instant scroll (reduced motion, or already there) is checked on the next turn.
    announceWhenLanded(heading, text, Math.abs(scroller.scrollTop - target) < 2 ? 0 : SETTLE_MS);
  }
  // Back to the note from the panel. After a jump made here the caret goes to the start of that heading, so
  // typing starts where the person is looking; otherwise the caret stays where they left it.
  function toNote() {
    const editor = canvas?._editor, view = editor?.view, heading = chosen;
    chosen = null;
    if (!view?.dom?.isConnected) return false;
    if (heading?.isConnected && view.dom.contains(heading)) {
      try { editor.commands.setTextSelection(view.posAtDOM(heading, 0)); } catch (error) { console.warn('Outline could not place the caret', error); }
    }
    view.focus();
    return true;
  }
  titleRow.onclick = () => go(-1);
  list.addEventListener('click', event => { const row = event.target.closest('.bw-outline-row'); if (row) go(Number(row.dataset.index)); });
  panel.addEventListener('focusin', event => {
    if (event.target.matches?.('.bw-outline-title, .bw-outline-row')) rove(event.target);
    // A jump made on an earlier visit is not this one's (a redraw's refocus has no relatedTarget).
    if (event.relatedTarget && !panel.contains(event.relatedTarget)) chosen = null;
  });
  panel.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.isComposing) {
      event.preventDefault(); event.stopPropagation();
      if (getComputedStyle(panel).position === 'absolute') { button.focus({ preventScroll: true }); chosen = null; setOpen(false); }
      else if (!toNote()) button.focus({ preventScroll: true });
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const items = [titleRow, ...list.querySelectorAll('.bw-outline-row')], at = items.indexOf(document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : Math.max(0, Math.min(items.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1)));
    event.preventDefault(); items[next]?.focus();
  });

  // Observers exist only while the panel is open on an editor.
  function connect() {
    observer?.disconnect(); resize?.disconnect();
    if (!canvas) return;
    observer = new MutationObserver(schedule);
    observer.observe(canvas, { childList: true, subtree: true, characterData: true });
    resize = new ResizeObserver(onResize);
    resize.observe(canvas); resize.observe(scroller);
  }
  function disconnect() { observer?.disconnect(); observer = null; resize?.disconnect(); resize = null; clearTimeout(timer); timer = 0; if (frame) cancelAnimationFrame(frame); frame = 0; }

  function setOpen(value, { remember = true } = {}) {
    // A closed tab's outline writes nothing back to the workspace and moves no focus.
    if (destroyed) return;
    // Closing with focus on a row would drop it to the page; it goes back to the note instead.
    const leaving = !value && open && panel.contains(document.activeElement);
    open = Boolean(value);
    panel.hidden = !open; pane.classList.toggle('bw-outline-open', open);
    button.setAttribute('aria-pressed', String(open));
    scroller.removeEventListener('scroll', onScroll);
    if (open) { scroller.addEventListener('scroll', onScroll, { passive: true }); connect(); render(); }
    else { disconnect(); signature = ''; current = null; list.replaceChildren(); rove(titleRow); if (!leaving) chosen = null; }
    if (leaving && !toNote()) button.focus({ preventScroll: true });
    if (remember) options.setOpen(open);
  }
  // A click has a detail of 0 when Enter or Space pressed the button: that person goes on into the list.
  button.onclick = event => {
    setOpen(!open);
    if (open && event?.detail === 0) (stop() || titleRow).focus({ preventScroll: true });
  };
  pane.addEventListener('keydown', event => {
    // event.code, so the key works on any keyboard layout; never mid-composition.
    if (!event.isComposing && (event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey && event.code === 'KeyO') { event.preventDefault(); event.stopPropagation(); setOpen(!open); }
  }, true);
  setOpen(options.isOpen(), { remember: false });

  return {
    button, panel,
    // The pane mounts a new editor per note it shows (and none for a deleted note).
    watch(next) { canvas = next; chosen = null; if (open) { connect(); clearTimeout(timer); timer = 0; render(); } },
    toggle: setOpen,
    destroy() { destroyed = true; open = false; disconnect(); scroller.removeEventListener('scroll', onScroll); if (flashTimer) { clearTimeout(flashTimer); globalThis.CSS?.highlights?.delete(FLASH); } },
  };
}
