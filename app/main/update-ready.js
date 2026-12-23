// Whether Restart now may close Barkdown for an update (main/update-restart.js). It waits while anything runs in any
// profile and while any note, file or message is not saved. It changes nothing: the open notes are settled as a quit
// does, the window is let go again, and the reason is thrown when something is left.
function createUpdateReady({ profileId, paused, working, settlement, check }) {
  return async function ready() {
    const id = profileId();
    if (paused(id)) throw new Error('This library is paused.');
    const work = working(); if (work) throw new Error(work);
    const notes = await settlement.settle(); settlement.release(); // a refusal has let go already, and a quit may hold it by now
    if (notes.some(note => note.saved !== true)) throw new Error('A note is not saved yet.');
    await check(id);
    const late = working(); if (late) throw new Error(late);
  };
}
// What still runs, in any profile, in the words the person sees; null when nothing does.
function createWorking({ runs, profiles, goals, syncs, importing, moving }) {
  return () => runs.size > 0 || profiles.working() ? 'An assistant is still working.' : goals.working() ? 'A goal is running.' : [...syncs()].some(service => service.busy()) ? 'Cloud sync is running.'
    : importing() ? 'A Markdown import is running.' : moving() ? 'A profile is being imported or exported.' : null;
}
// Whether the library works, asked when the person presses Restart now: after the shutdown it only says that it has
// stopped. A database can answer and still have lost its notes, so they are counted too. Any doubt means no.
function createLibraryState({ local, healthy, profile, count, limitMs = 10000 }) {
  return async () => {
    if (!healthy()) return { works: false, notes: null };
    if (!local()) return { works: true, notes: null }; // the notes are on a server, not in the copy
    let timer; const late = new Promise((_resolve, reject) => { timer = setTimeout(() => reject(new Error('too late')), limitMs); });
    try { const id = profile(), { papers, drafts } = await Promise.race([count(), late]); return { works: true, notes: { profile: id, count: papers + drafts } }; }
    catch { return { works: false, notes: null }; }
    finally { clearTimeout(timer); }
  };
}
module.exports = { createUpdateReady, createWorking, createLibraryState };
