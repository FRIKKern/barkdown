// Export one Paper note: Markdown (pictures in a new `<name>_files` folder beside the file, relative links),
// HTML (one file, pictures embedded as data: URIs), PDF (that HTML printed with nothing remote) or Copy as
// Markdown (pictures keep their own addresses). Export only reads the note: it never changes its blocks or the
// store, it writes only the file the person chose in the save dialog plus a folder it creates new, and it never
// writes into an existing folder. Note text is escaped; links keep only http, https and mailto.
// Electron (dialog, clipboard, the PDF window) is injected by main.js; see main/note-pdf.js.
const path = require('path');
const { headingLevel, listStart, listNumbers } = require('../shared/markdown');
const { blocksToText, codeLang, allCodes } = require('../shared/portabledoc');

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const FORMATS = { markdown: { ext: 'md', name: 'Markdown' }, html: { ext: 'html', name: 'HTML' }, pdf: { ext: 'pdf', name: 'PDF' } };

function safeHref(href) {
  const value = String(href ?? '').trim();
  if (!/^(?:https?:\/\/|mailto:)/i.test(value)) return null;
  try { const url = new URL(value); return ['http:', 'https:', 'mailto:'].includes(url.protocol) ? url.href : null; } catch { return null; }
}
// A picture's address as an absolute http(s) URL (a server-relative /media path resolves against the server).
function resolveSrc(src, server) {
  const value = String(src ?? '').trim();
  if (!value || /^data:/i.test(value)) return null;
  try { const url = server ? new URL(value, server.replace(/\/+$/, '') + '/') : new URL(value); return ['http:', 'https:'].includes(url.protocol) ? url.href : null; } catch { return null; }
}
const escapeHtml = text => String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
// The words of a text or code node: its value, or the text of the nodes in it.
const plain = nodes => (Array.isArray(nodes) ? nodes : []).map(n => typeof n === 'string' ? n : n ? textOf(n) : '').join('');
const textOf = node => [node.value, node.text].find(part => ['string', 'number'].includes(typeof part) && part !== '') ?? plain(node.children);
function inlineOf(block) {
  if (Array.isArray(block?.content) && block.content.length) return block.content;
  const words = [block?.text, block?.content].find(part => ['string', 'number'].includes(typeof part));
  return words == null ? [] : [{ type: 'text', value: String(words) }];
}
function cellInline(cell) {
  if (Array.isArray(cell)) return cell;
  if (['string', 'number', 'boolean'].includes(typeof cell)) return [{ type: 'text', value: String(cell) }];
  if (cell && typeof cell === 'object') return cell.value != null && !cell.content?.length ? [{ type: 'text', value: String(cell.value) }] : inlineOf(cell);
  return [];
}
function itemParts(item) {
  if (Array.isArray(item)) return { content: item };
  if (['string', 'number'].includes(typeof item)) return { content: [{ type: 'text', value: String(item) }] };
  return { content: inlineOf(item || {}), checked: item?.checked === true, children: Array.isArray(item?.children) ? item.children : [] };
}
// The words of an inline node this file has no rule for, whatever field they are in (a chip has its text and a note).
const leafWords = n => [(n.resolved || null) ?? n.value ?? n.text ?? n.fallback ?? n.label ?? n.title ?? n.name ?? n.tex ?? n.alt ?? n.anchor ?? '', n.note].filter(part => ['string', 'number'].includes(typeof part) && part !== '').join(' — ');
const nested = n => [n.children, n.content].find(inner => Array.isArray(inner) && inner.length);
// A link to a note shows its alias, else the words in it, else the note's name.
const linkWords = (n, write, text) => n.alias ? text(n.alias) : plain(n.children).trim() ? write(n.children) : text(n.target || '');

// ---------- blocks a file has no form for ----------
// A toggle, columns, steps, a figure and so on are written as the plain blocks they are made of, for Markdown and HTML
// alike. A block without a rule here (a sheet, a chart) becomes its words as plain text, and the report counts it.
const array = value => Array.isArray(value) ? value : [];
const words1 = value => Array.isArray(value) ? value : ['string', 'number'].includes(typeof value) && String(value).trim() ? [{ type: 'text', value: String(value) }] : [];
const line = (...nodes) => nodes.length ? [{ type: 'paragraph', content: nodes }] : [];
const marked = (type, value) => words1(value).length ? line({ type, children: words1(value) }) : [];
const bold = value => marked('strong', value), caption = value => marked('em', value);
const inside = block => [...array(block.slots?.body), ...array(block.blocks), ...array(block.children), ...(typeof block.body === 'string' ? line(...words1(block.body)) : array(block.body))];
const code = (lang, value) => typeof value === 'string' && value ? [{ type: 'code', lang, value }] : [];
// One list item of several parts: **title** — text.
const parts = (first, ...rest) => [words1(first).length ? [{ type: 'strong', children: words1(first) }] : [], ...rest.map(words1)].filter(part => part.length)
  .flatMap((part, i) => i ? [{ type: 'text', value: ' — ' }, ...part] : part);
const list = (items, ordered = false) => items.length ? [{ type: 'list', ordered, items }] : [];
// An address no reader may open from a file (a path on the library, say) is written out instead.
function linked(label, src, image) {
  const address = String(src ?? '').trim();
  if (!address || /^data:/i.test(address)) return line(...words1(label));
  const href = safeHref(image({ src: address }) || address);
  return line(...(href ? [{ type: 'link', href, children: words1(label).length ? words1(label) : words1(address) }] : words1([label, address].filter(Boolean).join(': '))));
}
const toggle = b => [...bold(b.summary || b.title), ...line(...inlineOf(b)), ...inside(b)];
// One column or tab: its name, its own words, the blocks in it.
const part = side => [...bold(side?.label ?? side?.title), ...line(...inlineOf(side)), ...inside(side || {})];
const asList = ordered => b => [{ ...b, type: 'list', ordered: ordered || b.ordered }];
const heading = level => b => [{ ...b, type: 'heading', level }];
const PLAIN = {
  h1: heading(1), h2: heading(2), h3: heading(3), quote: b => [{ ...b, type: 'blockquote' }],
  bulletList: asList(false), bullet_list: asList(false), 'bulleted-list': asList(false), bulleted_list: asList(false), 'ordered-list': asList(true), numbered_list: asList(true),
  expandable: toggle, toggle, details: toggle, section: toggle,
  columns: b => array(b.columns).flatMap(column => Array.isArray(column) ? column : column?.type ? [column] : part(column)),
  steps: b => list(array(b.steps).filter(Boolean).map(step => typeof step === 'string' ? step : ({ content: parts(step.title), children: [...line(...inlineOf(step)), ...inside(step)] })), true),
  tabs: b => array(b.tabs).filter(Boolean).flatMap(part),
  'code-tabs': b => array(b.tabs).filter(Boolean).flatMap(tab => [...bold(tab.label), ...allCodes(tab).flatMap(words => code(tab.language ?? tab.lang, words))]),
  figure: b => [...(b.child ? [b.child] : []), ...inside(b), ...caption(b.caption)],
  equation: b => code('math', b.tex ?? b.value),
  diagram: b => [...code('mermaid', b.source), ...caption(b.caption)],
  diff: b => [...bold(b.file), ...code('diff', b.diff)],
  filetree: b => [...code('', b.text), ...caption(b.legend)],
  terminal: b => [...bold(b.title), ...code('', array(b.lines).filter(l => typeof l === 'string').join('\n')), ...inside(b), ...line(...words1(b.footer))],
  video: (b, image) => [...linked('Video', b.src, image), ...caption(b.caption)],
  asciicast: (b, image) => [...linked('Terminal recording', b.src, image), ...caption(b.caption)],
  action: (b, image) => linked(b.label, b.href, image),
  card: b => [...bold(b.title), ...array(b.slots?.media).filter(Boolean).map(m => m.type ? m : { ...m, type: 'image' }), ...array(b.slots?.title), ...inside(b), ...array(b.slots?.action)],
  cards: b => list(array(b.items).filter(Boolean).map(item => parts(item.title, item.text ?? item.content))),
  notes: b => list(array(b.items).filter(Boolean).map(item => parts(item.label, item.lead, item.text ?? item.content))),
  footnote: b => list(array(b.notes).filter(Boolean).map(item => words1(item.text ?? item.content)), true),
  // Built from the headings of the note, so nothing is missing when it holds no lines of its own.
  toc: b => list(array(b.items).filter(Boolean).map(item => words1(item.text))),
};
// The plain blocks of a block, or null when only its words can be written.
const simple = (block, image = () => null) => Object.hasOwn(PLAIN, block.type) ? PLAIN[block.type](block, image)
  : array(block.blocks).some(b => b?.type) ? toggle(block) : null;
// Every word in a block without a rule: all its text and numbers but the settings.
const SETTINGS = new Set(['id', 'type', 'role', 'locked', 'tone', 'variant', 'style', 'align', 'layout', 'lang', 'language', 'width', 'height', 'color', 'query', 'config', 'mode', 'condition', 'syncKey', 'polyline', 'spark', 'dots']);
const looseWords = value => ['string', 'number'].includes(typeof value) ? String(value) : Array.isArray(value) ? value.map(looseWords).filter(Boolean).join(' ')
  : value && typeof value === 'object' ? Object.keys(value).filter(key => !SETTINGS.has(key)).map(key => looseWords(value[key])).filter(Boolean).join(' ') : '';
const RULED = new Set(['heading', 'paragraph', 'eyebrow', 'byline', 'ingress', 'pullquote', 'list', 'blockquote', 'callout', 'note', 'code', 'divider', 'table', 'image']);
// The parts of a byline.
const itemWords = block => array(block.items).map(looseWords).filter(Boolean).join(' · ');
// The blocks a file holds only as plain text, or only by name: [{ type, count }]. One whose words, address or picture are
// missing from the file is counted too, with `missing: true`.
function reduced(blocks) {
  const found = new Set();
  const walk = list => { for (const block of array(list)) {
    if (!block || typeof block !== 'object' || Array.isArray(block)) continue;
    if (isList(block)) { for (const item of array(block.items)) walk(itemParts(item).children); continue; }
    if (RULED.has(block.type)) { if (['callout', 'note'].includes(block.type)) walk(inside(block)); continue; }
    const inner = simple(block);
    if (inner) walk(inner); else if (block.type) found.add(block);
  } };
  walk(blocks);
  const counted = (nodes, more) => { const types = new Map(); for (const node of nodes) types.set(String(node.type || 'block'), (types.get(String(node.type || 'block')) || 0) + 1); return [...types].map(([type, count]) => ({ type, count, ...more })); };
  return [...counted(found), ...counted([...unwritten(blocks)].filter(node => !found.has(node)), { missing: true })];
}
// Nothing is left out in silence: the note is written once more with every word replaced by a sign of its own, and a sign
// that does not come out in Markdown and in HTML is a word the file lacks. Returns the blocks such words stand in.
const UNSEEN = new Set([...SETTINGS, 'key', 'level', 'start', 'src', 'href', 'docId', 'poster', 'icon', 'spans', 'cols', '_key', '_type']);
const MARKS = new Set(['text', 'strong', 'em', 'strikethrough', 'underline', 'link']);
function unwritten(blocks) {
  const signs = [], lost = new Set(), pictures = [];
  const said = value => ['string', 'number'].includes(typeof value) ? String(value).trim() !== '' : Array.isArray(value) && looseWords(value).trim() !== '';
  const sign = (value, key, owner) => {
    if (['string', 'number'].includes(typeof value)) {
      if (!String(value).trim()) return value;
      signs.push({ owner, key, text: String(value) });
      return `zq${signs.length - 1}qz`;
    }
    // A table's columns by name are how its rows are read.
    if (Array.isArray(value)) return value.map(item => key === 'columns' && typeof item === 'string' ? item : sign(item, key, owner));
    if (!value || typeof value !== 'object') return value;
    const own = value.type && !MARKS.has(value.type) ? value : owner ?? value;
    if (value.type === 'link' && said(value.href) && !safeHref(value.href)) lost.add(value);
    if (value.type === 'image' && value.src) pictures.push(value);
    // An address kept as a flat mark on the text has no rule here.
    if (value.type === 'text') array(value.marks).filter(mark => mark?.type === 'link').forEach(mark => lost.add(mark));
    // Where a node points, and what it falls back on, is not read when it has words to show.
    const shown = ['resolved', 'value', 'text', 'alias', 'label'].some(name => said(value[name])) || (value.type === 'wikilink' && said(value.children));
    const skip = shown ? ['target', 'field', 'anchor', 'fallback'] : said(value.fallback) ? ['target', 'field', 'anchor'] : [];
    skip.push('marks'); if (value.type === 'wikilink' && value.alias) skip.push('children');
    return Object.fromEntries(Object.entries(value).map(([name, inner]) => [name, skip.includes(name) || UNSEEN.has(name) ? inner : sign(inner, name, own)]));
  };
  const copy = array(blocks).map(block => sign(block)), drawn = new Set(), image = block => { drawn.add(block.src); return null; };
  const out = [blockMd, blockHtml].map(write => new Set([...copy.map(block => write(block, image)).join('\n').matchAll(/zq(\d+)qz/g)].map(match => Number(match[1]))));
  const written = signs.map((_, n) => out.every(seen => seen.has(n))), bare = text => text.replace(/\s/g, '');
  for (const picture of pictures) if (!drawn.has(picture.src)) lost.add(picture);
  signs.forEach(({ owner, key, text }, n) => {
    if (written[n] || lost.has(owner)) return;
    // The same words in two of the fields a block keeps its text in are written once.
    const beside = signs.filter((other, i) => written[i] && other.owner === owner).map(other => other.text);
    if (!['value', 'code', 'content', 'text'].includes(key) || (!beside.includes(text) && bare(beside.join('')) !== bare(text))) lost.add(owner);
  });
  return lost;
}
// The one bold line of a callout or note. A note has a label and a lead instead of a title.
const headline = block => [block.title, block.label ?? looseWords(block.slots?.label), block.lead ?? looseWords(block.slots?.lead)].map(part => String(part ?? '').replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean).join(' — ');
const quotedBy = block => [block.attribution, block.cite].filter(by => typeof by === 'string' && by.trim()).map(by => '— ' + by.trim()).join(' ');
// A table's rows as cells. Its header may be in `header` or `columns`, and a row may name its cells by column.
function tableParts(block) {
  const columns = array(block.columns), key = column => column && typeof column === 'object' ? column.key ?? column.id : column;
  const head = [block.head, block.header].find(cells => Array.isArray(cells) && cells.length) || columns.map(c => c && typeof c === 'object' && !Array.isArray(c) && !c.content && !c.text ? Array.isArray(c.label) ? c.label : String(c.label ?? c.title ?? key(c) ?? '') : c);
  const rows = array(block.rows).map(r => Array.isArray(r) ? r : Array.isArray(r?.cells) ? r.cells : r && typeof r === 'object' ? (columns.length ? columns.map(c => r[key(c)]) : Object.keys(r).filter(k => k !== 'id').map(k => r[k])) : []);
  return { head: head.length ? head : null, rows };
}

// ---------- Markdown ----------
// A relative path to an exported note, as relink makes it: encodeURIComponent segments joined by '/', not
// rooted, ends .md. Only the characters encodeURIComponent leaves (plus '/' and %XX) pass, so no ':', '&' or
// white space: a Markdown reader decodes entities in a link target, and 'javascript&#58;x.md' would become
// a live 'javascript:' link.
const isNotePath = href => typeof href === 'string' && /^(?!\/)(?:[A-Za-z0-9\-_.!~*'()\/]|%[0-9A-Fa-f]{2})*\.md$/i.test(href);
// Backslash-escape every character that could start markup, so note text never becomes a link, HTML or emphasis.
// A `(` right after a `]` (or opening a run that may follow one) is escaped too: Barkdown's own small Markdown
// reader ignores backslashes, and `\](` must not read back as a link there either.
const mdText = s => String(s).replace(/[\\`*_[\]<>~|]/g, '\\$&').replace(/&(?=#?\w+;)/g, '\\&').replace(/(^|\\\])\(/g, '$1\\(');
// CommonMark reads a final run of '#' after white space as a heading's closing sequence and drops it, so it is
// escaped: 'Ranked #' stays 'Ranked #' when read back.
const mdHeadingEnd = text => text.replace(/(^|[ \t])(#+)([ \t]*)$/, '$1\\$2$3');
const mdLineStarts = text => text.split('\n').map(line => line.replace(/^(\s*)([#+=-])/, '$1\\$2').replace(/^(\s*\d{1,9})([.)])/, '$1\\$2')).join('\n');
// A link target with ( ) < > or white space percent-encoded: it cannot close early or open a second link,
// under CommonMark or Barkdown's own reader (which knows no <…> form), and the address means the same.
const mdUrl = url => String(url).replace(/[()<>\s]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'));
function codeSpan(value, table) {
  const text = table ? String(value).replace(/\|/g, '\\|') : String(value);
  const longest = Math.max(0, ...(text.match(/`+/g) || []).map(run => run.length));
  const fence = '`'.repeat(longest + 1), pad = /^`|`$/.test(text) ? ' ' : '';
  return fence + pad + text + pad + fence;
}
function inlineMd(nodes, ctx = {}) {
  return (nodes || []).map(n => {
    if (!n || typeof n !== 'object') return mdText(String(n ?? ''));
    const inner = () => inlineMd(n.children, ctx);
    // White space at either end goes outside the marks: CommonMark reads no closing `**` right after a space.
    const wrap = (mark, body) => {
      const [, lead, core, trail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(body);
      return core ? lead + mark + core + mark + trail : body;
    };
    switch (n.type) {
      case 'text': return mdText(textOf(n)).replace(/\n/g, ctx.table ? '<br>' : '  \n');
      case 'hardBreak': return ctx.table ? '<br>' : '  \n';
      case 'code': return codeSpan(textOf(n), ctx.table);
      case 'strong': return wrap('**', inner());
      case 'em': return wrap('*', inner());
      case 'strikethrough': return wrap('~~', inner());
      case 'link': { const href = safeHref(n.href), body = inner(); return href && body ? `[${body}](${mdUrl(href)})` : body; }
      case 'wikilink': return linkWords(n, nodes => inlineMd(nodes, ctx), mdText);
      // A link to another note in the same folder export (exportTree): href is the relative path made there.
      // A notelink that arrives in a paper's own blocks may carry any address, so only a relative .md path with
      // no scheme becomes a link; anything else (javascript:, http:, /abs) is written as its label text.
      case 'notelink': return isNotePath(n.href) ? `[${mdText(n.label)}](${mdUrl(n.href)})` : mdText(n.label ?? '');
      case 'tag': return mdText('#' + (n.name || ''));
      default: return nested(n) ? inlineMd(nested(n), ctx) : mdText(leafWords(n));
    }
  }).join('');
}
const indent = (text, pad) => text.split('\n').map((line, i) => i && line ? pad + line : line).join('\n');
// A list whose numbers are too long for Markdown is written as paragraphs (shared/markdown.js#listNumbers), so it stands
// apart from what is before and after it by a blank line.
const orderedStart = block => block.ordered ? listStart(block.start) : 1;
const isPlain = block => Boolean(block?.ordered) && listNumbers(orderedStart(block)).plain;
// What stands under a list item: usually lists, but any block may, and words alone are a paragraph. All of it is written.
const isList = block => block.type === 'list' || !block.type && Array.isArray(block.items);
const under = children => children.filter(Boolean).map(child => typeof child === 'object' && !Array.isArray(child) ? child : { type: 'paragraph', content: Array.isArray(child) ? child : [{ type: 'text', value: String(child) }] });
function listMd(block, image) {
  const numbers = listNumbers(orderedStart(block));
  return (block.items || []).map((item, n) => {
    const { content, checked, children = [] } = itemParts(item);
    const marker = block.ordered ? `${numbers.at(n)}. ` : '- ', pad = numbers.plain ? '' : ' '.repeat(marker.length);
    const body = (block.task ? (checked ? '[x] ' : '[ ] ') : '') + mdLineStarts(inlineMd(content));
    const parts = under(children), apart = part => Boolean(part) && (!isList(part) || isPlain(part));
    return marker + indent(body + parts.map((part, i) => (numbers.plain || apart(part) || apart(parts[i - 1]) ? '\n\n' : '\n') + (isList(part) ? listMd(part, image) : blockMd(part, image))).join(''), pad);
  }).join(numbers.between);
}
function tableMd(block) {
  const { head, rows } = tableParts(block);
  const width = Math.max(head?.length || 0, ...rows.map(r => r.length), 1);
  const line = cells => '| ' + Array.from({ length: width }, (_, i) => inlineMd(cellInline(cells[i]), { table: true }).replace(/\n/g, ' ') || ' ').join(' | ') + ' |';
  const align = Array.from({ length: width }, (_, i) => { const a = head?.[i]?.align; return a === 'center' ? ':---:' : a === 'right' ? '---:' : '---'; });
  return [line(head || []), '| ' + align.join(' | ') + ' |', ...rows.map(line)].join('\n');
}
// Parts of one quote, a blank quoted line between them.
const quoteMd = parts => parts.filter(Boolean).join('\n\n').split('\n').map(l => l ? '> ' + l : '>').join('\n');
function blockMd(block, image) {
  if (!block || typeof block !== 'object') return '';
  switch (block.type) {
    // A Markdown heading is one line: a line break inside it becomes a space, so the rest stays in the heading.
    case 'heading': return '#'.repeat(headingLevel(block.level)) + ' ' + mdHeadingEnd(inlineMd(inlineOf(block)).replace(/[ \t]*\n[ \t]*/g, ' '));
    case 'paragraph': case 'eyebrow': case 'byline': case 'ingress': case 'pullquote': {
      const body = inlineMd(inlineOf(block)) || mdText(itemWords(block)), by = quotedBy(block);
      return mdLineStarts(body) + (by ? '\n\n' + mdText(by) : '');
    }
    case 'list': return listMd(block, image);
    case 'blockquote': return quoteMd([mdLineStarts(inlineMd(inlineOf(block))), ...inside(block).map(b => blockMd(b, image)), mdText(quotedBy(block))]);
    case 'callout': case 'note': {
      // The title is one bold line: line breaks become spaces and end spaces are dropped, since CommonMark reads
      // no closing `**` right after a space.
      const title = headline(block);
      const lines = [...(title ? ['**' + mdText(title) + '**'] : []), ...mdLineStarts(inlineMd(inlineOf(block))).split('\n').filter((l, i, a) => l || a.length > 1)];
      const all = [lines.join('\n'), ...inside(block).map(b => blockMd(b, image))];
      return all.some(Boolean) ? quoteMd(all) : '';
    }
    case 'code': {
      const lang = String(codeLang(block) ?? '').replace(/[^\w+#.-]/g, '');
      return allCodes(block).map(value => {
        const fence = '`'.repeat(Math.max(3, ...(value.match(/`{3,}/g) || []).map(run => run.length + 1)));
        return fence + lang + '\n' + value + '\n' + fence;
      }).join('\n\n');
    }
    case 'divider': return '---';
    case 'table': return tableMd(block);
    case 'image': {
      const ref = image(block), alt = mdText(block.alt || '');
      return [ref ? `![${alt}](${mdUrl(ref)})` : `*[picture: ${alt || 'unavailable'}]*`, ...caption(block.caption).map(b => blockMd(b, image))].join('\n\n');
    }
    default: {
      const inner = simple(block, image), text = inner ? '' : looseWords(block);
      return inner ? inner.map(b => blockMd(b, image)).filter(Boolean).join('\n\n') : text ? mdLineStarts(mdText(text)) : block.type ? `*[${mdText(block.type)}]*` : '';
    }
  }
}
// `image(block)` gives the address to write for a picture block (or null).
// An empty heading or paragraph (a new note's blank title row and first line) is left out rather than written
// as a bare `#` or a blank line, so the first heading with words decides whether the title is added.
// A paragraph that holds only a link to a note (a wikilink or notelink, whose words are its label) is not blank.
const content = blocks => (Array.isArray(blocks) ? blocks : []).filter(b => !(['heading', 'paragraph'].includes(b?.type) && !blocksToText([b]).trim() && !inlineMd(inlineOf(b)).trim()));
// A leading level-1 heading stands in for the title only when it is the title: the title block, or a heading with
// the title's words. A note that opens on '## Section', or on an H1 with other words, still gets its title first;
// otherwise the title is missing from the file and Markdown import (main/markdown-import.js) takes that H1 instead.
const words = text => String(text ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
const opensWithTitle = (list, title) => list[0]?.type === 'heading' && (Number(list[0].level) || 2) === 1 &&
  (list[0].role === 'title' || words(blocksToText([list[0]])) === words(title));
function toMarkdown(blocks, { title, image = () => null } = {}) {
  const list = content(blocks);
  const parts = list.map(b => blockMd(b, image)).filter(Boolean);
  if (title && !opensWithTitle(list, title)) parts.unshift('# ' + mdHeadingEnd(mdText(title)));
  return parts.join('\n\n') + '\n';
}

// ---------- HTML ----------
function inlineHtml(nodes) {
  return (nodes || []).map(n => {
    if (!n || typeof n !== 'object') return escapeHtml(String(n ?? ''));
    const inner = () => inlineHtml(n.children);
    switch (n.type) {
      case 'text': return escapeHtml(textOf(n)).replace(/\n/g, '<br>');
      case 'hardBreak': return '<br>';
      case 'code': return `<code>${escapeHtml(textOf(n))}</code>`;
      case 'strong': return `<strong>${inner()}</strong>`;
      case 'em': return `<em>${inner()}</em>`;
      case 'strikethrough': return `<s>${inner()}</s>`;
      case 'underline': return `<u>${inner()}</u>`;
      case 'link': { const href = safeHref(n.href); return href ? `<a href="${escapeHtml(href)}">${inner()}</a>` : inner(); }
      case 'wikilink': return linkWords(n, inlineHtml, escapeHtml);
      case 'notelink': return escapeHtml(n.label ?? '');
      case 'tag': return escapeHtml('#' + (n.name || ''));
      default: return nested(n) ? inlineHtml(nested(n)) : escapeHtml(leafWords(n));
    }
  }).join('');
}
function listHtml(block, image) {
  const tag = block.ordered ? 'ol' : 'ul', start = orderedStart(block) !== 1 ? ` start="${orderedStart(block)}"` : '';
  return `<${tag}${start}${block.task ? ' class="tasks"' : ''}>` + (block.items || []).map(item => {
    const { content, checked, children = [] } = itemParts(item);
    return '<li>' + (block.task ? `<input type="checkbox" disabled${checked ? ' checked' : ''}> ` : '') + inlineHtml(content) + under(children).map(part => isList(part) ? listHtml(part, image) : blockHtml(part, image)).join('') + '</li>';
  }).join('') + `</${tag}>`;
}
function tableHtml(block) {
  const style = cell => ['center', 'right'].includes(cell?.align) ? ` style="text-align:${cell.align}"` : '';
  const row = (cells, tag) => '<tr>' + cells.map(c => `<${tag}${style(c)}>${inlineHtml(cellInline(c))}</${tag}>`).join('') + '</tr>';
  const { head, rows } = tableParts(block);
  return '<table>' + (head ? `<thead>${row(head, 'th')}</thead>` : '') + `<tbody>${rows.map(r => row(r, 'td')).join('')}</tbody></table>`;
}
function blockHtml(block, image) {
  if (!block || typeof block !== 'object') return '';
  switch (block.type) {
    case 'heading': { const level = headingLevel(block.level); return `<h${level}>${inlineHtml(inlineOf(block))}</h${level}>`; }
    case 'paragraph': return `<p>${inlineHtml(inlineOf(block))}</p>`;
    case 'eyebrow': case 'byline': case 'ingress': case 'pullquote': return `<p class="${block.type}">${inlineHtml(inlineOf(block)) || escapeHtml(itemWords(block))}</p>${quotedBy(block) ? `<p>${escapeHtml(quotedBy(block))}</p>` : ''}`;
    case 'list': return listHtml(block, image);
    case 'blockquote': return `<blockquote><p>${inlineHtml(inlineOf(block))}</p>${inside(block).map(b => blockHtml(b, image)).join('')}${quotedBy(block) ? `<p>${escapeHtml(quotedBy(block))}</p>` : ''}</blockquote>`;
    case 'callout': case 'note': return `<aside class="callout">${headline(block) ? `<p><strong>${escapeHtml(headline(block))}</strong></p>` : ''}<p>${inlineHtml(inlineOf(block))}</p>${inside(block).map(b => blockHtml(b, image)).join('')}</aside>`;
    case 'code': { const lang = String(codeLang(block) ?? '').replace(/[^\w+#.-]/g, ''); return allCodes(block).map(value => `<pre><code${lang ? ` class="language-${escapeHtml(lang)}"` : ''}>${escapeHtml(value)}</code></pre>`).join(''); }
    case 'divider': return '<hr>';
    case 'table': return tableHtml(block);
    case 'image': {
      const src = image(block), width = Number(block.width);
      return (src ? `<p><img src="${escapeHtml(src)}" alt="${escapeHtml(block.alt || '')}"${Number.isFinite(width) && width > 0 ? ` width="${Math.round(width)}"` : ''}></p>` : `<p class="missing">[picture: ${escapeHtml(block.alt || 'unavailable')}]</p>`) + caption(block.caption).map(b => blockHtml(b, image)).join('');
    }
    default: {
      const inner = simple(block, image), text = inner ? '' : looseWords(block);
      return inner ? inner.map(b => blockHtml(b, image)).join('\n') : text ? `<p>${escapeHtml(text)}</p>` : block.type ? `<p class="missing">[${escapeHtml(block.type)}]</p>` : '';
    }
  }
}
function toHtml(blocks, { image = () => null } = {}) { return content(blocks).map(b => blockHtml(b, image)).join('\n'); }
const STYLE = 'body{font:16px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif;color:#1d1d1f;background:#fff;max-width:760px;margin:40px auto;padding:0 20px}h1,h2,h3{line-height:1.25}img{max-width:100%;height:auto}pre{background:#f4f4f5;padding:12px 14px;border-radius:6px;overflow-x:auto;white-space:pre-wrap}code{font:13px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace}table{border-collapse:collapse;margin:1em 0}th,td{border:1px solid #d4d4d8;padding:6px 10px;text-align:left;vertical-align:top}blockquote,.callout{margin:1em 0;padding:4px 14px;border-left:3px solid #d4d4d8;color:#3f3f46}.callout{background:#f4f4f5;border-radius:6px}ul.tasks{list-style:none;padding-left:1.2em}.missing{color:#71717a;font-style:italic}a{color:#2563eb}@media print{body{margin:0;max-width:none}}';
// A standalone page. `remote: false` (the PDF) forbids every request but embedded pictures.
function htmlDocument({ title, blocks, image, remote = true }) {
  const list = content(blocks);
  const csp = `default-src 'none'; img-src data:${remote ? ' https: http:' : ''}; style-src 'unsafe-inline'`;
  const heading = title && !opensWithTitle(list, title) ? `<h1>${escapeHtml(title)}</h1>\n` : '';
  return `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="${csp}">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${escapeHtml(title || 'Note')}</title>\n<style>${STYLE}</style>\n</head>\n<body>\n<article>\n${heading}${toHtml(list, { image })}\n</article>\n</body>\n</html>\n`;
}

// printToPDF options for an exported note: its title at the top of every page and "Page n of m" at the bottom
// (Chromium fills the pageNumber and totalPages spans). The title is escaped here because the header is HTML;
// the margins leave room so the header and footer never cover the text. Header styles must set a font size.
function pdfOptions(title) {
  const band = 'box-sizing:border-box;width:100%;padding:0 0.6in;font:9px Helvetica,Arial,sans-serif;color:#71717a';
  return {
    printBackground: true, pageSize: 'A4', displayHeaderFooter: true,
    margins: { top: 0.8, bottom: 0.8, left: 0.6, right: 0.6 },
    headerTemplate: `<div style="${band};white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escapeHtml(String(title || '').trim() || 'Note')}</div>`,
    footerTemplate: `<div style="${band};text-align:center">Page <span class="pageNumber"></span> of <span class="totalPages"></span></div>`,
  };
}

// ---------- pictures ----------
function sniff(bytes) {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', ext: 'png' };
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (/^GIF8[79]a/.test(bytes.toString('latin1', 0, 6))) return { mime: 'image/gif', ext: 'gif' };
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return { mime: 'image/webp', ext: 'webp' };
  return null;
}
// The bytes of one picture, or null. The note's own server gets the token (and no redirects);
// anywhere else is asked without credentials. Only PNG, JPEG, GIF and WebP are taken, by their bytes.
async function fetchImage(src, { server, token, fetch }) {
  try {
    const data = /^data:image\/[\w.+-]+;base64,([A-Za-z0-9+/=\s]+)$/i.exec(String(src || '').trim());
    if (data) { const bytes = Buffer.from(data[1], 'base64'); const type = bytes.length <= MAX_IMAGE_BYTES && sniff(bytes); return type ? { bytes, ...type } : null; }
    const url = resolveSrc(src, server); if (!url) return null;
    const own = Boolean(server) && new URL(url).origin === new URL(server).origin;
    const response = await fetch(url, { headers: own && token ? { authorization: `Bearer ${token}` } : {}, redirect: own ? 'error' : 'follow', signal: AbortSignal.timeout(20000) });
    if (!response.ok || Number(response.headers.get('content-length')) > MAX_IMAGE_BYTES) return null;
    const bytes = Buffer.from(await response.arrayBuffer());
    const type = bytes.length <= MAX_IMAGE_BYTES && sniff(bytes);
    return type ? { bytes, ...type } : null;
  } catch { return null; }
}
async function fetchImages(blocks, options) {
  const found = new Map();
  // A picture may stand anywhere: in a column, a toggle, a figure, under a list item. In a card it has no type.
  const pictures = (value, key) => Array.isArray(value) ? value.flatMap(item => pictures(item, key)) : !value || typeof value !== 'object' ? []
    : value.type === 'image' || (key === 'media' && !value.type) ? [value] : Object.keys(value).flatMap(name => pictures(value[name], name));
  for (const block of pictures(blocks)) if (block.src && !found.has(block.src)) found.set(block.src, await fetchImage(block.src, options));
  return found;
}
// A new folder beside the file; an existing folder is never reused or written into.
function makeFolder(filePath, fs) {
  const dir = path.dirname(filePath), base = path.basename(filePath, path.extname(filePath)) || 'note';
  for (let i = 1; i < 1000; i++) {
    const name = `${base}_files${i > 1 ? '-' + i : ''}`;
    try { fs.mkdirSync(path.join(dir, name)); return name; } catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  throw new Error('Could not make a new folder for the pictures beside ' + path.basename(filePath));
}
// Windows reserves device names (CON, AUX, COM1, ...) even with an extension, so 'Con.md' cannot be saved there.
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;
const fileName = title => {
  const name = String(title || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/^[\s.-]+|[\s.]+$/g, '').slice(0, 80) || 'Note';
  return RESERVED.test(name) ? name.replace(/^[^.]+/, stem => stem + '_') : name;
};

// paper: { title, blocks } as barkpark:get returns it. format: markdown | html | pdf | copy.
// chooseFile({ defaultName, filters }) -> chosen path or null; printPdf(html, title) -> Buffer; writeClipboard(text).
async function exportNote({ paper, format, server = '', token = '', fetch = globalThis.fetch, chooseFile, printPdf, writeClipboard, fs = require('fs') }) {
  if (!Array.isArray(paper?.blocks)) throw new Error(paper?.html ? 'This paper is stored as HTML. Convert it to blocks before exporting it.' : 'This note has no content to export yet.');
  const blocks = structuredClone(paper.blocks), title = String(paper.title || '').trim();
  if (format === 'copy') {
    const markdown = toMarkdown(blocks, { title, image: b => resolveSrc(b.src, server) });
    await writeClipboard(markdown);
    return { format, copied: true, characters: markdown.length, reduced: reduced(blocks) };
  }
  const kind = FORMATS[format];
  if (!kind) throw new Error('Unknown export format: ' + format);
  const filePath = await chooseFile({ defaultName: fileName(title) + '.' + kind.ext, filters: [{ name: kind.name, extensions: [kind.ext] }] });
  if (!filePath) return null;
  const images = await fetchImages(blocks, { server, token, fetch });
  const taken = [...images.values()].filter(Boolean).length, missing = images.size - taken;
  const result = { format, filePath, folder: null, images: taken, missing, reduced: reduced(blocks) };
  if (format === 'markdown') {
    const refs = new Map();
    if (taken) {
      result.folder = makeFolder(filePath, fs);
      let n = 0;
      try {
        for (const [src, image] of images) {
          if (!image) continue;
          const name = `image-${++n}.${image.ext}`;
          fs.writeFileSync(path.join(path.dirname(filePath), result.folder, name), image.bytes, { flag: 'wx' });
          refs.set(src, encodeURIComponent(result.folder) + '/' + name);
        }
      } catch (error) { fs.rmSync(path.join(path.dirname(filePath), result.folder), { recursive: true, force: true }); throw error; }
    }
    const markdown = toMarkdown(blocks, { title, image: b => refs.get(b.src) || resolveSrc(b.src, server) });
    try { fs.writeFileSync(filePath, markdown); } catch (error) { if (result.folder) fs.rmSync(path.join(path.dirname(filePath), result.folder), { recursive: true, force: true }); throw error; }
    return result;
  }
  const embedded = b => { const image = images.get(b.src); return image ? `data:${image.mime};base64,${image.bytes.toString('base64')}` : null; };
  if (format === 'html') {
    fs.writeFileSync(filePath, htmlDocument({ title, blocks, image: b => embedded(b) || resolveSrc(b.src, server) }));
    return result;
  }
  const pdf = await printPdf(htmlDocument({ title, blocks, image: embedded, remote: false }), title);
  fs.writeFileSync(filePath, pdf);
  return result;
}

// ---------- a page with its sub-pages ----------
// tree: { id, title, paperOwner?, children: [tree] } from Pages. readNote(node) -> paper ({ title, blocks }) or throws.
// chooseFolder() -> an existing folder or null. Each note becomes '<Title>.md'; a note with sub-pages also gets a
// new folder '<Title>/' beside it holding theirs (Parent.md beside Parent/Child.md). Pictures go into a 'media'
// folder in the note's own folder; wikilinks between exported notes become relative .md links. A sub-page that
// cannot be read, or holds no blocks, is skipped with its own sub-pages and named in `skipped`. Nothing that
// already exists is written into or over: the top note and a media folder in the chosen folder get a number.
async function exportTree({ tree, readNote, chooseFolder, server = '', token = '', fetch = globalThis.fetch, fs = require('fs') }) {
  const root = await chooseFolder();
  if (!root) return null;
  const skipped = [], entries = [], seen = new Set();
  const gather = async (node, depth) => {
    let paper = null, failure = null;
    try { paper = await readNote(node); } catch (error) { failure = error; }
    if (!Array.isArray(paper?.blocks)) {
      if (!depth) throw failure || new Error(paper?.html ? 'This paper is stored as HTML. Convert it to blocks before exporting it.' : 'This note has no content to export yet.');
      skipped.push(String(node?.title || paper?.title || node?.id || 'Untitled'));
      return null;
    }
    const entry = { ids: [node.id, paper.id, paper.slug].filter(Boolean).map(String), title: String(paper.title || node.title || '').trim(), blocks: structuredClone(paper.blocks), children: [] };
    entries.push(entry);
    entry.ids.forEach(id => seen.add(id));
    for (const child of Array.isArray(node.children) ? node.children : []) {
      if (!child || seen.has(String(child.id)) || depth >= 32) continue;
      const kid = await gather(child, depth + 1);
      if (kid) entry.children.push(kid);
    }
    return entry;
  };
  const top = await gather(tree, 0);
  // Names: a sibling with the same title gets ' 2', ' 3'; 'media' stays free for the pictures folder.
  const unique = (base, taken) => { for (let i = 1; ; i++) { const name = i > 1 ? `${base} ${i}` : base; if (!taken(name)) return name; } };
  top.dir = [];
  top.stem = unique(fileName(top.title), name => fs.existsSync(path.join(root, name + '.md')) || fs.existsSync(path.join(root, name)));
  const place = entry => {
    const used = new Set(['media']);
    for (const kid of entry.children) {
      kid.dir = [...entry.dir, entry.stem];
      kid.stem = unique(fileName(kid.title), name => used.has(name.toLowerCase()));
      used.add(kid.stem.toLowerCase());
      place(kid);
    }
  };
  place(top);
  const byId = new Map();
  for (const entry of entries) for (const id of entry.ids) if (!byId.has(id)) byId.set(id, entry);
  const relink = (value, from) => {
    if (Array.isArray(value)) return value.map(v => relink(v, from));
    if (!value || typeof value !== 'object') return value;
    const to = value.type === 'wikilink' ? byId.get(String(value.docId || value.target || '')) : null;
    if (to) {
      const href = path.posix.relative('/' + from.dir.join('/'), '/' + [...to.dir, to.stem + '.md'].join('/')).split('/').map(encodeURIComponent).join('/');
      const label = value.alias || plain(value.children) || to.title || to.stem;
      return { type: 'notelink', href, label, fallback: label };
    }
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, relink(v, from)]));
  };
  const result = { format: 'markdown-tree', folder: root, filePath: path.join(root, top.stem + '.md'), notes: 0, images: 0, missing: 0, skipped, reduced: reduced(entries.flatMap(entry => entry.blocks)) };
  const created = [], media = new Map();
  try {
    for (const entry of entries) {
      const dir = path.join(root, ...entry.dir);
      if (entry.children.length) { fs.mkdirSync(path.join(dir, entry.stem)); if (entry === top) created.push(path.join(dir, entry.stem)); }
      const images = await fetchImages(entry.blocks, { server, token, fetch }), refs = new Map();
      let n = 0;
      for (const [src, image] of images) {
        if (!image) { result.missing++; continue; }
        const key = entry.dir.join('/');
        if (!media.has(key)) {
          const name = unique('media', candidate => entry.dir.length ? false : fs.existsSync(path.join(root, candidate)));
          fs.mkdirSync(path.join(dir, name));
          if (!entry.dir.length) created.push(path.join(dir, name));
          media.set(key, name);
        }
        const file = `${entry.stem}-${++n}.${image.ext}`;
        fs.writeFileSync(path.join(dir, media.get(key), file), image.bytes, { flag: 'wx' });
        refs.set(src, encodeURIComponent(media.get(key)) + '/' + encodeURIComponent(file));
        result.images++;
      }
      const markdown = toMarkdown(relink(entry.blocks, entry), { title: entry.title, image: b => refs.get(b.src) || resolveSrc(b.src, server) });
      fs.writeFileSync(path.join(dir, entry.stem + '.md'), markdown, { flag: 'wx' });
      if (entry === top) created.push(result.filePath);
      result.notes++;
    }
  } catch (error) { for (const made of created) fs.rmSync(made, { recursive: true, force: true }); throw error; }
  return result;
}

module.exports = { reduced, exportNote, exportTree, toMarkdown, toHtml, htmlDocument, pdfOptions, safeHref, fileName };
