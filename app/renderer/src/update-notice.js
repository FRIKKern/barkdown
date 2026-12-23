// A new version, said once and calmly. When a copy that keeps itself up to date (main/updates.js) has one waiting, a
// line at the foot of the sidebar says so, with Restart now. Nothing happens to it until that is pressed. While it
// installs, a notice says what the window is waiting for, and after a try that did not install the next start says why.
// Looking, downloading and failing to look are said only in Settings › About.
import { toast, errorMessage } from './ui.js';

export function updateModel(u) {
  if (!u?.auto) return { kind: 'none' };
  if (u.phase === 'installing') return { kind: 'busy', text: 'Installing the update. Your notes are copied first, and Barkdown opens again when it is done.' };
  if (u.phase !== 'downloaded') return u.missed ? { kind: 'note', text: `The update did not install. ${u.why}` } : { kind: 'none' };
  return { kind: 'ready', text: u.message || (u.again ? `A new version is ready. It did not install last time: ${u.why}` : 'A new version is ready.'), title: `Barkdown ${u.latest}` };
}

// Settings › About: what the checker knows, in one sentence; null keeps the ordinary text for the phase.
export function selfUpdateText(u) {
  if (!u?.auto) return null;
  if (u.phase === 'downloaded' && !u.message) return `Barkdown ${u.latest} is ready. ${u.again ? `It did not install last time: ${u.why} Restart now tries again.` : 'Restart now installs it.'}`;
  if (u.phase === 'installing') return `Installing Barkdown ${u.latest}…`;
  if (u.failures >= 3 && ['idle', 'current', 'available'].includes(u.phase)) return `Version ${u.version} on the ${u.channel} channel. The last ${u.failures} tries to get a newer one did not succeed${!u.trouble ? '' : /^net::/.test(u.trouble) ? ' because the network did not answer' : ` (${u.trouble})`}. Barkdown keeps trying.`;
  return null;
}

// Installs now and opens again. The main process saves, closes, copies and answers why when it did not start.
export async function restartToUpdate({ api, prepareProfile }) {
  const before = await api.updates.status();
  if (!before.auto && before.snapshots) await prepareProfile();
  return api.updates.install();
}

export function installUpdateNotice({ api, root, prepareProfile }) {
  // Screen readers hear the words from one line outside the workspace: it is there from the start, holds no button and
  // is not paused with the workspace.
  const line = root.querySelector('#bw-update'), spoken = document.querySelector('#bw-update-status'), text = line.querySelector('span'), button = line.querySelector('button');
  let busy = null;
  function render(u) {
    const model = updateModel(u), ready = model.kind === 'ready', shown = ready || model.kind === 'note';
    if (spoken.textContent !== (model.text || '')) spoken.textContent = model.text || '';
    if (line.hidden === shown) line.hidden = !shown;
    button.hidden = !ready;
    if (shown) { if (text.textContent !== model.text) text.textContent = model.text; line.title = model.title || ''; }
    if (model.kind !== 'busy') { busy?.remove(); busy = null; return; }
    if (!busy) { busy = document.createElement('aside'); busy.className = 'bw-preparation-notice bw-update-progress'; busy.append(document.createElement('p')); document.body.append(busy); }
    if (busy.firstChild.textContent !== model.text) busy.firstChild.textContent = model.text;
  }
  button.onclick = async () => {
    if (button.getAttribute('aria-disabled') === 'true') return;
    button.setAttribute('aria-disabled', 'true');
    try { render(await restartToUpdate({ api, prepareProfile })); }
    catch (error) { toast(errorMessage(error), 'error'); }
    finally { button.removeAttribute('aria-disabled'); }
  };
  api.updates.status().then(render).catch(() => {});
  return api.updates.onChange(render);
}
