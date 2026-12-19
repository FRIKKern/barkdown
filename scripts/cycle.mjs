import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { root, loadPlan } from './plan.mjs';
export function validateCycle(c, plan = loadPlan()) {
  const fail = message => { throw new Error('Cycle: ' + message); };
  if (c.version !== 1 || !/^C\d+$/.test(c.id) || !['planned','active','blocked','done'].includes(c.status)) fail('invalid identity/status');
  if (![...plan.stages,...plan.gates].some(s => s.id === c.stage)) fail('unknown parent stage');
  for (const key of ['goal','checkpoint','handoff','nextAction']) if (typeof c[key] !== 'string' || !c[key].trim()) fail('missing ' + key);
  // Date.parse rolls an impossible day over (2026-02-30 is 2 March), so the date must read back unchanged.
  const checkpoint = new Date(c.checkpoint + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(c.checkpoint) || Number.isNaN(checkpoint.getTime()) || checkpoint.toISOString().slice(0, 10) !== c.checkpoint) fail('invalid checkpoint date');
  for (const key of ['scope','acceptance','evidence']) if (!Array.isArray(c[key]) || c[key].some(v => typeof v !== 'string' || !v.trim()) || (key !== 'evidence' && !c[key].length)) fail('invalid ' + key);
  for (const key of ['truthReview','screenshotReview']) if (typeof c[key] !== 'string') fail('missing review field ' + key);
  // A reason is words: a number, list or other non-string says nothing about what blocks the cycle, and must be refused, not crash.
  if (c.status === 'blocked' && (typeof c.reason !== 'string' || !c.reason.trim())) fail('blocked without reason');
  if (c.status === 'done' && (!c.evidence.length || !c.truthReview.trim() || !c.screenshotReview.trim())) fail('done without evidence and reviews');
  const d = c.delivery;
  if (!d || !['implementing','validating','integrating','delivered'].includes(d.phase)) fail('missing/invalid delivery phase');
  if (typeof d.owner !== 'string' || !d.owner.trim()) fail('missing delivery owner');
  if (!Array.isArray(d.remaining) || d.remaining.some(v => typeof v !== 'string' || !v.trim())) fail('invalid delivery remaining work');
  if (d.phase !== 'delivered' && !d.remaining.length) fail('undelivered checkpoint without remaining work');
  if (d.phase === 'delivered' && d.remaining.length) fail('delivered checkpoint with remaining work');
  for (const entry of [c.handoff,...c.evidence]) {
    if (entry !== c.handoff && /^https:\/\//.test(entry)) continue;
    const file = path.resolve(root, entry.split('#')[0]);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) fail('missing/outside-repo record ' + entry);
  }
  return c;
}
export function loadCycle() { return validateCycle(JSON.parse(fs.readFileSync(path.join(root,'docs/cycle.json'),'utf8'))); }
export function printCycle() {
  const c = loadCycle();
  console.log(`Cycle ${c.id} [${c.status}] — ${c.goal}\nParent: ${c.stage}; checkpoint: ${c.checkpoint}\nHandoff: ${c.handoff}\nNext action: ${c.nextAction}`);
  console.log('Acceptance:');
  for (const item of c.acceptance) console.log('- ' + item);
  console.log('Delivery: ' + c.delivery.phase + '; owner: ' + c.delivery.owner);
  for (const item of c.delivery.remaining) console.log('- ' + item);
  if (['validating','integrating'].includes(c.delivery.phase)) console.log('Scope frozen: finish this checkpoint before dependent features. See docs/CYCLES.md#finish-before-expanding.');
  console.log('Tripwire plan: record affected boundaries, fast checks and ready-checkpoint proof in the handoff. Batch related code/README edits before captures. Rerun for changed inputs or unresolved failures; never bypass a gate. See docs/CYCLES.md#plan-the-tripwires-before-editing.');
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { printCycle(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
