import { errorText } from '../../shared/error-code.js';
// Discovery never owns Pages placement. Only the latest refresh for the same
// profile and connection may publish a catalog or an error.
export function libraryScope(state) {
  const b = state.settings?.barkpark || {};
  return JSON.stringify([state.profileId, state.generation, b.enabled, b.effectiveServer || b.server,
    b.dataset, b.viaCli, b.catalogGeneration, b.local?.enabled, b.local?.source]);
}
// `refreshLibrary()` always starts a listing (every existing caller). `refreshLibrary({ join: true })` joins the
// listing already in flight for this library instead of starting another, and answers with the newest refresh's
// answer: when a later refresh supersedes the one it waited on, it waits for that one (or takes the answer it already
// gave). It still answers 'superseded' when the library itself changed meanwhile.
export function createLibraryRefresh({ state, api, render, report }) {
  let sequence = 0, previousScope = null;
  let inFlight = null; // { request, scope, promise }: the newest listing, until it settles
  let landed = null; // { request, scope, receipt | error }: the newest listing that settled and was not superseded
  function start() {
    const scope = libraryScope(state), request = ++sequence;
    const promise = run(scope, request);
    inFlight = { request, scope, promise };
    // Registered before any joiner awaits this promise, so a joiner reads `inFlight` and `landed` already settled.
    promise.then(receipt => settle(request, scope, { receipt }), error => settle(request, scope, { error }));
    return promise;
  }
  function settle(request, scope, outcome) {
    if (inFlight?.request === request) inFlight = null;
    if (outcome.receipt?.status === 'superseded' || (landed && landed.request > request)) return;
    landed = { request, scope, ...outcome };
  }
  async function follow(scope, request, promise) {
    for (;;) {
      const answer = await promise;
      if (answer?.status !== 'superseded' || libraryScope(state) !== scope) return answer;
      if (inFlight && inFlight.request > request && inFlight.scope === scope) { ({ request, promise } = inFlight); continue; }
      if (landed && landed.request > request && landed.scope === scope) { if (landed.error) throw landed.error; return landed.receipt; }
      return answer;
    }
  }
  // Callers pass this function around as a callback, so anything but `{ join: true }` starts a listing as before.
  return function refreshLibrary(options) {
    if (options?.join !== true) return start();
    const scope = libraryScope(state);
    if (inFlight && inFlight.scope === scope) return follow(scope, inFlight.request, inFlight.promise);
    const promise = start();
    return follow(scope, sequence, promise);
  };
  // One listing; only the latest for the same profile and connection publishes.
  async function run(scope, request) {
    const current = () => request === sequence && scope === libraryScope(state);
    if (scope !== previousScope) {
      state.barkparkDocs = [];
      state.barkparkLibraryError = null;
      // On boot, rendering before local documents arrive would seed Pages from
      // an empty library and permanently skip the initial human-facing notes.
      if (previousScope !== null) render();
      previousScope = scope;
    }
    // Start both requests together, and publish only while still owned.
    const results = await Promise.allSettled([api.docs.list(), state.settings?.barkpark?.enabled ? api.barkpark.list() : Promise.resolve([])]);
    if (!current()) return { status: 'superseded', isCurrent: current };
    // This connection has answered (or refused); the account badge stops saying "checking" (connection-badge.js).
    state.barkparkLibraryScope = scope;
    if (results[0].status === 'fulfilled') state.documents = results[0].value;
    // A refresh that fails like the last one (Try again on a library that is away) stays one toast (ui.js#toast).
    else report(results[0].reason.message, { once: 'library-refresh-documents' });
    if (results[1].status === 'fulfilled') { state.barkparkDocs = results[1].value; state.barkparkLibraryError = null; }
    else {
      state.barkparkLibraryError = results[1].reason.message;
      // A library that is away answers with a server status or not at all; the person reads what it means.
      const reason = errorText(results[1].reason);
      const away = /^5\d\d\b|fetch failed|ECONNREFUSED|ECONNRESET|socket hang up|timed out|timeout|is not running|stopped answering/i.test(reason);
      report((away ? 'The library did not answer. It restarts by itself.' : 'Barkpark: ' + reason) + (state.barkparkDocs.length ? ' Showing the last successful library.' : ''), { once: 'library-refresh' });
    }
    // Commands need this request's result, not the last successful UI cache.
    // Capture before rendering; ownership must also survive until consumption.
    const receipt = results[1].status === 'fulfilled'
      ? { status: 'ready', documents: results[1].value.map(note => ({ ...note })), isCurrent: current }
      : { status: 'unavailable', error: state.barkparkLibraryError, isCurrent: current };
    render();
    return receipt;
  }
}
