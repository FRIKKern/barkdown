// A review base is a revision, never a git option: '--output=x' must be refused before git runs and must write no file.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const git = require('../main/git.js');

test('diff refuses a base that starts with a dash and writes no file', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'barkdown-git-base-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const run = args => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
  run(['init', '-q']);
  run(['config', 'user.email', 'test@example.invalid']);
  run(['config', 'user.name', 'Test']);
  fs.writeFileSync(path.join(root, 'a.txt'), 'one\n');
  run(['add', 'a.txt']);
  run(['commit', '-q', '-m', 'base']);
  fs.writeFileSync(path.join(root, 'a.txt'), 'two\n');

  await assert.rejects(git.diff(root, { base: '--output=x' }), error => error.code === 'invalid_base');
  assert.equal(fs.existsSync(path.join(root, 'x')), false, 'git must not have written the option target');

  const ok = await git.diff(root, { base: 'HEAD' });
  assert.equal(ok.files.length, 1, 'an ordinary base still diffs');
});
