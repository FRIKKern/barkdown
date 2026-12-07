// Run several live tours against one disposable runtime: the isolated harness starts the
// runtime once and hands this runner its environment. Usage:
//   node tests/status-shots-isolated.mjs tests/run-isolated-chain.mjs tests/a.live.mjs tests/b.live.mjs
// Tours that own the dataset (the migration comparison, selection, switch and sealed-comparison
// rehearsals, and anything publishing a fixed slug) need a fresh runtime each: run those through
// the harness one at a time. Every tour runs to its end; the summary names each verdict and the runner exits non-zero
// if any tour failed. Output of failed tours is kept under test-results/isolated-chain/.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
if (process.env.BARKDOWN_SHOTS_ISOLATED !== '1') throw new Error('Run through tests/status-shots-isolated.mjs');
const tours = process.argv.slice(2);
if (!tours.length) throw new Error('Name at least one tour');
const out = path.resolve('test-results/isolated-chain', new Date().toISOString().replace(/[:.]/g, '-'));
fs.mkdirSync(out, { recursive: true });
const verdicts = [];
for (const tour of tours) {
  const started = Date.now();
  const result = spawnSync(process.execPath, [tour], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: process.env, timeout: 15 * 60 * 1000 });
  const seconds = Math.round((Date.now() - started) / 1000), ok = result.status === 0;
  const skipped = /^SKIP /m.test(result.stdout || '');
  // spawnSync reports the 15-minute kill as error ETIMEDOUT with signal SIGTERM and status null.
  const timedOut = result.error?.code === 'ETIMEDOUT';
  const reason = ok ? null : timedOut ? 'timed out after 15 min' : result.error ? `spawn error: ${result.error.message}` : result.signal ? `killed by ${result.signal}` : `exit ${result.status}`;
  verdicts.push({ tour, ok, seconds, skipped, status: result.status, signal: result.signal || null, error: result.error ? (result.error.code || result.error.message) : null, timedOut, reason });
  if (!ok) fs.writeFileSync(path.join(out, path.basename(tour, '.mjs') + '.log'), `--- ${reason} (status ${result.status}, signal ${result.signal || 'none'}${result.error ? `, error ${result.error.message}` : ''}) ---\n` + (result.stdout || '') + '\n--- stderr ---\n' + (result.stderr || ''));
  console.log(`${ok ? (skipped ? 'skip' : 'ok  ') : 'FAIL'} ${String(seconds).padStart(4)}s ${tour}${ok ? '' : ` (${reason})`}`);
}
fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify({ host: process.platform, upstream: process.env.BARKDOWN_SHOTS_BP_COMMIT, source: process.env.BARKDOWN_SHOTS_HOST_COMMIT, verdicts }, null, 2) + '\n');
const failed = verdicts.filter(v => !v.ok);
console.log(`${verdicts.length - failed.length}/${verdicts.length} tours passed; details in ${out}`);
process.exit(failed.length ? 1 : 0);
