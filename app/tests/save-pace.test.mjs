import test from 'node:test';
import assert from 'node:assert/strict';
import { createSavePace } from '../renderer/src/save-pace.js';
// A clock that goes only when somebody waits.
const clock = (options = {}) => { const c = { t: 1_000_000 }; c.pace = createSavePace({ now: () => c.t, wait: async ms => { c.t += ms; }, ...options }); return c; };
test('the first 30 saves in a minute go at once, and then they come 1.2 seconds apart', async () => {
  const c = clock(), at = []; for (let i = 0; i < 34; i++) { await c.pace(); at.push(c.t - 1_000_000); }
  assert.deepEqual(at.slice(0, 30), Array(30).fill(0)); assert.deepEqual(at.slice(30), [1200, 2400, 3600, 4800]);
});
test('writing without a stop for ten minutes stays under what a key may save: 60 at once and 60 a minute', async () => {
  const c = clock(); let left = 60, last = c.t;
  while (c.t < 1_000_000 + 600_000) { await c.pace(); left = Math.min(60, left + (c.t - last) / 1000) - 1; last = c.t; assert.ok(left >= 0, `at ${c.t}`); c.t += 100; }
});
test('someone who writes slowly never waits, and neither does the first save after a pause', async () => {
  const c = clock(); for (let i = 0; i < 100; i++) { const before = c.t; await c.pace(); assert.equal(c.t, before); c.t += 2100; }
  const fast = clock(); for (let i = 0; i < 40; i++) await fast.pace(); fast.t += 60_000; const before = fast.t; await fast.pace(); assert.equal(fast.t, before);
});
test('a tab that closes or an app that quits does not wait, also when it was waiting already', async () => {
  let leaving = false; const c = clock({ hurry: () => leaving, wait: async ms => { c.t += ms; if (c.t - 1_000_000 >= 100) leaving = true; } });
  for (let i = 0; i < 31; i++) await c.pace(); assert.equal(c.t - 1_000_000, 100); await c.pace(); assert.equal(c.t - 1_000_000, 100);
});
