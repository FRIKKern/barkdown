// Project-file rules in plain node: a folder is never read or written as a file, an empty or
// missing search query finds nothing, and search skips hidden folders except .github.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { createRequire } from 'node:module';
import { tempFolder } from './lib/temp-folder.mjs';
const require = createRequire(import.meta.url);
const files = require('../main/files');

const root = tempFolder('bd-files-');
fs.mkdirSync(path.join(root, 'notes'));
fs.writeFileSync(path.join(root, 'notes', 'keep.md'), 'unchanged\n');
fs.writeFileSync(path.join(root, 'readme.md'), 'plain text\n');
fs.mkdirSync(path.join(root, '.venv'));
fs.writeFileSync(path.join(root, '.venv', 'site.py'), 'needle in venv\n');
fs.mkdirSync(path.join(root, '.github'));
fs.writeFileSync(path.join(root, '.github', 'ci.yml'), 'needle in workflow\n');
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('reading a folder says it is a folder', () => {
  assert.throws(() => files.read(root, 'notes'), { message: 'notes is a folder, not a file' });
});

test('writing onto a folder says it is a folder and leaves it intact', () => {
  assert.throws(() => files.write(root, 'notes', 'text'), { message: 'notes is a folder, not a file' });
  assert.throws(() => files.write(root, 'notes', 'text', Date.now()), { message: 'notes is a folder, not a file' });
  assert.ok(fs.statSync(path.join(root, 'notes')).isDirectory());
  assert.equal(fs.readFileSync(path.join(root, 'notes', 'keep.md'), 'utf8'), 'unchanged\n');
});

// Windows reports a path through a file as ENOENT, not ENOTDIR, so the plain message is POSIX-only.
test('a path running through a file says so instead of ENOTDIR', { skip: process.platform === 'win32' }, () => {
  const throughFile = { message: /runs through a file/ };
  assert.throws(() => files.read(root, 'readme.md/x'), throughFile);
  assert.throws(() => files.write(root, 'readme.md/x', 'y'), throughFile);
  for (const attempt of [() => files.read(root, 'readme.md/x'), () => files.write(root, 'readme.md/x', 'y')]) {
    assert.throws(attempt, error => !error.message.includes('ENOTDIR'));
  }
  assert.equal(fs.readFileSync(path.join(root, 'readme.md'), 'utf8'), 'plain text\n');
});

test('an empty or missing search query finds nothing', () => {
  assert.deepEqual(files.search(root, ''), []);
  assert.deepEqual(files.search(root, undefined), []);
});

test('search skips hidden folders but keeps .github', () => {
  const hits = files.search(root, 'needle').map(hit => hit.path);
  assert.deepEqual(hits, ['.github/ci.yml']);
});

test('search in a missing working folder says the folder is gone', () => {
  const gone = path.join(root, 'gone');
  assert.throws(() => files.search(gone, 'x'), { message: 'Working folder is not a directory: ' + gone });
  assert.throws(() => files.search(gone, 'x'), error => !error.message.includes('ENOENT'));
});
