// A view belongs to one read. Never look up the latest hash by slug or rev:
// two open editors can see different blocks at the very same revision.
function fingerprint(value) {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value) ? value : null;
}

async function pull(request, config, id) {
  // Only the BPML source carries this proof. The document ETag and _rev are
  // unrelated. Raw addresses the exact row, including a drafts.* twin.
  const route = '/papers/' + encodeURIComponent(id) + '/source?format=bpml&perspective=raw&dataset=' + encodeURIComponent(config.dataset || 'production');
  try {
    const headers = await request(config, 'GET', route, undefined, { viewHeaders: true });
    return headers && { id, rev: headers.get('x-paper-rev'), bpmlView: headers.get('x-bpml-view') };
  } catch {
    // Older servers, unavailable views and unprintable Papers must still open.
    return null;
  }
}

function match(view, id, rev) {
  if (!view || view.id !== id || !Number.isSafeInteger(rev) || rev < 0 || String(view.rev) !== String(rev)) return null;
  return fingerprint(view.bpmlView);
}

async function read(request, config, id, readJson) {
  // Pull first. A visibility change during the JSON read must leave us with
  // the earlier, stale proof, never a newer proof for older content.
  const view = await pull(request, config, id);
  const paper = await readJson();
  const bpmlView = paper.id === id ? match(view, id, paper.rev) : null;
  return { ...paper, view: { id, rev: paper.rev, bpmlView } };
}

function unconfirmed() {
  return Object.assign(new Error('The server did not acknowledge a valid Paper revision. Review the saved Paper before retrying.'), { code: 'paper_save_unconfirmed' });
}

async function apply(request, config, id, ops, ifRev, view) {
  const bpmlView = match(view, id, ifRev);
  const body = { ...(ifRev != null ? { ifRev } : {}), ...(bpmlView ? { bpmlView } : {}), ops };
  let result;
  try {
    // The flat route defaults to production, regardless of the dataset read.
    const query = config.dataset && config.dataset !== 'production' ? '?dataset=' + encodeURIComponent(config.dataset) : '';
    result = await request(config, 'POST', '/v1/plugins/bulldocs/papers/' + encodeURIComponent(id) + '/ops' + query, body, { requireJson: true });
  } catch (error) {
    // Only the code and message survive IPC. The Paper host reloads on
    // precondition_failed and keeps the unacknowledged batch for review.
    if (error.status === 412 || error.code === 'precondition_failed') {
      error.code = 'precondition_failed';
      error.message = 'The Paper or its visibility changed. Review the current Paper before editing again.';
    } else if (error.code === 'bpml_unshown') {
      error.message = 'This edit affects hidden content. Your changes were not saved. Review the Paper before editing again.';
    }
    throw error;
  }
  // Existing libraries may return just the integer rev. A 2xx alone is
  // inconclusive: a proxy can answer with a login page after a committed write.
  if (!Number.isSafeInteger(result?.rev) || result.rev < 0 || result.rev < ifRev ||
      ('ok' in result && result.ok !== true) || ('slug' in result && result.slug !== id) ||
      'error' in result || ('op_count' in result && (!Number.isSafeInteger(result.op_count) || result.op_count < 0)) ||
      ('unchanged' in result && typeof result.unchanged !== 'boolean')) throw unconfirmed();
  return result;
}

async function savedView(request, config, id, result) {
  // A /sync receipt includes the newly printed view. /ops has no such
  // guarantee. A failed follow-up read must never undo a successful save.
  const { rev, slug, bpml, bpmlView } = result;
  if (slug === id && typeof bpml === 'string' && fingerprint(bpmlView)) return { id, rev, bpmlView };
  return { id, rev, bpmlView: match(await pull(request, config, id), id, rev) };
}

module.exports = { read, match, apply, savedView, unconfirmed };
