// The work-tab strip from the keyboard: one Tab stop for the whole strip, arrow keys between tabs, F2 to rename,
// Delete to close, and focus that survives the strip being repainted. index.js owns the tab markup and the
// actions; this module only decides where focus and the Tab stop go.

const ACTION_KEYS = ['tab', 'fav', 'close'];

// Which control inside the strip holds focus, by what it does and which tab it belongs to, so the same control
// can be found again after innerHTML replaced it.
function focusedControl(nav) {
  const active = nav.ownerDocument.activeElement;
  if (!active || active === nav || !nav.contains(active)) return null;
  const control = active.closest('[data-tab],[data-fav],[data-close]');
  if (!control) return { kind: 'tab', id: active.closest('.bw-tab')?.querySelector('[data-tab]')?.dataset.tab || null };
  const kind = ACTION_KEYS.find(key => control.dataset[key] !== undefined);
  return { kind, id: control.dataset[kind] };
}

const tabButtons = nav => [...nav.querySelectorAll('.bw-tab > [data-tab]')];
const controlFor = (nav, kind, id) => id == null ? null : [...nav.querySelectorAll(`[data-${kind}]`)].find(node => node.dataset[kind] === id) || null;

// The tab that carries the strip's single Tab stop: the tab focus is on while it is in the strip, otherwise the
// open tab, otherwise the first. Computed before the markup is made so a repaint does not move it.
export function tabStop(nav, tabs, activeId) {
  const focused = focusedControl(nav)?.id;
  if (focused && tabs.some(t => t.id === focused)) return focused;
  if (activeId && tabs.some(t => t.id === activeId)) return activeId;
  return tabs[0]?.id ?? null;
}

// The tabindex for a control of tab `id`: 0 for the stop's tab and its star and close buttons, -1 for the rest.
export const stopIndex = (id, stop) => (id === stop ? '0' : '-1');

// Replace the strip's markup only when it changed (keeps hover and a pending double-click), and put focus back
// on the same control. A control that no longer exists (its tab closed) hands focus to the open tab, then the
// first tab, then `fallback()` when the strip is empty, so focus never drops to the page body.
export function paintTabStrip(nav, html, { fallback } = {}) {
  if (nav.innerHTML === html) return false;
  const before = focusedControl(nav);
  nav.innerHTML = html;
  if (before) {
    const target = controlFor(nav, before.kind, before.id) || nav.querySelector('.bw-tab > [data-tab][aria-current="page"]') || tabButtons(nav)[0] || fallback?.();
    target?.focus({ preventScroll: true });
  }
  return true;
}

// The New work tab button focus falls back to when the strip empties. In chat view with no tabs (`bw-nowork`)
// the work bar and its + button are hidden, so the chat header's «Open a work tab» button is the visible one.
export const newWorkButton = root => root.querySelector(root.classList.contains('bw-nowork') ? '#bw-open-work' : '#bw-plus');

// Move the strip's Tab stop to `button`'s tab without repainting, and focus it.
function moveStop(nav, button) {
  for (const tab of nav.querySelectorAll('.bw-tab')) {
    const index = tab.contains(button) ? '0' : '-1';
    for (const control of tab.querySelectorAll('[data-tab],[data-fav],[data-close]')) control.setAttribute('tabindex', index);
  }
  button.focus();
  button.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
}

// Keys on a tab button: Left/Right (wrapping), Home/End move between tabs; Enter/Space open (the button's own
// click); F2 renames; Delete closes. Backspace is left alone: a clicked tab keeps focus, and a stray Backspace
// must not close it. A held F2 or Delete acts once: auto-repeat would close tab after tab (and stop their shells),
// since focus moves to the tab that opens. Keys on the star or close button and in the rename field are left alone.
export function installTabStripKeys(nav, { rename, close }) {
  const onKey = event => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
    const button = event.target.closest?.('[data-tab]');
    if (!button || event.target !== button || !nav.contains(button)) return;
    const buttons = tabButtons(nav), at = buttons.indexOf(button), id = button.dataset.tab;
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: buttons.length - 1 }[event.key];
    if (to !== undefined && !event.shiftKey) {
      event.preventDefault();
      moveStop(nav, buttons[(to + buttons.length) % buttons.length]);
    } else if ((event.key === 'F2' || event.key === 'Delete') && event.repeat) {
      event.preventDefault();
    } else if (event.key === 'F2' && !event.shiftKey) {
      event.preventDefault();
      rename(id);
    } else if (event.key === 'Delete' && !event.shiftKey) {
      event.preventDefault();
      close(id);
    }
  };
  nav.addEventListener('keydown', onKey);
  return () => nav.removeEventListener('keydown', onKey);
}
