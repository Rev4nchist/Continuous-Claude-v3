/**
 * Tests for land-main-ci.mjs (card land-combined-check). Run: node --test scripts/github/land-main-ci.test.mjs
 * No network: `gh` and the clock are injected.
 *
 * Failure modes:
 *   a run that has not started or not finished counts as green (the sync goes live before CI ends) -> M1, M2
 *   a red or cancelled run counts as green, or a red check-run next to a green workflow is missed  -> M3, M4, M5
 *   a skipped workflow (a docs-only merge) blocks the sync for ever                                 -> M6
 *   a run that never finishes holds the land lock for ever (no time limit)                          -> M7
 *   an unreadable CI answer counts as green                                                         -> M8
 *   a pending read is not polled again                                                              -> M2
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideMainCi, waitForMainCi } from './land-main-ci.mjs';

const SHA = '0123456789abcdef0123456789abcdef01234567';
const run = (status, conclusion, name = 'ccv3-checks') => ({ name, status, conclusion });
const cr = (name, status, conclusion) => ({ name, status, conclusion });

/** A gh stub that answers each poll from `snapshots` in order (the last one repeats). */
function stub(snapshots) {
  let n = 0;
  const calls = [];
  const gh = (path) => {
    calls.push(path);
    const snap = snapshots[Math.min(Math.floor(n / 2), snapshots.length - 1)];
    n += 1;
    if (snap instanceof Error) throw snap;
    return /actions\/runs/.test(path) ? { workflow_runs: snap.runs } : { check_runs: snap.checkRuns };
  };
  return { gh, calls };
}
const clock = () => { let t = 0; return { now: () => t, sleep: (ms) => { t += ms; } }; };
const wait = (snapshots, extra = {}) => { const s = stub(snapshots); const c = clock(); return { out: waitForMainCi({ repo: 'o/r', sha: SHA, timeoutSec: 100, pollSec: 20, ...extra }, { gh: s.gh, ...c }), calls: s.calls, elapsed: c.now() }; };

test('M1: no workflow run on the commit yet is pending, not green', () => {
  assert.equal(decideMainCi({ runs: [], checkRuns: [cr('hooks', 'completed', 'success')] }).state, 'pending');
});
test('M2: a run still going is polled until it finishes, then green', () => {
  const r = wait([{ runs: [run('in_progress', null)], checkRuns: [] }, { runs: [run('completed', 'success')], checkRuns: [cr('hooks', 'completed', 'success')] }]);
  assert.equal(r.out.state, 'green');
  assert.equal(r.out.code, 0);
  assert.equal(r.elapsed, 20000);
});
test('M3: a failed workflow run is red', () => {
  assert.equal(wait([{ runs: [run('completed', 'failure')], checkRuns: [] }]).out.code, 1);
});
test('M4: a cancelled run is red (a later push cancels it and it proves nothing)', () => {
  const r = wait([{ runs: [run('completed', 'cancelled')], checkRuns: [] }]);
  assert.equal(r.out.state, 'red');
  assert.match(r.out.message, /cancelled/);
});
test('M5: a red check-run next to a green workflow run is red', () => {
  const r = wait([{ runs: [run('completed', 'success')], checkRuns: [cr('hooks', 'completed', 'failure')] }]);
  assert.equal(r.out.state, 'red');
  assert.match(r.out.message, /hooks failure/);
});
test('M6: a skipped workflow run is green', () => {
  assert.equal(wait([{ runs: [run('completed', 'skipped')], checkRuns: [] }]).out.state, 'green');
});
test('M7: a run that never finishes ends at the time limit with exit 3', () => {
  const r = wait([{ runs: [run('in_progress', null)], checkRuns: [] }]);
  assert.equal(r.out.state, 'timeout');
  assert.equal(r.out.code, 3);
  assert.ok(r.elapsed <= 100000);
});
test('M8: an unreadable answer is exit 2, never green', () => {
  const r = wait([new Error('gh: HTTP 502')]);
  assert.equal(r.out.state, 'error');
  assert.equal(r.out.code, 2);
  assert.match(r.out.message, /HTTP 502/);
});
test('M9: another workflow\'s run does not stand in for the named one', () => {
  assert.equal(decideMainCi({ runs: [run('completed', 'success', 'gitleaks')], checkRuns: [] }).state, 'pending');
});

/** A paged gh stub: `pages` is a list of arrays of check-runs; `total` is the total_count it reports. Records each path. */
function pagedGh(pages, total, runs = [run('completed', 'success')]) {
  const calls = [];
  const gh = (path) => {
    calls.push(path);
    if (/actions\/runs/.test(path)) return { total_count: runs.length, workflow_runs: runs };
    const page = Number((path.match(/[?&]page=(\d+)/) ?? [0, 1])[1]);
    return { total_count: total, check_runs: pages[page - 1] ?? [] };
  };
  return { gh, calls };
}
const many = (n, name, conclusion = 'success') => Array.from({ length: n }, (_, i) => cr(`${name}${i}`, 'completed', conclusion));

test('M10: a red check-run on page 2 is found (one page of 100 is not the whole list)', () => {
  const s = pagedGh([many(100, 'ok'), [cr('late', 'completed', 'failure')]], 101);
  const out = waitForMainCi({ repo: 'o/r', sha: SHA, timeoutSec: 100, pollSec: 20 }, { gh: s.gh, ...clock() });
  assert.equal(out.state, 'red');
  assert.match(out.message, /late failure/);
});

test('M11: fewer items than total_count after the page limit is exit 2, never green', () => {
  const s = pagedGh(Array.from({ length: 30 }, () => many(100, 'ok')), 5000);
  const out = waitForMainCi({ repo: 'o/r', sha: SHA, timeoutSec: 100, pollSec: 20 }, { gh: s.gh, ...clock() });
  assert.equal(out.state, 'error');
  assert.equal(out.code, 2);
  assert.match(out.message, /of 5000/);
});

test('M12: an empty page before total_count is reached is exit 2, and the loop ends', () => {
  const s = pagedGh([many(100, 'ok')], 250);
  const out = waitForMainCi({ repo: 'o/r', sha: SHA, timeoutSec: 100, pollSec: 20 }, { gh: s.gh, ...clock() });
  assert.equal(out.code, 2);
  assert.ok(s.calls.length < 30, `stopped reading (${s.calls.length} calls)`);
});

test('M13: a list that fits on one page is read once and stays green', () => {
  const s = pagedGh([many(3, 'ok')], 3);
  const out = waitForMainCi({ repo: 'o/r', sha: SHA, timeoutSec: 100, pollSec: 20 }, { gh: s.gh, ...clock() });
  assert.equal(out.state, 'green');
  assert.equal(s.calls.filter((p) => /check-runs/.test(p)).length, 1);
});
