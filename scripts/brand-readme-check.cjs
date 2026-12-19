const fs = require('node:fs');
const path = require('node:path');
const cheerio = require('cheerio');
const { checkSvg } = require('./brand-svg-xml.cjs');
const namedCharacterReferences = require('./html-named-character-references.cjs');

const brandDir = 'docs/images/brand';
const maxSvgBytes = 300_000;
const blank = text => text.replace(/[^\r\n]/g, ' ');
const labelKey = text => text.trim().replace(/\s+/g, ' ').toLowerCase();

// HTML's numeric character reference replacements for legacy Windows-1252 values.
const legacyCodePoints = {
  0x80: 0x20AC, 0x82: 0x201A, 0x83: 0x0192, 0x84: 0x201E, 0x85: 0x2026,
  0x86: 0x2020, 0x87: 0x2021, 0x88: 0x02C6, 0x89: 0x2030, 0x8A: 0x0160,
  0x8B: 0x2039, 0x8C: 0x0152, 0x8E: 0x017D, 0x91: 0x2018, 0x92: 0x2019,
  0x93: 0x201C, 0x94: 0x201D, 0x95: 0x2022, 0x96: 0x2013, 0x97: 0x2014,
  0x98: 0x02DC, 0x99: 0x2122, 0x9A: 0x0161, 0x9B: 0x203A, 0x9C: 0x0153,
  0x9E: 0x017E, 0x9F: 0x0178,
};

function decodeHtmlReferences(text) {
  return text.replace(/&(?:#([0-9]+)|#[xX]([0-9a-fA-F]+)|([a-zA-Z][a-zA-Z0-9]*));/g, (reference, decimal, hex, name) => {
    if (name) return Object.hasOwn(namedCharacterReferences, name) ? namedCharacterReferences[name] : reference;
    const codePoint = decimal === undefined ? Number.parseInt(hex, 16) : Number.parseInt(decimal, 10);
    if (!codePoint || codePoint > 0x10FFFF || (codePoint >= 0xD800 && codePoint <= 0xDFFF)) return '\uFFFD';
    return String.fromCodePoint(legacyCodePoints[codePoint] ?? codePoint);
  });
}

const unescapeMarkdown = text => decodeHtmlReferences(text.replace(/\\([!-/:-@[-`{-~])/g, '$1'));

function withoutCodeBlocks(markdown) {
  let fence;
  return markdown.split('\n').map(line => {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
      return blank(line);
    }
    if (!marker || (marker[1][0] === '`' && marker[2].includes('`'))) return line;
    fence = marker[1];
    return blank(line);
  }).join('\n');
}

function maskRange(buffer, start, end) {
  for (let i = start; i < end; i++) {
    if (buffer[i] !== '\n') buffer[i] = ' ';
  }
}

// Keep raw HTML intact for Cheerio and skip its tags when looking for Markdown images.
function readmeMarkup(markdown) {
  const source = withoutCodeBlocks(markdown.replace(/\r\n?/g, '\n'));
  const news = [];
  const markdownOnly = source.split('');
  const html = source.split('');
  const tokens = /<!--[\s\S]*?(?:-->|$)|<\/?[a-z][\w-]*(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>|\\[^\r\n]|`+/gi;
  for (const token of source.matchAll(tokens)) {
    const [value] = token;
    const start = token.index;
    const end = start + value.length;
    if (markdownOnly[start] === ' ') continue;
    const marker = /^<!-- news:(start|end) -->$/.exec(value);
    if (marker) news.push(marker[1]);
    if (value.startsWith('<')) {
      maskRange(markdownOnly, start, end);
    } else if (value.startsWith('`')) {
      const closingRun = new RegExp('(?<!`)' + value + '(?!`)');
      const close = closingRun.exec(source.slice(end).split(/\n[ \t\r]*\n/, 1)[0]);
      if (!close) continue;
      const limit = end + close.index + value.length;
      maskRange(markdownOnly, start, limit);
      maskRange(html, start, limit);
    } else if (value === '\\!' || value === '\\<') {
      markdownOnly[start + 1] = html[start + 1] = ' ';
    }
  }
  return { source, markdownOnly: markdownOnly.join(''), html: html.join(''), news };
}

function bracketEnd(text, start) {
  let depth = 1;
  for (let i = start; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === '[') depth++;
    else if (text[i] === ']' && --depth === 0) return i;
  }
  return -1;
}

// A Markdown destination may be angle-bracketed or contain escaped and balanced parentheses.
function destinationAt(text, start) {
  const offset = start + /^\s*/.exec(text.slice(start))[0].length;
  if (text[offset] === '<') {
    const angle = /^<((?:\\[^\r\n]|[^<>\r\n\\])*)>/.exec(text.slice(offset));
    return angle && { url: angle[1], end: offset + angle[0].length };
  }
  let depth = 0;
  let end = offset;
  for (; end < text.length; end++) {
    const char = text[end];
    if (/\s/.test(char)) break;
    if (char === '\\' && /[!-/:-@[-`{-~]/.test(text[end + 1] || '')) end++;
    else if (char === '(') depth++;
    else if (char === ')') {
      if (depth === 0) break;
      depth--;
    }
  }
  return depth === 0 ? { url: text.slice(offset, end), end } : null;
}

const title = String.raw`(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^()\\])*\))`;
const inlineEnd = new RegExp(`^(?:\\s+${title})?\\s*\\)`);
const definitionEnd = new RegExp(`^(?:[ \\t]+${title})?[ \\t]*$`);
// "\[" is a literal bracket, not a link; "\\[" is an escaped backslash before a real one.
const escaped = (text, index) => {
  let slashes = 0;
  while (text[index - slashes - 1] === '\\') slashes++;
  return slashes % 2 === 1;
};

function markdownTargets(source, markdownOnly, images) {
  const definitions = new Map();
  for (const match of markdownOnly.matchAll(/^ {0,3}\[((?:\\.|[^\[\]\\\r\n])+)\]:[ \t]*/gm)) {
    const destination = destinationAt(source, match.index + match[0].length);
    const key = labelKey(match[1]);
    if (!destination?.url || definitions.has(key)) continue;
    const [remainder] = source.slice(destination.end).split('\n', 1);
    if (definitionEnd.test(remainder)) {
      definitions.set(key, destination.url);
    }
  }

  const urls = [];
  const spans = [];
  for (const match of markdownOnly.matchAll(images ? /!\[/g : /\[/g)) {
    if (match.index < (spans.at(-1)?.end ?? 0) || escaped(markdownOnly, match.index + match[0].length - 1)) continue;
    const altStart = match.index + match[0].length;
    const altEnd = bracketEnd(markdownOnly, altStart);
    if (altEnd < 0) continue;
    let end = altEnd + 1;
    let url;
    if (source[end] === '(') {
      const destination = destinationAt(source, end + 1);
      const close = destination && inlineEnd.exec(source.slice(destination.end));
      if (close) {
        url = destination.url;
        end = destination.end + close[0].length;
      }
    }
    if (url === undefined) {
      let label = markdownOnly.slice(altStart, altEnd);
      if (source[end] === '[') {
        const labelEnd = bracketEnd(markdownOnly, end + 1);
        if (labelEnd < 0) continue;
        label = markdownOnly.slice(end + 1, labelEnd) || label;
        end = labelEnd + 1;
      }
      url = definitions.get(labelKey(label));
    }
    if (url === undefined) continue;
    urls.push(unescapeMarkdown(url));
    spans.push({ start: match.index, end });
  }
  return { urls, spans };
}

function maskImages(text, imageSpans) {
  let out = '';
  let cursor = 0;
  for (const { start, end } of imageSpans) {
    out += text.slice(cursor, start) + blank(text.slice(start, end));
    cursor = end;
  }
  return out + text.slice(cursor);
}

// A srcset URL can contain commas (including data URLs). Whitespace ends the URL,
// and commas after a URL or its descriptors separate candidates.
function srcsetUrls(srcset) {
  const urls = [];
  let rest = srcset;
  for (;;) {
    rest = rest.replace(/^[\t\n\f\r ,]+/, '');
    if (!rest) return urls;
    const [url] = /^[^\t\n\f\r ]+/.exec(rest);
    urls.push(url.replace(/,+$/, ''));
    rest = rest.slice(url.length);
    if (!url.endsWith(',')) rest = rest.replace(/^(?:\([^)]*\)|[^,(])*,?/, '');
  }
}

function localPath(url) {
  if (/^(?:file:|[a-z]:[/\\])/i.test(url)) throw Error('expected a repository path');
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(url)) return;
  const pathname = url.split(/[?#]/, 1)[0];
  if (!pathname) return;
  const relative = path.posix.normalize(decodeURIComponent(pathname).replace(/^\/+/, ''));
  if (/^(?:\.\.(?:\/|$))|[\\\x00]/.test(relative)) throw Error('expected a repository path');
  return relative;
}

function isRepositoryPath(root, relative, allowDirectory = false) {
  // A link to the root can normalize to "./" (from "./" or "docs/../"), not only ".".
  if (allowDirectory) relative = relative.replace(/\/$/, '');
  if (allowDirectory && relative === '.') return true;
  const parts = relative.split('/');
  let directory = root;
  for (const [i, part] of parts.entries()) {
    // Directory entries enforce exact spelling on case-insensitive filesystems, too.
    const entry = fs.readdirSync(directory, { withFileTypes: true }).find(item => item.name === part);
    if (i === parts.length - 1) return entry?.isFile() || (allowDirectory && entry?.isDirectory());
    if (!entry?.isDirectory()) return false;
    directory = path.join(directory, part);
  }
}

function checkReadme(root, readme) {
  const { source, markdownOnly, html, news } = readmeMarkup(readme);
  const { urls, spans: imageSpans } = markdownTargets(source, markdownOnly, true);
  const $ = cheerio.load(maskImages(html, imageSpans), {}, false);
  $('img[src]').each((_, element) => urls.push($(element).attr('src')));
  $('source[srcset], img[srcset]').each((_, element) => {
    urls.push(...srcsetUrls($(element).attr('srcset')));
  });

  const problems = [];
  const images = new Set();
  if (news.join(',') !== 'start,end') {
    problems.push('README.md must contain one <!-- news:start --> followed by one <!-- news:end -->.');
  }
  for (const url of new Set(urls.map(value => value.trim()))) {
    let relative;
    try {
      relative = localPath(url);
    } catch {
      problems.push(`Invalid local image path in README.md: ${url}`);
      continue;
    }
    if (!relative || images.has(relative)) continue;
    images.add(relative);
    if (!isRepositoryPath(root, relative)) problems.push(`Missing local image in README.md: ${relative}`);
  }
  // Mask images first so an outer [![alt](image)](link) still contributes its destination.
  const links = maskImages(markdownOnly, imageSpans);
  const { urls: hrefs } = markdownTargets(source, links, false);
  $('a[href]').each((_, element) => hrefs.push($(element).attr('href').trim()));
  const pictures = $('picture').toArray().map(element => {
    const picture = $(element);
    const fallback = picture.children('img');
    const sources = picture.children('source').toArray().map(node => ({
      media: $(node).attr('media') || '',
      urls: srcsetUrls($(node).attr('srcset') || ''),
    }));
    return { sources, alt: fallback.attr('alt')?.trim(), src: fallback.attr('src')?.trim(), href: picture.closest('a').attr('href') };
  });
  return { problems, images: [...images], links, hrefs, pictures };
}

function checkBrandSvgs(root) {
  const problems = [];
  function checkDirectory(relative) {
    const entries = fs.readdirSync(path.join(root, relative), { withFileTypes: true });
    const byName = new Map(entries.map(entry => [entry.name, entry]));
    for (const name of [...byName.keys()].sort()) {
      const entry = byName.get(name);
      const file = `${relative}/${name}`;
      if (entry.isDirectory()) {
        checkDirectory(file);
        continue;
      }
      if (!/\.svg$/i.test(name)) continue;
      const variant = /^(.*)-(dark|light)(\.svg)$/i.exec(name);
      if (variant) {
        const [, stem, theme, ext] = variant;
        const counterpart = theme.toLowerCase() === 'dark' ? 'light' : 'dark';
        const partner = `${stem}-${counterpart}${ext}`;
        if (!byName.get(partner)?.isFile()) problems.push(`${file}: missing ${partner}`);
      }
      if (!entry.isFile()) {
        problems.push(`${file}: expected a regular SVG file`);
        continue;
      }
      const absolute = path.join(root, file);
      if (fs.statSync(absolute).size > maxSvgBytes) {
        problems.push(`${file}: exceeds ${maxSvgBytes} bytes (300 KB)`);
        continue;
      }
      try {
        checkSvg(fs.readFileSync(absolute));
      } catch (error) {
        problems.push(`${file}: ${error.message}`);
      }
    }
  }
  if (!fs.lstatSync(path.join(root, brandDir), { throwIfNoEntry: false })?.isDirectory()) {
    return [`${brandDir}: missing brand directory`];
  }
  checkDirectory(brandDir);
  return problems;
}

module.exports = { checkReadme, checkBrandSvgs, localPath, isRepositoryPath };
