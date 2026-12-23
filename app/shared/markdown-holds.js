// What Markdown can hold of a Paper block. An assistant reads a note as Markdown and writes Markdown back, so a block may
// be rewritten only when its Markdown reads back as the same block: every word, mark, address, level, number and tick.
// Only the block types and fields named here are known; any other is refused, however ordinary its words look.
// A link to a note (and a tag) is written [[target]], [[target|its words]] or #name. Written back unchanged, the original
// node with its document ID is put in again.
const { headingLevel, listStart } = require('./markdown');
const { blocksToMarkdown, markdownToBlocks, wikilinkMarkdown, wikilinkWords } = require('./portabledoc');

const absent = value => value == null || value === '' || value === false || (Array.isArray(value) && !value.length);
const stop = reason => { throw new Error(reason); };
function only(value, ...known) {
  const extra = Object.keys(value).find(key => !known.includes(key) && !absent(value[key]));
  if (extra) stop(extra);
}

// ---------- the content of a block, however it is stored ----------
// Runs of equal marks. How the text was split, and white space at a line's ends, is not content.
function runs(nodes) {
  const out = [];
  const add = (text, marks, atom) => {
    const key = JSON.stringify([...new Set(marks)].sort()), last = out.at(-1);
    if (!atom && last && !last.atom && last.marks === key) last.text += text;
    else if (text || atom) out.push({ text, marks: key, ...(atom ? { atom } : {}) });
  };
  const walk = (items, marks) => {
    if (!Array.isArray(items)) stop('text');
    for (const node of items) {
      if (node == null) continue;
      if (typeof node === 'string') { add(node, marks); continue; }
      switch (node.type) {
        case 'text': case 'code':
          only(node, 'type', 'value');
          if (typeof node.value !== 'string') stop(node.type);
          add(node.value.replace(/\r\n?/g, '\n'), node.type === 'code' ? [...marks, 'code'] : marks); break;
        case 'strong': case 'em': case 'strikethrough': only(node, 'type', 'children'); walk(node.children, [...marks, node.type]); break;
        case 'link': only(node, 'type', 'href', 'children'); walk(node.children, [...marks, 'link:' + node.href]); break;
        case 'wikilink': case 'tag': add('', marks, JSON.stringify(node)); break;
        default: stop(String(node.type || 'unknown'));
      }
    }
  };
  walk(nodes, []);
  for (const run of out) run.text = run.text.replace(/[ \t]*\n[ \t]*/g, '\n').replace(/\n{2,}/g, '\n\n');
  if (out.length) { out[0].text = out[0].text.trimStart(); out.at(-1).text = out.at(-1).text.trimEnd(); }
  return out.filter(run => run.text || run.atom);
}
const plain = nodes => runs(nodes).map(run => run.text).join('');
// The inline nodes of a block or list item. Words in `text` beside `content` are not shown, so they must be the same.
function inline(value) {
  const { content, text } = value;
  if (!absent(text) && typeof text !== 'string') stop('text');
  if (content == null) return text ? [text] : [];
  const nodes = typeof content === 'string' ? [content] : content;
  if (text && plain([text]) !== plain(nodes)) stop('text');
  return nodes;
}
function list(block) {
  if (block?.type !== 'list') stop(String(block?.type || 'children'));
  only(block, 'id', 'type', 'ordered', 'start', 'task', 'items');
  const task = Boolean(block.task), ordered = Boolean(block.ordered);
  return ['list', ordered, ordered ? listStart(block.start) : 1, task, (block.items || []).map(item => {
    if (typeof item === 'string') return [runs([item]), false, []];
    if (Array.isArray(item)) return [runs(item), false, []];
    if (!item || typeof item !== 'object') stop('items');
    only(item, 'id', 'content', 'text', 'children', ...(task ? ['checked'] : []));
    return [runs(inline(item)), task && item.checked === true, (item.children || []).map(list)];
  })];
}
function content(block) {
  switch (block?.type) {
    case 'heading': only(block, 'id', 'type', 'level', 'content', 'text'); return ['heading', headingLevel(block.level), runs(inline(block))];
    case 'paragraph': case 'blockquote': only(block, 'id', 'type', 'content', 'text'); return [block.type, runs(inline(block))];
    case 'list': return list(block);
    case 'code': {
      only(block, 'id', 'type', 'lang', 'language', 'value', 'code');
      const value = block.value || block.code || '';
      if (typeof value !== 'string' || (block.value && block.code && block.value !== block.code)) stop('code');
      return ['code', String(block.lang ?? block.language ?? ''), value.replace(/\r\n?/g, '\n')];
    }
    case 'divider': only(block, 'id', 'type'); return ['divider'];
    // blocksToMarkdown writes a table only when every cell reads back the same.
    case 'table': blocksToMarkdown([block]); return ['table'];
    default: return stop('');
  }
}
// A paragraph with a blank line in it reads back as two paragraphs with the same words.
const joined = blocks => blocks.length > 1 && blocks.every(block => block.type === 'paragraph')
  ? [{ type: 'paragraph', content: blocks.flatMap((block, i) => [...(i ? ['\n\n'] : []), ...inline(block)]) }] : blocks;

// Why Markdown cannot hold a block: '' for its type, otherwise what is in it. null when it can.
function markdownLoss(block) {
  try {
    const before = content(block), after = joined(markdownWithLinks(blocksToMarkdown([block]), { over: [block] }));
    return after.length === 1 && JSON.stringify(content(after[0])) === JSON.stringify(before) ? null : 'text that Markdown reads as something else';
  } catch (error) { return error.message; }
}
const markdownHolds = block => markdownLoss(block) === null;

// ---------- links to notes, and tags ----------
const tokenOf = node => node.type === 'tag' ? '#' + (node.name || '') : wikilinkMarkdown(node);
const kept = node => node?.type === 'wikilink' || (node?.type === 'tag' && node.name);
function nodesIn(value, out = []) {
  if (Array.isArray(value)) value.forEach(item => nodesIn(item, out));
  else if (value && typeof value === 'object') { if (kept(value)) out.push(value); else Object.values(value).forEach(item => nodesIn(item, out)); }
  return out;
}
// The words outside those nodes. Blocks, items and cells stand on lines of their own; the runs of one line do not.
const INLINE = new Set(['text', 'strong', 'em', 'strikethrough', 'link', 'wikilink', 'tag']);
function wordsIn(value, { code = true } = {}) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(item => wordsIn(item, { code })).join(value.some(item => INLINE.has(item?.type)) ? '' : '\n');
  if (!value || typeof value !== 'object' || kept(value) || (!code && value.type === 'code')) return '\n';
  return ['text', 'value', 'code', 'content', 'children', 'items', 'head', 'rows', 'cells'].filter(key => value[key] != null).map(key => wordsIn(value[key], { code })).join('\n');
}
const same = text => String(text).replace(/\s+/g, ' ').trim().toLowerCase();
const escape = text => text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
// How often words stand in a text as whole words, in capitals or not.
const count = (text, words) => words ? [...same(text).matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${escape(words)}(?![\\p{L}\\p{N}])`, 'gu'))].length : 0;

// Markdown -> blocks, for an assistant's edit. `over` are the blocks it replaces, `note` all blocks of the note: a link
// written as it was read becomes the note's own link again. A link that was rewritten, or left as bare words, is refused:
// saved as text it would no longer lead anywhere. `met` are blocks read earlier, for a link that has since been taken out.
function markdownWithLinks(markdown, { over = [], note = over, met = [] } = {}) {
  const old = nodesIn(over), known = new Map();
  // Written alike, a link of the blocks replaced comes before one elsewhere in the note, and that before one taken out.
  for (const nodes of [old, nodesIn(note), nodesIn(met)]) {
    const here = new Map();
    for (const node of nodes) { const token = tokenOf(node); if (!known.has(token)) here.set(token, { nodes: [...(here.get(token)?.nodes || []), node] }); }
    for (const [token, entry] of here) known.set(token, entry);
  }
  const tokens = [...known.keys()].sort((a, b) => b.length - a.length);
  // The converter sees one private character pair in place of each link, so nothing in a link is read as markup.
  let mark = 0xe000; while (markdown.includes(String.fromCharCode(mark))) mark++;
  const sign = String.fromCharCode(mark), place = new RegExp(`${sign}(\\d+)${sign}`, 'g');
  const written = !tokens.length ? markdown : markdown.replace(new RegExp(tokens.map(token => token.startsWith('#')
    ? `(?<![\\p{L}\\p{N}_#/&-])${escape(token)}(?![\\p{L}\\p{N}_-])` : escape(token)).join('|'), 'gu'), token => sign + tokens.indexOf(token) + sign);
  const used = new Map();
  const nodeFor = token => {
    const { nodes } = known.get(token), at = used.get(token) || 0;
    if (new Set(nodes.map(node => JSON.stringify([node.target, node.docId]))).size > 1) stop(`Two links in this note are both written ${token} but lead to different notes. Edit the blocks around them one at a time`);
    used.set(token, at + 1);
    return structuredClone(nodes[Math.min(at, nodes.length - 1)]);
  };
  const literal = text => text.replace(place, (_, n) => tokens[n]);
  const split = text => text.split(place).flatMap((part, i) => i % 2 ? [nodeFor(tokens[part])] : part ? [{ type: 'text', value: part }] : []);
  const restore = value => {
    if (typeof value === 'string') return literal(value);
    if (Array.isArray(value)) return value.flatMap(item => item?.type === 'text' && item.value.includes(sign) ? split(item.value) : [restore(item)]);
    if (!value || typeof value !== 'object') return value;
    if (value.type === 'heading' && value.text?.includes(sign)) { const { text, ...rest } = value; return { ...rest, content: split(text) }; }
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, restore(inner)]));
  };
  const blocks = markdownToBlocks(written).map(restore);
  const before = wordsIn(over), after = wordsIn(blocks);
  const foreign = (wordsIn(blocks, { code: false }).match(/\[\[[^\]\n]+\]\]/g) || []).find(link => !before.includes(link));
  const names = node => [...new Set([wikilinkWords(node), node.target].map(same).filter(Boolean))];
  // A link that is almost one of the note's own, wherever that one stands or stood.
  const meant = foreign && [...known].find(([, { nodes: [node] }]) => node.type === 'wikilink' && foreign.slice(2, -2).split('|').some(part => names(node).includes(same(part))));
  if (meant) stop(`${foreign} is not a link in this note and would become plain text. Write it exactly as ${meant[0]}`);
  for (const node of old.filter(node => node.type === 'wikilink')) {
    const token = tokenOf(node);
    if ((used.get(token) || 0) >= old.filter(other => tokenOf(other) === token).length) continue;
    if (foreign || names(node).some(words => count(after, words) > count(before, words))) {
      stop(`The link ${token} would become plain text${foreign ? ` (${foreign} is not a link in this note)` : ''}. Write it exactly as ${token}, or leave out both the link and its words`);
    }
  }
  return blocks;
}

module.exports = { markdownHolds, markdownLoss, markdownWithLinks };
