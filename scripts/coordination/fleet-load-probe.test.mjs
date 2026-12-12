// Tests for fleet-load-probe.mjs (fleet card 0). Each row names the change that breaks it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import {
  familyOf, probeTree, aggregate, expectedFor, countHooks, readHotPrograms, readTraceRows,
  verdictOf, compareRuns, numArg, traceHorizonWaitMs, MATCH_WINDOW_MS, FAMILIES, RESIDENT, MIN_CLAUDE, ANCHOR,
} from './fleet-load-probe.mjs';

const GB = 2 ** 30;
const proc = (pid, name, over = {}) => ({ pid, ppid: 1, name, cmd: '', ws: 0.1 * GB, priv: 0.1 * GB, cpu100ns: 0, born: '2026-12-12T00:00:00.000Z', ...over });
const REPO = join(import.meta.dirname, '..', '..');

// ---- families ----
test('F1 families by image name and command line', () => {
  assert.equal(familyOf(proc(10, 'claude.exe')), 'claude.exe');
  assert.equal(familyOf(proc(11, 'MsMpEng.exe')), 'MsMpEng');
  assert.equal(familyOf(proc(12, 'WmiPrvSE.exe')), 'WmiPrvSE');
  assert.equal(familyOf(proc(13, 'node.exe', { cmd: 'node C:\\Users\\x\\.claude\\hooks\\dist\\decision-gate.mjs' })), 'hook-node');
  assert.equal(familyOf(proc(14, 'python.exe', { cmd: 'python opc/embedding_daemon.py' })), 'embedding-daemon');
  assert.equal(familyOf(proc(15, 'cmd.exe', { cmd: 'cmd /c npx -y @wonderwhy-er/desktop-commander' })), 'desktop-commander');
  assert.equal(familyOf(proc(16, 'node.exe', { cmd: 'node scripts/coordination/wake-watch.mjs' })), 'pollers');
  assert.equal(familyOf(proc(17, 'chrome.exe')), 'other');
});

test('F2 the probe and its children are the probe family, not the family of their image', () => {
  const table = [proc(100, 'node.exe'), { ...proc(101, 'powershell.exe'), ppid: 100 }, { ...proc(102, 'conhost.exe'), ppid: 101 }, proc(200, 'node.exe', { cmd: 'x .claude/hooks/dist/a.mjs' })];
  const tree = probeTree(table, 100);
  assert.deepEqual([...tree].sort(), [100, 101, 102]);
  assert.equal(familyOf(table[1], tree), 'probe');
  assert.equal(familyOf(table[3], tree), 'hook-node');
});

// ---- CPU math ----
const sample = (ts, procs, extra = {}) => ({ ts, loadPct: 10, freeGB: 8, procs, ...extra });

test('A1 CPU-s per hour: a steady process gives delta over elapsed hours', () => {
  const t0 = Date.parse('2026-12-12T13:00:00Z');
  const mk = (cpuS) => [proc(1, 'claude.exe', { cpu100ns: cpuS * 1e7 })];
  const a = aggregate([sample(t0, mk(100)), sample(t0 + 600_000, mk(160))], 9999);
  assert.ok(Math.abs(a.families['claude.exe'].cpuSPerHr - 360) < 1e-6); // 60 s in 10 min = 360 per hour
});

test('A2 a process that exits mid-window keeps its CPU; a pid born inside the window counts from zero', () => {
  const t0 = Date.parse('2026-12-12T13:00:00Z');
  const dying = (c) => proc(2, 'MsMpEng.exe', { cpu100ns: c * 1e7 });
  const born = proc(3, 'MsMpEng.exe', { cpu100ns: 30 * 1e7, born: new Date(t0 + 100_000).toISOString() });
  const a = aggregate([
    sample(t0, [dying(10)]),
    sample(t0 + 300_000, [dying(20), born]),
    sample(t0 + 600_000, [born]),
  ], 9999);
  // dying: 20 - 10 = 10 s. born: 30 - 0 = 30 s. Total 40 s in 10 min = 240 per hour.
  assert.ok(Math.abs(a.families.MsMpEng.cpuSPerHr - 240) < 1e-6);
});

test('A3 the probe own CPU is a separate family and not in claude.exe', () => {
  const t0 = Date.parse('2026-12-12T13:00:00Z');
  const mk = (c) => [proc(50, 'node.exe', { cpu100ns: c * 1e7 }), { ...proc(51, 'powershell.exe', { cpu100ns: c * 1e7 }), ppid: 50 }];
  const a = aggregate([sample(t0, mk(0)), sample(t0 + 360_000, mk(6))], 50);
  assert.ok(a.families.probe.cpuSPerHr > 0);
  assert.equal(a.families['claude.exe'].cpuSPerHr, 0);
});

test('A5 the series keeps one load and free-memory row per sample', () => {
  const t0 = Date.parse('2026-12-12T13:00:00Z');
  const a = aggregate([sample(t0, [proc(1, 'claude.exe')], { loadPct: 20 }), sample(t0 + 30_000, [proc(1, 'claude.exe')], { loadPct: 90 }), sample(t0 + 60_000, [proc(1, 'claude.exe')])], 9999);
  assert.deepEqual(a.series.map((r) => r.loadPct), [20, 90, 10]);
  assert.equal(a.series.length, a.samples);
});

test('A4 the System Idle Process (pid 0) is not counted: its CPU time is idle time, not load', () => {
  const t0 = Date.parse('2026-12-12T13:00:00Z');
  const idle = (c) => proc(0, 'System Idle Process', { cpu100ns: c * 1e7 });
  const a = aggregate([sample(t0, [idle(0)]), sample(t0 + 360_000, [idle(7000)])], 9999);
  assert.equal(a.totalCpuSPerHr, 0);
  assert.equal(a.families.other.avgProcs, 0);
});

// ---- verdict ----
function okAgg(over = {}) {
  const t0 = Date.parse('2026-12-12T13:00:00Z');
  const six = ['claude.exe', 'claude.exe', 'claude.exe', 'claude.exe', 'claude.exe', 'claude.exe'].map((n, i) => proc(i + 1, n));
  const res = [proc(20, 'MsMpEng.exe'), proc(21, 'python.exe', { cmd: 'embedding_daemon.py' }), proc(22, 'cmd.exe', { cmd: 'desktop-commander' }), proc(23, 'T3-Code.exe')];
  const procs = over.procs ?? [...six, ...res];
  return aggregate([sample(t0, procs), sample(t0 + 60_000, procs)], 9999);
}
const hooksOk = { rowsInWindow: 5, failOpen: 0, nearMiss: 0, calls: 1 };

test('V1 six claude.exe and every resident family: OK', () => {
  assert.equal(verdictOf(okAgg(), hooksOk, null).verdict, 'OK');
});
test('V2 five claude.exe: REFUSED', () => {
  const six = okAgg().families['claude.exe'];
  assert.equal(six.minProcs, MIN_CLAUDE);
  const procs = [1, 2, 3, 4, 5].map((i) => proc(i, 'claude.exe')).concat([proc(20, 'MsMpEng.exe'), proc(21, 'python.exe', { cmd: 'embedding_daemon.py' }), proc(22, 'cmd.exe', { cmd: 'desktop-commander' }), proc(23, 'T3-Code.exe')]);
  const v = verdictOf(okAgg({ procs }), hooksOk, null);
  assert.equal(v.verdict, 'REFUSED');
  assert.match(v.reasons.join(' '), /fewer than 6 claude\.exe/);
});
test('V3 a resident family with zero processes: REFUSED and named', () => {
  const procs = [1, 2, 3, 4, 5, 6].map((i) => proc(i, 'claude.exe')).concat([proc(20, 'MsMpEng.exe'), proc(22, 'cmd.exe', { cmd: 'desktop-commander' }), proc(23, 'T3-Code.exe')]);
  const v = verdictOf(okAgg({ procs }), hooksOk, null);
  assert.equal(v.verdict, 'REFUSED');
  assert.match(v.reasons.join(' '), /embedding-daemon/);
});
test('V4 zero hook rows in the window: REFUSED', () => {
  assert.match(verdictOf(okAgg(), { rowsInWindow: 0 }, null).reasons.join(' '), /zero live hook-trace rows/);
});
test('V5 a count that cannot be computed refuses a verdict', () => {
  assert.match(verdictOf(okAgg(), null, 'HOT_PROGRAMS unreadable').reasons.join(' '), /not computable/);
});
test('V6 every family in FAMILIES is reported', () => {
  assert.deepEqual(Object.keys(okAgg().families).sort(), [...FAMILIES].sort());
  assert.ok(RESIDENT.every((f) => FAMILIES.includes(f)));
});

// ---- compare ----
test('C1 two runs inside 15 percent agree; one family at 20 percent fails; a different claude count fails', () => {
  const a = { ...okAgg(), verdict: 'OK', mode: 'idle' }, b = { ...okAgg(), verdict: 'OK', mode: 'idle' };
  for (const r of [a, b]) { r.totalCpuSPerHr = 10000; for (const f of ['claude.exe', 'MsMpEng', 'WmiPrvSE', 'embedding-daemon']) r.families[f].cpuSPerHr = 1000; }
  assert.equal(compareRuns(a, b).agree, true);
  b.families.MsMpEng.cpuSPerHr = 1250; // gap 20 percent and 250 absolute
  assert.equal(compareRuns(a, b).agree, false);
  b.families.MsMpEng.cpuSPerHr = 1000;
  b.families['claude.exe'].avgProcs = 7;
  assert.equal(compareRuns(a, b).agree, false);
});

test('C2 a family passes on an absolute gap under 100 CPU-s/hr even above 15 percent; the total has no floor', () => {
  const a = { ...okAgg(), verdict: 'OK', mode: 'idle' }, b = { ...okAgg(), verdict: 'OK', mode: 'idle' };
  for (const r of [a, b]) { r.totalCpuSPerHr = 1000; for (const f of ['claude.exe', 'MsMpEng', 'WmiPrvSE', 'embedding-daemon']) r.families[f].cpuSPerHr = 100; }
  b.families['embedding-daemon'].cpuSPerHr = 180; // 44 percent relative, 80 absolute
  assert.equal(compareRuns(a, b).agree, true);
  b.families['embedding-daemon'].cpuSPerHr = 220; // 120 absolute and 45 percent
  assert.equal(compareRuns(a, b).agree, false);
  b.families['embedding-daemon'].cpuSPerHr = 100;
  a.totalCpuSPerHr = 50; b.totalCpuSPerHr = 90; // 40 absolute, 44 percent: the total has no floor
  assert.equal(compareRuns(a, b).agree, false);
});

test('C3 a REFUSED record never passes compare, even when every number agrees', () => {
  const a = { ...okAgg(), verdict: 'OK', mode: 'idle' }, b = { ...okAgg(), verdict: 'REFUSED', mode: 'idle' };
  for (const r of [a, b]) { r.totalCpuSPerHr = 1000; for (const f of ['claude.exe', 'MsMpEng', 'WmiPrvSE', 'embedding-daemon']) r.families[f].cpuSPerHr = 100; }
  assert.equal(compareRuns(a, b).agree, false);
  b.verdict = 'OK';
  assert.equal(compareRuns(a, b).agree, true);
});

test('N1 a nonfinite, zero, negative or text --minutes or --interval is refused; a positive number and the default pass', () => {
  for (const bad of ['abc', 'NaN', 'Infinity', '0', '-5', '']) assert.throws(() => numArg(['--minutes', bad], '--minutes', 10), /positive number/);
  assert.equal(numArg(['--minutes', '30'], '--minutes', 10), 30);
  assert.equal(numArg([], '--minutes', 10), 10);
});

test('N2 the trace is read only after the match window past the last sample; a late read waits zero', () => {
  assert.equal(traceHorizonWaitMs(1000, 1000), MATCH_WINDOW_MS + 2000);
  assert.equal(traceHorizonWaitMs(1000, 1000 + MATCH_WINDOW_MS + 2000), 0);
  assert.equal(traceHorizonWaitMs(1000, 999999), 0);
});

test('C4 a window or build run is never an idle baseline, even when every number agrees (CLI run 2, line 264)', () => {
  const a = { ...okAgg(), verdict: 'OK', mode: 'idle' }, b = { ...okAgg(), verdict: 'OK', mode: 'window' };
  for (const r of [a, b]) { r.totalCpuSPerHr = 1000; for (const f of ['claude.exe', 'MsMpEng', 'WmiPrvSE', 'embedding-daemon']) r.families[f].cpuSPerHr = 100; }
  const c = compareRuns(a, b);
  assert.equal(c.agree, false);
  assert.ok(c.rows.some((r) => /idle/.test(r.metric) && !r.ok));
  b.mode = 'idle';
  assert.equal(compareRuns(a, b).agree, true);
});

test('C5 two runs on a different host do not compare, even when every number agrees (CLI run 2, line 266)', () => {
  const a = { ...okAgg(), verdict: 'OK', mode: 'idle' }, b = { ...okAgg(), verdict: 'OK', mode: 'idle' };
  for (const r of [a, b]) { r.totalCpuSPerHr = 1000; for (const f of ['claude.exe', 'MsMpEng', 'WmiPrvSE', 'embedding-daemon']) r.families[f].cpuSPerHr = 100; r.host = { cpus: 20, totalGB: 40 }; }
  assert.equal(compareRuns(a, b).agree, true);
  b.host = { cpus: 8, totalGB: 16 };
  const c = compareRuns(a, b);
  assert.equal(c.agree, false);
  assert.ok(c.rows.some((r) => /host/.test(r.metric) && !r.ok));
});

test('C6 resident counts drift between idle runs (desktop-commander 35 against 34): they still compare; the counts print as an info row that never fails (seat 12-12 14:59)', () => {
  const a = { ...okAgg(), verdict: 'OK', mode: 'idle' }, b = { ...okAgg(), verdict: 'OK', mode: 'idle' };
  for (const r of [a, b]) { r.totalCpuSPerHr = 1000; for (const f of ['claude.exe', 'MsMpEng', 'WmiPrvSE', 'embedding-daemon']) r.families[f].cpuSPerHr = 100; r.host = { cpus: 20, totalGB: 40 }; }
  a.families['desktop-commander'].avgProcs = 35; b.families['desktop-commander'].avgProcs = 34;
  a.families['T3-Code'].avgProcs = 7; b.families['T3-Code'].avgProcs = 6;
  const c = compareRuns(a, b);
  assert.equal(c.agree, true);
  const info = c.rows.find((r) => /resident counts/.test(r.metric));
  assert.ok(info && info.ok === true && info.info === true);
  b.families['claude.exe'].avgProcs = a.families['claude.exe'].avgProcs + 1; // the card gate: the same claude.exe count
  assert.equal(compareRuns(a, b).agree, false);
});

// ---- the fail-open count, scratch HOME ----
const hot = readHotPrograms(REPO);
const template = JSON.parse(readFileSync(join(REPO, '.claude', 'settings.json.template'), 'utf8'));

test('H1 HOT_PROGRAMS is read from the trace-boot source and holds the anchor', () => {
  assert.ok(hot && hot.has(ANCHOR) && hot.has('decision-gate'));
});

test('H2 expected hooks for Bash come from the template, limited to HOT_PROGRAMS, with timeouts', () => {
  const e = expectedFor(template, 'PreToolUse', 'Bash', hot);
  assert.ok(e.has(ANCHOR) && e.has('destructive-command-guard'));
  assert.ok([...e.values()].every((ms) => ms >= 1000));
});

function plantedTrace({ dropHook, slowHook }) {
  const expected = expectedFor(template, 'PreToolUse', 'Bash', hot);
  const base = Date.parse('2026-12-12T15:00:00.000Z');
  const rows = [];
  for (let c = 0; c < 3; c++) {
    for (const [name, to] of expected) {
      if (c === 1 && name === dropHook) continue;
      const slow = c === 2 && name === slowHook;
      rows.push({ ts: new Date(base + c * 30_000 + (rows.length % 7) * 40).toISOString(), name, event: 'PreToolUse', tool: 'Bash', startupMs: 50, durationMs: slow ? to * 0.9 : 100, exitCode: 0, code: 0, sessionId: 'S1', out: 'none', error: null, source: 'live' });
    }
  }
  return { rows, window: { startTs: base - 1000, endTs: base + 120_000 } };
}

test('H3 scratch HOME: one planted missing row is one fail-open, one planted slow row is one near-miss', () => {
  const home = mkdtempSync(join(os.tmpdir(), 'flp-home-'));
  const dir = join(home, '.claude', 'cache');
  mkdirSync(dir, { recursive: true });
  const { rows, window } = plantedTrace({ dropHook: 'destructive-command-guard', slowHook: 'rule-router' });
  writeFileSync(join(dir, 'hook-trace-2026-12-12.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const read = readTraceRows(dir, window);
  const r = countHooks(read, template, hot, window);
  assert.equal(r.calls, 3);
  assert.equal(r.failOpen, 1);
  assert.equal(r.failOpenRows[0].hook, 'destructive-command-guard');
  assert.equal(r.nearMiss, 1);
  assert.equal(r.nearMissRows[0].hook, 'rule-router');
});

test('H4 a complete trace has zero fail-open and zero near-miss', () => {
  const { rows, window } = plantedTrace({ dropHook: null, slowHook: null });
  const r = countHooks(rows, template, hot, window);
  assert.equal(r.calls, 3);
  assert.equal(r.failOpen, 0);
  assert.equal(r.nearMiss, 0);
});

test('H5 two parallel calls in one session count two calls and do not steal each other rows (nearest unused)', () => {
  const expected = expectedFor(template, 'PreToolUse', 'Bash', hot);
  const base = Date.parse('2026-12-12T15:00:00.000Z');
  const rows = [];
  for (let c = 0; c < 2; c++) for (const [name] of expected) rows.push({ ts: new Date(base + c * 50).toISOString(), name, event: 'PreToolUse', tool: 'Bash', startupMs: 40, durationMs: 90, exitCode: 0, code: 0, sessionId: 'S1', out: 'none', error: null, source: 'live' });
  const r = countHooks(rows, template, hot, { startTs: base - 1000, endTs: base + 5000 });
  assert.equal(r.calls, 2);
  assert.equal(r.failOpen, 0);
});

test('H6 rows with source probe or test are ignored', () => {
  const { rows, window } = plantedTrace({ dropHook: null, slowHook: null });
  const r = countHooks(rows.map((x) => ({ ...x, source: 'probe' })), template, hot, window);
  assert.equal(r.calls, 0);
  assert.equal(r.rowsInWindow, 0);
});

test('H7 a hook row 20 s from its anchor does not match (window is 15 s): that call has a fail-open', () => {
  const { rows, window } = plantedTrace({ dropHook: null, slowHook: null });
  const moved = rows.map((x) => (x.name === 'file-claims' && Date.parse(x.ts) < window.startTs + 5000 ? { ...x, ts: new Date(Date.parse(x.ts) + 20_000 - 1).toISOString() } : x));
  // the moved row for call 0 now sits 20 s from call 0 anchor and 10 s from call 1 anchor: nearest unused for call 1 may take it, so call 0 or 1 reports one fail-open
  const r = countHooks(moved, template, hot, window);
  assert.equal(r.failOpen, 1);
});
