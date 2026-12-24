/**
 * Rule A of card prflow-cli-partial-run-rule, second part (the first part and the helpers: pre-pr-partial-run.test.mjs).
 *
 * How the rule can fail, and the test that catches it:
 *   - earning changes the first or second run (read below the cap)            -> PA10
 *   - the body line is not checked, or checked when a finished run earns      -> PA11
 *   - the stamp lacks cr_partial_earned / cr_unreviewed_files                 -> PA11
 *   - the ancestor, pathspec, stream or git-setting holes of the earn check   -> PA9, PA13 to PA16
 *   - the helper stops pointing the decision store at a temp file             -> PA17
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { runCodeRabbit, STAMP_REL } from './pre-pr.mjs';
import { makeTempDir, registerTempCleanup } from '../lib/temp-tracker.mjs';
import { ev, CONTEXT, MAJOR, USAGE_OK, git, makeRepo, crInRepo, prePr, crStep, paRepo, paCounter, paRead, paSeed, paPlain, paPartial, PA_FILLER, paDone, paStream, withUsage, paChangeLine, paAtCap } from './pre-pr-partial-run.fixtures.mjs';

registerTempCleanup();

test('PA9: a run head that is not an ancestor of the head, or not a commit, never earns', async () => {
  // Breaks when: the merge-base --is-ancestor check is dropped or a failed check counts as earned.
  const repo = paRepo();
  git(repo.dir, 'checkout', '-q', '-b', 'side', 'main');
  writeFileSync(path.join(repo.dir, 'side.txt'), 'side\n');
  git(repo.dir, 'add', '.');
  git(repo.dir, 'commit', '-q', '-m', 'side');
  const side = git(repo.dir, 'rev-parse', 'HEAD');
  git(repo.dir, 'checkout', '-q', 'feat/x');
  for (const runHead of [side, 'b'.repeat(40), 'not-a-sha', '', undefined]) {
    assert.equal((await paAtCap(repo, [paPartial(runHead), PA_FILLER], repo.head)).partialEarned, 0, String(runHead));
  }
  assert.equal((await paAtCap(repo, [paPartial(repo.head), PA_FILLER], repo.head)).partialEarned, 1, 'the control: an ancestor earns');
});

test('PA10: below the cap one partial run causes no skip and a second run is allowed; earning is read only at the cap', async () => {
  // Breaks when: an earning partial row makes the first or second run a skip.
  const repo = paRepo();
  const calls = [];
  const runner = (o) => { if (o.args[0] === 'usage') return { status: 0, stdout: USAGE_OK, stderr: '' }; calls.push(o); return paStream(paDone()); };
  const first = await runCodeRabbit(crInRepo(repo, runner));
  assert.equal(first.status, 'FAIL');
  const second = await runCodeRabbit(crInRepo(repo, runner));
  assert.equal(second.status, 'FAIL', 'the second run still runs the CLI');
  assert.equal(second.skipReason, undefined);
  assert.equal(calls.length, 2);
  const third = await runCodeRabbit(crInRepo(repo, runner));
  assert.equal(third.skipReason, 'cap');
  assert.equal(third.partialEarned, 2, 'both runs earn at the cap (no findings, reviewed 3)');
  assert.equal(calls.length, 2);
});

// The whole run: real git, fake CLI. The stamp fields and the PR body line.
const paEveStream = (text) => paStream({ ...MAJOR, fileName: 'docs/a.md', startLine: 1, endLine: 1, title: text, comment: `${text} comment`, codegenInstructions: `${text} fix` }, paDone({ unreviewedFileCount: 3 }));
const paBody = (n) => `Proof type: docs\n${n === undefined ? '' : `CLI unreviewed files: ${n}\n`}`;

/** Two partial runs on one head, then a commit that changes the finding's line: the next pre-pr is at the cap with a fixed finding. */
async function paCappedByPartial(text) {
  const repo = makeRepo();
  const crRunner = withUsage(paEveStream(text));
  for (let i = 0; i < 2; i += 1) {
    const run = await prePr(repo, { crRunner });
    assert.equal(crStep(run).status, 'FAIL', crStep(run).detail);
  }
  writeFileSync(path.join(repo.dir, 'docs', 'a.md'), 'hello fixed\n');
  git(repo.dir, 'add', '.');
  git(repo.dir, 'commit', '-q', '-m', 'fix the finding');
  return { repo, crRunner };
}

test('PA11: at a cap earned by a partial run, the PR body needs one "CLI unreviewed files: <n>" line with the right count', async () => {
  // Breaks when: pre-pr does not check the body line (a missing or wrong count passes), checks it when a finished run earns, or the stamp lacks the two fields.
  const { repo, crRunner } = await paCappedByPartial('finding text');
  const missing = await prePr(repo, { crRunner, bodyText: paBody() });
  assert.equal(crStep(missing).skipReason, 'cap');
  assert.equal(missing.result.ok, false, missing.result.lines.join('\n'));
  assert.match(missing.result.results.find((r) => r.status === 'FAIL').detail, /CLI unreviewed files: 3/);
  const wrong = await prePr(repo, { crRunner, bodyText: paBody(2) });
  assert.equal(wrong.result.ok, false);
  assert.match(wrong.result.results.find((r) => r.status === 'FAIL').detail, /CLI unreviewed files/);
  const right = await prePr(repo, { crRunner, bodyText: paBody(3) });
  assert.equal(right.result.ok, true, right.result.lines.join('\n'));
  const stamp = JSON.parse(readFileSync(path.join(repo.dir, STAMP_REL), 'utf8'));
  assert.equal(stamp.cr_skip_reason, 'cap');
  assert.equal(stamp.cr_finished_runs, 0);
  assert.equal(stamp.cr_partial_earned, 2);
  assert.equal(stamp.cr_unreviewed_files, 3);
  assert.equal(right.crCalls.length, 0, 'the cap spends no run');
  // An earn by a finished run needs no line, even with an earning partial row beside it.
  const done = makeRepo();
  paSeed(done, [paPlain(done.head, { outcome: 'finished', complete: true }), paPartial(done.head), PA_FILLER]);
  const byFinished = await prePr(done, { bodyText: 'Proof type: docs\n' });
  assert.equal(byFinished.result.ok, true, byFinished.result.lines.join('\n'));
  const second = JSON.parse(readFileSync(path.join(done.dir, STAMP_REL), 'utf8'));
  assert.equal(second.cr_finished_runs, 1);
  assert.equal(second.cr_skip_reason, 'cap');
});

test('PA12: the counter and the stamp hold positions and counts only, no finding text', async () => {
  // Breaks when: the row or the stamp copies a finding's title, comment or codegenInstructions.
  const text = 'SECRET-FINDING-TEXT-7731';
  const { repo, crRunner } = await paCappedByPartial(text);
  const run = await prePr(repo, { crRunner, bodyText: paBody(3) });
  assert.equal(run.result.ok, true, run.result.lines.join('\n'));
  const counterText = readFileSync(paCounter(repo), 'utf8');
  assert.match(counterText, /"partial": true/, 'the rows are partial (the control for the search below)');
  assert.match(counterText, /docs\/a\.md/, 'positions are kept');
  assert.equal(counterText.includes(text), false, 'counter');
  const stampText = readFileSync(path.join(repo.dir, STAMP_REL), 'utf8');
  assert.equal(stampText.includes(text), false, 'stamp');
  assert.equal(existsSync(path.join(repo.dir, STAMP_REL)), true);
});

// Round 1 of the CodeRabbit CLI review of pre-pr.mjs (15b4a114): three holes in the earn rule.

test('PA13: a finding file name with git pathspec magic counts as a literal path, never as fixed', async () => {
  // Breaks when: findingFixed passes the file name to git as a pathspec (":(top)src/a.ts" and "src/*.ts" match the changed file).
  const repo = paRepo();
  const head = paChangeLine(repo, 11);
  for (const file of [':(top)src/a.ts', ':/src/a.ts', 'src/*.ts', ':(glob)src/**', ':(icase)SRC/A.TS']) {
    const row = paPartial(repo.head, { findings: [{ file, start: 11, end: 11 }] });
    assert.equal((await paAtCap(repo, [row, PA_FILLER], head)).partialEarned, 0, file);
  }
  // The control: the literal name of the same changed file earns, so the cases above fail for their own reason.
  assert.equal((await paAtCap(repo, [paPartial(repo.head, { findings: [{ file: 'src/a.ts', start: 11, end: 11 }] }), PA_FILLER], head)).partialEarned, 1);
});

test('PA14: a stream with a line that is not JSON writes no partial field (the stream may have lost a finding)', async () => {
  // Breaks when: partialRowOf ignores parsed.unparsed (a lost finding line would leave the row with fewer findings, so it could earn).
  const repo = paRepo();
  const lost = { status: 0, stdout: `${ev(CONTEXT, MAJOR)}this line is not json\n${ev(paDone())}`, stderr: '' };
  const r = await runCodeRabbit(crInRepo(repo, withUsage(lost)));
  assert.equal(r.status, 'FAIL');
  const row = paRead(repo).runs.at(-1);
  assert.equal(row.partial, undefined);
  assert.equal('reviewed' in row || 'unreviewed' in row || 'findings' in row, false);
  // The control: the same stream without the bad line writes the partial row.
  const clean = paRepo();
  await runCodeRabbit(crInRepo(clean, withUsage(paStream(MAJOR, paDone()))));
  assert.equal(paRead(clean).runs.at(-1).partial, true);
});

test('PA15: a user git setting that merges hunks (diff.interHunkContext) cannot make an untouched finding line count as fixed', async () => {
  // Breaks when: the findingFixed diff does not pass --inter-hunk-context=0 (two far changes merge into one hunk that covers line 15).
  const repo = paRepo();
  git(repo.dir, 'config', 'diff.interHunkContext', '10');
  paChangeLine(repo, 11);
  const head = paChangeLine(repo, 19);
  const row = paPartial(repo.head, { findings: [{ file: 'src/a.ts', start: 15, end: 15 }] });
  assert.equal((await paAtCap(repo, [row, PA_FILLER], head)).partialEarned, 0, 'line 15 was never changed');
  const near = paPartial(repo.head, { findings: [{ file: 'src/a.ts', start: 19, end: 19 }] });
  assert.equal((await paAtCap(repo, [near, PA_FILLER], head)).partialEarned, 1, 'the control: line 19 was changed');
});

test('PA16: a user git setting that colors diffs (color.ui always) cannot hide a fixed finding', async () => {
  // Breaks when: the findingFixed diff does not pass --no-color (the escape codes in front of "@@" break the hunk header match, so a fixed finding counts as not fixed).
  const repo = paRepo();
  git(repo.dir, 'config', 'color.ui', 'always');
  const head = paChangeLine(repo, 11);
  const row = paPartial(repo.head, { findings: [{ file: 'src/a.ts', start: 11, end: 11 }] });
  assert.equal((await paAtCap(repo, [row, PA_FILLER], head)).partialEarned, 1, 'line 11 was changed');
  const untouched = paPartial(repo.head, { findings: [{ file: 'src/a.ts', start: 15, end: 15 }] });
  assert.equal((await paAtCap(repo, [untouched, PA_FILLER], head)).partialEarned, 0, 'the control: line 15 was not changed');
});

test('PA17: the shared helper points the decision store and the gate log at temp files, never at the account store', () => {
  // Breaks when: pre-pr-partial-run.fixtures.mjs stops setting a store variable: PA11 and PA12 make failing runs, which drop rows in the store, and SKL8 only checks that CCV3_DECISIONS_FILE is set, not where it points, nor the log and gate-log variables.
  const tempRoot = makeTempDir('prepr-pa17-');
  const account = path.join(tempRoot, 'account-store');
  const names = ['CCV3_DECISIONS_FILE', 'CCV3_DECISION_LOG_FILE', 'PRE_PR_GATE_LOG'];
  const env = { ...process.env, TEMP: tempRoot, TMP: tempRoot, TMPDIR: tempRoot, ...Object.fromEntries(names.map((n) => [n, account])) };
  const fixtures = new URL('./pre-pr-partial-run.fixtures.mjs', import.meta.url).href;
  const code = `await import(${JSON.stringify(fixtures)}); process.stdout.write(JSON.stringify(${JSON.stringify(names)}.map((n) => process.env[n])));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env, encoding: 'utf8', windowsHide: true, timeout: 120_000 });
  assert.equal(r.status, 0, String(r.stderr).slice(0, 500));
  for (const [i, value] of JSON.parse(r.stdout).entries()) {
    assert.notEqual(value, account, `${names[i]} was not set by the helper`);
    assert.ok(path.resolve(value).startsWith(path.resolve(tempRoot)), `${names[i]} is under the temp folder: ${value}`);
  }
});
