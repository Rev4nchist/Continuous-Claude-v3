/**
 * Rule A of card prflow-cli-partial-run-rule: a partial CLI run that is dealt with earns the cap skip.
 * Own file: pre-pr.cases.mjs is held by another lane. Real git repos, a fake CLI runner, the counter in its real shared folder.
 *
 * How the rule can fail, and the test that catches it (written before the code):
 *   - the row of a partial run has no partial fields, or holds finding text   -> PA1, PA12
 *   - partial is set for a timeout, an error, outcome failed or no record     -> PA2
 *   - the cap does not count earning rows                                     -> PA3
 *   - a finding counts as fixed with no line change (or never counts)         -> PA4
 *   - a missing position or an unreadable file counts as fixed                -> PA5
 *   - reviewed 0 earns                                                        -> PA6
 *   - a partial run becomes a PASS or SKIP                                    -> PA7
 *   - a row with no partial field earns                                       -> PA8
 *   - a run head that is not an ancestor earns                                -> PA9
 * PA9 to PA17 are in pre-pr-partial-run-earn.test.mjs; the SKL rows are in pre-pr-carried-rows.test.mjs.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { finishedRuns, runCodeRabbit } from './pre-pr.mjs';
import { registerTempCleanup } from '../lib/temp-tracker.mjs';
import { ev, CONTEXT, MAJOR, MINOR, crInRepo, paRepo, paRead, paPlain, paPartial, PA_FILLER, paDone, paStream, withUsage, paChangeLine, paAtCap } from './pre-pr-partial-run.fixtures.mjs';

registerTempCleanup();

// ---------- tests ----------

test('PA1: a partial record writes partial, reviewed, unreviewed and finding positions to the row', async () => {
  // Breaks when: reviewUnderLock does not write the partial fields on the run row (today it writes only outcome and complete).
  const repo = paRepo();
  const r = await runCodeRabbit(crInRepo(repo, withUsage(paStream(MAJOR, MINOR, paDone()))));
  assert.equal(r.status, 'FAIL');
  const row = paRead(repo).runs.at(-1);
  assert.equal(row.partial, true);
  assert.equal(row.reviewed, 3, 'the length of reviewedFiles');
  assert.equal(row.unreviewed, 2);
  assert.deepEqual(row.findings, [{ file: 'src/a.ts', start: 10, end: 12 }, { file: 'src/b.ts', start: 3, end: 3 }]);
  assert.equal(row.complete, false);
  // No reviewedFiles: the changed-path count minus the unreviewed count. Neither known: 0.
  for (const [paths, want] of [[['a', 'b', 'c', 'd', 'e'], 3], [null, 0]]) {
    const again = paRepo();
    const rr = await runCodeRabbit(crInRepo(again, withUsage(paStream(paDone({ reviewedFiles: undefined }))), { changedPaths: paths }));
    assert.equal(rr.status, 'FAIL');
    assert.equal(paRead(again).runs.at(-1).reviewed, want, JSON.stringify(paths));
  }
});

test('PA2: a timeout, an error event, outcome failed, exit 2, an awaiting status or a missing record write no partial field', async () => {
  // Breaks when: partial is set from unreviewedFileCount alone, without the error, exit, outcome and record checks.
  const cases = {
    timeout: { status: null, stdout: ev(CONTEXT, paDone()), stderr: '', timedOut: true },
    'error event': paStream({ type: 'error', errorType: 'server', message: 'boom' }, paDone()),
    'outcome failed': paStream(paDone({ outcome: 'failed' })),
    'exit 2': { status: 2, stdout: ev(CONTEXT, paDone()), stderr: '' },
    awaiting: paStream({ type: 'status', status: 'awaiting_confirmation' }, paDone()),
    'no record': paStream(MAJOR),
    'zero unreviewed': paStream(paDone({ unreviewedFileCount: 0 })),
    'non-integer unreviewed': paStream(paDone({ unreviewedFileCount: 2.5 })),
  };
  for (const [name, out] of Object.entries(cases)) {
    const repo = paRepo();
    await runCodeRabbit(crInRepo(repo, withUsage(out)));
    const row = paRead(repo).runs.at(-1);
    assert.equal(row.partial, undefined, name);
    assert.equal('reviewed' in row || 'unreviewed' in row || 'findings' in row, false, name);
  }
  // The control: exit 1 is allowed (the real CLI exits 1 on some complete runs) and still writes the partial row.
  const one = paRepo();
  await runCodeRabbit(crInRepo(one, withUsage({ status: 1, stdout: ev(CONTEXT, paDone()), stderr: '' })));
  assert.equal(paRead(one).runs.at(-1).partial, true);
});

test('PA3: at the cap, partial rows with no findings and reviewed >= 1 give partialEarned and the largest unreviewed count', async () => {
  // Breaks when: the cap branch does not count earning rows (no partialEarned / unreviewedFiles on the cap step).
  const repo = paRepo();
  const one = await paAtCap(repo, [paPartial(repo.head), PA_FILLER], repo.head);
  assert.equal(one.partialEarned, 1);
  assert.equal(one.unreviewedFiles, 2);
  const two = await paAtCap(repo, [paPartial(repo.head, { unreviewed: 7 }), paPartial(repo.head, { unreviewed: 4 })], repo.head);
  assert.equal(two.partialEarned, 2);
  assert.equal(two.unreviewedFiles, 7, 'the largest of the earning rows');
  const none = await paAtCap(repo, [PA_FILLER, PA_FILLER], repo.head);
  assert.equal(none.partialEarned, 0);
  assert.equal(none.unreviewedFiles, 0);
});

test('PA4: a finding whose lines changed in a later commit earns; one with untouched lines (a false finding left as is) does not', async () => {
  // Breaks when: the earn check skips the git diff old-side overlap (a row with findings would earn with no fix, or never).
  const repo = paRepo();
  const finding = { file: 'src/a.ts', start: 10, end: 12 };
  const row = paPartial(repo.head, { findings: [finding] });
  const untouched = paChangeLine(repo, 18);
  assert.equal((await paAtCap(repo, [row, PA_FILLER], untouched)).partialEarned, 0, 'line 18 is outside 10-12');
  const fixed = paChangeLine(repo, 11);
  assert.equal((await paAtCap(repo, [row, PA_FILLER], fixed)).partialEarned, 1, 'line 11 is inside 10-12');
  // Two findings: every one must be fixed.
  const both = paPartial(repo.head, { findings: [finding, { file: 'src/a.ts', start: 2, end: 2 }] });
  assert.equal((await paAtCap(repo, [both, PA_FILLER], fixed)).partialEarned, 0, 'line 2 never changed');
  // A head with no change since the run fixes nothing.
  assert.equal((await paAtCap(repo, [paPartial(fixed, { findings: [finding] }), PA_FILLER], fixed)).partialEarned, 0);
});

test('PA5: a finding with no file, no line or an unreadable file does not earn', async () => {
  // Breaks when: a missing position or a failed git read counts as fixed (fail open).
  const repo = paRepo();
  const head = paChangeLine(repo, 11);
  const bad = [
    [{ file: null, start: 10, end: 12 }], [{ start: 10, end: 12 }], [{ file: '', start: 10, end: 12 }], [{ file: '?', start: 10, end: 12 }],
    [{ file: 'src/a.ts', start: null, end: null }], [{ file: 'src/a.ts' }], [{ file: 'src/a.ts', start: 'ten', end: 12 }], [{}],
    [{ file: 'src/does-not-exist.ts', start: 1, end: 1 }], [{ file: 'docs/a.md', start: 1, end: 1 }],
  ];
  for (const findings of bad) {
    assert.equal((await paAtCap(repo, [paPartial(repo.head, { findings }), PA_FILLER], head)).partialEarned, 0, JSON.stringify(findings));
  }
  const noList = paPartial(repo.head);
  delete noList.findings;
  assert.equal((await paAtCap(repo, [noList, PA_FILLER], head)).partialEarned, 0, 'a row with no findings list');
  // The control: the same shape with a real position earns, so the cases above fail for their own reason.
  assert.equal((await paAtCap(repo, [paPartial(repo.head, { findings: [{ file: 'src/a.ts', start: 11, end: 11 }] }), PA_FILLER], head)).partialEarned, 1);
});

test('PA6: a partial row with reviewed 0 (or a missing or non-integer reviewed) does not earn', async () => {
  // Breaks when: the reviewed >= 1 rule is dropped.
  const repo = paRepo();
  for (const reviewed of [0, -1, '3', 1.5, null, undefined]) {
    assert.equal((await paAtCap(repo, [paPartial(repo.head, { reviewed }), PA_FILLER], repo.head)).partialEarned, 0, String(reviewed));
  }
  assert.equal((await paAtCap(repo, [paPartial(repo.head, { reviewed: 1 }), PA_FILLER], repo.head)).partialEarned, 1);
});

test('PA7: a partial run is still a FAIL step, never a PASS or a SKIP (N3 stays)', async () => {
  // Breaks when: the verdict of a complete record with unreviewed files becomes PASS or SKIP.
  const repo = paRepo();
  const r = await runCodeRabbit(crInRepo(repo, withUsage(paStream(paDone()))));
  assert.equal(r.status, 'FAIL');
  assert.match(r.detail, /INCOMPLETE/);
  assert.equal(r.skipReason, undefined);
  assert.equal(finishedRuns(repo.dir, 'feat/x'), 0, 'a partial run is not a finished run');
});

test('PA8: a row with no partial field never earns, even with every other field', async () => {
  // Breaks when: the earn check reads reviewed/unreviewed/findings without requiring partial === true (the rows today\'s pre-pr wrote must never earn).
  const repo = paRepo();
  const { partial, ...noFlag } = paPartial(repo.head);
  void partial;
  for (const row of [noFlag, paPartial(repo.head, { partial: 'true' }), paPartial(repo.head, { partial: 1 }), paPlain(repo.head)]) {
    assert.equal((await paAtCap(repo, [row, PA_FILLER], repo.head)).partialEarned, 0, JSON.stringify(row));
  }
});
