// Restart now, for a copy that keeps itself up to date (docs/RELEASE.md, phase 3). Nothing happens to an update until
// the person presses it; an ordinary quit, a restart or a shutdown never touches one. The order: everything is saved,
// the application shuts down completely, the profiles are copied, macOS gets the update, and Barkdown opens again.
// Whatever stops it after the shutdown, the same version opens again and says why at its next start. Quitting while
// this runs means Barkdown closes and stays closed. Until macOS has the update that also gives it up; after that the
// new version may still be installed.
function createUpdateRestart({ app, updates, ready, cancel = () => {}, library = async () => ({ works: false }), copy, hold = () => () => {}, relaunch, log = message => console.error(message), pause = () => new Promise(resolve => setTimeout(resolve, 250)) }) {
  // asking · given up (the Mac shuts down while it asks) · closing · copying · handing (macOS is taking it) · over
  let plan = null, reopen = true, stop = null, release = () => {}, state = null;
  async function restart() {
    if (plan) return updates().status();
    plan = 'asking'; reopen = true;
    const asked = Promise.resolve().then(library).catch(() => ({ works: false }));
    // Someone else ends it: a quit, or a shutdown of the Mac that may still be cancelled.
    const left = () => { if (plan === 'given up') { plan = null; updates().refuse(null); } return updates().status(); };
    updates().begin();
    await pause(); // the window says what happens before it stops taking input
    if (plan !== 'asking') return left();
    try { await ready(); }
    catch (error) { if (plan === 'asking') { plan = null; updates().refuse(`${error.message} Nothing was installed.`); } return left(); }
    state = await asked;
    if (plan !== 'asking') return left();
    plan = 'closing'; release = hold();
    app.quit();
    return updates().status();
  }
  // Called first in before-quit; true when the quit has to wait for this.
  function beforeQuit(event, { drained = false, draining = false } = {}) {
    // The window may be saving for this very question; the quit asks it again itself.
    if (plan === 'asking' || plan === 'given up') { plan = 'over'; cancel(); return false; }
    if (plan === 'closing' && draining) reopen = false;
    if (!drained || !['copying', 'handing'].includes(plan) || (plan === 'handing' && updates().handed())) return false;
    event.preventDefault(); reopen = false;
    if (plan === 'copying') stop?.abort(); else updates().reopenAfter(false);
    return true;
  }
  // The shutdown is complete and the databases have stopped. True when the quit follows from here.
  function drained() {
    if (plan !== 'closing') return false;
    if (!reopen) { plan = 'over'; return false; }
    plan = 'copying'; void install(); return true;
  }
  async function install() {
    stop = new AbortController();
    const end = ({ reason = null, handed = false } = {}) => {
      if (plan === 'over') return; plan = 'over';
      if (reason) { log(`[updates] not installed: ${reason}`); copy.failed(reason); }
      if (reopen && !handed) relaunch();
      app.quit();
    };
    try { await copy.take({ from: updates().status().version, to: updates().status().latest }, { signal: stop.signal, works: state.works, notes: state.notes }); }
    catch (error) { log(`[updates] copy: ${error.code || ''} ${error.detail || error.message}`); return end({ reason: error.message }); }
    if (stop.signal.aborted) return end({ reason: 'Barkdown was closed before it was done.' });
    plan = 'handing';
    updates().handOver({ reopen, stopped: end });
  }
  // The shutdown was refused and the application stays open. Nothing was copied and macOS has been given nothing.
  function refused() { if (!plan) return; updates().refuse(plan === 'over' ? null : 'Barkdown could not close completely. Nothing was installed.'); plan = null; release(); release = () => {}; }
  // Opened again (Dock, Finder, a second launch) while it closes to update: it comes back when it is done. True when no
  // window may open in the application that is closing.
  function wake() { if (!plan || plan === 'asking') return false; reopen = true; if (plan === 'handing') updates().reopenAfter(true); return plan !== 'over'; }
  // The Mac is shutting down or logging out: what runs is given up, and the quit goes on.
  function powerOff() { if (!plan) return; reopen = false; if (plan === 'asking') plan = 'given up'; if (plan === 'copying') stop?.abort(); if (plan === 'handing') updates().giveUp('The Mac was shutting down.'); }
  return Object.freeze({ restart, beforeQuit, drained, refused, wake, powerOff, busy: () => plan !== null });
}
module.exports = { createUpdateRestart };
