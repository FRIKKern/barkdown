import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { checkCycleRecords } from './check-cycle.mjs';
import { loadCycle, validateCycle } from './cycle.mjs';

test('cycle records reject rolled-over dates and linked handoff or evidence files', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'barkdown-cycle-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const docs = path.join(tmp, 'docs');
  fs.mkdirSync(docs);
  fs.writeFileSync(path.join(docs, 'handoff.md'), 'fixture');
  fs.symlinkSync(docs, path.join(tmp, 'alias'), 'junction');
  const cycle = { checkpoint: '2024-02-29', handoff: 'docs/handoff.md', evidence: ['docs/handoff.md#result'] };
  assert.doesNotThrow(() => checkCycleRecords(cycle, tmp));
  assert.throws(() => checkCycleRecords({ ...cycle, checkpoint: '2026-02-29' }, tmp), /Invalid cycle checkpoint date/);
  assert.throws(() => checkCycleRecords({ ...cycle, handoff: 'alias/handoff.md' }, tmp), /linked evidence/);
  assert.throws(() => checkCycleRecords({ ...cycle, evidence: ['alias/handoff.md'] }, tmp), /linked evidence/);
});

test('validateCycle rejects checkpoint dates that do not exist on the calendar', () => {
  const cycle = loadCycle();
  // Date.parse rolls 2026-02-30 over to 2 March instead of failing, so npm run cycle printed it.
  for (const checkpoint of ['2026-02-29', '2026-02-30', '2026-04-31', '2025-06-31'])
    assert.throws(() => validateCycle({ ...cycle, checkpoint }), /invalid checkpoint date/, checkpoint);
  for (const checkpoint of ['2024-02-29', '2026-12-31']) assert.doesNotThrow(() => validateCycle({ ...cycle, checkpoint }), checkpoint);
});

test('validateCycle refuses a blocked cycle whose reason is not words, instead of crashing', () => {
  const cycle = loadCycle();
  for (const reason of [undefined, null, '', '   ', 42, 0, true, ['waiting'], { why: 'waiting' }])
    assert.throws(() => validateCycle({ ...cycle, status: 'blocked', reason }), /^Error: Cycle: blocked without reason$/, JSON.stringify(reason));
  assert.doesNotThrow(() => validateCycle({ ...cycle, status: 'blocked', reason: 'Waiting on review' }));
});

test('cycle section routes use the anchors GitHub gives headings with punctuation', async () => {
  const { validateAgentGuidance } = await import('./agent-guidance.mjs');
  const routes = ['docs/NEXT-AGENT.md', 'docs/PLAN.md', 'docs/DESIGN-DECISIONS.md', 'docs/ACCEPTANCE.md', 'docs/CYCLES.md', 'docs/visual/RULES.md']
    .map(file => '`' + file + '`').join(' ');
  const guidance = anchor => ({
    texts: {
      'CLAUDE.md': '# Claude repository entry\n\n@AGENTS.md\n',
      'AGENTS.md': `${routes}\n[Section](docs/CYCLES.md#${anchor})\n`,
      'docs/CYCLES.md': '# Cycles\n\n## Local authority (Windows)\n\n## Plan, then code\n\n## Plan, then code\n',
      '.claude/skills/plan-followup/SKILL.md': '`AGENTS.md` `docs/CYCLES.md` `docs/plan.json`',
      'docs/NEXT-AGENT.md': '[Handoff](cycles/now.md)'
    },
    cycle: { status: 'active', handoff: 'docs/cycles/now.md', evidence: [] },
    tracked: new Set()
  });
  // GitHub drops the punctuation, so these links open the section.
  for (const anchor of ['local-authority-windows', 'plan-then-code', 'plan-then-code-1'])
    assert.doesNotThrow(() => validateAgentGuidance(guidance(anchor)), anchor);
  // These keep punctuation GitHub drops, or name a repeat that does not exist: dead links.
  for (const anchor of ['local-authority-(windows', 'plan,-then-code', 'plan-then-code-2'])
    assert.throws(() => validateAgentGuidance(guidance(anchor)), /missing cycle section/, anchor);
});

test('a cycle section route ends where its link does: at the ] of a link text or the > of a <destination>', async () => {
  const { validateAgentGuidance } = await import('./agent-guidance.mjs');
  const routes = ['docs/NEXT-AGENT.md', 'docs/PLAN.md', 'docs/DESIGN-DECISIONS.md', 'docs/ACCEPTANCE.md', 'docs/CYCLES.md', 'docs/visual/RULES.md']
    .map(file => '`' + file + '`').join(' ');
  const guidance = link => ({
    texts: {
      'CLAUDE.md': '# Claude repository entry\n\n@AGENTS.md\n', 'AGENTS.md': `${routes}\n${link}\n`,
      'docs/CYCLES.md': '# Cycles\n\n## Plan, then code\n',
      '.claude/skills/plan-followup/SKILL.md': '`AGENTS.md` `docs/CYCLES.md` `docs/plan.json`', 'docs/NEXT-AGENT.md': '[Handoff](cycles/now.md)'
    },
    cycle: { status: 'active', handoff: 'docs/cycles/now.md', evidence: [] }, tracked: new Set()
  });
  // GitHub opens #plan-then-code from each of these: a link whose text shows the route, and a destination in <>.
  for (const link of ['[docs/CYCLES.md#plan-then-code](docs/CYCLES.md#plan-then-code)', '[Plan](<docs/CYCLES.md#plan-then-code>)'])
    assert.doesNotThrow(() => validateAgentGuidance(guidance(link)), link);
  // A dead section is still dead in either form.
  for (const link of ['[docs/CYCLES.md#plan](docs/CYCLES.md#plan-then-code)', '[Plan](<docs/CYCLES.md#plan>)'])
    assert.throws(() => validateAgentGuidance(guidance(link)), /missing cycle section: docs\/CYCLES\.md#plan$/, link);
});

test('cycle section routes ignore heading-like lines inside fenced code blocks', async () => {
  const { headingAnchors } = await import('./agent-guidance.mjs');
  // GitHub renders a fenced "## ..." line as code, so it gets no anchor and does not number a later repeat.
  const markdown = [
    '# Cycles', '', '## Plan', '',
    '```sh', '## Shell comment', '```', '',
    '  ~~~~markdown', '## Example section', '## Plan', '~~~', '~~~~', '',
    '``` not a fence because the info string has a ` backtick', '## After inline code', '',
    '## Plan', '',
    '````', '## Unclosed fence runs to the end', '```', '## Still code'
  ].join('\n');
  assert.deepEqual([...headingAnchors(markdown)], ['plan', 'after-inline-code', 'plan-1']);
});

test('cycle section routes drop the closing #s of a heading, as GitHub does', async () => {
  const { headingAnchors } = await import('./agent-guidance.mjs');
  // "## Plan ##" renders as "Plan": the closing run after a space is not heading text. "## C#" keeps its #.
  const markdown = ['# Cycles', '', '## Plan ##', '', '## Local authority (Windows) ###  ', '', '## C#', '', '## Plan', ''].join('\n');
  assert.deepEqual([...headingAnchors(markdown)], ['plan', 'local-authority-windows', 'c', 'plan-1']);
});

test('cycle section routes number a repeat after a heading of any level, as GitHub does', async () => {
  const { headingAnchors } = await import('./agent-guidance.mjs');
  // GitHub numbers repeats across every heading level: after "# Cycles" and "### Checks", "## Cycles" is
  // #cycles-1 and "## Checks" is #checks-1, so #checks opens the level-three heading, not the section.
  const markdown = ['# Cycles', '', '## Plan', '', '### Checks', '', '## Checks', '', '## Cycles', '', '#### Plan ##', '', '## Plan', ''].join('\n');
  assert.deepEqual([...headingAnchors(markdown)], ['plan', 'checks-1', 'cycles-1', 'plan-2']);
});

test('cycle section routes see a heading indented up to three spaces or opened with a tab, as GitHub does', async () => {
  const { headingAnchors } = await import('./agent-guidance.mjs');
  // CommonMark opens an ATX heading after up to three spaces, with a space or a tab after the #s, so GitHub gives
  // "   ## Checks" and "##<tab>Plan" anchors and numbers repeats after them. Four spaces make indented code.
  const markdown = ['# Cycles', '', '## Plan', '', '   ## Checks', '', '##\tPlan', '', '    ## Code, not a heading', '', '## Plan', ''].join('\n');
  assert.deepEqual([...headingAnchors(markdown)], ['plan', 'checks', 'plan-1', 'plan-2']);
});

test('cycle section routes slug a link in a heading by its text, as GitHub does', async () => {
  const { headingAnchors } = await import('./agent-guidance.mjs');
  // GitHub slugs the rendered text: "## See [the plan](PLAN.md)" is #see-the-plan, not #see-the-planplanmd. A title
  // is not text either. A link written inside a code span, or after an escaped bracket, stays literal.
  const markdown = [
    '# Cycles', '', '## See [the plan](PLAN.md)', '',
    '## Closeout ([acceptance](ACCEPTANCE.md#a1 "Gates"))', '',
    '## Write `[x](y)` literally', '', '## Escaped \\[not](a-link)', '',
    '## See the plan', ''
  ].join('\n');
  assert.deepEqual([...headingAnchors(markdown)],
    ['see-the-plan', 'closeout-acceptance', 'write-xy-literally', 'escaped-nota-link', 'see-the-plan-1']);
});

test('cycle section routes keep a code span in a link and a link in a code span, as GitHub does', async () => {
  const { headingAnchors } = await import('./agent-guidance.mjs');
  // Code spans bind before links: "## See [`plan`](PLAN.md)" is #see-plan, not #see-planplanmd, while
  // "## Keep `[a](b)` literal" stays #keep-ab-literal. A backslash escapes the next bracket, backtick or bang, so
  // after "\\" (an escaped backslash) a link or code span is real again. Empty, consecutive and parenthesised links
  // give their text too.
  const markdown = [
    '# Cycles', '', '## See [`plan`](PLAN.md)', '',
    '## Run [`npm test`](docs/test.md) now', '',
    '## Keep `[a](b)` literal', '',
    '## Split [a `]` b](c)', '', '## Open [a `b](c)` d', '',
    '## Escaped \\[a](b)', '', '## Backslash \\\\[a](b)', '', '## Odd \\\\\\[a](b)', '',
    '## Bang \\![a](b)', '', '## Tick \\\\`[a](b)`', '',
    '## Empty [](x) link', '', '## Pair [a](b)[c](d)', '', '## Parens [a](b(c))', ''
  ].join('\n');
  assert.deepEqual([...headingAnchors(markdown)], [
    'see-plan', 'run-npm-test-now', 'keep-ab-literal', 'split-a--b', 'open-a-bc-d',
    'escaped-ab', 'backslash-a', 'odd-ab', 'bang-a', 'tick-ab',
    'empty--link', 'pair-ac', 'parens-a'
  ]);
});

test('cycle section routes slug a heading by the characters its entity references stand for, as GitHub does', async () => {
  const { headingAnchors } = await import('./agent-guidance.mjs');
  // GitHub slugs the rendered text, so "## Notes &amp; checks" reads "Notes & checks" and is #notes--checks, not
  // #notes-amp-checks. Named, decimal and hex references are decoded once. A reference inside a code span, after an
  // escaping backslash, or with an unknown name stays literal text.
  const markdown = [
    '# Cycles', '', '## Notes &amp; checks', '', '## Caf&eacute; rules', '', '## Step&#32;one', '', '## Hex &#x41;BC', '',
    '## A&nbsp;B', '', '## Twice &amp;amp; once', '', '## Keep `&amp;` in code', '', '## Escaped \\&amp; stays', '',
    '## Unknown &bogus; name', '', '## Notes & checks', ''
  ].join('\n');
  assert.deepEqual([...headingAnchors(markdown)], [
    'notes--checks', 'café-rules', 'step-one', 'hex-abc', 'ab', 'twice-amp-once',
    'keep-amp-in-code', 'escaped-amp-stays', 'unknown-bogus-name', 'notes--checks-1'
  ]);
});

test('cycle section routes slug a heading by its text, not its raw HTML tags, as GitHub does', async () => {
  const { headingAnchors } = await import('./agent-guidance.mjs');
  // GitHub slugs the rendered text, so "## Press <kbd>Ctrl</kbd>+<kbd>K</kbd>" reads "Press Ctrl+K" and is
  // #press-ctrlk, not #press-kbdctrlkbdkbdkkbd. Tags, comments and a tag inside a link's text leave only their text.
  // A tag inside a code span, after an escaping backslash, a bare "<" and an autolink stay literal text.
  const markdown = [
    '# Cycles', '', '## Press <kbd>Ctrl</kbd>+<kbd>K</kbd>', '', '## Line<br/>break', '', '## Notes <!-- draft --> kept', '',
    `## Go <a href="https://x.test/a?b=1" title='t'>home</a>`, '', '## See [<em>the</em> plan](PLAN.md)', '',
    '## Keep `<b>` in code', '', '## Escaped \\<b> tag', '', '## Backslash \\\\<b>x</b>', '',
    '## Compare a < b and c > d', '', '## Visit <https://x.test>', '', '## Press Ctrl+K', ''
  ].join('\n');
  assert.deepEqual([...headingAnchors(markdown)], [
    'press-ctrlk', 'linebreak', 'notes--kept', 'go-home', 'see-the-plan', 'keep-b-in-code', 'escaped-b-tag',
    'backslash-x', 'compare-a--b-and-c--d', 'visit-httpsxtest', 'press-ctrlk-1'
  ]);
});

test('cycle section routes slug a heading by its emphasised text, as GitHub does', async () => {
  const { headingAnchors } = await import('./agent-guidance.mjs');
  // GitHub slugs the rendered text, and "_" is a connector it keeps, so "## Use _one_ source" reads "Use one source"
  // and is #use-one-source, not #use-_one_-source. A "_" CommonMark does not pair stays: inside a word, with no
  // partner, escaped, in a code span, or paired across a link's edge. Runs pair by flanking and the rule of three.
  const markdown = [
    '# Cycles', '', '## Use _one_ source', '', '## Keep __strong__ and ***both***', '', '## See [_the_ plan](PLAN.md)', '',
    '## snake_case_name', '', '## _draft', '', '## Keep `_x_` code', '', '## Escaped \\_x\\_ stays', '',
    '## _a [b_](x)', '', '## *a _b* c_', '', '## __a_b__', '', '## Use one source', ''
  ].join('\n');
  assert.deepEqual([...headingAnchors(markdown)], [
    'use-one-source', 'keep-strong-and-both', 'see-the-plan', 'snake_case_name', '_draft', 'keep-_x_-code',
    'escaped-_x_-stays', '_a-b_', 'a-_b-c_', 'a_b', 'use-one-source-1'
  ]);
});

test('cycle section routes see a setext (underlined) heading, as GitHub does', async () => {
  const { headingAnchors, validateAgentGuidance } = await import('./agent-guidance.mjs');
  // GitHub gives "Preflight checks" over "---" the same #preflight-checks as "## Preflight checks", and numbers a
  // repeat after it; "Plan" over "===" is level one, so the "## Plan" after it is #plan-1. Only a paragraph takes an
  // underline: after a list item, a quote, a table, indented code or nothing, "---" is a thematic break, and inside
  // an HTML block or comment it is HTML. A line after indented code starts a paragraph again.
  const markdown = [
    '# Cycles', '', 'Preflight checks', '---', '', 'Plan', '========', '', '## Plan', '',
    '   Indented title  ', '  ---  ', '', 'After `code` and *emphasis*', '-', '',
    '- a list item', '---', '', '> a quote', '---', '', '| a | b |', '| - | - |', '---', '', '    indented code', '---', '',
    '<div>', 'html', '---', '</div>', '', '<!--', '', 'Commented', '---', '-->', '', '---', '',
    '    code', 'Ends code', '---', '', '## Preflight checks', ''
  ].join('\n');
  assert.deepEqual([...headingAnchors(markdown)],
    ['preflight-checks', 'plan-1', 'indented-title', 'after-code-and-emphasis', 'ends-code', 'preflight-checks-1']);
  const routes = ['docs/NEXT-AGENT.md', 'docs/PLAN.md', 'docs/DESIGN-DECISIONS.md', 'docs/ACCEPTANCE.md', 'docs/CYCLES.md', 'docs/visual/RULES.md']
    .map(file => '`' + file + '`').join(' ');
  const guidance = anchor => ({
    texts: {
      'CLAUDE.md': '# Claude repository entry\n\n@AGENTS.md\n', 'AGENTS.md': `${routes}\n[Section](docs/CYCLES.md#${anchor})\n`,
      'docs/CYCLES.md': '# Cycles\n\nPreflight checks\n----------------\n\nItem\n\n- list\n---\n',
      '.claude/skills/plan-followup/SKILL.md': '`AGENTS.md` `docs/CYCLES.md` `docs/plan.json`', 'docs/NEXT-AGENT.md': '[Handoff](cycles/now.md)'
    },
    cycle: { status: 'active', handoff: 'docs/cycles/now.md', evidence: [] }, tracked: new Set()
  });
  assert.doesNotThrow(() => validateAgentGuidance(guidance('preflight-checks')));
  assert.throws(() => validateAgentGuidance(guidance('item')), /missing cycle section/);
});

test('cycle section routes ignore heading-like lines inside an HTML block, as GitHub does', async () => {
  const { headingAnchors, validateAgentGuidance } = await import('./agent-guidance.mjs');
  // An open HTML block takes every line up to its end: a comment to "-->", a <details> block to a blank line. GitHub
  // renders a "## ..." line inside one as HTML, so it gets no anchor and does not number a later repeat. A heading
  // after the block ends is a heading again.
  const markdown = [
    '# Cycles', '', '<!--', '## Plan', '', '## Old section', '-->', '', '<details>', '## Draft', '</details>', '',
    '<!-- one line -->', '## Plan', '', '## Draft', ''
  ].join('\n');
  assert.deepEqual([...headingAnchors(markdown)], ['plan', 'draft']);
  const routes = ['docs/NEXT-AGENT.md', 'docs/PLAN.md', 'docs/DESIGN-DECISIONS.md', 'docs/ACCEPTANCE.md', 'docs/CYCLES.md', 'docs/visual/RULES.md']
    .map(file => '`' + file + '`').join(' ');
  const guidance = anchor => ({
    texts: {
      'CLAUDE.md': '# Claude repository entry\n\n@AGENTS.md\n', 'AGENTS.md': `${routes}\n[Section](docs/CYCLES.md#${anchor})\n`,
      'docs/CYCLES.md': markdown,
      '.claude/skills/plan-followup/SKILL.md': '`AGENTS.md` `docs/CYCLES.md` `docs/plan.json`', 'docs/NEXT-AGENT.md': '[Handoff](cycles/now.md)'
    },
    cycle: { status: 'active', handoff: 'docs/cycles/now.md', evidence: [] }, tracked: new Set()
  });
  // #plan opens the live section; a commented-out section and a repeat number that only the comment made are dead links.
  for (const anchor of ['plan', 'draft']) assert.doesNotThrow(() => validateAgentGuidance(guidance(anchor)), anchor);
  for (const anchor of ['old-section', 'plan-1', 'draft-1'])
    assert.throws(() => validateAgentGuidance(guidance(anchor)), /missing cycle section/, anchor);
});

test('cycle section routes keep a fence line inside an HTML block as HTML, and an HTML opener inside a fence as code', async () => {
  const { headingAnchors } = await import('./agent-guidance.mjs');
  // An open HTML block takes every line up to its end, a fence line too: an unbalanced ``` or ~~~ inside a comment or
  // a <details> block opens no code block, so it cannot swallow the "-->" or hide the headings after the block.
  const html = [
    '# Cycles', '', '<!--', '```', '## Hidden', '-->', '', '## Plan', '',
    '<!-- ~~~', '-->', '', '## Checks', '', '<details>', '~~~~', '## Draft', '', '## Notes', '',
    '<div>', '```sh', '', '## Plan', ''
  ].join('\n');
  assert.deepEqual([...headingAnchors(html)], ['plan', 'checks', 'notes', 'plan-1']);
  // An open fence takes every line up to its closing fence, an HTML opener too: "<!--" or "<details>" in code opens no
  // HTML block, so the headings after the fence closes are headings.
  const code = [
    '# Cycles', '', '```html', '<!--', '## Hidden', '```', '', '## Plan', '',
    '~~~', '<details>', '~~~', '## Checks', '', '## Plan', ''
  ].join('\n');
  assert.deepEqual([...headingAnchors(code)], ['plan', 'checks', 'plan-1']);
});

test('NEXT-AGENT.md links a handoff outside docs/ up a level, as it resolves from docs/', async () => {
  const { validateAgentGuidance } = await import('./agent-guidance.mjs');
  const routes = ['docs/NEXT-AGENT.md', 'docs/PLAN.md', 'docs/DESIGN-DECISIONS.md', 'docs/ACCEPTANCE.md', 'docs/CYCLES.md', 'docs/visual/RULES.md']
    .map(file => '`' + file + '`').join(' ');
  const guidance = (handoff, link) => ({
    texts: {
      'CLAUDE.md': '# Claude repository entry\n\n@AGENTS.md\n', 'AGENTS.md': `${routes}\n[Plan](docs/CYCLES.md#plan)\n`,
      'docs/CYCLES.md': '# Cycles\n\n## Plan\n',
      '.claude/skills/plan-followup/SKILL.md': '`AGENTS.md` `docs/CYCLES.md` `docs/plan.json`', 'docs/NEXT-AGENT.md': `[Handoff](${link})`
    },
    cycle: { status: 'active', handoff, evidence: [] }, tracked: new Set()
  });
  // From docs/NEXT-AGENT.md these open the handoff.
  for (const [handoff, link] of [['docs/cycles/now.md', 'cycles/now.md'], ['notes/now.md', '../notes/now.md'], ['HANDOFF.md', '../HANDOFF.md']])
    assert.doesNotThrow(() => validateAgentGuidance(guidance(handoff, link)), handoff);
  // These open docs/notes/now.md and docs/HANDOFF.md, not the handoff: dead links.
  for (const [handoff, link] of [['notes/now.md', 'notes/now.md'], ['HANDOFF.md', 'HANDOFF.md']])
    assert.throws(() => validateAgentGuidance(guidance(handoff, link)), /current cycle handoff: \.\.\//, handoff);
});
