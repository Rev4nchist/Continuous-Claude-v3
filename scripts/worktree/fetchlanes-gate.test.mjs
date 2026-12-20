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
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fetchLanes } from './orphans.mjs';

const SHIM = [
  "const argv = process.argv.slice(2);",
  "const i = argv.indexOf('--as');",
  "const as = i >= 0 ? argv[i + 1] : '';",
  "if (argv[0] !== 'board' || !argv.includes('--json')) { console.error('bad verb'); process.exit(3); }",
  "if (!process.env.CLAUDE_CODE_SESSION_ID && as !== 'worktree-reaper') { console.error('no session id'); process.exit(1); }",
  "console.log(JSON.stringify({ lanes: [{ id: 'lane-a', state: 'active' }] }));",
].join('\n');

/** Runs fn with a fake home that holds the shim, and CLAUDE_CODE_SESSION_ID removed from the env. Everything is restored and removed in finally. */
function withShim(fn) {
  const home = mkdtempSync(join(tmpdir(), 'fetchlanes-gate-'));
  const saved = process.env.CLAUDE_CODE_SESSION_ID;
  try {
    const file = join(home, '.claude', 'scripts', 'lane.mjs');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, SHIM);
    delete process.env.CLAUDE_CODE_SESSION_ID;
    return fn(home);
  } finally {
    if (saved === undefined) delete process.env.CLAUDE_CODE_SESSION_ID; else process.env.CLAUDE_CODE_SESSION_ID = saved;
    rmSync(home, { recursive: true, force: true });
  }
}

test('G1 fetchLanes reads the board with no session id by passing --as worktree-reaper', () => {
  // Breaks when line 186 of orphans.mjs drops the --as arguments: the shim exits 1 and fetchLanes returns null.
  withShim((home) => assert.deepEqual(fetchLanes(home, home), [{ id: 'lane-a', state: 'active' }]));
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
