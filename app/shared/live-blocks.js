// A block that asks Barkpark for tasks or numbers (`query`) is stored with its question. A read that comes with a proof has the
// answer in its place (task_resolver.ex `resolve_block`), and answers change by themselves. Whether a block asks is told by a
// plain read alone: rows somebody wrote by hand look like an answer, and are words like any others.
// All that is filled in there, by block type (`resolve_block`, `chart_shape`, `heatmap_shape`, `stat_shape`, `mark_block`).
const TASKS = ['snapshot', 'task', 'unavailable'];
const ANSWERS = { tasks: TASKS, 'task-list': TASKS, 'task-board': TASKS, roadmap: TASKS, 'task-detail': TASKS,
  chart: ['series', 'unavailable'], heatmap: ['cells', 'max', 'rowLabels', 'colLabels', 'unavailable'], stat: ['value', 'spark', 'unavailable'] };
const object = value => Boolean(value) && typeof value === 'object';
const answers = block => (typeof block?.type === 'string' && Object.hasOwn(ANSWERS, block.type) ? ANSWERS[block.type] : null);
const every = (value, see) => { if (!object(value)) return; if (!Array.isArray(value)) see(value); Object.values(value).forEach(item => every(item, see)); };

// The questions in blocks from a plain read, by block id.
function asksIn(blocks) {
  const asks = {};
  every(blocks, block => { if (answers(block) && object(block.query) && typeof block.id === 'string') asks[block.id] = block.query; });
  return asks;
}
// Whether a block here can be an answer, so that a plain read is needed to know.
function canBeAnswers(blocks) { let found = false; every(blocks, block => { if (answers(block) && !block.query) found = true; }); return found; }
// The blocks as they are stored: a question in the place of its answer. `asks`: from the plain read of the same version.
// `whole`: an old answer that is stored beside its question stays, to write the block back. To compare, it goes.
function asStored(value, asks = null, whole = false) {
  if (Array.isArray(value)) return value.map(item => asStored(item, asks, whole));
  if (!object(value)) return value;
  const drop = answers(value), query = drop && (value.query ?? (asks && typeof value.id === 'string' && Object.hasOwn(asks, value.id) ? asks[value.id] : null));
  const out = Object.fromEntries(Object.entries(value).filter(([key]) => !(query && drop.includes(key) && !(whole && value.query))).map(([key, item]) => [key, asStored(item, asks, whole)]));
  return query ? { ...out, query } : out;
}
module.exports = { asksIn, canBeAnswers, asStored };
