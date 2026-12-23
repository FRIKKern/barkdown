// Ordinary local notes retain their exact draft row. Published twins are separate documents.
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const barkpark = require('./barkpark');
const paperView = require('./paper-view');
const { atomicWrite } = require('./atomic-write');
const { readCatalog } = require('./paper-catalog');
const { refusedForGood } = require('../shared/error-code');
const { parseInline } = require('../shared/markdown');
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const flights = new Map();
const invalid = message => Object.assign(new Error(message), { code: 'draft_identity' });
const normalizeTitle = text => text.trim().replace(/\s+/g, ' ').toLowerCase();

// The locked title already shows this text. Only the opening H1 can duplicate it.
function withoutTitleHeading(markdown, title) {
  const opening = /^(?:[^\S\r\n]*(?:\r\n|\r(?!\n)|\n))* {0,3}#[^\S\r\n]+([^\r\n]*)/.exec(markdown);
  const normalizedTitle = normalizeTitle(title);
  if (!opening || !normalizedTitle) return markdown;
  const heading = opening[1].trimEnd().replace(/(?:^|\s)#+$/, '').trim();
  const headingText = parseInline(heading).map(node => node.text).join('');
  if (normalizeTitle(heading) !== normalizedTitle && normalizeTitle(headingText) !== normalizedTitle) return markdown;
  return markdown.slice(opening[0].length).replace(/^(?:[^\S\r\n]*(?:\r\n?|\n))+/, '');
}

function exactDraft(document, id, content = true) {
  if (typeof id !== 'string' || !/^drafts\.[a-zA-Z0-9_-]+$/.test(id) || !document ||
      document._id !== id || document._type !== 'paper' || document._draft !== true ||
      document._publishedId !== id.slice(7) || typeof document._rev !== 'string' || !document._rev ||
      (content && !Array.isArray(document.blocks)) || (Object.hasOwn(document, 'rev') && (!Number.isSafeInteger(document.rev) || document.rev < 0))) {
    throw invalid('The server did not return the exact draft note. No substitute was opened.');
  }
  return document;
}

function createDraftNotes({ store, config, paperOwner, profileId, assertOwned, request = barkpark.request }) {
  const writer = require('./writer-admission').writerForStore(store);
  if (!uuid.test(profileId || '') || !/^[a-f0-9]{64}$/.test(paperOwner || '') ||
      config?.viaCli || !config?.enabled || typeof assertOwned !== 'function') throw invalid('An owned local Paper library is required.');
  const captured = structuredClone(config), dataset = encodeURIComponent(captured.dataset || 'production');
  function summary(document) {
    const d = exactDraft(document, document?._id, false);
    return { ...barkpark.paperToSummary(d), title: d.title || 'Untitled', slug: d._id,
      paperOwner, paperOrigin: { kind: 'local', profileId }, perspective: 'drafts', publishedId: d._publishedId };
  }
  async function read(id) {
    assertOwned();
    if (typeof id !== 'string' || !/^drafts\.[a-zA-Z0-9_-]+$/.test(id)) throw invalid('Exact draft ID required.');
    return paperView.read(id, () => paperView.pull(request, captured, id), doc => readRow(id, doc));
  }
  async function readRow(id, native) {
    assertOwned();
    const response = native ?? await request(captured, 'GET', `/v1/data/doc/${dataset}/paper/${encodeURIComponent(id)}?perspective=drafts`);
    assertOwned();
    const d = exactDraft(response?.result?.document || response?.result || response?.document || response, id);
    return { ...summary(d), raw: d, ...barkpark.markdownView(d.blocks), blocks: d.blocks,
      html: d.body_html || null, revision: d._rev, rev: d.rev ?? 0, description: d.description || '' };
  }
  async function create(requestId, { title = '', markdown = '' } = {}, native = null, { retryLegacyImportRefusal = false, sourceHash = null } = {}) {
    assertOwned();
    if (!captured.writes) throw Object.assign(new Error('Enable local Paper writes before creating a note.'), { code: 'writes_disabled' });
    if (!uuid.test(requestId || '')) throw invalid('Creation request identity required.');
    if (typeof title !== 'string' || typeof markdown !== 'string') throw new TypeError('Note title and markdown must be strings.');
    const contentHash = crypto.createHash('sha256').update(JSON.stringify(native ? [title, native] : [title, markdown])).digest('hex');
    const shown = markdown && withoutTitleHeading(markdown, title);
    const body = shown ? require('../shared/portabledoc').markdownToBlocks(shown).map((b, i) => ({ ...b, id: `initial-${i}` })) : [];
    const blocks = native ? native.blocks : body.length ? [{ id: 'tpl-title', type: 'heading', level: 1, role: 'title', locked: true, text: title }, ...body] : [];
    const name = `paper-creation/${requestId}.json`, file = store.filePath(name), flightKey = `${file}:${profileId}:${paperOwner}:${contentHash}:${retryLegacyImportRefusal}`;
    // Same-process calls coalesce; the request lease also serializes MCP processes.
    if (flights.has(flightKey)) return flights.get(flightKey);
    const work = (async () => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const lease = require('./file-lease').acquireFileLease(store.filePath(name + '.lock'), { completeOwner: true, busy: 'This creation request is already running. Retry the same request after it finishes.' });
      try {
      let record, bytes = null;
      try { bytes = fs.readFileSync(file); record = JSON.parse(bytes); }
      catch (error) { if (error.code !== 'ENOENT') throw invalid('Creation record is unreadable; it was retained for recovery.'); }
      const persist = () => {
        assertOwned(); lease.assertOwned(); fs.mkdirSync(path.dirname(file), { recursive: true });
        const next = Buffer.from(JSON.stringify(record, null, 2) + '\n');
        atomicWrite(file, next, { assertOwned: () => { assertOwned(); lease.assertOwned(); }, expectedBytes: bytes }); bytes = next;
      };
      if (!record) {
        record = { version: 1, requestId, profileId, paperOwner, id: `drafts.bd-note-${requestId}`,
          nonce: crypto.randomUUID(), contentHash, ...(sourceHash ? { sourceHash } : {}), status: 'prepared' };
        persist();
      }
      if (record.version !== 1 || record.requestId !== requestId || record.profileId !== profileId ||
          record.paperOwner !== paperOwner || record.id !== `drafts.bd-note-${requestId}` || !uuid.test(record.nonce || '') ||
          !['prepared', 'sent', 'complete', 'refused'].includes(record.status)) throw invalid('Creation record belongs to another or unknown owner.');
      const reconcile = async (allowMissing = false) => {
        const paper = await read(record.id).catch(error => {
          if (allowMissing && error.status === 404) return null;
          throw error;
        });
        if (!paper) return null;
        if (paper.raw.barkdownCreation !== record.nonce) throw invalid('Creation readback does not match this request. Existing content was retained.');
        if (record.status !== 'complete') { record.status = 'complete'; persist(); }
        return paper;
      };
      // What is about to be sent, and the file it was read from.
      const takeContent = () => { record.contentHash = contentHash; if (sourceHash) record.sourceHash = sourceHash; else delete record.sourceHash; };
      // An import finds the note it already made. The file may have changed since, and then its new words are not in the
      // note, so the import says so. Other blocks from the same file are only another version's reading. A record without
      // the file's hash cannot tell the two apart.
      const landedImport = paper => ({ ...paper, importAlreadyLanded: true, importedFrom: record.sourceHash || null,
        importDiffers: Boolean(record.contentHash) && record.contentHash !== contentHash && !(sourceHash && record.sourceHash === sourceHash) });
      const retryRefused = retryLegacyImportRefusal && record.status === 'refused' && !record.legacyImportRetried;
      const sent = record.status === 'sent' || record.status === 'complete';
      if (retryRefused || (retryLegacyImportRefusal && sent)) {
        // Old imports recorded 401/403 as final. Check the exact draft and its nonce before
        // reusing the request. Persist the one-time retry together with the sent intent.
        const landed = await reconcile(retryRefused);
        if (landed) return landedImport(landed);
        takeContent();
        record.legacyImportRetried = true;
      } else {
        // A prepared request wrote nothing and can take the current content.
        if (record.status === 'prepared' && record.contentHash !== contentHash) { takeContent(); persist(); }
        // Blocks from a file or a chat can come out differently in a newer version. What this request already sent
        // is its note all the same: find it by the nonce and never call it other content.
        if (native && sent && record.contentHash && record.contentHash !== contentHash) return landedImport(await reconcile());
        if (record.contentHash ? record.contentHash !== contentHash : title !== '' || markdown !== '') throw invalid('This creation request has different content. Read its original note instead of replaying it.');
        if (record.status === 'refused') throw invalid('The server refused this creation. Its existing note was not changed.');
        // A sent intent is read-only on every retry, including after process restart.
        if (record.status !== 'prepared') return await reconcile();
      }
      record.status = 'sent'; persist();
      try {
        await request(captured, 'POST', `/v1/data/mutate/${dataset}`, { mutations: [{ create: {
          ...(native || {}), _id: record.id.slice(7), _type: 'paper', title, blocks, barkdownCreation: record.nonce,
        } }] });
      } catch (error) {
        // Refused for good (shared/error-code.js: 400, 409, 413 or 422; 413 is a body over the server's document cap): marked `refused`
        // beside the server's own code, so the window drops the request at once instead of keeping a retry that
        // can only fail, and every caller still sees why.
        if (refusedForGood(error)) { record.status = 'refused'; persist(); throw Object.assign(error, { refused: true, code: error.code || 'creation_refused' }); }
        // These failures leave no note behind. Ordinary requests stay prepared. A legacy
        // refusal has used its single recovery write and stays refused.
        if ((error.status === 503 && error.code === 'storage_unavailable') || [401, 403, 429].includes(error.status) || error.cause?.code === 'ECONNREFUSED') {
          record.status = retryRefused ? 'refused' : 'prepared';
          persist();
          if (retryRefused) error.refused = true;
          throw error;
        }
        // A transport error may follow a committed create. Read the exact row once.
        try { return await reconcile(); } catch { throw Object.assign(new Error('Creation is unconfirmed. Retry this request to check the same note; no second note will be created.', { cause: error }), { code: 'draft_creation_uncertain' }); }
      }
      return await reconcile();
      } finally { lease.release(); }
    })();
    flights.set(flightKey, work);
    try { return await work; } finally { flights.delete(flightKey); }
  }
  async function list() {
    assertOwned();
    const rows = await readCatalog(({ limit, offset }) => request(captured, 'GET',
      `/v1/data/query/${dataset}/paper?limit=${limit}&offset=${offset}&order=_createdAt:asc&perspective=drafts&count=true&fields=title,slug,tags`, undefined,
      { maxBytes: 20 * 1024 * 1024 }), {}, 'drafts');
    assertOwned();
    return rows.filter(d => d._draft === true || d._id.startsWith('drafts.')).map(summary);
  }
  async function apply(id, ops, ifRev, view) {
    assertOwned();
    if (!captured.writes) throw Object.assign(new Error('Local Paper writes are disabled.'), { code: 'writes_disabled' });
    if (typeof id !== 'string' || !/^drafts\.[a-zA-Z0-9_-]+$/.test(id) || !Number.isSafeInteger(ifRev) || ifRev < 0 || !Array.isArray(ops) || !ops.length) throw invalid('Exact draft ID, Paper revision and operations required.');
    const result = await paperView.apply(request, captured, id, ops, ifRev, view);
    assertOwned();
    const next = await paperView.savedView(id, result, () => paperView.pull(request, captured, id), view);
    assertOwned();
    return { ok: true, rev: result.rev, unchanged: Boolean(result.unchanged), opCount: result.op_count, view: next };
  }
  async function search(query) {
    assertOwned();
    if (typeof query !== 'string' || query.length > 4096) throw new TypeError('Invalid note search');
    const response = await request(captured, 'GET', `/v1/data/search/${dataset}?q=${encodeURIComponent(query)}&limit=20&type=paper&perspective=drafts`);
    const data = response?.result || response;
    const rows = Array.isArray(data) ? data : data?.documents || data?.results;
    if (!Array.isArray(rows) || rows.some(d => !d || typeof d._id !== 'string')) throw invalid('Invalid draft search response.');
    assertOwned();
    return rows.filter(d => d._draft === true || d._id.startsWith('drafts.')).map(summary);
  }
  async function createCopy(requestId, snapshot) {
    exactDraft(snapshot, snapshot?._id);
    // Native content retains marks, media and reference carriers. Transport
    // identity, computed projections and the old creation nonce cannot transfer.
    const native = Object.fromEntries(Object.entries(snapshot).filter(([key]) =>
      !key.startsWith('_') && !['rev', 'barkdownCreation', 'body_html', 'body_html_sv', 'preview'].includes(key)));
    return create(requestId, { title: snapshot.title || '' }, native);
  }
  return { read, list, search, summary,
    create: async (...args) => writer.run('draft.create', () => create(...args)),
    createCopy: async (...args) => writer.run('draft.copy', () => createCopy(...args)),
    apply: async (...args) => writer.run('draft.apply', () => apply(...args)),
  };
}
// Only trusted runtime configuration carries this marker. A loopback URL alone is insufficient.
function ownedDraftNotes(store, config, profileId = config?.managedProfileId) {
  if (!config?.managedProfileId) return null;
  if (config.managedProfileId !== profileId) throw invalid('The note runtime belongs to another profile.');
  const navigation = require('./paper-navigation').createPaperNavigation(store);
  const paperOwner = navigation.identify(config);
  return createDraftNotes({ store, config, profileId, paperOwner,
    assertOwned: () => { store.filePath('paper-creation'); navigation.assert(paperOwner, config); } });
}
module.exports = { createDraftNotes, exactDraft, ownedDraftNotes, withoutTitleHeading };
