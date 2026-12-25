// P4 slice 6 (#7): connect a profile to a cloud library, keep its sync runner
// going, and settle conflict choices in turn with the runs.
//
// Invariants:
// - One cloud per profile, saved in the profile's own store (`sync-cloud.json`).
//   The token is saved only with secure encryption. Statuses name the server,
//   workspace, project and dataset only.
// - Connecting proves the cloud first. One read of the changes feed must answer;
//   a server that can't be reached, refuses the token or has no such project is
//   not saved, and the answer says which field to fix.
// - The cloud is never this computer's own library. Syncing a runtime with
//   itself would only rewrite each document in place.
// - One runner per profile (sync-run.js). It runs only while the profile's own
//   runtime is ready (`local()` is null otherwise and the run reports `off`).
//   `online()` is the system's hint that the network or the machine is back.
// - The conflict card's choices (sync-conflicts.js) write the same sync state as
//   a run, so each one goes through `runner.exclusive()` and waits its turn.
// - Disconnecting stops the runner and forgets the cloud and its token. The sync
//   state stays in the profile, keyed by the cloud's scope, so connecting the
//   same library again picks up where it left off; nothing local is removed.
const { cloudSource, internals } = require('./sync-pull');
const { createSyncRunner } = require('./sync-run');
const { createSyncConflicts } = require('./sync-conflicts');

const FILE = 'sync-cloud.json';
const VERSION = 1;
const SLUG = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const DEFAULTS = { workspace: 'default', project: 'default', dataset: 'production' };

const origin = value => String(value || '').trim().replace(/\/+$/, '');
const answer = (code, field, message) => ({ ok: false, code, field, message });
const cancelledConnection = () => answer('cancelled', null, 'The connection attempt was cancelled.');
const unavailableStorage = () => answer('storage_unavailable', null, 'Barkdown couldn’t connect because this computer’s secure storage is unavailable. Check that your Keychain or system credential store is unlocked, then try again.');
const isEncrypted = token => typeof token === 'string' && token.startsWith('enc:') && token.length > 4;
// The later of two ISO times, or null when neither is a time.
const latest = (...values) => {
  const times = values.map(value => Date.parse(value)).filter(Number.isFinite);
  return times.length ? new Date(Math.max(...times)).toISOString() : null;
};

// What the person typed, checked field by field, before anything is contacted.
function checkInput(input = {}) {
  const value = {
    server: origin(input.server),
    workspace: String(input.workspace || '').trim() || DEFAULTS.workspace,
    project: String(input.project || '').trim() || DEFAULTS.project,
    dataset: String(input.dataset || '').trim() || DEFAULTS.dataset,
    token: String(input.token || '').trim(),
  };
  if (!value.server) return { problem: answer('invalid', 'server', 'Enter the address of the cloud library, for example https://your-library.barkpark.cloud.') };
  let url = null;
  try { url = new URL(value.server); } catch {}
  if (!url || !/^https?:$/.test(url.protocol) || url.pathname !== '/' || url.search || url.hash || url.username || url.password) return { problem: answer('invalid', 'server', 'The address must be a plain web address such as https://your-library.barkpark.cloud, with nothing after the name.') };
  for (const key of ['workspace', 'project', 'dataset']) if (!SLUG.test(value[key])) return { problem: answer('invalid', key, `The ${key} name can only hold letters, digits, - and _.`) };
  if (!value.token) return { problem: answer('invalid', 'token', 'Enter the token the cloud library gave you.') };
  return { value };
}

// Why the first read failed, in words, and the field to look at.
function probeAnswer(error) {
  const status = error?.status;
  if (error?.code === 'sync_transport') return answer('offline', 'server', 'The cloud library could not be reached at that address. Check the address and your connection. Nothing was saved.');
  if (status === 401) return answer('refused', 'token', 'The cloud library did not accept this token. Nothing was saved.');
  // Barkpark answers 403 (not_a_member) when the token holds no seat in that workspace or project.
  if (status === 403) return answer('refused', 'workspace', 'This token has no access to that workspace and project. Check the names and the token. Nothing was saved.');
  if (status === 404) return answer('not_found', 'project', 'The cloud library has no workspace, project and dataset by those names. Nothing was saved.');
  if (status) return answer('failed', null, `The cloud library answered with an error (${status}). Nothing was saved. Try again in a moment.`);
  return answer('failed', null, 'The cloud library gave an answer Barkdown could not read. Nothing was saved.');
}

// `store()`, `profileId()` and `local()` are getters, as in sync-run.js. `local()`
// returns the profile's own runtime while it is ready, else null.
function createSyncService({
  store, profileId, local, encrypt, decrypt, prepareSecrets = async () => {},
  fetchImpl = globalThis.fetch, now = Date.now, onStatus = () => {}, runnerOptions = {},
} = {}) {
  const saved = () => {
    const profileStore = store();
    const value = profileStore.readJson(FILE, null);
    if (value?.version !== VERSION || typeof value.server !== 'string' || typeof value.tokenEncrypted !== 'string') return null;
    if (!value.tokenEncrypted.startsWith('plain:')) return value;
    // Keep the library binding and discard any token written by the old fallback.
    const locked = { ...value, tokenEncrypted: '' };
    try { profileStore.writeJson(FILE, locked); } catch { /* Keep sync locked even when the file is read-only. */ }
    return locked;
  };
  const scopeOf = value => ({ server: value.server, workspace: value.workspace, project: value.project, dataset: value.dataset });
  let cloudAccess = new AbortController();
  // The cloud the runner and the card use: null until connected, or when the token can't be unlocked here.
  const cloud = () => {
    const value = saved();
    const token = isEncrypted(value?.tokenEncrypted) ? decrypt(value.tokenEncrypted) : '';
    return value && token ? { ...scopeOf(value), token, disconnectSignal: cloudAccess.signal } : null;
  };
  let runner = null;
  // The last conflict choice that was saved: when, and which local documents it may have rewritten.
  let settled = null, settledCount = 0;
  let connectionAttempt = 0;
  const publish = () => { try { onStatus(service.status()); } catch {} };
  const theRunner = () => (runner ??= createSyncRunner({ store, profileId, cloud, local, fetchImpl, now, onStatus: publish, ...runnerOptions }));
  const conflicts = createSyncConflicts({ store, profileId, cloud, local, fetchImpl, now });

  const service = {
    // Everything Settings shows. Never the token.
    status() {
      const value = saved();
      if (!value) return { configured: false, connected: false, available: Boolean(local()) };
      const runnerStatus = theRunner().status();
      let summary = null;
      try { summary = conflicts.status(); } catch { summary = null; }
      // "Last synced" in the summary and "Up to date" in the status line read the same runs. The sync state
      // dates a checkpoint only when a feed's cursor moves on, so a first sync with nothing to move left the
      // summary at "Not synced yet." under "Up to date". The runner's last finished sync counts as well.
      if (summary?.configured) summary = { ...summary, lastSynced: latest(summary.lastSynced, runnerStatus.lastSyncedAt) };
      return {
        ...(summary?.configured ? summary : { configured: false }),
        connected: true, available: Boolean(local()), unlocked: Boolean(cloud()),
        cloud: scopeOf(value), connectedAt: value.connectedAt || null,
        runner: runnerStatus,
        ...(settled ? { settled } : {}),
      };
    },

    async connect(input) {
      const { value, problem } = checkInput(input);
      if (problem) return problem;
      const here = local();
      if (here && origin(here.server) === value.server) return answer('invalid', 'server', 'That is the library on this computer. Enter the address of the cloud library instead.');
      const attempt = ++connectionAttempt;
      try {
        internals.scopeOf(value, 'The cloud');
        await cloudSource(value, fetchImpl).changes(0, 1);
      } catch (error) {
        if (attempt !== connectionAttempt) return cancelledConnection();
        if (error?.code === 'sync_scope') return answer('invalid', 'server', error.message + '.');
        return probeAnswer(error);
      }
      if (attempt !== connectionAttempt) return cancelledConnection();
      try { await prepareSecrets(); } catch {
        return attempt === connectionAttempt ? unavailableStorage() : cancelledConnection();
      }
      return theRunner().exclusive(() => {
        // Disconnect or a newer connection can arrive while we wait for the runner.
        if (attempt !== connectionAttempt) return cancelledConnection();
        let tokenEncrypted;
        try { tokenEncrypted = encrypt(value.token); } catch { return unavailableStorage(); }
        if (!isEncrypted(tokenEncrypted)) return unavailableStorage();
        const record = { version: VERSION, ...scopeOf(value), tokenEncrypted, connectedAt: new Date(now()).toISOString() };
        store().writeJson(FILE, record);
        service.resume();
        return { ok: true, status: service.status() };
      });
    },

    async disconnect() {
      connectionAttempt++;
      if (!saved()) return { ok: true, status: service.status() };
      const activeRunner = theRunner();
      activeRunner.stop();
      // Revoke the saved connection before any queued run looks up its cloud.
      store().remove(FILE);
      cloudAccess.abort();
      cloudAccess = new AbortController();
      await activeRunner.exclusive(() => {});
      publish();
      return { ok: true, status: service.status() };
    },

    // Start (or restart) the runner when the profile's runtime is ready and a cloud is set.
    resume() {
      if (!saved()) return null;
      theRunner().start();
      return theRunner().run().catch(() => null);
    },
    stop() { runner?.stop(); },
    busy: () => Boolean(runner?.busy()),
    // A person pressing "Sync now": a note that waits for a tag is tried at once too.
    async runNow() {
      if (!saved()) return service.status();
      theRunner().start();
      await theRunner().run({ retryHeld: true }).catch(() => null);
      return service.status();
    },
    // Electron's `online` and `resume` hints.
    online() { return runner && saved() ? runner.online().catch(() => null) : Promise.resolve(null); },

    // The conflict card (#212). Its choices write the sync state: one at a time with the runs.
    conflict: (type, id) => conflicts.conflict(type, id),
    conflicts: () => conflicts.conflicts(),
    async resolve(key, choice) {
      const result = await theRunner().exclusive(() => conflicts.resolve(key, choice));
      // A saved choice names what it wrote or removed from this computer's library the way a run does,
      // so an open paper and Pages follow it too.
      // "Keep my version" leaves this computer's note as it is.
      const chosen = result?.ok ? result.result : null;
      const documents = [
        ...(chosen?.choice === 'theirs' && chosen.docId ? [{ type: chosen.type, docId: chosen.docId, ...(chosen.deleted ? { deleted: true } : {}) }] : []),
        ...(chosen?.copy?.docId ? [{ type: chosen.type, docId: chosen.copy.docId }] : []),
      ];
      if (documents.length) settled = { seq: ++settledCount, at: new Date(now()).toISOString(), changed: { documents, more: false } };
      publish();
      return result;
    },
  };
  return service;
}

module.exports = { createSyncService, checkInput, probeAnswer, FILE };
