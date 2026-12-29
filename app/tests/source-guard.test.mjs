// Markdown that sent the Paper editor's reader into a loop without end, and froze the window until its memory was full.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readable } from '../renderer/src/source-guard.js';

const LIMIT_MS = 5000; // for one text
const reader = (texts, { guard = true, way = 'source', limit = LIMIT_MS, edit = false } = {}) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, ['--max-old-space-size=512', fileURLToPath(new URL('./lib/source-reader.mjs', import.meta.url))], { stdio: ['pipe', 'pipe', 'ignore'] });
  const results = []; let rest = '', reading = null, timer;
  const stuck = () => { child.kill('SIGKILL'); resolve({ results, stuck: reading }); };
  child.stdout.setEncoding('utf8').on('data', chunk => {
    const lines = (rest + chunk).split('\n'); rest = lines.pop();
    for (const line of lines) { const said = JSON.parse(line); clearTimeout(timer); if ('text' in said) { reading = said.text; timer = setTimeout(stuck, limit); } else { results.push({ text: reading, ...said }); reading = null; } }
  });
  child.on('error', reject); child.on('close', () => { clearTimeout(timer); resolve({ results, stuck: reading }); });
  child.stdin.end(JSON.stringify({ texts, guard, way, edit }));
});
const quote = value => ({ type: 'blockquote', content: [{ type: 'text', value }] });
const LINES = { '> [!note]Remember milk': '[!note]Remember milk', '> [!note]: x': '[!note]: x', '>[!note]*x*': null, '> [!note]-x': '[!note]-x', '>   [!note]Æ': null };

test('a line that starts like a callout and is none is read as a quote, with its words, and the source stays as it was written', async () => {
  const { results, stuck } = await reader([...Object.keys(LINES), 'above\n\n> [!note] Heads\n> body\n> [!note]more\n\nbelow']);
  assert.equal(stuck, null); assert.ok(results.every(r => r.kept));
  for (const r of results) if (LINES[r.text]) assert.deepEqual([r.blocks, r.left], [[quote(LINES[r.text])], [quote(LINES[r.text])]]);
  assert.deepEqual(results.at(-1).blocks.map(b => b.type), ['paragraph', 'callout', 'paragraph']); assert.match(JSON.stringify(results.at(-1).blocks[1]), /\[!note\]more/);
});
test('the same line pasted into the note', async () => {
  const { results, stuck } = await reader(['> [!note]Remember milk\n', 'x\r\n> [!note]Remember milk\r\n', '> [!note] Remember milk\r\n> and [!note]Remember milk\r\n'], { way: 'paste' });
  assert.equal(stuck, null); for (const r of results) assert.match(JSON.stringify(r.blocks), /\[!note\]Remember milk/);
});
test('without the guard the editor that ships here does not come back: when that ends, the guard can go once no server needs it', async () => {
  for (const way of ['source', 'paste']) assert.equal((await reader(['> [!note]Remember milk\n'], { guard: false, way, limit: 1500 })).stuck, '> [!note]Remember milk\n');
});
test('a quote with another line end in it, in the source and pasted from Windows', async () => {
  for (const end of ['\u2028', '\u2029']) { const { results, stuck } = await reader([`> one${end}two`, `> [!note] Heads${end}body`]); assert.equal(stuck, null); assert.deepEqual(results.map(r => [r.kept, r.left[0].type]), [[true, 'blockquote'], [true, 'callout']]); assert.deepEqual(results[0].left, [quote('one\ntwo')]); }
  const { results, stuck } = await reader(['# Trip\r\n\r\n> one\r\n> two\r\n'], { way: 'paste' }); assert.equal(stuck, null); assert.match(JSON.stringify(results[0].blocks), /one.*two/);
  assert.equal((await reader(['> one\r\n> two\r\n'], { guard: false, way: 'paste', limit: 1500 })).stuck, '> one\r\n> two\r\n');
});
test('a note stored with such a line end in a quote: its source is opened and left, and nothing is changed or sent', async () => {
  const texts = ['one\u2028two', 'one\u2029two', 'one\rtwo', 'one\r\ntwo', '[!note]Milk\r[!note]x'], { results, stuck } = await reader(texts, { way: 'open' });
  assert.equal(stuck, null); assert.equal(results.length, texts.length);
  for (const r of results) { assert.deepEqual([r.pending, r.ops], [false, []], JSON.stringify(r.text)); assert.deepEqual(r.after, r.before); }
});
test('the same when something else is written there: every word stays in its own block', async () => {
  const { results, stuck } = await reader(['one\u2028two', 'one\rtwo', '[!note]Milk\r[!note]x'], { way: 'open', edit: true }), words = blocks => blocks.map(b => [b.id, b.type, (b.value ?? b.content.map(n => n.value).join('')).split(/[\r\n\u2028]+/)]);
  assert.equal(stuck, null); for (const r of results) assert.deepEqual(words(r.after), words(r.before).map(b => (b[0] === 'z' ? ['z', 'paragraph', ['last WORD']] : b)));
});
test('text in a code block, real callouts and everything else is left alone', () => {
  for (const text of ['```\n> [!note]x\n```', '````md\n```\n> [!note]x\n````', '> [!note] x', '> [!note]', '> [!note]+ x', '> [!]x', 'a [!note]x', '']) assert.equal(readable(text), text);
  assert.equal(readable('```\n> [!a]x\n```\n> [!a]x'), '```\n> [!a]x\n```\n> \\[!a]x');
});

// Marks for a box, a link, a list and code, without a space and without an end, in any order.
const PIECES = ['> [!note]', '>[!note]', '> [!', '> [!note]-', '> [!a] ', '>', '>> ', '> ', '[', ']', '](', '](x', '[[', '[[a|', ']]', '![', '-', '- ', '- [', '- [ ]', '- [x]a', '*', '1.', '1. ', '1)', '```', '```js', '`', '~~~', '~~', '**', '_', '==', '#', '# ', '#a', '|', '|-|', '| a |', '\n', '\n', '\n', '\n\n', '\r\n', '\\', '<!--bp:block ', '-->', '<!--bp:block {"type":"x"}-->', '<!--bp:empty-->', '---', ' ', '    ', '\t', 'word', 'Æ', ':', ' '.repeat(60), '\u2028', '\r'];
for (const way of ['source', 'paste']) test(`400 random texts of such marks, each read within ${LIMIT_MS / 1000} seconds: ${way}`, async () => {
  let seed = Number(process.env.SEED || 7); const next = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
  const texts = Array.from({ length: Number(process.env.N || 400) }, () => Array.from({ length: 1 + next(24) }, () => PIECES[next(PIECES.length)]).join(''));
  const { results, stuck } = await reader(texts, { way }); assert.equal(stuck, null); assert.equal(results.length, texts.length); if (way === 'source') assert.deepEqual(results.filter(r => !r.kept).map(r => r.text), []);
});
