// Tests for scripts/github/lib/proc.mjs. Every test names the source change that would break it.
// No test here stops a real process: each call passes a `kill` recorder, and the process table is synthetic.
// Run: node --test scripts/github/lib/proc.test.mjs
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import * as proc from './proc.mjs';
import * as prePr from '../pre-pr.mjs';

const { killTree } = proc;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const T = 1_700_000_000_000; // any start time in Unix ms
const BORN = [T, T + 20]; // the caller saw the spawn between these two times
const SELF = 9000;

/** A table reader over rows [pid, parent, started]. `later` is what every read after the first one gives. */
const reader = (rows, later = rows) => {
  let reads = 0;
  return () => new Map((reads++ === 0 ? rows : later).map(([pid, parent, started]) => [pid, { parent, started }]));
};
const run = (pid, rows, opts = {}) => {
  const killed = [];
  killTree(pid, { platform: 'win32', self: SELF, table: reader(rows, opts.later), kill: (p) => killed.push(p), ...opts });
  return killed;
};

// Breaks if the walk stops going children-first (the root first would orphan the rest), or a gone pid ends the walk.
test('killTree stops the children first, then the root, and ignores a process that is gone', () => {
  const rows = [[10, 1, T + 5], [11, 10, T + 30], [12, 10, T + 40], [13, 11, T + 50]];
  const killed = [];
  killTree(10, { platform: 'win32', self: SELF, born: BORN, table: reader(rows), kill: (p) => { killed.push(p); if (p === 12) throw Object.assign(new Error('gone'), { code: 'ESRCH' }); } });
  assert.deepEqual(killed, [13, 11, 12, 10]);
});

// Breaks if the order check is removed: a stranger whose old parent number is reused would be stopped, with all it started.
test('a child older than its parent is a reused number: it and its subtree survive', () => {
  const rows = [[10, 1, T + 5], [11, 10, T + 30], [50, 10, T - 60_000], [51, 50, T - 50_000]];
  assert.deepEqual(run(10, rows, { born: BORN }), [11, 10]);
});

// Breaks if an unreadable start time is read as 0, or accepted.
test('a child with no readable start time survives', () => {
  assert.deepEqual(run(10, [[10, 1, T + 5], [11, 10, null], [12, 11, T + 30]], { born: BORN }), [10]);
});

// Breaks if the window check on the root is removed: a new owner of the root number would be stopped.
test('a root number that now belongs to another process is not stopped', () => {
  assert.deepEqual(run(10, [[10, 1, T + 60_000]], { born: BORN }), []);
});

// Breaks if a gone root ends the walk (a grandchild stays alive), or the lower bound is dropped (a stranger dies).
test('with the root gone, only a child born since the spawn is stopped', () => {
  const rows = [[11, 10, T + 30], [13, 11, T + 40], [50, 10, T - 60_000]];
  assert.deepEqual(run(10, rows, { born: BORN }), [13, 11]);
});

// Breaks if a gone root with no born window falls back to the walk by parent number.
test('with the root gone and no born window, nothing is stopped', () => {
  assert.deepEqual(run(10, [[11, 10, T + 30]]), []);
});

// Breaks if the upper bound is dropped: the children of the new owner of the root number would be stopped.
test('with the root number reused, the children of the new owner survive', () => {
  const rows = [[10, 1, T + 60_000], [11, 10, T + 30], [70, 10, T + 61_000]];
  assert.deepEqual(run(10, rows, { born: BORN }), [11]);
});

// Breaks if the exit time of the root is not an upper bound: after the exit its number is free, and a stranger can spawn under it.
test('with the root gone and its exit seen, a child born after the exit survives', () => {
  const rows = [[11, 10, T + 30], [70, 10, T + 60_000]];
  assert.deepEqual(run(10, rows, { born: [...BORN, T + 1000] }), [11]);
});

// Breaks if the exit bound gets slack again: a real child cannot start after its parent ended, so every ms there is stranger time.
test('with the root gone, a child born a few ms after the exit was seen survives', () => {
  const rows = [[11, 10, T + 30], [70, 10, T + 1050]];
  assert.deepEqual(run(10, rows, { born: [...BORN, T + 1000] }), [11]);
});

// Breaks if the root check ignores the exit time: a short child can leave its number to a stranger inside the spawn slack.
test('a root number taken again right after the exit is not ours, though it is inside the spawn window', () => {
  const rows = [[10, 1, T + 60], [11, 10, T + 70]];
  assert.deepEqual(run(10, rows, { born: [...BORN, T + 40] }), []);
});

// Breaks if the walk of a gone root reaches far back again: the child of an older owner of the number would be stopped.
test('with the root gone, a child born 60 ms before the spawn survives', () => {
  assert.deepEqual(run(10, [[11, 10, T + 30], [50, 10, T - 60]], { born: BORN }), [11]);
});

// Breaks if the root check takes a start at the very ms of the exit: the walk below already leaves that ms out.
test('a root number taken in the same ms as the exit is not ours', () => {
  assert.deepEqual(run(10, [[10, 1, T + 40], [11, 10, T + 50]], { born: [...BORN, T + 40] }), []);
});

// Breaks if the single-pid fallback runs for a child that already ended: after the group is empty its number can be a stranger.
test('on POSIX an exited child gets the group kill only, never its bare number', () => {
  const calls = [];
  const kill = (p) => { calls.push(p); throw new Error('no such group'); };
  const child = { pid: 10, exitCode: 0, signalCode: null, kill: () => {} };
  proc.stopByHandle(child, { platform: 'linux', kill });
  proc.killChild(child, { platform: 'linux', kill });
  proc.killChild({ ...child, exitCode: null, signalCode: 'SIGKILL' }, { platform: 'linux', kill });
  assert.deepEqual(calls, [-10, -10, -10]);
});

// Breaks if a caller with a born window but no handle can still stop an ended child by its bare number.
test('on POSIX a born window with an exit time stops the group only', () => {
  const calls = [];
  killTree(10, { platform: 'linux', born: [...BORN, T + 40], kill: (p) => { calls.push(p); throw new Error('no such group'); } });
  assert.deepEqual(calls, [-10]);
});

// Breaks if recordBorn stops noting when the exit of the child was seen.
test('recordBorn keeps the spawn window and adds the time of the exit', () => {
  const child = new EventEmitter();
  const born = proc.recordBorn(child, T);
  assert.equal(child.born, born);
  assert.equal(born.length, 2);
  child.emit('exit', 0);
  assert.ok(born[2] >= born[1], JSON.stringify(born));
});

// Breaks if the guard on a root with no start time is removed: without born it would be stopped by number alone.
test('a root with no readable start time is not stopped', () => {
  assert.deepEqual(run(10, [[10, 1, null], [11, 10, T + 30]]), []);
});

// Breaks if the slack on the spawn window is removed: the two clocks are not read at the same instant.
test('a root that started a few ms before the window is still ours', () => {
  assert.deepEqual(run(10, [[10, 1, T - 50]], { born: BORN }), [10]);
});

// Breaks if the second read before the stops is removed: a number reused after the plan would be stopped.
test('a number whose start time changes before the stop is not stopped, and a gone one is not signalled', () => {
  const rows = [[10, 1, T + 5], [11, 10, T + 30], [12, 10, T + 40]];
  const later = [[10, 1, T + 5], [11, 500, T + 90_000]];
  assert.deepEqual(run(10, rows, { born: BORN, later }), [10]);
});

// Breaks if a failed table read still stops the root: with no start time the number cannot be trusted.
test('a table that cannot be read stops nothing', () => {
  assert.deepEqual(run(10, [], { born: BORN }), []);
});

// Breaks if the guard on this process and its ancestors is removed.
test('this process and its ancestors are never stopped', () => {
  const rows = [[10, 1, T + 5], [8000, 10, T + 10], [SELF, 8000, T + 30], [11, 10, T + 40]];
  assert.deepEqual(run(10, rows, { born: BORN }), []);
  assert.deepEqual(run(SELF, rows), []);
});

// Breaks if the `seen` set is removed from the walk: a pid that lists an ancestor as a child would loop for ever.
test('killTree stops a pid once even when the process table holds a cycle', () => {
  assert.deepEqual(run(10, [[10, 11, T + 5], [11, 10, T + 5]], { born: BORN }), [11, 10]);
});

// Breaks if killChild stops passing the born window of the child to killTree.
test('killChild passes the born window that the spawn site recorded on the child', () => {
  const killed = [];
  proc.killChild({ pid: 10, born: BORN }, { platform: 'win32', self: SELF, table: reader([[11, 10, T + 30]]), kill: (p) => killed.push(p) });
  assert.deepEqual(killed, [11]);
});

// Breaks if a Windows stop goes by number again: the number of an ended child can belong to a stranger. The handle cannot.
test('stopByHandle on Windows stops by the child handle only, and on POSIX stops the group', () => {
  const byHandle = [];
  const byPid = [];
  const child = { pid: 10, kill: (signal) => byHandle.push(signal) };
  proc.stopByHandle(child, { platform: 'win32', kill: (p) => byPid.push(p) });
  assert.deepEqual([byHandle, byPid], [['SIGKILL'], []]);
  proc.stopByHandle(child, { platform: 'linux', kill: (p) => { byPid.push(p); if (p < 0) throw new Error('no such group'); } });
  assert.deepEqual([byHandle, byPid], [['SIGKILL'], [-10, 10]]);
});

// Breaks if the POSIX path stops signalling the process group (-pid), or its fallback after a failed group kill is dropped.
test('killTree on POSIX kills the group, and falls back to the single pid', () => {
  const posix = [];
  killTree(10, { platform: 'linux', kill: (p) => posix.push(p) });
  assert.deepEqual(posix, [-10]);
  const seen = [];
  killTree(10, { platform: 'linux', kill: (p) => { seen.push(p); if (p < 0) throw new Error('no such group'); } });
  assert.deepEqual(seen, [-10, 10]);
});

// Breaks if a bad pid reaches the process table (a CIM call of about 5 s) or a stop: on POSIX, -0 is the group of this process.
test('killTree answers an invalid pid with no stop and no table read', () => {
  const stops = [];
  for (const platform of ['win32', 'linux']) {
    for (const bad of [undefined, null, 0, -4, 1.5, '12']) {
      killTree(bad, { platform, table: () => assert.fail('table read'), kill: (p) => stops.push(p) });
    }
  }
  assert.deepEqual(stops, []);
});

// Breaks if pre-pr.mjs gets its own copy of killTree again (two copies would drift), or stops re-exporting it for old importers.
test('pre-pr.mjs re-exports the same killTree', () => {
  assert.equal(prePr.killTree, killTree);
});

// Breaks if the Windows tree-kill switch of the task killer is used: it is forbidden on this machine.
test('proc.mjs never calls taskkill', () => {
  assert.doesNotMatch(readFileSync(path.join(HERE, 'proc.mjs'), 'utf8'), /taskkill/i);
});
