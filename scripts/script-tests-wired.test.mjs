import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Drop full-line and trailing comments: `#` for workflows, `//` and `/* */` for scripts. A trailing comment
// needs whitespace before it, so `https://` and `${{ ... }}#x` stay.
const liveYaml = text => text.split('\n').filter(line => !/^\s*#/.test(line)).map(line => line.replace(/(^|\s)#.*$/, '')).join('\n');
const liveScript = text => text.replace(/\/\*[\s\S]*?\*\//g, '').split('\n')
  .filter(line => !/^\s*\/\//.test(line)).map(line => line.replace(/(^|\s)\/\/.*$/, '')).join('\n');

// `scripts/<file>` as a whole command argument: after a line start, space or quote (optionally behind ./ or ../),
// and ending at a space, quote, shell operator or line end. `app/scripts/x` and `scripts/old-x` do not count.
const namesAsArgument = (text, file) =>
  new RegExp(`(?:^|[\\s'"=])(?:\\.\\.?/)*scripts/${escape(file)}(?=$|[\\s'";&|)])`, 'm').test(text);
// A script reaches a sibling only through a quoted literal that is exactly its name, as import(), require()
// and path.join(__dirname, ...) take it.
const namesAsLiteral = (text, file) => new RegExp(`(['"\`])(?:\\./)?${escape(file)}\\1`).test(text);

// A scripts/*.test file runs only when `npm run verify` or a workflow reaches it: named as an argument in a
// live command line of an npm script they run, or a workflow step, or imported by a script that is reached.
export function unreachedScriptTests(repositoryRoot) {
  const scripts = path.join(repositoryRoot, 'scripts');
  const files = fs.readdirSync(scripts).filter(name => /\.(?:mjs|cjs)$/.test(name));
  const npm = JSON.parse(fs.readFileSync(path.join(repositoryRoot, 'package.json'), 'utf8')).scripts || {};
  const workflowDir = path.join(repositoryRoot, '.github/workflows');
  const workflows = fs.existsSync(workflowDir) ? fs.readdirSync(workflowDir).filter(name => /\.ya?ml$/.test(name))
    .map(name => liveYaml(fs.readFileSync(path.join(workflowDir, name), 'utf8'))) : [];

  // npm scripts that run: verify, those a workflow names, and those they run in turn (not `npm --prefix app`).
  const runs = text => [...text.matchAll(/\bnpm (?:run(?:-script)? ([\w:.-]+)|(test)\b)/g)].map(m => m[1] || m[2]);
  const pending = ['verify', ...workflows.flatMap(runs)], commands = new Set();
  while (pending.length) {
    const name = pending.pop();
    if (commands.has(name) || typeof npm[name] !== 'string') continue;
    commands.add(name); pending.push(...runs(npm[name]));
  }
  const entries = [...[...commands].map(name => npm[name]), ...workflows];

  const reached = new Set(files.filter(file => entries.some(text => namesAsArgument(text, file))));
  const queue = [...reached];
  while (queue.length) {
    const text = liveScript(fs.readFileSync(path.join(scripts, queue.pop()), 'utf8'));
    for (const file of files) if (!reached.has(file) && namesAsLiteral(text, file)) { reached.add(file); queue.push(file); }
  }
  return files.filter(name => /\.test\.(?:mjs|cjs)$/.test(name) && !reached.has(name)).sort();
}

test('every scripts/*.test file is run by npm run verify or a workflow', () => {
  assert.deepEqual(unreachedScriptTests(root), []);
});

test('only live, exact references from a reached command count', t => {
  const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'barkdown-script-tests-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const write = (file, text) => { fs.mkdirSync(path.dirname(path.join(tmp, file)), { recursive: true }); fs.writeFileSync(path.join(tmp, file), text); };
  write('package.json', JSON.stringify({ scripts: {
    verify: 'npm run check && node scripts/runner.mjs',
    check: 'node scripts/live.test.mjs && node --test scripts/old-foo.test.mjs',
    ci: 'node --test ./scripts/from-ci.test.mjs',
    unused: 'node scripts/unused-npm.test.mjs && node scripts/unreached-runner.mjs'
  } }));
  write('.github/workflows/ci.yml', [
    'jobs:', '  a:', '    steps:',
    '      - run: npm run ci',
    '      - run: node --test scripts/workflow.test.mjs # and scripts/trailing.test.mjs',
    '      # - run: node --test scripts/commented-workflow.test.mjs',
    '      - run: node app/scripts/other-tree.test.mjs', ''
  ].join('\n'));
  write('scripts/runner.mjs', [
    "await import('./imported.test.mjs');",
    "// await import('./commented-import.test.mjs');",
    "/* require('./block-comment.test.cjs'); */",
    "const label = 'see imported.test.mjs.bak';", ''
  ].join('\n'));
  write('scripts/unreached-runner.mjs', "await import('./from-unreached.test.mjs');\n");
  for (const name of ['live', 'old-foo', 'foo', 'from-ci', 'unused-npm', 'workflow', 'trailing', 'commented-workflow',
    'other-tree', 'imported', 'commented-import', 'from-unreached']) write(`scripts/${name}.test.mjs`, '');
  write('scripts/block-comment.test.cjs', '');
  assert.deepEqual(unreachedScriptTests(tmp), [
    'block-comment.test.cjs', 'commented-import.test.mjs', 'commented-workflow.test.mjs', 'foo.test.mjs',
    'from-unreached.test.mjs', 'other-tree.test.mjs', 'trailing.test.mjs', 'unused-npm.test.mjs'
  ]);
});
