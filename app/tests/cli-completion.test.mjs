// `barkdown completion zsh|bash|fish` prints a script built from the command catalogue, with no app running.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { COMMANDS } = require('../shared/control-commands');
const cli = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), 'main', 'cli', 'barkdown.js');
// An empty user data folder: no pointer, so no app can answer.
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-completion-'));
const run = (...argv) => spawnSync(process.execPath, [cli, '--user-data', userData, ...argv], { encoding: 'utf8' });
const groups = [...new Set(COMMANDS.flatMap(command => [command.name, ...(command.aliases || [])]).map(name => name.split('.')[0]))];

test('completion zsh lists every group and chat send\'s --wait; completion pwsh exits 2', () => {
  const zsh = run('completion', 'zsh');
  assert.equal(zsh.status, 0, zsh.stderr);
  assert.match(zsh.stdout, /^#compdef barkdown\n/);
  const top = zsh.stdout.match(/elif \(\( CURRENT == 2 \)\); then\n\s+list=\(([^)]*)\)/)[1].split(' ');
  for (const group of groups) assert.ok(top.includes(group), `the first word offers ${group}`);
  assert.match(zsh.stdout, /'chat send'\) list=\([^)]*--wait[^)]*\)/);
  const pwsh = run('completion', 'pwsh');
  assert.equal(pwsh.status, 2);
  assert.match(pwsh.stderr, /zsh, bash or fish/);
});

test('bash and fish name every command and its flags, and a bare completion exits 2', () => {
  for (const shell of ['bash', 'fish']) {
    const { status, stdout } = run('completion', shell);
    assert.equal(status, 0, shell);
    for (const command of COMMANDS) {
      const key = command.name.includes('.') ? `'${command.name.replace('.', ' ')}'` : `'${command.name} '*`;
      assert.ok(stdout.includes(key), `${shell} completes the flags of ${command.name}`);
      for (const name of Object.keys(command.args)) assert.ok(stdout.includes('--' + name.replace(/[A-Z]/g, c => '-' + c.toLowerCase())), `${shell} offers --${name}`);
    }
  }
  assert.equal(run('completion').status, 2);
});
