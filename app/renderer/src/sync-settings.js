// Settings › Barkpark › Cloud sync (P4 slice 6, #7). Connect this profile's library to a cloud library, see in
// plain words what sync is doing, sync now, or disconnect. Below it, the summary and conflict cards from
// sync-conflict.js. The work happens in main/sync-service.js; the token goes in once, on Connect, and is never
// shown again. Hidden when this profile has no library of its own on this computer to sync.
import { esc } from './ui.js';
import { renderSyncSection, syncSummary, tagAdvice, tagPlace } from './sync-conflict.js';

let serial = 0;
const host = server => { try { return new URL(server).host; } catch { return String(server || ''); } };
const at = iso => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

// Pictures the last run could not move (main/sync-media.js): one line that names the note, the picture, why,
// and what happens next. A note held back here comes first (its words have not gone up), then a cloud picture
// not copied (its note's words synced); within each, one the person has to act on (`lasting`) first. A lasting
// reason is not tried away by sync, so it reads as needing the person (kind 'error'); `picture` marks the line.
const noteName = d => (d.title ? `the note “${d.title}”` : 'a note without a title');
const lastingFirst = list => [...list].sort((a, b) => Number(Boolean(b.lasting)) - Number(Boolean(a.lasting)));
function why(d, up) {
  switch (d.reason) {
    case 'too_large': return 'it’s too large to sync';
    case 'not_image': return 'its file isn’t a picture';
    case 'missing': return up ? 'its file isn’t on this computer' : 'the cloud library no longer has it';
    case 'refused': return `the cloud library ${up ? 'didn’t accept it' : 'didn’t let this computer copy it'}${d.status ? ` (${d.status})` : ''}`;
    default: return up ? 'its file couldn’t be read' : 'its file couldn’t be reached';
  }
}
function next(d, up) {
  if (d.lasting) return d.reason === 'too_large' ? 'Remove the picture or add a smaller one.' : 'Remove the picture or add it again.';
  return up ? 'Sync tries again each time.' : 'Sync tries again when the note changes.';
}
function pictureWords(media) {
  const held = lastingFirst(media?.held || []), down = lastingFirst((media?.documents || []).filter(d => d.direction === 'down'));
  if (held.length) {
    const d = held[0], others = (d.pictures?.length || 1) - 1, picture = d.picture || d.pictures?.[0] || 'a picture';
    const lead = held.length === 1 ? `${noteName(d)}, which waits on this computer. Its picture` : `${held.length} notes waiting on this computer. In ${noteName(d)}, the picture`;
    return { text: `Up to date with the cloud library, except ${lead} “${picture}”${others ? ` (and ${others} more)` : ''} couldn’t be sent: ${why(d, true)}. ${next(d, true)}`, kind: d.lasting ? 'error' : '', picture: true };
  }
  if (down.length) {
    const d = down[0];
    const lead = down.length === 1
      ? `the picture “${d.picture}” in ${noteName(d)}, which couldn’t be copied from the cloud: ${why(d, false)}. The note’s words synced.`
      : `${down.length} pictures that couldn’t be copied from the cloud; their notes’ words synced. The picture “${d.picture}” in ${noteName(d)}: ${why(d, false)}.`;
    return { text: `Up to date with the cloud library, except ${lead} ${next(d, false)}`, kind: d.lasting ? 'error' : '', picture: true };
  }
  return null;
}

// What waits for a person to publish it in Barkpark (main/sync-paper.js): the tags by name, why they wait (each has
// an unpublished draft, or Barkpark asks for a review), and the notes that wait for them. A person has to act, so
// it is an error line; like a picture line, automatic runs leave it in place.
const list = names => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);
// One sentence group for each reason (main/sync-conflicts.js `unpublished`), so what it says fits every tag it names.
function reviewWords(unpublished) {
  const said = ['draft', 'refused', 'review'].map(why => reasonWords((unpublished || []).filter(d => (d.draft ? 'draft' : d.refused ? 'refused' : 'review') === why), why)).filter(Boolean);
  return said.length ? { text: said.map((text, i) => (i ? text.replace(EXCEPT, 'Also not synced:') : text)).join(' '), kind: 'error', picture: true } : null;
}
const EXCEPT = 'Up to date with the cloud library, except';
function reasonWords(waits, why) {
  if (!waits.length) return null;
  const tags = [...new Set(waits.flatMap(d => d.tags || []))].map(tag => `“${tag}”`), many = tags.length > 1;
  const notes = waits.filter(d => d.type !== 'tag'), names = notes.map(d => (d.title ? `“${d.title}”` : 'a note without a title')), one = notes.length === 1;
  const places = new Set((notes.length ? notes : waits).map(d => d[why] ?? 'cloud')), place = places.size > 1 ? 'both' : [...places][0];
  const held = place === 'cloud' ? `${one ? 'its' : 'their'} latest changes are only on this computer until then`
    : place === 'local' ? (one ? 'a newer version of it is in the cloud library and has not come here yet' : 'newer versions of them are in the cloud library and have not come here yet')
      : 'their latest changes have not reached the other side yet';
  const those = `${one ? 'The note' : 'The notes'} ${list(names.length > 3 ? [...names.slice(0, 3), `${names.length - 3} more`] : names)} ${one ? 'waits' : 'wait'}`;
  if (!tags.length) return `${EXCEPT} what Barkpark won’t publish without a review. ${those}; ${held}. Review and publish in Barkpark, and sync tries again within an hour.`;
  const what = `${EXCEPT} the ${many ? 'tags' : 'tag'} ${list(tags)}, which`, waiting = `${those} for ${many ? 'them' : 'it'}; ${held}.`;
  const advice = notes.length ? `${waiting} ${tagAdvice({ tags: tags.length, place, notes: notes.length, refused: why === 'refused' })}` : '';
  if (why === 'draft') return `${what} ${many ? 'have unpublished drafts' : 'has an unpublished draft'} in ${tagPlace(place)}. ${advice || `Sync leaves ${many ? 'those drafts' : 'that draft'} as ${many ? 'they are' : 'it is'}. Nothing was lost.`}`;
  if (why === 'refused') return `${what} ${tagPlace(place)} doesn’t accept. ${advice || 'Nothing was lost. Sync tries again within an hour.'}`;
  return `${what} Barkpark won’t publish without a review.${notes.length ? ` ${waiting}` : ''} Review and publish the ${many ? 'tags' : 'tag'} in Barkpark, and sync tries again within an hour.`;
}
// Nothing for the person to do: the next run opens these notes again.
function unansweredWords(notes) {
  if (!notes?.length) return null;
  const one = notes.length === 1, sides = new Set(notes.map(n => n.side ?? 'cloud'));
  const held = sides.size > 1 ? 'Their latest changes have not reached the other side yet'
    : sides.has('local') ? (one ? 'A newer version of it is in the cloud library and has not come here yet' : 'Newer versions of them are in the cloud library and have not come here yet')
      : `${one ? 'Its' : 'Their'} latest changes are only on this computer until then`;
  return { text: `${EXCEPT} ${one ? noteName(notes[0]) : `${notes.length} notes`}, which couldn’t be opened just now. ${held}. Sync tries again by itself.`, kind: '' };
}
// Several can be true at once: none hides another.
function exceptions(status) {
  const said = [reviewWords(status.unpublished), pictureWords(status.runner?.last?.media), unansweredWords(status.unanswered)].filter(Boolean);
  return said.length ? { ...said[0], text: said.map(({ text }, i) => (i ? text.replace(EXCEPT, 'Also not synced:') : text)).join(' ') } : null;
}

// What sync is doing, in one or two plain sentences, and whether it needs the person (kind 'error').
export function describeSync(status, { time = at } = {}) {
  if (!(status?.connected ?? status?.configured)) return { text: 'Not connected. Your notes stay in the library on this computer.', kind: '' };
  // A profile moved here from another computer, or a keychain that changed: the cloud is known, its token is not.
  if (status.unlocked === false) return { text: 'This computer can’t unlock the saved token. Enter the token again to keep syncing; nothing is sent until then.', kind: 'error' };
  const runner = status.runner || {};
  if (status.available === false || runner.state === 'off') return { text: 'Paused until the library on this computer has started. Nothing is lost meanwhile.', kind: '' };
  switch (runner.state) {
    case 'running': return { text: 'Syncing…', kind: '' };
    case 'synced': return exceptions(status) || { text: 'Up to date with the cloud library.', kind: 'ok' };
    case 'offline': return { text: `Offline: the cloud library can’t be reached. Your edits are kept on this computer and sent when it can be reached${runner.nextAttemptAt ? ` (next try at ${time(runner.nextAttemptAt)})` : ''}.`, kind: '' };
    case 'refused': return { text: 'The cloud library no longer accepts the token. Nothing was lost. Disconnect, then connect again with a new token.', kind: 'error' };
    case 'failed': return runner.error?.side === 'local'
      ? { text: 'Sync stopped: the library on this computer did not answer. Nothing was lost. Press Sync now to try again.', kind: 'error' }
      : { text: `Sync stopped: the cloud library answered with an error${runner.error?.status ? ` (${runner.error.status})` : ''}. Nothing was lost. Press Sync now to try again.`, kind: 'error' };
    default: return { text: 'Connected. The first sync starts in a moment.', kind: '' };
  }
}

const field = (id, name, label, attrs = '', type = 'text') => `<label class="bw-sync-field" for="${id}-${name}"><span>${esc(label)}</span><input id="${id}-${name}" name="${name}" type="${type}" autocomplete="off" spellcheck="false" ${attrs}></label>`;

// Draws the section into `box` and keeps it current. Returns a function that stops listening.
export async function renderSyncSettings(box, sync) {
  const id = 'bw-sync-cloud-' + (++serial);
  let status, disposed = false;
  try { status = await sync.status(); } catch { status = null; }
  // #212's handlers answer `configured` only: a configured library is a connected one.
  const connectedOf = value => Boolean(value?.connected ?? value?.configured);
  if (!status || (!status.available && !connectedOf(status))) { box.hidden = true; box.innerHTML = ''; return () => {}; }
  box.hidden = false;

  // One message per event: the same words again are not written again, so the live region does not repeat them.
  // `picture`: the line names a picture a run could not move (pictureWords) or a tag that waits for a review (reviewWords).
  let pictureLine = false;
  const say = (text, kind = '', picture = false) => {
    const line = box.querySelector('.bw-sync-state'); if (!line) return;
    pictureLine = picture;
    if (line.textContent === text && line.classList.contains('ok') === (kind === 'ok') && line.classList.contains('err') === (kind === 'error')) return;
    line.textContent = text; line.classList.toggle('ok', kind === 'ok'); line.classList.toggle('err', kind === 'error');
  };
  // A field marked invalid stops being so once the person changes it.
  const unmark = event => event.target?.removeAttribute?.('aria-invalid');
  const conflicts = () => { const list = box.querySelector('.bw-sync-conflicts'); if (list) renderSyncSection(list, sync); };

  function drawConnected(value, notice = null) {
    const cloud = value.cloud || {};
    const where = cloud.server ? `${host(cloud.server)} · ${[cloud.workspace, cloud.project, cloud.dataset].filter(Boolean).join(' / ')}` : '';
    box.innerHTML = `<h3 id="${id}-title">Cloud sync</h3>
      <div class="bw-set" role="group" aria-labelledby="${id}-title"><div class="bw-set-text"><b>Cloud library</b>${where ? `<small>${esc(where)}</small>` : ''}<span class="bw-status bw-sync-state" id="${id}-state" role="status" aria-live="polite" tabindex="-1"></span></div>
      <div class="bw-set-ctl"><button type="button" class="bw-btn" data-act="sync-now">Sync now</button><button type="button" class="bw-btn" data-act="sync-disconnect" aria-describedby="${id}-disconnect">Disconnect</button></div></div>
      <p class="bw-sheet-hint" id="${id}-disconnect">Disconnect stops sync and forgets the token. Your notes on this computer stay as they are.</p>
      ${value.unlocked === false ? `<form class="bw-sync-unlock" aria-labelledby="${id}-title" novalidate>
        <div class="bw-set bw-set-stack">${field(id, 'token', 'Token', `placeholder="token" aria-describedby="${id}-token-help ${id}-state"`, 'password')}<small id="${id}-token-help">The same cloud library, again on this computer. Kept encrypted here and never shown again.</small></div>
        <div class="bw-set"><div class="bw-set-ctl"><button type="submit" class="bw-btn">Connect again</button></div></div>
      </form>` : ''}
      <div class="bw-sync-conflicts" hidden></div>`;
    const words = describeSync({ ...value, connected: true });
    say(notice?.text || words.text, notice?.kind ?? words.kind, !notice && Boolean(words.picture));
    const now = box.querySelector('[data-act="sync-now"]'), off = box.querySelector('[data-act="sync-disconnect"]');
    now.onclick = async () => {
      now.disabled = true; say('Syncing…');
      let next = null;
      try { next = await sync.runNow(); } catch { next = null; }
      if (disposed || !box.contains(now) || off.disabled) return;
      now.disabled = false;
      if (next && connectedOf(next)) { const w = describeSync({ ...next, connected: true }); say(w.text, w.kind, Boolean(w.picture)); conflicts(); }
      else say('Sync could not be started. Nothing was changed. Try again in a moment.', 'error');
    };
    off.onclick = async () => {
      off.disabled = now.disabled = true;
      let answer = null;
      try { answer = await sync.disconnect(); } catch { answer = null; }
      if (disposed) return;
      if (!answer?.ok) { off.disabled = now.disabled = false; say('Sync could not be turned off. Try again in a moment.', 'error'); off.focus(); return; }
      status = answer.status || { connected: false, available: true };
      drawForm({ text: 'Disconnected. Your notes stay on this computer.', kind: '' });
      box.querySelector(`#${id}-server`)?.focus();
    };
    const unlock = box.querySelector('.bw-sync-unlock');
    // Typing a new token takes back the mark; the status line keeps saying what happened.
    if (unlock) unlock.oninput = unmark;
    if (unlock) unlock.onsubmit = async event => {
      event.preventDefault();
      const input = unlock.querySelector('[name="token"]'), button = unlock.querySelector('[type="submit"]');
      if (button.disabled || off.disabled) return;
      input.removeAttribute('aria-invalid');
      button.disabled = true; unlock.setAttribute('aria-busy', 'true');
      say('Checking the cloud library…');
      // The cloud is the one already saved; only the token is new. Connect checks it before anything is saved.
      let answer;
      try { answer = await sync.connect({ ...cloud, token: input.value }); } catch { answer = { ok: false, field: null, message: 'Barkdown could not connect. Nothing was saved. Try again in a moment.' }; }
      if (disposed || !box.contains(unlock)) return;
      unlock.removeAttribute('aria-busy'); button.disabled = false;
      if (off.disabled) return;
      if (answer?.ok) {
        status = answer.status;
        drawConnected(status, { text: 'Connected again. Sync has started.', kind: 'ok' });
        box.querySelector('.bw-sync-state').focus();
        return;
      }
      say(answer?.message || 'Barkdown could not connect. Nothing was saved.', 'error');
      // A refused token or seat points at the token; an unreachable cloud does not.
      if (answer?.field === 'token' || answer?.field === 'workspace') { input.setAttribute('aria-invalid', 'true'); input.focus(); } else button.focus();
    };
    conflicts();
  }

  function drawForm(notice = null) {
    box.innerHTML = `<h3 id="${id}-title">Cloud sync</h3>
      <form class="bw-sync-connect" aria-labelledby="${id}-title" novalidate>
        <p class="bw-sheet-note">Connect a cloud library to keep this library and the cloud in step. Edits made offline are sent when the cloud can be reached again.</p>
        <div class="bw-set bw-set-stack">${field(id, 'server', 'Cloud address', `placeholder="https://your-library.barkpark.cloud" inputmode="url" aria-describedby="${id}-status"`)}</div>
        <div class="bw-set bw-sync-scope">${field(id, 'workspace', 'Workspace', `value="default" aria-describedby="${id}-status"`)}${field(id, 'project', 'Project', `value="default" aria-describedby="${id}-status"`)}${field(id, 'dataset', 'Dataset', `value="production" aria-describedby="${id}-status"`)}</div>
        <div class="bw-set bw-set-stack">${field(id, 'token', 'Token', `placeholder="token" aria-describedby="${id}-token-help ${id}-status"`, 'password')}<small id="${id}-token-help">Kept encrypted on this computer and never shown again.</small></div>
        <div class="bw-set"><div class="bw-set-text"><span class="bw-status bw-sync-state" id="${id}-status" role="status" aria-live="polite" tabindex="-1"></span></div><div class="bw-set-ctl"><button type="submit" class="bw-btn">Connect</button></div></div>
      </form>`;
    const form = box.querySelector('form');
    form.oninput = unmark;
    const words = describeSync({ connected: false });
    say(notice?.text || words.text, notice?.kind ?? words.kind);
    form.onsubmit = async event => {
      event.preventDefault();
      const button = form.querySelector('[type="submit"]'), inputs = [...form.querySelectorAll('input')];
      for (const input of inputs) input.removeAttribute('aria-invalid');
      const value = Object.fromEntries(inputs.map(input => [input.name, input.value]));
      button.disabled = true; form.setAttribute('aria-busy', 'true');
      say('Checking the cloud library…');
      let answer;
      try { answer = await sync.connect(value); } catch { answer = { ok: false, code: 'failed', field: null, message: 'Barkdown could not connect. Nothing was saved. Try again in a moment.' }; }
      if (disposed) return;
      form.removeAttribute('aria-busy'); button.disabled = false;
      if (answer?.ok) {
        status = answer.status;
        drawConnected(status, { text: 'Connected. The first sync has started.', kind: 'ok' });
        box.querySelector('.bw-sync-state').focus();
        return;
      }
      // Nothing was saved. Say why, mark the field to fix, and put focus there; the token is never kept in the page.
      say(answer?.message || 'Barkdown could not connect. Nothing was saved.', 'error');
      const wrong = answer?.field ? form.querySelector(`[name="${answer.field}"]`) : null;
      if (wrong) { wrong.setAttribute('aria-invalid', 'true'); wrong.focus(); } else button.focus();
    };
  }

  if (connectedOf(status)) drawConnected(status); else drawForm();
  let lastState = status?.runner?.state ?? null;
  const unsubscribe = typeof sync.onChanged === 'function' ? sync.onChanged(next => {
    if (disposed || !connectedOf(next) || !box.querySelector('[data-act="sync-now"]')) return;
    // The runner cannot change a locked card. Keep any feedback from Connect again visible.
    if (next.unlocked === false && box.querySelector('.bw-sync-unlock')) return;
    const w = describeSync({ ...next, connected: true });
    // An automatic run does not swap a picture line for "Syncing…": the run that ends says it again only if
    // something changed, so a picture that still can't cross is announced once, not every minute.
    if (!(pictureLine && next.runner?.state === 'running')) say(w.text, w.kind, Boolean(w.picture));
    // The summary below reads the same status, so it never says "Not synced yet." under "Up to date".
    const line = box.querySelector('.bw-sync-summary');
    if (line && next.configured) line.textContent = syncSummary(next);
    // A run that ends may bring new conflicts: redraw them, unless the person is in the middle of one.
    const state = next.runner?.state ?? null, list = box.querySelector('.bw-sync-conflicts');
    if (state !== lastState && state !== 'running' && list && !list.contains(document.activeElement) && !list.querySelector('[aria-busy="true"]')) conflicts();
    lastState = state;
  }) : () => {};
  return () => { disposed = true; unsubscribe?.(); };
}
