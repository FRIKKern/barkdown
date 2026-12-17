// A desktop demo must already be a descendant of the Mini's foreground demo-route job.
// The watcher follows that PID. Never take a second lock or accept a caller's host label.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join } from 'node:path';

export const DEMO_HOST = 'mac-mini';
const MINI = 'db98299b-fcf7-4b9c-919c-94c34c583881';
const LOCK = '/tmp/fleet-visual.lock';
// These produce demo assets. visual-capture.mjs also runs as an ordinary hosted CI check.
const DIRECT_CAPTURE = /(?:^|[/\\])(?:site-capture|site-social|app-icon|status-shots(?:-isolated)?|ui-shot|paper-shot)\.mjs$/i;
const wait = { status: 75, message: 'WAIT: Mac mini only. Run under ~/fleet-ops/demo-route on an available, unlocked Mini with existing permissions. No fallback.' };
const refused = { status: 1, message: 'REFUSED: Mac mini only. Never Air or Studio.' };

// Dependencies are supplied only by offline tests. The actual launcher always uses the
// account's home (not HOME), fixed lock and fleet verifier, even with a custom environment.
export function demoDecision({ home = userInfo().homedir, platform = process.platform, lock = LOCK, verify = spawnSync } = {}) {
  let id;
  try {
    id = readFileSync(join(home, '.t3/userdata/environment-id'), 'ascii').trim();
  } catch (error) {
    // Only an absent identity on a hosted test runner permits the ordinary marker
    // check. A missing lock or failed verification on a known Mini must still wait.
    if (error.code === 'ENOENT' && process.env.GITHUB_ACTIONS === 'true' && !DIRECT_CAPTURE.test(process.argv[1] ?? '')) {
      return { status: 0, route: 'markers' };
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
