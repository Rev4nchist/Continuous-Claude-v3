// Tests for the cli-run2 step of ship-ask.mjs (card shipask-cli-run2-step).
// Why: a real CLI run 2 on a branch with no PR has no ship-ask question (cli-skip says "No question needed", paid-round needs --pr N),
// so Dave's tap came from the builder's own text and left no row in the decision log (2026-12-01, PR 878).
// Run: node --test scripts/github/ship-ask-cli-run2.test.mjs
//
// How the unit can fail, and the test that catches it:
//   the question is not asked for a real run 2, or is asked for run 1, a reused head or a spent cap  -> R2, R5
//   the tap is stored under a key that the flag skip of pre-pr-gate reads (a run-2 tap skips the CLI) -> R1
//   the store refuses the step, so no offer opens and no tap records                                  -> R1
//   the question hides the branch, the head, the last reviewed head, the run number or the cost       -> R3
//   the run label is not exact, no option keeps the cost at zero, or recommended is not first         -> R3
//   a PR number is accepted (the step binds to a branch)                                              -> R4
//   the real data path reads the wrong counter, or asks for a head that pre-pr would reuse            -> R6
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

process.env.CCV3_DECISIONS_FILE = path.join(mkdtempSync(path.join(os.tmpdir(), 'cli-run2-store-')), 'decisions.json');
const { offerWrite, decisionRecord, decisionRead, decisionUse, decisionKey } = await import('./lib/decisions.mjs');
const { planOf, STORE_STEP, CLI_RUN2_LABEL, CLI_RUN2_KEEP_LABEL } = await import('./ship-ask.mjs');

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

test('R6: gatherCliRun2 reads a real temp checkout: new code asks, a docs-only commit after the last reviewed head does not', async () => {
  // Breaks when: the real data path reads the wrong counter, ignores carriesNewCode, or counts a reused row as a spent run (the counter holds one).
  const { gatherCliRun2 } = await import('./ship-ask.mjs');
  const { crPaths } = await import('./pre-pr.mjs');
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cli-run2-repo-'));
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd: dir, encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-q', '-b', 'main');
  writeFileSync(path.join(dir, 'review-router.config.json'), execFileSync('git', ['show', 'HEAD:review-router.config.json'], { cwd: repoRoot, encoding: 'utf8', windowsHide: true }));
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
    git('add', '.'); git('commit', '-q', '-m', 'docs');
    const docs = await gatherCliRun2({ branch: undefined });
    assert.equal(docs.lastReviewed, reviewed);
    assert.equal(docs.counted, 1);
    assert.equal(docs.newCode, false, 'a docs-only commit is no new code: pre-pr reuses');
    assert.ok(planOf('cli-run2', docs, { branch: 'feat/r6' }).refuse);
    writeFileSync(path.join(dir, 'scripts', 'b.mjs'), 'export const b = 2;\n');
    git('add', '.'); git('commit', '-q', '-m', 'more code');
    const code = await gatherCliRun2({ branch: undefined });
    assert.equal(code.newCode, true);
    assert.equal(planOf('cli-run2', code, { branch: 'feat/r6' }).refuse, undefined);
    assert.equal(code.files, 3, 'the changed files against fork/main: scripts/a.mjs, scripts/b.mjs, notes.md');
  } finally {
    process.chdir(before);
  }
});
