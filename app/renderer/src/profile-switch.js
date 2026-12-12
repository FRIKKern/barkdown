// Settings › Library profile › Switch (settings.js). One switch at a time, said where the person is looking:
// what it is doing while it saves and opens the other profile, what it knows after a failure (a select whose
// answer was lost may still have switched, so main is asked before anything is called certain), and focus back
// on Switch only when the person is still there. The sheet may close or redraw its profile box mid-switch: a
// closed sheet gets no status text and no focus, only one toast; a redrawn box gets the switch's state back.
//
// deps: api (window.barkdown), beforeSwitch() → true, false (the open work already said why) or a reason to say,
// blocked() → a reason not to start, or null; unsaved() → true while the window holds work a reload would drop
// (asked again, without a word to the person, right before the reload); reload(), toast(text, kind),
// plain(error) → text, isOpen(), workspace() → the regions to make inert while main opens the other profile.
//
// Work must not turn unsaved during the switch: once main has rotated the profile generation, this window's owned
// calls (files.write, paper saves, state:save) are refused as a stale view, and project buffers live only in
// memory, so nothing typed after the select can be saved here. So, as profile-preparation.js does for its
// capture, the workspace is inert from just before the select until the reload: the main panes, sidebar and tab
// strip, but not the dialog host (#bw-dialog), where the Settings sheet keeps Switch focused and usable. A failed
// select gives the workspace back. unsaved() stays as a second guard; if it ever fires, it says what is true.
//
// While the workspace is held, a line over it says so (switch-hold.js): quiet while the sheet's status line says
// the same, spoken once the sheet closes mid-switch (closed()), gone when the workspace is given back.
import { showSwitchHold, holdText } from './switch-hold.js';

export function createProfileSwitch({ api, beforeSwitch, blocked = () => null, unsaved = () => false, reload, toast, plain, isOpen, workspace = () => [] }) {
  let nodes = null, busy = null, said = { text: '', kind: '' }, loads = 0, thaw = null, banner = null;

  const paint = () => {
    if (!nodes) return;
    nodes.status.textContent = said.text;
    nodes.status.className = 'bw-status bw-set-note' + (said.kind ? ' ' + said.kind : '');
    // aria-disabled, not disabled: a disabled button drops focus to the page in Chromium, and focus stays here.
    // Idle is the attributes' absence, as elsewhere in the app (goals.js, settings.js), not "false".
    for (const name of ['aria-disabled', 'aria-busy']) busy ? nodes.button.setAttribute(name, 'true') : nodes.button.removeAttribute(name);
    nodes.select.disabled = Boolean(busy);
    if (busy) nodes.select.value = busy.id;
  };
  const say = (text, kind = '') => { said = { text, kind }; if (isOpen()) paint(); };
  // A profile made a moment ago is an option before the next list answer names it.
  const nameOf = id => nodes?.names.get(id) || [...(nodes?.select.options || [])].find(option => option.value === id)?.textContent || 'the other profile';

  // The settled word: in the sheet's status line while it is open, as one toast once it has closed.
  function settle(text, kind) {
    busy = null;
    thaw?.(); thaw = null;
    if (!isOpen()) { said = { text: '', kind: '' }; if (text) toast(text, kind === 'err' ? 'error' : 'info'); return; }
    say(text, kind);
    // Focus comes back to Switch only from where the switch left it: on Switch, or on the page itself (a
    // redraw replaced the Switch it was on). Anywhere else, the person has moved on.
    const here = document.activeElement;
    if (here === nodes.button || !here || here === document.body) nodes.button.focus();
  }

  // Main has opened the other profile, and a reload is how the window follows, with the workspace still inert.
  // The open work was saved before the select and nothing could be typed since. Should unsaved work show up
  // anyway, a reload would drop it and a save would be refused: the window stays, its workspace given back so
  // the text can be copied out, and says so.
  function land(name) {
    let held;
    try { held = unsaved(); } catch { held = true; }
    if (held) return settle(stranded(name), 'err');
    reload();
  }

  async function run() {
    if (busy || !nodes) return;
    const id = nodes.select.value, current = nodes.currentId;
    if (!id || id === current) { say('This profile is already open.'); return; }
    const reason = blocked();
    if (reason) { say(reason, 'err'); return; }
    const name = nameOf(id);
    busy = { id };
    say(`Saving open work before switching to “${name}”…`);
    let ready;
    try { ready = await beforeSwitch(); }
    catch (error) { return settle(`Not switched: ${plain(error)}`, 'err'); }
    if (ready !== true) return settle(typeof ready === 'string' ? `Not switched. ${ready}` : '', 'err');
    // Nothing has been asked of main yet: a sheet closed meanwhile is a switch let go of.
    if (!isOpen()) return settle('Not switched: Settings was closed before the switch began.', 'err');
    say(`Opening “${name}”… Barkdown reloads when it is ready.`);
    const inert = holdInert(workspace()), shown = showSwitchHold(document, holdText.opening(name), { voiced: !isOpen() });
    banner = shown;
    thaw = () => { inert(); shown.end(); if (banner === shown) banner = null; };
    try { await api.profiles.select(id); }
    catch (error) {
      // The answer is lost, not the switch: main may have moved the foreground before it failed.
      say(`Checking whether “${name}” opened…`);
      shown.say(holdText.checking(name));
      let open;
      try { open = (await api.profiles.status())?.profileId; } catch { open = undefined; }
      if (open === id) return land(name);
      if (open === current) return settle(`Not switched: ${plain(error)} “${nameOf(current)}” is still open.`, 'err');
      return settle(`Barkdown could not confirm whether “${name}” opened: ${plain(error)} Restart Barkdown to see which profile is open.`, 'err');
    }
    land(name);
  }

  return {
    // The profile box was drawn (again): take its nodes, and give them this switch's state.
    attach({ select, button, status, currentId, profiles = [] }) {
      nodes = { select, button, status, currentId, names: new Map(profiles.map(profile => [profile.id, profile.name])) };
      button.onclick = () => run();
      paint();
    },
    run,
    // Settings closed: a switch still holding the workspace is said by its line over the workspace from now on.
    closed() { banner?.voice(); },
    // The profile list, newest request's answer only: an earlier answer arriving late does not redraw.
    load(show) {
      const mine = ++loads;
      return api.profiles.status().then(status => { if (mine === loads && isOpen()) show(status); return status; });
    },
    get busy() { return Boolean(busy); },
  };
}

// The one thing to say when work turned unsaved during a switch anyway: it can no longer be saved in this window.
export const stranded = name => `“${name}” is open, but this window still shows unsaved text from the previous profile that can no longer be saved here. Copy it somewhere safe, then restart Barkdown.`;

// The workspace behind Settings: every region of the app root except the dialog host the sheet lives in.
export const workspaceRegions = root => [...(root?.children || [])].filter(node => node.id !== 'bw-dialog');

// Inert on each node not inert already; the returned function gives back exactly those. The attribute, not the
// property, so it reads the same in every DOM.
export function holdInert(nodes) {
  const held = [...nodes].filter(node => node && !node.hasAttribute('inert'));
  for (const node of held) node.setAttribute('inert', '');
  return () => { for (const node of held) node.removeAttribute('inert'); };
}
