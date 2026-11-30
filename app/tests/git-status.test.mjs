// status() reads porcelain -z: a rename reports its new path, and odd untracked names come through raw, not C-quoted.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const git = require('../main/git.js');

test('status lists a rename by its new path and keeps a quoted untracked name unescaped', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'barkdown-git-status-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const run = args => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
  run(['init', '-q']);
  run(['config', 'user.email', 'test@example.invalid']);
  run(['config', 'user.name', 'Test']);
  fs.writeFileSync(path.join(root, 'old.js'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(root, 'm.txt'), 'one\n');
  run(['add', 'old.js', 'm.txt']);
  run(['commit', '-q', '-m', 'base']);
  run(['mv', 'old.js', 'new.js']);
  fs.writeFileSync(path.join(root, 'm.txt'), 'two\n');
  // Windows refuses '"' in file names; spaces and single quotes still make plain porcelain quote the path.
  const odd = process.platform === 'win32' ? "sp ace 'q'.txt" : 'sp ace "q".txt';
  fs.writeFileSync(path.join(root, odd), 'x\n');

  const result = await git.status(root);
  assert.equal(result.repo, true);
  const byPath = new Map(result.files.map(file => [file.path, file.status]));
  assert.equal(byPath.get('new.js'), 'R', 'a staged rename reports its new path');
  assert.equal(byPath.has('old.js'), false, 'the original path is not listed as its own entry');
  assert.equal(byPath.get('m.txt'), 'M');
  assert.equal(byPath.get(odd), '??', 'an untracked name with spaces and quotes stays raw');
  assert.equal(result.files.length, 3);
});

test('diff keeps accented names readable and one file lists only its own untracked entry', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'barkdown-git-diff-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const run = args => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
  run(['init', '-q']);
  run(['config', 'user.email', 'test@example.invalid']);
  run(['config', 'user.name', 'Test']);
  fs.writeFileSync(path.join(root, 'å.md'), 'one\n');
  run(['add', 'å.md']);
  run(['commit', '-q', '-m', 'base']);
  fs.writeFileSync(path.join(root, 'å.md'), 'two\n');
  for (const name of ['ø.md', 'a.md', 'b.md']) fs.writeFileSync(path.join(root, name), 'new\n');

  const all = await git.diff(root);
  const paths = all.files.map(file => file.path);
  assert.ok(paths.includes('å.md'), `an edited accented name stays as written: ${paths.join(', ')}`);
  assert.ok(paths.includes('ø.md'), `an untracked accented name stays as written: ${paths.join(', ')}`);

  const one = await git.diff(root, { path: 'a.md' });
  assert.deepEqual(one.untracked, ['a.md'], 'one file\'s diff lists only that untracked file');
});

test('a diff\'s final newline adds no blank context line to the last hunk', () => {
  const lines = git.parseDiff('diff --git a/a b/a\n@@ -1 +1 @@\n-x\n+y\n')[0].hunks[0].lines;
  assert.equal(lines.length, 2);
  assert.deepEqual(lines.map(line => line.kind), ['del', 'add']);
});
