// The stripped-core check (tests/ci/stripped-core.mjs): the repository's own files agree, and each
// way the check can fail does fail.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { SOURCE, WORKFLOW, barkdownPlugins, workflowPlugins, registered, judge } from './ci/stripped-core.mjs';

test('Barkdown runtime and the parity workflow boot the same plugins', () => {
  const ours = barkdownPlugins(fs.readFileSync(SOURCE, 'utf8'));
  assert.equal(ours, 'bulldocs,media');
  assert.equal(workflowPlugins(fs.readFileSync(WORKFLOW, 'utf8')), ours);
});

test('two runtime launches that ask for different plugins fail', () => {
  assert.throws(() => barkdownPlugins("BARKPARK_PLUGINS: 'bulldocs,media', x\nBARKPARK_PLUGINS: 'bulldocs,media,tasks'"), /different plugins/);
  assert.throws(() => barkdownPlugins('no list here'), /No BARKPARK_PLUGINS/);
});

test('a workflow with no list, or two lists, fails', () => {
  assert.throws(() => workflowPlugins('jobs: {}\n'), /No BARKPARK_PLUGINS/);
  assert.throws(() => workflowPlugins('  BARKPARK_PLUGINS: bulldocs,media\n  BARKPARK_PLUGINS: bulldocs\n'), /different plugins/);
  assert.equal(workflowPlugins("          BARKPARK_PLUGINS: 'bulldocs,media' # Barkdown's own\n"), 'bulldocs,media');
});

test('the registered list follows Barkpark EnvConfig: trimmed, media added, empty stays empty', () => {
  assert.deepEqual(registered('bulldocs, media'), ['bulldocs', 'media']);
  assert.deepEqual(registered('bulldocs'), ['bulldocs', 'media']);
  assert.deepEqual(registered(' , '), []);
  assert.deepEqual(registered(''), []);
});

test('a server with every plugin on, or no count at all, fails', () => {
  const expected = registered('bulldocs,media');
  assert.equal(judge({ capabilities: { plugins_enabled: 2 } }, expected), null);
  assert.match(judge({ capabilities: { plugins_enabled: 13 } }, expected), /runs 13 plugins/);
  assert.match(judge({ capabilities: {} }, expected), /no plugin count/);
  assert.match(judge({ capabilities: { plugins_enabled: null } }, expected), /no plugin count/);
  assert.match(judge(null, expected), /no plugin count/);
});
