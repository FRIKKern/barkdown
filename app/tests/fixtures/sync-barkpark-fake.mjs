// A Barkpark that follows barkpark docs/contracts/offline-sync.md and the
// exact-id write route closely enough to test sync, served on port 0.
// Changes feed: events with id > since, scanning at most `limit`; each document's
// LAST event in the page; `deleted` read from the row as it is now; documents the
// caller cannot read (and their hidden tombstones) left out, not reported deleted.
// A pending event holds its id but stays invisible until committed, like a write
// whose transaction commits after a later id.
// Writes (exact-id, Sanity-shaped mutate): `patch` and `delete` honour
// `ifRevisionID` with a 412 `precondition_failed` ({expected, actual}); `create`
// is a 409 when the id exists; a bare id with a draft twin is a 409; `delete` of a
// missing id is a noop. `Idempotency-Key` replays an exact repeat's answer and
// refuses a changed body with 422 `idempotency_key_reused`. The push sends one
// mutation per transaction, so the fake checks a batch mutation by mutation.
// With `derive: true`, as a real Barkpark: every write adds `body` and `preview` from the
// blocks and title, and a revision's content leaves the title out.
// History since a rev: revisions after the anchor, oldest first, with content;
// a `_rev` anchors on the first revision that captured it (a delete repeats the
// last `_rev`). Unknown or unreadable document: 404; a rev the document never
// had: 404 with details.parameter "sinceRev".
import http from 'node:http';

export async function startFakeBarkpark({ workspace = 'acme', project = 'notes', dataset = 'production', token = 'fake-token', projectId = 'proj-1', derive = false } = {}) {
  const docs = new Map(); // `${type}\u0000${id}` -> doc
  const events = []; // { id, doc_id, type, mutation, rev, previous_rev, committed, inserted_at }
  const hiddenDocs = new Set(); // keys the caller cannot read
  const hiddenTombstones = new Set(); // keys whose tombstone the caller cannot see
  const requests = [];
  const revisions = []; // { id, key, action, rev, content, timestamp }
  const idempotency = new Map(); // key -> { body, status, data }
  const refusedWrites = new Map(); // doc id -> { status, code }: every write naming it is refused
  let nextId = 1, revSeq = 0, refuse = null, dropReply = false, unreachable = false;
  const key = (type, id) => type + '\u0000' + id;
  const mintRev = () => 'r' + (++revSeq).toString(36).padStart(6, '0');

  function record(type, id, mutation, { pending = false } = {}) {
    const doc = docs.get(key(type, id));
    const previous = [...events].reverse().find(e => e.type === type && e.doc_id === id);
    const event = { id: nextId++, doc_id: id, type, mutation, rev: doc?._rev ?? null, previous_rev: previous?.rev ?? null, committed: !pending, inserted_at: new Date().toISOString() };
    events.push(event);
    const last = [...revisions].reverse().find(r => r.key === key(type, id));
    // Barkpark keeps the title outside a revision's content, so history leaves it out.
    const snapshot = doc && derive ? (({ title, ...rest }) => rest)(doc) : doc;
    revisions.push({ id: 'rv-' + String(revisions.length + 1).padStart(6, '0'), key: key(type, id), action: mutation, rev: doc?._rev ?? last?.rev ?? null, content: structuredClone(snapshot ?? last?.content ?? {}), timestamp: event.inserted_at });
    return event;
  }
  const api = {
    url: null, token, workspace, project, dataset, requests,
    put(type, id, fields, opts) {
      const existing = docs.get(key(type, id));
      // As Barkpark does on every write: `body` and `preview` are derived from the blocks and title.
      const derived = derive && Array.isArray(fields.blocks) ? { body: { blocks: structuredClone(fields.blocks), html: fields.blocks.map(b => `<p>${b?.text ?? ''}</p>`).join('') }, preview: { title: fields.title ?? null, type } } : {};
      docs.set(key(type, id), { ...fields, ...derived, _id: id, _type: type, _rev: mintRev(), _updatedAt: new Date().toISOString() });
      return record(type, id, existing ? 'update' : 'create', opts);
    },
    remove(type, id, opts) { docs.delete(key(type, id)); return record(type, id, 'delete', opts); },
    commit(event) { event.committed = true; },
    hide(type, id, { tombstone = true } = {}) { hiddenDocs.add(key(type, id)); if (tombstone) hiddenTombstones.add(key(type, id)); },
    hideTombstone(type, id) { hiddenTombstones.add(key(type, id)); },
    // Refuse the next request (or the next whose path matches `match`).
    refuseNext(status, code, match = null, after = 0) { refuse = { status, code, match, after }; },
    // Refuse every write that names this id, as a publish wall or a schema does, until cleared.
    refuseWrites(id, status = 422, code = 'validation_failed') { refusedWrites.set(id, { status, code }); },
    allowWrites(id) { refusedWrites.delete(id); },
    // Out of reach: every connection is dropped unanswered, as with no network.
    setUnreachable(value) { unreachable = Boolean(value); if (unreachable) server.closeAllConnections?.(); },
    // Expire every Idempotency-Key, as the server does after 24 h.
    forgetIdempotency() { idempotency.clear(); },
    // Apply the next write, then drop the connection before answering.
    dropNextReply() { dropReply = true; },
    writes: 0,
    revisionsOf: (type, id) => revisions.filter(r => r.key === key(type, id)),
    get: (type, id) => docs.get(key(type, id)) || null,
    lastCursor: () => String(nextId - 1),
  };

  function changes(since, limit) {
    const visibleEvents = events.filter(e => e.id > since);
    // A pending event blocks nothing in this fake; Postgres shows later ids first.
    const scanned = visibleEvents.filter(e => e.committed).slice(0, limit);
    const remaining = visibleEvents.filter(e => e.committed).length - scanned.length;
    const last = new Map();
    for (const e of scanned) { last.delete(key(e.type, e.doc_id)); last.set(key(e.type, e.doc_id), e); }
    const out = [];
    for (const [k, e] of last) {
      const present = docs.has(k);
      if (hiddenDocs.has(k) && present) continue;
      if (!present && hiddenTombstones.has(k)) continue;
      out.push({ doc_id: e.doc_id, type: e.type, project_id: projectId, mutation: e.mutation, rev: e.rev, previous_rev: e.previous_rev, deleted: !present, cursor: String(e.id), timestamp: e.inserted_at });
    }
    out.sort((a, b) => Number(a.cursor) - Number(b.cursor));
    const cursor = scanned.length ? scanned[scanned.length - 1].id : since;
    return { changes: out, count: out.length, limit, since: String(since), cursor: String(cursor), has_more: remaining > 0 };
  }

  const server = http.createServer(async (req, res) => {
    if (unreachable) return req.socket.destroy();
    const url = new URL(req.url, 'http://x');
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push({ method: req.method, path: url.pathname, search: url.search, body: body ? JSON.parse(body) : null, idempotencyKey: req.headers['idempotency-key'] ?? null });
    const send = (status, data) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
    if (refuse && (!refuse.match || refuse.match.test(url.pathname)) && refuse.after-- <= 0) { const r = refuse; refuse = null; return send(r.status, { error: { code: r.code, reason: r.code, message: 'refused' } }); }
    if (req.headers.authorization !== 'Bearer ' + token) return send(401, { error: { code: 'unauthorized' } });
    const scoped = url.pathname.match(/^\/w\/([^/]+)\/p\/([^/]+)\/(v[^/]+)\/data\/(.*)$/);
    if (!scoped) return send(404, { error: { code: 'not_found' } });
    const [, ws, proj, version, rest] = scoped;
    if (ws !== workspace || proj !== project) return send(404, { error: { code: 'not_found' } });
    let m;
    if (req.method === 'GET' && version === 'v1' && (m = rest.match(/^changes\/([^/]+)$/))) {
      if (decodeURIComponent(m[1]) !== dataset) return send(403, { error: { code: 'forbidden', reason: 'dataset_not_bound' } });
      const since = url.searchParams.get('since') ?? '0', limit = url.searchParams.get('limit') ?? '100';
      if (!/^\d+$/.test(since)) return send(400, { error: { code: 'malformed', details: { parameter: 'since' } } });
      if (!/^\d+$/.test(limit)) return send(400, { error: { code: 'malformed', details: { parameter: 'limit' } } });
      return send(200, changes(Number(since), Math.max(1, Math.min(200, Number(limit)))));
    }
    if (req.method === 'GET' && version === 'v1' && (m = rest.match(/^doc\/([^/]+)\/([^/]+)\/([^/]+)$/))) {
      const type = decodeURIComponent(m[2]), id = decodeURIComponent(m[3]);
      const k = key(type, id);
      let doc = docs.get(k);
      // raw prefers the exact id, else the draft twin.
      if (!doc && !id.startsWith('drafts.')) doc = docs.get(key(type, 'drafts.' + id));
      if (!doc || hiddenDocs.has(k)) return send(404, { error: { code: 'not_found' } });
      return send(200, doc);
    }
    if (req.method === 'GET' && version === 'v1' && (m = rest.match(/^history\/([^/]+)\/([^/]+)\/([^/]+)$/))) {
      const type = decodeURIComponent(m[2]), id = decodeURIComponent(m[3]), k = key(type, id);
      const sinceRev = url.searchParams.get('sinceRev');
      if (sinceRev === '' || (sinceRev !== null && url.searchParams.has('offset'))) return send(400, { error: { code: 'malformed', details: { parameter: 'sinceRev' } } });
      const own = revisions.filter(r => r.key === k);
      if (!own.length || hiddenDocs.has(k)) return send(404, { error: { code: 'not_found', message: 'document not found' } });
      if (sinceRev === null) return send(400, { error: { code: 'malformed', message: 'this fake serves sinceRev only' } });
      const anchor = own.findIndex(r => r.id === sinceRev || r.rev === sinceRev);
      if (anchor < 0) return send(404, { error: { code: 'not_found', message: 'revision not found', details: { parameter: 'sinceRev' } } });
      const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('limit') ?? '50')));
      const after = own.slice(anchor + 1), page = after.slice(0, limit);
      const out = page.map(r => ({ id: r.id, action: r.action, rev: r.rev, timestamp: r.timestamp, content: r.content }));
      return send(200, { revisions: out, count: out.length, limit, since_rev: sinceRev, has_more: after.length > page.length, next_since_rev: page.length ? page[page.length - 1].id : null });
    }
    if (req.method === 'POST' && version !== 'v1' && (m = rest.match(/^mutate\/([^/]+)$/))) {
      const idemKey = req.headers['idempotency-key'];
      if (idemKey) {
        const seen = idempotency.get(idemKey);
        if (seen && seen.body !== body) return send(422, { error: { code: 'idempotency_key_reused' } });
        if (seen) return send(seen.status, seen.data);
      }
      const { mutations } = JSON.parse(body || '{}');
      const withDocs = url.searchParams.get('returnDocuments') === 'true';
      const results = [];
      const twin = (type, id) => !id.startsWith('drafts.') && docs.has(key(type, 'drafts.' + id));
      const find = id => [...docs.values()].find(d => d._id === id) || null;
      const stale = (doc, ifRev) => {
        if (ifRev == null || doc._rev === ifRev) return false;
        send(412, { error: { code: 'precondition_failed', details: { expected: ifRev, actual: doc._rev } } });
        return true;
      };
      const done = (id, operation) => { const doc = find(id); results.push({ id, operation, ...(withDocs && doc ? { document: doc } : {}) }); };
      for (const mutation of mutations || []) {
        const named = mutation.createOrReplace?._id ?? mutation.create?._id ?? mutation.patch?.id ?? mutation.delete?.id;
        if (refusedWrites.has(named)) { const r = refusedWrites.get(named); return send(r.status, { error: { code: r.code, message: 'refused' } }); }
        if (mutation.createOrReplace) {
          const doc = mutation.createOrReplace;
          if (twin(doc._type, doc._id)) return send(409, { error: { code: 'conflict', message: 'draft twin exists' } });
          api.put(doc._type, doc._id, doc);
          done(doc._id, 'update');
        } else if (mutation.create) {
          const doc = mutation.create;
          if (find(doc._id) || twin(doc._type, doc._id)) return send(409, { error: { code: 'conflict', message: 'document exists' } });
          api.put(doc._type, doc._id, doc);
          done(doc._id, 'create');
        } else if (mutation.patch) {
          const { id, ifRevisionID, set = {}, unset = [] } = mutation.patch;
          const doc = find(id);
          if (!doc) return send(404, { error: { code: 'not_found' } });
          if (twin(doc._type, id)) return send(409, { error: { code: 'conflict', message: 'draft twin exists' } });
          if (stale(doc, ifRevisionID)) return;
          const next = { ...doc, ...set };
          for (const field of unset) delete next[field];
          api.put(doc._type, id, next);
          done(id, 'update');
        } else if (mutation.delete) {
          const { id, ifRevisionID } = mutation.delete;
          const doc = find(id);
          if (doc && stale(doc, ifRevisionID)) return;
          for (const [k, d] of docs) if (d._id === id) { docs.delete(k); record(d._type, id, 'delete'); results.push({ id, operation: 'delete' }); }
        } else return send(400, { error: { code: 'malformed' } });
        api.writes++;
      }
      const data = { transactionId: 'tx' + nextId, results };
      if (idemKey) idempotency.set(idemKey, { body, status: 200, data });
      if (dropReply) { dropReply = false; return req.socket.destroy(); }
      return send(200, data);
    }
    send(404, { error: { code: 'not_found' } });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  api.url = `http://127.0.0.1:${server.address().port}`;
  api.close = () => new Promise(resolve => { server.closeAllConnections?.(); server.close(() => resolve()); });
  return api;
}
