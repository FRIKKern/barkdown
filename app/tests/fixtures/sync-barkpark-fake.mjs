// A Barkpark that follows barkpark docs/contracts/offline-sync.md and the
// exact-id write route closely enough to test sync, served on port 0.
// Changes feed: events after `since`, scanning at most `limit`; each document's
// LAST event in the page; `deleted` read from the row as it is now; documents the
// caller cannot read (and their hidden tombstones) left out, not reported deleted.
// The cursor is opaque, as on Barkpark main (barkpark#36447): `c1.` and URL-safe
// base64 of the position and an HMAC over the feed's scope, `0` for the start. A
// bare event id (the old cursor) still reads. Anything else, or a cursor signed
// under another key (`rotateCursorKey()`), is a 400 `malformed` on `since`.
// A pending event holds its id but stays invisible until committed, and holds back
// every newer event until then, as a still-running write transaction does: the
// feed never lets a late commit land behind a cursor it already handed out.
// Writes (exact-id, Sanity-shaped mutate): `patch` and `delete` honour
// `ifRevisionID` with a 412 `precondition_failed` ({expected, actual}); `create`
// is a 409 when the id exists; a bare id with a draft twin is a 409; `delete` of a
// missing id is a noop. `Idempotency-Key` replays an exact repeat's answer and
// refuses a changed body with 422 `idempotency_key_reused`. The push sends one
// mutation per transaction, so the fake checks a batch mutation by mutation.
// With `derive: true`, as a real Barkpark: every write adds `body` and `preview` from the
// blocks and title, and a revision's content leaves the title out.
// The exact-id route accepts create for a new drafts.* Paper. It refuses
// direct publication of a paper or tag (422 validation_failed). Published Papers use
// Bulldocs instead: `…/papers/:slug/create` (409 paper_exists when taken; the tags
// it names must be published `tag` documents, else 422 unknown_tag) and
// `…/papers/:slug/ops` (block ops, atomic, fenced on the integer `rev`; 412 on a
// stale one). Every paper write moves the integer `rev`, as on Barkpark main; block ops add no history
// revision and no changes-feed event, as on a real server today. Tags are registered through `/v1/…/mutate`: a draft, then a publish.
// That route is atomic, and `create` is a 409 `conflict` when the draft exists. With `approval: true` it follows
// Barkpark main since barkpark#37156 (publish_batch.ex, publish_approval.ex): a publish without a signed review is a 428
// `publish_approval_required`, except in a batch of exactly [create, publish] for an id with no published version.
// Without it, the rules of the servers released before that: a publish always folds the draft in.
// An exact-id `patch` of a paper (its description, tags, style, title, and blocks with
// them) is fenced on `_rev` and runs the publish wall, as on the e2e pin: 422
// `label_spine` without a description of 20+ characters or a tag, 422 `unknown_tag`
// for a tag not registered. It moves the integer `rev` and records a feed event and a
// revision. Stricter than the server: a derived field in it is a 422 `derived_field`.
// A `query` listing returns published rows with system fields (sync reads papers' _revs).
// History since a rev: revisions after the anchor, oldest first, with content;
// a `_rev` anchors on the first revision that captured it (a delete repeats the
// last `_rev`). Unknown or unreadable document: 404; a rev the document never
// had: 404 with details.parameter "sinceRev".
// Media, as Barkpark's routes behave (barkpark api/lib/barkpark_web/controllers/v1/media_controller.ex):
// - `POST /v1/media/<dataset>/upload` (flat: the Default workspace and project) and
//   `POST /w/<ws>/p/<proj>/v1/media/<dataset>/upload` (that workspace and project),
//   multipart `file` and optional `sourceId`. Dedupe is always on: a file in the same
//   workspace, project and dataset (Barkpark matches the dataset's id, which belongs to
//   one project) with this `sourceId`, or with the same bytes, answers
//   200 `{ result, existing: true }` and stores nothing; else 201 `{ result }`.
//   `result.url` is `/media/files/<path>`, under `/w/<ws>/p/<proj>` on the scoped
//   route. A `sourceId` outside `[A-Za-z0-9][A-Za-z0-9._:-]{0,199}` is a 422
//   `validation_failed` (`MediaFile.valid_source_id?/1`), not ignored.
// - The ordinary `POST /media/upload` reads `file` and `dataset` only: it ignores
//   `dedupe` and `source_id` and stores every upload in the Default project, as the
//   real route does (barkpark MediaController.upload).
// - `GET /media/files/<path>` and `GET /w/<ws>/p/<proj>/media/files/<path>` serve the
//   bytes with their content type. `forbidMedia(path)` answers 403 for one file, as
//   Barkpark's per-file access check does; `streamMedia` serves without a length;
//   `failMedia` answers an error with a large body; `onMediaRead` runs before a file
//   is served. `mediaSent` counts the bytes each file actually put on the wire, and
//   `mediaBytesServed` all of them. `redirectMedia(path, location)` answers 302 to a
//   signed address elsewhere, as Barkpark does for a file kept in object storage.
// Every upload is kept in `uploads` with the route and the fields it sent.
import http from 'node:http';
import crypto from 'node:crypto';

// What Barkpark derives on a paper write; a client never sends these.
const PAPER_DERIVED = ['body', 'body_html', 'body_html_sv', 'preview', 'main_tag', 'rev'];

export async function startFakeBarkpark({ workspace = 'acme', project = 'notes', dataset = 'production', token = 'fake-token', projectId = 'proj-1', derive = false, approval = false } = {}) {
  const imagePaper = doc => doc.blocks?.some(b => b.type === 'image');
  // The proof view can leave out block properties.
  const viewed = block => Object.fromEntries(Object.entries(block).filter(([k]) => !(api.leftOut || []).includes(k)));
  const blockView = doc => crypto.createHash('sha256').update(JSON.stringify([projectId, doc._id, (doc.blocks || []).map(viewed)])).digest('hex');
  const docs = new Map(); // `${type}\u0000${id}` -> doc
  const events = []; // { id, doc_id, type, mutation, rev, previous_rev, committed, inserted_at }
  const hiddenDocs = new Set(); // keys the caller cannot read
  const hiddenTombstones = new Set(); // keys whose tombstone the caller cannot see
  const requests = [];
  const revisions = []; // { id, key, action, rev, content, timestamp }
  const idempotency = new Map(); // key -> { body, status, data }
  const refusedWrites = new Map(); // doc id -> { status, code }: every write naming it is refused
  const media = new Map(); // path -> { bytes, mime, sha1, sourceId, workspace, project, dataset, stream, fail }
  const uploads = []; // { route, workspace, project, dataset, name, mime, sourceId, fields, bytes }
  const forbidden = new Set(); // media paths answered 403
  const mediaSent = new Map(); // media path -> bytes written before the reader stopped
  const SOURCE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
  let nextId = 1, revSeq = 0, refuse = null, dropReply = false, unreachable = false;
  let cursorKey = crypto.randomBytes(32);
  // The cursor's wire form, signed for this feed's scope; position 0 is the start.
  const mac = position => crypto.createHmac('sha256', cursorKey).update(`${workspace}\u0000${project}\u0000${dataset}\u0000${position}`).digest().subarray(0, 12);
  const encodeCursor = position => {
    if (position === 0) return '0';
    const body = Buffer.alloc(8); body.writeBigUInt64BE(BigInt(position));
    return 'c1.' + Buffer.concat([body, mac(position)]).toString('base64url');
  };
  const decodeCursor = value => {
    if (value === '0') return 0;
    if (/^[1-9][0-9]{0,15}$/.test(value)) return Number(value); // a bare event id
    if (!value.startsWith('c1.')) return null;
    const raw = Buffer.from(value.slice(3), 'base64url');
    if (raw.length !== 20 || raw.toString('base64url') !== value.slice(3)) return null;
    const position = Number(raw.readBigUInt64BE(0));
    return crypto.timingSafeEqual(raw.subarray(8), mac(position)) ? position : null;
  };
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
  // Print the fixture view once for both the source and the write fence.
  // Its bytes depend on visible content, independently of the integer rev.
  const source = doc => '<paper>' + JSON.stringify([doc._id, doc.title, doc.blocks]).replaceAll('&', '&amp;').replaceAll('<', '&lt;') + '</paper>';
  const fingerprint = doc => crypto.createHash('sha256').update(source(doc)).digest('hex');
  const api = {
    fingerprint,
    url: null, token, workspace, project, dataset, requests, uploads, media, mediaSent, mediaBytesServed: 0,
    // A file already in this library, in this fake's own workspace and project. Its address is flat unless `scoped`.
    putMedia(path, bytes, mime = 'image/png', { scoped = false } = {}) {
      media.set(path, { bytes: Buffer.from(bytes), mime, sha1: crypto.createHash('sha1').update(bytes).digest('hex'), sourceId: null, workspace, project, dataset });
      return `${api.url}${scoped ? `/w/${workspace}/p/${project}` : ''}/media/files/${path}`;
    },
    // A file kept in object storage: GET answers 302 to `location`.
    redirectMedia(path, location) { media.set(path, { bytes: Buffer.alloc(0), mime: 'image/png', sha1: null, sourceId: null, workspace, project, dataset, redirect: location }); return `${api.url}/media/files/${path}`; },
    // Serve `size` bytes of a picture without a length, as a chunked answer.
    streamMedia(path, size, mime = 'image/png') { media.set(path, { bytes: Buffer.alloc(0), mime, sha1: null, sourceId: null, workspace, project, dataset, stream: size }); return `${api.url}/media/files/${path}`; },
    // Answer `status` with a `size`-byte body for this file.
    failMedia(path, status, size) { media.set(path, { bytes: Buffer.alloc(0), mime: 'text/plain', sha1: null, sourceId: null, workspace, project, dataset, fail: { status, size } }); return `${api.url}/media/files/${path}`; },
    forbidMedia(path) { forbidden.add(path); },
    allowMedia(path) { forbidden.delete(path); },
    onMediaRead: null,
    put(type, id, fields, opts = {}) {
      const existing = docs.get(key(type, id));
      // As Barkpark does on every write: `body` and `preview` are derived from the blocks and title.
      const derived = derive && Array.isArray(fields.blocks) ? { body: { blocks: structuredClone(fields.blocks), html: fields.blocks.map(b => `<p>${b?.text ?? ''}</p>`).join('') }, preview: { title: fields.title ?? null, type } } : {};
      // As Barkpark main (lifecycle.ex `merge_published_content`, writer.ex `prepare_paper`): every paper write moves its
      // integer rev. `sameNumber`: a write that gives a new `_rev` and leaves the number, as a patch did before barkpark#37337.
      const paperRev = type === 'paper' && !opts.draftCreate ? { rev: !Number.isInteger(existing?.rev) ? 1 : existing.rev + (opts.sameNumber ? 0 : 1) } : {};
      docs.set(key(type, id), { ...fields, ...derived, ...paperRev, _id: id, _type: type, _rev: mintRev(), _updatedAt: new Date().toISOString() });
      if (opts.silent) return null;
      return record(type, id, existing ? 'update' : 'create', opts);
    },
    setPaperRev(id, rev) { docs.get(key('paper', id)).rev = rev; },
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
    lastCursor: () => encodeCursor(nextId - 1),
    // A cursor this fake minted for an event id (tests compare cursors the server sent).
    cursorAt: id => encodeCursor(id),
    // As a server whose secret_key_base changed: every cursor it handed out is now refused.
    rotateCursorKey() { cursorKey = crypto.randomBytes(32); },
  };

  function changes(since, limit) {
    const after = events.filter(e => e.id > since);
    // A pending event holds back itself and every newer event until it commits.
    const pending = after.findIndex(e => !e.committed);
    const settled = pending < 0 ? after : after.slice(0, pending);
    const scanned = settled.slice(0, limit);
    const remaining = settled.length - scanned.length;
    const last = new Map();
    for (const e of scanned) { last.delete(key(e.type, e.doc_id)); last.set(key(e.type, e.doc_id), e); }
    const out = [];
    for (const [k, e] of last) {
      const present = docs.has(k);
      if (hiddenDocs.has(k) && present) continue;
      if (!present && hiddenTombstones.has(k)) continue;
      out.push({ doc_id: e.doc_id, type: e.type, project_id: projectId, mutation: e.mutation, rev: e.rev, previous_rev: e.previous_rev, deleted: !present, cursor: encodeCursor(e.id), event_id: String(e.id), timestamp: e.inserted_at, position: e.id });
    }
    // Feed order; the position is this fake's own and stays off the wire.
    out.sort((a, b) => a.position - b.position);
    for (const change of out) delete change.position;
    const cursor = scanned.length ? scanned[scanned.length - 1].id : since;
    return { changes: out, count: out.length, limit, since: encodeCursor(since), cursor: encodeCursor(cursor), has_more: remaining > 0 };
  }

  const server = http.createServer(async (req, res) => {
    if (unreachable) return req.socket.destroy();
    const url = new URL(req.url, 'http://x');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks);
    const mediaFile = url.pathname.match(/^(?:\/w\/([^/]+)\/p\/([^/]+))?\/media\/files\/(.+)$/);
    const mediaUpload = url.pathname === '/media/upload' ? { route: 'plain' } : (m => m && { route: 'v1', workspace: m[1] ?? null, project: m[2] ?? null, dataset: decodeURIComponent(m[3]) })(url.pathname.match(/^(?:\/w\/([^/]+)\/p\/([^/]+))?\/v1\/media\/([^/]+)\/upload$/));
    const isMedia = Boolean(mediaFile || mediaUpload);
    const body = isMedia ? '' : raw.toString('utf8');
    requests.push({ method: req.method, path: url.pathname, search: url.search, body: body ? JSON.parse(body) : null, idempotencyKey: req.headers['idempotency-key'] ?? null });
    const send = (status, data) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
    if (refuse && (!refuse.match || refuse.match.test(url.pathname)) && refuse.after-- <= 0) { const r = refuse; refuse = null; return send(r.status, { error: { code: r.code, reason: r.code, message: 'refused' } }); }
    if (req.headers.authorization !== 'Bearer ' + token) return send(401, { error: { code: 'unauthorized' } });
    let m;
    if (req.method === 'GET' && (m = url.pathname.match(/^\/w\/([^/]+)\/p\/([^/]+)\/papers\/([^/]+)\/source$/))) {
      if (m[1] !== workspace || m[2] !== project) return send(403, {});
      const doc = docs.get(key('paper', decodeURIComponent(m[3])));
      if (!doc || url.searchParams.get('format') !== 'bpml' || url.searchParams.get('dataset') !== dataset) return send(404, {});
      if (imagePaper(doc)) return send(422, { error: { code: 'bpml_unprintable' } });
      if (doc._id.startsWith('drafts.') && !['raw', 'drafts'].includes(url.searchParams.get('perspective'))) return send(404, {});
      if (!Array.isArray(doc.blocks)) return send(422, { error: { code: 'bpml_unavailable' } });
      res.writeHead(200, { 'x-paper-rev': String(doc.rev ?? 0), ...(!api.omitView && { 'x-bpml-view': fingerprint(doc) }) });
      return res.end(source(doc));
    }
    if (req.method === 'GET' && mediaFile) {
      const [, ws, proj, rawPath] = mediaFile;
      const filePath = decodeURIComponent(rawPath);
      const file = media.get(filePath);
      // The scoped serve route finds a file only in its own workspace and project.
      if (!file || (ws && (ws !== file.workspace || proj !== file.project))) return send(404, { error: { code: 'not_found' } });
      if (forbidden.has(filePath)) return send(403, { error: { code: 'forbidden', message: 'original access is restricted for this asset' } });
      if (file.redirect) { res.writeHead(302, { location: file.redirect, 'cache-control': 'private, max-age=0, must-revalidate' }); return res.end(); }
      const stored = file.bytes;
      if (api.onMediaRead) await api.onMediaRead(filePath);
      // A large answer is written in chunks and stops when the reader goes away; `mediaSent` keeps what got out.
      const pour = async (status, headers, size, chunk) => {
        res.writeHead(status, headers);
        let sent = 0;
        mediaSent.set(filePath, 0);
        while (sent < size && !res.destroyed) {
          const piece = chunk.subarray(0, Math.min(chunk.length, size - sent));
          const more = res.write(piece);
          sent += piece.length;
          api.mediaBytesServed += piece.length;
          mediaSent.set(filePath, sent);
          if (!more) await new Promise(resolve => { res.once('drain', resolve); res.once('close', resolve); });
        }
        res.end();
      };
      if (file.fail) return pour(file.fail.status, { 'content-type': 'text/plain' }, file.fail.size, Buffer.alloc(64 * 1024, 'x'));
      if (file.stream) return pour(200, { 'content-type': file.mime }, file.stream, Buffer.alloc(64 * 1024, 7));
      mediaSent.set(filePath, stored.length);
      api.mediaBytesServed += stored.length;
      res.writeHead(200, { 'content-type': file.mime, 'content-length': stored.length });
      return res.end(stored);
    }
    if (req.method === 'POST' && mediaUpload) {
      const form = await new Response(raw, { headers: { 'content-type': req.headers['content-type'] || '' } }).formData().catch(() => null);
      const file = form?.get('file');
      if (!file || typeof file === 'string') return send(400, { error: { code: 'malformed', message: "missing 'file' field in multipart upload" } });
      const bytes = Buffer.from(await file.arrayBuffer());
      const fields = Object.fromEntries([...form.entries()].filter(([name]) => name !== 'file'));
      const plain = mediaUpload.route === 'plain';
      // Flat routes land in the Default workspace and project (AssignDefaultScope).
      const where = plain ? { workspace: 'default', project: 'default', dataset: String(form.get('dataset') || 'production') } : { workspace: mediaUpload.workspace ?? 'default', project: mediaUpload.project ?? 'default', dataset: mediaUpload.dataset };
      if (!plain && mediaUpload.workspace && (mediaUpload.workspace !== workspace || mediaUpload.project !== project)) return send(404, { error: { code: 'not_found' } });
      const sourceId = plain ? null : (typeof fields.sourceId === 'string' && fields.sourceId.trim() ? fields.sourceId : null);
      uploads.push({ route: url.pathname, ...where, name: file.name, mime: file.type, sourceId, fields, bytes });
      if (sourceId && !SOURCE_ID.test(sourceId)) return send(422, { error: { code: 'validation_failed', message: 'sourceId has invalid format', details: { sourceId: ['has invalid format'] } } });
      const hash = crypto.createHash('sha1').update(bytes).digest('hex');
      const prefix = !plain && mediaUpload.workspace ? `/w/${mediaUpload.workspace}/p/${mediaUpload.project}` : '';
      const render = (filePath, f) => ({ id: 'mf-' + filePath, mediaFileId: 'mf-' + filePath, dataset: f.dataset, path: filePath, url: `${prefix}/media/files/${filePath}`, originalUrl: `${prefix}/media/files/${filePath}`, mimeType: f.mime, size: f.bytes.length });
      // v1: dedupe is always on, by sourceId or by bytes, within the workspace, project and dataset (the row, not its bytes). The plain route never dedupes.
      const found = plain ? null : [...media.entries()].find(([, f]) => f.workspace === where.workspace && f.project === where.project && f.dataset === where.dataset && ((sourceId && f.sourceId === sourceId) || f.sha1 === hash));
      if (found) return send(200, { result: render(found[0], found[1]), existing: true });
      const filePath = `${media.size + 1}-${String(file.name || 'file').replace(/[^\w.-]+/g, '_')}`;
      media.set(filePath, { bytes, mime: file.type || 'application/octet-stream', sha1: hash, sourceId, ...where });
      return send(201, plain ? { url: `/media/files/${filePath}`, assetDocId: 'image-' + filePath } : { result: render(filePath, media.get(filePath)) });
    }
    if (req.method === 'POST' && (m = url.pathname.match(/^\/v1\/plugins\/bulldocs\/papers\/([^/]+)\/(create|ops)$/))) return bulldocs(decodeURIComponent(m[1]), m[2], JSON.parse(body || '{}'), (status, data) => { if (dropReply && status < 300) { dropReply = false; return req.socket.destroy(); } send(status, data); });
    // The desktop adapter also checks the flat /ops row's opaque revision.
    if (req.method === 'GET' && (m = url.pathname.match(/^\/v1\/data\/doc\/([^/]+)\/paper\/([^/]+)$/))) {
      const k = key('paper', decodeURIComponent(m[2]));
      if (m[1] !== dataset || !docs.has(k) || hiddenDocs.has(k)) return send(404, {});
      return send(200, { result: docs.get(k) });
    }
    // The flat /v1 tag reads and mutations land in the token's own workspace and project.
    const flat = url.pathname.match(/^\/v1\/data\/(mutate\/[^/]+|doc\/[^/]+\/tag\/[^/]+)$/);
    const scoped = flat ? [null, workspace, project, 'v1', flat[1]] : url.pathname.match(/^\/w\/([^/]+)\/p\/([^/]+)\/(v[^/]+)\/data\/(.*)$/);
    if (!scoped) return send(404, { error: { code: 'not_found' } });
    const [, ws, proj, version, rest] = scoped;
    if (ws !== workspace || proj !== project) return send(404, { error: { code: 'not_found' } });
    if (req.method === 'GET' && version === 'v1' && (m = rest.match(/^changes\/([^/]+)$/))) {
      if (decodeURIComponent(m[1]) !== dataset) return send(403, { error: { code: 'forbidden', reason: 'dataset_not_bound' } });
      const since = url.searchParams.get('since') ?? '0', limit = url.searchParams.get('limit') ?? '100';
      const position = decodeCursor(since);
      if (position === null) return send(400, { error: { code: 'malformed', details: { parameter: 'since', expected: 'cursor' } } });
      if (!/^\d+$/.test(limit)) return send(400, { error: { code: 'malformed', details: { parameter: 'limit' } } });
      return send(200, changes(position, Math.max(1, Math.min(200, Number(limit)))));
    }
    if (req.method === 'GET' && version === 'v1' && (m = rest.match(/^doc\/([^/]+)\/([^/]+)\/([^/]+)$/))) {
      const type = decodeURIComponent(m[2]), id = decodeURIComponent(m[3]);
      const k = key(type, id);
      let doc = docs.get(k);
      // raw prefers the exact id, else the draft twin.
      if (!doc && !id.startsWith('drafts.')) doc = docs.get(key(type, 'drafts.' + id));
      if (!doc || hiddenDocs.has(k)) return send(404, { error: { code: 'not_found' } });
      if (type === 'paper' && m[1] === dataset && url.search === '?perspective=raw&bpmlView=blocks' && Array.isArray(doc.blocks) &&
          (api.blockProof || imagePaper(doc))) {
        res.setHeader('x-paper-rev', String(doc.rev ?? 0));
        res.setHeader('x-bpml-view', blockView(doc));
        return send(200, { result: { ...doc, blocks: doc.blocks.map(viewed) } });
      }
      return send(200, doc);
    }
    if (req.method === 'GET' && version === 'v1' && (m = rest.match(/^query\/([^/]+)\/([^/]+)$/))) {
      // The raw revision listing also includes exact draft ids.
      const raw = url.searchParams.get('perspective') === 'raw';
      const type = decodeURIComponent(m[2]), offset = Number(url.searchParams.get('offset') ?? 0), limit = Number(url.searchParams.get('limit') ?? 100);
      const rows = [...docs.entries()].filter(([k, d]) => d._type === type && (raw || !d._id.startsWith('drafts.')) && !hiddenDocs.has(k)).map(([, d]) => ({ _id: d._id, _type: d._type, _rev: d._rev }));
      const documents = rows.slice(offset, offset + limit);
      return send(200, { result: { documents, count: documents.length, offset, limit, total: rows.length, hasMore: offset + documents.length < rows.length } });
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
    if (req.method === 'POST' && version === 'v1' && (m = rest.match(/^mutate\/([^/]+)$/))) {
      // Draft-first: create and createOrReplace write drafts.<id>; publish folds the draft into <id>.
      const batch = JSON.parse(body || '{}').mutations || [];
      // Checked as a whole first: a refused mutation leaves nothing of the batch behind.
      const drafts = new Map();
      const hasDraft = (type, id) => drafts.get(key(type, id)) ?? docs.has(key(type, 'drafts.' + id));
      for (const mutation of batch) {
        const written = mutation.create ?? mutation.createOrReplace;
        if (written) {
          if (refusedWrites.has(written._id)) { const r = refusedWrites.get(written._id); return send(r.status, { error: { code: r.code, message: 'refused' } }); }
          if (mutation.create && hasDraft(written._type, written._id)) return send(409, { error: { code: 'conflict', message: 'document already exists' } });
          drafts.set(key(written._type, written._id), true);
        } else if (mutation.publish) {
          const { id, type } = mutation.publish;
          if (!hasDraft(type, id)) return send(404, { error: { code: 'not_found' } });
          const birth = batch.length === 2 && batch[0].create?._id === id && batch[0].create._type === type && mutation === batch[1] && !docs.has(key(type, id));
          if (approval && !birth) return send(428, { error: { code: 'publish_approval_required', message: 'Review the full document and confirm publication.' } });
          drafts.set(key(type, id), false);
        } else return send(400, { error: { code: 'malformed' } });
      }
      for (const mutation of batch) {
        const written = mutation.create ?? mutation.createOrReplace;
        if (written) { const { _id, _type, ...fields } = written; api.put(_type, 'drafts.' + _id, fields); }
        else {
          const { id, type } = mutation.publish, draft = docs.get(key(type, 'drafts.' + id));
          docs.delete(key(type, 'drafts.' + id)); record(type, 'drafts.' + id, 'delete');
          const { _id, _type, _rev, _updatedAt, ...fields } = draft;
          api.put(type, id, fields);
        }
        api.writes++;
      }
      return send(200, { results: [] });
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
        const written = mutation.createOrReplace ?? mutation.create;
        const draftCreate = mutation.create?._type === 'paper' && mutation.create._id?.startsWith('drafts.');
        if (written && !String(written._id).startsWith('drafts.') && (written._type === 'paper' || written._type === 'tag')) return send(422, { error: { code: 'validation_failed', message: `createOrReplace with publish: true is not supported for type "${written._type}"` } });
        if (mutation.createOrReplace) {
          const doc = mutation.createOrReplace;
          if (twin(doc._type, doc._id)) return send(409, { error: { code: 'conflict', message: 'draft twin exists' } });
          api.put(doc._type, doc._id, doc);
          done(doc._id, 'update');
        } else if (mutation.create) {
          const doc = mutation.create;
          if (find(doc._id) || twin(doc._type, doc._id)) return send(409, { error: { code: 'conflict', message: 'document exists' } });
          api.put(doc._type, doc._id, doc, { draftCreate });
          done(doc._id, 'create');
        } else if (mutation.patch) {
          const { id, ifRevisionID, set = {}, unset = [] } = mutation.patch;
          const doc = find(id);
          if (!doc) return send(404, { error: { code: 'not_found' } });
          if (twin(doc._type, id)) return send(409, { error: { code: 'conflict', message: 'draft twin exists' } });
          if (stale(doc, ifRevisionID)) return;
          const next = { ...doc, ...set };
          for (const field of unset) delete next[field];
          if (doc._type === 'paper' && !id.startsWith('drafts.')) {
            // As on the e2e pin, a paper patch runs the publish wall; this fake also refuses a derived field.
            const derivedSent = PAPER_DERIVED.filter(field => field in set || unset.includes(field));
            if (derivedSent.length) return send(422, { error: { code: 'derived_field', details: { fields: derivedSent } } });
            if (typeof next.description !== 'string' || next.description.trim().length < 20 || !Array.isArray(next.tags) || !next.tags.length) return send(422, { error: { code: 'label_spine' } });
            const unknown = next.tags.map(t => t?.tag).filter(tag => !docs.has(key('tag', tag)));
            if (unknown.length) return send(422, { error: { code: 'unknown_tag', details: { unknown } } });
            for (const field of PAPER_DERIVED) delete next[field];
          }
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
  // Bulldocs paper writes, flat (the token's seat names the scope).
  function bulldocs(slug, action, payload, send) {
    if (payload.dataset !== undefined && payload.dataset !== dataset) return send(404, { error: { code: 'not_found' } });
    if (refusedWrites.has(slug)) { const r = refusedWrites.get(slug); return send(r.status, { error: { code: r.code, message: 'refused' } }); }
    const doc = docs.get(key('paper', slug));
    if (action === 'create') {
      if (doc || docs.has(key('paper', 'drafts.' + slug))) return send(409, { error: { code: 'paper_exists' } });
      if (!Array.isArray(payload.blocks)) return send(400, { error: { code: 'malformed' } });
      const unknown = (payload.tags || []).map(t => t?.tag).filter(tag => !docs.has(key('tag', tag)));
      if (unknown.length) return send(422, { error: { code: 'unknown_tag', details: { unknown } } });
      const { dataset: _d, ...fields } = payload;
      api.put('paper', slug, fields);
      api.writes++;
      return send(201, { ok: true, slug, rev: '1' });
    }
    if (!doc) return send(404, { error: { code: 'not_found', message: `no paper for slug ${slug}` } });
    const rev = doc.rev ?? 0;
    const native = payload.bpmlView === blockView(doc) && payload.ifRev === rev;
    if (payload.ifRev !== rev || (!native && (imagePaper(doc) || payload.bpmlView !== fingerprint(doc)))) return send(412, { error: { code: 'precondition_failed' } });
    let blocks = structuredClone(doc.blocks || []);
    const at = id => blocks.findIndex(b => b?.id === id);
    for (const op of payload.ops || []) {
      if (op.op === 'remove-block') { if (at(op.id) >= 0) blocks.splice(at(op.id), 1); }
      else if (op.op === 'replace-block') { if (at(op.id) < 0) return send(422, { error: { code: 'block_not_found' } }); blocks[at(op.id)] = op.block; }
      else if (op.op === 'append-block') blocks.push(op.block);
      else if (op.op === 'insert-after') {
        if (at(op.afterId) < 0) return send(422, { error: { code: 'block_not_found' } });
        blocks.splice(at(op.afterId) + 1, 0, op.block);
      } else if (op.op === 'patch-block') {
        if (at(op.id) < 0) return send(422, { error: { code: 'block_not_found' } });
        Object.assign(blocks[at(op.id)], op.patch);
      } else if (op.op === 'move-block') {
        if (at(op.id) < 0 || op.after === op.id) continue;
        if (op.after != null && at(op.after) < 0) return send(422, { error: { code: 'block_not_found' } });
        const [moved] = blocks.splice(at(op.id), 1);
        blocks.splice(op.after == null ? 0 : at(op.after) + 1, 0, moved);
      } else return send(422, { error: { code: 'malformed_op' } });
    }
    // A block is changed only when the proof view held all of it.
    if (native && (doc.blocks || []).some(b => Object.keys(viewed(b)).length < Object.keys(b).length &&
        JSON.stringify(blocks.filter(x => x?.id === b.id)) !== JSON.stringify([b]))) return send(422, { error: { code: 'bpml_unshown' } });
    // With the proof of the text, the result must be something the text can spell.
    if (api.blockProof && payload.bpmlView && !native && imagePaper({ blocks })) return send(422, { error: { code: 'bpml_unprintable' } });
    if (!(payload.ops || []).length) return send(200, { ok: true, slug, rev, op_count: 0 });
    const { _id, _type, _rev, _updatedAt, body: _b, preview: _p, ...fields } = doc;
    // As on barkpark#36456: a block op bumps the revs but records no event (no feed entry, no history).
    api.put('paper', slug, { ...fields, blocks }, { silent: true });
    api.writes++;
    return send(200, { ok: true, slug, rev: rev + 1, op_count: payload.ops.length,
      bpmlView: native && !api.nullView ? blockView(api.get('paper', slug)) : null });
  }

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  api.url = `http://127.0.0.1:${server.address().port}`;
  api.close = () => new Promise(resolve => { server.closeAllConnections?.(); server.close(() => resolve()); });
  return api;
}
