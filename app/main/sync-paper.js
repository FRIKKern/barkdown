// P4 slice 5 (#7): write papers through Bulldocs on both sync targets.
//
// A real Barkpark does not create a paper through the exact-id route the other
// document kinds use (slice 4, #217): `create`/`createOrReplace` answer 422
// `validation_failed`. So a paper is written the way Barkdown edits one:
//
// - A block edit is a batch of Bulldocs block ops (`…/papers/:slug/ops`) derived
//   from the paper's current blocks and the blocks it should hold, fenced on the
//   paper's integer `rev` (412 on a stale one). The batch is atomic.
// - A new paper goes through `…/papers/:slug/create` (409 `paper_exists` if the
//   slug is taken), which runs the publish wall: it needs a description and
//   weighted tags, and every tag must be registered (a published `tag`
//   document). The writer registers the paper's tags first, as a draft and a
//   publish, which is how Barkpark registers one.
// - Only authored fields are sent (`internals.authored`); the server derives
//   `body`, `body_html*`, `preview`, `main_tag` and the integer `rev` itself.
// - Block ops reach only `blocks`; a paper's title follows its title block, so
//   a title the blocks carry goes with them. No Bulldocs route on Barkpark main
//   writes a paper's other fields fenced: `…/ops` and the BPML `…/sync` derive
//   block ops only, and `POST …/papers` is an unfenced create-or-replace that
//   refuses `ifRev`. So a change to any other field (a description, tags, a
//   style, a title no block carries) goes as ONE exact-id `patch` of the paper
//   (`/v2021-06-07/…/mutate`), fenced on its `_rev` (`ifRevisionID`, 412 on a
//   stale one). It carries the blocks too when they changed, so each paper is
//   one write per run, and the server's webhooks and site deploy fire once. On
//   the e2e pin this patch runs the publish wall (`label_spine`, `unknown_tag`),
//   re-derives `body_html`, bumps the integer `rev` and records a feed event.
// - Every tag the paper names that the target lacks is registered first, from
//   the source's own `tag` document when the caller can read it (`tagSource`),
//   so a tag made by hand on one side reaches the other as it was made.
// - Bulldocs routes are flat (`/v1/plugins/bulldocs/…`); the token's seat names
//   the workspace and project, and the body names the dataset.
const { internals } = require('./sync-pull');
const paperView = require('./paper-view');
const { requestJson, fail, isObject, contentOf, authored, EXACT_API } = internals;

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

// Paper writes against one server. `getDocument` is the target's own exact-id read.
function paperWriter({ fetchImpl, scope, token, getDocument, before = async () => {} }) {
  const call = async (method, route, body, headers, options) => { await before(); return requestJson(fetchImpl, scope, token, method, route, body, headers, options); };
  const readView = id => paperView.pull((_, method, route, body, options) =>
    call(method, route, body, {}, options), { ...scope, token }, id);
  const ws = `/w/${enc(scope.workspace)}/p/${enc(scope.project)}`;

  // A tag is registered when a published `tag` document of that id exists. A
  // missing one is registered as a draft and a publish: from `tagSource(id)`,
  // the other side's own tag document, when it has one; else by its name.
  async function registerTags(tags, tagSource = null) {
    if (!Array.isArray(tags)) return;
    for (const entry of tags) {
      const tag = isObject(entry) && typeof entry.tag === 'string' ? entry.tag : null;
      if (!tag || await getDocument(TAG, tag)) continue;
      const source = tagSource ? await tagSource(tag) : null;
      await registerTag(isObject(source) && source._id === tag && source._type === TAG ? source : { _id: tag, _type: TAG, title: tag });
    }
  }
  const registerTag = doc => call('POST', `${ws}/v1/data/mutate/${enc(scope.dataset)}`, { mutations: tagMutations(doc) });

  return {
    // A separate read on each target. Never put a view in synced content,
    // the ledger or a conflict record, or reuse it across sync runs.
    async readForEdit(id) {
      const view = await readView(id);
      return { current: await getDocument(PAPER, id), view };
    },
    // A new paper: 409 when the slug is taken.
    async create(id, content, { tagSource } = {}) {
      const body = authored(contentOf(content), PAPER);
      await registerTags(body.tags, tagSource);
      await call('POST', `${BULLDOCS}/${enc(id)}/create`, { ...body, dataset: scope.dataset });
    },
    // Turn the paper `current` (as the server holds it) into `content`. Blocks
    // alone: one batch of ops fenced on its integer rev. Any other field: one
    // exact-id patch fenced on its `_rev`, with the blocks when they changed.
    async edit(current, content, idempotencyKey, { tagSource, view } = {}) {
      const from = authored(contentOf(current), PAPER), to = authored(contentOf(content), PAPER);
      const fields = fieldChanges(from, to);
      const headers = idempotencyKey ? { 'idempotency-key': idempotencyKey } : {};
      if (fields.length) {
        if (typeof current._rev !== 'string' || !current._rev) unwritable('paper_rev_unreadable', 'The paper has no revision to fence on');
        const set = {}, unset = [];
        for (const field of fields) (to[field] === undefined ? unset.push(field) : (set[field] = to[field]));
        if (!equal(from.blocks, to.blocks)) {
          if (to.blocks === undefined) unwritable('paper_blocks_missing', 'A paper cannot lose its blocks');
          set.blocks = to.blocks;
        }
        await registerTags(to.tags, tagSource);
        const patch = { id: current._id, ifRevisionID: current._rev, ...(Object.keys(set).length ? { set } : {}), ...(unset.length ? { unset } : {}) };
        await call('POST', `${ws}/${EXACT_API}/data/mutate/${enc(scope.dataset)}?returnDocuments=false`, { mutations: [{ patch }] }, headers);
        return { changed: true, fields };
      }
      const ops = blockOps(from.blocks, to.blocks);
      if (ops === null) unwritable('paper_blocks_without_ids', 'A paper block has no unique id');
      if (!ops.length) return { changed: false };
      if (!Number.isInteger(current.rev)) unwritable('paper_rev_unreadable', 'The paper has no integer rev to fence on');
      const id = current._id;
      const body = { ...paperView.batch(id, ops, current.rev, view), dataset: scope.dataset };
      try {
        const receipt = await call('POST', `${BULLDOCS}/${enc(id)}/ops`, body, headers, { requireJson: true });
        paperView.receipt(id, current.rev, receipt);
        await paperView.savedView(id, receipt, () => readView(id));
      } catch (error) {
        if (error.status === 412) {
          error.paperViewConflict = true;
          await readView(id);
        }
        throw error;
      }
      return { changed: true };
    },
    registerTags,
    // A tag made by hand: the exact-id route refuses to create one (422), so it
    // is registered as Barkpark registers one, a draft and a publish.
    registerTag,
  };
}

// `tag` documents take the same refusal on the exact-id route; Barkpark registers
// one as a draft and a publish.
function tagMutations(doc) {
  const { _rev, _id, _type, ...content } = doc;
  return [{ createOrReplace: { ...authored(contentOf(content), TAG), _id, _type } }, { publish: { id: _id, type: _type } }];
}

module.exports = { PAPER, TAG, paperWriter, blockOps, fieldChanges, blocksTitle, tagMutations };
