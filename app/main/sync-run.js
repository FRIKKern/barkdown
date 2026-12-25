// P4 slice 4 (#7): one sync run (pull, then push) and the runner that repeats it,
// notices when the cloud is out of reach, and catches up when it is back.
//
// Invariants:
// - One run at a time per runner. Pull and push share the profile's sync state
//   file and must never interleave (sync-push.js). A run asked for while one is
//   going is folded into a single follow-up run, so an edit made during a run is
//   still sent. Other writers of the same state (the conflict card's choices,
//   sync-conflicts.js) go through `exclusive()` and wait their turn.
// - Pull first, then push. The pull brings in what changed in the cloud and holds
//   every document that also changed here; the push then sends local edits under
//   ifRev and rebases them on the cloud's newest state (or records a conflict).
//   Running them the other way round would send edits against a base the pull is
//   about to move.
// - Out of reach is not an error. A cloud that cannot be reached (no network,
//   connection refused, a timeout) or answers 502/503/504 ends the run as
//   `offline`. Local edits still waiting to be pushed stay in the runtime, and
//   changes already pulled are reported even if the run stops here. The runner
//   tries again with a growing delay and, once a run gets through, reports
//   `reconnected` on that run.
// - A refusal is not retried on a timer. A 401 or 403 (sign-in or access gone)
//   ends the run as `refused` and the runner waits to be asked again; trying the
//   same token every few seconds would change nothing.
// - The token never leaves this module in a status or an error: only HTTP status
//   and the server's error code.
const { pullChanges, localTarget, internals: { UNAVAILABLE, createOpenings } } = require('./sync-pull');
const { pushChanges, cloudTarget } = require('./sync-push');
const { withMedia, newReport, LASTING } = require('./sync-media');

const DEFAULT_BACKOFF = [5_000, 15_000, 60_000, 300_000];
const DEFAULT_INTERVAL = 60_000;

// How a failed run ends: offline (try again soon), refused (wait to be asked) or failed.
function classify(error) {
  if (error?.code === 'sync_transport' || (error?.code === 'sync_http' && UNAVAILABLE.has(error.status))) return 'offline';
  if (error?.code === 'sync_http' && (error.status === 401 || error.status === 403)) return 'refused';
  return 'failed';
}
const plainError = error => ({ code: String(error?.code || 'sync_failed'), ...(error?.status ? { status: error.status } : {}), ...(error?.serverCode ? { serverCode: error.serverCode } : {}), message: String(error?.message || 'Sync failed') });

// One run: pull, then push. Never throws for an out-of-reach or refusing cloud;
// returns { status: 'synced' | 'offline' | 'refused' | 'failed', pull, push, error }.
async function syncOnce({ store, profileId, cloud, local, now = Date.now, limit, maxPages, pulledChanges = [], retryHeld = false }) {
  const extra = { ...(limit ? { limit } : {}), ...(maxPages ? { maxPages } : {}) };
  // The local runtime being down is not the cloud being out of reach: tag which side failed.
  // Pictures cross in cloud addresses: a new one here is uploaded before the note that shows it,
  // a cloud one is fetched in before the note is written here (sync-media.js).
  const media = newReport();
  const localSide = withMedia(sided(local, 'local'), cloud, { store, profileId, report: media });
  let pull = null, push = null;
  const openings = createOpenings();
  try {
    pull = await pullChanges({ store, profileId, cloud, local: localSide, now, openings, ...extra, changed: pulledChanges, retryHeld });
    push = await pushChanges({ store, profileId, cloud, local: localSide, now, openings, ...extra });
  } catch (error) {
    if (!String(error?.code || '').startsWith('sync_')) throw error;
    return { status: error.side === 'local' ? 'failed' : classify(error), pull, push, media, error: { ...plainError(error), ...(error.side ? { side: error.side } : {}) } };
  }
  return {
    status: 'synced', pull, push, media,
    // What a person would want to know about: notes that need a choice, and notes the server would not take.
    conflicts: push.conflicts,
    refused: [...pull.held.filter(h => h.reason === 'write_refused'), ...push.refused],
    more: pull.more || push.more,
  };
}

function sided(target, side) {
  const out = {};
  for (const [name, value] of Object.entries(target)) {
    out[name] = typeof value !== 'function' ? value : async (...args) => {
      try { return await value.apply(target, args); } catch (error) { if (error && typeof error === 'object') error.side ??= side; throw error; }
    };
  }
  return out;
}

// The runner the app keeps per profile. Getters return the current values, as in
// sync-conflicts.js: `cloud()` is null until the profile is connected to a cloud,
// and then `run()` reports `off` and does nothing.
function createSyncRunner({
  store, profileId, cloud, local, fetchImpl = globalThis.fetch, now = Date.now,
  intervalMs = DEFAULT_INTERVAL, backoffMs = DEFAULT_BACKOFF,
  setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = timer => clearTimeout(timer),
  onStatus = () => {},
} = {}) {
  let chain = Promise.resolve(), running = null, queued = null, timer = null, started = false, retryHeld = false, waiting = 0;
  const status = { state: 'idle', lastRunAt: null, lastSyncedAt: null, offlineSince: null, attempts: 0, nextAttemptAt: null, last: null, error: null };
  const publish = () => { try { onStatus({ ...status }); } catch {} };

  // Serialize anything that reads or writes the sync state.
  function exclusive(fn) {
    waiting++;
    const next = chain.then(() => fn()).finally(() => { waiting--; });
    chain = next.catch(() => {});
    return next;
  }

  function schedule(ms) {
    if (timer) clearTimer(timer);
    timer = null; status.nextAttemptAt = null;
    if (!started || ms == null) return;
    status.nextAttemptAt = new Date(now() + ms).toISOString();
    timer = setTimer(() => { timer = null; status.nextAttemptAt = null; run().catch(() => {}); }, ms);
  }

  async function runOnce() {
    const cloudOptions = cloud(), localOptions = cloudOptions ? local() : null;
    if (!cloudOptions || !localOptions) { Object.assign(status, { state: 'off', error: null }); publish(); return { status: 'off' }; }
    status.state = 'running'; publish();
    const wasOffline = status.offlineSince !== null;
    const pulledChanges = [], retry = retryHeld;
    retryHeld = false;
    let result;
    try {
      result = await syncOnce({ store: store(), profileId: profileId(), cloud: cloudTarget(cloudOptions, fetchImpl), local: localTarget(localOptions, fetchImpl), now, pulledChanges, retryHeld: retry });
    } catch (error) {
      result = { status: 'failed', error: plainError(error) };
    }
    const at = new Date(now()).toISOString();
    status.lastRunAt = at;
    status.last = summary(result, pulledChanges);
    status.error = result.error || null;
    if (result.status === 'synced') {
      result.reconnected = wasOffline;
      Object.assign(status, { state: 'synced', lastSyncedAt: at, offlineSince: null, attempts: 0 });
      schedule(result.more ? 0 : intervalMs);
    } else if (result.status === 'offline') {
      status.offlineSince ??= at;
      status.state = 'offline';
      schedule(backoffMs[Math.min(status.attempts, backoffMs.length - 1)]);
      status.attempts++;
    } else {
      // refused or failed: wait until asked again (a new token, a restart, a person pressing Sync).
      status.state = result.status;
      schedule(null);
    }
    publish();
    return result;
  }

  // Run now, or right after the run in progress. Callers asking during a run share one follow-up.
  // `retryHeld` (a person pressing Sync now): the run that starts next also tries what waits for a tag.
  function run(options = {}) {
    if (options.retryHeld) retryHeld = true;
    if (running && queued) return queued;
    if (running) {
      queued = running.then(() => undefined, () => undefined).then(() => { queued = null; return run(); });
      return queued;
    }
    running = exclusive(runOnce).finally(() => { running = null; });
    return running;
  }

  return {
    run, exclusive,
    // A run, a conflict choice or a connection is writing the sync state, or is about to.
    busy: () => waiting > 0 || Boolean(running || queued),
    // Repeat on a timer; `online()` is the hint from the system that the network is back.
    start() { if (started) return; started = true; schedule(0); },
    stop() { started = false; schedule(null); },
    online() { if (status.state === 'offline') { status.attempts = 0; return run(); } return Promise.resolve(null); },
    status: () => ({ ...status }),
  };
}

// The most documents one run names to the window; past that it says `more` and the window refreshes every open paper.
const CHANGED_LIMIT = 200;

// The local documents a run wrote or removed, once each (the push's rewrite after the pull's write), ids only.
function changedDocuments(pull, push) {
  const byKey = new Map();
  for (const change of [...(pull?.changed || []), ...(push?.changed || [])]) byKey.set(JSON.stringify([change.type, change.docId]), change);
  const all = [...byKey.values()];
  return {
    documents: all.slice(0, CHANGED_LIMIT).map(({ type, docId, deleted }) => ({ type, docId, ...(deleted ? { deleted: true } : {}) })),
    more: all.length > CHANGED_LIMIT,
  };
}

// Pictures sent and fetched; notes held back because a picture in them could not be sent (`held`);
// and each picture that could not cross this run. Ids, the note's title, file names and a reason,
// never an address. `lasting`: no later run changes the reason (too large, not a picture, no file),
// so the person has to remove the picture or add it again; otherwise sync tries again.
function mediaSummary(media, push) {
  if (!media) return null;
  const why = s => ({ reason: s?.reason ?? 'unreadable', ...(s?.status ? { status: s.status } : {}), lasting: LASTING.has(s?.reason) });
  const held = (push?.unsent || []).slice(0, CHANGED_LIMIT).map(({ type, docId, pictures }) => {
    // The note is named by the picture that needs the person most: a lasting reason first.
    const mine = media.skipped.filter(s => s.direction === 'up' && s.type === type && s.docId === docId && pictures.includes(s.picture));
    const first = mine.find(s => LASTING.has(s.reason)) || mine[0];
    return { type, docId, ...(first?.title ? { title: first.title } : {}), pictures, picture: first?.picture ?? pictures[0], ...why(first) };
  });
  const documents = media.skipped.slice(0, CHANGED_LIMIT).map(s => ({ type: s.type, docId: s.docId, ...(s.title ? { title: s.title } : {}), direction: s.direction, picture: s.picture, ...why(s) }));
  return { uploaded: media.uploaded, downloaded: media.downloaded, held, skipped: media.skipped.length, documents };
}

function summary(result, pulledChanges) {
  if (!result || result.status === 'off') return null;
  const pull = result.pull, push = result.push;
  return {
    status: result.status,
    // What this run changed on this computer, so open papers and Pages can follow (renderer/src/sync-follow.js).
    changed: changedDocuments(pull ?? { changed: pulledChanges }, push),
    pulled: pull ? { written: pull.written, deleted: pull.deleted, held: pull.held.length } : null,
    pushed: push ? { pushed: push.pushed, created: push.created, deleted: push.deleted, rebased: push.rebased, conflicts: push.conflicts.length, refused: push.refused.length } : null,
    media: mediaSummary(result.media, push),
  };
}

module.exports = { syncOnce, createSyncRunner, classify, changedDocuments, CHANGED_LIMIT, DEFAULT_BACKOFF, DEFAULT_INTERVAL };
