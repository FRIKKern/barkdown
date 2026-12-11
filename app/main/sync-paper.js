// P4 slice 5 (#7): write papers through Bulldocs on both sync targets.
//
// A real Barkpark does not take a paper through the exact-id route the other
// document kinds use (slice 4, #217): `create`/`createOrReplace` answer 422
// `validation_failed` and a `patch` hits the publish wall (`label_spine`). So a
// paper is written the way Barkdown edits one:
//
// - An edit is a batch of Bulldocs block ops (`…/papers/:slug/ops`) derived from
//   the paper's current blocks and the blocks it should hold, fenced on the
//   paper's integer `rev` (412 on a stale one). The batch is atomic.
// - A new paper goes through `…/papers/:slug/create` (409 `paper_exists` if the
//   slug is taken), which runs the publish wall: it needs a description and
//   weighted tags, and every tag must be registered (a published `tag`
//   document). The writer registers the paper's tags first, as a draft and a
//   publish, which is how Barkpark registers one.
// - Only authored fields are sent (`internals.authored`); the server derives
//   `body`, `body_html*`, `preview`, `main_tag` and the integer `rev` itself.
// - Block ops reach only `blocks`. A paper's title follows its title block, so
//   a title that the blocks carry is written with them. Any other field (a
//   description, tags, a style, or a title no block carries) changed on an
//   existing paper cannot be written by this route: that write is refused for
//   this one document (`paper_fields`) and the sync holds it, so it stays
//   visible and nothing is overwritten or lost.
// - Bulldocs routes are flat (`/v1/plugins/bulldocs/…`); the token's seat names
//   the workspace and project, and the body names the dataset.
const { internals } = require('./sync-pull');
const { requestJson, fail, isObject, contentOf, authored } = internals;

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
function unwritableFields(from, to) {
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

// Bulldocs paper writes against one server. `getDocument` is the target's own exact-id read.
function paperWriter({ fetchImpl, scope, token, getDocument, before = async () => {} }) {
  const call = async (method, route, body, headers) => { await before(); return requestJson(fetchImpl, scope, token, method, route, body, headers); };
  const ws = `/w/${enc(scope.workspace)}/p/${enc(scope.project)}`;

  // A tag is registered when a published `tag` document of that id exists.
  async function registerTags(tags) {
    if (!Array.isArray(tags)) return;
    for (const entry of tags) {
      const tag = isObject(entry) && typeof entry.tag === 'string' ? entry.tag : null;
      if (!tag || await getDocument(TAG, tag)) continue;
      await call('POST', `${ws}/v1/data/mutate/${enc(scope.dataset)}`, { mutations: [{ createOrReplace: { _id: tag, _type: TAG, title: tag } }, { publish: { id: tag, type: TAG } }] });
    }
  }

  return {
    // A new paper: 409 when the slug is taken.
    async create(id, content) {
      const body = authored(contentOf(content), PAPER);
      await registerTags(body.tags);
      await call('POST', `${BULLDOCS}/${enc(id)}/create`, { ...body, dataset: scope.dataset });
    },
    // Turn the paper `current` (as the server holds it) into `content`, fenced on its integer rev.
    async edit(current, content, idempotencyKey) {
      const from = authored(contentOf(current), PAPER), to = authored(contentOf(content), PAPER);
      const fields = unwritableFields(from, to);
      if (fields.length) unwritable('paper_fields', `Block ops cannot write a paper's ${fields.join(', ')}`);
      const ops = blockOps(from.blocks, to.blocks);
      if (ops === null) unwritable('paper_blocks_without_ids', 'A paper block has no unique id');
      if (!ops.length) return { changed: false };
      if (!Number.isInteger(current.rev)) unwritable('paper_rev_unreadable', 'The paper has no integer rev to fence on');
      await call('POST', `${BULLDOCS}/${enc(current._id)}/ops`, { ifRev: current.rev, ops, dataset: scope.dataset }, idempotencyKey ? { 'idempotency-key': idempotencyKey } : {});
      return { changed: true };
    },
    registerTags,
  };
}

// `tag` documents take the same refusal on the exact-id route; Barkpark registers
// one as a draft and a publish.
function tagMutations(doc) {
  const { _rev, _id, _type, ...content } = doc;
  return [{ createOrReplace: { ...authored(contentOf(content), TAG), _id, _type } }, { publish: { id: _id, type: _type } }];
}

module.exports = { PAPER, TAG, paperWriter, blockOps, unwritableFields, blocksTitle, tagMutations };
