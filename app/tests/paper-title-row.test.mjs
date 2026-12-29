// A Paper that opens with a heading shows that heading as its title row (tabs/paper.js syncTitleRow hides
// the plain title input). Since headings keep levels 4–6, an older HTML paper that starts with <h4> opens
// with an h4; the title row must still treat it as the title, in the hide rule and in the title styling.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { htmlToBlocks } = require('../shared/portabledoc.js');
const read = file => fs.readFileSync(new URL(file, import.meta.url), 'utf8');

test('an HTML paper that starts with h4 keeps a level-4 heading first', () => {
  assert.deepEqual(htmlToBlocks('<h4>Old title</h4><p>Body</p>')[0], { type: 'heading', level: 4, text: 'Old title' });
});

test('the title row hides the input for any heading level before the editor exists', () => {
  const source = read('../renderer/src/tabs/paper.js');
  const fallback = source.match(/const headed = first \? first\.type\.name === 'heading' : (\/.+?\/)\.test/);
  assert.ok(fallback, 'syncTitleRow fallback test found');
  const pattern = eval(fallback[1]);
  for (const type of ['heading', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']) assert.ok(pattern.test(type), type);
  assert.equal(pattern.test('paragraph'), false);
});

test('every title-styling rule covers h1–h6 as the first block', () => {
  const css = read('../renderer/paper-notion.css');
  const rules = css.match(/[^{}]*bp-paper-host--titled[^{}]*\{/g) || [];
  assert.ok(rules.length >= 3, 'titled rules found');
  for (const rule of rules) for (let level = 1; level <= 6; level++) assert.match(rule, new RegExp(`\\bh${level}\\b`), `h${level} in ${rule.trim()}`);
});
