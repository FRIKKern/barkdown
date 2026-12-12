// In-app dialogs. Electron has no window.prompt(), and its confirm() is a bare native box, so every
// question the app asks goes through these: a small sheet in the dialog layer with the app's own
// controls, resolved as a promise. `openDialog` is the host the settings sheet also uses.
//
// Sheets stack. A sheet opened from another sheet (a confirm from Settings, a sign-in from Goals) sits on
// top; the one below is hidden and kept, typed values and all, and comes back when the top one closes.
// Only the top sheet hears Escape, a backdrop click and Tab, and Tab stays inside it. Closing a sheet gives
// focus back to what opened it, unless focus has already gone somewhere else. Closing a sheet that is not
// on top (a late save, a finished load) removes only that sheet: it never hides the newer one or moves focus.
// A sheet opened again while it is open is reused (`reuseDialog`), never stacked twice: two copies would share
// element ids, and the older one would come back with values from before the newer one saved.
import { el, esc } from './ui.js';

const host = () => document.getElementById('bw-dialog');
const stack = [];
const top = () => stack.at(-1);
const FOCUSABLE = 'a[href],button,input,select,textarea,summary,[tabindex]';

// Controls Tab can reach in `node`. With layout (the app), a control that takes no space is skipped too.
function focusables(node) {
  const items = [...node.querySelectorAll(FOCUSABLE)].filter(n => !n.disabled && n.tabIndex >= 0 && !n.closest('[hidden]') && n.type !== 'hidden');
  return node.getClientRects().length ? items.filter(n => n.getClientRects().length) : items;
}

// The keys belong to something else while the app under the dialog layer is inert (profile preparation holds it),
// while focus is in a native modal <dialog> (Retained drafts), or while focus is outside the app root (the
// preparation notice sits beside #app, not in it).
const inert = node => { for (let n = node; n; n = n.parentElement) if (n.inert || n.hasAttribute('inert')) return true; return false; };
function keysElsewhere(entry) {
  const active = document.activeElement, app = host().parentElement;
  if (inert(entry.node)) return true;
  if (active?.closest?.('dialog[open]')) return true;
  return Boolean(active && active !== document.body && app && !app.contains(active));
}

function onKey(e) {
  const entry = top();
  if (!entry || keysElsewhere(entry)) return;
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); entry.dismiss(); return; }
  if (e.key !== 'Tab') return;
  const items = focusables(entry.node);
  if (!items.length) { e.preventDefault(); return; }
  const first = items[0], last = items.at(-1), active = document.activeElement;
  if (!entry.node.contains(active)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
  else if (e.shiftKey && active === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
}

// Where focus goes when `entry` closes: its opener, or, when that opener was inside a sheet that has since
// gone, what opened that sheet. A target inside the dialog layer counts only when it is in the sheet now on top.
const reachable = n => n?.isConnected && (!host().contains(n) || Boolean(top()?.node.contains(n)));
const returnTarget = entry => entry.returnTo.find(reachable);

// Mount `node` in the dialog layer, above any open sheet. Returns close(), which is safe to call more than once
// and from a sheet that is no longer on top. Backdrop click and Escape call onDismiss (close() without one).
export function openDialog(node, { onDismiss } = {}) {
  const backdrop = host();
  const opener = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
  const below = top();
  if (below) { below.display = below.node.style.display; below.node.style.display = 'none'; }
  else { backdrop.innerHTML = ''; document.addEventListener('keydown', onKey, true); }
  if (node.matches('[role="dialog"],[role="alertdialog"]')) node.setAttribute('aria-modal', 'true');
  backdrop.appendChild(node);
  backdrop.hidden = false;
  backdrop.onpointerdown = e => { if (e.target === backdrop) top()?.dismiss(); };
  const entry = { node, returnTo: [opener, ...(below ? below.returnTo : [])], closed: false };
  entry.dismiss = () => (onDismiss ? onDismiss() : close());
  stack.push(entry);
  function close() {
    if (entry.closed) return;
    entry.closed = true;
    const wasTop = top() === entry, at = stack.indexOf(entry);
    stack.splice(at, 1);
    const active = document.activeElement;
    const focusWasHere = !active || active === document.body || node.contains(active) || (opener && active === opener);
    node.remove();
    if (!wasTop) return;
    const next = top();
    if (next) next.node.style.display = next.display || '';
    else { backdrop.hidden = true; backdrop.innerHTML = ''; backdrop.onpointerdown = null; document.removeEventListener('keydown', onKey, true); }
    if (focusWasHere) returnTarget(entry)?.focus();
  }
  return close;
}

// True while `node` is a mounted sheet the user can see (on top of the stack).
export function isTopDialog(node) { return top()?.node === node; }

// The open sheet matching `selector` (the newest, when `match` also accepts it), or null. An opener calls this
// first and, when it gets a sheet back, shows that one instead of stacking a second copy. A sheet on top gets
// focus unless focus is already in it; a sheet under another one stays where it is and comes back when that closes.
export function reuseDialog(selector, match = () => true) {
  const entry = stack.findLast(e => !e.closed && e.node.matches(selector) && match(e.node));
  if (!entry) return null;
  if (top() === entry && !entry.node.contains(document.activeElement)) {
    const target = focusables(entry.node)[0] || entry.node;
    if (target === entry.node && !entry.node.hasAttribute('tabindex')) entry.node.tabIndex = -1;
    target.focus();
  }
  return entry.node;
}

// Dismiss the open sheet `node` as Escape would (its own onDismiss runs). For an opener whose open sheet belongs to
// something else now (another chat's goals, another library's deleted notes).
export function dismissDialog(node) { stack.find(e => e.node === node && !e.closed)?.dismiss(); }

// Ask for one line of text. Resolves with the trimmed value, or null when dismissed.
export function askText({ title, label = '', value = '', placeholder = '', confirm = 'OK', hint = '' } = {}) {
  return new Promise(resolve => {
    const node = el(`<form class="bw-sheet bw-ask" role="dialog" aria-label="${esc(title)}">
      <h2>${esc(title)}</h2>
      ${label ? `<label for="bw-ask-input">${esc(label)}</label>` : ''}
      <input id="bw-ask-input" type="text" autocomplete="off" spellcheck="false" placeholder="${esc(placeholder)}">
      ${hint ? `<p class="bw-sheet-hint">${esc(hint)}</p>` : ''}
      <div class="bw-sheet-actions"><button type="button" data-cancel>Cancel</button><button type="submit" class="primary">${esc(confirm)}</button></div>
    </form>`);
    const input = node.querySelector('input');
    input.value = value;
    const finish = result => { close(); resolve(result); };
    const close = openDialog(node, { onDismiss: () => finish(null) });
    node.querySelector('[data-cancel]').onclick = () => finish(null);
    node.onsubmit = e => { e.preventDefault(); finish(input.value.trim()); };
    setTimeout(() => { if (isTopDialog(node) && !node.contains(document.activeElement)) { input.focus(); input.select(); } }, 20);
  });
}

// Ask yes or no. Resolves true for the confirming button.
export function askConfirm(message, { title = 'Are you sure?', confirm = 'OK', danger = false } = {}) {
  return new Promise(resolve => {
    const node = el(`<div class="bw-sheet bw-ask" role="alertdialog" aria-label="${esc(title)}">
      <h2>${esc(title)}</h2>
      <p>${esc(message)}</p>
      <div class="bw-sheet-actions"><button type="button" data-cancel>Cancel</button><button type="button" class="primary ${danger ? 'danger' : ''}" data-ok>${esc(confirm)}</button></div>
    </div>`);
    const finish = result => { close(); resolve(result); };
    const close = openDialog(node, { onDismiss: () => finish(false) });
    node.querySelector('[data-cancel]').onclick = () => finish(false);
    node.querySelector('[data-ok]').onclick = () => finish(true);
    setTimeout(() => { if (isTopDialog(node) && !node.contains(document.activeElement)) node.querySelector('[data-ok]').focus(); }, 20);
  });
}
