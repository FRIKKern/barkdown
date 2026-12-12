// P4 A4 (#7): pictures travel with cloud sync, add only.
//
// A picture block holds an address. On this computer that is the profile's own
// runtime, `http://127.0.0.1:<port>/media/files/...`, which no other computer can
// reach. In the cloud it must be the cloud's own media address,
// `<cloud server>/w/<ws>/p/<project>/media/files/...`. This module stands between
// sync and the local runtime, so sync reads and writes cloud addresses only.
//
// Sync only ever adds pictures. It never replaces, deletes or overwrites one:
// - A pair is remembered for each picture that crossed: its cloud address and its
//   path in this library (by path, never by port: the runtime's port changes).
// - Push (`getDocument`): a local picture with a pair goes up as its cloud address,
//   whatever its file here holds now; a changed file is a new picture block in the
//   editor, not sync's job. A local picture without a pair is new: it is uploaded
//   (Barkpark's v1 upload, `sourceId=barkdown-sha1:<sha1 of the bytes>`, hashed as it
//   is read) and paired. One that can't be uploaded keeps its local address in what
//   sync reads, and the push holds that note back for this run (`localPictures`,
//   sync-push.js); the next run tries again. No local address and no empty `src` ever
//   goes to the cloud.
// - Pull (`prepare`, then `write`): a cloud picture without a pair is fetched into this
//   library (the local runtime's own v1 upload, which adds a file or answers with the
//   one it has, never overwrites) and paired. `prepare` does that before the text
//   sync's own revision check (sync-pull.js), so the write after it is the text
//   sync's write, unchanged: `write` only swaps paired cloud addresses for local ones.
//   A cloud picture that can't be fetched keeps its cloud address in the note here
//   and is reported; the next write of that note tries it again.
// - Where two cloud files with the same bytes are one file here, a place in the note
//   (its field path, blocks by id) keeps the cloud file the cloud note showed there.
// - Media answers are streamed into a temporary file with a size limit, never held
//   whole: a non-picture answer is refused and error bodies are not read. A redirect
//   (Barkpark sends a file kept in object storage to a signed address) is followed,
//   three hops at most, with the same limits; the token goes to Barkpark's own origin only.
// - A picture that can't be read, or that the other side refuses (a 403 for one file
//   included) or no longer has, is reported by its file name and note (`report.skipped`)
//   and the run goes on. Only an unreachable cloud, 5xx or a refused token (401) stops it.
// The token is sent only to the server it belongs to and never appears in a report.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { stateName, baseName, internals } = require('./sync-pull');
const { isObject, fail } = internals;

const VERSION = 3;
const MAX_BYTES = 50 * 1024 * 1024;
// An upload's JSON answer; anything longer is not one.
const MAX_ANSWER_BYTES = 1024 * 1024;
const SLUG = '[A-Za-z0-9][A-Za-z0-9_-]*';
// A file in a Barkpark media library, flat or under a workspace and project.
const MEDIA_PATH = new RegExp(`^(?:/w/${SLUG}/p/${SLUG})?/media/files/[^?#]+$`);
const LOOPBACK = new Set(['127.0.0.1', 'localhost']);
const PICTURE_TYPE = /^image\/[a-z0-9.+-]+$/;
const REDIRECT = new Set([301, 302, 303, 307, 308]);
const MAX_HOPS = 3;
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
// A file's name, for a person to recognise it in Settings: never an address.
function pictureName(src) {
  let name = '';
  try { name = decodeURIComponent(String(parse(src)?.pathname ?? src).split('/').pop() || ''); } catch {}
  return name.replace(/[\u0000-\u001f\u007f]+/g, '').slice(-120) || 'a picture';
}

// A note's title, for a person to find the note in Settings: plain text, short, or ''.
function noteTitle(doc) {
  return typeof doc?.title === 'string' ? doc.title.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 120) : '';
}
// Reasons no later run changes: the person has to remove the picture or add it again.
const LASTING = new Set(['too_large', 'not_image', 'missing']);

// Every picture address in a document's own fields: blocks of type `image`, and
// any nested `{ type: 'image', src }` (a callout's media). Derived renderings are
// strings and are left alone; the server derives them again on write. `fn(src, place)`:
// `place` names where the picture sits (its field path, a block by its id), the same
// on every computer and in the base copy.
const step = (item, index) => { const id = isObject(item) ? item.id ?? item._key : null; return typeof id === 'string' && id ? '#' + id : index; };
async function mapPictures(value, fn, at) {
  if (Array.isArray(value)) { const out = []; for (const [i, item] of value.entries()) out.push(await mapPictures(item, fn, [...at, step(item, i)])); return out; }
  if (!isObject(value)) return value;
  const out = {};
  for (const [key, item] of Object.entries(value)) out[key] = await mapPictures(item, fn, [...at, key]);
  if (out.type === 'image' && typeof out.src === 'string') out.src = await fn(out.src, JSON.stringify(at));
  return out;
}
async function mapDocument(doc, fn) {
  if (!isObject(doc)) return doc;
  const out = {};
  for (const [key, value] of Object.entries(doc)) out[key] = key.startsWith('_') ? value : await mapPictures(value, fn, [key]);
  return out;
}
// The picture in each place of a document (or of a base copy's content): place -> src.
async function placesOf(doc) {
  const out = new Map();
  await mapDocument(doc, (src, place) => { out.set(place, src); return src; });
  return out;
}
// The local picture addresses a document (or its content) still holds, in the places
// mapDocument maps: what sync must never send to the cloud. `server`: the cloud, whose
// own files stay as they are even when it runs on this machine.
const isLocal = (src, server) => Boolean(localPath(src)) && !cloudRef(src, server);
function localPictures(doc, server) {
  const found = [];
  const walk = value => {
    if (Array.isArray(value)) return value.forEach(walk);
    if (!isObject(value)) return;
    Object.values(value).forEach(walk);
    if (value.type === 'image' && isLocal(value.src, server)) found.push(value.src);
  };
  if (isObject(doc)) for (const [key, value] of Object.entries(doc)) if (!key.startsWith('_')) walk(value);
  return found;
}

// Stops the run: the other side is out of reach, failing, or refuses this token.
// A 403 is about one file (Barkpark's per-file access check), so it skips that picture only;
// so does any answer from the storage a redirect led to (`elsewhere`), which is not Barkpark.
const stopsRun = error => error?.code === 'sync_transport' || (error?.code === 'sync_http' && !error.elsewhere && (error.status === 401 || error.status >= 500));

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
  // A GET that follows redirects itself: the token only to Barkpark's origin, and what
  // answers elsewhere (a signed object-storage address) is about this picture only.
  async function get(pathname, signal) {
    let url = new URL(origin + pathname), elsewhere = false;
    let response = await request(url.href, { method: 'GET', redirect: 'manual', headers: { authorization: 'Bearer ' + token }, signal });
    for (let hops = 0; REDIRECT.has(response.status); hops++) {
      let next = null;
      try { next = new URL(response.headers.get('location') || '', url); } catch {}
      discard(response);
      if (hops >= MAX_HOPS || !next || !/^https?:$/.test(next.protocol)) fail('http', `Barkpark answered ${response.status}`, { status: response.status, elsewhere });
      url = next; elsewhere = url.origin !== origin;
      try { response = await fetchImpl(url.href, { method: 'GET', redirect: 'manual', headers: elsewhere ? {} : { authorization: 'Bearer ' + token }, signal }); } catch (error) {
        if (!elsewhere) fail('transport', 'Barkpark could not be reached', { cause: error?.name });
        fail('media_unreachable', 'The storage the picture is kept in could not be reached', { cause: error?.name });
      }
    }
    if (!response.ok) { discard(response); fail('http', `${elsewhere ? 'The picture storage' : 'Barkpark'} answered ${response.status}`, { status: response.status, ...(elsewhere ? { elsewhere } : {}) }); }
    return { response, elsewhere };
  }
  return {
    origin,
    // `{ file, sha1, mime, dispose }`: the bytes are in a temporary file, hashed on the way in.
    async read(pathname) {
      await before();
      const { response, elsewhere } = await get(pathname, AbortSignal.timeout(60000));
      const mime = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (!PICTURE_TYPE.test(mime)) { discard(response); fail('media_type', 'The file is not a picture'); }
      if (Number(response.headers.get('content-length')) > maxBytes) { discard(response); fail('media_too_large', 'The picture is too large to sync'); }
      const hash = crypto.createHash('sha1');
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'barkdown-sync-media-'));
      const dispose = () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} };
      const file = path.join(dir, 'picture');
      const handle = await fs.promises.open(file, 'w');
      let whole;
      try {
        whole = await readBody(response, maxBytes, async chunk => { hash.update(chunk); await handle.write(chunk); });
      } catch (error) {
        await handle.close().catch(() => {}); dispose();
        // A storage elsewhere that drops the answer is about this picture, not the run.
        if (elsewhere && error?.code === 'sync_transport') fail('media_unreachable', 'The storage the picture is kept in could not be reached', { cause: error.cause });
        throw error;
      }
      await handle.close();
      if (!whole) { dispose(); fail('media_too_large', 'The picture is too large to sync'); }
      return { file, sha1: hash.digest('hex'), mime, dispose };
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
      // `existing`: the library already had these bytes (or this sourceId) and stored nothing.
      return { path: uploadedPath(data, origin, filesPrefix), existing: data?.existing === true };
    },
  };
}

// The v1 upload routes: the cloud's in its workspace and project, the local runtime's flat.
const cloudUploadRoute = scope => `/w/${enc(scope.workspace)}/p/${enc(scope.project)}/v1/media/${enc(scope.dataset)}/upload`;
const localUploadRoute = scope => `/v1/media/${enc(scope.dataset)}/upload`;

const docKey = doc => JSON.stringify([doc._type, doc._id]);

// The local runtime as sync sees it, with pictures in cloud addresses. `local`
// is a local target (sync-pull.js), `cloud` a cloud target (sync-push.js); each
// carries `media` (its mediaClient) and `scope`. `report` collects what was moved and skipped.
function withMedia(local, cloud, { store, profileId, report = newReport() }) {
  if (!local?.media || !cloud?.media) return local;
  const name = mediaName(profileId, cloud.scope);
  // The pairs: cloud address -> path here. Read again before each new pair, so a pair
  // another writer (the conflict card) added meanwhile is kept.
  const load = () => { const saved = store.readJson(name, null); return isObject(saved) && saved.version === VERSION && isObject(saved.pairs) ? saved.pairs : {}; };
  let pairs = null;
  const known = () => (pairs ??= load());
  const pair = (ref, pathname) => { pairs = { ...load(), [ref]: pathname }; store.writeJson(name, { version: VERSION, pairs }); };
  const refsOf = pathname => Object.keys(known()).filter(ref => pairs[ref] === pathname);

  // A picture that failed in this run is not tried again for every read of its note.
  const failed = new Map();
  // A 413 is a picture too large for the other side, a 415 one it doesn't take as a picture, a 410 one it no longer has:
  // like a missing file, no later run changes them (LASTING). Any other refusal or read error may pass.
  const reasonOf = error => error?.code === 'sync_media_too_large' || error?.status === 413 ? 'too_large' : error?.code === 'sync_media_type' || error?.status === 415 ? 'not_image' : error?.status === 404 || error?.status === 410 ? 'missing' : error?.status ? 'refused' : 'unreadable';
  // Once per note, direction and picture: sync reads a note more than once in a run.
  const noted = new Set();
  const skip = (doc, direction, src, error) => {
    const id = direction + '\u0000' + src;
    if (error) failed.set(id, { reason: reasonOf(error), ...(error.status ? { status: error.status } : {}) });
    const entry = failed.get(id);
    const key = JSON.stringify([doc._type, doc._id, direction, src]);
    if (!noted.has(key)) { noted.add(key); const title = noteTitle(doc); report.skipped.push({ type: doc._type, docId: doc._id, ...(title ? { title } : {}), direction, picture: pictureName(src), ...entry }); }
    return src;
  };
  // A local runtime that is down is not the cloud being out of reach (sync-run.js).
  const localSide = error => { if (error && typeof error === 'object') error.side ??= 'local'; return error; };
  const fileName = (pathname, mime) => {
    const base = decodeURIComponent(pathname.split('/').pop() || '').replace(/[^\w.-]+/g, '_').slice(-120);
    return base || `picture.${(mime.split('/')[1] || 'bin').replace(/\W+/g, '')}`;
  };

  // What the cloud note showed in each place when it was last synced: its base copy
  // (sync-pull.js), read once per note. place -> src, empty for a note never synced.
  const shownIn = doc => {
    let places = null;
    return async place => (places ??= await placesOf(store.readJson(baseName(profileId, cloud.scope, docKey(doc)), null)?.content ?? null)).get(place);
  };

  // A local picture, as the cloud holds it. A paired one is its cloud address; a new one
  // is uploaded first. One that can't be uploaded keeps its local address, so the push
  // holds its note back (localPictures).
  async function toCloud(doc, src, place, shownAt) {
    if (!isLocal(src, cloud.media.origin)) return src;
    const pathname = localPath(src);
    const shown = await shownAt(place), shownRef = cloudRef(shown, cloud.media.origin);
    if (shownRef && known()[shownRef] === pathname) return shown;
    const [paired] = refsOf(pathname);
    if (paired) return paired;
    if (failed.has('up\u0000' + src)) return skip(doc, 'up', src);
    let file;
    try { file = await local.media.read(pathname); } catch (error) {
      if (error?.code === 'sync_transport' || error?.code === 'sync_target_owner' || stopsRun(error)) throw localSide(error);
      return skip(doc, 'up', src, error);
    }
    try {
      let uploaded;
      try { uploaded = await cloud.media.upload({ file: file.file, mime: file.mime, name: fileName(pathname, file.mime), sourceId: sourceIdOf(file.sha1) }); } catch (error) {
        if (stopsRun(error) || error?.code === 'sync_invalid_response') throw error;
        return skip(doc, 'up', src, error);
      }
      const ref = cloud.media.origin + uploaded.path;
      pair(ref, pathname);
      report.uploaded++;
      return ref;
    } finally { file.dispose(); }
  }

  // A cloud picture without a pair: fetched into this library and paired. The local
  // upload adds a file or answers with the one it already has; it never overwrites.
  async function fetchIn(doc, src) {
    const ref = cloudRef(src, cloud.media.origin);
    if (!ref || known()[ref]) return src;
    if (failed.has('down\u0000' + ref)) return skip(doc, 'down', ref);
    let file;
    try { file = await cloud.media.read(new URL(ref).pathname); } catch (error) {
      if (stopsRun(error)) throw error;
      return skip(doc, 'down', ref, error);
    }
    try {
      let uploaded;
      try { uploaded = await local.media.upload({ file: file.file, mime: file.mime, name: fileName(new URL(ref).pathname, file.mime), sourceId: sourceIdOf(file.sha1) }); } catch (error) {
        if (stopsRun(error) || error?.code === 'sync_invalid_response' || error?.code === 'sync_target_owner') throw localSide(error);
        return skip(doc, 'down', ref, error);
      }
      pair(ref, uploaded.path);
      // A new file here; an answer with a file the library already had is not a download.
      if (!uploaded.existing) report.downloaded++;
      return src;
    } finally { file.dispose(); }
  }

  return {
    ...local,
    async getDocument(type, id) {
      const doc = await local.getDocument(type, id);
      if (!doc) return doc;
      const shownAt = shownIn(doc);
      return mapDocument(doc, (src, place) => toCloud(doc, src, place, shownAt));
    },
    // Fetches the cloud pictures a document names that this library lacks. Called before
    // the caller's revision check, so the write after it moves no picture.
    async prepare(doc) {
      await mapDocument(doc, src => fetchIn(doc, src));
    },
    // The text sync's write, with paired cloud addresses as local ones. Nothing is fetched
    // here; a cloud picture without a pair keeps its cloud address.
    async write(doc, options) {
      const here = await mapDocument(doc, src => { const ref = cloudRef(src, cloud.media.origin), pathname = ref ? known()[ref] : null; return pathname ? local.media.origin + pathname : src; });
      return local.write(here, options);
    },
    mediaReport: report,
  };
}

const newReport = () => ({ uploaded: 0, downloaded: 0, skipped: [] });

module.exports = { withMedia, mediaClient, mediaName, localPath, cloudRef, localPictures, pictureName, noteTitle, LASTING, sourceIdOf, newReport, cloudUploadRoute, localUploadRoute, MAX_BYTES };
