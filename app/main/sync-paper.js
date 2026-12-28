// P4 slice 5 (#7): write papers through Bulldocs on both sync targets.
//
// Exact-id create accepts a drafts.* Paper and refuses an occupied id.
// Published Papers need Bulldocs create. Both kinds use guarded block ops
// for edits once a target exists.
//
// - A block edit is a batch of Bulldocs block ops (`…/papers/:slug/ops`) derived
//   from the paper's current blocks and the blocks it should hold, fenced on the
//   paper's integer `rev` (412 on a stale one). The batch is atomic.
// - A new published paper goes through `…/papers/:slug/create` (409 `paper_exists` if the
//   slug is taken), which runs the publish wall: it needs a description and
//   weighted tags, and every tag must be registered (a published `tag`
//   document). The writer registers the paper's tags first (`publishTag`).
// - A tag is registered with exactly `[create, publish]`. Since barkpark#37156 a
//   publish needs a signed review by a person (428 `publish_approval_required`),
//   except in that batch for an id with no published version. A tag that is
//   already published is read, not registered. One that waits as an unpublished
//   draft is a person's to finish: `create` answers 409 while a draft holds the id,
//   in the same transaction as the write, and sync stops there. The refusal names
//   the tag (`tags`, code `tag_draft`), so sync holds what uses it and goes on.
//   The batch lands whole or not at all, so sync leaves no draft of its own to
//   come back to: after a lost reply the tag is either published or not there.
// - Only authored fields are sent (`internals.authored`); the server derives
//   `body`, `body_html*`, `preview`, `main_tag` and the integer `rev` itself.
// - Block ops reach only blocks and a title derived from them. Other fields
//   use an exact-id patch under ifRevisionID. On mixed edits, verify the
//   post-ops row before using its _rev. Never patch blocks or retry a refused
//   batch with a fresh view. The two writes can commit separately.
// - Every tag the paper names that the target lacks is registered first, from
//   the source's own `tag` document when the caller can read it (`tagSource`),
//   so a tag made by hand on one side reaches the other as it was made.
// - Bulldocs routes are flat (`/v1/plugins/bulldocs/…`); the token's seat names
//   the workspace and project, and the body names the dataset.
const { internals } = require('./sync-pull');
const paperView = require('./paper-view');
const { requestJson, fail, isObject, contentOf, authored, isRefusedWrite, ownRev, TAG_DRAFT, waitsForPerson, EXACT_API, UNAVAILABLE } = internals;

const PAPER = 'paper';
const TAG = 'tag';
const BULLDOCS = '/v1/plugins/bulldocs/papers';
const enc = encodeURIComponent;
const equal = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (isObject(value)) return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]));
  return value;
}

const blockId = block => (isObject(block) && typeof block.id === 'string' && block.id ? block.id : null);

// The text of a block, for the title a paper's title block (or first heading) carries.
function plainText(block) {
  if (!isObject(block)) return null;
  if (typeof block.text === 'string') return block.text;
  if (Array.isArray(block.content)) return block.content.map(c => (isObject(c) && typeof c.value === 'string' ? c.value : typeof c?.text === 'string' ? c.text : '')).join('');
  return null;
}
function blocksTitle(blocks) {
  if (!Array.isArray(blocks)) return null;
  const titled = blocks.find(b => isObject(b) && b.role === 'title') || blocks.find(b => isObject(b) && b.type === 'heading');
  const text = plainText(titled);
  return text && text.trim() ? text.trim() : null;
}

// The fields block ops cannot write, changed between `from` and `to` (authored content).
function fieldChanges(from, to) {
  const fields = new Set([...Object.keys(from || {}), ...Object.keys(to || {})]);
  fields.delete('blocks');
  const changed = [];
  for (const field of [...fields].sort()) {
    if (equal(from?.[field], to?.[field])) continue;
    // The title follows the title block (or first heading) when the blocks carry it.
    if (field === 'title' && typeof to?.title === 'string' && to.title === blocksTitle(to.blocks)) continue;
    changed.push(field);
  }
  return changed;
}

// The op batch that turns the block list `from` into `to`, matched by block id:
// removals, then replacements, then each block put in its place (a new block is
// appended and moved). Returns null when a list has blocks without unique ids.
function blockOps(from, to) {
  const ids = list => {
    if (list === undefined || list === null) return [];
    if (!Array.isArray(list)) return null;
    const out = list.map(blockId);
    return out.every(Boolean) && new Set(out).size === out.length ? out : null;
  };
  const fromIds = ids(from), toIds = ids(to);
  if (!fromIds || !toIds) return null;
  const F = new Map((from || []).map(b => [blockId(b), b]));
  const T = new Map((to || []).map(b => [blockId(b), b]));
  const ops = [];
  for (const id of fromIds) if (!T.has(id)) ops.push({ op: 'remove-block', id });
  for (const id of toIds) if (F.has(id) && !equal(F.get(id), T.get(id))) ops.push({ op: 'replace-block', id, block: T.get(id) });
  const order = fromIds.filter(id => T.has(id));
  toIds.forEach((id, i) => {
    const after = i === 0 ? null : toIds[i - 1];
    if (!F.has(id)) { ops.push({ op: 'append-block', block: T.get(id) }); order.push(id); }
    if (order[i] === id) return;
    ops.push({ op: 'move-block', id, after });
    order.splice(order.indexOf(id), 1);
    order.splice(i, 0, id);
  });
  return ops;
}

// A write this one paper cannot take: the sync holds it (`write_refused`).
const unwritable = (serverCode, message) => fail('unwritable', message, { status: null, serverCode });

// A missing proof is not a concurrent edit. Retrying or rebasing the
// same draft cannot make an unprintable view safe.
function unavailable() {
  fail('unwritable', 'Barkpark cannot verify this Paper view.', {
    status: 422, serverCode: 'bpml_unavailable', paperViewUnavailable: true,
  });
}

function viewConflict() {
  fail('http', 'Review the current Paper and its visibility before syncing again.', { status: 412, serverCode: 'precondition_failed' });
}

// Paper writes against one server. `getDocument` is the target's own exact-id read.
function paperWriter({ fetchImpl, scope, token, getDocument, before = async () => {} }) {
  const call = async (method, route, body, headers, options) => { await before(); return requestJson(fetchImpl, scope, token, method, route, body, headers, options); };
  // No answer when a note is opened (`unanswered`) says nothing about its text: that note waits for the next run.
  const readView = async id => {
    let away = null, failure = null;
    const view = await paperView.pull(async (_, method, route, body, options) => {
      try { return await call(method, route, body, {}, options); }
      catch (error) {
        if (error.code === 'sync_transport' || UNAVAILABLE.has(error.status)) away = error;
        else if ([401, 403, 429].includes(error.status) || error.status >= 500) failure = error;
        throw error;
      }
    }, { ...scope, token }, id);
    if (failure) throw failure;
    if (away) throw Object.assign(away, { unanswered: true });
    return view;
  };
  const ws = `/w/${enc(scope.workspace)}/p/${enc(scope.project)}`;

  // A tag is registered when a published `tag` document of that id exists. A
  // missing one is registered from `tagSource(id)`, the other side's own tag
  // document, when it has one; else by its name. A refused tag does not keep the
  // others from being registered; the error then names those that wait for a person,
  // of one kind at a time (a review, or a draft), so the advice fits every tag it names.
  async function registerTags(tags, tagSource = null) {
    if (!Array.isArray(tags)) return;
    const refused = [];
    for (const entry of tags) {
      const tag = isObject(entry) && typeof entry.tag === 'string' ? entry.tag : null;
      if (!tag || await getDocument(TAG, tag)) continue;
      const source = tagSource ? await tagSource(tag) : null;
      // Read again right before the write, after the other side answered, to use the newest version.
      if (tagSource && await getDocument(TAG, tag)) continue;
      try { await registerTag(isObject(source) && source._id === tag && source._type === TAG ? source : { _id: tag, _type: TAG, title: tag }); }
      catch (error) { if (!isRefusedWrite(error)) throw error; refused.push(error); }
    }
    const waiting = refused.filter(waitsForPerson);
    if (waiting.length) throw Object.assign(waiting[0], { tags: waiting.filter(error => error.serverCode === waiting[0].serverCode).flatMap(error => error.tags) });
    if (refused.length) throw Object.assign(refused[0], { tags: refused.flatMap(error => error.tags) });
  }
  const registerTag = doc => publishTag({
    published: () => getDocument(TAG, doc._id),
    mutate: mutations => call('POST', `${ws}/v1/data/mutate/${enc(scope.dataset)}`, { mutations }),
  }, doc);

  // The _rev of what this write saved. Someone can write between the write and this read: their revision is not ours,
  // so the answer is then a mark no document has, and the next run sees their words as new. Not every write moves the
  // number, so the text and the other fields are compared as well (sync-pull.js `ownRev`).
  const written = async (id, rev, content) => {
    const row = await getDocument(PAPER, id);
    return row && Number.isInteger(row.rev) && row.rev > Number(rev) ? `past:${rev}` : row?._rev ? ownRev(row, content, PAPER) : null;
  };

  return {
    // A separate read on each target. Never put a view in synced content,
    // the ledger or a conflict record, or reuse it across sync runs.
    async readForEdit(id) {
      // The proof view can leave out block properties; the whole row is compared.
      const { document: _shown, ...view } = await readView(id) ?? {};
      const current = await getDocument(PAPER, id);
      // A fresh draft can have a missing or null rev. Barkpark's op_rev
      // and the editor treat that first revision as zero. Require its proof.
      if (id.startsWith('drafts.') && current && current.rev == null && paperView.match(view, id, 0)) {
        return { current: { ...current, rev: 0 }, view };
      }
      return { current, view: view.id ? view : null };
    },
    // A new paper: 409 when the slug is taken. Answers the _rev it made.
    async create(id, content, { tagSource } = {}) {
      const body = authored(contentOf(content), PAPER);
      if (id.startsWith('drafts.')) {
        // Only insert. On 409 the caller compares the winner before any
        // edit can be authorized. A draft must never enter the publish wall.
        const create = { ...body, _id: id, _type: PAPER };
        await call('POST', `${ws}/${EXACT_API}/data/mutate/${enc(scope.dataset)}?returnDocuments=false`, { mutations: [{ create }] });
        return written(id, Infinity, body);
      }
      await registerTags(body.tags, tagSource);
      const made = await call('POST', `${BULLDOCS}/${enc(id)}/create`, { ...body, dataset: scope.dataset });
      return written(id, made.rev ?? Infinity, body);
    },
    // Answers `rev`: the _rev it saved. A 412 with `moved`: someone wrote here since `current`, so nothing but
    // words of ours can have landed, and the caller merges. `paperViewConflict`: the same revision, shown otherwise.
    async edit(current, content, idempotencyKey, { tagSource, view } = {}) {
      const from = authored(contentOf(current), PAPER), to = authored(contentOf(content), PAPER);
      const id = current._id, fields = fieldChanges(from, to);
      const blocksChanged = !equal(from.blocks, to.blocks);
      // When the server cannot print these blocks, even an invalid
      // block list must lead to a closable pause on the conflict card.
      if ((blocksChanged || (fields.length && id.startsWith('drafts.'))) && !paperView.match(view, id, current.rev)) {
        if (view?.bpmlView && view.rev != null && String(view.rev) !== String(current.rev)) {
          fail('http', 'The Paper changed during the source read.', { status: 412, serverCode: 'precondition_failed', paperViewConflict: true });
        }
        unavailable();
      }
      if (blocksChanged && !Array.isArray(to.blocks)) unwritable('paper_blocks_missing', 'A paper cannot lose its blocks');
      const ops = blocksChanged ? blockOps(from.blocks, to.blocks) : [];
      if (ops === null) unwritable('paper_blocks_without_ids', 'A paper block has no unique id');
      if (!ops.length && !fields.length) return { changed: false, rev: current._rev };
      if (fields.length && (typeof current._rev !== 'string' || !current._rev)) unwritable('paper_rev_unreadable', 'The paper has no revision to fence on');
      const headers = idempotencyKey ? { 'idempotency-key': idempotencyKey } : {};
      const rev = paperView.paperRev(current.rev);
      if (ops.length && rev === null) unwritable('paper_rev_unreadable', 'The paper has no revision to fence on');
      let row = current, landed = null;
      try {
        // Before the blocks: an edit whose tags must wait is kept whole, so the next one has the same base.
        if (fields.length && !id.startsWith('drafts.')) await registerTags(to.tags, tagSource);
        if (ops.length) {
          if (view?.mode === 'blocks' && !paperView.match(view, id, rev)) viewConflict();
          const body = { ...paperView.batch(id, ops, rev, view), dataset: scope.dataset };
          // Even an append can succeed without proof on the server.
          if (!body.bpmlView) unavailable();
          const result = await call('POST', `${BULLDOCS}/${enc(id)}/ops`, body, headers, { requireJson: true });
          const receipt = paperView.receipt(id, ops, rev, result);
          landed = receipt.rev;
          let away = null;
          const saved = await paperView.savedView(id, receipt, async () => { try { return await readView(id); } catch (error) { away = error; throw error; } });
          if (!fields.length) return { changed: true, rev: await written(id, receipt.rev, to) };
          if (away) throw away;

          // The receipt has an integer rev, not the opaque patch fence. A
          // concurrent edit between requests must never supply that fence.
          row = await getDocument(PAPER, id);
          if (!saved.bpmlView || row?._id !== id || row.rev !== receipt.rev || typeof row._rev !== 'string' || !row._rev ||
              !equal(row.blocks, to.blocks) || fields.some(k => !equal(row[k], from[k]) && !equal(row[k], to[k]))) viewConflict();
        }

        const set = {}, unset = [];
        for (const field of fields) (to[field] === undefined ? unset.push(field) : (set[field] = to[field]));
        const patch = { id, ifRevisionID: row._rev, ...(Object.keys(set).length ? { set } : {}), ...(unset.length ? { unset } : {}) };
        const patchHeaders = ops.length && idempotencyKey ? { 'idempotency-key': idempotencyKey + '-fields' } : headers;
        const saved = await call('POST', `${ws}/${EXACT_API}/data/mutate/${enc(scope.dataset)}?returnDocuments=true`, { mutations: [{ patch }] }, patchHeaders);
        // Someone can have written in another field between the blocks and this patch: the note it saved holds that too.
        const mine = Array.isArray(saved?.results) ? saved.results.find(r => r?.id === id)?.document : null;
        return { changed: true, fields, rev: typeof mine?._rev === 'string' && mine._rev ? ownRev(mine, to, PAPER) : await written(id, Infinity, to) };
      } catch (error) {
        if (error.serverCode === 'bpml_unshown' || error.serverCode === 'bpml_unavailable') {
          error.paperViewUnavailable = true;
        } else if (error.status === 412) {
          const now = await getDocument(PAPER, id);
          if (now && (landed === null ? now._rev !== current._rev : now.rev !== landed || now._rev !== row?._rev)) error.moved = true;
          else if (ops.length) { error.paperViewConflict = true; await readView(id).catch(() => {}); }
        }
        throw error;
      }
    },
    registerTags,
    // A tag made by hand: the exact-id route refuses to create one (422).
    // False when the tag was already there.
    registerTag,
  };
}

// Register a tag the caller did not find published. True when this call made it;
// false when someone else had. `published` reads the published tag, or null.
async function publishTag({ published, mutate }, doc) {
  const { _rev, _id, _type, ...content } = doc;
  try {
    await mutate([{ create: { ...authored(contentOf(content), TAG), _id, _type } }, { publish: { id: _id, type: _type } }]);
    return true;
  } catch (error) {
    if (!isRefusedWrite(error)) throw error;
    // Registered between the caller's read and this write.
    if (await published()) return false;
    // The id holds an unpublished draft: it stays as it is, on every server.
    if (error.status === 409 && error.serverCode === 'conflict') error.serverCode = TAG_DRAFT;
    throw Object.assign(error, { tags: [_id] });
  }
}

module.exports = { PAPER, TAG, paperWriter, blockOps, fieldChanges, blocksTitle, publishTag };
