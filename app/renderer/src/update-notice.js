// A new version, said once and calmly. When a copy that keeps itself up to date (main/updates.js) has one waiting, a
// line at the foot of the sidebar says it installs when the person quits, with Restart now for who does not want to
// wait. While the profile is copied and the update handed over, a notice says what the window is waiting for.
// Looking, downloading and failing to look are said only in Settings › About.
import { toast, errorMessage } from './ui.js';

export function updateModel(u) {
  if (!u?.auto) return { kind: 'none' };
  if (u.phase === 'snapshotting') return { kind: 'busy', text: 'Keeping a copy of your notes before the update…' };
  if (u.phase === 'installing') return { kind: 'busy', text: 'Installing the update. Barkdown closes in a moment.' };
  if (u.phase !== 'downloaded') return { kind: 'none' };
  return { kind: 'ready', text: u.message || 'A new version is ready. It installs when you quit.', title: `Barkdown ${u.latest}` };
}

// Settings › About: what the checker knows, in one sentence; null keeps the ordinary text for the phase.
export function selfUpdateText(u) {
  if (!u?.auto) return null;
  if (u.phase === 'downloaded' && !u.message) return `Barkdown ${u.latest} is ready. It installs when you quit.`;
  if (u.phase === 'installing') return `Installing Barkdown ${u.latest}…`;
  if (u.failures >= 3 && ['idle', 'current', 'available'].includes(u.phase)) return `Version ${u.version} on the ${u.channel} channel. The last ${u.failures} tries to get a newer one did not succeed${u.trouble ? ` (${u.trouble})` : ''}. Barkdown keeps trying.`;
  return null;
}

// Installs now and opens again. The main process saves, copies the profile and answers why when it did not install.
export async function restartToUpdate({ api, prepareProfile, preparationStatus = async () => {} }) {
  const before = await api.updates.status();
  if (!before.auto && before.snapshots) await prepareProfile();
  const after = await api.updates.install();
  if (before.auto && after.phase !== 'installing') await preparationStatus().catch(() => {});
  return after;
}

export function installUpdateNotice({ api, root, prepareProfile, preparationStatus }) {
  const line = root.querySelector('#bw-update'), text = line.querySelector('span'), button = line.querySelector('button');
  let busy = null;
  function render(u) {
    const model = updateModel(u), ready = model.kind === 'ready';
    if (line.hidden === ready) line.hidden = !ready;
    if (ready) { if (text.textContent !== model.text) text.textContent = model.text; line.title = model.title; }
    if (model.kind !== 'busy') { busy?.remove(); busy = null; return; }
    if (!busy) { busy = document.createElement('aside'); busy.className = 'bw-preparation-notice bw-update-progress'; busy.setAttribute('role', 'status'); busy.append(document.createElement('p')); document.body.append(busy); }
    if (busy.firstChild.textContent !== model.text) busy.firstChild.textContent = model.text;
  }
  button.onclick = async () => {
    if (button.getAttribute('aria-disabled') === 'true') return;
    button.setAttribute('aria-disabled', 'true');
    try { render(await restartToUpdate({ api, prepareProfile, preparationStatus })); }
    catch (error) { toast(errorMessage(error), 'error'); }
    finally { button.removeAttribute('aria-disabled'); }
  };
  api.updates.status().then(render).catch(() => {});
  return api.updates.onChange(render);
}
