import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);
const duration = (start, end) => {
  if (typeof start !== 'string' || typeof end !== 'string') return null;
  const value = (Date.parse(end) - Date.parse(start)) / 1000;
  return Number.isFinite(value) && value >= 0 ? value : null;
};
const STATUSES = new Set(['queued', 'in_progress', 'completed', 'waiting', 'requested', 'pending']);
const validStatus = value => typeof value === 'string' && STATUSES.has(value);
const namedRecord = row => row && typeof row.name === 'string' && row.name.trim();
const validJob = job => job && validStatus(job.status) &&
  (job.steps == null || (Array.isArray(job.steps) && job.steps.every(step =>
    namedRecord(step) && validStatus(step.status))));

export function summarize(snapshot) {
  if (typeof snapshot?.capturedAt !== 'string' || !Number.isFinite(Date.parse(snapshot.capturedAt)) ||
      !Array.isArray(snapshot.runs)) throw Error('Invalid CI snapshot');
  const workflows = new Map(), groups = new Map(), steps = new Map();
  for (const run of snapshot.runs) {
    if (!namedRecord(run) || typeof run.headSha !== 'string' || !run.headSha || !Array.isArray(run.jobs) ||
        !run.jobs.every(validJob)) throw Error('Invalid CI run, job or step');
    if (!workflows.has(run.name)) workflows.set(run.name, { runs: 0, finishedJobSeconds: 0, cancelledJobSeconds: 0, jobsWithoutDuration: 0, unfinishedJobs: 0, observedUnfinishedSeconds: 0, preJobDelaySeconds: [] });
    const row = workflows.get(run.name);
    row.runs++;
    const starts = run.jobs.map(j => j.started_at).filter(v => typeof v === 'string' && Number.isFinite(Date.parse(v))).sort((a,b) => Date.parse(a)-Date.parse(b));
    // A re-run keeps the run's original createdAt, while filter=latest returns the new attempt's jobs.
    // Measuring from createdAt would count the earlier attempts and the wait before the re-run as delay.
    const delay = duration(run.attempt > 1 ? run.startedAt : run.createdAt, starts[0]);
    if (delay !== null) row.preJobDelaySeconds.push(delay);
    for (const job of run.jobs) {
      if (job.status !== 'completed') {
        row.unfinishedJobs++;
        row.observedUnfinishedSeconds += duration(job.started_at, snapshot.capturedAt) ?? 0;
        continue;
      }
      const seconds = duration(job.started_at, job.completed_at);
      if (seconds === null) row.jobsWithoutDuration++;
      else {
        row.finishedJobSeconds += seconds;
        if (job.conclusion === 'cancelled') row.cancelledJobSeconds += seconds;
      }
      for (const step of job.steps ?? []) {
        if (step.status !== 'completed' || step.conclusion === 'skipped') continue;
        const elapsed = duration(step.started_at, step.completed_at);
        if (elapsed !== null) {
          const key = JSON.stringify([run.name, step.name]);
          if (!steps.has(key)) steps.set(key, { name: run.name + ': ' + step.name, seconds: 0 });
          steps.get(key).seconds += elapsed;
        }
      }
    }
    const key = JSON.stringify([run.name, run.headSha]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(run);
  }
  return { capturedAt: snapshot.capturedAt, workflows: Object.fromEntries(workflows),
    pushAndPrCandidates: [...groups.values()].filter(g => g.some(r => r.event === 'push') && g.some(r => r.event === 'pull_request')).map(g => ({ workflow: g[0].name, head: g[0].headSha, runs: g.map(r => ({ id: r.databaseId, event: r.event, url: r.url })) })),
    longestAggregateSteps: [...steps.values()].sort((a,b) => b.seconds-a.seconds).slice(0, 10),
    limits: ['Job elapsed time includes setup and teardown; it is not CPU time, billed cost or agent idle time.', 'Parallel job durations are summed, not added to delivery latency.', 'Pre-job delay includes scheduling/setup latency, not a measured queue-only interval; a re-run is measured from its latest attempt start, or omitted without one.', 'Cancelled time and same-head push/PR pairs are investigation candidates, not automatically wasted or equivalent proof.', 'Unfinished jobs are censored observations, not zero-duration successes; missing timestamps are counted separately.', 'Bounded recent-run sample; latest attempt jobs only. No CI result is reused or changed.'] };
}

async function gh(args) { return JSON.parse((await exec('gh', args, { maxBuffer: 8 * 1024 * 1024 })).stdout); }
export async function collect(repo, branch, limit, request = gh) {
  const runs = await request(['run','list','--repo',repo,'--branch',branch,'--limit',String(limit),'--json','databaseId,name,event,status,conclusion,headSha,createdAt,startedAt,url,attempt']);
  if (!Array.isArray(runs) || runs.some(run => !Number.isSafeInteger(run?.databaseId) || run.databaseId < 1)) {
    throw Error('Invalid CI run list');
  }
  let index = 0;
  await Promise.all(Array.from({ length: Math.min(3, runs.length) }, async () => {
    while (index < runs.length) {
      const run = runs[index++];
      const data = await request(['api',`repos/${repo}/actions/runs/${run.databaseId}/jobs?filter=latest&per_page=100`]);
      if (!Array.isArray(data?.jobs) || data.total_count !== data.jobs.length) throw Error('Incomplete jobs response; reduce scope or add pagination before reporting costs');
      if (!data.jobs.every(validJob)) throw Error('Invalid CI job or step');
      run.jobs = data.jobs.map(j => ({ name:j.name, status:j.status, conclusion:j.conclusion, started_at:j.started_at, completed_at:j.completed_at, steps:(j.steps ?? []).map(s => ({ name:s.name, status:s.status, conclusion:s.conclusion, started_at:s.started_at, completed_at:s.completed_at })) }));
    }
  }));
  return { capturedAt:new Date().toISOString(), repo, branch, runs };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // A wrong call exits 2; a failed collection, read or write exits 1.
  const usage = message => Object.assign(new Error(message), { code: 'usage' });
  try {
    const args = process.argv.slice(2), values = {};
    for (let i=0;i<args.length;i+=2) {
      if (!['--input','--repo','--branch','--limit','--output'].includes(args[i]) || !args[i+1] ||
          args[i+1].startsWith('--') || values[args[i]] !== undefined) throw usage('Use --input snapshot.json, or --repo owner/repo --branch branch [--limit 12]; optional --output snapshot.json');
      values[args[i]] = args[i+1];
    }
    if (values['--output'] && fs.existsSync(values['--output'])) throw new Error('output exists; snapshots are never overwritten');
    let snapshot;
    if (values['--input']) {
      if (values['--repo'] || values['--branch'] || values['--limit']) throw usage('Offline input and live collection are separate modes');
      snapshot=JSON.parse(fs.readFileSync(values['--input'],'utf8'));
    } else {
      const limit=values['--limit'] ?? '12';
      if (!/^[\w.-]+\/[\w.-]+$/.test(values['--repo'] ?? '') || !values['--branch'] || !/^(?:[1-9]|[12]\d|30)$/.test(limit)) throw usage('Provide --repo owner/repo --branch branch; limit must be 1–30');
      snapshot=await collect(values['--repo'],values['--branch'],Number(limit));
    }
    const summary=summarize(snapshot);
    if (values['--output']) fs.writeFileSync(values['--output'],JSON.stringify(snapshot,null,2)+'\n',{flag:'wx'});
    console.log(JSON.stringify(summary,null,2));
  } catch(error) { console.error(error.message); process.exitCode = error.code === 'usage' ? 2 : 1; }
}
