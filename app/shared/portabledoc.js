// PortableDoc (Barkpark paper blocks) <-> markdown, via the ProseMirror JSON the markdown module already produces.
// Wire shapes follow api/assets/paper-editor/src/convert.js: inline text is {type:"text", value}, marks nest as
// {type:"strong"|"em"|"strikethrough"|"underline", children} and {type:"link", href, children}; code is a leaf {type:"code", value}.
const { markdownToDoc, headingLevel, listStart, listNumbers } = require('./markdown');

function pmInlineToPd(nodes) {
  const out = [];
  for (const node of nodes || []) {
    if (node.type === 'hardBreak') { out.push({ type: 'text', value: '\n' }); continue; }
    if (node.type !== 'text') throw new Error('Cannot convert inline node: ' + node.type);
    const marks = node.marks || [];
    for (const mark of marks) if (!['code', 'link', 'bold', 'italic', 'underline', 'strike'].includes(mark.type)) throw new Error('Cannot convert inline mark: ' + mark.type);
    const code = marks.find(m => m.type === 'code');
    let leaf = code ? { type: 'code', value: node.text || '' } : { type: 'text', value: node.text || '' };
    const wrappers = marks.filter(m => m.type !== 'code');
    const order = ['link', 'bold', 'italic', 'underline', 'strike'];
    wrappers.sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type));
    for (let i = wrappers.length - 1; i >= 0; i--) {
      const m = wrappers[i];
      if (m.type === 'bold') leaf = { type: 'strong', children: [leaf] };
      else if (m.type === 'italic') leaf = { type: 'em', children: [leaf] };
      else if (m.type === 'strike') leaf = { type: 'strikethrough', children: [leaf] };
      else if (m.type === 'underline') leaf = { type: 'underline', children: [leaf] };
      else if (m.type === 'link') leaf = { type: 'link', href: m.attrs?.href || '', children: [leaf] };
    }
    out.push(leaf);
  }
  return out;
}

function pdInlineToText(nodes) {
  return (nodes || []).map(n => {
    if (!n || typeof n !== 'object') return String(n ?? '');
    if (n.type === 'text' || n.type === 'code') return n.value || '';
    if (n.type === 'tag') return '#' + (n.name || '');
    if (n.children) return pdInlineToText(n.children);
    return n.value || n.fallback || '';
  }).join('');
}

// A link to a note shows its alias, else its own words, else the note's name. Written [[name]], or [[name|words]] when
// the words are others.
const wikilinkWords = node => String(node.alias || pdInlineToText(node.children) || node.target || '');
function wikilinkMarkdown(node) {
  const words = wikilinkWords(node), target = String(node.target || '');
  return '[[' + (target && words !== target ? target + '|' + words : words) + ']]';
}
// Text that opens a line with a number and a point ("17. mai") would read as a list, so the point is escaped.
const textLines = markdown => markdown.replace(/^([^\S\n]*\d{1,9})(?=[.)]\s)/gm, '$1\\');
function pdInlineToMarkdown(nodes) {
  return (nodes || []).map(n => {
    if (!n || typeof n !== 'object') return String(n ?? '');
    switch (n.type) {
      case 'text': return (n.value || '').replace(/\n/g, '  \n');
      case 'code': return '`' + (n.value || '') + '`';
      case 'strong': return '**' + pdInlineToMarkdown(n.children) + '**';
      case 'em': return '*' + pdInlineToMarkdown(n.children) + '*';
      case 'strikethrough': return '~~' + pdInlineToMarkdown(n.children) + '~~';
      case 'underline': return pdInlineToMarkdown(n.children);
      case 'link': return '[' + pdInlineToMarkdown(n.children) + '](' + (n.href || '') + ')';
      case 'wikilink': return wikilinkMarkdown(n);
      case 'tag': return '#' + (n.name || '');
      default: return n.children ? pdInlineToMarkdown(n.children) : (n.value || n.fallback || '');
    }
  }).join('');
}

function inlineOf(block) {
  if (Array.isArray(block.content)) return block.content;
  if (typeof block.text === 'string') return [{ type: 'text', value: block.text }];
  if (typeof block.content === 'string') return [{ type: 'text', value: block.content }];
  return [];
}

function paragraphContent(nodes, context) {
  if ((nodes || []).some(node => node.type !== 'paragraph')) throw new Error('Cannot convert nested content in ' + context);
  return (nodes || []).flatMap((node, index) => [...(index ? [{ type: 'text', value: '\n' }] : []), ...pmInlineToPd(node.content)]);
}

// What is written to a Paper must be exact, so an odd start is refused here. Reading one never fails (listStart).
function exactListStart(start) {
  if (start == null) return 1;
  if (!Number.isSafeInteger(start) || start < 0) throw new Error('Cannot convert invalid ordered list start');
  return start;
}

function pmListToPd(node) {
  const task = node.type === 'taskList';
  const ordered = node.type === 'orderedList';
  const start = ordered ? exactListStart(node.attrs?.start) : 1;
  return { type: 'list', ordered, ...(start !== 1 ? { start } : {}), ...(task ? { task: true } : {}),
    items: (node.content || []).map(item => {
      const [body, ...children] = item.content || [];
      if (item.type !== (task ? 'taskItem' : 'listItem') || body?.type !== 'paragraph' ||
          children.some(child => !['bulletList', 'orderedList', 'taskList'].includes(child.type))) {
        throw new Error('Cannot convert multi-paragraph or non-list child in list item');
      }
      const content = pmInlineToPd(body.content);
      return task || children.length ? { content, ...(task ? { checked: item.attrs?.checked === true } : {}),
        ...(children.length ? { children: children.map(pmListToPd) } : {}) } : content;
    }) };
}

function pmTableToPd(node) {
  const rows = node.content || [];
  if (!rows.length || rows.some(row => row.type !== 'tableRow' || !row.content?.length)) throw new Error('Cannot convert malformed table');
  const width = rows[0].content.length;
  if (rows.some(row => row.content.length !== width)) throw new Error('Cannot convert ragged table');
  const cells = rows.map(row => row.content.map(cell => {
    if (!['tableHeader', 'tableCell'].includes(cell.type) || (cell.attrs?.colspan || 1) !== 1 || (cell.attrs?.rowspan || 1) !== 1 || cell.attrs?.textAlign || cell.attrs?.colwidth || (cell.attrs?.align != null && !['left', 'center', 'right'].includes(cell.attrs.align))) throw new Error('Cannot convert unsupported table cell');
    const content = paragraphContent(cell.content, 'table cell');
    return ['center', 'right'].includes(cell.attrs?.align) ? { content, align: cell.attrs.align } : content;
  }));
  const hasHead = rows[0].content.every(cell => cell.type === 'tableHeader');
  if (rows.some((row, index) => row.content.some(cell => cell.type !== (hasHead && index === 0 ? 'tableHeader' : 'tableCell')))) throw new Error('Cannot convert mixed table headers');
  return { type: 'table', ...(hasHead ? { head: cells.shift() } : {}), rows: cells };
}

// Validate every nested node before constructing operations; unsupported content
// must never disappear from an otherwise valid mixed document.

function pmDocToBlocks(doc) {
  const blocks = [];
  for (const node of doc?.content || []) {
    switch (node.type) {
      case 'heading': {
        const content = pmInlineToPd(node.content);
        // Plain headings keep their established text carrier. Formatting needs
        // the native inline carrier; flattening it silently loses marks/links.
        blocks.push({ type: 'heading', level: headingLevel(node.attrs?.level),
          ...(content.some(part => part.type !== 'text') ? { content } : { text: pdInlineToText(content) }),
          ...(['center', 'right'].includes(node.attrs?.textAlign) ? { align: node.attrs.textAlign } : {}) });
        break;
      }
      case 'table': blocks.push(pmTableToPd(node)); break;
      case 'paragraph': blocks.push({ type: 'paragraph', content: pmInlineToPd(node.content),
        ...(['center', 'right'].includes(node.attrs?.textAlign) ? { align: node.attrs.textAlign } : {}) }); break;
      case 'bulletList': case 'orderedList': case 'taskList':
        blocks.push(pmListToPd(node));
        break;
      case 'blockquote':
        if (node.content?.length !== 1 || node.content[0].type !== 'paragraph') throw new Error('Cannot convert multi-paragraph or nested blockquote');
        blocks.push({ type: 'blockquote', content: pmInlineToPd(node.content[0].content) }); break;
      // Paper's code node and ops contract use `lang`, not `language`.
      // Omit an empty language just as the native editor does on save.
      case 'codeBlock': blocks.push({ type: 'code', ...(node.attrs?.language ? { lang: node.attrs.language } : {}), value: (node.content || []).map(t => t.text || '').join('') }); break;
      case 'horizontalRule': blocks.push({ type: 'divider' }); break;
      default: throw new Error('Cannot convert block: ' + node.type);
    }
  }
  return blocks;
}

// A Markdown quote of several paragraphs is one Paper quote with a blank line between them, so its links and marks stay.
// Only for Markdown: the library switch (pmDocToBlocks) refuses such a legacy quote.
const oneQuote = node => node.type === 'blockquote' && node.content?.length > 1 && node.content.every(part => part.type === 'paragraph')
  ? { ...node, content: [{ type: 'paragraph', content: node.content.flatMap((part, i) => [...(i ? [{ type: 'hardBreak' }, { type: 'hardBreak' }] : []), ...(part.content || [])]) }] } : node;
function markdownToBlocks(markdown) { return pmDocToBlocks({ type: 'doc', content: markdownToDoc(markdown, { strictPortable: true }).content.map(oneQuote) }); }

// Markdown export is offered only when parsing it back preserves each table cell.
// Normalize carrier/string and adjacent text segmentation, not content or marks.
function tableCellSignature(cell) {
  if (cell != null && !['string', 'number', 'object'].includes(typeof cell)) throw new Error('Markdown export cannot preserve this cell value.');
  const nodes = Array.isArray(cell) ? cell : typeof cell === 'string' || typeof cell === 'number' ? [{ type: 'text', value: String(cell) }] : inlineOf(cell || {});
  const runs = [];
  function walk(items, marks = []) {
    for (const node of items) {
      if (!node || typeof node !== 'object') throw new Error('Markdown export cannot preserve this table inline value.');
      if (['text', 'code'].includes(node.type)) {
        if (typeof node.value !== 'string' || Object.keys(node).some(key => !['type', 'value'].includes(key))) throw new Error('Markdown export cannot preserve table inline metadata.');
        const signature = JSON.stringify([...marks, ...(node.type === 'code' ? ['code'] : [])].sort());
        if (runs.at(-1)?.marks === signature) runs.at(-1).text += node.value;
        else if (node.value) runs.push({ text: node.value, marks: signature });
      } else if (['strong', 'em', 'strikethrough', 'link'].includes(node.type) && Array.isArray(node.children)) {
        if (Object.keys(node).some(key => !['type', 'children', ...(node.type === 'link' ? ['href'] : [])].includes(key))) throw new Error('Markdown export cannot preserve table inline metadata.');
        walk(node.children, [...marks, node.type === 'link' ? 'link:' + node.href : node.type]);
      } else throw new Error('Markdown export cannot preserve table inline type ' + node.type);
    }
  }
  walk(nodes);
  return { align: cell?.align || 'left', runs };
}

// ---- Code blocks written by other tools ----
// Barkpark takes a code block's code from the first of these fields that is not blank. Our own blocks use `value`.
const CODE_FIELDS = ['value', 'code', 'content', 'text'];
const codeText = value => (typeof value === 'string' ? value : typeof value === 'number' ? String(value)
  : Array.isArray(value) ? value.map(node => (node && typeof node === 'object' && !Array.isArray(node) ? nodeText(node) : codeText(node))).join('') : '');
const nodeText = node => ['value', 'text', 'content', 'children'].map(key => codeText(node[key])).find(Boolean) ?? '';
// The different codes a block holds, the shown one first: `{ field, words }`. Normally one.
function codeOf(block) {
  const found = CODE_FIELDS.map(field => ({ field, words: codeText(block?.[field]) })).filter(({ words }) => words.trim());
  return found.filter(({ words }, i) => found.findIndex(other => other.words === words) === i);
}
const codeLang = block => block.lang ?? block.language;
// The shown code, also when it is only white space or stands in a field in a form the editor does not read.
const codeWords = block => codeOf(block)[0]?.words ?? CODE_FIELDS.map(field => codeText([block?.[field]])).find(Boolean) ?? '';
// Every code a block holds, for a file or a reader; an empty block is still a block.
const allCodes = block => (codeOf(block).length ? codeOf(block).map(({ words }) => words) : [codeWords(block)]);

// The rest of this part is for the vendored editor (renderer/vendor/bp-paper-editor.bundle.js), which reads only `value` and
// `lang`, also for code inside tabs, steps, callouts and lists. Delete them, their use in renderer/src/tabs/paper.js and tests/code-blocks.test.mjs's editor cases once a
// bundle that reads all four fields is vendored.
function mapCode(value, change) {
  if (Array.isArray(value)) { const next = value.map(item => mapCode(item, change)); return next.some((item, i) => item !== value[i]) ? next : value; }
  if (!value || typeof value !== 'object') return value;
  if (value.type === 'code') return change(value);
  let out = value;
  for (const key of Object.keys(value)) { const next = mapCode(value[key], change); if (next !== value[key]) out = { ...out, [key]: next }; }
  return out;
}
// The blocks as the editor reads them. The note itself is not changed.
const forEditor = blocks => mapCode(blocks, block => {
  const [shown] = codeOf(block), lang = codeLang(block);
  if ((!shown || shown.field === 'value') && lang === block.lang) return block;
  return { ...block, ...(shown ? { value: shown.words } : {}), ...(lang != null ? { lang } : {}) };
});
// Every code block in `list`, at any depth, by id.
const codeById = list => { const found = new Map(); mapCode(list, block => { if (block.id) found.set(block.id, block); return block; }); return found; };
// The editor's ops for a note that holds `blocks`: code that was shown and edited is in `value` alone from now on, and
// another code in the same block stays where it is. `kept`: whole blocks from a retained draft; one kept without its
// code, by a version that did not show it, gets it back. `editor`: the blocks the editor showed before these ops.
function fromEditor(ops, blocks, { kept = false, editor = [] } = {}) {
  const stored = codeById(blocks), edited = codeById(editor);
  const older = block => CODE_FIELDS.slice(1).filter(field => codeText(block[field]).trim());
  const shownIn = block => (edited.has(block.id) ? codeText(edited.get(block.id).value) : codeOf(block)[0]?.words);
  // The older fields of a block that hold what the editor showed, and nothing else, such as a link. All others are another code.
  const plain = value => !Array.isArray(value) || value.every(node => typeof node === 'string' || (node?.type === 'text' && Object.keys(node).every(key => ['type', 'value', 'text'].includes(key))));
  const shownFields = was => older(was).filter(field => codeText(was[field]) === shownIn(was) && plain(was[field]));
  const whole = block => {
    const was = stored.get(block.id), gone = was ? shownFields(was) : [];
    const stay = !was ? [] : older(was).filter(field => (kept && !codeOf(block).length) || !gone.includes(field));
    return stay.length ? { ...block, ...Object.fromEntries(stay.map(field => [field, was[field]])) } : block;
  };
  return ops.map(op => {
    const was = op.op === 'patch-block' && stored.get(op.id);
    if (!was) return { ...op, ...(op.patch ? { patch: mapCode(op.patch, whole) } : {}), ...(op.block ? { block: mapCode(op.block, whole) } : {}) };
    const moved = 'value' in op.patch ? shownFields(was) : [];
    return { ...op, patch: { ...op.patch, ...Object.fromEntries(moved.map(field => [field, field === 'content' ? [] : ''])), ...('value' in op.patch && was.language != null ? { lang: op.patch.lang ?? '', language: '' } : {}) } };
  });
}
// The code blocks as `ops` leave them in a note that held `blocks`.
function codeAfter(ops, blocks) {
  const stored = codeById(blocks), patched = ops.filter(op => op.op === 'patch-block' && stored.has(op.id)).map(op => ({ ...stored.get(op.id), ...op.patch }));
  return [...patched, ...codeById(ops.flatMap(op => [op.patch, op.block])).values()];
}
// Code that is saved in a note's blocks beside the code they show: `{ at, words }`, `at` counting code blocks from 1.
// `editor`: the blocks the editor shows. When the shown code was cleared there, the first one left is not shown either.
// `saved`: code blocks saved since `blocks` was read, by id.
function otherCode(blocks, editor = [], saved = new Map()) {
  const out = [], edited = codeById(editor); let at = 0;
  const cleared = block => typeof block.value === 'string' && !block.value.trim() && edited.has(block.id) && !codeText(edited.get(block.id).value).trim();
  mapCode(blocks, read => { const block = saved.get(read.id) ?? read; if (block.id) at++; for (const { words } of codeOf(block).slice(cleared(block) ? 0 : 1)) out.push({ at, words }); return read; });
  return out;
}

const itemInline = item => Array.isArray(item) ? item : typeof item === 'string' ? [{ type: 'text', value: item }] : inlineOf(item || {});
// A list with lists in it is written only when it reads back as the same list: every level, number, tick and word. A
// paragraph under an item, two lists of one kind in a row, or words that read as markup are refused, and the reader of
// the note then gets its blocks instead (main/barkpark.js markdownView).
function nestedListToMarkdown(block) {
  const refuse = () => { throw new Error('Markdown export cannot preserve this nested list; use structured export.'); };
  const write = (list, pad) => {
    if (list?.type !== 'list') refuse();
    const numbers = listNumbers(list.ordered ? listStart(list.start) : 1);
    return (list.items || []).map((item, n) => {
      const marker = list.ordered ? `${numbers.at(n)}. ` : '- ', box = list.task ? (item?.checked === true ? '[x] ' : '[ ] ') : '';
      return [pad + marker + box + pdInlineToMarkdown(itemInline(item)), ...(item?.children || []).map(child => write(child, pad + ' '.repeat(marker.length)))].join('\n');
    }).join('\n');
  };
  // As much as a flat list keeps: the words, their Markdown, and a page link as [[its target]].
  const words = nodes => nodes.map(n => n?.type === 'wikilink' ? pdInlineToMarkdown([n]) : n?.children ? words(n.children) : pdInlineToText([n])).join('');
  const shape = list => [Boolean(list.ordered), list.ordered ? listStart(list.start) : 1, Boolean(list.task), (list.items || []).map(item =>
    [words(itemInline(item)).trim(), pdInlineToMarkdown(itemInline(item)).trim(), Boolean(list.task) && item?.checked === true, (item?.children || []).map(shape)])];
  const markdown = write(block, '');
  let read; try { read = markdownToBlocks(markdown); } catch { refuse(); }
  if (read.length !== 1 || read[0].type !== 'list' || JSON.stringify(shape(read[0])) !== JSON.stringify(shape(block))) refuse();
  return markdown;
}

function blocksToMarkdown(blocks) {
  if (!Array.isArray(blocks)) return '';
  return blocks.map(block => {
    if (!block || typeof block !== 'object') return '';
    switch (block.type) {
      case 'heading': return '#'.repeat(headingLevel(block.level)) + ' ' + (typeof block.text === 'string' ? block.text : pdInlineToMarkdown(inlineOf(block)));
      case 'paragraph': return textLines(pdInlineToMarkdown(inlineOf(block)));
      case 'list': {
        if ((block.items || []).some(item => item?.children != null)) return nestedListToMarkdown(block);
        const numbers = listNumbers(block.ordered && !block.task ? listStart(block.start) : 1);
        return (block.items || []).map((item, n) => {
          const marker = block.task ? (item?.checked === true ? '- [x] ' : '- [ ] ') : block.ordered ? `${numbers.at(n)}. ` : '- ';
          return marker + pdInlineToMarkdown(itemInline(item));
        }).join(numbers.between);
      }
      case 'blockquote': return textLines(pdInlineToMarkdown(inlineOf(block))).split('\n').map(line => '> ' + line).join('\n');
      case 'callout': case 'note': return '> ' + (block.title ? '**' + block.title + '** ' : '') + pdInlineToMarkdown(inlineOf(block));
      case 'code': return allCodes(block).map(words => '```' + (codeLang(block) ?? '') + '\n' + words + '\n```').join('\n\n');
      case 'divider': return '---';
      case 'eyebrow': case 'byline': case 'ingress': case 'pullquote': return textLines(pdInlineToMarkdown(inlineOf(block))) || (Array.isArray(block.items) ? block.items.join(' · ') : '');
      case 'table': {
        if (!block.head?.length) throw new Error('Markdown export cannot preserve a table without headers.');
        if (block.spans || block.headCol || block.cols?.some(col => col?.width != null)) throw new Error('Markdown export cannot preserve this table structure.');
        const cell = c => pdInlineToMarkdown(Array.isArray(c) ? c : typeof c === 'string' || typeof c === 'number' ? [{ type: 'text', value: String(c) }] : c?.value != null ? [{ type: 'text', value: String(c.value) }] : inlineOf(c || {})).replace(/\|/g, '\\|');
        if (Object.keys(block).some(key => !['id', 'type', 'head', 'rows', 'spans', 'headCol', 'cols'].includes(key)) || block.cols?.length || (block.rows || []).some(row => !Array.isArray(row) && Object.keys(row).some(key => key !== 'cells'))) throw new Error('Markdown export cannot preserve table metadata; use structured export.');
        const allRows = [block.head, ...(block.rows || []).map(r => r.cells || r)];
        const alignments = block.head.map((c, column) => {
          const align = c?.align || 'left';
          if (!['left', 'center', 'right'].includes(align) || allRows.some(row => !Array.isArray(row) || row.length !== block.head.length || (row[column]?.align || 'left') !== align)) throw new Error('Markdown export cannot preserve mixed cell alignment or ragged rows.');
          return align;
        });
        const row = cells => '| ' + cells.map(c => {
          if (c && typeof c === 'object' && !Array.isArray(c) && Object.keys(c).some(key => !['content', 'align'].includes(key))) throw new Error('Markdown export cannot preserve cell metadata; use structured export.');
          if (/[\r\n]/.test(cell(c))) throw new Error('Markdown export cannot preserve multiline table cells.');
          return cell(c);
        }).join(' | ') + ' |';
        const head = block.head || [];
        const markdown = [...(head.length ? [row(head), row(alignments.map(align => align === 'center' ? ':---:' : align === 'right' ? '---:' : '---'))] : []), ...(block.rows || []).map(r => row(r.cells || r || []))].join('\n');
        const reparsed = markdownToBlocks(markdown);
        const parsed = reparsed[0];
        if (reparsed.length !== 1 || parsed?.type !== 'table' || JSON.stringify(allRows.map(cells => cells.map(tableCellSignature))) !== JSON.stringify([parsed.head, ...parsed.rows].map(cells => cells.map(tableCellSignature)))) throw new Error('Markdown export cannot preserve table text or marks; use structured export.');
        return markdown;
      }
      default: { const text = pdInlineToText(inlineOf(block)) || (block.title || ''); return `<!-- ${block.type} block -->` + (text ? '\n' + text : ''); }
    }
  }).filter(Boolean).join('\n\n');
}

function blocksToText(blocks) {
  const values = [];
  const walk = value => {
    if (typeof value === 'string') values.push(value);
    else if (Array.isArray(value)) value.forEach(walk);
    else if (value?.type === 'code' && codeOf(value).length) codeOf(value).forEach(({ words }) => values.push(words));
    else if (value && typeof value === 'object') for (const key of ['text', 'value', 'title', 'content', 'children', 'items', 'head', 'rows', 'cells']) if (value[key] != null) walk(value[key]);
  };
  walk(blocks);
  return values.join(' ').replace(/\s+/g, ' ').trim();
}

// Ops for the fenced endpoint: append markdown as new blocks, or replace one block by id.
function appendOps(markdown) { return markdownToBlocks(markdown).map(block => ({ op: 'append-block', block })); }
function replaceBlockOps(id, markdown) {
  const blocks = markdownToBlocks(markdown);
  if (!blocks.length) return [{ op: 'remove-block', id }];
  const [first, ...rest] = blocks;
  const ops = [{ op: 'replace-block', id, block: { ...first, id } }];
  let after = id;
  for (const block of rest) { ops.push({ op: 'insert-after', afterId: after, block }); after = null; }
  return ops.filter((op, i) => i === 0 || op.afterId != null);
}
function replaceAllOps(existing, markdown) {
  return [...(existing || []).filter(b => b?.id).map(b => ({ op: 'remove-block', id: b.id })), ...appendOps(markdown)];
}

// Minimal HTML -> blocks for legacy body_html papers (headings, paragraphs, lists, quotes, code, rules).
function htmlToBlocks(html) {
  const clean = String(html || '').replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<script[\s\S]*?<\/script>/gi, '');
  const decode = s => s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
  const inline = s => {
    const md = decode(s.replace(/<(strong|b)>([\s\S]*?)<\/\1>/gi, '**$2**').replace(/<(em|i)>([\s\S]*?)<\/\1>/gi, '*$2*').replace(/<code>([\s\S]*?)<\/code>/gi, '`$1`').replace(/<a[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, '[$2]($1)').replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
    return md;
  };
  const lines = [];
  const re = /<(h[1-6]|p|li|blockquote|pre|hr)(?:\s[^>]*)?>([\s\S]*?)(?:<\/\1>|(?=<hr))/gi;
  let m;
  while ((m = re.exec(clean))) {
    const tag = m[1].toLowerCase();
    const body = m[2] || '';
    if (tag === 'hr') { lines.push('---'); continue; }
    if (tag === 'pre') { lines.push('```\n' + decode(body.replace(/<[^>]+>/g, '')) + '\n```'); continue; }
    if (tag === 'li') { const text = inline(body); if (!text) continue; if (lines.length && lines[lines.length - 1].startsWith('- ')) lines[lines.length - 1] += '\n- ' + text; else lines.push('- ' + text); continue; }
    if (tag === 'blockquote') { const text = inline(body); if (text) lines.push('> ' + text); continue; }
    if (/^h/.test(tag)) { const text = inline(body); if (text) lines.push('#'.repeat(Number(tag[1])) + ' ' + text); continue; }
    const text = inline(body);
    if (text) lines.push(text);
  }
  return markdownToBlocks(lines.join('\n\n'));
}

// A note's blocks after `ops`, in order. null when an op says nothing about where it goes. A new block may have no id yet.
function blocksAfter(blocks, ops) {
  const out = [...blocks], at = id => out.findIndex(b => b?.id === id);
  for (const op of ops || []) {
    if (op.op === 'append-block' && op.block) { out.push(op.block); continue; }
    if (op.op === 'insert-after' && op.block && at(op.afterId) >= 0) { out.splice(at(op.afterId) + 1, 0, op.block); continue; }
    const i = at(op.id);
    if (i < 0) return null;
    if (op.op === 'remove-block') out.splice(i, 1);
    else if (op.op === 'patch-block') out[i] = { ...out[i], ...op.patch };
    else if (op.op === 'replace-block' && op.block) out[i] = { ...op.block, id: op.id };
    else if (op.op === 'move-block' && (op.after == null || at(op.after) >= 0)) { const [block] = out.splice(i, 1); out.splice(op.after == null ? 0 : at(op.after) + 1, 0, block); }
    else return null;
  }
  return out;
}

module.exports = { codeOf, codeLang, codeWords, allCodes, forEditor, fromEditor, codeById, codeAfter, otherCode, pmDocToBlocks, oneQuote, markdownToBlocks, blocksToMarkdown, wikilinkWords, wikilinkMarkdown, blocksToText, blocksAfter, pdInlineToText, pdInlineToMarkdown, appendOps, replaceBlockOps, replaceAllOps, htmlToBlocks };
