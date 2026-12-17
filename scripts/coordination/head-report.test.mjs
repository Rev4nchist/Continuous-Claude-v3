/**
 * head-report.test.mjs -- card coord-seat-head-report (plan .claudedocs/coordination/seat-scale/plan-v2.md, section 4 step 1).
 *
 * The command runs against a real temp git repo with a real bare "fork" remote and a temp seat-facts store. Two children are stubs through seams that
 * are read only when HEAD_REPORT_ALLOW_ENV is exactly "1": the pre-pr preflight (HEAD_REPORT_PREPR_CLI) and the review-engine program CLI
 * (HEAD_REPORT_PROGRAM_CLI). scan-listed.mjs runs for real against a synthetic list (--list-root). Ids are made up, as in scan-listed.test.mjs.
 *
 * How each row can fail (the change that breaks it is named in the row):
 *   H1  a merge-only head is not kept, or no go-kept row is written          (drop the checkGo call)
 *   H2  a named next commit inside its limit is not kept                      (drop the checkGo call)
 *   H3  a file outside the go row's list is not flagged, or not at the top    (drop the outside list)
 *   H4  a first head with no go row hides files, or does not say so           (list only the go row files)
 *   H5  a listed id in the summary passes, or the token is printed            (skip the scan, or echo the child output)
 *   H6  a large diff gives more than forty lines                              (drop the line cap)
 *   H7  a head behind fork/main does not stop on line one                     (drop the behind count)
 *   H8  a failed fetch does not stop                                          (ignore the fetch status)
 *   H9  a listed id in --critic or --ask passes, or the text is printed       (skip the scan of builder text)
 *   H10 no --body hides that the preflight did not run                        (drop the NOT RUN line)
 *   H11 the command writes a go row, or no head-report row                    (write kind go)
 *   H12 a review-engine lane ignores program.mjs check --diff                 (skip the child process)
 *   H13 a failed preflight does not show or does not set the exit code        (ignore the preflight result)
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeTempDir, registerTempCleanup } from '../lib/temp-tracker.mjs';
import { readRows, writeRow } from './seat-facts.mjs';
import { GIT } from './test-git.mjs';
import { DATASET_REL, EVAL_CONFIG_REL, GOLD_DIR_REL } from './board-mask.mjs';

registerTempCleanup();

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, 'head-report.mjs');
const LANE = 'coord-demo';
const HOLD4 = '4711'; // a made-up holdout PR number (the list below holds it)

// ---------- fixtures ----------

// Fixed dates: every commit of a test repo has the same hash on every run (a random head once made H2 flaky: its digits met a listed number).
const FIXED_DATE = '2026-01-01T00:00:00Z';
const git = (cwd, ...args) => {
  const r = spawnSync(GIT, ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_DATE: FIXED_DATE, GIT_COMMITTER_DATE: FIXED_DATE } });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const write = (dir, rel, text) => { mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); writeFileSync(path.join(dir, rel), text); };
const lines = (n, tag = 'x') => `${Array.from({ length: n }, (_, i) => `${tag}${i}`).join('\n')}\n`;
const commit = (dir, msg) => { git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', msg); return git(dir, 'rev-parse', 'HEAD'); };

/**
 * The work repo and its bare fork remote are built once (17 git calls, about 70 ms each) and copied for each test (card coord-tests-slowdown).
 * The copy keeps every hash (fixed dates). Only the fork url holds a path, so each test sets it to its own bare folder.
 */
let template = null;
function buildTemplate() {
  const root = makeTempDir('head-report-tpl-');
  const bare = path.join(root, 'fork.git');
  const dir = path.join(root, 'repo');
  mkdirSync(dir);
  git(root, 'init', '-q', '--bare', '-b', 'main', '--template=', bare);
  git(dir, 'init', '-q', '-b', 'main', '--template=');
  write(dir, 'base.txt', 'base\n');
  const A = commit(dir, 'A');
  git(dir, 'remote', 'add', 'fork', bare);
  git(dir, 'push', '-q', 'fork', 'main');
  git(dir, 'fetch', '-q', 'fork');
  write(dir, '.git/info/exclude', '.claude/cache/\n');
  git(dir, 'checkout', '-q', '-b', 'work');
  write(dir, 'card.mjs', lines(10, 'c'));
  write(dir, 'card.test.mjs', lines(10, 't'));
  const G = commit(dir, 'G');
  return { bare, dir, A, G };
}

/** A work repo on branch work (fork/main at A), with a bare fork remote. G adds card.mjs and card.test.mjs. */
function makeRepo() {
  template ??= buildTemplate();
  const { A, G } = template;
  const root = makeTempDir('head-report-');
  const bare = path.join(root, 'fork.git');
  const dir = path.join(root, 'repo');
  const other = path.join(root, 'other');
  cpSync(template.bare, bare, { recursive: true });
  cpSync(template.dir, dir, { recursive: true });
  git(dir, 'remote', 'set-url', 'fork', bare);
  let n = 0;
  /** A new commit on fork/main made by another clone. It does not fetch: the command under test must. */
  const mainStep = () => {
    n += 1;
    if (!existsSync(other)) git(root, 'clone', '-q', bare, other);
    git(other, 'pull', '-q', 'origin', 'main');
    write(other, `main-${n}.txt`, `main ${n}\n`);
    commit(other, `M${n}`);
    git(other, 'push', '-q', 'origin', 'main');
  };
  const mergeMain = () => { git(dir, 'fetch', '-q', 'fork'); git(dir, 'merge', '-q', '--no-ff', '-m', 'merge main', 'refs/remotes/fork/main'); return git(dir, 'rev-parse', 'HEAD'); };
  const edit = (rel, count, msg) => { write(dir, rel, lines(count, `e${msg}`)); return commit(dir, msg); };
  /** The fork remote now points at a folder that is not a repo: git fetch fork fails, the old fork/main ref stays. */
  const breakRemote = () => git(dir, 'remote', 'set-url', 'fork', path.join(root, 'no-such-remote.git'));
  return { root, dir, A, G, mainStep, mergeMain, edit, breakRemote };
}

/** The list of every three-digit number, so a head hash that holds a standalone three-digit run always meets a listed number (row H15e). */
const HUNDRED = 10 * 10; // computed: the scan reads a written three-digit number as a possible id
const ALL_THREE_DIGIT = Array.from({ length: 9 * HUNDRED }, (_, i) => ({ pr: i + HUNDRED }));

/** A synthetic list root for scan-listed (one holdout PR). With big: every three-digit number is a reserve number. */
function listRoot(big = false) {
  const root = makeTempDir('head-report-list-');
  write(root, DATASET_REL, JSON.stringify({ prs: [{ pr: Number(HOLD4) }], findings: [{ pr: Number(HOLD4), comment_id: 1234567890 }] }));
  write(root, EVAL_CONFIG_REL, JSON.stringify({ reserve: big ? ALL_THREE_DIGIT : [{ pr: 555 }], holdoutExclude: [] }));
  mkdirSync(path.join(root, GOLD_DIR_REL), { recursive: true });
  write(root, `${GOLD_DIR_REL}/rows.json`, JSON.stringify([{ target: { pr: 9876, sha40: 'abcdef0123456789abcdef0123456789abcdef01' } }]));
  return root;
}

/** Stubs for the two child processes, and the env that points the command at a temp store. */
function makeEnv(repo, { bigList = false } = {}) {
  const root = makeTempDir('head-report-env-');
  const store = path.join(root, 'rows');
  const prepr = path.join(root, 'stub-prepr.mjs');
  const program = path.join(root, 'stub-program.mjs');
  const log = path.join(root, 'stub.log');
  writeFileSync(prepr, [
    "import fs from 'node:fs';",
    "fs.appendFileSync(process.env.STUB_LOG, `prepr ${process.argv.slice(2).join(' ')}\\n`);",
    "const ok = process.env.STUB_PREPR_OK !== '0';",
    "console.log(JSON.stringify({ ok, preflight: true, head: 'x', branch: 'work', results: [{ step: 'git:behind', status: ok ? 'PASS' : 'FAIL', detail: ok ? 'ok' : 'stub failure' }] }));",
    'process.exit(ok ? 0 : 1);',
  ].join('\n'));
  writeFileSync(program, [
    "import fs from 'node:fs';",
    "fs.appendFileSync(process.env.STUB_LOG, `program ${process.argv.slice(2).join(' ')}\\n`);",
    "if (process.env.STUB_PROGRAM_MODE === 'empty') { console.error('program.mjs: git show main:docs/review-engine/map.md: fatal: path does not exist'); process.exit(1); }",
    "if (process.env.STUB_PROGRAM_MODE === 'worktree') { console.error('refused: this is a linked worktree. Run from the primary checkout'); process.exit(3); }",
    "console.log('files: 2 base aaaa branch bbbb');",
    "console.log('OUTSIDE zzz-outside.mjs');",
    "console.log('RESULT diff-outside-owns 1');",
    'process.exit(1);',
  ].join('\n'));
  const env = (extra = {}) => ({ ...process.env, HEAD_REPORT_ALLOW_ENV: '1', SEAT_FACTS_ALLOW_ENV: '1', SEAT_FACTS_DIR: store, SEAT_FACTS_LSREMOTE: 'MATCH', HEAD_REPORT_PREPR_CLI: prepr, HEAD_REPORT_PROGRAM_CLI: program, STUB_LOG: log, ...extra });
  const body = path.join(root, 'body.md');
  writeFileSync(body, 'GREEN: stub\n');
  const list = listRoot(bigList);
  const summary = (extra = '') => write(repo.dir, '.claude/cache/pre-pr/summary.md', [
    'Branch: work', `Head: ${git(repo.dir, 'rev-parse', 'HEAD')}`, 'Base: main', `Problem: demo problem${extra}`, 'Change: demo change.',
    'You will see: nothing.', 'Risk: Low, test only.', 'Not included: nothing.', 'Impact: none.',
  ].join('\n') + '\n');
  /** Runs head-report in the repo. A fresh summary of the current head is written first unless noSummary. */
  const run = (args = [], { extraEnv = {}, noSummary = false, summaryExtra = '', lane = LANE } = {}) => {
    if (!noSummary) summary(summaryExtra);
    const r = spawnSync(process.execPath, [SCRIPT, '--lane', lane, '--list-root', list, ...args], { cwd: repo.dir, encoding: 'utf8', env: env(extraEnv), timeout: 120_000 });
    const out = `${r.stdout}`;
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, all: `${r.stdout}${r.stderr}`, lines: out.split('\n').filter((l, i, a) => l !== '' || i < a.length - 1), logText: existsSync(log) ? readFileSync(log, 'utf8') : '' };
  };
  const goRow = (head, files, facts = {}, lane = LANE) => writeRow({
    kind: 'go', lane, head, files, result: 'PASS', writer: 'test seat', facts: { sessionId: 's', nextFiles: [], nextMaxLines: null, allowControlPlane: false, ...facts },
  }, { env: env() });
  const rowsOf = (kind) => readRows({ kind }, { env: env() });
  return { root, store, log, body, list, run, goRow, rowsOf, env };
}

const idx = (res, re) => res.lines.findIndex((l) => re.test(l));

// ---------- H1 to H4: the go row and the file list ----------

test('H1: a merge-only head prints GO KEPT, writes one go-kept row and exits 0', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  e.goRow(repo.G, ['card.mjs', 'card.test.mjs']);
  repo.mainStep();
  repo.mergeMain();
  const r = e.run(['--body', e.body]);
  assert.equal(r.status, 0, r.all);
  assert.match(r.stdout, /^GO KEPT v7\.10 /m, 'GO KEPT is a line of its own, above STEPS');
  assert.ok(idx(r, /^GO KEPT/) < idx(r, /^STEPS$/));
  assert.equal(e.rowsOf('go-kept').length, 1, 'one go-kept row');
  assert.equal(e.rowsOf('head-report').length, 0, 'a kept head writes no head-report row');
});

test('H2: a named next commit inside its limit prints GO KEPT and writes a go-kept row', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  e.goRow(repo.G, ['card.mjs', 'card.test.mjs'], { nextFiles: ['card.mjs'], nextMaxLines: 90 });
  repo.edit('card.mjs', 10, 'next');
  const r = e.run(['--body', e.body]);
  assert.equal(r.status, 0, r.all);
  assert.match(r.stdout, /^GO KEPT next-commit /m, 'GO KEPT is a line of its own');
  assert.equal(e.rowsOf('head-report').length, 0, 'a kept head writes no head-report row');
  const kept = e.rowsOf('go-kept');
  assert.equal(kept.length, 1);
  assert.equal(kept[0].row.facts.via, 'next-commit');
});

test('H3: a file outside the go row list is flagged above the HEAD line', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  e.goRow(repo.G, ['card.mjs']);
  write(repo.dir, 'other.mjs', lines(3, 'o'));
  repo.edit('card.mjs', 11, 'second');
  const r = e.run(['--body', e.body]);
  assert.equal(r.status, 1, r.all);
  const outside = idx(r, /OUTSIDE.*other\.mjs/);
  assert.ok(outside >= 0, `an OUTSIDE line for other.mjs: ${r.stdout}`);
  assert.equal(idx(r, /OUTSIDE.*card\.mjs/), -1, 'a file in the go row list is not flagged');
  assert.ok(idx(r, /^HEAD /) >= 0, 'a HEAD line exists');
  assert.ok(outside < idx(r, /^HEAD /), 'the flagged line comes before the HEAD line');
});

test('H4: a first head with no go row lists every file and says no file list yet', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  const r = e.run(['--body', e.body]);
  assert.equal(r.status, 0, r.all);
  assert.match(r.stdout, /no file list yet/);
  assert.match(r.stdout, /scan summary PASS/, 'the scan really ran on the summary');
  assert.match(r.stdout, /scan diff PASS/, 'the scan really ran on the diff');
  assert.match(r.stdout, /card\.mjs/);
  assert.match(r.stdout, /card\.test\.mjs/);
  assert.match(r.stdout, /^HEAD [0-9a-f]{8} on work, 0 behind fork\/main$/m);
});

// ---------- H5, H9: the listed-id scan ----------

test('H5: a listed id in the summary gives a scan FAIL, exit 1, and the token is in no output', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  const r = e.run(['--body', e.body], { summaryExtra: ` for PR ${HOLD4}` });
  assert.equal(r.status, 1, r.all);
  assert.match(r.stdout, /scan.*FAIL/);
  assert.ok(!r.all.includes(HOLD4), 'the token is not printed');
});

test('H9: a listed id in --critic or --ask gives a FAIL line with the rule name and a count, and the text is not printed', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  const r = e.run(['--body', e.body, '--critic', `found PR ${HOLD4} in the log`, '--ask', 'plain ask']);
  assert.equal(r.status, 1, r.all);
  assert.match(r.stdout, /^CRITIC FAIL.*rule.*hit/m);
  assert.ok(!r.all.includes(HOLD4), 'the token is not printed');
  assert.ok(!r.all.includes('in the log'), 'the text of the failed line is not printed');
  assert.match(r.stdout, /^ASK plain ask$/m, 'a clean builder line is printed as given');
});

test('H14: a listed id in an added line of the diff gives a scan diff FAIL; a clean diff passes, and a blob hash line never counts', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  const clean = e.run(['--body', e.body]);
  assert.match(clean.stdout, /scan diff PASS/, 'a clean diff passes (its index lines are not scanned)');
  write(repo.dir, 'leak.txt', `see PR ${HOLD4}\n`);
  commit(repo.dir, 'leak');
  const r = e.run(['--body', e.body]);
  assert.equal(r.status, 1, r.all);
  assert.match(r.stdout, /scan diff FAIL \(rules pr-ref, 1 hit/);
  assert.ok(!r.all.includes(HOLD4), 'the token is not printed');
});

// ---------- H6: the line cap ----------

test('H6: a large diff still gives forty lines or fewer, with a count of cut lines', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  const many = 20 * 10; // a computed count: the scan reads a written three-digit number as a possible id
  for (let i = 0; i < many; i += 1) write(repo.dir, `many/f${i}.txt`, 'x\n');
  commit(repo.dir, 'many');
  const r = e.run(['--body', e.body]);
  assert.ok(r.lines.length <= 40, `${r.lines.length} lines`);
  assert.ok(r.lines.length > 5, r.all);
  assert.match(r.stdout, /cut \d+ line/);
  assert.match(r.stdout, new RegExp(`^STAT ${many + 2} files`, 'm'));
});

// ---------- H7, H8: the fetch and the behind count ----------

test('H7: a head behind fork/main prints STOP on line one and exits 1', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  repo.mainStep();
  const r = e.run(['--body', e.body]);
  assert.equal(r.status, 1, r.all);
  assert.match(r.lines[0], /^STOP .*1 behind fork\/main/);
  assert.match(r.stdout, /^HEAD [0-9a-f]{8} on work, 1 behind fork\/main$/m);
});

test('H8: a failed fetch is a STOP on line one, exit 1', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  repo.breakRemote();
  const r = e.run(['--body', e.body]);
  assert.equal(r.status, 1, r.all);
  assert.match(r.lines[0], /^STOP .*fetch/i);
});

// ---------- H10, H13: the preflight ----------

test('H10: no --body prints NOT RUN, no body above the HEAD line, and does not set the exit code', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  const r = e.run([]);
  assert.equal(r.status, 0, r.all);
  const flagged = idx(r, /NOT RUN.*no body/);
  assert.ok(flagged >= 0, r.stdout);
  assert.ok(flagged < idx(r, /^HEAD /));
  assert.ok(!/prepr/.test(r.logText), 'the preflight child did not run');
});

test('H13: a failed preflight shows in the block and sets exit 1; the child gets --preflight and never a run flag', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  const r = e.run(['--body', e.body], { extraEnv: { STUB_PREPR_OK: '0' } });
  assert.equal(r.status, 1, r.all);
  assert.match(r.stdout, /preflight.*FAIL/);
  assert.match(r.logText, /--preflight/);
  assert.ok(!/--keep-going|--wait-lock/.test(r.logText), 'no full pre-pr flags');
});

// ---------- H11, H12: rows, review-engine lanes ----------

test('H11: a plain head writes one head-report row and never a go row', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  const r = e.run(['--body', e.body]);
  assert.equal(r.status, 0, r.all);
  const rows = e.rowsOf('head-report');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].row.head, git(repo.dir, 'rev-parse', 'HEAD'));
  assert.equal(rows[0].row.lane, LANE);
  assert.equal(e.rowsOf('go').length, 0, 'no go row');
});

test('H12: a review-engine lane takes its outside files from program.mjs check --diff', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  const res = e.run(['--body', e.body], { lane: 're-demo' });
  assert.equal(res.status, 1, res.all);
  assert.match(res.stdout, /OUTSIDE zzz-outside\.mjs/);
  assert.match(readFileSync(e.log, 'utf8'), /program check --diff re-demo/);
});

// ---------- H15 to H21: CLI run 1 findings and the H2 flake (seat ruling 21:42 CST, one push) ----------
//   H15  the mask changes more than the head sha, or misses a prefix of it         (mask every digit run, or only the full sha)
//   H15e a head hash with a listed-shaped digit run fails the summary scan         (drop the mask)
//   H16  a program.mjs error with no RESULT line reads as a clean outside list     (accept exit 1 with no output)
//   H17  program.mjs gets no --base, so it uses local main                         (drop --base)
//   H18  a refusal from a linked worktree gives no cause line                      (drop the cause text)
//   H19  an added line that starts with two plus signs is not scanned              (drop lines that start with +++)
//   H20  a summary detail that holds a listed id is printed                        (print the detail as it is)

const SHA_RUN = '0bcc6a8a1d3b555ae92f4c7b01aa3d9e6f5c2b8d'; // holds a standalone 555, a listed-shaped run
const SHA_PLAIN = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0'; // holds no run of three digits
const STANDALONE = /(?<![0-9])[0-9]{3}(?![0-9])/;

/** Commits empty commits with fixed dates until the head hash satisfies want(sha): the same head on every run. */
function commitUntil(dir, want) {
  for (let i = 0; i < 6 * HUNDRED; i += 1) {
    git(dir, 'commit', '-q', '--allow-empty', '-m', `try ${i}`);
    const sha = git(dir, 'rev-parse', 'HEAD');
    if (want(sha)) return sha;
    git(dir, 'reset', '-q', '--hard', 'HEAD~1');
  }
  throw new Error('no head hash found in the tries');
}

test('H15: the head mask hides only the head sha of the run: the full sha, a prefix of seven or more, as whole tokens', async () => {
  const { maskHead } = await import('./head-report.mjs');
  assert.equal(maskHead(`Head: ${SHA_RUN}\nProblem: see 555`, SHA_RUN), 'Head: <head>\nProblem: see 555', 'only the sha; other digits stay');
  assert.equal(maskHead(`Head: ${SHA_RUN.slice(0, 7)}`, SHA_RUN), 'Head: <head>', 'a prefix of seven characters');
  assert.equal(maskHead(`Head: ${SHA_PLAIN}`, SHA_RUN), `Head: ${SHA_PLAIN}`, 'another sha is not masked');
  assert.equal(maskHead(`x${SHA_RUN}y`, SHA_RUN), `x${SHA_RUN}y`, 'not a whole token');
  assert.equal(maskHead(`Head: ${SHA_RUN.slice(0, 6)}`, SHA_RUN), `Head: ${SHA_RUN.slice(0, 6)}`, 'six characters are too short to be a head');
});

test('H15e: a head hash with a listed-shaped digit run passes the summary scan, and the fixture really holds one', () => {
  const repo = makeRepo(); const e = makeEnv(repo, { bigList: true });
  const sha = commitUntil(repo.dir, (s) => STANDALONE.test(s));
  const direct = spawnSync(process.execPath, [path.join(HERE, 'scan-listed.mjs'), '--json', '--root', e.list, '-'], { input: `Head: ${sha}\n`, encoding: 'utf8' });
  assert.equal(direct.status, 1, 'the unmasked Head line is a scan hit: the fixture is real');
  const r = e.run(['--body', e.body]);
  assert.equal(r.status, 0, r.all);
  assert.match(r.stdout, /scan summary PASS/);
  const plain = makeRepo(); const e2 = makeEnv(plain, { bigList: true });
  commitUntil(plain.dir, (s) => !/[0-9]{3}/.test(s));
  const r2 = e2.run(['--body', e2.body]);
  assert.equal(r2.status, 0, r2.all);
  assert.match(r2.stdout, /scan summary PASS/, 'a head with no run passes too');
});

test('H16: program.mjs that exits 1 with no RESULT line is a FLAG, not an empty outside list', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  const r = e.run(['--body', e.body], { lane: 're-demo', extraEnv: { STUB_PROGRAM_MODE: 'empty' } });
  assert.equal(r.status, 1, r.all);
  assert.match(r.stdout, /^FLAG program\.mjs check --diff gave no result/m);
});

test('H17: program.mjs gets --base refs/remotes/fork/main, so a stale local main changes nothing', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  e.run(['--body', e.body], { lane: 're-demo' });
  assert.match(readFileSync(e.log, 'utf8'), /program check --diff re-demo --branch [0-9a-f]{40} --base refs\/remotes\/fork\/main/);
});

test('H18: a refusal from a linked worktree prints its cause and the way out', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  const r = e.run(['--body', e.body], { lane: 're-demo', extraEnv: { STUB_PROGRAM_MODE: 'worktree' } });
  assert.equal(r.status, 1, r.all);
  assert.match(r.stdout, /^FLAG .*linked worktree.*primary checkout/m);
});

test('H19: an added line that starts with two plus signs is scanned', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  write(repo.dir, 'inc.js', `++counter; // PR ${HOLD4}\n`);
  commit(repo.dir, 'inc');
  const r = e.run(['--body', e.body]);
  assert.equal(r.status, 1, r.all);
  assert.match(r.stdout, /scan diff FAIL \(rules pr-ref/);
  assert.ok(!r.all.includes(HOLD4), 'the token is not printed');
});

test('H21: a line count that equals a listed number does not withhold a PASS detail', () => {
  const repo = makeRepo(); const e = makeEnv(repo, { bigList: true });
  write(repo.dir, 'long.txt', 'y\n'.repeat(HUNDRED + 50));
  commit(repo.dir, 'long');
  const r = e.run(['--body', e.body]);
  assert.equal(r.status, 0, r.all);
  assert.match(r.stdout, /summary PASS summary matches/, 'the detail is printed, its counts are not read as ids');
  assert.ok(!/withheld/.test(r.stdout));
});

test('H22: a summary with no Impact line raises no FLAG and exits 0', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  write(repo.dir, '.claude/cache/pre-pr/summary.md', [
    'Branch: work', `Head: ${git(repo.dir, 'rev-parse', 'HEAD')}`, 'Base: main', 'Problem: demo problem', 'Change: demo change.',
    'You will see: nothing.', 'Risk: Low, test only.', 'Not included: nothing.',
  ].join('\n') + '\n');
  const r = e.run(['--body', e.body], { noSummary: true });
  assert.equal(r.status, 0, r.all);
  assert.ok(!/^FLAG summary/m.test(r.stdout), r.stdout);
});

test('H20: a summary detail that holds a listed id is withheld, the FLAG line stays', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  write(repo.dir, '.claude/cache/pre-pr/summary.md', [
    `Branch: PR ${HOLD4}`, `Head: ${git(repo.dir, 'rev-parse', 'HEAD')}`, 'Base: main', 'Problem: demo problem', 'Change: demo change.',
    'You will see: nothing.', 'Risk: Low, test only.', 'Not included: nothing.', 'Impact: none.',
  ].join('\n') + '\n');
  const r = e.run(['--body', e.body], { noSummary: true });
  assert.equal(r.status, 1, r.all);
  assert.ok(!r.all.includes(HOLD4), 'the listed id of the Branch line is not printed');
  assert.match(r.stdout, /^FLAG summary /m);
  assert.match(r.stdout, /withheld/);
});

// ---------- F1 to F6: CLI run 3 findings (card head-report-fail-closed) ----------
//   F1  a GO check that throws still passes the report                              (drop the go.error flag)
//   F2  a file name that holds a listed id is printed or stored                     (print or store the raw path)
//   F3  a path with non-ASCII characters is compared in its quoted form              (drop numstat -z)
//   F4  an external diff driver hides an added line from the scan                    (drop --no-ext-diff)
//   F5  a failed fetch with no fork/main ref gives exit 2 and no STOP block          (throw before the STOP line)
//   F6  the child check gets the branch name, not the captured head                  (pass the branch)

const NAME_ID = `PR ${HOLD4} notes.txt`; // a file name that holds a listed id

test('F1: a GO check that throws is a FLAG and exit 1, and a FAIL head-report row is written', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  e.goRow(repo.G, []); // no card files: the V7.10 check of a merge head cannot run and checkGo throws
  repo.mainStep();
  repo.mergeMain();
  const r = e.run(['--body', e.body]);
  assert.match(r.stdout, /^ {2}go ERROR /m, `the setup must make checkGo throw: ${r.all}`);
  assert.equal(r.status, 1, r.all);
  assert.match(r.stdout, /^FLAG go check error/m);
  assert.equal(e.rowsOf('head-report')[0]?.row.result, 'FAIL');
});

test('F2: a file name that holds a listed id is withheld in FILES, in OUTSIDE and in the stored row', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  e.goRow(repo.G, ['card.mjs']);
  write(repo.dir, NAME_ID, 'plain text\n');
  commit(repo.dir, 'named');
  const r = e.run(['--body', e.body]);
  assert.equal(r.status, 1, r.all);
  assert.ok(!r.all.includes(HOLD4), `the token is not printed: ${r.all}`);
  assert.match(r.stdout, /^FLAG file name withheld/m);
  assert.match(r.stdout, /^OUTSIDE \[name withheld/m, 'the outside file is still counted, with a placeholder');
  assert.ok(!JSON.stringify(e.rowsOf('head-report')).includes(HOLD4), 'the row does not hold the token');
});

test('F3: a path with a non-ASCII character is compared and stored as it is', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  const name = 'caf\u00e9.md';
  e.goRow(repo.G, ['card.mjs', 'card.test.mjs', name]);
  write(repo.dir, name, 'x\n');
  commit(repo.dir, 'accent');
  const r = e.run(['--body', e.body]);
  assert.equal(r.status, 0, `an allowed file is not OUTSIDE: ${r.all}`);
  assert.ok(!/OUTSIDE/.test(r.stdout));
  assert.ok(e.rowsOf('head-report')[0].row.files.includes(name), 'the row holds the literal path');
});

test('F4: an external diff driver cannot hide an added line from the scan', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  const ext = path.join(e.root, 'ext-diff.mjs');
  writeFileSync(ext, '// prints nothing: a driver that replaces the patch\n');
  write(repo.dir, 'leak.txt', `see PR ${HOLD4}\n`);
  commit(repo.dir, 'leak');
  const r = e.run(['--body', e.body], { extraEnv: { GIT_EXTERNAL_DIFF: `node ${ext.split(path.sep).join('/')}` } });
  assert.equal(r.status, 1, r.all);
  assert.match(r.stdout, /scan diff FAIL/);
});

test('F5: a failed fetch with no fork/main ref prints the STOP block and exits 1', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  git(repo.dir, 'update-ref', '-d', 'refs/remotes/fork/main');
  repo.breakRemote();
  const r = e.run(['--body', e.body]);
  assert.equal(r.status, 1, r.all);
  assert.match(r.lines[0], /^STOP .*fetch/i);
  assert.match(r.stdout, /^HEAD [0-9a-f]{8} on work, behind count unknown$/m);
});

// ---------- F7 to F9: critic pass on b84265cf (card head-report-fail-closed) ----------
//   F7  a binary file has no hunk, so an added id in it passed the diff scan          (drop --text)
//   F8  the branch name is printed in the HEAD line with no scan                       (print the raw branch)
//   F9  with no fork/main ref the base-bound checks still run and STAT says 0 files    (run them, print counts)

test('F7: an added id in a file that git treats as binary gives a scan diff FAIL', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  write(repo.dir, 'leak.txt', `see PR ${HOLD4}\n\0 binary tail\n`); // a NUL byte: git prints "Binary files differ" and no hunk
  commit(repo.dir, 'binary leak');
  const r = e.run(['--body', e.body]);
  assert.equal(r.status, 1, r.all);
  assert.match(r.stdout, /scan diff FAIL/);
  assert.ok(!r.all.includes(HOLD4), 'the token is not printed');
});

test('F8: a branch name that holds a listed id is withheld in the HEAD line', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  git(repo.dir, 'checkout', '-q', '-b', `fix/pr-${HOLD4}`);
  const r = e.run(['--body', e.body]);
  assert.equal(r.status, 1, r.all);
  assert.ok(!r.all.includes(HOLD4), `the token is not printed: ${r.all}`);
  assert.match(r.stdout, /^HEAD [0-9a-f]{8} on \[name withheld/m);
});

test('F9: with no fork/main ref the base-bound checks do not run and STAT is unknown', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  git(repo.dir, 'update-ref', '-d', 'refs/remotes/fork/main');
  repo.breakRemote();
  const r = e.run(['--body', e.body], { lane: 're-demo' });
  assert.equal(r.status, 1, r.all);
  assert.match(r.stdout, /^ {2}go NOT RUN/m, 'the go check does not run against a missing base');
  assert.match(r.stdout, /^STAT unknown/m, 'no false count of 0 files');
  assert.ok(!/^FILES .*0 outside/m.test(r.stdout), 'no false claim of 0 outside files');
  assert.ok(!/program check/.test(r.logText), `program.mjs must not run against a missing base: ${r.logText}`);
});

test('F6: the child check of a review-engine lane gets the captured head sha as --branch', () => {
  const repo = makeRepo(); const e = makeEnv(repo);
  e.run(['--body', e.body], { lane: 're-demo' });
  const head = git(repo.dir, 'rev-parse', 'HEAD');
  assert.match(readFileSync(e.log, 'utf8'), new RegExp(`program check --diff re-demo --branch ${head} --base refs/remotes/fork/main`));
});
