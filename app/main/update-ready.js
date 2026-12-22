// Whether an update may install now, and the prepared copy it needs (main/updates.js). An install closes the
// application, so it waits while anything runs in any profile (`working`) and while any note, file or message is not
// saved. `ready` settles the open notes as a quit does, lets the window go again and throws the reason when something
// is left. `take` copies exactly the profile `ready` checked: cloud sync is held, and the profile is prepared for its
// export and always released, also when the export did not start.
function createUpdateReady({ profileId, localEnabled, paused, working, holdSync = () => () => {}, settlement, check, preparation, take, said = () => {}, log = () => {} }) {
  let checked = null;
  const idle = () => { const work = working(); if (work) throw new Error(work); };
  const same = id => { if (!id || profileId() !== id) throw new Error('Another profile was opened.'); };
  async function ready() {
    checked = null;
    const id = profileId();
    if (paused(id)) throw new Error('This library is paused.');
    idle();
    const notes = await settlement.settle(); settlement.release();
    if (notes.some(note => note.saved !== true)) throw new Error('A note is not saved yet.');
    await check(id);
    same(id); checked = id;
  }
  async function prepared(versions) {
    const id = checked; checked = null;
    const release = holdSync();
    let preparing = false;
    try {
      same(id); idle(); // nothing started since ready, and with sync held nothing starts now
      if (localEnabled()) { preparing = true; await preparation().prepare(id); same(id); }
      const marker = await take(versions, id);
      // Settings › About names the copy; the notice an export leaves for the next launch would only be in the way.
      if (preparing) try { said(id); } catch (error) { log(`[updates] export notice kept: ${error.message}`); }
      return marker;
    } catch (error) {
      release();
      if (preparing) try { if (preparation().inspect(id)?.phase !== 'aborted') await preparation().abort(id); }
      catch (cleanup) { log(`[updates] preparation not released: ${cleanup.message}`); }
      throw error;
    }
  }
  return Object.freeze({ ready, take: prepared });
}
// What still runs, in any profile, in the words the person sees; null when nothing does.
function createWorking({ runs, profiles, goals, syncs, importing }) {
  return () => {
    if (runs.size > 0 || profiles.working()) return 'An assistant is still working.';
    if (goals.working()) return 'A goal is running.';
    if ([...syncs()].some(service => service.busy())) return 'Cloud sync is running.';
    if (importing()) return 'A Markdown import is running.';
    const attempts = Object.values(profiles.workspaces.load(profiles.view().profileId).ownership?.attempts || {});
    return attempts.some(attempt => !attempt.goalId && !attempt.driverFinished) ? 'An interrupted answer needs review first.' : null;
  };
}
module.exports = { createUpdateReady, createWorking };
