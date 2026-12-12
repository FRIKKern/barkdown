// P4 A4 (#7): pictures travel with cloud sync.
//
// A picture block holds an address. On this computer that is the profile's own
// runtime, `http://127.0.0.1:<port>/media/files/...`, which no other computer can
// reach. In the cloud it must be the cloud's own media address,
// `<cloud server>/w/<ws>/p/<project>/media/files/...`. This module stands between
// sync and the local runtime, so sync reads and writes cloud addresses only:
//
// - Reading a local note (`getDocument`) uploads each local picture it names to
//   the cloud and gives the note back with the cloud address. The push reads a
//   note before it writes it, so a picture is in the cloud before the note that
//   shows it.
// - Writing a note here (`write`) fetches each cloud picture it names into the
//   local runtime's own library and writes the note with the local address. The
//   fetch comes first; then the note here is read again, and if it changed since
//   the caller checked it (`ifLocalRev`), nothing is written (`sync_local_moved`):
//   a note saved while its picture downloads is never overwritten.
// - Uploads use Barkpark's v1 media upload: multipart `file` and
//   `sourceId=barkdown-sha1:<sha1>`. Dedupe is always on there, so the same bytes
//   are one file however often they are sent. The cloud upload names the
//   workspace and project sync is set to (`/w/<ws>/p/<proj>/v1/media/<dataset>/upload`),
//   so the picture lands beside its note; the flat route would put it in the
//   Default project. The local runtime keeps flat `/media/files/...` addresses,
//   as its editor uploads do (media-origins.js redirects them after a move).
// - A media answer is streamed into a temporary file and hashed on the way, never
//   held whole in memory: over the size limit, or not a picture, it is refused
//   as it arrives. Error bodies are not read.
// - Both sides of every picture are remembered in the profile's sync state (by
//   path, never by port: the runtime's port changes), and which cloud file each
//   note showed. A remembered picture is checked once per run (its bytes here
//   still exist and still match), so a changed or deleted file here is sent or
//   fetched again, and a note keeps its own cloud file even when another note's
//   file has the same bytes.
// - A picture that can't be read here, or that the other side won't take, forbids
//   (403) or no longer has, is skipped and reported, and the run goes on. A note
//   never takes a local address to the cloud: it keeps the cloud picture it
//   showed before, or the block goes up with an empty address. Only an
//   unreachable cloud, 5xx or a refused token (401) stops the run (sync-run.js).
// - Notes with a skipped picture stay in the state (`missing`) until the picture
//   arrives: every run reports them and tries them again (`retryPictures`,
//   `retryKeys`), not only when the note changes.
// - The base copies, conflict records and comparisons all hold cloud addresses,
//   so a picture is never an edit by itself.
// The token is sent only to the server it belongs to and never appears in a
// report: reports carry document ids, a reason and an HTTP status only.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { stateName, internals } = require('./sync-pull');
const { isObject, fail } = internals;

const VERSION = 2;
const MAX_BYTES = 50 * 1024 * 1024;
// An upload's JSON answer; anything longer is not one.
const MAX_ANSWER_BYTES = 1024 * 1024;
const SLUG = '[A-Za-z0-9][A-Za-z0-9_-]*';
// A file in a Barkpark media library, flat or under a workspace and project.
const MEDIA_PATH = new RegExp(`^(?:/w/${SLUG}/p/${SLUG})?/media/files/[^?#]+$`);
const LOOPBACK = new Set(['127.0.0.1', 'localhost']);
const PICTURE_TYPE = /^image\/[a-z0-9.+-]+$/;
// Barkpark's source id: [A-Za-z0-9][A-Za-z0-9._:-]{0,199} (MediaFile.valid_source_id?/1). The bytes name the picture on every computer.
const sourceIdOf = hash => `barkdown-sha1:${hash}`;
const enc = encodeURIComponent;

function mediaName(profileId, scope) {
  return stateName(profileId, scope).replace(/^sync\/pull\//, 'sync/media/');
}

function parse(value) { try { return new URL(value); } catch { return null; } }
// The path of a picture in this computer's library, or null.
function localPath(src) {
  const url = typeof src === 'string' ? parse(src) : null;
  return url && url.protocol === 'http:' && LOOPBACK.has(url.hostname) && url.port && MEDIA_PATH.test(url.pathname) && !url.search ? url.pathname : null;
}
// A picture in the cloud's library (by its address), or null.
function cloudRef(src, server) {
  const url = typeof src === 'string' ? parse(src) : null;
  return url && url.origin === parse(server)?.origin && MEDIA_PATH.test(url.pathname) && !url.search ? url.origin + url.pathname : null;
}

// Every picture address in a document's own fields: blocks of type `image`, and
// any nested `{ type: 'image', src }` (a callout's media). Derived renderings are
// strings and are left alone; the server derives them again on write.
async function mapPictures(value, fn) {
  if (Array.isArray(value)) { const out = []; for (const item of value) out.push(await mapPictures(item, fn)); return out; }
  if (!isObject(value)) return value;
  const out = {};
  for (const [key, item] of Object.entries(value)) out[key] = await mapPictures(item, fn);
  if (out.type === 'image' && typeof out.src === 'string' && out.src) out.src = await fn(out.src);
  return out;
}
async function mapDocument(doc, fn) {
  if (!isObject(doc)) return doc;
  const out = {};
  for (const [key, value] of Object.entries(doc)) out[key] = key.startsWith('_') ? value : await mapPictures(value, fn);
  return out;
}

// Stops the run: the other side is out of reach, failing, or refuses this token.
// A 403 is about one file (Barkpark's per-file access check), so it skips that picture only.
const stopsRun = error => error?.code === 'sync_transport' || (error?.code === 'sync_http' && (error.status === 401 || error.status >= 500));

// An answer's body is let go unread.
function discard(response) { try { response.body?.cancel().catch(() => {}); } catch {} }

// Reads a body in pieces, at most `limit` bytes; false when there was more (the rest is never read).
async function readBody(response, limit, onChunk) {
  const reader = response.body?.getReader();
  if (!reader) return true;
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return true;
      total += value.byteLength;
      if (total > limit) { reader.cancel().catch(() => {}); return false; }
      await onChunk(value);
    }
  } catch (error) {
    reader.cancel().catch(() => {});
    if (String(error?.code || '').startsWith('sync_')) throw error;
    fail('transport', 'Barkpark could not be reached', { cause: error?.name });
  }
}

async function readAnswer(response) {
  const chunks = [];
  const whole = await readBody(response, MAX_ANSWER_BYTES, chunk => { chunks.push(Buffer.from(chunk)); });
  if (!whole) return null;
  try { const text = Buffer.concat(chunks).toString('utf8'); return text ? JSON.parse(text) : null; } catch { return null; }
}

// The upload's answer (v1: `{ result: { url, path, ... } }`): the file's path in that library.
function uploadedPath(data, origin, filesPrefix) {
  const d = isObject(data?.result) ? data.result : data;
  for (const raw of [d?.url, d?.originalUrl]) {
    if (typeof raw !== 'string' || !raw) continue;
    let url = null;
    try { url = new URL(raw, origin + '/'); } catch {}
    if (url && url.origin === origin && MEDIA_PATH.test(url.pathname) && !url.search) return url.pathname;
  }
  // A signed or CDN address: the stored path names the same file here.
  if (typeof d?.path === 'string' && /^[A-Za-z0-9_./-]+$/.test(d.path) && !d.path.split('/').some(part => !part || part === '.' || part === '..')) return `${filesPrefix}/media/files/${d.path}`;
  fail('invalid_response', 'The media upload returned no file in this library');
}

// Media requests against one Barkpark: read a file's bytes into a temporary file, upload one.
// `uploadRoute` is the v1 upload this library takes pictures through.
function mediaClient({ server, token, uploadRoute, maxBytes = MAX_BYTES }, fetchImpl, before = async () => {}) {
  const origin = parse(server).origin;
  const filesPrefix = (String(uploadRoute).match(/^(\/w\/[^/]+\/p\/[^/]+)\//) || [])[1] || '';
  const request = async (url, init) => {
    try { return await fetchImpl(url, init); } catch (error) { fail('transport', 'Barkpark could not be reached', { cause: error?.name }); }
  };
  return {
    origin,
    // `{ file, sha1, size, mime, dispose }`: the bytes are on disk, hashed on the way in.
    async read(pathname) {
      await before();
      const response = await request(origin + pathname, { method: 'GET', redirect: 'error', headers: { authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(60000) });
      if (!response.ok) { discard(response); fail('http', `Barkpark answered ${response.status}`, { status: response.status }); }
      const mime = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (!PICTURE_TYPE.test(mime)) { discard(response); fail('media_type', 'The file is not a picture'); }
      if (Number(response.headers.get('content-length')) > maxBytes) { discard(response); fail('media_too_large', 'The picture is too large to sync'); }
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'barkdown-sync-media-'));
      const dispose = () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} };
      const file = path.join(dir, 'picture');
      const hash = crypto.createHash('sha1');
      let size = 0, whole;
      const handle = await fs.promises.open(file, 'w');
      try {
        whole = await readBody(response, maxBytes, async chunk => { hash.update(chunk); size += chunk.byteLength; await handle.write(chunk); });
      } catch (error) { await handle.close().catch(() => {}); dispose(); throw error; }
      await handle.close();
      if (!whole) { dispose(); fail('media_too_large', 'The picture is too large to sync'); }
      return { file, sha1: hash.digest('hex'), size, mime, dispose };
    },
    async upload({ file, mime, name, sourceId }) {
      await before();
      const form = new FormData();
      form.append('file', await fs.openAsBlob(file, { type: mime }), name);
      form.append('sourceId', sourceId);
      const response = await request(origin + uploadRoute, { method: 'POST', redirect: 'error', headers: { accept: 'application/json', authorization: 'Bearer ' + token }, body: form, signal: AbortSignal.timeout(120000) });
      const data = await readAnswer(response);
      if (!response.ok) {
        const code = isObject(data?.error) && typeof data.error.code === 'string' && /^[a-z_]+$/.test(data.error.code) ? data.error.code : null;
        fail('http', `Barkpark answered ${response.status}${code ? ' (' + code + ')' : ''}`, { status: response.status, serverCode: code });
      }
      return uploadedPath(data, origin, filesPrefix);
    },
  };
}

// The v1 upload routes: the cloud's in its workspace and project, the local runtime's flat.
const cloudUploadRoute = scope => `/w/${enc(scope.workspace)}/p/${enc(scope.project)}/v1/media/${enc(scope.dataset)}/upload`;
const localUploadRoute = scope => `/v1/media/${enc(scope.dataset)}/upload`;

const docKey = doc => JSON.stringify([doc._type, doc._id]);
const fresh = () => ({ version: VERSION, local: {}, cloud: {}, docs: {}, missing: {} });

// The local runtime as sync sees it, with pictures in cloud addresses. `local`
// is a local target (sync-pull.js), `cloud` a cloud target (sync-push.js); each
// carries `media` (its mediaClient) and `scope`. `report` collects what was moved and skipped.
function withMedia(local, cloud, { store, profileId, report = newReport() }) {
  if (!local?.media || !cloud?.media) return local;
  const name = mediaName(profileId, cloud.scope);
  const load = () => {
    const saved = store.readJson(name, null);
    if (!isObject(saved) || !isObject(saved.local) || !isObject(saved.cloud)) return fresh();
    if (saved.version === VERSION && isObject(saved.docs) && isObject(saved.missing)) return saved;
    // Version 1 kept both sides only; every entry is checked again before it is used.
    if (saved.version === 1) return { ...fresh(), local: saved.local, cloud: saved.cloud };
    return fresh();
  };
  let state = null;
  const ready = () => (state ??= load(), publishMissing(), state);
  const save = () => { store.writeJson(name, state); publishMissing(); };
  function publishMissing() {
    report.missing = Object.values(state?.missing || {}).flatMap(m => ['down', 'up'].filter(d => m[d]).map(direction => ({ type: m.type, docId: m.docId, direction, ...m[direction] })));
  }
  const remember = (pathname, ref, hash) => {
    state.local[pathname] = { ref, sha1: hash };
    state.cloud[ref] = { path: pathname, sha1: hash };
  };
  const byHash = (side, hash) => Object.entries(state[side]).filter(([, entry]) => entry.sha1 === hash).map(([key]) => key);
  const docState = doc => (state.docs[docKey(doc)] ??= { pins: {}, foreign: [] });
  // Which cloud file this note shows for a picture here: kept per note, so two cloud
  // files with the same bytes (one file here) stay each note's own.
  const pin = (doc, pathname, ref) => {
    const entry = docState(doc);
    if (entry.pins[pathname] !== ref) { entry.pins[pathname] = ref; save(); }
    return ref;
  };

  // Each run reads a remembered file here once: `{ sha1 }`, or `{ error }` when it can't be read.
  const checked = new Map();
  async function readHere(pathname) {
    if (checked.has(pathname)) return checked.get(pathname);
    let file = null;
    try { file = await local.media.read(pathname); } catch (error) {
      if (error?.code === 'sync_transport' || error?.code === 'sync_target_owner' || stopsRun(error)) throw localSide(error);
      checked.set(pathname, { sha1: null, error });
      return checked.get(pathname);
    }
    file.dispose();
    checked.set(pathname, { sha1: file.sha1 });
    return checked.get(pathname);
  }
  const hashHere = async pathname => (await readHere(pathname)).sha1;

  // Pictures that failed in this run are not tried again for every note that names them.
  const failed = new Map();
  const reasonOf = error => error?.code === 'sync_media_too_large' ? 'too_large' : error?.code === 'sync_media_type' ? 'not_image' : error?.status === 404 ? 'missing' : error?.status ? 'refused' : 'unreadable';
  const skip = (doc, direction, src, error, pass) => {
    const entry = { reason: reasonOf(error), ...(error?.status ? { status: error.status } : {}) };
    failed.set(direction + '\u0000' + src, entry);
    note(doc, direction, entry, pass);
  };
  const skippedBefore = (doc, direction, src, pass) => {
    const entry = failed.get(direction + '\u0000' + src);
    if (entry) note(doc, direction, entry, pass);
    return Boolean(entry);
  };
  // Once per note and reason: sync reads a note more than once in a run.
  const noted = new Set();
  const note = (doc, direction, entry, pass) => {
    pass.skipped = true;
    const key = JSON.stringify([doc._type, doc._id, direction, entry.reason, entry.status ?? null]);
    if (!noted.has(key)) { noted.add(key); report.skipped.push({ type: doc._type, docId: doc._id, direction, ...entry }); }
    const missing = (state.missing[docKey(doc)] ??= { type: doc._type, docId: doc._id });
    if (JSON.stringify(missing[direction]) !== JSON.stringify(entry)) { missing[direction] = entry; save(); }
  };
  // A note whose pictures in this direction all crossed is no longer missing any.
  const settle = (doc, direction, pass) => {
    if (pass.skipped) return;
    const key = docKey(doc), missing = state?.missing[key];
    if (!missing?.[direction]) return;
    delete missing[direction];
    if (!missing.up && !missing.down) delete state.missing[key];
    save();
  };
  // A local runtime that is down is not the cloud being out of reach (sync-run.js).
  const localSide = error => { if (error && typeof error === 'object') error.side ??= 'local'; return error; };
  const fileName = (pathname, mime) => {
    const base = decodeURIComponent(pathname.split('/').pop() || '').replace(/[^\w.-]+/g, '_').slice(-120);
    return base || `picture.${(mime.split('/')[1] || 'bin').replace(/\W+/g, '')}`;
  };

  // A local picture, as the cloud holds it. Uploads it when the cloud lacks these bytes.
  // Never returns a local address: a picture that can't be sent keeps the cloud file the
  // note showed before, or goes up as an empty address.
  async function toCloud(doc, src, pass) {
    // A cloud address stays as it is, even for a cloud on this machine (a picture whose fetch was skipped).
    const pathname = cloudRef(src, cloud.media.origin) ? null : localPath(src);
    if (!pathname) return src;
    ready();
    // A loopback address the note came with from the cloud names another computer's library: never read here.
    if (state.docs[docKey(doc)]?.foreign.includes(src)) return src;
    const pinned = state.docs[docKey(doc)]?.pins[pathname] ?? null;
    const previous = pinned ?? state.local[pathname]?.ref ?? null;
    if (skippedBefore(doc, 'up', src, pass)) return previous ?? '';
    const { sha1: current, error: unreadable } = await readHere(pathname);
    if (unreadable) {
      // Gone or unreadable here: the cloud keeps the picture this note showed, or none.
      if (previous) return pin(doc, pathname, previous);
      skip(doc, 'up', src, unreadable, pass);
      return '';
    }
    if (pinned && state.cloud[pinned]?.sha1 === current) return pinned;
    const known = state.local[pathname];
    if (known && known.sha1 === current) return pin(doc, pathname, known.ref);
    const same = byHash('cloud', current)[0];
    if (same) { remember(pathname, same, current); save(); return pin(doc, pathname, same); }
    let file;
    try { file = await local.media.read(pathname); } catch (error) {
      if (error?.code === 'sync_transport' || error?.code === 'sync_target_owner' || stopsRun(error)) throw localSide(error);
      skip(doc, 'up', src, error, pass);
      return previous ?? '';
    }
    try {
      checked.set(pathname, { sha1: file.sha1 });
      let uploaded;
      try { uploaded = await cloud.media.upload({ file: file.file, mime: file.mime, name: fileName(pathname, file.mime), sourceId: sourceIdOf(file.sha1) }); } catch (error) {
        if (stopsRun(error) || error?.code === 'sync_invalid_response') throw error;
        skip(doc, 'up', src, error, pass);
        return previous ?? '';
      }
      const ref = cloud.media.origin + uploaded;
      report.uploaded++;
      remember(pathname, ref, file.sha1);
      save();
      return pin(doc, pathname, ref);
    } finally { file.dispose(); }
  }

  // A cloud picture, as this computer holds it. Fetches it into the local library when
  // the file here is missing or no longer holds its bytes. `fromCloud`: the note is the
  // cloud's, so a loopback address in it is another computer's (remembered, left alone).
  async function toLocal(doc, src, pass, { fromCloud = true } = {}) {
    const ref = cloudRef(src, cloud.media.origin);
    if (!ref) {
      if (fromCloud && localPath(src)) {
        ready();
        const entry = docState(doc);
        if (!entry.foreign.includes(src)) { entry.foreign.push(src); save(); }
      }
      return src;
    }
    ready();
    const known = state.cloud[ref];
    if (known && await hashHere(known.path) === known.sha1) { pin(doc, known.path, ref); return local.media.origin + known.path; }
    if (skippedBefore(doc, 'down', src, pass)) return src;
    let file;
    try { file = await cloud.media.read(new URL(ref).pathname); } catch (error) {
      if (stopsRun(error)) throw error;
      skip(doc, 'down', src, error, pass);
      return src;
    }
    try {
      for (const candidate of byHash('local', file.sha1)) {
        if (await hashHere(candidate) !== file.sha1) continue;
        remember(candidate, ref, file.sha1); save(); pin(doc, candidate, ref);
        return local.media.origin + candidate;
      }
      let pathname;
      try { pathname = await local.media.upload({ file: file.file, mime: file.mime, name: fileName(new URL(ref).pathname, file.mime), sourceId: sourceIdOf(file.sha1) }); } catch (error) {
        if (stopsRun(error) || error?.code === 'sync_invalid_response' || error?.code === 'sync_target_owner') throw localSide(error);
        skip(doc, 'down', src, error, pass);
        return src;
      }
      report.downloaded++;
      checked.set(pathname, { sha1: file.sha1 });
      remember(pathname, ref, file.sha1); save(); pin(doc, pathname, ref);
      return local.media.origin + pathname;
    } finally { file.dispose(); }
  }

  // The rev the note here has now; a write waits for it to be the one the caller checked.
  async function unmoved(type, id, ifLocalRev) {
    const now = await local.getDocument(type, id);
    if ((now?._rev ?? null) !== ifLocalRev) fail('local_moved', 'The note changed on this computer while its pictures were copied');
  }

  return {
    ...local,
    async getDocument(type, id) {
      const doc = await local.getDocument(type, id);
      if (!doc) return doc;
      const pass = { skipped: false };
      const out = await mapDocument(doc, src => toCloud(doc, src, pass));
      settle(doc, 'up', pass);
      return out;
    },
    // `ifLocalRev`: the rev of the note here (null: none) the caller checked before
    // writing. It is checked again after the pictures are fetched, right before the write.
    async write(doc, options = {}) {
      const { ifLocalRev, ...rest } = options;
      const pass = { skipped: false };
      const here = await mapDocument(doc, src => toLocal(doc, src, pass));
      settle(doc, 'down', pass);
      if (ifLocalRev !== undefined) await unmoved(doc._type, doc._id, ifLocalRev);
      return local.write(here, rest);
    },
    // Notes here still showing a cloud address for a picture that could not be fetched:
    // fetch again, and write the local address, fenced on the note's rev. Returns the notes written.
    async retryPictures() {
      ready();
      const written = [];
      for (const [key, missing] of Object.entries(state.missing)) {
        if (!missing.down) continue;
        const doc = await local.getDocument(missing.type, missing.docId);
        if (!doc) { delete missing.down; if (!missing.up) delete state.missing[key]; save(); continue; }
        const pass = { skipped: false };
        const here = await mapDocument(doc, src => toLocal(doc, src, pass, { fromCloud: false }));
        settle(doc, 'down', pass);
        if (JSON.stringify(here) === JSON.stringify(doc)) continue;
        try { await unmoved(doc._type, doc._id, doc._rev ?? null); } catch (error) { if (error?.code === 'sync_local_moved') continue; throw error; }
        await local.write(here);
        written.push({ type: doc._type, docId: doc._id });
      }
      return written;
    },
    // Notes whose pictures here could not be sent: the push offers them again (sync-push.js).
    retryKeys() {
      ready();
      return Object.values(state.missing).filter(m => m.up).map(m => ({ type: m.type, docId: m.docId }));
    },
    mediaReport: report,
  };
}

const newReport = () => ({ uploaded: 0, downloaded: 0, skipped: [], missing: [] });

module.exports = { withMedia, mediaClient, mediaName, localPath, cloudRef, sourceIdOf, newReport, cloudUploadRoute, localUploadRoute, MAX_BYTES };
