// Isolated tests for scripts/coordination/heavy-slot-sampler.mjs (card coord-heavy-slot-measure).
// No real memory, load, clock or process table: every read is injected, the lock folder and the log folder are temp folders.
//
// How the sampler can fail, one row each, with the source change that makes the row fail:
//   a  start row         a live pre-pr lock gives no start row, or the wrong runsAtOnce        (skip the start row)
//   b  one tick a minute 2 live runs give two tick rows in a minute, or a tick every poll      (a row per run, no 60 s gap)
//   c  not heavy         a wait record, a pre-pr in phase cr, or a hook build is counted       (count every lock file)
//   d  dead pid          a lock whose pid is dead is counted                                   (drop the pid check)
//   e  end row           a vanished lock gives no end row, or no minutes and minFreeGB         (skip the end row)
//   f  bad files         gate.lock or a lock with broken JSON stops the poll or is counted     (parse without a guard)
//   g  log failure       a failed log write throws out of the poll                             (drop the catch)
//   h  read only         a poll writes, moves or removes a file in the lock folder             (sweep dead locks like run-lock)
//   i  one watch         a second watch starts while the first is alive                        (no pid file check)
//   j  report            the report mixes run counts, or judges the floor on another number    (one bucket for all rows)
// Fix round after CLI run 1 (seat ruling 2026-12-02), one row each:
//   k  direct run        the entry check fails on a path that is not a Windows path            (the backslash swap)
//   l  pid file race     a watch that starts between the check and the write is overwritten    (write without the wx flag)
//   m  live runs only    a run that ends in a poll takes that poll's low as its own minimum    (update ended runs)
// Fix round 2, card coord-heavy-slot-fixes (CodeRabbit CLI run 2 on PR 911), one row each:
//   n  median            an even count of samples gives the upper middle, not the mean of the two   (index only)
//   o  flags             a text value of --poll-seconds or --max-hours gives NaN                    (Math.max of NaN)
//   p  pid file          an empty pid file is stale at once; a dead holder is removed without a second read (no mtime test, no re-read)
//   q  pid reuse         a lock counts from its pid alone; a reused pid shows a phantom run         (no start-time test)
//   r  unknown read     a failed start-time read ('unknown') ends a live run and writes a false end row (drop on any non-number)
//   s  read cost        every poll reads the start time of every live lock (350 ms of PowerShell each, 5 s apart)  (no cache)
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readdirSync, readFileSync, statSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const S = await import('./heavy-slot-sampler.mjs').catch(() => ({}));

const T0 = 1796236000000; // a fixed clock, ms
const MIN = 60_000;

function tmp(name) { return mkdtempSync(join(tmpdir(), `hss-${name}-`)); }

/** A lock file like the real one (run-lock.mjs writeLock). */
function lock(dir, over = {}) {
  const rec = { kind: 'pre-pr', pid: 1001, pidStart: T0 - 5000, holder: 'pre-pr x', head: 'abc12345', session: '#s1', startedAt: T0 - 4000, expiresAt: T0 + 3_600_000, heavy: false, phase: 'test', ...over };
  writeFileSync(join(dir, `${rec.kind}-${rec.pid}-${rec.pidStart}.lock`), JSON.stringify(rec));
  return rec;
}

/** Injected reads. mem and load can change between polls. */
function deps(dir, over = {}) {
  const rows = [];
  const clock = { now: T0 };
  const d = {
    lockDir: dir,
    now: () => clock.now,
    readMemory: () => ({ freeGB: 12.4, standbyGB: 10.5 }),
    readLoad: () => 30,
    pidAlive: () => true,
    append: (row) => { rows.push(row); },
    ...over,
  };
  return { d, rows, clock };
}

test('a: a live pre-pr lock in phase test gives one start row with runsAtOnce 1', () => {
  const dir = tmp('a');
  lock(dir);
  const { d, rows } = deps(dir);
  const st = S.createState();
  S.poll(st, d);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].event, 'start');
  assert.equal(rows[0].runsAtOnce, 1);
  assert.equal(rows[0].pid, 1001);
  assert.equal(rows[0].kind, 'pre-pr');
  assert.equal(rows[0].phase, 'test');
  assert.equal(rows[0].freeGB, 12.4);
  assert.equal(rows[0].standbyGB, 10.5);
  assert.equal(rows[0].loadPct, 30);
  assert.equal(rows[0].ts, T0);
  assert.equal('hardFreeGB' in rows[0], false, 'the seat dropped hardFreeGB: the floor is judged on freeGB only');
  rmSync(dir, { recursive: true, force: true });
});

test('a: a lock with no phase field (old code) counts as phase test; a suite and a loop count', () => {
  const dir = tmp('a2');
  const rec = { kind: 'pre-pr', pid: 1002, pidStart: T0 - 1, holder: 'old', startedAt: T0 - 1, expiresAt: T0 + MIN };
  writeFileSync(join(dir, 'pre-pr-1002-1.lock'), JSON.stringify(rec));
  lock(dir, { kind: 'suite', pid: 1003, phase: undefined });
  lock(dir, { kind: 'loop', pid: 1004, phase: undefined });
  assert.equal(S.heavyRuns({ lockDir: dir, pidAlive: () => true }).length, 3);
  rmSync(dir, { recursive: true, force: true });
});

test('b: 2 live runs give runsAtOnce 2 and one tick row per minute, not one per run and not one per poll', () => {
  const dir = tmp('b');
  lock(dir, { pid: 1001 });
  lock(dir, { pid: 1002 });
  const { d, rows, clock } = deps(dir);
  const st = S.createState();
  S.poll(st, d); // start rows for both
  const starts = rows.filter((r) => r.event === 'start');
  assert.equal(starts.length, 2);
  assert.ok(starts.every((r) => r.runsAtOnce === 2));
  clock.now = T0 + 5_000; S.poll(st, d);
  clock.now = T0 + 30_000; S.poll(st, d);
  assert.equal(rows.filter((r) => r.event === 'tick').length, 0, 'no tick before 60 seconds');
  clock.now = T0 + 60_000; S.poll(st, d);
  const ticks = rows.filter((r) => r.event === 'tick');
  assert.equal(ticks.length, 1, 'one tick row for 2 runs');
  assert.equal(ticks[0].runsAtOnce, 2);
  assert.deepEqual(ticks[0].runs.map((r) => r.pid).sort(), [1001, 1002]);
  clock.now = T0 + 65_000; S.poll(st, d);
  assert.equal(rows.filter((r) => r.event === 'tick').length, 1, 'no second tick 5 seconds later');
  clock.now = T0 + 120_000; S.poll(st, d);
  assert.equal(rows.filter((r) => r.event === 'tick').length, 2);
  rmSync(dir, { recursive: true, force: true });
});

test('b: no live heavy run gives no row at all', () => {
  const dir = tmp('b2');
  const { d, rows, clock } = deps(dir);
  const st = S.createState();
  S.poll(st, d);
  clock.now = T0 + 5 * MIN; S.poll(st, d);
  assert.equal(rows.length, 0);
  rmSync(dir, { recursive: true, force: true });
});

test('c: a wait record, a pre-pr in phase cr and a hook build are not counted', () => {
  const dir = tmp('c');
  lock(dir, { pid: 2001, phase: 'wait' });
  lock(dir, { pid: 2002, phase: 'cr' });
  lock(dir, { kind: 'hook-build', pid: 2003, phase: undefined });
  const live = S.heavyRuns({ lockDir: dir, pidAlive: () => true });
  assert.equal(live.length, 0);
  lock(dir, { pid: 2004, phase: 'test' });
  assert.deepEqual(S.heavyRuns({ lockDir: dir, pidAlive: () => true }).map((r) => r.pid), [2004]);
  rmSync(dir, { recursive: true, force: true });
});

test('d: a lock whose pid is dead is not counted', () => {
  const dir = tmp('d');
  lock(dir, { pid: 3001 });
  lock(dir, { pid: 3002 });
  const live = S.heavyRuns({ lockDir: dir, pidAlive: (pid) => pid !== 3001 });
  assert.deepEqual(live.map((r) => r.pid), [3002]);
  rmSync(dir, { recursive: true, force: true });
});

test('e: a vanished lock gives an end row with the wall minutes and the lowest free memory of the run', () => {
  const dir = tmp('e');
  lock(dir, { pid: 4001, startedAt: T0 });
  let free = 12.0;
  const { d, rows, clock } = deps(dir, { readMemory: () => ({ freeGB: free, standbyGB: 10 }) });
  const st = S.createState();
  S.poll(st, d); // start at free 12.0
  free = 7.5; clock.now = T0 + 60_000; S.poll(st, d); // tick at 7.5
  free = 9.0;
  rmSync(join(dir, readdirSync(dir)[0]));
  clock.now = T0 + 5 * MIN; S.poll(st, d);
  const end = rows.filter((r) => r.event === 'end');
  assert.equal(end.length, 1);
  assert.equal(end[0].pid, 4001);
  assert.equal(end[0].minutes, 5);
  assert.equal(end[0].minFreeGB, 7.5);
  assert.equal(end[0].runsAtOnce, 1);
  clock.now = T0 + 6 * MIN; S.poll(st, d);
  assert.equal(rows.filter((r) => r.event === 'end').length, 1, 'the end row comes once');
  rmSync(dir, { recursive: true, force: true });
});

test('f: gate.lock, a wait record file, a lock with broken JSON and a folder that does not exist do not stop the poll', () => {
  const dir = tmp('f');
  writeFileSync(join(dir, 'gate.lock'), '{"pid":1,"pidStart":1,"nonce":"x"}');
  writeFileSync(join(dir, 'pre-pr-5001-1.lock'), '{ not json');
  writeFileSync(join(dir, 'MODE'), 'grant');
  writeFileSync(join(dir, 'runs.jsonl'), '{"event":"start"}\n');
  lock(dir, { pid: 5002 });
  assert.deepEqual(S.heavyRuns({ lockDir: dir, pidAlive: () => true }).map((r) => r.pid), [5002]);
  assert.deepEqual(S.heavyRuns({ lockDir: join(dir, 'nope'), pidAlive: () => true }), []);
  rmSync(dir, { recursive: true, force: true });
});

test('g: a failed log write does not throw out of the poll and the state still moves on', () => {
  const dir = tmp('g');
  lock(dir, { pid: 6001 });
  const { d } = deps(dir, { append: () => { throw new Error('disk full'); } });
  const st = S.createState();
  assert.doesNotThrow(() => S.poll(st, d));
  assert.equal(st.runs.size, 1, 'the run is known, so the next poll does not repeat the start row');
  rmSync(dir, { recursive: true, force: true });
});

test('g: appendRow returns false on an unwritable log path and never throws', () => {
  const dir = tmp('g2');
  const file = join(dir, 'a-file');
  writeFileSync(file, 'x');
  assert.equal(S.appendRow(join(file, 'sub'), { ts: 1 }), false);
  assert.equal(S.appendRow(dir, { ts: 1 }), true);
  assert.equal(JSON.parse(readFileSync(join(dir, 'heavy-slot-log.jsonl'), 'utf8').trim()).ts, 1);
  rmSync(dir, { recursive: true, force: true });
});

test('h: a poll, a start and an end leave the lock folder byte-identical (no write, no move, no remove)', () => {
  const dir = tmp('h');
  lock(dir, { pid: 7001 });
  lock(dir, { pid: 7002 });
  const snap = () => readdirSync(dir).sort().map((n) => [n, readFileSync(join(dir, n), 'utf8'), statSync(join(dir, n)).mtimeMs]);
  const before = snap();
  const { d, clock } = deps(dir, { pidAlive: (pid) => pid !== 7002 }); // 7002 is dead: run-lock would sweep it, the sampler must not
  const st = S.createState();
  S.poll(st, d);
  clock.now = T0 + MIN; S.poll(st, d);
  assert.deepEqual(snap(), before);
  rmSync(dir, { recursive: true, force: true });
});

test('i: a second watch is refused while the first is alive, and allowed when the first is dead', () => {
  const dir = tmp('i');
  const first = S.claimWatch(dir, { pid: 8001, pidAlive: () => true });
  assert.equal(first.ok, true);
  const second = S.claimWatch(dir, { pid: 8002, pidAlive: (pid) => pid === 8001 });
  assert.equal(second.ok, false);
  assert.equal(second.holder, 8001);
  const third = S.claimWatch(dir, { pid: 8003, pidAlive: () => false });
  assert.equal(third.ok, true);
  rmSync(dir, { recursive: true, force: true });
});

const row = (event, runsAtOnce, freeGB, loadPct, ts = T0) => ({ ts, event, runsAtOnce, freeGB, standbyGB: 9, loadPct });

test('j: the report buckets start and tick rows by runsAtOnce and judges the floor on freeGB only', () => {
  const rows = [
    row('start', 1, 12.0, 20), row('tick', 1, 11.0, 30),
    row('start', 2, 9.0, 40), row('tick', 2, 2.5, 60), row('tick', 2, 6.0, 55),
    row('end', 2, 8.0, 10),
  ];
  const rep = S.report(rows);
  assert.deepEqual(rep.buckets.map((b) => b.runsAtOnce), [1, 2]);
  const b1 = rep.buckets[0];
  const b2 = rep.buckets[1];
  assert.equal(b1.samples, 2);
  assert.equal(b1.minFreeGB, 11.0);
  assert.equal(b2.samples, 3, 'an end row is not a sample of that run count');
  assert.equal(b2.minFreeGB, 2.5);
  assert.equal(b2.medianFreeGB, 6.0);
  assert.equal(b2.maxLoadPct, 60);
  assert.equal(b2.under3GB, 1);
  assert.equal(b1.under3GB, 0);
  assert.equal(rep.peakRunsAtOnce, 2);
  assert.equal(rep.minFreeGB, 2.5);
  assert.equal(JSON.stringify(rep).includes('hardFree'), false);
});

test('j: the report text names each run count and has no hardFreeGB column; a day filter drops other days', () => {
  const day1 = Date.UTC(2026, 11, 2, 18, 0, 0); // 12:00 CST on 2 Dec
  const day2 = Date.UTC(2026, 11, 3, 18, 0, 0);
  const rows = [row('start', 1, 12.0, 20, day1), row('tick', 3, 4.0, 70, day2)];
  const rep = S.report(rows, { day: '2026-12-02' });
  assert.deepEqual(rep.buckets.map((b) => b.runsAtOnce), [1]);
  const text = S.formatReport(rep);
  assert.match(text, /1 run/);
  assert.equal(/hardFree/i.test(text), false);
  assert.match(text, /min free/i);
});

test('k: isMain is true for the file that node runs and false for another file, on any platform', () => {
  assert.equal(typeof S.isMain, 'function');
  const me = fileURLToPath(new URL('./heavy-slot-sampler.mjs', import.meta.url));
  const url = pathToFileURL(me).href;
  assert.equal(S.isMain(url, me), true);
  assert.equal(S.isMain(url, join(dirname(me), 'other.mjs')), false);
  assert.equal(S.isMain(url, undefined), false);
});

test('k: running the file directly with sample prints one JSON reading and writes no log', () => {
  const locks = tmp('k-locks');
  const logs = tmp('k-logs');
  const file = fileURLToPath(new URL('./heavy-slot-sampler.mjs', import.meta.url));
  const r = spawnSync(process.execPath, [file, 'sample'], { encoding: 'utf8', timeout: 60_000, env: { ...process.env, RUN_LOCK_DIR: locks, HEAVY_SLOT_DIR: logs } });
  assert.equal(r.status, 0, `exit ${r.status}: ${r.stderr}`);
  const out = JSON.parse(r.stdout);
  assert.equal(typeof out.ts, 'number');
  assert.equal(typeof out.freeGB, 'number');
  assert.deepEqual(out.runs, []);
  assert.deepEqual(readdirSync(logs), [], 'sample writes nothing');
  rmSync(locks, { recursive: true, force: true });
  rmSync(logs, { recursive: true, force: true });
});

test('l: a watch that takes the pid file between the check and the write wins; the late one is refused', () => {
  const dir = tmp('l');
  // The seam plants a live holder just before the claim writes, as a second watch starting at the same moment would.
  const writeFile = (file, data, opts) => {
    writeFileSync(file, JSON.stringify({ pid: 9001, startedAt: T0 }));
    return writeFileSync(file, data, opts);
  };
  const late = S.claimWatch(dir, { pid: 9002, pidAlive: (pid) => pid === 9001, writeFile });
  assert.equal(late.ok, false);
  assert.equal(late.holder, 9001);
  assert.equal(JSON.parse(readFileSync(join(dir, 'heavy-slot-watch.pid'), 'utf8')).pid, 9001, 'the first holder keeps the file');
  rmSync(dir, { recursive: true, force: true });
});

test('l: a stale pid file (dead holder) is replaced with the new pid', () => {
  const dir = tmp('l2');
  writeFileSync(join(dir, 'heavy-slot-watch.pid'), JSON.stringify({ pid: 9101, startedAt: T0 }));
  const r = S.claimWatch(dir, { pid: 9102, pidAlive: () => false });
  assert.equal(r.ok, true);
  assert.equal(JSON.parse(readFileSync(join(dir, 'heavy-slot-watch.pid'), 'utf8')).pid, 9102);
  rmSync(dir, { recursive: true, force: true });
});

test('m: the poll in which a run ends does not lower that run\'s minimum, and a live run still takes it', () => {
  const dir = tmp('m');
  lock(dir, { pid: 9201, startedAt: T0 });
  lock(dir, { pid: 9202, startedAt: T0 });
  let free = 12.0;
  const { d, rows, clock } = deps(dir, { readMemory: () => ({ freeGB: free, standbyGB: 10 }) });
  const st = S.createState();
  S.poll(st, d); // both start at 12.0
  free = 1.0; // a low read in the poll where 9201 ends
  rmSync(join(dir, readdirSync(dir).find((n) => n.includes('9201'))));
  clock.now = T0 + 5 * MIN; S.poll(st, d);
  const end = rows.find((r) => r.event === 'end' && r.pid === 9201);
  assert.equal(end.minFreeGB, 12.0, 'the ended run never saw the 1.0 read');
  assert.equal(st.runs.get(9202).minFreeGB, 1.0, 'the run that stays takes the 1.0 read');
  rmSync(dir, { recursive: true, force: true });
});

test('n: the median of an even count is the mean of the two middle values; an odd count keeps the middle one', () => {
  const med = (frees) => S.report(frees.map((f) => row('tick', 1, f, 10))).buckets[0].medianFreeGB;
  assert.equal(med([11, 12]), 11.5);
  assert.equal(med([8, 2, 6, 4]), 5);
  assert.equal(med([9, 1, 5]), 5);
  assert.equal(med([7]), 7);
});

test('o: numFlag falls back to the default on text or a non-finite value and says so once; a number keeps its minimum', () => {
  assert.equal(typeof S.numFlag, 'function');
  const calls = [];
  const warn = (m) => calls.push(m);
  assert.equal(S.numFlag(['--poll-seconds', 'abc'], '--poll-seconds', 5, 1, warn), 5);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /poll-seconds/);
  assert.equal(S.numFlag(['--max-hours', 'Infinity'], '--max-hours', 14, 0.01, warn), 14);
  assert.equal(calls.length, 2);
  assert.equal(S.numFlag(['--poll-seconds', '7'], '--poll-seconds', 5, 1, warn), 7);
  assert.equal(S.numFlag(['--max-hours', '0.001'], '--max-hours', 14, 0.01, warn), 0.01);
  assert.equal(S.numFlag([], '--poll-seconds', 5, 1, warn), 5);
  assert.equal(calls.length, 2, 'a missing flag and a good value say nothing');
});

test('p: an empty pid file that was just written is held; an old empty one is stale', () => {
  const dir = tmp('p1');
  const file = join(dir, 'heavy-slot-watch.pid');
  writeFileSync(file, '');
  const fresh = S.claimWatch(dir, { pid: 9301, pidAlive: () => false });
  assert.equal(fresh.ok, false, 'a watch between the create and its write is not stale');
  const old = new Date(Date.now() - 10 * MIN);
  utimesSync(file, old, old);
  const stale = S.claimWatch(dir, { pid: 9302, pidAlive: () => false });
  assert.equal(stale.ok, true);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).pid, 9302);
  rmSync(dir, { recursive: true, force: true });
});

test('p: a dead holder is removed only when the file is unchanged on a second read', () => {
  const dir = tmp('p2');
  const file = join(dir, 'heavy-slot-watch.pid');
  writeFileSync(file, JSON.stringify({ pid: 9400, startedAt: T0 }));
  // While the claim tests the dead holder, another watch replaces the file with its own live pid.
  const pidAlive = (pid) => {
    if (pid === 9400) { writeFileSync(file, JSON.stringify({ pid: 9402, startedAt: T0 + 1 })); return false; }
    return pid === 9402;
  };
  const r = S.claimWatch(dir, { pid: 9401, pidAlive });
  assert.equal(r.ok, false);
  assert.equal(r.holder, 9402);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).pid, 9402, 'the new holder keeps its file');
  rmSync(dir, { recursive: true, force: true });
});

test('q: a lock counts only when the live start time of its pid matches pidStart; a reused pid is not a run', () => {
  const dir = tmp('q');
  lock(dir, { pid: 9501, pidStart: T0 });
  lock(dir, { pid: 9502, pidStart: T0 });
  lock(dir, { pid: 9503, pidStart: T0 });
  lock(dir, { pid: 9504, pidStart: T0 });
  const starts = { 9501: T0 + 500, 9502: T0 + 60_000, 9503: null, 9504: T0 + S.SAME_PROCESS_MS };
  const live = S.heavyRuns({ lockDir: dir, pidAlive: () => true, pidStart: (pid) => starts[pid] });
  assert.deepEqual(live.map((r) => r.pid), [9501], 'same start counts; a start 60 s later, no start and exactly the limit do not');
  rmSync(dir, { recursive: true, force: true });
});

test('q: a lock with no pidStart (old code) falls back to the pid test', () => {
  const dir = tmp('q2');
  writeFileSync(join(dir, 'pre-pr-9601-1.lock'), JSON.stringify({ kind: 'pre-pr', pid: 9601, holder: 'old', startedAt: T0, expiresAt: T0 + MIN }));
  const live = S.heavyRuns({ lockDir: dir, pidAlive: () => true, pidStart: () => T0 + 99_999 });
  assert.deepEqual(live.map((r) => r.pid), [9601]);
  rmSync(dir, { recursive: true, force: true });
});

test('q: the sampler constant equals SAME_PROCESS_MS in run-lock.mjs, read from its source', () => {
  const src = readFileSync(fileURLToPath(new URL('./run-lock.mjs', import.meta.url)), 'utf8');
  const m = src.match(/const SAME_PROCESS_MS = ([0-9_]+);/);
  assert.ok(m, 'run-lock.mjs names SAME_PROCESS_MS');
  assert.equal(S.SAME_PROCESS_MS, Number(m[1].replace(/_/g, '')));
});

test("r: an 'unknown' start-time read keeps the run; null and a number that differs by the limit still drop it", () => {
  const dir = tmp('r');
  lock(dir, { pid: 9701, pidStart: T0 });
  lock(dir, { pid: 9702, pidStart: T0 });
  lock(dir, { pid: 9703, pidStart: T0 });
  const starts = { 9701: 'unknown', 9702: null, 9703: T0 + S.SAME_PROCESS_MS };
  const live = S.heavyRuns({ lockDir: dir, pidAlive: () => true, pidStart: (pid) => starts[pid] });
  assert.deepEqual(live.map((r) => r.pid), [9701], 'only the failed read keeps its run');
  rmSync(dir, { recursive: true, force: true });
});

test("r: a poll with a failed start-time read writes no end row and no second start row", () => {
  const dir = tmp('r2');
  lock(dir, { pid: 9801, pidStart: T0, startedAt: T0 });
  let start = T0;
  let lookups = 0;
  const { d, rows, clock } = deps(dir, { pidStart: () => { lookups++; return start; } });
  const st = S.createState();
  S.poll(st, d); // one start row; the verified (pid, pidStart) pair is cached for START_RECHECK_MS
  assert.equal(lookups, 1, 'the first poll reads the start time');
  // A poll inside the cache window never reads again, so a failed read could not show there: poll at the recheck time (card coord-seat-tools-followups, CLI run 2 minor of PR 913).
  start = 'unknown'; clock.now = T0 + S.START_RECHECK_MS; S.poll(st, d);
  assert.equal(lookups, 2, "the failed ('unknown') read reaches pidStart");
  assert.equal(rows.filter((r) => r.event === 'end').length, 0, 'no false end row after the failed read');
  start = T0; clock.now = T0 + S.START_RECHECK_MS + S.START_UNKNOWN_RETRY_MS; S.poll(st, d);
  assert.equal(lookups, 3, "an 'unknown' answer is read again after START_UNKNOWN_RETRY_MS (30 s), not at the next 5 s poll");
  assert.equal(rows.filter((r) => r.event === 'start').length, 1, 'no second start row');
  assert.equal(rows.filter((r) => r.event === 'end').length, 0, 'no false end row');
  rmSync(dir, { recursive: true, force: true });
});

test("r: the sampler's unknown marker is the same word as UNKNOWN in run-lock.mjs, read from its source", () => {
  const src = readFileSync(fileURLToPath(new URL('./run-lock.mjs', import.meta.url)), 'utf8');
  const m = src.match(/const UNKNOWN = '([^']+)';/);
  assert.ok(m, 'run-lock.mjs names UNKNOWN');
  assert.equal(S.PID_START_UNKNOWN, m[1]);
});

test('s: a verified (pid, pidStart) pair is read once, then again after 60 s, not on every poll', () => {
  const dir = tmp('s');
  lock(dir, { pid: 9901, pidStart: T0, startedAt: T0 });
  let reads = 0;
  const { d, rows, clock } = deps(dir, { pidStart: () => { reads += 1; return T0; } });
  const st = S.createState();
  S.poll(st, d);
  assert.equal(reads, 1, 'the first poll reads');
  clock.now = T0 + 5_000; S.poll(st, d);
  clock.now = T0 + 10_000; S.poll(st, d);
  clock.now = T0 + 55_000; S.poll(st, d);
  assert.equal(reads, 1, 'no read inside 60 s');
  clock.now = T0 + 60_000; S.poll(st, d);
  assert.equal(reads, 2, 'one read at 60 s');
  assert.equal(rows.filter((r) => r.event === 'start').length, 1);
  rmSync(dir, { recursive: true, force: true });
});

test("s: a lock file with a new pidStart is read at once, and an 'unknown' read is tried again after 30 s", () => {
  const dir = tmp('s2');
  lock(dir, { pid: 9911, pidStart: T0, startedAt: T0 });
  const starts = { v: T0 };
  let reads = 0;
  const { d, clock } = deps(dir, { pidStart: () => { reads += 1; return starts.v; } });
  const st = S.createState();
  S.poll(st, d);
  assert.equal(reads, 1);
  // a new run with the same pid: a new lock file and a new pidStart
  rmSync(join(dir, readdirSync(dir)[0]));
  lock(dir, { pid: 9911, pidStart: T0 + 100_000, startedAt: T0 + 100_000 });
  starts.v = T0 + 100_000;
  clock.now = T0 + 5_000; S.poll(st, d);
  assert.equal(reads, 2, 'a new pidStart is a new key: read at once');
  starts.v = 'unknown';
  rmSync(join(dir, readdirSync(dir)[0]));
  lock(dir, { pid: 9912, pidStart: T0, startedAt: T0 });
  clock.now = T0 + 10_000; S.poll(st, d);
  const afterFirstUnknown = reads;
  clock.now = T0 + 15_000; S.poll(st, d);
  assert.equal(reads, afterFirstUnknown, "an 'unknown' answer is not read again inside 30 s (card runlock-sampler-wmi)");
  clock.now = T0 + 10_000 + S.START_UNKNOWN_RETRY_MS; S.poll(st, d);
  assert.equal(reads, afterFirstUnknown + 1, "an 'unknown' answer is read again after 30 s");
  rmSync(dir, { recursive: true, force: true });
});

// Card prepr-sampler-small-runs: test runs that take no lock, and the minutes when nothing runs. One row for each failure:
//   t  classify      a one-file run is called a suite, or a server is called a test run        (match any "test" in the line)
//   u  roots only    the child processes of one run are counted as more runs                   (no ancestor test)
//   v  lock tree     the gates of a pre-pr are counted as small runs                           (ignore the lock pids)
//   w  idle          no idle row, an idle row on every poll, or a process read on every poll   (no 60 s gate)
//   x  small         a small run is not logged apart from the heavy runs, or the row holds the command line
//   y  fail open     a failed process read stops the poll or is counted as idle                (no catch, empty list)
//   z  report        idle and small-run minutes are missing, or they change the heavy buckets
//   aa one reader    seat-assign names its own lock folder, or heavyRuns() ignores RUN_LOCK_DIR
const proc = (pid, ppid, cmd) => ({ pid, ppid, cmd });
const NODE = '"C:\\Program Files\\nodejs\\node.exe"';

test('t: a test runner command is a single-file run or a suite; other commands are neither', () => {
  const is = (cmd) => S.classifyTestRun(cmd);
  assert.equal(is(`${NODE} --test scripts/a.test.mjs`), 'single-file');
  assert.equal(is(`node --test --test-name-pattern "two calls" "C:\\a b\\x.test.mjs"`), 'single-file');
  assert.equal(is('node scripts/a.test.mjs'), 'single-file');
  assert.equal(is('node --test a.test.mjs b.test.mjs'), 'suite');
  assert.equal(is('node --test'), 'suite');
  assert.equal(is('node --test scripts/**/*.test.mjs'), 'suite');
  assert.equal(is('node C:/p/node_modules/vitest/vitest.mjs run'), 'suite');
  assert.equal(is('node C:/p/node_modules/vitest/vitest.mjs run src/a.test.ts'), 'single-file');
  assert.equal(is('node server.mjs --port 3000'), null);
  assert.equal(is('node scripts/tool.mjs fixtures/a.test.mjs'), null, 'a test file as an argument of a tool is not a run');
  assert.equal(is('node -e "require(\'node:test\')" --test'), null);
  assert.equal(is('C:\\tools\\testrunner.exe --test'), null);
  assert.equal(is(''), null);
  assert.equal(is(null), null);
});

test('t2: a --test after the script is an argument of that script, not a node option', () => {
  const is = (cmd) => S.classifyTestRun(cmd);
  assert.equal(is('node scripts/tool.mjs --test'), null);
  assert.equal(is('node scripts/tool.mjs --test a.test.mjs'), null);
  assert.equal(is('node --test'), 'suite');
});

test('t3: every positional selector after node --test counts; an option value does not', () => {
  const is = (cmd) => S.classifyTestRun(cmd);
  assert.equal(is('node --test a.test.mjs "test/**/*.js"'), 'suite', 'a second selector, a glob, makes a suite');
  assert.equal(is('node --test a.test.mjs test'), 'suite', 'a second selector, a folder, makes a suite');
  assert.equal(is('node --test --test-name-pattern two a.test.mjs'), 'single-file', 'an option value is no selector');
  assert.equal(is('node --test --test-reporter=spec a.test.mjs'), 'single-file');
});

test('t4: a vitest option value is no file selector, with a space or with =', () => {
  const is = (cmd) => S.classifyTestRun(cmd);
  assert.equal(is('node C:/p/vitest.mjs run src/a.test.ts --config vitest.config.ts'), 'single-file');
  assert.equal(is('node C:/p/vitest.mjs run src/a.test.ts --config=vitest.config.ts'), 'single-file');
  assert.equal(is('node C:/p/vitest.mjs run src/a.test.ts src/b.test.ts'), 'suite');
});

test('t5: a vitest worker or timeout option value is no file selector, with a space or with =', () => {
  const is = (cmd) => S.classifyTestRun(cmd);
  assert.equal(is('node C:/p/vitest.mjs run src/a.test.ts --maxWorkers 1'), 'single-file');
  assert.equal(is('node C:/p/vitest.mjs run src/a.test.ts --maxWorkers=1'), 'single-file');
  assert.equal(is('node C:/p/vitest.mjs run src/a.test.ts --testTimeout 20000'), 'single-file');
  assert.equal(is('node C:/p/vitest.mjs run src/a.test.ts src/b.test.ts --maxWorkers 1'), 'suite');
});

test('u: the children of one run are not more runs', () => {
  const list = [
    proc(10, 1, 'cmd.exe /d /s /c npm run test:scripts'),
    proc(11, 10, 'node --test scripts/**/*.test.mjs'),
    proc(12, 11, 'node scripts/a.test.mjs'),
    proc(13, 12, 'node --test b.test.mjs'),
    proc(20, 1, 'node --test one.test.mjs'),
  ];
  assert.deepEqual(S.smallRuns(list, []), { suite: 1, singleFile: 1 });
});

test('v: a test process under a lock pid belongs to that heavy run; a loop of parent ids ends', () => {
  const list = [
    proc(500, 1, 'node scripts/github/pre-pr.mjs --wait-lock'),
    proc(501, 500, 'cmd.exe /c npm test'),
    proc(502, 501, 'node --test scripts/**/*.test.mjs'),
    proc(600, 601, 'node --test one.test.mjs'),
    proc(601, 600, 'cmd.exe'),
  ];
  assert.deepEqual(S.smallRuns(list, [500]), { suite: 0, singleFile: 1 });
});

test('w: with nothing running, one idle row a minute and one process read a minute', () => {
  const dir = tmp('w');
  let reads = 0;
  const { d, rows, clock } = deps(dir, { readProcesses: () => { reads += 1; return []; } });
  const st = S.createState();
  for (let s = 0; s <= 120; s += 5) { clock.now = T0 + s * 1000; S.poll(st, d); }
  assert.deepEqual(rows.map((r) => r.event), ['idle', 'idle', 'idle']);
  assert.equal(reads, 3);
  assert.equal(rows[0].runsAtOnce, 0);
  assert.equal(rows[0].loadPct, 30);
  rmSync(dir, { recursive: true, force: true });
});

test('x: a small run gives a small row with its counts, beside a heavy run too, and no command line', () => {
  const dir = tmp('x');
  let list = [proc(20, 1, 'node --test C:/secret-folder/one.test.mjs')];
  const { d, rows, clock } = deps(dir, { readProcesses: () => list });
  const st = S.createState();
  S.poll(st, d);
  assert.deepEqual(rows.map((r) => [r.event, r.runsAtOnce, r.suite, r.singleFile]), [['small', 0, 0, 1]]);
  assert.equal(/secret-folder|one\.test/.test(JSON.stringify(rows)), false);
  lock(dir, { pid: 500 });
  list = [proc(500, 1, 'node pre-pr.mjs'), proc(502, 500, 'node --test a.test.mjs b.test.mjs'), proc(30, 1, 'node --test')];
  clock.now = T0 + MIN; S.poll(st, d);
  const small = rows.filter((r) => r.event === 'small').at(-1);
  assert.deepEqual([small.runsAtOnce, small.suite, small.singleFile], [1, 1, 0]);
  assert.equal(rows.filter((r) => r.event === 'start').length, 1, 'the heavy start row is as before');
  rmSync(dir, { recursive: true, force: true });
});

test('y: a failed process read gives an unknown row, never an idle row, and the heavy rows go on', () => {
  const dir = tmp('y');
  const { d, rows, clock } = deps(dir, { readProcesses: () => { throw new Error('no powershell'); } });
  const st = S.createState();
  assert.doesNotThrow(() => S.poll(st, d));
  clock.now = T0 + MIN; d.readProcesses = () => null; S.poll(st, d);
  assert.deepEqual(rows.map((r) => r.event), ['unknown', 'unknown']);
  lock(dir, { pid: 700 });
  clock.now = T0 + MIN + 5_000; S.poll(st, d);
  assert.equal(rows.filter((r) => r.event === 'start').length, 1);
  assert.equal(rows.filter((r) => r.event === 'idle').length, 0);
  rmSync(dir, { recursive: true, force: true });
});

test('z: the report counts idle, small-run and unknown minutes apart from the heavy buckets', () => {
  const extra = (event, suite, singleFile, runsAtOnce = 0) => ({ ts: T0, event, runsAtOnce, suite, singleFile, freeGB: 1.0, loadPct: 99 });
  const rows = [row('start', 1, 12.0, 20), extra('idle'), extra('idle'), extra('small', 1, 0), extra('small', 0, 2, 1), extra('unknown')];
  const rep = S.report(rows);
  assert.equal(rep.idleMinutes, 2);
  assert.deepEqual(rep.smallRunMinutes, { suite: 1, singleFile: 1 });
  assert.equal(rep.unknownMinutes, 1);
  assert.equal(rep.samples, 1);
  assert.equal(rep.minFreeGB, 12.0);
  const text = S.formatReport(rep);
  assert.match(text, /idle[^\n]*2/i);
  assert.match(text, /suite[^\n]*1/i);
  assert.match(S.formatReport(S.report([extra('idle')])), /idle[^\n]*1/i, 'a day with no heavy run still shows its idle minutes');
});

test('aa: heavyRuns() with no folder reads RUN_LOCK_DIR, and seat-assign names no folder of its own', () => {
  const dir = tmp('aa');
  lock(dir, { pid: process.pid, pidStart: undefined });
  const url = new URL('./heavy-slot-sampler.mjs', import.meta.url).href;
  const code = `const s = await import(${JSON.stringify(url)}); console.log(s.heavyRuns().length);`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 60_000, env: { ...process.env, RUN_LOCK_DIR: dir } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), '1');
  const src = readFileSync(fileURLToPath(new URL('./seat-assign.mjs', import.meta.url)), 'utf8');
  assert.match(src, /s\.heavyRuns\(\)/);
  assert.equal(src.includes("'run-locks'"), false);
  rmSync(dir, { recursive: true, force: true });
});

// Seat word 12-08 (commit-free floor lowered to 8 GB until measured), one row each:
//   bb commit free    a row kind has no commitFreeGB, or the report loses the lowest value        (leave a row without it)
//   cc memory read    a failed or short PowerShell answer gives a false 0 instead of null          (Number('') is 0)
test('bb: start, tick, minute and end rows carry commitFreeGB, and the report gives the lowest one', () => {
  const dir = tmp('bb');
  lock(dir, { pid: 4101, startedAt: T0 });
  let commit = 20;
  const { d, rows, clock } = deps(dir, { readMemory: () => ({ freeGB: 12, standbyGB: 9, commitFreeGB: commit }), readProcesses: () => [proc(30, 1, 'node --test')] });
  const st = S.createState();
  S.poll(st, d);
  commit = 9.5; clock.now = T0 + MIN; S.poll(st, d);
  commit = 14; rmSync(join(dir, readdirSync(dir)[0])); clock.now = T0 + 2 * MIN; S.poll(st, d);
  assert.deepEqual([...new Set(rows.map((r) => r.event))].sort(), ['end', 'small', 'start', 'tick']);
  assert.ok(rows.every((r) => typeof r.commitFreeGB === 'number'), 'every row kind has the field');
  const rep = S.report(rows);
  assert.equal(rep.minCommitFreeGB, 9.5);
  assert.match(S.formatReport(rep), /commit free[^\n]*9\.5/i);
  assert.equal(S.report([row('tick', 1, 12, 10)]).minCommitFreeGB, null, 'old rows have no value');
  rmSync(dir, { recursive: true, force: true });
});

test('cc: the memory answer gives null for a part that is missing or not a number, never 0', () => {
  assert.deepEqual(S.parseMemory('10737418240 15728640\r\n'), { standbyGB: 10, commitFreeGB: 15 });
  assert.deepEqual(S.parseMemory(''), { standbyGB: null, commitFreeGB: null });
  assert.deepEqual(S.parseMemory('10737418240'), { standbyGB: 10, commitFreeGB: null });
  assert.deepEqual(S.parseMemory('x -1'), { standbyGB: null, commitFreeGB: null });
});

test('cc2: an empty standby field keeps its place, so the commit value never moves into it', () => {
  assert.deepEqual(S.parseMemory(' 15728640\r\n'), { standbyGB: null, commitFreeGB: 15 });
  assert.deepEqual(S.parseMemory('10737418240 \r\n'), { standbyGB: 10, commitFreeGB: null });
});

// ---------- card runlock-sampler-wmi: fewer and lighter WMI reads ----------

/** A fake powershell.exe that records its command text. */
const fakePs = (stdout, status = 0) => { const calls = []; const spawn = (_exe, args) => { calls.push(String(args?.[3] ?? '')); return { status, stdout, stderr: '' }; }; return { spawn, calls }; };

test('HS-S1: the memory read drops the standby performance counter class and keeps FreeVirtualMemory', () => {
  const ps = fakePs(' 4194304\r\n');
  const m = S.realMemory({ spawn: ps.spawn });
  assert.equal(ps.calls.length, 1, 'one PowerShell call');
  assert.doesNotMatch(ps.calls[0], /PerfOS_Memory|Standby/i, 'no performance counter class (it makes WmiPrvSE refresh its counters)');
  assert.match(ps.calls[0], /Win32_OperatingSystem -Property FreeVirtualMemory/, 'one light read of the commit free memory');
  assert.equal(m.commitFreeGB, 4, 'commitFreeGB still reads');
  assert.equal(m.standbyGB, null, 'the standby reference number is gone: null, never 0');
  assert.equal(typeof m.freeGB, 'number');
});

test('HS-S1b: a failed memory read gives nulls, never a number', () => {
  const m = S.realMemory({ spawn: fakePs('', 1).spawn });
  assert.equal(m.commitFreeGB, null);
  assert.equal(m.standbyGB, null);
});

test('HS-S2: the process table read asks only for the four properties it uses', () => {
  const ps = fakePs('[{"pid":1,"ppid":0,"cmd":null}]');
  const list = S.realProcesses({ spawn: ps.spawn, platform: 'win32' });
  assert.equal(ps.calls.length, 1);
  assert.match(ps.calls[0], /Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CommandLine/);
  assert.deepEqual(list, [{ pid: 1, ppid: 0, cmd: null }]);
  assert.equal(S.realProcesses({ spawn: fakePs('x', 1).spawn, platform: 'win32' }), null, 'a failed read is null (unknown), never an empty list');
  assert.equal(S.realProcesses({ spawn: ps.spawn, platform: 'linux' }), null, 'not Windows: null');
});

test('HS-S3: an unknown start read is tried again after 30 s, not at every 5 s poll, and the run stays counted', () => {
  const dir = tmp('hs3');
  lock(dir, { pid: 9921, pidStart: T0, startedAt: T0 });
  let reads = 0;
  const { d, rows, clock } = deps(dir, { pidStart: () => { reads += 1; return 'unknown'; } });
  const st = S.createState();
  for (let s = 0; s < 30; s += 5) { clock.now = T0 + s * 1000; S.poll(st, d); }
  assert.equal(reads, 1, 'six polls inside 30 s read once');
  assert.equal(rows.filter((r) => r.event === 'start').length, 1, 'the run is counted while the read is unknown');
  assert.equal(rows.filter((r) => r.event === 'end').length, 0, 'an unknown read is never an end');
  clock.now = T0 + 30_000; S.poll(st, d);
  assert.equal(reads, 2, 'read again at 30 s');
  rmSync(dir, { recursive: true, force: true });
});
