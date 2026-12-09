import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { checkCycleRecords } from './check-cycle.mjs';

test('cycle records reject rolled-over dates and linked handoff or evidence files', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'barkdown-cycle-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const docs = path.join(tmp, 'docs');
  fs.mkdirSync(docs);
  fs.writeFileSync(path.join(docs, 'handoff.md'), 'fixture');
  fs.symlinkSync(docs, path.join(tmp, 'alias'), 'junction');
  const cycle = { checkpoint: '2024-02-29', handoff: 'docs/handoff.md', evidence: ['docs/handoff.md#result'] };
  assert.doesNotThrow(() => checkCycleRecords(cycle, tmp));
  assert.throws(() => checkCycleRecords({ ...cycle, checkpoint: '2026-02-29' }, tmp), /Invalid cycle checkpoint date/);
  assert.throws(() => checkCycleRecords({ ...cycle, handoff: 'alias/handoff.md' }, tmp), /linked evidence/);
  assert.throws(() => checkCycleRecords({ ...cycle, evidence: ['alias/handoff.md'] }, tmp), /linked evidence/);
});
