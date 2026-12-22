// A desktop demo must already be a descendant of the Mini's foreground demo-route job.
// The watcher follows that PID. Never take a second lock or accept a caller's host label.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join } from 'node:path';

export const DEMO_HOST = 'mac-mini';
const MINI = 'db98299b-fcf7-4b9c-919c-94c34c583881';
const LOCK = '/tmp/fleet-visual.lock';
// Classify capture scripts on every host. Hosted CI still checks ordinary browser markers.
const DIRECT_CAPTURE = /(?:^|[/\\])(?:site-capture|site-social|app-icon|status-shots(?:-isolated)?|ui-shot|paper-shot)\.mjs$/i;
const wait = { status: 75, message: 'WAIT: Mac mini only. Run under ~/fleet-ops/demo-route on an available, unlocked Mini with existing permissions. No fallback.' };
const refused = { status: 1, message: 'REFUSED: Mac mini only. Never Air or Studio.' };

// GitHub's own runner, not one of ours. The runner program itself sets these on every job, and a self-hosted
// runner sets GITHUB_ACTIONS=true as well, so that one alone proves nothing: RUNNER_ENVIRONMENT tells the two
// apart. A missing or unexpected value is a no.
const RUNNER_OS = { darwin: 'macOS', linux: 'Linux', win32: 'Windows' };
export function isGitHubHosted(env = process.env, platform = process.platform) {
  return env.GITHUB_ACTIONS === 'true' && env.RUNNER_ENVIRONMENT === 'github-hosted' &&
    Object.hasOwn(RUNNER_OS, platform) && env.RUNNER_OS === RUNNER_OS[platform] && /^[1-9]\d*$/.test(env.GITHUB_RUN_ID ?? '');
}

// Dependencies are supplied only by offline tests. The actual launcher always uses the
// account's home (not HOME), fixed lock and fleet verifier, even with a custom environment.
export function demoDecision({ home = userInfo().homedir, platform = process.platform, lock = LOCK, verify = spawnSync, env = process.env } = {}) {
  let id;
  try {
    id = readFileSync(join(home, '.t3/userdata/environment-id'), 'ascii').trim();
  } catch (error) {
    // Only an absent identity on GitHub's own runner permits the ordinary marker check.
    // Any other Actions runner is one of ours and refuses. A missing lock or failed
    // verification on a known Mini must still wait.
    if (error.code === 'ENOENT' && env.GITHUB_ACTIONS === 'true') {
      return isGitHubHosted(env, platform) ? { status: 0, route: 'markers' } : refused;
    }
    return wait;
  }
  if (id !== MINI || platform !== 'darwin') return refused;
  try {
    const info = readFileSync(join(lock, 'info'), 'utf8');
    if (!/^owner=desktop-demo$/m.test(info) || !/^pid=[1-9]\d*$/m.test(info)) return wait;
    // Only the fleet gate can verify ancestry, the active session and read-only permission checks.
    const check = verify(join(home, 'fleet-ops/demo-route'), ['--check'], { timeout: 15000, stdio: 'ignore' });
    return check.status === 0 ? { status: 0, host: DEMO_HOST } : wait;
  } catch {
    return wait;
  }
}

export function requireDemo() {
  const result = demoDecision();
  if (result.status) {
    console.error(result.message);
    process.exit(result.status);
  }
  return result.host === DEMO_HOST;
}

// The task title never enters this decision. Inspect the actual script, including a
// renamed Electron driver. Pure CLI live scripts do not load the browser guard.
export function isDemoEntry(file = process.argv[1] ?? '') {
  if (DIRECT_CAPTURE.test(file) || /(?:\.live|(?:^|[/\\])visual-capture)\.mjs$/i.test(file)) return true;
  if (!/\.[cm]?js$/i.test(file)) return false;
  try {
    const source = readFileSync(file, 'utf8');
    return /\belectron\s*\.\s*launch\s*\(/i.test(source) ||
      /\bspawn(?:Sync)?\s*\(\s*require\(['"]electron['"]\)/.test(source);
  } catch {
    return false;
  }
}
