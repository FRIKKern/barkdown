const { asksIn, canBeAnswers } = require('../shared/live-blocks');
// A view belongs to one read. Never look up the latest hash by slug or rev:
// two open editors can see different blocks at the very same revision.
function fingerprint(value) {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value) ? value : null;
}

// The revision a Paper is edited on: a whole number, from 0. null when it cannot be read; then nothing is saved.
function paperRev(value) {
  return value == null ? 0 : Number.isSafeInteger(value) && value >= 0 ? value : null;
}

const slug = value => typeof value === 'string' && /^[a-zA-Z0-9_-]+$/.test(value);
function scoped(config) {
  return slug(config.workspace) && slug(config.project);
}

// A missing route may be an older server. An interrupted read must never
// authorize the legacy save path, even after a successful write.
function failedRead(id, status) {
  if ([400, 404, 405].includes(status)) return null;
  return { id, mode: 'blocks', bpmlView: null };
}

async function pull(request, config, id) {
  // The flat browser route ignores Bearer and clamps raw to published.
  if (!config.token || !scoped(config)) return null;
  const scope = '/w/' + config.workspace + '/p/' + config.project;
  const dataset = encodeURIComponent(config.dataset || 'production');
  const row = encodeURIComponent(id);
  // The proof of the blocks comes first: it also covers blocks BPML cannot spell, such as pictures. Read the
  // exact row, including drafts.*, and its visible blocks in one GET. Never use its ETag as proof.
  const route = scope + '/v1/data/doc/' + dataset + '/paper/' + row + '?perspective=raw&bpmlView=blocks';
  try {
    let headers;
    const data = await request(config, 'GET', route, undefined, { requireJson: true, onHeaders: h => { headers = h; } });
    const view = nativeView(id, data?.result, headers?.get('x-paper-rev'), headers?.get('x-bpml-view'));
    if (view) return view;
  } catch (error) {
    const failed = failedRead(id, error.status);
    if (failed) return failed;
  }

  // Otherwise the proof of the text.
  try {
    const source = scope + '/papers/' + row + '/source?format=bpml&perspective=raw&dataset=' + dataset;
    const headers = await request(config, 'GET', source, undefined, { viewHeaders: true });
    return headers && { id, rev: headers.get('x-paper-rev'), bpmlView: headers.get('x-bpml-view') };
  } catch (error) {
    return error.status === 422 ? null : failedRead(id, error.status);
  }
}

function match(view, id, rev) {
  if (!view || view.id !== id || !Number.isSafeInteger(rev) || rev < 0 || String(view.rev) !== String(rev)) return null;
  return fingerprint(view.bpmlView);
}

// The CLI returns the same pair as { document, rev, bpmlView }. Never
// attach a native fingerprint to a separate JSON read, even at equal rev.
function nativeView(id, document, rev, bpmlView) {
  // Older servers and title-only Papers can omit both headers. Such a
  // read keeps the legacy warning and can still add the first paragraph.
  if (rev == null && bpmlView == null) return null;
  const view = { id, rev, bpmlView, mode: 'blocks' };
  if (document?._id !== id || !Array.isArray(document.blocks) || !match(view, id, paperRev(document.rev))) {
    return { id, mode: 'blocks', bpmlView: null };
  }
  return { ...view, document };
}

// A digest of blocks that does not depend on the order of keys.
const ordered = value => (Array.isArray(value) ? value.map(ordered)
  : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(k => [k, ordered(value[k])])) : value);
const digest = blocks => require('node:crypto').createHash('sha256').update(JSON.stringify(ordered(blocks ?? null))).digest('hex');

// The blocks each read showed, kept beside its view and never sent or stored.
const shown = new WeakMap();
function remember(paper) {
  if (paper?.view) shown.set(paper.view, digest(paper.blocks));
  return paper;
}
// Whether `blocks` are the ones read with `view`: false when nothing was read with it.
const sameBlocks = (view, blocks) => shown.get(view) === digest(blocks);

// `light`: one request, without a proof. For a window that knows this Barkpark does not check one when blocks are saved, and
// reads the note before every save: with the proof each save cost up to twelve reads of the 300 a minute it is allowed.
async function read(id, readView, readJson, { light = false } = {}) {
  if (light) { const paper = await readJson(); return remember({ ...paper, view: { id, rev: paper.rev, bpmlView: null, light: true } }); }
  // Pull first. A visibility change during the JSON read must leave us with
  // the earlier, stale proof, never a newer proof for older content.
  const view = await readView();
  const paper = await readJson(view?.document);
  if (view?.mode === 'blocks' && paper.id !== id) {
    throw Object.assign(new Error('The requested Paper and its draft do not match. Reopen the correct Paper.'), { code: 'paper_connection_changed' });
  }
  const bpmlView = paper.id === id ? match(view, id, paper.rev) : null;
  return remember({ ...paper, view: { id, rev: paper.rev, bpmlView, ...modeOf(view) } });
}

// Which blocks ask Barkpark for what they show (shared/live-blocks.js): a read with a proof has the answers alone. `plain` reads
// the same version without them. When that fails, nothing is taken for an answer.
async function withAsks(paper, plain) {
  if (paper.view?.mode !== 'blocks' || !paper.view.bpmlView || !canBeAnswers(paper.blocks)) return paper;
  try { const raw = await plain(); if (raw?.id === paper.id && raw.rev === paper.rev) paper.asks = asksIn(raw.blocks); } catch {}
  return paper;
}

function unconfirmed(message = 'The server did not acknowledge a valid Paper revision. Review the saved Paper before retrying.') {
  return Object.assign(new Error(message), { code: 'paper_save_unconfirmed' });
}

const modeOf = view => view?.mode === 'blocks' ? { mode: 'blocks' } : {};
const blockOps = new Set(['append-block', 'insert-after', 'move-block', 'patch-block', 'remove-block', 'replace-block']);

// These refusals come before anything is sent. The 409 lets the writer fence settle them.
function batch(id, ops, ifRev, view) {
  if (!Number.isSafeInteger(ifRev) || ifRev < 0) throw Object.assign(new Error('Barkdown could not read which version of this note the library has, so your changes were not saved. They stay here. Reload the note before you try again.'), { code: 'paper_rev_unreadable', status: 409 });
  const bpmlView = match(view, id, ifRev);
  if (view?.mode === 'blocks') {
    // The proof is good, but for a newer revision: someone else saved since this edit's blocks were read. That is a
    // conflict to settle, as when the server says so. As an unverified view, every Retry would be refused again.
    if (!bpmlView && view.id === id && fingerprint(view.bpmlView) && Number.isSafeInteger(ifRev) && Number(view.rev) > ifRev) {
      throw Object.assign(new Error('The Paper revision changed.'), { status: 412, revisionMismatch: true });
    }
    if (!bpmlView) throw Object.assign(new Error('Barkdown could not verify the current Paper blocks. Your edits were not saved. Keep your draft and reload the Paper before retrying.'), { code: 'bpml_unavailable', status: 409 });
    if (!Array.isArray(ops) || !ops.length || ops.some(op => !blockOps.has(op?.op))) {
      throw Object.assign(new Error('This Paper view supports only block edits. Your changes were not saved.'), { code: 'paper_blocks_only', status: 409 });
    }
  }
  return { ifRev, ...(bpmlView ? { bpmlView } : {}), ops };
}

function apply(request, config, id, ops, ifRev, view) {
  // The flat route defaults to production, regardless of the dataset read.
  const query = config.dataset && config.dataset !== 'production' ? '?dataset=' + encodeURIComponent(config.dataset) : '';
  return send(id, ops, ifRev, view, body =>
    request(config, 'POST', '/v1/plugins/bulldocs/papers/' + encodeURIComponent(id) + '/ops' + query, body, { requireJson: true }));
}

// Can the library have the words after a save that failed? The one place that answers. Only a refusal says that it has not: an
// answer below 500, or one of these codes, which come before anything is written. After everything else (a time limit, a broken
// connection, a cut answer, a 5xx, `request_failed` from the CLI, which often gives no status) the save can have landed, and the
// window reads the note before it sends or says anything (`paper_save_unconfirmed`; only the code and the message reach it).
const REFUSES = new Set(['rate_limited', 'bpml_unavailable', 'bpml_unshown', 'duplicate_id', 'validation_failed', 'halted', 'not_found', 'unauthorized', 'forbidden']);
const canHaveLanded = ({ status, code }) => !REFUSES.has(code) && !(status >= 400 && status < 500 && status !== 408);

// A refused edit needs an explicit new read. In particular, an assistant's
// next guard read cannot turn its original failed edit into an authorized one.
const refused = new WeakSet();
async function send(id, ops, ifRev, view, post) {
  let result;
  try {
    if (refused.has(view)) throw Object.assign(new Error(), { status: 412 });
    const body = batch(id, ops, ifRev, view);
    try { result = await post(body); } catch (error) {
      // An explicit refusal of the submitted view is not a temporary read failure.
      if (error.code === 'bpml_unavailable' && [400, 409, 422].includes(error.status)) {
        throw Object.assign(new Error('This library cannot verify the edit. Your changes were not saved. Update Barkpark and bp, then reload the note before retrying.'), { code: 'paper_block_proof_required', status: error.status });
      }
      if (!canHaveLanded(error)) throw error;
      throw Object.assign(new Error(error.message, { cause: error }), { code: 'paper_save_unconfirmed', ...(error.status ? { status: error.status } : {}) });
    }
  } catch (error) {
    // Only the code and message survive IPC. The Paper host reloads on
    // precondition_failed and keeps the unacknowledged batch for review.
    if (error.status === 412 || error.code === 'precondition_failed') {
      if (view) refused.add(view);
      error.code = 'precondition_failed';
      if (error.revisionMismatch || /ifRev did not match|document revision mismatch/i.test(error.message)) {
        error.message = 'The Paper revision changed. Your changes were not saved. Review the current Paper before applying them again.';
      } else {
        error.message = match(view, id, ifRev)
          ? 'The Paper or its visibility changed. Review the current Paper before editing again.'
          : 'The server could not verify these blocks. Your changes were not saved. Keep your draft and review the current Paper.';
      }
    } else if (error.code === 'bpml_unshown') {
      error.message = 'This edit affects hidden content. Your changes were not saved. Review the Paper before editing again.';
    }
    throw error;
  }
  return receipt(id, ops, ifRev, result);
}

// Keep and the assistants' edits replace or add text, so for them "nothing changed" is not saved either.
function confirmed(result, ops) {
  return result?.opCount === ops.length && !result.unchanged;
}

function jsonResponse(response) {
  return /^application\/(?:[\w.+-]+\+)?json(?:\s*;|$)/i.test(response.headers.get('content-type') || '');
}

// Ops that may change nothing: Barkpark then writes no new revision and counts 0.
const mayChangeNothing = op => op.op === 'patch-table-cells' || op.op === 'patch-table-structure' ||
  (op.op === 'patch-block' && op.patch && !Object.keys(op.patch).length);

function receipt(id, ops, ifRev, result) {
  // A 2xx alone is inconclusive: a proxy can answer with a login page after a committed write.
  if (!Number.isSafeInteger(result?.rev) || result.rev < 0 || result.rev < ifRev ||
      ('ok' in result && result.ok !== true) || ('slug' in result && result.slug !== id) ||
      'error' in result || ('unchanged' in result && typeof result.unchanged !== 'boolean')) throw unconfirmed();
  // Every Barkpark with this route counts the ops it applied. A missing count, or another one, does not confirm the edit.
  const { op_count: count, rev } = result;
  if (count === 0 ? rev !== ifRev || !ops.every(mayChangeNothing) : count !== ops.length) {
    throw unconfirmed('Barkpark did not confirm that every change was saved. Review the saved Paper before retrying.');
  }
  return result;
}

async function savedView(id, result, readView, previous) {
  // Both /sync and newer /ops can return a server-printed view. Older
  // servers and proof-free batches require another source read.
  const { rev, slug, bpmlView } = result;
  // `reread`: the window reads the note again before its next save, whatever this would say.
  if (previous?.light || previous?.reread) return { id, rev, bpmlView: null, light: true };
  if ((slug === undefined || slug === id) && fingerprint(bpmlView)) return { id, rev, bpmlView, ...modeOf(previous) };
  // Keep the acknowledgement. A failed refresh blocks the next queued
  // edit without inviting a replay of the one already saved.
  let fresh;
  try { fresh = await readView(); }
  catch { fresh = failedRead(id); }
  return { id, rev, bpmlView: match(fresh, id, rev), ...modeOf(fresh) };
}

module.exports = { canHaveLanded, withAsks, paperRev, digest, remember, sameBlocks, scoped, pull, failedRead, nativeView, read, match, batch, apply, send, jsonResponse, receipt, confirmed, savedView, unconfirmed };
