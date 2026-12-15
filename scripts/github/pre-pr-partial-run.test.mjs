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
 *   - earning changes the first or second run (read below the cap)            -> PA10
 *   - the body line is not checked, or checked when a finished run earns      -> PA11
 *   - the stamp lacks cr_partial_earned / cr_unreviewed_files                 -> PA11
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { crPaths, finishedRuns, runCodeRabbit, runPrePr, STAMP_REL } from './pre-pr.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const CONFIG = JSON.parse(readFileSync(path.join(REPO_ROOT, 'review-router.config.json'), 'utf8'));
const REVIEW_MD = readFileSync(path.join(REPO_ROOT, 'REVIEW.md'), 'utf8');
// Never write Dave's real gate log or paid ledger.
process.env.PRE_PR_GATE_LOG = path.join(mkdtempSync(path.join(os.tmpdir(), 'prepr-pa-gatelog-env-')), 'pre-pr-gates.jsonl');
const tmp = (prefix, file) => path.join(mkdtempSync(path.join(os.tmpdir(), prefix)), file);

// ---------- fixtures (the shapes of pre-pr.cases.mjs, kept local: that file runs its tests on import) ----------

const ev = (...objs) => `${objs.map((o) => JSON.stringify(o)).join('\n')}\n`;
const CONTEXT = { type: 'review_context', workingDirectory: '/x', currentBranch: 'feat/x', baseBranch: 'main', expectedDuration: 120 };
const MAJOR = { type: 'finding', severity: 'major', fileName: 'src/a.ts', startLine: 10, endLine: 12, title: 'Null check missing', comment: 'c', codegenInstructions: 'fix it' };
const MINOR = { type: 'finding', severity: 'minor', fileName: 'src/b.ts', startLine: 3, endLine: 3, comment: 'rename this' };
const DONE = { type: 'complete', status: 'review_completed', findings: 2, outcome: 'completed' };
const USAGE_OK = ev({ type: 'usage', remaining: 5, fullCapacityInMs: 0 });
const NDJSON_OK = ev(CONTEXT, MAJOR, MINOR, DONE);

function git(cwd, ...args) {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', windowsHide: true }).trim();
}

function makeRepo({ files = { 'docs/a.md': 'hello\n' } } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'prepr-pa-repo-'));
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(dir, '.gitignore'), '.claude/cache/\n');
  writeFileSync(path.join(dir, 'README.md'), 'root\n');
  writeFileSync(path.join(dir, 'REVIEW.md'), REVIEW_MD); // the answer-key guard reads it from the root
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'base');
  git(dir, 'checkout', '-q', '-b', 'feat/x');
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), text);
  }
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'work');
  return { dir, head: git(dir, 'rev-parse', 'HEAD') };
}

const makeGitFn = (root) => (args) => {
  try { return { status: 0, stdout: execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }), stderr: '' }; } catch (e) { return { status: e.status ?? 1, stdout: '', stderr: String(e.stderr ?? '') }; }
};

/** Options of one runCodeRabbit call in a real repo. */
function crInRepo(repo, runner, extra = {}) {
  return { root: repo.dir, branch: 'feat/x', head: repo.head, base: 'main', now: new Date('2026-10-27T10:00:00Z'), runner, ledgerPath: tmp('prepr-pa-ledger-', 'coderabbit-paid.jsonl'), headGit: makeGitFn(repo.dir), crStore: null, guardPaths: ['src/clean.mjs'], ...extra };
}

const NO_ENV = ({ gates }) => ({ fail: null, others: [], note: null, blocked: new Set(), gates });
const SUMMARY_OK = () => ({ result: { step: 'summary', status: 'PASS', detail: 'stub summary', notes: [] }, sha: 'a'.repeat(64), ok: true });
const okExec = () => () => ({ status: 0, stdout: 'ran\nTests  1 passed (1)\n', stderr: '' });

async function prePr(repo, extra = {}) {
  const crCalls = [];
  const crRunner = extra.crRunner ?? ((o) => (o.args[0] === 'usage' ? { status: 0, stdout: USAGE_OK, stderr: '' } : { status: 0, stdout: NDJSON_OK, stderr: '' }));
  const opts = {
    root: repo.dir, base: 'main', config: CONFIG, now: new Date(), exec: okExec(), fetch: () => null, guardLog: () => {}, envCheck: NO_ENV,
    ledgerPath: tmp('prepr-pa-ledger-', 'coderabbit-paid.jsonl'), crStore: null, gateLogPath: tmp('prepr-pa-gatelog-', 'pre-pr-gates.jsonl'),
    osvLockfiles: [], findOsv: () => null, findPssa: () => null, summaryCheck: SUMMARY_OK, bodyText: 'Proof type: docs\n', ...extra,
    crRunner: (o) => { if (o.args[0] !== 'usage') crCalls.push(o); return crRunner(o); },
  };
  return { result: await runPrePr(opts), crCalls };
}
const crStep = (run) => run.result.results.find((x) => x.step === 'coderabbit');

// ---------- the counter and the partial rows ----------

const PA_LINES = (n) => Array.from({ length: n }, (_, i) => `line ${i + 1}\n`).join('');
const paRepo = () => makeRepo({ files: { 'src/a.ts': PA_LINES(20), 'docs/a.md': 'hello\n' } });
const paCounter = (repo) => crPaths(repo.dir, 'feat/x').counter;
const paRead = (repo) => JSON.parse(readFileSync(paCounter(repo), 'utf8'));
function paSeed(repo, runs) {
  mkdirSync(path.dirname(paCounter(repo)), { recursive: true });
  writeFileSync(paCounter(repo), JSON.stringify({ branch: 'feat/x', runs }));
}
const PA_AT = '2026-10-27T09:00:00Z';
/** A counter row of a failed run: what pre-pr writes today, with no partial field. */
const paPlain = (head, over = {}) => ({ head, at: PA_AT, outcome: 'failed', complete: false, newCode: true, ...over });
/** A counter row of a partial run, with every field the rule writes. */
const paPartial = (head, over = {}) => paPlain(head, { partial: true, reviewed: 3, unreviewed: 2, findings: [], ...over });
const PA_FILLER = paPlain('f'.repeat(40));
/** A complete record with unreviewed files. */
const paDone = (extra = {}) => ({ ...DONE, outcome: 'completed_with_warnings', unreviewedFileCount: 2, reviewedFiles: ['a', 'b', 'c'], ...extra });
const paStream = (...objs) => ({ status: 0, stdout: ev(CONTEXT, ...objs), stderr: '' });
const withUsage = (out) => (o) => (o.args[0] === 'usage' ? { status: 0, stdout: USAGE_OK, stderr: '' } : out);

/** Commits a change to one line of src/a.ts and returns the new head. */
function paChangeLine(repo, n) {
  const lines = readFileSync(path.join(repo.dir, 'src', 'a.ts'), 'utf8').split('\n');
  lines[n - 1] = `line ${n} CHANGED`;
  writeFileSync(path.join(repo.dir, 'src', 'a.ts'), lines.join('\n'));
  git(repo.dir, 'add', '.');
  git(repo.dir, 'commit', '-q', '-m', `change line ${n}`);
  return git(repo.dir, 'rev-parse', 'HEAD');
}

/** Seeds the counter and calls the step at `head`. Two counted rows: the cap is reached, so no CLI call may happen. */
async function paAtCap(repo, rows, head) {
  paSeed(repo, rows);
  const calls = [];
  const runner = (o) => { calls.push(o.args[0]); return { status: 0, stdout: o.args[0] === 'usage' ? USAGE_OK : NDJSON_OK, stderr: '' }; };
  const r = await runCodeRabbit(crInRepo(repo, runner, { head }));
  assert.equal(r.skipReason, 'cap', r.detail);
  assert.deepEqual(calls, [], 'the cap spends no run');
  return r;
}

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

// Card prepr-stamp-disjoint-merge: the stamp has one lock (`<stamp>.lock`), shared with the carry (stamp-keep.mjs).
test('SKL1: a held stamp lock makes the run a FAIL with no stamp; with no lock the stamp is written and no lock file stays', async () => {
  // Breaks when: pre-pr writes the stamp without the lock (a carry could write at the same time), or reports PASS when the lock stayed held.
  const repo = makeRepo();
  const stampFile = path.join(repo.dir, STAMP_REL);
  mkdirSync(path.dirname(stampFile), { recursive: true });
  writeFileSync(`${stampFile}.lock`, `${process.pid} held-by-the-test`);
  // Counsel T4: an older stamp is on disk when the lock stays held. The run cannot replace it, so it must void it with the marker.
  const oldAt = new Date(Date.now() - 3600_000).toISOString(); // an hour ago, from the clock (CodeRabbit pre-pr-partial-run.test.mjs:414: a fixed date fails on an earlier clock)
  writeFileSync(stampFile, JSON.stringify({ head: 'a'.repeat(40), branch: 'old', at: oldAt }));
  const prior = process.env.PRE_PR_STAMP_LOCK_WAIT_MS;
  process.env.PRE_PR_STAMP_LOCK_WAIT_MS = '200'; // the real wait is 12 s
  let held;
  try { held = await prePr(repo, { bodyText: 'Proof type: docs\n' }); } finally { if (prior === undefined) delete process.env.PRE_PR_STAMP_LOCK_WAIT_MS; else process.env.PRE_PR_STAMP_LOCK_WAIT_MS = prior; }
  assert.equal(held.result.ok, false, held.result.lines.join('\n'));
  assert.match(held.result.results.find((r) => r.step === 'stamp-lock')?.detail ?? '', /stamp lock is held/);
  assert.equal(JSON.parse(readFileSync(stampFile, 'utf8')).at, oldAt, 'the stamp of the locked run was not written: the old one is untouched');
  const marker = JSON.parse(readFileSync(`${stampFile}.void`, 'utf8'));
  assert.ok(Date.parse(marker.at) > Date.parse(oldAt), 'the void marker is newer than the old stamp, so the hook refuses the old stamp');
  unlinkSync(`${stampFile}.lock`);
  const free = await prePr(repo, { bodyText: 'Proof type: docs\n' });
  assert.equal(free.result.ok, true, free.result.lines.join('\n'));
  assert.equal(existsSync(stampFile), true);
  assert.notEqual(JSON.parse(readFileSync(stampFile, 'utf8')).at, oldAt, 'a good run replaces the old stamp');
  assert.equal(existsSync(`${stampFile}.void`), false, 'a good stamp write removes the void marker');
  assert.equal(existsSync(`${stampFile}.lock`), false, 'the lock is released');
});
test('SKL2: the void marker has the time of the failure, not the start time of the run (counsel T4-B)', async () => {
  // Breaks when: pre-pr writes the run start time into the marker: a run that started before the old stamp was written leaves a marker older than that stamp, and the stamp stands.
  const repo = makeRepo();
  const stampFile = path.join(repo.dir, STAMP_REL);
  mkdirSync(path.dirname(stampFile), { recursive: true });
  writeFileSync(`${stampFile}.lock`, `${process.pid} held-by-the-test`);
  const oldAt = new Date(Date.now() - 3600_000).toISOString(); // from the clock, not a fixed date
  writeFileSync(stampFile, JSON.stringify({ head: 'a'.repeat(40), branch: 'old', at: oldAt }));
  const prior = process.env.PRE_PR_STAMP_LOCK_WAIT_MS;
  process.env.PRE_PR_STAMP_LOCK_WAIT_MS = '200';
  try {
    const held = await prePr(repo, { bodyText: 'Proof type: docs\n', now: new Date(Date.parse(oldAt) - 60_000) }); // the run "started" a minute before the old stamp was written
    assert.equal(held.result.ok, false);
  } finally { if (prior === undefined) delete process.env.PRE_PR_STAMP_LOCK_WAIT_MS; else process.env.PRE_PR_STAMP_LOCK_WAIT_MS = prior; unlinkSync(`${stampFile}.lock`); }
  const marker = JSON.parse(readFileSync(`${stampFile}.void`, 'utf8'));
  assert.ok(Date.parse(marker.at) > Date.parse(oldAt), 'the marker is newer than the old stamp although the run start time was older');
  assert.ok(Date.now() - Date.parse(marker.at) < 120_000, 'the marker time is the time of the failure');
});

test('SKL3: a failing run at the head drops the review pick and Land tap that a carry put there, and keeps every other row (counsel E-1)', async () => {
  // Breaks when: the carried rows stay after a run at their head fails: a Land tap would outlive a failing pre-pr.
  const dec = await import(`./lib/decisions.mjs?skl3=${Date.now()}`);
  const root = mkdtempSync(path.join(os.tmpdir(), 'prepr-skl3-store-'));
  const savedEnv = { d: process.env.CCV3_DECISIONS_FILE, l: process.env.CCV3_DECISION_LOG_FILE, w: process.env.PRE_PR_STAMP_LOCK_WAIT_MS };
  process.env.CCV3_DECISIONS_FILE = path.join(root, 'decisions.json');
  process.env.CCV3_DECISION_LOG_FILE = path.join(root, 'decision-log.jsonl');
  process.env.PRE_PR_STAMP_LOCK_WAIT_MS = '200';
  const repo = makeRepo();
  const key = 'Rev4nchist/Continuous-Claude-v3#900';
  const tap = (step, label) => {
    const spec = { header: 'Q', question: 'q?', options: [{ label }, { label: label === 'Keep open' ? 'Other' : 'Keep open' }] };
    assert.equal(dec.offerWrite({ step, key, head: repo.head, spec, tree: 't'.repeat(40), cwd: '/x' }).ok, true);
    assert.equal(dec.decisionRecord({ step, key, head: repo.head, label, entry: 'cli' }).ok, true);
  };
  const stampFile = path.join(repo.dir, STAMP_REL);
  try {
    tap('review', 'No review, land on CI ($0)'); tap('land', 'Keep open'); tap('paid-round', 'Keep open');
    const store = JSON.parse(readFileSync(process.env.CCV3_DECISIONS_FILE, 'utf8'));
    for (const step of ['review', 'land']) store.decisions[`${step}\n${key}\n${repo.head}`].carriedFrom = 'b'.repeat(40); // what a carry writes
    writeFileSync(process.env.CCV3_DECISIONS_FILE, JSON.stringify(store));
    const read = (step) => dec.decisionRead({ step, key, head: repo.head });
    // A good run keeps the carried rows.
    const good = await prePr(repo, { bodyText: 'Proof type: docs\n' });
    assert.equal(good.result.ok, true, good.result.lines.join('\n'));
    assert.ok(read('review') && read('land'), 'a passing run keeps the carried rows');
    // A failing run (the stamp lock is held) drops them and keeps the tap that was not carried.
    writeFileSync(`${stampFile}.lock`, `${process.pid} held-by-the-test`);
    const bad = await prePr(repo, { bodyText: 'Proof type: docs\n' });
    assert.equal(bad.result.ok, false);
    assert.equal(read('review'), null, 'the carried review pick is gone');
    assert.equal(read('land'), null, 'the carried Land tap is gone');
    assert.ok(read('paid-round'), 'a row that no carry wrote stays');
  } finally {
    for (const [k, v] of [['CCV3_DECISIONS_FILE', savedEnv.d], ['CCV3_DECISION_LOG_FILE', savedEnv.l], ['PRE_PR_STAMP_LOCK_WAIT_MS', savedEnv.w]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    try { unlinkSync(`${stampFile}.lock`); } catch { /* the lock is gone */ }
  }
});

// Counsel T1-C (third read): a carried review pick or Land tap must not outlive a failing run at its head on ANY fail path: the early stops before the run lock
// (summary, run-2 tap), a HEAD that moved during the run, and a drop that fails (the failure is a FAIL detail, never swallowed).
const KEY_C = 'Rev4nchist/Continuous-Claude-v3#900';
async function sklStore() {
  const dec = await import(`./lib/decisions.mjs?sklc=${Date.now()}${Math.random()}`);
  const root = mkdtempSync(path.join(os.tmpdir(), 'prepr-sklc-store-'));
  const saved = { d: process.env.CCV3_DECISIONS_FILE, l: process.env.CCV3_DECISION_LOG_FILE, w: process.env.PRE_PR_STAMP_LOCK_WAIT_MS };
  process.env.CCV3_DECISIONS_FILE = path.join(root, 'decisions.json');
  process.env.CCV3_DECISION_LOG_FILE = path.join(root, 'decision-log.jsonl');
  const restore = () => { for (const [k, v] of [['CCV3_DECISIONS_FILE', saved.d], ['CCV3_DECISION_LOG_FILE', saved.l], ['PRE_PR_STAMP_LOCK_WAIT_MS', saved.w]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } };
  const tap = (step, label, head, { carried = false } = {}) => {
    const spec = { header: 'Q', question: 'q?', options: [{ label }, { label: label === 'Keep open' ? 'Other' : 'Keep open' }] };
    assert.equal(dec.offerWrite({ step, key: KEY_C, head, spec, tree: 't'.repeat(40), cwd: '/x' }).ok, true);
    assert.equal(dec.decisionRecord({ step, key: KEY_C, head, label, entry: 'cli' }).ok, true);
    if (carried) { // what a carry writes
      const store = JSON.parse(readFileSync(process.env.CCV3_DECISIONS_FILE, 'utf8'));
      store.decisions[`${step}\n${KEY_C}\n${head}`].carriedFrom = 'b'.repeat(40);
      writeFileSync(process.env.CCV3_DECISIONS_FILE, JSON.stringify(store));
    }
  };
  const read = (step, head) => dec.decisionRead({ step, key: KEY_C, head });
  return { dec, tap, read, restore };
}

test('SKL4: an early stop before the run lock (summary FAIL, run-2 tap missing) drops the carried pick and Land tap at HEAD and keeps a tap Dave gave directly (T1-C)', async () => {
  // Breaks when: main() stops on summaryBeforeLock or run2BeforeLock and leaves the carried rows: land-decision.mjs check would still exit 0 for a head whose run failed.
  const { tap, read, restore } = await sklStore();
  try {
    const repo = makeRepo();
    tap('review', 'No review, land on CI ($0)', repo.head, { carried: true });
    tap('land', 'Land now', repo.head, { carried: true });
    tap('paid-round', 'Keep open', repo.head); // Dave's own tap at the same head: no carriedFrom
    const { dropCarriedOnEarlyFail } = await import('./pre-pr.mjs');
    for (const fail of [{ step: 'summary', status: 'FAIL', detail: 'no summary file', notes: [] }, { step: 'coderabbit', status: 'FAIL', detail: 'run 2 has no tap', notes: [] }]) {
      tap('review', 'No review, land on CI ($0)', repo.head, { carried: true });
      tap('land', 'Land now', repo.head, { carried: true });
      const out = await dropCarriedOnEarlyFail({ root: repo.dir, earlyFail: fail });
      assert.equal(out.detail, fail.detail, 'a good drop leaves the FAIL text as it was');
      assert.equal(read('review', repo.head), null, `${fail.step}: the carried review pick is gone`);
      assert.equal(read('land', repo.head), null, `${fail.step}: the carried Land tap is gone`);
      assert.ok(read('paid-round', repo.head), `${fail.step}: a row that no carry wrote stays`);
    }
    // A drop that fails shows in the FAIL detail.
    const failed = await dropCarriedOnEarlyFail({ root: repo.dir, earlyFail: { step: 'summary', status: 'FAIL', detail: 'no summary file', notes: [] }, drop: () => ({ ok: false, reason: 'store-locked' }) });
    assert.match(failed.detail, /no summary file/);
    assert.match(failed.detail, /could not be dropped.*store-locked/s);
  } finally { restore(); }
});

test('SKL4b: the real command line, stopped by a missing summary, drops the carried rows at HEAD (T1-C, seat review item B)', async () => {
  // Breaks when: main() stops on summaryBeforeLock and no longer calls dropCarriedOnEarlyFail (the call at pre-pr.mjs main()): SKL4 calls the function by hand and stays green, this row runs the command.
  const { tap, read, restore } = await sklStore();
  try {
    const cfgText = readFileSync(path.join(REPO_ROOT, 'review-router.config.json'), 'utf8');
    const repo = makeRepo({ files: { 'docs/a.md': 'hello\n', 'review-router.config.json': cfgText } });
    tap('review', 'No review, land on CI ($0)', repo.head, { carried: true });
    tap('land', 'Land now', repo.head, { carried: true });
    tap('paid-round', 'Keep open', repo.head);
    const scratch = mkdtempSync(path.join(os.tmpdir(), 'prepr-skl4b-'));
    const body = path.join(scratch, 'body.md');
    writeFileSync(body, 'Proof type: docs\n');
    // A scratch run lock, gate log and counter: the command must never take a grant of the shared run lock.
    const env = { ...process.env, PRE_PR_GATE_LOG: path.join(scratch, 'pre-pr-gates.jsonl'), RUN_LOCK_DIR: path.join(scratch, 'run-locks'), CLAUDE_PROJECT_DIR: '', CCV3_COUNTER_ROOT: '' };
    const r = spawnSync(process.execPath, [path.join(HERE, 'pre-pr.mjs'), '--body', body], { cwd: repo.dir, encoding: 'utf8', env, timeout: 240_000 });
    assert.match(r.stdout, /stopped before the run lock/, `the command took the early stop: ${r.stdout.slice(-300)} ${String(r.stderr).slice(0, 200)}`);
    // CodeRabbit pre-pr-partial-run.test.mjs:555: the run-2 early stop prints the same first words. Only the summary stop says why: this row must prove the summary path.
    assert.match(r.stdout, /stopped before the run lock: the summary check failed/, 'the stop is the missing-summary stop, not the run-2 stop');
    assert.notEqual(r.status, 0);
    assert.equal(read('review', repo.head), null, 'the carried review pick is gone');
    assert.equal(read('land', repo.head), null, 'the carried Land tap is gone');
    assert.ok(read('paid-round', repo.head), 'a tap that no carry wrote stays');
  } finally { restore(); }
});

test('SKL7: a throw inside the run still drops the carried rows at HEAD, and the error goes on (seat review, item C)', async () => {
  // Breaks when: runPrePr has no catch: a throw from resolveConfig, a log write or a step leaves the carried Land tap at a head whose run died (exit 3).
  const { tap, read, restore } = await sklStore();
  try {
    const repo = makeRepo();
    tap('review', 'No review, land on CI ($0)', repo.head, { carried: true });
    tap('land', 'Land now', repo.head, { carried: true });
    tap('paid-round', 'Keep open', repo.head);
    await assert.rejects(prePr(repo, { bodyText: 'Proof type: docs\n', summaryCheck: () => { throw new Error('boom in a step'); } }), /boom in a step/);
    assert.equal(read('review', repo.head), null, 'the carried review pick is gone');
    assert.equal(read('land', repo.head), null, 'the carried Land tap is gone');
    assert.ok(read('paid-round', repo.head), 'a tap that no carry wrote stays');
  } finally { restore(); }
});

test('SKL10: an early refusal while HEAD moves from A to B drops the carried rows at A and at B (CodeRabbit pre-pr.mjs:2586)', async () => {
  // Breaks when: the early-stop cleanup reads only the HEAD of the moment: the stamp removal can wait for a lock for seconds, HEAD moves to B, and the carried Land tap at A, the head that failed, stays.
  const { tap, read, restore } = await sklStore();
  try {
    const repo = makeRepo();
    const headA = repo.head;
    git(repo.dir, 'commit', '-q', '--allow-empty', '-m', 'moved during the stamp removal');
    const headB = git(repo.dir, 'rev-parse', 'HEAD');
    for (const h of [headA, headB]) { tap('review', 'No review, land on CI ($0)', h, { carried: true }); tap('land', 'Land now', h, { carried: true }); }
    tap('paid-round', 'Keep open', headB); // Dave's own tap at B: no carriedFrom
    const { dropCarriedOnEarlyFail } = await import('./pre-pr.mjs');
    const fail = { step: 'summary', status: 'FAIL', detail: 'no summary file', notes: [] };
    const out = await dropCarriedOnEarlyFail({ root: repo.dir, earlyFail: fail, startHead: headA });
    assert.equal(out.detail, fail.detail, 'a good drop leaves the FAIL text as it was');
    for (const h of [headA, headB]) {
      assert.equal(read('review', h), null, `the carried review pick at ${h.slice(0, 7)} is gone`);
      assert.equal(read('land', h), null, `the carried Land tap at ${h.slice(0, 7)} is gone`);
    }
    assert.ok(read('paid-round', headB), 'a tap that no carry wrote stays');
  } finally { restore(); }
});

test('SKL11: a throw in a step after HEAD moved from A to B drops the carried rows at A and at B, and the error goes on (CodeRabbit pre-pr.mjs:2596)', async () => {
  // Breaks when: the catch in runPrePr drops only the HEAD it reads after the throw (B): a run that started at A leaves A, the head it was checking, with its carried Land tap.
  const { tap, read, restore } = await sklStore();
  try {
    const repo = makeRepo();
    const headA = repo.head;
    tap('review', 'No review, land on CI ($0)', headA, { carried: true });
    tap('land', 'Land now', headA, { carried: true });
    let headB = null;
    const summaryCheck = () => { // runs after runPrePrSteps read its start head: move HEAD like a push from another session, then fail
      git(repo.dir, 'commit', '-q', '--allow-empty', '-m', 'moved during the run');
      headB = git(repo.dir, 'rev-parse', 'HEAD');
      tap('review', 'No review, land on CI ($0)', headB, { carried: true });
      tap('land', 'Land now', headB, { carried: true });
      throw new Error('boom after the move');
    };
    await assert.rejects(prePr(repo, { bodyText: 'Proof type: docs\n', summaryCheck }), /boom after the move/);
    for (const h of [headA, headB]) {
      assert.equal(read('review', h), null, `the carried review pick at ${h.slice(0, 7)} is gone`);
      assert.equal(read('land', h), null, `the carried Land tap at ${h.slice(0, 7)} is gone`);
    }
  } finally { restore(); }
});

test('SKL12: a handled signal drops the carried rows at the start head and at HEAD after the lock is freed and before the tree walk, and still exits (CodeRabbit pre-pr.mjs:3023-3031)', async () => {
  // Breaks when: the handler ends the process with no cleanup (a closed console or Ctrl+C leaves a carried Land tap), or the drop moves before the END row and the lock: the old order is children, END row, lock, tree walk.
  const { dec, tap, read, restore } = await sklStore();
  try {
    const repo = makeRepo();
    const headA = repo.head;
    git(repo.dir, 'commit', '-q', '--allow-empty', '-m', 'moved while the run was in a gate');
    const headB = git(repo.dir, 'rev-parse', 'HEAD');
    for (const h of [headA, headB]) { tap('review', 'No review, land on CI ($0)', h, { carried: true }); tap('land', 'Land now', h, { carried: true }); }
    tap('paid-round', 'Keep open', headB); // Dave's own tap: no carriedFrom
    const { handleRunSignal } = await import('./pre-pr.mjs');
    const calls = [];
    const stubs = { root: repo.dir, startHead: headA, now: () => 0, stopChildren: () => calls.push('children'), endRow: (c) => calls.push(`end-row ${c}`), release: () => calls.push('lock'), killTrees: () => calls.push('trees'), exit: (c) => calls.push(`exit ${c}`) };
    handleRunSignal(143, { ...stubs, drop: ({ head }) => { calls.push(`drop ${head.slice(0, 7)}`); return dec.decisionDropCarried({ head }); } });
    assert.deepEqual(calls, ['children', 'end-row 143', 'lock', `drop ${headA.slice(0, 7)}`, `drop ${headB.slice(0, 7)}`, 'trees', 'exit 143'], 'the old order stays; the drop sits between the lock and the tree walk');
    for (const h of [headA, headB]) {
      assert.equal(read('review', h), null, `the carried review pick at ${h.slice(0, 7)} is gone`);
      assert.equal(read('land', h), null, `the carried Land tap at ${h.slice(0, 7)} is gone`);
    }
    assert.ok(read('paid-round', headB), 'a tap that no carry wrote stays');
    // A drop that fails is named on stderr and never stops the exit.
    const warned = [];
    const calls2 = [];
    handleRunSignal(130, { ...stubs, exit: (c) => calls2.push(`exit ${c}`), drop: () => ({ ok: false, reason: 'store-locked' }), warn: (text) => warned.push(text) });
    assert.match(warned.join('\n'), /could not be dropped.*store-locked/s);
    assert.deepEqual(calls2.slice(-1), ['exit 130'], 'the process still exits with the signal code');
    // After a lock refusal the second head is not tried: each try would wait for the lock again, and the process ends soon (seat pre-slot review, should-fix).
    const tried = [];
    handleRunSignal(129, { ...stubs, exit: () => {}, drop: ({ head }) => { tried.push(head.slice(0, 7)); return { ok: false, reason: 'lock' }; }, warn: () => {} });
    assert.deepEqual(tried, [headA.slice(0, 7)], 'the second head is skipped after a lock refusal');
  } finally { restore(); }
});

// The clock and the HEAD read are seams of these two rows: neither reads the wall clock nor waits for git, so machine load cannot change the result.
const signalDropStubs = (root, startHead, headB) => ({ root, startHead, headNow: () => headB, stopChildren: () => {}, endRow: () => {}, release: () => {}, killTrees: () => {}, exit: () => {} });
const twoHeads = () => {
  const repo = makeRepo();
  const headA = repo.head;
  git(repo.dir, 'commit', '-q', '--allow-empty', '-m', 'moved while the run was in a gate');
  return { repo, headA, headB: git(repo.dir, 'rev-parse', 'HEAD') };
};

test('SKL18: the drops of a handled signal share one deadline: the second head gets only the time that the first one left (CodeRabbit PR 1090, pre-pr.mjs:3052)', async () => {
  // Breaks when: each drop gets the full lock wait again: two heads then wait twice, and Windows ends node about 5 s after a closed console, before the tree walk.
  const { handleRunSignal } = await import('./pre-pr.mjs');
  const { repo, headA, headB } = twoHeads();
  let clock = 10_000;
  const waits = [];
  handleRunSignal(143, { ...signalDropStubs(repo.dir, headA, headB), now: () => clock, drop: ({ lockWaitMs }) => { waits.push(lockWaitMs); clock += 1200; return { ok: true }; } });
  assert.deepEqual(waits, [1500, 300], 'the first drop may wait 1.5 s, the second only what is left of that');
});

test('SKL19: with no time left the next head is not dropped and is named on stderr; a wait of 0 is never passed on (decisionDropCarried reads 0 as its 5 s default)', async () => {
  // Breaks when: a used-up deadline still calls the drop: with a wait of 0 the store then waits its default 5 s, longer than before the deadline.
  const { handleRunSignal } = await import('./pre-pr.mjs');
  const { repo, headA, headB } = twoHeads();
  let clock = 10_000;
  const tried = [];
  const warned = [];
  handleRunSignal(143, { ...signalDropStubs(repo.dir, headA, headB), now: () => clock, warn: (text) => warned.push(text), drop: ({ head }) => { tried.push(head); clock += 1500; return { ok: true }; } });
  assert.deepEqual(tried, [headA], 'only the first head is tried');
  assert.match(warned.join('\n'), new RegExp(`could not be dropped.*${headB.slice(0, 7)}: not tried`, 's'));
});

test('SKL14: a handled signal in the middle of a real run drops the carried rows with no seam but the process actions (seat pre-slot review, must-fix 2)', async () => {
  // Breaks when: runPrePrSteps never sets the run state the handler reads (activeRun), or the default drop (the createRequire load of decisions.mjs, the real store) does not work: SKL12 injects root, startHead and drop, so neither shows there.
  const { tap, read, restore } = await sklStore();
  try {
    const repo = makeRepo();
    tap('review', 'No review, land on CI ($0)', repo.head, { carried: true });
    tap('land', 'Land now', repo.head, { carried: true });
    tap('paid-round', 'Keep open', repo.head); // Dave's own tap: no carriedFrom
    const { handleRunSignal } = await import('./pre-pr.mjs');
    const exits = [];
    let during = null;
    const summaryCheck = () => { // runs after runPrePrSteps set its run state: a signal arrives now
      handleRunSignal(143, { stopChildren: () => {}, endRow: () => {}, release: () => {}, killTrees: () => {}, exit: (c) => exits.push(c) });
      during = { review: read('review', repo.head), land: read('land', repo.head), paid: read('paid-round', repo.head) }; // read BEFORE the run ends: the catch of runPrePr would drop them too
      throw new Error('stop the run here');
    };
    await assert.rejects(prePr(repo, { bodyText: 'Proof type: docs\n', summaryCheck }), /stop the run here/);
    assert.deepEqual(exits, [143], 'the handler exited with the signal code');
    assert.equal(during.review, null, 'the carried review pick was dropped by the handler');
    assert.equal(during.land, null, 'the carried Land tap was dropped by the handler');
    assert.ok(during.paid, 'a tap that no carry wrote stays');
  } finally { restore(); }
});

test('SKL16: a signal that arrives after the run returned drops nothing (activeRun is cleared; seat re-review, nit 2)', async () => {
  // Breaks when: runPrePr leaves the run state set: a late signal then drops the carried rows of a run that PASSED, and the stamp it wrote loses its Land tap.
  const { tap, read, restore } = await sklStore();
  try {
    const repo = makeRepo();
    tap('review', 'No review, land on CI ($0)', repo.head, { carried: true });
    tap('land', 'Land now', repo.head, { carried: true });
    const done = await prePr(repo, { bodyText: 'Proof type: docs\n' });
    assert.equal(done.result.ok, true, `the run passed: ${done.result.lines.join('\n')}`);
    assert.ok(read('land', repo.head), 'a good run keeps the carried Land tap');
    const { handleRunSignal } = await import('./pre-pr.mjs');
    const exits = [];
    handleRunSignal(143, { stopChildren: () => {}, endRow: () => {}, release: () => {}, killTrees: () => {}, exit: (c) => exits.push(c) });
    assert.deepEqual(exits, [143], 'the handler still exits');
    assert.ok(read('land', repo.head), 'the carried Land tap of the passed run is still there after the late signal');
    assert.ok(read('review', repo.head), 'and the review pick');
  } finally { restore(); }
});

test('SKL17: the head read of a handled signal is bounded to 1 s and never throws (seat re-review, nit 1)', async () => {
  // Breaks when: the head read in the signal drop has no timeout: a hung git holds the handler, and Windows ends node about 5 s after a closed console before the lock and the tree walk finish.
  const { signalHeadNow } = await import('./pre-pr.mjs');
  const repo = makeRepo();
  assert.equal(signalHeadNow(repo.dir), repo.head, 'a real read returns the HEAD of the folder');
  let seen = null;
  const hung = (command, args, opts) => { seen = { command, args, opts }; return { status: null, error: new Error('spawnSync git ETIMEDOUT') }; };
  assert.equal(signalHeadNow(repo.dir, hung), null, 'a timed-out read gives no head and no throw');
  assert.equal(seen.opts.timeout, 1000, 'the read has a timeout of 1 s');
  assert.deepEqual(seen.args, ['rev-parse', 'HEAD']);
  assert.equal(signalHeadNow(repo.dir, () => { throw new Error('boom'); }), null, 'a throw gives no head');
  assert.equal(signalHeadNow(null), null, 'no folder gives no head');
});

test('SKL15: installRunLockHandlers installs one handler per signal that calls handleRunSignal with the signal code, and removes them (seat pre-slot review, must-fix 2)', async () => {
  // Breaks when: a handler is wired to anything but handleRunSignal, or loses its exit code. The listeners are called directly: emitting SIGINT on this process would reach the test runner too.
  const { installRunLockHandlers } = await import('./pre-pr.mjs');
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  const before = Object.fromEntries([...signals, 'exit'].map((s) => [s, process.listeners(s)]));
  const seen = [];
  const realExit = process.exit;
  const exited = [];
  process.exit = (code) => { exited.push(code); }; // a handler that ignores the `handle` seam would end this test process: it must fail the row instead
  const uninstall = installRunLockHandlers({ handle: (code) => seen.push(code) });
  try {
    for (const signal of signals) {
      const mine = process.listeners(signal).filter((l) => !before[signal].includes(l));
      assert.equal(mine.length, 1, `one new ${signal} listener`);
      mine[0]();
    }
  } finally { uninstall(); process.exit = realExit; }
  assert.deepEqual(exited, [], 'no handler reached process.exit: each one called the injected handle');
  assert.deepEqual(seen, [130, 143, 129], 'each handler passed its exit code to handleRunSignal');
  for (const s of [...signals, 'exit']) assert.deepEqual(process.listeners(s), before[s], `${s}: the listeners are as they were after the uninstall`);
});

test('SKL13: an early refusal that can neither remove the old stamp nor write the void marker says the old stamp may still stand (CodeRabbit pre-pr.mjs:1342)', async () => {
  // Breaks when: removeStampLocked drops the result of writeVoidMarker: the summary refusal then says only "the stamp lock is held" while no marker voids the old stamp.
  const { restore } = await sklStore();
  const repo = makeRepo();
  const stampFile = path.join(repo.dir, STAMP_REL);
  mkdirSync(path.dirname(stampFile), { recursive: true });
  writeFileSync(stampFile, JSON.stringify({ head: 'a'.repeat(40) }));
  writeFileSync(`${stampFile}.lock`, `${process.pid} held-by-the-test`);
  mkdirSync(`${stampFile}.void`); // a folder where the marker file must go: the write fails
  process.env.PRE_PR_STAMP_LOCK_WAIT_MS = '100';
  try {
    const { summaryBeforeLock } = await import('./pre-pr.mjs');
    const summaryCheck = () => ({ result: { step: 'summary', status: 'FAIL', detail: 'no summary file', notes: [] }, sha: null });
    const config = JSON.parse(readFileSync(path.join(REPO_ROOT, 'review-router.config.json'), 'utf8')); // the scratch repo has none, and a missing config ends the check before the stamp removal
    const out = summaryBeforeLock({ root: repo.dir, config, summaryCheck, gateLogFile: path.join(repo.dir, 'gate-log.jsonl') });
    assert.equal(out.status, 'FAIL');
    assert.match(out.detail, /no summary file/);
    assert.match(out.detail, /may still stand/);
    // Control: only the lock is held (the marker can be written): the old text stays.
    rmSync(`${stampFile}.void`, { recursive: true, force: true });
    const out2 = summaryBeforeLock({ root: repo.dir, config, summaryCheck, gateLogFile: path.join(repo.dir, 'gate-log.jsonl') });
    assert.match(out2.detail, /the stamp lock is held: the old stamp was not removed/);
    assert.doesNotMatch(out2.detail, /may still stand/);
  } finally { restore(); try { unlinkSync(`${stampFile}.lock`); } catch { /* the lock is gone */ } }
});

test('SKL9: a void marker that cannot be written is named in the stamp-lock FAIL row (seat review, item H)', async () => {
  // Breaks when: writeVoidMarker swallows its error and the row stays silent: the run says only "lock held" while an older stamp may still stand with no marker to void it.
  const { restore } = await sklStore();
  const repo = makeRepo();
  const stampFile = path.join(repo.dir, STAMP_REL);
  mkdirSync(path.dirname(stampFile), { recursive: true });
  writeFileSync(`${stampFile}.lock`, `${process.pid} held-by-the-test`);
  mkdirSync(`${stampFile}.void`); // a folder where the marker file must go: the write fails
  process.env.PRE_PR_STAMP_LOCK_WAIT_MS = '200';
  try {
    const { writeVoidMarker } = await import('./pre-pr.mjs');
    assert.equal(writeVoidMarker(stampFile), false, 'a failed marker write answers false');
    const bad = await prePr(repo, { bodyText: 'Proof type: docs\n' });
    const row = bad.result.results.find((r) => r.step === 'stamp-lock');
    assert.equal(row?.status, 'FAIL', bad.result.lines.join('\n'));
    assert.match(row.detail, /void marker could not be written/);
    const other = path.join(repo.dir, 'other', 'stamp.json');
    assert.equal(writeVoidMarker(other), true, 'a good marker write answers true');
  } finally { restore(); try { unlinkSync(`${stampFile}.lock`); } catch { /* the lock is gone */ } }
});

test('SKL8: every test file that runs pre-pr in this process or starts the command points the decision store at a temp file (seat review, item A)', () => {
  // Breaks when: a harness calls runPrePr or the command with the account store: a failing run then reads, locks and may rewrite Dave live decisions.json (the account home ignores HOME).
  const runs = /\brunPrePr(?:Steps)?\(|join\(HERE, 'pre-pr\.mjs'\), '--body'/;
  const files = readdirSync(HERE).filter((f) => /\.(?:test|cases)\.mjs$/.test(f));
  assert.ok(files.length > 20, 'the scan found the test files');
  // CodeRabbit pre-pr-partial-run.test.mjs:604: the word alone in a comment or a string is not a store setting. Only an assignment, an env entry or a dropCarried option counts.
  // A setting needs a value: an empty string, undefined or null is no override (seat pre-slot review, should-fix).
  const VALUE = '\\s*(?!(?:\'\'|""|``|undefined\\b|null\\b|[,;})]))\\S';
  const sets = new RegExp(`process\\.env\\.CCV3_DECISIONS_FILE\\s*=(?!=)${VALUE}|\\bCCV3_DECISIONS_FILE\\s*:${VALUE}|\\[DECISIONS_ENV\\]\\s*:${VALUE}|\\bdropCarried\\s*:${VALUE}`, 'm');
  for (const [text, want] of [
    ["process.env.CCV3_DECISIONS_FILE = tmp('x', 'd.json');", true], ["env = { CCV3_DECISIONS_FILE: store }", true], ["const env = { [DECISIONS_ENV]: store };", true], ['await run({ dropCarried: () => ({ ok: true }) })', true],
    ["process.env.CCV3_DECISIONS_FILE = '';", false], ['process.env.CCV3_DECISIONS_FILE = undefined;', false], ["env = { CCV3_DECISIONS_FILE: '' }", false], ['env = { CCV3_DECISIONS_FILE: null }', false], ['dropCarried: undefined', false], ['const x = 1;', false],
  ]) assert.equal(sets.test(text), want, `the setting check on: ${text}`);
  const noComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''); // a setting that sits in a comment is not a setting
  const bad = files.filter((f) => { const t = noComments(readFileSync(path.join(HERE, f), 'utf8')); return runs.test(t) && !sets.test(t); });
  assert.deepEqual(bad, [], `these files run pre-pr and set neither a temp decision store nor a dropCarried seam: ${bad.join(', ')}`);
});

test('SKL5: HEAD moves during the run: the carried rows at the start head and at the new head are both dropped (T1-C)', async () => {
  // Breaks when: runPrePrSteps drops only the start head: the run FAILs on git:stable, and a carried Land tap at the NEW head (the one the card now stands on) stays.
  const { tap, read, restore } = await sklStore();
  try {
    const repo = makeRepo();
    const startHead = repo.head;
    tap('review', 'No review, land on CI ($0)', startHead, { carried: true });
    tap('land', 'Land now', startHead, { carried: true });
    let movedHead = null;
    const envCheck = (o) => { // runs once, before git:stable: move HEAD like a push or a merge from another session would
      git(repo.dir, 'commit', '-q', '--allow-empty', '-m', 'moved during the run');
      movedHead = git(repo.dir, 'rev-parse', 'HEAD');
      tap('review', 'No review, land on CI ($0)', movedHead, { carried: true });
      tap('land', 'Land now', movedHead, { carried: true });
      tap('paid-round', 'Keep open', movedHead);
      return NO_ENV(o);
    };
    const run = await prePr(repo, { bodyText: 'Proof type: docs\n', envCheck });
    assert.equal(run.result.ok, false);
    assert.ok(run.result.results.some((r) => r.step === 'git:stable' && r.status === 'FAIL'), 'the run failed on the moved HEAD');
    for (const h of [startHead, movedHead]) {
      assert.equal(read('review', h), null, `the carried review pick at ${h.slice(0, 7)} is gone`);
      assert.equal(read('land', h), null, `the carried Land tap at ${h.slice(0, 7)} is gone`);
    }
    assert.ok(read('paid-round', movedHead), 'a row that no carry wrote stays');
  } finally { restore(); }
});

test('SKL6: a drop that fails is a FAIL detail of the run, not swallowed (T1-C)', async () => {
  // Breaks when: the { ok: false } of decisionDropCarried is ignored (a try/catch around the call): the run reports no sign that a carried Land tap may still stand.
  const { restore } = await sklStore();
  const repo = makeRepo();
  const stampFile = path.join(repo.dir, STAMP_REL);
  mkdirSync(path.dirname(stampFile), { recursive: true });
  writeFileSync(`${stampFile}.lock`, `${process.pid} held-by-the-test`); // a failing run
  process.env.PRE_PR_STAMP_LOCK_WAIT_MS = '200';
  try {
    const bad = await prePr(repo, { bodyText: 'Proof type: docs\n', dropCarried: () => ({ ok: false, reason: 'store-locked' }) });
    assert.equal(bad.result.ok, false);
    const row = bad.result.results.find((r) => r.step === 'carried-rows');
    assert.equal(row?.status, 'FAIL', bad.result.lines.join('\n'));
    assert.match(row.detail, /store-locked/);
    // A drop that throws is the same.
    const thrown = await prePr(repo, { bodyText: 'Proof type: docs\n', dropCarried: () => { throw new Error('boom'); } });
    assert.match(thrown.result.results.find((r) => r.step === 'carried-rows')?.detail ?? '', /boom/);
  } finally { restore(); try { unlinkSync(`${stampFile}.lock`); } catch { /* the lock is gone */ } }
});
