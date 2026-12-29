// Export one Paper note (main/note-export.js): Markdown with its pictures in a folder beside the file,
// HTML with its pictures embedded, PDF from the same HTML with nothing remote, and Copy as Markdown.
// Export only reads: the note's blocks stay as they were and only the chosen file (plus a new folder) is written.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { tempFolder } from './lib/temp-folder.mjs';
const require = createRequire(import.meta.url);
const { reduced, exportNote, exportTree, toMarkdown, toHtml, htmlDocument, pdfOptions, fileName } = require('../main/note-export');
const { markdownToDoc } = require('../shared/markdown');
const { planImport, readNote, noteBlocks } = require('../main/markdown-import');
const { blocksToText } = require('../shared/portabledoc');

const server = 'http://127.0.0.1:4540';
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
const t = value => ({ type: 'text', value });
const note = () => ({ title: 'Trip plan', blocks: [
  { id: 'blank', type: 'heading', level: 1, text: '' },
  { id: 'blank-p', type: 'paragraph', content: [] },
  { id: 'h', type: 'heading', level: 1, text: 'Trip plan' },
  { id: 'p', type: 'paragraph', content: [t('Bring '), { type: 'strong', children: [t('boots')] }, t(' and read '), { type: 'link', href: 'https://example.com/guide', children: [t('the guide')] }, t('.')] },
  { id: 'l', type: 'list', ordered: false, items: [[t('Tent')], { content: [t('Stove')], children: [{ type: 'list', ordered: true, items: [[t('Gas')]] }] }, [t('-5 degrees at night')]] },
  { id: 'k', type: 'list', task: true, items: [{ content: [t('Book the hut')], checked: true }, { content: [t('Pack')], checked: false }] },
  { id: 'tb', type: 'table', head: [[t('Day')], [t('Km | total')]], rows: [[[t('Mon')], [t('12')]], [[t('Tue')], { content: [t('9')], align: 'left' }]] },
  { id: 'c', type: 'code', lang: 'js', value: 'const pack = ["tent"];\n// ``` a fence inside' },
  { id: 'i', type: 'image', src: server + '/media/files/map.png', alt: 'Route map' },
  { id: 'x', type: 'paragraph', content: [t('<script>alert(1)</script> [click](javascript:alert(2)) <img src=x onerror=alert(4)>'), { type: 'link', href: 'javascript:alert(3)', children: [t('bad link')] }, t(' '), { type: 'link', href: 'mailto:sam@example.com', children: [t('mail')] }] },
] });

function scratch() { return tempFolder('bd-note-export-'); }
function deps(dir, name, extra = {}) {
  const seen = [];
  return { seen, server, token: 'secret-token', chooseFile: async () => path.join(dir, name),
    fetch: async (url, options) => { seen.push({ url, auth: options?.headers?.authorization || null }); return new Response(PNG, { headers: { 'content-type': 'image/png' } }); }, ...extra };
}

test('Markdown export keeps heading, list, task list, table, code and the picture (in a folder beside the file)', async () => {
  const dir = scratch(), paper = note(), before = structuredClone(paper);
  const d = deps(dir, 'Trip plan.md');
  const result = await exportNote({ paper, format: 'markdown', ...d });
  assert.deepEqual(paper, before, 'the note is only read');
  assert.equal(result.filePath, path.join(dir, 'Trip plan.md'));
  assert.deepEqual({ folder: result.folder, images: result.images, missing: result.missing }, { folder: 'Trip plan_files', images: 1, missing: 0 });
  const md = fs.readFileSync(result.filePath, 'utf8');
  for (const piece of ['# Trip plan\n', 'Bring **boots** and read [the guide](https://example.com/guide).', '- Tent\n- Stove\n  1. Gas\n- \\-5 degrees at night',
    '- [x] Book the hut\n- [ ] Pack', '| Day | Km \\| total |\n| --- | --- |\n| Mon | 12 |\n| Tue | 9 |', '````js\nconst pack = ["tent"];\n// ``` a fence inside\n````',
    '![Route map](Trip%20plan_files/image-1.png)']) assert.ok(md.includes(piece), piece + ' in\n' + md);
  assert.ok(md.startsWith('# Trip plan\n\nBring'), 'a blank title row is left out and the leading heading is not repeated: ' + md.slice(0, 40));
  assert.deepEqual(fs.readFileSync(path.join(dir, 'Trip plan_files', 'image-1.png')), PNG);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['Trip plan.md', 'Trip plan_files']);
  assert.deepEqual(d.seen, [{ url: server + '/media/files/map.png', auth: 'Bearer secret-token' }], 'the note\'s own server is asked with the token');
  // Read back as Markdown: the hostile text stays text, and no unsafe link appears.
  const parsed = JSON.stringify(markdownToDoc(md));
  assert.ok(!parsed.includes('javascript:alert(2)"') && !/"href":"javascript/.test(parsed), parsed);
  assert.ok(!md.includes('](javascript:'), md);
  assert.ok(md.includes('bad link') && md.includes('[mail](mailto:sam@example.com)'));
  assert.ok(md.includes('\\<script\\>alert(1)\\</script\\>'), 'raw HTML in note text is escaped');
});

test('HTML export embeds the picture, escapes note text and keeps only http(s)/mailto links', async () => {
  const dir = scratch(), paper = note(), before = structuredClone(paper);
  const result = await exportNote({ paper, format: 'html', ...deps(dir, 'Trip plan.html') });
  assert.deepEqual(paper, before);
  assert.equal(result.folder, null);
  assert.deepEqual(fs.readdirSync(dir), ['Trip plan.html'], 'HTML is one file');
  const html = fs.readFileSync(result.filePath, 'utf8');
  for (const piece of ['<title>Trip plan</title>', '<h1>Trip plan</h1>', '<strong>boots</strong>', '<a href="https://example.com/guide">the guide</a>', '<li>Stove<ol><li>Gas</li></ol></li>',
    '<input type="checkbox" disabled checked>', '<thead><tr><th>Day</th><th>Km | total</th></tr></thead>', '<pre><code class="language-js">const pack = [&quot;tent&quot;];',
    '<img src="data:image/png;base64,' + PNG.toString('base64') + '" alt="Route map">', '&lt;script&gt;alert(1)&lt;/script&gt;', '<a href="mailto:sam@example.com">mail</a>', "Content-Security-Policy"]) assert.ok(html.includes(piece), piece + ' in\n' + html);
  assert.ok(!/href="(?!https:\/\/example\.com\/guide"|mailto:)/.test(html) && !/<script/i.test(html) && !/<img src=x/.test(html), html);
  assert.ok(html.includes('bad link'));
});

test('PDF prints the same HTML with nothing remote: pictures embedded, a missing one becomes a caption', async () => {
  const dir = scratch(), paper = note();
  paper.blocks.push({ id: 'i2', type: 'image', src: 'https://elsewhere.example/gone.png', alt: 'Gone' });
  let printed = null;
  const d = deps(dir, 'Trip plan.pdf', { printPdf: async html => { printed = html; return Buffer.from('%PDF-1.7 test'); },
    fetch: async (url, options) => url.includes('gone') ? new Response('nope', { status: 404 }) : new Response(PNG) });
  const result = await exportNote({ paper, format: 'pdf', ...d });
  assert.equal(fs.readFileSync(result.filePath, 'utf8'), '%PDF-1.7 test');
  assert.deepEqual({ images: result.images, missing: result.missing }, { images: 1, missing: 1 });
  assert.ok(printed.includes('data:image/png;base64,'));
  assert.ok(!/(?:src|href)="https?:/.test(printed.replace(/<a href="(?:https?|mailto):[^"]*"/g, '')), 'no remote picture in the printed page');
  assert.ok(printed.includes('[picture: Gone]'));
  assert.match(printed, /img-src data:;/);
});

test('pdf options carry the escaped title and page x of y', async () => {
  const options = pdfOptions('  Q&A <b>"plan"</b>  ');
  assert.equal(options.displayHeaderFooter, true);
  assert.ok(options.headerTemplate.includes('Q&amp;A &lt;b&gt;&quot;plan&quot;&lt;/b&gt;'), options.headerTemplate);
  assert.ok(!options.headerTemplate.includes('<b>'));
  assert.match(options.headerTemplate, /font:\s*9px/);
  assert.match(options.footerTemplate, /Page <span class="pageNumber"><\/span> of <span class="totalPages"><\/span>/);
  assert.ok(options.margins.top >= 0.6 && options.margins.bottom >= 0.6, 'room for the header and footer');
  assert.deepEqual({ printBackground: options.printBackground, pageSize: options.pageSize }, { printBackground: true, pageSize: 'A4' });
  assert.ok(pdfOptions('').headerTemplate.includes('>Note<'));
  let given = null;
  const dir = scratch();
  await exportNote({ paper: note(), format: 'pdf', ...deps(dir, 'Trip plan.pdf', { printPdf: async (html, title) => { given = title; return Buffer.from('%PDF'); } }) });
  assert.equal(given, 'Trip plan');
});

test('Copy as Markdown hands the clipboard the Markdown with the pictures\' own addresses and writes nothing', async () => {
  const dir = scratch(); let copied = null;
  const result = await exportNote({ paper: note(), format: 'copy', ...deps(dir, 'unused.md', { chooseFile: async () => { throw new Error('no dialog for copy'); }, writeClipboard: text => { copied = text; } }) });
  assert.equal(result.copied, true);
  assert.ok(copied.includes('![Route map](http://127.0.0.1:4540/media/files/map.png)'));
  assert.ok(copied.includes('| Day | Km \\| total |'));
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('nothing existing is written over: a cancelled dialog writes nothing; an earlier pictures folder is left as it was', async () => {
  const dir = scratch();
  assert.equal(await exportNote({ paper: note(), format: 'markdown', ...deps(dir, 'x.md', { chooseFile: async () => null }) }), null);
  assert.deepEqual(fs.readdirSync(dir), []);
  fs.mkdirSync(path.join(dir, 'Trip plan_files')); fs.writeFileSync(path.join(dir, 'Trip plan_files', 'image-1.png'), 'older');
  const result = await exportNote({ paper: note(), format: 'markdown', ...deps(dir, 'Trip plan.md') });
  assert.equal(result.folder, 'Trip plan_files-2');
  assert.equal(fs.readFileSync(path.join(dir, 'Trip plan_files', 'image-1.png'), 'utf8'), 'older');
  assert.ok(fs.readFileSync(result.filePath, 'utf8').includes('](Trip%20plan_files-2/image-1.png)'));
  // A picture that cannot be fetched stays a link; no folder is made for nothing.
  const dir2 = scratch();
  const missing = await exportNote({ paper: note(), format: 'markdown', ...deps(dir2, 'n.md', { fetch: async () => { throw new Error('offline'); } }) });
  assert.deepEqual({ folder: missing.folder, images: missing.images, missing: missing.missing }, { folder: null, images: 0, missing: 1 });
  assert.ok(fs.readFileSync(missing.filePath, 'utf8').includes('![Route map](http://127.0.0.1:4540/media/files/map.png)'));
  assert.deepEqual(fs.readdirSync(dir2), ['n.md']);
});

test('a note that opens on an h2 still exports its title as an H1 first; a leading h1 is not repeated', () => {
  const blocks = [{ type: 'heading', level: 2, content: [t('Section')] }, { type: 'paragraph', content: [t('Body')] }];
  assert.ok(toMarkdown(blocks, { title: 'Trip plan' }).startsWith('# Trip plan\n\n## Section'));
  assert.ok(htmlDocument({ title: 'Trip plan', blocks }).includes('<article>\n<h1>Trip plan</h1>\n<h2>Section</h2>'));
  const h1 = [{ type: 'heading', level: 1, content: [t('Trip plan')] }];
  assert.equal(toMarkdown(h1, { title: 'Trip plan' }), '# Trip plan\n');
  assert.ok(!htmlDocument({ title: 'Trip plan', blocks: h1 }).includes('<h1>Trip plan</h1>\n<h1>'));
});

// A leading H1 stands in for the title only when it is the title. A note titled "Q3 plan" that opened on
// "# Overview" was written without its title, and Markdown import then named it "Overview" and dropped that heading.
test('a leading H1 with other words keeps the title first, in Markdown and HTML', () => {
  const blocks = [{ type: 'heading', level: 1, content: [t('Overview')] }, { type: 'paragraph', content: [t('Body')] }];
  assert.equal(toMarkdown(blocks, { title: 'Q3 plan' }), '# Q3 plan\n\n# Overview\n\nBody\n');
  assert.ok(htmlDocument({ title: 'Q3 plan', blocks }).includes('<article>\n<h1>Q3 plan</h1>\n<h1>Overview</h1>'));
});

test('the title block, or an H1 with the title\'s words in any case or spacing, still stands in for the title', () => {
  const titled = [{ id: 'tpl-title', type: 'heading', level: 1, role: 'title', locked: true, text: 'Trip plan, final' }, { type: 'paragraph', content: [t('Body')] }];
  assert.equal(toMarkdown(titled, { title: 'Trip plan' }), '# Trip plan, final\n\nBody\n');
  assert.ok(!htmlDocument({ title: 'Trip plan', blocks: titled }).includes('<h1>Trip plan</h1>'));
  const spaced = [{ type: 'heading', level: 1, content: [{ type: 'strong', children: [t(' trip ')] }, t('  PLAN ')] }];
  assert.equal((toMarkdown(spaced, { title: 'Trip  plan ' }).match(/^# /gm) || []).length, 1);
  assert.equal((htmlDocument({ title: 'Trip plan', blocks: spaced }).match(/<h1>/g) || []).length, 1);
});

test('an exported note opening on another H1 imports back with its title and that heading', () => {
  const dir = scratch(), file = path.join(dir, 'Q3 plan.md');
  const blocks = [{ type: 'heading', level: 1, content: [t('Overview')] }, { type: 'paragraph', content: [t('Body')] }];
  fs.writeFileSync(file, toMarkdown(blocks, { title: 'Q3 plan' }));
  const plan = planImport([file]), [note] = plan.notes;
  const back = noteBlocks(readNote(note, plan), note, plan, { docId: () => 'doc' }).blocks;
  assert.equal(back[0].role, 'title');
  assert.equal(back[0].text, 'Q3 plan');
  assert.deepEqual(back.slice(1).map(b => [b.type, b.level ?? null, blocksToText([b])]), [['heading', 1, 'Overview'], ['paragraph', null, 'Body']]);
});

test('a picture elsewhere is fetched without the token; unknown blocks keep their text; a note stored as HTML says so', async () => {
  const seen = [];
  await exportNote({ paper: { title: 'A', blocks: [{ type: 'image', src: 'https://cdn.example/a.png', alt: 'a' }] }, format: 'html', ...deps(scratch(), 'a.html', { fetch: async (url, o) => { seen.push(o?.headers?.authorization || null); return new Response(PNG); } }) });
  assert.deepEqual(seen, [null]);
  assert.ok(toMarkdown([{ type: 'mystery', content: [t('kept words')] }]).includes('kept words'));
  assert.ok(toHtml([{ type: 'callout', title: 'Note', content: [t('a & b')] }]).includes('a &amp; b'));
  await assert.rejects(exportNote({ paper: { title: 'Old', blocks: null, html: '<p>x</p>' }, format: 'markdown', ...deps(scratch(), 'o.md') }), /stored as HTML/);
});

// Review of fdfee920: a link or picture address must never let a reader find another link inside it.
test('Markdown links and pictures stay one link: no javascript: under CommonMark or Barkdown\'s own reader; parentheses survive', async () => {
  const { parser } = await import('@lezer/markdown');
  const urls = md => { const found = [], tree = parser.parse(md); tree.iterate({ enter: n => { if (n.name === 'URL') found.push(md.slice(n.from, n.to)); } }); return found; };
  const hrefs = md => [...JSON.stringify(markdownToDoc(md)).matchAll(/"(?:href|src)":"([^"]*)"/g)].map(m => m[1]);
  const md = toMarkdown([
    { type: 'paragraph', content: [{ type: 'link', href: 'mailto:a>[y](javascript:alert(1))', children: [t('click')] }] },
    { type: 'image', src: 'https://a.example/x)[y](javascript:alert(1))', alt: 'x' },
    { type: 'paragraph', content: [{ type: 'link', href: 'https://en.wikipedia.org/wiki/Mercury_(planet)', children: [t('Mercury')] }] },
  ], { image: b => b.src });
  for (const url of [...urls(md), ...hrefs(md)]) assert.ok(!/^\s*javascript:/i.test(decodeURIComponent(url)) && !/^\s*javascript:/i.test(url), url + ' in\n' + md);
  assert.ok(urls(md).some(u => decodeURIComponent(u) === 'https://en.wikipedia.org/wiki/Mercury_(planet)'), md);
  assert.ok(hrefs(md).some(h => decodeURIComponent(h) === 'https://en.wikipedia.org/wiki/Mercury_(planet)'), JSON.stringify(hrefs(md)));
});

test('a numbered list exports from its own first number, in Markdown and HTML', () => {
  const list = start => [{ type: 'list', ordered: true, ...(start === undefined ? {} : { start }), items: [[t('a')], [t('b')]] }];
  for (const [start, numbers, html] of [[undefined, [1, 2], '<ol>'], [1, [1, 2], '<ol>'], [0, [0, 1], '<ol start="0">'], [5, [5, 6], '<ol start="5">'],
    // Ten digits are no list marker, so the last possible number is repeated; Markdown counts on from the first.
    [999_999_999, [999_999_999, 999_999_999], '<ol start="999999999">'],
    // Not a number a list can start with.
    [-1, [1, 2], '<ol>'], ['5', [1, 2], '<ol>']]) {
    assert.equal(toMarkdown(list(start)), `${numbers[0]}. a\n${numbers[1]}. b\n`, String(start));
    assert.ok(toHtml(list(start)).startsWith(html + '<li>a'), toHtml(list(start)));
  }
  const nested = [{ type: 'list', ordered: true, start: 9, items: [{ content: [t('a')], children: list(0) }, [t('b')]] }];
  assert.equal(toMarkdown(nested), '9. a\n   0. a\n   1. b\n10. b\n');
});

test('a number too long for a Markdown list, such as an order number, is kept in the exported file', () => {
  const order = { type: 'list', ordered: true, start: 2026000123, items: [[t('Delivered')], [t('Paid')]] };
  assert.equal(toMarkdown([order]), '2026000123. Delivered\n\n2026000124. Paid\n');
  assert.equal(toHtml([order]), '<ol start="2026000123"><li>Delivered</li><li>Paid</li></ol>');
  // Under a bullet, and with a list of its own, each part keeps its place and its number.
  assert.equal(toMarkdown([{ type: 'list', items: [{ content: [t('Orders')], children: [order] }, [t('Notes')]] }]),
    '- Orders\n\n  2026000123. Delivered\n\n  2026000124. Paid\n- Notes\n');
  assert.equal(toMarkdown([{ ...order, items: [{ content: [t('Delivered')], children: [{ type: 'list', items: [[t('Tent')]] }] }] }]), '2026000123. Delivered\n\n- Tent\n');
  // Read back it is text, and exporting that text again changes nothing.
  assert.equal(toMarkdown([{ type: 'paragraph', content: [t('2026000123. Delivered')] }]), '2026000123. Delivered\n');
});

test('a heading with a line break exports as one Markdown heading line', () => {
  const md = toMarkdown([{ type: 'heading', level: 2, content: [t('a'), { type: 'hardBreak' }, t('b')] }, { type: 'paragraph', content: [t('c\nd')] }]);
  assert.equal(md.split('\n')[0], '## a b');
  assert.ok(md.includes('c  \nd'), 'a paragraph keeps its line break');
});

test('emphasis ending or starting in a space keeps the space outside its marks', () => {
  const md = toMarkdown([{ type: 'paragraph', content: [{ type: 'strong', children: [t('boots ')] }, t('here '), { type: 'em', children: [t(' and')] }, { type: 'strikethrough', children: [t(' gone ')] }, t('.')] }]);
  assert.ok(md.includes('**boots** here'), md);
  assert.ok(!md.includes('**boots **'), md);
  assert.ok(md.includes('here  *and* ~~gone~~ .'), md);
  assert.equal(toMarkdown([{ type: 'paragraph', content: [t('a'), { type: 'strong', children: [t(' ')] }, t('b')] }]).trim(), 'a b');
});

test('a callout title ending in a space or holding a line break exports as one bold line', () => {
  const md = toMarkdown([{ type: 'callout', title: 'Tip ', content: [t('x')] }]);
  assert.ok(md.includes('> **Tip**'), md);
  assert.ok(!md.includes('**Tip **'), md);
  assert.ok(toMarkdown([{ type: 'note', title: 'Two\nlines', content: [t('x')] }]).includes('> **Two lines**'));
});

test('a notelink node with a javascript: href in paper blocks exports as plain text', () => {
  for (const href of ['javascript:alert(1)', 'JavaScript:x.md', 'https://example.com/a.md', '/etc/a.md']) {
    const md = toMarkdown([{ type: 'paragraph', content: [{ type: 'notelink', href, label: 'x' }] }]);
    assert.ok(!md.includes(href) && !/javascript:/i.test(md), md);
    assert.equal(md.trim(), 'x');
  }
  assert.ok(toMarkdown([{ type: 'paragraph', content: [{ type: 'notelink', href: '../Parent.md', label: 'up' }] }]).includes('[up](../Parent.md)'));
});

test('a notelink href that hides a scheme behind an entity, white space or a backslash exports as plain text', () => {
  for (const href of ['javascript&#58;alert(1)//.md', 'javascript&colon;alert(1)//.md', 'JavaScript&#x3A;x.md', 'data&colon;text/html,x.md',
    'vbscript&#58;x.md', 'javascript&#0000058x.md', ' javascript:x.md', '\tjava\nscript:x.md', '//evil.example/a.md', '\\\\evil\\a.md']) {
    const md = toMarkdown([{ type: 'paragraph', content: [t('see '), { type: 'notelink', href, label: 'x' }] }]);
    assert.equal(md.trim(), 'see x', JSON.stringify(href));
  }
  for (const href of ['A%20%26%20B.md', '../Parent.md', 'sub/It%27s%20(1).md']) {
    const md = toMarkdown([{ type: 'paragraph', content: [{ type: 'notelink', href, label: 'x' }] }]);
    assert.ok(md.startsWith('[x]('), md);
  }
});

test('the suggested file name is never a Windows device name', () => {
  for (const title of ['con', 'COM1', 'Aux', 'nul', 'lpt9', 'PRN']) assert.notEqual(fileName(title).toLowerCase(), title.toLowerCase());
  assert.equal(fileName('con'), 'con_');
  assert.equal(fileName('aux.notes'), 'aux_.notes');
  assert.equal(fileName('Console'), 'Console');
  assert.equal(fileName('COM10'), 'COM10');
});

test('a page with two sub-pages exports Parent.md and Parent/Child.md with a relative link between them', async () => {
  const dir = scratch();
  const papers = {
    parent: { id: 'parent', title: 'Parent', blocks: [{ type: 'paragraph', content: [t('See '), { type: 'wikilink', target: 'Child', docId: 'child', children: [t('the child')] }, t('.')] }] },
    child: { id: 'child', title: 'Child', blocks: [{ type: 'paragraph', content: [t('Back to '), { type: 'wikilink', target: 'parent' }] }, { type: 'image', src: server + '/media/files/map.png', alt: 'Map' }] },
    other: { id: 'other', title: 'Other', blocks: [{ type: 'paragraph', content: [{ type: 'wikilink', target: 'elsewhere', alias: 'Not exported' }] }] },
  };
  const before = structuredClone(papers);
  const tree = { id: 'parent', title: 'Parent', children: [{ id: 'child', title: 'Child', children: [] }, { id: 'other', title: 'Other', children: [] }, { id: 'gone', title: 'Gone note', children: [] }] };
  const result = await exportTree({ tree, ...deps(dir, ''), chooseFolder: async () => dir, readNote: async node => { if (!papers[node.id]) throw new Error('not found'); return papers[node.id]; } });
  assert.deepEqual(papers, before, 'the notes are only read');
  assert.deepEqual({ notes: result.notes, images: result.images, missing: result.missing, skipped: result.skipped, filePath: result.filePath }, { notes: 3, images: 1, missing: 0, skipped: ['Gone note'], filePath: path.join(dir, 'Parent.md') });
  assert.deepEqual(fs.readdirSync(dir).sort(), ['Parent', 'Parent.md']);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'Parent')).sort(), ['Child.md', 'Other.md', 'media']);
  const parent = fs.readFileSync(path.join(dir, 'Parent.md'), 'utf8'), child = fs.readFileSync(path.join(dir, 'Parent', 'Child.md'), 'utf8');
  assert.ok(parent.includes('See [the child](Parent/Child.md).'), parent);
  assert.ok(child.includes('Back to [Parent](../Parent.md)'), child);
  assert.ok(child.includes('![Map](media/Child-1.png)'), child);
  assert.deepEqual(fs.readFileSync(path.join(dir, 'Parent', 'media', 'Child-1.png')), PNG);
  assert.ok(fs.readFileSync(path.join(dir, 'Parent', 'Other.md'), 'utf8').includes('Not exported'), 'a link to a note outside the export stays its text');
  // A second export never writes into the first: the top note takes a new name.
  const again = await exportTree({ tree: { id: 'other', title: 'Parent', children: [] }, ...deps(dir, ''), chooseFolder: async () => dir, readNote: async () => ({ title: 'Parent', blocks: [{ type: 'paragraph', content: [t('x')] }] }) });
  assert.equal(again.filePath, path.join(dir, 'Parent 2.md'));
});

test('a heading that ends in " #" keeps its "#" when read back as Markdown', () => {
  const md = toMarkdown([{ type: 'heading', level: 2, text: 'Ranked #' }]);
  assert.ok(md.includes('## Ranked \\#'), md);
});

// Blocks Markdown and HTML have no form for. Every word is written, and what became plain text is counted.
const p = value => ({ type: 'paragraph', content: [t(value)] });
const WHOLE = {
  expandable: [{ type: 'expandable', summary: 'Summary', blocks: [p('Folded')] }, ['**Summary**\n\nFolded']],
  columns: [{ type: 'columns', columns: [[p('Left')], { blocks: [p('Right')] }] }, ['Left\n\nRight']],
  section: [{ type: 'section', title: 'Part', blocks: [p('Inside')] }, ['**Part**\n\nInside']],
  steps: [{ type: 'steps', steps: [{ title: 'Pack', blocks: [p('The tent')] }, { title: 'Go' }] }, ['1. **Pack**\n\n   The tent\n2. **Go**']],
  tabs: [{ type: 'tabs', tabs: [{ label: 'Mac', blocks: [p('brew')] }, { label: 'Linux', blocks: [p('curl')] }] }, ['**Mac**\n\nbrew\n\n**Linux**\n\ncurl']],
  figure: [{ type: 'figure', caption: 'The caption', child: p('Child') }, ['Child\n\n*The caption*']],
  image: [{ type: 'image', src: 'https://example.org/x.png', alt: 'a', caption: 'Below it' }, ['![a](https://example.org/x.png)\n\n*Below it*']],
  callout: [{ type: 'callout', title: 'Remember', content: [t('Seen')], slots: { body: [p('Under'), { type: 'list', items: [[t('One')]] }] } }, ['> **Remember**\n> Seen\n>\n> Under\n>\n> - One']],
  note: [{ type: 'note', label: 'Note', lead: 'Lead', text: 'Row' }, ['> **Note — Lead**\n> Row']],
  list: [{ type: 'list', items: [{ content: [t('Outer')], children: [p('Under it')] }, [t('Next')]] }, ['- Outer\n\n  Under it\n- Next']],
  quote: [{ type: 'blockquote', content: [t('Words')], attribution: 'Kari' }, ['> Words\n>\n> — Kari']],
  equation: [{ type: 'equation', tex: 'E=mc^2' }, ['```math\nE=mc^2\n```']],
  diagram: [{ type: 'diagram', source: 'graph TD; A-->B', caption: 'Flow' }, ['```mermaid\ngraph TD; A-->B\n```\n\n*Flow*']],
  video: [{ type: 'video', src: '/media/files/film.mp4' }, ['[Video](http://127.0.0.1:4540/media/files/film.mp4)']],
  action: [{ type: 'action', href: 'https://example.com/buy', label: 'Press' }, ['[Press](https://example.com/buy)']],
  card: [{ type: 'card', slots: { title: [{ type: 'heading', level: 3, text: 'Card' }], body: [p('Card words')] } }, ['### Card\n\nCard words']],
  cards: [{ type: 'cards', items: [{ title: 'One', text: 'first' }] }, ['- **One** — first']],
  footnote: [{ type: 'footnote', notes: [{ id: '1', text: 'The note' }] }, ['1. The note']],
  table: [{ type: 'table', columns: [{ key: 'day', label: 'Day' }], rows: [{ day: 'Monday' }] }, ['| Day |\n| --- |\n| Monday |']],
  inline: [{ type: 'paragraph', content: [t('So '), { type: 'math', tex: 'a+b', children: [] }, t(' and '), { type: 'chip', text: 'Draft', note: 'May' }] }, ['So a+b and Draft — May']],
};
for (const [name, [block, [want]]] of Object.entries(WHOLE)) test('export writes every word of a block of another kind: ' + name, async () => {
  let copied, printed;
  const dir = scratch(), paper = { title: 'T', blocks: [p('Before'), block, p('After')] };
  const report = await exportNote({ paper, format: 'copy', ...deps(dir, 'x', { writeClipboard: text => { copied = text; } }) });
  assert.equal(copied, `# T\n\nBefore\n\n${want}\n\nAfter\n`);
  assert.deepEqual(report.reduced, []);
  // The same words are in the HTML file and in the PDF.
  const html = await exportNote({ paper, format: 'html', ...deps(dir, 'x.html') });
  await exportNote({ paper, format: 'pdf', ...deps(dir, 'x.pdf', { printPdf: async page => { printed = page; return Buffer.from('%PDF'); } }) });
  const plain = page => page.replace(/^[\s\S]*<article>/, '').replace(/<[^>]*>/g, ' ').replace(/&gt;/g, '>');
  const words = blocks => [...JSON.stringify(blocks).matchAll(/"(?:value|title|text|caption|summary|label|lead|tex|source|attribution|day)":"([^"]+)"/g)].map(m => m[1]);
  for (const page of [fs.readFileSync(html.filePath, 'utf8'), printed]) for (const word of words(paper.blocks)) assert.ok(plain(page).includes(word), word + ' in ' + plain(page));
});

test('a block with no rule becomes its words, or its name, and the report counts it', async () => {
  let copied;
  const blocks = [{ type: 'stat', value: '71', unit: 'huts', label: 'Open' }, { type: 'columns', columns: [[{ type: 'stat', value: 2, label: 'Shut' }], [{ type: 'status-legend' }]] },
    { type: 'list', items: [{ content: [t('x')], children: [{ type: 'localizedText', value: { nb: 'Hytte', en: 'Hut' } }] }] }];
  const result = await exportNote({ paper: { title: 'T', blocks }, format: 'copy', ...deps(scratch(), 'x', { writeClipboard: text => { copied = text; } }) });
  for (const word of ['71 huts Open', '2 Shut', '*[status-legend]*', 'Hytte Hut']) assert.ok(copied.includes(word), word + ' in\n' + copied);
  assert.deepEqual(result.reduced, [{ type: 'stat', count: 2 }, { type: 'status-legend', count: 1 }, { type: 'localizedText', count: 1 }]);
  globalThis.window ??= {};
  const { exportReport } = await import('../renderer/src/note-export-menu.js');
  assert.equal(exportReport(result), 'Copied as Markdown · 4 blocks became plain text: 2 stat, 1 status-legend, 1 localizedText');
  assert.equal(exportReport({ filePath: '/a/T.md', format: 'markdown', reduced: [{ type: 'sheet', count: 1 }] }), 'Exported to T.md · 1 block became plain text: 1 sheet');
  assert.equal(exportReport({ copied: true, reduced: [] }), 'Copied as Markdown');
});

test('pictures inside columns, cards and list items are exported with the note', async () => {
  const picture = name => ({ type: 'image', src: `${server}/media/files/${name}.png`, alt: name });
  const blocks = [{ type: 'columns', columns: [[picture('a')], []] }, { type: 'card', slots: { media: [{ src: picture('b').src, alt: 'b' }] } }, { type: 'list', items: [{ content: [t('x')], children: [picture('c')] }] }];
  const dir = scratch(), result = await exportNote({ paper: { title: 'T', blocks }, format: 'markdown', ...deps(dir, 'T.md') });
  assert.deepEqual([result.images, result.missing], [3, 0]);
  const md = fs.readFileSync(result.filePath, 'utf8');
  for (const [i, name] of ['a', 'b', 'c'].entries()) assert.ok(md.includes(`![${name}](T_files/image-${i + 1}.png)`), md);
});

test('an unsafe address in a button or video is written as text, never as a link', () => {
  const blocks = [{ type: 'action', href: 'javascript:alert(1)', label: 'Press' }, { type: 'video', src: 'javascript:alert(2)' }];
  assert.ok(!toMarkdown(blocks).includes(']('), toMarkdown(blocks));
  assert.ok(!toHtml(blocks).includes('href'), toHtml(blocks));
});

// The words of a block may stand in more than one field; Barkpark's reader looks in all of them.
const ELSEWHERE = {
  'a link to a note, by its own words': [{ type: 'paragraph', content: [{ type: 'wikilink', target: 'Budget', docId: 'x', children: [t('the numbers')] }] }, 'the numbers'],
  'a link to a note, by its alias': [{ type: 'paragraph', content: [{ type: 'wikilink', target: 'Budget', alias: 'numbers', children: [t('old')] }] }, 'numbers'],
  'code in a line, in children': [{ type: 'paragraph', content: [{ type: 'code', children: [t('ls')] }] }, '`ls`'],
  'code in text': [{ type: 'code', lang: 'sh', text: 'ls' }, '```sh\nls\n```'], 'code in content': [{ type: 'code', content: [t('ls')] }, '```\nls\n```'],
  'two codes in one block': [{ type: 'code', value: 'new()', code: 'old()' }, '```\nnew()\n```\n\n```\nold()\n```'], 'two codes in one tab': [{ type: 'code-tabs', tabs: [{ label: 'Mac', value: 'new()', code: 'old()' }] }, '**Mac**\n\n```\nnew()\n```\n\n```\nold()\n```'],
  'code as a list of text': [{ type: 'code', value: [t('l'), t('s')] }, '```\nls\n```'], 'code beside an empty value': [{ type: 'code', value: '', code: 'ls' }, '```\nls\n```'],
  'a number as a list item': [{ type: 'list', items: [47, 'x'] }, '- 47\n- x'], 'text beside empty content': [{ type: 'paragraph', content: [], text: 'Words' }, 'Words'],
  'a column that is one block': [{ type: 'columns', columns: [p('L'), { title: 'R', content: [t('r')] }] }, 'L\n\n**R**\n\nr'],
  'a header of marked text': [{ type: 'table', columns: [{ key: 'd', label: [t('Day')] }], rows: [{ d: 'Mon' }] }, '| Day |\n| --- |\n| Mon |'],
};
for (const [name, [block, want]] of Object.entries(ELSEWHERE)) test('export writes ' + name, () => {
  assert.equal(toMarkdown([block]), want + '\n');
  const html = toHtml([block]).replace(/<[^>]*>/g, ' ');
  for (const word of want.match(/[A-Za-z0-9]+/g).filter(word => word !== 'sh')) assert.ok(html.includes(word), word + ' in ' + html);
  assert.deepEqual(reduced([block]), []);
});
test('what a file lacks is counted by where it stands, and an ordinary note counts nothing', async () => {
  for (const [block, type] of [[{ type: 'paragraph', content: [t('Price '), { type: 'valueref', target: 'product', field: 'price' }] }, 'valueref'], [{ type: 'paragraph', content: [t('See '), { type: 'image', src: 'https://e.org/a.png', alt: 'map' }] }, 'image'],
    [{ type: 'paragraph', content: [{ type: 'link', href: 'files/a.pdf', children: [t('a')] }] }, 'link'], [{ type: 'paragraph', content: [{ type: 'text', value: 'a', marks: [{ type: 'link', attrs: { href: 'https://e.org' } }] }] }, 'link'],
    [{ type: 'table', caption: 'x', head: ['x'], rows: [['y']] }, 'table'], [{ type: 'recipe', title: 'Soup', command: 'Boil', blocks: [p('x')] }, 'recipe'], [{ type: 'list', items: [{ content: [t('a')], blocks: [p('under')] }] }, 'paragraph']])
    assert.deepEqual(reduced([p('x'), block]), [{ type, count: 1, missing: true }], JSON.stringify(block));
  assert.deepEqual(reduced([{ id: 'tpl-title', type: 'heading', level: 1, role: 'title', locked: true, text: 'T' }, { type: 'heading', level: 2, content: [t('a'), { type: 'em', children: [t('b')] }], text: 'ab' },
    { type: 'list', task: true, items: [{ content: [t('x')], checked: true }] }, { type: 'image', src: '/a.png', alt: 'a', width: 40 }, { type: 'table', columns: ['d'], rows: [{ id: 1, d: 0 }] },
    { type: 'paragraph', content: [{ type: 'valueref', target: 'p', field: 'q', fallback: '12' }, { type: 'link', href: 'https://e.org', children: [t('l')] }, { type: 'tag', name: 'n' }] }]), []);
  const { exportReport } = await import('../renderer/src/note-export-menu.js');
  assert.equal(exportReport({ copied: true, reduced: [{ type: 'stat', count: 2 }, { type: 'valueref', count: 1, missing: true }] }), 'Copied as Markdown · 2 blocks became plain text: 2 stat · 1 part could not be written in full: 1 valueref');
});
