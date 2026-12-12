// The account row's connection badge (the "Barkpark · 12" or "Local" beside "Barkdown" at the foot of the
// sidebar). It says only what the library last answered for the connection that is set now:
// - "Barkpark · checking" until this server, dataset and profile have answered (an answer for the old
//   connection never stands for the new one; library-refresh.js stamps barkparkLibraryScope only on a
//   current answer);
// - "Barkpark · 12" or "Barkpark · no papers" once it has;
// - "Barkpark · 12 last known" or "Barkpark · not reached" when the last refresh failed, with Try again.
// Try again runs one refresh at a time. The refusal itself is already a toast (library-refresh.js reports
// it), so the badge's own status line speaks only when Barkpark answers again: one message per recovery.
// Focus moves only off a Try again that has just gone away, and only when the person is still on it.
import { libraryScope } from './library-refresh.js';

const number = new Intl.NumberFormat('en-US');
const papers = n => `${number.format(n)} ${n === 1 ? 'paper' : 'papers'}`;

export function connectionModel(state) {
  const b = state.settings?.barkpark;
  if (!b?.enabled) return { kind: 'local', text: 'Local', title: 'Local library', retry: false };
  const where = b.effectiveServer || b.server || 'via bp CLI';
  const count = (state.barkparkDocs || []).length;
  if (state.barkparkLibraryScope !== libraryScope(state)) return { kind: 'checking', text: 'Barkpark · checking', title: `Asking ${where} for its papers`, retry: false };
  if (state.barkparkLibraryError) {
    return count
      ? { kind: 'stale', text: `Barkpark · ${number.format(count)} last known`, title: `${where} did not answer. Showing the ${papers(count)} from the last time it did.`, retry: true }
      : { kind: 'unavailable', text: 'Barkpark · not reached', title: `${where} did not answer.`, retry: true };
  }
  return { kind: 'ready', text: count ? `Barkpark · ${number.format(count)}` : 'Barkpark · no papers', title: where, retry: false };
}

// root: the .bw-account row holding #bw-connection, #bw-connection-retry and #bw-connection-status.
// refresh(): the library refresh (library-refresh.js); isShown(): false while the narrow sidebar is closed.
export function createConnectionBadge({ root, state, refresh, isShown = () => true }) {
  const label = root.querySelector('#bw-connection'), retry = root.querySelector('#bw-connection-retry'), status = root.querySelector('#bw-connection-status');
  let busy = false, destroyed = false, shown = null;
  const set = (node, key, value) => { if (node[key] !== value) node[key] = value; };

  function render() {
    if (destroyed) return;
    const model = connectionModel(state);
    const text = busy ? 'Barkpark · checking' : model.text;
    set(label, 'textContent', text); set(label, 'title', model.title);
    if (label.dataset.state !== (busy ? 'checking' : model.kind)) label.dataset.state = busy ? 'checking' : model.kind;
    const offer = busy || model.retry;
    if (retry.hidden === offer) retry.hidden = !offer;
    set(retry, 'textContent', busy ? 'Checking…' : 'Try again');
    if (busy) retry.setAttribute('aria-disabled', 'true'); else retry.removeAttribute('aria-disabled');
    // Speak once when Barkpark answers again after a refusal; renders without a change say nothing.
    const before = shown; shown = model.kind;
    if (model.kind === 'ready' && (before === 'stale' || before === 'unavailable')) status.textContent = `Barkpark answered. ${papers((state.barkparkDocs || []).length)}.`;
    else if (model.kind !== 'ready' && model.kind !== before && status.textContent) status.textContent = '';
  }

  async function tryAgain() {
    if (busy || destroyed) return;
    busy = true; render();
    try { await refresh(); } catch (error) { console.warn('Library refresh failed', error); }
    busy = false;
    if (destroyed) return;
    // Hand focus to the badge before Try again hides, only if the person is still on Try again and can see it.
    const stay = document.activeElement === retry && isShown();
    const gone = !connectionModel(state).retry;
    if (gone && stay) label.focus({ preventScroll: true });
    render();
  }
  retry.addEventListener('click', tryAgain);
  render();
  return { render, retry: tryAgain, destroy() { destroyed = true; retry.removeEventListener('click', tryAgain); } };
}
