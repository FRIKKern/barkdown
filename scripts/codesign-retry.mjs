// codesign, with patience for Apple's timestamp service. A Developer ID signature carries a timestamp that codesign
// fetches while it signs, so a connection that drops for a moment fails the whole build: the nightly of 23 December
// stopped on its Intel disk image with "A timestamp was expected but was not found". notarize.mjs tries again after such
// a drop, and so does this. Any other answer is codesign's verdict and stands at once.
// electron-builder runs `codesign` by name, both for the application and the disk image, so build-mac-app.mjs puts the
// stand-in that codesignStandIn() writes first in its PATH.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const NO_TIMESTAMP = /A timestamp was expected but was not found|The timestamp service is not available/;
// Seconds before each new try: four tries in all, over a little more than three minutes.
const WAITS = [20, 60, 120];

function sign(args, { codesign, waits, note }) {
  const signing = args.some(arg => arg === '-s' || arg === '--sign' || arg.startsWith('--sign='));
  const name = path.basename(args.at(-1) || '');
  for (let attempt = 0; ; attempt++) {
    // A new try replaces whatever the failed one may have left behind.
    const again = attempt && !args.some(arg => arg === '-f' || arg === '--force') ? ['--force', ...args] : args;
    const result = spawnSync(codesign, again, { stdio: ['inherit', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
    const dropped = signing && !result.error && result.status !== 0 && NO_TIMESTAMP.test(String(result.stderr) + String(result.stdout));
    if (dropped && attempt < waits.length) {
      note(`codesign: no timestamp from Apple for ${name} (try ${attempt + 1} of ${waits.length + 1}); again in ${waits[attempt]} seconds`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, waits[attempt] * 1000);
      continue;
    }
    if (dropped) note(`codesign: no timestamp from Apple for ${name} after ${waits.length + 1} tries; giving up`);
    else if (attempt) note(result.status === 0 ? `codesign: ${name} signed on try ${attempt + 1}` : `codesign: ${name} failed on try ${attempt + 1} for another reason`);
    return result;
  }
}

// Writes an executable `codesign` in `dir`, an empty folder of the caller's own. electron-builder keeps what codesign
// prints to itself unless it fails, so each retry is also written to a file, which notes() reads for the build log.
export function codesignStandIn(dir, { codesign = '/usr/bin/codesign', waits = WAITS } = {}) {
  const settings = path.join(dir, 'codesign-retry.json'), log = path.join(dir, 'codesign-retry.log');
  fs.writeFileSync(settings, JSON.stringify({ codesign, waits, log }));
  const quote = text => `'${text.replaceAll("'", `'\\''`)}'`;
  fs.writeFileSync(path.join(dir, 'codesign'), `#!/bin/sh\nexec ${[process.execPath, fileURLToPath(import.meta.url), settings].map(quote).join(' ')} "$@"\n`, { mode: 0o755 });
  return { notes: () => fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trimEnd() : '' };
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [settings, ...args] = process.argv.slice(2), { codesign, waits, log } = JSON.parse(fs.readFileSync(settings, 'utf8'));
  const result = sign(args, { codesign, waits, note: line => { fs.appendFileSync(log, line + '\n'); process.stderr.write(line + '\n'); } });
  if (result.error) { process.stderr.write(`codesign: ${result.error.message}\n`); process.exitCode = 1; }
  else {
    process.stdout.write(result.stdout); process.stderr.write(result.stderr);
    process.exitCode = result.status ?? 1;
  }
}
