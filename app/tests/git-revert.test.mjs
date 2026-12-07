// revertFile is the assistant-change Undo: it goes back to the last commit, not the staged copy,
// so work staged before the edit is discarded too, as the confirm dialog says.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const git = require('../main/git.js');

function repo(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'barkdown-git-revert-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const run = args => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  run(['init', '-q']);
  run(['config', 'user.email', 'test@example.invalid']);
  run(['config', 'user.name', 'Test']);
  // Windows runners default core.autocrlf on, which would check the file out as 'committed\r\n'.
  run(['config', 'core.autocrlf', 'false']);
  fs.writeFileSync(path.join(root, 'a.md'), 'committed\n');
  run(['add', 'a.md']);
  run(['commit', '-q', '-m', 'base']);
  return { root, run };
}

test('revertFile brings back the committed bytes of a staged change and leaves the index clean', async t => {
  const { root, run } = repo(t);
  fs.writeFileSync(path.join(root, 'a.md'), 'staged before the edit\n');
  run(['add', 'a.md']);
  fs.writeFileSync(path.join(root, 'a.md'), 'assistant edit\n');

  const result = await git.revertFile(root, 'a.md');
  assert.deepEqual(result, { path: 'a.md', action: 'restored' });
  assert.equal(fs.readFileSync(path.join(root, 'a.md'), 'utf8'), 'committed\n', 'the last commit comes back, not the staged copy');
  assert.equal(run(['status', '--porcelain']), '', 'nothing stays staged or modified');
});

test('revertFile unstages and removes a staged file that was never committed', async t => {
  const { root, run } = repo(t);
  fs.writeFileSync(path.join(root, 'new.md'), 'staged new file\n');
  run(['add', 'new.md']);
  fs.writeFileSync(path.join(root, 'new.md'), 'assistant edit\n');

  const result = await git.revertFile(root, 'new.md');
  assert.deepEqual(result, { path: 'new.md', action: 'removed' });
  assert.equal(fs.existsSync(path.join(root, 'new.md')), false, 'the new file is gone');
  assert.equal(run(['ls-files', '--', 'new.md']), '', 'the new file is no longer in the index');
  assert.equal(run(['status', '--porcelain']), '', 'the repository is back to the last commit');
});

test('revertFile restores a file whose name starts with two dots and still refuses a parent path', async t => {
  const { root, run } = repo(t);
  fs.writeFileSync(path.join(root, '..notes.md'), 'committed notes\n');
  run(['add', '..notes.md']);
  run(['commit', '-q', '-m', 'notes']);
  fs.writeFileSync(path.join(root, '..notes.md'), 'assistant edit\n');

  const result = await git.revertFile(root, '..notes.md');
  assert.deepEqual(result, { path: '..notes.md', action: 'restored' });
  assert.equal(fs.readFileSync(path.join(root, '..notes.md'), 'utf8'), 'committed notes\n');
  await assert.rejects(git.revertFile(root, '../x'), { code: 'outside_folder' });
});
