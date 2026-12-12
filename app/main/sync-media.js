// P4 A4 (#7): pictures travel with cloud sync.
//
// A picture block holds an address. On this computer that is the profile's own
// runtime, `http://127.0.0.1:<port>/media/files/...`, which no other computer can
// reach. In the cloud it must be the cloud's own media address,
// `<cloud server>/media/files/...`. This module stands between sync and the local
// runtime, so sync reads and writes cloud addresses only:
//
// - Reading a local note (`getDocument`) uploads each local picture it names to
//   the cloud's ordinary `/media/upload` and gives the note back with the cloud
//   address. The push reads a note before it writes it, so a picture is in the
//   cloud before the note that shows it.
// - Writing a note here (`write`) fetches each cloud picture it names into the
//   local runtime's own library and writes the note with the local address.
// - Each upload sends `dedupe=true` and a stable `source_id` made from the
//   picture's SHA-1, and both sides of every picture are remembered in the
//   profile's sync state (by path, never by port: the runtime's port changes). A
//   picture already sent is not read or sent again; one already here is not
//   fetched again.
// - A picture that can't be read here, or that the other side won't take or no
//   longer has, is skipped and reported: the note keeps the address it had and
//   the run goes on. Only an unreachable or refusing cloud (no network, 5xx,
//   401/403) stops the run, as every other cloud request does (sync-run.js).
// - The base copies, conflict records and comparisons all hold cloud addresses,
//   so a picture is never an edit by itself.
// The token is sent only to the server it belongs to and never appears in a
// report: reports carry document ids, a reason and an HTTP status only.
const crypto = require('node:crypto');
const { stateName, internals } = require('./sync-pull');
const { isObject, fail } = internals;

const VERSION = 1;
const MAX_BYTES = 50 * 1024 * 1024;
const MEDIA_PATH = /^\/media\/files\/[^?#]+$/;
const LOOPBACK = new Set(['127.0.0.1', 'localhost']);
const sha1 = bytes => crypto.createHash('sha1').update(bytes).digest('hex');
// Barkpark's source id: [A-Za-z0-9][A-Za-z0-9._:-]{0,199}. The bytes name the picture on every computer.
const sourceIdOf = hash => `barkdown-sha1:${hash}`;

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

// Stops the run: the cloud or the local runtime is out of reach or refuses this token.
const stopsRun = error => error?.code === 'sync_transport' || (error?.code === 'sync_http' && (error.status === 401 || error.status === 403 || error.status >= 500));

// The upload's answer, as the plain or v1 route gives it: the file's path in that library.
function uploadedPath(data, server) {
  const d = isObject(data?.result) ? data.result : data;
  const raw = [d?.url, d?.absoluteUrl, d?.asset?.fileInfo?.url, typeof d?.path === 'string' ? '/media/files/' + d.path : null].find(v => typeof v === 'string' && v);
  const url = raw ? parse(new URL(raw, server + '/').href) : null;
  if (!url || url.origin !== parse(server).origin || !MEDIA_PATH.test(url.pathname)) fail('invalid_response', 'The media upload returned no file in this library');
  return url.pathname;
}

// Media requests against one Barkpark: read a file's bytes, upload bytes.
function mediaClient({ server, token }, fetchImpl, before = async () => {}) {
  const origin = parse(server).origin;
  return {
    origin,
    async read(pathname) {
      await before();
      let response;
      try { response = await fetchImpl(origin + pathname, { method: 'GET', headers: { authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(60000) }); }
      catch (error) { fail('transport', 'Barkpark could not be reached', { cause: error.name }); }
      if (!response.ok) { try { await response.arrayBuffer(); } catch {} fail('http', `Barkpark answered ${response.status}`, { status: response.status }); }
      if (Number(response.headers.get('content-length')) > MAX_BYTES) fail('media_too_large', 'The picture is too large to sync');
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length > MAX_BYTES) fail('media_too_large', 'The picture is too large to sync');
      return { bytes, mime: (response.headers.get('content-type') || 'application/octet-stream').split(';')[0].trim() };
    },
    async upload({ bytes, mime, name, sourceId, dataset }) {
      await before();
      const form = new FormData();
      form.append('file', new Blob([bytes], { type: mime }), name);
      form.append('dataset', dataset);
      form.append('dedupe', 'true');
      form.append('source_id', sourceId);
      let response;
      try { response = await fetchImpl(origin + '/media/upload', { method: 'POST', redirect: 'error', headers: { accept: 'application/json', authorization: 'Bearer ' + token }, body: form, signal: AbortSignal.timeout(120000) }); }
      catch (error) { fail('transport', 'Barkpark could not be reached', { cause: error.name }); }
      let data = null;
      try { const text = await response.text(); data = text ? JSON.parse(text) : null; } catch { data = null; }
      if (!response.ok) {
        const code = isObject(data?.error) && typeof data.error.code === 'string' && /^[a-z_]+$/.test(data.error.code) ? data.error.code : null;
        fail('http', `Barkpark answered ${response.status}${code ? ' (' + code + ')' : ''}`, { status: response.status, serverCode: code });
      }
      return uploadedPath(data, origin);
    },
  };
}

// The local runtime as sync sees it, with pictures in cloud addresses. `local`
// is a local target (sync-pull.js), `cloud` a cloud target (sync-push.js); each
// carries `media` (its mediaClient) and `scope`. `report` collects what was moved and skipped.
function withMedia(local, cloud, { store, profileId, report = newReport() }) {
  if (!local?.media || !cloud?.media) return local;
  const name = mediaName(profileId, cloud.scope);
  const load = () => {
    const saved = store.readJson(name, null);
    return isObject(saved) && saved.version === VERSION && isObject(saved.local) && isObject(saved.cloud) ? saved : { version: VERSION, local: {}, cloud: {} };
  };
  let state = null;
  const remember = (pathname, ref, hash) => {
    state.local[pathname] = { ref, sha1: hash };
    state.cloud[ref] = { path: pathname, sha1: hash };
    store.writeJson(name, state);
  };
  const byHash = (side, hash) => Object.entries(state[side]).find(([, entry]) => entry.sha1 === hash)?.[0] ?? null;
  // Pictures that failed in this run are not tried again for every note that names them.
  const failed = new Map();
  const skip = (doc, direction, src, error) => {
    const reason = error?.code === 'sync_media_too_large' ? 'too_large' : error?.status === 404 ? 'missing' : error?.status ? 'refused' : 'unreadable';
    const entry = { direction, reason, ...(error?.status ? { status: error.status } : {}) };
    failed.set(direction + '\u0000' + src, entry);
    note(doc, entry);
  };
  const skippedBefore = (doc, direction, src) => {
    const entry = failed.get(direction + '\u0000' + src);
    if (entry) note(doc, entry);
    return Boolean(entry);
  };
  // Once per note and reason: sync reads a note more than once in a run.
  const noted = new Set();
  const note = (doc, entry) => {
    const key = JSON.stringify([doc._type, doc._id, entry.direction, entry.reason, entry.status ?? null]);
    if (!noted.has(key)) { noted.add(key); report.skipped.push({ type: doc._type, docId: doc._id, ...entry }); }
  };
  // A local runtime that is down is not the cloud being out of reach (sync-run.js).
  const localSide = error => { if (error && typeof error === 'object') error.side ??= 'local'; return error; };
  const fileName = (pathname, mime) => {
    const base = decodeURIComponent(pathname.split('/').pop() || '').replace(/[^\w.-]+/g, '_').slice(-120);
    return base || `picture.${(mime.split('/')[1] || 'bin').replace(/\W+/g, '')}`;
  };

  // A local picture, as the cloud holds it. Uploads it the first time.
  async function toCloud(doc, src) {
    // A cloud address stays as it is, even for a cloud on this machine (a picture whose fetch was skipped).
    const pathname = cloudRef(src, cloud.media.origin) ? null : localPath(src);
    if (!pathname) return src;
    state ??= load();
    if (state.local[pathname]) return state.local[pathname].ref;
    if (skippedBefore(doc, 'up', src)) return src;
    let file;
    try { file = await local.media.read(pathname); } catch (error) {
      if (error?.code === 'sync_transport' || error?.code === 'sync_target_owner') throw localSide(error);
      skip(doc, 'up', src, error); return src;
    }
    const hash = sha1(file.bytes);
    const known = byHash('cloud', hash);
    if (known) { remember(pathname, known, hash); return known; }
    let uploaded;
    try { uploaded = await cloud.media.upload({ bytes: file.bytes, mime: file.mime, name: fileName(pathname, file.mime), sourceId: sourceIdOf(hash), dataset: cloud.scope.dataset }); }
    catch (error) { if (stopsRun(error) || error?.code === 'sync_invalid_response') throw error; skip(doc, 'up', src, error); return src; }
    const ref = cloud.media.origin + uploaded;
    report.uploaded++;
    remember(pathname, ref, hash);
    return ref;
  }

  // A cloud picture, as this computer holds it. Fetches it into the local library the first time.
  async function toLocal(doc, src) {
    const ref = cloudRef(src, cloud.media.origin);
    if (!ref) return src;
    state ??= load();
    if (state.cloud[ref]) return local.media.origin + state.cloud[ref].path;
    if (skippedBefore(doc, 'down', src)) return src;
    let file;
    try { file = await cloud.media.read(new URL(ref).pathname); } catch (error) {
      if (stopsRun(error)) throw error;
      skip(doc, 'down', src, error); return src;
    }
    const hash = sha1(file.bytes);
    const known = byHash('local', hash);
    if (known) { remember(known, ref, hash); return local.media.origin + known; }
    let pathname;
    try { pathname = await local.media.upload({ bytes: file.bytes, mime: file.mime, name: fileName(new URL(ref).pathname, file.mime), sourceId: sourceIdOf(hash), dataset: local.scope.dataset }); }
    catch (error) { if (stopsRun(error) || error?.code === 'sync_invalid_response' || error?.code === 'sync_target_owner') throw localSide(error); skip(doc, 'down', src, error); return src; }
    report.downloaded++;
    remember(pathname, ref, hash);
    return local.media.origin + pathname;
  }

  return {
    ...local,
    async getDocument(type, id) {
      const doc = await local.getDocument(type, id);
      return doc ? mapDocument(doc, src => toCloud(doc, src)) : doc;
    },
    async write(doc, options) {
      return local.write(await mapDocument(doc, src => toLocal(doc, src)), options);
    },
    mediaReport: report,
  };
}

const newReport = () => ({ uploaded: 0, downloaded: 0, skipped: [] });

module.exports = { withMedia, mediaClient, mediaName, localPath, cloudRef, sourceIdOf, newReport, MAX_BYTES };
