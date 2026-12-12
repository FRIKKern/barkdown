// The Backlinks and History panel under a Paper note (tabs/paper.js #links). It reads both lists from the
// library and says what it found: the notes that link here, "No other note links here yet.", or, when the
// library could not be asked, that it could not check, with Try again. A failed check never reads as "none":
// a list shown earlier for the same note in the same library stays, marked as possibly out of date.
//
// Async rules (tests/paper-links.test.mjs):
// - each load has a number; only the newest answer is drawn, so a slow early answer never overwrites a newer one;
// - a closed panel (the tab closed, the note deleted) draws nothing, says nothing and moves no focus;
// - Try again runs one check at a time and says its result once, in a status region that outlives redraws;
// - following a backlink happens once per drawing, however often it is pressed;
// - focus moves only when it was inside the panel at the moment the answer is drawn: then it stays on the same
//   row, or goes to the first row (or the Backlinks heading) when its button is gone. Focus elsewhere stays put.
import { esc, iconHtml, relativeTime, errorMessage } from './ui.js';

let panels = 0;
export const LINKS_EMPTY = 'No other note links here yet.';
export const linksCountText = count => count === 1 ? 'One note links here.' : `${count} notes link here.`;
const failedText = reason => `Could not check which notes link here: ${reason}. Make sure the library is running, then try again.`;
const staleText = reason => `Could not check again: ${reason}. This list may be out of date.`;
const historyFailedText = reason => `Could not load this note's history: ${reason}.`;
const reasonOf = error => String(errorMessage(error) || 'no answer').replace(/[.\s]+$/, '') || 'no answer';

// host: the #links element. read(): { id, binding } of the note shown now. follow(id): open a backlink.
export function createPaperLinks({ host, api, read, follow }) {
  const uid = `bw-links-${++panels}`;
  host.classList.add('bw-doc-links');
  host.innerHTML = `<div class="bw-links-body"></div><p class="bw-links-status" role="status" aria-live="polite" id="${uid}-status"></p>`;
  const body = host.querySelector('.bw-links-body'), status = host.querySelector('.bw-links-status');
  let token = 0, closed = false, retrying = false, followed = false;
  let announce = false; // a Try again is waiting to hear the next answer drawn, its own or a newer one
  // { id, binding, backlinks } from the last answer that reached the library, for this note in this library only:
  // after a rebind the same id names a note in another library, whose list it must not inherit.
  let known = null;
  const knows = (id, binding) => known?.id === id && known.binding === binding;

  function say(text) { if (!closed) status.textContent = text; }

  function view(id, binding, backlinks, history) {
    const parts = [];
    const rows = backlinks.ok ? backlinks.value : knows(id, binding) ? known.backlinks : null;
    const backlinkError = backlinks.ok ? '' : rows ? staleText(backlinks.reason) : failedText(backlinks.reason);
    // The heading is always drawn: it names what the empty line or the error is about, and takes focus when a
    // Try again that had focus leaves no row to land on.
    parts.push(`<h3 id="${uid}-backlinks" tabindex="-1">Backlinks</h3>`);
    if (rows?.length) parts.push(`<ul class="bw-links-list" aria-labelledby="${uid}-backlinks">${rows.map(d => `<li><button type="button" data-open="${esc(d.id)}">${iconHtml('file-text')}<span>${esc(d.title || d.id)}</span><small>links here</small></button></li>`).join('')}</ul>`);
    else if (backlinks.ok) parts.push(`<p class="bw-links-empty">${LINKS_EMPTY}</p>`);
    if (backlinkError) parts.push(`<p class="bw-links-error" id="${uid}-error">${esc(backlinkError)}</p>`);
    const describedBy = [backlinkError && `${uid}-error`, !history.ok && `${uid}-history-error`].filter(Boolean).join(' ');
    if (history.ok && history.value.length) parts.push(`<h3>History</h3>${history.value.slice(0, 8).map(r => `<div class="bw-rev"><span>rev ${esc(String(r.rev).slice(0, 8))}</span><span>${esc(r.summary || '')}</span><span>${esc(r.actor || '')} · ${esc(relativeTime(r.at))}</span></div>`).join('')}`);
    if (!history.ok) parts.push(`<h3>History</h3><p class="bw-links-error" id="${uid}-history-error">${esc(historyFailedText(history.reason))}</p>`);
    if (!backlinks.ok || !history.ok) parts.push(`<button type="button" class="bw-btn bw-links-retry" data-links-retry aria-describedby="${describedBy}">${iconHtml('rotate-cw', 12)} Try again</button>`);
    return { html: parts.join(''), said: backlinkError || (rows.length ? linksCountText(rows.length) : LINKS_EMPTY) };
  }

  function draw(id, binding, backlinks, history) {
    // Where focus is now, not where it was when the check began: a person who moved on keeps their place.
    const active = document.activeElement, inside = body.contains(active);
    const was = inside ? (active.dataset.open != null ? `[data-open="${CSS.escape(active.dataset.open)}"]` : active.hasAttribute('data-links-retry') ? '[data-links-retry]' : null) : null;
    const { html, said } = view(id, binding, backlinks, history);
    body.innerHTML = html;
    followed = false;
    body.querySelectorAll('[data-open]').forEach(button => { button.onclick = () => { if (closed || followed) return; followed = true; follow(button.dataset.open); }; });
    const retry = body.querySelector('[data-links-retry]');
    if (retry) retry.onclick = () => { void retryNow(); };
    if (announce) { announce = false; say(said); }
    if (inside) (was && body.querySelector(was) || body.querySelector('[data-open]') || body.querySelector('h3'))?.focus({ preventScroll: true });
  }

  async function check() {
    const mine = ++token, { id, binding } = read();
    const settle = ask => { let answer; try { answer = Promise.resolve(ask()); } catch (error) { answer = Promise.reject(error); } return answer.then(value => ({ ok: true, value: Array.isArray(value) ? value : [] }), error => ({ ok: false, reason: reasonOf(error) })); };
    const [backlinks, history] = await Promise.all([settle(() => api.barkpark.backlinks(id, binding)), settle(() => api.barkpark.history(id, binding))]);
    // A newer check, another note, another library or a closed panel: this answer is old news.
    const now = read();
    if (closed || mine !== token || now.id !== id || now.binding !== binding) return null;
    if (!knows(id, binding)) known = null;
    if (backlinks.ok) known = { id, binding, backlinks: backlinks.value };
    draw(id, binding, backlinks, history);
    return { backlinks, history };
  }

  async function retryNow() {
    if (closed || retrying) return;
    retrying = true;
    const button = body.querySelector('[data-links-retry]');
    button?.setAttribute('aria-disabled', 'true');
    body.setAttribute('aria-busy', 'true');
    say('Checking links…');
    announce = true;
    try { await check(); } finally {
      retrying = false;
      if (!closed) { body.removeAttribute('aria-busy'); body.querySelector('[data-links-retry]')?.removeAttribute('aria-disabled'); }
    }
  }

  return {
    load: () => closed ? Promise.resolve(null) : check(),
    retry: retryNow,
    // The note was deleted or removed: empty the panel and drop any answer still on its way.
    clear() { token++; known = null; announce = false; body.innerHTML = ''; status.textContent = ''; body.removeAttribute('aria-busy'); },
    destroy() { closed = true; token++; },
  };
}
