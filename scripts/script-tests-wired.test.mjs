import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

// A test file under scripts/ runs only when something names it: an npm script, a workflow or another script
// (check-cycle.mjs imports three). One that nothing names passes silently forever, so list those.
export function unreachedScriptTests(repositoryRoot) {
  const scripts = path.join(repositoryRoot, 'scripts');
  const files = fs.readdirSync(scripts).filter(name => /\.(?:mjs|cjs)$/.test(name));
  const manifest = JSON.parse(fs.readFileSync(path.join(repositoryRoot, 'package.json'), 'utf8'));
  const workflows = path.join(repositoryRoot, '.github/workflows');
  const sources = [
    Object.values(manifest.scripts || {}).join('\n'),
    ...(fs.existsSync(workflows) ? fs.readdirSync(workflows).filter(name => /\.ya?ml$/.test(name))
      .map(name => fs.readFileSync(path.join(workflows, name), 'utf8')) : [])
  ];
  const others = new Map(files.map(name => [name, fs.readFileSync(path.join(scripts, name), 'utf8')]));
  return files.filter(name => /\.test\.(?:mjs|cjs)$/.test(name)).filter(name =>
    !sources.some(text => text.includes(name)) &&
    ![...others].some(([other, text]) => other !== name && text.includes(name))).sort();
}

test('every scripts/*.test file is run by an npm script, a workflow or another script', () => {
  assert.deepEqual(unreachedScriptTests(root), []);
});

test('a test file named only by itself counts as unreached', t => {
  const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'barkdown-script-tests-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  fs.mkdirSync(path.join(tmp, 'scripts'));
  fs.mkdirSync(path.join(tmp, '.github/workflows'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ scripts: { check: 'node scripts/a.test.mjs' } }));
  fs.writeFileSync(path.join(tmp, '.github/workflows/ci.yml'), 'run: node --test scripts/b.test.mjs\n');
  fs.writeFileSync(path.join(tmp, 'scripts/runner.mjs'), "await import('./c.test.cjs');\n");
  for (const name of ['a.test.mjs', 'b.test.mjs', 'c.test.cjs']) fs.writeFileSync(path.join(tmp, 'scripts', name), '');
  fs.writeFileSync(path.join(tmp, 'scripts/orphan.test.mjs'), "// node --test scripts/orphan.test.mjs\n");
  assert.deepEqual(unreachedScriptTests(tmp), ['orphan.test.mjs']);
});
