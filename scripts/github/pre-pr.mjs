#!/usr/bin/env node
/**
 * pre-pr.mjs: run every check BEFORE a CCv3 pull request opens (review budget, 2026-10-27).
 * Why: CodeRabbit allows 8 PR reviews per hour for the one Rev4nchist identity, and fewer as the 7-day
 * count rises. Each opening review and each `@coderabbitai review` costs one. Work that is not pushed costs
 * nothing, so the gates, the Evidence block and one CLI review run here first.
 * Facts and flow: .claudedocs/2026-10-27-coderabbit-review-budget.md.
 *
 * Usage: node scripts/github/pre-pr.mjs --body <evidence-draft.md> [--base main] [--skip-cr] [--keep-going] [--cr-timeout-min N] [--json]
 *        node scripts/github/pre-pr.mjs --preflight --body <evidence-draft.md> [--base main] [--json]
 * --preflight runs only the quick checks (summary, git, changes, evidence, env, cheap gates) and exits: no run lock, no CLI review, no stamp, no runs.jsonl or
 * gate-log row, and an old stamp stays. Run it before the START word: a run that would fail in under a minute then fails with no grant spent (card prepr-preflight).
 * A review takes 4 to 10 minutes (the gates 3 to 5), and a foreground tool call may be cut off before that. Run this script in
 * the background (Bash run_in_background) and read its log when the exit notice arrives. It prints a progress line
 * to stderr each minute while `cr` runs, and streams the review to e2e/<date>-pre-pr-cr-<sha7>.running.txt.
 *   --body     the draft PR body (the Evidence block from pr-and-commit-style.md). Required.
 *   --base     the base branch. Default main. It is compared as a LOCAL ref, and as fork/<base> after a bounded
 *              (30 s) `git fetch fork <base>` that runs first. A failed fetch keeps the last-fetched fork ref, says so
 *              on the git:behind line, and never fails the run by itself.
 *              The body file is edited in one case: after a merge of the base the GREEN line names the old head. When the
 *              evidence has no other problem, that commit is an ancestor of HEAD, nothing but a clean merge of the base
 *              came after it (no own commit, no hand-resolved conflict) and every other step passed, the sha
 *              after "@" on the GREEN line becomes the HEAD short sha (line endings kept; RED never changes), a NOTE
 *              "GREEN updated <old> -> <new>" is printed, and the stamp holds the hash of the new file.
 *   --skip-cr  do not run the CodeRabbit CLI review. The stamp records cr_skipped and cr_skip_reason "flag",
 *              and the pre-pr-gate hook denies such a stamp. Use it to test this script, not to open a PR.
 *   --cr-timeout-min N  the hard time limit of the CodeRabbit review in minutes (default 30; env PRE_PR_CR_TIMEOUT_MIN).
 *              The floor is 15: a lower value is ignored with a warning and the limit stays 30.
 *   --keep-going  run every gate after a FAIL. By default (Dave, 2026-11-04) the run stops at the first FAIL: the git, changes and
 *              evidence checks always report, the gates run cheap ones first (`cheap: true`), and after a FAIL each later gate is a
 *              SKIP line "not run: <step> failed" and the zizmor, osv and pssa advisories do not start. One FAIL does not stop the
 *              gates: a stale GREEN sha that a clean merge of the base made and updateGreen can rewrite (the gates settle it).
 *              A git:behind FAIL still ends the run with --keep-going (a behind head gets no stamp): merge fork/<base> by V7.10 first.
 *              A CLI run 2 that needs the tap and has none (coderabbit:run2) ends the run too.
 *   --json    print one JSON document, not lines.
 * Steps, one PASS / FAIL / SKIP / NOTE line each: git:branch, git:clean, git:behind, changes, evidence,
 * env (only when something is wrong, see below), gate:<id> (the gates of every surface the diff touches, SURFACES below), coderabbit, git:stable (the last step: HEAD
 * and the tracked files are unchanged since the start; a failed git call is a FAIL). NOTE lines follow the
 * gates: a surface with no automatic gate, a changed file no surface owns, an opc source change with no test.
 * A NOTE zizmor line follows when the diff touches .github/workflows/*.yml: counts by severity and the top 3 file:line items from
 * `zizmor --offline --format json` (CCV3_ZIZMOR or ~/tools/review-scanners/zizmor/<ver>/bin/zizmor.exe; config .github/zizmor.yml).
 * It is advisory in a one-week trial and never fails the run; a missing binary is a skip note (scripts/github/lib/zizmor-advisory.mjs).
 * A NOTE osv line follows on every run that has a tracked lockfile (package-lock.json, uv.lock, requirements.txt): the high/unscored
 * advisory groups of `osv-scanner scan source --format json` against scripts/ratchets/osv-baseline.json (new, drift, fixed). It needs the
 * network; a network failure, a missing binary or a missing baseline is a skip note (CCV3_OSV; scripts/github/lib/osv-advisory.mjs).
 * A NOTE pssa line follows when the diff touches an existing .ps1: PSScriptAnalyzer findings with PSScriptAnalyzerSettings.psd1
 * (CCV3_PSSA; scripts/github/lib/pssa-advisory.mjs). Both are advisory in the same trial and never fail the run.
 * The env step (scripts/github/lib/env-step.mjs) runs after the evidence check and before the gates. A gate that will run and
 * cannot find a package it needs (esbuild bin, vitest, pg, @playwright/test, typescript) makes ONE FAIL line "ENV: <gate> needs
 * <package>. Tried <folders>. This is the environment, not your change. Fix: ..." and that gate does not run. A branch that changes
 * .claude/hooks/package-lock.json in a worktree with no install of its own FAILs with its own text. Installed typescript that differs
 * from the lock is a NOTE only. The primary checkout and CI have everything, so the step prints nothing there. Gate children get
 * NODE_PATH with the primary's node_modules when the worktree has no install of its own, and a gate that fails with
 * MODULE_NOT_FOUND gets the ENV: prefix on its FAIL line.
 * A step FAILs when:
 *   - the branch is main, the base or detached; the tree has an edited, staged or untracked file;
 *     HEAD is behind the local base or behind fork/<base> (fetched first; the last-fetched ref if the fetch fails);
 *     no file differs from the base;
 *   - the Evidence in the body has a problem READY would report, the body cannot be read, a docs type has a
 *     non-docs changed file, or the GREEN line does not name HEAD;
 *   - a gate exits non-zero, times out, cannot start, or (the hooks build) leaves dist changed or untracked;
 *   - the CLI review does not finish (non-zero exit, timeout, no complete event), reports outcome failed or unreviewed
 *     files, sends an error event, has a status or complete record of awaiting_confirmation or action_required
 *     (a finding that quotes those words does not count), its run counter file is unreadable, or another CodeRabbit
 *     step holds the run lock for this branch (a run is in progress). Findings read
 *     before a failure are kept in the output and the log.
 * The coderabbit step SKIPs, and the stamp records cr_skipped true and cr_skip_reason, when: "flag" (--skip-cr),
 * "cap" (the 2 counted runs of this branch are used: a script limit on runs with new code; a run on a head whose own commits since
 * the last reviewed head touch only docs, evidence, PR body or test-snapshot files is not counted; the stamp also holds cr_finished_runs, the runs that finished with a PASS
 * event), "cli-missing" (cr cannot start: ENOENT or EINVAL; no run is spent), "cli-error" (cr usage or cr failed in another
 * way: exit code, timeout, auth error, EACCES; no run is spent; a retry costs nothing), "rate-limited" (`cr usage --agent`
 * reports no included review left; no run is spent; the stamp also holds cr_retry_minutes), "no-changes" (the CLI saw an
 * empty --committed scope; the run is given back), "docs-only" (every changed file is docs, the same test the evidence step uses, and the
 * CLI sent only the error "No files to review" because .coderabbit.yaml path_filters exclude docs/**; the run is given back; the stamp also
 * holds cr_docs_only true; any other error, or any non-docs changed file, stays a FAIL), "cli-cap" (today's paid CLI spend reached
 * coderabbit.cli_daily_cap_usd in review-router.config.json; no run is spent), "answer-key" (the diff holds a path of the REVIEW.md answer-key globs, old or new side:
 * no CLI review may read it; no lock, no run; the stamp also holds cr_answer_key true and answer_key_paths N >= 1; the internal review and a seat diff read replace
 * the CLI; a list or a path list the guard cannot read stays a FAIL), "demoted" (the risk band of the head is in coderabbit.demoted.prepr_cli, an engine
 * record of the counted or a proved version exists for the head, and band-state does not re-promote the band; see eval/review-eval/band-state.mjs; the
 * hook does not know this reason yet and denies it) or "earlier-step-failed". The hook accepts "cli-missing",
 * "cli-cap", "cap" with cr_finished_runs >= 1, "rate-limited" with a retry time, "docs-only" with cr_docs_only and docs_verified both
 * true, and "answer-key" with cr_answer_key true and answer_key_paths a whole number >= 1. It denies the rest, including "cli-error".
 * Cost estimate (Dave, 2026-11-06): after `cr usage --agent`, the step prints one line with every changed file x $0.25 (the estimate errs
 * high: no file is left out). Remaining 0 stays a SKIP "rate-limited" with no run (Dave: no billed run on an empty allowance). Only an
 * unavailable usage read (count unknown) adds today's paid CLI spend: over the cap is a SKIP "cli-cap"; under it the run starts as before
 * (it may bill). With no cap or no file list the run starts as before. Remaining above 0 is unchanged.
 * Spend log: CLI 0.9.0 bills usage credits past the free hourly allowance with no flag and no prompt. When the complete record
 * carries usageCost with costCents above 0, the step appends one {kind: "cli"} row to ~/.claude/state/coderabbit-paid.jsonl
 * (cr-paid.mjs recordCliSpend) and prints "billed $X.XX" in its line. Before a run it sums today's cli rows (America/Chicago).
 * A cap key that is missing or not a number means no cap.
 * Order (card prflow-prepr-speed): the CodeRabbit step starts BEFORE the first test gate when every fast step passed (summary, git, changes,
 * evidence, env) and no stale GREEN waits for the gates. The review child writes to files (.running.txt, .running.txt.err), so it runs on while a
 * gate blocks the event loop; the gates run beside it and the run waits for the review before git:stable. A gate FAIL prints "gate <id> FAILED;
 * waiting for the CLI review to end so its output is saved" and the review is NOT stopped. The counter row of that review gets gateFailed: it
 * is never a finished run. It uses a slot when its review finished (complete true: a finished review spends a review); it uses no slot only when the review did not finish (one such row per branch per Chicago day). PRE_PR_SERIAL_CR=1 restores the old order (gates, then review).
 * The base is PINNED: baseCommit = git merge-base HEAD fork/<base> (local base with no fork ref), read once after the fetch. The changes step, the
 * answer-key guard and "cr review --base-commit" use it, so a move of the base ref during the run changes nothing the run reads. The stamp holds
 * base_commit. Only HEAD is checked at the last moment. --wait-lock (or PRE_PR_WAIT_LOCK=1) waits up to 60 minutes for a run-lock place in turn.
 * Run-lock lines on stderr: PRE-PR START pid <pid> head <sha8> <heavy|light> free <GB> load <pct> mode <warn|grant>, PRE-PR END pid <pid> head <sha8>
 * <PASS|FAIL> <first failing step> <minutes>; both are also rows of run-locks/runs.jsonl.
 * A failed node --test gate runs each failed file alone once (lib/rerun-alone.mjs): all pass alone = FLAKE, the gate is PASS and the console, the
 * stamp, the gate row and the END row name each file; a fail alone = REAL. vitest gates and app gates are never rerun.
 * Exit 0 = no step failed and a stamp was written. Exit 1 = a step failed (any old stamp is removed).
 * The stamp of an earlier run goes when the base is pinned, so a run that dies later leaves none. A stop before that (exit 75, --preflight) keeps it.
 * Exit 2 = bad usage (no --body, or the body file cannot be read). Exit 3 = an internal error (an exception inside the run,
 * for example a missing review-router.config.json); the message goes to stderr.
 * Files (all under the gitignored .claude/cache/):
 *   pre-pr/summary.md                      the plain summary the session writes first (step 0, lib/pr-summary.mjs): one "Label: text" line for each of Branch, Head, Base, Problem, Change, You will see, Risk (starts Low, Medium or High), Not included; summary_sha256 in the stamp is its hash
 *   pre-pr/stamp.json                      read by the pre-pr-gate hook: { head, branch, at, body_sha256,
 *                                          cr_skipped, cr_skip_reason, cr_docs_only, docs_verified, cr_retry_minutes, cr_finished_runs, results }
 *   pre-pr/cr-runs-<branch>.json           the CLI runs used on this branch (cap 2 runs with new code; each row has newCode). Keyed on the branch
 *                                          name and its first own commit: a merge of main keeps the count, a rebase starts a new one.
 *   pre-pr/cr-lock-<branch>.json           { pid, head, at }, held for the whole CodeRabbit step; a second step on the
 *                                          branch FAILs while it is held; a lock whose pid is dead is replaced.
 *   The counter and the lock sit in the primary checkout's cache (git's common dir), so every worktree shares them.
 *   e2e/<date>-pre-pr-<shortsha>-<HHMMSS>.log  the full log (the local time is in the name: a re-run keeps the earlier log)
 *   e2e/<date>-pre-pr-cr-<shortsha>.txt    the CLI review output for the head (reused, never run twice)
 * The CLI review is advisory: its findings are listed and never fail the step. The step fails only when the run is not
 * complete (see the FAIL causes above). It never passes --use-credits or --api-key.
 * Known limits: the stamp and the hook stop an accident, not a forged stamp or a PR opened another way.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, closeSync, createWriteStream, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { netCheck } from './lib/net-check.mjs';
import { findOsv as defaultFindOsv, osvAdvisory } from './lib/osv-advisory.mjs';
import { findPssa as defaultFindPssa, pssaAdvisory } from './lib/pssa-advisory.mjs';
import { findZizmor as defaultFindZizmor, zizmorAdvisory } from './lib/zizmor-advisory.mjs';
import { killChild, killTree, recordBorn, stopByHandle } from './lib/proc.mjs';
import { withLock } from './lib/file-lock.mjs';
import { childEnv, envPrefix, envStep } from './lib/env-step.mjs';
import { primaryRoot, primaryRootStrict } from '../lib/resolve-deps.mjs';
import { spawnDetachedHidden } from '../lib/spawn-hidden.mjs';
import { openRunTemp } from '../lib/run-temp.mjs';
import { windowsTests } from './test-scripts-list.mjs';
import { rerunAlone, tapFailure } from './lib/rerun-alone.mjs';
import { applyFlakeCap } from './lib/node-flake-cap.mjs';
import { appendGateRows, gateLogPath, gateRows, logsDir } from './lib/gate-log.mjs';
import { checkSummary } from './lib/pr-summary.mjs';
import { treeCheckGates } from './lib/tree-checks.mjs';
import { classify, matchGlob } from './review-router.mjs';
import { appContractFromMain, parseProof, proofProblems } from './review-status.mjs';
import { cliCapCheck, cliCapLine, cliCapOf, recordCliSpend, releaseCliReservation, reserveCliSpend } from './cr-paid.mjs';
import { FLAG_USD, capFlagText, claimCapOverride, hasCapOverride, noTapText, takeCapFlags } from './lib/cap-override.mjs';
import { STANDING_TEXT, askRun2Line, claimCliRun2, hasRun2Tap, lastReviewedOf, noRun2TapText, run2Needed, standingCount, standingRun2, whyTapText } from './lib/cli-run2.mjs';
import { defaultOpenPr, mergeBase, ownerRepo } from './lib/merge-base.mjs';
import { loadStricterConfig } from './config-stricter.mjs';
import { ANSWER_KEY_GLOBS, answerKeyGlobs, answerKeyCheck, slashLower } from './lib/answer-paths.mjs';
import { stateRoot } from './local-review/record.mjs';
import { BAND_SET_FILES, REVIEWER_SET_DIR, REVIEWER_SET_FILES } from '../eval/review-eval/engine-version.mjs';
import { demotedDecision, liveRecordsRoot, savePair } from '../eval/review-eval/band-state.mjs';
import { acquire as acquireRunLock, lockMode, logRun, releaseSync as releaseRunLockSync, setHeavy, setPhase, waitForGrant } from '../coordination/run-lock.mjs';

// killTree moved to lib/proc.mjs so cursor-review.mjs need not import this file. Kept here for existing importers.
export { killTree };

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT_ROOT = path.resolve(HERE, '..', '..');
const MIN = 60_000;

// Card prepr-review-eval-ci-only. Six review-eval files start git many times (seed.cases.mjs line 72). On Windows they took about 23 min
// in all, over the 10 min gate limit. The Linux CI job (ccv3-checks.yml) runs the whole folder in about 30 s, so pre-pr leaves these to CI
// and says so. Every other file gets a limit of its own: --test-timeout cancels one slow file and names it.
export const REVIEW_EVAL_CI_ONLY = ['fix-chains', 'mine-szz', 'seed-shard-1', 'seed-shard-2', 'seed-shard-3', 'seed-shard-4'].map((n) => `${n}.test.mjs`);
// 5 min, not 2: node runs the files side by side, and engine-version.test.mjs takes 79 s alone but over 120 s beside the others (run of 2026-11-30).
export const REVIEW_EVAL_FILE_LIMIT_MS = 5 * MIN;
const REVIEW_EVAL_DIRS = ['scripts/eval/review-eval', 'scripts/eval/review-eval/rubrics'];
export const reviewEvalGateArgs = (files, limitMs = REVIEW_EVAL_FILE_LIMIT_MS) => ['--test', `--test-timeout=${limitMs}`, ...files];
/** The named test files of the gate. A read that fails falls back to the folder globs, which run every file (CI-only files too). */
export function reviewEvalFiles(root = path.resolve(HERE, '..', '..')) {
  try {
    return REVIEW_EVAL_DIRS.flatMap((d) => readdirSync(path.join(root, d)).filter((f) => f.endsWith('.test.mjs') && !REVIEW_EVAL_CI_ONLY.includes(f)).sort().map((f) => `${d}/${f}`));
  } catch { return null; }
}
// Card prepr-hooks-git-heavy. The SERIAL pass is for hooks test files that fail beside load, git or not. Ten start git many times. Beside the
// other 256 they need 45 to 70 s a row against the 30 s test limit (one took 55 s), and the flake ledger fails a run on the second retry row in
// 7 days. Measured on 2026-11-30 (.claudedocs/e2e-prepr-hooks-git-heavy/): the ten git files one after another take 430 s with no test over 7 s,
// the rest take 190 s. So the main pass leaves them out and a second pass (gate hooks-vitest-git) runs them one at a time. Same retry, time
// limit and reporters; CI keeps its one plain run. Two more are not git: flake-ledger.test.ts starts real vitest runs (15 s alone, 29.0 s beside
// the rest). lane-context-end.test.ts was on this list too (fails 3 of 3 attempts beside two other pre-prs, passes alone in 1.7 s). Card
// lane-context-end-clock found the cause: two rows raced real time (process age over the 3 s hook limit, a 4000 ms timer). Its rows now run on a
// test clock, so it left the list. The second pass took 921 s beside two other pre-prs: 30 min limit.
export const HOOKS_SERIAL_FILES = [
  'decision-gate-content-scan', 'coderabbit-guard-answer-paths', 'decision-gate-app-repos-chain', 'decision-gate-app-repos-roundtrip',
  'claim-target-cache-canonical', 'decision-gate-app-repos-git', 'pre-pr-gate-stricter', 'decision-gate-push-cd-target-cmd', 'shell-parser-c2a',
  'destructive-command-guard-scoped-cleanup', 'flake-ledger',
  // Card prepr-dg-serial-load: both spawn git per row. Alone they take 9.8 s and 5.3 s (slowest row 110 ms and 1.95 s); beside a pre-pr a row hit
  // the 30 s limit (spawnSync git ETIMEDOUT, 5 retry rows in 7 days), and the flake ledger fails a whole run on the second row (.claudedocs/e2e-dg-serial-under-load/).
  'decision-gate', 'decision-gate-cap-override',
  // Card trace-boot-spawn-serial: 79 s alone; its beforeAll passed the 180000 ms hook timeout in a pre-pr beside other runs (the test timeout flag does not reach a hook).
  'trace-boot-spawn',
].map((n) => `${n}.test.ts`);
const HOOKS_VITEST_ARGS = ['vitest', 'run', '--retry=2', '--testTimeout=30000', '--includeTaskLocation', '--reporter=default', '--reporter=./test-support/flake-ledger-reporter.mjs'];
// vitest filters are substrings of the path under .claude/hooks, so the second pass names each file as src/__tests__/<name>.test, without the
// '.ts': gate-coverage.mjs reads any '*.test.ts' word in gate args as a tracked repo path and would fail on it. The exclude flags are globs.
// A stale name selects nothing: pre-pr-gate-limits.test.mjs HG3 to HG5 fail on it (a real vitest list).
const hooksTestPath = (name) => `src/__tests__/${name.replace(/\.ts$/, '')}`;
const hooksExcludeGlob = (name) => `**/${name}`;
const reviewEvalGate = () => {
  const files = reviewEvalFiles();
  const gate = { id: 'review-eval-tests', cmd: 'node', cwd: '.', timeoutMs: 10 * MIN };
  return files?.length
    ? { ...gate, args: reviewEvalGateArgs(files), ciOnly: REVIEW_EVAL_CI_ONLY }
    : { ...gate, args: reviewEvalGateArgs(REVIEW_EVAL_DIRS.map((d) => `${d}/*.test.mjs`)) };
};

// ---------- surface table (data: add a row to cover a new surface) ----------

const nodeTest = (id, pattern, timeoutMs = 5 * MIN) => ({ id, cmd: 'node', args: ['--test', pattern], cwd: '.', timeoutMs });
const COORDINATION_TESTS = [
  'kanban-apply',
  'kanban-card',
  'kanban-client',
  'kanban-place',
  'lane-band',
  'lane-path-guard',
  'lane-seed-file',
  'lane-shim',
  'lane-sort',
  'probe-boards',
  'registry-drift',
  'session-label',
  'process-match',
  'probe-scratch-guard',
  'reminder-sync',
  'run-lock',
  'heavy-slot-sampler',
  'tick-marker',
  'board-band-view',
  'ask-ledger',
  'stall-alarm-log',
  'friction-counts',
  'scan-listed',
  'send-word',
  'open-taps',
  'learning-counts',
  'board-mask',
  'board-done-view',
  'board-scheduled-view',
  'portfolio',
  'fleetops-view',
  'fleetops-html',
  'wait-ready',
  'gate-lines',
  'run-wrap',
  'wrap-all-table',
  'plain-lines',
  'head-report',
  'v710-check',
  'v710-cap',
  'v710-merges',
  'tap-table',
  'land-word',
  'post-land',
  'seat-exceptions',
  'desktop-commander-use-log',
  'land-cascade',
  't3-brief-accept',
  't3-brief-ask',
  't3-brief-probe',
  'run-probes',
  'tracker-page',
  'counsel-candidates',
  'counsel-packet',
  'wake-watch',
  'seat-assign',
  'factory-waste',
  't3-to-seat',
  't3-verify-sub2-settings',
];
const COORDINATION_DB_TESTS = [
  'render-board',
  'lane-project',
  'lane-dep-claim',
  'lane-dep-done',
  'lane-dep-seed',
  'scratch-db',
  'lane-inbox-id',
  'lane-inbox-wait',
  'lane-holder-flags',
  'lane-parked-scope',
  'learning-counts-db',
  'lane-done-frees-claims',
];
// Step 2b of card coord-test-gate-coverage: the drill tests need no database. The names are explicit: a missing file fails the gate.
const COORD_DRILL_TESTS = [
  'abort',
  'judge',
  'lib',
  'metrics',
  'scenarios',
].map((n) => `scripts/coordination/coord-drill-2/${n}.test.mjs`);
// Step 2c of card coord-test-gate-coverage: every test file of two folders, by name (a missing file fails the gate). Each ran alone in under 0.2 s; their transports are mocked.
const PROJECT_CARDS_TESTS = ['notion-create', 'notion-query', 'notion-section', 'page-lock', 'util'].map((n) => `scripts/project-cards/test/${n}.test.mjs`);
const REPORT_REGISTRY_TESTS = ['artifact-url', 'backfill', 'check-drift', 'conventions', 'detector-coverage-matrix', 'emit-run', 'health-mirror', 'make-run', 'reconcile', 'refresh-pages', 'trust-metrics', 'upsert', 'watchdog', 'weekend-plan'].map((n) => `scripts/report-registry/test/${n}.test.mjs`);
// Step 2b: small test files of folders that had no gate. Each ran alone in under 4 s (1.5 s for most).
const SCRIPTS_MISC_TESTS = ['scripts/check-agent-model-drift.test.mjs', 'scripts/hooks/hook-trace-report.test.mjs', 'scripts/hooks/trace-marker-check.test.mjs', 'scripts/tools/test/safe-replace.test.mjs', 'scripts/usage/token-report.test.mjs', 'scripts/tri-model/sync-current-state.test.mjs', 'scripts/work-tracker/test/apply-rows.test.mjs', '.claude/skills/session-review/scripts/test/extract.test.mjs', '.claude/skills/session-review/scripts/test/render-html.test.mjs'];
const coordTest = (name) => `scripts/coordination/${name}.test.mjs`;
// Step 3 of card coord-test-gate-coverage (Dave, 2026-11-17: a pre-pr gate on Windows, not CI): the files that only `npm run test:scripts`
// names, by name (a missing file fails the gate). Card coord-test-list-one-source: the names are the unmarked lines of scripts/github/test-scripts.list,
// the one list that npm run test:scripts also reads. The lines marked " ci" run in a CI step already, so the gate does not run them
// (the whole npm script took 239 s against 72 s for the rest). Tests WS2 and WS3 keep the list and the gates in step.
export const SCRIPTS_WINDOWS_TESTS = windowsTests();
// Its scripts/coordination files are named one by one (test and source): a change elsewhere in that folder does not add the 72 s gate.
// The last five are modules that the tested code imports (PR 648 critic finding 2): a change to lane-dep.mjs must run contract-seam.test.mjs.
const SCRIPTS_WINDOWS_COORD = [
  ...SCRIPTS_WINDOWS_TESTS.filter((f) => f.startsWith('scripts/coordination/')).flatMap((f) => [f, f.replace(/\.test\.mjs$/, '.mjs')]),
  'scripts/coordination/lane-dep.mjs', 'scripts/coordination/lane-seed-file.mjs', 'scripts/coordination/canon-home.mjs',
  'scripts/coordination/session-label.mjs', 'scripts/coordination/lane-board.mjs',
];

// validate-mods exits 1 when its typecheck cannot run. On Claude Code 2.1.296 and later no command writes the
// .claude-plugin/types folder tsc needs, so this machine has none. Accept that one case, and only that case: validate
// OK, tsc NOT RUN, and every mod test passing. Any other non-zero exit still FAILs.
const MODS_TSC_NOT_RUN = /^mods FAIL: validate OK \([^)]*\) \| tsc NOT RUN \| test \d+ pass 0 fail\s*$/m;
const modsTscNotRun = (out) =>
  MODS_TSC_NOT_RUN.test(out) ? 'tsc NOT RUN (no .claude-plugin/types on this machine); validate OK and every mod test passed' : null;
const nodeGate = (id, script, extra = [], more = {}) => ({ id, cmd: 'node', args: [script, ...extra], cwd: '.', timeoutMs: 5 * MIN, ...more });
/** A gate that ends in well under a second (a static check). gatesFor runs these first, so a FAIL costs seconds, not minutes. */
const cheapGate = (id, script, extra = []) => nodeGate(id, script, extra, { cheap: true });

// Tests in scripts/checks that the checks-tests gate runs. test-map.test.mjs has its own gate.
const CHECKS_TESTS = ['prove-check', 'state-table', 'changed-lines', 'typecheck-changed', 'cli-smoke', 'parser-fixtures', 'catchers', 'fixture-gap', 'line-ends-lf'].map((n) => `scripts/checks/${n}.test.mjs`);
// Parser files outside scripts/**/*.mjs that scripts/checks/parser-fixtures/registry.mjs names. A test keeps this list equal to the registry.
export const CATCHER_PARSER_FILES = ['apps/agentic-os/src/server/sources/safe-message.ts', '.claude/plugins/ccv3-mods/hooks/agentic-os/brief.ts'];
export const BASE_TOKEN = '{base}';
/** The pinned base commit of the run (resolveBaseCommit). The raw-mkdtemp gate takes it: a stale local base branch holds an older, larger baseline. */
export const BASE_COMMIT_TOKEN = '{base-commit}';
export const CATCHERS_JSON = '.claude/cache/pre-pr/catchers.json';
export const CATCHERS_MD = '.claude/cache/pre-pr/catchers.md';

/** Runs for every change set. */
export const ALWAYS_GATES = [
  cheapGate('context-budget', 'scripts/rules/context-budget-guard.mjs', ['--repo']),
];

/**
 * One row per surface (docs/testing-standard.md "Testing", every-surface-checklist.md). `globs` use the review router's
 * glob rules. A gate is { id, cmd, args, cwd, timeoutMs }. `postCheck`: git commands that must all print nothing
 * once the gate ran. `appendTouched`: add the touched files that match `globs`, relative to `relativeTo`; the
 * gate is dropped when none match, and `noneNote` becomes a NOTE line. A surface with `manual` adds a NOTE line
 * (with or without gates). A changed path that no surface owns, and is not in the docs class, adds its own NOTE.
 */
const GITHUB_TESTS = nodeTest('github-tests', 'scripts/github/*.test.mjs', 45 * MIN);
const BEHAVIOUR = 'after the forward sync, run the docs/testing-standard.md behaviour check: claude -p "<a prompt this change targets>" --output-format json, and keep the JSON';
// Feeds each changed guard a saved real payload and checks its output shape (card coord-hook-payload-gate, docs/verify/README.md).
// One object in two rows: a run adds a gate once by id.
const HOOK_PAYLOAD_GATE = nodeGate('hook-payload', 'scripts/github/hook-payload.mjs', [], { timeoutMs: 5 * MIN });
export const SURFACES = [
  {
    id: 'hooks',
    globs: ['.claude/hooks/src/**', '.claude/hooks/dist/**', '.claude/hooks/package.json', '.claude/hooks/vitest.config.ts', '.claude/settings.json.template',
      // The flake ledger reporter, its lib and its fixture: hooks-vitest loads them (card coord-flake-ledger).
      '.claude/hooks/test-support/**',
      // Dependencies of the build and the vitest run: a change here can leave dist stale or break a test without touching hooks/src (#352 -> #353).
      '.claude/hooks/package-lock.json', '.claude/hooks/tsconfig*.json', 'scripts/worktree/**/*.mjs', '.github/workflows/*.yml', '.github/workflows/*.yaml', // code and YAML only: a README beside them is docs and runs no gate
    ],
    gates: [
      // Type check first: it fails fast and names the line. The build (esbuild) strips types and never reports a type error. The `check` script of
      // .claude/hooks/package.json is the same command. npx finds tsc by the walk up from the folder, so a worktree uses the shared store link.
      { id: 'hooks-tsc', cmd: 'npx', args: ['tsc', '--noEmit'], cwd: '.claude/hooks', timeoutMs: 5 * MIN },
      {
        id: 'hooks-build', cmd: 'npm', args: ['run', 'build'], cwd: '.claude/hooks', timeoutMs: 5 * MIN,
        // `git diff` (content) and `ls-files --others` (new files), not `git status`: after a build on Windows, status
        // lists every dist file as modified when only the file times changed.
        postCheck: {
          argv: [['diff', '--name-only', '--', '.claude/hooks/dist'], ['ls-files', '--others', '--exclude-standard', '--', '.claude/hooks/dist']],
          failText: 'dist is stale: the build changed these files. Commit them with the source',
        },
      },
      // After the build, so it runs the fresh dist; before vitest, so a wrong shape fails in seconds.
      HOOK_PAYLOAD_GATE,
      // Several dist-integration tests spawn node and use real timers. Alone they take about 3 s; in the full parallel
      // suite on a busy machine they pass vitest's 5 s default (msys-crash-capture, 2026-10-28). --testTimeout gives
      // them room, and --retry covers a rare timer race. The flake ledger reporter (card coord-flake-ledger) records each test that passed
      // only on a retry and fails the run the second time in 7 days; --includeTaskLocation gives its file:line. alsoLine puts its
      // FLAKE LEDGER lines (run line, WARN, FAIL) in the detail. Named reporters replace vitest's own pick (it chose "agent" under Claude
      // Code), so the output is the default reporter's. The same args run in CI (ccv3-checks.yml, Hooks tests (vitest)).
      {
        id: 'hooks-vitest', cmd: 'npx', cwd: '.claude/hooks', timeoutMs: 20 * MIN, alsoLine: /^FLAKE LEDGER(?::| WARN | FAIL )/,
        args: [...HOOKS_VITEST_ARGS, ...HOOKS_SERIAL_FILES.flatMap((f) => ['--exclude', hooksExcludeGlob(f)])],
      },
      // The second pass: the files the main pass leaves out, one file at a time (card prepr-hooks-git-heavy). A name that matches no file makes
      // vitest exit 1 with "No test files found", never a silent skip.
      {
        id: 'hooks-vitest-git', cmd: 'npx', cwd: '.claude/hooks', timeoutMs: 30 * MIN, alsoLine: /^FLAKE LEDGER(?::| WARN | FAIL )/,
        args: [...HOOKS_VITEST_ARGS, '--no-file-parallelism', ...HOOKS_SERIAL_FILES.map(hooksTestPath)],
      },
    ],
  },
  // A fixture alone changes no hook source, so the hooks row stays idle. The payload gate must still run: it is the one check that reads fixtures.
  { id: 'hook-fixtures', globs: ['.claude/hooks/fixtures/**'], gates: [HOOK_PAYLOAD_GATE] },
  {
    id: 'rules',
    globs: ['.claude/rules-ondemand/**', '.claude/rules-src/**'],
    gates: [cheapGate('ondemand-index', 'scripts/rules/ondemand-index-check.mjs'), nodeGate('rule-router-probe', 'scripts/rules/rule-router-probe.mjs')],
    manual: BEHAVIOUR,
  },
  { id: 'skills', globs: ['.claude/skills/**'], gates: [cheapGate('audit-skills', 'scripts/skills/audit-skills.mjs')], manual: BEHAVIOUR },
  {
    id: 'agents',
    globs: ['.claude/agents/**'],
    gates: [cheapGate('agent-model-drift', 'scripts/check-agent-model-drift.mjs', ['.']), cheapGate('agent-body', 'scripts/agents/check-agent-body.mjs')],
    manual: `${BEHAVIOUR}; confirm "effort":"high" in the subagent transcript`,
  },
  { id: 'rules-scripts', globs: ['scripts/rules/**'], gates: [nodeTest('rules-tests', 'scripts/rules/test/*.test.mjs')] },
  { id: 'skills-scripts', globs: ['scripts/skills/**'], gates: [nodeTest('skills-tests', 'scripts/skills/*.test.mjs')] },
  { id: 'agents-scripts', globs: ['scripts/agents/**'], gates: [nodeTest('agents-tests', 'scripts/agents/*.test.mjs')] },
  // CI row G13 checks the system map against the real repo. Every source the generator reads, and the three files it writes, run the same check here:
  // a hook, skill, agent or rule change with a stale map fails pre-pr, not CI. Never rebuilds the map: the message names the --apply command.
  {
    id: 'system-map',
    globs: ['.mcp.json', '.claude/settings.json.template', '.claude/skills/*/SKILL.md', '.claude/agents/*.md', '.claude/rules-src/**', '.claude/rules-ondemand/**', 'docs/review-engine/map.md',
      'docs/architecture/system-visualization/*.json', 'docs/architecture/system-visualization/index.html'],
    gates: [cheapGate('system-map-check', 'scripts/architecture/build-system-map.mjs', ['--check', '--skip-listed'])],
  },
  // The workflow is here because semgrep-ccv3.test.mjs (SG2) compares the Semgrep digest in it with the wrapper default.
  { id: 'ratchets-scripts', globs: ['scripts/ratchets/**', '.github/workflows/ccv3-checks.yml'], gates: [nodeTest('ratchets-tests', 'scripts/ratchets/*.test.mjs')] },
  // scripts/lib holds the shared dependency resolver (its tests build real git worktrees under the temp folder), and the headless and
  // stop-process-tree tests (PowerShell on Windows). The gate runs every scripts/lib/*.test.mjs; the id keeps its old name.
  { id: 'lib-scripts', globs: ['scripts/lib/**'], gates: [nodeTest('resolve-deps-tests', 'scripts/lib/*.test.mjs')] },
  // Five files joined in step 2a of card coord-test-gate-coverage (the privacy test of the --counts mode and four more).
  { id: 'self-improvement-scripts', globs: ['scripts/self-improvement/**'], gates: [{ id: 'self-improvement-tests', cmd: 'node', args: ['--test', 'scripts/self-improvement/test/counts-mode.test.mjs', 'scripts/self-improvement/test/append-digest.test.mjs', 'scripts/self-improvement/test/ask-rate.test.mjs', 'scripts/self-improvement/test/failure-audit.test.mjs', 'scripts/self-improvement/triage/test/assemble.test.mjs'], cwd: '.', timeoutMs: 5 * MIN }] },
  // Every tracked test file is in a gate or on the named skip list (card coord-test-gate-coverage). It runs when a test file, a gate source or the skip list
  // changes: a new test file in no gate fails here, before CI.
  // Step 2b of card coord-test-gate-coverage. One gate for ten files of folders with no gate of their own.
  {
    id: 'scripts-misc',
    globs: ['scripts/check-agent-model-drift*', 'scripts/hooks/**', 'scripts/tools/**', 'scripts/usage/**', 'scripts/tri-model/**', 'scripts/work-tracker/**', '.claude/skills/session-review/**'],
    gates: [{ id: 'scripts-misc-tests', cmd: 'node', args: ['--test', ...SCRIPTS_MISC_TESTS], cwd: '.', timeoutMs: 5 * MIN }],
  },
  { id: 'project-cards', globs: ['scripts/project-cards/**'], gates: [{ id: 'project-cards-tests', cmd: 'node', args: ['--test', ...PROJECT_CARDS_TESTS], cwd: '.', timeoutMs: 5 * MIN }] },
  { id: 'report-registry', globs: ['scripts/report-registry/**'], gates: [{ id: 'report-registry-tests', cmd: 'node', args: ['--test', ...REPORT_REGISTRY_TESTS], cwd: '.', timeoutMs: 5 * MIN }] },
  {
    id: 'gate-coverage',
    globs: ['**/*.test.*', '**/*.spec.*', '**/test_*.py', '**/*_test.py', '.github/workflows/*.yml', 'scripts/github/pre-pr.mjs', 'scripts/github/gate-coverage*', 'scripts/github/test-scripts.list', 'scripts/github/test-scripts-list.mjs', '**/package.json', 'apps/agentic-os/playwright.pure.config.ts', '.claude/hooks/vitest.config.ts'],
    gates: [cheapGate('gate-coverage', 'scripts/github/gate-coverage.mjs')],
  },
  // scripts/eval/review-eval: every file below (fixtures, config) runs the eval node tests. The folder runs in about 5 s.
  // The files of the engine freeze sets run them too: engine-version.test.mjs checks the import closure of those files, and a change
  // to one of them (PR 574 changed one reviewer backend) failed it in CI only. The lists are imported from the engine-version
  // module, never copied. The rubrics subfolder has its own tests, which the top-level pattern does not reach.
  {
    id: 'eval-scripts',
    globs: ['scripts/eval/review-eval/**', ...REVIEWER_SET_FILES, `${REVIEWER_SET_DIR}**`, ...BAND_SET_FILES],
    gates: [reviewEvalGate()],
  },
  // lane-context-db.test.ts skips without LANE_TEST_DB_URL. This gate makes a scratch database on local Postgres, runs that one
  // file and FAILs when it is skipped (Postgres down = one ENV line, never a pass). CI job coordination-db runs the same program.
  {
    id: 'lane-context-db',
    // The last three lines are every file that scratch-db.mjs create --through 6 reads: a change there can break the test.
    // A new drizzle tag changes the journal, so the gate runs for it too. Rollback files (000n_down.sql) are not read.
    // scratch-db.mjs itself is here too: the gate runs its create and drop.
    globs: [
      '.claude/hooks/src/lane-context.ts', '.claude/hooks/src/__tests__/lane-context-db.test.ts', 'scripts/github/lane-context-db-gate.mjs', 'scripts/github/lane-context-db-gate.test.mjs',
      'scripts/coordination/scratch-db.mjs', 'scripts/lib/resolve-deps.mjs',
      'docker/init-schema.sql', 'scripts/coordination/migrations/001-file-claims-leases.sql', 'scripts/coordination/migrations/002-g5-drop-orphan-sessions.sql', 'scripts/coordination/migrations/003-sessions-lifecycle.sql',
      'apps/agentic-os/drizzle/meta/_journal.json', 'apps/agentic-os/drizzle/0000_great_trish_tilby.sql', 'apps/agentic-os/drizzle/0001_flaky_proemial_gods.sql', 'apps/agentic-os/drizzle/0002_thankful_mockingbird.sql',
      'apps/agentic-os/drizzle/0003_daffy_korath.sql', 'apps/agentic-os/drizzle/0004_per_project_lanes.sql', 'apps/agentic-os/drizzle/0005_lane_reminders.sql', 'apps/agentic-os/drizzle/0006_lane_dep.sql',
    ],
    gates: [nodeGate('lane-context-db', 'scripts/github/lane-context-db-gate.mjs', [], { timeoutMs: 10 * MIN })],
  },
  // scripts/worktree holds the shared store link script. Its tests build fake primaries and nested git worktrees under the temp folder.
  { id: 'worktree-scripts', globs: ['scripts/worktree/**'], gates: [nodeTest('shared-deps-tests', 'scripts/worktree/shared-deps.test.mjs')] },
  // No script carries its own createRequire lookup of pg: scripts/lib/resolve-deps.mjs is the one (it also tries the primary checkout).
  { id: 'no-pg-lookup', globs: ['scripts/**/*.mjs', 'scripts/**/*.js', 'scripts/**/*.cjs', '.claude/scripts/**'], gates: [cheapGate('no-pg-lookup', 'scripts/ratchets/no-pg-lookup.mjs')] },
  // A surface row, not an always gate: a docs-only PR does not need Docker. Docker not running is a FAIL (D3), never a NOTE or SKIP.
  {
    id: 'semgrep-ccv3',
    // Code files and the rule pack only: a Markdown-only change needs no Docker (CLI review of d405939).
    globs: [
      'scripts/**/*.mjs', 'scripts/**/*.js', 'scripts/**/*.cjs', 'scripts/**/*.ts', 'scripts/ratchets/semgrep-ccv3/**',
      '.claude/plugins/ccv3-mods/hooks/**/*.ts', '.claude/plugins/ccv3-mods/hooks/**/*.tsx', '.claude/hooks/src/**/*.ts',
    ],
    // Six rules at 90 s per rule and file: one slow file can take 540 s, so the gate gets 10 minutes (card llm-rules-to-semgrep).
    gates: [nodeGate('semgrep-ccv3', 'scripts/ratchets/semgrep-ccv3.mjs', [], { timeoutMs: 10 * MIN })],
  },
  {
    id: 'agentic-os-scrub',
    globs: ['apps/agentic-os/src/server/sources/**', 'apps/agentic-os/e2e/safe-message*.spec.ts', 'apps/agentic-os/playwright.pure.config.ts'],
    // The pure config needs no server, database or browser. It needs root node_modules: run npm ci --ignore-scripts first.
    gates: [nodeGate('scrub-invariant', 'node_modules/@playwright/test/cli.js', ['test', '--config', 'apps/agentic-os/playwright.pure.config.ts', '--reporter=line'])],
  },
  // Card agentic-os-app-gate: the lint and the typecheck of the CI job agentic-os, run here so a lint or type error shows before the PR. Same commands,
  // folder and 5 minute limits as the CI steps (case AO4 compares them). `next build` stays out: it writes .next (a running Fleet app may use it),
  // it fetches a font over the network, and CI keeps it. The drizzle folder has its own surface (coordination-db). A worktree needs its own install
  // of the app: the ENV step (lib/env-step.mjs) says `npm ci --ignore-scripts` from the lockfile when it is missing. Case AO3 keeps every code file owned
  // that exists today. A NEW top-level folder in the app is not matched here (matchGlob has no exclude, so `apps/agentic-os/**` would take drizzle):
  // the CI job agentic-os still covers it, and AO3 fails in github-tests until a glob is added.
  {
    id: 'agentic-os-app',
    globs: ['apps/agentic-os/src/**', 'apps/agentic-os/e2e/**', 'apps/agentic-os/scripts/**', 'apps/agentic-os/*.ts', 'apps/agentic-os/*.tsx', 'apps/agentic-os/*.js',
      'apps/agentic-os/*.cjs', 'apps/agentic-os/*.mjs', 'apps/agentic-os/*.mts', 'apps/agentic-os/*.cts', 'apps/agentic-os/*.json'],
    gates: [
      { id: 'agentic-os-lint', cmd: 'npm', args: ['run', 'lint'], cwd: 'apps/agentic-os', timeoutMs: 5 * MIN },
      { id: 'agentic-os-typecheck', cmd: 'npm', args: ['run', 'typecheck'], cwd: 'apps/agentic-os', timeoutMs: 5 * MIN },
    ],
  },
  { id: 'checks-scripts', globs: ['scripts/checks/**'], gates: [{ id: 'checks-tests', cmd: 'node', args: ['--test', ...CHECKS_TESTS], cwd: '.', timeoutMs: 10 * MIN }, nodeTest('test-map-tests', 'scripts/checks/test-map.test.mjs')] },
  // The deterministic catchers (cli-smoke and parser-fixtures block; tsc and mapped tests are facts). The `{base}` token is
  // replaced by withBase() in runPrePr. The facts file is the --facts input of local-review.mjs.
  {
    id: 'catchers',
    globs: ['scripts/**/*.mjs', ...CATCHER_PARSER_FILES],
    gates: [{ id: 'catchers', cmd: 'node', args: ['scripts/checks/catchers.mjs', '--base', BASE_TOKEN, '--head', 'HEAD', '--json', CATCHERS_JSON, '--md', CATCHERS_MD], cwd: '.', timeoutMs: 10 * MIN }],
  },
  {
    id: 'config',
    // Every input of the two gates is listed, REVIEW.md too: it is the list the bot configs copy (card guards-wire-ci).
    globs: ['.coderabbit.yaml', '.greptile/config.json', 'REVIEW.md', 'review-router.config.json'],
    gates: [cheapGate('review-skip-sync', 'scripts/ratchets/review-skip-sync.mjs'), nodeTest('router-config-keys', 'scripts/github/review-router-config-keys.test.mjs', 2 * MIN)],
  },
  {
    id: 'registry',
    globs: ['.claude/project-registry.json'],
    gates: [],
    manual: 'a registry file with no gate of its own: check it by hand (the review router classes it infra)',
  },
  { id: 'templates', globs: ['.claude/templates/**'], gates: [], manual: 'an always-loaded template: the context-budget gate runs anyway; the sync installs it' },
  // The github suite is the longest gate on this machine (real git, child processes and PowerShell).
  { id: 'github-scripts', globs: ['scripts/github/**'], gates: [GITHUB_TESTS, nodeTest('github-lib-tests', 'scripts/github/lib/*.test.mjs', 5 * MIN), nodeTest('local-review-tests', 'scripts/github/local-review/**/*.test.mjs', 5 * MIN)] },
  // Dependency row: scripts/github tests read scripts/coordination (CI github-tests caught a drift that #343 never ran locally).
  // Only github-tests, not the lib and local-review suites. scripts/github/pre-pr.mjs is already owned by github-scripts above.
  // The guards too: pre-pr.cases.mjs runs the built guards inside github-tests, so a guard change must run them before CI does.
  { id: 'github-deps', globs: ['scripts/coordination/**', '.claude/hooks/src/decision-gate.ts', '.claude/hooks/src/pre-pr-gate.ts', '.claude/hooks/src/shared/create-reader.ts', '.claude/hooks/dist/decision-gate.mjs', '.claude/hooks/dist/pre-pr-gate.mjs'], gates: [GITHUB_TESTS] },
  // The trex-tests gate went in step 3 of card coord-test-gate-coverage (Dave, 2026-11-17): scripts/trex does not exist, so it ran nothing.
  // test-map.mjs keeps its own gate test-map-tests in the checks-scripts surface.
  {
    id: 'trex',
    globs: ['.trex/**', 'scripts/trex/**', 'docker/trex/**', 'apps/agentic-os/.trex/**', 'apps/agentic-os/e2e/trex-*.spec.ts', 'apps/agentic-os/playwright.trex.config.ts', 'scripts/checks/test-map.mjs'],
    gates: [],
    manual: 'no gate runs the TREX flows: run the trex flow you changed by hand and keep its output; for scripts/checks/test-map.mjs, run the flows it selects',
  },
  // Step 3 of card coord-test-gate-coverage: Windows pre-pr only (Dave, 2026-11-17). CI never runs pre-pr; a test that needs Windows skips itself.
  {
    id: 'scripts-windows',
    // .claude/scripts/scheduled/** holds the wrappers the 7 scheduled tests run (PR 648 critic finding 1).
    globs: ['scripts/review-engine/**', 'scripts/scheduled/**', '.claude/scripts/scheduled/**', 'scripts/settings/**', 'scripts/measurement/**', 'scripts/msys/**', 'scripts/pricing/**', '.claude/scripts/security/**', 'scripts/harness-doctor*.mjs', 'scripts/pages/**', 'scripts/factory/**', ...SCRIPTS_WINDOWS_COORD],
    gates: [{ id: 'test-scripts', cmd: 'node', args: ['--test', ...SCRIPTS_WINDOWS_TESTS], cwd: '.', timeoutMs: 40 * MIN }],
  },
  {
    id: 'mod',
    globs: ['.claude/plugins/ccv3-mods/**'],
    gates: [nodeGate('mods-validate', 'scripts/mods/validate-mods.mjs', [], { timeoutMs: 28 * MIN, acceptExit: modsTscNotRun })],
  },
  {
    id: 'mod-scripts',
    globs: ['scripts/mods/**', '.claude/plugins/claude-hud/**'],
    gates: [nodeTest('mods-script-tests', 'scripts/mods/validate-mods.test.mjs'), nodeTest('claude-hud-config-test', 'scripts/mods/claude-hud-config.test.mjs')],
  },
  {
    id: 'opc',
    globs: ['opc/**'],
    gates: [{
      id: 'opc-pytest', cmd: 'uv', args: ['run', 'pytest'], cwd: 'opc', timeoutMs: 15 * MIN,
      appendTouched: { globs: ['opc/**/test_*.py'], relativeTo: 'opc', noneNote: 'opc changed with no test file touched, so no pytest ran: run uv run pytest in opc for the area you changed' },
    }],
  },
  // Card prepr-tap-table-check. docs/coordination/seat-rules.md has rows generated from STORE_STEP (ship-ask.mjs) and STEPS (lib/decisions.mjs).
  // CI job coordination-db fails on a drifted row (tap-table.test.mjs R1, R18), but the 'coordination' surface above only fires on
  // scripts/coordination/**. PR 882 (c9657a21) passed pre-pr and failed CI for that reason. The check ends in well under a second.
  // The built static guards (card guards-wire-ci). Each row lists the files its guard reads; CI runs the same commands.
  { id: 'hook-contract', globs: ['.claude/hooks/src/**', '.claude/hooks/dist/**', '.claude/hooks/package.json', '.claude/settings.json.template', 'scripts/hooks/hook-contract-guard.mjs', 'scripts/hooks/trace-marker-check.mjs', 'scripts/ratchets/hook-contract-template.mjs'], gates: [cheapGate('hook-contract', 'scripts/ratchets/hook-contract-template.mjs')] },
  {
    id: 'liveness-predicate',
    // The GUARDED list of the guard, and the guard itself.
    globs: ['.claude/hooks/src/shared/db-utils-pg.ts', '.claude/hooks/src/lane-context.ts', 'scripts/coordination/lane.mjs', 'scripts/coordination/render-board.mjs',
      'opc/scripts/dashboard/routers/file_claims.py', 'opc/scripts/core/cleanup_sessions.py', 'scripts/coordination/t3-to-seat.mjs', 'scripts/coordination/board-read.mjs', 'scripts/coordination/liveness-predicate-guard.mjs'],
    gates: [cheapGate('liveness-predicate', 'scripts/coordination/liveness-predicate-guard.mjs')],
  },
  {
    id: 'lane-path',
    globs: ['CONTEXT.md', 'CLAUDE.md', 'COORDINATION.md', 'AGENTS.md', '.claude/hooks/src/**', '.claude/rules-src/**', '.claude/rules-ondemand/**', '.claude/skills/**', 'scripts/coordination/lane-path-guard*'],
    gates: [cheapGate('lane-path', 'scripts/coordination/lane-path-guard.mjs')],
  },
  // Repo-state rules a bot prompt held before (card llm-rules-to-semgrep): the same command CI runs.
  { id: 'repo-shape', globs: ['.claude/rules/**', '.claude/settings.json', '.claude/settings.json.template', '.claude/hooks/src/**', 'scripts/ratchets/repo-shape*'], gates: [cheapGate('repo-shape', 'scripts/ratchets/repo-shape.mjs')] },
  // Card temp-run-owned (PR A, ratchet A2): a test file may not add a raw temp-folder call on tmpdir(), and the baseline may not grow against the base.
  // The globs are every file the ratchet can count: any scripts .mjs (a test, a cases file, a helper that a test imports) and the .claude tests. A cheap gate: a FAIL stops the run before the review.
  // gatesFor also adds this gate for the other .mjs files (RAW_MKDTEMP_READS). No glob here for those: a glob owns a path and would hide its NOTE (unownedNotes).
  { id: 'raw-mkdtemp', globs: ['scripts/**/*.mjs', '.claude/**/*.test.mjs', 'scripts/github/test-scripts.list', 'scripts/ratchets/raw-mkdtemp*'], gates: [cheapGate('raw-mkdtemp', 'scripts/ratchets/raw-mkdtemp.mjs', ['--base-ref', BASE_COMMIT_TOKEN])] },
  // Counsel TIGER 8: an edit of the ratchet alone runs its regression tests (R9a to R9n); the github-tests gate does not run for a scripts/ratchets change.
  { id: 'raw-mkdtemp-ratchet', globs: ['scripts/ratchets/raw-mkdtemp*', 'scripts/github/raw-mkdtemp-ratchet.test.mjs'], gates: [nodeTest('raw-mkdtemp-ratchet-tests', 'scripts/github/raw-mkdtemp-ratchet.test.mjs')] },
  { id: 'migration-sql', globs: ['apps/agentic-os/drizzle/**', 'apps/agentic-os/scripts/check-migration-sql.mjs'], gates: [cheapGate('migration-sql', 'apps/agentic-os/scripts/check-migration-sql.mjs')] },
  {
    id: 'opc-lint',
    globs: ['opc/**', 'scripts/ratchets/opc-lint-*', 'scripts/ratchets/opc-ruff-baseline.json', 'scripts/ratchets/opc-mypy-baseline.json'],
    gates: [nodeGate('opc-ruff', 'scripts/ratchets/opc-lint-run.mjs', ['--tool', 'ruff'], { timeoutMs: 3 * MIN }), nodeGate('opc-mypy', 'scripts/ratchets/opc-lint-run.mjs', ['--tool', 'mypy'], { timeoutMs: 10 * MIN })],
  },
  { id: 'tap-table', globs: ['scripts/github/ship-ask.mjs','scripts/github/lib/decisions.mjs', 'docs/coordination/seat-rules.md', 'scripts/coordination/tap-table.mjs'], gates: [cheapGate('tap-table-check', 'scripts/coordination/tap-table.mjs', ['--check'])] },
  { id: 'sync', globs: ['scripts/sync-to-active*', 'scripts/sync-claude.sh'], gates: [{ id: 'sync-cursor-test', cmd: 'bash', args: ['scripts/sync-to-active-cursor.test.sh'], cwd: '.', timeoutMs: 40 * MIN }] },
  {
    // The same files as the CI job coordination-db (.github/workflows/ccv3-checks.yml), named one by one: a missing file
    // FAILs, so the gate cannot pass by finding nothing. Test CO1 fails when this list and the CI list differ.
    id: 'coordination',
    // .claude/scripts/lane.mjs is the lane shim; lane-shim.test.mjs tests that file. scratch-db.mjs builds its
    // throwaway database from docker/init-schema.sql and the apps/agentic-os/drizzle migrations.
    // scripts/**/*-probe.mjs: probe-scratch-guard.test.mjs (T2, T3) scans every probe under scripts/, not only coordination.
    globs: ['scripts/coordination/**', 'scripts/**/*-probe.mjs', '.claude/scripts/lane.mjs', 'docker/init-schema.sql', 'apps/agentic-os/drizzle/**'],
    gates: [
      // 25 min: it took 214-346 s on 12-09 to 12-23, then passed 10 min on 12-25 with one stopwatch row red (HB9). It waited on v710-check.test.mjs, row after row; those rows are now in three files.
      { id: 'coordination-tests', cmd: 'node', args: ['--test', ...COORDINATION_TESTS.map(coordTest)], cwd: '.', timeoutMs: 25 * MIN },
      // Step 2b. Their own gate ids: test CO1 compares the coordination-* gates with the plain file names of CI job coordination-db.
      { id: 'drill-tests', cmd: 'node', args: ['--test', ...COORD_DRILL_TESTS], cwd: '.', timeoutMs: 5 * MIN },
      { id: 'dash-export-db-test', cmd: 'node', args: ['--test', 'scripts/coordination/export-dash-data.db.test.mjs'], cwd: '.', timeoutMs: 5 * MIN },
      // These build a throwaway database on local Postgres. Postgres down = FAIL with ECONNREFUSED, never a skip: start it with
      // docker compose up -d in docker/. pg comes from .claude/hooks/node_modules (npm ci there).
      { id: 'coordination-db-tests', cmd: 'node', args: ['--test', ...COORDINATION_DB_TESTS.map(coordTest)], cwd: '.', timeoutMs: 10 * MIN },
    ],
    manual: 'for a lane, claim or lease change also run the matching scripts/coordination/*-probe.mjs and keep its output (docs/testing-standard.md Testing)',
  },
];

const norm = (p) => String(p).replace(/\\/g, '/').replace(/^\.\//, '');
const touches = (surface, paths) => paths.some((p) => surface.globs.some((g) => matchGlob(g, p)));

/** `exists`: (repo path) => boolean, or null for no check. A touched path that is gone (deleted, or the old side of a move) is not appended to the command: scope counts it, the tool never sees it. */
function resolveGate(gate, paths, exists = null) {
  if (!gate.appendTouched) return { ...gate };
  const { globs, relativeTo } = gate.appendTouched;
  const files = paths.filter((p) => globs.some((g) => matchGlob(g, p)) && (!exists || exists(p))).map((p) => path.posix.relative(relativeTo, p));
  return files.length === 0 ? null : { ...gate, args: [...gate.args, ...files] };
}

/**
 * The repo paths outside .claude/hooks that a hook bundle imports: the keys of `external` in the committed
 * .claude/hooks/dist/.build-inputs.json under root (part 4 of the hooks build-inputs note). No file, bad JSON, or no `external` object: [].
 * Never throws: the field arrives with a later hooks PR, and a run must pass before and after it.
 */
export function buildInputExternals(root) {
  try {
    const m = JSON.parse(readFileSync(path.join(root, '.claude', 'hooks', 'dist', '.build-inputs.json'), 'utf8'));
    const ext = m?.external;
    return ext && typeof ext === 'object' && !Array.isArray(ext) ? Object.keys(ext).map(norm) : [];
  } catch { return []; }
}

/** (repo path) => does the file exist under root. A path that a branch deleted or moved away does not (card changed-files-renames). */
// ---------- app mode (card pre-pr-app-mode, factory-new-project-check parts b3 and b5) ----------
// pre-pr runs from the CCv3 checkout on any repo. For the CCv3 repo (its primary checkout and every worktree) the gates are SURFACES and ALWAYS_GATES, as
// before. For another repo (an app) none of them apply: the context-budget gate runs a CCv3 script by a path that does not exist in an app, so no stamp
// could ever exist. An app run uses only the gates its own review-router.config.json names in pre_pr.app_gates, and none is a FAIL (a run that runs
// nothing is a vacuous gate). Its contract (appRepos on CCv3 main, review-status.mjs appContractFromMain) names the remote the run compares with and
// whether the CodeRabbit CLI runs (cli_review); no contract is one FAIL line. Every other step (summary, git, changes, evidence, run lock, stamp) is the same.

/** The git common dir of a folder as a real path, or null. One checkout and all of its worktrees share it. */
function gitCommonDir(dir) {
  const r = spawnSync('git', ['rev-parse', '--git-common-dir'], { cwd: dir, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0 || !r.stdout.trim()) return null;
  try { return realpathSync(path.resolve(dir, r.stdout.trim())); } catch { return null; }
}

/**
 * 'ccv3' when `root` is the same git repo as the checkout this script lives in (the primary checkout or one of its worktrees), else 'app'.
 * A repo that cannot be read on either side is 'ccv3': that is the behaviour before app mode, so a git problem never switches the gates off.
 */
export function modeOf(root, scriptRoot = SCRIPT_ROOT) {
  const mine = gitCommonDir(scriptRoot);
  const theirs = gitCommonDir(root);
  if (!mine || !theirs) return 'ccv3';
  return (process.platform === 'win32' ? mine.toLowerCase() === theirs.toLowerCase() : mine === theirs) ? 'ccv3' : 'app';
}

const APP_GATE_KEYS = ['id', 'cmd', 'args', 'timeoutMs'];
const APP_GATE_ID = /^[a-z0-9][a-z0-9-]{0,40}$/;
const APP_GATE_CMD = /^[A-Za-z0-9_.:\\/-]+$/; // one program name or path: a space or a shell character never reaches a shell, so it is refused
export const APP_GATE_MAX_MS = 30 * MIN;

/**
 * The gates of an app run, read from `pre_pr.app_gates` of the app's config: { gates, problems }. A gate is { id, cmd, args, timeoutMs }; it runs with
 * the app root as its folder and no shell (resolveSpawn). Every bad entry is one problem line, none is skipped. No list, or an empty list, is a problem.
 */
export function appGatesOf(config) {
  const list = config?.pre_pr?.app_gates;
  if (list === undefined || (Array.isArray(list) && list.length === 0)) return { gates: [], problems: ['app mode: 0 gates; add pre_pr.app_gates to review-router.config.json'] };
  if (!Array.isArray(list)) return { gates: [], problems: ['pre_pr.app_gates must be a list of { id, cmd, args, timeoutMs }'] };
  const problems = [];
  const gates = [];
  const seen = new Set();
  list.forEach((g, i) => {
    const at = `pre_pr.app_gates[${i}]`;
    if (!g || typeof g !== 'object' || Array.isArray(g)) { problems.push(`${at} must be an object { id, cmd, args, timeoutMs }`); return; }
    const before = problems.length;
    const extra = Object.keys(g).filter((k) => !APP_GATE_KEYS.includes(k));
    if (extra.length > 0) problems.push(`${at} has the key ${extra.join(', ')}: a gate has id, cmd, args and timeoutMs only, and always runs in the app root`);
    if (typeof g.id !== 'string' || !APP_GATE_ID.test(g.id) || g.id in Object.prototype) problems.push(`${at}.id must be lowercase letters, digits and dashes, and not the name of an Object member such as constructor`);
    else if (seen.has(g.id)) problems.push(`${at}.id "${g.id}" is used twice`);
    else seen.add(g.id);
    if (typeof g.cmd !== 'string' || !APP_GATE_CMD.test(g.cmd)) problems.push(`${at}.cmd must be one program name or path with no space and no shell character: no shell runs it, so put the arguments in args`);
    if (g.args !== undefined && (!Array.isArray(g.args) || g.args.some((a) => typeof a !== 'string'))) problems.push(`${at}.args must be a list of strings`);
    if (g.timeoutMs !== undefined && (!Number.isInteger(g.timeoutMs) || g.timeoutMs < 1000 || g.timeoutMs > APP_GATE_MAX_MS)) problems.push(`${at}.timeoutMs must be a whole number from 1000 to ${APP_GATE_MAX_MS}`);
    if (problems.length === before) gates.push({ id: g.id, cmd: g.cmd, args: g.args ?? [], cwd: '.', timeoutMs: g.timeoutMs ?? 5 * MIN });
  });
  return { gates, problems };
}

/** The gates a run uses, and its one FAIL line when the app's gate list is missing or broken (null otherwise). 'ccv3' keeps gatesFor exactly as it was. */
function runGates({ mode, cfg, paths, root, app = null }) {
  if (mode !== 'app') return { gates: gatesFor(paths, buildInputExternals(root), onDisk(root)), fail: null };
  if (!app?.contract) return { gates: [], fail: result('app-contract', 'FAIL', `no app contract (${app?.problem ?? 'not read'}). Add the repo's appRepos entry to review-router.config.json on CCv3 main (Dave's tap)`) };
  const { gates, problems } = appGatesOf(cfg);
  const fail = problems.length === 0 ? null : result('app-gates', 'FAIL', problems.length === 1 ? problems[0] : `${problems.length} problems in pre_pr.app_gates of review-router.config.json`, problems);
  return { gates: fail ? [] : gates, fail };
}

export const onDisk = (root) => (p) => existsSync(path.join(root, p));

/**
 * The gates a change set needs: the touched surfaces' gates once each, then the always gates. The cheap gates (`cheap: true`)
 * come first, each group in table order, so a FAIL of a static check shows before the minutes-long gates start.
 * `externals` (buildInputExternals) adds the hooks surface for a changed file that a hook bundle imports, so its dist is checked.
 * `exists` (optional): (repo path) => boolean. A gate that appends touched files gets only those that exist (see resolveGate).
 */
export function gatesFor(changed, externals = [], exists = null) {
  const paths = changed.map(norm);
  const out = [];
  const add = (gate) => {
    if (out.some((g) => g.id === gate.id)) return; // two surfaces can name one gate: it runs once
    const resolved = resolveGate(gate, paths, exists);
    if (resolved) out.push(resolved);
  };
  const ext = new Set(Array.isArray(externals) ? externals.map(norm) : []); // older callers pass a root string here: it adds nothing
  const bundled = paths.some((p) => ext.has(p));
  for (const s of SURFACES) if (touches(s, paths) || (s.id === 'hooks' && bundled)) (s.gates ?? []).forEach(add);
  if (paths.some((p) => RAW_MKDTEMP_READS.test(p))) SURFACES.find((s) => s.id === 'raw-mkdtemp').gates.forEach(add);
  ALWAYS_GATES.forEach(add);
  return [...out.filter((g) => g.cheap), ...out.filter((g) => !g.cheap)];
}

/**
 * The folders of the files raw-mkdtemp.mjs counts (test files and what they import, one level): .mjs under scripts/, .claude/scripts/ and .claude/skills/.
 * No wider: each extra selection can void a stamp (lib/stamp-keep.mjs). Test R9v fails when the ratchet starts to read another folder or extension.
 */
const RAW_MKDTEMP_READS = /^(?:scripts|\.claude\/(?:scripts|skills))\/.*\.mjs$/;

/** The gate with the base tokens replaced: {base} by the base ref, {base-commit} by the pinned base commit. */
export function withBase(gate, base, baseCommit = '') {
  const values = { [BASE_TOKEN]: base, [BASE_COMMIT_TOKEN]: baseCommit };
  return gate.args.some((a) => Object.hasOwn(values, a)) ? { ...gate, args: gate.args.map((a) => (Object.hasOwn(values, a) ? values[a] : a)) } : gate;
}

/** One NOTE line for each touched surface with a `manual` text, and for a gate dropped because no test file was touched. */
export function manualNotes(changed, exists = null) {
  const paths = changed.map(norm);
  const touched = SURFACES.filter((s) => touches(s, paths));
  const note = (s, detail) => ({ step: `manual:${s.id}`, status: 'NOTE', detail, notes: [] });
  const dropped = touched.flatMap((s) => (s.gates ?? []).filter((g) => g.appendTouched && resolveGate(g, paths, exists) === null).map((g) => note(s, g.appendTouched.noneNote)));
  return [...touched.filter((s) => s.manual).map((s) => note(s, s.manual)), ...dropped];
}

/** One NOTE line for every changed path that no surface owns and that is not in the docs class (the docs class needs no gate). */
export function unownedNotes(changed, config) {
  return changed.map(norm)
    .filter((p) => !SURFACES.some((s) => s.globs.some((g) => matchGlob(g, p))) && classify([p], config).class !== 'docs')
    .map((p) => ({ step: `unowned:${p}`, status: 'NOTE', detail: 'no surface owns this path, so no gate ran for it beyond the always gate', notes: [] }));
}

export const notesFor = (changed, config, exists = null) => [...manualNotes(changed, exists), ...unownedNotes(changed, config)];

// ---------- small helpers ----------

const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;
const SUMMARY_LINE = [/\b\d+\s+(?:passed|failed|pass|fail)\b/i, /^#\s*(?:pass|fail)\s+\d+/i, /^(?:PASS|FAIL|OK|ok)\b/, /always-loaded:/i, /\bsummary\b/i];

/** The runner's own summary line: the last line that looks like one, else the last line. Pure. */
export function summaryLine(output) {
  const lines = String(output ?? '').replace(ANSI, '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return '(no output)';
  for (let i = lines.length - 1; i >= 0; i -= 1) if (SUMMARY_LINE.some((re) => re.test(lines[i]))) return lines[i];
  return lines[lines.length - 1];
}

const result = (step, status, detail, notes = []) => ({ step, status, detail, notes });
const clip = (text, max) => (String(text).length <= max ? String(text) : `${String(text).slice(0, max - 3)}...`);

export function makeGit(root) {
  return (args) => {
    const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
    return { status: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  };
}

// ---------- git preconditions ----------

/** Three results: branch, clean tree, behind. `fetched` is the fetchBase result, or null when no fetch was tried. */
export function checkGit(git, base, fetched = null) {
  const branch = git(['branch', '--show-current']).stdout.trim();
  const branchResult = !branch ? result('git:branch', 'FAIL', 'HEAD is detached: switch to the feature branch')
    : branch === 'main' || branch === base ? result('git:branch', 'FAIL', `on ${branch}: a PR opens from a feature branch, never from ${branch}`)
      : result('git:branch', 'PASS', `on ${branch}`);
  return [branchResult, checkClean(git), checkBehind(git, base, fetched)];
}

/**
 * Edited, staged or untracked files, from three content-based commands. Not `git status --porcelain`: after a
 * build that rewrites a file with the same content, status lists it as modified (only its file time changed),
 * and that made a clean tree fail. Gitignored files do not count.
 */
const DIRTY_COMMANDS = [['diff', '--name-only'], ['diff', '--cached', '--name-only'], ['ls-files', '--others', '--exclude-standard']];
function checkClean(git) {
  const runs = DIRTY_COMMANDS.map((a) => git(a));
  const failed = runs.find((r) => r.status !== 0);
  if (failed) return result('git:clean', 'FAIL', `cannot read the working tree state: ${clip(failed.stderr.trim(), 120)}`);
  const dirty = [...new Set(runs.flatMap((r) => r.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)))];
  if (dirty.length === 0) return result('git:clean', 'PASS', 'working tree clean (gitignored files do not count)');
  return result('git:clean', 'FAIL', `${dirty.length} uncommitted path(s): ${dirty.slice(0, 8).join(', ')}${dirty.length > 8 ? ', ...' : ''}`);
}

/**
 * The last step before a stamp: HEAD is still the stamped head, and no tracked file is edited or staged. A gate, the
 * build or the CodeRabbit step may have changed the code. Untracked files do not count (the log and stamp are untracked).
 * A git call that fails is a FAIL, never a pass.
 */
const STABLE_COMMANDS = [['diff', '--name-only'], ['diff', '--cached', '--name-only']];
export function checkStable(git, head) {
  const now = git(['rev-parse', 'HEAD']);
  const runs = STABLE_COMMANDS.map((a) => git(a));
  const failed = [now, ...runs].find((r) => r.status !== 0);
  if (failed) return result('git:stable', 'FAIL', `cannot re-read the repo state before the stamp: ${clip(failed.stderr.trim(), 120)}`);
  if (now.stdout.trim() !== head) return result('git:stable', 'FAIL', `HEAD moved during the run: it was ${head.slice(0, 7)}, it is ${now.stdout.trim().slice(0, 7)}. Run pre-pr.mjs again`);
  const dirty = [...new Set(runs.flatMap((r) => r.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)))];
  if (dirty.length > 0) return result('git:stable', 'FAIL', `${dirty.length} tracked path(s) changed during the run: ${dirty.slice(0, 8).join(', ')}. The checks did not see this code`);
  return result('git:stable', 'PASS', 'HEAD and tracked files are unchanged since the start');
}

/** The fork remote: every CCv3 push goes there (CONTEXT.md). runPrePr fetches the base from it first (fetchBase). */
const FORK = 'fork';
/** The remote a run compares with: `fork` for CCv3, the contract remote for an app (onRemote puts it on the run's git runner). */
const remoteOf = (git) => git?.remote ?? FORK;
const onRemote = (git, remote) => Object.assign((...args) => git(...args), { remote });

/**
 * The contract of an app clone: { contract, repo, problem }. It is the one git remote whose GitHub repo has a contract that names that same
 * remote. `read(owner/name)` gives { contract, problem } from CCv3 main.
 */
export function appRunOf(git, read = (repo) => appContractFromMain(repo, SCRIPT_ROOT)) {
  const names = String(git(['remote']).stdout ?? '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const hits = [];
  const misses = [];
  for (const name of names) {
    const parsed = ownerRepo(String(git(['remote', 'get-url', name]).stdout ?? '').trim());
    if (!parsed) continue;
    const repo = parsed.join('/');
    const got = read(repo);
    if (got.contract?.remote === name) hits.push({ contract: got.contract, repo, problem: null });
    else misses.push(`remote ${name} is ${repo}: ${got.problem ?? `its contract remote is ${got.contract?.remote}`}`);
  }
  if (hits.length === 1) return hits[0];
  return { contract: null, repo: null, problem: hits.length > 1 ? 'two remotes each have a contract' : misses.join('; ') || 'no GitHub remote' };
}
/** The time limit of the fetch before the behind check. A slow or dead network must not hold the run. */
export const FETCH_TIMEOUT_MS = 30_000;

/**
 * Fetches `<base>` from the fork into refs/remotes/fork/<base>, so the behind check sees the real remote base.
 * Returns { state, detail }: "ok", "failed" (the exit, the time limit or the spawn error; the caller keeps the old
 * comparison) or "no-remote" (no fork remote, so nothing to fetch). Never throws. A credential prompt is switched off.
 */
export function fetchBase(root, base, { timeoutMs = FETCH_TIMEOUT_MS, remote = FORK } = {}) {
  const run = (args, extra = {}) => spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true, ...extra });
  if (run(['remote', 'get-url', remote]).status !== 0) return { state: 'no-remote', detail: `no ${remote} remote` };
  // The spawn timeout kills git.exe only. On Windows git-remote-https or ssh can keep the stderr pipe open, so the network
  // limits below stop a hung transfer in git itself, and stdout and stdin are not piped.
  const env = fetchEnv(process.env, run(['config', '--get', 'core.sshCommand']).stdout?.trim() ?? '');
  const refspec = `+refs/heads/${base}:refs/remotes/${remote}/${base}`;
  const r = run(['-c', 'http.lowSpeedLimit=1000', '-c', 'http.lowSpeedTime=15', 'fetch', '--quiet', remote, refspec], { timeout: timeoutMs, env, stdio: ['ignore', 'ignore', 'pipe'] });
  if (r.error?.code === 'ETIMEDOUT') return { state: 'failed', detail: `timed out after ${Math.round(timeoutMs / 1000)} s` };
  if (r.error) return { state: 'failed', detail: clip(String(r.error.message), 100) };
  if (r.status !== 0) return { state: 'failed', detail: clip((r.stderr || '').trim().split(/\r?\n/).pop() || `exit ${r.status}`, 100) };
  return { state: 'ok', detail: `fetched ${remote}/${base}` };
}

/**
 * Did this run get main from GitHub? `fetched` is the answer of fetchBase. Only a good fetch of the base main from the fork renews refs/remotes/fork/main, and that ref says the
 * value of oneTap. After a failed fetch, or with another base or remote, the value can be an old "on".
 */
const gotMain = ({ fetched, base, git }) => fetched?.state === 'ok' && base === 'main' && remoteOf(git) === FORK;

/**
 * The env of the base fetch: no credential prompt, and a bounded batch ssh only when the user set no ssh transport.
 * GIT_SSH_COMMAND outranks GIT_SSH and core.sshCommand, so a default here would override the user's own transport.
 */
export function fetchEnv(env, coreSshCommand) {
  const ownSsh = env.GIT_SSH_COMMAND || env.GIT_SSH || coreSshCommand;
  const sshDefault = ownSsh ? {} : { GIT_SSH_COMMAND: 'ssh -o ConnectTimeout=10 -o BatchMode=yes' };
  return { ...env, GIT_TERMINAL_PROMPT: '0', ...sshDefault };
}

/** { n } commits that `ref` has and HEAD lacks, or { error }. */
function behindCount(git, ref) {
  const r = git(['rev-list', '--count', `HEAD..${ref}`]);
  const text = r.stdout.trim();
  if (r.status !== 0 || !/^\d+$/.test(text)) return { error: `cannot count commits behind ${ref}: ${clip(r.stderr.trim() || text, 100)}` };
  return { n: Number(text) };
}

/** What the compared text says about the fork ref: fetched just now, a fetch that failed, or no fetch. */
function behindCaveat(base, hasFork, fetched, remote) {
  const fresh = fetched?.state === 'ok' && hasFork;
  if (fresh) return `compared with local ${base} and ${remote}/${base}, fetched just now; local ${base} is not fetched, so run git fetch first if it may be stale`;
  const compared = `compared with local ${base}${hasFork ? ` and the last-fetched ${remote}/${base}` : ''}`;
  if (fetched?.state === 'failed') return `fetch of ${remote}/${base} failed (${fetched.detail}); ${compared}, so the ${remote} side may be stale`;
  return `${compared}; no fetch was done, so run git fetch first if ${base} may be stale`;
}

function checkBehind(git, base, fetched = null) {
  if (git(['rev-parse', '--verify', '--quiet', base]).status !== 0) return result('git:behind', 'FAIL', `base ref "${base}" does not exist locally`);
  const remote = remoteOf(git);
  const forkRef = `refs/remotes/${remote}/${base}`;
  const hasFork = git(['rev-parse', '--verify', '--quiet', forkRef]).status === 0;
  const counts = [{ name: base, ...behindCount(git, base) }, ...(hasFork ? [{ name: `${remote}/${base}`, ...behindCount(git, forkRef) }] : [])];
  const broken = counts.find((c) => c.error);
  if (broken) return result('git:behind', 'FAIL', broken.error);
  const caveat = behindCaveat(base, hasFork, fetched, remote);
  const asFetched = fetched?.state === 'ok' ? '' : ' (as last fetched)';
  const behind = counts.filter((c) => c.n > 0).map((c) => `${c.n} commit(s) behind ${c.name}${c.name === base ? '' : asFetched}`);
  // Merge, not rebase: the CLI run cap keys on the branch's first own commit, which a merge keeps and a rebase rewrites.
  if (behind.length > 0) {
    const how = `run git fetch ${remote} ${base}, then git merge ${remote}/${base} --no-edit, then run pre-pr.mjs again (a rebase rewrites the first own commit and starts a new CodeRabbit CLI run count, so never rebase)`;
    return result('git:behind', 'FAIL', `${behind.join('; ')}: ${how} (${caveat})`);
  }
  return result('git:behind', 'PASS', `0 commits behind ${counts.map((c) => c.name).join(' and ')} (${caveat})`);
}

/**
 * { result, paths }: `git diff --name-only --no-renames <from>...HEAD` (`from` is the pinned base commit, else the base name). No files is a FAIL.
 * --no-renames: a moved file lists its old path and its new path, so a file moved out of a surface still runs that surface's gates (card changed-files-renames).
 */
export function changedFiles(git, base, from = base) {
  const r = git(['diff', '--name-only', '--no-renames', `${from}...HEAD`]);
  const paths = r.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (r.status !== 0) return { paths: [], result: result('changes', 'FAIL', `git diff ${base}...HEAD failed: ${clip(r.stderr.trim(), 120)}`) };
  if (paths.length === 0) return { paths, result: result('changes', 'FAIL', `no files differ from ${base}: nothing to open a PR for`) };
  return { paths, result: result('changes', 'PASS', `${paths.length} file(s) differ from ${base}`) };
}

// ---------- evidence ----------

/** True when every changed file is in the docs class. No files classes as normal, never docs. One computation for the evidence and coderabbit steps and the stamp. */
export const isDocsOnly = (paths, config) => classify(paths, config).class === 'docs';

/**
 * The commits of this PR as READY reads them: [{ sha }], oldest first (git rev-list --reverse base..HEAD). [] means "not known" (git failed or
 * printed nothing), and then only the head test of a RED line runs, as in review-status.mjs. Card prepr-evidence-gaps: pre-pr gave no list, so a
 * RED line that named the base commit passed here and failed READY (PR 734).
 */
export function prCommitList(git, base = 'main') {
  // fork/<base> is what GitHub compares the PR against; the local base may lag and would then count a base commit as a PR commit.
  let r = null;
  for (const ref of [`${remoteOf(git)}/${base}`, base]) {
    const got = git(['rev-list', '--reverse', `${ref}..HEAD`]);
    if (got.status === 0) { r = got; break; }
  }
  if (!r) return [];
  return String(r.stdout || '').split(/\r?\n/).map((s) => s.trim().toLowerCase()).filter((s) => /^[0-9a-f]{40}$/.test(s)).map((sha) => ({ sha }));
}

/** The PR body proof, the way READY reads it (review-status.mjs). `docs` needs every changed file in the docs class. `commits`: see prCommitList. */
export function checkEvidence({ body, head, paths, config, commits = [] }) {
  if (typeof body !== 'string') return result('evidence', 'FAIL', 'no PR body text', ['PR body proof: the draft body could not be read']);
  const parsed = parseProof(body);
  const docsVerified = isDocsOnly(paths, config);
  const problems = proofProblems(parsed, { head, docsVerified, commits });
  if (problems.length > 0) return result('evidence', 'FAIL', `${problems.length} problem(s) READY would report`, problems);
  return result('evidence', 'PASS', `Proof type ${parsed.types[0].trim()}${docsVerified ? ' (every changed file is docs)' : `, GREEN names the head ${head.slice(0, 7)}`}`);
}

// ---------- GREEN sha after a merge of the base ----------

const GREEN_KEY = /^\s*(?:[-*+]\s+)?(?:\*\*|__)?GREEN(?:\*\*|__)?\s*:/;
const GREEN_SHA = /((?:^|\s)(?:@|at\s)\s*`?)([0-9a-fA-F]{7,40})(`?(?=[\s.,;)]|$))/;
const FENCE_START = /^\s*(`{3,}|~{3,})/;
const FENCE_END = /^\s*(`{3,}|~{3,})\s*$/;

/**
 * The one GREEN field line outside a code fence: { parts, index, line, at, sha }, or null when the text has not exactly one such line
 * or that line holds no sha after "@". `parts` is the text split into lines (even indexes) and their endings (odd indexes, CRLF or LF),
 * `index` the position of the line in `parts` (line number = index / 2 + 1), `at` the offset of the sha in the line.
 * rewriteGreenSha and greenLineHint both read the GREEN line through this one finder.
 */
function findGreenLine(text) {
  const parts = String(text).split(/(\r\n|\n)/);
  let fence = null;
  const hits = [];
  for (let i = 0; i < parts.length; i += 2) {
    const close = fence && FENCE_END.exec(parts[i]);
    if (fence) { if (close && close[1][0] === fence.ch && close[1].length >= fence.len) fence = null; continue; }
    const open = FENCE_START.exec(parts[i]);
    if (open) { fence = { ch: open[1][0], len: open[1].length }; continue; }
    if (GREEN_KEY.test(parts[i])) hits.push(i);
  }
  if (hits.length !== 1) return null;
  const line = parts[hits[0]];
  const afterKey = line.indexOf(':') + 1;
  const command = /^\s*(?:\*\*|__)?\s*`[^`]+`/.exec(line.slice(afterKey));
  const from = afterKey + (command ? command[0].length : 0);
  const m = GREEN_SHA.exec(line.slice(from));
  if (!m) return null;
  return { parts, index: hits[0], line, at: from + m.index + m[1].length, sha: m[2] };
}

/**
 * Text with the sha after "@" on the one GREEN field line replaced by `newSha`, or null. Null when the text has not
 * exactly one GREEN line outside a code fence, or that line does not hold `oldSha`. Only that sha changes: the
 * line endings (CRLF or LF, kept per line), RED, BEFORE and every output block stay byte for byte.
 */
export function rewriteGreenSha(text, oldSha, newSha) {
  const g = findGreenLine(text);
  if (!g || g.sha.toLowerCase() !== oldSha) return null;
  g.parts[g.index] = `${g.line.slice(0, g.at)}${newSha}${g.line.slice(g.at + g.sha.length)}`;
  return g.parts.join('');
}

/**
 * The line to fix when the GREEN sha is not the head: "Run the check on the head first; then in <body path> line <n> change the sha after "@" from <old> to <new>. Line now: <line>",
 * or null (no GREEN line, two of them, no sha on it, or the sha already names the head). Pure: it reads no file.
 */
export function greenLineHint({ bodyText, bodyPath, head }) {
  const g = findGreenLine(bodyText);
  const headSha = String(head ?? '').toLowerCase();
  if (!g || !headSha || headSha.startsWith(g.sha.toLowerCase()) || g.sha.toLowerCase().startsWith(headSha)) return null;
  return `Run the check on the head first; then in ${bodyPath ?? 'the PR body'} line ${g.index / 2 + 1} change the sha after "@" from ${g.sha.slice(0, 7)} to ${headSha.slice(0, 7)}. Line now: ${clip(g.line.trim(), 100)}`;
}

/**
 * True when the only change from `oldSha` to `head` is a clean merge of the base: no own non-merge commit sits between them
 * (the commits the base and fork/<base> already hold do not count), and no merge there holds an edit of its own (a conflict
 * resolved by hand). An ancestor check alone is true for any later commit on a linear branch, so it cannot say that.
 * Any git failure reads as false.
 */
export function onlyBaseMergedSince(git, base, oldSha, head) {
  const forkRef = `refs/remotes/${remoteOf(git)}/${base}`;
  const hasFork = git(['rev-parse', '--verify', '--quiet', forkRef]).status === 0;
  const range = [`${oldSha}..${head}`, '--not', base, ...(hasFork ? [forkRef] : [])];
  const own = git(['rev-list', '--no-merges', ...range]);
  if (own.status !== 0 || own.stdout.trim() !== '') return false;
  const merges = git(['rev-list', '--merges', ...range]);
  if (merges.status !== 0) return false;
  return merges.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).every((m) => isCleanMerge(git, m));
}

/**
 * True when merge `m` holds exactly the tree git builds from its two parents with no conflict. diff-tree --cc cannot say
 * this: a conflict resolved by taking one parent's version whole shows no combined diff. A conflict, an octopus merge or
 * any git failure reads as false.
 */
function isCleanMerge(git, m) {
  const parents = git(['rev-list', '--parents', '-n', '1', m]);
  const fields = parents.stdout.trim().split(/\s+/);
  if (parents.status !== 0 || fields.length !== 3) return false;
  const rebuilt = git(['merge-tree', '--write-tree', fields[1], fields[2]]); // exit 1 on a conflict
  if (rebuilt.status !== 0) return false;
  const actual = git(['rev-parse', `${m}^{tree}`]);
  return actual.status === 0 && actual.stdout.trim() === rebuilt.stdout.trim().split(/\r?\n/)[0];
}

/**
 * The old sha on the GREEN line when a rewrite is possible before the gates run, else null: the only evidence problem is that
 * GREEN names another commit, that commit is an ancestor of HEAD, and nothing but a clean merge of the base came after it.
 * The gates must still pass on HEAD before the sha is written (updateGreen). Fail-fast uses this to know that a FAIL evidence
 * line is not final: the gates must run to settle it.
 */
export function greenRewriteCandidate({ git, base = 'main', bodyText, head, evidence }) {
  if (typeof bodyText !== 'string' || evidence.status !== 'FAIL') return null;
  if (evidence.notes.length !== 1 || !/GREEN names commit/.test(evidence.notes[0])) return null;
  const greens = parseProof(bodyText).fields.GREEN;
  const oldSha = greens.length === 1 ? greens[0].sha : null;
  if (!oldSha || git(['merge-base', '--is-ancestor', oldSha, head]).status !== 0) return null;
  return onlyBaseMergedSince(git, base, oldSha, head) ? oldSha : null;
}

/**
 * The pure part of updateGreen (card prepr-speed-bundle, O3): the new body text for a stale GREEN sha and the evidence check of that text.
 * Returns { oldSha, newSha, text, evidence } only when the GREEN commit is an ancestor of HEAD, nothing but a clean merge of the base
 * came after it, and the rewritten text passes the evidence check. It reads and writes no file. Any other case returns null.
 */
export function greenRewrite({ git, base = 'main', bodyText, head, paths, config, evidence }) {
  const oldSha = greenRewriteCandidate({ git, base, bodyText, head, evidence });
  if (!oldSha) return null;
  const newSha = head.slice(0, 7);
  const text = rewriteGreenSha(bodyText, oldSha, newSha);
  if (text === null) return null;
  const again = checkEvidence({ body: text, head, paths, config, commits: prCommitList(git, base) });
  return again.status === 'PASS' ? { oldSha, newSha, text, evidence: again } : null;
}

/**
 * After a merge of the base the GREEN line names the pre-merge head. This updates it when that is safe: the evidence has
 * no other problem, the GREEN commit is an ancestor of HEAD, nothing but a clean merge of the base came after it
 * (onlyBaseMergedSince), and no other step failed (the gates ran on HEAD). It writes the body file and returns
 * { evidence, bodyText, note }. Any other case returns null and changes nothing.
 */
export function updateGreen({ git, base = 'main', bodyPath, bodyText, head, paths, config, results, evidence }) {
  if (!bodyPath) return null;
  if (results.some((r) => r !== evidence && r.status === 'FAIL')) return null;
  const rewrite = greenRewrite({ git, base, bodyText, head, paths, config, evidence });
  if (!rewrite) return null;
  try {
    if (readFileSync(bodyPath, 'utf8') !== bodyText) return null; // the file changed during the run: never overwrite it
    writeFileSync(bodyPath, rewrite.text);
  } catch { return null; }
  return { evidence: rewrite.evidence, bodyText: rewrite.text, note: result('evidence:green', 'NOTE', `GREEN updated ${rewrite.oldSha.slice(0, 7)} -> ${rewrite.newSha} in the local body file only: PATCH the PR body if the PR is open`) };
}

// ---------- heads with new code (the CodeRabbit run cap) ----------

/** Never code, whatever the review router class: test snapshots (expected output), Claude reports and the evidence cache. */
const NEVER_CODE_GLOBS = ['**/__snapshots__/**', '**/*.snap', '.claude/cache/**', ...['md', 'json', 'txt', 'html', 'csv'].map((ext) => `.claudedocs/**/*.${ext}`)];
/** A PR body draft. Only for a path that the review router class "normal" holds: a rule or a script named pr-body is still code. */
const BODY_DRAFT_GLOBS = ['**/*pr-body*.txt'];

/** True when a changed path is docs (review router class docs), evidence, a PR body draft or a test snapshot: nothing a code review reads. */
export function isNonCodePath(p, config) {
  const n = norm(p);
  if (NEVER_CODE_GLOBS.some((g) => matchGlob(g, n))) return true;
  const cls = classify([n], config).class;
  return cls === 'docs' || (cls === 'normal' && BODY_DRAFT_GLOBS.some((g) => matchGlob(g, n)));
}

/**
 * True when `head` carries new code since `lastHead`, the head the CLI last reviewed to the end. It reads the branch's OWN commits in
 * lastHead..head (not the commits the base or fork/<base> hold), so a merge of main that brings code is not new code. A merge in that
 * range with an edit of its own (a hand-resolved conflict) is new code. Any git failure, an unknown sha, a missing config or no
 * lastHead reads as true: a free run is never granted on a guess.
 */
export function carriesNewCode(git, base, lastHead, head, config) {
  if (!lastHead || !head || !config) return true;
  const forkRef = `refs/remotes/${remoteOf(git)}/${base}`;
  const hasFork = git(['rev-parse', '--verify', '--quiet', forkRef]).status === 0;
  const range = [`${lastHead}..${head}`, '--not', base, ...(hasFork ? [forkRef] : [])];
  const merges = git(['rev-list', '--merges', ...range]);
  if (merges.status !== 0) return true;
  if (!merges.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).every((m) => isCleanMerge(git, m))) return true;
  const files = git(['-c', 'core.quotepath=false', 'log', '--no-merges', '--no-renames', '--name-only', '--pretty=format:', ...range]);
  if (files.status !== 0) return true;
  return files.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).some((p) => !isNonCodePath(p, config));
}

// ---------- gates ----------

/**
 * The program and arguments to spawn for a gate, never with a shell. npm and npx run as `node <npm>/bin/npm-cli.js`
 * (or npx-cli.js): on Windows their .cmd shims would need a shell, and Node 20.12+ refuses a .cmd without one.
 * Searched next to node (Windows layout) and in ../lib/node_modules (POSIX layout). Not found: POSIX runs the plain
 * command; Windows throws, so the gate FAILs and names the missing file.
 */
export function resolveSpawn(spec, { platform = process.platform, execPath = process.execPath, exists = existsSync } = {}) {
  const win = platform === 'win32';
  const { cmd, args } = spec;
  if (cmd === 'node') return { cmd: execPath, args, shell: false };
  if (cmd === 'bash' && win) return { cmd: 'C:\\Program Files\\Git\\bin\\bash.exe', args, shell: false };
  if (cmd === 'npm' || cmd === 'npx') {
    const sep = win ? '\\' : '/';
    const dir = execPath.slice(0, Math.max(execPath.lastIndexOf('\\'), execPath.lastIndexOf('/')));
    const script = `${cmd}-cli.js`;
    const candidates = [[dir, 'node_modules', 'npm', 'bin', script], [dir, '..', 'lib', 'node_modules', 'npm', 'bin', script]].map((p) => p.join(sep));
    const found = candidates.find((p) => exists(p));
    if (found) return { cmd: execPath, args: [found, ...args], shell: false };
    if (win) throw new Error(`cannot find ${script} next to ${execPath}; looked in ${candidates.join(', ')}`);
  }
  return { cmd, args, shell: false };
}

/**
 * The run Temp of the real run (card temp-run-owned, PR A), or null: set by openPreprRunTemp in main() after the lock grant, cleared by closePreprRunTemp.
 * Only CHILDREN get its env (the gates and the CodeRabbit review). The env of this process does not change, so the engine shadow worker, which is
 * detached and outlives the run, keeps the real Temp. A test that calls the exec functions with no open run gets no override.
 */
let runTemp = null;

/** `env` with the run Temp over it. With no run Temp it is `env` itself (null stays null: the child inherits). */
function withRunTemp(env) {
  const over = runTemp?.env;
  return over && Object.keys(over).length > 0 ? { ...(env ?? process.env), ...over } : env;
}

/** Open the run Temp for the real run. Returns the run (its `note` says why there is no override). Never throws. */
export function openPreprRunTemp({ label = 'pre-pr', ...seams } = {}) {
  runTempDoubt = false;
  runTemp = openRunTemp({ label, ...seams });
  return runTemp;
}

/**
 * True once a gate child timed out, was ended by a signal or overflowed: it may have left a grandchild that still writes to the run Temp.
 * The root is kept then (kept: timeout), whatever the verdict.
 */
let runTempDoubt = false;

/** Note one ended gate: a timeout, a signal or an overflow puts the run Temp in doubt. */
function noteGateEnd({ timedOut, signal, overflow }) {
  if (runTemp && (timedOut || signal || overflow)) runTempDoubt = true;
}

/**
 * Close the run Temp after the run came back normally. The root stays (nothing is removed) while a gate child or a review child may still run
 * (the review child counts until it has really exited, also after a time-out), and after a gate time-out or signal. Never throws, never changes the verdict.
 * `keep` ('error', 'exit' or 'signal') keeps the root for a run that did not end normally.
 */
export function closePreprRunTemp({ keep = null } = {}) {
  const run = runTemp;
  runTemp = null;
  const doubt = runTempDoubt;
  runTempDoubt = false;
  try {
    if (!run) return null;
    if (keep) return run.close({ keep });
    return run.close(doubt ? { keep: 'timeout' } : { live: activeGates.size + crChildren.size + (activeCr && !crChildren.has(activeCr) ? 1 : 0) });
  } catch { return null; }
}

/** An exit or a signal with the run still open: keep the root and remove nothing (one sync record write). The run stays open, so a later close does nothing. */
export function keepPreprRunTemp(keep) {
  try { runTemp?.close(keep === 'signal' ? { signal: true } : { keep }); } catch { /* a record that cannot be written never stops the exit */ }
}
export const keepPreprRunTempForSignal = () => keepPreprRunTemp('signal');

/** Every review child that has started and not yet exited: a time-out clears activeCr before the child has ended, so the run Temp must wait for this. */
const crChildren = new Set();

export function defaultExec(spec) {
  let s;
  try { s = resolveSpawn(spec); } catch (err) { return { status: null, stdout: '', stderr: '', timedOut: false, error: String(err.message) }; }
  // A worktree with no install of its own gets the primary's node_modules on NODE_PATH, so a createRequire or CommonJS lookup of
  // `pg` in the gate child works (lib/env-step.mjs childEnv). Null: the primary, CI or a checkout with its own install: inherit.
  const env = withRunTemp(spec.root ? childEnv(spec.root) : null);
  const r = spawnSync(s.cmd, s.args, { cwd: spec.cwd, encoding: 'utf8', timeout: spec.timeoutMs, windowsHide: true, shell: false, maxBuffer: 64 * 1024 * 1024, ...(env ? { env } : {}) });
  const timedOut = r.error?.code === 'ETIMEDOUT';
  noteGateEnd({ timedOut, signal: r.signal, overflow: r.error?.code === 'ENOBUFS' });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', timedOut, error: r.error && !timedOut ? String(r.error.message) : undefined };
}

const GATE_MAX_BUFFER = 64 * 1024 * 1024; // the cap of defaultExec (spawnSync maxBuffer), per stream
/** The live gate children of a real run (card coord-prepr-close-in-gate). The signal handler of the run lock stops them: see installRunLockHandlers. */
const activeGates = new Set();

/**
 * defaultExec without spawnSync (card coord-prepr-close-in-gate): the same spec, the same result { status, stdout, stderr, timedOut, error },
 * returned as a promise. spawnSync blocks the event loop for the whole gate, so a closed terminal (SIGHUP) or any signal could not run its handler
 * until the gate ended, and Windows ends node about 5 s after CTRL_CLOSE. Here the loop stays free and the handler runs at once.
 * Same as spawnSync: the time limit stops the child (timedOut true, status null, no error); output over the cap (64 MB per stream, spec.maxBuffer is
 * a test seam) stops the child and gives an ENOBUFS error with a null status and the output kept up to the cap; a start failure is an error.
 * stdout and stderr are collected as Buffers and decoded once, so a character cut at a chunk edge stays whole. The child leads its own
 * process group on POSIX (detached), so a stop reaches its grandchildren; on Windows killTree walks the tree.
 */
export function defaultExecAsync(spec) {
  return new Promise((resolve) => {
    const fail = (message) => resolve({ status: null, stdout: '', stderr: '', timedOut: false, error: message });
    let s;
    try { s = resolveSpawn(spec); } catch (err) { fail(String(err.message)); return; }
    const env = withRunTemp(spec.root ? childEnv(spec.root) : null);
    const cap = spec.maxBuffer ?? GATE_MAX_BUFFER;
    let child;
    const spawnedFrom = Date.now();
    try {
      child = spawn(s.cmd, s.args, { cwd: spec.cwd, windowsHide: true, shell: false, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'], ...(env ? { env } : {}) });
    } catch (err) { fail(String(err.message)); return; }
    recordBorn(child, spawnedFrom);
    activeGates.add(child);
    const bufs = { out: [], err: [] };
    const sizes = { out: 0, err: 0 };
    let timedOut = false;
    let overflow = false;
    let settled = false;
    let timer = null;
    const done = (status, error, signal = null) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      activeGates.delete(child);
      noteGateEnd({ timedOut, signal, overflow });
      resolve({ status, stdout: Buffer.concat(bufs.out).toString('utf8'), stderr: Buffer.concat(bufs.err).toString('utf8'), timedOut, error });
    };
    const stop = () => {
      try { killChild(child); } catch { /* the child may be gone */ }
      try { child.kill(); } catch { /* already gone */ } // by handle: killTree leaves a process with no readable start time
    };
    const collect = (key) => (chunk) => {
      if (overflow) return;
      const room = Math.max(cap - sizes[key], 0);
      bufs[key].push(chunk.length <= room ? chunk : chunk.subarray(0, room));
      sizes[key] += Math.min(chunk.length, room);
      if (chunk.length > room) { overflow = true; stop(); }
    };
    child.stdout.on('data', collect('out'));
    child.stderr.on('data', collect('err'));
    child.once('error', (err) => done(null, String(err.message)));
    child.once('close', (code, signal) => done(overflow || timedOut || signal ? null : code, overflow ? `${s.cmd} ENOBUFS: output over ${cap} bytes` : undefined, signal));
    if (Number.isFinite(spec.timeoutMs) && spec.timeoutMs > 0) timer = setTimeout(() => { timedOut = true; stop(); }, spec.timeoutMs);
  });
}

const outputOf = (r) => `${r.stdout ?? ''}${r.stderr ? `\n${r.stderr}` : ''}`;

// ---------- failing-test names on a FAIL line (card coord-prepr-failing-test-name) ----------
// A FAIL line used to carry only the last 12 output lines: the TAP counts, never the name of the test that failed.

export const FAILING_NAMES_CAP = 10;
const TAP_NOT_OK = /^\s*not ok \d+ - (.*?)\s*$/;
const TAP_DIRECTIVE = /\s#\s*(?:SKIP|TODO)\b/i;
const TAP_NEXT = /^\s*(?:(?:not )?ok \d+ |# Subtest:)/;
const TAP_LOCATION = /^\s*location:\s*'(.+):(\d+):\d+'\s*$/;
const VITEST_FAIL = /^\s*FAIL\s+(\S+\.(?:test|spec)\.[cm]?[jt]sx?)\s+>\s+(.+?)\s*$/;
// A file that fails before its tests run (an import, a syntax error, a hook that throws): "FAIL  <file> [ <file> ]", no test name.
const VITEST_FILE_FAIL = /^\s*FAIL\s+(\S+\.(?:test|spec)\.[cm]?[jt]sx?)\s+\[\s*\S+\s*\]\s*$/;

/** A TAP location path, with its doubled backslashes undone, relative to `root` when it is inside it, always with forward slashes. */
function locationPath(raw, root) {
  const abs = raw.replace(/\\\\/g, '\\');
  const relative = path.relative(root, abs);
  const inside = relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
  return (inside ? relative : abs).replace(/\\/g, '/');
}

/**
 * The failing tests that a node TAP or a vitest output names, in output order, each once: "<name> (<file>:<line>)" for TAP (the file from
 * its location line) and "<suite > test> (<file>)" for vitest. A SKIP or TODO line and a parent whose only fault is a failed subtest are
 * not failures of their own.
 */
export function failingTestsOf(output, root) {
  return failedRows(output, root).map((r) => r.name).filter((n, i, all) => all.indexOf(n) === i);
}

/** The first lines of the `error:` entry of a TAP block, or ''. */
function errorOf(block) {
  const at = block.findIndex((l) => /^\s*error:/.test(l));
  if (at < 0) return '';
  const first = block[at].replace(/^\s*error:\s*/, '');
  if (!/^\|-?$/.test(first)) return first;
  const indent = block[at].search(/\S/);
  const end = block.findIndex((l, i) => i > at && l.trim() !== '' && l.search(/\S/) <= indent);
  return block.slice(at + 1, end === -1 ? undefined : end).map((l) => l.trim()).filter(Boolean).slice(0, 5).join(' / ');
}

/** Each failed row of an output: its name, as failingTestsOf gives it, and the start of its error text ('' for vitest). */
function failedRows(output, root) {
  const lines = String(output ?? '').split(/\r?\n/);
  const rows = [];
  const add = (name, error = '') => { rows.push({ name, error }); };
  lines.forEach((line, i) => {
    const v = VITEST_FAIL.exec(line);
    if (v) return add(`${v[2]} (${v[1]})`);
    const f = VITEST_FILE_FAIL.exec(line);
    if (f) return add(`the whole file, it failed before its tests ran (${f[1]})`);
    const t = TAP_NOT_OK.exec(line);
    if (!t || TAP_DIRECTIVE.test(t[1])) return undefined;
    const end = lines.findIndex((l, j) => j > i && TAP_NEXT.test(l));
    const block = lines.slice(i + 1, end === -1 ? undefined : end);
    if (block.some((l) => /failureType:\s*'subtestsFailed'/.test(l))) return undefined;
    const loc = block.map((l) => TAP_LOCATION.exec(l)).find(Boolean);
    return add(loc ? `${t[1]} (${locationPath(loc[1], root)}:${loc[2]})` : t[1], errorOf(block));
  });
  return rows;
}

/** The notes of a FAIL gate: the failing tests (or the line that says none was found), then the last 12 output lines. */
export function failNotes(clean, root) {
  const names = failingTestsOf(clean, root);
  const more = names.length > FAILING_NAMES_CAP ? [`... ${names.length - FAILING_NAMES_CAP} more failing tests`] : [];
  const head = names.length === 0 ? ['no failing test line found', ...lastTestFileNote(clean, root)] : [...names.slice(0, FAILING_NAMES_CAP).map((n) => `failing: ${n}`), ...more];
  // The run log keeps only the two ends of a long output, so the error text of each named row stands here too: at most FAILING_NAMES_CAP rows of 500 characters.
  const withError = failedRows(clean, root).filter((r) => r.error).filter((r, i, all) => all.findIndex((o) => o.name === r.name) === i).slice(0, FAILING_NAMES_CAP);
  const errors = withError.map((r) => `error: ${r.name}: ${r.error}`.slice(0, 500));
  return [...head, ...errors, ...clean.split(/\r?\n/).filter(Boolean).slice(-12)];
}

/** Card pre-pr-merge-main: a gate FAIL with no "not ok" line (the "1 of 1574" flake) still names the last test file its output mentions, if any. */
function lastTestFileNote(clean, root) {
  // The last 200 lines, each cut to its last 1000 characters, and a bounded token: a long line with no space must not cost a quadratic scan.
  const tail = String(clean ?? '').split(/\r?\n/).slice(-200).map((l) => l.slice(-1000)).join('\n');
  const found = [...tail.matchAll(/([^\s()'"]{1,300}\.(?:test|spec)\.[cm]?[jt]sx?)(?::\d+){0,2}/g)].map((m) => m[1]);
  if (found.length === 0) return [];
  const last = found[found.length - 1];
  return [`last test file named in the output: ${locationPath(/^file:\/\//i.test(last) ? fileUrlPath(last) : last, root)}`];
}

/** The path of a file: url on any platform. A POSIX root keeps its first slash; a Windows drive path (file:///C:/x) loses the one before the drive. */
function fileUrlPath(url) {
  let p;
  try { p = fileURLToPath(url); } catch {
    // A malformed percent sign (%zz, a cut %E0%A4) throws in both decoders: this is failure reporting, so keep the text as it is.
    const raw = url.replace(/^file:\/\//i, '');
    try { p = decodeURIComponent(raw); } catch { p = raw; }
  }
  return /^[\\/][A-Za-z]:[\\/]/.test(p) ? p.slice(1) : p;
}

/**
 * Run one gate. PASS on exit 0 (and an empty post-check). The summary line is the runner's own.
 * A sync exec gives the result at once. An exec that returns a promise (defaultExecAsync, card coord-prepr-close-in-gate) gives a promise of the same result.
 */
export function runGate(gate, { root, exec, git }) {
  const step = `gate:${gate.id}`;
  const shown = `${gate.cmd} ${gate.args.join(' ')} (in ${gate.cwd})`;
  const finish = (r) => {
    const out = outputOf(r);
    const base = { output: out, command: shown };
    const clean = out.replace(ANSI, '');
    if (r.timedOut) return { ...result(step, 'FAIL', `timed out after ${Math.round(gate.timeoutMs / MIN)} min: ${shown}`, failNotes(clean, root)), ...base };
    if (r.error) return { ...result(step, 'FAIL', `could not start: ${r.error}`, failNotes(clean, root)), ...base };
    if (r.status !== 0) {
      // `acceptExit` names the one known non-zero exit a gate may pass with (see MODS_TSC_NOT_RUN); it returns the note.
      const accepted = gate.acceptExit?.(clean);
      if (accepted) return { ...result(step, 'PASS', accepted), ...base };
      // A missing package is the environment, not the change: say so first, so nobody hunts a bug in code that is fine.
      const env = envPrefix(clean, { primary: primaryRoot(root), status: r.status, summary: summaryLine(out) });
      return { ...result(step, 'FAIL', env ?? withAlso(`exit ${r.status}: ${summaryLine(out)}`, gate, clean), failNotes(clean, root)), ...base };
    }
    // Card node-gate-tap-fail: a node --test gate that exits 0 still fails on a TAP failure (a describe body or an after hook that throws). The detail does not
    // start with "exit N: ", so rerunAlone leaves it alone: a failure of a suite itself has no test to run alone.
    const tapBad = gate.cmd === 'node' && gate.args[0] === '--test' ? tapFailure(clean) : null;
    if (tapBad) return { ...result(step, 'FAIL', `TAP failure with exit 0: ${tapBad}`, failNotes(clean, root)), ...base };
    if (gate.postCheck) {
      const posts = gate.postCheck.argv.map((a) => git(a));
      const files = posts.flatMap((p) => p.stdout.split(/\r?\n/).filter(Boolean));
      if (posts.some((p) => p.status !== 0) || files.length > 0) return { ...result(step, 'FAIL', `${gate.postCheck.failText} (${files.length})`, files.slice(0, 10)), ...base };
    }
    return { ...result(step, 'PASS', withAlso(summaryLine(out), gate, clean)), ...base };
  };
  const r = exec({ id: gate.id, cmd: gate.cmd, args: gate.args, cwd: path.join(root, gate.cwd), timeoutMs: gate.timeoutMs, root });
  return typeof r?.then === 'function' ? r.then(finish) : finish(r);
}

/**
 * `alsoLine` (hooks-vitest only): every output line that matches it joins the detail, so a flake ledger WARN or FAIL is not silent and a run
 * that fails only by the ledger does not read "Tests N passed". A gate without the field keeps its detail unchanged.
 */
function withAlso(detail, gate, clean) {
  const also = gate.alsoLine ? clean.split(/\r?\n/).map((l) => l.trim()).filter((l) => gate.alsoLine.test(l)) : [];
  const ci = gate.ciOnly?.length ? [`left to CI: ${gate.ciOnly.join(', ')}`] : [];
  return [detail, ...also, ...ci].join('; ');
}

// ---------- CodeRabbit CLI review ----------
// The output contract is docs.coderabbit.ai/cli "Agent mode output and exit codes": one JSON object per line, with
// events review_context, status, heartbeat, finding, complete and error.

export const CR_RUN_LIMIT = 2;
/** The hard time limit of one review. Set --cr-timeout-min or PRE_PR_CR_TIMEOUT_MIN to change it. */
export const CR_TIMEOUT_MIN_DEFAULT = 30;
// Steps whose FAIL ends the run even with --keep-going (card prepr-behind-stops-run): the run cannot write a stamp, so no gate result counts. The text is the reason in each SKIP line.
const ALWAYS_STOP_STEPS = {
  'git:behind': (base) => `a head that is behind gets no stamp, also with --keep-going (merge ${base} by V7.10, then run pre-pr again)`,
  'stamp-lock': () => 'a run that cannot void the old stamp writes no new one, also with --keep-going',
  'coderabbit:run2': () => 'a run 2 with no tap gets no stamp, also with --keep-going',
};
/** How often a running review prints a progress line. */
export const CR_TICK_MS = 60_000;
const USAGE_TIMEOUT_MS = 60_000;
export const STAMP_REL = '.claude/cache/pre-pr/stamp.json';

/**
 * Removes the stamp under its lock (card prepr-stamp-disjoint-merge). True when there is no stamp after the call; false when the lock stayed held (or any error), so the caller
 * can say the old stamp stands. A refused head keeps no valid stamp today because the gate hook compares heads; the carry (stamp-keep.mjs) would be the only way to move one.
 */
export function removeStampLocked(stampPath, info = {}) {
  try {
    if (!existsSync(stampPath)) return true;
    for (let attempt = 0; attempt < 2; attempt += 1) { // a carry holds the lock for a moment: one more wait before the old stamp is reported as standing
      const done = withLock(stampPath, { lockWaitMs: stampLockWaitMs() }, () => { if (existsSync(stampPath)) unlinkSync(stampPath); clearVoidMarker(stampPath); return { ok: true }; });
      if (done?.ok === true) return true;
    }
    info.markerDown = writeVoidMarker(stampPath); // the old stamp could not be removed: the marker makes the gate hook refuse it (counsel T4, fail closed)
    return false;
  } catch { info.markerDown = writeVoidMarker(stampPath); return false; }
}

/**
 * The text an early refusal adds when removeStampLocked returned false (CodeRabbit pre-pr.mjs:1342). `info.markerDown` is the result of the void marker write: when it is false too,
 * nothing voids the old stamp, and the refusal says so (the run path says the same in its stamp-lock row).
 */
const stampNotRemovedText = (info) => (info?.markerDown === false
  ? 'the stamp lock is held and the void marker could not be written either: the old stamp may still stand. Run pre-pr again, or tell the seat'
  : 'the stamp lock is held: the old stamp was not removed');

/** How long a stamp write or removal waits for `<stamp>.lock`: 12 s (a carry holds it for about a second); PRE_PR_STAMP_LOCK_WAIT_MS sets it for a test. */
export function stampLockWaitMs() {
  const n = Number(process.env.PRE_PR_STAMP_LOCK_WAIT_MS);
  return Number.isFinite(n) && n >= 0 ? n : 12_000;
}
/**
 * Counsel T4: a run that cannot take the stamp lock must not leave an older stamp standing. It writes `<stamp>.void` ({ at }) with no lock; the pre-pr-gate hook refuses any stamp
 * that is not newer than the marker. A good stamp write removes the marker. Returns true when the marker is down, false when the write failed (seat review, item H):
 * the caller names a false in its FAIL row, because an older stamp may then still stand.
 */
export function writeVoidMarker(stampPath, now = new Date()) {
  try { mkdirSync(path.dirname(stampPath), { recursive: true }); writeFileSync(`${stampPath}.void`, JSON.stringify({ void: true, at: now.toISOString() })); return true; } catch { return false; }
}
function clearVoidMarker(stampPath) {
  try { if (existsSync(`${stampPath}.void`)) unlinkSync(`${stampPath}.void`); } catch { /* a marker that stays only voids more */ }
}

/**
 * --committed: only the committed work (the gate needs a clean tree). The base is a PINNED commit (--base-commit, as cr-fix.mjs does), not a branch
 * name: the CLI reads the diff the guard checked, even when the base ref moves during the run.
 */
// `fresh` adds --fresh: CodeRabbit then reviews the selected changes without reusing its previous local checkpoint (card prepr-cr-reused-no-slot).
export const CR_ARGS = (baseCommit, { fresh = false } = {}) => ['review', '--agent', '--committed', '--base-commit', baseCommit, ...(fresh ? ['--fresh'] : [])];
const COMMIT_ID = /^[0-9a-f]{40}$/;
/** Read-only and free: how many included reviews are left. */
export const CR_USAGE_ARGS = ['usage', '--agent'];

/** The runner may only run `review` or `usage --agent`, and never with paid or key flags. */
export function assertSafeCrArgs(args) {
  if (args[0] === 'usage') {
    if (args.length !== 2 || args[1] !== '--agent') throw new Error(`forbidden CodeRabbit argument: ${args.join(' ')}`);
    return;
  }
  const bad = args.find((a) => /^--(?:use-credits|api-key)\b/.test(a) || a === 'code');
  if (bad || args[0] !== 'review') throw new Error(`forbidden CodeRabbit argument: ${bad ?? args[0]}`);
  const at = args.indexOf('--base-commit');
  if (at >= 0 && !COMMIT_ID.test(args[at + 1] ?? '')) throw new Error(`forbidden CodeRabbit argument: --base-commit needs a 40 character commit id (got ${args[at + 1] ?? 'nothing'})`);
}

/** coderabbit-cli.md: a review needs a time limit of at least 15 minutes, or a normal review is cut off and a run is wasted. */
export const CR_TIMEOUT_MIN_FLOOR = 15;

const timeoutSetting = (argv, env) => {
  const fromFlag = option(argv, '--cr-timeout-min');
  return fromFlag !== null ? { name: '--cr-timeout-min', raw: fromFlag } : { name: 'PRE_PR_CR_TIMEOUT_MIN', raw: env.PRE_PR_CR_TIMEOUT_MIN };
};

/**
 * The review time limit in ms: --cr-timeout-min, else PRE_PR_CR_TIMEOUT_MIN, else 30 minutes. A value under 15 (or not a number)
 * is not used: the limit falls back to 30. It is not a usage error, so a run is never refused over this; crTimeoutProblem says so.
 * A test that needs a short limit passes timeoutMs to runCodeRabbit or defaultCrRunner, not the flag.
 */
export function crTimeoutMs(argv, env = process.env) {
  const n = Number(timeoutSetting(argv, env).raw);
  return (Number.isFinite(n) && n >= CR_TIMEOUT_MIN_FLOOR ? n : CR_TIMEOUT_MIN_DEFAULT) * MIN;
}

/** A warning text when a time limit was given and is not used, else null. */
export function crTimeoutProblem(argv, env = process.env) {
  const { name, raw } = timeoutSetting(argv, env);
  if (raw === undefined || raw === null) return null;
  const n = Number(raw);
  if (Number.isFinite(n) && n >= CR_TIMEOUT_MIN_FLOOR) return null;
  return `${name}=${raw} is not used: the time limit must be a number of at least ${CR_TIMEOUT_MIN_FLOOR} minutes. Using ${CR_TIMEOUT_MIN_DEFAULT}.`;
}

/** The type of the last event line in the tail of an NDJSON file, or null. Reads at most the last 16 KB. Never throws. */
function lastEventOfFile(file) {
  try {
    const size = statSync(file).size;
    const fd = openSync(file, 'r');
    try {
      const len = Math.min(size, 16 * 1024);
      const buf = Buffer.alloc(len);
      readSync(fd, buf, 0, len, size - len);
      const lines = buf.toString('utf8').split('\n').filter(Boolean);
      for (let i = lines.length - 1; i >= 0; i -= 1) { const m = /"type"\s*:\s*"([^"]+)"/.exec(lines[i]); if (m) return m[1]; }
      return null;
    } finally { closeSync(fd); }
  } catch { return null; }
}

const readTextOrEmpty = (file) => { try { return readFileSync(file, 'utf8'); } catch { return ''; } };

/** The most time defaultCrRunner waits for its stream file to finish after the child has ended, in ms. A stuck disk must not hold pre-pr. */
const STREAM_FLUSH_MS = 5000;

/**
 * Resolves when a write stream that was ended has committed its last chunk (finish), closed, or failed. Never rejects.
 * The cap timer is unref'd: a real file stream keeps the event loop alive until it reports one of the three events,
 * and a stream that reports none holds the promise for at most STREAM_FLUSH_MS while the loop runs.
 */
function streamDone(stream) {
  return new Promise((done) => {
    if (stream.writableFinished || stream.destroyed) { done(); return; }
    const cap = setTimeout(() => done(), STREAM_FLUSH_MS).unref();
    const end = () => { clearTimeout(cap); done(); };
    stream.once('finish', end);
    stream.once('close', end);
    stream.once('error', end);
  });
}

/**
 * Runs `cr` as a child process and resolves when it ends. Stdout is streamed into `streamTo` as it arrives, so the file
 * is a live log (it resolves only after the stream has committed its last chunk, at most STREAM_FLUSH_MS later),
 * and `onTick({ elapsedSec, lastEvent })` runs every `tickMs`. The hard `timeoutMs` stops the child and its
 * whole process tree (killTree). A non-zero exit, a timeout and a spawn error are results, never throws; the partial stdout
 * is kept. Nothing is written to the stream file once the run has settled, and a stream error is returned as `streamError`.
 * With `fileStdio` (and a `streamTo`) the child gets FILES, not pipes: stdout is `streamTo`, stderr is `<streamTo>.err`. The OS writes them, so
 * a review runs on while a blocking test gate holds the event loop of pre-pr, and stderr never enters the parsed stream. The runner reads both
 * files when the child ends. A limit timer that fires late checks first whether the child already ended, and then settles with its exit code.
 * The second argument is for tests: another binary, a faster tick, a fake spawn, killer or stream.
 */
export function defaultCrRunner({ cwd, args, timeoutMs, streamTo = null, onTick = null, fileStdio = false }, {
  command = 'cr', prefixArgs = [], tickMs = CR_TICK_MS, killGraceMs = 5000, spawnFn = spawn, killer = (c) => killChild(c), openStream = createWriteStream,
} = {}) {
  return new Promise((resolve) => {
    assertSafeCrArgs(args);
    const useFiles = Boolean(fileStdio && streamTo);
    const file = streamTo && !useFiles ? openStream(streamTo) : null;
    const started = Date.now();
    let stdout = '';
    let stderr = '';
    let partial = '';
    let lastEvent = null;
    let timedOut = false;
    let settled = false;
    let error;
    let errorCode;
    let streamError;
    let child;
    const fds = [];
    const closeFds = () => { for (const fd of fds.splice(0)) { try { closeSync(fd); } catch { /* already closed */ } } };
    file?.on('error', (err) => { streamError ??= String(err.message); });
    const ticker = setInterval(() => onTick?.({ elapsedSec: Math.round((Date.now() - started) / 1000), lastEvent: useFiles ? lastEventOfFile(streamTo) ?? lastEvent : lastEvent }), tickMs);
    const exited = () => child && child.exitCode !== null && child.exitCode !== undefined;
    const stopChild = () => {
      timedOut = true;
      if (runTemp) runTempDoubt = true; // BEFORE the stop: a grandchild of the review may outlive the child and still write to the run Temp (kept: timeout)
      try { killer(child); } catch { /* the grace timer below ends the wait */ }
      try { child?.kill(); } catch { /* already gone */ }
      setTimeout(() => finish(null), killGraceMs).unref();
    };
    const limit = setTimeout(() => {
      // The timer can run late (a blocking gate held the loop), before the exit event of a child that ended in time: that is no time-out.
      // The exit event comes in the poll phase of the same loop turn, so look one turn later (setImmediate runs after it).
      setImmediate(() => {
        if (settled) return;
        if (useFiles && exited()) { finish(child.exitCode); return; } // file mode: the output is in the file already
        stopChild(); // pipe mode: a grandchild may hold the pipe, so the old stop and grace time stay
      });
    }, timeoutMs);
    function finish(status) {
      if (settled) return;
      settled = true;
      if (child && activeCr === child) activeCr = null; // a timeout settles with no close event: the signal handler must not stop a dead child
      clearInterval(ticker);
      clearTimeout(limit);
      file?.end();
      closeFds();
      if (useFiles) { stdout = readTextOrEmpty(streamTo); stderr = readTextOrEmpty(`${streamTo}.err`); }
      // The stream commits its last chunk in a later turn: resolve after it has, so a reader of streamTo sees the whole stream.
      const outcome = { status, stdout, stderr, timedOut, error, errorCode, streamError };
      if (file) streamDone(file).then(() => resolve({ ...outcome, streamError: outcome.streamError ?? streamError }));
      else resolve(outcome);
    }
    const spawnedFrom = Date.now();
    try {
      if (useFiles) { fds.push(openSync(streamTo, 'w')); fds.push(openSync(`${streamTo}.err`, 'w')); } // one push per open: a failed second open leaves the first for closeFds
      const stdio = useFiles ? ['ignore', fds[0], fds[1]] : ['ignore', 'pipe', 'pipe'];
      const runEnv = withRunTemp(null); // the run Temp over this process's env; null with no open run: the child inherits as before
      child = spawnFn(command, [...prefixArgs, ...args], { cwd, windowsHide: true, detached: process.platform !== 'win32', stdio, ...(runEnv ? { env: runEnv } : {}) });
    } catch (err) {
      error = String(err.message);
      errorCode = err.code;
      finish(null);
      return;
    }
    recordBorn(child, spawnedFrom);
    closeFds(); // the child holds its own copies of the two files
    activeCr = child;
    crChildren.add(child);
    const gone = () => crChildren.delete(child);
    child.on('exit', gone);
    child.on('error', gone);
    const forget = () => { if (activeCr === child) activeCr = null; };
    child.on('error', (err) => { forget(); error = String(err.message); errorCode = err.code; finish(null); });
    child.on('close', (code, signal) => {
      if (runTemp && signal) runTempDoubt = true; // a grandchild of the review may outlive it (kept: timeout)
      forget();
      finish(code);
    });
    if (useFiles) return;
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (settled) return;
      stdout += chunk;
      file?.write(chunk);
      const lines = (partial + chunk).split('\n');
      partial = lines.pop();
      for (const line of lines) lastEvent = /"type"\s*:\s*"([^"]+)"/.exec(line)?.[1] ?? lastEvent;
    });
    child.stderr.on('data', (chunk) => { if (!settled) stderr += chunk; });
  });
}

/** A spawn failure that means the process never started: no CodeRabbit review was begun, so no run is spent. */
const NOT_STARTED = /ENOENT|EINVAL|EACCES|EPERM/;
/** The CLI is not installed (cli-missing). Any other spawn failure is cli-error. */
const MISSING = /ENOENT|EINVAL/;

const skipped = (reason, detail) => ({ ...result('coderabbit', 'SKIP', detail), skipReason: reason });

const safeText = (s) => String(s).replace(/[^A-Za-z0-9._-]/g, '_');
const safeName = (s) => `${safeText(s)}-${createHash('sha1').update(String(s)).digest('hex').slice(0, 8)}`;
/** The local calendar day, so a late-evening run is dated the day Dave sees (the stamp `at` stays UTC). */
const dayOf = (now) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
/** The local time as HHMMSS, for a log name. */
const clockOf = (now) => [now.getHours(), now.getMinutes(), now.getSeconds()].map((n) => String(n).padStart(2, '0')).join('');
const rel = (root, p) => path.relative(root, p).replace(/\\/g, '/');

/** The counter of a branch: { branch, runs }. Only a file that is not there is an empty one. Any other read error is thrown: a counter that cannot be read says nothing about the paid runs. */
function readCounter(file, branch) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch (err) { if (err?.code === 'ENOENT') return { branch, runs: [] }; throw err; }
  const doc = JSON.parse(text);
  if (!doc || !Array.isArray(doc.runs)) throw new Error('shape');
  return doc;
}

/** The JSON objects of an NDJSON text. Blank and non-JSON lines are skipped (and counted by the caller). */
function jsonObjects(text) {
  return String(text ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => {
    try {
      const o = JSON.parse(l);
      return o && typeof o === 'object' && !Array.isArray(o) ? o : null;
    } catch { return null; }
  });
}

/** { remaining, retryMinutes } from the `cr usage --agent` report, or null when it holds no number `remaining`. */
export function parseUsage(text) {
  for (const o of jsonObjects(text)) {
    // CLI 0.9.0 prints the counts under includedReviews; a flat object is read too.
    const counts = [o?.includedReviews, o, o?.usage, o?.data].find((c) => typeof c?.remaining === 'number');
    if (!counts) continue;
    const ms = Number(counts.fullCapacityInMs);
    return { remaining: counts.remaining, retryMinutes: Number.isFinite(ms) && ms > 0 ? Math.ceil(ms / MIN) : null };
  }
  return null;
}

/** True when `cr usage --agent` reports that CodeRabbit could not look the usage up: a usage status record with status "unavailable". */
export function usageUnavailable(text) {
  return jsonObjects(text).some((o) => o?.type === 'status' && o?.phase === 'usage' && o?.status === 'unavailable');
}

/**
 * What a finished run billed: { files, costCents, unitPriceCents, method } from the complete record's `usageCost`, or null for a free run
 * (no usageCost) and for a malformed one. A charge needs costCents as a whole number above 0. A missing file count reads as 0; a bad one
 * makes the whole record malformed. CLI 0.9.0 bills past the free hourly allowance with no flag and no prompt when usage billing is on
 * (Dave, 2026-11-02).
 */
export function usageCostOf(complete) {
  const u = complete?.usageCost;
  if (!u || typeof u !== 'object' || Array.isArray(u)) return null;
  if (!Number.isInteger(u.costCents) || u.costCents <= 0) return null;
  const given = u.billedFilesCount !== undefined;
  if (given && (!Number.isInteger(u.billedFilesCount) || u.billedFilesCount < 0)) return null;
  return { files: given ? u.billedFilesCount : 0, costCents: u.costCents, unitPriceCents: Number.isInteger(u.unitPriceCents) ? u.unitPriceCents : null, method: typeof u.billingMethod === 'string' && u.billingMethod !== '' ? u.billingMethod : null };
}

/** ", billed $1.00 (usage credits)" for a billed run, or "". */
export function billedText(usageCost) {
  if (!usageCost) return '';
  const method = usageCost.method ? ` (${usageCost.method.replace(/_/g, ' ')})` : '';
  return `, billed $${(usageCost.costCents / 100).toFixed(2)}${method}`;
}

const SEVERITIES = ['critical', 'major', 'minor', 'trivial', 'info'];
/** A status or complete record whose own `status` field is one of these stops the run. Text inside a finding never does. */
const AWAITING_STATUS = /^(?:awaiting_confirmation|action_required)$/i;
const KNOWN_EVENTS = new Set(['review_context', 'status', 'heartbeat', 'finding', 'complete', 'error']);

/**
 * Reads an agent stream. Pure. { findings, bySeverity, complete, errors, awaiting, unknown, reviewContext, unparsed, usageCost }.
 * usageCost is usageCostOf(the complete record): null for a free run.
 * A finding has severity, file (fileName), start and end (startLine, endLine) and text (the first non-empty of title,
 * comment, codegenInstructions). Severity "none" is not a finding.
 */
export function parseAgentStream(text) {
  const p = { findings: [], bySeverity: {}, complete: null, errors: [], awaiting: null, unknown: [], reviewContext: false, unparsed: 0, usageCost: null, progress: 0 };
  for (const o of jsonObjects(text)) {
    if (o === null) { p.unparsed += 1; continue; }
    if ((o.type === 'status' || o.type === 'complete') && AWAITING_STATUS.test(String(o.status ?? ''))) p.awaiting ??= String(o.status).toLowerCase();
    if (o.type === 'finding') {
      const severity = String(o.severity ?? 'info').toLowerCase();
      if (severity === 'none') { p.progress += 1; continue; } // a none finding is a review event: the review began (card rename-readers-both-paths)
      p.bySeverity[severity] = (p.bySeverity[severity] ?? 0) + 1;
      p.findings.push({ severity, file: o.fileName ?? o.path ?? o.file ?? '?', start: o.startLine, end: o.endLine, text: [o.title, o.comment, o.codegenInstructions].find((v) => typeof v === 'string' && v.trim() !== '') ?? '' });
    } else if (o.type === 'complete') { p.complete = o; p.usageCost = usageCostOf(o); }
    else if (o.type === 'error') p.errors.push(o);
    else if (o.type === 'review_context') p.reviewContext = true;
    else if (o.type === 'status' || o.type === 'heartbeat') p.progress += 1;
    else if (!KNOWN_EVENTS.has(o.type) && !p.unknown.includes(String(o.type))) p.unknown.push(String(o.type));
  }
  return p;
}

const rank = (s) => (SEVERITIES.includes(s) ? SEVERITIES.indexOf(s) : SEVERITIES.length);
const lineRange = (f) => (f.start == null ? '' : `:${f.start}${f.end != null && f.end !== f.start ? `-${f.end}` : ''}`);

/** Up to 20 finding lines, worst first, then notes about unknown events, a failed local save and non-JSON lines. */
function streamNotes(p) {
  const lines = [...p.findings].sort((a, b) => rank(a.severity) - rank(b.severity)).slice(0, 20).map((f) => clip(`${f.severity} ${f.file}${lineRange(f)} ${f.text}`.trim(), 170));
  if (p.findings.length > 20) lines.push(`... and ${p.findings.length - 20} more finding(s): read the output file`);
  if (p.unknown.length > 0) lines.push(`unknown event type(s) in the stream: ${p.unknown.join(', ')}`);
  if (p.complete?.persistence?.status === 'failed') lines.push(`the CLI could not save the results locally (${p.complete.persistence.errorCode ?? 'unknown'}): the findings above are from this stream only`);
  if (p.unparsed > 0) lines.push(`${p.unparsed} output line(s) were not JSON`);
  return lines;
}

/** The CLI's error when .coderabbit.yaml path_filters leave it no file (docs/** is excluded). Only a docs-only branch may skip on it. */
const NO_FILES_TO_REVIEW = /No files to review/i;

/**
 * Verdict from the parsed stream and how the process ended (`exitProblem`: a text, or null). The output path is added by the caller.
 * `docsOnly`: every changed file is docs (the evidence step's computation). With it, an error stream that holds only "No files to
 * review" is a SKIP docs-only. Any other error, or a branch with a non-docs file, is a FAIL as before.
 */
function crVerdict(p, { exitProblem, base, docsOnly = false }) {
  const notes = streamNotes(p);
  const c = p.complete;
  // A billed run that fails (a complete record with a cost, then an INCOMPLETE outcome or a bad exit) already wrote its ledger row: the FAIL line says the cost too.
  const fail = (detail) => result('coderabbit', 'FAIL', c && p.usageCost ? `${detail.replace(/\.$/, '')}${billedText(p.usageCost)}.` : detail, notes);
  if (p.awaiting) return fail(`the CLI ended ${p.awaiting}: stop and report to Dave; do not confirm anything.`);
  // The real CLI exits 1 on "No files to review" (seen 11-06), so exit 1 or a clean exit is allowed. Any other exit, a timeout or a spawn error is a stopped review: FAIL.
  if (docsOnly && (!exitProblem || exitProblem === 'exit 1') && !c && p.errors.length > 0 && p.errors.every((e) => NO_FILES_TO_REVIEW.test(String(e.message ?? '')))) {
    return skipped('docs-only', `every changed file is docs and .coderabbit.yaml path_filters exclude docs/**, so the CLI had no file to review ("${clip(String(p.errors[0].message ?? '').split('\n')[0], 80)}"); the run is given back.`);
  }
  if (p.errors.length > 0 && !c) {
    const e = p.errors[0];
    return fail(`the CLI sent an error event (${e.errorType ?? 'unknown'}): ${clip(String(e.message ?? ''), 160)}${exitProblem ? `; ${exitProblem}` : ''}.`);
  }
  if (exitProblem) return fail(`the CLI did not finish: ${exitProblem}; the ${p.findings.length} finding(s) read before the stop are kept.`);
  if (!c) return fail(`INCOMPLETE: no complete event in the stream (${p.findings.length} finding(s) kept).`);
  if (c.status === 'review_skipped') return skipped('no-changes', `the CLI found no changes to review with --committed --base-commit (the merge base of HEAD and ${FORK}/${base}): check --base and that the work is committed.`);
  if (c.outcome === 'failed' || Number(c.unreviewedFileCount) > 0) {
    return fail(`INCOMPLETE: outcome ${c.outcome ?? 'unknown'}, ${Number(c.unreviewedFileCount) || 0} file(s) not reviewed${c.message ? ` (${clip(String(c.message), 100)})` : ''}.`);
  }
  const words = SEVERITIES.filter((s) => p.bySeverity[s]).map((s) => `${p.bySeverity[s]} ${s}`).join(', ');
  return result('coderabbit', 'PASS', `${p.findings.length} finding(s)${words ? ` (${words})` : ''}${billedText(p.usageCost)}${c.reused ? ', a reused result (not a new review)' : ''}, advisory only (fix real ones, then re-run the Evidence GREEN).`, notes);
}

/**
 * True when the run reviewed nothing and nothing was billed: the verdict is FAIL and the stream holds an error event and no complete event, no finding,
 * no status, heartbeat or none-severity event, no cost, no line that was not JSON and no unknown event type, and the process ended on its own error
 * (`exitProblem` is null or "exit 1", as partialRowOf reads it). A time-out, another exit or a spawn error gives false. Any doubt gives false:
 * a missing field in `parsed` reads as a doubt (cards prepr-cli-slot-provider-failure and rename-readers-both-paths).
 */
export function reviewedNothing(parsed, verdict, exitProblem = null) {
  if (verdict?.status !== 'FAIL' || !parsed) return false;
  if (exitProblem && exitProblem !== 'exit 1') return false;
  if ((parsed.unparsed ?? 1) !== 0 || !Array.isArray(parsed.unknown) || parsed.unknown.length > 0) return false;
  return !parsed.complete && (parsed.errors?.length ?? 0) > 0 && (parsed.findings?.length ?? 0) === 0 && (parsed.progress ?? 1) === 0 && !parsed.usageCost;
}

/**
 * Counter-row fields for a CLI run that stopped part way (rule A). Returns null unless the run ended with a complete record, no error
 * event, an exit of 0 or 1 and a positive count of files the CLI did not review. Positions only: no finding text goes in the row.
 */
function partialRowOf({ verdict, parsed, exitProblem, changedPaths = [] }) {
  const c = parsed?.complete;
  if (verdict?.status !== 'FAIL' || !c) return null;
  if (c.status === 'review_skipped' || c.outcome === 'failed') return null;
  const unreviewed = Number(c.unreviewedFileCount);
  if (!Number.isInteger(unreviewed) || unreviewed <= 0) return null;
  if ((parsed.errors ?? []).length > 0 || parsed.awaiting) return null;
  // A line that was not JSON may have been a finding: the row could list fewer findings than the run found. Fail closed.
  if (Number(parsed.unparsed ?? 0) > 0) return null;
  if (exitProblem && exitProblem !== 'exit 1') return null;
  const reviewed = Array.isArray(c.reviewedFiles) ? c.reviewedFiles.length : Math.max(0, changedPaths.length - unreviewed);
  const asInt = (v) => (Number.isInteger(v) ? v : null);
  const findings = (parsed.findings ?? []).map((f) => ({
    file: typeof f.file === 'string' && f.file !== '?' && f.file !== '' ? f.file : null,
    start: asInt(f.start),
    end: asInt(f.end),
  }));
  return { partial: true, unreviewed, reviewed, findings };
}

/** True when a finding's lines were changed after the run: an old-side hunk of `git diff --unified=0` overlaps start..end. Fails closed. */
function findingFixed(git, from, to, f) {
  if (!f || typeof f.file !== 'string' || f.file === '' || f.file === '?') return false;
  if (!Number.isInteger(f.start) || f.start < 1) return false;
  const end = f.end === null || f.end === undefined ? f.start : f.end;
  if (!Number.isInteger(end) || end < f.start) return false;
  // The name is a literal path (--literal-pathspecs): ":(top)x" or "src/*.ts" must not match files. --inter-hunk-context=0 keeps far hunks apart whatever the user's git config says.
  const d = git(['--literal-pathspecs', 'diff', '--no-color', '--unified=0', '--inter-hunk-context=0', '--no-renames', `${from}..${to}`, '--', f.file]);
  if (d.status !== 0) return false;
  for (const m of d.stdout.matchAll(/^@@ -(\d+)(?:,(\d+))? \+\d+(?:,\d+)? @@/gm)) {
    const a = Number(m[1]);
    const b = m[2] === undefined ? 1 : Number(m[2]);
    if (b > 0 && a <= end && a + b - 1 >= f.start) return true;
  }
  return false;
}

/**
 * Rule A: how many partial rows earn the cap skip at `head`, and the largest unreviewed count among them. A row earns only when it has
 * partial === true, reviewed >= 1, unreviewed >= 1, a 40-hex head that is an ancestor of `head`, a findings list, and every finding fixed.
 */
export function partialEarnedFor(root, rows, head) {
  const git = makeGit(root);
  let earned = 0;
  let unreviewed = 0;
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row?.partial !== true || row.gateFailed === true || row.reviewedNothing === true) continue;
    if (!Number.isInteger(row.reviewed) || row.reviewed < 1) continue;
    if (!Number.isInteger(row.unreviewed) || row.unreviewed < 1) continue;
    if (typeof row.head !== 'string' || !/^[0-9a-f]{40}$/.test(row.head)) continue;
    if (!Array.isArray(row.findings)) continue;
    if (git(['merge-base', '--is-ancestor', row.head, head]).status !== 0) continue;
    if (!row.findings.every((f) => findingFixed(git, row.head, head, f))) continue;
    earned += 1;
    unreviewed = Math.max(unreviewed, row.unreviewed);
  }
  return { earned, unreviewed };
}

/** Rule A: a cap skip earned by a partial run needs the PR body line "CLI unreviewed files: <n>", n equal to the stamp's count. */
export function partialBodyCheck({ body, unreviewed }) {
  const nums = [...String(body ?? '').matchAll(/^\s*(?:[-*]\s+)?CLI unreviewed files:\s*(\d+)\s*$/gim)].map((m) => Number(m[1]));
  if (nums.length >= 1 && nums.every((n) => n === unreviewed)) return result('coderabbit:partial-body', 'PASS', `the PR body names the ${unreviewed} file(s) the CLI did not review`);
  return result('coderabbit:partial-body', 'FAIL', `the cap skip is earned by a partial CLI run: add one line "CLI unreviewed files: ${unreviewed}" to the PR body (n from cr_unreviewed_files).`);
}

const withOutput = (verdict, savedAs) => ({ ...verdict, detail: `${verdict.detail} Output: ${savedAs}` });

/**
 * The folder of the run counter and the run lock: the primary checkout's .claude/cache/pre-pr, found through git's common dir, so
 * every worktree of the repo shares one cap. A folder that is not the root of a checkout keeps its own (and never reaches a repo
 * above it).
 */
export function sharedPrDir(root) {
  const git = (...a) => spawnSync('git', a, { cwd: root, encoding: 'utf8', windowsHide: true });
  const top = git('rev-parse', '--show-toplevel');
  const common = git('rev-parse', '--git-common-dir');
  const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
  if (top.status === 0 && common.status === 0 && same(top.stdout.trim(), root)) {
    const dir = path.resolve(root, common.stdout.trim());
    if (path.basename(dir) === '.git') return path.join(path.dirname(dir), '.claude', 'cache', 'pre-pr');
  }
  return path.join(root, '.claude', 'cache', 'pre-pr');
}

/**
 * The branch's first own commit: the oldest commit of `git rev-list --reverse --first-parent <base>..<branch>`, or '' when the branch has
 * none or git cannot tell (not a checkout). It makes a branch name that is reused for new work start with an empty count. A merge of the base
 * into the branch leaves it unchanged (the first-parent line stays), so the cap holds across a merge of main. A rebase or an amend of
 * that commit rewrites it and so starts a new count. HEAD is read only when the branch ref does not exist.
 */
function firstOwnCommitOf(root, branch, base) {
  for (const tip of [`refs/heads/${branch}`, 'HEAD']) {
    const r = spawnSync('git', ['rev-list', '--reverse', '--first-parent', `${base}..${tip}`], { cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
    if (r.status !== 0) continue;
    const first = r.stdout.split(/\r?\n/)[0].trim();
    return /^[0-9a-f]{40}$/.test(first) ? first : '';
  }
  return '';
}

/** { dir, counter, lock } for a branch, in the shared folder. The key is the branch name plus its first own commit (see firstOwnCommitOf). */
export function crPaths(root, branch, base = 'main') {
  const dir = sharedPrDir(root);
  const firstCommit = firstOwnCommitOf(root, branch, base);
  const name = safeName(firstCommit ? `${branch}@${firstCommit}` : branch);
  return { dir, counter: path.join(dir, `cr-runs-${name}.json`), lock: path.join(dir, `cr-lock-${name}.json`) };
}

/**
 * May run 2 of this branch start with no tap? The `standing` of run2Needed, one answer for the peek, the claim and ship-ask. false: main does not say "on" (standingRun2).
 * 'used': it does, but a run of this branch started that way before, so the tap is needed (standingRowsOf). 'stale': it does, but this run did not get main from GitHub
 * (gotMain), so the tap is needed. A caller that does not say `mainFetched: true` is such a run. `counter` is the counter file that the caller read.
 */
export function standingFor({ counter, branch, git, mainFetched = false }) {
  if (!standingRun2({ git })) return false;
  if (standingRowsOf({ counter, branch }) > 0) return 'used';
  return mainFetched === true ? true : 'stale';
}

/**
 * How many runs of this branch started with no tap. All files of the branch name beside `counter` count, because a rebase, an amend or a local main that moves gives the
 * branch another file (crPaths). Infinity when the folder cannot be read or a file that it lists cannot be opened: then the tap is needed. A name that is used again for new
 * work needs the tap too.
 */
function standingRowsOf({ counter, branch }) {
  const start = `cr-runs-${safeText(branch)}`;
  const mine = (name) => name.startsWith(start) && /^(?:_[0-9a-f]{40})?-[0-9a-f]{8}\.json$/.test(name.slice(start.length)); // the two forms of crPaths, and no longer name
  try {
    const dir = path.dirname(counter);
    const files = readdirSync(dir).filter(mine).map((name) => path.join(dir, name));
    if (!files.every((file) => existsSync(file))) return Infinity; // readCounter takes such a file as a branch with no run
    const docs = files.map((file) => readCounter(file, branch));
    return standingCount(docs.filter((doc) => (doc.branch ?? branch) === branch).flatMap((doc) => doc.runs));
  } catch { return Infinity; }
}

/**
 * How many CLI runs on this branch finished with a PASS (the cap counts only these for the hook). 0 when there is no counter. A run whose head failed a
 * test gate (gateFailed) is never counted: the pre-pr-gate hook accepts a cap skip on one finished run, and that run did not vouch for a head that passed.
 */
export function finishedRuns(root, branch, base = 'main') {
  try { return readCounter(crPaths(root, branch, base).counter, branch).runs.filter((r) => r.complete === true && r.gateFailed !== true).length; } catch { return 0; }
}

const CHICAGO_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' });
/** The Chicago calendar day of an ISO time ("2026-10-27"), or '' when the time cannot be read. An explicit zone: the machine zone is not the rule. */
const chicagoDay = (iso) => { const t = Date.parse(iso); return Number.isFinite(t) ? CHICAGO_DAY.format(t) : ''; };

/** How many rows marked reviewedNothing use no slot, per counter file, by either free path. The cap bounds paid spend, and "not billed" rests on the stream text. */
const RN_FREE_LIMIT = 2;

/**
 * How many rows use a slot of the cap. A row on a head with no new code uses none. A row whose run failed a test gate (gateFailed) and did NOT finish its
 * review (complete is not true: killed, cut off, nothing reviewed) uses none, but only the first such row of each Chicago day: the next one counts as a normal slot.
 * A review that finished always counts, whatever a later gate said (card prepr-cli-cap-count, Dave 2026-11-25). A time that cannot be read counts (fail closed).
 * A row of an extra run (the extra-run flag after Dave's tap, extraRun true) uses no slot: the override is for that one run, so the next run is capped again.
 * A row marked reviewedNothing (a provider failure, cards prepr-cli-slot-provider-failure and rename-readers-both-paths) uses no slot while fewer than
 * RN_FREE_LIMIT marked rows were free in this counter file. It takes the day path first when it is gateFailed and the day is free, else the marked path:
 * every free marked row counts against RN_FREE_LIMIT. The true bound is two marked rows plus one day slot per Chicago day: a marked row over the limit of two still falls to the day check, as an unfinished gateFailed row does (Dave, 2026-11-25).
 * A row that is not marked keeps the day path only. The copy in ship-ask.mjs follows this text.
 * A row still at outcome started, with no complete and no saved output, is a run that was killed (Claude Code stops a heavy run for low memory) or crashed
 * before it finished: it uses no slot (card prepr-cli-killed-run-slot). A started row whose output path is saved (`output`, a non-empty text) counts: the CLI ran.
 * A row marked reused is a CLI result that reviewed nothing new (its complete event said reused: true): it uses no slot, is not complete, and the next run on its head
 * passes --fresh (card prepr-cr-reused-no-slot).
 */
export const runUsesSlot = (r) => r?.reused !== true && (r?.outcome !== 'started' || r?.complete === true || (typeof r?.output === 'string' && r.output !== ''));

export function countedRuns(rows) {
  const freeDays = new Set();
  let counted = 0;
  let freeNothing = 0;
  for (const r of rows.filter((x) => x.newCode !== false && x.extraRun !== true && runUsesSlot(x))) {
    const day = r.gateFailed === true && r.complete !== true ? chicagoDay(r.at) : '';
    const dayFree = day !== '' && !freeDays.has(day);
    if (r.reviewedNothing === true && freeNothing < RN_FREE_LIMIT) {
      if (dayFree) freeDays.add(day);
      freeNothing += 1;
      continue;
    }
    if (dayFree) { freeDays.add(day); continue; }
    counted += 1;
  }
  return counted;
}

/** Mark the counter row of this run (same head and time) gateFailed. Returns false when there is no such row. Only that row changes. */
export function markGateFailed(counterFile, { head, at }) {
  return underCounterLock(counterFile, () => {
    const doc = readCounter(counterFile, '');
    const row = doc.runs.find((r) => r.head === head && r.at === at);
    if (!row) return false;
    row.gateFailed = true;
    writeFileSync(counterFile, JSON.stringify(doc, null, 2));
    return true;
  });
}

/**
 * Runs `fn` (one read, change and write of the counter) under the file lock of the counter, so two runs that write at the same time lose no change (counsel T3 of the one-tap
 * switch). It is not the run lock of acquireLock: a run holds that one for its whole review, and this one for some milliseconds. A lock that stays held is a write that failed: it throws.
 * The lock of a process that is gone counts as dead after COUNTER_STALE_MS, inside the wait of 5 seconds. With the limit of 30 seconds a run that died lost the write of the next one.
 */
const COUNTER_STALE_MS = 2000;
function underCounterLock(file, fn) {
  mkdirSync(path.dirname(file), { recursive: true });
  let value;
  const got = withLock(file, { lockStaleMs: COUNTER_STALE_MS }, () => { value = fn(); return { ok: true }; });
  if (got.ok !== true) throw new Error(`the run counter was not written: ${got.detail}`);
  return value;
}

/** Change the counter from its CURRENT text: read, let `change` edit the document, write. The caller names the one row it changes. */
function updateCounter(file, branch, change) {
  underCounterLock(file, () => {
    const doc = readCounter(file, branch);
    change(doc);
    writeFileSync(file, JSON.stringify(doc, null, 2));
  });
}

/** An empty or half-written lock younger than this may still be in its writer's hands (wx creates, then writes). */
export const LOCK_GRACE_MS = 10_000;

const pidAlive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
};

/**
 * What stands at the path of the run lock: 'gone', 'dead', or { pid, head } of its holder (both null while its body is not written yet). A lock is dead when its pid is not alive, its
 * body cannot be read, or it is older than `staleMs` (pids are reused on Windows, so a live pid alone does not prove the run is still going).
 */
function lockState(file, { nowMs, staleMs, stat }) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch (err) {
    if (err.code === 'ENOENT') return 'gone'; // the holder just released it
    throw err; // another read error: never remove a lock we cannot read
  }
  let held = null;
  try { held = JSON.parse(text); } catch { held = null; }
  if (!held) {
    // Empty or half-written: wx creates the file before its body is written. It is dead only when it is old enough that no live writer can
    // still be between those two steps (LOCK_GRACE_MS), else it is held.
    let mtimeMs;
    try { mtimeMs = stat(file).mtimeMs; } catch (err) {
      if (err.code === 'ENOENT') return 'gone'; // the next create can win (L6)
      throw err; // another stat error: never guess the lock's age
    }
    return Date.now() - mtimeMs < LOCK_GRACE_MS ? { pid: null, head: null } : 'dead';
  }
  const age = nowMs - Date.parse(held.at);
  return Number.isInteger(held.pid) && pidAlive(held.pid) && !(age > staleMs) ? { pid: held.pid, head: held.head } : 'dead';
}

/**
 * Takes the run lock: a file made with flag wx that holds { pid, head, at }. { ok: true } when it is ours. { ok: false, pid, head } when a live process holds it.
 * A dead lock (lockState) is removed under its own short lock, and it is judged again there: two runs can find the same dead lock, and the slower one must not remove the new lock of
 * the faster one (counsel T3 of the one-tap switch: both runs then had the lock). Only this step removes a lock of another run (releaseLock removes the own one), so the wx create picks one winner.
 */
export function acquireLock(file, info, { nowMs, staleMs, stat = statSync }) {
  mkdirSync(path.dirname(file), { recursive: true });
  const look = () => lockState(file, { nowMs, staleMs, stat });
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      writeFileSync(file, JSON.stringify(info), { flag: 'wx' });
      return { ok: true };
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
    const state = look();
    if (state === 'gone') continue;
    if (state !== 'dead') return { ok: false, ...state };
    withLock(`${file}.takeover`, {}, () => { if (look() === 'dead') rmSync(file, { force: true }); });
  }
  return { ok: false, pid: null, head: null };
}

/**
 * Removes the run lock of `info`, and only that one. A run that went on longer than `staleMs` (a PC that slept) lost its lock to another run, and that one still needs it. A lock that
 * cannot be read stays: the next run judges it (lockState).
 */
function releaseLock(file, info) {
  try { if (readFileSync(file, 'utf8') === JSON.stringify(info)) rmSync(file, { force: true }); } catch { /* it is gone, or it cannot be read */ }
}

/**
 * The free check before a slot is spent. Returns { skip, remaining }. `skip` is a SKIP when the CLI is missing (cli-missing), broken
 * (cli-error) or has no included review left (rate-limited). `remaining` is the included reviews left, or null when the count is unknown.
 */
async function preflight(runner, root) {
  const r = await runner({ cwd: root, args: CR_USAGE_ARGS, timeoutMs: USAGE_TIMEOUT_MS });
  // CodeRabbit could not look the count up (exit 1, status "unavailable"): the count is unknown, not the CLI broken. Go on: the
  // review itself stops on awaiting_confirmation past the allowance, and pre-pr never passes --use-credits.
  if (!r.error && !r.timedOut && usageUnavailable(r.stdout)) return { remaining: null };
  if (r.error || r.timedOut || r.status !== 0) {
    const missing = Boolean(r.error) && MISSING.test(String(r.errorCode ?? r.error));
    const why = r.timedOut ? 'timed out' : r.error ?? `exit ${r.status}${r.stderr ? `: ${clip(r.stderr.trim().split(/\r?\n/)[0], 100)}` : ''}`;
    return { skip: skipped(missing ? 'cli-missing' : 'cli-error', `cr usage --agent failed (${why}), so no CLI review was started and no run was spent. ${missing ? 'Install cr or ask Dave' : 'Check cr auth status; a retry costs nothing'}`) };
  }
  const usage = parseUsage(r.stdout);
  if (usage && usage.remaining <= 0) {
    const wait = usage.retryMinutes === null ? 'the wait is unknown' : `capacity returns in about ${usage.retryMinutes} min`;
    return { skip: { ...skipped('rate-limited', `no included CLI review is left (remaining ${usage.remaining}); ${wait}. No run was spent`), retryMinutes: usage.retryMinutes } };
  }
  return { remaining: usage ? usage.remaining : null };
}

/** The cost of one reviewed file in cents (coderabbit-cli.md: usage billing, $0.25 per reviewed file). */
export const CR_CENTS_PER_FILE = 25;

/**
 * The cost of a billed CLI run: { files, cents } = every changed file x $0.25. No file is left out, not even one .coderabbit.yaml
 * path_filters exclude: nobody has shown the CLI honors them, so the estimate errs high. Null when the file list is unknown.
 */
export function estimateCliCost(changedPaths) {
  if (!Array.isArray(changedPaths)) return null;
  return { files: changedPaths.length, cents: changedPaths.length * CR_CENTS_PER_FILE };
}

const usdOf = (cents) => `$${(cents / 100).toFixed(2)}`;

/** The most that a run can cost, for a line that comes before the usage is read. No estimate: the cost is unknown. `cap` is the daily cap in dollars, or null when none is set. */
const mostCost = (estimate, cap) => `${estimate ? `${estimate.files} file(s) x $0.25 = up to ${usdOf(estimate.cents)}` : 'cost unknown, because the changes step failed'}; ${cap === null ? 'no daily cap is set' : `the daily cap is ${usdOf(Math.round(cap * 100))}`}`;

/** One line for the run: the estimate and the included reviews left ("unknown" when the count could not be read). */
export function estimateLine(estimate, remaining) {
  const left = remaining === null ? 'included reviews left: unknown' : `included reviews left: ${remaining}`;
  if (!estimate) return `pre-pr: cr review cost if billed: unknown (changed files not known); ${left}`;
  return `pre-pr: cr review cost if billed: ${estimate.files} file(s) x $0.25 = ${usdOf(estimate.cents)}; ${left}`;
}

/** The saved output file of a finished review of the head with this short sha, in the e2e folder, or undefined. */
function savedReviewFor(e2e, short) {
  return existsSync(e2e) ? readdirSync(e2e).find((n) => new RegExp(`^\\d{4}-\\d{2}-\\d{2}-pre-pr-cr-${short}\\.txt$`).test(n)) : undefined;
}

/** A run that starts no CLI review: the skip flag, or an app whose contract does not ask for one. */
const crSkipOf = ({ mode, app, skipCr }) => skipCr || (mode === 'app' && app?.contract?.cli_review !== true);

/** The hosts that a run of this kind needs (card small-fixes-1223): the review host only when the CLI review runs. */
export const netHosts = (run) => ['https://github.com/', 'https://api.github.com/', ...(crSkipOf(run) ? [] : ['https://app.coderabbit.ai/'])];

/**
 * Will this run ask for Dave's run-2 tap (card prepr-run2-peek)? It reads and writes nothing, and it never uses the tap. { needed, reason, tapped }, and standing: true
 * when run 2 starts with no tap because oneTap is on.
 * Needed is true only when every exit before the claim that it can read cheaply is ruled out; a read that throws gives 'unknown', and the claim in
 * reviewUnderLock stays the fail-closed check. Not read here: the usage call (a rate limit, or an estimate over the daily cap).
 */
export function peekCliRun2({ root, branch, head, base = 'main', config = null, git = makeGit(root), skip = false, capOverride = null, now = new Date(), ledgerPath = null, guardPaths = undefined, bandDeps = {}, mainFetched = false }) {
  try {
    const paths = guardPaths === undefined ? bothSidePaths(git, `${resolveBaseCommit(git, base)}...HEAD`) : guardPaths;
    const changed = () => changedFiles(git, base, resolveBaseCommit(git, base)).paths;
    const noCli = skip
      || Boolean(answerKeyCheck({ root, paths }))
      || demotedDecision({ config, changedPaths: config ? changed() : [], head, branch, root, deps: bandDeps }).skip;
    const { counter } = crPaths(root, branch, base);
    let runs = null;
    try { runs = readCounter(counter, branch).runs; } catch { /* unknown */ }
    const needed = run2Needed({
      skip: noCli,
      savedHead: Boolean(savedReviewFor(path.join(root, '.claude', 'cache', 'e2e'), head.slice(0, 7))),
      runs,
      newCode: runs ? carriesNewCode(makeGit(root), base, lastReviewedOf(runs), head, config) : true,
      counted: runs ? countedRuns(runs) : 0,
      limit: CR_RUN_LIMIT,
      extraRun: capOverride?.extraRun === true,
      usageBlocked: cliCapBlock(config ? cliCapOf(config, { override: capOverride?.usd }) : null, now, ledgerPath) !== null,
      standing: standingFor({ counter, branch, git, mainFetched }),
    });
    return { ...needed, tapped: hasRun2Tap({ branch, head }) };
  } catch (err) {
    return { needed: 'unknown', reason: String(err?.message ?? err).split('\n')[0], tapped: false };
  }
}

/** The verdict of a saved review, as a PASS or FAIL step that says why no run was made. */
function reusedReview({ root, e2e, saved, base, why }) {
  // The cost of the saved run was logged when it was paid. A reused line that said "billed" again would read as new spend.
  const verdict = crVerdict({ ...parseAgentStream(readFileSync(path.join(e2e, saved), 'utf8')), usageCost: null }, { exitProblem: null, base });
  return { ...verdict, detail: `${why}: ${verdict.detail} Output: ${rel(root, path.join(e2e, saved))}` };
}

// ---------- the answer-key guard (card prepr-answer-key-cli-guard) ----------
// No CodeRabbit CLI review may read an answer-key path. The match list is the frozen ANSWER_KEY_GLOBS. REVIEW.md "## Skip paths" (parseReviewMd,
// the list that scripts/ratchets/review-skip-sync.mjs ties to the bot configs) is only the drift alarm. The guard checks the paths
// of BOTH sides of the change: `git diff --name-only` follows renames, so a rename out of gold/ names only the new path. A hit is an earned SKIP
// "answer-key" (the stamp and the gate: see answerKeyStep). Fail closed: a list it cannot read or an unknown path list is a FAIL.

export { ANSWER_KEY_GLOBS, answerKeyGlobs, answerKeyCheck };

const closedText = (why) => `the answer-key guard could not check the diff (${why}): no CLI review runs on a diff it cannot check. Fix REVIEW.md or the git read, then run pre-pr again.`;
const hitText = (hits) => `the diff holds an answer-key path (${hits[0]}, ${hits.length} in all)`;

/**
 * Why a hit may not earn the skip, or null. The range is base...HEAD and the stamp records no base, so: with a --base override (not main) a
 * hit is a FAIL; with the default base, a hit path that is not also in the fork/<base>...HEAD list comes from a stale local base, so it is a
 * FAIL that says to update local <base>; an unreadable fork list is a FAIL. No guardBase (a direct call) adds no check.
 */
function baseProblem(hits, guardBase, base) {
  if (!guardBase) return null;
  if (guardBase.override) return `${hitText(hits)} and --base ${base} is not the default base: an earned skip needs the default base, so this is a FAIL. The CLI did not start. Run pre-pr.mjs without --base, or ask the seat.`;
  if (guardBase.forkPaths === undefined) return null;
  if (guardBase.forkPaths === null) return `${hitText(hits)}, but ${FORK}/${base} could not be compared (git failed), so the skip is not earned. The CLI did not start. Run pre-pr.mjs again.`;
  const inFork = new Set(guardBase.forkPaths.map(slashLower));
  const foreign = hits.filter((p) => !inFork.has(slashLower(p)));
  if (foreign.length === 0) return null;
  return `the diff against local ${base} holds an answer-key path (${foreign[0]}, ${foreign.length} in all) that ${FORK}/${base}...HEAD does not hold: local ${base} is behind ${FORK}/${base}. The CLI did not start. Next: update local ${base} (git fetch ${FORK} ${base}, then fast-forward local ${base}), then run pre-pr.mjs again.`;
}

/**
 * The CodeRabbit step result for a guard check. A hit is an earned SKIP "answer-key" (Dave, 2026-11-13): the stamp gets cr_answer_key true and
 * answer_key_paths N, and the pre-pr-gate hook accepts the skip only with both. A guard that cannot check, or a hit with a base problem
 * (baseProblem), is a FAIL. The text names the first path and the count: a path, never file content.
 */
export function answerKeyStep(check, guardBase = undefined, base = 'main') {
  if (check.closed !== undefined) return result('coderabbit', 'FAIL', closedText(check.closed));
  const problem = baseProblem(check.hits, guardBase, base);
  if (problem) return result('coderabbit', 'FAIL', problem);
  const detail = `${hitText(check.hits)}: the CodeRabbit CLI does not run on it. The internal review and a seat diff read replace the CLI.`;
  return { ...skipped('answer-key', detail), answerKeyPaths: check.hits.length };
}

/** The refusal text for cr-fix.mjs and the tests (a string), or null. cr-fix has no stamp, so a hit is a refusal there. */
export function answerKeyBlock(input) {
  const check = answerKeyCheck(input);
  if (!check) return null;
  if (check.closed !== undefined) return `the answer-key guard could not check the diff (${check.closed}): no CLI review starts on a diff it cannot check. Fix REVIEW.md or the git read, then run cr-fix again.`;
  return `${hitText(check.hits)}: no CLI review may start on it. Use the internal review and a seat diff read.`;
}

/** Every path of a change, old and new side (a rename is a delete plus an add), or null when git fails. `range` is e.g. `main...HEAD`. */
export function bothSidePaths(git, range) {
  const r = git(['-c', 'core.quotepath=false', 'diff', '--name-only', '--no-renames', '-z', range]);
  return r.status === 0 ? r.stdout.split('\0').filter(Boolean) : null;
}

/**
 * What the guard needs to trust the pinned range: whether --base is an override (not main). The fork/<base>...HEAD path list is not read any more: the
 * range is the merge base with fork/<base>, taken once, so a move of fork/<base> after the pin must not turn a hit into a FAIL.
 */
export function guardBaseOf(_git, base) {
  return { override: base !== 'main', forkPaths: undefined };
}

/**
 * The PINNED base of a run: `git merge-base HEAD fork/<base>` (the local base when there is no fork ref), or '' when git cannot say. runPrePr reads
 * it once, after the fetch. The changes step, the answer-key guard and `cr review --base-commit` all use this one commit, so a move of the base
 * ref during the run changes nothing the run reads. The merge base is an ancestor of HEAD by construction.
 */
export function resolveBaseCommit(git, base) {
  const forkRef = `refs/remotes/${remoteOf(git)}/${base}`;
  const ref = git(['rev-parse', '--verify', '--quiet', forkRef]).status === 0 ? forkRef : base;
  const r = git(['merge-base', 'HEAD', ref]);
  const sha = r.stdout.trim();
  return r.status === 0 && COMMIT_ID.test(sha) ? sha : '';
}

/** For cr-fix.mjs: the guard detail for the commits `from..HEAD` in `cwd`, or null. */
export const answerKeyRange = (cwd, from) => answerKeyBlock({ root: cwd, paths: bothSidePaths(makeGit(cwd), `${from}..HEAD`) });

// ---------- a read-only note: the CLI store holds a new marker with no git data (step 2c) ----------
// The CLI keeps each review at <store>/<workspace>/<scope>/reviews/<id>/ with a .session-complete-v2 marker ({ hasGitMetadata: boolean }) and,
// when it built git data, a git.json ({ workingDirectory }). The note claims no cause and never changes a verdict. It reads folder names at
// that fixed depth, then at most the marker and git.json of each NEW id: it never enters an id folder or reads a stored diff.

const CR_MARKER = '.session-complete-v2';

/** The CLI review store, or null when LOCALAPPDATA is unset, empty or not an absolute path (no fallback to a path under the cwd). */
export function crStoreRoot(env = process.env) {
  const base = env?.LOCALAPPDATA;
  if (typeof base !== 'string' || base === '' || !path.isAbsolute(base)) return null;
  return path.join(base, 'coderabbit', 'reviews');
}

/** Folder names in `dir`: [] when it is missing, a throw on any other error (a file, no access). Files are skipped. */
function subDirs(dir) {
  try { return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

const scopeKeys = (root, ws) => subDirs(path.join(root, ws)).flatMap((sc) => subDirs(path.join(root, ws, sc, 'reviews')).map((id) => `${ws}/${sc}/reviews/${id}`));

/** The review folders of the store as a Set of `workspace/scope/reviews/id` keys: empty when the store is missing, null on any other error. */
export function listMarkers(root) {
  try { return new Set(subDirs(root).flatMap((ws) => scopeKeys(root, ws))); } catch { return null; }
}

const readJson = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };

/** hasGitMetadata of the marker in one review folder: true or false for a boolean, null for a missing, broken or other value. */
export function readFlag(dir) {
  const flag = readJson(path.join(dir, CR_MARKER))?.hasGitMetadata;
  return typeof flag === 'boolean' ? flag : null;
}

const workingDirOf = (dir) => { const w = readJson(path.join(dir, 'git.json'))?.workingDirectory; return typeof w === 'string' ? w : null; };

/** A folder name for comparing: forward slashes, no trailing slash, lower-case drive letter. A pure string function. */
export function normDir(p) {
  if (typeof p !== 'string') return '';
  const s = p.replace(/\\/g, '/').replace(/\/+$/, '');
  return s === '' && p !== '' ? '/' : s.replace(/^[A-Za-z]:/, (d) => d.toLowerCase());
}

function ownRoots(root) {
  const names = [normDir(root)];
  try { names.push(normDir(realpathSync(root))); } catch { /* the folder may be gone: the plain name stays */ }
  return names.filter(Boolean);
}

const crStoreNote = (key) => `a new CLI store marker has no git data (hasGitMetadata false): %LOCALAPPDATA%\\coderabbit\\reviews\\${key.split('/').join('\\')}; this can be a run of another project. The step still fails.`;

/**
 * The note for the first new review folder (by name) whose marker says hasGitMetadata false and that has no git.json, or null. Null too when
 * a snapshot is null, nothing is new, or any new folder's git.json names this checkout (its own review has git data). A folder whose git.json
 * names another folder is not ours. The text holds the folder key in %LOCALAPPDATA% form: no user path and no file content.
 */
export function storeDiagnostic({ before, after, root, storeRoot }) {
  if (!before || !after || !storeRoot) return null;
  const own = ownRoots(root);
  const fresh = [...after].filter((k) => !before.has(k)).sort().map((key) => ({ key, dir: path.join(storeRoot, ...key.split('/')) }));
  const named = fresh.map((m) => ({ ...m, wd: workingDirOf(m.dir) }));
  if (named.some((m) => m.wd !== null && own.includes(normDir(m.wd)))) return null;
  const bad = named.find((m) => m.wd === null && readFlag(m.dir) === false);
  return bad ? crStoreNote(bad.key) : null;
}

/** The store dep of the step: undefined means the live store (LOCALAPPDATA); null turns the note off. Tests pass their own. */
const liveCrStore = () => ({ root: crStoreRoot(), list: listMarkers, diagnose: storeDiagnostic });

/** The snapshot before the run, or null. Never throws. */
function snapshotStore(store) {
  try { return store?.root ? store.list(store.root) : null; } catch { return null; }
}

/** The note for a FAIL with unreviewed files, or null. Never throws. */
function storeNote(store, before, { verdict, parsed, root }) {
  try {
    if (!store?.root || verdict.status !== 'FAIL' || !(Number(parsed.complete?.unreviewedFileCount) > 0)) return null;
    const note = store.diagnose({ before, after: store.list(store.root), root, storeRoot: store.root });
    return typeof note === 'string' ? note : null;
  } catch { return null; }
}

/**
 * One `cr review --agent --committed` per head, at most CR_RUN_LIMIT per branch across every worktree. In order: --skip-cr; the answer-key guard (a SKIP answer-key when the diff holds an answer-key path, a FAIL when the guard cannot check it: no lock, no slot, no CLI); a saved
 * output for this head (reused, no run); the run lock (a second step on the same branch FAILs while one runs; a stale lock is replaced);
 * the run counter and its cap; the free `cr usage --agent` preflight; the review, streamed to <date>-pre-pr-cr-<sha7>.running.txt and then
 * saved as .txt (a finished review) or .failed.txt. A run that started uses a slot, even if it failed. A process that never started, a failed
 * preflight, a cap and a review_skipped result use none. Findings never fail the step. `log` gets a progress line each minute.
 * `runner` may be sync or async.
 */
export async function runCodeRabbit({ root, branch, head, base, now, runner, skip = false, timeoutMs = CR_TIMEOUT_MIN_DEFAULT * MIN, log = () => {}, cliCapUsd = null, ledgerPath = null, config = null, changedPaths = null, docsOnly = false, guardPaths = undefined, guardBase = undefined, headGit = null, baseCommit = undefined, crStore = liveCrStore(), onSpawned = undefined, capOverride = null, claimOverride = claimCapOverride, claimRun2 = claimCliRun2, bandDeps = {}, early = false, mainFetched = false }) {
  try {
    return await codeRabbitStep({ root, branch, head, base, now, runner, skip, timeoutMs, log, cliCapUsd, ledgerPath, config, changedPaths, docsOnly, guardPaths, guardBase, headGit, baseCommit, crStore, onSpawned, capOverride, claimOverride, claimRun2, bandDeps, early, mainFetched });
  } finally {
    onSpawned?.(); // the step ended without a review (a skip, a reuse, a cap, a failed preflight): the caller must not wait for a spawn
  }
}

async function codeRabbitStep({ root, branch, head, base, now, runner, skip, timeoutMs, log, cliCapUsd, ledgerPath, config, changedPaths, docsOnly, guardPaths, guardBase, headGit, baseCommit, crStore, onSpawned, capOverride, claimOverride, claimRun2, bandDeps, early, mainFetched }) {
  if (skip) return skipped('flag', '--skip-cr: no CLI review was run (the pre-pr-gate hook denies a stamp that skipped it by flag)');
  const keyCheck = answerKeyCheck({ root, paths: guardPaths === undefined ? changedPaths : guardPaths });
  if (keyCheck) return answerKeyStep(keyCheck, guardBase, base);
  // Card re-prepr-cli-consumer: a band that coderabbit.demoted.prepr_cli lists, with a qualifying engine record of the head and no re-promotion, skips the CLI.
  const demoted = demotedDecision({ config, changedPaths, head, branch, root, deps: bandDeps });
  for (const line of demoted.notes) log(line);
  if (demoted.skip) return skipped('demoted', demoted.detail);
  const short = head.slice(0, 7);
  const e2e = path.join(root, '.claude', 'cache', 'e2e');
  const saved = savedReviewFor(e2e, short);
  if (saved) return reusedReview({ root, e2e, saved, base, why: `reused the saved CLI output for ${short} (no run, no slot used)` });
  // A caller that gives no base commit (a direct call) gets the merge base of HEAD and fork/<base> read from the checkout; a value that is given and is not a
  // commit id, or a read that fails, is a FAIL: the CLI reads a pinned diff, so no CLI review starts without one.
  const pin = baseCommit === undefined ? resolveBaseCommit(makeGit(root), base) : baseCommit;
  if (!COMMIT_ID.test(pin ?? '')) return result('coderabbit', 'FAIL', `no pinned base commit (${pin || 'none'}): the CLI reads a pinned diff, so no CLI review starts without one`);
  const paths = crPaths(root, branch, base);
  const mine = { pid: process.pid, head, at: now.toISOString() };
  const lock = acquireLock(paths.lock, mine, { nowMs: now.getTime(), staleMs: timeoutMs + 10 * MIN });
  if (!lock.ok) return result('coderabbit', 'FAIL', `a CodeRabbit run is in progress (pid ${lock.pid ?? 'unknown'}${lock.head ? `, head ${String(lock.head).slice(0, 7)}` : ''}) on ${branch}: wait for it, then run pre-pr.mjs again. If no run is going, delete the lock file ${paths.lock}`);
  try {
    return await reviewUnderLock({ root, branch, head, base, now, runner, timeoutMs, log, paths, e2e, short, cliCapUsd, ledgerPath, config, changedPaths, docsOnly, headGit, baseCommit: pin, crStore, onSpawned, capOverride, claimOverride, claimRun2, bandDeps, early, mainFetched });
  } finally {
    releaseLock(paths.lock, mine);
  }
}

/** The live holder of the CLI lock of this branch, or null (card prepr-cli-early): an early review, or another pre-pr, still runs. A dead or unreadable lock is none. */
function crLockHolder(root, branch, base) {
  try {
    const holder = JSON.parse(readFileSync(crPaths(root, branch, base).lock, 'utf8'));
    return Number.isInteger(holder.pid) && pidAlive(holder.pid) && !(Date.now() - Date.parse(holder.at) > 40 * MIN) ? holder : null;
  } catch { return null; }
}

/** A gate FAIL after an early review (card prepr-cli-early): its counter row names the gate, so the run 2 tap can say why. It stays run 1. Writes only when an early row exists. */
export function markEarlyGateFail(counterFile, branch, gate, lockFile = null) {
  try {
    if (!readCounter(counterFile, branch).runs.some((r) => r.early === true)) return;
    const t = new Date();
    const mine = { pid: process.pid, at: t.toISOString() };
    const lock = lockFile ? acquireLock(lockFile, mine, { nowMs: t.getTime(), staleMs: 40 * MIN }) : null;
    if (lock && !lock.ok) return; // another run holds the counter: the mark is information only, so it is dropped, never raced
    try { updateCounter(counterFile, branch, (doc) => { for (const row of doc.runs) if (row.early === true) row.failedGate = gate; }); } finally { if (lock?.ok) releaseLock(lockFile, mine); }
  } catch { /* a counter that cannot be written never stops the run */ }
}

/** The deps of the paid ledger helpers in cr-paid.mjs: the step's clock, and a ledger path when the caller gives one. */
const ledgerDeps = (now, ledgerPath) => ({ now: () => now, ...(ledgerPath ? { ledgerPath } : {}) });

/**
 * The daily CLI spend cap (review-router.config.json coderabbit.cli_daily_cap_usd). Null to go on, or a result that stops the run before a
 * usage call or a slot: SKIP cli-cap at or over the cap, FAIL when the ledger cannot be read (the total is unknown). No cap: never reads the ledger.
 */
function cliCapBlock(cliCapUsd, now, ledgerPath, estimate = null) {
  if (cliCapUsd === null || cliCapUsd === undefined) return null;
  try {
    const check = cliCapCheck(cliCapUsd, ledgerDeps(now, ledgerPath));
    if (check.capped) return skipped('cli-cap', `${cliCapLine(check)}, so no CLI review this time and no run was spent. Raise the cap or run it tomorrow; ask Dave`);
    if (!estimate || Math.round(check.total * 100) + estimate.cents <= Math.round(cliCapUsd * 100)) return null;
    return skipped('cli-cap', `estimated cost ${estimate.files} file(s) x $0.25 = ${usdOf(estimate.cents)} plus today's paid CLI spend ${usdOf(Math.round(check.total * 100))} would pass the daily cap of ${usdOf(Math.round(cliCapUsd * 100))} (included reviews left: unknown), so no CLI review this time and no run was spent. Raise the cap or run it tomorrow; ask Dave`);
  } catch (err) {
    return result('coderabbit', 'FAIL', `the paid ledger is unreadable (${String(err.message).split('\n')[0]}), so the CLI spend today is unknown and no CLI review was started: repair the ledger file, then re-run. A reset of today's spend is for the seat or Dave to decide`);
  }
}

/** Logs the cost of a billed run in the paid ledger. Returns a note when the row could not be written (the run is already paid for), else null. */
function logCliSpend({ branch, head, parsed, now, ledgerPath, capOverride, standing }) {
  if (!parsed.usageCost) return null;
  try { recordCliSpend({ branch, head, usageCost: parsed.usageCost, standing, ...(capOverride ? { capOverride } : {}) }, ledgerDeps(now, ledgerPath)); return null; } catch (err) {
    return `could not log this run's cost (${billedText(parsed.usageCost).replace(/^, /, '')}) in the paid ledger: ${String(err.message).split('\n')[0]}. Add the row by hand`;
  }
}

/**
 * A FAIL when HEAD is not what the guards checked, else null. The usage preflight is awaited after the answer-key guard, so a commit or a
 * checkout in that window would change the committed diff the CLI reads. The base is pinned (baseCommit), so the base ref is not checked: a move
 * of fork/<base> changes nothing this run reads. A read that fails or is empty is a FAIL, tested before any equality (an empty head and an empty
 * re-read are not "equal"). With no `git` (a direct call) there is no check. The caller gives the run slot back and starts no CLI.
 */
function headMoved(git, { head }) {
  if (!git) return null;
  const stale = (why) => result('coderabbit', 'FAIL', `${why}, so no CLI review was started; run pre-pr again`);
  const r = git(['rev-parse', 'HEAD']);
  const now = r.status === 0 ? r.stdout.trim() : '';
  if (now === '' || !head) return stale('HEAD could not be re-read before the CLI start');
  if (now !== head) return stale(`HEAD moved during the preflight (it was ${head.slice(0, 7)}, it is ${now.slice(0, 7)})`);
  return null;
}

/** Remove the running file and its .err file. A grandchild may still hold one on Windows (EBUSY): the output is saved already, so leave it. */
function removeRunningFiles(running) {
  for (const file of [running, `${running}.err`]) { try { rmSync(file, { force: true }); } catch { /* held by a process: harmless */ } }
}

async function reviewUnderLock({ root, branch, head, base, now, runner, timeoutMs, log, paths, e2e, short, cliCapUsd, ledgerPath, config, changedPaths, docsOnly, headGit, baseCommit, crStore, onSpawned, capOverride = null, claimOverride = claimCapOverride, claimRun2 = claimCliRun2, bandDeps = {}, early = false, mainFetched = false }) {
  const counterFile = paths.counter;
  let counter;
  try { counter = readCounter(counterFile, branch); } catch { return result('coderabbit', 'FAIL', `the run counter ${rel(root, counterFile)} is unreadable: repair the file, then re-run. A reset of the 2-run cap is for the seat or Dave to decide`); }
  // The early review is run 1 only. A started row with no end is a run that was stopped or still runs: it counts here, with no cost to a normal run.
  if (early && (countedRuns(counter.runs) > 0 || counter.runs.some((r) => r.early === true || r.complete === true || r.outcome === 'started'))) {
    return result('coderabbit', 'FAIL', 'this branch has a CLI run already: the early review is run 1 only. No CLI run started');
  }
  // The head the CLI last reviewed to the end. A head with no new code since then needs no review: its saved output is reused, with no
  // run and no slot (Dave, 2026-11-04). With no saved output the run goes on and uses no slot (the row says newCode false).
  const lastReviewed = lastReviewedOf(counter.runs);
  const newCode = carriesNewCode(makeGit(root), base, lastReviewed, head, config);
  const savedLast = !newCode && lastReviewed ? savedReviewFor(e2e, lastReviewed.slice(0, 7)) : undefined;
  if (savedLast) {
    return reusedReview({ root, e2e, saved: savedLast, base, why: `reused the saved CLI output for ${lastReviewed.slice(0, 7)}, the last reviewed head: no new code since (only docs, evidence, PR body, test snapshots or a clean merge of ${base} came after it); no run, no slot used` });
  }
  let askedFresh = false; // set where the CLI starts: the run passed --fresh (card prepr-cr-reused-no-slot)
  const counted = countedRuns(counter.runs);
  // The extra-run flag (card coord-cap-override, PART B) lifts this count for one run, after Dave's tap (claimed below, before the CLI starts).
  const extraRun = capOverride?.extraRun === true && counted >= CR_RUN_LIMIT;
  // The flag with the run count below the limit lifts nothing: refused before any check, so the tap is not claimed and no run starts.
  if (capOverride?.extraRun === true && !extraRun) {
    return result('coderabbit', 'FAIL', `the extra-run flag is not needed: the run count is below the limit (${counted} of ${CR_RUN_LIMIT} counted runs on ${branch}), so there is no run limit to lift. No tap was claimed and no CLI review was started; run pre-pr again without the extra-run flag`);
  }
  if (counted >= CR_RUN_LIMIT && !extraRun) {
    // Rule A: a partial run whose findings the branch changed earns the cap skip. Earning is read only here, at the cap.
    const earn = partialEarnedFor(root, counter.runs, head);
    return { ...skipped('cap', `limit reached: ${counted} cr review runs with new code already used on ${branch} (a pre-pr.mjs limit of ${CR_RUN_LIMIT} per branch on heads with new code, not a coderabbit-cli.md rule; a run on a head that changed only docs, evidence, the PR body or test snapshots is not counted), so no CLI review this time; the stamp records cr_skip_reason cap`), partialEarned: earn.earned, unreviewedFiles: earn.unreviewed };
  }
  const capped = cliCapBlock(cliCapUsd, now, ledgerPath);
  if (capped) return capped;
  const probe = await preflight(runner, root);
  if (probe.skip) return probe.skip;
  const estimate = estimateCliCost(changedPaths);
  const estimateText = estimateLine(estimate, probe.remaining);
  log(estimateText);
  // The count is unknown (remaining 0 already returned rate-limited): a run may bill. Skip when its estimate would pass the daily cap.
  if (probe.remaining === null) {
    const overCap = cliCapBlock(cliCapUsd, now, ledgerPath, estimate);
    if (overCap) return overCap;
  }
  // D1 (card re-prepr-bundle): a run that may bill (the usage read gave no count) reserves its estimate under a lock before it starts, so two runs on two
  // branches cannot both read an empty ledger and both bill. The reservation ends in the finally below, after the ledger row is written.
  let reservationId = null;
  if (probe.remaining === null && cliCapUsd !== null && cliCapUsd !== undefined && estimate) {
    try {
      const got = reserveCliSpend({ branch, head, cents: estimate.cents, capUsd: cliCapUsd, staleMs: timeoutMs + 5 * MIN }, { ...ledgerDeps(now, ledgerPath), reserveNow: () => new Date() });
      if (!got.ok) return skipped('cli-cap', `estimated cost ${estimate.files} file(s) x $0.25 = ${usdOf(estimate.cents)} plus today's paid CLI spend ${usdOf(Math.round(got.total * 100))} plus ${usdOf(Math.round(got.reserved * 100))} reserved by runs in work would pass the daily cap of ${usdOf(Math.round(cliCapUsd * 100))}, so no CLI review this time and no run was spent. Run it when the other run ends, raise the cap, or ask Dave`);
      reservationId = got.id;
    } catch (err) {
      return result('coderabbit', 'FAIL', `the CLI cap could not be reserved (${String(err.message).split('\n')[0]}), so the CLI spend is unknown and no CLI review was started: repair the ledger or its reservation file, then re-run`);
    }
  }
  try {
    const storeBefore = snapshotStore(crStore);
    const run2 = run2Needed({ runs: counter.runs, newCode, counted, limit: CR_RUN_LIMIT, extraRun, standing: standingFor({ counter: counterFile, branch, git: makeGit(root), mainFetched }) });
    const run = { head, at: now.toISOString(), outcome: 'started', newCode, ...(extraRun ? { extraRun: true } : {}), ...(early ? { early: true } : {}), ...(run2.standing ? { standing: true } : {}) };
    // Every write re-reads the counter and changes only this run's row: the copy read at the start of the step is old, and writing it back
    // would erase a gateFailed mark that another run of this branch wrote in the meantime (see markRunGateFailed).
    // The first write always appends (a fixed clock gives an older row of the same head the same time); later writes find the LAST row of this head and time.
    const putRun = (keep) => updateCounter(counterFile, branch, (doc) => {
      const at = doc.runs.findLastIndex((r) => r.head === run.head && r.at === run.at);
      if (at < 0 && keep) doc.runs.push(run);
      else if (at >= 0) doc.runs.splice(at, 1, ...(keep ? [run] : []));
    });
    const giveBack = () => putRun(false);
    updateCounter(counterFile, branch, (doc) => { doc.runs.push(run); });
    mkdirSync(e2e, { recursive: true });
    const running = path.join(e2e, `${dayOf(now)}-pre-pr-cr-${short}-${process.pid}.running.txt`);
    const onTick = (t) => log(`pre-pr: cr review still running (${t.elapsedSec}s${t.lastEvent ? `, last event: ${t.lastEvent}` : ''}); limit ${Math.round(timeoutMs / MIN)} min`);
    const moved = headMoved(headGit, { head });
    if (moved) { giveBack(); return moved; }
    // Two runs of one branch can hold two locks (crPaths: another first commit gives other files). Each writes its mark first and counts the marks after that, so at most one of
    // them goes on with no tap. When both see two marks, both stop. This holds for two runs 2: a run with a new, empty counter is a run 1, has no mark, and is not seen here.
    if (run2.standing && standingRowsOf({ counter: counterFile, branch }) !== 1) {
      giveBack();
      return result('coderabbit', 'FAIL', 'CLI review run 2 was refused: another run of this branch started at the same time, or a run counter cannot be read. Wait for the end of that run, then run pre-pr again. No CLI review was started');
    }
    // Dave's tap for CLI run 2 (card coord-seat-run2-ask): a run after a finished one with new code since, below the run limit, starts only with the tap of this branch
    // and head. Claimed once, here, after the head check and before the cap tap, so a refusal costs no other tap. A counted run that never finished asks nothing (planOf in
    // ship-ask.mjs asks only after a finished run; the two agree). A refusal gives the slot back and starts no CLI. With oneTap "on" on main no tap is read or used:
    // the row says standing: true (one time for each branch, standingFor). The record is this line, the same words in the notes, and the mark in the paid ledger.
    if (run2.standing) log(`pre-pr: ${STANDING_TEXT}`);
    if (run2.needed === true) {
      const claim = claimRun2({ branch, head });
      if (!claim.ok) {
        giveBack();
        return result('coderabbit', 'FAIL', `CLI review run 2 was refused (${claim.reason ?? 'no tap'}): ${noRun2TapText(run2)}. No CLI review was started`);
      }
    }
    // Dave's tap for the cap override: claimed once, as the very last step before the CLI starts (after every skip and the head check), so a stop
    // before this point leaves the tap unused. A refusal gives the slot back and starts no CLI.
    let capRecord = null;
    if (capOverride && (capOverride.usd != null || capOverride.extraRun === true)) {
      const claim = claimOverride({ branch, head, usd: capOverride.usd ?? null, extraRun: capOverride.extraRun === true });
      if (!claim.ok) {
        giveBack();
        return result('coderabbit', 'FAIL', `the cap override was refused (${claim.reason ?? 'no tap'}): ${noTapText(capFlagText({ usd: capOverride.usd ?? null, extraRun: capOverride.extraRun === true }))}. No CLI review was started`);
      }
      capRecord = { usd: capOverride.usd ?? null, extraRun: capOverride.extraRun === true, tapAt: claim.tapAt ?? null };
    }
    let r;
    try {
      // The last CLI result on this head was reused (no fresh review): this run asks CodeRabbit for a fresh one (card prepr-cr-reused-no-slot).
      const fresh = counter.runs.some((x) => x.reused === true && x.head === head);
      askedFresh = fresh;
      if (fresh) log(`pre-pr: the last CLI result on ${short} was reused (no fresh review): this run asks CodeRabbit for a fresh one (${CR_ARGS(baseCommit, { fresh }).join(' ')})`);
      const pending = runner({ cwd: root, args: CR_ARGS(baseCommit, { fresh }), timeoutMs, streamTo: running, onTick, fileStdio: true });
      onSpawned?.(true); // the runner started the child when it was called (defaultCrRunner spawns in its executor): the caller may go on. true: a review really starts
      r = await pending;
    } catch (err) { removeRunningFiles(running); throw err; } // the runner threw before a child ran: its two files are of no use
    if (r.error && !r.timedOut && NOT_STARTED.test(String(r.errorCode ?? r.error))) {
      removeRunningFiles(running);
      giveBack();
      const missing = MISSING.test(String(r.errorCode ?? r.error));
      return skipped(missing ? 'cli-missing' : 'cli-error', `the CLI did not start (${r.error}); no run was spent. ${missing ? 'Install cr or ask Dave' : 'Check the cr install; a retry costs nothing'}`);
    }
    const exitProblem = r.timedOut ? `timed out after ${Math.round(timeoutMs / MIN)} min` : r.error ? `could not run (${r.error})` : r.status !== 0 ? `exit ${r.status}` : null;
    const stdout = r.stdout ?? '';
    const parsed = parseAgentStream(stdout);
    const verdict = crVerdict(parsed, { exitProblem, base, docsOnly });
    // A PASS whose complete event says reused: true reviewed nothing new (card prepr-cr-reused-no-slot). Its output is saved as .reused.txt, never under the name of a
    // finished review: savedReviewFor, the pair copy and the checkpoint reader skip it, so the next run on the head reaches the CLI and passes --fresh.
    const wasReused = verdict.status === 'PASS' && parsed.complete?.reused === true;
    const out = path.join(e2e, `${dayOf(now)}-pre-pr-cr-${short}${verdict.status !== 'PASS' ? '.failed' : wasReused ? '.reused' : ''}.txt`);
    writeFileSync(out, r.stderr && verdict.status !== 'PASS' ? `${stdout}\n[stderr]\n${r.stderr}` : stdout);
    // The output is saved: the row says so at once, so a stop before the final row write still leaves a run that uses its slot (card prepr-cli-killed-run-slot).
    // A reused result is marked before this checkpoint, so a stop before the final write leaves a row that uses no slot.
    // A write that fails here must not skip the pair copy, the running-file cleanup and the spend log below: the final write after them still runs and still throws.
    run.output = rel(root, out);
    if (wasReused) run.reused = true;
    try { putRun(true); } catch (err) { log(`pre-pr: the counter row was not checkpointed (${String(err.message).split('\n')[0]}); the final row write follows the spend log`); }
    // The same-head pair (card re-prepr-cli-consumer): a PASS output is copied beside the engine records. A copy problem prints one line and changes nothing.
    if (verdict.status === 'PASS' && !wasReused) { const pair = savePair({ file: out, head, recordsRoot: bandDeps?.recordsRoot, pr: bandDeps?.pr }); if (pair.status === 'failed') log(`pre-pr: the pair copy to cli-pairs was not saved (${pair.error}); the step result is not changed`); }
    removeRunningFiles(running);
    const logNote = logCliSpend({ branch, head, parsed, now, ledgerPath, capOverride: capRecord, standing: run2.standing });
    const storeLine = storeNote(crStore, storeBefore, { verdict, parsed, root });
    verdict.notes = [...(verdict.notes ?? []), ...(run2.standing ? [STANDING_TEXT] : []), estimateText.replace(/^pre-pr: /, ''), ...(logNote ? [logNote] : []), ...(storeLine ? [storeLine] : [])];
    // A skipped review that was billed all the same keeps the row of a run with no tap: its one start is used.
    const billedStart = run2.standing === true && Boolean(parsed.usageCost);
    if ((verdict.skipReason === 'no-changes' || verdict.skipReason === 'docs-only') && !billedStart) giveBack();
    else {
      // A reused result (wasReused, above) reviewed nothing new: the row is marked reused, is not complete, and uses no slot.
      run.outcome = wasReused ? 'reused' : verdict.status === 'PASS' ? 'finished' : 'failed';
      run.complete = verdict.status === 'PASS' && !wasReused;
      if (wasReused) run.reused = true;
      // A run that asked for a fresh review and still got a reused result: say so loudly, the head has no CLI review (the seat's ruling).
      if (wasReused && askedFresh) verdict.notes = [...(verdict.notes ?? []), `LOUD: a fresh review was asked (--fresh) and CodeRabbit still returned a reused result: ${short} has no CLI review`];
      Object.assign(run, partialRowOf({ verdict, parsed, exitProblem, changedPaths: changedPaths ?? [] }) ?? {});
      if (reviewedNothing(parsed, verdict, exitProblem)) run.reviewedNothing = true;
      putRun(true);
    }
    return { ...withOutput(verdict, rel(root, out)), ...(run.outcome === 'started' ? {} : { runAt: run.at }) };
  } finally {
    if (reservationId) releaseCliReservation(reservationId, ledgerDeps(now, ledgerPath));
  }
}

// ---------- the whole run ----------

const lineOf = (r) => `${r.status} ${r.step} - ${r.detail}`;

function formatLines(results) {
  return results.flatMap((r) => [lineOf(r), ...(r.notes ?? []).map((n) => `    ${n}`)]);
}

/** `text` cut to about `max` characters by keeping its first and last halves: the end of a test run holds its failures and counts. */
export function clipEnds(text, max) {
  const s = String(text);
  if (s.length <= max) return s;
  const half = Math.floor(max / 2);
  return `${s.slice(0, half)}\n... ${s.length - 2 * half} characters cut ...\n${s.slice(-half)}`;
}

export function writeLog({ root, now, head, branch, base, bodySha, results, lines, remote = FORK }) {
  const dir = path.join(root, '.claude', 'cache', 'e2e');
  mkdirSync(dir, { recursive: true });
  // The time is in the name: a re-run on the same head must not overwrite the log of the run before it.
  const file = path.join(dir, `${dayOf(now)}-pre-pr-${head.slice(0, 7)}-${clockOf(now)}.log`);
  const outputs = results.filter((r) => r.output).map((r) => `\n===== ${r.step}: ${r.command}\n${clipEnds(r.output.replace(ANSI, ''), 200_000)}`);
  const head2 = [`pre-pr ${now.toISOString()}`, `head ${head}`, `branch ${branch}`, `base ${base} (local ref; ${remote}/${base} fetched first, see git:behind)`, `body_sha256 ${bodySha}`, ''];
  writeFileSync(file, [...head2, ...lines, ...outputs, ''].join('\n'));
  return file;
}

/**
 * One row in the guard decision log (the file the hooks write): a CLI review did not run and the stamp will say so. The decision is
 * "cli-missing" (the CodeRabbit CLI is not installed) unless the entry names another one ("answer-key", with count and head). Never throws.
 */
export function logCliMissing(entry, env = process.env) {
  try {
    const file = env.CCV3_GUARD_DECISIONS_LOG || path.join(logsDir(env), 'guard-decisions.jsonl');
    const decision = typeof entry?.decision === 'string' && entry.decision !== '' ? entry.decision : 'cli-missing';
    const extra = { ...(Number.isInteger(entry?.count) ? { count: entry.count } : {}), ...(typeof entry?.head === 'string' ? { head: entry.head.slice(0, 40) } : {}) };
    const row = { ts: new Date().toISOString(), hook: 'pre-pr', tool: '', decision, reason: String(entry?.reason ?? '').replace(/\s+/g, ' ').trim().slice(0, 200), session_id: '', ...extra };
    mkdirSync(path.dirname(file), { recursive: true });
    appendFileSync(file, `${JSON.stringify(row)}\n`);
  } catch { /* a log problem never stops the run */ }
}

// ---------- the engine step (card re-gate-shadow-run: report-only) ----------
// One advisory run of the local review engine on a head that passed. The run adds one 'engine' row before the stamp (never a FAIL) and starts nothing.
// After the stamp, the END row and the lock release, main() starts a detached worker and does not wait for it: the PRIMARY checkout's
// local-review.mjs --range <base>..<head> --live-range --branch <branch>. That script pins the engine at fork/main (until --live-range is there, the pinned
// copy refuses it), holds its own time limit and start limits, and writes the record and its finish line. Its output goes to <records>/cli-pairs/shadow-logs/.

/** True unless PRE_PR_ENGINE is 0. The command line uses it; the library entry adds no engine row unless the caller passes `engine`. */
export const engineEnabled = (env = process.env) => env.PRE_PR_ENGINE !== '0';

/** { row, shadow }: the engine row of the run, and what to start after the stamp (null: nothing). */
function engineStep({ engine, mode, base, head, branch, baseCommit, failed }) {
  const why = !engine ? 'the engine step is off (PRE_PR_ENGINE=0)'
    : mode !== 'ccv3' ? 'not a CCv3 repository: the engine reviews CCv3 only'
      : base !== 'main' ? `the base is ${base}, not main: the engine reviews against main only`
        : failed || !head || !branch || !baseCommit ? 'the head did not pass: no engine run' : null;
  if (why) return { row: { ...result('engine', 'SKIP', why), skipReason: 'engine' }, shadow: null };
  return { row: result('engine', 'NOTE', 'the engine run starts in the background after the stamp (report only)'), shadow: { head, branch, baseCommit } };
}

/**
 * The env of a detached worker: no run-root marker, and TEMP, TMP and TMPDIR that name the run root go back to the real Temp (CCV3_REAL_TEMP),
 * or are dropped when it is not known. The worker outlives the run, so it must not write into a root that the run removes.
 */
function realTempEnv(env) {
  const marker = env.CCV3_RUN_TEMP_ROOT;
  const real = env.CCV3_REAL_TEMP;
  delete env.CCV3_RUN_TEMP_ROOT;
  delete env.CCV3_REAL_TEMP;
  if (!marker) return env;
  const norm = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
  for (const name of ['TEMP', 'TMP', 'TMPDIR']) {
    if (env[name] && norm(env[name]) === norm(marker)) { if (real) env[name] = real; else delete env[name]; }
  }
  return env;
}

/** Starts the detached worker and returns { pid, logPath }. Nobody waits for it. Throws when it cannot start. */
export function spawnShadowWorker({ root, head, branch, baseCommit, env = process.env, recordsRoot = stateRoot({ env }), now = new Date(), spawn: start = spawnDetachedHidden }) {
  const primary = primaryRootStrict(root); // strict: the worker must never hold a builder worktree
  if (!primary) throw new Error('cannot find the primary checkout');
  const childEnv = realTempEnv({ ...env });
  delete childEnv.LOCAL_REVIEW_PINNED; // the engine pins itself at fork/main
  const dir = path.join(recordsRoot, 'cli-pairs', 'shadow-logs');
  mkdirSync(dir, { recursive: true });
  const logPath = path.join(dir, `${head.slice(0, 8)}-${now.toISOString().replace(/:/g, '-')}.log`);
  const args = [path.join(primary, 'scripts', 'github', 'local-review.mjs'), '--range', `${baseCommit}..${head}`, '--live-range', '--branch', branch, '--json'];
  const fd = openSync(logPath, 'a');
  try {
    const child = start(process.execPath, args, { cwd: primary, env: childEnv, stdio: ['ignore', fd, fd] });
    child.on('error', () => {}); // a late spawn error must not end a passed run; the missing pid reports it
    if (!child.pid) throw new Error('the worker process did not start');
    child.unref();
    return { pid: child.pid, logPath };
  } finally { closeSync(fd); }
}

/**
 * The end of a run in main(): the END row, the lock release, then (only after a PASS) the shadow worker and one line about it. The worker starts after
 * the release, so it holds no run-lock place. A worker that cannot start changes nothing: the stamp stands.
 */
export function endRun({ root, run, reportEnd, releaseLock, startShadow = spawnShadowWorker, say }) {
  reportEnd();
  releaseLock();
  if (!run.ok || !run.shadow) return;
  try {
    const { pid, logPath } = startShadow({ root, ...run.shadow });
    say(`pre-pr: engine run started in the background (pid ${pid}, report only); log ${logPath}`);
  } catch (err) {
    say(`pre-pr: the engine run did not start (${String(err?.message ?? err).split('\n')[0]}); the stamp stands`);
  }
}

/** True when this change set runs the hooks-vitest gate: the heavy part of a run (the run lock counts it apart). */
export const isHeavyRun = (paths, externals = []) => gatesFor(paths, externals).some((g) => g.id === 'hooks-vitest');

const tick = () => new Promise((resolve) => setImmediate(resolve));

/**
 * Starts the CodeRabbit step beside the test gates and returns when the review child exists (or the step ended with no review: a skip, a reuse,
 * a cap). The wait is the free usage preflight (seconds). `done` turns true when the step ends. The caller awaits `promise` later.
 */
async function startCrStep(args) {
  const state = { done: false, t0: performance.now() };
  let spawned;
  const ready = new Promise((resolve) => { spawned = resolve; });
  state.promise = runCodeRabbit({ ...args, onSpawned: spawned }).finally(() => { state.done = true; state.t1 = performance.now(); spawned(); }); // t1: the review's own end (crMs)
  state.promise.catch(() => {}); // awaited later: a rejection in between must not be an unhandled one
  await ready;
  return state;
}

/** The one line printed when a gate FAILs while the review still runs: the builder can start the fix, and knows why the run is not over. */
const gateFailedWhileReviewLine = (gateId) => `pre-pr: gate ${gateId} FAILED; waiting for the CLI review to end so its output is saved`;

/**
 * Runs every step. Writes the log always and the stamp only on a full pass. Returns { ok, results, lines, head, branch, logPath, stampPath, shadow }.
 * The CodeRabbit step starts BEFORE the first test gate when every fast step passed (summary, git, changes, evidence, env) and PRE_PR_SERIAL_CR is not 1;
 * the gates run beside it and the run waits for it before git:stable. A review that is alive when this function throws is stopped (H4).
 */
/**
 * Counsel T1-C (third read): the carried rows (a review pick and a Land tap that a carry moved to a head) must not outlive a failing run at that head, on ANY
 * fail path: the early stops before the run lock, a HEAD that moved during the run, and a stamp that was not written. `heads` are the heads the run can name;
 * a value that is not a full sha is skipped. A drop that fails (`{ ok: false }` or a throw) is returned in `failed`, never swallowed: the caller shows it as a FAIL detail.
 * `drop` is a seam for tests (the real one is decisionDropCarried).
 */
export async function dropCarriedAtHeads(heads, { drop } = {}) {
  const full = [...new Set(heads.filter((h) => /^[0-9a-f]{40}$/i.test(String(h ?? ''))).map((h) => String(h).toLowerCase()))];
  if (full.length === 0) return { ok: true, failed: [] };
  let dropFn = drop;
  const failed = [];
  try { dropFn ??= (await import('./lib/decisions.mjs')).decisionDropCarried; } catch (err) { return { ok: false, failed: [`the decision store did not load: ${String(err?.message ?? err).split('\n')[0]}`] }; }
  for (const h of full) {
    let r;
    try { r = dropFn({ head: h }); } catch (err) { r = { ok: false, reason: `error: ${String(err?.message ?? err).split('\n')[0]}` }; }
    if (r?.ok !== true) failed.push(`${h.slice(0, 7)}: ${r?.reason ?? 'no answer'}`);
  }
  return { ok: failed.length === 0, failed };
}

/** The FAIL text for a drop that failed (shared by the run and the early stops). */
export const carriedDropFailText = (failed) => `the carried review pick and Land tap could not be dropped (${failed.join('; ')}): one may still stand at that head. Run pre-pr again, or tell the seat`;

/**
 * The early stops of main() (summary, run-2 tap): the stamp is already removed; the carried rows at the head that failed (`startHead`) and at the current HEAD go. The stamp removal can wait
 * for a lock for seconds, and HEAD can move meanwhile (CodeRabbit pre-pr.mjs:2586). Returns the FAIL result, with the drop failure in its detail when the drop fails.
 */
export async function dropCarriedOnEarlyFail({ root, earlyFail, drop, startHead = null } = {}) {
  const headRun = makeGit(root)(['rev-parse', 'HEAD']);
  const dropped = await dropCarriedAtHeads([startHead, headRun.status === 0 ? headRun.stdout.trim() : null], { drop });
  return dropped.ok ? earlyFail : { ...earlyFail, detail: `${earlyFail.detail} (also: ${carriedDropFailText(dropped.failed)})` };
}

export async function runPrePr(opts) {
  const ctl = { cr: null };
  try { return await runPrePrSteps(opts, ctl); } catch (err) {
    // Seat review, item C: a throw (resolveConfig, a log write, a step) ends the run with no result, so the failing-run drop never ran. The carried rows at HEAD go now and the error goes on.
    try {
      // The head the run started on (ctl.head) and the head the repo has now: HEAD can move during a run (CodeRabbit pre-pr.mjs:2596).
      const headRun = (opts?.git ?? makeGit(opts?.root))(['rev-parse', 'HEAD']);
      const dropped = await dropCarriedAtHeads([ctl.head, headRun.status === 0 ? headRun.stdout.trim() : null], { drop: opts?.dropCarried });
      if (!dropped.ok && err instanceof Error) err.message = `${err.message} (also: ${carriedDropFailText(dropped.failed)})`;
    } catch { /* the original error is the one to report */ }
    throw err;
  } finally {
    if (ctl.cr && !ctl.cr.done) killActiveCr();
    activeRun = null; // the run is over: a late signal must not drop rows for a head this process no longer runs on (seat pre-slot review, should-fix)
  }
}

/** The step result of a review that started early, with its wall time from its start to the moment it settled (cr.t1), not to this await after the gates. */
export async function awaitEarlyCr(cr, durations) {
  const r = await cr.promise;
  if (r && typeof r === 'object') durations.set(r, Math.round((Number.isFinite(cr.t1) ? cr.t1 : performance.now()) - cr.t0));
  return r;
}

/**
 * markGateFailed for the run's own row, under the counter lock when it is free. A second run of this branch can hold the lock (it holds it for its whole
 * review): it re-reads the counter before each write, so the mark is written anyway and is not erased. The lock is removed only when it is ours.
 * A counter that cannot be written never stops the run: the row then counts as a normal slot (fail closed).
 */
function markRunGateFailed(root, branch, base, head, at, staleMs) {
  try {
    const paths = crPaths(root, branch, base);
    const t = new Date(); // the lock holds the present time: the start time of this run could be older than the stale limit, and another run would replace the lock
    const mine = { pid: process.pid, head, at: t.toISOString() };
    const lock = acquireLock(paths.lock, mine, { nowMs: t.getTime(), staleMs });
    try { markGateFailed(paths.counter, { head, at }); } finally { if (lock.ok) releaseLock(paths.lock, mine); }
  } catch { /* the row stays a normal slot */ }
}

/** The config a run uses. A config the caller gives is used as it is; else the file of the checkout. Throws when the file is missing or not JSON. */
export function resolveConfig({ root, git, readFile = readFileSync, config }) {
  return config ?? loadStricterConfig({ root, git, readFile });
}

async function runPrePrSteps({ root, appContract = undefined, mode = 'ccv3', base = 'main', bodyText, bodyPath = null, skipCr = false, keepGoing = false, now = new Date(), git = makeGit(root), exec = defaultExecAsync, crRunner = defaultCrRunner, envCheck = envStep, config, crTimeout = CR_TIMEOUT_MIN_DEFAULT * MIN, log = () => {}, guardLog = logCliMissing, fetch = null, ledgerPath = null, gateLogPath: gateLogFile = null, findZizmor = defaultFindZizmor, zizmorRun = undefined, findOsv = defaultFindOsv, osvRun = undefined, osvLockfiles = undefined, findPssa = defaultFindPssa, pssaRun = undefined, summaryCheck = checkSummary, crStore = undefined, env = process.env, onPhase = () => {}, capOverride = null, claimOverride = claimCapOverride, claimRun2 = claimCliRun2, bandDeps = {}, engine = undefined, dropCarried = undefined }, ctl) {
  const serialCr = env.PRE_PR_SERIAL_CR === '1';
  const stampPath = path.join(root, STAMP_REL);
  const runId = randomUUID();
  // Wall time per step, kept beside the results (a WeakMap): a result object, the stamp and --json stay as they were.
  const durations = new WeakMap();
  const runT0 = performance.now(); // card csr-measure: the run's own wall time (the lock wait is not in it; the scoreboard joins that from runs.jsonl)
  const measure = (fn) => { const t0 = performance.now(); const r = fn(); if (r && typeof r === 'object') durations.set(r, Math.round(performance.now() - t0)); return r; };
  const measureAsync = async (fn) => { const t0 = performance.now(); const r = await fn(); if (r && typeof r === 'object') durations.set(r, Math.round(performance.now() - t0)); return r; };
  const headRun = git(['rev-parse', 'HEAD']);
  const head = headRun.status === 0 ? headRun.stdout.trim() : null;
  if (ctl) ctl.head = head; // the head this run started on: the catch in runPrePr drops the carried rows there too (CodeRabbit pre-pr.mjs:2596)
  activeRun = { root, head }; // read by the signal handler (handleRunSignal): a handled signal drops the carried rows at this head and at HEAD (CodeRabbit pre-pr.mjs:3023-3031)
  const branch = git(['branch', '--show-current']).stdout.trim();
  // The fetch comes first: the config is read after it, so the stricter rule sees the fork/main that the fetch brought (coord-cap-override PR A).
  // An app compares with its contract remote and runs the CodeRabbit CLI only when the contract says so.
  const app = mode === 'app' ? appContract ?? appRunOf(git) : null;
  if (app?.contract) git = onRemote(git, app.contract.remote);
  const appSkipsCr = mode === 'app' && app?.contract?.cli_review !== true;
  const fetchT0 = performance.now();
  const fetched = (fetch ?? ((r, b) => fetchBase(r, b, { remote: remoteOf(git) })))(root, base);
  if (fetched?.state === 'failed') log(`pre-pr: fetch of ${remoteOf(git)}/${base} failed (${fetched.detail}); the behind check uses the last-fetched ref`);
  const fetchMs = performance.now() - fetchT0;
  const cfg = resolveConfig({ root, git, config });
  // Step 0: the plain summary the session wrote. A note this week unless the config says fail (pre_pr.summary_mode).
  const summaryT0 = performance.now();
  const summary = summaryCheck({ root, head: head ?? '', branch, base, git, mode: cfg.pre_pr?.summary_mode === 'fail' ? 'fail' : 'note' });
  durations.set(summary.result, Math.round(performance.now() - summaryT0));
  const checkT0 = performance.now();
  const results = [summary.result, ...checkGit(git, base, fetched)];
  // The fetch is the slow part of git:behind, so its time is the fetch plus the three git checks. git:branch and git:clean stay null.
  durations.set(results.find((r) => r.step === 'git:behind') ?? results[0], Math.round(fetchMs + performance.now() - checkT0));
  // R1: the base is pinned once, after the fetch. The changes step, the guard and the CLI all read this commit.
  const baseCommit = head ? resolveBaseCommit(git, base) : '';
  // Card prflow-one-tap: from here the run works on this head, so the stamp of an earlier run goes now and not only at the end. A run that dies later (an error, a stop signal, a hard
  // kill) then leaves no stamp that a gate accepts. A stop before this line keeps it (exit 75, --preflight, an unreadable config): nothing ran on the head, so its proof did not change.
  // When the old stamp can neither be removed nor voided, the run is a FAIL here, before its gates (aegis, pre-slot).
  const oldStamp = {};
  if (!removeStampLocked(stampPath, oldStamp)) {
    log(`pre-pr: ${stampNotRemovedText(oldStamp)}`);
    if (oldStamp.markerDown === false) results.push(result('stamp-lock', 'FAIL', stampNotRemovedText(oldStamp)));
  }
  const noBase = head && !baseCommit ? { paths: [], result: result('changes', 'FAIL', `cannot resolve the base commit (git merge-base HEAD ${remoteOf(git)}/${base} failed): no change set and no CLI review without it`) } : null;
  const changes = noBase ?? (head ? measure(() => changedFiles(git, base, baseCommit)) : { paths: [], result: result('changes', 'FAIL', 'cannot read HEAD') });
  if (head && !noBase) durations.set(changes.result, durations.get(changes));
  results.push(changes.result);
  const docsVerified = isDocsOnly(changes.paths, cfg);
  const evidenceAt = results.length;
  results.push(measure(() => checkEvidence({ body: bodyText, head: head ?? '', paths: changes.paths, config: cfg, commits: head ? prCommitList(git, base) : [] })));
  const gateSet = runGates({ mode, cfg, paths: changes.paths, root, app }); // app mode: the app's own gates, or one FAIL line (no contract, no list, or a broken entry)
  if (gateSet.fail) results.push(gateSet.fail);
  // Fail-fast (Dave, 2026-11-04): the first FAIL stops the rest of the gates, which take minutes. One FAIL does not stop them: an evidence
  // FAIL that only a gate pass can settle (a stale GREEN sha after a clean merge of the base, see greenRewriteCandidate).
  const settledByGates = head && bodyPath && greenRewriteCandidate({ git, base, bodyText, head, evidence: results[evidenceAt] }) ? results[evidenceAt] : null;
  // Card prepr-behind-stops-run (Dave, 2026-11-28): a git:behind FAIL ends the run even with --keep-going. A behind head gets no stamp,
  // so its gate results prove nothing (three runs spent 6.5 to 7.7 minutes on gates after a 2 second git:behind FAIL).
  const stopsEvenKeepGoing = (r) => Object.hasOwn(ALWAYS_STOP_STEPS, r.step);
  const stopCause = () => results.find((r) => r.status === 'FAIL' && r !== settledByGates && (!keepGoing || stopsEvenKeepGoing(r)));
  // The env step (after git:clean, before the gates): each gate that will run must find its packages. A missing one is ONE FAIL
  // line that names the package, the folders tried and the fix, and that gate does not run. A clean primary or CI adds no line.
  const envRes = envCheck({ root, gates: gateSet.gates, changed: changes.paths });
  if (envRes.fail) results.push(result('env', 'FAIL', envRes.fail, envRes.others));
  if (envRes.note) results.push(result('env', 'NOTE', envRes.note));
  // With oneTap "on", a run 2 that did not get main needs the tap (gotMain). The check before the lock stands before the fetch and cannot know that. So such a run ends here, before
  // its gates, and not at the claim beside them.
  if (head && !appSkipsCr && !skipCr && !gotMain({ fetched, base, git }) && standingRun2({ git })) {
    const run2 = peekCliRun2({ root, branch, head, base, config: cfg, git, capOverride, now, ledgerPath, bandDeps });
    if (run2.stale && !run2.tapped) results.push(result('coderabbit:run2', 'FAIL', noRun2TapText(run2)));
  }
  const crArgs = () => ({ root, branch, head: head ?? '', base, now, runner: crRunner, skip: skipCr, timeoutMs: crTimeout, log, cliCapUsd: cliCapOf(cfg, { override: capOverride?.usd }), capOverride, claimOverride, claimRun2, ledgerPath, config: cfg, changedPaths: changes.paths, docsOnly: docsVerified, guardPaths: bothSidePaths(git, `${baseCommit}...HEAD`), guardBase: guardBaseOf(git, base), headGit: git, baseCommit, crStore, bandDeps, mainFetched: gotMain({ fetched, base, git }) });
  let warnedGate = false;
  const runOneGate = async (gate) => {
    const cause = stopCause();
    const gateResult = envRes.blocked.has(gate.id) ? result(`gate:${gate.id}`, 'SKIP', 'not run: env failed, a package this gate needs is missing (see the env line)')
      : cause ? result(`gate:${gate.id}`, 'SKIP', stopsEvenKeepGoing(cause)
        ? `not run: ${cause.step} failed, and ${ALWAYS_STOP_STEPS[cause.step](`${remoteOf(git)}/${base}`)}`
        : `not run: ${cause.step} failed, and a run stops at the first FAIL (pass --keep-going to run every gate)`)
        : await measureAsync(async () => {
          const ran = withBase(gate, base, baseCommit);
          const first = await runGate(ran, { root, exec, git });
          // A failed node --test file runs alone once before the verdict (card prepr-rerun-alone). App gates stay as they are.
          if (mode === 'app') return first;
          // Card node-flake-ledger: a file that FLAKEd twice in 7 days (this run counts) fails, as the hooks-vitest ledger does.
          return applyFlakeCap(await rerunAlone({ gate: ran, first, root, exec, log }), { logFile: gateLogFile ?? gateLogPath(), runId, now });
        });
    results.push(gateResult);
    if (ctl.cr && !ctl.cr.done && gateResult.status === 'FAIL' && !warnedGate) { warnedGate = true; log(gateFailedWhileReviewLine(gate.id)); }
    if (ctl.cr) await tick(); // one loop turn between gates: the review's timers and events run (M1)
  };
  // O4: the cheap gates (static checks, well under a second each) run first, so a cheap FAIL ends the run at once and starts no review.
  for (const gate of envRes.gates.filter((g) => g.cheap)) await runOneGate(gate);
  // The review starts before the first other gate when nothing has failed. O3: a stale GREEN (settledByGates) is an evidence FAIL that only
  // the gates settle; it does not hold the review back when its rewrite already passes the evidence check. Any other FAIL does.
  const holdsReview = results.some((r) => r.status === 'FAIL' && r !== settledByGates);
  const rewritePasses = !settledByGates || greenRewrite({ git, base, bodyText, head, paths: changes.paths, config: cfg, evidence: settledByGates }) !== null;
  if (!appSkipsCr && !serialCr && !skipCr && head !== null && !holdsReview && rewritePasses) ctl.cr = await startCrStep(crArgs());
  for (const gate of envRes.gates.filter((g) => !g.cheap)) await runOneGate(gate);
  // The run lock stops counting this run as heavy once the review runs and no test gate does. A lock write that fails (EBUSY, EPERM) must not stop the run.
  const toCrPhase = () => { try { onPhase('cr'); } catch (err) { log(`pre-pr: could not set the run lock phase (${String(err?.message ?? err).split('\n')[0]}); the run goes on`); } };
  if (ctl.cr && !ctl.cr.done) toCrPhase(); // the last test gate ended and the review still runs
  // A stale GREEN sha after a merge of the base: fix the body file once the gates passed on this head.
  const green = head ? updateGreen({ git, base, bodyPath, bodyText, head, paths: changes.paths, config: cfg, results, evidence: results[evidenceAt] }) : null;
  if (green) {
    bodyText = green.bodyText;
    durations.set(green.evidence, durations.get(results[evidenceAt]));
    results.splice(evidenceAt, 1, green.evidence, green.note);
    log(`pre-pr: ${green.note.detail}`);
  }
  // A stale GREEN that this run did not settle: one NOTE row says which line to change. The evidence FAIL text and status stay as they were.
  const evidenceNow = results[evidenceAt];
  if (!green && head && evidenceNow.status === 'FAIL' && evidenceNow.notes.some((n) => /GREEN names commit/.test(n))) {
    const hint = greenLineHint({ bodyText, bodyPath, head });
    if (hint) results.splice(evidenceAt + 1, 0, result('evidence:hint', 'NOTE', hint));
  }
  if (mode !== 'app') results.push(...notesFor(changes.paths, cfg, onDisk(root))); // the notes name CCv3 surfaces: an app has none
  // The advisories run scanners (osv needs the network). A run that stopped at a FAIL does not start them.
  if (!results.some((r) => r.status === 'FAIL' && (!keepGoing || stopsEvenKeepGoing(r)))) {
    // Advisory only (one-week trial): a NOTE line when the diff touches .github/workflows/*, never a FAIL.
    const zizmor = measure(() => zizmorAdvisory({ root, paths: changes.paths, bin: findZizmor(), run: zizmorRun }));
    if (zizmor) results.push(zizmor);
    // Same trial rule. osv runs on every pre-pr that has a tracked lockfile (network); pssa only when an existing .ps1 changed.
    const osv = measure(() => osvAdvisory({ root, paths: changes.paths, bin: findOsv(), run: osvRun, lockfiles: osvLockfiles }));
    if (osv) results.push(osv);
    const pssa = measure(() => pssaAdvisory({ root, paths: changes.paths, module: findPssa(), run: pssaRun }));
    if (pssa) results.push(pssa);
  }
  const failedBefore = results.some((r) => r.status === 'FAIL');
  results.push(ctl.cr ? await awaitEarlyCr(ctl.cr, durations) : await measureAsync(async () => (appSkipsCr
    ? skipped('app-config', 'not run: the app contract does not enable the CodeRabbit CLI (cli_review)')
    : failedBefore && !skipCr
    ? skipped('earlier-step-failed', 'not run: an earlier step failed, so no CLI review run is spent on a head that cannot pass')
    : await runCodeRabbit({ ...crArgs(), onSpawned: (started) => { if (started) toCrPhase(); } })))); // serial mode: phase cr only when a review really starts
  const crStep = results[results.length - 1];
  const failedGate = results.find((r) => r.status === 'FAIL' && String(r.step).startsWith('gate:'))?.step;
  if (failedGate && branch) { const p = crPaths(root, branch, base); markEarlyGateFail(p.counter, branch, failedGate, p.lock); }
  // Q1: a review that ran early while any step failed (a gate, or a stale GREEN that the run could not settle, O3) is marked on its counter row,
  // so it uses no slot (the first of a Chicago day) and is no finished run.
  if (ctl.cr && crStep.runAt && results.some((r) => r !== crStep && r.status === 'FAIL')) markRunGateFailed(root, branch, base, head, crStep.runAt, crTimeout + 10 * MIN);
  const crFinished = finishedRuns(root, branch, base);
  const partialSkip = crStep.skipReason === 'cap' ? { earned: crStep.partialEarned ?? 0, unreviewed: crStep.unreviewedFiles ?? 0 } : { earned: 0, unreviewed: 0 };
  // Rule A: a cap skip that only a partial run earns needs the PR body line. A finished run earns it with no line.
  if (crStep.skipReason === 'cap' && crFinished === 0 && partialSkip.earned >= 1) results.push(partialBodyCheck({ body: bodyText, unreviewed: partialSkip.unreviewed }));
  if (crStep.skipReason === 'cli-missing') {
    // The hook accepts this stamp, so say plainly that no CLI review ran, and leave a row Dave can find later.
    results.push({ step: 'coderabbit:cli-missing', status: 'NOTE', detail: `no CLI review ran: ${crStep.detail}`, notes: [] });
    guardLog({ hook: 'pre-pr', decision: 'cli-missing', reason: crStep.detail });
  }
  // An accepted answer-key skip leaves a row too: the reason (it names the first path), the count of paths and the head.
  if (crStep.skipReason === 'answer-key') guardLog({ hook: 'pre-pr', decision: 'answer-key', reason: crStep.detail, count: crStep.answerKeyPaths, head });
  // A tree that was already dirty at the start is reported once, by git:clean.
  if (head !== null && !results.some((r) => r.step === 'git:clean' && r.status === 'FAIL')) results.push(measure(() => checkStable(git, head)));
  // Card re-gate-shadow-run: one engine row before the stamp, and what main() starts after it. Never a FAIL, so it cannot change ok.
  const eng = engine === undefined ? null : engineStep({ engine, mode, base, head, branch, baseCommit, failed: results.some((r) => r.status === 'FAIL') });
  if (eng) results.push(eng.row);
  let ok = head !== null && !results.some((r) => r.status === 'FAIL');
  let lines = formatLines(results);
  const bodySha = createHash('sha256').update(String(bodyText ?? '')).digest('hex');
  const logPath = head ? writeLog({ root, now, head, branch, base, bodySha, results, lines, remote: remoteOf(git) }) : null;
  // One row per step in the append-only gate log. A log problem is swallowed, so it cannot change a verdict or the stamp.
  try { appendGateRows(gateLogFile ?? gateLogPath(), gateRows({ results, durations, runId, now, branch, head: head ?? '', base, wallMs: Math.round(performance.now() - runT0) })); } catch { /* a log problem never stops the run */ }
  // Card prepr-stamp-disjoint-merge: the stamp has one lock, `<stamp>.lock`. This write and the carry (stamp-keep.mjs) both hold it. Order: stamp lock, then the store lock.
  mkdirSync(path.dirname(stampPath), { recursive: true });
  const writeStampNow = () => {
  if (existsSync(stampPath)) unlinkSync(stampPath);
  clearVoidMarker(stampPath); // a stamp for this run's head replaces the old one: an earlier marker no longer applies
  if (ok) {
    // `at` is the start of the run. A marker of this run's own pin is newer, so with that marker left the gate refuses the stamp: say it now, not at the open. A marker of an earlier
    // run that stays is a FAIL too, also when it is older than this stamp: a marker that nobody can remove is a fault to repair, not to work around.
    if (existsSync(`${stampPath}.void`)) throw new Error(`the void marker could not be removed: delete ${stampPath}.void`);
    const slim = results.map(({ step, status, detail }) => ({ step, status, detail }));
    const flakes = results.flatMap((r) => r.flakes ?? []); // test files that failed in a suite and passed alone
    const cr = results.find((r) => r.step === 'coderabbit');
    const crSkipped = cr?.status === 'SKIP';
    writeFileSync(stampPath, JSON.stringify({ head, branch, at: now.toISOString(), body_sha256: bodySha, base_commit: baseCommit || null, summary_sha256: summary.sha ?? null, summary_ok: summary.ok === true, cr_finished_runs: crFinished, cr_partial_earned: partialSkip.earned, cr_unreviewed_files: partialSkip.unreviewed, cr_skipped: crSkipped, cr_skip_reason: crSkipped ? cr.skipReason ?? null : null, cr_docs_only: crSkipped && cr.skipReason === 'docs-only', cr_answer_key: crSkipped && cr.skipReason === 'answer-key', answer_key_paths: crSkipped && cr.skipReason === 'answer-key' ? cr.answerKeyPaths ?? 0 : 0, docs_verified: docsVerified, cr_retry_minutes: crSkipped ? cr.retryMinutes ?? null : null, ...(flakes.length ? { flakes } : {}), results: slim }, null, 2));
  }
  };
  // A throw inside the lock (a full disk, a permission error) is a held lock for this purpose: the stamp on disk may be older, so the marker goes down too (counsel T4-B).
  let stampLock;
  try { stampLock = withLock(stampPath, { lockWaitMs: stampLockWaitMs() }, () => { writeStampNow(); return { ok: true }; }); } catch (err) { stampLock = { ok: false, detail: `error: ${String(err?.message ?? err).split('\n')[0]}` }; }
  // A held lock means a carry or another run is writing the stamp: no stamp is written and the run is a FAIL (a PASS with no stamp would be a lie).
  if (stampLock?.ok === false) {
    const markerDown = writeVoidMarker(stampPath); // counsel T4: the stamp already on disk (an older head) must not stand. The time is NOW, not the start of the run: a carry that finished meanwhile must be voided too.
    const markerText = markerDown ? '' : ' The void marker could not be written either: an older stamp may still stand. Run pre-pr again, or tell the seat.';
    const cause = `${stampLock.reason === 'lock' ? 'the stamp lock is held by another process' : 'the stamp write stopped'} (${stampLock.detail ?? 'lock'})`;
    results.push(result('stamp-lock', 'FAIL', `${cause}: the stamp was not written. Run again.${markerText}`));
    ok = false;
    lines = formatLines(results);
  }
  // Counsel E-1: a review pick or Land tap that a carry moved to this head must not outlive a failing run at this head. A good run keeps them.
  // Counsel T1-C: the start head AND the head the repo has now (it moves when a push or a merge lands during the run). A drop that fails is a FAIL row.
  if (!ok) {
    const nowRun = git(['rev-parse', 'HEAD']);
    const dropped = await dropCarriedAtHeads([head, nowRun.status === 0 ? nowRun.stdout.trim() : null], { drop: dropCarried });
    if (!dropped.ok) { results.push(result('carried-rows', 'FAIL', carriedDropFailText(dropped.failed))); lines = formatLines(results); }
  }
  return { ok, results, lines, head, branch, logPath, stampPath: ok ? stampPath : null, shadow: eng?.shadow ?? null };
}

/**
 * --preflight (card prepr-preflight): only the checks that end a run in under a minute, with the run's own functions: the summary, the three git checks,
 * the change set, the evidence block, the env step and the cheap gates. It never takes the run lock, never starts the CLI review and never writes a
 * stamp, a runs.jsonl row, a gate-log row or a counter row; it also leaves an old stamp alone (a real run removes one on a summary FAIL). A stale GREEN
 * that the run settles by itself after its gates is a NOTE here, as in the run. Returns { ok, results, lines, head, branch }.
 */
export async function runPreflight({ root, appContract = undefined, mode = 'ccv3', base = 'main', bodyText, bodyPath = null, config, skipCr = false, peek = peekCliRun2, git = makeGit(root), exec = defaultExecAsync, envCheck = envStep, fetch = null, summaryCheck = checkSummary, log = () => {} }) {
  const headRun = git(['rev-parse', 'HEAD']);
  const head = headRun.status === 0 ? headRun.stdout.trim() : null;
  const branch = git(['branch', '--show-current']).stdout.trim();
  const done = (results) => {
    const ok = !results.some((r) => r.status === 'FAIL');
    const lines = [...formatLines(results), `PREFLIGHT ${ok ? 'PASS' : 'FAIL'} (no stamp, no run lock, no CLI review)`];
    return { ok, results, lines, head, branch };
  };
  const app = mode === 'app' ? appContract ?? appRunOf(git) : null;
  if (app?.contract) git = onRemote(git, app.contract.remote);
  const fetched = (fetch ?? ((r, b) => fetchBase(r, b, { remote: remoteOf(git) })))(root, base);
  if (fetched?.state === 'failed') log(`pre-pr: fetch of ${remoteOf(git)}/${base} failed (${fetched.detail}); the behind check uses the last-fetched ref`);
  let cfg;
  try { cfg = resolveConfig({ root, git, config }); } catch (err) { return done([result('config', 'FAIL', `cannot read the review config (${String(err?.message ?? err).split('\n')[0]})`)]); }
  const summary = summaryCheck({ root, head: head ?? '', branch, base, git, mode: cfg.pre_pr?.summary_mode === 'fail' ? 'fail' : 'note' });
  const results = [summary.result, ...checkGit(git, base, fetched)];
  const baseCommit = head ? resolveBaseCommit(git, base) : '';
  const changes = head && !baseCommit
    ? { paths: [], result: result('changes', 'FAIL', `cannot resolve the base commit (git merge-base HEAD ${remoteOf(git)}/${base} failed): no change set without it`) }
    : (head ? changedFiles(git, base, baseCommit) : { paths: [], result: result('changes', 'FAIL', 'cannot read HEAD') });
  results.push(changes.result);
  const evidenceAt = results.length;
  results.push(checkEvidence({ body: bodyText, head: head ?? '', paths: changes.paths, config: cfg, commits: head ? prCommitList(git, base) : [] }));
  const evidence = results[evidenceAt];
  const gateSet = runGates({ mode, cfg, paths: changes.paths, root, app });
  if (gateSet.fail) results.push(gateSet.fail);
  // A stale GREEN after a clean merge of the base: the run rewrites the line after its gates passed. Only when that rewrite would pass is it a NOTE.
  if (head && bodyPath && greenRewriteCandidate({ git, base, bodyText, head, evidence }) && greenRewrite({ git, base, bodyText, head, paths: changes.paths, config: cfg, evidence }) !== null) {
    results[evidenceAt] = result('evidence', 'NOTE', `${evidence.detail} (the run settles a stale GREEN line after its gates)`, evidence.notes);
  }
  const envRes = envCheck({ root, gates: gateSet.gates, changed: changes.paths });
  if (envRes.fail) results.push(result('env', 'FAIL', envRes.fail, envRes.others));
  if (envRes.note) results.push(result('env', 'NOTE', envRes.note));
  // Card faster-test-runs: then the cheap whole-tree checks of the online ratchets job, whatever the change set touches. An app repository has none of them.
  // The env step does not see these gates: a missing package in one is a FAIL with the package error, not a SKIP.
  const cheap = envRes.gates.filter((g) => g.cheap);
  for (const gate of [...cheap, ...(mode === 'ccv3' ? treeCheckGates({ root, planned: cheap }) : [])]) {
    const cause = results.find((r) => r.status === 'FAIL');
    results.push(envRes.blocked.has(gate.id) ? result(`gate:${gate.id}`, 'SKIP', 'not run: env failed, a package this gate needs is missing (see the env line)')
      : cause ? result(`gate:${gate.id}`, 'SKIP', `not run: ${cause.step} failed, and a run stops at the first FAIL`)
        : await runGate(withBase(gate, base, baseCommit), { root, exec, git }));
  }
  // A NOTE, never a FAIL (seat ruling 2026-12-10): preflight runs before the tap is asked. A run 2 with no question is named too, with the most that it can cost.
  const run2 = head ? peek({ root, branch, head, base, config: cfg, git, skip: crSkipOf({ mode, app, skipCr }), bandDeps: { recordsRoot: liveRecordsRoot() }, mainFetched: gotMain({ fetched, base, git }) }) : null;
  if (run2?.needed === true && !run2.tapped) results.push(result('coderabbit:run2', 'NOTE', `CLI review run 2 will need Dave's tap${whyTapText(run2)}: ask ship-ask cli-run2 before START (${askRun2Line(run2, branch)})`));
  if (run2?.standing) results.push(result('coderabbit:run2', 'NOTE', `${STANDING_TEXT}: ${mostCost(estimateCliCost(changes.result.status === 'FAIL' ? null : changes.paths), cliCapOf(cfg))}`));
  // A CLI review that still runs on this branch (cr-early.mjs) would fail the run at its CLI step, after the gates spent the slot.
  const busy = branch && !crSkipOf({ mode, app, skipCr }) ? crLockHolder(root, branch, base) : null;
  if (busy) results.push(result('coderabbit', 'FAIL', `a CodeRabbit run is in progress (pid ${busy.pid}) on ${branch}: wait for it, then run pre-pr`));
  return done(results);
}

// ---------- CLI ----------

const USAGE = 'usage: node scripts/github/pre-pr.mjs --body <evidence-draft.md> [--base main] [--skip-cr] [--keep-going] [--cr-timeout-min N] [--wait-lock] [--json] [--cli-cap-usd N] [--cli-extra-run] [--preflight]\n       node scripts/github/pre-pr.mjs --merge-base [--base main]   (merges fork/<base> into the branch and stops: no gates, no lock, no CLI, no push)';

function option(args, name) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : null;
}

/** Card pre-pr-merge-base-followups: `--base <name>` or `--base=<name>` of the --merge-base mode. { name } (null when the flag is absent) or { error } when it has no name. */
function mergeBaseOption(args) {
  const eq = args.find((a) => a.startsWith('--base='));
  if (eq) return eq.length > '--base='.length ? { name: eq.slice('--base='.length) } : { error: '--base= has no branch name' };
  const i = args.indexOf('--base');
  if (i < 0) return { name: null };
  return args[i + 1] && !args[i + 1].startsWith('--') ? { name: args[i + 1] } : { error: '--base needs a branch name' };
}

/** The git repo of the current folder, or null when it is not inside one. It never falls back to the CCv3 checkout (card pre-pr-app-mode: that read the wrong repo with no error). */
function repoRoot() {
  const r = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', windowsHide: true });
  return r.status === 0 && r.stdout.trim() ? path.resolve(r.stdout.trim()) : null;
}

const EXIT_HELP = 'exit codes: exit 0 pass; exit 1 fail, no stamp; exit 2 usage error, an unreadable body file, or not inside a git repository (nothing ran); exit 3 stopped by an error; exit 75 the run lock said wait, or a host did not answer (nothing ran)';

const EXIT_LOCK_WAIT = 75; // "the run lock said wait". Same code as the run-lock CLI (EXIT_WAIT in run-lock.mjs).

const LOCK_ERROR_RETRIES = 3; // grant mode: a lock error is tried this often more, then the run stops (exit 75)
const LOCK_ERROR_GAP_MS = 10_000;
const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The run lock functions pre-pr uses. A test passes a fake: no test opens the live store. */
const LIVE_LOCK = { mode: () => lockMode(), acquire: acquireRunLock, waitForGrant, setPhase, setHeavy, logRun };

/**
 * The facts the run lock records: the short head (null: no repo or no commit) and heavy (the change set runs the hooks-vitest gate). Read again at
 * every attempt of a wait (L1). A change set that cannot be read counts as heavy: a run that is not known to be light waits rather than overloads.
 */
export function runFacts(root, base, git = makeGit(root)) {
  const headRead = git(['rev-parse', '--short=8', 'HEAD']);
  const head = headRead.status === 0 && /^[0-9a-f]{8,40}$/.test(headRead.stdout.trim()) ? headRead.stdout.trim() : null;
  const baseCommit = head ? resolveBaseCommit(git, base) : '';
  const changed = baseCommit ? changedFiles(git, base, baseCommit) : null;
  // changedFiles returns { paths, result } and never null: a failed read has paths [] and a FAIL result, so only a PASS result says the paths are real.
  return { head, heavy: changed?.result.status === 'PASS' ? isHeavyRun(changed.paths, buildInputExternals(root)) : true };
}

/**
 * First step of a run (card coord-run-lock-and-go-row): ask the run lock for a slot. Warn mode only logs a refusal and the
 * run goes on. Grant mode stops here, before any gate, with the reason and the time to try again (exit 75, EXIT_LOCK_WAIT;
 * exit 3 stays pre-pr's own "stopped by an error", so a caller can tell the two apart). With `wait` (--wait-lock) the run waits up to 60 minutes for a
 * place in turn, then exits 75. A lock error: in warn mode the run goes on; in grant mode it is tried 3 more times, 10 s apart, then exit 75 (M6).
 * The lock is freed at exit. GRANTED is not safe from a change of main: the pin keeps the run on its base, and git:behind is a check at the start.
 * Returns { file, onPhase } on a grant: onPhase(phase) writes the phase of this lock (test, then cr). Every dep is a seam for a test.
 */
export async function takeRunLock({ bodyPath, wait = false, factsOf, lock = LIVE_LOCK, say = console.error, exit = process.exit, sleep = sleepMs, install = installRunLockHandlers, pid = process.pid }) {
  install(); // before a wait: a wait record is freed at exit and on a signal
  const holder = `pre-pr ${path.basename(bodyPath)}`;
  let askedHeavy = false; // the heavy flag of the last ask: the lock was granted with it
  const optsNow = () => { const o = { kind: 'pre-pr', pid, holder, ...factsOf() }; askedHeavy = o.heavy === true; return o; };
  let r;
  for (let attempt = 0; r === undefined; attempt += 1) {
    try {
      r = wait ? await lock.waitForGrant(optsNow) : await lock.acquire(optsNow());
    } catch (err) {
      const why = String(err?.message ?? err).split('\n')[0];
      if (lock.mode() !== 'grant') { say(`pre-pr: the run lock is not available (${why}); the run goes on`); return undefined; }
      if (attempt >= LOCK_ERROR_RETRIES) { say(`pre-pr: the run lock is not available (${why}) after ${attempt + 1} tries, in grant mode: stopped before any gate`); exit(EXIT_LOCK_WAIT); return undefined; }
      say(`pre-pr: the run lock is not available (${why}); trying again in ${LOCK_ERROR_GAP_MS / 1000} s`);
      await sleep(LOCK_ERROR_GAP_MS);
    }
  }
  for (const line of r.lines ?? []) say(`run-lock: ${line}`);
  if (!r.granted) {
    say('pre-pr: stopped before any gate (the run lock said wait); run it again after the time above');
    exit(EXIT_LOCK_WAIT);
    return undefined;
  }
  const facts = factsOf();
  say(`PRE-PR START pid ${pid} head ${facts.head ?? 'none'} ${facts.heavy ? 'heavy' : 'light'} free ${r.freeGB} load ${r.loadPct} mode ${r.mode}`);
  lock.logRun({ event: 'start', pid, head: facts.head, heavy: facts.heavy, free: r.freeGB, load: r.loadPct, mode: r.mode });
  if (lock === LIVE_LOCK) runLog.started = { pid, head: facts.head ?? null, at: Date.now() }; // a test's fake lock leaves the process state alone
  if (facts.heavy && !askedHeavy) {
    // A commit in the read window: the grant read light, this run's own change read finds the hooks-vitest gate. The lock turns heavy for the next ask; no limit is checked again.
    try { if (lock.setHeavy({ file: r.file, pid }).changed) say('NOTE pre-pr: the change set runs the hooks-vitest gate, so the run lock is now marked heavy (the grant read it as light)'); } catch (err) { say(`pre-pr: could not set the run lock to heavy (${String(err?.message ?? err).split('\n')[0]}); the run goes on`); }
  }
  return { file: r.file, onPhase: (phase) => lock.setPhase({ file: r.file, pid, phase }) };
}

/** The START/END state of this process's row pair: started ({ pid, head, at }) once START is logged, ended once END is logged. */
export const newRunLogState = () => ({ started: null, ended: false });
const runLog = newRunLogState();

/** The END line and its row in runs.jsonl: result, the first failing step and the wall time in minutes (one decimal), so the seat reads one file. */
export function reportRunEnd({ pid, head, run, startedAt, now = Date.now(), lock = LIVE_LOCK, say = console.error, state = runLog }) {
  const failing = run.results.find((x) => x.status === 'FAIL')?.step ?? null;
  const result = run.ok ? 'PASS' : 'FAIL';
  // The same start time as the error END row (endRowAtExit): the grant, not the call of main, which came before a wait of up to 60 minutes.
  const minutes = Number(((now - (state.started?.at ?? startedAt)) / MIN).toFixed(1));
  state.ended = true;
  say(`PRE-PR END pid ${pid} head ${head ?? 'none'} ${result} ${failing ?? '-'} ${minutes.toFixed(1)}`);
  const flakes = run.results.flatMap((x) => x.flakes ?? []);
  for (const file of flakes) say(`pre-pr: FLAKE ${file} (failed in the suite, passed alone)`);
  try { lock.logRun({ event: 'end', pid, head: head ?? null, result, failing, minutes, ...(flakes.length ? { flakes } : {}) }); } catch { /* a log problem never stops the run */ }
}

/**
 * At exit: the END row of a run that logged START and no END (an error exit 3, a signal stop 130 or 143, any other process.exit). Result ERROR
 * with the exit code. Synchronous (an 'exit' handler waits for no promise) and never throws. Returns true when it wrote the row.
 */
export function endRowAtExit(code, { state = runLog, lock = LIVE_LOCK, now = Date.now() } = {}) {
  try {
    if (!state.started || state.ended) return false;
    state.ended = true;
    const { pid, head, at } = state.started;
    lock.logRun({ event: 'end', pid, head: head ?? null, result: 'ERROR', failing: null, exitCode: code, minutes: Number(((now - at) / MIN).toFixed(1)) });
    return true;
  } catch { return false; }
}

/**
 * The live CodeRabbit child, or null. defaultCrRunner sets it when the child starts and clears it when the child ends.
 * The signal handler of the run lock reads it: a signal must stop the review before the lock is freed.
 */
let activeCr = null;

/** The root and the start head of the run in this process, or null: set by runPrePrSteps, read by the signal handler (handleRunSignal). */
let activeRun = null;

/** How long a handled signal waits for the decision store lock, for all its drops of carried rows together. Windows ends node about 5 s after CTRL_CLOSE, and the tree walk comes after the drop. */
const SIGNAL_DROP_LOCK_WAIT_MS = 1500;

/** How long a handled signal waits for `git rev-parse HEAD`. */
const SIGNAL_GIT_TIMEOUT_MS = 1000;

/** The HEAD of `root` for the signal drop, or null: no folder, a timeout, a git error or a throw. Never throws. `run` is a test seam (spawnSync). */
export function signalHeadNow(root, run = spawnSync) {
  try {
    if (!root) return null;
    const r = run('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', windowsHide: true, timeout: SIGNAL_GIT_TIMEOUT_MS });
    return r?.status === 0 && !r.error ? String(r.stdout).trim() : null;
  } catch { return null; }
}

/**
 * The carried rows (a review pick and a Land tap that a carry moved to a head) must not outlive a run that a handled signal ends (CodeRabbit pre-pr.mjs:3023-3031). Synchronous, bounded by the
 * one deadline above, and it never throws: the caller is a signal handler. The heads are the head the run started on and the HEAD now. A drop that fails is named on stderr, never swallowed.
 * `d` holds the seams of a test: root, startHead, drop ({ head, lockWaitMs }) => { ok, reason }, warn (text) => void, now () => ms, headNow (root) => sha.
 */
function dropCarriedForSignal(d = {}) {
  const root = d.root ?? activeRun?.root ?? null;
  const startHead = d.startHead ?? activeRun?.head ?? null;
  const warn = d.warn ?? ((text) => { try { process.stderr.write(`${text}\n`); } catch { /* no stderr */ } });
  const current = (d.headNow ?? signalHeadNow)(root); // bounded to 1 s: a hung git must not hold the handler (seat re-review, nit 1)
  const heads = [...new Set([startHead, current].filter((h) => /^[0-9a-f]{40}$/i.test(String(h ?? ''))).map((h) => String(h).toLowerCase()))];
  if (heads.length === 0) return;
  let drop = d.drop;
  if (!drop) {
    try {
      drop = createRequire(import.meta.url)('./lib/decisions.mjs').decisionDropCarried;
    } catch (err) { warn(`pre-pr: ${carriedDropFailText([`the decision store did not load: ${String(err?.message ?? err).split('\n')[0]}`])}`); return; }
  }
  const failed = [];
  let lockRefused = false;
  const now = d.now ?? (() => performance.now()); // monotonic: a clock step never lengthens the wait
  const deadline = now() + SIGNAL_DROP_LOCK_WAIT_MS; // one deadline for all heads (CodeRabbit PR 1090)
  for (const head of heads) {
    if (lockRefused) { failed.push(`${head.slice(0, 7)}: not tried, the store lock was refused for the first head and the process ends soon`); continue; }
    const lockWaitMs = deadline - now();
    // Never pass 0 on: decisionDropCarried reads 0 as its 5 s default.
    if (lockWaitMs <= 0) { failed.push(`${head.slice(0, 7)}: not tried, the time for the drops is used up and the process ends soon`); continue; }
    let r;
    try { r = drop({ head, lockWaitMs }); } catch (err) { r = { ok: false, reason: `error: ${String(err?.message ?? err).split('\n')[0]}` }; }
    if (r?.ok !== true) failed.push(`${head.slice(0, 7)}: ${r?.reason ?? 'no answer'}`);
    if (r?.ok !== true && r?.reason === 'lock') lockRefused = true; // each further try would wait for the same lock again
  }
  if (failed.length > 0) warn(`pre-pr: ${carriedDropFailText(failed)}`);
}

/**
 * What a handled signal does (SIGINT, SIGTERM, SIGHUP, SIGBREAK). The old order stays (seat ruling 11:56, card coord-prepr-close-in-gate): 1. the live children by their handles, 2. the END row and the lock
 * (file work, milliseconds), then the carried-row drop (bounded, never throws), 3. the tree walk, then the exit. `d` holds the seams of a test: the five actions, exit and the drop seams.
 */
export function handleRunSignal(code, d = {}) {
  const { stopChildren = stopLiveChildren, endRow = endRowAtExit, release = () => releaseRunLockSync({ pid: process.pid, kind: 'pre-pr' }), killTrees = () => { killActiveCr(); killActiveGates(); }, exit = (c) => process.exit(c), keepTemp = keepPreprRunTempForSignal } = d;
  stopChildren();
  endRow(code);
  try { release(); } catch { /* the store is gone */ }
  keepTemp(); // the run Temp stays on disk for the report: a signal never removes it
  try { dropCarriedForSignal(d); } catch { /* a drop never stops the exit */ }
  killTrees();
  exit(code);
}

/**
 * Stop the live CodeRabbit child and its process tree, then forget it. Returns false when none runs. Never throws: the caller
 * is a signal handler and must reach process.exit. killer is a test seam.
 */
export function killActiveCr(killer = (c) => killChild(c)) {
  const child = activeCr;
  if (!child) return false;
  activeCr = null;
  try { killer(child); } catch { /* the child may be gone already */ }
  try { child.kill(); } catch { /* already gone */ }
  return true;
}

/**
 * Free the run lock at exit and on SIGINT, SIGTERM, SIGHUP or SIGBREAK. An 'exit' handler waits for no promise, so the release is synchronous.
 * A signal ends the process without an 'exit' event unless a handler asks for one. A kill -9 or a crash leaves the file: the
 * next acquire drops it (dead pid).
 * A signal handler runs at once: the CodeRabbit step and the gates (defaultExecAsync) are async, so the event loop is free
 * (a gate used to run with spawnSync and blocked the loop, so a closed terminal freed nothing: card coord-prepr-close-in-gate).
 * The handler stops the live children by their handles, writes the END row, frees the lock, then walks the process trees and exits.
 * The 'exit' handler stops the same children again and frees the lock if the handler did not. Before this function runs no handler
 * exists, so a signal ends the process at once and a lock written by then stays. The next acquire drops it (dead pid).
 */
export function installRunLockHandlers({ handle = handleRunSignal } = {}) {
  const installed = [];
  const on = (event, listener) => { process.on(event, listener); installed.push([event, listener]); };
  // An error exit, or any exit with a review alive, must stop the review first: a review left alone costs a slot and its output is lost.
  on('exit', (code) => {
    try { killActiveCr(); } catch { /* the child may be gone already */ }
    try { killActiveGates(); } catch { /* the child may be gone already */ }
    keepPreprRunTemp('exit'); // an exit with the run Temp still open: keep it, remove nothing. A closed run does nothing.
    endRowAtExit(code); // START with no END (exit 3, a signal): one ERROR row, so the seat's END check never reads an open run
    try { releaseRunLockSync({ pid: process.pid, kind: 'pre-pr' }); } catch { /* the store is gone */ }
  });
  // SIGHUP: a closed terminal (CTRL_CLOSE on Windows). SIGBREAK: Ctrl+Break, Windows only (128 + 21).
  const signals = [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129], ...(process.platform === 'win32' ? [['SIGBREAK', 149]] : [])];
  for (const [signal, code] of signals) {
    // Order (seat ruling 11:56, card coord-prepr-close-in-gate): Windows ends node about 5 s after CTRL_CLOSE and the tree walk reads the process
    // table for about 5 s, two times when there is something to stop. So: 1. the live children by their handles (instant), 2. the END row and the lock (file work, milliseconds), 3. the tree walk.
    // The carried-row drop sits between 2 and 3 (handleRunSignal).
    on(signal, () => handle(code));
  }
  // The seam and the undo are for a test (SKL15): the CLI installs once and never removes them.
  return () => { for (const [event, listener] of installed) process.off(event, listener); };
}

/** Stop the live CodeRabbit child and the live gate children at once: a POSIX child leads a process group, so its group goes with it. Never throws. */
function stopLiveChildren() {
  for (const child of [activeCr, ...activeGates]) {
    if (!child?.pid) continue;
    stopByHandle(child);
  }
}

/** Walk the tree of each live gate child and stop what is left (a grandchild), then forget them. Never throws: the caller is a signal handler. */
export function killActiveGates(killer = (c) => killChild(c)) {
  const live = [...activeGates];
  activeGates.clear();
  for (const child of live) {
    try { killer(child); } catch { /* the child may be gone already */ }
    try { child.kill(); } catch { /* already gone */ }
  }
  return live.length > 0;
}

/**
 * O5 (card prepr-speed-bundle): the summary check, once, before the run lock. A summary FAIL then ends the run with no grant, no machine reads
 * and no spacing charge for other builders. Only the summary runs here: a stale GREEN is an evidence FAIL that the gates settle, so the evidence
 * check stays inside the run. The run checks the summary again (runPrePrSteps). A FAIL removes an old stamp and leaves one `summary` row in the
 * gate log, because a run with no grant writes no START row (the lock store is not changed). Returns the FAIL result, or null.
 */
export function summaryBeforeLock({ root, base = 'main', config, readFile = readFileSync, git = makeGit(root), summaryCheck = checkSummary, now = new Date(), gateLogFile = null }) {
  let cfg;
  try { cfg = resolveConfig({ root, git, readFile, config }); } catch { return null; } // the run reports a bad config itself
  const headRun = git(['rev-parse', 'HEAD']);
  const head = headRun.status === 0 ? headRun.stdout.trim() : '';
  const branch = git(['branch', '--show-current']).stdout.trim();
  const summary = summaryCheck({ root, head, branch, base, git, mode: cfg.pre_pr?.summary_mode === 'fail' ? 'fail' : 'note' });
  if (summary.result.status !== 'FAIL') return null;
  const stampPath = path.join(root, STAMP_REL);
  const info = {};
  const removed = removeStampLocked(stampPath, info);
  if (!removed) summary.result = { ...summary.result, detail: `${summary.result.detail} (${stampNotRemovedText(info)})` };
  try { appendGateRows(gateLogFile ?? gateLogPath(), gateRows({ results: [summary.result], durations: new WeakMap(), runId: randomUUID(), now, branch, head, base })); } catch { /* a log problem never changes the verdict */ }
  return summary.result;
}

/**
 * The run-2 tap check before the run lock (card prepr-run2-peek): a run that the claim would refuse must not hold a slot for its whole length.
 * Returns the FAIL result, or null. It writes nothing: no counter row, no gate-log row. A refusal removes the old stamp. Only a certain need with no tap stops.
 * The value of oneTap comes from the last fetched fork/main, because this check stands before the fetch of the run. So after a change back from "on" an old ref can pass here,
 * and the run stops it: it reads the value again after its fetch, and with no good fetch of main it needs the tap (gotMain). Only another --base or remote is known here.
 */
export function run2BeforeLock({ root, base = 'main', mode = 'ccv3', appContract = undefined, config, git = makeGit(root), skipCr = false, capOverride = null, bandDeps = {}, peek = peekCliRun2 }) {
  let cfg;
  try { cfg = resolveConfig({ root, git, config }); } catch { return null; } // the run reports a bad config itself
  const headRun = git(['rev-parse', 'HEAD']);
  const head = headRun.status === 0 ? headRun.stdout.trim() : '';
  const branch = git(['branch', '--show-current']).stdout.trim();
  if (!head || !branch) return null;
  const app = mode === 'app' ? appContract ?? appRunOf(git) : null;
  const runGit = app?.contract ? onRemote(git, app.contract.remote) : git;
  const run2 = peek({ root, branch, head, base, config: cfg, git: runGit, skip: crSkipOf({ mode, app, skipCr }), capOverride, bandDeps, mainFetched: gotMain({ fetched: { state: 'ok' }, base, git: runGit }) });
  if (run2.needed !== true || run2.tapped) return null;
  // A run that is refused removes the stamp, and so does this stop before the lock (seat carry from PR 1032): an old stamp never stands for a refused head.
  const info = {};
  const removed = removeStampLocked(path.join(root, STAMP_REL), info);
  return result('coderabbit', 'FAIL', `${noRun2TapText(run2)}${removed ? '' : ` (${stampNotRemovedText(info)})`}`);
}

/**
 * The cap override of this run, read from the command line only (card coord-cap-override, PART B): null with no flag, else { usd, extraRun }.
 * Exits 1 before anything starts (no lock, no run spent) on a bad flag value, on a USD value that is not above the config cap, and on a flag
 * with no live tap of Dave's for this branch, head and flag set. The tap is only READ here; runCodeRabbit claims it once, just before the CLI starts.
 */
function capOverrideOfArgs(args, root) {
  const flags = takeCapFlags(args);
  const stop = (text) => { console.error(`pre-pr: ${text}`); process.exit(1); };
  if (flags.error) stop(flags.error);
  if (flags.usd === null && !flags.extraRun) return null;
  const git = makeGit(root);
  if (flags.usd !== null) {
    let cap = null;
    try { cap = cliCapOf(resolveConfig({ root, git })); } catch { cap = null; }
    if (cap !== null && !(flags.usd > cap)) stop(`${FLAG_USD} ${flags.usd} is not above the config cap of $${cap}: the override only raises the cap for one run`);
  }
  const head = git(['rev-parse', 'HEAD']);
  const branch = git(['branch', '--show-current']);
  const tap = { branch: branch.status === 0 ? branch.stdout.trim() : '', head: head.status === 0 ? head.stdout.trim() : '', usd: flags.usd, extraRun: flags.extraRun };
  if (!hasCapOverride(tap)) stop(noTapText(capFlagText(tap)));
  return { usd: flags.usd, extraRun: flags.extraRun };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) { console.log(`${USAGE}\n${EXIT_HELP}`); process.exit(0); }
  if (args.includes('--merge-base')) { // card pre-pr-merge-main: its own mode, before the body is read (it needs none)
    const mergeRoot = repoRoot();
    if (!mergeRoot) { console.error(`pre-pr: ${process.cwd()} is not inside a git repository, so there is nothing to merge.`); process.exit(2); }
    const mergeGit = makeGit(mergeRoot);
    const remote = (modeOf(mergeRoot) === 'app' ? appRunOf(mergeGit).contract?.remote : null) ?? FORK;
    const baseArg = mergeBaseOption(args);
    if (baseArg.error) { console.error(`pre-pr: ${baseArg.error}\n${USAGE}`); process.exit(2); }
    const merged = mergeBase({ git: mergeGit, base: baseArg.name ?? 'main', fork: remote, fetch: ({ base }) => fetchBase(mergeRoot, base, { remote }), openPr: ({ branch }) => defaultOpenPr({ git: mergeGit, fork: remote, branch }) });
    console.log(merged.lines.join('\n'));
    process.exit(merged.ok ? 0 : 1);
  }
  const bodyPath = option(args, '--body');
  if (!bodyPath) { console.error(USAGE); process.exit(2); }
  let bodyText;
  try { bodyText = readFileSync(path.resolve(bodyPath), 'utf8'); } catch (err) {
    console.error(`pre-pr: cannot read the body file ${bodyPath} (${String(err.message).split('\n')[0]})\n${USAGE}`);
    process.exit(2);
  }
  const root = repoRoot(); // after the argument checks: a usage error is a usage error wherever it runs
  if (!root) {
    console.error(`pre-pr: ${process.cwd()} is not inside a git repository, so there is nothing to check and nothing ran. Run it from the repo folder; it never falls back to the CCv3 checkout.`);
    process.exit(2);
  }
  const mode = modeOf(root); // 'ccv3' for this repo and its worktrees (every CCv3 gate), 'app' for any other repo (only the gates of its own config)
  if (args.includes('--preflight')) { // card prepr-preflight: the quick checks only, before the run lock, the cap flags and the CLI
    const pf = await runPreflight({ root, mode, base: option(args, '--base') ?? 'main', skipCr: args.includes('--skip-cr'), bodyText, bodyPath: path.resolve(bodyPath), log: (line) => console.error(line) });
    if (args.includes('--json')) console.log(JSON.stringify({ ok: pf.ok, preflight: true, head: pf.head, branch: pf.branch, results: pf.results.map(({ step, status, detail, notes }) => ({ step, status, detail, notes })) }));
    else console.log(pf.lines.join('\n'));
    process.exit(pf.ok ? 0 : 1);
  }
  const timeoutProblem = crTimeoutProblem(args);
  if (timeoutProblem) console.error(`pre-pr: ${timeoutProblem}`);
  const base = option(args, '--base') ?? 'main';
  const capOverride = capOverrideOfArgs(args, root);
  const wait = args.includes('--wait-lock') || process.env.PRE_PR_WAIT_LOCK === '1';
  const startedAt = Date.now();
  const startHeadRun = makeGit(root)(['rev-parse', 'HEAD']); // the head the early checks run on: the stamp removal can wait for a lock while HEAD moves (CodeRabbit pre-pr.mjs:2586)
  const startHead = startHeadRun.status === 0 ? startHeadRun.stdout.trim() : null;
  const summaryFail = summaryBeforeLock({ root, base });
  const earlyStop = summaryFail ?? run2BeforeLock({ root, base, mode, skipCr: args.includes('--skip-cr'), capOverride, bandDeps: { recordsRoot: liveRecordsRoot() } });
  // Counsel T1-C: the stamp is gone on an early stop; a review pick or Land tap that a carry moved to this head, or to HEAD now, goes too.
  const earlyFail = earlyStop ? await dropCarriedOnEarlyFail({ root, earlyFail: earlyStop, startHead }) : null;
  if (earlyFail) {
    if (args.includes('--json')) { // one document, the shape of every other run
      const g = makeGit(root);
      const headRun = g(['rev-parse', 'HEAD']);
      console.log(JSON.stringify({ ok: false, head: headRun.status === 0 ? headRun.stdout.trim() : null, branch: g(['branch', '--show-current']).stdout.trim(), logPath: null, stampPath: null, results: [{ step: earlyFail.step, status: earlyFail.status, detail: earlyFail.detail, notes: earlyFail.notes }] }));
    } else {
      console.log(formatLines([earlyFail]).join('\n'));
      console.log(`RESULT FAIL: no stamp (stopped before the run lock: ${summaryFail ? 'the summary check failed' : 'CLI review run 2 has no tap'})`);
    }
    process.exit(1);
  }
  // Card small-fixes-1223: a dead network stops the run here, in seconds, before it takes a place. Exit 75: nothing ran, try again later.
  const app = mode === 'app' ? appRunOf(makeGit(root)) : null;
  const net = await netCheck({ hosts: netHosts({ mode, app, skipCr: args.includes('--skip-cr') }), limitMs: 5000 });
  if (!net.ok) { console.error(`pre-pr: ${net.line}. Nothing ran and no place was taken.`); process.exit(EXIT_LOCK_WAIT); }
  const held = await takeRunLock({ bodyPath, wait, factsOf: () => {
    const git = makeGit(root);
    const remote = mode === 'app' ? appRunOf(git).contract?.remote : null;
    return runFacts(root, base, remote ? onRemote(git, remote) : git);
  } });
  // The wait can take up to 60 minutes: read the body again after the grant (L1).
  try { bodyText = readFileSync(path.resolve(bodyPath), 'utf8'); } catch (err) { console.error(`pre-pr: cannot read the body file ${bodyPath} after the wait (${String(err.message).split('\n')[0]})`); process.exit(2); }
  // Card temp-run-owned: every gate child and the review child get one Temp folder of this run, removed when the run ends. The preflight never reaches here.
  const runTempNote = openPreprRunTemp({ label: 'pre-pr' }).note;
  if (runTempNote) console.error(`pre-pr: ${runTempNote}`);
  let run;
  try {
    run = await runPrePr({
      root, mode, base, bodyText, bodyPath: path.resolve(bodyPath), skipCr: args.includes('--skip-cr'),
      keepGoing: args.includes('--keep-going'), crTimeout: crTimeoutMs(args), log: (line) => console.error(line), capOverride, bandDeps: { recordsRoot: liveRecordsRoot() }, ...(held ? { onPhase: held.onPhase } : {}),
      engine: engineEnabled(),
    });
  } catch (err) {
    closePreprRunTemp({ keep: 'error' }); // a throw keeps the root: a child may still write to it. The error goes on to main().catch.
    throw err;
  }
  closePreprRunTemp();
  endRun({
    root, run,
    reportEnd: () => { if (held) reportRunEnd({ pid: process.pid, head: run.head ? run.head.slice(0, 8) : null, run, startedAt }); },
    releaseLock: () => { try { releaseRunLockSync({ pid: process.pid, kind: 'pre-pr' }); } catch { /* the store is gone */ } },
    say: args.includes('--json') ? (line) => console.error(line) : (line) => console.log(line), // under --json stdout stays one JSON document
  });
  if (args.includes('--json')) {
    console.log(JSON.stringify({ ok: run.ok, head: run.head, branch: run.branch, logPath: run.logPath, stampPath: run.stampPath, results: run.results.map(({ step, status, detail, notes }) => ({ step, status, detail, notes })) }));
  } else {
    console.log(run.lines.join('\n'));
    console.log(`RESULT ${run.ok ? 'PASS: stamp written' : 'FAIL: no stamp'}${run.logPath ? ` (log ${rel(root, run.logPath)})` : ''}`);
  }
  process.exit(run.ok ? 0 : 1);
}

function isDirectRun() {
  if (!process.argv[1]) return false;
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url)); }
}
if (isDirectRun()) {
  main().catch((err) => {
    console.error(`pre-pr: stopped by an error (${String(err?.message ?? err).split('\n')[0]})`);
    process.exit(3);
  });
}
