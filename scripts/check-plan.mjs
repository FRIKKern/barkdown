import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { loadPlan, nextStage, validatePlan, root } from './plan.mjs';
const plan = loadPlan();
const acceptance = fs.readFileSync(path.join(root, 'docs/ACCEPTANCE.md'), 'utf8');
const roadmap = fs.readFileSync(path.join(root, 'docs/PLAN.md'), 'utf8');
for (const stage of plan.stages) {
  assert.ok(acceptance.includes('## ' + stage.acceptance + ' —'), `Missing acceptance for ${stage.id}`);
  assert.ok(roadmap.includes('| ' + stage.id + ' |'), `Missing roadmap stage ${stage.id}`);
}
for (const gate of plan.gates) assert.ok(roadmap.includes(gate.id + ':'), `Missing roadmap gate ${gate.id}`);
for (const item of [...plan.stages, ...plan.gates]) for (const evidence of item.evidence) {
  if (/^https:\/\//.test(evidence)) continue;
  const file = path.resolve(root, evidence.split('#')[0]);
  assert.ok(file.startsWith(root + path.sep) && fs.existsSync(file), `Missing or outside-repo evidence: ${evidence}`);
}
// Selection must honor dependencies, preserve blocked gates, and not infer success from issue closure.
const fixture = {version:1,goal:'test',stages:[
  {id:'X',title:'first',status:'todo',dependsOn:[],issues:[],acceptance:'A1',evidence:[]},
  {id:'Y',title:'second',status:'todo',dependsOn:['X'],issues:[],acceptance:'A2',evidence:[]}
],gates:[{id:'G',title:'gate',status:'blocked',reason:'external',evidence:[]}]};
assert.equal(nextStage(fixture).id, 'X');
fixture.stages[0].status='blocked'; fixture.stages[0].reason='waiting'; assert.equal(nextStage(fixture), null);
fixture.stages[0].status='done'; assert.throws(() => validatePlan(fixture), /without evidence/);
fixture.stages[0].evidence=['proof']; assert.equal(nextStage(fixture).id,'Y');
fixture.stages[0].status='todo'; fixture.stages[0].dependsOn=['Y']; assert.throws(() => validatePlan(fixture), /cycle/);
console.log('Active roadmap: structure, dependencies, acceptance links, evidence and next-stage selection passed.');

// Standalone check refuses a stale roadmap without rewriting it.
execFileSync(process.execPath, [path.join(root, 'scripts/generate-roadmap.mjs'), root, path.join(root, 'docs/images/roadmap.svg'), '--check'], {stdio:'inherit'});
// A mistyped flag exits 2 and leaves the roadmap files untouched instead of regenerating them.
const roadmapFiles = ['docs/ROADMAP.md', 'docs/images/roadmap.svg'].map(file => path.join(root, file));
const roadmapBefore = roadmapFiles.map(file => fs.readFileSync(file));
const typo = spawnSync(process.execPath, [path.join(root, 'scripts/generate-roadmap.mjs'), '--chek'], {encoding:'utf8'});
assert.equal(typo.status, 2, `generate-roadmap.mjs must refuse an unknown flag: ${typo.stderr}`);
roadmapFiles.forEach((file, i) => assert.ok(fs.readFileSync(file).equals(roadmapBefore[i]), `Unknown flag rewrote ${path.relative(root, file)}`));

// Keep the compact illustration honest without adding another CI job.
const { summaries, validateSummaries } = await import('./generate-roadmap.mjs');
const exists = file => fs.existsSync(path.join(root, file));
validateSummaries(plan, summaries, exists);
assert.throws(() => validateSummaries(plan, summaries, () => false), /Missing evidence/);
const unfinished = structuredClone(summaries);
unfinished.P1.items[0][0] = 'todo';
assert.throws(() => validateSummaries(plan, unfinished, exists), /unfinished items/);
const changedStage = structuredClone(plan);
changedStage.stages.find(s => s.id === 'P3').status = 'active';
assert.throws(() => validateSummaries(changedStage, summaries, exists), /Review roadmap claims/);
console.log('Roadmap checks reject missing evidence, unfinished accepted stages and unreviewed status changes.');
