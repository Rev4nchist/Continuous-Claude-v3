// land-wrap: one command for the go check, the land, the recheck and LAND DONE (card land-wrapper-low-mid).
// Every outside call is a fake: nothing here reads GitHub, the lane board or the seat facts store, and nothing lands.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { main as sendWordMain } from '../coordination/send-word.mjs';
import { insideWorktrees, landWrap, openRuns, openStarts, parseArgs } from './land-wrap.mjs';

const HEAD = 'a'.repeat(40);
const MERGE = 'b'.repeat(40);
const CONFIG = {
  classes: { r3: ['guards/**'] },
  matrix: {
    test_markers: ['.test.'], logic_ext: ['mjs'], control_plane: ['gates/**'], security_tier: ['gates/secret.mjs'], config_files: [],
    gate_score: [[1, 3]], weights: { config: 1, code: 1 }, bands: { mid: 1, elevated: 3, high: 4 },
  },
};
const GO_ROW = { row: { kind: 'land-go', head: HEAD, at: '2026-12-08T20:00:00Z', facts: { pr: 7 } } };

/** Rows of runs.jsonl as pre-pr.mjs and build-with-lock.mjs write them. A pre-pr row has no kind. */
const START = { event: 'start', pid: 41, head: '5ff6835b' };
const END = { event: 'end', pid: 41, head: '5ff6835b', result: 'FAIL' };
const BUILD_START = { event: 'start', kind: 'hook-build', pid: 42, head: '5ff6835b' };
const NOTE_START = [{ id: 'other', state: 'active', note: '15:07 CST PRE-PR START 5ff6835b. WAITS ON: the run.' }];

const made = [];
after(() => { for (const p of made) fs.rmSync(p, { recursive: true, force: true }); });

/** A run-lock store in a temp folder: no test reads the live one. rows null: no runs.jsonl at all. */
function runStore(rows, locks) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'land-wrap-runs-'));
  made.push(dir);
  if (rows) fs.writeFileSync(path.join(dir, 'runs.jsonl'), rows.map((r) => JSON.stringify({ ts: Date.now(), ...r }) + '\n').join(''));
  for (const l of locks) fs.writeFileSync(path.join(dir, `${l.kind}-${l.pid}-1.lock`), JSON.stringify(l));
  return dir;
}

/** A world in which PR 7 is a MID pull request with a seat go and a Land tap. Each test changes one thing. */
function world(over = {}) {
  const calls = [];
  let merged = false;
  let pullReads = 0;
  const w = {
    files: ['src/a.mjs'], head: HEAD, goRows: [GO_ROW], tap: 0, landExit: 0, landMerges: true, onMain: true,
    lanes: [], boardError: false, recheckOn: false, rows: [], locks: [], dead: [], ...over,
  };
  const deps = {
    env: {},
    config: () => CONFIG,
    gh: (endpoint) => {
      if (endpoint.includes('/files?')) return w.files.map((filename) => ({ filename, status: 'modified' }));
      // The reads of the pull request, in order: the first, one just before the land, one after it. pullHeads sets the head each read returns.
      pullReads += 1;
      if (merged && w.ghFailsAfterLand) throw new Error('gh api repos/o/r/pulls/7 failed: HTTP 502');
      return {
        state: merged ? 'closed' : 'open', merged, merge_commit_sha: merged ? (w.mergeSha ?? MERGE) : null,
        head: { sha: w.pullHeads?.[pullReads - 1] ?? w.head }, changed_files: w.changedFiles ?? w.files.length, labels: [],
      };
    },
    readRows: () => w.goRows,
    board: () => { if (w.boardError) throw new Error('no board'); return { lanes: w.lanes }; },
    git: (args) => { calls.push(['git', ...args]); return { status: (args[0] === 'merge-base' && !w.onMain) || (args[0] === 'fetch' && w.fetchFails) ? 1 : 0, stdout: '' }; },
    run: (what, ...args) => {
      calls.push([what, ...args]);
      if (what === 'tap') return { status: w.tap, stdout: '' };
      if (what === 'land') { merged = w.landMerges; return { status: w.landExit, stdout: w.landOut ?? 'LANDED' }; }
      if (what === 'recheck') return { status: 0, stdout: 'PASS recheck PR 7\nLAND DONE text' };
      if (w.sender) return w.sender(args);
      return { status: 0, stdout: 'sent' };
    },
    recheckOn: () => w.recheckOn,
    runDir: runStore(w.rows, w.locks),
    pidAlive: (pid) => !w.dead.includes(pid),
  };
  return { deps, calls, ran: (what) => calls.filter((c) => c[0] === what) };
}

const wrap = (over) => { const w = world(over); return { ...w, result: landWrap({ pr: 7, lane: 'card-x', repo: 'o/r' }, w.deps) }; };
const text = (result) => result.lines.join('\n');

test('a MID pull request with a go and a tap lands with sync and runs the full recheck', () => {
  const { result, ran } = wrap();
  assert.equal(result.exitCode, 0, text(result));
  assert.deepEqual(ran('land')[0], ['land', '-Pr', '7']);
  assert.ok(ran('recheck')[0].includes('--send'), 'the recheck is asked to send LAND DONE');
});

for (const [name, files, band] of [
  ['HIGH', ['gates/secret.mjs'], /band HIGH/],
  ['CRITICAL', ['guards/x.mjs'], /band CRITICAL/],
  ['ELEVATED', ['gates/b.json'], /band ELEVATED/],
]) {
  test(`${name} is refused before any child runs`, () => {
    const { result, calls } = wrap({ files });
    assert.equal(result.exitCode, 1);
    assert.match(text(result), band);
    assert.equal(calls.length, 0);
  });
}

test('a file list shorter than the PR count is refused', () => {
  const { result, ran } = wrap({ changedFiles: 3 });
  assert.equal(result.exitCode, 1);
  assert.match(text(result), /file list is incomplete/);
  assert.equal(ran('land').length, 0);
});

test('no seat go row for the PR is refused', () => {
  const { result, ran } = wrap({ goRows: [] });
  assert.equal(result.exitCode, 1);
  assert.match(text(result), /no land-go row/);
  assert.equal(ran('land').length, 0);
});

test('a push after the go is refused: the newest go row names another head', () => {
  const later = { row: { ...GO_ROW.row, head: 'c'.repeat(40), at: '2026-12-08T21:00:00Z' } };
  const { result, ran } = wrap({ goRows: [GO_ROW, later] });
  assert.equal(result.exitCode, 1);
  assert.match(text(result), /push after the go|names head cccccccc/);
  assert.equal(ran('land').length, 0);
});

test('no Land tap on record is refused', () => {
  const { result, ran } = wrap({ tap: 1 });
  assert.equal(result.exitCode, 1);
  assert.match(text(result), /no Land tap/);
  assert.equal(ran('land').length, 0);
});

test('an open run lands with -NoSync, skips the full recheck and says SYNC NOW is pending', () => {
  const { result, ran } = wrap({ rows: [START] });
  assert.equal(result.exitCode, 0, text(result));
  assert.deepEqual(ran('land')[0], ['land', '-Pr', '7', '-NoSync']);
  assert.equal(ran('recheck').length, 0);
  assert.match(text(result), /SYNC NOW pending.*5ff6835b/);
  assert.match(text(result), /LAND DONE PR 7/);
  assert.equal(ran('send').length, 0, 'seat.builderRecheck is off, so the seat sends it');
});

test('with seat.builderRecheck on, the partial LAND DONE is sent', () => {
  const { result, ran } = wrap({ rows: [BUILD_START], recheckOn: true });
  assert.equal(result.exitCode, 0, text(result));
  assert.equal(ran('send').length, 1);
});

test('a note START after the run ended lands with sync and only warns', () => {
  const { result, ran } = wrap({ lanes: NOTE_START, rows: [START, END] });
  assert.deepEqual(ran('land')[0], ['land', '-Pr', '7']);
  assert.match(text(result), /WARN.*lane other/);
});

test('an unreadable board only warns: the run store decides', () => {
  const { result, ran } = wrap({ boardError: true });
  assert.deepEqual(ran('land')[0], ['land', '-Pr', '7']);
  assert.match(text(result), /WARN.*board cannot be read/);
});

for (const [name, over, nosync] of [
  ['a start row with no end row and a live process', { rows: [START] }, true],
  ['an open hook build row', { rows: [BUILD_START] }, true],
  ['a live pre-pr lock file with no row', { locks: [{ kind: 'pre-pr', pid: 41, phase: 'test' }] }, true],
  ['no runs.jsonl to read', { rows: null }, true],
  ['a start row of a dead process', { rows: [START], dead: [41] }, false],
  ['a queued waiter that has not started', { locks: [{ kind: 'pre-pr', pid: 41, phase: 'wait' }] }, false],
  ['a hook build that ran inside a pre-pr and ended, with the pre-pr ended too', { rows: [START, BUILD_START, { ...BUILD_START, event: 'end' }, END] }, false],
]) {
  test(`${name}: ${nosync ? '-NoSync' : 'sync'}`, () => {
    const { ran } = wrap(over);
    assert.deepEqual(ran('land')[0], nosync ? ['land', '-Pr', '7', '-NoSync'] : ['land', '-Pr', '7']);
  });
}

test('a -NoSync land whose merge is not on fork/main fails and sends nothing', () => {
  const { result, ran } = wrap({ rows: [START], onMain: false, recheckOn: true });
  assert.equal(result.exitCode, 1);
  assert.equal(ran('send').length, 0);
  assert.doesNotMatch(text(result), /LAND DONE PR/);
});

test('a land that merges nothing stops the run', () => {
  const { result, ran } = wrap({ landExit: 1, landMerges: false });
  assert.equal(result.exitCode, 1);
  assert.match(text(result), /not merged/);
  assert.equal(ran('recheck').length, 0);
});

test('a land that exits 1 after the merge still gets its recheck, and the exit stays 1', () => {
  const { result, ran } = wrap({ landExit: 1 });
  assert.equal(ran('recheck').length, 1);
  assert.equal(result.exitCode, 1);
});

test('a START named only under NEXT or WAITS ON is not an open run', () => {
  const lanes = [
    { id: 'a', state: 'active', note: '15:08 CST Head x. WAITS ON: that run. NEXT: preflight, START, pre-pr.' },
    { id: 'b', state: 'active', note: 'WAITS ON: seat word. NEXT: HOOK BUILD START, one build.' },
    { id: 'c', state: 'active', note: '14:47 CST PRE-PR END PASS 6d7c9993.' },
    { id: 'd', state: 'done', note: 'PRE-PR START 1234567' },
  ];
  assert.deepEqual(openStarts(lanes), []);
});

test('only --pr and --lane are taken: -IgnoreReview and every other argument is refused', () => {
  assert.deepEqual(parseArgs(['--pr', '7', '--lane', 'card-x']), { pr: 7, lane: 'card-x' });
  for (const extra of ['-IgnoreReview', '--ignore-review', '--self', '--no-sync']) {
    assert.throws(() => parseArgs(['--pr', '7', '--lane', 'card-x', extra]), /unknown argument/, extra);
  }
  assert.throws(() => parseArgs(['--lane', 'card-x']), /--pr/);
});

/** The real send-word.mjs with its own checks. Only the lane tool, the scanner and the log file are stand-ins: nothing reaches the board. */
function realSender(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'land-wrap-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const board = { me: null, me_name: 'Me', lanes: [{ id: 'other', state: 'active', owner_name: 'Beta', owner_session_id: '11111111-1111-1111-1111-111111111111' }] };
  const lane = path.join(dir, 'lane.mjs');
  fs.writeFileSync(lane, [
    "import fs from 'node:fs';",
    "const [verb, text] = process.argv.slice(2);",
    `if (verb === 'board') console.log(JSON.stringify(${JSON.stringify(board)}));`,
    "if (verb === 'say') fs.appendFileSync(new URL('./said.txt', import.meta.url), text);",
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'scan.mjs'), 'process.exit(0);');
  const env = {
    SEND_WORD_ALLOW_ENV: '1', SEND_WORD_LANE_CLI: lane, SEND_WORD_SCAN_CLI: path.join(dir, 'scan.mjs'),
    SEND_WORD_FLAGS: path.join(dir, 'no-flags.json'), SEND_WORD_HEARTBEAT_DIR: path.join(dir, 'wake-watch'),
    SEND_WORD_NOW_SEQ: path.join(dir, 'clock.txt'),
  };
  // A fixed clock: a row that asserts a time is absent must not fail at that minute of the day. 09:30 CST.
  fs.writeFileSync(env.SEND_WORD_NOW_SEQ, '2026-12-08T15:30:00Z\n'.repeat(4));
  const errors = [];
  return {
    errors,
    said: () => (fs.existsSync(path.join(dir, 'said.txt')) ? fs.readFileSync(path.join(dir, 'said.txt'), 'utf8') : ''),
    sender: (args) => {
      const argv = args.map((a, i) => (args[i - 1] === '--log' ? path.join(dir, 'log.md') : a));
      const status = sendWordMain(argv, env, { out: () => {}, err: (line) => errors.push(line) });
      return { status, stdout: '' };
    },
  };
}

test('the real sender accepts the partial LAND DONE and fills its time', (t) => {
  const real = realSender(t);
  const { result } = wrap({ rows: [BUILD_START], recheckOn: true, sender: real.sender });
  assert.equal(result.exitCode, 0, text(result) + real.errors.join(''));
  assert.match(real.said(), /LAND DONE PR 7 .* at 09:30 CST:/);
});

test('the sent word names the kind of the open run and copies no pid or sha', (t) => {
  const real = realSender(t);
  const { result } = wrap({ rows: [BUILD_START], recheckOn: true, sender: real.sender });
  assert.equal(result.exitCode, 0, text(result) + real.errors.join(''));
  assert.match(real.said(), /open hook build run/);
  assert.doesNotMatch(real.said(), /5ff6835b|pid/);
});

test('an all-digit merge sha puts no digit run into the sent word', (t) => {
  // The listed-id scan reads any run of three or more digits, inside a sha too. The sha here has no letter at all.
  const real = realSender(t);
  const { result } = wrap({ rows: [BUILD_START], recheckOn: true, sender: real.sender, mergeSha: '1234567890'.repeat(4) });
  assert.equal(result.exitCode, 0, text(result) + real.errors.join(''));
  assert.match(real.said(), /merge sha ends in 90/);
  assert.doesNotMatch(real.said(), /\d{3,}/);
});

test('the last START or END in a note decides whether a run is open', () => {
  const lane = (note) => [{ id: 'a', state: 'active', note }];
  assert.deepEqual(openStarts(lane('PRE-PR START abc. PRE-PR END PASS abc.')), []);
  assert.deepEqual(openStarts(lane('HOOK BUILD START one, HOOK BUILD END PASS one')), []);
  assert.deepEqual(openStarts(lane('PRE-PR END FAIL abc. PRE-PR START def (waiting).')), [{ lane: 'a', text: 'PRE-PR START def (waiting)' }]);
});

test('each kind of run is open on its own: an END of one kind closes no START of the other', () => {
  const lane = (note) => [{ id: 'a', state: 'active', note }];
  assert.deepEqual(openStarts(lane('PRE-PR START abc. HOOK BUILD END PASS abc.')), [{ lane: 'a', text: 'PRE-PR START abc' }]);
  assert.deepEqual(openStarts(lane('HOOK BUILD START one. PRE-PR END PASS abc.')), [{ lane: 'a', text: 'HOOK BUILD START one' }]);
  assert.deepEqual(openStarts(lane('PRE-PR START abc. HOOK BUILD START one.')).map((o) => o.text), ['PRE-PR START abc', 'HOOK BUILD START one']);
});

test('a failed fetch of main stops the run before the band is read', () => {
  const w = world({ fetchFails: true });
  delete w.deps.config;
  const result = landWrap({ pr: 7, lane: 'card-x', repo: 'o/r' }, w.deps);
  assert.equal(result.exitCode, 2, text(result));
  assert.match(text(result), /fetch of fork\/main failed/);
  assert.equal(w.ran('land').length, 0);
});

test('a failed fetch after a -NoSync land exits 2, keeps the land lines and sends nothing', () => {
  const { result, ran } = wrap({ rows: [START], fetchFails: true, recheckOn: true });
  assert.equal(result.exitCode, 2, text(result));
  assert.match(text(result), /LANDED/);
  assert.match(text(result), /fetch failed/);
  assert.doesNotMatch(text(result), /LAND DONE PR/);
  assert.equal(ran('send').length, 0);
});

// Finding 1 of CLI run 2: the output of send-word.mjs was dropped. It holds the filled word and the SendMessage line for the receivers.
test('the output of send-word reaches the builder: the filled word and the SendMessage line', () => {
  const sender = () => ({ status: 0, stdout: 'SENT marker\nLAND DONE PR 7 filled text\n', stderr: 'send-word: SendMessage: Beta\n' });
  const { result } = wrap({ rows: [BUILD_START], recheckOn: true, sender });
  assert.equal(result.exitCode, 0, text(result));
  assert.match(text(result), /LAND DONE PR 7 filled text/);
  assert.match(text(result), /send-word: SendMessage: Beta/);
});

test('a refused send keeps the reason of send-word in the output', () => {
  const sender = () => ({ status: 2, stdout: '', stderr: 'send-word: the scan stopped the send\n' });
  const { result } = wrap({ rows: [BUILD_START], recheckOn: true, sender });
  assert.equal(result.exitCode, 1);
  assert.match(text(result), /LAND DONE not sent/);
  assert.match(text(result), /the scan stopped the send/);
});

// Finding 2: the head can change between the checks and the land step. land-pr.ps1 has no head argument and stays unchanged.
test('a head that moved after the checks is refused before the land step runs', () => {
  const { result, ran } = wrap({ pullHeads: [HEAD, 'c'.repeat(40)] });
  assert.equal(result.exitCode, 1);
  assert.match(text(result), /REFUSED/);
  assert.match(text(result), /head moved.*cccccccc/);
  assert.equal(ran('land').length, 0);
});

test('a merge of another head than the checked one is reported with that head and sends no LAND DONE', () => {
  const { result, ran } = wrap({ pullHeads: [HEAD, HEAD, 'd'.repeat(40)], recheckOn: true });
  assert.equal(result.exitCode, 1);
  assert.match(text(result), /merged head dddddddd.*checked head aaaaaaaa/);
  assert.doesNotMatch(text(result), /LAND DONE PR/);
  assert.equal(ran('send').length, 0);
  assert.equal(ran('recheck').length, 0);
});

// Finding 3: a failed GitHub read after the land threw out of landAndRecheck and dropped the land lines.
test('a failed read of the PR after the land keeps the land lines and prints the recheck command', () => {
  const { result } = wrap({ ghFailsAfterLand: true });
  assert.equal(result.exitCode, 2, text(result));
  assert.match(text(result), /LANDED/);
  assert.match(text(result), /may have merged/);
  assert.match(text(result), /post-land\.mjs recheck --pr 7 --lane card-x/);
});

test('a git that throws after a -NoSync land still keeps the land lines and exits 2', () => {
  const w = world({ rows: [START], recheckOn: true });
  w.deps.git = () => { throw new Error('git fetch failed: spawnSync git ETIMEDOUT'); };
  const result = landWrap({ pr: 7, lane: 'card-x', repo: 'o/r' }, w.deps);
  assert.equal(result.exitCode, 2, text(result));
  assert.match(text(result), /LANDED/);
  assert.match(text(result), /ETIMEDOUT/);
  assert.equal(w.ran('send').length, 0);
});

// Card land-held-defer: a land from a shell that stands inside .claude/worktrees cannot remove that worktree (Windows holds the folder).
// The command must refuse before the first gh call. The child runs with a stub gh that records every call.
test('LW-H1: started from a folder under .claude/worktrees, land-wrap prints REFUSED and makes no gh call', async () => {
  const { spawnSync } = await import('node:child_process');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'land-wrap-held-'));
  const stub = path.join(base, 'stub');
  const inside = path.join(base, 'repo', '.claude', 'worktrees', 'card-x');
  for (const d of [stub, inside]) fs.mkdirSync(d, { recursive: true });
  const flag = path.join(stub, 'gh-called.txt');
  fs.writeFileSync(path.join(stub, 'gh.cmd'), ['@echo off', `echo %* >> "${flag}"`, 'echo stub gh 1>&2', 'exit /b 1'].join('\r\n'));
  const { fileURLToPath } = await import('node:url');
  const script = fileURLToPath(new URL('./land-wrap.mjs', import.meta.url));
  const run = (cwd) => spawnSync(process.execPath, [script, '--pr', '7', '--lane', 'card-x'], {
    cwd, encoding: 'utf8', windowsHide: true, env: { ...process.env, PATH: `${stub}${path.delimiter}${process.env.PATH}` },
  });
  const held = run(inside);
  assert.equal(held.status, 1, `${held.stdout}${held.stderr}`);
  assert.match(held.stdout, /REFUSED PR 7: .*\.claude[\\/]worktrees.*(primary checkout|cd )/i);
  assert.equal(fs.existsSync(flag), false, 'no gh call was made');
  // The control, with no child: a run from outside would call the real gh (spawnSync does not run the stub gh.cmd).
  assert.equal(insideWorktrees(inside), true);
  assert.equal(insideWorktrees(path.join(base, 'primary')), false);
});

// card land-sync-reread: a lock file that cannot be read is a live run, and --open-runs is the reader the land step calls before the sync.
for (const [name, content] of [
  ['an empty lock file', ''],
  ['a torn lock file', '{"kind": "pre-pr", "pi'],
  ['a lock file with no pid', '{"kind": "pre-pr"}'],
  ['a lock file that holds null', 'null'],
]) {
  test(`${name} is a live run: -NoSync`, () => {
    const w = world();
    fs.writeFileSync(path.join(w.deps.runDir, 'pre-pr-41-1.lock'), content);
    const result = landWrap({ pr: 7, lane: 'card-x', repo: 'o/r' }, w.deps);
    assert.deepEqual(w.ran('land')[0], ['land', '-Pr', '7', '-NoSync'], text(result));
    assert.match(text(result), /pre-pr pid 41/, 'the name of the lock file says whose run it is');
  });
}

const openRunsCli = (dir) => spawnSync(process.execPath, [fileURLToPath(new URL('./land-wrap.mjs', import.meta.url)), '--open-runs'], {
  encoding: 'utf8', env: { ...process.env, RUN_LOCK_DIR: dir }, windowsHide: true, timeout: 60_000,
});

test('--open-runs with no open run exits 0 and prints no open run', () => {
  const r = openRunsCli(runStore([START, END], []));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.stdout.trim(), 'no open run', 'the land step lets the sync go on only when it reads this line');
});

test('--open-runs with an open run exits 1 and names it', () => {
  const r = openRunsCli(runStore([{ ...START, pid: process.pid }], []));
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, new RegExp(`pre-pr pid ${process.pid} head 5ff6835b`));
});

test('--open-runs with a store that cannot be read exits 1 and says so', () => {
  const r = openRunsCli(runStore(null, []));
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /run store cannot be read/);
});

// A lock that cannot be read is judged by its file name: a dead process, or a kind that never holds the sync, does not hold it.
test('a torn lock of a dead process does not hold the sync', () => {
  const w = world({ dead: [41] });
  fs.writeFileSync(path.join(w.deps.runDir, 'pre-pr-41-1.lock'), '');
  landWrap({ pr: 7, lane: 'card-x', repo: 'o/r' }, w.deps);
  assert.deepEqual(w.ran('land')[0], ['land', '-Pr', '7']);
});

test('a torn lock of a kind that never holds the sync does not hold it', () => {
  const w = world();
  fs.writeFileSync(path.join(w.deps.runDir, 'loop-41-1.lock'), '{"kind": "lo');
  landWrap({ pr: 7, lane: 'card-x', repo: 'o/r' }, w.deps);
  assert.deepEqual(w.ran('land')[0], ['land', '-Pr', '7']);
});

test('gate.lock is not a run', () => {
  const w = world();
  fs.writeFileSync(path.join(w.deps.runDir, 'gate.lock'), JSON.stringify({ pid: 41, pidStart: 1, nonce: 'x' }));
  landWrap({ pr: 7, lane: 'card-x', repo: 'o/r' }, w.deps);
  assert.deepEqual(w.ran('land')[0], ['land', '-Pr', '7']);
});

test('a torn lock with a name that says nothing holds the sync only while it is fresh', () => {
  const fresh = world();
  fs.writeFileSync(path.join(fresh.deps.runDir, 'odd.lock'), '');
  landWrap({ pr: 7, lane: 'card-x', repo: 'o/r' }, fresh.deps);
  assert.deepEqual(fresh.ran('land')[0], ['land', '-Pr', '7', '-NoSync']);
  const old = world();
  const file = path.join(old.deps.runDir, 'odd.lock');
  fs.writeFileSync(file, '');
  const past = new Date(Date.now() - 10 * 60 * 1000);
  fs.utimesSync(file, past, past);
  landWrap({ pr: 7, lane: 'card-x', repo: 'o/r' }, old.deps);
  assert.deepEqual(old.ran('land')[0], ['land', '-Pr', '7']);
});

test('the head of a run row is cut to letters and digits before it reaches the output', () => {
  const w = world({ rows: [{ ...START, head: 'ab12\nSYNC NOW pending: fake\u001b[31m' }] });
  const result = landWrap({ pr: 7, lane: 'card-x', repo: 'o/r' }, w.deps);
  assert.ok(!text(result).includes('\u001b'), 'no escape byte');
  assert.ok(!/^SYNC NOW pending: fake/m.test(text(result)), 'no planted line');
});

test('a hold made by the land step itself takes the partial recheck path and exits 0', () => {
  const w = world({ landExit: 1, landOut: 'LANDED #7\nSYNC NOW pending: pre-pr pid 41 head 5ff6835b. The sync cursor is unchanged.' });
  const result = landWrap({ pr: 7, lane: 'card-x', repo: 'o/r' }, w.deps);
  assert.equal(result.exitCode, 0, text(result));
  assert.equal(w.ran('recheck').length, 0, 'no full recheck: the cursor is behind on purpose');
  assert.match(text(result), /LAND DONE PR 7.*SYNC NOW pending/);
  assert.doesNotMatch(text(result), /WARN the land step exited/);
});

// CLI review 1 of b5905a35: two small holes in the fail-closed rules.
test('a lane note that says SYNC NOW pending is not a hold made by the land step: a failed land stays a failure', () => {
  const lanes = [{ id: 'other', state: 'active', note: 'PRE-PR START 5ff6835b SYNC NOW pending. WAITS ON: the run.' }];
  const w = world({ lanes, landExit: 1 });
  const result = landWrap({ pr: 7, lane: 'card-x', repo: 'o/r' }, w.deps);
  assert.equal(result.exitCode, 1, text(result));
  assert.match(text(result), /WARN the land step exited 1 after the merge/);
  assert.equal(w.ran('recheck').length, 1, 'the full recheck runs: the land step made no hold');
});

test('a nameless lock whose stat fails for any reason but a missing file holds the sync', () => {
  const dir = runStore([], []);
  const file = path.join(dir, 'odd.lock');
  fs.writeFileSync(file, '');
  const past = new Date(Date.now() - 10 * 60 * 1000);
  fs.utimesSync(file, past, past);
  const failing = (code) => () => { throw Object.assign(new Error(code), { code }); };
  assert.deepEqual(openRuns({ dir, pidAlive: () => true, stat: failing('EACCES') }), [{ unread: 'odd.lock' }]);
  assert.deepEqual(openRuns({ dir, pidAlive: () => true, stat: failing('ENOENT') }), [], 'a file that is gone ended');
});
