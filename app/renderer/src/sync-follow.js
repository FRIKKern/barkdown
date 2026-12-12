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
// - A run that names more documents than it lists (`more`) refreshes every open
//   paper, since any of them may be among the rest.
// - Ids only: the status carries no content and never the token.

// Match tabs and synced documents by the same id, with the draft prefix set aside.
export const paperId = docId => String(docId || '').replace(/^drafts\./, '');

// `refreshLibrary()` reloads Pages. `openPapers()` lists the open paper tabs as
// `{ id, refresh(id) }`. Returns `follow(status)`, which reports what it did.
export function createSyncFollower({ refreshLibrary, openPapers }) {
  let followedRun = null, followedChoice = null;
  const act = changed => {
    const documents = Array.isArray(changed?.documents) ? changed.documents : [];
    if (!documents.length && !changed?.more) return { library: false, papers: [] };
    void Promise.resolve().then(refreshLibrary).catch(() => {});
    const ids = new Set(documents.map(doc => paperId(doc.docId)).filter(Boolean));
    const papers = [];
    for (const tab of openPapers()) {
      if (!changed.more && !ids.has(paperId(tab.id))) continue;
      papers.push(tab.id);
      void Promise.resolve().then(() => tab.refresh(tab.id)).catch(() => {});
    }
    return { library: true, papers };
  };
  return function follow(status) {
    const done = { library: false, papers: [] };
    if (!status?.connected) return done;
    const run = status.runner;
    if (run?.lastRunAt && run.lastRunAt !== followedRun) {
      followedRun = run.lastRunAt;
      const result = act(run.last?.changed);
      done.library ||= result.library; done.papers.push(...result.papers);
    }
    const choice = status.settled;
    const choiceKey = choice?.seq ? `${choice.at}#${choice.seq}` : null;
    if (choiceKey && choiceKey !== followedChoice) {
      followedChoice = choiceKey;
      const result = act(choice.changed);
      done.library ||= result.library; done.papers.push(...result.papers);
    }
    return done;
  };
}
