import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkArtwork, checkPage } from './check-readme.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const page = `<!-- news:start --><!-- news:end -->
<a href="docs/images/hero.svg"><picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/brand/hero-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/images/brand/hero-light.svg">
  <img src="docs/images/brand/hero-light.svg" alt="Paper">
</picture></a>
`;
const sample = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 830 500">
<title>Notes</title><desc>Four tasks</desc>
<style>@media (prefers-reduced-motion: reduce){*{animation:none!important}}</style>
<path id="line"/><use href="#line"/></svg>`;

test('rejects malformed XML, unsafe resources, missing descriptions and broken motion rules', () => {
  const check = xml => checkArtwork(Buffer.from(xml));
  check(sample);
  for (const [before, after] of [
    ['</svg>', '</g>'], ['830', '831'], ['Notes', ' '], ['Four tasks', ''],
    ['reduce)', 'no-preference)'], ['animation:none', 'animation:scroll 1s'],
    ['</style>', '.t{animation:step 1s steps(2.5,end)}</style>'],
    ['</style>', '@import "other.css"</style>'],
    ['</style>', 'path{fill:url(./paint.svg)}</style>'],
    ['#line', 'other.svg#line'], ['#line', 'https&#58;//example.com/art'],
    ['<path', '<path onclick="run()"'], ['<path', '<script/><path'],
    ['<path', '<foreignObject/><path'], ['Notes', '&lt;tspan&gt;'],
  ]) assert.throws(() => check(sample.replace(before, after)), undefined, after);
});

test('checks destinations beyond inline Markdown and ignores examples', () => {
  const links = `
[![Still](docs/images/hero.svg)](missing(1).md)
[Reference][example]
[example]: missing-reference.md "title"
<a href="missing-html.md">Here</a>
\`[example](ignored.md)\`
`;
  assert.throws(() => checkPage(root, page + links), error => {
    assert.match(error.message, /missing\(1\)\.md/);
    assert.match(error.message, /missing-reference\.md/);
    assert.match(error.message, /missing-html\.md/);
    assert.doesNotMatch(error.message, /ignored\.md/);
    return true;
  });
});

test('a backslash-escaped bracket is text, not a link', () => {
  // GitHub shows these as the literal text "[draft](notes.md)" and "![shot](shot.png)".
  assert.doesNotThrow(() => checkPage(root, page + 'Write \\[draft](notes.md) by hand.\n!\\[shot](shot.png)\n'));
  // An escaped backslash leaves the bracket open, and an escaped bracket inside link text keeps the link.
  assert.throws(() => checkPage(root, page + '\\\\[real](missing-after-backslash.md)\n'), /missing-after-backslash\.md/);
  assert.throws(() => checkPage(root, page + '[a \\[b](missing-inner.md)\n'), /missing-inner\.md/);
});

test('accepts every spelling of a link to the repository root', () => {
  for (const href of ['.', '/', './', './#top', 'docs/../', 'docs/..']) {
    assert.doesNotThrow(() => checkPage(root, page + `[Repository](${href})\n`), href);
  }
  assert.throws(() => checkPage(root, page + '[Gone](missing-folder/)\n'), /Missing local link in README\.md: missing-folder\//);
});

test('the picture has both color sources, a fallback description and an automatic hero link', () => {
  for (const [before, after, why] of [
    ['scheme: dark', 'scheme: other', /missing dark source/],
    ['scheme: light', 'scheme: other', /missing light source/],
    ['alt="Paper"', 'alt=" "', /non-empty alt/],
    ['href="docs/images/hero.svg"', 'href="README.md"', /Link both hero/],
  ]) assert.throws(() => checkPage(root, page.replace(before, after)), why);
});

test('rejects private paths, placeholders and model names', () => {
  for (const value of ['TODO', 'TBD', 'fixme', 'GPT-5', 'Claude', 'Gemini', 'Astra', 'Opus', 'Fable', 'Neon', '/Users/example']) {
    assert.throws(() => checkPage(root, page + value), /placeholder, model name or personal path/);
  }
});
