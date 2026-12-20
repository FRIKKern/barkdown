// The sync conflict card (P4 slice 3, #7). When the same part of a note changed on this computer and in the
// cloud, sync keeps both versions and writes neither (main/sync-push.js). This card shows the two side by side,
// by field and by block with the differing words marked, and offers three ways out: keep mine, keep the cloud's,
// or keep both (the cloud version becomes a new note). The comparison and every write live in
// main/sync-conflicts.js; this file only draws what it is given and reports the person's choice.
import { el, esc } from './ui.js';

let serial = 0;

const LABEL = {
  dismiss: () => 'Close',
  mine: view => (view.local.deleted ? 'Keep it deleted' : 'Keep my version'),
  theirs: view => (view.cloud.deleted ? 'Delete it here too' : 'Keep the cloud version'),
  both: () => 'Keep both',
};
const HELP = {
  dismiss: () => 'Keep both copies where they are. Review again when either version changes.',
  mine: view => (view.local.deleted ? 'Deletes the note in the cloud as well.'
    : view.cloud.deleted ? 'Puts your version back in the cloud.'
      : 'Sends your version to the cloud. The cloud version stays in the note’s history.'),
  theirs: view => (view.cloud.deleted ? 'Removes the note from this computer as well. Your changes here are not kept.'
    : view.local.deleted ? 'Brings the cloud version back to this computer.'
      : 'Replaces the version on this computer with the cloud version. Your changes here are not kept.'),
  both: view => `Keeps your version in this note and saves the cloud version as a new note, “${view.copyTitle}”.`,
};
const DONE = {
  dismiss: () => 'Sync paused. Your draft is kept.',
  mine: view => (view.local.deleted ? 'Done. The note is deleted in the cloud too.' : 'Done. Your version is kept, here and in the cloud.'),
  theirs: view => (view.cloud.deleted ? 'Done. The note is deleted here too.' : 'Done. The cloud version is kept.'),
  both: (view, result) => `Done. Both are kept: the cloud version is now the note “${result.copy?.title || view.copyTitle}”.`,
};
const TAG = { changed: 'Changed in both', local_only: 'Only on this computer', cloud_only: 'Only in the cloud' };

const words = runs => runs.map(([text, changed]) => (changed ? `<mark>${esc(text)}</mark>` : esc(text))).join('');
const hasText = runs => runs.some(([text]) => text.trim());
function sideHtml(name, part, missing) {
  const body = part === null ? `<em>${esc(missing)}</em>` : hasText(part) ? words(part) : '<em>Empty</em>';
  return `<div class="bw-sync-side"><div class="bw-sync-side-name">${esc(name)}</div><p>${body}</p></div>`;
}
const MAX_ROWS = 40;

function diffHtml(view) {
  const rows = [];
  for (const field of view.fields) {
    rows.push(`<div class="bw-sync-row" role="group" aria-label="${esc(field.label)}"><div class="bw-sync-what"><b>${esc(field.label)}</b><span class="bw-sync-tag">${field.overlap ? 'Changed in both' : 'Different'}</span></div><div class="bw-sync-pair">${sideHtml('This computer', field.local, 'Not set')}${sideHtml('Cloud', field.cloud, 'Not set')}</div></div>`);
  }
  for (const block of view.blocks) {
    const at = block.local?.at ?? block.cloud?.at;
    const name = `${block.kind} ${at}`;
    const missingHere = view.local.deleted ? 'Deleted' : 'Not in this version', missingThere = view.cloud.deleted ? 'Deleted' : 'Not in this version';
    rows.push(`<div class="bw-sync-row" role="group" aria-label="${esc(name)}"><div class="bw-sync-what"><b>${esc(name)}</b><span class="bw-sync-tag">${esc(block.change === 'changed' && !block.overlap ? 'Different' : TAG[block.change])}</span></div><div class="bw-sync-pair">${sideHtml('This computer', block.local ? block.local.text : null, missingHere)}${sideHtml('Cloud', block.cloud ? block.cloud.text : null, missingThere)}</div></div>`);
  }
  const shown = rows.slice(0, MAX_ROWS), hidden = rows.length - shown.length;
  const same = view.sameBlocks ? `<p class="bw-sync-same">${view.sameBlocks === 1 ? '1 other block is the same in both.' : `${view.sameBlocks} other blocks are the same in both.`}</p>` : '';
  const more = hidden > 0 ? `<p class="bw-sync-same">${hidden} more ${hidden === 1 ? 'difference is' : 'differences are'} not shown here.</p>` : '';
  if (!rows.length) return `<p class="bw-sync-same">The two versions have the same text; only their history differs.</p>`;
  return `<p class="bw-sync-key">Words that differ are <mark>marked</mark>.</p>${shown.join('')}${more}${same}`;
}

// One card. `resolve(key, choice)` answers { ok, result } or { ok: false, code, message, view };
// `done(result, message)` runs after a choice landed (the Paper tab reloads the note).
export function syncConflictCard(view, { resolve, done = () => {}, named = false } = {}) {
  const id = 'bw-sync-' + (++serial);
  const card = el(`<section class="bw-conflict bw-sync-card" aria-labelledby="${id}-title" data-sync-conflict></section>`);
  const draw = (current, notice = null) => {
    card.dataset.syncConflict = current.key;
    const paused = current.choices.includes('dismiss');
    const heading = paused ? (named ? `Sync paused for “${current.title}”` : 'Sync paused for this Paper') : named ? `Two versions of “${current.title}”` : 'Two versions of this note';
    const choices = current.choices.map(choice => `<div class="bw-sync-choice"><button type="button" class="bw-btn" data-choice="${choice}" aria-describedby="${id}-${choice}">${esc(LABEL[choice](current))}</button><small id="${id}-${choice}">${esc(HELP[choice](current))}</small></div>`).join('');
    card.innerHTML = `<h3 class="bw-sync-title" id="${id}-title" tabindex="-1">${esc(heading)}</h3>
      <p class="bw-sync-explain">${esc(current.explain)}${paused ? '' : ' Nothing is lost: both versions are kept until you choose.'}</p>
      <div class="bw-sync-diff">${diffHtml(current)}</div>
      <div class="bw-sync-choices" role="group" aria-label="${paused ? 'Paused sync' : 'Choose which version to keep'}">${choices}</div>
      ${current.noCopy === 'paper' ? '<p class="bw-sync-nocopy">There is no “Keep both” for a paper: the cloud library won’t keep a second paper this close to the first.</p>' : ''}
      <p class="bw-sync-status" role="status" aria-live="polite"${notice ? ` data-kind="${notice.kind}"` : ''}>${notice ? esc(notice.text) : ''}</p>`;
    for (const button of card.querySelectorAll('[data-choice]')) button.onclick = () => choose(current, button.dataset.choice);
  };
  const say = (text, kind) => { const line = card.querySelector('.bw-sync-status'); line.textContent = text; if (kind) line.dataset.kind = kind; else delete line.dataset.kind; };
  async function choose(current, choice) {
    const buttons = [...card.querySelectorAll('[data-choice]')];
    for (const b of buttons) b.disabled = true;
    card.setAttribute('aria-busy', 'true');
    say('Saving your choice…');
    let answer;
    try { answer = await resolve(current.key, choice); } catch { answer = { ok: false, code: 'failed', message: 'Your choice could not be saved. Nothing was changed on this computer. Try again in a moment.' }; }
    card.removeAttribute('aria-busy');
    if (answer?.ok) {
      card.dataset.settled = choice;
      const message = DONE[choice](current, answer.result || {});
      card.innerHTML = `<p class="bw-sync-status" role="status" aria-live="polite" data-kind="ok" tabindex="-1">${esc(message)}</p>`;
      card.querySelector('.bw-sync-status').focus();
      done(answer.result || {}, message);
      return;
    }
    if (answer?.code === 'gone') { card.innerHTML = `<p class="bw-sync-status" role="status" data-kind="ok">${esc(answer.message)}</p>`; done({}, answer.message); return; }
    // Refused or unreachable: nothing changed, the card stays. A newer version is drawn before anyone chooses again.
    if (answer?.view && answer.code === 'paper_view_unavailable') { draw(answer.view); card.querySelector('.bw-sync-title').focus(); return; }
    if (answer?.view && answer.code === 'moved') { draw(answer.view, { kind: 'error', text: answer.message + ' Choose again.' }); card.querySelector('.bw-sync-title').focus(); return; }
    for (const b of buttons) b.disabled = false;
    say(answer?.message || 'Your choice could not be saved. Nothing was changed on this computer.', 'error');
    card.querySelector(`[data-choice="${choice}"]`)?.focus();
  }
  draw(view);
  return card;
}

// The summary line, from the same status the Cloud sync status line reads (main/sync-service.js status()).
export function syncSummary(value) {
  const when = value.lastSynced ? `Last synced ${new Date(value.lastSynced).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}.` : 'Not synced yet.';
  const waiting = value.waiting ? `${value.waiting} ${value.waiting === 1 ? 'note is' : 'notes are'} waiting to be sent.` : 'Nothing is waiting to be sent.';
  const count = Array.isArray(value.conflicts) ? value.conflicts.length : 0;
  return `${when} ${waiting} ${count ? `${count} ${count === 1 ? 'note needs' : 'notes need'} your choice.` : 'No conflicts.'}`;
}

// Settings: one line of sync status and a card for each note waiting for a choice. Hidden until sync is set up.
export async function renderSyncSection(box, sync) {
  let status;
  try { status = await sync.status(); } catch { status = null; }
  if (!status?.configured) { box.hidden = true; box.innerHTML = ''; return; }
  box.hidden = false;
  box.innerHTML = '<div class="bw-set"><div class="bw-set-text"><b>Sync</b><small class="bw-sync-summary" role="status"></small></div></div><div class="bw-sync-list"></div>';
  const summary = value => { box.querySelector('.bw-sync-summary').textContent = syncSummary(value); };
  summary(status);
  if (!status.conflicts.length) return;
  let views = [];
  try { views = await sync.conflicts(); } catch { views = []; }
  const list = box.querySelector('.bw-sync-list');
  const refresh = () => sync.status().then(value => value?.configured && summary(value)).catch(() => {});
  for (const view of views) list.appendChild(syncConflictCard(view, { named: true, resolve: (key, choice) => sync.resolve(key, choice), done: refresh }));
}
