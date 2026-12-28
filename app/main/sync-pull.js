// P4 slice 1 (#7): pull cloud changes into a profile's local Barkpark runtime.
// Contract: barkpark docs/contracts/offline-sync.md (GET /v1/data/changes/:dataset).
//
// Invariants:
// - The cursor is per profile and per cloud scope (server, workspace, project,
//   dataset), stored in the profile's own store. A page's cursor is recorded only
//   after every change in it is applied, so an interrupted pull re-reads it.
// - The cursor is opaque (barkpark#36447): `c1.` and a signed position, `0` for
//   the start, or a bare event id an older server minted. Sync stores it as the
//   string the server sent, sends it back as `since`, and never parses, orders or
//   compares it. Order is the server's: pages in the order they are read,
//   changes in feed order.
// - Resume from the latest cursor. The feed is gap-free (it only returns settled
//   transactions, in commit order), so no re-read window is needed.
// - A `since` the server refuses (400 `malformed` on `since`: its key rotated, its
//   database was rebuilt) starts the feed over from `0`. The ledger is kept, so
//   documents already in sync are skipped and a local edit is held, never
//   overwritten (below).
// - A profile saved with a decimal cursor (state version 1) resumes from the
//   oldest cursor it kept, which skips nothing; the server still reads a bare
//   event id.
// - Missing access is not deletion. Only `deleted: true` removes a local row; a
//   document the cloud no longer returns is left alone.
// - Pull never overwrites or deletes a local row that changed since sync last
//   wrote it, or that sync never wrote. It holds that document for the push and
//   conflict slices instead, so nothing local is silently lost.
// - A refused or malformed feed page changes nothing: no local write, no cursor.
// - A write the local runtime refuses for one document (409 or 422: its schema,
//   a publish wall, a type the exact-id route cannot write) is not a refusal of
//   the sync. That document is held as `write_refused` with the server's code,
//   so it stays visible, and the rest of the page goes on (slice 4, #7).
const crypto = require('node:crypto');
const paperView = require('./paper-view');

// Version 2: one opaque cursor per feed. Version 1 kept decimal checkpoints (read below).
const VERSION = 2;
const SLUG = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
// A cursor as a string the server minted: shape only, never its value.
const CURSOR = /^[A-Za-z0-9._~-]{1,512}$/;
// The decimal cursor a version 1 state saved.
const LEGACY_CURSOR = /^(0|[1-9][0-9]{0,18})$/;
// The exact-id write route; /v1/data/mutate keeps draft-first semantics instead.
const EXACT_API = 'v2021-06-07';
// Types the exact-id route refuses to write (slice 5): written by sync-paper.js.
const PAPER = 'paper', TAG = 'tag';

const isObject = value => value && typeof value === 'object' && !Array.isArray(value);
const fail = (code, message, extra = {}) => { throw Object.assign(new Error(message), { code: 'sync_' + code, ...extra }); };
const enc = encodeURIComponent;

function scopeOf(options, label) {
  const server = String(options?.server || '').replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s/?#]+$/.test(server)) fail('scope', `${label} needs an http(s) server origin`);
  for (const key of ['workspace', 'project', 'dataset']) if (!SLUG.test(options?.[key] || '')) fail('scope', `${label} needs a ${key} slug`);
  if (typeof options.token !== 'string' || !options.token) fail('scope', `${label} needs a token`);
  return { server, workspace: options.workspace, project: options.project, dataset: options.dataset };
}

// One JSON request. Errors carry status and server code only: never the token
// or a response body that might echo request data.
// Out of reach for a moment: the run ends as `offline` and is tried again (sync-run.js).
const UNAVAILABLE = new Set([502, 503, 504]);
async function requestJson(fetchImpl, scope, token, method, route, body, extraHeaders = {}, { viewHeaders = false, requireJson = false, onHeaders } = {}) {
  let response;
  try {
    response = await fetchImpl(scope.server + route, {
      method, redirect: 'error', signal: AbortSignal.timeout(viewHeaders ? 4000 : 30000),
      headers: { accept: viewHeaders ? '*/*' : 'application/json', authorization: 'Bearer ' + token, 'cache-control': 'no-cache', ...(body ? { 'content-type': 'application/json' } : {}), ...extraHeaders },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch (error) { fail('transport', 'Barkpark could not be reached', { cause: error.name }); }
  if (response.ok && !response.redirected) onHeaders?.(response.headers);
  if (viewHeaders && response.status !== 422 && !UNAVAILABLE.has(response.status)) {
    await response.body?.cancel();
    // An expired sign-in or an outage belongs to the runner. Neither
    // establishes that this particular Paper cannot be printed.
    if ([401, 403, 429].includes(response.status) || response.status >= 500) {
      fail('http', 'Barkpark could not return the Paper view', { status: response.status });
    }
    return response.status === 200 ? response.headers : null;
  }
  if (requireJson && response.ok && !paperView.jsonResponse(response)) {
    await response.body?.cancel();
    fail('invalid_response', 'Barkpark returned no JSON');
  }
  let data = null;
  try { const text = await response.text(); data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!response.ok) {
    const code = isObject(data?.error) && typeof data.error.code === 'string' && /^[a-z_]+$/.test(data.error.code) ? data.error.code : null;
    const reason = isObject(data?.error) && typeof data.error.reason === 'string' && /^[a-z_]+$/.test(data.error.reason) ? data.error.reason : null;
    // Barkpark names tenancy refusals in `reason` (not_a_member, dataset_not_bound) and others in `code`.
    const named = reason || code;
    // A 404 naming the parameter it could not resolve (history's `sinceRev`) is not a missing scope.
    const parameter = isObject(data?.error?.details) && typeof data.error.details.parameter === 'string' && /^[A-Za-z_]+$/.test(data.error.details.parameter) ? data.error.details.parameter : null;
    fail('http', `Barkpark answered ${response.status}${named ? ' (' + named + ')' : ''}`, { status: response.status, serverCode: named, ...(parameter ? { parameter } : {}) });
  }
  if (data === null) fail('invalid_response', 'Barkpark returned no JSON');
  return data;
}

// Every exact document (including drafts) of one type, as id -> _rev (system fields only).
// Papers need this: Bulldocs block ops bump a paper's _rev but add no event to
// the changes feed, so sync also compares each paper's _rev with its ledger.
async function listRevs(fetchImpl, scope, token, base, type) {
  const revs = new Map();
  for (let offset = 0, page = 0; page < 500; page++) {
    const data = await requestJson(fetchImpl, scope, token, 'GET', `${base}/query/${enc(scope.dataset)}/${enc(type)}?limit=200&offset=${offset}&order=_createdAt:asc&perspective=raw&fields=_rev`);
    const docs = data?.result?.documents;
    if (!Array.isArray(docs)) fail('invalid_response', 'The document listing does not match the contract');
    for (const doc of docs) if (isObject(doc) && doc._type === type && typeof doc._id === 'string' && typeof doc._rev === 'string') revs.set(doc._id, doc._rev);
    if (data.result.hasMore !== true || !docs.length) return revs;
    offset += docs.length;
  }
  fail('invalid_response', 'The document listing did not end');
}

// The cloud: the changes feed and exact-id document reads, scoped to one project.
function cloudSource(options, fetchImpl = globalThis.fetch) {
  const scope = scopeOf(options, 'The cloud'), token = options.token;
  const base = `/w/${enc(scope.workspace)}/p/${enc(scope.project)}/v1/data`;
  return {
    scope,
    changes: (since, limit) => requestJson(fetchImpl, scope, token, 'GET', `${base}/changes/${enc(scope.dataset)}?since=${enc(since)}&limit=${limit}`),
    revs: type => listRevs(fetchImpl, scope, token, base, type),
    async getDocument(type, id) {
      try {
        const data = await requestJson(fetchImpl, scope, token, 'GET', `${base}/doc/${enc(scope.dataset)}/${enc(type)}/${enc(id)}?perspective=raw`);
        const doc = isObject(data?.result) ? data.result : data;
        // raw falls back to the draft twin of a missing published id: that is not this document.
        return isObject(doc) && doc._id === id && doc._type === type ? doc : null;
      } catch (error) { if (error.status === 404) return null; throw error; }
    },
  };
}

// The profile's own runtime: an owned loopback Barkpark, written by exact id.
function localTarget(options, fetchImpl = globalThis.fetch) {
  const scope = scopeOf(options, 'The local runtime'), token = options.token, assertOwned = options.assertOwned;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(scope.server)) fail('scope', 'The local runtime must be an owned loopback server');
  if (typeof assertOwned !== 'function') fail('scope', 'The local runtime needs an ownership assertion');
  const owned = async () => { if (await assertOwned() !== true) fail('target_owner', 'The local runtime is no longer owned by this profile'); };
  const ws = `/w/${enc(scope.workspace)}/p/${enc(scope.project)}`;
  // Answers the _rev the write saved: someone can write here again before it is read back.
  const mutate = async (mutation, id) => {
    await owned();
    const saved = await requestJson(fetchImpl, scope, token, 'POST', `${ws}/${EXACT_API}/data/mutate/${enc(scope.dataset)}?returnDocuments=true`, { mutations: [mutation] });
    const rev = Array.isArray(saved?.results) ? saved.results.find(r => r?.id === id)?.document?._rev : null;
    return typeof rev === 'string' && rev ? rev : undefined;
  };
  // Written here since it was read: the caller merges.
  const moved = () => fail('http', 'The local document changed during sync.', { status: 412, serverCode: 'precondition_failed', moved: true });
  // The patch that makes `current` hold `doc`'s authored fields, fenced on the revision it was read at.
  const patchOf = (current, doc, type) => {
    const from = authored(contentOf(current), type), to = authored(contentOf(doc), type), unset = Object.keys(from).filter(k => !(k in to));
    const set = Object.fromEntries(Object.entries(to).filter(([k, v]) => JSON.stringify(canonical(from[k])) !== JSON.stringify(canonical(v))));
    return Object.keys(set).length || unset.length ? { patch: { id: doc._id, ifRevisionID: current._rev, ...(Object.keys(set).length ? { set } : {}), ...(unset.length ? { unset } : {}) } } : null;
  };
  let writer = null;
  const papers = () => (writer ??= require('./sync-paper').paperWriter({ fetchImpl, scope, token, before: owned, getDocument: (type, id) => target.getDocument(type, id) }));
  // A new tag is registered; one already here takes the changed fields as a fenced
  // exact-id patch, as the push sends a tag edit, so nothing is published again.
  const taken = () => fail('http', 'The local tag changed during sync.', { status: 409, serverCode: 'conflict' });
  const writeTag = async (doc, expectedRev) => {
    const current = await target.getDocument(TAG, doc._id);
    if (expectedRev !== undefined && (current?._rev ?? null) !== expectedRev) moved();
    if (!current) { if (!await papers().registerTag(doc)) taken(); return undefined; }
    const patch = patchOf(current, doc, TAG);
    if (!patch) return current._rev;
    try { return await mutate(patch, doc._id); }
    catch (error) { if (error.status === 412) moved(); throw error; }
  };
  const target = {
    scope,
    // The runtime's own changes feed: how the push finds documents edited offline.
    async changes(since, limit) { await owned(); return requestJson(fetchImpl, scope, token, 'GET', `${ws}/v1/data/changes/${enc(scope.dataset)}?since=${enc(since)}&limit=${limit}`); },
    async revs(type) { await owned(); return listRevs(fetchImpl, scope, token, `${ws}/v1/data`, type); },
    async getDocument(type, id) {
      await owned();
      try {
        const data = await requestJson(fetchImpl, scope, token, 'GET', `${ws}/v1/data/doc/${enc(scope.dataset)}/${enc(type)}/${enc(id)}?perspective=raw`);
        const doc = isObject(data?.result) ? data.result : data;
        return isObject(doc) && doc._id === id && doc._type === type ? doc : null;
      } catch (error) { if (error.status === 404) return null; throw error; }
    },
    // The local server mints its own revision; the cloud's stays in the ledger.
    // Published Papers and tags are refused by the exact-id route and use their own
    // writers (sync-paper.js, slice 5). `tagSource` reads a tag a paper names
    // that this runtime lacks, so it is registered as the cloud holds it. Answers the _rev it saved.
    async write(doc, { tagSource, expectedRev } = {}) {
      if (doc._type === PAPER) {
        if (doc._id.startsWith('drafts.') && expectedRev === null) {
          try { return await papers().create(doc._id, doc); }
          catch (error) {
            if (error.status !== 409) throw error;
            const winner = await target.getDocument(PAPER, doc._id);
            if (winner && sameContent(winner, doc, PAPER)) return;
            // A new local edit was never part of the reviewed base. Let
            // the card collect both versions before any guarded retry.
            fail('http', 'The local draft changed during sync.', { status: 412, serverCode: 'precondition_failed', paperViewConflict: true });
          }
        }
        const { current, view } = await papers().readForEdit(doc._id);
        if (expectedRev !== undefined && (current?._rev ?? null) !== expectedRev) {
          moved();
        }
        return current ? (await papers().edit(current, doc, null, { tagSource, view })).rev : papers().create(doc._id, doc, { tagSource });
      }
      if (doc._type === TAG && !String(doc._id).startsWith('drafts.')) return writeTag(doc, expectedRev);
      // Every other document.
      const current = await target.getDocument(doc._type, doc._id), { _rev, ...body } = doc;
      if (expectedRev !== undefined && (current?._rev ?? null) !== expectedRev) moved();
      const mutation = current ? patchOf(current, doc, doc._type) : { create: body };
      if (!mutation) return current._rev;
      try { return await mutate(mutation, doc._id); }
      catch (error) { if (error.status === 412 || (!current && error.status === 409 && await target.getDocument(doc._type, doc._id))) moved(); throw error; }
    },
    async remove(type, id, { expectedRev } = {}) {
      try { await mutate({ delete: { id, ...(expectedRev ? { ifRevisionID: expectedRev } : {}) } }, id); }
      catch (error) { if (error.status === 412) moved(); throw error; }
    },
    registerTags: (tags, tagSource) => papers().registerTags(tags, tagSource),
    // This library's pictures, read and added by sync-media.js through the flat v1 upload, so they keep
    // flat /media/files/ addresses as the editor's own do. Required here, not at the top: it requires this module.
    media: (({ mediaClient, localUploadRoute }) => mediaClient({ server: scope.server, token, uploadRoute: localUploadRoute(scope), ...(options.maxMediaBytes ? { maxBytes: options.maxMediaBytes } : {}) }, fetchImpl, owned))(require('./sync-media')),
  };
  return target;
}

const contentOf = doc => Object.fromEntries(Object.entries(doc || {}).filter(([k]) => !k.startsWith('_')));

// The fields a person wrote, without the ones Barkpark derives from them on every
// write: `body` (the blocks with their html) and `preview` on every type, the
// `body_html*` renderings, and a paper's integer `rev`. Sync compares, merges and
// sends only these (sync-push.js, and the conflict card's writes).
function authored(content, type) {
  if (!content) return content;
  const out = { ...content };
  if (isObject(out.body) && Array.isArray(out.body.blocks)) delete out.body;
  if (isObject(out.preview)) delete out.preview;
  if (Array.isArray(out.blocks)) for (const field of ['body_html', 'body_html_sv']) if (typeof out[field] === 'string') delete out[field];
  if (type === 'paper' && Number.isInteger(out.rev)) delete out.rev;
  // The publish wall stamps a paper's main tag from its weighted tags.
  if (type === 'paper' && typeof out.main_tag === 'string') delete out.main_tag;
  return out;
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (isObject(value)) return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]));
  return value;
}
const sameContent = (a, b, type) => JSON.stringify(canonical(authored(contentOf(a), type))) === JSON.stringify(canonical(authored(contentOf(b), type)));

// The _rev of a document read back after a write, when the write did not answer with one. Someone can write in between: the
// _rev is ours only if the document holds what was written. Else a mark no document has, and the next run reads and merges.
const ownRev = (doc, content, type) => (JSON.stringify(canonical(authored(contentOf(doc), type))) === JSON.stringify(canonical(authored(contentOf(content), type))) ? doc._rev : `past:${doc._rev}`);

const CARRIED_LIMIT = 10;
function baseStore(store, profileId, scope) {
  const at = key => baseName(profileId, scope, key);
  // The sync state is written once per page or push, after many bases. Until then it names the base before, so that one
  // is kept beside the new one (`previous`): a run that stops halfway finds it again. `rev` is the state's.
  const find = (key, rev) => { const saved = store.readJson(at(key), null); return [saved, saved?.previous].find(b => isObject(b) && (b.rev ?? null) === (rev ?? null)) ?? null; };
  const same = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
  return {
    read(key, rev) { const base = find(key, rev); return isObject(base?.content) ? base.content : null; },
    // What is about to be written to a side (`cloud` or `local`), kept before the write: the reply can be lost, or only
    // part of it land. `settled` (sync-push.js) then knows those words again. The next base, once in the state, forgets them.
    carry(key, rev, to, content) {
      const base = find(key, rev) ?? { rev: rev ?? null, content: null }, carried = Array.isArray(base.carried) ? base.carried : [];
      if (carried.some(c => c.to === to && same(c.content, content))) return;
      const next = { ...base, carried: [...carried, { to, content }].slice(-CARRIED_LIMIT) }, saved = store.readJson(at(key), null);
      delete next.previous;
      store.writeJson(at(key), saved?.previous && (saved.rev ?? null) === (rev ?? null) ? { ...next, previous: saved.previous } : next);
    },
    carried(key, rev, to) { return (find(key, rev)?.carried ?? []).filter(c => c.to === to && isObject(c.content)).map(c => c.content); },
    // `before`: the rev the saved state still names for this document.
    save(key, rev, doc, before = null) { const previous = find(key, before); if (previous) delete previous.previous; store.writeJson(at(key), { rev, content: contentOf(doc), ...(previous && previous.rev !== rev ? { previous } : {}) }); },
    drop(key) { store.remove(at(key)); },
  };
}

function stateName(profileId, scope) {
  const key = crypto.createHash('sha256').update(JSON.stringify([scope.server, scope.workspace, scope.project, scope.dataset])).digest('hex').slice(0, 32);
  return `sync/pull/${key}.json`;
}

// The cloud content a local document was last synced from, by cloud rev: the
// base the push diffs local edits against and rebases from on a 412.
function baseName(profileId, scope, key) {
  const dir = stateName(profileId, scope).replace(/^sync\/pull\//, '').replace(/\.json$/, '');
  return `sync/base/${dir}/${crypto.createHash('sha256').update(key).digest('hex').slice(0, 32)}.json`;
}

function freshState(profileId, scope) {
  // `syncedAt`: when the cursor was received, for the status line; never used to order cursors.
  return { version: VERSION, profileId, scope, projectId: null, cursor: '0', syncedAt: 0, documents: {}, held: {} };
}

const isCursor = value => typeof value === 'string' && CURSOR.test(value);

// Version 1 kept decimal checkpoints, sorted oldest first, the first being the
// floor it would resume from at the earliest. Resuming there skips nothing; what
// it re-reads is skipped against the ledger. No cursor is compared here.
function legacyCursor(checkpoints) {
  if (!Array.isArray(checkpoints) || !checkpoints.length || checkpoints.some(c => !isObject(c) || typeof c.cursor !== 'string' || !LEGACY_CURSOR.test(c.cursor) || !Number.isFinite(c.receivedAt))) return null;
  return checkpoints[0].cursor;
}

const lastReceipt = checkpoints => Math.max(0, ...checkpoints.map(c => c.receivedAt));

function migrateV1(saved) {
  const cursor = legacyCursor(saved.checkpoints);
  if (cursor === null) return null;
  const { checkpoints, push, ...rest } = saved;
  const state = { ...rest, version: VERSION, cursor, syncedAt: lastReceipt(checkpoints) };
  // A push cursor version 1 could not read either is dropped, as it was then: the push re-reads the local feed from `0`.
  const pushCursor = isObject(push) ? legacyCursor(push.checkpoints) : null;
  if (pushCursor !== null) { const { checkpoints: pushCheckpoints, ...pushRest } = push; state.push = { ...pushRest, cursor: pushCursor, syncedAt: lastReceipt(pushCheckpoints) }; }
  return state;
}

function loadState(store, profileId, scope) {
  const name = stateName(profileId, scope);
  const saved = store.readJson(name, null);
  if (saved === null) return { name, state: freshState(profileId, scope) };
  const unreadable = () => fail('state', 'The saved sync cursor is unreadable or belongs to another profile or scope');
  if (!isObject(saved) || saved.profileId !== profileId || JSON.stringify(saved.scope) !== JSON.stringify(scope) || !isObject(saved.documents) || !isObject(saved.held)) unreadable();
  const state = saved.version === 1 ? migrateV1(saved) : saved.version === VERSION ? saved : null;
  if (!state || !isCursor(state.cursor)) unreadable();
  return { name, state };
}

// A `since` the server did not issue, or no longer accepts, for this feed.
const isStaleCursor = error => error?.code === 'sync_http' && error.status === 400 && error.parameter === 'since';

// Read one page, starting over from `0` once when the server refuses the saved cursor.
async function readPage(feed, since, limit, tally) {
  try { return { since, page: await feed.changes(since, limit) }; } catch (error) {
    if (!isStaleCursor(error) || since === '0' || tally.pages > 0 || tally.resynced) throw error;
  }
  tally.resynced = true;
  tally.from = '0';
  return { since: '0', page: await feed.changes('0', limit) };
}

function validatePage(page, since, scopeProjectId) {
  if (!isObject(page) || !Array.isArray(page.changes) || typeof page.has_more !== 'boolean' || !isCursor(page.cursor)) fail('invalid_response', 'The changes page does not match the contract');
  // Another page waits after this one, so this one must have moved on.
  if (page.has_more && page.cursor === since) fail('invalid_response', 'The changes cursor did not move');
  let projectId = scopeProjectId;
  for (const change of page.changes) {
    if (!isObject(change) || typeof change.doc_id !== 'string' || !change.doc_id || typeof change.type !== 'string' || !change.type ||
        typeof change.deleted !== 'boolean' || !isCursor(change.cursor) ||
        (change.rev != null && typeof change.rev !== 'string') || (change.project_id != null && typeof change.project_id !== 'string')) {
      fail('invalid_response', 'A change does not match the contract');
    }
    // A project-scoped feed names one project. Identity is (doc_id, type) within it.
    projectId ??= change.project_id ?? null;
    if ((change.project_id ?? null) !== projectId) fail('invalid_response', 'The changes page spans more than one project');
  }
  return projectId;
}

const keyOf = change => JSON.stringify([change.type, change.doc_id]);

// A write refused for this one document, not for the caller: the server answered
// 409 (a draft twin, an id taken), 422 (validation, a publish wall) or 428 (a
// publish that waits for a person's review, sync-paper.js).
const REFUSED_WRITE = new Set([409, 422, 428]);
// A write sync itself cannot express for this document (`sync_unwritable`, sync-paper.js) is held the same way.
const isRefusedWrite = error => error?.paperViewConflict || (error?.code === 'sync_http' && REFUSED_WRITE.has(error.status)) || error?.code === 'sync_unwritable';
// A tag that has an unpublished draft on the side it is registered on (sync-paper.js `publishTag`).
const TAG_DRAFT = 'tag_draft';
// Refused until a person publishes something in Barkpark: a 428, or a tag's draft. Takes an error, a refusal or a held document.
const waitsForPerson = refused => refused?.status === 428 || refused?.serverCode === TAG_DRAFT;
// Refused because of a tag, whatever the reason: what uses the tag is held and named until the tag, or the note, changes.
const waitsForTag = refused => waitsForPerson(refused) || Boolean(refused?.tags?.length);
const refusal = error => ({ status: error.status, serverCode: error.serverCode ?? null, ...(error.tags ? { tags: error.tags } : {}) });

// A write held until a person publishes or changes something. `side` is the side that refused it: `local` when the cloud's
// version could not be written here, which the pull tries again, else `cloud`, the
// push's. Either way the same version is tried at most once an hour, or as soon as
// the cloud's feed brings the published tag.
const REFUSED_RETRY_MS = 60 * 60_000;
const awaitsReview = held => held?.reason === 'write_refused' && waitsForTag(held);
// One run's openings of papers (sync-paper.js `readView`), which can take seconds when there is no answer. A note
// that got none on either side is not opened again in that run, and after OPEN_LIMIT on one side no more are opened there:
// they wait, and are the first ones next time (`openFirst`).
const OPEN_LIMIT = 5;
function createOpenings() {
  const unanswered = { cloud: new Set(), local: new Set() };
  return {
    tried: key => unanswered.cloud.has(key) || unanswered.local.has(key),
    full: side => unanswered[side].size >= OPEN_LIMIT,
    // After a failed opening: true when only this note waits. The side is asked for something that is not about the
    // note; when that gets no answer either, its error ends the run as before.
    async onlyThis(error, side, target, key) { if (!error?.unanswered) return false; await target.changes('0', 1); unanswered[side].add(key); return true; },
  };
}
// Never opened first, then other notes, then the one that was opened longest ago.
const openFirst = held => (held?.reason !== 'unanswered' ? 1 : held.triedAt ?? 0);
// The pull's own hold (the push notes the local revision it tried): the cloud's version could not be written here.
const refusedHere = held => ((held?.reason === 'write_refused' && !awaitsReview(held)) || held?.reason === 'unanswered') && held.localRev === undefined && Boolean(held.cloudRev);
const triedLately = (held, now) => now() - (held.refusedAt ?? 0) < REFUSED_RETRY_MS;
// Kept so the sync status can name the document and its tags.
const reviewDetails = (refused, side, doc, now) => (waitsForTag(refused) ? { side, title: typeof doc?.title === 'string' ? doc.title : null, refusedAt: now() } : {});

// Reads a tag from the cloud while this computer is written to: a cloud that fails then is not this side's error.
const fromCloud = cloud => async id => { try { return await cloud.getDocument(TAG, id); } catch (error) { error.side = 'cloud'; throw error; } };

async function applyChange(change, state, cloud, local, tally, bases, now, openings) {
  const key = keyOf(change), entry = state.documents[key];
  const hold = (reason, extra = {}) => {
    state.held[key] = { type: change.type, docId: change.doc_id, reason, cursor: change.cursor, cloudDeleted: change.deleted, ...extra };
    tally.held.push({ type: change.type, docId: change.doc_id, reason });
  };
  const localIsOurs = localDoc => Boolean(entry && !entry.deleted && localDoc && localDoc._rev === entry.localRev);
  // An unreported revision can revisit the same paper in this very pull.
  // Only a conflict-card choice may authorize another attempt.
  if (change.type === PAPER && (state.conflicts?.[key] ||
      ['paper_view_changed', 'paper_view_unavailable', 'paper_view_dismissed'].includes(state.held[key]?.reason))) return tally.skipped++;
  // No cursor is compared here. The feed sends a document's changes in order,
  // and `deleted` is the row as it is now, so applying a change brings the row
  // to its current state even when a feed started over re-reads it. The
  // change's cursor is kept in the ledger as the server sent it, unread.
  if (change.deleted) {
    if (entry?.deleted) return tally.skipped++;
    const localDoc = await local.getDocument(change.type, change.doc_id);
    if (!localDoc) {
      bases.drop(key);
      state.documents[key] = { type: change.type, docId: change.doc_id, rev: change.rev ?? null, localRev: null, cursor: change.cursor, deleted: true };
      delete state.held[key];
      return tally.skipped++;
    }
    if (!localIsOurs(localDoc)) return hold(entry ? 'local_changed' : 'local_only');
    try { await local.remove(change.type, change.doc_id, { expectedRev: localDoc._rev }); } catch (error) {
      if (error.moved) return hold('local_changed');
      if (!isRefusedWrite(error)) throw error;
      return hold('write_refused', refusal(error));
    }
    tally.changed.push({ type: change.type, docId: change.doc_id, deleted: true });
    bases.drop(key);
    state.documents[key] = { type: change.type, docId: change.doc_id, rev: change.rev ?? null, localRev: null, cursor: change.cursor, deleted: true };
    delete state.held[key];
    return tally.deleted++;
  }
  if (change.type === TAG) for (const held of Object.values(state.held)) if (awaitsReview(held) && held.tags?.includes(change.doc_id)) held.refusedAt = 0;
  if (entry && !entry.deleted && change.rev != null && entry.rev === change.rev) return tally.skipped++;
  const remote = await cloud.getDocument(change.type, change.doc_id);
  // Gone since the page was read, or no longer readable: neither is a delete.
  // A real delete arrives as its own tombstone in a later change.
  if (!remote) return tally.skipped++;
  if (entry && !entry.deleted && entry.rev === remote._rev) return tally.skipped++;
  if (awaitsReview(state.held[key]) && state.held[key].cloudRev === (remote._rev ?? null) && triedLately(state.held[key], now)) return tally.skipped++;
  // Pictures the cloud note names that this library lacks are fetched now, before the
  // check below, so the write after it is this text sync's own (sync-media.js).
  if (typeof local.prepare === 'function') await local.prepare(remote);
  const localDoc = await local.getDocument(change.type, change.doc_id);
  // Both sides already hold the same content (a tag each side registered for a
  // paper, a write whose ledger entry was lost): record it as synced, write nothing.
  if (localDoc && !entry && sameContent(localDoc, remote, change.type)) {
    if (typeof remote._rev === 'string') bases.save(key, remote._rev, remote, entry?.rev);
    state.documents[key] = { type: change.type, docId: change.doc_id, rev: typeof remote._rev === 'string' ? remote._rev : change.rev ?? null, localRev: localDoc._rev, cursor: change.cursor, deleted: false };
    delete state.held[key];
    return tally.skipped++;
  }
  if (localDoc && !localIsOurs(localDoc)) return hold(entry && !entry.deleted ? 'local_changed' : 'local_only', { cloudRev: remote._rev ?? null });
  if (!localDoc && entry && !entry.deleted) return hold('local_deleted', { cloudRev: remote._rev ?? null });
  // `side`: whose latest version waits. `tried`: whether it was opened in this run.
  const wait = tried => hold('unanswered', { cloudRev: remote._rev ?? null, side: 'local', title: remote.title ?? null, triedAt: tried ? now() : state.held[key]?.triedAt });
  if (change.type === PAPER) {
    if (openings.tried(key)) return tally.skipped++;
    if (openings.full('local')) return wait(false);
  }
  let wrote;
  bases.carry(key, entry?.rev, 'local', authored(contentOf(remote), change.type));
  try { wrote = await local.write(remote, { tagSource: fromCloud(cloud), expectedRev: localDoc?._rev ?? null }); } catch (error) {
    // Edited here while it was written: the push merges the two.
    if (error.moved) return hold('local_changed', { cloudRev: remote._rev ?? null });
    if (error.paperViewUnavailable) return hold('paper_view_unavailable', { cloudRev: remote._rev });
    if (error.paperViewConflict) return hold('paper_view_changed', { cloudRev: remote._rev });
    if (await openings.onlyThis(error, 'local', local, key)) return wait(true);
    if (!isRefusedWrite(error)) throw error;
    // The push leaves this copy alone until it is edited.
    const localRev = waitsForTag(error) ? { localRev: (await local.getDocument(change.type, change.doc_id))?._rev ?? null } : {};
    return hold('write_refused', { cloudRev: remote._rev ?? null, refusedAt: now(), ...refusal(error), ...localRev, ...reviewDetails(error, 'local', remote, now) });
  }
  tally.changed.push({ type: change.type, docId: change.doc_id });
  const saved = await local.getDocument(change.type, change.doc_id);
  if (!saved || typeof saved._rev !== 'string' || !saved._rev) fail('write_unverified', 'The local runtime did not return the document it just saved');
  if (typeof remote._rev === 'string') bases.save(key, remote._rev, remote, entry?.rev);
  state.documents[key] = { type: change.type, docId: change.doc_id, rev: typeof remote._rev === 'string' ? remote._rev : change.rev ?? null, localRev: wrote ?? ownRev(saved, remote, change.type), cursor: change.cursor, deleted: false };
  delete state.held[key];
  return tally.written++;
}

// Pull every page waiting after the saved cursor. Returns a tally; throws with
// the profile unchanged when the first page is refused (other than a stale
// cursor, which starts over from `0`).
// `retryHeld`: a person asked for this run, so what waits for a published tag is tried now, not after the hour.
// The push reads the same saved state, so it tries again too.
async function pullChanges({ store, profileId, cloud, local, now = Date.now, limit = 100, maxPages = 100, changed = [], retryHeld = false, openings = createOpenings() }) {
  if (!store || typeof store.readJson !== 'function' || typeof store.writeJson !== 'function' || typeof store.remove !== 'function') fail('scope', 'A profile store is required');
  if (typeof profileId !== 'string' || !profileId) fail('scope', 'A profile id is required');
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) fail('scope', 'The page limit must be between 1 and 200');
  const { name, state } = loadState(store, profileId, cloud.scope);
  if (retryHeld) for (const held of Object.values(state.held)) if (awaitsReview(held)) held.refusedAt = 0;
  const bases = baseStore(store, profileId, cloud.scope);
  // The runner can keep this list even if a later request interrupts the pull.
  const tally = { pages: 0, written: 0, deleted: 0, skipped: 0, held: [], changed, from: state.cursor, resynced: false, cursor: null, more: false };
  let since = tally.from;
  for (;;) {
    if (tally.pages >= maxPages) { tally.more = true; break; }
    const read = await readPage(cloud, since, limit, tally);
    const page = read.page, receivedAt = now();
    since = read.since;
    state.projectId = validatePage(page, since, state.projectId);
    // Deletes first, each group in feed order: a publish folds drafts.x away and
    // writes x in one page, and the local runtime refuses to write x while
    // drafts.x still exists. A page names each document once, so no document's
    // own changes are reordered.
    const ordered = [...page.changes.filter(c => c.deleted), ...page.changes.filter(c => !c.deleted)];
    for (const change of ordered) await applyChange(change, state, cloud, local, tally, bases, now, openings);
    state.cursor = page.cursor;
    state.syncedAt = receivedAt;
    store.writeJson(name, state);
    tally.pages++;
    since = page.cursor;
    if (!page.has_more) break;
  }
  tally.cursor = since;
  // Cloud versions this library refused, for a tag or for another reason. The feed does not name them again.
  if (!tally.more) {
    for (const held of Object.values(state.held).sort((a, b) => openFirst(a) - openFirst(b))) {
      if ((awaitsReview(held) ? held.side === 'local' : refusedHere(held)) && !triedLately(held, now)) await applyChange({ type: held.type, doc_id: held.docId, rev: null, deleted: false, cursor: held.cursor ?? since }, state, cloud, local, tally, bases, now, openings);
    }
    store.writeJson(name, state);
  }
  // Papers the feed did not report: a block op moved the cloud _rev past the ledger.
  if (!tally.more && typeof cloud.revs === 'function') {
    for (const change of await unreportedPapers(state, await cloud.revs(PAPER), entry => entry.rev, since)) await applyChange(change, state, cloud, local, tally, bases, now, openings);
    store.writeJson(name, state);
  }
  return tally;
}

// Synced papers whose _rev on one side is no longer the one the ledger holds for
// it, as changes the feed would have named (`side` picks the ledger's rev).
function unreportedPapers(state, revs, side, cursor) {
  const out = [];
  for (const [id, rev] of revs) {
    const entry = state.documents[JSON.stringify([PAPER, id])];
    if (entry && !entry.deleted && side(entry) !== rev) out.push({ type: PAPER, doc_id: id, rev, deleted: false, cursor });
  }
  return out;
}

module.exports = {
  pullChanges, cloudSource, localTarget, stateName, baseName,
  // Shared with the push slice (sync-push.js).
  internals: { unreportedPapers, PAPER, requestJson, scopeOf, loadState, validatePage, readPage, isCursor, baseStore, contentOf, keyOf, fail, isObject, isRefusedWrite, refusal, TAG_DRAFT, waitsForPerson, waitsForTag, REFUSED_RETRY_MS, awaitsReview, refusedHere, createOpenings, openFirst, reviewDetails, fromCloud, authored, ownRev, EXACT_API, UNAVAILABLE },
};
