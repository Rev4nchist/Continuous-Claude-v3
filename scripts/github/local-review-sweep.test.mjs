// Tests for scripts/github/local-review-sweep.mjs (re-live-advisory). Every test names the source change that would break it.
// Run: node --test scripts/github/local-review-sweep.test.mjs
// gh, the agent, the clock, the state folders, the read-audit file and the cache folders are injected or temp. No test starts cursor-agent,
// calls GitHub, fetches, or reads or writes under the real ~/.claude/state. Fixtures are synthetic: made-up PR numbers, heads and findings.
//  T1  live cap          -> count end rows, eval- refs, old rows, other purposes or notStarted runs; check once, not before each run;
//                           forget the retry room (1 + retry_max) or read retry_max from somewhere else than the engine that runs
//  T2  CRITICAL          -> ignore laneState, skip CRITICAL when the check is done, or skip it with no laneState
//  T3  one engineVersion -> compute the version from something other than the engine SHA (the PR head differs from it)
//  T4  path F            -> import the checkout's engine instead of the copy, drop LOCAL_REVIEW_PINNED, mislabel a frozen run
//  T5  copy kept intact  -> check the copy once per sweep, count a run whose copy failed to extract or went away
//  T6  earlier heads     -> run the PR's last head, set evalRun, keep the body, run a minor-only head, key "already run" wrongly,
//                           pick a PR among several candidates, skip the branch filter or the branch fallback
//  T7  pairs             -> rewrite an existing pair, copy a .failed.txt, keep a head with no PR or an unknown sha
//  T8  read audit        -> skip the audit, count a void run, keep going after a void
//  T9  order and share   -> run MID before HIGH, ignore --band-counts, run LOW, ignore --max-runs
//  T10 facts             -> pass facts to a PR with no worktree, or facts of another head
//  T11 per-branch cap    -> stop the sweep at the engine's per-branch refusal
//  T12 CLI               -> run, resolve or fetch in --dry-run, accept an unknown flag or another repo, report the wrong mode
//  T13 real engine       -> the call does not fit the real reviewHead; an unpinned run gets the frozen label or counts
//  T14 failed run        -> skip the audit of a failed run that left a stream, count it, or exit 0 after it
//  T15 engine refusal    -> exit 0 after a refusal, or keep going after a pin refusal
//  T16 engine cap        -> treat the engine's own cap as a per-branch skip
//  E   counted           -> count a pinned run without the frozen engineVersion (T4b, T4c), or an unpinned run (T13)
//  Exit codes: 0 T2 and most, 1 T5 T14 T15, 2 T12b, 3 T1 T16, 4 T8 T8b
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BAND_SET_FILES, REVIEWER_SET_FILES, bandVersion, computeVersions as realComputeVersions } from '../eval/review-eval/engine-version.mjs';
import { readLines } from '../eval/review-eval/read-audit.mjs';
import { countRuns, readLedger } from './cursor-review.mjs';
import { checkPin, pinEngine } from './local-review.mjs';
import { writeRecord } from './local-review/record.mjs';
import { engineEvidence, readEngineInput } from './review-status.mjs';
import {
  DEFAULT_BAND_COUNTS, FROZEN_LABEL, REHEARSAL_LABEL, SWEEP_EXIT, WEEKLY_LIVE_CAP, liveStarts, main, parseArgs, parseWorktrees, planOrder, proveCopy, sweepVersions,
} from './local-review-sweep.mjs';
import { parseAgentStream } from './pre-pr.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const REAL_CONFIG = path.join(REPO_ROOT, 'review-router.config.json');
const NOW = Date.parse('2026-11-12T12:00:00.000Z');
const DAY = 86_400_000;
const BASE = 'b'.repeat(40);
const MB = 'c'.repeat(40);
const H = (n) => String(n).repeat(40).slice(0, 40);
const FENCE = '`'.repeat(3);

const madeDirs = [];
const tmp = (label) => { const d = mkdtempSync(path.join(os.tmpdir(), `lrs-test-${label}-`)); madeDirs.push(d); return d; };
after(() => { for (const d of madeDirs) rmSync(d, { recursive: true, force: true }); });
const put = (dir, rel, text) => { const f = path.join(dir, rel); mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, text); return f; };
const jsonl = (file) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });

// ---------- a stub engine module: the same text runs in-test and from a pinned copy ----------
// resolveTarget and reviewHead log each call on globalThis. reviewHead appends a real start row to the temp Cursor ledger (as reserveRun does),
// then answers by the PR's fakeResult: a record with a clean or void stream, a failed record with or without a stream, a cap, a refusal.
const STUB_SRC = (marker) => String.raw`import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
export const MARKER = ${JSON.stringify(marker)};
const slug = (b) => String(b).replace(/[^A-Za-z0-9._-]/g, '-');
export async function resolveTarget({ pr, gh, repo }) {
  (globalThis.__sweepStubResolve ??= []).push(pr);
  const pull = await gh(['api', 'repos/' + repo + '/pulls/' + pr]);
  return { pr, head: pull.head.sha, pullBaseSha: pull.base.sha, mergeBase: pull.base.sha, pull, branch: pull.head.ref, files: [{ filename: 'f.mjs', band: pull.fakeBand }] };
}
export function routeBand({ files }) {
  const band = files[0] && files[0].band ? files[0].band : 'MID';
  return { band, detail: { band }, model: band === 'LOW' ? null : 'grok-4.7-high', escalate: [] };
}
function stream(tree, outside) {
  const p = outside ? 'C:\\work\\primary\\scripts\\eval\\review-eval\\linktype-labels.json' : tree + '\\src\\app.mjs';
  const res = { result: { success: { content: 'x', path: p, relatedCursorRulePaths: [], relatedCursorRules: [] } } };
  const body = (done) => ({ readToolCall: { args: { path: p }, ...(done ? res : {}) }, hookAdditionalContexts: [], toolCallId: 'c1' });
  const call = (sub, done) => ({ type: 'tool_call', subtype: sub, call_id: 'c1', tool_call: body(done) });
  const init = { type: 'system', subtype: 'init', cwd: tree, model: 'Grok 4.7 256K High', session_id: 's' };
  const ev = [init, call('started', false), call('completed', true), { type: 'result', subtype: 'success', is_error: false, result: 'done', session_id: 's' }];
  return ev.map((e) => JSON.stringify(e)).join('\n') + '\n';
}
// Answers the engine gives BEFORE any ledger start (local-review.mjs: skips, refusals, reserveRun refusals, a busy slot): no start row.
const BEFORE_START = {
  'ref-cap': { exit: 3, reason: 'ref-cap reached (8)' },
  cap: { exit: 3, reason: 'cap reached (240)' },
  'sweep-ceiling': { exit: 3, reason: 'sweep-ceiling reached (50)' },
  'ledger-exit1': { exit: 1, reason: 'ledger-unreadable: no sweep start without the counts (EISDIR)' },
  'ledger-exit3': { exit: 3, reason: 'ledger-unreadable: no sweep start without the counts (EISDIR)' },
  refused:{ exit: 2, reason: 'branch name "x" collides with the engine folder' },
  'refused-pin': { exit: 2, reason: 'not started from a pinned engine copy: run without LOCAL_REVIEW_PINNED so the engine pins itself' },
  skip: { exit: 0, skipReason: 'range done: a complete record exists at this head' },
};
// Answers that can follow a reserved start: a start row is written first.
const AFTER_START = { empty: { exit: 0 }, 'no-record': { exit: 1, reason: 'record write failed: planted' } };
export async function reviewHead(opts, deps) {
  const calls = (globalThis.__sweepStubCalls ??= []);
  const pull = await deps.gh(['api', 'repos/' + opts.repo + '/pulls/' + opts.pr]);
  const pinned = deps.env && deps.env.LOCAL_REVIEW_PINNED ? deps.env.LOCAL_REVIEW_PINNED : null;
  calls.push({ marker: MARKER, url: import.meta.url, pinned, opts, pullHead: pull.head.sha, stateRoot: deps.stateRoot, cursorLedger: deps.cursorLedger });
  if (BEFORE_START[pull.fakeResult]) return { recordPath: null, skipReason: null, ...BEFORE_START[pull.fakeResult] };
  const runId = 'stub-' + calls.length + '-' + opts.pr;
  mkdirSync(path.dirname(deps.cursorLedger), { recursive: true });
  const start = { ts: new Date(deps.now()).toISOString(), phase: 'start', id: runId, ref: 'branch-' + slug(pull.head.ref), purpose: 'review' };
  appendFileSync(deps.cursorLedger, JSON.stringify(start) + '\n');
  if (deps.onRun) deps.onRun(opts, pull);
  if (pull.fakeResult === 'throw') throw new Error('planted engine crash');
  if (AFTER_START[pull.fakeResult]) return { recordPath: null, skipReason: null, ...AFTER_START[pull.fakeResult] };
  const dir = path.join(deps.stateRoot, slug(pull.head.ref), pull.head.sha);
  mkdirSync(dir, { recursive: true });
  const recordPath = path.join(dir, runId + '.json');
  const failed = String(pull.fakeResult || '').startsWith('failed');
  const record = {
    schema: 1, runId, pr: opts.pr, branch: pull.head.ref, head: pull.head.sha, band: { band: pull.fakeBand || 'MID' }, status: failed ? 'failed' : 'ok',
    coverage: { complete: !failed }, bodyMode: opts.withholdBody ? 'withheld' : 'full', engineSha: pinned, marker: MARKER,
  };
  writeFileSync(recordPath, JSON.stringify(record));
  if (pull.fakeResult !== 'failed') {
    const tree = path.join(deps.tmpRoot, 'cursor-review-' + runId, 'tree');
    writeFileSync(recordPath.replace(/\.json$/, '.stream.jsonl.gz'), gzipSync(stream(tree, pull.fakeResult === 'void')));
  }
  if (failed) return { exit: 1, recordPath, skipReason: null, runId, status: 'failed', reason: 'the agent exited with status 1: planted' };
  return { exit: 0, recordPath, skipReason: null, runId, status: 'ok' };
}
`;
const STUB_DIR = tmp('stub');
const STUB_URL = pathToFileURL(put(STUB_DIR, 'local-review.mjs', STUB_SRC('in-test'))).href;
const stubCalls = () => globalThis.__sweepStubCalls ?? [];
const resolveCalls = () => globalThis.__sweepStubResolve ?? [];
const resetStub = () => { globalThis.__sweepStubCalls = []; globalThis.__sweepStubResolve = []; };

// ---------- fakes ----------

function pullOf(number, { band = 'MID', head = H(number), ref = `feat/pr-${number}`, draft = false, result, state = 'open' } = {}) {
  return {
    number, state, draft, title: `PR ${number}`, body: 'body', user: { login: 'dave' }, labels: [], head: { sha: head, ref }, base: { sha: BASE, ref: 'main' },
    fakeBand: band, fakeResult: result,
  };
}

function fakeGh(w) {
  return async (args) => {
    w.ghCalls.push(args);
    const url = String(args[1]);
    const find = (n) => structuredClone(w.pulls.find((p) => p.number === n));
    let m = /^repos\/[^/]+\/[^/?]+\/pulls\?state=open&per_page=100&page=(\d+)$/.exec(url);
    if (m) return Number(m[1]) === 1 ? w.pulls.map((p) => structuredClone(p)) : [];
    m = /^repos\/[^/]+\/[^/?]+\/pulls\?state=all&head=([^&]+)&per_page=100&page=1$/.exec(url);
    if (m) { const branch = decodeURIComponent(m[1]).split(':')[1]; return w.pulls.filter((p) => p.head.ref === branch).map((p) => structuredClone(p)); }
    m = /^repos\/[^/]+\/[^/]+\/pulls\/(\d+)$/.exec(url);
    if (m) { const p = find(Number(m[1])); if (!p) throw new Error('HTTP 404'); return p; }
    m = /^repos\/[^/]+\/[^/]+\/commits\/([0-9a-f]{40})\/pulls\?per_page=100&page=1$/.exec(url);
    if (m) return (w.commitPulls[m[1]] ?? []).map(find);
    throw new Error(`unscripted gh ${url}`);
  };
}

/** The repo git: worktree list, short sha lookup, HEAD, cat-file -e (fails for w.missing), and an empty ls-tree (the symlink check passes). */
function fakeRepoGit(w) {
  return (args) => {
    w.repoGitCalls.push(args);
    const [a, b] = args;
    if (a === 'worktree') return ok(w.worktrees);
    if (a === 'rev-parse' && args.includes('HEAD')) return ok(`${w.headSha}\n`);
    if (a === 'rev-parse') { const full = w.shas[String(args.at(-1)).replace('^{commit}', '')]; return full ? ok(`${full}\n`) : { status: 1, stdout: '', stderr: '' }; }
    if (a === 'cat-file' && b === '-e') return w.missing.has(String(args[2]).replace('^{commit}', '')) ? { status: 1, stdout: '', stderr: '' } : ok();
    if (a === 'ls-tree') return ok('');
    return { status: 1, stdout: '', stderr: `unscripted git ${args.join(' ')}` };
  };
}

const fakeVersions = ({ sha }) => ({ engineVersion: `ev-${sha.slice(0, 6)}`, bandVersion: `bv-${sha.slice(0, 6)}` });

/** The config the sweep itself reads (deps.root): a sweep refuses to run without local_review.sweep_ceiling. */
const rootConfig = (dir, localReview = { sweep_ceiling: 50 }) => put(dir, 'review-router.config.json', `${JSON.stringify({ local_review: localReview, matrix: {} })}\n`);

function world(over = {}) {
  const T = tmp('w');
  const w = {
    T, root: path.join(T, 'root'), stateRoot: path.join(T, 'state', 'local-review'), cursorLedger: path.join(T, 'state', 'cursor-review-ledger.jsonl'),
    tmpRoot: path.join(T, 'tmp'), auditState: path.join(T, 'state', 'review-engine', 'read-audit.jsonl'), cliDir: path.join(T, 'cli'),
    pulls: [], commitPulls: {}, shas: {}, worktrees: '', headSha: H('f'), missing: new Set(), ghCalls: [], repoGitCalls: [], logs: [], out: [], ...over,
  };
  for (const d of [w.root, w.tmpRoot, w.cliDir]) mkdirSync(d, { recursive: true });
  rootConfig(w.root);
  resetStub();
  return w;
}

function deps(w, over = {}) {
  return {
    root: w.root, gh: fakeGh(w), git: fakeRepoGit(w), stateRoot: w.stateRoot, cursorLedger: w.cursorLedger, tmpRoot: w.tmpRoot, auditStatePath: w.auditState,
    env: { PATH: 'x' }, now: () => NOW, importEngine: () => import(STUB_URL), laneState: () => ({ criticalModelCheckDone: true }), computeVersions: fakeVersions,
    log: (s) => w.logs.push(String(s)), out: (s) => w.out.push(String(s)), runAgent: async () => { throw new Error('no agent in tests'); }, agent: { cmd: 'fake-agent' },
    ...over,
  };
}

const sweep = (w, argv = [], over = {}) => main(['--cli-dir', w.cliDir, '--json', ...argv], deps(w, over));
const reportOf = (w) => JSON.parse(w.out.at(-1));
const listFile = (w) => path.join(w.stateRoot, 'cli-pairs', 'sweep-runs.jsonl');
const seedList = (w, rows) => { mkdirSync(path.dirname(listFile(w)), { recursive: true }); for (const r of rows) appendFileSync(listFile(w), `${JSON.stringify(r)}\n`); };

/** A synthetic CodeRabbit CLI agent stream in the event shape of pre-pr.cases.mjs (review_context, finding, complete). */
const cliStream = (severities) => `${[
  JSON.stringify({ type: 'review_context', workingDirectory: '/x', currentBranch: 'feat/x', baseBranch: 'main' }),
  ...severities.map((s, i) => JSON.stringify({ type: 'finding', severity: s, fileName: `src/f${i}.mjs`, startLine: i + 1, endLine: i + 1, title: `made-up ${s} finding ${i}` })),
  JSON.stringify({ type: 'complete', status: 'review_completed', findings: severities.length, outcome: 'completed' }),
].join('\n')}\n`;

function seedLedger(w, rows) {
  mkdirSync(path.dirname(w.cursorLedger), { recursive: true });
  for (const r of rows) appendFileSync(w.cursorLedger, `${JSON.stringify(r)}\n`);
}
const liveRow = (i, over = {}) => ({ ts: new Date(NOW - 3600_000).toISOString(), phase: 'start', id: `live-${i}`, ref: 'branch-feat-x', purpose: 'review', ...over });
const noiseRows = () => [
  ...Array.from({ length: 5 }, (_, i) => liveRow(`e${i}`, { ref: `eval-7-${i}` })),
  ...Array.from({ length: 5 }, (_, i) => liveRow(`o${i}`, { ts: new Date(NOW - 8 * DAY).toISOString() })),
  ...Array.from({ length: 5 }, (_, i) => liveRow(`b${i}`, { purpose: 'bench' })),
  ...Array.from({ length: 5 }, (_, i) => ({ ts: new Date(NOW - 60_000).toISOString(), phase: 'end', id: `end-only-${i}`, ref: 'branch-feat-x', purpose: 'review' })),
  liveRow('ns'), { ts: new Date(NOW - 60_000).toISOString(), phase: 'end', id: 'live-ns', notStarted: true, purpose: 'review', ref: 'branch-feat-x' },
];
const seedLive = (w, n) => seedLedger(w, [...noiseRows(), ...Array.from({ length: n }, (_, i) => liveRow(i))]);

// ---------- T1 live cap ----------

test('T1 the ceiling is checked before EACH run with room for 1 + retry_max: 48 live starts allow one run, its start row fills the room, and the sweep stops', async () => {
  // Breaks when: the cap is checked once per sweep, the retry room is left out, or liveStarts counts a row that is not a live review start.
  const w = world({ pulls: [pullOf(1), pullOf(2)] });
  seedLive(w, 48);
  assert.equal(await sweep(w), SWEEP_EXIT.CAP);
  assert.equal(stubCalls().length, 1);
  const r = reportOf(w);
  assert.equal(r.stopped, 'live-cap');
  assert.deepEqual(r.ledger, { liveStarts: 49, cap: WEEKLY_LIVE_CAP, retryMax: 1, overCap: false });
});

test('T1b liveStarts skips eval refs, old rows, other purposes, end rows and notStarted runs; 49 live starts refuse the first run (49 + 1 + 1 > 50)', async () => {
  // Breaks when: liveStarts counts a row that is not a live start, or the check uses ">= cap" on the count alone.
  const w = world({ pulls: [pullOf(1)] });
  seedLive(w, 49);
  assert.equal(liveStarts(jsonl(w.cursorLedger), NOW), 49);
  assert.equal(await sweep(w), SWEEP_EXIT.CAP);
  assert.equal(stubCalls().length, 0);
});

test('T1e a ledger line that cannot be read counts as a live start: 47 starts and 2 damaged lines refuse the run (49 + 1 + 1 > 50)', async () => {
  // Breaks when: the cap check reads only the lines that parse (a damaged line can be a start row, so the check must err toward refusing).
  const w = world({ pulls: [pullOf(1)] });
  seedLive(w, 47);
  appendFileSync(w.cursorLedger, '{"ts":"2026-11-1\n[1,2]\n');
  assert.equal(await sweep(w), SWEEP_EXIT.CAP, w.logs.join('\n'));
  assert.equal(stubCalls().length, 0);
  assert.deepEqual(reportOf(w).ledger, { liveStarts: 49, cap: WEEKLY_LIVE_CAP, retryMax: 1, overCap: false, damaged: 2 });
});

test('T1c local_review.weekly_live_cap in the root config replaces the constant; a count above the cap sets overCap', async () => {
  // Breaks when: the sweep ignores the config key a later lane adds, or does not report a count over the cap.
  const w = world({ pulls: [pullOf(1)] });
  rootConfig(w.root, { sweep_ceiling: 50, weekly_live_cap: 3 });
  seedLedger(w, Array.from({ length: 4 }, (_, i) => liveRow(i)));
  assert.equal(await sweep(w), SWEEP_EXIT.CAP);
  assert.equal(stubCalls().length, 0);
  assert.deepEqual(reportOf(w).ledger, { liveStarts: 4, cap: 3, retryMax: 1, overCap: true });
});

// ---------- T2 CRITICAL ----------

test('T2 a CRITICAL PR is skipped and counted while laneState says the model check is open, and runs when it is done', async () => {
  // Breaks when: laneState is not read, or CRITICAL is skipped although the check is done.
  const open = world({ pulls: [pullOf(5, { band: 'CRITICAL' })] });
  assert.equal(await sweep(open, [], { laneState: () => ({ criticalModelCheckDone: false }) }), SWEEP_EXIT.OK);
  assert.equal(stubCalls().length, 0);
  assert.equal(reportOf(open).skipped.critical, 1);
  const done = world({ pulls: [pullOf(5, { band: 'CRITICAL' })] });
  assert.equal(await sweep(done, [], { laneState: () => ({ criticalModelCheckDone: true }) }), SWEEP_EXIT.OK);
  assert.equal(stubCalls().length, 1);
  assert.equal(reportOf(done).skipped.critical, 0);
});

test('T2b with no laneState (the command line) skipCritical is false: a CRITICAL PR runs', async () => {
  // Breaks when: the default holds CRITICAL back, so a command-line sweep can never run one.
  const w = world({ pulls: [pullOf(5, { band: 'CRITICAL' })] });
  assert.equal(await sweep(w, [], { laneState: undefined }), SWEEP_EXIT.OK, w.logs.join('\n'));
  assert.equal(stubCalls().length, 1);
});

// ---------- a temp repo whose engine file is the stub (path F) ----------

function realGit(dir) {
  return (args, { input, env } = {}) => {
    const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'core.autocrlf=false', ...args], {
      cwd: dir, input, encoding: 'utf8', windowsHide: true, env: env ? { ...process.env, ...env } : process.env,
    });
    return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  };
}
const gitOk = (git, ...args) => { const r = git(args); assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };

/** A temp repo with the whole freeze set; each commit's engine file is the stub module with its own marker (so each commit has its own versions). */
function engineRepo({ localReview = {} } = {}) {
  const dir = tmp('repo');
  const git = realGit(dir);
  gitOk(git, 'init', '-q', '-b', 'main');
  const commit = (marker) => {
    for (const f of REVIEWER_SET_FILES) put(dir, f, f === 'scripts/github/local-review.mjs' ? STUB_SRC(marker) : `// ${f} ${marker}\n`);
    put(dir, 'scripts/github/local-review/prompt.mjs', 'export const PROMPT_VERSION = 1;\n');
    for (const f of BAND_SET_FILES) put(dir, f, f === 'scripts/github/review-router.mjs' ? '// band rules\n' : `// ${f}\n`);
    put(dir, 'review-router.config.json', `${JSON.stringify({ local_review: localReview, matrix: {} })}\n`);
    put(dir, 'docs/outside.md', 'not part of the copy\n');
    gitOk(git, 'add', '-A');
    gitOk(git, 'commit', '-q', '-m', marker);
    const sha = gitOk(git, 'rev-parse', 'HEAD');
    // The committed (so pinned) config has no sweep_ceiling. The uncommitted one is the config the sweep itself reads (its root).
    rootConfig(dir, { sweep_ceiling: 50, ...localReview });
    return sha;
  };
  return { dir, git, commit };
}

/** A PR-head commit first, then the engine commit: the PR head differs from the engine SHA and from HEAD, and has other versions. */
function repoWithHeads(opts) {
  const repo = engineRepo(opts);
  const prHead = repo.commit('pr-head');
  const sha = repo.commit('engine');
  return { repo, prHead, sha };
}

function pinnedWorld(repo, pulls) {
  const w = world({ pulls });
  return { w, over: { git: repo.git, root: repo.dir, importEngine: (u) => import(u), computeVersions: undefined } };
}

// ---------- T3 one engineVersion ----------

test('T3 two runs on one engine SHA give two list lines with the engine SHA versions, not the PR head versions', async () => {
  // Breaks when: the version is computed from anything but the engine SHA that ran (for example the PR head).
  const { repo, prHead, sha } = repoWithHeads();
  const { w, over } = pinnedWorld(repo, [pullOf(1, { band: 'HIGH', head: prHead }), pullOf(2, { band: 'HIGH', head: prHead, ref: 'feat/other' })]);
  assert.equal(await sweep(w, ['--engine-sha', sha], over), SWEEP_EXIT.OK, w.logs.join('\n'));
  const rows = jsonl(listFile(w));
  assert.equal(rows.length, 2);
  const want = sweepVersions({ sha, root: repo.dir, git: repo.git });
  const atHead = sweepVersions({ sha: prHead, root: repo.dir, git: repo.git });
  assert.notEqual(want.engineVersion, atHead.engineVersion);
  for (const r of rows) {
    assert.equal(r.engineVersion, want.engineVersion);
    assert.equal(r.bandVersion, want.bandVersion);
  }
});

// ---------- T4 path F ----------

test('T4 --engine-sha extracts the engine into <records>/engine/<sha>/, imports it from there with LOCAL_REVIEW_PINNED, and the real checkPin accepts that path', async () => {
  // Breaks when: the sweep imports the checkout's engine, does not set LOCAL_REVIEW_PINNED, extracts elsewhere, or tags the line unpinned.
  const { repo, prHead, sha } = repoWithHeads();
  const { w, over } = pinnedWorld(repo, [pullOf(4, { band: 'HIGH', head: prHead })]);
  assert.equal(await sweep(w, ['--engine-sha', sha, '--frozen-sha', sha], over), SWEEP_EXIT.OK, w.logs.join('\n'));
  const copy = path.join(w.stateRoot, 'engine', sha);
  assert.ok(existsSync(path.join(copy, 'scripts', 'github', 'local-review.mjs')));
  assert.ok(existsSync(path.join(copy, 'review-router.config.json')));
  assert.equal(existsSync(path.join(copy, 'docs')), false);
  const [call] = stubCalls();
  assert.equal(call.marker, 'engine');
  assert.equal(path.resolve(fileURLToPath(call.url)), path.resolve(copy, 'scripts', 'github', 'local-review.mjs'));
  assert.equal(call.pinned, sha);
  assert.equal(call.opts.engineHere, undefined);
  const pin = checkPin({ env: { LOCAL_REVIEW_PINNED: sha }, selfPath: fileURLToPath(call.url), engineRoot: path.join(w.stateRoot, 'engine') });
  assert.deepEqual(pin, { ok: true, pinned: true, engineSha: sha });
  const [row] = jsonl(listFile(w));
  assert.equal(row.pinned, true);
  assert.equal(row.engineSha, sha);
  assert.equal(row.head, prHead);
  assert.equal(row.engineVersion, sweepVersions({ sha, root: repo.dir, git: repo.git }).engineVersion);
  assert.equal(row.label, FROZEN_LABEL);
  assert.equal(row.counted, true);
  assert.equal(row.kind, 'open-head');
  assert.equal(reportOf(w).mode, 'pinned');
  // F2: the line keeps what the label was tested against, so a later gate can check it against decisions.md.
  assert.equal(row.frozenSha, sha);
  assert.equal(row.frozenEngineVersion, sweepVersions({ sha, root: repo.dir, git: repo.git }).engineVersion);
});

// ---------- review-record-checks: the pinned start mark comes first ----------

const startsFile = (w) => path.join(w.stateRoot, 'cli-pairs', 'sweep-starts.jsonl');

test('T4d a sweep killed after the engine wrote its record and before the finish line leaves the pinned start mark on disk', async () => {
  // Breaks when: the mark is written only after the run (a kill then leaves a pinned-copy record that READY cannot tell from a live one).
  const { repo, prHead, sha } = repoWithHeads();
  const { w, over } = pinnedWorld(repo, [pullOf(9, { band: 'HIGH', head: prHead, ref: 'feat/pr-9' })]);
  const killed = await sweep(w, ['--engine-sha', sha], { ...over, audit: () => { throw new Error('planted kill'); } }).then(() => null, (err) => err);
  assert.ok(killed === null || /planted kill/.test(killed.message), String(killed));
  const dir = path.join(w.stateRoot, 'feat-pr-9', prHead);
  assert.equal(readdirSync(dir).filter((n) => n.endsWith('.json')).length, 1, 'the engine wrote its record before the kill');
  assert.equal(jsonl(listFile(w)).length, 0, 'no finish line: the sweep died first');
  const marks = jsonl(startsFile(w));
  assert.equal(marks.length, 1, 'the start mark is on disk');
  assert.equal(marks[0].pinned, true);
  assert.equal(marks[0].head, prHead);
  assert.equal(marks[0].engineSha, sha);
  assert.equal(marks[0].pr, 9);
});

test('T4e a pinned run writes its start mark BEFORE the engine call, with the sweep list untouched; an unpinned run writes none', async () => {
  // Breaks when: the mark is written after callEngine, goes into sweep-runs.jsonl (alreadyRun would read it as a failed line), or an unpinned run marks its head.
  const { repo, prHead, sha } = repoWithHeads();
  const { w, over } = pinnedWorld(repo, [pullOf(8, { band: 'HIGH', head: prHead, ref: 'feat/pr-8' })]);
  let marksSeenByEngine = null;
  const seen = { ...over, importEngine: async (u) => { const m = await import(u); return { ...m, reviewHead: async (o, d) => { marksSeenByEngine = jsonl(startsFile(w)).length; return m.reviewHead(o, d); } }; } };
  assert.equal(await sweep(w, ['--engine-sha', sha], seen), SWEEP_EXIT.OK, w.logs.join('\n'));
  assert.equal(marksSeenByEngine, 1, 'the mark was on disk when the engine started');
  const rows = jsonl(listFile(w));
  assert.equal(rows.length, 1, 'sweep-runs.jsonl keeps one finish line per run');
  assert.ok(rows.every((r) => typeof r.runId === 'string'));
  const plain = world({ pulls: [pullOf(5, { band: 'HIGH' })] });
  assert.equal(await sweep(plain), SWEEP_EXIT.OK, plain.logs.join('\n'));
  assert.equal(jsonl(startsFile(plain)).length, 0, 'an unpinned run writes no start mark');
});

test('T4f a start mark that cannot be written stops the run before the engine call: no engine call, a logged line, the sweep fails', async () => {
  // Breaks when: a failed mark write is ignored and the pinned engine runs without its mark.
  const { repo, prHead, sha } = repoWithHeads();
  const { w, over } = pinnedWorld(repo, [pullOf(7, { band: 'HIGH', head: prHead, ref: 'feat/pr-7' })]);
  const real = appendFileSync;
  const exit = await sweep(w, ['--engine-sha', sha], { ...over, appendFile: (f, text) => { if (String(f).endsWith('sweep-starts.jsonl')) throw new Error('planted disk full'); return real(f, text); } });
  assert.notEqual(exit, SWEEP_EXIT.OK);
  assert.equal(stubCalls().length, 0, 'the engine was not called');
  assert.ok(w.logs.some((l) => /start mark/.test(l) && /planted disk full/.test(l)), w.logs.join('\n'));
});

test('T4b a --frozen-sha whose engineVersion differs gives the rehearsal label', async () => {
  // Breaks when: the label ignores --frozen-sha, or compares SHAs instead of engineVersions.
  const { repo, prHead, sha } = repoWithHeads();
  const { w, over } = pinnedWorld(repo, [pullOf(4, { band: 'HIGH', head: prHead })]);
  assert.equal(await sweep(w, ['--engine-sha', sha, '--frozen-sha', prHead], over), SWEEP_EXIT.OK, w.logs.join('\n'));
  const [row] = jsonl(listFile(w));
  assert.equal(row.label, REHEARSAL_LABEL);
  assert.equal(row.pinned, true);
  assert.equal(row.counted, false);
  assert.match(row.reason, /frozen/);
});

test('T4c a pinned run with no --frozen-sha is rehearsal and not counted (counted needs the frozen engineVersion)', async () => {
  // Breaks when: counted leaves out the frozen-version condition.
  const { repo, prHead, sha } = repoWithHeads();
  const { w, over } = pinnedWorld(repo, [pullOf(4, { band: 'HIGH', head: prHead })]);
  assert.equal(await sweep(w, ['--engine-sha', sha], over), SWEEP_EXIT.OK, w.logs.join('\n'));
  const [row] = jsonl(listFile(w));
  assert.equal(row.audit, 'pass');
  assert.equal(row.label, REHEARSAL_LABEL);
  assert.equal(row.counted, false);
  assert.match(row.reason, /frozen/);
  assert.equal(row.frozenSha, null, 'F2: no --frozen-sha, nothing to test against');
  assert.equal(row.frozenEngineVersion, null);
});

test('T1d retry_max comes from the config of the engine that runs: retry_max 0 leaves room for a run at 49 live starts', async () => {
  // Breaks when: the retry room is read from the root config or fixed at the default.
  const { repo, prHead, sha } = repoWithHeads({ localReview: { retry_max: 0 } });
  const { w, over } = pinnedWorld(repo, [pullOf(1, { band: 'HIGH', head: prHead })]);
  seedLive(w, 49);
  assert.equal(await sweep(w, ['--engine-sha', sha], over), SWEEP_EXIT.OK, w.logs.join('\n'));
  assert.equal(stubCalls().length, 1);
  assert.equal(reportOf(w).ledger.retryMax, 0);
});

// ---------- T5 copy intact ----------

test('T5 a copy that is gone before a run is extracted again; a failed extraction gives one error line and no list line', async () => {
  // Breaks when: the sweep trusts a copy it checked once, or writes a list line for a run that never had an engine.
  const { repo, prHead, sha } = repoWithHeads();
  // Each sweep gets its own open head: a head with an ok line for this engine does not run again (F7).
  const laterHead = repo.commit('later-head');
  const { w, over } = pinnedWorld(repo, [pullOf(1, { band: 'HIGH', head: prHead })]);
  const copy = path.join(w.stateRoot, 'engine', sha);
  assert.equal(await sweep(w, ['--engine-sha', sha], over), SWEEP_EXIT.OK, w.logs.join('\n'));
  rmSync(copy, { recursive: true, force: true });
  w.pulls = [pullOf(2, { band: 'HIGH', head: sha, ref: 'feat/two' })];
  assert.equal(await sweep(w, ['--engine-sha', sha], over), SWEEP_EXIT.OK, w.logs.join('\n'));
  assert.ok(existsSync(path.join(copy, 'scripts', 'github', 'local-review.mjs')), 'extracted again');
  assert.equal(jsonl(listFile(w)).length, 2);
  rmSync(copy, { recursive: true, force: true });
  w.pulls = [pullOf(3, { band: 'HIGH', head: laterHead, ref: 'feat/three' })];
  const failing = (args, o) => (args[0] === 'read-tree' ? { status: 128, stdout: '', stderr: 'fatal: planted' } : repo.git(args, o));
  w.logs.length = 0;
  assert.equal(await sweep(w, ['--engine-sha', sha], { ...over, git: failing }), SWEEP_EXIT.FAILED);
  assert.equal(jsonl(listFile(w)).length, 2, 'no list line for the run without an engine');
  assert.equal(w.logs.filter((l) => /engine copy/.test(l)).length, 1, w.logs.join('\n'));
});

test('T5b a copy that goes away during a run: one error line, the pinned line is not counted; the next run of the same sweep gets the copy back', async () => {
  // Breaks when: the sweep counts a run whose engine copy vanished, drops the pinned tag, or checks the copy once per sweep instead of per run.
  const { repo, prHead, sha } = repoWithHeads();
  const { w, over } = pinnedWorld(repo, [pullOf(1, { band: 'HIGH', head: prHead }), pullOf(2, { band: 'HIGH', head: prHead, ref: 'feat/two' })]);
  const copy = path.join(w.stateRoot, 'engine', sha);
  let first = true;
  const onRun = () => { if (first) rmSync(copy, { recursive: true, force: true }); first = false; };
  assert.equal(await sweep(w, ['--engine-sha', sha, '--frozen-sha', sha], { ...over, engineDeps: { onRun } }), SWEEP_EXIT.FAILED);
  const [one, two] = jsonl(listFile(w));
  assert.equal(one.pinned, true);
  assert.equal(one.counted, false);
  assert.match(one.reason, /engine copy/);
  assert.equal(one.copyGone, true, 'the line says the copy went away, so a later sweep gives this head one more try');
  assert.equal(two.copyGone, undefined);
  assert.equal(two.pinned, true);
  assert.equal(two.counted, true, 'the copy was extracted again before the second run');
  assert.ok(existsSync(path.join(copy, 'scripts', 'github', 'local-review.mjs')));
  assert.equal(w.logs.filter((l) => /engine copy/.test(l)).length, 1, w.logs.join('\n'));
});

// ---------- T6 earlier heads ----------

test('T6 a saved CLI output with a Major runs the engine on that earlier head: patched gh head, body withheld, no evalRun', async () => {
  // Breaks when: the run reviews the PR's last head, sets evalRun (its own cap ref), or keeps the PR body.
  const early = H('e');
  const w = world({ pulls: [pullOf(7, { band: 'HIGH' })], shas: { eeeeeee: early, '1234567': H('d') }, commitPulls: { [early]: [7], [H('d')]: [7] } });
  const majorText = cliStream(['major', 'minor']);
  assert.equal(parseAgentStream(majorText).bySeverity.major, 1, 'the real parser reads the synthetic stream as a Major');
  put(w.cliDir, '2026-11-10-pre-pr-cr-eeeeeee.txt', majorText);
  const minorText = cliStream(['minor', 'trivial']);
  assert.equal(parseAgentStream(minorText).bySeverity.major, undefined);
  put(w.cliDir, '2026-11-10-pre-pr-cr-1234567.txt', minorText);
  assert.equal(await sweep(w), SWEEP_EXIT.OK, w.logs.join('\n'));
  const calls = stubCalls();
  assert.equal(calls.length, 2, 'the open head and the one Major head');
  const earlier = calls.find((c) => c.pullHead === early);
  assert.ok(earlier, 'the engine saw the earlier head in the gh answer');
  assert.equal(earlier.opts.withholdBody, true);
  assert.equal(earlier.opts.evalRun, undefined);
  assert.equal(earlier.opts.pr, 7);
  assert.ok(!calls.some((c) => c.pullHead === H('d')), 'a minor-only head gives no run');
  const rows = jsonl(listFile(w));
  const row = rows.find((r) => r.head === early);
  assert.equal(row.kind, 'earlier-head');
  assert.equal(row.bodyMode, 'withheld');
  assert.equal(rows.find((r) => r.head === H(7)).kind, 'open-head');
  assert.equal(rows.find((r) => r.head === H(7)).bodyMode, 'full');
  const cli = reportOf(w).window.cli;
  assert.equal(cli.majorHeads, 1);
  assert.equal(cli.majorWithRecord, 1);
  assert.equal(cli.majorShare, 1);
  assert.deepEqual(cli.byBand, { HIGH: { cliHeads: 2, withRecord: 1, share: 0.5 } });
});

/** An unpinned world with one Major CLI head (H('e')) of PR 7, and list lines seeded for that head. */
function earlierWorld(seed) {
  const early = H('e');
  const w = world({ pulls: [pullOf(7, { band: 'HIGH' })], shas: { eeeeeee: early }, commitPulls: { [early]: [7] } });
  put(w.cliDir, '2026-11-10-pre-pr-cr-eeeeeee.txt', cliStream(['critical']));
  const ts = new Date(NOW - DAY).toISOString();
  seedList(w, seed.map((r, i) => ({ v: 1, ts, runId: `seed-${i}-${r.status}-${r.audit}`, pr: 7, head: early, engineSha: null, kind: 'earlier-head', ...r })));
  return { w, early, earlyRuns: () => stubCalls().filter((c) => c.pullHead === early).length };
}

test('T6b "already run" is keyed on head + engineSha: an ok line or a void line blocks; one failed line allows one more try, two block', async () => {
  // Breaks when: a void head runs again, a failed head never gets its second try, or a twice-failed head keeps running.
  const cases = [
    [[{ status: 'ok', audit: 'pass' }], 0],
    [[{ status: 'ok', audit: 'void' }], 0],
    [[{ status: 'failed', audit: 'void' }], 0],
    [[{ status: 'failed', audit: 'not-run' }], 1],
    [[{ status: 'failed', audit: 'not-run' }, { status: 'failed', audit: 'pass' }], 0],
    // A run whose engine copy went away is a failed run of the sweep, though its record says ok: one more try, then it blocks.
    [[{ status: 'ok', audit: 'pass', copyGone: true }], 1],
    // A run whose copy changed during the run (F4) is a failed run too: one more try.
    [[{ status: 'ok', audit: 'pass', copyChanged: true }], 1],
    [[{ status: 'ok', audit: 'pass', copyGone: true }, { status: 'ok', audit: 'pass', copyGone: true }], 0],
    [[{ status: 'ok', audit: 'void', copyGone: true }], 0],
  ];
  for (const [seed, runs] of cases) {
    const { w, earlyRuns } = earlierWorld(seed);
    assert.equal(await sweep(w), SWEEP_EXIT.OK, w.logs.join('\n'));
    assert.equal(earlyRuns(), runs, JSON.stringify(seed));
    assert.equal(reportOf(w).skipped.alreadyRun, 1 - runs, JSON.stringify(seed));
  }
});

test('T6d an unpinned (rehearsal) line does not block a pinned run on the same head', async () => {
  // Breaks when: the "already run" key leaves out the engine SHA.
  const { repo, prHead, sha } = repoWithHeads();
  const { w, over } = pinnedWorld(repo, [pullOf(7, { band: 'HIGH', head: sha })]);
  w.commitPulls = { [prHead]: [7] };
  put(w.cliDir, `2026-11-10-pre-pr-cr-${prHead.slice(0, 7)}.txt`, cliStream(['major']));
  seedList(w, [{ v: 1, ts: new Date(NOW - DAY).toISOString(), runId: 'old', pr: 7, head: prHead, engineSha: null, status: 'ok', audit: 'pass', kind: 'earlier-head' }]);
  assert.equal(await sweep(w, ['--engine-sha', sha], over), SWEEP_EXIT.OK, w.logs.join('\n'));
  assert.equal(stubCalls().filter((c) => c.pullHead === prHead).length, 1);
  assert.equal(reportOf(w).skipped.alreadyRun, 0);
});

test('T6c the PR of a CLI head: by commit first, and with a known worktree branch only the one candidate on that branch', async () => {
  // Breaks when: the branch filter is skipped (PR 8 shares the commit), or the branch lookup runs although the commit found the PR.
  const early = H('e');
  const wt = tmp('wt-cli');
  const cliDir = path.join(wt, '.claude', 'cache', 'e2e');
  put(cliDir, '2026-11-10-pre-pr-cr-eeeeeee.txt', cliStream(['major']));
  const worktrees = [`worktree ${wt.replaceAll('\\', '/')}`, `HEAD ${H(7)}`, 'branch refs/heads/feat/pr-7', ''].join('\n');
  const pulls = [pullOf(8, { band: 'HIGH' }), pullOf(7, { band: 'HIGH' })];
  const w = world({ pulls, shas: { eeeeeee: early }, commitPulls: { [early]: [8, 7] }, worktrees });
  assert.equal(await main(['--cli-dir', cliDir, '--json'], deps(w)), SWEEP_EXIT.OK, w.logs.join('\n'));
  assert.deepEqual(stubCalls().filter((c) => c.pullHead === early).map((c) => c.opts.pr), [7]);
  assert.ok(w.ghCalls.some((a) => String(a[1]).includes(`/commits/${early}/pulls`)));
  assert.ok(!w.ghCalls.some((a) => String(a[1]).includes('state=all&head=')), 'no branch lookup when the commit found the PR');
});

test('T6e a head that no PR holds by commit (a force push replaced it) is found by its worktree branch', async () => {
  // Breaks when: the branch fallback is dropped.
  const early = H('e');
  const wt = tmp('wt-cli');
  const cliDir = path.join(wt, '.claude', 'cache', 'e2e');
  put(cliDir, '2026-11-10-pre-pr-cr-eeeeeee.txt', cliStream(['major']));
  const worktrees = [`worktree ${wt.replaceAll('\\', '/')}`, `HEAD ${H(7)}`, 'branch refs/heads/feat/pr-7', ''].join('\n');
  const w = world({ pulls: [pullOf(7, { band: 'HIGH' })], shas: { eeeeeee: early }, worktrees });
  assert.equal(await main(['--cli-dir', cliDir, '--json'], deps(w)), SWEEP_EXIT.OK, w.logs.join('\n'));
  assert.ok(stubCalls().some((c) => c.pullHead === early && c.opts.pr === 7));
  assert.ok(w.ghCalls.some((a) => String(a[1]).includes(`head=${encodeURIComponent('Rev4nchist:feat/pr-7')}`)), JSON.stringify(w.ghCalls));
});

test('T6f two candidate PRs and no branch to choose by: no run, counted as ambiguousPr, never "open first"', async () => {
  // Breaks when: the lookup picks the open PR (or the first) among several candidates.
  const early = H('e');
  const w = world({ pulls: [pullOf(7, { band: 'HIGH', state: 'closed' }), pullOf(8, { band: 'HIGH' })], shas: { eeeeeee: early }, commitPulls: { [early]: [7, 8] } });
  w.pulls[0].draft = true; // keeps PR 7 out of the open-head targets
  put(w.cliDir, '2026-11-10-pre-pr-cr-eeeeeee.txt', cliStream(['major']));
  assert.equal(await sweep(w), SWEEP_EXIT.OK, w.logs.join('\n'));
  assert.equal(stubCalls().filter((c) => c.pullHead === early).length, 0);
  assert.equal(reportOf(w).skipped.ambiguousPr, 1);
  assert.equal(existsSync(path.join(w.stateRoot, 'cli-pairs', '8')), false, 'no pair for an ambiguous head');
});

test('T6g a gh failure in the PR lookup is not read as "no PR": the head is counted under ghError, logged, and the sweep exits 1', async () => {
  // Breaks when: ghList swallows a gh error (a rate limit then reads as "no PR" and the head is silently dropped).
  const early = H('e');
  const w = world({ pulls: [pullOf(7, { band: 'HIGH' })], shas: { eeeeeee: early } });
  put(w.cliDir, '2026-11-10-pre-pr-cr-eeeeeee.txt', cliStream(['major']));
  const over = {
    gh: async (args) => { if (/\/commits\/[0-9a-f]{40}\/pulls/.test(String(args[1]))) throw new Error('HTTP 403: API rate limit exceeded'); return fakeGh(w)(args); },
  };
  assert.equal(await sweep(w, [], over), SWEEP_EXIT.FAILED, w.logs.join('\n'));
  assert.equal(reportOf(w).skipped.ghError, 1);
  assert.equal(reportOf(w).skipped.noPr, 0);
  assert.ok(w.logs.some((l) => /rate limit/.test(l)), w.logs.join('\n'));
});

test('T6h a commit that GitHub does not know (HTTP 404 or 422) is "no PR", not an error', async () => {
  // Breaks when: every gh failure is an error (an unpushed commit would then fail each daily sweep).
  const early = H('e');
  const w = world({ pulls: [pullOf(7, { band: 'HIGH' })], shas: { eeeeeee: early } });
  put(w.cliDir, '2026-11-10-pre-pr-cr-eeeeeee.txt', cliStream(['major']));
  const over = {
    gh: async (args) => { if (/\/commits\/[0-9a-f]{40}\/pulls/.test(String(args[1]))) throw new Error('gh: No commit found for SHA (HTTP 422)'); return fakeGh(w)(args); },
  };
  assert.equal(await sweep(w, [], over), SWEEP_EXIT.OK, w.logs.join('\n'));
  assert.equal(reportOf(w).skipped.noPr, 1);
  assert.equal(reportOf(w).skipped.ghError, 0);
});

test('T6i the PR lookup pages: a head whose PR is on page 2 of commits/<sha>/pulls is found', async () => {
  // Breaks when: ghList reads one page only (GitHub gives 30 by default).
  const early = H('e');
  const w = world({ pulls: [pullOf(7, { band: 'HIGH' })], shas: { eeeeeee: early } });
  put(w.cliDir, '2026-11-10-pre-pr-cr-eeeeeee.txt', cliStream(['major']));
  const filler = Array.from({ length: 100 }, () => ({ number: null })); // 100 rows with no PR number: a full first page
  const seen = [];
  const over = { gh: async (args) => {
    const m = /\/commits\/[0-9a-f]{40}\/pulls\?per_page=100&page=(\d+)$/.exec(String(args[1]));
    if (!m) return fakeGh(w)(args);
    seen.push(Number(m[1]));
    return Number(m[1]) === 1 ? filler : [structuredClone(w.pulls[0])];
  } };
  assert.equal(await sweep(w, [], over), SWEEP_EXIT.OK, w.logs.join('\n'));
  assert.deepEqual(seen, [1, 2]);
  assert.ok(stubCalls().some((c) => c.pullHead === early && c.opts.pr === 7));
});

// ---------- T7 pairs ----------

test('T7 pairs: a passed CLI file is copied once to cli-pairs/<pr>/<sha40>.txt; .failed.txt, no-PR and unknown-sha files are skipped and counted', async () => {
  // Breaks when: an existing pair is rewritten, a failed file is copied, or a head with no PR or an unknown sha is kept.
  const head = H('a');
  const w = world({ pulls: [pullOf(9, { head })], shas: { aaaaaaa: head, '3333333': H(3) }, commitPulls: { [head]: [9] } });
  const text = cliStream(['minor']);
  put(w.cliDir, '2026-11-10-pre-pr-cr-aaaaaaa.txt', text);
  put(w.cliDir, '2026-11-10-pre-pr-cr-bbbbbbb.failed.txt', cliStream(['major']));
  put(w.cliDir, '2026-11-10-pre-pr-cr-3333333.txt', text);
  put(w.cliDir, '2026-11-10-pre-pr-cr-4444444.txt', text);
  assert.equal(await sweep(w, ['--pairs-only']), SWEEP_EXIT.OK, w.logs.join('\n'));
  const pair = path.join(w.stateRoot, 'cli-pairs', '9', `${head}.txt`);
  assert.equal(readFileSync(pair, 'utf8'), text);
  const r = reportOf(w);
  assert.equal(r.pairs.saved, 1);
  assert.equal(r.skipped.failedCli, 1);
  assert.equal(r.skipped.noPr, 1);
  assert.equal(r.skipped.ambiguousSha, 1);
  assert.equal(stubCalls().length, 0, '--pairs-only runs no engine');
  assert.deepEqual(readdirSync(path.join(w.stateRoot, 'cli-pairs')).sort(), ['9']);
  writeFileSync(pair, 'SENTINEL');
  assert.equal(await sweep(w, ['--pairs-only']), SWEEP_EXIT.OK);
  assert.equal(readFileSync(pair, 'utf8'), 'SENTINEL', 'same name = same head: never rewritten');
  assert.equal(reportOf(w).pairs.saved, 0);
  assert.equal(reportOf(w).pairs.existing, 1);
});

// ---------- T8 read audit ----------

test('T8 a clean stream gives a pass line and a counted row; a planted void stream gives a void line, no counted row, a stop, and the report names it', async () => {
  // Breaks when: the audit is not called, a void run is counted, or the sweep keeps going after a void.
  const { repo, prHead, sha } = repoWithHeads();
  const pulls = [
    pullOf(1, { band: 'HIGH', head: prHead }),
    pullOf(2, { band: 'MID', head: prHead, ref: 'feat/void', result: 'void' }),
    pullOf(3, { band: 'MID', head: prHead, ref: 'feat/three' }),
  ];
  const { w, over } = pinnedWorld(repo, pulls);
  assert.equal(await sweep(w, ['--engine-sha', sha, '--frozen-sha', sha], over), SWEEP_EXIT.VOID, w.logs.join('\n'));
  const lines = readLines(w.auditState);
  assert.equal(lines.length, 2);
  const rows = jsonl(listFile(w));
  const clean = rows.find((r) => r.pr === 1);
  const bad = rows.find((r) => r.pr === 2);
  assert.equal(clean.audit, 'pass');
  assert.equal(clean.counted, true);
  assert.equal(lines.find((l) => l.runId === clean.runId).verdict, 'pass');
  assert.equal(bad.audit, 'void');
  assert.equal(bad.counted, false);
  assert.equal(lines.find((l) => l.runId === bad.runId).verdict, 'void');
  assert.equal(stubCalls().length, 2, 'the batch stops at the void');
  const r = reportOf(w);
  assert.equal(r.stopped, 'void');
  assert.deepEqual(r.window.readAudit.voids.map((v) => [v.pr, v.head]), [[2, prHead]]);
});

test('T8b the plain-text report names the void run head and prints the CLI-Major and ledger lines', async () => {
  // Breaks when: textReport drops the read-audit summary, the CLI-Major line or the ledger load.
  const w = world({ pulls: [pullOf(2, { band: 'MID', result: 'void' })] });
  assert.equal(await main(['--cli-dir', w.cliDir], deps(w)), SWEEP_EXIT.VOID);
  const text = w.out.at(-1);
  assert.match(text, new RegExp(`read audit: 1 void run\\(s\\) \\[stub-1-2 PR 2 head ${H(2)} rules outside-path(,answer-key)?\\]`));
  assert.match(text, /CLI-Major heads: 0/);
  assert.match(text, /ledger load: 1 live starts in 7 days of a cap of 100/);
  assert.match(text, /the sweep stops at the effective ceiling of 50 \(sweep_ceiling 50\)/); // below the cap of 100: the ceiling is the effective one
  assert.match(text, /STOPPED: void/);
});

test('T8c a void run names its audit rules (rule, tool, answerKey) in the list line, the VOID log line and the report; no path, no field, no call id', async () => {
  // Breaks when: auditRun drops the rule names, listLine does not write auditRules, the VOID log line or the report omits the rule,
  // or a path, a field name or a call id leaks into the list line.
  const w = world({ pulls: [pullOf(1, { band: 'HIGH' }), pullOf(2, { band: 'MID', result: 'void' })] });
  assert.equal(await main(['--cli-dir', w.cliDir], deps(w)), SWEEP_EXIT.VOID);
  const rows = jsonl(listFile(w));
  const clean = rows.find((r) => r.pr === 1);
  const bad = rows.find((r) => r.pr === 2);
  assert.deepEqual(clean.auditRules, [], 'a pass run has no audit rules');
  assert.ok(bad.auditRules.some((x) => x.rule === 'outside-path'), JSON.stringify(bad.auditRules));
  for (const x of bad.auditRules) assert.deepEqual(Object.keys(x).sort(), ['answerKey', 'rule', 'tool']);
  assert.doesNotMatch(JSON.stringify(bad), /linktype-labels|C:\\\\work\\\\primary/, 'no read path in the list line');
  assert.match(w.logs.join('\n'), /read audit VOID for run stub-2-2 \(PR 2, head [0-9a-f]+, rules outside-path/);
  assert.match(w.out.at(-1), /\[stub-2-2 PR 2 head [0-9a-f]+ rules outside-path/);
});

test('T8d a pass run that a newer audit line voids: the report names the rules of that newer line, without its path fields', async () => {
  // Breaks when: the report takes the rules from the old list line (rules none) once a re-audit voids the run, or copies field/callId.
  const w = world({ pulls: [pullOf(1, { band: 'HIGH' })] });
  assert.equal(await main(['--cli-dir', w.cliDir], deps(w)), SWEEP_EXIT.OK);
  const row = jsonl(listFile(w)).find((r) => r.pr === 1);
  assert.equal(row.audit, 'pass');
  // The audit line carries the real clock (auditReplay), not the sweep's test clock: go one minute past it.
  const first = readLines(w.auditState).find((l) => l.runId === row.runId);
  const later = new Date(Date.parse(first.ts) + 60_000).toISOString();
  appendFileSync(w.auditState, `${JSON.stringify({ schema: 1, ts: later, runId: row.runId, verdict: 'void',
    rules: [{ rule: 'outside-path', tool: 'glob', field: 'files[0]', callId: 'c9', answerKey: false }] })}\n`);
  assert.equal(await main(['--cli-dir', w.cliDir, '--dry-run'], deps(w)), SWEEP_EXIT.OK);
  const text = w.out.at(-1);
  assert.match(text, new RegExp(`\\[${row.runId} PR 1 head [0-9a-f]+ rules outside-path\\]`));
  assert.equal(await main(['--cli-dir', w.cliDir, '--dry-run', '--json'], deps(w)), SWEEP_EXIT.OK);
  assert.deepEqual(reportOf(w).window.readAudit.voids[0].rules, [{ rule: 'outside-path', tool: 'glob', answerKey: false }]);
});

// ---------- T9 order and share ----------

test('T9 HIGH first, then MID and ELEVATED by the --band-counts share; LOW never runs; --max-runs stops the sweep', async () => {
  // Breaks when: the order is by PR number, the share ignores the counts file, LOW runs, or --max-runs is not honoured.
  const pulls = [pullOf(1, { band: 'LOW' }), pullOf(2), pullOf(3), pullOf(4, { band: 'ELEVATED' }), pullOf(5, { band: 'HIGH' }), pullOf(6), pullOf(8, { band: 'ELEVATED' })];
  const w = world({ pulls });
  const counts = put(w.T, 'band-counts.json', JSON.stringify({ HIGH: 10, ELEVATED: 1, MID: 3, LOW: 50 }));
  assert.equal(await sweep(w, ['--band-counts', counts]), SWEEP_EXIT.OK, w.logs.join('\n'));
  assert.deepEqual(stubCalls().map((c) => c.opts.pr), [5, 2, 4, 3, 6, 8]);
  assert.equal(reportOf(w).skipped.low, 1);
  const w2 = world({ pulls });
  assert.equal(await sweep(w2, ['--band-counts', counts, '--max-runs', '3']), SWEEP_EXIT.OK);
  assert.deepEqual(stubCalls().map((c) => c.opts.pr), [5, 2, 4]);
});

test('T9b planOrder: the default share is the documented constant; a zero-weight risk band comes last', () => {
  // Breaks when: DEFAULT_BAND_COUNTS is not used without a file, or a zero count still interleaves.
  const t = (pr, band) => ({ pr, band, kind: 'open-head' });
  const base = [t(1, 'MID'), t(2, 'MID'), t(3, 'ELEVATED'), t(4, 'ELEVATED'), t(5, 'HIGH')];
  assert.deepEqual(DEFAULT_BAND_COUNTS, { ELEVATED: 1, MID: 1 });
  assert.deepEqual(planOrder(base, { bandCounts: DEFAULT_BAND_COUNTS }).order.map((x) => x.pr), [5, 1, 3, 2, 4]);
  assert.deepEqual(planOrder(base, { bandCounts: { MID: 0, ELEVATED: 1 } }).order.map((x) => x.pr), [5, 3, 4, 1, 2]);
});

// ---------- T10 facts ----------

test('T10 a PR whose branch has a worktree at the same head with catchers.json gets factsText; others get none; the report gives the share', async () => {
  // Breaks when: facts go to a PR with no worktree, facts of another head are passed, or the share is miscounted.
  const wt1 = tmp('wt1');
  const wt3 = tmp('wt3');
  put(wt1, '.claude/cache/pre-pr/catchers.json', '{"made":"up facts"}\n');
  put(wt3, '.claude/cache/pre-pr/catchers.json', '{"other":"head"}\n');
  const worktrees = [
    `worktree ${wt1.replaceAll('\\', '/')}`, `HEAD ${H(1)}`, 'branch refs/heads/feat/pr-1', '',
    `worktree ${wt3.replaceAll('\\', '/')}`, `HEAD ${H('9')}`, 'branch refs/heads/feat/pr-3', '',
  ].join('\n');
  const w = world({ pulls: [pullOf(1, { band: 'HIGH' }), pullOf(2, { band: 'HIGH' }), pullOf(3, { band: 'HIGH' })], worktrees });
  assert.equal(await sweep(w), SWEEP_EXIT.OK, w.logs.join('\n'));
  const byPr = Object.fromEntries(stubCalls().map((c) => [c.opts.pr, c.opts.factsText]));
  assert.equal(byPr[1], '{"made":"up facts"}\n');
  assert.equal(byPr[2], undefined);
  assert.equal(byPr[3], undefined, 'the worktree is at another head: its facts describe another tree');
  const r = reportOf(w);
  assert.deepEqual(r.window.facts, { with: 1, without: 2, share: 1 / 3 });
  assert.deepEqual(jsonl(listFile(w)).map((x) => x.facts), [true, false, false]);
  assert.equal(parseWorktrees(worktrees)[0].branch, 'feat/pr-1');
});

// ---------- T11 per-branch cap, T15 refusals, T16 engine cap ----------

test('T11 a per-branch cap refusal from the engine is skipped and counted, and the sweep goes on', async () => {
  // Breaks when: the engine's ref-cap answer stops the sweep or is counted as a run.
  const w = world({ pulls: [pullOf(1, { band: 'HIGH', result: 'ref-cap' }), pullOf(2, { band: 'HIGH' })] });
  assert.equal(await sweep(w), SWEEP_EXIT.OK, w.logs.join('\n'));
  assert.deepEqual(stubCalls().map((c) => c.opts.pr), [1, 2]);
  assert.equal(reportOf(w).skipped.perBranchCap, 1);
  assert.deepEqual(jsonl(listFile(w)).map((x) => x.pr), [2]);
});

test('T15 an engine refusal marks the sweep failed and the sweep goes on; a pin refusal stops it with one error line', async () => {
  // Breaks when: a refusal leaves exit 0, or a pin refusal (every later run would be refused too) does not stop the sweep.
  const w = world({ pulls: [pullOf(1, { band: 'HIGH', result: 'refused' }), pullOf(2, { band: 'HIGH' })] });
  assert.equal(await sweep(w), SWEEP_EXIT.FAILED, w.logs.join('\n'));
  assert.deepEqual(stubCalls().map((c) => c.opts.pr), [1, 2]);
  assert.equal(reportOf(w).skipped.refused, 1);
  assert.deepEqual(jsonl(listFile(w)).map((x) => x.pr), [2], 'a refusal comes before any ledger start: no list line');
  const p = world({ pulls: [pullOf(1, { band: 'HIGH', result: 'refused-pin' }), pullOf(2, { band: 'HIGH' })] });
  assert.equal(await sweep(p), SWEEP_EXIT.FAILED, p.logs.join('\n'));
  assert.deepEqual(stubCalls().map((c) => c.opts.pr), [1]);
  assert.equal(reportOf(p).stopped, 'error');
  assert.equal(p.logs.filter((l) => /pin/.test(l) && /stops/.test(l)).length, 1, p.logs.join('\n'));
});

test('T16 the engine\'s own cap (exit 3, "cap reached") stops the sweep with exit 3', async () => {
  // Breaks when: the engine cap is treated like a per-branch skip or a busy slot.
  const w = world({ pulls: [pullOf(1, { band: 'HIGH', result: 'cap' }), pullOf(2, { band: 'HIGH' })] });
  assert.equal(await sweep(w), SWEEP_EXIT.CAP, w.logs.join('\n'));
  assert.deepEqual(stubCalls().map((c) => c.opts.pr), [1]);
  assert.equal(reportOf(w).stopped, 'engine-cap');
});

// ---------- T12 CLI ----------

test('T12 --dry-run lists the planned runs and makes no engine call and no write', async () => {
  // Breaks when: --dry-run calls reviewHead, copies a pair, extracts a copy or writes the list file.
  const head = H('a');
  const w = world({ pulls: [pullOf(1, { band: 'HIGH' }), pullOf(2, { draft: true })], shas: { aaaaaaa: head }, commitPulls: { [head]: [1] } });
  put(w.cliDir, '2026-11-10-pre-pr-cr-aaaaaaa.txt', cliStream(['major']));
  assert.equal(await sweep(w, ['--dry-run']), SWEEP_EXIT.OK, w.logs.join('\n'));
  assert.equal(stubCalls().length, 0);
  assert.equal(existsSync(w.stateRoot), false, 'nothing written under the records root');
  assert.equal(existsSync(w.auditState), false);
  const r = reportOf(w);
  assert.equal(r.dryRun, true);
  assert.deepEqual(r.planned.map((p) => [p.pr, p.kind, p.band]), [[1, 'open-head', 'HIGH'], [1, 'earlier-head', 'HIGH']]);
  assert.equal(r.skipped.draft, 1);
});

test('T12c --dry-run with the target commits not here: no resolveTarget, no fetch, no engine call, no write; the plan says the risk band is unknown', async () => {
  // Breaks when: the dry run resolves (and so may fetch) a target whose commits are missing.
  const head = H('a');
  const w = world({ pulls: [pullOf(1, { band: 'HIGH' })], shas: { aaaaaaa: head }, commitPulls: { [head]: [1] }, missing: new Set([H(1), head]) });
  put(w.cliDir, '2026-11-10-pre-pr-cr-aaaaaaa.txt', cliStream(['major']));
  assert.equal(await sweep(w, ['--dry-run']), SWEEP_EXIT.OK, w.logs.join('\n'));
  assert.deepEqual(resolveCalls(), []);
  assert.equal(w.repoGitCalls.filter((a) => a.includes('fetch')).length, 0);
  assert.equal(stubCalls().length, 0);
  assert.equal(existsSync(w.stateRoot), false);
  assert.equal(existsSync(path.dirname(w.stateRoot)), false, 'not even the state folder');
  const r = reportOf(w);
  assert.deepEqual(r.planned.map((p) => [p.pr, p.kind, p.band, p.note]), [
    [1, 'open-head', null, 'risk band unknown (commits not here)'], [1, 'earlier-head', null, 'risk band unknown (commits not here)'],
  ]);
  w.out.length = 0;
  assert.equal(await main(['--cli-dir', w.cliDir, '--dry-run'], deps(w)), SWEEP_EXIT.OK);
  assert.match(w.out.at(-1), /risk band unknown \(commits not here\)/);
});

test('T12d a dry run with --engine-sha and no copy reports mode unpinned (planned with the checkout engine)', async () => {
  // Breaks when: the report mode comes from the flag, not from the engine that was loaded.
  const w = world({ pulls: [pullOf(1, { band: 'HIGH' })] });
  assert.equal(await sweep(w, ['--dry-run', '--engine-sha', H('a')]), SWEEP_EXIT.OK, w.logs.join('\n'));
  assert.equal(reportOf(w).mode, 'unpinned');
  assert.equal(existsSync(path.join(w.stateRoot, 'engine')), false);
});

// ---------- F8 the pick options (a proof run on one named head) ----------

/** Two HIGH pull requests, and one earlier head of PR 2 with a CLI Major. Unfiltered plan: #1 open, #2 open, #2 earlier. */
function pickWorld() {
  const early = H('e');
  const w = world({ pulls: [pullOf(1, { band: 'HIGH' }), pullOf(2, { band: 'HIGH' })], shas: { eeeeeee: early }, commitPulls: { [early]: [2] } });
  put(w.cliDir, '2026-11-10-pre-pr-cr-eeeeeee.txt', cliStream(['major']));
  return { w, early };
}

test('F8 --only-pr with --only-kind earlier-head runs exactly that head; the other planned targets are counted as filtered', async () => {
  // Breaks when: the filter is not applied before the runs (a proof run with --max-runs 1 then starts on the first open head).
  const { w, early } = pickWorld();
  assert.equal(await sweep(w, ['--only-pr', '2', '--only-kind', 'earlier-head', '--max-runs', '1']), SWEEP_EXIT.OK, w.logs.join('\n'));
  assert.deepEqual(stubCalls().map((c) => [c.opts.pr, c.pullHead]), [[2, early]]);
  assert.equal(reportOf(w).skipped.filtered, 2);
});

test('F8b --only-pr alone keeps both kinds of that pull request; --only-kind open-head alone keeps the open heads of every pull request', async () => {
  // Breaks when: one option silently implies the other, or the kind filter also drops by pull request.
  const a = pickWorld();
  assert.equal(await sweep(a.w, ['--only-pr', '2']), SWEEP_EXIT.OK, a.w.logs.join('\n'));
  assert.deepEqual(stubCalls().map((c) => c.opts.pr), [2, 2]);
  const b = pickWorld();
  const before = stubCalls().length;
  assert.equal(await sweep(b.w, ['--only-kind', 'open-head']), SWEEP_EXIT.OK, b.w.logs.join('\n'));
  assert.deepEqual(stubCalls().slice(before).map((c) => [c.opts.pr, c.pullHead === b.early]), [[1, false], [2, false]]);
});

test('F8c a dry run shows the filtered plan; a filter that matches nothing plans nothing and exits 0', async () => {
  // Breaks when: the dry run prints the unfiltered plan (the operator then cannot check the target before a paid run).
  const { w } = pickWorld();
  assert.equal(await sweep(w, ['--dry-run', '--only-pr', '2', '--only-kind', 'earlier-head']), SWEEP_EXIT.OK, w.logs.join('\n'));
  assert.deepEqual(reportOf(w).planned.map((p) => [p.pr, p.kind]), [[2, 'earlier-head']]);
  assert.equal(stubCalls().length, 0);
  const none = pickWorld();
  assert.equal(await sweep(none.w, ['--dry-run', '--only-pr', '99']), SWEEP_EXIT.OK);
  assert.deepEqual(reportOf(none.w).planned, []);
  assert.equal(reportOf(none.w).skipped.filtered, 3);
});

test('F8d a bad --only-pr or --only-kind value is a usage error (exit 2) before any gh or git call', async () => {
  // Breaks when: a bad value is ignored (the sweep would then run unfiltered).
  const { w } = pickWorld();
  for (const argv of [['--only-pr', '0'], ['--only-pr', 'x'], ['--only-pr', '2.5'], ['--only-pr'], ['--only-kind', 'head'], ['--only-kind', 'Open-Head'], ['--only-kind']]) {
    assert.equal(await main([...argv], deps(w)), SWEEP_EXIT.USAGE, argv.join(' '));
    assert.ok(parseArgs(argv).error, argv.join(' '));
  }
  assert.equal(w.ghCalls.length + w.repoGitCalls.length, 0);
  assert.deepEqual(parseArgs(['--only-pr', '523', '--only-kind', 'earlier-head']), { onlyPr: 523, onlyKind: 'earlier-head' });
});

test('T12b an unknown flag exits 2 before any gh or git call; only the fork repo is allowed (any case); any other repo is refused', async () => {
  // Breaks when: an unknown flag is ignored, the default repo changes, or a repo other than the fork is accepted.
  const w = world({ pulls: [pullOf(1, { band: 'HIGH' })] });
  assert.equal(await main(['--bogus'], deps(w)), SWEEP_EXIT.USAGE);
  assert.equal(w.ghCalls.length + w.repoGitCalls.length, 0);
  assert.ok(parseArgs(['--bogus']).error);
  for (const repo of ['parcadei/Continuous-Claude-v3', 'someone/else', 'Rev4nchist/other']) {
    assert.equal(await main(['--repo', repo, '--cli-dir', w.cliDir], deps(w)), SWEEP_EXIT.USAGE, repo);
  }
  assert.equal(w.ghCalls.length, 0);
  assert.equal(parseArgs(['--repo', 'rev4nchist/continuous-claude-v3']).error, undefined);
  assert.equal(await sweep(w), SWEEP_EXIT.OK);
  assert.ok(w.ghCalls.every((a) => String(a[1]).startsWith('repos/Rev4nchist/Continuous-Claude-v3/')), JSON.stringify(w.ghCalls));
  assert.ok(parseArgs(['--engine-sha', 'abc']).error);
  assert.ok(parseArgs(['--max-runs', '0']).error);
});

// ---------- T13 the real engine ----------

const PR_DIFF = ['diff --git a/src/app.mjs b/src/app.mjs', '--- a/src/app.mjs', '+++ b/src/app.mjs', '@@ -2,3 +2,4 @@', ' l2', ' l3', '+l3b', ' l4', ''].join('\n');

/** The engine's own git, scripted as in local-review.test.mjs: one changed file, a fixed merge base, no fork/main (trusted stays false). */
function engineGit() {
  return (args) => {
    const [a, b] = args;
    if (a === 'cat-file') return ok();
    if (a === 'merge-base' && b === '--is-ancestor') return { status: 1, stdout: '', stderr: '' };
    if (a === 'merge-base') return ok(`${MB}\n`);
    if (a === 'diff' && b === '--name-status') return ok('M\0src/app.mjs\0');
    return { status: 1, stdout: '', stderr: `unscripted git ${args.join(' ')}` };
  };
}

/** prepareReview that builds the tree at <tmpRoot>/cursor-review-<n>/tree, the form the read audit requires. */
function treePrepare(tmpRoot) {
  let n = 0;
  return async () => {
    n += 1;
    const dir = path.join(tmpRoot, `cursor-review-e2e${n}`, 'tree');
    put(dir, 'src/app.mjs', Array.from({ length: 10 }, (_, i) => `l${i + 1}`).join('\n'));
    writeFileSync(path.join(dir, 'PR.diff'), PR_DIFF);
    return { ref: 'x..y', base: MB, dir, files: ['src/app.mjs'], agentFiles: [], cleanup: () => rmSync(path.dirname(dir), { recursive: true, force: true }) };
  };
}

/** A cursor-agent stream-json run: init in the tree, one read inside it, then the result with the engine's json block. */
function agentRunIn(cwd) {
  const p = path.join(cwd, 'src', 'app.mjs');
  const res = { result: { success: { content: 'l1', path: p, relatedCursorRulePaths: [], relatedCursorRules: [] } } };
  const body = (done) => ({ readToolCall: { args: { path: p }, ...(done ? res : {}) }, hookAdditionalContexts: [], toolCallId: 'r1' });
  const read = (sub, done) => ({ type: 'tool_call', subtype: sub, call_id: 'r1', tool_call: body(done) });
  const answer = `Reviewed.\n${FENCE}json\n${JSON.stringify({ findings: [], reviewed: ['src/app.mjs'], prior: {} })}\n${FENCE}`;
  const events = [
    { type: 'system', subtype: 'init', cwd, model: 'Grok 4.7 256K High', session_id: 's' }, read('started', false), read('completed', true),
    { type: 'result', subtype: 'success', is_error: false, result: answer, usage: { inputTokens: 1 }, duration_ms: 5, session_id: 's' },
  ];
  return { status: 0, stdout: `${events.map((e) => JSON.stringify(e)).join('\n')}\n`, stderr: '', timedOut: false, durationMs: 5 };
}

function realEngineDeps(w) {
  return {
    git: engineGit(), prepareReview: treePrepare(w.tmpRoot), readAtSha: (r, s, rel) => (rel === 'review-router.config.json' ? readFileSync(REAL_CONFIG, 'utf8') : null),
    agentVersion: () => '2026.11.01-test', pidAlive: () => true, sleep: async () => {}, configPath: REAL_CONFIG,
  };
}

test('T13 end to end, unpinned: the real reviewHead (engineHere) writes a real record and a pass line; with --frozen-sha = HEAD it stays rehearsal and not counted', async () => {
  // Breaks when: the sweep's call does not fit reviewHead, the version is taken from the PR head, or an unpinned run gets the frozen label or counts.
  const { repo, prHead, sha } = repoWithHeads();
  const w = world({ pulls: [pullOf(11, { head: prHead, ref: 'feat/e2e' })] });
  const agentCalls = [];
  const runAgent = async (spec) => { agentCalls.push(spec); return agentRunIn(spec.cwd); };
  const over = {
    git: repo.git, root: repo.dir, importEngine: undefined, computeVersions: undefined, runAgent, agent: { cmd: 'fake-node', prefixArgs: [] }, engineDeps: realEngineDeps(w),
  };
  assert.equal(await sweep(w, ['--frozen-sha', sha], over), SWEEP_EXIT.OK, w.logs.join('\n'));
  assert.equal(agentCalls.length, 1);
  assert.ok(agentCalls[0].args.includes('grok-4.7-high'), 'the engine picks the model');
  const [row] = jsonl(listFile(w));
  const record = JSON.parse(readFileSync(row.recordPath, 'utf8'));
  assert.equal(record.pr, 11);
  assert.equal(record.head, prHead);
  assert.equal(record.status, 'ok');
  assert.equal(record.trusted, false);
  assert.ok(existsSync(row.recordPath.replace(/\.json$/, '.stream.jsonl.gz')));
  assert.equal(row.pinned, false);
  assert.equal(row.audit, 'pass');
  assert.equal(row.engineVersion, sweepVersions({ sha, root: repo.dir, git: repo.git }).engineVersion, 'unpinned: the version at the checkout HEAD');
  assert.notEqual(row.engineVersion, sweepVersions({ sha: prHead, root: repo.dir, git: repo.git }).engineVersion);
  assert.equal(row.label, REHEARSAL_LABEL, 'an unpinned run is always rehearsal, even when its version equals the frozen one');
  assert.equal(row.counted, false);
  assert.match(row.reason, /unpinned/);
  assert.equal(readLines(w.auditState).at(-1).symlinkCheck, 'pass');
  const ledger = jsonl(w.cursorLedger);
  assert.equal(ledger.filter((l) => l.phase === 'start' && l.ref === 'branch-feat-e2e' && l.purpose === 'review').length, 1, 'a live ref, inside the live cap');
});

test('T13b end to end, pinned: the real engine extracted from a commit runs from <records>/engine/<sha>/, its own checkPin accepts it, and the line counts', async () => {
  // Breaks when: the pinned call fails the real checkPin (selfPath, engineRoot or LOCAL_REVIEW_PINNED out of step) or the copy misses a module.
  const repo = engineRepo();
  const prHead = repo.commit('pr-head');
  // Only the engine's import closure (scripts/github and scripts/ratchets, no tests, no fixtures) and the config: no review-eval data goes to temp.
  const tracked = spawnSync('git', ['ls-files', '-z', '--', 'scripts/github', 'scripts/ratchets', 'review-router.config.json'], { cwd: REPO_ROOT, encoding: 'utf8' }).stdout
    .split('\0').filter((f) => f && !f.endsWith('.test.mjs') && !f.split('/').includes('fixtures'));
  for (const rel of tracked) { mkdirSync(path.dirname(path.join(repo.dir, rel)), { recursive: true }); copyFileSync(path.join(REPO_ROOT, rel), path.join(repo.dir, rel)); }
  gitOk(repo.git, 'add', '-A');
  gitOk(repo.git, 'commit', '-q', '-m', 'real engine');
  const sha = gitOk(repo.git, 'rev-parse', 'HEAD');
  const w = world({ pulls: [pullOf(12, { head: prHead, ref: 'feat/e2e-pinned' })] });
  const runAgent = async (spec) => agentRunIn(spec.cwd);
  const engineDeps = { ...realEngineDeps(w), configPath: undefined };
  const over = { git: repo.git, root: repo.dir, importEngine: undefined, computeVersions: undefined, runAgent, agent: { cmd: 'fake-node', prefixArgs: [] }, engineDeps };
  assert.equal(await sweep(w, ['--engine-sha', sha, '--frozen-sha', sha], over), SWEEP_EXIT.OK, w.logs.join('\n'));
  const [row] = jsonl(listFile(w));
  const record = JSON.parse(readFileSync(row.recordPath, 'utf8'));
  assert.equal(record.engineSha, sha, 'the record was written by the pinned copy');
  assert.equal(record.head, prHead);
  assert.equal(record.status, 'ok');
  assert.equal(row.pinned, true);
  assert.equal(row.audit, 'pass');
  assert.equal(row.counted, true);
  assert.equal(row.label, FROZEN_LABEL);
  assert.equal(row.engineVersion, sweepVersions({ sha, root: repo.dir, git: repo.git }).engineVersion);
  assert.notEqual(row.engineVersion, sweepVersions({ sha: prHead, root: repo.dir, git: repo.git }).engineVersion);
});

// ---------- T14 failed runs ----------

test('T14 a failed run: audited when its stream exists (runOk false), not-run when it has none; never counted; the sweep goes on and exits 1', async () => {
  // Breaks when: a failed run with a stream is not audited, a failed run without one is audited (a no-stream void stops the sweep), or one counts.
  const { repo, prHead, sha } = repoWithHeads();
  const pulls = [
    pullOf(1, { band: 'HIGH', head: prHead, result: 'failed' }), pullOf(2, { band: 'HIGH', head: prHead, ref: 'feat/two', result: 'failed-stream' }),
    pullOf(3, { band: 'HIGH', head: prHead, ref: 'feat/three' }),
  ];
  const { w, over } = pinnedWorld(repo, pulls);
  assert.equal(await sweep(w, ['--engine-sha', sha, '--frozen-sha', sha], over), SWEEP_EXIT.FAILED, w.logs.join('\n'));
  assert.deepEqual(stubCalls().map((c) => c.opts.pr), [1, 2, 3]);
  const [none, withStream, good] = jsonl(listFile(w));
  assert.equal(none.audit, 'not-run');
  assert.equal(none.counted, false);
  assert.equal(none.status, 'failed');
  assert.equal(withStream.audit, 'pass');
  assert.equal(withStream.counted, false);
  assert.match(withStream.reason, /status failed/);
  assert.equal(good.counted, true);
  assert.deepEqual(readLines(w.auditState).map((l) => l.runId), [withStream.runId, good.runId]);
});

// ---------- F1 an unreadable ledger fails closed ----------

test('F1 a Cursor ledger that exists and cannot be read (a folder: EISDIR) refuses the sweep with exit 3 and one log line; no engine call', async () => {
  // Breaks when: a read error of the ledger reads as 0 starts (readLedger turns every read error into an empty ledger).
  const w = world({ pulls: [pullOf(1, { band: 'HIGH' })] });
  mkdirSync(w.cursorLedger, { recursive: true });
  assert.equal(await sweep(w), SWEEP_EXIT.CAP, w.logs.join('\n'));
  assert.equal(stubCalls().length, 0);
  assert.equal(w.logs.filter((l) => /ledger/.test(l) && /cannot be read/.test(l)).length, 1, w.logs.join('\n'));
  assert.equal(reportOf(w).stopped, 'ledger-unreadable');
});

test('F1b an injected ledger reader that throws EACCES refuses with exit 3; a missing ledger file is still 0 starts', async () => {
  // Breaks when: only EISDIR is caught, or a missing file is refused too.
  const w = world({ pulls: [pullOf(1, { band: 'HIGH' })] });
  seedLive(w, 1);
  const readLedgerText = () => { throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }); };
  assert.equal(await sweep(w, [], { readLedgerText }), SWEEP_EXIT.CAP, w.logs.join('\n'));
  assert.equal(stubCalls().length, 0);
  const fresh = world({ pulls: [pullOf(1, { band: 'HIGH' })] });
  assert.equal(existsSync(fresh.cursorLedger), false);
  assert.equal(await sweep(fresh), SWEEP_EXIT.OK, fresh.logs.join('\n'));
  assert.equal(stubCalls().length, 1);
});

// ---------- F3 every answer that can follow a start leaves a list line ----------

const KEY_FIELDS = ['pr', 'head', 'engineSha', 'kind', 'pinned', 'engineVersion', 'bandVersion', 'versionSha', 'frozenSha', 'frozenEngineVersion'];

test('F3 the engine throws after its start: one failed list line (recordPath null, not counted, a reason, the key fields), exit 1, the sweep goes on', async () => {
  // Breaks when: a throw leaves no line (alreadyRun cannot see the failed start), or the sweep stops at it.
  const w = world({ pulls: [pullOf(1, { band: 'HIGH', result: 'throw' }), pullOf(2, { band: 'HIGH' })] });
  assert.equal(await sweep(w), SWEEP_EXIT.FAILED, w.logs.join('\n'));
  assert.deepEqual(stubCalls().map((c) => c.opts.pr), [1, 2]);
  const [bad, good] = jsonl(listFile(w));
  assert.equal(bad.pr, 1);
  assert.equal(bad.status, 'failed');
  assert.equal(bad.recordPath, null);
  assert.equal(bad.counted, false);
  assert.match(bad.reason, /planted engine crash/);
  for (const k of KEY_FIELDS) assert.ok(k in bad, `key field ${k}`);
  assert.equal(bad.head, H(1));
  assert.equal(bad.kind, 'open-head');
  assert.equal(good.pr, 2);
});

test('F3b exit 0 with no record and no skip reason, and exit 1 with no record: each a failed line; a skip row (exit 0 + skipReason) gives none', async () => {
  // Breaks when: an answer without a record is only a counter, or a skip row is listed as a failed run.
  const pulls = [pullOf(1, { band: 'HIGH', result: 'empty' }), pullOf(2, { band: 'HIGH', result: 'no-record' }), pullOf(3, { band: 'HIGH', result: 'skip' })];
  const w = world({ pulls });
  assert.equal(await sweep(w), SWEEP_EXIT.FAILED, w.logs.join('\n'));
  const rows = jsonl(listFile(w));
  assert.deepEqual(rows.map((r) => [r.pr, r.status, r.recordPath, r.counted]), [[1, 'failed', null, false], [2, 'failed', null, false]]);
  assert.match(rows[1].reason, /record write failed/);
  assert.equal(reportOf(w).skipped.engineSkip['range done: a complete record exists at this head'], 1);
});

test('F3c two failed lines of an earlier head (engine throws) block it; the failed lines carry the key alreadyRun reads', async () => {
  // Breaks when: a failed line has another head or engineSha than its run, so the "one more try" rule never closes.
  const early = H('e');
  const w = world({ pulls: [pullOf(7, { band: 'HIGH', result: 'throw' })], shas: { eeeeeee: early }, commitPulls: { [early]: [7] } });
  w.pulls[0].draft = true; // only the earlier head runs
  put(w.cliDir, '2026-11-10-pre-pr-cr-eeeeeee.txt', cliStream(['major']));
  for (let i = 0; i < 3; i += 1) assert.equal(await sweep(w), i < 2 ? SWEEP_EXIT.FAILED : SWEEP_EXIT.OK, w.logs.join('\n'));
  assert.equal(stubCalls().filter((c) => c.pullHead === early).length, 2);
  assert.equal(reportOf(w).skipped.alreadyRun, 1);
});

test('F3d the append of the list line fails after a void run: the error is logged and the sweep still exits 4', async () => {
  // Breaks when: an I/O error on the list file swallows the void stop.
  const w = world({ pulls: [pullOf(2, { band: 'MID', result: 'void' }), pullOf(3, { band: 'MID' })] });
  const appendFile = (file, text) => {
    if (String(file).endsWith('sweep-runs.jsonl')) throw Object.assign(new Error('ENOSPC: no space left'), { code: 'ENOSPC' });
    return appendFileSync(file, text);
  };
  assert.equal(await sweep(w, [], { appendFile }), SWEEP_EXIT.VOID, w.logs.join('\n'));
  assert.equal(stubCalls().length, 1);
  assert.ok(w.logs.some((l) => /list line/.test(l) && /ENOSPC/.test(l)), w.logs.join('\n'));
});

// ---------- F4 the pinned copy is proved by blob before each run ----------

const REVIEWER_FILE = 'scripts/github/cursor-review.mjs';

test('F4 a fresh extract proves clean: every reviewer-set file, review-router.mjs and the config have their blob at the SHA', async () => {
  // Breaks when: the extract changes bytes (line ends) or the proof reads the wrong list.
  const { repo, prHead, sha } = repoWithHeads();
  const { w, over } = pinnedWorld(repo, [pullOf(1, { band: 'HIGH', head: prHead })]);
  assert.equal(await sweep(w, ['--engine-sha', sha, '--frozen-sha', sha], over), SWEEP_EXIT.OK, w.logs.join('\n'));
  const dir = path.join(w.stateRoot, 'engine', sha);
  assert.equal(proveCopy({ dir, sha, git: repo.git, root: repo.dir, computeVersions: realComputeVersions }), null);
  writeFileSync(path.join(dir, ...REVIEWER_FILE.split('/')), '// tampered\n');
  assert.match(proveCopy({ dir, sha, git: repo.git, root: repo.dir, computeVersions: realComputeVersions }), /cursor-review\.mjs differs/);
});

/** Two sweeps: the first is clean, then `spoil(copyDir)` changes the copy, then the second sweep must not start the engine. */
async function spoiledSecondSweep(spoil) {
  const { repo, prHead, sha } = repoWithHeads();
  const { w, over } = pinnedWorld(repo, [pullOf(1, { band: 'HIGH', head: prHead })]);
  const argv = ['--engine-sha', sha, '--frozen-sha', sha];
  assert.equal(await sweep(w, argv, over), SWEEP_EXIT.OK, w.logs.join('\n'));
  spoil(path.join(w.stateRoot, 'engine', sha));
  w.pulls = [pullOf(2, { band: 'HIGH', head: prHead, ref: 'feat/two' })];
  w.logs.length = 0;
  const code = await sweep(w, argv, over);
  return { w, code };
}

test('F4b a copy with one changed reviewer-set file: one error line, the engine is not started from it, no new list line, exit 1', async () => {
  // Breaks when: the copy is checked only for its engine file, or the run starts from a changed copy.
  const { w, code } = await spoiledSecondSweep((dir) => appendFileSync(path.join(dir, ...REVIEWER_FILE.split('/')), '// one more line\n'));
  assert.equal(code, SWEEP_EXIT.FAILED, w.logs.join('\n'));
  assert.equal(stubCalls().filter((c) => c.opts.pr === 2).length, 0);
  assert.deepEqual(jsonl(listFile(w)).map((r) => r.pr), [1]);
  assert.equal(w.logs.filter((l) => /engine copy/.test(l) && /cursor-review\.mjs differs/.test(l)).length, 1, w.logs.join('\n'));
});

test('F4c a copy with one reviewer-set file deleted (the engine file still there): the same refusal', async () => {
  // Breaks when: a partial copy passes because the engine file exists.
  const { w, code } = await spoiledSecondSweep((dir) => rmSync(path.join(dir, 'scripts', 'github', 'review-filter.mjs')));
  assert.equal(code, SWEEP_EXIT.FAILED, w.logs.join('\n'));
  assert.equal(stubCalls().filter((c) => c.opts.pr === 2).length, 0);
  assert.equal(w.logs.filter((l) => /engine copy/.test(l) && /review-filter\.mjs is missing/.test(l)).length, 1, w.logs.join('\n'));
});

test('F4d the config or review-router.mjs changed in the copy: the same refusal', async () => {
  // Breaks when: the proof reads the reviewer set only.
  for (const rel of ['review-router.config.json', 'scripts/github/review-router.mjs']) {
    const { w, code } = await spoiledSecondSweep((dir) => appendFileSync(path.join(dir, ...rel.split('/')), '\n'));
    assert.equal(code, SWEEP_EXIT.FAILED, rel);
    assert.equal(stubCalls().filter((c) => c.opts.pr === 2).length, 0, rel);
  }
});

test('F4e the copy changes during a run: that line is not counted (copyChanged), and the next run of the sweep does not start', async () => {
  // Breaks when: the after-run check looks only for the engine file.
  const { repo, prHead, sha } = repoWithHeads();
  const { w, over } = pinnedWorld(repo, [pullOf(1, { band: 'HIGH', head: prHead }), pullOf(2, { band: 'HIGH', head: prHead, ref: 'feat/two' })]);
  const copy = path.join(w.stateRoot, 'engine', sha);
  const onRun = (opts) => { if (opts.pr === 1) appendFileSync(path.join(copy, ...REVIEWER_FILE.split('/')), '// during the run\n'); };
  assert.equal(await sweep(w, ['--engine-sha', sha, '--frozen-sha', sha], { ...over, engineDeps: { onRun } }), SWEEP_EXIT.FAILED);
  const rows = jsonl(listFile(w));
  assert.deepEqual(rows.map((r) => r.pr), [1]);
  assert.equal(rows[0].counted, false);
  assert.equal(rows[0].copyChanged, true);
  assert.match(rows[0].reason, /changed/);
  assert.deepEqual(stubCalls().map((c) => c.opts.pr), [1]);
});

// ---------- F5 strict open-PR checks ----------

test('F5 an open pull whose number is not an integer or whose head is not 40 hex is skipped and counted (badPull), never run', async () => {
  // Breaks when: a bad number or head reaches the engine or a path.
  const bad = [pullOf(1, { band: 'HIGH' }), pullOf(2, { band: 'HIGH' }), pullOf(3, { band: 'HIGH' }), pullOf(4, { band: 'HIGH' })];
  bad[0].number = '1';
  bad[1].number = 2.5;
  bad[2].head.sha = 'abc1234';
  bad[3].head.sha = H('A');
  const w = world({ pulls: [...bad, pullOf(5, { band: 'HIGH' })] });
  assert.equal(await sweep(w), SWEEP_EXIT.OK, w.logs.join('\n'));
  assert.deepEqual(stubCalls().map((c) => c.opts.pr), [5]);
  assert.equal(reportOf(w).skipped.badPull, 4);
});

// ---------- F7 open heads follow the run list (card sweep-open-head-repeat) ----------

/** An unpinned world with one open pull (PR 7, HIGH) and list lines seeded for its open head. */
function openWorld(seed, pullOver = {}) {
  const pull = pullOf(7, { band: 'HIGH', ...pullOver });
  const w = world({ pulls: [pull] });
  const ts = new Date(NOW - DAY).toISOString();
  seedList(w, seed.map((r, i) => ({ v: 1, ts, runId: `open-${i}`, pr: 7, head: pull.head.sha, engineSha: null, kind: 'open-head', ...r })));
  return { w, head: pull.head.sha, runs: () => stubCalls().filter((c) => c.opts.pr === 7).length };
}

test('F7 an open head is checked against the run list: an ok line or a void line blocks; one failed line allows one more try, two block', async () => {
  // Breaks when: plan() does not pass open heads through alreadyRun (an open head with only failed lines runs in every sweep).
  const cases = [
    [[{ status: 'ok', audit: 'pass' }], 0],
    [[{ status: 'ok', audit: 'void' }], 0],
    [[{ status: 'failed', audit: 'not-run' }], 1],
    [[{ status: 'failed', audit: 'not-run' }, { status: 'failed', audit: 'not-run' }], 0],
    [[{ status: 'ok', audit: 'pass', copyGone: true }], 1],
    // The key has no kind: a line of an earlier-head run blocks the same head when it is the open head.
    [[{ status: 'ok', audit: 'pass', kind: 'earlier-head' }], 0],
  ];
  for (const [seed, want] of cases) {
    const { w, runs } = openWorld(seed);
    assert.equal(await sweep(w), SWEEP_EXIT.OK, w.logs.join('\n'));
    assert.equal(runs(), want, JSON.stringify(seed));
    assert.equal(reportOf(w).skipped.alreadyRun, 1 - want, JSON.stringify(seed));
  }
});

test('F7b an unpinned (rehearsal) line does not block a pinned run of the same open head', async () => {
  // Breaks when: the open-head check leaves the engine SHA out of the key.
  const { repo, sha } = repoWithHeads();
  const { w, over } = pinnedWorld(repo, [pullOf(7, { band: 'HIGH', head: sha })]);
  seedList(w, [{ v: 1, ts: new Date(NOW - DAY).toISOString(), runId: 'old', pr: 7, head: sha, engineSha: null, status: 'ok', audit: 'pass', kind: 'open-head' }]);
  assert.equal(await sweep(w, ['--engine-sha', sha], over), SWEEP_EXIT.OK, w.logs.join('\n'));
  assert.equal(stubCalls().filter((c) => c.opts.pr === 7).length, 1);
  assert.equal(reportOf(w).skipped.alreadyRun, 0);
});

test('F7c a dry run leaves a blocked open head out of the plan, and the text report counts it as already run', async () => {
  // Breaks when: the dry run plans a head that the real run would skip.
  const { w } = openWorld([{ status: 'ok', audit: 'void' }]);
  assert.equal(await sweep(w, ['--dry-run']), SWEEP_EXIT.OK, w.logs.join('\n'));
  assert.deepEqual(reportOf(w).planned, []);
  const w2 = openWorld([{ status: 'ok', audit: 'void' }]).w;
  assert.equal(await main(['--cli-dir', w2.cliDir, '--dry-run'], deps(w2)), SWEEP_EXIT.OK, w2.logs.join('\n'));
  assert.match(w2.out.join('\n'), /already run 1/);
});

test('N3 an open pull whose branch name has a bad shape is skipped and counted (badPull); the name reaches no gh call and no engine call', async () => {
  // Breaks when: head.ref of an open pull goes into a target without a shape check.
  const refs = ['../x', '-x', 'a b', 'a..b', 'x/', 'x.lock', 'a//b', `a${'b'.repeat(200)}`, '', 42, null];
  const pulls = refs.map((ref, i) => { const p = pullOf(i + 1, { band: 'HIGH' }); p.head.ref = ref; return p; });
  const w = world({ pulls: [...pulls, pullOf(50, { band: 'HIGH', ref: 'feat/x-1.2_y' })] });
  assert.equal(await sweep(w), SWEEP_EXIT.OK, w.logs.join('\n'));
  assert.deepEqual(stubCalls().map((c) => c.opts.pr), [50]);
  assert.equal(reportOf(w).skipped.badPull, refs.length);
  assert.equal(w.ghCalls.filter((a) => /\/pulls\/(?!50\b)\d+/.test(String(a[1]))).length, 0, 'no gh call for a skipped pull');
});

// ---------- card re-gate-shadow-run: the sweep and the pre-pr finish lines ----------
// pre-pr appends one finish line per shadow record to sweep-runs.jsonl: v, ts, pr null, kind 'pre-pr', head, runId, status 'ok', counted false,
// engineSha (the self-pin sha), audit 'not-run', pinned false, band, via 'pre-pr'. Every reader of that file must read it correctly.
const prePrLine = (over = {}) => ({ v: 1, ts: new Date(NOW - DAY).toISOString(), pr: null, kind: 'pre-pr', head: H(3), runId: 'pp-1', status: 'ok', counted: false, engineSha: 'f'.repeat(40), audit: 'not-run', pinned: false, band: 'MID', via: 'pre-pr', ...over });

test('T17 the sweep ceiling is 50 live starts (the rest of the 150 is the pre-pr share): 48 live starts allow one run, 49 refuse the first run (49 + 1 + 1 > 50)', async () => {
  // Breaks when: the sweep still stops at the cap alone (it would take the share that pre-pr runs need), or the retry room is left out.
  const some = world({ pulls: [pullOf(1), pullOf(2)] });
  seedLive(some, 48);
  assert.equal(await sweep(some), SWEEP_EXIT.CAP);
  assert.equal(stubCalls().length, 1, 'one run fits in 48 + 1 + 1');
  assert.equal(reportOf(some).stopped, 'live-cap');
  const none = world({ pulls: [pullOf(1)] });
  seedLive(none, 49);
  assert.equal(await sweep(none), SWEEP_EXIT.CAP);
  assert.equal(stubCalls().length, 0);
});

test('T17b a root config cap below the ceiling still wins (cap 3 refuses at 3), and a config cap of 150 does not raise the sweep ceiling above 50', async () => {
  // Breaks when: the ceiling replaces the config cap instead of capping it, or a raised cap lets the sweep take the pre-pr share.
  const low = world({ pulls: [pullOf(1)] });
  rootConfig(low.root, { sweep_ceiling: 50, weekly_live_cap: 3 });
  seedLedger(low, Array.from({ length: 2 }, (_, i) => liveRow(i)));
  assert.equal(await sweep(low), SWEEP_EXIT.CAP);
  assert.equal(stubCalls().length, 0);
  const high = world({ pulls: [pullOf(1)] });
  rootConfig(high.root, { sweep_ceiling: 50, weekly_live_cap: 150 });
  seedLive(high, 49);
  assert.equal(await sweep(high), SWEEP_EXIT.CAP);
  assert.equal(stubCalls().length, 0);
});

test('SF-5 the live-cap stop line names the effective ceiling: the lower of the config cap and the sweep ceiling', async () => {
  // Breaks when: the line prints the config cap although the sweep stopped at its own lower ceiling.
  const stopLine = (w) => w.logs.filter((l) => /live cap:/.test(l)).join('\n');
  const named = (n) => new RegExp(`(?:cap|ceiling|limit)(?: of)? ${n}\\b`);
  const low = world({ pulls: [pullOf(1)] });
  rootConfig(low.root, { sweep_ceiling: 50, weekly_live_cap: 3 });
  seedLedger(low, Array.from({ length: 2 }, (_, i) => liveRow(i)));
  assert.equal(await sweep(low), SWEEP_EXIT.CAP);
  assert.match(stopLine(low), named(3), 'a config cap below the ceiling is the one that stopped');
  const high = world({ pulls: [pullOf(1)] }); // no weekly_live_cap in the root config: the cap is WEEKLY_LIVE_CAP, above the ceiling
  seedLive(high, 49);
  assert.equal(await sweep(high), SWEEP_EXIT.CAP);
  assert.ok(WEEKLY_LIVE_CAP > 50, 'the sweep ceiling of 50 is the lower number');
  assert.match(stopLine(high), named(50), 'the ceiling is the one that stopped');
});

test('SF-4 a record read error at one head, other than ENOENT, skips that head with one log line and no start mark; the next head still runs', async () => {
  // Breaks when: the error of listRecords in unfinishedShadow leaves runTarget and ends the whole sweep.
  const { repo, prHead, sha } = repoWithHeads();
  const { w, over } = pinnedWorld(repo, [pullOf(6, { band: 'HIGH', head: prHead, ref: 'feat/pr-6' }), pullOf(7, { band: 'HIGH', head: sha, ref: 'feat/pr-7' })]);
  put(w.stateRoot, path.join('feat-pr-6', prHead), 'a file where the head folder belongs: reading it as a folder gives ENOTDIR');
  const exit = await sweep(w, ['--engine-sha', sha], over);
  assert.deepEqual(stubCalls().map((c) => c.opts.pr), [7], w.logs.join('\n'));
  assert.equal(exit, SWEEP_EXIT.FAILED, `a head skipped for a read error is not a clean sweep: ${w.logs.join('\n')}`);
  assert.deepEqual(jsonl(startsFile(w)).map((m) => m.head), [sha], 'no start mark for the head that was skipped');
  const about = w.logs.filter((l) => /PR 6\b/.test(l) || l.includes(prHead.slice(0, 12)));
  assert.equal(about.length, 1, w.logs.join('\n'));
});

test('T18 a via:"pre-pr" line is not a sweep run:the report window leaves it out of the run count and out of the unaudited count', async () => {
  // Breaks when: finish() counts every list line as a sweep run, so every shadow record adds an "unaudited" run that no one can audit.
  const w = world({ pulls: [] });
  seedList(w, [
    { v: 1, ts: new Date(NOW - DAY).toISOString(), runId: 'sweep-1', pr: 1, head: H(1), engineSha: null, kind: 'open-head', status: 'ok', audit: 'pass', band: 'MID' },
    prePrLine(),
    prePrLine({ runId: 'pp-2', head: H(4) }),
  ]);
  assert.equal(await sweep(w), SWEEP_EXIT.OK, w.logs.join('\n'));
  const win = reportOf(w).window;
  assert.equal(win.runs, 1, 'only the sweep line is a sweep run');
  assert.equal(win.readAudit.unaudited, 1, 'the two pre-pr lines are not unaudited sweep runs');
});

test('T18b reader openNotRun: a via:"pre-pr" line (another engine sha) at an open head does not stop the sweep from running that head', async () => {
  // Breaks when: alreadyRun matches a line by head alone, or reads a line with no sweep fields as a failed or ok sweep run of this engine.
  const w = world({ pulls: [pullOf(3)] });
  seedList(w, [prePrLine()]);
  assert.equal(await sweep(w), SWEEP_EXIT.OK, w.logs.join('\n'));
  assert.equal(stubCalls().length, 1, 'the open head ran');
  assert.equal(reportOf(w).skipped.alreadyRun, 0);
});

// ---------- the REAL reviewHead beside a shadow record: only the agent is stubbed (git, the review tree and the records are real; gh is a fake) ----------

/** A temp repo: the real engine and config as fork/main (`sha`), and one PR commit (`head`) on feat/e2e. */
function realEngineRepo({ patchLocalReview } = {}) {
  const repo = engineRepo();
  repo.commit('seed');
  const tracked = spawnSync('git', ['ls-files', '-z', '--', 'scripts/github', 'scripts/ratchets', 'review-router.config.json'], { cwd: REPO_ROOT, encoding: 'utf8' }).stdout
    .split('\0').filter((f) => f && !f.endsWith('.test.mjs') && !f.split('/').includes('fixtures'));
  // The working-tree bytes, so the engine under test is the one of this checkout.
  for (const rel of tracked) { mkdirSync(path.dirname(path.join(repo.dir, rel)), { recursive: true }); copyFileSync(path.join(REPO_ROOT, rel), path.join(repo.dir, rel)); }
  if (patchLocalReview) patchConfig(repo.dir, patchLocalReview);
  put(repo.dir, 'src/app.mjs', 'l1\nl2\nl3\n');
  gitOk(repo.git, 'add', '-A');
  gitOk(repo.git, 'commit', '-q', '-m', 'real engine');
  const sha = gitOk(repo.git, 'rev-parse', 'HEAD');
  gitOk(repo.git, 'update-ref', 'refs/remotes/fork/main', sha);
  gitOk(repo.git, 'checkout', '-q', '-b', 'feat/e2e');
  put(repo.dir, 'src/app.mjs', 'l1\nl2\nl3\nl4\n');
  gitOk(repo.git, 'add', '-A');
  gitOk(repo.git, 'commit', '-q', '-m', 'pr change');
  return { ...repo, sha, head: gitOk(repo.git, 'rev-parse', 'HEAD') };
}

/** A world with PR 21 open on feat/e2e. `agentCalls` counts every agent run; the agent is the only stub of the engine. */
function realWorld(repo) {
  const pull = pullOf(21, { head: repo.head, ref: 'feat/e2e' });
  pull.base.sha = repo.sha;
  const w = world({ pulls: [pull] });
  const agentCalls = [];
  const agent = { cmd: 'fake-node', prefixArgs: [] };
  const runAgent = async (spec) => { agentCalls.push(spec); return agentRunIn(spec.cwd); };
  const engineDeps = { agentVersion: () => '2026.11.01-test' };
  const over = { git: repo.git, root: repo.dir, importEngine: undefined, computeVersions: undefined, runAgent, agent, engineDeps };
  return { w, over, agentCalls, runAgent, agent };
}

const pinnedArgv = (repo) => ['--engine-sha', repo.sha, '--frozen-sha', repo.sha];
const sweepLines = (w) => jsonl(listFile(w)).filter((r) => r.via !== 'pre-pr');

/** The pre-pr shadow run of the head: the real reviewHead of a pinned copy, as `--live-range` runs it. */
async function shadowRun(repo, rw) {
  const { w, runAgent, agent } = rw;
  const pin = pinEngine({ root: repo.dir, env: { PATH: 'x' } }, { git: repo.git, stateRoot: w.stateRoot, stateDir: path.dirname(w.stateRoot) });
  assert.equal(pin.ok, true, pin.reason);
  const engine = await import(pathToFileURL(path.join(pin.dir, 'scripts', 'github', 'local-review.mjs')).href);
  const r = await engine.reviewHead({ range: `${repo.sha}..${repo.head}`, liveRange: true, branch: 'feat/e2e', root: repo.dir }, {
    env: { PATH: 'x', LOCAL_REVIEW_PINNED: repo.sha }, git: repo.git, runAgent, agent, agentVersion: () => '2026.11.01-test', readOpenPr: async () => null,
    stateRoot: w.stateRoot, cursorLedger: w.cursorLedger, tmpRoot: w.tmpRoot, now: () => NOW - 3600_000,
    liveStateRoot: path.join(w.T, 'live-elsewhere'), liveCursorLedger: path.join(w.T, 'live-cursor-ledger.jsonl'),
  });
  assert.equal(r.exit, 0, JSON.stringify(r));
  const record = JSON.parse(readFileSync(r.recordPath, 'utf8'));
  assert.equal(record.trusted, true, 'the shadow record is one READY can accept');
  assert.equal(record.pr, null);
  return record;
}

/** What READY reads at the head, from the temp state only. */
function readyAt(w, head) {
  const env = { LOCAL_REVIEW_STATE_DIR: w.stateRoot, CURSOR_REVIEW_LEDGER: w.cursorLedger };
  return engineEvidence({ ...readEngineInput({ branch: 'feat/e2e', head, env }), head });
}

test('T18e a via:"pre-pr" line of the SAME engine never blocks the head: with ok, twice failed and void shadow lines the REAL engine runs and the sweep writes its own line (seat ruling 2026-12-07)', async () => {
  // Breaks when: alreadyRun counts a shadow line, or the open-head call has no fresh: true (the engine then answers "range done" on the shadow record).
  const repo = realEngineRepo();
  const same = { engineSha: null, head: repo.head };
  const cases = [
    [prePrLine(same)],
    [prePrLine({ ...same, status: 'failed' }), prePrLine({ ...same, status: 'failed', runId: 'pp-2' })],
    [prePrLine({ ...same, audit: 'void' })],
  ];
  for (const lines of cases) {
    const label = JSON.stringify(lines.map((l) => [l.status, l.audit]));
    const { w, over, agentCalls } = realWorld(repo);
    writeRecord({ runId: 'pp-1', pr: null, branch: 'feat/e2e', head: repo.head, status: 'ok', trusted: false, coverage: { complete: true }, findings: [], ts: new Date(NOW - DAY).toISOString() }, { stateRoot: w.stateRoot });
    seedList(w, lines);
    assert.equal(await sweep(w, [], over), SWEEP_EXIT.OK, w.logs.join('\n'));
    assert.equal(agentCalls.length, 1, `the open head ran beside ${label}: ${w.logs.join('\n')}`);
    assert.deepEqual(sweepLines(w).map((r) => [r.head, r.status]), [[repo.head, 'ok']], label);
    assert.equal(reportOf(w).skipped.alreadyRun, 0);
  }
});

test('T19 a head with a complete shadow record: the sweep writes one counted line and exactly one start mark, a second pass adds neither, and READY still reads the shadow record', async () => {
  // Breaks when: the open-head call has no fresh: true (range done: no line, and one more start mark on every pass).
  const repo = realEngineRepo();
  const rw = realWorld(repo);
  const { w, over, agentCalls } = rw;
  const shadow = await shadowRun(repo, rw);
  assert.equal(existsSync(startsFile(w)), false, 'a shadow run writes no start mark');
  assert.equal(await sweep(w, pinnedArgv(repo), over), SWEEP_EXIT.OK, w.logs.join('\n'));
  assert.equal(agentCalls.length, 2, 'the shadow run and one sweep run');
  assert.deepEqual(sweepLines(w).map((r) => [r.head, r.status, r.counted]), [[repo.head, 'ok', true]], JSON.stringify(sweepLines(w)));
  assert.equal(jsonl(startsFile(w)).length, 1);
  assert.equal(await sweep(w, pinnedArgv(repo), over), SWEEP_EXIT.OK, w.logs.join('\n'));
  assert.equal(agentCalls.length, 2);
  assert.equal(sweepLines(w).length, 1);
  assert.equal(jsonl(startsFile(w)).length, 1);
  const ready = readyAt(w, repo.head);
  assert.deepEqual([ready.state, ready.runId], ['ok', shadow.runId], JSON.stringify(ready.ignored));
});

test('T19b a complete shadow record whose finish line was never written: no start mark and no engine call on any pass, and READY reads the shadow record', async () => {
  // Breaks when: the sweep marks the head (READY then ignores a record that no finish line names, for good), also with a fresh call for an older line.
  const repo = realEngineRepo();
  for (const older of [[], [prePrLine({ head: repo.head, status: 'failed', runId: 'pp-old' })]]) {
    const rw = realWorld(repo);
    const { w, over, agentCalls } = rw;
    const shadow = await shadowRun(repo, rw);
    rmSync(listFile(w));
    if (older.length) seedList(w, older);
    for (let pass = 1; pass <= 2; pass += 1) {
      assert.equal(await sweep(w, pinnedArgv(repo), over), SWEEP_EXIT.OK, w.logs.join('\n'));
      assert.equal(existsSync(startsFile(w)), false, `pass ${pass}, ${older.length} older line(s): no start mark`);
      assert.equal(agentCalls.length, 1, `pass ${pass}: only the shadow run used the agent`);
      assert.deepEqual(Object.values(reportOf(w).skipped.engineSkip), [1], JSON.stringify(reportOf(w).skipped));
    }
    assert.equal(sweepLines(w).length, 0);
    const ready = readyAt(w, repo.head);
    assert.deepEqual([ready.state, ready.runId], ['ok', shadow.runId], JSON.stringify(ready.ignored));
  }
});

test('T19c a range the engine would answer "range done" gets no new start mark: the record of a sweep killed before its finish line keeps one mark over later passes', async () => {
  // Breaks when: the mark is appended before the sweep knows that the engine will run.
  const repo = realEngineRepo();
  const { w, over, agentCalls } = realWorld(repo);
  await sweep(w, pinnedArgv(repo), { ...over, audit: () => { throw new Error('planted kill'); } }).catch(() => {});
  assert.equal(jsonl(startsFile(w)).length, 1);
  assert.equal(sweepLines(w).length, 0, 'no finish line: the sweep died first');
  for (let pass = 1; pass <= 2; pass += 1) {
    assert.equal(await sweep(w, pinnedArgv(repo), over), SWEEP_EXIT.OK, w.logs.join('\n'));
    assert.equal(jsonl(startsFile(w)).length, 1, `pass ${pass}: no new mark`);
    assert.equal(agentCalls.length, 1);
    assert.equal(reportOf(w).skipped.engineSkip['range done: a complete record exists at this head'], 1);
  }
});

test('T19e an engine skip the sweep cannot foresee leaves one mark for that head and engine over many passes; a new head gets its own mark', async () => {
  // Breaks when: every pass appends one more mark for a head that is marked already (an empty delta, a skip-listed author, a band that is off).
  const { repo, prHead, sha } = repoWithHeads();
  const { w, over } = pinnedWorld(repo, [pullOf(6, { band: 'HIGH', head: prHead, result: 'skip' })]);
  for (let pass = 1; pass <= 3; pass += 1) {
    assert.equal(await sweep(w, ['--engine-sha', sha], over), SWEEP_EXIT.OK, w.logs.join('\n'));
    assert.deepEqual(jsonl(startsFile(w)).map((m) => m.head), [prHead], `pass ${pass}`);
  }
  assert.equal(stubCalls().length, 3, 'the engine is still asked on each pass');
  w.pulls = [pullOf(6, { band: 'HIGH', head: sha, result: 'skip' })];
  assert.equal(await sweep(w, ['--engine-sha', sha], over), SWEEP_EXIT.OK, w.logs.join('\n'));
  assert.deepEqual(jsonl(startsFile(w)).map((m) => m.head), [prHead, sha]);
});

test('T19d an untrusted (rehearsal) record at the head does not stop a trusted pinned run: the check before the mark uses the engine trust rule', async () => {
  // Breaks when: the "range done" check reads every record, while the pinned engine reads trusted records only.
  const repo = realEngineRepo();
  const { w, over, agentCalls } = realWorld(repo);
  writeRecord({ runId: 'rehearsal-1', pr: 21, branch: 'feat/e2e', head: repo.head, status: 'ok', trusted: false, coverage: { complete: true }, findings: [], ts: new Date(NOW - DAY).toISOString() }, { stateRoot: w.stateRoot });
  assert.equal(await sweep(w, pinnedArgv(repo), over), SWEEP_EXIT.OK, w.logs.join('\n'));
  assert.equal(agentCalls.length, 1);
  assert.equal(jsonl(startsFile(w)).length, 1);
  assert.equal(sweepLines(w).length, 1);
});

// ---------- card re-shadow-followups, row 3: local_review.sweep_ceiling of the sweep's own config, held under the ledger lock ----------

function patchConfig(dir, patch) {
  const file = path.join(dir, 'review-router.config.json');
  const cfg = JSON.parse(readFileSync(file, 'utf8'));
  patch(cfg.local_review);
  put(dir, 'review-router.config.json', `${JSON.stringify(cfg)}\n`);
}

/**
 * A real-engine repo whose committed (so pinned) config has no sweep_ceiling, as the frozen copy. `pinned` changes the committed block.
 * The uncommitted config of the checkout, which the sweep reads, says 50.
 */
function ceilingRepo(pinned = (lr) => { delete lr.sweep_ceiling; }) {
  const repo = realEngineRepo({ patchLocalReview: pinned });
  patchConfig(repo.dir, (lr) => { lr.sweep_ceiling = 50; });
  return repo;
}

const liveNow = (w) => liveStarts(jsonl(w.cursorLedger), NOW);

/** Another session takes `n` live starts when the engine asks for the agent version: after the sweep precheck, before the reservation. Once. */
function arriveBeforeReserve(w, over, n) {
  let done = false;
  const agentVersion = () => {
    if (!done) { done = true; seedLedger(w, Array.from({ length: n }, (_, i) => liveRow(`late-${i}`))); }
    return '2026.11.01-test';
  };
  return { ...over, engineDeps: { agentVersion } };
}

/** The cases of a copy that knows no ceiling: the sweep runs, and the ledger lock still holds the ceiling, the retry included. */
async function ceilingHolds(t, repo) {
  await t.test('control: with room the sweep run completes and takes one start', async () => {
    const { w, over, agentCalls } = realWorld(repo);
    seedLive(w, 48);
    assert.equal(await sweep(w, pinnedArgv(repo), over), SWEEP_EXIT.OK, w.logs.join('\n'));
    assert.deepEqual([agentCalls.length, liveNow(w)], [1, 49]);
  });

  await t.test('two starts arrive after the precheck: the first reservation is refused', async () => {
    const { w, over, agentCalls } = realWorld(repo);
    seedLive(w, 48);
    const exit = await sweep(w, pinnedArgv(repo), arriveBeforeReserve(w, over, 2));
    assert.equal(jsonl(startsFile(w)).length, 1, `the precheck passed, so the start mark was written: ${w.logs.join('\n')}`);
    assert.equal(agentCalls.length, 0, `50 live starts: no start is left for the sweep: ${w.logs.join('\n')}`);
    assert.deepEqual([liveNow(w), exit, reportOf(w).stopped], [50, SWEEP_EXIT.CAP, 'live-cap'], w.logs.join('\n'));
  });

  await t.test('one start arrives during attempt 1: the retry is refused', async () => {
    const { w, over, agentCalls } = realWorld(repo);
    seedLive(w, 48);
    const runAgent = async (spec) => {
      agentCalls.push(spec);
      if (agentCalls.length > 1) return agentRunIn(spec.cwd);
      seedLedger(w, [liveRow('during-attempt')]);
      return { status: null, stdout: '', stderr: '', timedOut: false, error: 'spawn ENOENT', durationMs: 1 };
    };
    await sweep(w, pinnedArgv(repo), { ...over, runAgent });
    assert.equal(agentCalls.length, 1, `49 and 1 more make 50: the retry gets no start: ${w.logs.join('\n')}`);
    assert.equal(liveNow(w), 50);
  });

  await t.test('the ledger cannot be read at the reservation: the pass stops as ledger-unreadable and files no failed run', async () => {
    const { w, over, agentCalls } = realWorld(repo);
    seedLive(w, 1);
    const agentVersion = () => { rmSync(w.cursorLedger, { force: true }); mkdirSync(w.cursorLedger, { recursive: true }); return '2026.11.01-test'; };
    const exit = await sweep(w, pinnedArgv(repo), { ...over, engineDeps: { agentVersion } });
    assert.equal(agentCalls.length, 0, w.logs.join('\n'));
    assert.deepEqual([exit, reportOf(w).stopped, reportOf(w).skipped.failed, sweepLines(w).length], [SWEEP_EXIT.CAP, 'ledger-unreadable', 0, 0], w.logs.join('\n'));
  });
}

test('SF-3b a pinned copy with no sweep_ceiling runs, and the ceiling of the sweep holds under the ledger lock, the retry included', async (t) => {
  // Breaks when: the ceiling is only the read-only precheck of the sweep, comes from the pinned copy, or the engine is not given the bound reserveRun.
  await ceilingHolds(t, ceilingRepo());

  await t.test('a weekly_live_cap below the ceiling is the number held under the lock', async () => {
    const low = ceilingRepo();
    patchConfig(low.dir, (lr) => { lr.weekly_live_cap = 40; });
    const { w, over, agentCalls } = realWorld(low);
    seedLive(w, 38);
    await sweep(w, pinnedArgv(low), arriveBeforeReserve(w, over, 2));
    assert.deepEqual([agentCalls.length, liveNow(w), reportOf(w).stopped], [0, 40, 'live-cap'], w.logs.join('\n'));
  });
});

/** The path F frozen engine (docs/review-engine/decisions.md). It has no sweep_ceiling key and no ceiling code. */
const FROZEN_SHA = '01f63c799af0658dcc20af667427317b887fafd7';
const sourceGit = (args, opts = {}) => spawnSync('git', args, { cwd: REPO_ROOT, windowsHide: true, maxBuffer: 256 * 1024 * 1024, ...opts });

/** A temp repo that holds the frozen engine blob for blob (as the base commit), one PR commit on feat/e2e, and the root config of the sweep. */
function frozenRepo() {
  const dir = tmp('frozen');
  const git = realGit(dir);
  gitOk(git, 'init', '-q', '-b', 'main');
  const files = sourceGit(['ls-tree', '-r', '-z', '--name-only', FROZEN_SHA, '--', 'scripts/github', 'scripts/ratchets', 'review-router.config.json'], { encoding: 'utf8' }).stdout
    .split('\0').filter((f) => f && !f.endsWith('.test.mjs') && !f.split('/').includes('fixtures'));
  for (const rel of files) put(dir, rel, sourceGit(['cat-file', 'blob', `${FROZEN_SHA}:${rel}`]).stdout);
  gitOk(git, 'add', '-A');
  gitOk(git, 'commit', '-q', '-m', 'frozen engine');
  const sha = gitOk(git, 'rev-parse', 'HEAD');
  for (const rel of ['scripts/github/local-review.mjs', 'scripts/github/cursor-review.mjs', 'review-router.config.json']) {
    assert.equal(gitOk(git, 'rev-parse', `${sha}:${rel}`), sourceGit(['rev-parse', `${FROZEN_SHA}:${rel}`], { encoding: 'utf8' }).stdout.trim(), `${rel} is the frozen blob`);
  }
  gitOk(git, 'switch', '-q', '-c', 'feat/e2e');
  put(dir, 'src/app.mjs', 'l1\nl2\nl3\n');
  gitOk(git, 'add', '-A');
  gitOk(git, 'commit', '-q', '-m', 'pr');
  const head = gitOk(git, 'rev-parse', 'HEAD');
  rootConfig(dir);
  return { dir, git, sha, head };
}

test('SF-3h the real frozen engine 01f63c79 runs under the sweep, and its reservations are held to the ceiling', async (t) => {
  // Breaks when: the frozen copy is refused for its missing key, or it reserves with its own reserveRun, not the one the sweep binds.
  if (sourceGit(['cat-file', '-e', `${FROZEN_SHA}^{commit}`]).status !== 0) { t.skip('this clone has no 01f63c79 (a shallow clone): SF-3b covers a copy with no key'); return; }
  const repo = frozenRepo();
  assert.doesNotMatch(readFileSync(path.join(repo.dir, 'scripts', 'github', 'local-review.mjs'), 'utf8'), /sweep_ceiling|sweepCeiling/);
  await ceilingHolds(t, repo);
});

test('SF-3j the end line of the real frozen engine 01f63c79 closes a torn ledger tail first: its end line parses and the torn start still counts', async (t) => {
  // Breaks when: the sweep does not give the engine this checkout's finishRun, so the frozen copy appends its end line onto the torn tail.
  if (sourceGit(['cat-file', '-e', `${FROZEN_SHA}^{commit}`]).status !== 0) { t.skip('this clone has no 01f63c79 (a shallow clone)'); return; }
  const repo = frozenRepo();
  const { w, over, agentCalls } = realWorld(repo);
  seedLive(w, 1);
  const runAgent = async (spec) => {
    agentCalls.push(spec);
    // Another writer dies after a complete start line and before its newline.
    appendFileSync(w.cursorLedger, JSON.stringify(liveRow('torn-start', { ref: 'branch-other' })));
    return agentRunIn(spec.cwd);
  };
  assert.equal(await sweep(w, pinnedArgv(repo), { ...over, runAgent }), SWEEP_EXIT.OK, w.logs.join('\n'));
  assert.equal(agentCalls.length, 1, w.logs.join('\n'));
  const { entries, damaged } = readLedger(w.cursorLedger);
  const ownEnds = entries.filter((e) => e.phase === 'end' && e.engineSha === repo.sha);
  assert.deepEqual(
    [damaged, ownEnds.length, countRuns(entries, { now: NOW, ref: 'branch-other' })], [0, 1, 1],
    '[damaged lines, parsed end lines of the frozen run, counted torn-tail starts]',
  );
});

test('SF-3c a missing or bad local_review.sweep_ceiling in the sweep\'s own config refuses the sweep: no ledger start and no start mark', async (t) => {
  // Breaks when: the ceiling has a default in code, is read from the pinned copy, or is checked only after the start mark.
  const refusedSweep = (w, exit) => {
    assert.equal(existsSync(startsFile(w)), false, `no start mark: ${w.logs.join('\n')}`);
    assert.equal(existsSync(w.cursorLedger), false, 'no ledger start');
    assert.equal(exit, SWEEP_EXIT.FAILED, w.logs.join('\n'));
    assert.equal(w.logs.filter((l) => /sweep_ceiling/.test(l)).length, 1, w.logs.join('\n'));
  };
  const cases = [
    ['missing key', (lr) => { delete lr.sweep_ceiling; }],
    ['zero', (lr) => { lr.sweep_ceiling = 0; }],
    ['the text "50"', (lr) => { lr.sweep_ceiling = '50'; }],
    ['a fraction', (lr) => { lr.sweep_ceiling = 49.5; }],
  ];
  for (const [label, patch] of cases) {
    await t.test(`${label}, with a good key in the pinned copy`, async () => {
      const repo = ceilingRepo((lr) => { lr.sweep_ceiling = 50; });
      patchConfig(repo.dir, patch);
      const { w, over, agentCalls } = realWorld(repo);
      refusedSweep(w, await sweep(w, pinnedArgv(repo), over));
      assert.equal(agentCalls.length, 0);
    });
  }

  await t.test('no config file: a sweep is refused, with a target and with none', async () => {
    for (const pulls of [[pullOf(1)], []]) {
      const w = world({ pulls });
      rmSync(path.join(w.root, 'review-router.config.json'));
      refusedSweep(w, await sweep(w));
      assert.equal(stubCalls().length, 0);
    }
  });

  await t.test('the number is the one of the sweep\'s config: 10 there stops at 9 live starts although the pinned copy says 50', async () => {
    const repo = ceilingRepo((lr) => { lr.sweep_ceiling = 50; });
    patchConfig(repo.dir, (lr) => { lr.sweep_ceiling = 10; });
    const { w, over, agentCalls } = realWorld(repo);
    seedLedger(w, Array.from({ length: 9 }, (_, i) => liveRow(i)));
    const exit = await sweep(w, pinnedArgv(repo), over);
    assert.equal(agentCalls.length, 0, `9 + 1 + 1 passes 10: ${w.logs.join('\n')}`);
    assert.equal(exit, SWEEP_EXIT.CAP);
    assert.equal(existsSync(startsFile(w)), false);
  });
});

test('SF-3d adding local_review.sweep_ceiling leaves bandVersion unchanged', (t) => {
  // Passes today. Breaks when: bandVersion starts to hash local_review, or the key is shipped inside the matrix block.
  const real = JSON.parse(readFileSync(REAL_CONFIG, 'utf8'));
  const repo = engineRepo();
  repo.commit('seed');
  const versionsWith = (ceiling) => {
    const cfg = structuredClone(real);
    if (ceiling === undefined) delete cfg.local_review.sweep_ceiling; else cfg.local_review.sweep_ceiling = ceiling;
    put(repo.dir, 'review-router.config.json', `${JSON.stringify(cfg)}\n`);
    gitOk(repo.git, 'commit', '-q', '-a', '-m', `sweep_ceiling ${ceiling}`);
    return realComputeVersions({ sha: gitOk(repo.git, 'rev-parse', 'HEAD'), root: repo.dir, git: repo.git });
  };
  const without = versionsWith(undefined);
  const withKey = versionsWith(50);
  assert.equal(withKey.bandVersion, without.bandVersion);
  assert.equal(bandVersion({ files: withKey.bandFiles, matrix: real.matrix }), without.bandVersion, 'the real matrix block');
  assert.equal(Object.hasOwn(real.matrix, 'sweep_ceiling'), false);
  t.diagnostic(`engineVersion without the key ${without.engineVersion}, with the key ${withKey.engineVersion}`);
});

test('SF-3e a head with a shadow record whose sweep start is refused after the start mark is still read by READY', async (t) => {
  // Breaks when: a refused sweep start leaves state that makes READY drop the shadow record at the marked head.
  const repo = ceilingRepo();
  const readsShadow = (w, shadow) => {
    const ready = readyAt(w, repo.head);
    assert.deepEqual([ready.state, ready.runId], ['ok', shadow.runId], JSON.stringify(ready.ignored));
  };

  await t.test('control: a ref-cap refusal after the mark leaves the shadow record readable, through its finish line', async () => {
    const rw = realWorld(repo);
    const { w, over, agentCalls } = rw;
    const shadow = await shadowRun(repo, rw);
    seedLedger(w, Array.from({ length: 8 }, (_, i) => liveRow(`ref-${i}`, { ref: 'branch-feat-e2e' })));
    await sweep(w, pinnedArgv(repo), over);
    assert.equal(jsonl(startsFile(w)).length, 1);
    assert.equal(agentCalls.length, 1, 'only the shadow run used the agent');
    assert.equal(reportOf(w).skipped.perBranchCap, 1);
    readsShadow(w, shadow);
    rmSync(listFile(w));
    assert.equal(readyAt(w, repo.head).state, 'missing', 'with the mark and no finish line READY drops the record');
  });

  await t.test('a sweep-ceiling refusal under the lock leaves the shadow record readable', async () => {
    const rw = realWorld(repo);
    const { w, over, agentCalls } = rw;
    const shadow = await shadowRun(repo, rw);
    seedLive(w, 47);
    assert.equal(liveNow(w), 48, 'the shadow start is a live start');
    await sweep(w, pinnedArgv(repo), arriveBeforeReserve(w, over, 2));
    assert.equal(jsonl(startsFile(w)).length, 1, `the precheck passed, so the start mark was written: ${w.logs.join('\n')}`);
    readsShadow(w, shadow);
    assert.equal(agentCalls.length, 1, `the sweep start was refused: ${w.logs.join('\n')}`);
    assert.equal(liveNow(w), 50);
  });
});

test('SF-3g a sweep-ceiling refusal of the engine stops the pass as live-cap; it is not counted as a busy slot', async (t) => {
  // Breaks when: the sweep reads the refusal as a busy slot, so it goes on to ask the engine for every later head.
  const stoppedAsLiveCap = (w, exit) => {
    assert.deepEqual([exit, reportOf(w).stopped, reportOf(w).skipped.busy], [SWEEP_EXIT.CAP, 'live-cap', 0], w.logs.join('\n'));
  };

  await t.test('stub engine: no later head is asked', async () => {
    const w = world({ pulls: [pullOf(1, { result: 'sweep-ceiling' }), pullOf(2, { result: 'sweep-ceiling' })] });
    const exit = await sweep(w);
    assert.equal(stubCalls().length, 1, w.logs.join('\n'));
    stoppedAsLiveCap(w, exit);
  });

  await t.test('real pinned engine: the sweep reads the refusal text the engine gives', async () => {
    const repo = ceilingRepo();
    const { w, over } = realWorld(repo);
    seedLive(w, 48);
    stoppedAsLiveCap(w, await sweep(w, pinnedArgv(repo), arriveBeforeReserve(w, over, 2)));
  });
});

test('SF-3i an engine answer of ledger-unreadable (exit 1 or exit 3) stops the pass as ledger-unreadable and files no failed run', async (t) => {
  // Breaks when: the refusal is filed as a failed run or read as a busy slot, so the pass goes on, and two such lines block the head.
  for (const result of ['ledger-exit1', 'ledger-exit3']) {
    await t.test(result, async () => {
      const w = world({ pulls: [pullOf(1, { result }), pullOf(2, { result })] });
      const exit = await sweep(w);
      assert.equal(stubCalls().length, 1, w.logs.join('\n'));
      const r = reportOf(w);
      assert.deepEqual([exit, r.stopped, r.skipped.failed, r.skipped.busy, r.runs.length, existsSync(listFile(w))], [SWEEP_EXIT.CAP, 'ledger-unreadable', 0, 0, 0, false], w.logs.join('\n'));
    });
  }
});

test('T18c reader earlierTargets:a via:"pre-pr" line at an earlier CLI-Major head does not stop the earlier-head run', async () => {
  // Breaks when: the earlier-head list reads a pre-pr line as an earlier sweep run of the head.
  const { w, early, earlyRuns } = earlierWorld([]);
  seedList(w, [prePrLine({ head: early })]);
  assert.equal(await sweep(w), SWEEP_EXIT.OK, w.logs.join('\n'));
  assert.equal(earlyRuns(), 1, 'the earlier head ran');
});

test('T18d reader cliBands: the band of a via:"pre-pr" line is the band of its head in the CLI window', async () => {
  // Breaks when: the band map ignores a line with no sweep fields, or the line breaks the window.
  const { w, early } = earlierWorld([]);
  seedList(w, [prePrLine({ head: early, band: 'MID' })]);
  assert.equal(await sweep(w, ['--pairs-only']), SWEEP_EXIT.OK, w.logs.join('\n'));
  const cli = reportOf(w).window.cli;
  assert.deepEqual(Object.keys(cli.byBand), ['MID'], JSON.stringify(cli));
});
