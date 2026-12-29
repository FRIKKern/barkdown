import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { tempFolder } from './lib/temp-folder.mjs';

const runner = fileURLToPath(new URL('./parity.mjs', import.meta.url));
const shippedFloors = JSON.parse(fs.readFileSync(new URL('./parity-floors.json', import.meta.url), 'utf8')).floors;
// Fixture floors: every shipped row at 1 unless a case sets one, so the cases below test the evidence rules alone.
const noFloors = Object.fromEntries(Object.keys(shippedFloors).map(name => [name, 1]));
function fixture(floors = {}) {
  const root = tempFolder('bd-parity-runner-');
  fs.mkdirSync(path.join(root, 'tests'));
  fs.copyFileSync(runner, path.join(root, 'tests/parity.mjs'));
  fs.writeFileSync(path.join(root, 'tests/parity-floors.json'), JSON.stringify({ floors: { ...noFloors, ...floors } }));
  return root;
}
function run({ summary = '11/11 green', exit = 0, report, mocked, row = 'tables', raw, hang, floors } = {}) {
  const root = fixture(floors);
  const body = report ?? (summary === null ? {} : { summary });
  fs.writeFileSync(path.join(root, 'tests', row === 'paper' ? 'paper.live.mjs' : row === 'opaque' ? 'editor-opaque.live.mjs' : row === 'gaps' ? 'editor-gaps.live.mjs' : 'editor-tables.live.mjs'), `console.log(${JSON.stringify(raw ?? JSON.stringify(body, null, 1))}); process.exitCode=${exit};${hang ? 'setInterval(()=>{},1e3);' : ''}${hang === 'ignores SIGTERM' ? "process.on('SIGTERM',()=>{});" : ''}`);
  const args = [];
  if (mocked) {
    // Exercise actual runner with a platform-independent signal/spawn-result boundary.
    const shim = path.join(root, 'spawn.cjs');
    fs.writeFileSync(shim, `require('child_process').spawnSync=()=>(${JSON.stringify({ stdout: JSON.stringify(body), stderr: '', ...mocked })});require('module').syncBuiltinESMExports();`);
    args.push('--require', shim);
  }
  const env = { ...process.env }; delete env.PARITY_ROWS; delete env.GITHUB_STEP_SUMMARY; delete env.NODE_OPTIONS;
  if (hang) env.PARITY_ROW_TIMEOUT_MS = '500';
  const child = spawnSync(process.execPath, [...args, path.join(root, 'tests/parity.mjs'), row], { env, encoding: 'utf8' });
  const result = JSON.parse(fs.readFileSync(path.join(root, 'test-results/parity.json'), 'utf8'));
  return { child, result, root };
}

const cases = [
  ['normal pass', {}, true],
  ['green summary then cleanup exit 1', { exit: 1 }, false],
  ['green summary then signal', { mocked: { status: null, signal: 'SIGTERM' } }, false],
  ['signal overrides even zero status', { mocked: { status: 0, signal: 'SIGTERM' } }, false],
  ['timeout reported', { mocked: { status: null, signal: 'SIGTERM', error: { message: 'spawnSync ETIMEDOUT', code: 'ETIMEDOUT' } } }, false],
  ['hung row cut off', { hang: true }, false],
  ['hung row that ignores SIGTERM cut off', { hang: 'ignores SIGTERM' }, false],
  ['spawn error', { mocked: { status: null, error: { message: 'spawn failed', code: 'ENOENT' } } }, false],
  ['partial', { summary: '1/2 green' }, false],
  ['missing', { summary: null }, false],
  ['zero', { summary: '0/0 green' }, false],
  ['malformed trailing evidence', { summary: '11/11 garbage' }, false],
  ['overcount', { summary: '12/11 green' }, false],
  ['unsafe counts', { summary: '9007199254740993/9007199254740993 green' }, false],
  ['truncated JSON', { raw: '{"summary":"11/11 green"' }, false],
  ['log fragment is not a report', { raw: 'debug "summary":"11/11 green"' }, false],
  ['conflicting reports', { raw: '{"summary":"1/2 green"}\n{"summary":"2/2 green"}' }, false],
  ['duplicate reports ambiguous', { raw: '{"summary":"2/2 green"}\n{"summary":"2/2 green"}' }, false],
  ['gaps observation is not assertion', { row: 'gaps', report: { kindMismatch: null, log: [{ name: 'type', save: 'Saved · rev 2', doc: ['paragraph:hello'] }], errors: [] } }, false],
  ['paper structured checks', { row: 'paper', report: { results: [{ name: 'save', ok: true }] } }, true],
  ['paper failed check', { row: 'paper', report: { results: [{ name: 'save', ok: false }] } }, false],
  ['paper empty checks', { row: 'paper', report: { results: [] } }, false],
  ['paper malformed boolean', { row: 'paper', report: { results: [{ name: 'save', ok: 'true' }] } }, false],
  ['opaque compound pass', { row: 'opaque', summary: '3/3 note block types mount editable; 2/2 edits held by the server; 1/1 slash inserts land on the server; editor bundle from the server', report: { summary: '3/3 note block types mount editable; 2/2 edits held by the server; 1/1 slash inserts land on the server; editor bundle from the server', bundle: { pass: true } } }, true],
  ['opaque partial later group', { row: 'opaque', summary: '3/3 note block types mount editable; 1/2 edits held by the server; 1/1 slash inserts land on the server; editor bundle from the server' }, false],
  ['opaque false bundle', { row: 'opaque', report: { summary: '3/3 note block types mount editable; 2/2 edits held by the server; 1/1 slash inserts land on the server; editor bundle from the server', bundle: { pass: false } } }, false],
  ['opaque generic count omits required groups', { row: 'opaque' }, false],
  ['row at its floor', { floors: { tables: 11 } }, true],
  ['row above its floor', { summary: '12/12 green', floors: { tables: 11 } }, true],
  ['row weakened below its floor', { summary: '10/10 green', floors: { tables: 11 } }, false],
  ['paper weakened below its floor', { row: 'paper', report: { results: [{ name: 'save', ok: true }] }, floors: { paper: 2 } }, false],
  // opaque's floor counts its fixed edits and slash groups only; the server-sized mount group does not offset a lost one.
  ['opaque at its floor', { row: 'opaque', report: { summary: '22/22 note block types mount editable; 10/10 edits held by the server; 9/9 slash inserts land on the server; editor bundle from the server', bundle: { pass: true } }, floors: { opaque: 19 } }, true],
  ['opaque weakened below its floor', { row: 'opaque', report: { summary: '40/40 note block types mount editable; 10/10 edits held by the server; 8/8 slash inserts land on the server; editor bundle from the server', bundle: { pass: true } }, floors: { opaque: 19 } }, false],
];
for (const [name, options, green] of cases) test(name, () => {
  const { child, result, root } = run(options);
  assert.equal(child.status, green ? 0 : 1, `${name}: ${child.stdout}\n${child.stderr}\nfixture retained: ${root}`);
  assert.equal(result.rows[0].green, green);
  assert.equal(result.greens, green ? 1 : 0);
  if (options.mocked?.signal) assert.equal(result.rows[0].signal, options.mocked.signal);
  if (options.hang || options.mocked?.error?.code === 'ETIMEDOUT') {
    assert.match(result.rows[0].summary, /^timed out after \d+s; /);
    assert.equal(result.rows[0].timedOut, true);
    assert.match(fs.readFileSync(path.join(root, 'test-results/parity.md'), 'utf8'), /🔴 `tables` .*timed out/);
  }
  if (options.exit === 1) assert.match(result.rows[0].summary, /exit 1/);
  if (/weakened/.test(name)) {
    assert.match(result.rows[0].summary, /weakened: \d+ assertions, floor \d+$/);
    assert.match(fs.readFileSync(path.join(root, 'test-results/parity.md'), 'utf8'), /🔴 `\w+` .*weakened.* \| \d+ \| \d+s \|/);
  }
});

test('the shipped floors name exactly the runner\'s rows', () => {
  const child = spawnSync(process.execPath, [runner, '--check'], { encoding: 'utf8' });
  assert.equal(child.status, 0, child.stdout + child.stderr);
  assert.match(child.stdout, /^parity floors match \d+ rows$/m);
});

for (const [name, floors, message] of [
  ['a row without a floor stops the run', { tables: undefined }, /row tables has no floor/],
  ['a floor without a row stops the run', { dropped: 3 }, /floor dropped names no row/],
  ['a malformed floor stops the run', { tables: 0 }, /floor tables must be a positive integer/],
  ['a null floor outside NULL_FLOOR_ROWS stops the run', { tables: null }, /floor tables is null, but only rows in NULL_FLOOR_ROWS may have no floor/],
  ['opaque may not drop its floor either', { opaque: null }, /floor opaque is null/],
]) test(name, () => {
  const root = fixture(floors);
  const child = spawnSync(process.execPath, [path.join(root, 'tests/parity.mjs'), 'tables'], { encoding: 'utf8' });
  assert.equal(child.status, 2, child.stdout + child.stderr);
  assert.match(child.stderr, message);
  assert.equal(fs.existsSync(path.join(root, 'test-results/parity.json')), false, 'no row ran');
});
