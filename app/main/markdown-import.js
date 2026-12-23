// Markdown files and folders (an Obsidian vault, a Notion "Markdown & CSV" export) become Paper notes.
// planImport walks the selection once and orders the notes parents-first; readNote parses one file
// when it is imported; noteBlocks turns it into Paper blocks with uploaded images and resolved links.
// Everything here reads the disk and nothing else, so a test drives it with a temporary folder.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { markdownToDoc, docToText, codeLines } = require('../shared/markdown');
const { pmDocToBlocks, oneQuote } = require('../shared/portabledoc');

const LIMITS = Object.freeze({ fileBytes: 4 * 1024 * 1024, imageBytes: 20 * 1024 * 1024, notes: 2000, entries: 50000, depth: 12, tableRows: 1000 });
const MARKDOWN = /\.(md|markdown)$/i;
// A Notion database exports as "Name <id>.csv" and, in newer exports, its twin "Name <id>_all.csv" (see twinOf).
const CSV = /\.csv$/i, ALL_TWIN = /_all\.csv$/i;
const IMAGE_TYPES = Object.freeze({ '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' });
const SKIPPED_FOLDERS = new Set(['node_modules', '__MACOSX']);
const NOTION_ID = /\s+[0-9a-f]{32}$/i;
// ![alt](src "title") with an optional <bracketed src>, and Obsidian's ![[file.png|300]].
const IMAGE_TOKEN = /!\[([^\]\n]*)\]\(\s*(<[^>\n]+>|[^)\s]+)(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)|!\[\[([^\]\n]+)\]\]/g;
const WIKI_LINK = /(?<!!)\[\[([^\]\n]+)\]\]/g;

const stem = name => name.replace(/\.[^.]+$/, '');
const plainName = name => stem(name).replace(NOTION_ID, '').trim() || stem(name).trim();
const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
const within = (root, file) => { const rel = path.relative(root, file); return rel === '' || (!!rel && !rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel)); };
const plainTitle = text => String(text).replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, t, a) => a || t).replace(/\*\*|`|~~/g, '')
  // Two underscores mark bold only around whole words: `# __init__.py` and `# my__name` keep theirs.
  .replace(/(?<![\p{L}\p{N}_])__(?=\S)(.*?\S)__(?!\.?[\p{L}\p{N}_])/gu, '$1').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\s+/g, ' ').trim().slice(0, 300);

// Text, not bytes: UTF-8 when it is valid, otherwise Windows-1252 (every byte maps), never a binary file.
function decode(bytes) {
  if (bytes.subarray(0, 8192).includes(0)) return null;
  const body = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? bytes.subarray(3) : bytes;
  try { return { text: new TextDecoder('utf-8', { fatal: true }).decode(body), encoding: 'utf-8' }; }
  catch { try { return { text: new TextDecoder('windows-1252').decode(body), encoding: 'windows-1252' }; } catch { return { text: body.toString('latin1'), encoding: 'latin1' }; } }
}

// One YAML scalar as written: '' is one ' inside single quotes; \" and \\ are escapes inside double quotes.
const unquote = value => /^'.*'$/.test(value) ? value.slice(1, -1).replace(/''/g, "'")
  : /^".*"$/.test(value) ? value.slice(1, -1).replace(/\\(["\\])/g, '$1') : value;
// Obsidian's `aliases:` (or `alias:`) as an inline [A, B] list, a dash list below it, or one plain name.
function frontAliases(yaml) {
  const line = /^alias(?:es)?:[ \t]*(.*?)[ \t]*$/m.exec(yaml);
  if (!line) return [];
  let items;
  if (/^\[.*\]$/.test(line[1])) items = line[1].slice(1, -1).split(',');
  else if (line[1]) items = [line[1]];
  else {
    items = [];
    for (const next of yaml.slice(line.index + line[0].length).split('\n').slice(1)) {
      const dash = /^[ \t]*-[ \t]+(.+?)[ \t]*$/.exec(next);
      if (!dash) break;
      items.push(dash[1]);
    }
  }
  return [...new Set(items.map(item => plainTitle(unquote(item.trim()))).filter(Boolean))];
}

// YAML front matter is metadata: only a plain `title:` and Obsidian aliases are read, and none of it reaches the body.
// An empty block (--- right above ---, as Jekyll and Obsidian write it) is front matter too; the lazy `??` tries
// that first, so a divider further down never closes it. Words between two dividers are the person's own text: it is
// metadata only when every line is `key: value`, a comment, indented under a key or a closing bracket. A list at the
// margin is a person's list ("Shopping:" and its dashes) unless its key is one that notes keep lists in; and a block that
// opens with a comment or a blank line must have a key that is known from front matter.
const YAML_KEY = /^(?:"[^"]*"|'[^']*'|[^\s:#>"'*`|[\]{}-][^:]*):(?:[ \t]|$)/;
const LIST_KEY = /^(?:tags?|alias(?:es)?|categor(?:y|ies)|keywords|css-?class(?:es)?|authors?)$/;
const KNOWN_KEY = /^(?:title|tags?|alias(?:es)?|categor(?:y|ies)|keywords|css-?class(?:es)?|authors?|date|created|updated|modified|published?|draft|description|summary|slug|permalink|layout|type|lang|id|uid|status|weight)$/;
function isMetadata(yaml) {
  if (!yaml.trim()) return true;
  const lines = yaml.split(/\r?\n/);
  let key = null, known = YAML_KEY.test(lines[0]);
  for (const line of lines) {
    if (!line.trim() || line.startsWith('#')) continue;
    if (YAML_KEY.test(line)) { key = line.slice(0, line.indexOf(':')); known ||= KNOWN_KEY.test(key); }
    else if (key == null || !(/^[ \t]/.test(line) || /^[\]}],?[ \t]*$/.test(line) || (LIST_KEY.test(key) && /^-(?:[ \t]|$)/.test(line)))) return false;
  }
  return known;
}
function splitFrontMatter(text) {
  const match = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)??(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(text);
  if (!match || !isMetadata(match[1] ?? '')) return { title: null, aliases: [], body: text };
  const yaml = match[1] ?? '', line = /^title:[ \t]*(.+?)[ \t]*$/m.exec(yaml);
  const title = line ? unquote(line[1]) : null;
  return { title: title ? plainTitle(title) || null : null, aliases: frontAliases(yaml), body: text.slice(match[0].length) };
}

// Title: front matter, else a leading H1 (then removed from the body), else the file name without
// Notion's id. Only an H1 before any other content is the title: one further down is part of the body
// and stays there. A body that opens with the same H1 as the title drops it (the duplicate-title trap, #127).
function titleAndBody(text, fileName) {
  const front = splitFrontMatter(text.replace(/\r\n?/g, '\n'));
  const lines = front.body.split('\n'), code = codeLines(front.body);
  let lead = -1;
  for (let i = 0; i < lines.length; i++) {
    // A line the converter keeps as code (shared/markdown.js#codeLines) is never the title, though it counts as content.
    if (code[i]) break;
    if (!lines[i].trim()) continue;
    if (/^ {0,3}#\s+\S/.test(lines[i])) lead = i;
    break;
  }
  const h1 = lead >= 0 ? plainTitle(lines[lead].replace(/^ {0,3}#\s+/, '').replace(/\s+#+\s*$/, '')) : null;
  let title = front.title, drop = -1;
  if (title) { if (h1 && h1.toLowerCase() === title.toLowerCase()) drop = lead; }
  else if (h1) { title = h1; drop = lead; }
  // A title longer than a title may be is cut (plainTitle), so its whole line stays in the note.
  if (drop >= 0 && h1.length >= 300) drop = -1;
  if (drop >= 0) lines.splice(drop, 1);
  return { title: title || plainName(fileName) || 'Untitled', aliases: front.aliases, body: lines.join('\n').replace(/^\n+/, '') };
}

// RFC 4180 records: a quoted field holds commas, line breaks and "" as one quote. Blank lines are not records.
function csvRows(text) {
  const rows = [], src = text.replace(/\r\n?/g, '\n');
  let row = [], field = '', quoted = false;
  const endRow = () => { row.push(field); if (row.length > 1 || row[0] !== '') rows.push(row); row = []; field = ''; };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) { if (c !== '"') field += c; else if (src[i + 1] === '"') { field += '"'; i++; } else quoted = false; }
    else if (c === '"' && field === '') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') endRow();
    else field += c;
  }
  if (field || row.length) endRow();
  return rows;
}

// A database .csv is titled by its file name without Notion's id or "_all"; a table past the row limit is not read.
function csvFront(file, limits) {
  const decoded = decode(fs.readFileSync(file));
  if (!decoded) return null;
  const max = limits.tableRows ?? LIMITS.tableRows;
  if (csvRows(decoded.text).length - 1 > max) return { tooMany: max };
  return { title: plainName(path.basename(file).replace(ALL_TWIN, '.csv')) || 'Untitled', aliases: [] };
}

function titleOf(file) {
  const bytes = fs.readFileSync(file);
  const decoded = decode(bytes);
  return decoded ? titleAndBody(decoded.text, path.basename(file)) : null;
}

// One walk of the selection. Folders become parent notes; a Notion "Page.md" beside "Page/" is that
// folder's parent instead. Hidden entries, node_modules, links, large and binary files are skipped.
function planImport(selection, limits = LIMITS) {
  if (!Array.isArray(selection) || !selection.length || selection.some(p => typeof p !== 'string' || !path.isAbsolute(p))) throw new TypeError('Choose Markdown files or a folder to import.');
  const notes = [], skipped = [], images = [];
  let entries = 0, ignored = 0;
  const skip = (file, reason) => { skipped.push({ path: file, reason }); }; // no note, so nothing is returned
  const addFile = (file, root, parentKey, display) => {
    let stat, front;
    try { stat = fs.statSync(file); } catch { return skip(display, 'unreadable'); }
    if (stat.size > limits.fileBytes) return skip(display, 'larger than ' + Math.round(limits.fileBytes / 1048576) + ' MB');
    if (notes.length >= limits.notes) return skip(display, 'more than ' + limits.notes + ' notes in one import');
    const kind = CSV.test(file) ? 'csv' : 'file';
    try { front = kind === 'csv' ? csvFront(file, limits) : titleOf(file); } catch { return skip(display, 'unreadable'); }
    if (front == null) return skip(display, 'not a text file');
    if (front.tooMany) return skip(display, 'more than ' + front.tooMany + ' rows');
    const note = { key: 'file:' + file, kind, file, root, parentKey, title: front.title, aliases: front.aliases, relPath: display };
    notes.push(note); return note;
  };
  // Notion's twin of a database, `<name>_all.csv`, holds all rows; the other may hold only what one view showed. The
  // same table twice becomes one note, from the file with most in it. Two other files with such names are two notes.
  const twinOf = (dir, name, files) => {
    const all = name.replace(CSV, '_all.csv');
    if (!CSV.test(name) || ALL_TWIN.test(name) || !files.has(all)) return null;
    try {
      const [own, whole] = [name, all].map(file => fs.readFileSync(path.join(dir, file)));
      return own.equals(whole) ? { use: name } : NOTION_ID.test(stem(name)) ? { use: whole.length > own.length ? all : name } : null;
    } catch { return null; }
  };
  const walk = (dir, root, parentKey, display, depth) => {
    let list;
    try { list = fs.readdirSync(dir, { withFileTypes: true }).sort(byName); } catch (error) { skip(display, 'unreadable folder'); return; }
    const folders = new Map(list.filter(e => e.isDirectory()).map(e => [e.name, e]));
    const files = new Set(list.filter(e => e.isFile()).map(e => e.name));
    const paired = new Set();
    for (const entry of list) {
      if (++entries > limits.entries) { skip(display, 'too many files'); return; }
      const full = path.join(dir, entry.name), shown = display + '/' + entry.name;
      if (entry.name.startsWith('.')) { ignored++; continue; }
      if (entry.isSymbolicLink()) { skip(shown, 'a link, not followed'); continue; }
      if (entry.isFile()) {
        if (ALL_TWIN.test(entry.name) && twinOf(dir, entry.name.replace(ALL_TWIN, '.csv'), files)) { ignored++; continue; }
        if (!MARKDOWN.test(entry.name) && !CSV.test(entry.name)) { if (IMAGE_TYPES[path.extname(entry.name).toLowerCase()]) images.push(full); else ignored++; continue; }
        const use = twinOf(dir, entry.name, files)?.use ?? entry.name;
        // The larger twin may be past a limit; then the other one is still imported, and the report names the first.
        const note = (use !== entry.name && addFile(path.join(dir, use), root, parentKey, display + '/' + use)) || addFile(full, root, parentKey, shown);
        const pair = folders.get(stem(entry.name));
        if (note && pair && !SKIPPED_FOLDERS.has(pair.name)) { paired.add(pair.name); folder(path.join(dir, pair.name), root, note.key, display + '/' + pair.name, depth + 1, false); }
      }
    }
    for (const entry of list) if (entry.isDirectory() && !entry.name.startsWith('.') && !paired.has(entry.name)) {
      if (SKIPPED_FOLDERS.has(entry.name)) { skip(display + '/' + entry.name, 'skipped folder'); continue; }
      folder(path.join(dir, entry.name), root, parentKey, display + '/' + entry.name, depth + 1, true);
    }
  };
  // A folder note is created only when something inside it is imported.
  const folder = (dir, root, parentKey, display, depth, ownNote) => {
    if (depth > limits.depth) return skip(display, 'nested too deeply');
    if (!ownNote) return walk(dir, root, parentKey, display, depth);
    const note = { key: 'dir:' + dir, kind: 'folder', dir, root, parentKey, title: plainName(path.basename(dir) + '.x') || 'Folder', relPath: display };
    const at = notes.length;
    notes.push(note);
    walk(dir, root, note.key, display, depth);
    if (notes.length === at + 1) notes.splice(at, 1);
  };
  for (const chosen of [...new Set(selection.map(p => path.resolve(p)))].sort()) {
    let stat;
    try { stat = fs.lstatSync(chosen); } catch { skip(path.basename(chosen), 'not found'); continue; }
    if (stat.isSymbolicLink()) { skip(path.basename(chosen), 'a link, not followed'); continue; }
    if (stat.isDirectory()) folder(chosen, fs.realpathSync(chosen), null, path.basename(chosen), 0, true);
    else if (stat.isFile() && MARKDOWN.test(chosen)) addFile(chosen, fs.realpathSync(path.dirname(chosen)), null, path.basename(chosen));
    else skip(path.basename(chosen), 'not a Markdown file');
  }
  return { selection: [...new Set(selection.map(p => path.resolve(p)))].sort(), notes, skipped, ignored, images };
}

// Resolve an image reference against the note's folder (Obsidian also searches the whole selection
// by name). The real path must stay inside the chosen folder: ../../etc and links out are refused.
function resolveImage(reference, note, plan) {
  let ref = reference.trim();
  if (/^<.*>$/.test(ref)) ref = ref.slice(1, -1);
  if (/^https?:\/\//i.test(ref)) return { remote: ref };
  // Web exports often write protocol-relative pictures (//cdn/x.png); they are remote, not a root path.
  if (ref.startsWith('//')) return { remote: 'https:' + ref };
  if (/^[a-z][a-z0-9+.-]*:/i.test(ref)) return { reason: 'not a file in the folder' };
  try { ref = decodeURIComponent(ref); } catch {}
  ref = ref.split(/[?#]/)[0];
  if (!IMAGE_TYPES[path.extname(ref).toLowerCase()]) return { reason: 'not an image' };
  let base;
  try { base = fs.realpathSync(note.kind === 'file' ? path.dirname(note.file) : note.dir); } catch { return { reason: 'missing' }; }
  const candidates = [path.resolve(base, ref), path.resolve(note.root, ref)];
  if (!within(note.root, candidates[0])) return { reason: 'outside the chosen folder' };
  if (!ref.includes('/') && !ref.includes('\\')) candidates.push(...(plan.images || []).filter(file => path.basename(file) === ref));
  let refused = false;
  for (const candidate of candidates) {
    let real;
    try { real = fs.realpathSync(candidate); } catch { continue; }
    if (!within(note.root, real)) { refused = true; continue; }
    const stat = fs.statSync(real);
    if (!stat.isFile()) continue;
    if (stat.size > LIMITS.imageBytes) return { reason: 'image larger than 20 MB' };
    return { file: real, mime: IMAGE_TYPES[path.extname(real).toLowerCase()] };
  }
  return { reason: refused ? 'outside the chosen folder' : 'missing' };
}

// The body of one note with its images resolved. Folder notes have no body.
function readNote(note, plan) {
  if (note.kind === 'folder') return { title: note.title, body: '', images: [], encoding: null };
  const decoded = decode(fs.readFileSync(note.file));
  if (!decoded) throw new Error(note.relPath + ' is not a text file.');
  if (note.kind === 'csv') {
    const table = csvRows(decoded.text);
    if (table.length - 1 > LIMITS.tableRows) throw new Error(note.relPath + ' has more than ' + LIMITS.tableRows + ' rows.');
    return { title: note.title, body: '', table, images: [], encoding: decoded.encoding };
  }
  const { title, body } = titleAndBody(decoded.text, path.basename(note.file));
  const images = [], code = codeLines(body);
  body.split('\n').forEach((line, i) => {
    if (code[i]) return; // a picture written in code is code, as the converter reads it
    for (const m of line.matchAll(IMAGE_TOKEN)) {
      const ref = m[3] ? m[3].split('|')[0] : m[2];
      images.push({ token: m[0], alt: m[3] ? '' : m[1].trim(), ref, ...resolveImage(ref, note, plan) });
    }
  });
  return { title, body, images, encoding: decoded.encoding };
}

// Wiki links and links to other imported .md files point at the imported note, matched by title,
// file name, path or front matter alias; links to notes outside this import stay text. The converter keeps only links the reader
// allows (shared/safe-url.js), so a wiki link travels through it as an in-document placeholder and a bare
// relative .md link gets "./" first; both are resolved here and never stored as they are.
function linkIndex(plan) {
  const index = new Map();
  const put = (name, note) => { const key = name.toLowerCase().trim(); if (key && !index.has(key)) index.set(key, note); };
  for (const note of plan.notes) { put(note.title, note); if (note.kind === 'file') { put(stem(path.basename(note.file)), note); put(plainName(path.basename(note.file)), note); put('path:' + note.file, note); } }
  // Aliases come last, so a note whose real title or file name is the alias keeps the link.
  for (const note of plan.notes) for (const alias of note.aliases || []) if (!/^path:/i.test(alias)) put(alias, note);
  return index;
}
function wikiTarget(raw, index) {
  const [target, alias] = raw.split('|');
  const name = target.split('#')[0].split('^')[0].split('/').pop().replace(MARKDOWN, '').trim();
  return { note: index.get(name.toLowerCase()) || null, label: (alias || target.split('#')[0] || target).trim() };
}

const textInline = value => ({ type: 'text', value });
const textOf = nodes => (Array.isArray(nodes) ? nodes : [nodes]).map(n => !n ? '' : typeof n.value === 'string' ? n.value : textOf(n.children || [])).join('');
// The wiki-link placeholder prefix is made from the chunk itself: the same file gives the same blocks (and content
// hash) in every process, and a prefix the chunk already holds is never used, so its own "#bdimport-…" anchor stays.
function placeholderFor(markdown) {
  for (let salt = 0; ; salt++) {
    const prefix = `#bdimport-${crypto.createHash('sha256').update(salt + ':' + markdown).digest('hex').slice(0, 8)}-`;
    if (!markdown.includes(prefix)) return prefix;
  }
}
// An address with no scheme and not already ./, ../, / or #. It may hold balanced parentheses two deep, as in the converter.
const BARE = String.raw`(?![a-z][a-z0-9+.-]*:|\.{0,2}\/|[#?])((?:[^()\s]|\((?:[^()\s]|\([^()\s]*\))*\))+`;
// "](notes/b.md)": the link to another imported file.
const RELATIVE_MD = new RegExp(String.raw`(\]\()${BARE}?\.(?:md|markdown)(?:#[^()\s]*)?\))`, 'gi');
function mapLinks(value, links, note, index, docId, PLACEHOLDER) {
  if (Array.isArray(value)) return value.map(item => mapLinks(item, links, note, index, docId, PLACEHOLDER));
  if (!value || typeof value !== 'object') return value;
  if (value.type === 'link' && typeof value.href === 'string') {
    const label = value.children;
    let target = null;
    const placeholder = value.href.startsWith(PLACEHOLDER) ? /^(\d+)$/.exec(value.href.slice(PLACEHOLDER.length)) : null;
    const relative = !placeholder && !/^[a-z][a-z0-9+.-]*:/i.test(value.href) && MARKDOWN.test(value.href.split('#')[0]);
    if (placeholder) target = links[Number(placeholder[1])];
    else if (relative && note.kind === 'file') {
      let rel = value.href.split('#')[0]; try { rel = decodeURIComponent(rel); } catch {}
      target = { note: index.get('path:' + path.resolve(path.dirname(note.file), rel).toLowerCase()) || null };
    }
    if (target?.note) return { type: 'wikilink', target: target.note.title, docId: docId(target.note), children: label };
    if (placeholder) return { type: 'text', value: target?.label || '' };
    if (relative) return { type: 'text', value: textOf(label) };
  }
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapLinks(v, links, note, index, docId, PLACEHOLDER)]));
}

// Obsidian and GitHub callouts: a quote opening with [!type] (+ or - makes it foldable, - folded) is a Paper callout,
// as typing "> [!note] " in the editor makes. Its first line is the title and the rest of the quote its body. Types map
// to the seven Paper tones; an unknown type is still a callout, in the default tone.
const CALLOUT = /^\[!([A-Za-z][\w-]*)\]([+-]?)[ \t]*/;
const CALLOUT_TONES = { success: ['tip', 'hint', 'important', 'success', 'check', 'done'], warning: ['warning', 'caution', 'attention'],
  danger: ['danger', 'error', 'bug', 'failure', 'fail', 'missing'], neutral: ['quote', 'cite', 'example', 'abstract', 'summary', 'tldr'] };
const calloutTone = type => Object.keys(CALLOUT_TONES).find(tone => CALLOUT_TONES[tone].includes(type.toLowerCase())) || 'info';
function calloutBlock(node) {
  const [first, ...rest] = node.type === 'blockquote' ? node.content || [] : [];
  const inline = first?.type === 'paragraph' ? first.content || [] : [];
  const head = inline[0], match = head?.type === 'text' && !head.marks?.length ? CALLOUT.exec(head.text || '') : null;
  if (!match) return null;
  // The converter joins a paragraph's lines with a lone space (or a hard break); the first one ends the title line.
  let cut = inline.findIndex((n, i) => i && (n.type === 'hardBreak' || (n.type === 'text' && n.text === ' ' && !n.marks?.length)));
  if (cut < 0) cut = inline.length;
  const titleInline = [{ ...head, text: head.text.slice(match[0].length) }, ...inline.slice(1, cut)];
  const title = titleInline.map(n => n.text || '').join('').trim();
  const body = [inline.slice(cut + 1), ...rest.map(child => child.type === 'paragraph' ? child.content || []
    : [{ type: 'text', text: docToText({ type: 'doc', content: [child] }) }])].filter(part => part.some(n => n.type !== 'text' || n.text));
  const content = body.flatMap((part, i) => i ? [{ type: 'hardBreak' }, { type: 'hardBreak' }, ...part] : part);
  const [paragraph] = pmDocToBlocks({ type: 'doc', content: [content.length ? { type: 'paragraph', content } : { type: 'paragraph' }] });
  return { type: 'callout', tone: calloutTone(match[1]), ...(title ? { title } : {}),
    ...(match[2] ? { collapsible: true } : {}), ...(match[2] === '-' ? { collapsed: true } : {}), content: paragraph?.content || [] };
}

// "[report](report.pdf)": a file Barkdown does not import. The reader refuses the address, so it is written as text.
const LOCAL_FILE = new RegExp(String.raw`(?<!!)\[([^\]\n]+)\]\(${BARE})\)`, 'gi');

// Paper blocks for one Markdown chunk. Each top-level node converts on its own; one the Paper
// converter cannot hold (a nested quote, say) keeps its text as a plain paragraph instead of failing.
// Link syntax is rewritten only in prose: fenced lines and `code spans` are stored exactly as written.
function chunkBlocks(markdown, note, index, docId) {
  const links = [], PLACEHOLDER = placeholderFor(markdown);
  const PLACEHOLDER_LINK = new RegExp(`\\[([^\\]]*)\\]\\(${PLACEHOLDER}\\d+\\)`, 'g');
  const prose = text => text.replace(WIKI_LINK, (_, raw) => {
    const link = wikiTarget(raw, index);
    links.push(link);
    return `[${link.label.replace(/[[\]]/g, '') || 'link'}](${PLACEHOLDER}${links.length - 1})`;
  }).replace(RELATIVE_MD, '$1./$2').replace(LOCAL_FILE, (_, label, file) => label === file ? label : `${label} (${file})`);
  // The converter's own reading (shared/markdown.js#codeLines): a line it keeps as code is never rewritten, and a
  // line it reads as prose is.
  const code = codeLines(markdown);
  const replaced = markdown.split('\n').map((line, i) => code[i] ? line :
    line.split(/(`[^`]+`)/).map((part, k) => k % 2 ? part : prose(part)).join('')).join('\n');
  const doc = markdownToDoc(replaced, { paperLinks: true });
  const blocks = [];
  for (const node of doc.content || []) {
    if (node.type === 'paragraph' && !node.content?.length) continue;
    const callout = calloutBlock(node);
    if (callout) { blocks.push(callout); continue; }
    try { blocks.push(...pmDocToBlocks({ type: 'doc', content: [oneQuote(node)] })); }
    catch {
      const text = docToText({ type: 'doc', content: [node] }).replace(PLACEHOLDER_LINK, '$1');
      if (text) blocks.push({ type: node.type === 'blockquote' ? 'blockquote' : 'paragraph', content: [textInline(text)] });
    }
  }
  return mapLinks(blocks, links, note, index, docId, PLACEHOLDER);
}

// A database .csv is one table: its first row is the header, and a short row gets empty cells.
function tableBlock(records) {
  const width = Math.max(...records.map(r => r.length));
  const cells = record => Array.from({ length: width }, (_, i) => record[i] ? [textInline(record[i])] : []);
  return { type: 'table', head: cells(records[0]), rows: records.slice(1).map(cells) };
}

// The note's Paper blocks: the locked title, then the body with each image as its own block.
// `media` maps an image file to its uploaded src (or { error }); an image without one stays text.
function noteBlocks(parsed, note, plan, { media = {}, docId }) {
  const index = plan.index || (plan.index = linkIndex(plan));
  const body = [];
  let buffer = [], missing = 0;
  const flush = () => { const text = buffer.join('\n'); buffer = []; if (text.trim()) body.push(...chunkBlocks(text, note, index, docId)); };
  const imagesByToken = new Map(parsed.images.map(image => [image.token, image]));
  // Code, as the converter reads it, is never split: a picture written in a code block stays in it.
  const code = codeLines(parsed.body);
  for (const [i, line] of parsed.body.split('\n').entries()) {
    if (code[i] || !line.includes('![')) { buffer.push(line); continue; }
    // Only an uploaded picture splits the line into its own block; other references stay inline.
    let text = '', last = 0;
    const keep = () => { if (text.trim() && !/^\s*([-*+]|\d+[.)]|>)?\s*$/.test(text)) buffer.push(text.trimEnd()); text = ''; };
    for (const m of line.matchAll(IMAGE_TOKEN)) {
      text += line.slice(last, m.index);
      last = m.index + m[0].length;
      const image = imagesByToken.get(m[0]);
      const src = image?.file && typeof media[image.file] === 'string' ? media[image.file] : null;
      if (src) { keep(); flush(); body.push({ type: 'image', src, ...(image.alt ? { alt: image.alt } : {}) }); continue; }
      if (image?.remote) { text += `[${image.alt || image.remote}](${image.remote})`; continue; }
      // Obsidian's ![[Other note]] embeds a note, not a picture: it imports as the wiki link to that note.
      if (m[3] && image?.reason === 'not an image') { text += `[[${m[3]}]]`; continue; }
      missing++;
      text += `[missing image: ${image?.ref || m[0]}]`;
    }
    text += line.slice(last);
    if (text.trim()) buffer.push(last && !/^\s*([-*+]|\d+[.)]|>)\s/.test(text) ? text.trimStart() : text);
  }
  flush();
  if (parsed.table?.length) body.push(tableBlock(parsed.table));
  const blocks = [{ id: 'tpl-title', type: 'heading', level: 1, role: 'title', locked: true, text: parsed.title },
    ...body.map((block, i) => ({ ...block, id: `import-${i}` }))];
  return { blocks, missing };
}

module.exports = { LIMITS, IMAGE_TYPES, planImport, readNote, noteBlocks, titleAndBody, decode, resolveImage };
