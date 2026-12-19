import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { root } from './plan.mjs';
import namedCharacterReferences from './html-named-character-references.cjs';

// GitHub slugs a heading's rendered text: an inline link gives its text, not its destination, so
// "## See [the plan](PLAN.md)" is #see-the-plan. Code spans bind first, as in CommonMark: a code span inside a link's
// text stays in it ("## See [`plan`](PLAN.md)" is #see-plan), and a link written inside a code span stays literal.
// So code spans are masked with placeholders, links are replaced by their text, then the spans are put back.
// A bracket, backtick, bang or ampersand after an odd run of backslashes is escaped; after an even run it is not.
// Entity references outside code spans render as the characters they stand for ("&amp;" is "&"), decoded once
// as CommonMark does: a known name, or 1-7 decimal or 1-6 hex digits, with 0, surrogates and out-of-range as U+FFFD.
// They are decoded in the same pass that restores the spans, so neither output is read again.
// Raw HTML outside code spans (an open or closing tag, a comment, a processing instruction, a declaration or CDATA, as
// CommonMark defines them) renders as markup, not text: "## Press <kbd>Ctrl</kbd>" reads "Press Ctrl" and is
// #press-ctrl. It is dropped before links are read, so a tag inside a link's text goes too. An escaped "<", or one
// that starts no tag ("a < b", an autolink), stays text.
// Emphasis renders as its text, so "## Use _one_ source" reads "Use one source" and is #use-one-source. A "_" is kept
// where CommonMark keeps it: inside a word ("snake_case"), with no partner ("_draft"), escaped or in a code span.
// Delimiter runs pair as cmark-gfm pairs them, by flanking and the rule of three; a link's text pairs on its own.
const codeSpan = /(?<!(?<!\\)(?:\\\\)*\\)(?<!`)(`+)(?!`)[^]*?(?<!`)\1(?!`)/g;
const inlineLink = /(?<!(?<!\\)(?:\\\\)*[\\!])\[((?:\\.|[^[\]\\])*)\]\((?:<[^<>\n]*>|(?:\\.|[^()\s\\]|\((?:\\.|[^()\s\\])*\))*)(?:\s+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^()\\])*\)))?\s*\)/g;
const rawHtml = /(?<!(?<!\\)(?:\\\\)*\\)(?:<[A-Za-z][A-Za-z0-9-]*(?:\s+[A-Za-z_:][A-Za-z0-9_.:-]*(?:\s*=\s*(?:[^\s"'=<>`]+|'[^']*'|"[^"]*"))?)*\s*\/?>|<\/[A-Za-z][A-Za-z0-9-]*\s*>|<!---?>|<!--[^]*?-->|<\?[^]*?\?>|<![A-Za-z][^>]*>|<!\[CDATA\[[^]*?\]\]>)/g;
const spanOrReference = /\uE000(\d+)\uE001|([\uE002-\uE004])|(?<!(?<!\\)(?:\\\\)*\\)&(?:#([0-9]{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z][a-zA-Z0-9]*));/g;
// Placeholders: U+E000/U+E001 wrap a masked code span, U+E002 stands where a tag or a link's brackets were (punctuation
// to its neighbours, as "<", ">", "[" and ")" are, and nothing in the text), U+E003/U+E004 are a "_"/"*" kept literal.
const marks = { '\uE002': '', '\uE003': '_', '\uE004': '*' };
const asciiPunctuation = /[!-\/:-@[-`{-~]/;
const punctuation = /[!-\/:-@[-`{-~\uE000-\uE002]|\p{P}/u, whitespace = /[\t\n\v\f\r]|\p{Zs}/u;
function emphasisText(text) {
  const runs = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\' && asciiPunctuation.test(text[i + 1] ?? '')) { i++; continue; }
    if (text[i] !== '*' && text[i] !== '_') continue;
    let end = i;
    while (text[end + 1] === text[i]) end++;
    const before = [...text.slice(0, i)].at(-1) ?? ' ', after = [...text.slice(end + 1)][0] ?? ' ';
    const left = !whitespace.test(after) && (!punctuation.test(after) || whitespace.test(before) || punctuation.test(before));
    const right = !whitespace.test(before) && (!punctuation.test(before) || whitespace.test(after) || punctuation.test(after));
    const underscore = text[i] === '_';
    runs.push({ start: i, char: text[i], length: end - i + 1, count: end - i + 1, active: true,
      open: left && (!underscore || !right || punctuation.test(before)), close: right && (!underscore || !left || punctuation.test(after)) });
    i = end;
  }
  for (const [c, closer] of runs.entries()) {
    while (closer.close && closer.active && closer.count) {
      let o = c - 1;
      for (; o >= 0; o--) {
        const opener = runs[o];
        if (!opener.active || !opener.open || opener.char !== closer.char || !opener.count) continue;
        const both = opener.close || closer.open, sum = opener.length + closer.length;
        if (!both || sum % 3 || (opener.length % 3 === 0 && closer.length % 3 === 0)) break;
      }
      if (o < 0) { if (!closer.open) closer.active = false; break; }
      const used = runs[o].count >= 2 && closer.count >= 2 ? 2 : 1;
      runs[o].count -= used; closer.count -= used;
      for (let between = o + 1; between < c; between++) runs[between].active = false;
      if (!runs[o].count) runs[o].active = false;
    }
  }
  let result = '', from = 0;
  for (const run of runs) {
    result += text.slice(from, run.start) + (run.char === '_' ? '\uE003' : '\uE004').repeat(run.count);
    from = run.start + run.length;
  }
  return result + text.slice(from);
}
function headingText(text) {
  const spans = [];
  return emphasisText(text.replace(codeSpan, span => `\uE000${spans.push(span) - 1}\uE001`)
    .replace(rawHtml, '\uE002')
    .replace(inlineLink, (link, linkText) => `\uE002${emphasisText(linkText)}\uE002`))
    .replace(spanOrReference, (reference, span, mark, decimal, hex, name) => {
      if (span !== undefined) return spans[span];
      if (mark !== undefined) return marks[mark];
      if (name !== undefined) return Object.hasOwn(namedCharacterReferences, name) ? namedCharacterReferences[name] : reference;
      const codePoint = decimal !== undefined ? Number.parseInt(decimal, 10) : Number.parseInt(hex, 16);
      return !codePoint || codePoint > 0x10FFFF || (codePoint >= 0xD800 && codePoint <= 0xDFFF) ? '\uFFFD' : String.fromCodePoint(codePoint);
    });
}

// Which lines start a block other than a paragraph, as cmark-gfm reads them. An HTML block of types 1-5 runs to its
// own end marker, across blank lines; types 6 and 7 run to a blank line, and type 7 (a lone complete tag) cannot
// interrupt a paragraph. A bullet item, or an ordered item numbered 1, interrupts a paragraph only if it has content.
const htmlBlockTags = 'address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|' +
  'fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|' +
  'noframes|ol|optgroup|option|p|param|section|source|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul';
const htmlBlocks = [
  [/^ {0,3}<(?:script|pre|style)(?:[\s>]|$)/i, /<\/(?:script|pre|style)>/i], [/^ {0,3}<!--/, /-->/], [/^ {0,3}<\?/, /\?>/],
  [/^ {0,3}<![A-Z]/, />/], [/^ {0,3}<!\[CDATA\[/, /\]\]>/], [new RegExp(String.raw`^ {0,3}<\/?(?:${htmlBlockTags})(?:[\s>]|\/>|$)`, 'i'), null]
];
const loneTag = /^ {0,3}(?:<[A-Za-z][A-Za-z0-9-]*(?:\s+[A-Za-z_:][A-Za-z0-9_.:-]*(?:\s*=\s*(?:[^\s"'=<>`]+|'[^']*'|"[^"]*"))?)*\s*\/?>|<\/[A-Za-z][A-Za-z0-9-]*\s*>)[ \t]*$/;
const thematicBreak = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/, blockQuote = /^ {0,3}>/, indentedCode = /^(?: {0,3}\t| {4})/;
const tableCells = row => row.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).length;
const tableDelimiter = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;

// The anchors GitHub gives the level-two headings of a Markdown file, as github-slugger makes them: lower case,
// every character but letters, marks, digits, connectors, spaces and hyphens dropped, each space a hyphen, and a
// repeated heading suffixed -1, -2 and so on. "## Local authority (Windows)" is #local-authority-windows.
// Repeats are counted across every heading level, so "## Plan" after "### Plan" is #plan-1; only the level-two
// anchors are returned. A "#..." line inside a fenced code block is code, and inside an HTML block (a comment, a
// <details> block) it is HTML: either way it gets no anchor and numbers nothing.
// A setext heading is a heading too: a paragraph underlined with "-" is level two and with "=" level one, so
// "Plan" over "----" is #plan. Only a paragraph takes an underline; after a list item, quote, table, HTML block or
// indented code, or alone, "---" is a thematic break. A multi-line paragraph is one heading, its lines joined.
export function headingAnchors(markdown) {
  const anchors = new Set(), used = new Set(), counts = new Map();
  const add = (level, text) => {
    const base = headingText(text).trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '').replace(/ /g, '-');
    let anchor = base;
    while (used.has(anchor)) { counts.set(base, (counts.get(base) ?? 0) + 1); anchor = `${base}-${counts.get(base)}`; }
    used.add(anchor);
    if (level === 2) anchors.add(anchor);
  };
  // block: null between blocks, 'paragraph' (its lines in paragraph), 'code' (indented) or 'container' (a list,
  // quote or table, which a blank line or a thematic break or HTML block at the margin ends); html: an open HTML
  // block's end marker, or true for one that a blank line ends.
  let fence, block = null, paragraph = [], html = null;
  for (const line of markdown.split(/\r?\n/)) {
    // CommonMark fences: up to three spaces, then three or more backticks or tildes. A backtick fence's info string
    // has no backtick; the closing fence uses the same character, is at least as long and has nothing after it.
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    // An open fence takes every line up to its closing fence, so "<!--" in code opens no HTML block.
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
      continue;
    }
    // An open HTML block takes every line up to its end, so a "## ..." line in a comment or a <details> block is HTML:
    // GitHub gives it no anchor and it numbers nothing. A ``` or ~~~ line in one is HTML too and opens no fence, so it
    // cannot swallow the end marker and hide the headings after the block.
    const blank = /^[ \t]*$/.test(line);
    if (html) { if (html === true ? blank : html.test(line)) html = null; continue; }
    if (marker && !(marker[1][0] === '`' && marker[2].includes('`'))) { fence = marker[1]; block = null; paragraph = []; continue; }
    // An ATX heading may start after up to three spaces, and its #s are followed by a space or a tab (four spaces
    // make indented code). It may end in a closing run of #s after a space or tab; that is not part of the text.
    const heading = /^ {0,3}(#{1,6})[ \t]+(.+)$/.exec(line);
    if (heading) add(heading[1].length, heading[2].replace(/(?:^|[ \t]+)#+[ \t]*$/, ''));
    if (blank || heading) { block = null; paragraph = []; continue; }
    const indented = indentedCode.test(line);
    const opensHtml = () => {
      const found = htmlBlocks.find(([start]) => start.test(line));
      if (found) html = found[1] ? (found[1].test(line.replace(found[0], '')) ? null : found[1]) : true;
      return Boolean(found);
    };
    if (block === 'paragraph') {
      const underline = /^ {0,3}(=+|-+)[ \t]*$/.exec(line);
      if (underline) { add(underline[1][0] === '=' ? 1 : 2, paragraph.join('\n')); block = null; paragraph = []; continue; }
      if (!indented) {
        if (thematicBreak.test(line)) { block = null; paragraph = []; continue; }
        if (line.includes('|') && tableDelimiter.test(line) && /(?<!\\)\|/.test(paragraph.at(-1)) && tableCells(line) === tableCells(paragraph.at(-1)) ||
            blockQuote.test(line) || /^ {0,3}(?:[-+*]|1[.)])[ \t]+\S/.test(line)) { block = 'container'; paragraph = []; continue; }
        if (opensHtml()) { block = null; paragraph = []; continue; }
      }
      paragraph.push(line.trim());
      continue;
    }
    if (block === 'container' && !thematicBreak.test(line) && !htmlBlocks.some(([start]) => start.test(line))) continue;
    if (block === 'code' && indented) continue;
    block = null; paragraph = [];
    if (indented) block = 'code';
    else if (thematicBreak.test(line)) continue;
    else if (blockQuote.test(line) || /^ {0,3}(?:[-+*]|\d{1,9}[.)])(?:[ \t]|$)/.test(line)) block = 'container';
    else if (!opensHtml()) {
      if (loneTag.test(line)) html = true;
      else { block = 'paragraph'; paragraph = [line.trim()]; }
    }
  }
  return anchors;
}

// Structural routing and delivery guards, not semantic instruction compliance.
export function validateAgentGuidance({ texts, cycle, tracked }) {
  const fail = message => { throw new Error('Agent guidance: ' + message); };
  if (texts['CLAUDE.md']?.trim() !== '# Claude repository entry\n\n@AGENTS.md') {
    fail('CLAUDE.md must remain a thin import of AGENTS.md; keep shared rules canonical');
  }
  for (const target of ['docs/NEXT-AGENT.md', 'docs/PLAN.md', 'docs/DESIGN-DECISIONS.md', 'docs/ACCEPTANCE.md', 'docs/CYCLES.md', 'docs/visual/RULES.md']) {
    if (!texts['AGENTS.md']?.includes('`' + target + '`')) fail('AGENTS.md is missing its route to ' + target);
  }
  // The workflow uses plain level-two headings. A valid file alone can still lead to a dead section.
  // A route ends where its link does: at a space, backtick or ")", at the "]" of a link text that shows the route
  // ("[docs/CYCLES.md#plan](docs/CYCLES.md#plan)") or the ">" of a <destination>. No anchor holds those characters.
  const sections = headingAnchors(texts['docs/CYCLES.md']);
  const routes = [...texts['AGENTS.md'].matchAll(/docs\/CYCLES\.md#([^`\s)\]>]*)/g)];
  if (!routes.length) fail('AGENTS.md has no cycle section routes');
  for (const [route, section] of routes) {
    if (!sections.has(section)) fail('AGENTS.md links a missing cycle section: ' + route);
  }
  for (const target of ['AGENTS.md', 'docs/CYCLES.md', 'docs/plan.json']) {
    if (!texts['.claude/skills/plan-followup/SKILL.md']?.includes('`' + target + '`')) fail('planning skill is missing its route to ' + target);
  }
  // docs/NEXT-AGENT.md links the handoff relative to docs/: one under docs/ drops that prefix, and one elsewhere in the
  // repository goes up a level first ("notes/C1.md" is "../notes/C1.md"; "notes/C1.md" from docs/ is docs/notes/C1.md).
  const handoffTarget = cycle.handoff.startsWith('docs/') ? cycle.handoff.slice('docs/'.length) : '../' + cycle.handoff;
  if (!texts['docs/NEXT-AGENT.md']?.includes('](' + handoffTarget + ')')) {
    fail('NEXT-AGENT.md must link the current cycle handoff: ' + handoffTarget);
  }
  if (cycle.status === 'done') {
    for (const entry of [cycle.handoff, ...cycle.evidence]) {
      if (/^https:\/\//.test(entry)) continue;
      const file = entry.split('#')[0];
      if (!tracked.has(file)) fail('completed cycle evidence is not tracked; stage it before closeout: ' + file);
    }
  }
}

export function checkAgentGuidance(cycle) {
  const files = ['CLAUDE.md', 'AGENTS.md', '.claude/skills/plan-followup/SKILL.md', 'docs/NEXT-AGENT.md', 'docs/CYCLES.md'];
  const texts = Object.fromEntries(files.map(file => [file, fs.readFileSync(root + '/' + file, 'utf8').replace(/\r\n/g, '\n')]));
  const tracked = new Set(execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0'));
  validateAgentGuidance({ texts, cycle, tracked });
  return { texts, cycle, tracked };
}
