import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const self = path.basename(fileURLToPath(import.meta.url));
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A shell comment starts at `#` at a line start or after whitespace, so `${{ ... }}` and `a#b` stay.
const shellCode = text => text.split('\n').map(line => line.replace(/(^|\s)#.*$/, '')).join('\n');

// The shell commands of a workflow: each `run:` value, one line or a `|`/`>` block, without its comments.
// `name:` and every other key are metadata and never run.
export function workflowRuns(yaml) {
  const lines = yaml.split('\n'), runs = [];
  for (let i = 0; i < lines.length; i++) {
    const key = /^(\s*)(?:-\s+)?run:(?:\s+(.*))?$/.exec(lines[i]);
    if (!key) continue;
    const value = key[2] ?? '';
    if (!/^[|>][-+0-9]*\s*(?:#.*)?$/.test(value)) { runs.push(shellCode(value)); continue; }
    const block = [];
    let indent = -1;
    for (i++; i < lines.length; i++) {
      const line = lines[i], depth = line.search(/\S/);
      if (depth === -1) { block.push(''); continue; }
      if (indent === -1) { if (depth <= key[1].length) break; indent = depth; }
      if (depth < indent) break;
      block.push(line.slice(indent));
    }
    i--;
    runs.push(shellCode(block.join('\n')));
  }
  return runs;
}

// `scripts/<file>` as a whole command argument: after a line start, space or quote (optionally behind ./ or ../),
// and ending at a space, quote, shell operator or line end. `app/scripts/x` and `scripts/old-x` do not count.
const namesAsArgument = (text, file) =>
  new RegExp(`(?:^|[\\s'"=])(?:\\.\\.?/)*scripts/${escape(file)}(?=$|[\\s'";&|)\\\\])`, 'm').test(text);

// Splits JavaScript into code tokens: identifiers, punctuation and whole string literals. Comments are dropped;
// a template with `${` and a regex literal become one opaque token, so text inside any literal is never code.
const keywordsBeforeRegex = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'new', 'delete', 'void',
  'throw', 'instanceof', 'yield', 'await']);
export function jsTokens(source) {
  const tokens = [], n = source.length;
  let i = source.startsWith('#!') ? source.indexOf('\n') + 1 || n : 0;
  const regexMayStart = () => {
    const last = tokens.at(-1);
    if (!last) return true;
    if (last.type === 'id') return keywordsBeforeRegex.has(last.value);
    if (last.type === 'punct') return !')]}'.includes(last.value);
    return false;
  };
  while (i < n) {
    const c = source[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '/' && source[i + 1] === '/') { while (i < n && source[i] !== '\n') i++; continue; }
    if (c === '/' && source[i + 1] === '*') { const end = source.indexOf('*/', i + 2); i = end === -1 ? n : end + 2; continue; }
    if (c === '"' || c === "'") {
      let value = '', j = i + 1;
      for (; j < n && source[j] !== c && source[j] !== '\n'; j++) value += source[j] === '\\' ? source[++j] ?? '' : source[j];
      tokens.push({ type: 'string', value }); i = j + 1; continue;
    }
    if (c === '`') {
      let value = '', j = i + 1, plain = true;
      while (j < n && source[j] !== '`') {
        if (source[j] === '\\') { value += source[j + 1] ?? ''; j += 2; continue; }
        if (source[j] === '$' && source[j + 1] === '{') {
          plain = false;
          let depth = 1; j += 2;
          while (j < n && depth) {
            if (source[j] === '\\') j++;
            else if (source[j] === '{') depth++;
            else if (source[j] === '}') depth--;
            j++;
          }
          continue;
        }
        value += source[j++];
      }
      tokens.push(plain ? { type: 'string', value } : { type: 'opaque' }); i = j + 1; continue;
    }
    if (c === '/' && regexMayStart()) {
      let j = i + 1, inClass = false;
      for (; j < n && source[j] !== '\n'; j++) {
        if (source[j] === '\\') { j++; continue; }
        if (source[j] === '[') inClass = true;
        else if (source[j] === ']') inClass = false;
        else if (source[j] === '/' && !inClass) break;
      }
      j++; while (j < n && /[a-z]/i.test(source[j])) j++;
      tokens.push({ type: 'opaque' }); i = j; continue;
    }
    const word = /^[\w$]+/.exec(source.slice(i, i + 200));
    if (word) { tokens.push({ type: 'id', value: word[0] }); i += word[0].length; continue; }
    tokens.push({ type: 'punct', value: c }); i++;
  }
  return tokens;
}

// What a script loads, read from code tokens only: modules named by import ... from, import '...', import(),
// require() and export ... from, and file names handed to path.join/resolve(__dirname, '...') (scripts/test.cjs
// starts host-profile.test.mjs that way). A name inside a string, template, regex or comment is data.
export function scriptLoads(source) {
  const t = jsTokens(source), modules = new Set(), dirnameFiles = new Set();
  const is = (k, type, value) => t[k]?.type === type && (value === undefined || t[k].value === value);
  const member = k => is(k - 1, 'punct', '.');
  for (let k = 0; k < t.length; k++) {
    if (is(k, 'id', 'import') && !member(k) && is(k + 1, 'punct', '(') && is(k + 2, 'string') && is(k + 3, 'punct', ')')) modules.add(t[k + 2].value);
    if (is(k, 'id', 'import') && !member(k) && is(k + 1, 'string')) modules.add(t[k + 1].value);
    if (is(k, 'id', 'from') && !member(k) && is(k + 1, 'string')) modules.add(t[k + 1].value);
    if (is(k, 'id', 'require') && !member(k) && is(k + 1, 'punct', '(') && is(k + 2, 'string') && is(k + 3, 'punct', ')')) modules.add(t[k + 2].value);
    if (is(k, 'id', 'path') && !member(k) && is(k + 1, 'punct', '.') && (is(k + 2, 'id', 'join') || is(k + 2, 'id', 'resolve')) &&
      is(k + 3, 'punct', '(') && is(k + 4, 'id', '__dirname') && is(k + 5, 'punct', ',') && is(k + 6, 'string') && is(k + 7, 'punct', ')')) dirnameFiles.add(t[k + 6].value);
  }
  return { modules, dirnameFiles };
}

// A scripts/*.test file runs only when `npm run verify` or a workflow reaches it: named as an argument in a
// command of an npm script they run or of a workflow `run:`, or loaded by a script that is reached.
// This guard is skipped as a loader: its fixtures name files without loading them.
export function unreachedScriptTests(repositoryRoot) {
  const scripts = path.join(repositoryRoot, 'scripts');
  const files = fs.readdirSync(scripts).filter(name => /\.(?:mjs|cjs)$/.test(name));
  const npm = JSON.parse(fs.readFileSync(path.join(repositoryRoot, 'package.json'), 'utf8')).scripts || {};
  const workflowDir = path.join(repositoryRoot, '.github/workflows');
  const runs = fs.existsSync(workflowDir) ? fs.readdirSync(workflowDir).filter(name => /\.ya?ml$/.test(name))
    .flatMap(name => workflowRuns(fs.readFileSync(path.join(workflowDir, name), 'utf8'))) : [];

  // npm scripts that run: verify, those a workflow runs, and those they run in turn (not `npm --prefix app`).
  const npmRuns = text => [...text.matchAll(/\bnpm (?:run(?:-script)? ([\w:.-]+)|(test)\b)/g)].map(m => m[1] || m[2]);
  const pending = ['verify', ...runs.flatMap(npmRuns)], commands = new Map();
  while (pending.length) {
    const name = pending.pop();
    if (commands.has(name) || typeof npm[name] !== 'string') continue;
    const command = shellCode(npm[name]);
    commands.set(name, command); pending.push(...npmRuns(command));
  }
  const entries = [...commands.values(), ...runs];

  const reached = new Set(files.filter(file => entries.some(text => namesAsArgument(text, file))));
  const queue = [...reached].filter(file => file !== self);
  while (queue.length) {
    const { modules, dirnameFiles } = scriptLoads(fs.readFileSync(path.join(scripts, queue.pop()), 'utf8'));
    for (const file of files) {
      if (reached.has(file) || !(modules.has(`./${file}`) || dirnameFiles.has(file))) continue;
      reached.add(file);
      if (file !== self) queue.push(file);
    }
  }
  return files.filter(name => /\.test\.(?:mjs|cjs)$/.test(name) && !reached.has(name)).sort();
}

test('every scripts/*.test file is run by npm run verify or a workflow', () => {
  assert.deepEqual(unreachedScriptTests(root), []);
});

test('workflow commands are run: values only, without comments', () => {
  const yaml = [
    'jobs:', '  a:', '    steps:',
    '      - name: run scripts/name.test.mjs',
    '        run: node --test scripts/one.test.mjs # scripts/comment.test.mjs',
    '      - run: |', '          node a.mjs', '          # node scripts/block-comment.test.mjs',
    '          node scripts/block.test.mjs', '        shell: bash',
    '      - run: >', '          node --test', '          scripts/folded.test.mjs', ''
  ].join('\n');
  assert.deepEqual(workflowRuns(yaml), ['node --test scripts/one.test.mjs', 'node a.mjs\n\nnode scripts/block.test.mjs',
    'node --test\nscripts/folded.test.mjs\n']);
});

test('script loads are read from code, never from inside strings, templates, regexes or comments', () => {
  const none = { modules: new Set(), dirnameFiles: new Set() };
  assert.deepEqual(scriptLoads(`const example = "import('./foo.test.mjs')";`), none);
  assert.deepEqual(scriptLoads("const t = `require('./foo.test.cjs')`, u = `${a} import('./foo.test.mjs')`;"), none);
  assert.deepEqual(scriptLoads(String.raw`const r = /import\('.\/foo.test.mjs'\)/; // import('./foo.test.mjs')`), none);
  assert.deepEqual(scriptLoads("x.require('./foo.test.cjs'); y.import('./foo.test.mjs');"), none);
  assert.deepEqual(scriptLoads(String.raw`const r = /'/; import('./after-regex.test.mjs'); path.resolve(__dirname, 'r.test.mjs');`),
    { modules: new Set(['./after-regex.test.mjs']), dirnameFiles: new Set(['r.test.mjs']) });
});

test('only live loads and exact arguments from a reached command count', t => {
  const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'barkdown-script-tests-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const write = (file, text) => { fs.mkdirSync(path.dirname(path.join(tmp, file)), { recursive: true }); fs.writeFileSync(path.join(tmp, file), text); };
  write('package.json', JSON.stringify({ scripts: {
    verify: 'npm run check && node scripts/runner.mjs && node scripts/' + self,
    check: 'node scripts/live.test.mjs && node --test scripts/old-foo.test.mjs # node scripts/npm-comment.test.mjs',
    ci: 'node --test ./scripts/from-ci.test.mjs',
    unused: 'node scripts/unused-npm.test.mjs && node scripts/unreached-runner.mjs'
  } }));
  write('.github/workflows/ci.yml', [
    'jobs:', '  a:', '    steps:',
    '      - run: npm run ci',
    '      - name: run scripts/name-only.test.mjs',
    '        run: node --test scripts/workflow.test.mjs # and scripts/trailing.test.mjs',
    '      # - run: node --test scripts/commented-workflow.test.mjs',
    '      - run: |', '          node --test scripts/block.test.mjs', '          # node scripts/block-comment.test.mjs',
    '      - run: node app/scripts/other-tree.test.mjs',
    '      - run: >', '          node --test', '          scripts/folded.test.mjs', ''
  ].join('\n'));
  write('scripts/runner.mjs', [
    "import './side-effect.test.mjs';",
    "import { x } from './static.test.mjs';",
    "await import('./dynamic.test.mjs');",
    "const required = require('./required.test.cjs');",
    "spawnSync(process.execPath, [path.join(__dirname, 'spawned.test.mjs')]);",
    "spawnSync(process.execPath, [path.resolve(__dirname, 'resolved.test.mjs')]);",
    `const example = "import('./in-string.test.mjs')";`,
    "const shown = `require('./in-template.test.cjs')`;",
    "const label = 'quoted.test.mjs';",
    "// await import('./commented-import.test.mjs');",
    "/* require('./block-comment.test.cjs'); */", ''
  ].join('\n'));
  write(`scripts/${self}`, "await import('./self-named.test.mjs');\n");
  write('scripts/unreached-runner.mjs', "await import('./from-unreached.test.mjs');\n");
  for (const name of ['live', 'old-foo', 'foo', 'npm-comment', 'from-ci', 'unused-npm', 'name-only', 'workflow',
    'trailing', 'commented-workflow', 'block', 'block-comment', 'other-tree', 'side-effect', 'static', 'dynamic',
    'spawned', 'quoted', 'commented-import', 'self-named', 'from-unreached', 'folded', 'resolved', 'in-string']) write(`scripts/${name}.test.mjs`, '');
  for (const name of ['required', 'block-comment', 'in-template']) write(`scripts/${name}.test.cjs`, '');
  assert.deepEqual(unreachedScriptTests(tmp), [
    'block-comment.test.cjs', 'block-comment.test.mjs', 'commented-import.test.mjs', 'commented-workflow.test.mjs',
    'foo.test.mjs', 'from-unreached.test.mjs', 'in-string.test.mjs', 'in-template.test.cjs', 'name-only.test.mjs', 'npm-comment.test.mjs', 'other-tree.test.mjs',
    'quoted.test.mjs', 'self-named.test.mjs', 'trailing.test.mjs', 'unused-npm.test.mjs'
  ]);
});
