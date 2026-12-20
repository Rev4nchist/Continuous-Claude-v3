// Fast gate test for fetchLanes in scripts/worktree/orphans.mjs (card temp-run-owned, the worktree reaper fix).
// orphans.test.mjs is slow and sits on the skip list, so no gate ran the fix. This file runs it in well under a second.
//
// Bug (12-18): the scheduled worktree reaper runs with CLAUDE_CODE_SESSION_ID unset. lane.mjs refuses `board` without a session id
// unless `--as <name>` names one. fetchLanes passed no --as, got exit 1, returned null, and the reaper kept all 102 folders ("lane unknown").
// The fake shim below copies that refusal. It accepts only the identity `worktree-reaper`.
//
// How it can fail, one test each:
//   G1 fetchLanes stops passing `--as worktree-reaper` (the scheduled reaper sees no board again)
//   G2 fetchLanes treats a refusal (exit 1) as an empty board instead of null (every folder would look "lane: none" and be a candidate)
//   G3 an empty lane list is read as a board (seat ruling 12-20: a bad board fails closed, so it must be null)
//   G4 a board with no `re-program` lane is read as a board (a partial or wrong board would let the reaper treat every lane as closed)
//   G5 a board with `re-program` is NOT refused (the guard must not reject a good board)
//   P1 parseLanes (the --lanes-file path too) reads an empty list, a list without re-program, another board or a file with no board key as a board
//   G7 fetchLanes does not name the board with `--project continuous-claude` (LANE_PROJECT or a stale registry mirror could make it read another program board)
//   G6 a null board does not make laneInfo say "unknown", or decide() does not keep the folder with the reason "board unreadable" (seat addendum 12-20)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { decide, fetchLanes, laneInfo, parseLanes } from './orphans.mjs';

const GOOD = [{ id: 're-program', state: 'active' }, { id: 'lane-a', state: 'active' }];
const BOARD = 'continuous-claude';
/** The text `lane.mjs board --json` prints: the board key and the lanes. */
const boardJson = (lanes, board = BOARD) => JSON.stringify({ board, lanes });

// The shim records its argv in FAKE_ARGV_FILE (when set) and prints the board it was asked for.
const shimText = (lanes, board = BOARD) => [
  "import { appendFileSync } from 'node:fs';",
  "const argv = process.argv.slice(2);",
  "if (process.env.FAKE_ARGV_FILE) appendFileSync(process.env.FAKE_ARGV_FILE, JSON.stringify(argv) + '\\n');",
  "const i = argv.indexOf('--as');",
  "const as = i >= 0 ? argv[i + 1] : '';",
  "if (argv[0] !== 'board' || !argv.includes('--json')) { console.error('bad verb'); process.exit(3); }",
  "if (!process.env.CLAUDE_CODE_SESSION_ID && as !== 'worktree-reaper') { console.error('no session id'); process.exit(1); }",
  `console.log(${JSON.stringify(boardJson(lanes, board))});`,
].join('\n');

/** Runs fn with a fake home that holds the shim, and CLAUDE_CODE_SESSION_ID removed from the env. Everything is restored and removed in finally. */
function withShim(fn, lanes = GOOD, board = BOARD) {
  const home = mkdtempSync(join(tmpdir(), 'fetchlanes-gate-'));
  const saved = process.env.CLAUDE_CODE_SESSION_ID;
  try {
    const file = join(home, '.claude', 'scripts', 'lane.mjs');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, shimText(lanes, board));
    delete process.env.CLAUDE_CODE_SESSION_ID;
    return fn(home);
  } finally {
    if (saved === undefined) delete process.env.CLAUDE_CODE_SESSION_ID; else process.env.CLAUDE_CODE_SESSION_ID = saved;
    rmSync(home, { recursive: true, force: true });
  }
}

test('G1 fetchLanes reads the board with no session id by passing --as worktree-reaper', () => {
  // Breaks when fetchLanes drops the `--as worktree-reaper` arguments from its spawnSync call: the shim exits 1 and fetchLanes returns null.
  withShim((home) => assert.deepEqual(fetchLanes(home, home), GOOD));
});

test('G2 a refused board read is null, never an empty list', () => {
  // Breaks when a failed read turns into [] : every folder would then match no lane and look like a removal candidate.
  const home = mkdtempSync(join(tmpdir(), 'fetchlanes-gate-'));
  try {
    const file = join(home, '.claude', 'scripts', 'lane.mjs');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "console.error('refused'); process.exit(1);");
    assert.equal(fetchLanes(home, home), null);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('G3 an empty lane list is null (fail closed)', () => {
  // Breaks when fetchLanes returns [] for a board with no lanes: the reaper would find no open lane and keep nothing.
  withShim((home) => assert.equal(fetchLanes(home, home), null), []);
});

test('G4 lanes without re-program are null (fail closed)', () => {
  // Breaks when the re-program check is dropped: a partial or wrong board would pass as the real one.
  withShim((home) => assert.equal(fetchLanes(home, home), null), [{ id: 'lane-a', state: 'active' }, { id: 'lane-b', state: 'merged' }]);
  withShim((home) => assert.equal(fetchLanes(home, home), null), [{ id: 're-program-2', state: 'active' }]);
});

test('G5 lanes with re-program are returned whole, whatever the state of re-program', () => {
  // Breaks when the guard rejects a good board, or reads the state of re-program instead of its presence.
  withShim((home) => assert.deepEqual(fetchLanes(home, home), [{ id: 're-program', state: 'parked' }]), [{ id: 're-program', state: 'parked' }]);
});

test('G6 a null board makes laneInfo say unknown and decide() keep the folder', () => {
  // Breaks when laneInfo(null) stops saying "unknown" or decide() lets an old, empty, unlisted folder through on an unreadable board.
  const lane = laneInfo(null, 'some-folder');
  assert.deepEqual(lane, { text: 'unknown', open: false });
  const scan = { errors: 0, links: 0, hasGit: false, nonTldrFiles: 0 };
  const verdict = decide({ scan, git: null, ageMs: 30 * 24 * 3600 * 1000, lane });
  assert.equal(verdict.verdict, 'keep');
  assert.match(verdict.reason, /board unreadable/);
  withShim((home) => {
    const board = fetchLanes(home, home);
    assert.equal(board, null);
    const kept = decide({ scan, git: null, ageMs: 30 * 24 * 3600 * 1000, lane: laneInfo(board, 'some-folder') });
    assert.equal(kept.verdict, 'keep');
    assert.match(kept.reason, /board unreadable/);
  }, []);
});

test('G7 fetchLanes names the board: the spawn carries --project continuous-claude after --as worktree-reaper', () => {
  // Breaks when `--project continuous-claude` is dropped from fetchLanes: LANE_PROJECT or a stale registry mirror could point the reaper at another program board.
  const log = join(mkdtempSync(join(tmpdir(), 'fetchlanes-argv-')), 'argv.log');
  const saved = process.env.FAKE_ARGV_FILE;
  try {
    process.env.FAKE_ARGV_FILE = log;
    withShim((home) => assert.deepEqual(fetchLanes(home, home), GOOD));
    const argv = JSON.parse(readFileSync(log, 'utf8').trim().split('\n')[0]);
    assert.deepEqual(argv.slice(0, 2), ['board', '--json']);
    const p = argv.indexOf('--project');
    assert.ok(p >= 0 && argv[p + 1] === BOARD, JSON.stringify(argv));
    assert.equal(argv[argv.indexOf('--as') + 1], 'worktree-reaper');
  } finally {
    if (saved === undefined) delete process.env.FAKE_ARGV_FILE; else process.env.FAKE_ARGV_FILE = saved;
    rmSync(dirname(log), { recursive: true, force: true });
  }
});

test('G8 fetchLanes returns null when the board that answers is another one, even with a re-program lane', () => {
  // Breaks when the board key is not checked: every program board has a re-program lane (aegis P2).
  withShim((home) => assert.equal(fetchLanes(home, home), null), GOOD, 'another-program');
});

test('P1 parseLanes reads only the continuous-claude board with a re-program lane: an empty list, another board and no board key are null', () => {
  // Breaks when the check stays in fetchLanes only: orphans.mjs --lanes-file and reap-worktrees.mjs --lanes-file call parseLanes and would take a bad file as a board.
  assert.deepEqual(parseLanes(boardJson(GOOD)), GOOD);
  assert.deepEqual(parseLanes(`warning line\n${boardJson(GOOD)}`), GOOD, 'lines before the first { are skipped');
  assert.equal(parseLanes(boardJson([])), null, 'an empty lanes array');
  assert.equal(parseLanes(boardJson([{ id: 'lane-a', state: 'active' }])), null, 'no re-program lane');
  assert.equal(parseLanes(boardJson(GOOD, 'another-program')), null, 'another board');
  assert.equal(parseLanes(boardJson(GOOD, '*')), null, 'the all-boards view');
  assert.equal(parseLanes(JSON.stringify({ lanes: GOOD })), null, 'no board key');
  assert.equal(parseLanes('not json'), null);
  assert.equal(parseLanes(JSON.stringify({ board: BOARD })), null, 'no lanes key');
});

test('P2 an empty lanes file keeps every folder with the reason "board unreadable"', () => {
  // Breaks when parseLanes([]) is a board: laneInfo would say "none" and decide() would pass the folder.
  const lanes = parseLanes(boardJson([]));
  assert.equal(lanes, null);
  const scan = { errors: 0, links: 0, hasGit: false, nonTldrFiles: 0 };
  const kept = decide({ scan, git: null, ageMs: 30 * 24 * 3600 * 1000, lane: laneInfo(lanes, 'any-folder') });
  assert.equal(kept.verdict, 'keep');
  assert.match(kept.reason, /board unreadable/);
});
