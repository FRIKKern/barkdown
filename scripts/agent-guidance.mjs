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
const codeSpan = /(?<!(?<!\\)(?:\\\\)*\\)(?<!`)(`+)(?!`)[^]*?(?<!`)\1(?!`)/g;
const inlineLink = /(?<!(?<!\\)(?:\\\\)*[\\!])\[((?:\\.|[^[\]\\])*)\]\((?:<[^<>\n]*>|(?:\\.|[^()\s\\]|\((?:\\.|[^()\s\\])*\))*)(?:\s+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^()\\])*\)))?\s*\)/g;
const rawHtml = /(?<!(?<!\\)(?:\\\\)*\\)(?:<[A-Za-z][A-Za-z0-9-]*(?:\s+[A-Za-z_:][A-Za-z0-9_.:-]*(?:\s*=\s*(?:[^\s"'=<>`]+|'[^']*'|"[^"]*"))?)*\s*\/?>|<\/[A-Za-z][A-Za-z0-9-]*\s*>|<!---?>|<!--[^]*?-->|<\?[^]*?\?>|<![A-Za-z][^>]*>|<!\[CDATA\[[^]*?\]\]>)/g;
const spanOrReference = /\uE000(\d+)\uE001|(?<!(?<!\\)(?:\\\\)*\\)&(?:#([0-9]{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z][a-zA-Z0-9]*));/g;
function headingText(text) {
  const spans = [];
  return text.replace(codeSpan, span => `\uE000${spans.push(span) - 1}\uE001`)
    .replace(rawHtml, '')
    .replace(inlineLink, '$1')
    .replace(spanOrReference, (reference, span, decimal, hex, name) => {
      if (span !== undefined) return spans[span];
      if (name !== undefined) return Object.hasOwn(namedCharacterReferences, name) ? namedCharacterReferences[name] : reference;
      const codePoint = decimal !== undefined ? Number.parseInt(decimal, 10) : Number.parseInt(hex, 16);
      return !codePoint || codePoint > 0x10FFFF || (codePoint >= 0xD800 && codePoint <= 0xDFFF) ? '\uFFFD' : String.fromCodePoint(codePoint);
    });
}

// The anchors GitHub gives the level-two headings of a Markdown file, as github-slugger makes them: lower case,
// every character but letters, marks, digits, connectors, spaces and hyphens dropped, each space a hyphen, and a
// repeated heading suffixed -1, -2 and so on. "## Local authority (Windows)" is #local-authority-windows.
// Repeats are counted across every heading level, so "## Plan" after "### Plan" is #plan-1; only the level-two
// anchors are returned. A "#..." line inside a fenced code block is code: it gets no anchor and numbers nothing.
export function headingAnchors(markdown) {
  const anchors = new Set(), used = new Set(), counts = new Map();
  let fence;
  for (const line of markdown.split(/\r?\n/)) {
    // CommonMark fences: up to three spaces, then three or more backticks or tildes. A backtick fence's info string
    // has no backtick; the closing fence uses the same character, is at least as long and has nothing after it.
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
      continue;
    }
    if (marker && !(marker[1][0] === '`' && marker[2].includes('`'))) { fence = marker[1]; continue; }
    // An ATX heading may start after up to three spaces, and its #s are followed by a space or a tab (four spaces
    // make indented code). It may end in a closing run of #s after a space or tab; that is not part of the text.
    const heading = /^ {0,3}(#{1,6})[ \t]+(.+)$/.exec(line);
    if (!heading) continue;
    const title = headingText(heading[2].replace(/(?:^|[ \t]+)#+[ \t]*$/, ''));
    const base = title.trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '').replace(/ /g, '-');
    let anchor = base;
    while (used.has(anchor)) { counts.set(base, (counts.get(base) ?? 0) + 1); anchor = `${base}-${counts.get(base)}`; }
    used.add(anchor);
    if (heading[1] === '##') anchors.add(anchor);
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
  const sections = headingAnchors(texts['docs/CYCLES.md']);
  const routes = [...texts['AGENTS.md'].matchAll(/docs\/CYCLES\.md#([^`\s)]*)/g)];
  if (!routes.length) fail('AGENTS.md has no cycle section routes');
  for (const [route, section] of routes) {
    if (!sections.has(section)) fail('AGENTS.md links a missing cycle section: ' + route);
  }
  for (const target of ['AGENTS.md', 'docs/CYCLES.md', 'docs/plan.json']) {
    if (!texts['.claude/skills/plan-followup/SKILL.md']?.includes('`' + target + '`')) fail('planning skill is missing its route to ' + target);
  }
  const handoffTarget = cycle.handoff.replace(/^docs\//, '');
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
