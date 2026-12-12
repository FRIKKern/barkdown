// Quick open (Ctrl/⌘+K) as a keyboard and screen reader use it. Focus stays in the text field, so the field is a
// combobox that names the chosen row with aria-activedescendant: arrows move that row without searching again.
// A persistent status region inside the palette says once per search how many rows it found, or that nothing
// matched. Closing with Escape or Ctrl/⌘+K returns focus to what had it when quick open opened.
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

export function quickOpenSummary(count) {
  return count ? `${count} ${count === 1 ? 'result' : 'results'}` : NOTHING_MATCHES;
}

// `fallback()` is where focus goes when the element that opened quick open is gone, hidden or refuses focus.
export function createQuickOpenAccess({ palette, input, list, status, fallback }) {
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-controls', list.id);
  input.setAttribute('aria-expanded', 'false');
  let opener = null, heard = null;
  // A repeated sentence is still a new message: a trailing no-break space makes the region change.
  const say = text => { status.textContent = status.textContent === text ? text + ' ' : text; };
  const usable = element => element?.isConnected && !element.closest('[hidden],[inert]') && !element.disabled;
  return {
    opened() {
      const active = palette.ownerDocument.activeElement;
      opener = active && active !== palette.ownerDocument.body && !palette.contains(active) ? active : null;
      heard = null; status.textContent = '';
      input.setAttribute('aria-expanded', 'true');
    },
    // Mark row `index` chosen and name it to assistive technology; the list's own rows are not rebuilt.
    select(index) {
      let chosen = null;
      for (const option of list.querySelectorAll('[role="option"]')) {
        const on = Number(option.dataset.palette) === index;
        option.setAttribute('aria-selected', String(on));
        if (on) chosen = option;
      }
      if (chosen) { input.setAttribute('aria-activedescendant', chosen.id); chosen.scrollIntoView?.({ block: 'nearest' }); }
      else input.removeAttribute('aria-activedescendant');
    },
    // A finished search. Only a new query or a new count is said; reopening with an empty field says nothing
    // (the field and its chosen row are read on focus), except that an empty list is always said.
    painted(count, query) {
      input.setAttribute('aria-expanded', 'true');
      const key = `${count}\u0000${query}`;
      if (key === heard) return;
      heard = key;
      if (query || !count) say(quickOpenSummary(count));
    },
    // Call right after hiding the palette. With `restore`, focus that was inside quick open goes back to its opener.
    closed({ restore = false } = {}) {
      const doc = palette.ownerDocument, back = opener, inside = palette.contains(doc.activeElement);
      opener = null; heard = null; status.textContent = '';
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
      if (!restore || !inside) return;
      if (usable(back)) { back.focus(); if (doc.activeElement === back || back.contains(doc.activeElement)) return; }
      fallback?.()?.focus();
    },
  };
}
