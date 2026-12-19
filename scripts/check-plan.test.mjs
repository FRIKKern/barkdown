import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { checkEvidenceLink, checkPlanRecords } from './check-plan.mjs';
import { validatePlan } from './plan.mjs';
import { migrationProgress, renderRoadmap, summaries as roadmapSummaries, validateSummaries } from './generate-roadmap.mjs';

test('plan evidence must resolve to an owned file or a valid HTTPS link', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'barkdown-plan-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, 'repo'), outside = path.join(tmp, 'outside');
  fs.mkdirSync(root); fs.mkdirSync(outside);
  fs.writeFileSync(path.join(root, 'proof.md'), 'fixture');
  fs.writeFileSync(path.join(outside, 'proof.md'), 'outside fixture');
  fs.symlinkSync(outside, path.join(root, 'alias'), 'junction');
  assert.doesNotThrow(() => checkEvidenceLink(root, 'proof.md#result'));
  assert.doesNotThrow(() => checkEvidenceLink(root, 'https://example.invalid/proof'));
  for (const entry of ['.', '../outside/proof.md', 'absent.md', 'alias/proof.md', '/proof.md', 'a\\..\\proof.md']) {
    assert.throws(() => checkEvidenceLink(root, entry), /evidence/);
  }
  for (const link of ['https://', 'https://fixture@example.invalid/proof', 'https://example.invalid/space here']) {
    assert.throws(() => checkEvidenceLink(root, link), /Invalid HTTPS evidence link/);
  }
  assert.throws(() => checkEvidenceLink(root, 'alias'), /linked evidence/);
  fs.mkdirSync(path.join(root, 'directory'));
  assert.throws(() => checkEvidenceLink(root, 'directory'), /Evidence is not a file/);
});

test('plan evidence must name each folder and file with its exact spelling', t => {
  // A case-insensitive disk (macOS, Windows) opens docs/Proof.md for docs/proof.md; GitHub's link to it does not.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'barkdown-plan-case-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'Docs'));
  fs.writeFileSync(path.join(root, 'Docs', 'Proof.md'), 'fixture');
  assert.doesNotThrow(() => checkEvidenceLink(root, 'Docs/Proof.md#result'));
  for (const entry of ['Docs/proof.md', 'docs/Proof.md', 'DOCS/PROOF.MD#result']) {
    assert.throws(() => checkEvidenceLink(root, entry), /Missing or linked evidence/, entry);
  }
  // A file in the middle of the path is not a folder: refused as evidence, not a raw ENOTDIR.
  assert.throws(() => checkEvidenceLink(root, 'Docs/Proof.md/inner.md'), /Missing or linked evidence/);
});

test('plan checks require stage headings and roadmap rows at the start of a line', () => {
  const plan = { stages: [{ id: 'P1', acceptance: 'A1', evidence: [] }], gates: [{ id: 'G1', evidence: [] }] };
  const acceptance = '## A1 — Fixture', roadmap = '| P1 | First |\n| G1: gate | state |';
  assert.doesNotThrow(() => checkPlanRecords(plan, acceptance, roadmap));
  assert.throws(() => checkPlanRecords(plan, 'Example: ' + acceptance, roadmap), /Missing acceptance/);
  assert.throws(() => checkPlanRecords(plan, acceptance, 'Example: ' + roadmap), /Missing roadmap stage/);
  assert.throws(() => checkPlanRecords(plan, acceptance, '| P1 | G1: mentioned only here |'), /Missing roadmap gate/);
});

test('roadmap item evidence may link a section of an existing file', () => {
  const stages = ['P1', 'P2', 'P3', 'P4', 'P5'].map((id, i) => ({ id, status: 'todo', acceptance: 'A' + (i + 1) }));
  const items = evidence => [['done', 'Linked', evidence], ...Array.from({ length: 4 }, () => ['todo', 'Later'])];
  const summaries = evidence => Object.fromEntries(stages.map(s => [s.id, { reviewedStageStatus: 'todo', items: items(evidence) }]));
  const files = new Set(['docs/RELEASE.md', ...migrationProgress.map(item => item.evidence.split('#')[0])]);
  const exists = file => files.has(file);
  const plan = { stages };
  assert.doesNotThrow(() => validateSummaries(plan, summaries('docs/RELEASE.md'), exists));
  assert.doesNotThrow(() => validateSummaries(plan, summaries('docs/RELEASE.md#the-schedule'), exists));
  assert.throws(() => validateSummaries(plan, summaries('docs/ABSENT.md#the-schedule'), exists), /Missing evidence for Linked/);
  const existsWithRoot = file => file === '' || files.has(file);
  assert.throws(() => validateSummaries(plan, summaries('#the-schedule'), existsWithRoot), /Missing evidence for Linked/);
});

test('a blocked stage or gate needs a reason with words in it', () => {
  const plan = reason => ({ version: 1, goal: 'fixture', gates: [],
    stages: [{ id: 'X', title: 'first', status: 'blocked', reason, dependsOn: [], issues: [], acceptance: 'A1', evidence: [] }] });
  assert.doesNotThrow(() => validatePlan(plan('waiting for a signing identity')));
  for (const reason of [undefined, '', '   ', '\n\t', true, 1, ['waiting']]) {
    assert.throws(() => validatePlan(plan(reason)), /X is blocked without a reason/, JSON.stringify(reason));
  }
});

test('roadmap migration evidence outside docs/ links up from docs/ROADMAP.md, as stage rows do', t => {
  const saved = migrationProgress.map(item => item.evidence);
  t.after(() => migrationProgress.forEach((item, i) => { item.evidence = saved[i]; }));
  migrationProgress[0].evidence = 'app/tests/sync-run.test.mjs';
  migrationProgress[1].evidence = 'docs/cycles/C074-original-history.md#result';
  const plan = { stages: Object.entries(roadmapSummaries).map(([id, s]) => ({ id, status: s.reviewedStageStatus, acceptance: 'A' + id.slice(1) })) };
  const rows = renderRoadmap(plan).markdown.split('\n');
  const row = item => rows.find(line => line.startsWith(`| ${item.title} |`));
  assert.match(row(migrationProgress[0]), /\[Evidence \/ exit\]\(\.\.\/app\/tests\/sync-run\.test\.mjs\) \|$/);
  assert.match(row(migrationProgress[1]), /\[Evidence \/ exit\]\(cycles\/C074-original-history\.md#result\) \|$/);
  // A stage row already links the same file the same way.
  assert.ok(rows.some(line => line.startsWith('| ◐ In progress |') && line.includes('](../app/tests/sync-run.test.mjs)')));
});
