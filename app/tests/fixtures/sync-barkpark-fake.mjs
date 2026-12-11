// A Barkpark that follows barkpark docs/contracts/offline-sync.md and the
// exact-id write route closely enough to test sync, served on port 0.
// Changes feed: events with id > since, scanning at most `limit`; each document's
// LAST event in the page; `deleted` read from the row as it is now; documents the
// caller cannot read (and their hidden tombstones) left out, not reported deleted.
// A pending event holds its id but stays invisible until committed, like a write
// whose transaction commits after a later id.
import http from 'node:http';

export async function startFakeBarkpark({ workspace = 'acme', project = 'notes', dataset = 'production', token = 'fake-token', projectId = 'proj-1' } = {}) {
  const docs = new Map(); // `${type}\u0000${id}` -> doc
  const events = []; // { id, doc_id, type, mutation, rev, previous_rev, committed, inserted_at }
  const hiddenDocs = new Set(); // keys the caller cannot read
  const hiddenTombstones = new Set(); // keys whose tombstone the caller cannot see
  const requests = [];
  let nextId = 1, revSeq = 0, refuse = null;
  const key = (type, id) => type + '\u0000' + id;
  const mintRev = () => 'r' + (++revSeq).toString(36).padStart(6, '0');

  function record(type, id, mutation, { pending = false } = {}) {
    const doc = docs.get(key(type, id));
    const previous = [...events].reverse().find(e => e.type === type && e.doc_id === id);
    const event = { id: nextId++, doc_id: id, type, mutation, rev: doc?._rev ?? null, previous_rev: previous?.rev ?? null, committed: !pending, inserted_at: new Date().toISOString() };
    events.push(event);
    return event;
  }
  const api = {
    url: null, token, workspace, project, dataset, requests,
    put(type, id, fields, opts) {
      const existing = docs.get(key(type, id));
      docs.set(key(type, id), { ...fields, _id: id, _type: type, _rev: mintRev(), _updatedAt: new Date().toISOString() });
      return record(type, id, existing ? 'update' : 'create', opts);
    },
    remove(type, id, opts) { docs.delete(key(type, id)); return record(type, id, 'delete', opts); },
    commit(event) { event.committed = true; },
    hide(type, id, { tombstone = true } = {}) { hiddenDocs.add(key(type, id)); if (tombstone) hiddenTombstones.add(key(type, id)); },
    hideTombstone(type, id) { hiddenTombstones.add(key(type, id)); },
    refuseNext(status, code) { refuse = { status, code }; },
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
    const url = new URL(req.url, 'http://x');
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push({ method: req.method, path: url.pathname, search: url.search });
    const send = (status, data) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
    if (refuse) { const r = refuse; refuse = null; return send(r.status, { error: { code: r.code, reason: r.code, message: 'refused' } }); }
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
    if (req.method === 'POST' && version !== 'v1' && (m = rest.match(/^mutate\/([^/]+)$/))) {
      const { mutations } = JSON.parse(body || '{}');
      const results = [];
      for (const mutation of mutations || []) {
        if (mutation.createOrReplace) {
          const doc = mutation.createOrReplace;
          if (!doc._id.startsWith('drafts.') && docs.has(key(doc._type, 'drafts.' + doc._id))) return send(409, { error: { code: 'conflict', message: 'draft twin exists' } });
          api.put(doc._type, doc._id, doc);
          results.push({ id: doc._id, operation: 'update' });
        } else if (mutation.delete) {
          const id = mutation.delete.id;
          for (const [k, doc] of docs) if (doc._id === id) { docs.delete(k); record(doc._type, id, 'delete'); results.push({ id, operation: 'delete' }); }
        } else return send(400, { error: { code: 'malformed' } });
      }
      return send(200, { transactionId: 'tx' + nextId, results });
    }
    send(404, { error: { code: 'not_found' } });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  api.url = `http://127.0.0.1:${server.address().port}`;
  api.close = () => new Promise(resolve => { server.closeAllConnections?.(); server.close(() => resolve()); });
  return api;
}
