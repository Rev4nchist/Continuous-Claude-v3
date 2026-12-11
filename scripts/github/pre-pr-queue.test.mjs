// Card prepr-wait-queue: a builder arms a ready head (--queue). The run waits for the one slot, then merges main, runs the
// V7.10 check and writes START and END itself. Design: .claudedocs/e2e-prepr-wait-queue/plan.md.
// No live store, no real gate, no network: the lock store is a temp folder and every machine read is injected.
//
// How it can fail, one test each:
//   two at once     an armed run is granted beside a running pre-pr, because LIMITS allows 4
//   no merge        the grant logs START on the old head, with no merge of main
//   merge conflict  a failed merge or V7.10 check still logs START and runs the gates
//   gives up        a waiter behind a long queue ends after 60 minutes
//   silent run      the seat gets no START line with the merged head
//   unsafe head     a HIGH, CRITICAL, unknown-band or head-bound-tap card is armed
//   no cause        the START row does not say why the head is new
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as prePr from './pre-pr.mjs';
import { acquire, releaseSync, waitForGrant } from '../coordination/run-lock.mjs';
import { laneReporter } from './lib/prepr-armed.mjs';
import { openStarts } from './land-wrap.mjs';

const T0 = Date.parse('2026-12-10T23:00:00Z');
const made = [];
after(() => { for (const p of made) { try { rmSync(p, { recursive: true, force: true }); } catch { /* a leftover shows in the folder count */ } } });

/** A lock store in a temp folder, in grant mode with the live limits (4 and 4). */
function store() {
  const dir = mkdtempSync(join(tmpdir(), 'prepr-queue-'));
  made.push(dir);
  writeFileSync(join(dir, 'MODE'), 'grant');
  writeFileSync(join(dir, 'LIMITS'), '{"test":4,"heavy":4}');
  const alive = new Map([[100, 1100], [101, 1101], [9000, 9900]]);
  return {
    dir, alive,
    d: { dir, now: () => T0, sleep: async () => {}, samples: async () => ({ free: [8, 8, 8], load: [10, 10, 10] }), pidStart: (pid) => alive.get(pid) ?? null, prePrProcs: () => [], selfPid: 9000 },
  };
}

test('an armed run is not granted beside a running pre-pr, although LIMITS allows 4', async () => {
  const s = store();
  assert.equal((await acquire({ kind: 'pre-pr', pid: 100, holder: 'running' }, s.d)).granted, true);
  const armed = await acquire({ kind: 'pre-pr', pid: 101, holder: 'armed', maxRunning: 1, wait: true }, s.d);
  assert.equal(armed.granted, false, 'maxRunning 1 holds the armed run while pid 100 is in its test phase');
});

/** takeRunLock with a lock that grants at once. It records the calls in order. */
function fakeLock(calls) {
  const grant = { granted: true, lines: [], file: 'x.lock', freeGB: 8, loadPct: 10, mode: 'grant' };
  return {
    mode: () => 'grant',
    acquire: async () => grant,
    waitForGrant: async (opts, deps, limits) => { calls.push(['wait', typeof opts === 'function' ? opts() : opts, limits]); return grant; },
    setPhase: () => {}, setHeavy: () => ({ changed: false }),
    logRun: (row) => calls.push(['log', row]),
  };
}

async function arm({ mergeOk = true } = {}) {
  const calls = [];
  const exits = [];
  let head = 'aaaaaaa1';
  const queue = {
    maxWaitMs: 4 * 60 * 60_000,
    merge: async () => { calls.push(['merge']); if (mergeOk) head = 'bbbbbbb2'; return mergeOk ? { ok: true, lines: [] } : { ok: false, lines: ['merge-base: REFUSED conflict in a.mjs'] }; },
    report: (event) => calls.push(['report', event]),
  };
  await prePr.takeRunLock({ bodyPath: 'body.md', wait: true, queue, factsOf: () => ({ head, heavy: false }), lock: fakeLock(calls), say: () => {}, install: () => {}, exit: (code) => exits.push(code), pid: 101 });
  const starts = calls.filter((c) => c[0] === 'log' && c[1].event === 'start').map((c) => c[1]);
  return { calls, exits, starts };
}

test('on grant: main is merged first, then START names the merged head', async () => {
  const { calls, starts } = await arm();
  assert.equal(calls.filter((c) => c[0] === 'merge').length, 1, 'the merge ran once');
  assert.equal(starts.length, 1);
  assert.equal(starts[0].head, 'bbbbbbb2', 'START names the head after the merge');
});

test('a refused merge or V7.10 check ends with exit 1 and no START row', async () => {
  const { exits, starts } = await arm({ mergeOk: false });
  assert.deepEqual(exits, [1]);
  assert.equal(starts.length, 0);
});

test('an armed run waits with its own limit of 4 hours, not 60 minutes', async () => {
  const { calls } = await arm();
  const wait = calls.find((c) => c[0] === 'wait');
  assert.equal(wait[2]?.maxMs, 4 * 60 * 60_000);
  assert.equal(wait[1].maxRunning, 1);
});

test('the armed run reports START with the merged head for the lane line', async () => {
  const { calls } = await arm();
  const start = calls.find((c) => c[0] === 'report')?.[1];
  assert.deepEqual(start && { word: start.word, head: start.head }, { word: 'START', head: 'bbbbbbb2' });
});

// The arm refusals. Each row is one head that must keep today's flow.
const SAFE = { band: { band: 'MID', tapFiles: [] }, goRow: { head: 'a' }, v710Exit: 0, capFlag: false, run2: false };
const REFUSED = [
  ['band HIGH', { band: { band: 'HIGH', tapFiles: [] } }],
  ['band CRITICAL', { band: { band: 'CRITICAL', tapFiles: [] } }],
  ['band not known', { band: null }],
  ['a tap-list file', { band: { band: 'MID', tapFiles: ['.claude/hooks/src/x-guard.ts'] } }],
  ['no GO row', { goRow: null }],
  ['V7.10 fails now', { v710Exit: 1 }],
  ['a cap flag', { capFlag: true }],
  ['CLI run 2 in play', { run2: true }],
];

test('arm refusals: a safe MID head is armed, each unsafe head gets a reason', () => {
  assert.equal(typeof prePr.queueRefusal, 'function', 'pre-pr.mjs exports queueRefusal');
  assert.equal(prePr.queueRefusal(SAFE), null);
  for (const [name, change] of REFUSED) assert.equal(typeof prePr.queueRefusal({ ...SAFE, ...change }), 'string', name);
});

/** A git that answers the two reads of whyNewHead. */
const gitOf = ({ ancestor = true, ownCommits = '' }) => (args) => (args[0] === 'merge-base' ? { status: ancestor ? 0 : 1, stdout: '' } : { status: 0, stdout: ownCommits });

test('why a head is new: first, same, merge of main, new commits, rewritten', () => {
  assert.equal(typeof prePr.whyNewHead, 'function', 'pre-pr.mjs exports whyNewHead');
  const why = (lastHead, git = gitOf({})) => prePr.whyNewHead({ lastHead, head: 'b', git });
  assert.equal(why(null), 'first');
  assert.equal(why('b'), 'same-head');
  assert.equal(why('a'), 'merge-main');
  assert.equal(why('a', gitOf({ ownCommits: 'c0ffee\n' })), 'new-commits');
  assert.equal(why('a', gitOf({ ancestor: false })), 'rewritten');
});

test('two queued heads run back to back: the second is granted within 90 s of the release', async () => {
  const s = store();
  let now = T0;
  let releasedAt = null;
  const deps = { ...s.d, now: () => now, sleep: async (ms) => {
    now += ms;
    if (!releasedAt && now - T0 >= 5 * 60_000) { releasedAt = now; releaseSync({ pid: 100, kind: 'pre-pr' }, s.d); }
  } };
  assert.equal((await acquire({ kind: 'pre-pr', pid: 100, holder: 'first' }, deps)).granted, true);
  const r = await waitForGrant({ kind: 'pre-pr', pid: 101, holder: 'second', maxRunning: 1 }, deps, { maxMs: 4 * 60 * 60_000 });
  assert.equal(r.granted, true);
  assert.ok(releasedAt !== null && now >= releasedAt, 'not before the first run freed its place');
  assert.ok(now - releasedAt <= 90_000, `idle gap ${(now - releasedAt) / 1000} s`);
});

test('the START row names why the head is new', async () => {
  const calls = [];
  await prePr.takeRunLock({ bodyPath: 'body.md', why: () => 'merge-main', factsOf: () => ({ head: 'aaaaaaa1', heavy: false }), lock: fakeLock(calls), say: () => {}, install: () => {}, pid: 101 });
  assert.equal(calls.find((c) => c[0] === 'log' && c[1].event === 'start')[1].why, 'merge-main');
});

test('the lane lines are the words land-wrap reads, and a failed write is printed', () => {
  const sent = [];
  const said = [];
  const report = laneReporter({ lane: 'card-x', say: (l) => said.push(l), run: (cmd, args) => { sent.push(args.slice(1)); return { status: sent.length === 2 ? 1 : 0 }; } });
  report({ word: 'START', head: 'bbbbbbb2' });
  assert.equal(openStarts([{ id: 'card-x', state: 'active', note: sent[0][2] }]).length, 1, 'START reads as an open run');
  assert.equal(sent[1][0], 'say');
  assert.equal(said.length, 1, 'the failed say is printed');
  report({ word: 'END', head: 'bbbbbbb2', result: 'PASS' });
  assert.deepEqual(openStarts([{ id: 'card-x', state: 'active', note: sent[2][2] }]), [], 'END closes it');
});

test('a run stopped by an error still writes its END line', () => {
  const lines = [];
  prePr.endRowAtExit(3, { state: { started: { pid: 1, head: 'bbbbbbb2', at: T0, report: (e) => lines.push(e) }, ended: false }, lock: { logRun: () => {} } });
  assert.deepEqual(lines, [{ word: 'END', head: 'bbbbbbb2', result: 'ERROR' }]);
});
