// A view belongs to one read. Never look up the latest hash by slug or rev:
// two open editors can see different blocks at the very same revision.
function fingerprint(value) {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value) ? value : null;
}

const slug = value => typeof value === 'string' && /^[a-zA-Z0-9_-]+$/.test(value);
function scoped(config) {
  return slug(config.workspace) && slug(config.project);
}

async function pull(request, config, id, { optional = true } = {}) {
  // Only the BPML source carries this proof. The document ETag and _rev are
  // unrelated. Raw addresses the exact row, including a drafts.* twin.
  // The flat browser route ignores Bearer and clamps raw to published.
  if (!config.token || !scoped(config)) return null;
  const route = '/w/' + config.workspace + '/p/' + config.project + '/papers/' + encodeURIComponent(id) + '/source?format=bpml&perspective=raw&dataset=' + encodeURIComponent(config.dataset || 'production');
  try {
    const headers = await request(config, 'GET', route, undefined, { viewHeaders: true });
    return headers && { id, rev: headers.get('x-paper-rev'), bpmlView: headers.get('x-bpml-view') };
  } catch (error) {
    if (!optional) throw error;
    // Older servers, unavailable views and unprintable Papers must still open.
    return null;
  }
}

function match(view, id, rev) {
  if (!view || view.id !== id || !Number.isSafeInteger(rev) || rev < 0 || String(view.rev) !== String(rev)) return null;
  return fingerprint(view.bpmlView);
}

async function read(id, readView, readJson) {
  // Pull first. A visibility change during the JSON read must leave us with
  // the earlier, stale proof, never a newer proof for older content.
  const view = await readView();
  const paper = await readJson();
  const bpmlView = paper.id === id ? match(view, id, paper.rev) : null;
  return { ...paper, view: { id, rev: paper.rev, bpmlView } };
}

function unconfirmed() {
  return Object.assign(new Error('The server did not acknowledge a valid Paper revision. Review the saved Paper before retrying.'), { code: 'paper_save_unconfirmed' });
}

function unavailable() {
  return Object.assign(new Error('Barkpark cannot verify this Paper view. Your changes were not saved. Keep your draft and update Barkpark or reload the Paper.'), { code: 'bpml_unavailable' });
}

function batch(id, ops, ifRev, view) {
  const bpmlView = match(view, id, ifRev);
  if (!bpmlView) throw unavailable();
  return { ifRev, bpmlView, ops };
}

function apply(request, config, id, ops, ifRev, view) {
  // The flat route defaults to production, regardless of the dataset read.
  const query = config.dataset && config.dataset !== 'production' ? '?dataset=' + encodeURIComponent(config.dataset) : '';
  return send(id, ops, ifRev, view, body =>
    request(config, 'POST', '/v1/plugins/bulldocs/papers/' + encodeURIComponent(id) + '/ops' + query, body, { requireJson: true }));
}

// A refused edit needs an explicit new read. In particular, an assistant's
// next guard read cannot turn its original failed edit into an authorized one.
const refused = new WeakSet();
async function send(id, ops, ifRev, view, post) {
  let result;
  try {
    if (refused.has(view)) throw Object.assign(new Error(), { status: 412 });
    result = await post(batch(id, ops, ifRev, view));
  } catch (error) {
    // Only the code and message survive IPC. The Paper host reloads on
    // precondition_failed and keeps the unacknowledged batch for review.
    if (error.status === 412 || error.code === 'precondition_failed') {
      if (view) refused.add(view);
      error.code = 'precondition_failed';
      error.message = 'The Paper or its visibility changed. Review the current Paper before editing again.';
    } else if (error.code === 'bpml_unshown') {
      error.message = 'This edit affects hidden content. Your changes were not saved. Review the Paper before editing again.';
    }
    throw error;
  }
  return receipt(id, ifRev, result);
}

function jsonResponse(response) {
  return /^application\/(?:[\w.+-]+\+)?json(?:\s*;|$)/i.test(response.headers.get('content-type') || '');
}

function receipt(id, ifRev, result) {
  // Existing libraries may return just the integer rev. A 2xx alone is
  // inconclusive: a proxy can answer with a login page after a committed write.
  if (!Number.isSafeInteger(result?.rev) || result.rev < 0 || result.rev < ifRev ||
      ('ok' in result && result.ok !== true) || ('slug' in result && result.slug !== id) ||
      'error' in result || ('op_count' in result && (!Number.isSafeInteger(result.op_count) || result.op_count < 0)) ||
      ('unchanged' in result && typeof result.unchanged !== 'boolean')) throw unconfirmed();
  return result;
}

async function savedView(id, result, readView) {
  // Both /sync and newer /ops can return a server-printed view. Older
  // servers and null receipts require another source read.
  const { rev, slug, bpmlView } = result;
  if ((slug === undefined || slug === id) && fingerprint(bpmlView)) return { id, rev, bpmlView };
  return { id, rev, bpmlView: match(await readView(), id, rev) };
}

module.exports = { scoped, pull, read, match, unavailable, batch, apply, send, jsonResponse, receipt, savedView, unconfirmed };
