// The website tab's shield (tabs/website.js): the count of ads and trackers blocked on this page, and the switch
// that allows them on this site (settings.browser.blocking.allow) or blocks them again.
//
// A press saves the allow list and says, once, what happened:
// - landed: "Ads and trackers are now allowed on example.com. Reloading the page.", and the page reloads;
// - refused or failed: the saved settings are read back, so the line says what is really saved ("…are still
//   blocked…" or, if the save did land after all, that it did); if they cannot be read either, the line says
//   Barkdown could not tell, and the shield is marked unsure. It never claims an outcome it does not know.
// While a save is on its way the shield says so (aria-busy, aria-disabled; it keeps focus) and a second press does
// nothing. Saves from every website tab go one at a time, each built from the allow list as the one before it left
// it, so two tabs allowing two sites keep both. The answer updates only settings.browser.blocking in `state`, so a
// newer settings write that landed meanwhile (the Settings sheet, say) is not put back. A tab closed before the
// answer neither draws, nor speaks, nor reloads; the allow list in `state` is still updated, because that is what is
// saved now, and another tab's next press builds on it. Other website tabs redraw their shields after each save.
// The shield never moves focus.

let queue = Promise.resolve();
const CHANGED = 'barkdown:shield-saved';
const changed = () => window.dispatchEvent(new Event(CHANGED));

const blockingOf = settings => settings?.browser?.blocking || {};
const allowedOn = (settings, host) => (blockingOf(settings).allow || []).includes(host);
const reasonOf = error => String(error?.displayMessage || error?.message || error || '').trim().replace(/\.$/, '');

// Only settings.browser.blocking comes from `saved`; everything else in `state.settings` stays as it is now.
function keepBlocking(state, saved) {
  const blocking = saved?.browser?.blocking;
  if (!blocking) return;
  const current = state.settings || {};
  state.settings = { ...current, browser: { ...(current.browser || {}), blocking: { ...blocking, allow: [...(blocking.allow || [])] } } };
}

/**
 * @param {HTMLButtonElement} button the #shield button in the address bar
 * @param {object} o
 * @param {() => string} o.site the page's host ('' when there is none)
 * @param {() => number} o.blocked how many ads and trackers were blocked on this page
 * @param {() => boolean} o.open false once the tab is closed
 * @param {() => void} o.reload reloads the page, if it is ready
 * @param {(message: string, kind?: string) => void} o.say shows one message (the app's toast)
 * @param {object} o.api the app API (window.barkdown): settings.set, settings.get
 * @param {object} o.state the renderer state (state.js): reads and updates state.settings
 */
export function mountShieldSwitch(button, { site, blocked, open, reload, say, api, state }) {
  let pending = null; // { host, allow } while a save is on its way
  let unsure = '';    // the host whose save may or may not have landed

  const render = () => {
    if (!open()) return;
    const enabled = blockingOf(state.settings).enabled !== false, h = site();
    button.hidden = !enabled || !h;
    if (pending && pending.host === h) {
      button.dataset.allowed = String(pending.allow);
      button.textContent = pending.allow ? 'allowing…' : 'blocking…';
      button.title = pending.allow ? `Saving: allow ads and trackers on ${h}…` : `Saving: block ads and trackers on ${h} again…`;
      button.setAttribute('aria-busy', 'true'); button.setAttribute('aria-disabled', 'true');
      delete button.dataset.unsure;
      return;
    }
    button.removeAttribute('aria-busy'); button.removeAttribute('aria-disabled');
    const allowed = allowedOn(state.settings, h), count = blocked();
    button.dataset.allowed = String(allowed);
    if (unsure && unsure === h) button.dataset.unsure = 'true'; else delete button.dataset.unsure;
    button.textContent = allowed ? 'ads on' : `${count} blocked`;
    button.title = unsure === h
      ? `Barkdown could not tell whether the last change to ads on ${h} was saved. Click to try again.`
      : allowed ? `Ads and trackers are allowed on ${h}. Click to block them again.` : `${count} ads and trackers blocked on this page. Click to allow them on ${h}.`;
  };

  const press = () => {
    const h = site();
    if (!h || pending) return;
    const allow = !allowedOn(state.settings, h);
    pending = { host: h, allow };
    unsure = '';
    render();
    const what = allow ? `Ads and trackers are now allowed on ${h}.` : `Ads and trackers are blocked again on ${h}.`;
    const run = queue.then(() => {
      // Built from the allow list as it is now, after any save queued before this one.
      const list = new Set(blockingOf(state.settings).allow || []);
      if (allow) list.add(h); else list.delete(h);
      return api.settings.set({ browser: { blocking: { allow: [...list] } } });
    }).then(saved => {
      keepBlocking(state, saved);
      pending = null;
      changed();
      if (!open()) return;
      render();
      say(what + ' Reloading the page.');
      if (site() === h) reload();
    }, async error => {
      // The save may have landed before it failed: read back what is saved before saying anything.
      let saved = null;
      try { saved = await api.settings.get(); } catch {}
      if (saved) keepBlocking(state, saved);
      pending = null;
      changed();
      if (!open()) return;
      const reason = reasonOf(error);
      if (!saved) {
        unsure = h;
        render();
        say(`Barkdown could not tell whether ads and trackers are now ${allow ? 'allowed' : 'blocked'} on ${h}${reason ? ` (${reason})` : ''}. Press the shield to try again, or check Settings › Website.`, 'error');
        return;
      }
      render();
      if (allowedOn(saved, h) === allow) { say(what + ' Reloading the page.'); if (site() === h) reload(); return; }
      say(`Ads and trackers are still ${allow ? 'blocked' : 'allowed'} on ${h}: the change was not saved${reason ? ` (${reason})` : ''}. Press the shield to try again.`, 'error');
    });
    // The next save (from any website tab) starts once this one has been answered and read back.
    queue = run.then(() => {}, () => {});
    return run;
  };

  // Another website tab's save may change what this shield should show.
  const onChanged = () => { if (!open()) { window.removeEventListener(CHANGED, onChanged); return; } render(); };
  window.addEventListener(CHANGED, onChanged);

  button.onclick = () => { press(); };
  return { render, press, get pending() { return pending; } };
}

// For tests: forget saves still queued from an earlier test.
export function resetShieldQueue() { queue = Promise.resolve(); }
