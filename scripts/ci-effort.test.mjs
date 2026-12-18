import assert from 'node:assert/strict';
import test from 'node:test';
import { collect, summarize } from './ci-effort.mjs';
const t = s => `2026-09-24T00:00:${String(s).padStart(2,'0')}Z`;
const job = (status, conclusion, start, end) => ({status,conclusion,started_at:start,completed_at:end,steps:[]});
const runs = [
  {name:'Verify',headSha:'same',event:'push',databaseId:1,createdAt:t(0),jobs:[job('completed','success',t(5),t(15))]},
  {name:'Verify',headSha:'same',event:'pull_request',databaseId:2,createdAt:t(0),jobs:[job('completed','failure',t(6),t(26))]},
  {name:'Parity',headSha:'next',event:'pull_request',databaseId:3,createdAt:t(0),jobs:[job('completed','cancelled',t(1),t(31)),job('in_progress',null,t(20),null),job('queued',null,null,null),job('completed','skipped',null,null),job('completed','failure',t(20),t(10))]},
];
const s=summarize({capturedAt:t(40),runs});
assert.equal(s.workflows.Verify.finishedJobSeconds,30); // Includes failures; overlapping jobs aren't wall time.
assert.deepEqual(s.workflows.Verify.preJobDelaySeconds,[5,6]);
assert.equal(s.workflows.Parity.finishedJobSeconds,30);
assert.equal(s.workflows.Parity.cancelledJobSeconds,30);
assert.equal(s.workflows.Parity.unfinishedJobs,2);
assert.equal(s.workflows.Parity.observedUnfinishedSeconds,20);
assert.equal(s.workflows.Parity.jobsWithoutDuration,2);
assert.equal(s.pushAndPrCandidates.length,1);
assert.equal(s.pushAndPrCandidates[0].runs.length,2);
assert.deepEqual(summarize({capturedAt:t(40),runs:[]}).workflows,{});
console.log('CI effort: overlapping/failed/cancelled/unfinished/missing/negative timings and duplicate-event candidates passed.');

// Offline review must not mutate the retained input, even when output is mistyped.
const fs = await import('node:fs');
const os = await import('node:os');
const path = await import('node:path');
const { spawnSync } = await import('node:child_process');
const { fileURLToPath } = await import('node:url');
const folder=fs.mkdtempSync(path.join(os.tmpdir(),'barkdown-ci-effort-'));
const input=path.join(folder,'snapshot.json'), script=fileURLToPath(new URL('./ci-effort.mjs',import.meta.url));
const original=JSON.stringify({capturedAt:t(40),runs});
fs.writeFileSync(input,original);
const replay=spawnSync(process.execPath,[script,'--input',input],{encoding:'utf8'});
assert.equal(replay.status,0,replay.stderr);
assert.deepEqual(JSON.parse(replay.stdout),JSON.parse(JSON.stringify(s)));
const overwrite=spawnSync(process.execPath,[script,'--input',input,'--output',input],{encoding:'utf8'});
assert.equal(overwrite.status,1);
assert.match(overwrite.stderr,/output exists; snapshots are never overwritten/);
assert.equal(fs.readFileSync(input,'utf8'),original);
const liveOverwrite=spawnSync(process.execPath,[script,'--repo','a/b','--branch','main','--output',input],{encoding:'utf8',env:{...process.env,PATH:''}});
assert.equal(liveOverwrite.status,1);
assert.match(liveOverwrite.stderr,/output exists; snapshots are never overwritten/);
assert.equal(fs.readFileSync(input,'utf8'),original);
const invalid=spawnSync(process.execPath,[script,'--repo','FRIKKern/barkdown','--branch','main','--limit','999'],{encoding:'utf8'});
assert.equal(invalid.status,2); // A wrong call exits 2; collection, read and write failures exit 1.
assert.match(invalid.stderr,/limit/);
console.log('Offline replay, retained-snapshot overwrite refusal and bounded live input passed.');

test('workflow names cannot collide with object properties or another run identity', () => {
  const snapshot = { capturedAt: t(40), runs: [
    { ...runs[0], name: '__proto__' },
    { ...runs[1], name: 'constructor' },
    { ...runs[0], name: 'A:B', headSha: 'C' },
    { ...runs[1], name: 'A', headSha: 'B:C' },
  ] };
  const report = summarize(snapshot);
  assert.equal(Object.getPrototypeOf(report.workflows), Object.prototype);
  assert.equal(report.workflows.__proto__.finishedJobSeconds, 10);
  assert.equal(report.workflows.constructor.finishedJobSeconds, 20);
  assert.deepEqual(report.pushAndPrCandidates, []);
});

test('malformed offline snapshots leave no output and malformed flags exit as usage errors', () => {
  const bad = path.join(folder, 'invalid.json'), output = path.join(folder, 'would-be-written.json');
  for (const snapshot of [{ capturedAt: t(40), runs: [{ ...runs[0], jobs: [null] }] },
    { capturedAt: 'invalid', runs }, { capturedAt: t(40), runs: null }]) {
    fs.writeFileSync(bad, JSON.stringify(snapshot));
    const result = spawnSync(process.execPath, [script, '--input', bad, '--output', output], { encoding: 'utf8' });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /Invalid CI/);
    assert.equal(fs.existsSync(output), false);
  }
  for (const args of [['--input', '--output'], ['--repo', 'a/b', '--branch', 'main', '--limit', '0x10']]) {
    const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: { ...process.env, PATH: '' } });
    assert.equal(result.status, 2, result.stderr);
  }
});

test('CI collection refuses a malformed run list before requesting any jobs', async () => {
  for (const response of [{ runs: [] }, null, [{ databaseId: 1 }, { databaseId: '../invalid' }]]) {
    const calls = [];
    const request = async args => { calls.push(args); return response; };
    await assert.rejects(collect('a/b', 'main', 12, request), /Invalid CI run list/);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].slice(0, 2), ['run', 'list']);
  }
});

test('CI collection refuses malformed job envelopes and records and propagates command failures', async () => {
  const run = { ...runs[0], jobs: undefined };
  const request = response => async ([command]) => command === 'run' ? [run] : response;
  for (const response of [null, { total_count: 1, jobs: [] }]) {
    await assert.rejects(collect('a/b', 'main', 12, request(response)), /Incomplete jobs response/);
  }
  for (const invalidJob of [
    null,
    { status: '   ', steps: [] },
    { status: 'unknown', steps: [] },
    { status: 'completed', steps: {} },
    { status: 'completed', steps: [null] },
    { status: 'completed', steps: [{ name: 'test', status: '   ' }] },
    { status: 'completed', steps: [{ name: 'test', status: 'bad' }] },
  ]) {
    await assert.rejects(collect('a/b', 'main', 12, request({ total_count: 1, jobs: [invalidJob] })), /Invalid CI job or step/);
    assert.throws(() => summarize({ capturedAt: t(40), runs: [{ ...runs[0], jobs: [invalidJob] }] }), /Invalid CI run, job or step/);
  }
  const commandFailure = Error('gh exited with status 3');
  await assert.rejects(collect('a/b', 'main', 12, async ([command]) => {
    if (command === 'run') return [run];
    throw commandFailure;
  }), error => error === commandFailure);
  const snapshot = await collect('a/b', 'main', 12, request({ total_count: 1, jobs: runs[0].jobs }));
  assert.equal(summarize(snapshot).workflows.Verify.finishedJobSeconds, 10);
  assert.deepEqual((await collect('a/b', 'main', 12, async () => [])).runs, []);
});

test('a re-run measures pre-job delay from its latest attempt, not the original run creation', () => {
  const rerun = { name: 'Verify', headSha: 'rerun', event: 'push', databaseId: 4, attempt: 2,
    createdAt: t(0), startedAt: t(30), jobs: [job('completed', 'success', t(33), t(39))] };
  assert.deepEqual(summarize({ capturedAt: t(40), runs: [rerun] }).workflows.Verify.preJobDelaySeconds, [3]);
  // A retained snapshot from before startedAt was collected cannot place the attempt; leave it out.
  const { startedAt: _startedAt, ...older } = rerun;
  assert.deepEqual(summarize({ capturedAt: t(40), runs: [older] }).workflows.Verify.preJobDelaySeconds, []);
  // A first attempt still measures from creation.
  assert.deepEqual(summarize({ capturedAt: t(40), runs: [{ ...rerun, attempt: 1 }] }).workflows.Verify.preJobDelaySeconds, [33]);
});

test('CI collection asks for the latest attempt start time', async () => {
  const calls = [];
  await collect('a/b', 'main', 12, async args => { calls.push(args); return []; });
  assert.ok(calls[0].at(-1).split(',').includes('startedAt'));
});
