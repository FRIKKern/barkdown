// `npm test` in app/: the test chain. A new tests/<name>.test.mjs joins the chain by existing; nobody edits a list.
// Order: the screenshot record starts first (tests/lib/screenshot-count.mjs), then every tests/*.test.mjs by name
// (minus SKIP), then the journeys in LIVE in their written order, and tests/screenshot-count.test.mjs, which reads
// the record, last. Each file runs on its own, one after another; the first that fails stops the chain with its
// exit code, as the `&&` line it replaces did. A file that imports node:test runs as `node --test <file>`,
// any other as `node <file>`. `node tests/lib/test-chain.mjs --list` prints the steps without running them.
// Names are relative to app/ with forward slashes (as the chain names them, see tests/lib/screenshot-count.mjs);
// files are read through path.join, and node runs from app/, so the same names work on Windows.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export const FIRST = 'tests/lib/screenshot-count.mjs';
export const LAST = 'tests/screenshot-count.test.mjs';

// tests/*.test.mjs that `npm test` leaves out, each with where it runs instead.
export const SKIP = Object.freeze({
  'tests/host-profile.test.mjs': '`npm run hosts`: the pinned editor surface, with a 300-second timeout',
  'tests/package-resources.test.mjs': '`npm run test:package-resources`: reads a packaged build, which `npm test` does not make',
  'tests/paper-connection-ui.test.mjs': 'run by hand: an Electron journey over disposable HTTP fixtures',
  'tests/status-history.test.mjs': '`npm run test:capture-lifecycle`',
});

// Journeys and other scripts that are not *.test.mjs but run in the chain, in this order, after the unit files.
// A new one is added here by hand: most *.live.mjs files stay out of `npm test` on purpose.
export const LIVE = Object.freeze([
  'tests/profile-preparation.live.mjs',
  'tests/provider-discovery.live.mjs',
  'tests/assistant-owner.live.mjs',
  'tests/browser.live.mjs',
  'tests/agent-browser.live.mjs',
  'tests/chat-search.live.mjs',
  'tests/run.mjs',
  'tests/composer-history.live.mjs',
  'tests/sidechat-ui.live.mjs',
  'tests/paper-draft.live.mjs',
  'tests/workspace-preservation-ui.live.mjs',
  'tests/workspace-quit.live.mjs',
  'tests/quit-backend.live.mjs',
  'tests/quit-admission.live.mjs',
  'tests/goal-ui.live.mjs',
  'tests/goal-workspace.integration.mjs',
  'tests/profile-ui.live.mjs',
  'tests/profile-import-journal.live.mjs',
  'tests/profile-goals.live.mjs',
  'tests/chat-width.live.mjs',
  'tests/adoption-window.live.mjs',
  'tests/adoption-ui.live.mjs',
  'tests/profile-goals-recovery.live.mjs',
  'tests/boot-draft.live.mjs',
  'tests/credential-durability.live.mjs',
  'tests/chat-recovery.live.mjs',
  'tests/goal-coordinator.live.mjs',
  'tests/goal-coordinator-recovery.live.mjs',
  'tests/project-buffer-profile.live.mjs',
  'tests/terminal-ownership.live.mjs',
  'tests/original-history.live.mjs',
  'tests/sync-settings-locked.live.mjs',
  'tests/toast-narrow-layout.live.mjs',
]);

const onDisk = (dir, file) => path.join(dir, ...file.split('/'));

// Every tests/*.test.mjs under dir, by name (code-point order, the same on every machine), minus SKIP and LAST.
export function unitFiles(dir = appDir) {
  return fs.readdirSync(path.join(dir, 'tests'), { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.test.mjs'))
    .map(entry => `tests/${entry.name}`)
    .filter(file => file !== LAST && !(file in SKIP))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export const usesNodeTest = source => /['"]node:test['"]/.test(source);

// The chain's steps in run order, each as the arguments given to node.
export function chainSteps(dir = appDir) {
  const files = [FIRST, ...unitFiles(dir), ...LIVE, LAST];
  return files.map(file => {
    const asTest = file.endsWith('.test.mjs') && usesNodeTest(fs.readFileSync(onDisk(dir, file), 'utf8'));
    return asTest ? ['--test', file] : [file];
  });
}

// The files the chain runs, in order.
export const chainFiles = (dir = appDir) => chainSteps(dir).map(args => args.at(-1));

// Runs the steps one after another from dir; returns 0, or the exit code of the first step that fails.
export function runSteps(steps, dir = appDir) {
  for (const [index, args] of steps.entries()) {
    console.log(`\n> node ${args.join(' ')}   (${index + 1} of ${steps.length})`);
    const run = spawnSync(process.execPath, args, { cwd: dir, stdio: 'inherit' });
    if (run.error) throw run.error;
    if (run.status !== 0) {
      const how = run.status === null ? `signal ${run.signal}` : `exit ${run.status}`;
      console.error(`\ntest chain stopped at step ${index + 1} of ${steps.length}: node ${args.join(' ')} (${how})`);
      return run.status || 1;
    }
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const steps = chainSteps();
  if (process.argv.includes('--list')) for (const args of steps) console.log(`node ${args.join(' ')}`);
  else process.exitCode = runSteps(steps);
}
