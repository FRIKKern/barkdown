// The test chain (tests/lib/test-chain.mjs): `npm test` finds tests/*.test.mjs by itself, so a new test file
// needs no edit to package.json; the screenshot record starts first and its check runs last; the first failure stops it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { appDir, FIRST, LAST, SKIP, LIVE, unitFiles, chainSteps, chainFiles, usesNodeTest } from './lib/test-chain.mjs';
import { tempFolder } from './lib/temp-folder.mjs';

const chainUrl = pathToFileURL(path.join(appDir, 'tests', 'lib', 'test-chain.mjs')).href;
const exists = file => fs.existsSync(path.join(appDir, ...file.split('/')));

test('npm test runs the chain, which starts the screenshot record and ends with its check', () => {
  assert.equal(JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8')).scripts.test, 'node tests/lib/test-chain.mjs');
  const files = chainFiles();
  assert.equal(files[0], FIRST);
  assert.equal(files.at(-1), LAST);
  assert.equal(new Set(files).size, files.length, 'each file runs once');
  for (const file of files) assert.ok(exists(file), `${file} exists`);
});

test('every tests/*.test.mjs is in the chain or on the skip list with its reason, never both', () => {
  const onDisk = fs.readdirSync(path.join(appDir, 'tests')).filter(name => name.endsWith('.test.mjs')).map(name => `tests/${name}`);
  const chained = new Set(chainFiles());
  assert.deepEqual(onDisk.filter(file => !chained.has(file) && !(file in SKIP)), []);
  assert.deepEqual(Object.keys(SKIP).filter(file => chained.has(file)), []);
  for (const [file, why] of Object.entries(SKIP)) { assert.ok(exists(file), `${file} on the skip list exists`); assert.ok(why.length > 0); }
  for (const file of LIVE) { assert.ok(exists(file), `${file} exists`); assert.ok(!file.endsWith('.test.mjs'), `${file} is found by name, not listed`); }
});

test('a file runs under node --test exactly when it imports node:test', () => {
  for (const args of chainSteps()) {
    const file = args.at(-1);
    const wanted = file.endsWith('.test.mjs') && usesNodeTest(fs.readFileSync(path.join(appDir, ...file.split('/')), 'utf8'));
    assert.deepEqual(args, wanted ? ['--test', file] : [file]);
  }
  assert.equal(usesNodeTest("import test from 'node:test';"), true);
  assert.equal(usesNodeTest('import { test } from "node:test";'), true);
  assert.equal(usesNodeTest("import assert from 'node:assert/strict';"), false);
});

test('a new test file joins the chain by its name; other files, folders and skipped files do not', () => {
  const dir = fs.realpathSync(tempFolder('test-chain-'));
  try {
    const tests = path.join(dir, 'tests');
    fs.mkdirSync(path.join(tests, 'lib'), { recursive: true });
    fs.mkdirSync(path.join(tests, 'folder.test.mjs'));
    for (const name of ['zeta.test.mjs', 'Beta.test.mjs', 'alpha.test.mjs', 'helper.mjs', 'journey.live.mjs', 'notes.test.mjs.txt',
      path.basename(LAST), path.basename(Object.keys(SKIP)[0])]) fs.writeFileSync(path.join(tests, name), '');
    fs.writeFileSync(path.join(tests, 'lib', 'deep.test.mjs'), '');
    assert.deepEqual(unitFiles(dir), ['tests/Beta.test.mjs', 'tests/alpha.test.mjs', 'tests/zeta.test.mjs']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// Each step is a real node process; the third must not start once the second fails.
test('the first failing step stops the chain with its exit code; a passing chain exits 0', () => {
  const dir = fs.realpathSync(tempFolder('test-chain-run-'));
  try {
    const mark = name => `require('fs').writeFileSync(require('path').join(${JSON.stringify(dir)}, ${JSON.stringify(name)}), '')`;
    fs.writeFileSync(path.join(dir, 'a.cjs'), mark('ran-a'));
    fs.writeFileSync(path.join(dir, 'b.cjs'), `${mark('ran-b')}; process.exit(3);`);
    fs.writeFileSync(path.join(dir, 'c.cjs'), mark('ran-c'));
    const run = steps => spawnSync(process.execPath, ['--input-type=module', '-e',
      `const { runSteps } = await import(${JSON.stringify(chainUrl)}); process.exitCode = runSteps(${JSON.stringify(steps)}, ${JSON.stringify(dir)});`],
    { encoding: 'utf8', timeout: 30_000 });
    const failed = run([['a.cjs'], ['b.cjs'], ['c.cjs']]);
    assert.equal(failed.status, 3, failed.stderr);
    assert.deepEqual(fs.readdirSync(dir).filter(name => name.startsWith('ran-')).sort(), ['ran-a', 'ran-b']);
    assert.match(failed.stderr, /test chain stopped at step 2 of 3: node b\.cjs \(exit 3\)/);
    const passed = run([['a.cjs'], ['c.cjs']]);
    assert.equal(passed.status, 0, passed.stderr);
    assert.ok(fs.existsSync(path.join(dir, 'ran-c')));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
