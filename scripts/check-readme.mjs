// Offline front-page checks. Reuse the repository's strict XML and Markdown readers.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { load } from 'cheerio';
import { checkReadme, localPath, isRepositoryPath } from './brand-readme-check.cjs';
import { checkSvg } from './brand-svg-xml.cjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const hero = 'docs/images/hero.svg';
const variant = theme => `docs/images/brand/hero-${theme}.svg`;
const stale = /\/Users\/|\b(?:TODO|FIXME|TBD|Claude|GPT|Gemini|Astra|Opus|Fable|Neon|Codex)(?=\b|\d)/i;
const font = /url\(data:font\/woff2;base64,d09GMg[A-Za-z0-9+/]+=*\)/g;
const fragment = /^#[\w.-]+$/;

function checkResources(value) {
  // Permit local paint servers, clips and embedded WOFF2 fonts only. Exclude CSS tricks
  // that could introduce another source without a literal url() in the stylesheet.
  const clean = value.replace(font, '').replace(/url\(\s*(['"]?)#[\w.-]+\1\s*\)/gi, '');
  if (/(?:https?:|file:|data:|\/\/|@import|\\|\/\*|\b(?:url|src|image|image-set)\s*\()/i.test(clean)) {
    throw Error('expected self-contained SVG resources');
  }
}

export function checkArtwork(bytes) {
  checkSvg(bytes);
  const xml = bytes.toString('utf8');
  if (/<\?(?!xml\s)/i.test(xml)) throw Error('unexpected processing instruction');
  const $ = load(xml, { xml: true });
  const svg = $('svg').first();
  if (!/^0 0 830 [1-9]\d*$/.test(svg.attr('viewBox'))) throw Error('expected an 830-wide viewBox');
  for (const label of ['title', 'desc']) {
    if (!svg.children(label).text().trim()) throw Error(`missing ${label}`);
  }
  const css = $('style').text();
  if (!/@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)\s*{\s*[^{}]+{\s*animation\s*:\s*none\b/i.test(css)) {
    throw Error('expected a reduced-motion rule that disables animation');
  }
  const allowed = new Set(['svg', 'title', 'desc', 'style', 'defs', 'g', 'path', 'rect', 'circle', 'line',
    'text', 'tspan', 'use', 'clipPath', 'pattern', 'linearGradient', 'stop', 'polyline', 'polygon', 'ellipse']);
  $('*').each((_, el) => {
    if (!allowed.has(el.name)) throw Error(`unsafe or unsupported element <${el.name}>`);
    for (const [key, value] of Object.entries(el.attribs)) {
      if (key === 'xmlns' && value === 'http://www.w3.org/2000/svg') continue;
      const name = key.split(':').pop();
      if (/^on|^(?:base|src)$/i.test(name) || (/^href$/i.test(name) && !fragment.test(value))) {
        throw Error(`unsafe attribute ${key}`);
      }
      checkResources(value);
    }
  });
  checkResources(css);
  const styles = css + $('[style]').toArray().map(el => el.attribs.style).join('\n');
  for (const [, n] of styles.matchAll(/\bsteps\s*\(\s*([^,)]*)/gi)) {
    if (!/^[1-9]\d*$/.test(n.trim())) throw Error('steps() must use a positive integer');
  }
  const copy = $('title, desc, text').text();
  if (stale.test(copy)) throw Error('placeholder, model name or personal path in artwork');
  if (/<\/?tspan\b/i.test(copy)) throw Error('escaped markup in visible text');
}

export function checkPage(directory, markdown) {
  const match = markdown.match(stale);
  if (match) throw Error(`README.md contains a placeholder, model name or personal path (${match[0]})`);
  const { problems, images, hrefs, pictures } = checkReadme(directory, markdown);
  const assets = new Set(images);
  for (const href of new Set(hrefs)) {
    try {
      const relative = localPath(href);
      if (!relative) continue;
      if (!isRepositoryPath(directory, relative, true)) problems.push(`Missing local link in README.md: ${href}`);
      else assets.add(relative);
    } catch {
      problems.push(`Invalid local link in README.md: ${href}`);
    }
  }
  for (const { sources, src, alt } of pictures) {
    if (!src || !alt) problems.push('Each picture needs an img with src and non-empty alt text');
    for (const theme of ['dark', 'light']) {
      const media = new RegExp(`^\\s*\\(\\s*prefers-color-scheme\\s*:\\s*${theme}\\s*\\)\\s*$`, 'i');
      if (!sources.some(s => media.test(s.media) && s.urls.length)) problems.push(`${src}: missing ${theme} source`);
    }
  }
  const linked = pictures.find(p => p.href === hero);
  if (linked?.src !== variant('light') || !['dark', 'light'].every(theme =>
    linked.sources.some(s => s.media.includes(theme) && s.urls.includes(variant(theme))))) {
    problems.push(`Link both hero themes to ${hero}`);
  }
  if (problems.length) throw Error(problems.join('\n'));
  const svgs = [...assets].filter(name => /\.svg$/i.test(name));
  for (const name of svgs) {
    try {
      checkArtwork(readFileSync(path.join(directory, name)));
    } catch (error) {
      problems.push(`${name}: ${error.message}`);
    }
  }
  if (problems.length) throw Error(problems.join('\n'));
  return { count: svgs.length, pairs: pictures.length };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  execFileSync(process.execPath, ['scripts/generate-hero.mjs', '--check'], { cwd: root, stdio: 'inherit' });
  const { count, pairs } = checkPage(root, readFileSync(path.join(root, 'README.md'), 'utf8'));
  console.log(`README links and copy, ${pairs} themed pictures, ${count} SVGs and generated hero files passed.`);
}
