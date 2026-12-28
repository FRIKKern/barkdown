// P4 slice 2 (#7): push a profile's local edits to the cloud Barkpark.
// Contracts: barkpark docs/contracts/offline-sync.md (history since a rev),
// docs/contracts/sanity-mutate.md (exact-id writes), docs/api-v1.md §6
// (ifRevisionID → 412, Idempotency-Key replays).
//
// Invariants:
// - Every write is fenced on the cloud rev the local edit was based on
//   (`ifRevisionID`). A create is fenced by `create` itself (409 if the id exists).
// - On a 412 the push reads the document's history after the base rev and
//   rebases the local edit on the newest cloud state: by top-level field, and
//   inside `blocks` by block id. Client-minted block ids go to the server as they
//   are, so nothing is remapped. Where both sides changed the same field or block
//   differently, the document is left in conflict with both versions kept: the
//   local one stays in the local runtime and both are copied into the sync state
//   for the conflict card (slice 3). Neither side is written.
// - A replayed push writes nothing twice. Each write carries an Idempotency-Key
//   derived from (profile, document, ifRev, body), so the server answers an exact
//   repeat from its receipt. A push that follows a lost reply reads the cloud first:
//   when it already holds the local content, that is recorded without a write.
// - Two phases. Every cloud write and read happens first. Only when all of them
//   succeeded does the push touch the local runtime and the sync state. So a
//   401, 403 or 404 (or any other failure) stops the push with nothing local
//   changed. Writes that did land in the cloud are reconciled by the next push.
// - The base is what both sides last held, not what was here when the run began. A
//   document whose local copy changes while the push runs gets what was sent as its
//   base. What a write carries is kept before it is sent (`carry`), so a lost reply,
//   or a server that takes the text and refuses another field, is told from an edit
//   by someone else: the author's own words are never a second version.
// - A write the cloud refuses for one document (409, 422 or 428 that the steps below
//   do not settle: a schema, a publish wall, a tag waiting for a review) does not stop the push for the
//   others. That document is held as `write_refused` with the server's code; its
//   local copy stays as it is. It is tried again when its local copy changes,
//   and otherwise at most once an hour, so a doomed write is not repeated on
//   every run (slice 4, #7).
// - Only authored fields are compared, merged and sent. Barkpark derives some
//   fields from the others on every write (`body` with its rendered html and
//   `preview` on every type; `body_html*` and the integer `rev` on papers). Both
//   sides always change those when they edit different blocks, so treating them
//   as edits would turn every concurrent edit into a conflict; the server
//   re-derives them from what is sent.
// - The cloud's newest state is read from the document itself. History is used
//   to tell an edit from a deletion and to detect a lost base; its revision
//   content leaves out fields Barkpark keeps outside the content (the title).
const crypto = require('node:crypto');
const { cloudSource, internals } = require('./sync-pull');
const { paperWriter, PAPER, TAG, fieldChanges } = require('./sync-paper');
const { mediaClient, cloudUploadRoute, localPictures, pictureName } = require('./sync-media');
const { requestJson, loadState, validatePage, readPage, isCursor, baseStore, contentOf, keyOf, fail, isObject, isRefusedWrite, refusal, waitsForTag, REFUSED_RETRY_MS, awaitsReview, refusedHere, createOpenings, openFirst, reviewDetails, fromCloud, authored, EXACT_API, ownRev } = internals;

const MAX_REBASE = 3;
const BLOCKS = 'blocks';
const enc = encodeURIComponent;
const equal = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (isObject(value)) return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]));
  return value;
}
const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);


// The cloud as a write target: the pull's reads plus the history pull and
// exact-id mutate (`v2021-06-07`, the route that writes exactly the id it names).
function cloudTarget(options, fetchImpl = globalThis.fetch) {
  const disconnectSignal = options?.disconnectSignal;
  const fetchCloud = (url, request) => {
    // In-flight requests can finish, but a disconnected run cannot send another one.
    disconnectSignal?.throwIfAborted();
    return fetchImpl(url, request);
  };
  const source = cloudSource(options, fetchCloud), scope = source.scope, token = options.token;
  const base = `/w/${enc(scope.workspace)}/p/${enc(scope.project)}`;
  return {
    ...source,
    // Every revision after `sinceRev`, oldest first, following next_since_rev.
    async history(type, id, sinceRev, limit = 200) {
      const revisions = [];
      let since = sinceRev;
      for (let page = 0; page < 100; page++) {
        const data = await requestJson(fetchCloud, scope, token, 'GET', `${base}/v1/data/history/${enc(scope.dataset)}/${enc(type)}/${enc(id)}?sinceRev=${enc(since)}&limit=${limit}`);
        if (!isObject(data) || !Array.isArray(data.revisions) || typeof data.has_more !== 'boolean' ||
            data.revisions.some(r => !isObject(r) || typeof r.id !== 'string' || typeof r.action !== 'string' || (r.rev != null && typeof r.rev !== 'string') || !isObject(r.content))) {
          fail('invalid_response', 'The history page does not match the contract');
        }
        revisions.push(...data.revisions);
        if (!data.has_more) return revisions;
        if (typeof data.next_since_rev !== 'string' || !data.next_since_rev || data.next_since_rev === since) fail('invalid_response', 'The history page did not advance');
        since = data.next_since_rev;
      }
      fail('invalid_response', 'The history did not end');
    },
    mutate(mutations, idempotencyKey) {
      return requestJson(fetchCloud, scope, token, 'POST', `${base}/${EXACT_API}/data/mutate/${enc(scope.dataset)}?returnDocuments=true`, { mutations }, { 'idempotency-key': idempotencyKey });
    },
    // Papers are written through Bulldocs, their other fields by one fenced patch,
    // and a new tag is registered (sync-paper.js).
    papers: paperWriter({ fetchImpl: fetchCloud, scope, token, getDocument: source.getDocument }),
    // Pictures: Barkpark's v1 upload in this workspace and project, and the cloud's media files (sync-media.js).
    media: mediaClient({ server: scope.server, token, uploadRoute: cloudUploadRoute(scope), ...(options.maxMediaBytes ? { maxBytes: options.maxMediaBytes } : {}) }, fetchCloud),
  };
}

// ---- Rebase -------------------------------------------------------------------

const blockId = block => (isObject(block) ? (typeof block.id === 'string' && block.id ? block.id : typeof block._key === 'string' && block._key ? block._key : null) : null);
function blockIds(blocks) {
  if (blocks === undefined) return [];
  if (!Array.isArray(blocks)) return null;
  const ids = blocks.map(blockId);
  return ids.every(Boolean) && new Set(ids).size === ids.length ? ids : null;
}

// Ids of `after` that left their order relative to `before`: those outside a
// longest common subsequence of the ids both lists hold.
function movedIds(before, after, common) {
  const a = before.filter(id => common.has(id)), b = after.filter(id => common.has(id));
  const table = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  const kept = new Set();
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i] === b[j]) { kept.add(a[i]); i++; j++; } else if (table[i + 1][j] >= table[i][j + 1]) i++; else j++;
  }
  return new Set(a.filter(id => !kept.has(id)));
}

// Three-way merge of a block list by id. Returns { blocks } or { overlaps }.
function mergeBlocks(base, local, remote) {
  const ids = [blockIds(base), blockIds(local), blockIds(remote)];
  if (ids.some(list => list === null)) return { overlaps: [{ field: BLOCKS, reason: 'blocks_without_ids' }] };
  const [bIds, lIds, rIds] = ids;
  const map = list => new Map((list || []).map(b => [blockId(b), b]));
  const B = map(base), L = map(local), R = map(remote);
  const overlaps = [];
  const stateOf = (side, id) => (!side.has(id) ? 'removed' : equal(side.get(id), B.get(id)) ? 'same' : 'changed');
  for (const id of bIds) {
    const l = stateOf(L, id), r = stateOf(R, id);
    if (l === 'same' || r === 'same') continue;
    if (l === 'removed' && r === 'removed') continue;
    if (l === 'changed' && r === 'changed' && equal(L.get(id), R.get(id))) continue;
    overlaps.push({ block: id, local: l, cloud: r });
  }
  for (const id of lIds) if (!B.has(id) && R.has(id) && !equal(L.get(id), R.get(id))) overlaps.push({ block: id, local: 'added', cloud: 'added' });
  const common = new Set(bIds.filter(id => L.has(id) && R.has(id)));
  const lMoved = movedIds(bIds, lIds, common), rMoved = movedIds(bIds, rIds, common);
  for (const id of lMoved) if (rMoved.has(id)) overlaps.push({ block: id, local: 'moved', cloud: 'moved' });
  if (overlaps.length) return { overlaps };
  // Start from the cloud's list, then lay the local edits on top.
  const merged = rIds.filter(id => !(B.has(id) && !L.has(id))).map(id => (L.has(id) && B.has(id) && !equal(L.get(id), B.get(id)) ? L.get(id) : R.get(id)));
  const order = merged.map(blockId);
  for (let i = 0; i < lIds.length; i++) {
    const id = lIds[i];
    const placed = B.has(id) ? lMoved.has(id) : !R.has(id);
    if (!placed) continue;
    const at = order.indexOf(id), block = at >= 0 ? merged[at] : L.get(id);
    if (at >= 0) { order.splice(at, 1); merged.splice(at, 1); }
    let anchor = -1;
    for (let j = i - 1; j >= 0 && anchor < 0; j--) anchor = order.indexOf(lIds[j]);
    order.splice(anchor + 1, 0, id);
    merged.splice(anchor + 1, 0, block);
  }
  return { blocks: merged };
}

// Rebase `local` (edited from `base`) onto `remote` (the cloud, also from `base`).
// Contents only: no system fields. Returns { content } or { overlaps }.
function rebase(base, local, remote) {
  const overlaps = [], content = {};
  const fields = new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)]);
  for (const field of [...fields].sort()) {
    const lChanged = !equal(base[field], local[field]), rChanged = !equal(base[field], remote[field]);
    let value;
    if (!lChanged) value = remote[field];
    else if (!rChanged || equal(local[field], remote[field])) value = local[field];
    else if (field === BLOCKS) {
      const merged = mergeBlocks(base[field], local[field], remote[field]);
      if (merged.overlaps) { overlaps.push(...merged.overlaps); continue; }
      value = merged.blocks;
    } else { overlaps.push({ field }); continue; }
    if (value !== undefined) content[field] = value;
  }
  return overlaps.length ? { overlaps } : { content };
}

// The base for a merge, after writes whose reply was lost or that landed in part. A field or block the cloud holds
// exactly as this computer sent it (`sent`), or this side exactly as it was brought here (`brought`), has been on
// both sides since: what differs from it now is one side's newer edit, not a second version.
function settled(base, local, remote, sent, brought) {
  if (!sent.length && !brought.length) return base;
  const pick = (b, l, r, was) => (sent.some(c => equal(was(c), r)) ? r : brought.some(c => equal(was(c), l)) ? l : b);
  const out = {};
  for (const field of new Set([base, local, remote].flatMap(Object.keys))) {
    let value = pick(base[field], local[field], remote[field], c => c[field]);
    const lists = [base[field], local[field], remote[field]];
    if (field === BLOCKS && value === base[field] && lists.every(list => blockIds(list) !== null)) {
      const [B, L, R] = lists.map(list => new Map((list || []).map(b => [blockId(b), b])));
      const S = sent.map(c => new Map((c[field] || []).map(b => [blockId(b), b]))), D = brought.map(c => new Map((c[field] || []).map(b => [blockId(b), b])));
      const known = new Map();
      for (const id of new Set([...B.keys(), ...L.keys(), ...R.keys()])) {
        const block = S.some(c => equal(c.get(id), R.get(id))) ? R.get(id) : D.some(c => equal(c.get(id), L.get(id))) ? L.get(id) : B.get(id);
        if (block) known.set(id, block);
      }
      // In the order that was carried across, when one side still has it.
      const orderOf = map => [...map.keys()].filter(id => known.has(id)), like = (a, b) => equal(a.filter(id => b.has(id)), [...b.keys()].filter(id => a.includes(id)));
      const order = S.some(c => like(orderOf(R), c)) ? orderOf(R) : D.some(c => like(orderOf(L), c)) ? orderOf(L) : orderOf(B);
      for (const map of [R, L, B]) [...map.keys()].forEach((id, i, ids) => {
        if (!known.has(id) || order.includes(id)) return;
        let at = -1; for (let j = i - 1; j >= 0 && at < 0; j--) at = order.indexOf(ids[j]);
        order.splice(at + 1, 0, id);
      });
      value = order.map(id => known.get(id));
    }
    if (value !== undefined) out[field] = value;
  }
  return out;
}

// The patch that turns `from` into `to`, field by field.
function patchBody(from, to) {
  const set = {}, unset = [];
  for (const [k, v] of Object.entries(to)) if (!equal(from[k], v)) set[k] = v;
  for (const k of Object.keys(from)) if (!has(to, k)) unset.push(k);
  return { set, unset: unset.sort() };
}

// ---- Push ---------------------------------------------------------------------

// A rev no document has (`keepSent` below, sync-paper.js `written`): the cloud is read and merged with, never written over.
const isMark = rev => /^(past|merged):/.test(rev ?? '');
const isDeletion = revision => /^(delete|discard)/.test(revision.action);
const idempotencyKey = (profileId, key, ifRev, mutation) => crypto.createHash('sha256').update(JSON.stringify(['barkdown-sync-push', profileId, key, ifRev, mutation])).digest('hex');

function writtenRev(result, id) {
  const row = Array.isArray(result?.results) ? result.results.find(r => isObject(r) && r.id === id) : null;
  return typeof row?.document?._rev === 'string' && row.document._rev ? row.document._rev : null;
}

// Phase 1 for one document: cloud reads and writes only. Returns an outcome
// that phase 2 applies locally.
async function pushOne(item, ctx) {
  const { key, type, docId, localDoc, entry, held } = item;
  const { cloud, profileId, bases, local: localRuntime, openings } = ctx;
  const synced = entry && !entry.deleted;
  const conflict = (reason, extra) => ({ kind: 'conflict', reason, ...extra });
  const isPaper = type === PAPER;
  // A dismissal never advances the common base. Leave both copies alone
  // until a new revision warrants another explicit comparison.
  if (isPaper && ['paper_view_changed', 'paper_view_unavailable', 'paper_view_dismissed'].includes(held?.reason)) {
    const remote = await cloudCopy(cloud, type, docId);
    const dismissed = held.reason === 'paper_view_dismissed';
    if (dismissed && held.localRev === (localDoc?._rev ?? null) && held.cloudRev === remote.rev) return { kind: 'skip' };
    return conflict(dismissed ? 'paper_view_changed' : held.reason, {
      local: localDoc ? { rev: localDoc._rev, content: authored(contentOf(localDoc), type) } : { deleted: true, content: null },
      cloud: remote,
    });
  }
  // A tag the paper names that the cloud lacks is registered from the local runtime's own copy.
  const tagSource = localRuntime ? id => localRuntime.getDocument(TAG, id) : null;
  const refusedWrite = error => { if (isRefusedWrite(error)) error.refusedWrite = true; return error; };
  // The _rev of what was written, when the write did not answer with one (sync-pull.js `ownRev`).
  const readBack = async (content, missing) => {
    const saved = await cloud.getDocument(type, docId);
    if (!saved?._rev) fail('write_unverified', missing);
    return ownRev(saved, content, type);
  };
  // `content`: the whole document as this write leaves it.
  const write = async (mutation, ifRev, content) => {
    if (isPaper && !mutation.delete) return writePaper(mutation, ifRev);
    if (type === TAG && !docId.startsWith('drafts.') && mutation.create) return createTag(mutation.create);
    let result;
    try { result = await cloud.mutate([mutation], idempotencyKey(profileId, key, ifRev, mutation)); }
    catch (error) { throw refusedWrite(error); }
    const rev = writtenRev(result, docId);
    return rev || mutation.delete ? rev : readBack(content, 'The cloud did not return the revision it just wrote');
  };
  // A tag made by hand in the local runtime: the exact-id route refuses to create
  // a tag (422), so it is registered as the writer registers a paper's tags. A
  // tag the cloud already has answers as a create's 409 does.
  const createTag = async doc => {
    let made = false;
    try { made = !await cloud.getDocument(TAG, docId) && await cloud.papers.registerTag(doc); } catch (error) { throw refusedWrite(error); }
    if (!made) fail('http', 'Barkpark answered 409 (conflict)', { status: 409, serverCode: 'conflict' });
    return readBack(doc, 'The cloud did not return the tag it just registered');
  };
  // Paper edits check the base _rev before any block batch or field patch.
  const writePaper = async (mutation, ifRev) => {
    let rev;
    try {
      if (mutation.create) {
        const { _id, _type, ...content } = mutation.create;
        rev = await cloud.papers.create(docId, content, { tagSource });
      } else {
        if (openings.tried(key) || openings.full('cloud')) throw Object.assign(new Error('Opened next time'), { notOpened: true });
        const { current, view } = await cloud.papers.readForEdit(docId);
        if (!current || current._rev !== ifRev) fail('http', 'Barkpark answered 412 (precondition_failed)', { status: 412, serverCode: 'precondition_failed' });
        // Opened at the right revision: now it is sent. What never left is not kept as sent.
        bases.carry(key, known, 'cloud', local);
        const { set = {}, unset = [] } = mutation.patch;
        const content = { ...authored(contentOf(current), type), ...set };
        for (const field of unset) delete content[field];
        ({ rev } = await cloud.papers.edit(current, content, idempotencyKey(profileId, key, ifRev, mutation), { tagSource, view }));
      }
    } catch (error) { throw refusedWrite(error); }
    if (!rev) fail('write_unverified', 'The cloud did not return the paper it just wrote');
    return rev;
  };
  // The cloud's newest state after `rev`, from its history. A paper's block ops
  // add no history revision, so a paper's newest state is read from the paper.
  const since = async (rev, look = false) => {
    if (isPaper || isMark(rev)) {
      const current = await cloud.getDocument(type, docId);
      return current ? { rev: current._rev, deleted: false, content: authored(contentOf(current), type) } : { rev: null, deleted: true, content: null };
    }
    try {
      const revisions = await cloud.history(type, docId, rev);
      if (!revisions.length && look) return { rev };
      if (!revisions.length) fail('invalid_response', 'The cloud refused a stale rev but lists nothing after it');
      const last = revisions[revisions.length - 1];
      if (isDeletion(last)) return { rev: last.rev, deleted: true, content: null };
      const current = await cloud.getDocument(type, docId);
      if (!current) return { rev: last.rev, deleted: true, content: null };
      return { rev: current._rev, deleted: false, content: authored(contentOf(current), type) };
    } catch (error) {
      if (error.status === 404 && error.parameter === 'sinceRev') return null; // the cloud lost this rev: resync the paper
      throw error;
    }
  };

  // A local delete.
  if (!localDoc) {
    // Refused by the cloud, then deleted here: nothing waits to be sent any more.
    if (!synced && held?.reason === 'write_refused' && held.localRev && held.side !== 'local') return { kind: 'withdrawn' };
    if (!synced) return { kind: 'skip' };
    if (held?.cloudDeleted) return { kind: 'deleted', reconciled: true };
    try {
      if (isMark(entry.rev)) fail('http', 'The cloud is read first', { status: 412 });
      await write({ delete: { id: docId, ifRevisionID: entry.rev } }, entry.rev);
      return { kind: 'deleted' };
    } catch (error) {
      if (error.status !== 412) throw error;
    }
    const now = await since(entry.rev);
    if (now?.deleted) return { kind: 'deleted', reconciled: true };
    // The cloud has only what was sent from here, though the reply never came.
    if (now && [authored(bases.read(key, entry.rev), type), ...bases.carried(key, entry.rev, 'cloud')].some(sent => sent && equal(sent, now.content))) {
      try { await write({ delete: { id: docId, ifRevisionID: now.rev } }, now.rev); return { kind: 'deleted' }; }
      catch (error) { if (error.status !== 412) throw error; }
    }
    const current = now || await cloudCopy(cloud, type, docId);
    return conflict(now ? 'cloud_changed_local_deleted' : 'cloud_history_missing', { local: { deleted: true, content: authored(bases.read(key, entry.rev), type) }, cloud: current });
  }

  const local = authored(contentOf(localDoc), type);
  if (synced && localDoc._rev === entry.localRev && !held) return { kind: 'skip' };
  // A picture here that could not be uploaded keeps its local address (sync-media.js): the note
  // is not sent this run, never with that address, and is held so the next run tries again.
  const unsent = localPictures(local, cloud.scope.server);
  if (unsent.length) return { kind: 'unsent', pictures: unsent.map(pictureName) };
  if (synced && held?.cloudDeleted) return conflict('cloud_deleted', { local: { rev: localDoc._rev, content: local }, cloud: { rev: held.cloudRev ?? null, deleted: true, content: null } });

  // A document the cloud has never had from this profile.
  let base = null, now = null;
  const known = synced ? entry.rev : null;
  if (!synced) {
    bases.carry(key, known, 'cloud', local);
    try {
      const rev = await write({ create: { ...local, _id: docId, _type: type } }, null, local);
      return { kind: 'pushed', rev, content: local, localRev: localDoc._rev, created: true };
    } catch (error) {
      if (error.status !== 409 || waitsForTag(error)) throw error;
    }
    const remote = await cloud.getDocument(type, docId);
    if (!remote) throw Object.assign(new Error('Barkpark answered 409 (conflict)'), { code: 'sync_http', status: 409, serverCode: 'conflict' });
    if (equal(authored(contentOf(remote), type), local)) return { kind: 'pushed', rev: remote._rev, content: local, localRev: localDoc._rev, reconciled: true };
    // Made by an earlier run whose reply was lost, from here or from the cloud, and written on since: an edit of it.
    const there = authored(contentOf(remote), type);
    base = bases.carried(key, known, 'cloud').find(sent => equal(sent, there)) ?? bases.carried(key, known, 'local').find(brought => equal(brought, local)) ?? null;
    if (!base) return conflict('both_created', { local: { rev: localDoc._rev, content: local }, cloud: { rev: remote._rev ?? null, deleted: false, content: there } });
    now = { rev: remote._rev, deleted: false, content: there };
  }

  // An edit of a synced document.
  base ??= authored(bases.read(key, entry.rev), type);
  if (!base) {
    // Synced before bases were kept: the cloud's current copy is the base only if it has not moved.
    const remote = await cloud.getDocument(type, docId);
    if (remote && remote._rev === entry.rev) base = authored(contentOf(remote), type);
    else return conflict('base_missing', { local: { rev: localDoc._rev, content: local }, cloud: remote ? { rev: remote._rev ?? null, deleted: false, content: authored(contentOf(remote), type) } : await cloudCopy(cloud, type, docId) });
  }
  // Something was sent before and no answer was booked, or the base is no revision: read the cloud before writing.
  if (!now && (isMark(known) || bases.carried(key, known, 'cloud').length)) {
    const there = await since(known, true);
    if (there?.rev !== known) now = there;
  }
  let target = local, ifRev = now ? now.rev : entry.rev, rebased = false;
  for (let attempt = 0; attempt <= MAX_REBASE; attempt++) {
    // `now`: a cloud version already read, to merge with before anything is sent.
    if (!now) {
      const { set, unset } = patchBody(base, target);
      if (!Object.keys(set).length && !unset.length) return { kind: 'pushed', rev: ifRev, content: target, sent: local, localRev: localDoc._rev, rebased, unchanged: true };
      const patch = { id: docId, ifRevisionID: ifRev, ...(Object.keys(set).length ? { set } : {}), ...(unset.length ? { unset } : {}) };
      if (!isPaper) bases.carry(key, known, 'cloud', local);
      try {
        const rev = await write({ patch }, ifRev, target);
        return { kind: 'pushed', rev, content: target, sent: local, localRev: localDoc._rev, rebased };
      } catch (error) {
        // A real /ops refusal can mean changed visibility at the very same
        // revision. A rebase here would authorize the old edit with a new view.
        if (error.paperViewConflict) return conflict('paper_view_changed', {
          local: { rev: localDoc._rev, content: local }, cloud: await cloudCopy(cloud, type, docId),
        });
        if (error.status !== 412) throw error;
      }
      now = await since(ifRev);
    }
    if (!now) return conflict('cloud_history_missing', { local: { rev: localDoc._rev, content: local }, cloud: await cloudCopy(cloud, type, docId) });
    if (now.deleted) return conflict('cloud_deleted', { local: { rev: localDoc._rev, content: local }, cloud: { rev: now.rev, deleted: true, content: null } });
    // The cloud already holds this content: a replay whose first reply was lost.
    if (equal(now.content, target)) return { kind: 'pushed', rev: now.rev, content: target, sent: local, localRev: localDoc._rev, rebased, reconciled: true };
    if (!rebased) base = settled(base, local, now.content, bases.carried(key, known, 'cloud'), bases.carried(key, known, 'local'));
    const result = rebase(base, target, now.content);
    if (result.overlaps) return conflict('overlap', { overlaps: result.overlaps, local: { rev: localDoc._rev, content: local }, cloud: { rev: now.rev, deleted: false, content: now.content }, baseRev: entry?.rev ?? null });
    base = now.content; target = result.content; ifRev = now.rev; rebased = true; now = null;
    // Both sides get the merged note, so its tags are registered here before it is sent: a merge that must wait
    // here waits whole, and the next edit has the same base.
    if (isPaper && fieldChanges(local, target).length) {
      try { await localRuntime.registerTags(target.tags, fromCloud(cloud)); }
      catch (error) { error.side ??= 'local'; throw refusedWrite(error); }
    }
  }
  return { kind: 'busy' };
}

async function cloudCopy(cloud, type, docId) {
  const remote = await cloud.getDocument(type, docId);
  return remote ? { rev: remote._rev ?? null, deleted: false, content: authored(contentOf(remote), type) } : { rev: null, deleted: null, content: null };
}

// Push every local edit since the last push. Returns a tally; throws with the
// local runtime and sync state unchanged when any cloud call is refused.
async function pushChanges({ store, profileId, cloud, local, now = Date.now, limit = 100, maxPages = 100, openings = createOpenings() }) {
  if (!store || typeof store.readJson !== 'function' || typeof store.writeJson !== 'function' || typeof store.remove !== 'function') fail('scope', 'A profile store is required');
  if (typeof profileId !== 'string' || !profileId) fail('scope', 'A profile id is required');
  if (typeof cloud?.mutate !== 'function' || typeof cloud?.history !== 'function') fail('scope', 'The push needs a cloud write target');
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) fail('scope', 'The page limit must be between 1 and 200');
  const { name, state } = loadState(store, profileId, cloud.scope);
  state.conflicts = isObject(state.conflicts) ? state.conflicts : {};
  // The local runtime's feed has its own opaque cursor (sync-pull.js), kept apart from the cloud's.
  const push = isObject(state.push) && isCursor(state.push.cursor) ? state.push : { cursor: '0', syncedAt: 0, projectId: null };
  const bases = baseStore(store, profileId, cloud.scope);
  // `changed` names every local document the push rewrote (a rebase brings the cloud's blocks down).
  // `unsent`: notes held back because a picture in them could not be sent yet (sync-media.js).
  const tally = { pages: 0, pushed: 0, created: 0, deleted: 0, rebased: 0, reconciled: 0, unchanged: 0, skipped: 0, busy: 0, conflicts: [], refused: [], unsent: [], changed: [], from: push.cursor, resynced: false, cursor: null, more: false };

  // Which documents to look at: those the local runtime changed since the last
  // push, and those the pull held.
  // A cursor the local runtime refuses starts its feed over from `0`: every
  // local document is looked at again, and those in sync are skipped.
  const keys = new Map();
  let since = tally.from, receivedAt = push.syncedAt;
  for (;;) {
    if (tally.pages >= maxPages) { tally.more = true; break; }
    const read = await readPage(local, since, limit, tally);
    const page = read.page;
    receivedAt = now();
    since = read.since;
    push.projectId = validatePage(page, since, push.projectId);
    for (const change of page.changes) keys.set(keyOf(change), { type: change.type, docId: change.doc_id });
    tally.pages++;
    since = page.cursor;
    if (!page.has_more) break;
  }
  tally.cursor = since;
  // Papers edited by block ops, which the local feed does not report.
  if (!tally.more && typeof local.revs === 'function') {
    for (const change of internals.unreportedPapers(state, await local.revs(PAPER), entry => entry.localRev, since)) keys.set(keyOf(change), { type: change.type, docId: change.doc_id });
  }
  for (const [key, held] of Object.entries(state.held)) keys.set(key, { type: held.type, docId: held.docId });

  // Phase 1: the cloud.
  const outcomes = [];
  for (const key of [...keys.keys()].sort().sort((a, b) => openFirst(state.held[a]) - openFirst(state.held[b]))) {
    if (state.conflicts[key]) { tally.skipped++; continue; }
    const { type, docId } = keys.get(key);
    const localDoc = await local.getDocument(type, docId);
    const item = { key, type, docId, localDoc, entry: state.documents[key], held: state.held[key] };
    // The cloud's version waits here for a review (sync-pull.js) and nothing was edited since: there is nothing to send.
    if (awaitsReview(item.held) && item.held.side === 'local' && (localDoc?._rev ?? null) === (item.held.localRev ?? null)) { tally.skipped++; continue; }
    if (refusedHere(item.held) && (localDoc?._rev ?? null) === (item.entry?.localRev ?? null)) { tally.skipped++; continue; }
    // Refused before and unchanged since: wait for the hour to pass before trying the same write again.
    if (item.held?.reason === 'write_refused' && (localDoc?._rev ?? null) === (item.held.localRev ?? null) && now() - (item.held.refusedAt ?? 0) < REFUSED_RETRY_MS) { tally.skipped++; continue; }
    let outcome;
    try { outcome = await pushOne(item, { cloud, profileId, bases, local, openings }); } catch (error) {
      if (error.paperViewUnavailable) {
        outcome = { kind: 'conflict', reason: 'paper_view_unavailable',
          local: localDoc ? { rev: localDoc._rev, content: authored(contentOf(localDoc), type) } : { deleted: true, content: null },
          cloud: await cloudCopy(cloud, type, docId) };
      } else {
        if (error?.notOpened || await openings.onlyThis(error, 'cloud', cloud, key)) { outcomes.push({ item, outcome: { kind: 'unanswered', tried: !error.notOpened || openings.tried(key) } }); continue; }
        if (!error?.refusedWrite) throw error;
        outcome = { kind: 'refused', ...refusal(error) };
        item.refusedBy = error.side ?? 'cloud';
        // The pull waits on the cloud version as it is now.
        if (waitsForTag(error)) item.cloudRev = (await cloud.getDocument(type, docId))?._rev ?? null;
      }
    }
    outcomes.push({ item, outcome });
  }

  // Phase 2: the local runtime and the sync state.
  for (const { item, outcome } of outcomes) {
    const { key, type, docId, entry } = item;
    if (outcome.kind === 'skip') { tally.skipped++; continue; }
    if (outcome.kind === 'busy') { tally.busy++; continue; }
    if (outcome.kind === 'unsent') {
      state.held[key] ??= { type, docId, reason: 'pictures_unsent' };
      tally.unsent.push({ type, docId, pictures: outcome.pictures });
      continue;
    }
    // This note waits for the next run; the others go on.
    const recordUnanswered = (tried, more) => { state.held[key] = { ...(state.held[key] || {}), type, docId, reason: 'unanswered', title: item.localDoc?.title ?? null, ...more, triedAt: tried ? now() : state.held[key]?.triedAt }; tally.busy++; };
    if (outcome.kind === 'unanswered') { recordUnanswered(outcome.tried, { side: 'cloud', localRev: item.localDoc?._rev ?? null }); continue; }
    const recordRefused = ({ kind, ...refused }, side, doc, more = {}) => {
      const { tags, title, side: _side, ...before } = state.held[key] || {};
      state.held[key] = { ...before, type, docId, reason: 'write_refused', ...refused, ...more, localRev: doc?._rev ?? null, refusedAt: now(), ...reviewDetails(refused, side, doc, now) };
      tally.refused.push({ type, docId, ...refused });
    };
    if (outcome.kind === 'refused') { recordRefused(outcome, item.refusedBy, item.localDoc, waitsForTag(outcome) ? { cloudRev: item.cloudRev } : {}); continue; }
    if (outcome.kind === 'withdrawn') {
      // The cloud has its own document by that id: the pull brings it here on the next run.
      if (item.held.cloudRev && awaitsReview(item.held)) state.held[key] = { ...item.held, side: 'local', localRev: null, refusedAt: 0 };
      else if (!item.held.cloudRev) delete state.held[key];
      tally.skipped++;
      continue;
    }
    const recordConflict = ({ kind, ...rest }) => {
      state.conflicts[key] = { type, docId, baseRev: entry && !entry.deleted ? entry.rev : null, ...rest, at: new Date(now()).toISOString() };
      state.held[key] = { ...(state.held[key] || {}), type, docId, reason: 'conflict', conflict: rest.reason };
      tally.conflicts.push({ type, docId, reason: rest.reason, ...(rest.overlaps ? { overlaps: rest.overlaps } : {}) });
    };
    if (outcome.kind === 'conflict') { recordConflict(outcome); continue; }
    if (outcome.kind === 'deleted') {
      bases.drop(key);
      state.documents[key] = { type, docId, rev: null, localRev: null, cursor: entry?.cursor ?? null, deleted: true };
      delete state.held[key];
      outcome.reconciled ? tally.reconciled++ : tally.deleted++;
      continue;
    }
    // Pushed: bring the local copy to what the cloud now holds. As in the pull, the cloud's
    // pictures in it are fetched before the check below (sync-media.js).
    if (typeof local.prepare === 'function') await local.prepare({ ...outcome.content, _id: docId, _type: type });
    // Sent and received, while this copy does not (yet) hold what the cloud now does: the base becomes what was sent.
    // A merge also holds the cloud's own edits, which are not here, so its base goes under a mark no revision has:
    // the next push merges before it writes.
    const keepSent = () => {
      const merged = outcome.rebased, mark = merged ? `merged:${outcome.rev}` : outcome.rev;
      bases.save(key, mark, merged ? outcome.sent : outcome.content, entry?.rev);
      state.documents[key] = { type, docId, rev: mark, localRev: outcome.localRev, cursor: entry?.cursor ?? null, deleted: false };
    };
    // Edited again while the push ran: the next push sends the new edit.
    const editedMeanwhile = () => { keepSent(); state.held[key] = { ...(state.held[key] || {}), type, docId, reason: 'local_changed' }; tally.busy++; };
    const current = await local.getDocument(type, docId);
    if (!current || current._rev !== outcome.localRev) { editedMeanwhile(); continue; }
    let localRev = outcome.localRev;
    if (!equal(authored(contentOf(current), type), outcome.content)) {
      // Sent, but not brought here yet.
      const wait = tried => { keepSent(); bases.carry(key, state.documents[key].rev, 'local', outcome.content); recordUnanswered(tried, { side: 'local', cloudRev: outcome.rev, localRev: undefined }); };
      if (type === PAPER && (openings.tried(key) || openings.full('local'))) { wait(openings.tried(key)); continue; }
      let wrote;
      bases.carry(key, entry?.rev, 'local', outcome.content);
      try {
        wrote = await local.write({ ...outcome.content, _id: docId, _type: type }, { expectedRev: current._rev });
      } catch (error) {
        if (error.moved) { editedMeanwhile(); bases.carry(key, state.documents[key].rev, 'local', outcome.content); continue; }
        if (await openings.onlyThis(error, 'local', local, key)) { wait(true); continue; }
        if (!isRefusedWrite(error)) throw error;
        const here = await local.getDocument(type, docId);
        // This library would not take the merged version, or not all of it: a later run finishes it.
        if (!error.paperViewConflict && !error.paperViewUnavailable) { keepSent(); bases.carry(key, state.documents[key].rev, 'local', outcome.content); recordRefused(refusal(error), 'local', here, { cloudRev: outcome.rev }); continue; }
        recordConflict({ reason: error.paperViewUnavailable ? 'paper_view_unavailable' : 'paper_view_changed',
          local: here ? { rev: here._rev, content: authored(contentOf(here), type) } : { deleted: true, content: null },
          cloud: { rev: outcome.rev, content: outcome.content } });
        continue;
      }
      const saved = await local.getDocument(type, docId);
      if (!saved || typeof saved._rev !== 'string' || !saved._rev) fail('write_unverified', 'The local runtime did not return the document it just saved');
      localRev = wrote ?? ownRev(saved, outcome.content, type);
      tally.changed.push({ type, docId });
    }
    bases.save(key, outcome.rev, outcome.content, entry?.rev);
    state.documents[key] = { type, docId, rev: outcome.rev, localRev, cursor: entry?.cursor ?? null, deleted: false };
    delete state.held[key];
    if (outcome.unchanged) tally.unchanged++;
    else if (outcome.reconciled) tally.reconciled++;
    else if (outcome.created) tally.created++;
    else tally.pushed++;
    if (outcome.rebased) tally.rebased++;
  }
  push.cursor = since;
  push.syncedAt = receivedAt;
  state.push = push;
  store.writeJson(name, state);
  return tally;
}

module.exports = {
  pushChanges, cloudTarget, rebase, settled, mergeBlocks, patchBody,
  // Shared with the conflict card (sync-conflicts.js): its writes go up the same fenced, idempotent path.
  internals: { idempotencyKey, writtenRev, equal, isDeletion },
};
