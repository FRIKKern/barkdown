import { el, esc, toast, errorMessage, relativeTime } from './ui.js';
import { openDialog, reuseDialog, dismissDialog } from './dialogs.js';
import { libraryScope } from './library-refresh.js';
import { state } from './state.js';

export async function openDeletedNotes({ refresh, openPaper }) {
  const scope = libraryScope(state), api = window.barkdown;
  // Open for this library: shown again, not stacked. Open for a library that has since changed: closed first.
  if (reuseDialog('.bw-paper-recovery', open => open.dataset.scope === scope)) return;
  const stale = reuseDialog('.bw-paper-recovery');
  if (stale) dismissDialog(stale);
  const node = el(`<section class="bw-sheet bw-paper-recovery" role="dialog" aria-label="Deleted notes"><h2>Deleted notes</h2><p class="bw-sheet-hint">Recover a separate copy. Existing links and page placement stay with the original note.</p><div class="bw-recovery-list" aria-live="polite">Loading…</div><div class="bw-sheet-actions"><button data-close>Close</button></div></section>`);
  node.dataset.scope = scope;
  const close = openDialog(node);
  node.querySelector('[data-close]').onclick = close;
  const current = () => node.isConnected && scope === libraryScope(state);
  const host = node.querySelector('.bw-recovery-list');
  // Screen readers hear each answer once, from this status line, instead of the whole list again after a redraw.
  host.removeAttribute('aria-live');
  const status = el('<p class="bw-recovery-status bw-small" role="status" aria-live="polite"></p>');
  host.before(status);
  const say = text => { if (node.isConnected) status.textContent = text; };
  // The heading takes focus when the sheet opens, so the keyboard starts inside it and a screen reader names it.
  const heading = node.querySelector('h2');
  heading.tabIndex = -1;
  heading.focus();

  // Only the newest list answer is drawn; an older one that arrives late is dropped.
  let generation = 0;
  // One action per note at a time, across redraws: a redrawn row of a note still at work stays inert.
  const busy = new Set();
  const live = mine => current() && mine === generation;
  // Focus moves after an await only when it is where the action left it: on the pressed control, or lost to
  // the page because that control was redrawn. Focus the user has taken anywhere else stays there.
  const untouched = pressed => { const a = document.activeElement; return !a || a === document.body || a === pressed; };
  const rowFor = key => [...host.querySelectorAll('.bw-recovery-row')].find(n => n.dataset.key === key);
  const setBusy = (row, on) => row?.querySelectorAll('button').forEach(b => { if (on) b.setAttribute('aria-disabled', 'true'); else b.removeAttribute('aria-disabled'); });
  const name = r => r.title || 'Untitled';
  // Each button keeps its short name and is described by its note's title, so a screen reader says which note.
  let rowIds = 0;
  const sentence = error => { const m = errorMessage(error).trim(); return /[.!?]$/.test(m) ? m : `${m}.`; };

  async function load({ focusKey = null, focusFrom = null, announce = true } = {}) {
    const mine = ++generation;
    let records, binding;
    try { ({ records, binding } = await api.barkpark.deletedNotes()); }
    catch (error) {
      if (!live(mine)) return;
      const keep = focusKey && untouched(focusFrom);
      host.innerHTML = `<p>Could not list deleted notes: ${esc(sentence(error))}</p><button type="button" data-retry>Try again</button>`;
      const retry = host.querySelector('[data-retry]');
      retry.onclick = () => { host.innerHTML = '<p>Loading…</p>'; say('Loading deleted notes…'); heading.focus(); void load({ focusKey: 'retry', focusFrom: heading }); };
      say('Could not list deleted notes.');
      if (keep) retry.focus();
      return;
    }
    if (!live(mine)) return;
    const keep = focusKey && untouched(focusFrom);
    host.innerHTML = records.length ? '' : '<p class="bw-muted">No deleted notes in this library.</p>';
    const list = records.length ? host.appendChild(el('<div role="list" aria-label="Deleted notes"></div>')) : null;
    for (const r of records) list.appendChild(rowView(r, binding));
    if (announce) say(records.length ? `${records.length} deleted ${records.length === 1 ? 'note' : 'notes'}.` : 'No deleted notes in this library.');
    if (!keep) return;
    // Back to the same note's button after a redraw; the first row's when the retry or the note is gone.
    const row = rowFor(focusKey) || host.querySelector('.bw-recovery-row');
    (row?.querySelector(`[data-${focusFrom?.dataset?.action || 'recover'}]`) || row?.querySelector('button') || heading).focus();
  }

  function rowView(r, binding) {
    const sent = r.status === 'sent', title = name(r), titleId = `bw-recovery-title-${++rowIds}`;
    const row = el(`<article class="bw-recovery-row" role="listitem"><div><strong id="${titleId}">${esc(title)}</strong><p class="bw-small bw-muted">${sent ? 'Deletion unconfirmed · ' : 'Deleted · '}${esc(relativeTime(r.at))}</p>${sent ? '<p class="bw-small">The original may still exist. Checking only reads its status.</p>' : ''}</div><div class="bw-sheet-actions">${sent ? `<button type="button" data-check data-action="check" aria-describedby="${titleId}">Check deletion</button>` : ''}<button type="button" data-recover data-action="recover" aria-describedby="${titleId}">${r.copyId ? 'Open recovered copy' : 'Recover a copy'}</button></div></article>`);
    row.dataset.key = r.key;
    if (busy.has(r.key)) setBusy(row, true);
    const perform = async (action, pressed) => {
      if (busy.has(r.key) || !current()) return;
      busy.add(r.key); setBusy(row, true);
      let reload = false, focusBack = false;
      try {
        if (action === 'check') {
          let result;
          try { result = await api.barkpark.checkDeletion(r.key, binding); }
          catch (error) { if (current()) say(`Could not check “${title}”: ${sentence(error)} Try again.`); return; }
          if (!current()) return;
          say(result?.status === 'deleted' ? `Deletion of “${title}” is confirmed.` : `Deletion of “${title}” is still unconfirmed. The original may still exist.`);
          reload = focusBack = true;
        } else {
          let paper;
          // A failed answer does not mean no copy was made: the request may have landed. Saying so is the truth,
          // and pressing again is safe, because a retry of this note's request opens the same copy.
          try { paper = await api.barkpark.recoverNote(r.key, binding); }
          catch (error) { if (current()) say(`Could not confirm a copy of “${title}”: ${sentence(error)} A copy may have been made. Pressing the button again is safe: it never makes a second copy.`); reload = focusBack = true; return; }
          if (!current()) return;
          let listed = true;
          try { await refresh(); } catch { listed = false; }
          if (!current()) return;
          close(); openPaper(paper);
          toast(`${r.copyId ? 'Opened the recovered copy' : 'Recovered a copy. Add it to Pages wherever you like.'}${listed ? '' : ' The page list did not refresh yet.'}`);
        }
      } finally {
        busy.delete(r.key);
        if (current()) {
          setBusy(rowFor(r.key), false);
          if (reload) void load({ focusKey: focusBack ? r.key : null, focusFrom: pressed, announce: false });
        }
      }
    };
    for (const button of row.querySelectorAll('button')) {
      button.onclick = () => { if (button.getAttribute('aria-disabled') !== 'true') void perform(button.dataset.action, button); };
    }
    return row;
  }
  await load();
}
