// Quick open (Ctrl/⌘+K) as a keyboard and screen reader use it. Focus stays in the text field, so the field is a
// combobox that names the chosen row with aria-activedescendant: arrows move that row without searching again.
// A persistent status region inside the palette says once per search how many rows it found, or that nothing
// matched. Closing with Escape or Ctrl/⌘+K returns focus to what had it when quick open opened.
// The part that names the chosen row and says each search once (createListAccess) also serves the @ mention picker
// in the chat box (note-mention.js).
import { esc, iconHtml } from './ui.js';

export const NOTHING_MATCHES = 'Nothing matches. Try a tab, document, chat, file, or action.';
export const optionId = n => `bw-palette-option-${n}`;

// The list's rows, grouped under their headings; `index` is the chosen row.
export function quickOpenListHtml(items, index) {
  if (!items.length) return `<div class="bw-palette-empty">${NOTHING_MATCHES}</div>`;
  let html = '', group = null, groups = 0;
  items.forEach((item, n) => {
    if (item.group !== group) {
      if (group !== null) html += '</div>';
      group = item.group; groups++;
      html += `<div role="group" aria-labelledby="bw-palette-group-${groups}"><div class="bw-palette-group" id="bw-palette-group-${groups}">${esc(group)}</div>`;
    }
    html += `<button type="button" role="option" id="${optionId(n)}" data-palette="${n}" aria-selected="${n === index}">${iconHtml(item.icon)}<span>${item.html || esc(item.label)}</span><small>${esc(item.hint || '')}</small></button>`;
  });
  return html + '</div>';
}

// `failed` names the text searches that could not run (text-search.js): then no count is "Nothing matches", since
// those searches may hold the words.
const names = list => list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`;
export function quickOpenSummary(count, failed = []) {
  const found = `${count} ${count === 1 ? 'result' : 'results'}`;
  if (!failed.length) return count ? found : NOTHING_MATCHES;
  return `${count ? found : 'No results'}, but ${names(failed)} could not be searched. Try again is in the list.`;
}

// A text field that keeps focus while the arrows choose a row in `list` (rows are [role="option"] with an id, in
// order). `select(n)` marks row n chosen and names it with aria-activedescendant, without rebuilding the rows.
// `painted(count, query)` is a finished search: `status` (a live region that is always in the page) says
// `summary(count, failed)` once per new query, count or list of failed searches. An empty query is said only with
// `sayEmptyQuery`, or when nothing matched. `reset()` forgets what was said, for the next time the list opens;
// `forget()` only lets the next search be said even when it repeats the last (a Try again).
export function createListAccess({ input, list, status, summary, sayEmptyQuery = false }) {
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-controls', list.id);
  let heard = null;
  // A repeated sentence is still a new message: a trailing no-break space makes the region change.
  const say = text => { status.textContent = status.textContent === text ? text + ' ' : text; };
  return {
    select(index) {
      let chosen = null;
      list.querySelectorAll('[role="option"]').forEach((option, n) => {
        option.setAttribute('aria-selected', String(n === index));
        if (n === index) chosen = option;
      });
      if (chosen) { input.setAttribute('aria-activedescendant', chosen.id); chosen.scrollIntoView?.({ block: 'nearest' }); }
      else input.removeAttribute('aria-activedescendant');
    },
    painted(count, query, failed = []) {
      const key = `${count}\u0000${query}\u0000${failed.join('\u0000')}`;
      if (key === heard) return;
      heard = key;
      if (query || !count || sayEmptyQuery) say(summary(count, failed));
    },
    forget() { heard = null; },
    reset() {
      heard = null; status.textContent = '';
      input.removeAttribute('aria-activedescendant');
    },
  };
}

// `fallback()` is where focus goes when the element that opened quick open is gone, hidden or refuses focus.
export function createQuickOpenAccess({ palette, input, list, status, fallback }) {
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-expanded', 'false');
  // Reopening with an empty field says nothing (the field and its chosen row are read on focus).
  const rows = createListAccess({ input, list, status, summary: quickOpenSummary });
  let opener = null;
  const usable = element => element?.isConnected && !element.closest('[hidden],[inert]') && !element.disabled;
  return {
    opened() {
      const active = palette.ownerDocument.activeElement;
      opener = active && active !== palette.ownerDocument.body && !palette.contains(active) ? active : null;
      rows.reset();
      input.setAttribute('aria-expanded', 'true');
    },
    // Mark row `index` chosen and name it to assistive technology; the list's own rows are not rebuilt.
    select: rows.select,
    forget: rows.forget,
    // A finished search. Only a new query, count or failed search is said; an empty list is always said.
    painted(count, query, failed = []) {
      input.setAttribute('aria-expanded', 'true');
      rows.painted(count, query, failed);
    },
    // Call right after hiding the palette. With `restore`, focus that was inside quick open goes back to its opener.
    closed({ restore = false } = {}) {
      const doc = palette.ownerDocument, back = opener, inside = palette.contains(doc.activeElement);
      opener = null; rows.reset();
      input.setAttribute('aria-expanded', 'false');
      if (!restore || !inside) return;
      if (usable(back)) { back.focus(); if (doc.activeElement === back || back.contains(doc.activeElement)) return; }
      fallback?.()?.focus();
    },
  };
}
