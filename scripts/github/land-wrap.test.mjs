// land-wrap: one command for the go check, the land, the recheck and LAND DONE (card land-wrapper-low-mid).
// Every outside call is a fake: nothing here reads GitHub, the lane board or the seat facts store, and nothing lands.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { landWrap, openStarts, parseArgs } from './land-wrap.mjs';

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

/** A world in which PR 7 is a MID pull request with a seat go and a Land tap. Each test changes one thing. */
function world(over = {}) {
  const calls = [];
  let merged = false;
  const w = {
    files: ['src/a.mjs'], head: HEAD, goRows: [GO_ROW], tap: 0, landExit: 0, landMerges: true, onMain: true,
    lanes: [], boardError: false, recheckOn: false, ...over,
  };
  const deps = {
    env: {},
    config: () => CONFIG,
    gh: (endpoint) => {
      if (endpoint.includes('/files?')) return w.files.map((filename) => ({ filename, status: 'modified' }));
      return {
        state: merged ? 'closed' : 'open', merged, merge_commit_sha: merged ? MERGE : null,
        head: { sha: w.head }, changed_files: w.changedFiles ?? w.files.length, labels: [],
      };
    },
    readRows: () => w.goRows,
    board: () => { if (w.boardError) throw new Error('no board'); return { lanes: w.lanes }; },
    git: (args) => { calls.push(['git', ...args]); return { status: args[0] === 'merge-base' && !w.onMain ? 1 : 0, stdout: '' }; },
    run: (what, args) => {
      calls.push([what, ...args]);
      if (what === 'tap') return { status: w.tap, stdout: '' };
      if (what === 'land') { merged = w.landMerges; return { status: w.landExit, stdout: 'LANDED' }; }
      if (what === 'recheck') return { status: 0, stdout: 'PASS recheck PR 7\nLAND DONE text' };
      return { status: 0, stdout: 'sent' };
    },
    recheckOn: () => w.recheckOn,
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
  ['ELEVATED', ['gates/b.mjs'], /band (ELEVATED|HIGH)/],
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

test('an open START lands with -NoSync, skips the full recheck and says SYNC NOW is pending', () => {
  const lanes = [{ id: 'other', state: 'active', note: '15:07 CST PRE-PR START 5ff6835b. WAITS ON: the run. NEXT: END.' }];
  const { result, ran } = wrap({ lanes });
  assert.equal(result.exitCode, 0, text(result));
  assert.deepEqual(ran('land')[0], ['land', '-Pr', '7', '-NoSync']);
  assert.equal(ran('recheck').length, 0);
  assert.match(text(result), /SYNC NOW pending.*5ff6835b/);
  assert.match(text(result), /LAND DONE PR 7/);
  assert.equal(ran('send').length, 0, 'seat.builderRecheck is off, so the seat sends it');
});

test('with seat.builderRecheck on, the partial LAND DONE is sent', () => {
  const lanes = [{ id: 'other', state: 'active', note: 'HOOK BUILD START (one)' }];
  const { result, ran } = wrap({ lanes, recheckOn: true });
  assert.equal(result.exitCode, 0, text(result));
  assert.equal(ran('send').length, 1);
});

test('an unreadable board means -NoSync', () => {
  const { ran, result } = wrap({ boardError: true });
  assert.deepEqual(ran('land')[0], ['land', '-Pr', '7', '-NoSync']);
  assert.match(text(result), /board cannot be read/);
});

test('a -NoSync land whose merge is not on fork/main fails and sends nothing', () => {
  const { result, ran } = wrap({ boardError: true, onMain: false, recheckOn: true });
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
