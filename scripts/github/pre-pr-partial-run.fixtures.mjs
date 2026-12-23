/**
 * Shared helpers of the three test files of card prflow-cli-partial-run-rule (split by card prepr-partial-run-file-split):
 * pre-pr-partial-run.test.mjs, pre-pr-partial-run-earn.test.mjs and pre-pr-carried-rows.test.mjs. No tests here.
 * Importing it points the gate log and the decision store at temp files.
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { crPaths, runCodeRabbit, runPrePr } from './pre-pr.mjs';
import { makeTempDir } from '../lib/temp-tracker.mjs';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, '..', '..');
export const CONFIG = JSON.parse(readFileSync(path.join(REPO_ROOT, 'review-router.config.json'), 'utf8'));
export const REVIEW_MD = readFileSync(path.join(REPO_ROOT, 'REVIEW.md'), 'utf8');
// Never write Dave's real gate log or paid ledger.
process.env.PRE_PR_GATE_LOG = path.join(makeTempDir('prepr-pa-gatelog-env-'), 'pre-pr-gates.jsonl');
// Never read or write Dave's live decision store: a failing run drops carried rows. A test with its own store sets these again and restores them.
const STORE_DIR = makeTempDir('prepr-pa-store-env-');
process.env.CCV3_DECISIONS_FILE = path.join(STORE_DIR, 'decisions.json');
process.env.CCV3_DECISION_LOG_FILE = path.join(STORE_DIR, 'decision-log.jsonl');
export const tmp = (prefix, file) => path.join(makeTempDir(prefix), file);

// ---------- fixtures (the shapes of pre-pr.cases.mjs, kept local: that file runs its tests on import) ----------

export const ev = (...objs) => `${objs.map((o) => JSON.stringify(o)).join('\n')}\n`;
export const CONTEXT = { type: 'review_context', workingDirectory: '/x', currentBranch: 'feat/x', baseBranch: 'main', expectedDuration: 120 };
export const MAJOR = { type: 'finding', severity: 'major', fileName: 'src/a.ts', startLine: 10, endLine: 12, title: 'Null check missing', comment: 'c', codegenInstructions: 'fix it' };
export const MINOR = { type: 'finding', severity: 'minor', fileName: 'src/b.ts', startLine: 3, endLine: 3, comment: 'rename this' };
export const DONE = { type: 'complete', status: 'review_completed', findings: 2, outcome: 'completed' };
export const USAGE_OK = ev({ type: 'usage', remaining: 5, fullCapacityInMs: 0 });
export const NDJSON_OK = ev(CONTEXT, MAJOR, MINOR, DONE);

export function git(cwd, ...args) {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', windowsHide: true }).trim();
}

export function makeRepo({ files = { 'docs/a.md': 'hello\n' } } = {}) {
  const dir = makeTempDir('prepr-pa-repo-');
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

export const makeGitFn = (root) => (args) => {
  try { return { status: 0, stdout: execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }), stderr: '' }; } catch (e) { return { status: e.status ?? 1, stdout: '', stderr: String(e.stderr ?? '') }; }
};

/** Options of one runCodeRabbit call in a real repo. */
export function crInRepo(repo, runner, extra = {}) {
  return { root: repo.dir, branch: 'feat/x', head: repo.head, base: 'main', now: new Date('2026-10-27T10:00:00Z'), runner, ledgerPath: tmp('prepr-pa-ledger-', 'coderabbit-paid.jsonl'), headGit: makeGitFn(repo.dir), crStore: null, guardPaths: ['src/clean.mjs'], ...extra };
}

export const NO_ENV = ({ gates }) => ({ fail: null, others: [], note: null, blocked: new Set(), gates });
export const SUMMARY_OK = () => ({ result: { step: 'summary', status: 'PASS', detail: 'stub summary', notes: [] }, sha: 'a'.repeat(64), ok: true });
export const okExec = () => () => ({ status: 0, stdout: 'ran\nTests  1 passed (1)\n', stderr: '' });

export async function prePr(repo, extra = {}) {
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
export const crStep = (run) => run.result.results.find((x) => x.step === 'coderabbit');

// ---------- the counter and the partial rows ----------

export const PA_LINES = (n) => Array.from({ length: n }, (_, i) => `line ${i + 1}\n`).join('');
export const paRepo = () => makeRepo({ files: { 'src/a.ts': PA_LINES(20), 'docs/a.md': 'hello\n' } });
export const paCounter = (repo) => crPaths(repo.dir, 'feat/x').counter;
export const paRead = (repo) => JSON.parse(readFileSync(paCounter(repo), 'utf8'));
export function paSeed(repo, runs) {
  mkdirSync(path.dirname(paCounter(repo)), { recursive: true });
  writeFileSync(paCounter(repo), JSON.stringify({ branch: 'feat/x', runs }));
}
export const PA_AT = '2026-10-27T09:00:00Z';
/** A counter row of a failed run: what pre-pr writes today, with no partial field. */
export const paPlain = (head, over = {}) => ({ head, at: PA_AT, outcome: 'failed', complete: false, newCode: true, ...over });
/** A counter row of a partial run, with every field the rule writes. */
export const paPartial = (head, over = {}) => paPlain(head, { partial: true, reviewed: 3, unreviewed: 2, findings: [], ...over });
export const PA_FILLER = paPlain('f'.repeat(40));
/** A complete record with unreviewed files. */
export const paDone = (extra = {}) => ({ ...DONE, outcome: 'completed_with_warnings', unreviewedFileCount: 2, reviewedFiles: ['a', 'b', 'c'], ...extra });
export const paStream = (...objs) => ({ status: 0, stdout: ev(CONTEXT, ...objs), stderr: '' });
export const withUsage = (out) => (o) => (o.args[0] === 'usage' ? { status: 0, stdout: USAGE_OK, stderr: '' } : out);

/** Commits a change to one line of src/a.ts and returns the new head. */
export function paChangeLine(repo, n) {
  const lines = readFileSync(path.join(repo.dir, 'src', 'a.ts'), 'utf8').split('\n');
  lines[n - 1] = `line ${n} CHANGED`;
  writeFileSync(path.join(repo.dir, 'src', 'a.ts'), lines.join('\n'));
  git(repo.dir, 'add', '.');
  git(repo.dir, 'commit', '-q', '-m', `change line ${n}`);
  return git(repo.dir, 'rev-parse', 'HEAD');
}

/** Seeds the counter and calls the step at `head`. Two counted rows: the cap is reached, so no CLI call may happen. */
export async function paAtCap(repo, rows, head) {
  paSeed(repo, rows);
  const calls = [];
  const runner = (o) => { calls.push(o.args[0]); return { status: 0, stdout: o.args[0] === 'usage' ? USAGE_OK : NDJSON_OK, stderr: '' }; };
  const r = await runCodeRabbit(crInRepo(repo, runner, { head }));
  assert.equal(r.skipReason, 'cap', r.detail);
  assert.deepEqual(calls, [], 'the cap spends no run');
  return r;
}
