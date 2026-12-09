import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkReadme, checkBrandSvgs } from './brand-readme-check.cjs';

const news = '<!-- news:start -->\nCurrent news\n<!-- news:end -->';
const brand = 'docs/images/brand';
const svg = '<svg xmlns="http://www.w3.org/2000/svg"><title>Test</title></svg>';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'barkdown-brand-gate-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (relative, content = '') => {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };
  return { root, write };
}

test('the checked-in README and brand directory pass', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
  assert.deepEqual(checkReadme(root, readme).problems, []);
  assert.deepEqual(checkBrandSvgs(root), []);
});

test('checks picture candidates, fallback images, and inline and reference Markdown images', t => {
  const { root, write } = fixture(t);
  const readme = `${news}
<picture>
  <source
    srcset="dark.svg 1x, dark@2x.svg 2x" media="(prefers-color-scheme: dark)">
  <SOURCE srcset='light.svg, light@2x.svg 2x'>
  <img alt="> fallback" src=fallback.svg srcset="one,comma.svg 100w, /large.svg 200w">
</picture>

[![a [nested] label](<a%20b.svg?raw=true#logo> "Title")](docs/README.md)
![escaped](round\\(1\\).svg)
![balanced](round(2(foo(bar))).svg 'Title')
![full][  LoGo  ]
![logo][]
![logo]

[Logo]: reference&amp;name.svg "Reference title"
`;
  const images = [
    'dark.svg', 'dark@2x.svg', 'light.svg', 'light@2x.svg', 'fallback.svg',
    'one,comma.svg', 'large.svg', 'a b.svg', 'round(1).svg', 'round(2(foo(bar))).svg', 'reference&name.svg',
  ];
  const missing = checkReadme(root, readme);
  assert.deepEqual(missing.problems.slice().sort(), images.map(file => `Missing local image in README.md: ${file}`).sort());
  images.forEach(file => write(file));
  const present = checkReadme(root, readme);
  assert.deepEqual(present.problems, []);
  assert.match(present.links, /\]\(docs\/README\.md\)/);
  assert.doesNotMatch(present.links, /round\(2/);
});

test('decodes complete HTML character references in Markdown image paths once', t => {
  const { root, write } = fixture(t);
  const cases = [
    ['decimal&#46;svg', 'decimal.svg'],
    ['hex&#X1F600;.svg', 'hex😀.svg'],
    ['named&AMP;&copy;&NotEqualTilde;&period;svg', 'named&©≂̸.svg'],
    ['legacy&#x80;.svg', 'legacy€.svg'],
    ['invalid&#0;&#xD800;&#1114112;.svg', 'invalid���.svg'],
    ['literal&constructor;&unknown;&copy&amp;sol;.svg', 'literal&constructor;&unknown;&copy&sol;.svg'],
  ];
  for (const [, file] of cases) write(file);
  const result = checkReadme(root, `${news}\n${cases.map(([url]) => `![image](${url})`).join('\n')}`);
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.images, cases.map(([, file]) => file));
});

test('rejects trailing text on a reference definition line before a later blank line', t => {
  const { root, write } = fixture(t);
  write('valid.svg');
  const readme = `${news}
![invalid][plain]
![invalid][titled]
![valid][clean]

[plain]: missing.svg trailing text
[titled]: also-missing.svg "Title" trailing text

[clean]: valid.svg "Title" \t`;
  const result = checkReadme(root, readme);
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.images, ['valid.svg']);
});

test('ignores external URLs and examples while requiring exact repository files', t => {
  const { root, write } = fixture(t);
  write('images/exact.svg');
  const readme = `${news}
<!-- <img src="comment.svg"> ![example](comment-too.svg) -->
\`<img src="inline-demo.svg"> ![example](inline-example.svg)\`
\`\`\`html
<img src="fenced-demo.svg">
![example](fenced-example.svg)
\`\`\`
\\![escaped](escaped-example.svg)
\\<img src="escaped-example.svg">

<img src="https://example.test/remote.svg">
<source srcset="data:image/png;base64,AAAB 1x, //example.test/remote.svg 2x, ./images/exact.svg 3x">
![badge](https://example.test/badge.svg)
<img src="images/Exact.svg">
<img src="images/">
<img src="../outside.svg">
<img src="%zz.svg">
`;
  assert.deepEqual(checkReadme(root, readme).problems, [
    'Missing local image in README.md: images/Exact.svg',
    'Missing local image in README.md: images/',
    'Invalid local image path in README.md: ../outside.svg',
    'Invalid local image path in README.md: %zz.svg',
  ]);
});

test('requires one ordered pair of actual news comments', t => {
  const { root } = fixture(t);
  for (const readme of [
    '',
    '<!-- news:start -->',
    '<!-- news:end -->\n<!-- news:start -->',
    `${news}\n<!-- news:end -->`,
    news.replace('news:start', 'news: start'),
    `~~~md\n${news}\n~~~`,
    `\`\` ${news} \`\``,
    `<!-- hidden ${news}`,
  ]) {
    assert.match(checkReadme(root, readme).problems.join('\n'), /one <!-- news:start --> followed by one <!-- news:end -->/);
  }
  assert.deepEqual(checkReadme(root, news.replaceAll('\n', '\r\n')).problems, []);
});

test('checks both sides of each pair, including brand SVGs absent from the README', t => {
  const { root, write } = fixture(t);
  const dark = `${brand}/dark-only-dark.svg`;
  const light = `${brand}/nested/light-only-light.svg`;
  write(dark, svg);
  write(light, svg);
  assert.deepEqual(checkBrandSvgs(root), [
    `${dark}: missing dark-only-light.svg`,
    `${light}: missing light-only-dark.svg`,
  ]);
  write(`${brand}/dark-only-light.svg`, svg);
  write(`${brand}/nested/light-only-dark.svg`, svg);
  assert.deepEqual(checkBrandSvgs(root), []);
});

test('accepts UTF-8 SVG XML with declarations, namespaces, CDATA and entities', t => {
  const { root, write } = fixture(t);
  const xml = `\uFEFF<?xml version="1.0" encoding="UTF-8"?>
<!-- Artwork -->
<s:svg xmlns:s="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">
  <s:title>Rose &amp; &#x1F9F6;</s:title>
  <s:style><![CDATA[a>b { content: "<&"; }]]></s:style>
  <s:use xlink:href='#rose' data-note="a > b"/>
</s:svg>`;
  write(`${brand}/rose-dark.svg`, xml);
  write(`${brand}/rose-light.svg`, svg);
  assert.deepEqual(checkBrandSvgs(root), []);
});

test('rejects malformed SVG XML, oversize files and personal paths', t => {
  const { root, write } = fixture(t);
  const cases = [
    ['mismatched', '<svg><path></svg>'],
    ['unclosed', '<svg>'],
    ['multiple', '<svg/><svg/>'],
    ['non-svg', '<html/>'],
    ['wrong-namespace', '<svg xmlns="urn:other"/>'],
    ['unbound-prefix', '<svg><x:path/></svg>'],
    ['duplicate', '<svg width="1" width="2"/>'],
    ['unquoted', '<svg width=1/>'],
    ['missing-space', '<svg a="a"b="b"/>'],
    ['unescaped', '<svg><title>a & b</title></svg>'],
    ['wrong-entity', '<svg>&copy;</svg>'],
    ['invalid-char', '<svg>&#x0;</svg>'],
    ['bad-comment', '<svg><!-- x -- y --></svg>'],
    ['dtd', '<!DOCTYPE svg SYSTEM "art.dtd"><svg/>'],
    ['invalid-utf8', Buffer.from([0xff])],
  ];
  const file = `${brand}/p-dark.svg`;
  write(`${brand}/p-light.svg`, svg);
  for (const [name, xml] of cases) {
    write(file, xml);
    assert.match(checkBrandSvgs(root).join('\n'), /^docs\/images\/brand\/p-dark\.svg: expected well-formed SVG XML/, name);
  }

  for (const xml of ['<svg><!-- /Users/example/icon.svg --></svg>', '<svg><image href="&#47;Users/example/icon.svg"/></svg>']) {
    write(file, xml);
    assert.deepEqual(checkBrandSvgs(root), [`${file}: contains a /Users/ personal path`]);
  }

  const padded = extra => `<svg>${'é'.repeat(149_994)}${' '.repeat(extra)}</svg>`;
  assert.equal(Buffer.byteLength(padded(1)), 300_000);
  write(file, padded(1));
  assert.deepEqual(checkBrandSvgs(root), []);
  write(file, padded(2));
  assert.deepEqual(checkBrandSvgs(root), [`${file}: exceeds 300000 bytes (300 KB)`]);
});
