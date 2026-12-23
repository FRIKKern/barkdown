// Project-file rules in plain node: a folder is never read or written as a file, an empty or
// missing search query finds nothing, and search skips hidden folders except .github.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { createRequire } from 'node:module';
import childProcess from 'node:child_process';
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

const folder = () => fs.mkdtempSync(path.join(root, 'write-')), only = (dir, names) => assert.deepEqual(fs.readdirSync(dir).sort(), names, 'nothing is left beside it');
// The disk fills up after the first half has been written.
function full(run) { const real = fs.writeFileSync; fs.writeFileSync = (file, text, ...rest) => { real(file, String(text).slice(0, Math.ceil(String(text).length / 2)), ...rest); throw Object.assign(new Error("ENOSPC: no space left on device, write '/a/full/path'"), { code: 'ENOSPC' }); }; try { return run(); } finally { fs.writeFileSync = real; } }
test('a disk that fills up half way leaves the file as it was, and says so without a path', () => {
  const dir = folder(), file = path.join(dir, 'a.js'); fs.writeFileSync(file, 'the old words'); const mtime = fs.statSync(file).mtimeMs;
  for (const at of [mtime, undefined]) { assert.throws(() => full(() => files.write(dir, 'a.js', 'the new words', at)), error => error.code === 'ENOSPC' && /disk is full, so a\.js was not saved/.test(error.message) && !error.message.includes('/a/full')); assert.equal(fs.readFileSync(file, 'utf8'), 'the old words'); assert.equal(fs.statSync(file).mtimeMs, mtime); }
  assert.throws(() => full(() => files.write(dir, 'new.js', 'words')), /was not saved/); only(dir, ['a.js']);
  const saved = files.write(dir, 'a.js', 'the new words', mtime); assert.equal(fs.readFileSync(file, 'utf8'), 'the new words'); assert.equal(saved.mtime, fs.statSync(file).mtimeMs); assert.ok(files.write(dir, 'a.js', 'again', saved.mtime).ok); only(dir, ['a.js']);
});
test('a file changed while the new one is written is not replaced', () => {
  const dir = folder(), file = path.join(dir, 'a.js'); fs.writeFileSync(file, 'old'); const mtime = fs.statSync(file).mtimeMs, real = fs.fsyncSync;
  fs.fsyncSync = fd => { real(fd); fs.writeFileSync(file, 'someone else'); fs.utimesSync(file, 5, 5); };
  let result; try { result = files.write(dir, 'a.js', 'mine', mtime); } finally { fs.fsyncSync = real; }
  assert.equal(result.conflict, true); assert.equal(result.text, 'someone else'); assert.equal(fs.readFileSync(file, 'utf8'), 'someone else'); only(dir, ['a.js']);
});
test('rights are kept, a link still points at its file, and a file that may not be written is not replaced', { skip: process.platform === 'win32' }, () => {
  const dir = folder(), file = path.join(dir, 'a.sh'); fs.writeFileSync(file, 'old'); fs.chmodSync(file, 0o640); fs.symlinkSync('a.sh', path.join(dir, 'link'));
  files.write(dir, 'link', 'new'); assert.equal(fs.readFileSync(file, 'utf8'), 'new'); assert.equal(fs.readlinkSync(path.join(dir, 'link')), 'a.sh'); assert.equal(fs.statSync(file).mode & 0o7777, 0o640);
  if (process.getuid() !== 0) { fs.chmodSync(file, 0o440); assert.throws(() => files.write(dir, 'a.sh', 'no'), /not allowed to write a\.sh/); assert.equal(fs.readFileSync(file, 'utf8'), 'new'); }
  only(dir, ['a.sh', 'link']);
});
test('Finder tags, other extended attributes and the access list stay with a file that is saved', { skip: process.platform !== 'darwin' }, () => {
  const dir = folder(), file = path.join(dir, 'a.js'), run = (...args) => childProcess.execFileSync(args[0], args.slice(1), { encoding: 'utf8' }); fs.writeFileSync(file, 'old');
  const tag = Buffer.from('<plist><array><string>Red</string></array></plist>').toString('hex'); run('/usr/bin/xattr', '-wx', 'com.apple.metadata:_kMDItemUserTags', tag, file); run('/usr/bin/xattr', '-w', 'no.barkdown.test', 'kept', file); run('/bin/chmod', '+a', 'everyone allow read', file);
  const about = () => [run('/usr/bin/xattr', '-px', 'com.apple.metadata:_kMDItemUserTags', file), run('/usr/bin/xattr', '-p', 'no.barkdown.test', file), run('/bin/ls', '-le', file).split('\n').slice(1).join('\n')], before = about(); assert.match(before[2], /everyone allow read/);
  let mtime = fs.statSync(file).mtimeMs; for (const text of ['new', 'newer']) mtime = files.write(dir, 'a.js', text, mtime).mtime; assert.equal(fs.readFileSync(file, 'utf8'), 'newer'); assert.deepEqual(about(), before); only(dir, ['a.js']);
});
test('a copy that cannot be made leaves the file as it was', { skip: process.platform !== 'darwin' }, () => {
  const dir = folder(), file = path.join(dir, 'a.js'); fs.writeFileSync(file, 'old'); fs.chmodSync(dir, 0o500);
  try { if (process.getuid() !== 0) { assert.throws(() => files.write(dir, 'a.js', 'new'), error => /not allowed to write a\.js or its folder/.test(error.message) && !error.message.includes(dir)); assert.equal(fs.readFileSync(file, 'utf8'), 'old'); only(dir, ['a.js']); } } finally { fs.chmodSync(dir, 0o700); }
});
test('a file left beside another by a crash stays on disk and out of the project list and the search', () => {
  const dir = folder(), left = '.barkdown-0f8fad5b-d9cb-469f-a165-70867728950e.tmp'; fs.writeFileSync(path.join(dir, left), 'needle'); fs.writeFileSync(path.join(dir, 'a.js'), 'needle'); fs.writeFileSync(path.join(dir, '.barkdown-notes.tmp'), 'mine');
  files.write(dir, 'a.js', 'needle two'); assert.deepEqual(files.tree(dir).children.map(entry => entry.name).sort(), ['.barkdown-notes.tmp', 'a.js']); assert.deepEqual(files.search(dir, 'needle').map(hit => hit.path), ['a.js']); assert.ok(fs.existsSync(path.join(dir, left)));
});
