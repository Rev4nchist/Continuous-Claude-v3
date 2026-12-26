// Tests for the cli-skip step of ship-ask.mjs and the store (card prflow-cli-partial-run-rule, rule B).
// Design note: .claudedocs/e2e-prflow-cli-skip-decision/01-design-note.md. Own file: ship-ask.test.mjs and decisions.test.mjs stay as they are.
// Run: node --test scripts/github/ship-ask-cli-skip.test.mjs
//
// How the unit can fail, and the test that catches it:
//   the store refuses the step, so no offer can be written and no tap recorded                -> S1
//   the question is asked with no flag stamp, or for another head, or for a cap stamp           -> S2
//   the question hides the branch, the head, the runs spent or the unreviewed files             -> S3
//   the allow label is not exact, or no option keeps the CLI review, or recommended is not first -> S3
//   a PR number is accepted (the step binds to a branch)                                         -> S4
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

process.env.CCV3_DECISIONS_FILE = path.join(mkdtempSync(path.join(os.tmpdir(), 'cli-skip-store-')), 'decisions.json');
const { STEPS, offerWrite, decisionRecord, decisionRead, decisionUse, decisionKey } = await import('./lib/decisions.mjs');
const { planOf, STORE_STEP } = await import('./ship-ask.mjs');

const HEAD = 'c'.repeat(40);
const data = (over = {}) => ({ branch: 'feat/x', head: HEAD, stampHead: HEAD, stampSkip: 'flag', runsSpent: 2, unreviewed: 3, ...over });
const SKIP = 'Skip the CLI review for this head';
const KEEP = 'Keep the CLI review';

test('S1: the store knows the step cli-skip: an offer opens, the exact label records, the tap is used once', () => {
  // Breaks when: STEPS lacks cli-skip (offerWrite refuses, decisionRecord has no offer).
  assert.ok(STEPS.includes('cli-skip'));
  assert.equal(STORE_STEP['cli-skip'], 'cli-skip');
  const key = decisionKey({ branch: 'feat/s1' });
  const plan = planOf('cli-skip', data({ branch: 'feat/s1' }), { branch: 'feat/s1' });
  assert.equal(plan.refuse, undefined);
  const w = offerWrite({ step: 'cli-skip', key, head: HEAD, spec: plan.spec });
  assert.equal(w.ok, true, JSON.stringify(w));
  const label = plan.spec.options.map((o) => o.label).find((l) => l.startsWith(SKIP));
  assert.equal(decisionRecord({ step: 'cli-skip', key, head: HEAD, label }).ok, true);
  assert.equal(decisionRead({ step: 'cli-skip', key, head: HEAD })?.label, label);
  assert.equal(decisionUse({ step: 'cli-skip', key, head: HEAD }).ok, true);
  assert.equal(decisionRead({ step: 'cli-skip', key, head: HEAD }), null, 'used up');
});

test('S2: no question without a flag stamp for this head', () => {
  // Breaks when: planOf asks although pre-pr --skip-cr has not written a flag stamp at the branch head.
  for (const over of [{ stampHead: null }, { stampHead: 'd'.repeat(40) }, { stampSkip: 'cap' }, { stampSkip: null }, { stampSkip: 'docs-only' }]) {
    const plan = planOf('cli-skip', data(over), { branch: 'feat/x' });
    assert.ok(plan.refuse, JSON.stringify(over));
    assert.match(plan.refuse, /skip-cr/);
  }
  assert.ok(planOf('cli-skip', { ...data(), missing: true, branch: 'feat/x' }, { branch: 'feat/x' }).refuse, 'a missing branch');
});

test('S5: with no flag stamp the refusal tells the builder that no question is needed and when to ask (card prepr-evidence-gaps, gap 1)', () => {
  // Breaks when: the refusal text drops "No question needed", the default (pre-pr runs the CLI review) or the --skip-cr step to run first.
  const plan = planOf('cli-skip', data({ stampHead: null, stampSkip: null }), { branch: 'feat/x' });
  assert.match(plan.refuse, /^No question needed: pre-pr runs the CLI review by default\./);
  assert.match(plan.refuse, /pre-pr --skip-cr --body <file>/);
  // Card tool-followups-1203, item 1: --skip-cr starts a REAL full run (no question appears before it), so the text must say so and name the START rule.
  assert.match(plan.refuse, /starts a full pre-pr run/);
  assert.match(plan.refuse, /V7\.3 reads and the START word/);
  assert.match(plan.refuse, /question comes after its stamp/i);
});

test('S8: the flag-skip order: no question or record before the run, the tap binds to the head, and it is used once (card tool-followups-1203, the PR 929 CodeRabbit minor on S5)', () => {
  // Breaks when: planOf asks with no stamp (a question before the run), a tap for one head answers another head, or one tap can be used twice at open-pr.
  const key = decisionKey({ branch: 'feat/s8' });
  const other = 'e'.repeat(40);
  // 1. Before the run there is no flag stamp: no question, and the store holds no offer or tap.
  assert.ok(planOf('cli-skip', data({ branch: 'feat/s8', stampHead: null, stampSkip: null }), { branch: 'feat/s8' }).refuse, 'no stamp: no question');
  assert.equal(decisionRead({ step: 'cli-skip', key, head: HEAD }), null, 'nothing recorded before the run');
  // 2. After the run: the question is asked for the stamp head, and the tap is bound to that head.
  const plan = planOf('cli-skip', data({ branch: 'feat/s8' }), { branch: 'feat/s8' });
  assert.equal(plan.refuse, undefined);
  assert.equal(plan.head, HEAD);
  assert.equal(offerWrite({ step: 'cli-skip', key, head: HEAD, spec: plan.spec }).ok, true);
  const label = plan.spec.options.map((o) => o.label).find((l) => l.startsWith(SKIP));
  assert.equal(decisionRecord({ step: 'cli-skip', key, head: HEAD, label }).ok, true);
  assert.equal(decisionRead({ step: 'cli-skip', key, head: other }), null, 'the tap does not answer another head');
  assert.notEqual(decisionUse({ step: 'cli-skip', key, head: other }).ok, true, 'a use for another head is refused');
  assert.equal(decisionRead({ step: 'cli-skip', key, head: HEAD })?.label, label, 'the refused use left the tap in place');
  // 3. Used once, at open-pr: the first use passes, the second finds nothing.
  assert.equal(decisionUse({ step: 'cli-skip', key, head: HEAD }).ok, true);
  assert.notEqual(decisionUse({ step: 'cli-skip', key, head: HEAD }).ok, true, 'a second use is refused');
  assert.equal(decisionRead({ step: 'cli-skip', key, head: HEAD }), null, 'used up');
});

test('S3: the question names branch, head, runs and unreviewed files; two options with the exact labels', () => {
  // Breaks when: a fact is missing from the text, the allow label changes, there is no keep option, or the recommended option is not first.
  const plan = planOf('cli-skip', data(), { branch: 'feat/x' });
  const text = `${plan.spec.header}\n${plan.spec.question}`;
  assert.ok(plan.spec.header.length <= 12);
  assert.ok(plan.spec.question.split('\n').length <= 4);
  for (const fact of ['feat/x', HEAD.slice(0, 7), '2 CLI runs', '3 file']) assert.ok(text.includes(fact), fact);
  assert.equal(plan.spec.options.length, 2);
  const labels = plan.spec.options.map((o) => o.label.replace(/ \(Recommended\)$/, ''));
  assert.deepEqual([...labels].sort(), [KEEP, SKIP].sort());
  // Recommended is the first option: the skip when the cap is spent (no CLI path is left), else keeping the review.
  assert.ok(plan.spec.options[0].label.endsWith('(Recommended)'));
  assert.equal(plan.spec.options[0].label.startsWith(SKIP), true, 'runs spent 2: the skip is recommended');
  const few = planOf('cli-skip', data({ runsSpent: 0 }), { branch: 'feat/x' });
  assert.equal(few.spec.options[0].label.startsWith(KEEP), true, 'no run spent: keep the review');
  assert.equal(plan.key, decisionKey({ branch: 'feat/x' }));
  assert.equal(plan.head, HEAD);
});

test('S5: gatherCliSkip reads the real stamp and run counter of a temp checkout (no --facts)', async () => {
  // Breaks when: the real data path reads the wrong stamp, counter or branch (the S1-S3 tests pass data in by hand and never run it).
  const { execFileSync } = await import('node:child_process');
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const { gatherCliSkip } = await import('./ship-ask.mjs');
  const { crPaths } = await import('./pre-pr.mjs');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cli-skip-repo-'));
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-q', '-b', 'main');
  writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  git('add', '.'); git('commit', '-q', '-m', 'base');
  git('checkout', '-q', '-b', 'feat/s5');
  writeFileSync(path.join(dir, 'b.txt'), 'b\n');
  git('add', '.'); git('commit', '-q', '-m', 'work');
  const head = git('rev-parse', 'HEAD');
  mkdirSync(path.join(dir, '.claude', 'cache', 'pre-pr'), { recursive: true });
  writeFileSync(path.join(dir, '.claude', 'cache', 'pre-pr', 'stamp.json'), JSON.stringify({ head, branch: 'feat/s5', cr_skipped: true, cr_skip_reason: 'flag', results: [] }));
  const counter = crPaths(dir, 'feat/s5').counter;
  mkdirSync(path.dirname(counter), { recursive: true });
  writeFileSync(counter, JSON.stringify({ branch: 'feat/s5', runs: [{ head, outcome: 'failed', complete: false, newCode: true, partial: true, unreviewed: 3 }, { head, outcome: 'failed', complete: false, newCode: true, unreviewed: 5 }, { head, outcome: 'finished', complete: true, newCode: false }] }));
  const before = process.cwd();
  process.chdir(dir);
  try {
    const d = await gatherCliSkip({ branch: undefined });
    assert.equal(d.branch, 'feat/s5');
    assert.equal(d.head, head);
    assert.equal(d.stampHead, head);
    assert.equal(d.stampSkip, 'flag');
    assert.equal(d.runsSpent, 2, 'the row with newCode false is not a spent run');
    assert.equal(d.unreviewed, 5, 'the largest unreviewed count of the rows');
    assert.equal(planOf('cli-skip', d, { branch: 'feat/s5' }).refuse, undefined);
    // A stamp that is not a flag skip: no question.
    writeFileSync(path.join(dir, '.claude', 'cache', 'pre-pr', 'stamp.json'), JSON.stringify({ head, branch: 'feat/s5', cr_skipped: true, cr_skip_reason: 'cap', results: [] }));
    assert.ok(planOf('cli-skip', await gatherCliSkip({ branch: undefined }), { branch: 'feat/s5' }).refuse);
  } finally {
    process.chdir(before);
  }
});

test('S7: the runs spent in the question follow the cap rule of the run counter: a gateFailed row uses no slot, the first one of each Chicago day (card prflow-paid-run-guard, PR 2 item 10)', async () => {
  // Breaks when: gatherCliSkip counts every row with newCode !== false, so the question says "2 CLI runs spent of 2" (and recommends the skip) while the cap has a slot left.
  // The rule is the one of pre-pr.mjs countedRuns on the prepr-speed branch; until it lands here the counter rows are read by ship-ask.mjs itself.
  const { execFileSync } = await import('node:child_process');
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const { gatherCliSkip, cliSkipSpec } = await import('./ship-ask.mjs');
  const { crPaths } = await import('./pre-pr.mjs');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cli-skip-gate-'));
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-q', '-b', 'main');
  writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  git('add', '.'); git('commit', '-q', '-m', 'base');
  git('checkout', '-q', '-b', 'feat/s7');
  const head = git('rev-parse', 'HEAD');
  mkdirSync(path.join(dir, '.claude', 'cache', 'pre-pr'), { recursive: true });
  writeFileSync(path.join(dir, '.claude', 'cache', 'pre-pr', 'stamp.json'), JSON.stringify({ head, branch: 'feat/s7', cr_skipped: true, cr_skip_reason: 'flag', results: [] }));
  const counter = crPaths(dir, 'feat/s7').counter;
  mkdirSync(path.dirname(counter), { recursive: true });
  const row = (over = {}) => ({ head, outcome: 'failed', complete: false, newCode: true, at: '2026-11-03T15:00:00.000Z', ...over });
  const MORNING = '2026-11-03T15:00:00.000Z'; // 09:00 on 3 Nov in Chicago
  const EVENING = '2026-11-04T01:00:00.000Z'; // 19:00 on 3 Nov in Chicago: the same Chicago day, the next UTC day
  const NEXT_DAY = '2026-11-04T07:00:00.000Z'; // 01:00 on 4 Nov in Chicago
  const before = process.cwd();
  process.chdir(dir);
  try {
    const spent = async (rows) => { writeFileSync(counter, JSON.stringify({ branch: 'feat/s7', runs: rows })); return (await gatherCliSkip({ branch: undefined })).runsSpent; };
    assert.equal(await spent([row({ gateFailed: true }), row()]), 1, 'the first gateFailed row of the day uses no slot');
    assert.equal(await spent([row({ gateFailed: true, at: MORNING }), row({ gateFailed: true, at: EVENING }), row()]), 2, 'the second gateFailed row of the same Chicago day counts');
    assert.equal(await spent([row({ gateFailed: true, at: MORNING }), row({ gateFailed: true, at: NEXT_DAY })]), 0, 'a gateFailed row on another Chicago day is free again');
    assert.equal(await spent([row({ gateFailed: true, at: 'soon' }), row()]), 2, 'a time that cannot be read counts (fail closed)');
    assert.equal(await spent([row({ gateFailed: true, complete: true, outcome: 'finished' }), row()]), 2, 'a FINISHED review counts even when a gate failed after it (card prepr-cli-cap-count)');
    assert.equal(await spent([row(), row({ newCode: false, gateFailed: true })]), 1, 'a row with no new code is not a spent run, whatever else it says');
    assert.equal(await spent([row(), row()]), 2, 'two ordinary rows are two runs');
    // Card prepr-cli-slot-provider-failure: a run that reviewed nothing (a provider failure) uses no slot, two per counter file at most.
    assert.equal(await spent([row({ reviewedNothing: true }), row({ reviewedNothing: true }), row()]), 1, 'two reviewedNothing rows use no slot');
    assert.equal(await spent([row({ reviewedNothing: true }), row({ reviewedNothing: true }), row({ reviewedNothing: true })]), 1, 'the third reviewedNothing row counts');
    assert.equal(await spent([row({ reviewedNothing: 'yes' }), row()]), 2, 'only the value true frees a row (fail closed)');
    // The sentence and the recommended option follow the count.
    writeFileSync(counter, JSON.stringify({ branch: 'feat/s7', runs: [row({ gateFailed: true }), row({ unreviewed: 3 })] }));
    const spec = cliSkipSpec(await gatherCliSkip({ branch: undefined }));
    assert.match(spec.question, /1 CLI run spent of 2/);
    assert.equal(spec.options[0].label.startsWith(KEEP), true, 'a slot is left: keeping the CLI review is first');
  } finally {
    process.chdir(before);
  }
});

test('S6: a missing counter reads as UNKNOWN coverage, never as 0 files unreviewed (CodeRabbit, PR 576)', async () => {
  // Breaks when: gatherCliSkip or cliSkipSpec turns "no coverage count on record" into 0 (the question would understate the skipped scope).
  const { execFileSync } = await import('node:child_process');
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const { gatherCliSkip, cliSkipSpec } = await import('./ship-ask.mjs');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cli-skip-nocounter-'));
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-q', '-b', 'main');
  writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  git('add', '.'); git('commit', '-q', '-m', 'base');
  git('checkout', '-q', '-b', 'feat/s6');
  const head = git('rev-parse', 'HEAD');
  mkdirSync(path.join(dir, '.claude', 'cache', 'pre-pr'), { recursive: true });
  writeFileSync(path.join(dir, '.claude', 'cache', 'pre-pr', 'stamp.json'), JSON.stringify({ head, branch: 'feat/s6', cr_skipped: true, cr_skip_reason: 'flag', results: [] }));
  const before = process.cwd();
  process.chdir(dir);
  try {
    const d = await gatherCliSkip({ branch: undefined });
    assert.equal(d.unreviewed, null, 'no counter: unknown, not 0');
    const text = cliSkipSpec(d).question;
    assert.match(text, /unknown/);
    assert.doesNotMatch(text, /left 0 files/);
  } finally {
    process.chdir(before);
  }
  // A real zero stays a zero.
  assert.match(cliSkipSpec({ branch: 'feat/x', head: 'c'.repeat(40), runsSpent: 1, unreviewed: 0 }).question, /left 0 files unreviewed/);
});

// ---- cli-run2 (card shipask-cli-run2-step): a question before a real CLI run 2 on a branch with no PR. Rows R1 to R7. ----
// Why: a real run 2 had no ship-ask question, so Dave's tap came from the builder's own text and left no decision-log row (PR 878, 2026-12-01).
// R1 key and store step; R2 no question for run 1, a reused head or a spent cap; R3 the text and the labels; R4 --branch only; R7 no clash with the flag skip; R6 the real data path.
{
const { CLI_RUN2_LABEL, CLI_RUN2_KEEP_LABEL } = await import('./ship-ask.mjs');
const HEAD = 'a'.repeat(40);
const LAST = 'b'.repeat(40);
const data = (over = {}) => ({ branch: 'feat/x', head: HEAD, lastReviewed: LAST, newCode: true, counted: 1, files: 2, ...over });
const ARGS = { branch: 'feat/x' };

test('R1: the tap is stored under the cli-skip step with its own key, so it never reads as a flag skip', () => {
  // Breaks when: STORE_STEP lacks cli-run2, the key is the plain branch key (pre-pr-gate would read the run-2 tap as a CLI skip), or the exact label does not record.
  assert.equal(STORE_STEP['cli-run2'], 'cli-skip');
  const plan = planOf('cli-run2', data({ branch: 'feat/r1' }), { branch: 'feat/r1' });
  assert.equal(plan.refuse, undefined);
  assert.equal(plan.key, `${decisionKey({ branch: 'feat/r1' })}!run2`);
  assert.notEqual(plan.key, decisionKey({ branch: 'feat/r1' }));
  assert.equal(plan.head, HEAD);
  const w = offerWrite({ step: STORE_STEP['cli-run2'], key: plan.key, head: HEAD, spec: plan.spec });
  assert.equal(w.ok, true, JSON.stringify(w));
  const label = plan.spec.options[0].label;
  assert.equal(decisionRecord({ step: 'cli-skip', key: plan.key, head: HEAD, label }).ok, true);
  assert.equal(decisionRead({ step: 'cli-skip', key: plan.key, head: HEAD })?.label, label);
  assert.equal(decisionRead({ step: 'cli-skip', key: decisionKey({ branch: 'feat/r1' }), head: HEAD }), null, 'the plain flag-skip key holds no decision');
  assert.equal(decisionUse({ step: 'cli-skip', key: plan.key, head: HEAD }).ok, true);
  assert.equal(decisionRead({ step: 'cli-skip', key: plan.key, head: HEAD }), null, 'used up');
});

test('R2: no question for a run 1, a head that pre-pr reuses, or a spent cap', () => {
  // Breaks when: planOf asks although pre-pr starts no real run 2 (nothing finished before, no new code since the last reviewed head, 2 runs spent).
  const first = planOf('cli-run2', data({ lastReviewed: null, counted: 0 }), ARGS);
  assert.match(first.refuse ?? '', /^No question needed: pre-pr runs CLI run 1 by default/);
  const reuse = planOf('cli-run2', data({ newCode: false }), ARGS);
  assert.match(reuse.refuse ?? '', /^No question needed: pre-pr reuses the saved CLI output for bbbbbbb/);
  assert.match(reuse.refuse ?? '', /no run starts/);
  const spent = planOf('cli-run2', data({ counted: 2 }), ARGS);
  assert.match(spent.refuse ?? '', /2 of 2 CLI runs are spent on feat\/x/);
  assert.match(spent.refuse ?? '', /cap-override/);
  assert.ok(planOf('cli-run2', { ...data(), missing: true }, ARGS).refuse, 'a missing branch');
});

test('R3: the question names branch, head, last reviewed head, run number and the cost; the labels are exact', () => {
  // Breaks when: a fact is missing from the text, the run label changes, there is no option that spends nothing, or the recommended option is not first.
  const plan = planOf('cli-run2', data(), ARGS);
  const text = `${plan.spec.header}\n${plan.spec.question}`;
  assert.ok(plan.spec.header.length <= 12, plan.spec.header);
  assert.ok(plan.spec.question.split('\n').length <= 4);
  for (const fact of ['feat/x', 'aaaaaaa', 'bbbbbbb', 'run 2 of 2', '2 files', '$0.50']) assert.ok(text.includes(fact), fact);
  assert.equal(plan.spec.options.length, 2);
  assert.equal(plan.spec.options[0].label, `${CLI_RUN2_LABEL} (Recommended)`);
  assert.equal(plan.spec.options[1].label, CLI_RUN2_KEEP_LABEL);
  assert.equal(CLI_RUN2_LABEL, 'Run CLI review 2');
  const unknown = planOf('cli-run2', data({ files: null }), ARGS);
  assert.match(unknown.spec.question, /unknown/);
  assert.doesNotMatch(unknown.spec.question, /\$0\.00/, 'an unread file count is never $0.00');
});

test('R4: the step takes --branch, not --pr', () => {
  // Breaks when: the CLI accepts a PR number for cli-run2 (the step binds to a branch and a head).
  const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'ship-ask.mjs');
  const r = spawnSync(process.execPath, [script, 'cli-run2', '--pr', '5', '--json'], { encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /cli-run2 takes --branch, not --pr/);
});

test('R7: a run-2 record never answers the flag-skip read of pre-pr-gate, and a flag-skip tap never answers the run-2 key', () => {
  // Breaks when: the run-2 label matches the skip label (pre-pr-gate CLI_SKIP_LABEL regex), or the two keys share a record.
  // The gate reads { step: 'cli-skip', key: decisionKey({ branch }), head } and accepts only the skip label (pre-pr-gate.ts, usedCliSkip).
  const gateRead = (branch, head) => decisionRead({ step: 'cli-skip', key: decisionKey({ branch }), head });
  const run2 = planOf('cli-run2', data({ branch: 'feat/r7' }), { branch: 'feat/r7' });
  offerWrite({ step: 'cli-skip', key: run2.key, head: HEAD, spec: run2.spec });
  assert.equal(decisionRecord({ step: 'cli-skip', key: run2.key, head: HEAD, label: run2.spec.options[0].label }).ok, true);
  assert.equal(gateRead('feat/r7', HEAD), null, 'the gate read of the plain key finds no run-2 record');
  assert.equal(/^Skip the CLI review for this head/.test(CLI_RUN2_LABEL), false);
  const skip = planOf('cli-skip', { branch: 'feat/r7', head: HEAD, stampHead: HEAD, stampSkip: 'flag', runsSpent: 2, unreviewed: 1 }, { branch: 'feat/r7' });
  offerWrite({ step: 'cli-skip', key: decisionKey({ branch: 'feat/r7' }), head: HEAD, spec: skip.spec });
  decisionRecord({ step: 'cli-skip', key: decisionKey({ branch: 'feat/r7' }), head: HEAD, label: skip.spec.options[0].label });
  assert.equal(decisionRead({ step: 'cli-skip', key: run2.key, head: HEAD })?.label, run2.spec.options[0].label, 'the run-2 record is its own row');
  assert.match(gateRead('feat/r7', HEAD)?.label ?? '', /^Skip the CLI review for this head/, 'the plain key holds only the skip tap');
});

test('R6: gatherCliRun2 reads a real temp checkout: new code asks, a docs-only commit after the last reviewed head does not', async () => {
  // Breaks when: the real data path reads the wrong counter, ignores carriesNewCode, or counts a reused row as a spent run (the counter holds one).
  const { gatherCliRun2 } = await import('./ship-ask.mjs');
  const { crPaths } = await import('./pre-pr.mjs');
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cli-run2-repo-'));
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-q', '-b', 'main');
  const config = JSON.parse(execFileSync('git', ['show', 'HEAD:review-router.config.json'], { cwd: repoRoot, encoding: 'utf8', windowsHide: true }));
  writeFileSync(path.join(dir, 'review-router.config.json'), JSON.stringify({ ...config, oneTap: 'shadow' })); // with "on" no question comes, and RN23 tests that
  writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  git('add', '.'); git('commit', '-q', '-m', 'base');
  git('update-ref', 'refs/remotes/fork/main', 'HEAD');
  git('checkout', '-q', '-b', 'feat/r6');
  mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  writeFileSync(path.join(dir, 'scripts', 'a.mjs'), 'export const a = 1;\n');
  git('add', '.'); git('commit', '-q', '-m', 'code');
  const reviewed = git('rev-parse', 'HEAD');
  const counter = crPaths(dir, 'feat/r6').counter;
  mkdirSync(path.dirname(counter), { recursive: true });
  writeFileSync(counter, JSON.stringify({ branch: 'feat/r6', runs: [{ head: reviewed, outcome: 'finished', complete: true, newCode: true }, { head: reviewed, outcome: 'finished', complete: false, newCode: true, reused: true }] }));
  const before = process.cwd();
  process.chdir(dir);
  try {
    writeFileSync(path.join(dir, 'notes.md'), 'docs only\n');
    git('add', 'notes.md'); git('commit', '-q', '-m', 'docs');
    const docs = await gatherCliRun2({ branch: undefined });
    assert.equal(docs.lastReviewed, reviewed);
    assert.equal(docs.counted, 1);
    assert.equal(docs.newCode, false, 'a docs-only commit is no new code: pre-pr reuses');
    assert.ok(planOf('cli-run2', docs, { branch: 'feat/r6' }).refuse);
    writeFileSync(path.join(dir, 'scripts', 'b.mjs'), 'export const b = 2;\n');
    git('add', 'scripts/b.mjs'); git('commit', '-q', '-m', 'more code');
    const code = await gatherCliRun2({ branch: undefined });
    assert.equal(code.newCode, true);
    assert.equal(planOf('cli-run2', code, { branch: 'feat/r6' }).refuse, undefined);
    assert.equal(code.files, 3, 'the changed files against fork/main: scripts/a.mjs, scripts/b.mjs, notes.md');
  } finally {
    process.chdir(before);
  }
});
}
