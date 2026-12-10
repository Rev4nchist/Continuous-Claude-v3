// Card csr-measure (Wave 0): the wall-time fields on each pre-pr gate row.
// Each test names the change that breaks it (see the comment above it).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gateRows, runTimings } from './gate-log.mjs';

const NOW = new Date('2026-12-09T22:00:00.000Z');
const R = (step, status = 'PASS') => ({ step, status, detail: '' });

function rowsOf(results, ms, wallMs) {
  const durations = new WeakMap();
  results.forEach((r, i) => { if (ms[i] !== undefined) durations.set(r, ms[i]); });
  return gateRows({ results, durations, runId: 'r1', now: NOW, branch: 'b', head: 'h', base: 'main', ...(wallMs === undefined ? {} : { wallMs }) });
}

// CM1: drop the timing merge in gateRows, or read the coderabbit step by a wrong name -> crMs or nonCrSumMs is wrong.
test('CM1: wallMs, crMs and nonCrSumMs are the run wall time, the coderabbit step time and the sum of every other step', () => {
  const rows = rowsOf([R('git:behind'), R('gate:tests'), R('coderabbit')], [200, 4000, 9000], 15000);
  for (const row of rows) {
    assert.equal(row.wallMs, 15000);
    assert.equal(row.crMs, 9000);
    assert.equal(row.nonCrSumMs, 4200);
  }
});

// CM2: name the longest step by its index instead of its time, or skip the coderabbit step in the search -> the wrong step is named.
test('CM2: criticalPath names the step with the largest time, the coderabbit step included', () => {
  assert.equal(rowsOf([R('a'), R('gate:tests'), R('coderabbit')], [10, 4000, 9000], 15000)[0].criticalPath, 'coderabbit');
  assert.equal(rowsOf([R('a'), R('gate:tests'), R('coderabbit')], [10, 4000, 0], 5000)[0].criticalPath, 'gate:tests');
});

// CM3: treat a null or missing step time as a number (NaN sum) -> nonCrSumMs becomes null or NaN.
test('CM3: a step with no time (null or missing) counts as 0 and never makes a NaN', () => {
  const t = runTimings({ results: [R('a'), R('b'), R('coderabbit')], durations: new WeakMap([[ { step: 'x' }, 1 ]]), wallMs: 1234 });
  assert.deepEqual(t, { wallMs: 1234, crMs: 0, nonCrSumMs: 0, criticalPath: null });
});

// CM4: add the fields when wallMs is missing (the summary-FAIL row and old callers) -> an old-style row carries a wallMs of 0 or NaN, and the scoreboard counts it.
test('CM4: a call with no wallMs writes the old row shape: no wallMs, crMs, nonCrSumMs or criticalPath', () => {
  const row = rowsOf([R('summary', 'FAIL')], [5])[0];
  for (const key of ['wallMs', 'crMs', 'nonCrSumMs', 'criticalPath']) assert.equal(key in row, false, key);
  assert.equal(row.ms, 5);
});

// CM5: change a field that was already there (ms, step, status, flakes) while adding the new ones.
test('CM5: the old fields stay as they were on a timed row', () => {
  const flaky = { ...R('gate:tests'), flakes: ['a.test.mjs'] };
  const row = rowsOf([flaky], [700], 800)[0];
  assert.equal(row.step, 'gate:tests');
  assert.equal(row.status, 'PASS');
  assert.equal(row.ms, 700);
  assert.deepEqual(row.flakes, ['a.test.mjs']);
  assert.equal(row.run_id, 'r1');
});

// CM6: a wallMs that is not a finite number above 0 (NaN, a string, a negative) must write the old shape, not a bad number.
test('CM6: a bad wallMs (NaN, a string, a negative, 0) writes the old row shape', () => {
  for (const bad of [Number.NaN, '5', -1, 0, Infinity]) {
    assert.equal('wallMs' in rowsOf([R('a')], [1], bad)[0], false, String(bad));
  }
});

// CM7 (card csr-measure-fixes, finding 1): the review time is read when the review SETTLES, not when the caller awaits it after the gates.
// Breaks it: awaitEarlyCr reads performance.now() at the await again (crMs = max(review, gates), criticalPath names coderabbit wrongly).
test('CM7: a review that settled early keeps its own duration when it is awaited later', async () => {
  const { awaitEarlyCr } = await import('../pre-pr.mjs');
  const now = performance.now();
  const result = { step: 'coderabbit', status: 'PASS', detail: '' };
  const cr = { t0: now - 5000, t1: now - 4970, promise: Promise.resolve(result) }; // settled 30 ms after it started, awaited 4.97 s later
  const durations = new WeakMap();
  assert.equal(await awaitEarlyCr(cr, durations), result);
  assert.ok(durations.get(result) >= 29 && durations.get(result) <= 31, `duration ${durations.get(result)} ms, want about 30`);
});

// CM8: a review with no settle time yet (t1 unset) is timed to the moment it is awaited, never 0 or NaN.
// Breaks it: the fallback to the await time is dropped.
test('CM8: a review with no settle time yet is timed from its start to now', async () => {
  const { awaitEarlyCr } = await import('../pre-pr.mjs');
  const result = { step: 'coderabbit', status: 'PASS', detail: '' };
  const cr = { t0: performance.now() - 100, promise: Promise.resolve(result) };
  const durations = new WeakMap();
  await awaitEarlyCr(cr, durations);
  assert.ok(durations.get(result) >= 100 && durations.get(result) < 5000, `duration ${durations.get(result)} ms`);
});
