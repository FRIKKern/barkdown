// scripts/codesign-retry.mjs against a stand-in codesign, found by name in PATH as electron-builder finds it: a missing
// timestamp is tried again, every other failure stands at once. No signing, no network, no Apple.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { after, test } from 'node:test';
import { codesignStandIn } from './codesign-retry.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), "barkdown codesign's "));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const image = path.join(root, 'Barkdown 1.dmg');
const NO_TIMESTAMP = `${image}: A timestamp was expected but was not found.\n`;

// `answers`: what the real codesign says, one per call: '' signs, anything else is its error.
function fixture(answers, waits = [0, 0, 0]) {
  const dir = fs.mkdtempSync(path.join(root, 'case-')), state = path.join(dir, 'state.json'), real = path.join(dir, 'real-codesign');
  fs.writeFileSync(state, JSON.stringify({ answers, calls: [] }));
  fs.writeFileSync(real, `#!${process.execPath}
const fs = require('fs'), file = ${JSON.stringify(state)}, state = JSON.parse(fs.readFileSync(file, 'utf8'));
state.calls.push(process.argv.slice(2)); const answer = state.answers.shift(); fs.writeFileSync(file, JSON.stringify(state));
process.stdout.write('out'); process.stderr.write(answer || 'signed app bundle\\n'); process.exitCode = answer ? 3 : 0;
`, { mode: 0o755 });
  const bin = path.join(dir, 'bin'); fs.mkdirSync(bin);
  const standIn = codesignStandIn(bin, { codesign: real, waits });
  const run = (...args) => spawnSync('codesign', args, { encoding: 'utf8', env: { ...process.env, PATH: bin + path.delimiter + process.env.PATH } });
  return { run, notes: standIn.notes, calls: () => JSON.parse(fs.readFileSync(state, 'utf8')).calls };
}

test('a timestamp missing twice is asked for again, and the log says so', () => {
  const f = fixture([NO_TIMESTAMP, NO_TIMESTAMP, '']), result = f.run('--sign', 'ABC', image);
  assert.equal(result.status, 0, result.stderr); assert.equal(result.stdout, 'out');
  assert.deepEqual(f.calls(), [['--sign', 'ABC', image], ['--force', '--sign', 'ABC', image], ['--force', '--sign', 'ABC', image]]);
  assert.deepEqual(f.notes().split('\n'), [
    'codesign: no timestamp from Apple for Barkdown 1.dmg (try 1 of 4); again in 0 seconds',
    'codesign: no timestamp from Apple for Barkdown 1.dmg (try 2 of 4); again in 0 seconds',
    'codesign: Barkdown 1.dmg signed on try 3']);
});

test('the other wording of a lost timestamp service is tried again too', () => {
  const f = fixture([`${image}: The timestamp service is not available.\n`, '']);
  assert.equal(f.run('--force', '--sign', 'ABC', '--timestamp', image).status, 0);
  assert.deepEqual(f.calls(), Array(2).fill(['--force', '--sign', 'ABC', '--timestamp', image]), 'the same command, with --force only once');
});

test('a real signing failure stops at once, with codesign\'s own words and exit code', () => {
  for (const why of ['ABC: no identity found\n', `${image}: errSecInternalComponent\n`, `${image}: timestamps differ by 190 seconds - check your system clock\n`]) {
    const f = fixture([why, '']), result = f.run('--sign', 'ABC', image);
    assert.equal(result.status, 3); assert.equal(result.stderr, why); assert.equal(f.calls().length, 1); assert.equal(f.notes(), '');
  }
  const later = fixture([NO_TIMESTAMP, 'ABC: no identity found\n', '']);
  assert.equal(later.run('--sign', 'ABC', image).status, 3); assert.equal(later.calls().length, 2);
  assert.match(later.notes(), /failed on try 2 for another reason$/);
});

test('it gives up after the last try, and codesign\'s failure stands', () => {
  const f = fixture(Array(9).fill(NO_TIMESTAMP)), result = f.run('--sign', 'ABC', image);
  assert.equal(result.status, 3); assert.equal(f.calls().length, 4);
  assert.ok(result.stderr.endsWith(NO_TIMESTAMP)); assert.match(f.notes(), /after 4 tries; giving up$/);
});

test('it waits between tries', () => {
  const f = fixture([NO_TIMESTAMP, ''], [0.3]), started = performance.now();
  assert.equal(f.run('--sign', 'ABC', image).status, 0);
  assert.ok(performance.now() - started >= 300);
});

test('a check of a signature passes through once', () => {
  const f = fixture([NO_TIMESTAMP]);
  assert.equal(f.run('--verify', '--deep', image).status, 3);
  assert.deepEqual(f.calls(), [['--verify', '--deep', image]]);
});
