// Settings › Library profile › Switch (settings.js). One switch at a time, said where the person is looking:
// what it is doing while it saves and opens the other profile, what it knows after a failure (a select whose
// answer was lost may still have switched, so main is asked before anything is called certain), and focus back
// on Switch only when the person is still there. The sheet may close or redraw its profile box mid-switch: a
// closed sheet gets no status text and no focus, only one toast; a redrawn box gets the switch's state back.
//
// deps: api (window.barkdown), beforeSwitch() → true, false (the open work already said why) or a reason to say,
// blocked() → a reason not to start, or null; reload(), toast(text, kind), plain(error) → text, isOpen().
export function createProfileSwitch({ api, beforeSwitch, blocked = () => null, reload, toast, plain, isOpen }) {
  let nodes = null, busy = null, said = { text: '', kind: '' }, loads = 0;

  const paint = () => {
    if (!nodes) return;
    nodes.status.textContent = said.text;
    nodes.status.className = 'bw-status bw-set-note' + (said.kind ? ' ' + said.kind : '');
    // aria-disabled, not disabled: a disabled button drops focus to the page in Chromium, and focus stays here.
    nodes.button.setAttribute('aria-disabled', busy ? 'true' : 'false');
    nodes.button.setAttribute('aria-busy', busy ? 'true' : 'false');
    nodes.select.disabled = Boolean(busy);
    if (busy) nodes.select.value = busy.id;
  };
  const say = (text, kind = '') => { said = { text, kind }; if (isOpen()) paint(); };
  // A profile made a moment ago is an option before the next list answer names it.
  const nameOf = id => nodes?.names.get(id) || [...(nodes?.select.options || [])].find(option => option.value === id)?.textContent || 'the other profile';

  // The settled word: in the sheet's status line while it is open, as one toast once it has closed.
  function settle(text, kind) {
    busy = null;
    if (!isOpen()) { said = { text: '', kind: '' }; if (text) toast(text, kind === 'err' ? 'error' : 'info'); return; }
    say(text, kind);
    // Focus comes back to Switch only from where the switch left it: on Switch, or on the page itself (a
    // redraw replaced the Switch it was on). Anywhere else, the person has moved on.
    const here = document.activeElement;
    if (here === nodes.button || !here || here === document.body) nodes.button.focus();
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
    try { await api.profiles.select(id); }
    catch (error) {
      // The answer is lost, not the switch: main may have moved the foreground before it failed.
      say(`Checking whether “${name}” opened…`);
      let open;
      try { open = (await api.profiles.status())?.profileId; } catch { open = undefined; }
      if (open === id) { reload(); return; }
      if (open === current) return settle(`Not switched: ${plain(error)} “${nameOf(current)}” is still open.`, 'err');
      return settle(`Barkdown could not confirm whether “${name}” opened: ${plain(error)} Restart Barkdown to see which profile is open.`, 'err');
    }
    reload();
  }

  return {
    // The profile box was drawn (again): take its nodes, and give them this switch's state.
    attach({ select, button, status, currentId, profiles = [] }) {
      nodes = { select, button, status, currentId, names: new Map(profiles.map(profile => [profile.id, profile.name])) };
      button.onclick = () => run();
      paint();
    },
    run,
    // The profile list, newest request's answer only: an earlier answer arriving late does not redraw.
    load(show) {
      const mine = ++loads;
      return api.profiles.status().then(status => { if (mine === loads && isOpen()) show(status); return status; });
    },
    get busy() { return Boolean(busy); },
  };
}
