import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('..', import.meta.url));
const self = path.basename(fileURLToPath(import.meta.url));
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A shell comment starts at a `#` that begins a word: at a line start or after an unquoted, unescaped space or
// metacharacter (; & | ( ) < >), so `a;# x` is `a;`. `${{ ... }}`, `a#b`, `"a #b"`, `'a #b'`, `a\ #b` and `a\;#b` stay.
const shellCode = text => text.split('\n').map(line => {
  let quote = '', wordStart = true;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    let next = false;
    if (quote) { if (c === quote) quote = ''; else if (c === '\\' && quote === '"') i++; }
    else if (/\s|[;&|()<>]/.test(c)) next = true;
    else if (c === '#' && wordStart) return line.slice(0, i && /\s/.test(line[i - 1]) ? i - 1 : i);
    else if (c === '\\') i++;
    else if (c === '"' || c === "'") quote = c;
    wordStart = next;
  }
  return line;
}).join('\n');

// Decode a one-line YAML scalar before handing it to shellCode: plain scalars stop at ` #`, while
// double- and single-quoted scalars unwrap their outer YAML quotes (and drop any trailing YAML comment).
const yamlScalar = value => {
  if (value[0] === '"') {
    let out = '';
    for (let i = 1; i < value.length; i++) {
      if (value[i] === '"') return out;
      if (value[i] === '\\' && i + 1 < value.length) {
        const next = value[++i];
        out += next === 'n' ? '\n' : next === 't' ? '\t' : next;
      } else out += value[i];
    }
  } else if (value[0] === "'") {
    let out = '';
    for (let i = 1; i < value.length; i++) {
      if (value[i] === "'") {
        if (value[i + 1] === "'") { out += "'"; i++; }
        else return out;
      } else out += value[i];
    }
  }
  return value.replace(/(^|\s)#.*$/, '');
};

// The shell commands of a workflow: each `run:` value, one line or a `|`/`>` block, without its comments.
// `name:` and every other key are metadata and never run.
export function workflowRuns(yaml) {
  const lines = yaml.split('\n'), runs = [];
  for (let i = 0; i < lines.length; i++) {
    const key = /^(\s*)(?:-\s+)?run:(?:\s+(.*))?$/.exec(lines[i]);
    if (!key) continue;
    const value = key[2] ?? '';
    if (!/^[|>][-+0-9]*\s*(?:#.*)?$/.test(value)) {
      runs.push(shellCode(yamlScalar(value)));
      continue;
    }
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

const npmOption = String.raw`(?:-s|--silent|-q|--quiet|-d{1,3}|--verbose|--if-present|--ignore-scripts|--foreground-scripts|--loglevel=\w+)`;
const npmRun = new RegExp(String.raw`\bnpm(?:[ \t]+${npmOption})*[ \t]+(?:run(?:-script)?(?:[ \t]+${npmOption})*[ \t]+([\w:.-]+)|(test)\b)`, 'g');

// `scripts/<file>` as a whole command argument: after a line start, space or quote (optionally behind ./ or ../),
// and ending at a space, quote, shell operator or line end. `app/scripts/x` and `scripts/old-x` do not count.
const namesAsArgument = (text, file) =>
  new RegExp(`(?:^|[\\s'"=])(?:\\.\\.?/)*scripts/${escape(file)}(?=$|[\\s'";&|)\\\\])`, 'm').test(text);

// What a script loads, read from its syntax tree (TypeScript's parser, already a root devDependency): modules named
// by import and export ... from declarations, import() and require(), and file names handed to
// path.join/resolve(__dirname, '<file>') (scripts/test.cjs starts host-profile.test.mjs that way). A name in a
// string, template, regex or comment is data, and x.require() is a method, not a load.
export function scriptLoads(source, fileName = 'script.mjs') {
  const tree = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  const modules = new Set(), dirnameFiles = new Set();
  const text = node => node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : undefined;
  const visit = node => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && text(node.moduleSpecifier) !== undefined) {
      modules.add(text(node.moduleSpecifier));
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression, [first, second] = node.arguments;
      const loads = callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === 'require');
      if (loads && node.arguments.length === 1 && text(first) !== undefined) modules.add(text(first));
      if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === 'path' &&
        ['join', 'resolve'].includes(callee.name.text) && node.arguments.length === 2 &&
        ts.isIdentifier(first) && first.text === '__dirname' && text(second) !== undefined) dirnameFiles.add(text(second));
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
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
  // npm's own options may stand before or after `run`: `npm run -s check`, `npm --silent run check` and
  // `npm run --if-present check` all run check. Only options that take no separate value are skipped, so
  // `npm --prefix app run x` still names another package's script, never this one's.
  const npmRuns = text => [...text.matchAll(npmRun)].map(m => m[1] || m[2]);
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
    const file = queue.pop(), { modules, dirnameFiles } = scriptLoads(fs.readFileSync(path.join(scripts, file), 'utf8'), file);
    for (const sibling of files) {
      if (reached.has(sibling) || !(modules.has(`./${sibling}`) || dirnameFiles.has(sibling))) continue;
      reached.add(sibling);
      if (sibling !== self) queue.push(sibling);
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

test('a # inside quotes or after an escaped space does not start a comment in block or YAML-quoted runs', () => {
  const yaml = [
    'jobs:', '  a:', '    steps:',
    '      - run: gh pr comment --body "build #1" && node --test scripts/plain-yaml.test.mjs',
    '      - run: echo a\\ #b && node scripts/plain-escaped.test.mjs',
    '      - run: echo "a" # scripts/after-quote.test.mjs',
    '      - run: "node a.mjs # scripts/dq-comment.test.mjs"',
    '      - run: "echo \\"a #1\\" && node scripts/dq-real.test.mjs # scripts/dq-dead.test.mjs" # trailing',
    "      - run: 'node b.mjs # scripts/sq-comment.test.mjs'",
    "      - run: 'echo ''a #1'' && node scripts/sq-real.test.mjs # scripts/sq-dead.test.mjs' # trailing",
    '      - run: |',
    '          gh pr comment --body "build #1" && node --test scripts/double.test.mjs',
    "          echo 'step # 2'; node scripts/single.test.mjs",
    '          echo a\\ #b && node scripts/escaped.test.mjs',
    '          echo "#"',
    "          node scripts/block.test.mjs # 'scripts/x.test.mjs", ''
  ].join('\n');
  assert.deepEqual(workflowRuns(yaml), [
    'gh pr comment --body "build',
    'echo a\\',
    'echo "a"',
    'node a.mjs',
    'echo "a #1" && node scripts/dq-real.test.mjs',
    'node b.mjs',
    "echo 'a #1' && node scripts/sq-real.test.mjs",
    [
      'gh pr comment --body "build #1" && node --test scripts/double.test.mjs',
      "echo 'step # 2'; node scripts/single.test.mjs",
      'echo a\\ #b && node scripts/escaped.test.mjs',
      'echo "#"',
      'node scripts/block.test.mjs', ''
    ].join('\n')
  ]);
});

test('a # right after an unquoted ; & | ( ) < or > starts a comment, as bash reads it', t => {
  const yaml = [
    'jobs:', '  a:', '    steps:',
    '      - run: node a.mjs;# node scripts/semicolon.test.mjs',
    '      - run: |',
    '          node b.mjs&&# node scripts/and.test.mjs',
    '          (node c.mjs)# node scripts/paren.test.mjs',
    '          node d.mjs|# node scripts/pipe.test.mjs',
    '          echo a\\;#b && node scripts/escaped.test.mjs',
    "          echo ';#' \"(#\" && node scripts/quoted.test.mjs", ''
  ].join('\n');
  assert.deepEqual(workflowRuns(yaml), ['node a.mjs;', [
    'node b.mjs&&', '(node c.mjs)', 'node d.mjs|',
    'echo a\\;#b && node scripts/escaped.test.mjs',
    "echo ';#' \"(#\" && node scripts/quoted.test.mjs", ''
  ].join('\n')]);

  // A test named only in such a comment never runs, so the guard must report it.
  const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'barkdown-script-tests-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  fs.mkdirSync(path.join(tmp, 'scripts'));
  fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ scripts: {
    verify: 'node scripts/live.test.mjs;# node scripts/dead.test.mjs'
  } }));
  for (const name of ['live', 'dead']) fs.writeFileSync(path.join(tmp, 'scripts', `${name}.test.mjs`), '');
  assert.deepEqual(unreachedScriptTests(tmp), ['dead.test.mjs']);
});

test('script loads are read from the syntax tree, never from strings, templates, regexes or comments', () => {
  const none = { modules: new Set(), dirnameFiles: new Set() };
  assert.deepEqual(scriptLoads(`const example = "import('./foo.test.mjs')";`), none);
  assert.deepEqual(scriptLoads("const t = `require('./foo.test.cjs')`, u = `${a} import('./foo.test.mjs')`;"), none);
  assert.deepEqual(scriptLoads(String.raw`const r = /import\('.\/foo.test.mjs'\)/; // import('./foo.test.mjs')`), none);
  assert.deepEqual(scriptLoads("x.require('./foo.test.cjs'); y.import('./foo.test.mjs');"), none);
  assert.deepEqual(scriptLoads(String.raw`const r = /'/; import('./after-regex.test.mjs'); path.resolve(__dirname, 'r.test.mjs');`),
    { modules: new Set(['./after-regex.test.mjs']), dirnameFiles: new Set(['r.test.mjs']) });
  assert.deepEqual(scriptLoads(String.raw`if (ok) /import('.\/foo.test.mjs')/.test(s); while (x) /require('.\/foo.test.cjs')/.test(s);`), none);
  assert.deepEqual(scriptLoads('const t = `${"{"}`; import(\'./after-template.test.mjs\');'),
    { modules: new Set(['./after-template.test.mjs']), dirnameFiles: new Set() });
  assert.deepEqual(scriptLoads("import a from './a.mjs'; export { b } from './b.mjs'; const c = require(`./c.cjs`);"),
    { modules: new Set(['./a.mjs', './b.mjs', './c.cjs']), dirnameFiles: new Set() });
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

test('npm options before the script name still run that script, as npm reads them', t => {
  const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'barkdown-script-tests-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  fs.mkdirSync(path.join(tmp, 'scripts'));
  fs.mkdirSync(path.join(tmp, '.github/workflows'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ scripts: {
    verify: 'npm run -s check && npm --silent run lint && npm run --if-present docs && npm -s test && npm --prefix app run other',
    check: 'node scripts/check.test.mjs', lint: 'node scripts/lint.test.mjs', docs: 'node scripts/docs.test.mjs',
    test: 'node scripts/unit.test.mjs', ci: 'node scripts/ci.test.mjs', other: 'node scripts/other.test.mjs'
  } }));
  fs.writeFileSync(path.join(tmp, '.github/workflows/ci.yml'), ['jobs:', '  a:', '    steps:', '      - run: npm run --silent ci', ''].join('\n'));
  for (const name of ['check', 'lint', 'docs', 'unit', 'ci', 'other']) fs.writeFileSync(path.join(tmp, 'scripts', `${name}.test.mjs`), '');
  // `npm --prefix app run other` runs app's script, not this package's: its test stays unreached.
  assert.deepEqual(unreachedScriptTests(tmp), ['other.test.mjs']);
});
