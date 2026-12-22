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

const roster = (...names) => ({ plugins: names.map((name) => ({ name, version: '0.1.0', capabilities: [] })) });

test('the plugins Barkdown asked for pass, with or without the one Barkpark adds itself', () => {
  const expected = registered('bulldocs,media');
  assert.equal(judge(roster('bulldocs', 'media'), expected), null);
  assert.equal(judge(roster('bulldocs', 'indx', 'media'), expected), null);
});

test('an unknown plugin fails by name, also when the count matches a server that passes', () => {
  const expected = registered('bulldocs,media');
  assert.match(judge(roster('bulldocs', 'media', 'tasks'), expected), /also runs tasks;/);
  assert.match(judge(roster('bulldocs', 'forms', 'indx', 'media', 'tasks'), expected), /also runs forms, tasks;/);
  assert.match(judge(roster('indx'), registered('')), /also runs indx;/);
});

test('a missing plugin, or a server that names none, fails', () => {
  const expected = registered('bulldocs,media');
  assert.match(judge(roster('indx', 'media'), expected), /does not run bulldocs;/);
  assert.match(judge(roster(), expected), /does not run bulldocs, media;/);
  for (const none of [null, {}, { plugins: null }, { plugins: [{}] }, { capabilities: { plugins_enabled: 2 } }]) assert.match(judge(none, expected), /does not name its plugins/);
});
