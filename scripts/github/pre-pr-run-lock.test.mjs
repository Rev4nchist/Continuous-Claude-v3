// Card coord-run-lock-and-go-row: pre-pr takes the run lock as its first step and frees it at exit.
// The runs below use a temp store (RUN_LOCK_DIR) and a temp git repo as the working folder, so no gate ever runs:
// a run that is not stopped by the lock ends at its first failing check in an empty repo, in under a second.
//
// How the call can fail, one test each, with the source change that makes it fail:
//   no call            pre-pr never asks the lock, so a refused start runs its gates anyway     (remove takeRunLock)
//   late call          the lock is asked after the first gate, so a refused start still loads the machine (call it later)
//   help takes a lock  --help or a missing body file leaves a lock behind                      (call it before the argument checks)
//   refused leaves one a refused start leaves a lock file, or a granted one is not freed at exit (skip the release)
//   wait exit code     "the lock says wait" exits 3, like pre-pr's own error; it must exit 75      (process.exit(3))
//   head               the lock record has no head, or the word HEAD when the repo has no commit  (no head, or no exit-status check)
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PRE_PR = resolve(HERE, 'pre-pr.mjs');

// Test hygiene: every temp folder is made here and removed in the after step. None holds a link, so a plain recursive remove is safe.
const made = [];
const mk = (prefix) => { const p = mkdtempSync(join(tmpdir(), prefix)); made.push(p); return p; };
after(() => {
  for (const p of made) { try { rmSync(p, { recursive: true, force: true }); } catch { /* a leftover shows in the folder count */ } }
});

function sandbox() {
  const store = mk('prepr-lock-store-');
  const repo = mk('prepr-lock-repo-');
  const git = spawnSync('git', ['init', '-q', '-b', 'main', repo], { encoding: 'utf8' });
  assert.equal(git.status, 0, 'git init');
  const body = join(repo, 'body.md');
  writeFileSync(body, 'Proof type: docs\n');
  return { store, repo, body };
}
// RUN_LOCK_TEST_SAMPLES gives the lock its three samples at once: no 6 second wait per run, and no dependence on the real
// memory and load of the machine. The lock prints a NOTE line when the hook is used.
const SAMPLES = JSON.stringify({ free: [8, 8, 8], load: [10, 10, 10] });
// 2.5 GB free is under the 3 GB floor of V7.3: the lock refuses a start. It was the 2 minute spacing (a recent last-grant.json) before
// card run-lock-memory-only; no fixed gap exists now, so the refusal comes from the memory floor.
const LOW_MEMORY = { RUN_LOCK_TEST_SAMPLES: JSON.stringify({ free: [2.5, 2.5, 2.5], load: [10, 10, 10] }) };
const run =(sb, args, env = {}) => spawnSync(process.execPath, [PRE_PR, ...args], {
  cwd: sb.repo, encoding: 'utf8', timeout: 120_000, env: { ...process.env, PRE_PR_NET_CHECK: 'off', RUN_LOCK_DIR: sb.store, RUN_LOCK_TEST_SAMPLES: SAMPLES, ...env },
});
/** Puts the stamp of an earlier run into the repo. A start that is refused must leave it as it is: nothing ran on the head. */
function oldStamp(sb) {
  const stamp = join(sb.repo, '.claude', 'cache', 'pre-pr', 'stamp.json');
  mkdirSync(dirname(stamp), { recursive: true });
  writeFileSync(stamp, '{"old":"stamp"}');
  return stamp;
}
const locks = (store) => readdirSync(store).filter((f) => f.endsWith('.lock') && f !== 'gate.lock');

test('grant mode: a refused start stops before any gate, says why, and leaves no lock', () => {
  const sb = sandbox();
  writeFileSync(join(sb.store, 'MODE'), 'grant');
  const stamp = oldStamp(sb);
  const r = run(sb, ['--body', sb.body], LOW_MEMORY);
  const out = `${r.stdout}\n${r.stderr}`;
  assert.equal(readFileSync(stamp, 'utf8'), '{"old":"stamp"}', 'nothing ran on the head, so the stamp of the earlier run stays (it fails when the removal moves before the lock)');
  assert.equal(r.status, 75, out); // 75 is "the lock says wait"; exit 3 stays pre-pr's own "stopped by an error"
  assert.match(out, /run-lock: WAIT .*free memory 2\.5 GB under 3 GB/); // other reasons (an unlocked run) may come too on a busy machine
  assert.match(out, /try again after \d\d:\d\d \S+/); // the zone name comes from the system: CST, CDT, UTC or GMT+1
  assert.match(out, /NOTE samples come from RUN_LOCK_TEST_SAMPLES/, 'the hook is visible in the output');
  assert.match(out, /stopped before any gate/);
  assert.doesNotMatch(out, /git:branch|git:clean|RESULT/, 'no check ran');
  assert.equal(locks(sb.store).length, 0);
});

test('warn mode: the same refusal is only logged, the run goes on, and its lock is freed at exit', () => {
  const sb = sandbox();
  const r = run(sb, ['--body', sb.body], LOW_MEMORY);
  const out = `${r.stdout}\n${r.stderr}`;
  assert.match(out, /run-lock: WOULD WAIT .*free memory 2\.5 GB under 3 GB/);
  assert.match(out, /run-lock: GRANTED pre-pr/);
  // The run went past the lock. In an empty temp repo it ends in an error or at its first failing check: either proves it started.
  assert.match(out, /pre-pr: stopped by an error|git:branch|git:clean|RESULT/, 'the run started');
  assert.doesNotMatch(out, /stopped before any gate/);
  assert.equal(locks(sb.store).length, 0, 'the lock is freed when pre-pr exits');
  assert.match(readdirSync(sb.store).join(' '), /warn-log\.jsonl/);
});

test('a broken store (RUN_LOCK_DIR is a file) fails open: the run says so and goes on', () => {
  // Fails if takeRunLock stops catching an acquire error, or if a lock error becomes the "wait" exit 75 (remove the catch).
  const sb = sandbox();
  const notAFolder = join(sb.repo, 'store-is-a-file');
  writeFileSync(notAFolder, 'not a folder');
  const r = run(sb, ['--body', sb.body], { RUN_LOCK_DIR: notAFolder });
  const out = `${r.stdout}\n${r.stderr}`;
  assert.match(out, /pre-pr: the run lock is not available .*the run goes on/);
  assert.doesNotMatch(out, /stopped before any gate/);
  // The exit code can be 1 or 3 here (the empty temp repo ends the run); a lock error must never look like "wait".
  assert.notEqual(r.status, 75, out);
  assert.match(out, /pre-pr: stopped by an error|git:branch|git:clean|RESULT/, 'the run started');
});

// The head goes into the warn-log row (the lock file is freed at exit, the log stays). A repo with no commit gives null.
const warnRow = (sb) => JSON.parse(readFileSync(join(sb.store, 'warn-log.jsonl'), 'utf8').trim().split('\n').pop());

test('the lock record carries the short head of the repo, 8 characters', () => {
  const sb = sandbox();
  const commit = spawnSync('git', ['-C', sb.repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-q', '-m', 'c'], { encoding: 'utf8' });
  assert.equal(commit.status, 0, commit.stderr);
  const head = spawnSync('git', ['-C', sb.repo, 'rev-parse', '--short=8', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
  assert.match(head, /^[0-9a-f]{8}$/);
  run(sb, ['--body', sb.body], LOW_MEMORY);
  assert.equal(warnRow(sb).head, head);
});

test('a repo with no commit gives a null head, never the word HEAD', () => {
  const sb = sandbox();
  run(sb, ['--body', sb.body], LOW_MEMORY);
  assert.equal(warnRow(sb).head, null);
});

test('--help and a missing body file take no lock', () => {
  const sb = sandbox();
  assert.equal(run(sb, ['--help']).status, 0);
  assert.equal(run(sb, []).status, 2);
  assert.deepEqual(readdirSync(sb.store), []);
});

// Card small-fixes-1223: the network check runs before the lock. A preloaded fetch stands in for the network, so no test asks a live host.
function netRun(sb, args, up) {
  const asked = join(sb.store, 'asked.txt');
  writeFileSync(asked, '');
  const fake = `import { appendFileSync } from 'node:fs'; globalThis.fetch = async (u) => { appendFileSync(${JSON.stringify(asked)}, u + ' '); if (!${up}) throw new TypeError('fetch failed'); return new Response(null); };`;
  writeFileSync(join(sb.store, 'MODE'), 'grant');
  const r = spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(fake)}`, PRE_PR, '--body', sb.body, ...args], {
    cwd: sb.repo, encoding: 'utf8', timeout: 120_000, env: { ...process.env, PRE_PR_NET_CHECK: '', RUN_LOCK_DIR: sb.store, ...LOW_MEMORY },
  });
  return { status: r.status, out: `${r.stdout}\n${r.stderr}`, asked: readFileSync(asked, 'utf8') };
}

test('net check: a dead host stops the run before it asks for a place, and is named', () => {
  // Fails if main() no longer calls netCheck, or calls it after takeRunLock.
  const sb = sandbox();
  const stamp = oldStamp(sb);
  const r = netRun(sb, [], false);
  assert.equal(r.status, 75, r.out);
  assert.equal(readFileSync(stamp, 'utf8'), '{"old":"stamp"}', 'nothing ran on the head, so the stamp of the earlier run stays');
  assert.match(r.out, /no answer within \d+ ms from github\.com/);
  assert.doesNotMatch(r.out, /run-lock:|git:branch|RESULT/, 'no place asked, no check ran');
  assert.equal(locks(sb.store).length, 0);
});

test('net check: with every host up the run goes on to the lock; a repo with no CLI review is not asked for the review host', () => {
  // The temp repo is an app repo with no contract, so no CLI review runs in it. Fails if main() picks the hosts without crSkipOf.
  const full = netRun(sandbox(), [], true);
  assert.match(full.out, /run-lock: WAIT/, full.out);
  assert.match(full.asked, /github\.com.*api\.github\.com/);
  assert.doesNotMatch(full.asked, /coderabbit/);
});

test('net check: the review host is asked exactly when the CLI review runs', async () => {
  const { netHosts } = await import('./pre-pr.mjs');
  const review = (run) => netHosts(run).some((u) => u.includes('coderabbit'));
  const app = (cli_review) => ({ contract: { cli_review } });
  assert.equal(review({ mode: 'ccv3', skipCr: false }), true);
  assert.equal(review({ mode: 'ccv3', skipCr: true }), false);
  assert.equal(review({ mode: 'app', app: app(true), skipCr: false }), true);
  assert.equal(review({ mode: 'app', app: app(false), skipCr: false }), false);
});
