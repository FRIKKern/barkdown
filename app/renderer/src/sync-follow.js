// P4 (#7): what a cloud sync changed on this computer reaches the screen.
//
// A sync run (main/sync-run.js) and a saved conflict choice (main/sync-service.js)
// write the profile's own library behind the window's back. Without this, Pages
// kept its old list and an open paper kept its old words until the next keystroke
// ran into a 412. Now each finished run, and each saved choice, that changed
// something refreshes Pages once and asks every open paper it names to refresh.
//
// Invariants:
// - A run is followed once. The runner publishes its status many times (running,
//   synced, the next run starting) with the same `last`; it is keyed by
//   `lastRunAt`, a saved choice by its time and `seq`.
// - Refreshing is the paper tab's own `refresh()`: it applies the library's newer
//   revision only while the person has no unsaved edit there (tabs/paper.js). An
//   edit in flight is never replaced; its save meets the 412 and the conflict card.
// - A run that names more documents than it lists (`more`) checks every open
//   paper for updates and removals, since any of them may be among the rest.
// - A paper the run removed here (every entry naming it is `deleted`) is told so with its tab's `removed()`:
//   it shows the removed state a local deletion shows, after keeping unsaved words as a retained draft. A tab
//   without `removed()` refreshes instead.
// - A tab and a document are the same paper when their ids are, `drafts.` set aside on both sides: a local
//   note's tab is `drafts.<id>`.
// - Every status also goes to each open paper's `status()`, when it has one: the tab says when its note waits for
//   a tag, and takes that down once the note has synced or the cloud is disconnected.
// - Ids only: the status carries no content and never the token.

// Match tabs and synced documents by the same id, with the draft prefix set aside.
export const paperId = docId => String(docId || '').replace(/^drafts\./, '');

// `refreshLibrary()` reloads Pages. `openPapers()` lists the open paper tabs as
// `{ id, refresh(id, { checkRemoval }), removed?(id), status?(status) }`. Returns `follow(status)`, which reports what it did.
export function createSyncFollower({ refreshLibrary, openPapers }) {
  let followedRun = null, followedChoice = null;
  const act = changed => {
    const documents = Array.isArray(changed?.documents) ? changed.documents : [];
    if (!documents.length && !changed?.more) return { library: false, papers: [] };
    void Promise.resolve().then(refreshLibrary).catch(() => {});
    const ids = new Set(documents.map(doc => paperId(doc.docId)).filter(Boolean));
    // Removed only when nothing the run names for that paper is still there (a note and its draft twin).
    const kept = new Set(documents.filter(doc => doc.deleted !== true).map(doc => paperId(doc.docId)));
    const papers = [], removed = [];
    for (const tab of openPapers()) {
      const id = paperId(tab.id);
      if (!changed.more && !ids.has(id)) continue;
      papers.push(tab.id);
      const gone = ids.has(id) && !kept.has(id) && typeof tab.removed === 'function';
      if (gone) removed.push(tab.id);
      void Promise.resolve().then(() => gone ? tab.removed(tab.id) : tab.refresh(tab.id, { checkRemoval: changed.more === true })).catch(() => {});
    }
    return { library: true, papers, ...(removed.length ? { removed } : {}) };
  };
  const merge = (done, result) => {
    done.library ||= result.library; done.papers.push(...result.papers);
    if (result.removed) (done.removed ||= []).push(...result.removed);
  };
  return function follow(status) {
    const done = { library: false, papers: [] };
    for (const tab of openPapers()) { try { tab.status?.(status); } catch { /* One tab never stops the others. */ } }
    if (!status?.connected) return done;
    const run = status.runner;
    if (run?.lastRunAt && run.lastRunAt !== followedRun) {
      followedRun = run.lastRunAt;
      merge(done, act(run.last?.changed));
    }
    const choice = status.settled;
    const choiceKey = choice?.seq ? `${choice.at}#${choice.seq}` : null;
    if (choiceKey && choiceKey !== followedChoice) {
      followedChoice = choiceKey;
      merge(done, act(choice.changed));
    }
    return done;
  };
}
