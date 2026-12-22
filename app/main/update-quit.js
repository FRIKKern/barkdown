// Installing an update is the last thing a quit does (docs/RELEASE.md, phase 3). The order, for an ordinary quit and
// for Restart now alike: everything is saved, the profile is copied, the application shuts down completely, and only
// then macOS gets the update. So macOS never holds an update for an application somebody is still writing in, a quit
// that is refused leaves nothing behind, and an update that is refused costs nothing: the application closes, or the
// same version opens again when the person asked for a restart.
const DOWN_MS = 5 * 60 * 1000;
function createUpdateQuit({ app, updates, ready, relaunch, now = Date.now }) {
  // copying · copied (install when shut down) · handing (macOS is taking it) · none (this quit installs nothing)
  let plan = null, reopen = false, downAt = -Infinity;
  const goingDown = () => now() - downAt < DOWN_MS;
  async function begin(open) {
    plan = 'copying'; reopen = open;
    let taken = false;
    try { taken = await updates().prepareInstall(ready()); } catch (error) { console.error('[updates]', error.message); }
    // Not installed after Restart now: the application stays open and says why. A person who quit meanwhile still quits.
    if (!taken && reopen) { plan = null; return updates().status(); }
    plan = taken && !goingDown() ? 'copied' : 'none';
    app.quit();
    return updates().status();
  }
  // Called first in before-quit; true when the quit has to wait for this.
  function beforeQuit(event, { drained = false, draining = false, relaunching = false } = {}) {
    if (plan === 'handing' && !updates().handed()) { event.preventDefault(); return true; }
    if (drained || draining) return false;
    if (plan === 'copying') { event.preventDefault(); reopen = false; return true; }
    if (plan || relaunching || goingDown() || !ready() || !updates()?.readyAtQuit()) return false;
    event.preventDefault(); void begin(false); return true;
  }
  // The shutdown is complete. True when macOS now gets the update and the quit follows from its answer.
  function drained() {
    if (plan !== 'copied' || goingDown()) return false;
    plan = 'handing';
    updates().handOver({ reopen, stopped: ({ handed }) => { plan = 'none'; if (reopen && !handed) relaunch(); app.quit(); } });
    return true;
  }
  // The shutdown was refused and the application stays open. macOS has been given nothing.
  function refused() { if (plan) { plan = null; updates()?.keep(); } }
  // Opened again (Dock, Finder, a second launch) while it closes to update: it comes back when it is done, in the new
  // version or, when macOS refuses, in this one. True when no window may open in the application that is closing.
  function wake() { if (plan !== 'copied' && plan !== 'handing') return false; reopen = true; updates().reopenAfter(true); return true; }
  // The Mac is shutting down or logging out: no install starts, and one that waits for macOS is given up.
  function powerOff() { downAt = now(); if (plan === 'handing') { reopen = false; updates().giveUp(new Error('The Mac is shutting down')); } }
  return Object.freeze({ restart: () => plan ? updates().status() : begin(true), beforeQuit, drained, refused, wake, powerOff, busy: () => plan !== null });
}
module.exports = { createUpdateQuit };
