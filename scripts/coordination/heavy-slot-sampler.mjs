#!/usr/bin/env node
/**
 * heavy-slot-sampler.mjs: a LOG-ONLY sampler of the heavy runs (card coord-heavy-slot-measure).
 *
 * Why: Dave's limit (card run-lock-heavy-4) lets 4 heavy runs go at once with 3 GB free. This log shows what free memory
 * and load really do at each count of runs at once, so the trial days (card coord-trial-days) can pass or fail on numbers.
 *
 * It refuses nothing and changes no limit. It READS the run-lock files and never writes, moves or removes anything in that folder.
 * Seat ruling 2026-12-02: free memory is os.freemem(), the same number run-lock reads (freed-on-demand standby cache counts as
 * free, as Windows Available does). standbyGB is logged for reference only. The report judges the 3 GB floor on freeGB only.
 * Since card runlock-sampler-wmi (2026-12-12) the sampler no longer reads the standby WMI counter: standbyGB is null in new rows. Old rows keep their numbers.
 *
 * A heavy run is a lock file whose kind is heavy in run-lock's KINDS and, for a pre-pr, whose phase is test (no phase counts
 * as test, as in run-lock). Wait records (phase wait), a pre-pr in phase cr, light kinds, gate.lock, files that are not
 * locks, broken JSON and a lock whose pid is dead are skipped. An old-code pre-pr that holds no lock is not seen.
 *
 * Log: <HEAVY_SLOT_DIR or ~/.claude/state>/heavy-slot-log.jsonl, one JSON line each:
 *   start  a heavy lock appeared        one row for each new run, runsAtOnce = runs live after it
 *   tick   once a minute while runs live  one row for all runs, runs = [{pid, kind, phase}]
 *   end    a heavy lock vanished        minutes (wall time from the lock's startedAt), minFreeGB (lowest sample while it lived)
 *   fields: ts (ms), event, runsAtOnce, freeGB, standbyGB, commitFreeGB (GB), loadPct, and for start and end: pid, kind, phase, heavy, head, session.
 * A failed log write never stops the watch.
 *
 * Test runs that take no lock (card prepr-sampler-small-runs). Once a minute the watch also reads the process table and writes
 * at most one of these rows. Their event names are new, so the report buckets above read the same rows as before.
 *   small    node --test or vitest runs outside every lock pid: suite = N, singleFile = N, runsAtOnce = heavy runs beside them
 *   idle     no heavy run and no small run
 *   unknown  the process read failed. It is never counted as idle.
 * One sample a minute counts MINUTES, not runs: a run shorter than a minute can be missed. A row never holds a command line.
 * Not seen: pytest and other runners. A pre-pr in phase cr is not heavy, so such a minute can read as idle.
 *
 * Usage: node scripts/coordination/heavy-slot-sampler.mjs watch [--poll-seconds 5] [--max-hours 14]
 *        ... sample            print one reading as JSON, write nothing
 *        ... report [--day YYYY-MM-DD] [--json]   the one-page read: samples by count of runs at once
 * No scheduled task: a session starts watch with run_in_background. A pid file (heavy-slot-watch.pid) refuses a second watch.
 * Test seams: RUN_LOCK_DIR (the lock folder) and HEAVY_SLOT_DIR (the log and pid folder).
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { KINDS, defaultDir as defaultLockDir, realPidStart } from './run-lock.mjs';

/** A pid start time within this of the recorded one is the same process. Same value as SAME_PROCESS_MS in run-lock.mjs (row q reads that file and compares). */
export const SAME_PROCESS_MS = 2_000;
/** The word realPidStart returns when its read failed (UNKNOWN in run-lock.mjs, which does not export it; a row compares them). A failed read keeps the run. */
export const PID_START_UNKNOWN = 'unknown';
/** A verified (pid, pidStart) pair is read again after this long. One read costs about 350 ms of PowerShell. */
export const START_RECHECK_MS = 60_000;
export const START_UNKNOWN_RETRY_MS = 30_000; // a start read that failed ('unknown') is read again after this long

const MIN = 60_000;
const TICK_MS = MIN;
const FLOOR_GB = 3; // V7.3: the 3 GB floor
const LOG_NAME = 'heavy-slot-log.jsonl';
const PID_NAME = 'heavy-slot-watch.pid';
const REPORT_ZONE = 'America/Chicago';

export const defaultLogDir = () => process.env.HEAVY_SLOT_DIR || join(os.homedir(), '.claude', 'state');

/** Is the process alive? Signal 0 only tests. EPERM means it exists. */
export function realPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e && e.code === 'EPERM'; }
}

// ---------- which runs are heavy and live ----------

const isHeavyLock = (r) => Boolean(KINDS[r.kind]?.heavy) && (r.kind !== 'pre-pr' || (r.phase ?? 'test') === 'test');

/** The live heavy runs, read from the lock files. Writes nothing. A missing folder gives an empty list. */
export function heavyRuns({ lockDir = defaultLockDir(), pidAlive = realPidAlive, pidStart = pidAlive === realPidAlive ? realPidStart : undefined, verified, now = Date.now() } = {}) {
  let names;
  try { names = readdirSync(lockDir); } catch { return []; }
  const out = [];
  for (const name of names) {
    if (!name.endsWith('.lock') || name === 'gate.lock') continue;
    let rec;
    try { rec = JSON.parse(readFileSync(join(lockDir, name), 'utf8')); } catch { continue; }
    if (!rec || typeof rec !== 'object' || typeof rec.kind !== 'string' || !isHeavyLock(rec)) continue;
    if (!Number.isInteger(rec.pid) || !pidAlive(rec.pid)) continue;
    // Same holder test as run-lock: a reused pid has another start time. A lock with no pidStart (old code) counts on its pid alone.
    // A failed read (unknown) keeps the run and is tried again after START_UNKNOWN_RETRY_MS (30 s). A pid that is gone (null) or has another start time is dropped.
    // With a verified map (the watch state) each (pid, pidStart) pair is read once a minute, and a lock file with a new pidStart is read at once.
    // A pid that is reused inside that minute can count for up to one tick.
    if (pidStart && typeof rec.pidStart === 'number') {
      const key = `${rec.pid}:${rec.pidStart}`;
      const hit = verified?.get(key);
      let ok;
      if (hit && now - hit.at < (hit.unknown ? START_UNKNOWN_RETRY_MS : START_RECHECK_MS)) ok = hit.ok;
      else {
        const start = pidStart(rec.pid);
        if (start === PID_START_UNKNOWN) {
          // The run stays counted, as before. The failed read is tried again after START_UNKNOWN_RETRY_MS, not at every 5 s poll (card runlock-sampler-wmi).
          ok = true;
          verified?.set(key, { at: now, ok: true, unknown: true });
        } else {
          ok = typeof start === 'number' && Math.abs(start - rec.pidStart) < SAME_PROCESS_MS;
          verified?.set(key, { at: now, ok });
        }
      }
      if (!ok) continue;
    }
    out.push({ pid: rec.pid, kind: rec.kind, phase: rec.phase ?? (rec.kind === 'pre-pr' ? 'test' : null), heavy: rec.heavy ?? null, head: rec.head ?? null, session: rec.session ?? null, startedAt: Number(rec.startedAt) || 0 });
  }
  return out.sort((a, b) => a.pid - b.pid);
}

// ---------- test runs that take no lock ----------

const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/i;
/** node flags whose value is the next token, so that value is not read as the script. */
const NODE_TEST_VALUE_FLAGS = new Set(['--test-name-pattern', '--test-skip-pattern', '--test-reporter', '--test-reporter-destination', '--test-concurrency', '--test-timeout', '--test-shard']);
const VALUE_FLAGS = new Set(['--import', '--require', '-r', '--loader', '--experimental-loader', '--env-file', '--conditions', '-C', ...NODE_TEST_VALUE_FLAGS]);
/** vitest flags whose value is the next token, so that value is not read as a file selector. */
const VITEST_VALUE_FLAGS = new Set(['--config', '-c', '--root', '-r', '--dir', '--reporter', '--outputFile', '--project', '--testNamePattern', '-t', '--environment', '--pool', '--shard', '--mode', '-m', '--maxWorkers', '--minWorkers', '--maxConcurrency', '--testTimeout', '--hookTimeout', '--retry', '--bail']);
const baseName = (p) => p.split(/[\\/]/).pop().toLowerCase();
const tokens = (line) => (line.match(/"[^"]*"|[^\s"]+/g) ?? []).map((t) => t.replace(/^"|"$/g, ''));
const bySize = (files, others) => (files.length === 1 && others.length === 0 && !files[0].includes('*') ? 'single-file' : 'suite');

/** The index of the script node runs: the first token that is not a flag or a flag value. -1 for none or for inline code. */
function scriptIndex(args) {
  for (let i = 0; i < args.length; i += 1) {
    if (['-e', '--eval', '-p', '--print'].includes(args[i])) return -1;
    if (VALUE_FLAGS.has(args[i])) i += 1;
    else if (!args[i].startsWith('-')) return i;
  }
  return -1;
}

/** The tokens of args from `from` that are not flags and not the value of a value flag. */
function positionals(args, from, valueFlags) {
  const out = [];
  for (let i = from; i < args.length; i += 1) {
    if (valueFlags.has(args[i])) i += 1;
    else if (!args[i].startsWith('-')) out.push(args[i]);
  }
  return out;
}

/** 'suite', 'single-file' or null for a command line. Only a node program that runs tests counts. */
export function classifyTestRun(line) {
  const [exe, ...args] = tokens(String(line ?? ''));
  if (!exe || !['node', 'node.exe'].includes(baseName(exe))) return null;
  if (args.some((a) => ['-e', '--eval', '-p', '--print'].includes(a))) return null;
  const at = scriptIndex(args);
  const script = at < 0 ? '' : args[at];
  if (['vitest.mjs', 'vitest'].includes(baseName(script))) {
    const rest = positionals(args, at + 1, VITEST_VALUE_FLAGS).filter((a) => a !== 'run' && a !== 'watch');
    return bySize(rest.filter((a) => TEST_FILE.test(a)), rest.filter((a) => !TEST_FILE.test(a)));
  }
  if (args.slice(0, at < 0 ? args.length : at).includes('--test')) {
    const selectors = positionals(args, at < 0 ? args.length : at, NODE_TEST_VALUE_FLAGS);
    return bySize(selectors.filter((a) => TEST_FILE.test(a)), selectors.filter((a) => !TEST_FILE.test(a)));
  }
  return TEST_FILE.test(script) ? 'single-file' : null;
}

/** True when a parent of this process, up the chain, matches. A reused parent id can make a loop, so each id is read once. */
function hasAncestor(row, byPid, match) {
  const seen = new Set([row.pid]);
  for (let up = byPid.get(row.ppid); up && !seen.has(up.pid); up = byPid.get(up.ppid)) {
    if (match(up)) return true;
    seen.add(up.pid);
  }
  return false;
}

/** Count the test runs that belong to no lock pid. The children of one run are that run. */
export function smallRuns(processes, heavyPids) {
  const byPid = new Map(processes.map((p) => [p.pid, p]));
  const locked = new Set(heavyPids);
  const runs = new Map(processes.map((p) => [p.pid, classifyTestRun(p.cmd)]));
  const out = { suite: 0, singleFile: 0 };
  for (const p of processes) {
    const kind = runs.get(p.pid);
    if (!kind || locked.has(p.pid) || hasAncestor(p, byPid, (up) => locked.has(up.pid) || Boolean(runs.get(up.pid)))) continue;
    if (kind === 'suite') out.suite += 1;
    else out.singleFile += 1;
  }
  return out;
}

/** The one row of this minute for the process table, or null when heavy runs are alone. A failed read is 'unknown'. */
function minuteRow(readProcesses, heavyPids) {
  let list = null;
  try { list = readProcesses(); } catch { /* unknown */ }
  if (!Array.isArray(list)) return { event: 'unknown' };
  const { suite, singleFile } = smallRuns(list, heavyPids);
  if (suite + singleFile > 0) return { event: 'small', suite, singleFile };
  return heavyPids.length ? null : { event: 'idle' };
}

// ---------- the poll ----------

export function createState() { return { runs: new Map(), lastTickMs: 0, lastScanMs: 0, verified: new Map() }; }

const r2 = (n) => Number(Number(n).toFixed(2));

/**
 * One poll: compare the live heavy runs with the state and write the rows of this moment.
 * deps: lockDir, now(), readMemory() -> {freeGB, standbyGB}, readLoad() -> percent, pidAlive, append(row).
 * deps.readProcesses() -> [{pid, ppid, cmd}] or null (optional): with it, one idle, small or unknown row at most a minute.
 * Memory and load are read only when a row is written. A failed append never throws.
 */
export function poll(state, deps) {
  const now = deps.now();
  const live = heavyRuns({ lockDir: deps.lockDir, pidAlive: deps.pidAlive, pidStart: deps.pidStart, verified: state.verified, now });
  const liveKeys = new Set(live.map((r) => r.pid));
  const added = live.filter((r) => !state.runs.has(r.pid));
  const gone = [...state.runs.values()].filter((r) => !liveKeys.has(r.pid));
  const tickDue = live.length > 0 && now - state.lastTickMs >= TICK_MS && added.length === 0;
  const scanDue = Boolean(deps.readProcesses) && now - state.lastScanMs >= TICK_MS;
  if (!added.length && !gone.length && !tickDue && !scanDue) return;

  let sample = null;
  const read = () => {
    if (sample) return sample;
    let mem = { freeGB: null, standbyGB: null };
    try { mem = deps.readMemory(); } catch { /* a failed read logs a null */ }
    let load = null;
    try { load = deps.readLoad(); } catch { /* same */ }
    sample = { freeGB: mem.freeGB, standbyGB: mem.standbyGB, commitFreeGB: mem.commitFreeGB ?? null, loadPct: load };
    return sample;
  };
  const write = (row) => { try { deps.append(row); } catch { /* a log problem never stops the watch */ } };
  // Only runs that are still live take this read: a run that ended in this poll never saw it.
  const lowest = (s) => { for (const run of state.runs.values()) if (liveKeys.has(run.pid) && s.freeGB != null && (run.minFreeGB == null || s.freeGB < run.minFreeGB)) run.minFreeGB = s.freeGB; };

  for (const r of added) state.runs.set(r.pid, { pid: r.pid, kind: r.kind, phase: r.phase, heavy: r.heavy, head: r.head, session: r.session, startedAt: r.startedAt || now, minFreeGB: null });
  // runs live while this moment is sampled: the new ones, the old ones, and (for an end row) the one that just ended
  const countNow = live.length;
  let minute = null;
  if (scanDue) {
    state.lastScanMs = now;
    minute = minuteRow(deps.readProcesses, live.map((r) => r.pid));
  }
  if (!added.length && !gone.length && !tickDue && !minute) return;
  const s = read();
  lowest(s);

  for (const r of added) {
    const run = state.runs.get(r.pid);
    write({ ts: now, event: 'start', runsAtOnce: countNow, freeGB: s.freeGB, standbyGB: s.standbyGB, commitFreeGB: s.commitFreeGB, loadPct: s.loadPct, pid: run.pid, kind: run.kind, phase: run.phase, heavy: run.heavy, head: run.head, session: run.session });
  }
  if (added.length) state.lastTickMs = now;

  if (tickDue) {
    write({ ts: now, event: 'tick', runsAtOnce: countNow, freeGB: s.freeGB, standbyGB: s.standbyGB, commitFreeGB: s.commitFreeGB, loadPct: s.loadPct, runs: live.map((r) => ({ pid: r.pid, kind: r.kind, phase: r.phase })) });
    state.lastTickMs = now;
  }

  if (minute) {
    const { event, ...counts } = minute;
    write({ ts: now, event, runsAtOnce: countNow, ...counts, freeGB: s.freeGB, standbyGB: s.standbyGB, commitFreeGB: s.commitFreeGB, loadPct: s.loadPct });
  }

  for (const run of gone) {
    write({ ts: now, event: 'end', runsAtOnce: countNow + 1, freeGB: s.freeGB, standbyGB: s.standbyGB, commitFreeGB: s.commitFreeGB, loadPct: s.loadPct, pid: run.pid, kind: run.kind, phase: run.phase, heavy: run.heavy, head: run.head, session: run.session, minutes: Number(((now - run.startedAt) / MIN).toFixed(1)), minFreeGB: run.minFreeGB });
    state.runs.delete(run.pid);
  }
}

// ---------- the log and the watch guard ----------

/** Append one JSON line to the log. true when written, false on any failure. Never throws. */
export function appendRow(dir, row) {
  try {
    mkdirSync(dir, { recursive: true });
    appendFileSync(join(dir, LOG_NAME), `${JSON.stringify(row)}\n`);
    return true;
  } catch { return false; }
}

/** Take the one-watch pid file. {ok:true}, or {ok:false, holder} when another live process holds it. */
/** A pid file that cannot be read is held for this long: its watch may be between the create and the write. */
const PID_FRESH_MS = 5_000;

export function claimWatch(dir, { pid = process.pid, pidAlive = realPidAlive, writeFile = writeFileSync, now = Date.now } = {}) {
  const file = join(dir, PID_NAME);
  try { mkdirSync(dir, { recursive: true }); } catch { /* the write below fails the same way */ }
  // The wx flag makes the create atomic: of two watches that start together, one gets EEXIST and reads the winner.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      writeFile(file, JSON.stringify({ pid, startedAt: Date.now() }), { flag: 'wx' });
      return { ok: true };
    } catch (e) {
      if (e && e.code !== 'EEXIST') return { ok: true }; // no pid file: the watch still runs
    }
    let text = null;
    let old = null;
    try { text = readFileSync(file, 'utf8'); old = JSON.parse(text); } catch { /* unreadable: judged by its age below */ }
    if (old && Number.isInteger(old.pid)) {
      if (old.pid !== pid && pidAlive(old.pid)) return { ok: false, holder: old.pid };
    } else {
      let ageMs = Infinity;
      try { ageMs = now() - statSync(file).mtimeMs; } catch { /* gone already */ }
      if (ageMs < PID_FRESH_MS) return { ok: false, holder: 'unknown' };
    }
    // Remove only the file we judged stale. A second read narrows the race with another watch that replaced it; it cannot close it.
    let again = null;
    try { again = readFileSync(file, 'utf8'); } catch { /* gone already */ }
    if (again === text) { try { rmSync(file); } catch { /* gone already: the next create decides */ } }
  }
  return { ok: false, holder: 'unknown' };
}

const releaseWatch = (dir, pid = process.pid) => {
  const file = join(dir, PID_NAME);
  try { if (JSON.parse(readFileSync(file, 'utf8')).pid === pid) rmSync(file); } catch { /* not ours or gone */ }
};

// ---------- the report ----------

const dayOf = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: REPORT_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms);
const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

const lowestOf = (values) => (values.length ? values.reduce((a, b) => Math.min(a, b)) : null);

/** Samples (start and tick rows) by the count of runs at once. The floor is judged on freeGB only. */
export function report(rows, { day } = {}) {
  const samples = rows.filter((r) => (r.event === 'start' || r.event === 'tick') && r.runsAtOnce >= 1 && typeof r.freeGB === 'number' && (!day || dayOf(r.ts) === day));
  const by = new Map();
  for (const r of samples) { if (!by.has(r.runsAtOnce)) by.set(r.runsAtOnce, []); by.get(r.runsAtOnce).push(r); }
  const buckets = [...by.keys()].sort((a, b) => a - b).map((n) => {
    const g = by.get(n);
    const free = g.map((r) => r.freeGB);
    const loads = g.map((r) => r.loadPct).filter((x) => typeof x === 'number');
    return { runsAtOnce: n, samples: g.length, minFreeGB: Math.min(...free), medianFreeGB: median(free), maxLoadPct: loads.length ? Math.max(...loads) : null, under3GB: free.filter((f) => f < FLOOR_GB).length };
  });
  const all = samples.map((r) => r.freeGB);
  const minutes = rows.filter((r) => ['idle', 'small', 'unknown'].includes(r.event) && (!day || dayOf(r.ts) === day));
  const count = (test) => minutes.filter(test).length;
  return {
    minCommitFreeGB: lowestOf(rows.filter((r) => typeof r.commitFreeGB === 'number' && (!day || dayOf(r.ts) === day)).map((r) => r.commitFreeGB)),
    idleMinutes: count((r) => r.event === 'idle'),
    smallRunMinutes: { suite: count((r) => r.suite > 0), singleFile: count((r) => r.singleFile > 0) },
    unknownMinutes: count((r) => r.event === 'unknown'),
    day: day || null, floorGB: FLOOR_GB, buckets, samples: samples.length, peakRunsAtOnce: buckets.length ? buckets[buckets.length - 1].runsAtOnce : 0, minFreeGB: all.length ? Math.min(...all) : null };
}

export function formatReport(rep) {
  const lines = [`Heavy-slot log${rep.day ? ` for ${rep.day}` : ''}: ${rep.samples} samples. Free memory is os.freemem (cache that Windows frees on demand counts as free). Floor ${rep.floorGB} GB.`];
  const small = rep.smallRunMinutes;
  const apart = `Idle minutes: ${rep.idleMinutes}. Minutes with a suite run outside the lock: ${small.suite}. With a single-file run: ${small.singleFile}. Process read failed: ${rep.unknownMinutes}. Lowest commit free: ${rep.minCommitFreeGB ?? '-'} GB.`;
  if (!rep.buckets.length) { lines.push('No heavy-run sample in this log.', apart); return lines.join('\n'); }
  lines.push('runs at once | samples | min free GB | median free GB | max load % | samples under floor');
  for (const b of rep.buckets) lines.push(`${b.runsAtOnce} run${b.runsAtOnce === 1 ? '' : 's'} at once | ${b.samples} | ${r2(b.minFreeGB)} | ${r2(b.medianFreeGB)} | ${b.maxLoadPct ?? '-'} | ${b.under3GB}`);
  lines.push(`Peak: ${rep.peakRunsAtOnce} at once. Lowest free memory seen: ${r2(rep.minFreeGB)} GB.`);
  lines.push(apart);
  return lines.join('\n');
}

export function readLog(dir = defaultLogDir()) {
  let text;
  try { text = readFileSync(join(dir, LOG_NAME), 'utf8'); } catch { return []; }
  const rows = [];
  for (const line of text.split('\n')) { if (!line.trim()) continue; try { rows.push(JSON.parse(line)); } catch { /* skip a broken line */ } }
  return rows;
}

// ---------- real machine reads ----------

const cpuTimes = () => os.cpus().reduce((a, c) => { const t = c.times; a.idle += t.idle; a.total += t.user + t.nice + t.sys + t.idle + t.irq; return a; }, { idle: 0, total: 0 });
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Processor load: update() each poll; read() gives the load over the last interval. With no interval yet it measures 500 ms. */
export function createLoadReader() {
  let prev = cpuTimes();
  let last = null;
  const update = () => {
    const cur = cpuTimes();
    const total = cur.total - prev.total;
    if (total > 0) last = Math.round(100 * (1 - (cur.idle - prev.idle) / total));
    prev = cur;
  };
  return { update, read: () => { if (last == null) { sleepSync(500); update(); } return last; } };
}

/** "<standby bytes> <commit-free KB>" to GB. A part that is missing or not a number is null, never 0. */
export function parseMemory(text) {
  const [standby, commit] = String(text).trimEnd().split(' ');
  const gb = (part, unit) => (/^\d+$/.test(part ?? '') ? r2(Number(part) / unit) : null);
  return { standbyGB: gb(standby, 2 ** 30), commitFreeGB: gb(commit, 2 ** 20) };
}

/** Free memory as run-lock reads it, the standby cache for reference, and the free commit (Win32_OperatingSystem FreeVirtualMemory). A failed read gives nulls. */
export function realMemory(io = {}) {
  const spawn = io.spawn || spawnSync;
  const freeGB = r2(os.freemem() / 2 ** 30);
  let extra = parseMemory('');
  try {
    // One light read of Win32_OperatingSystem (card runlock-sampler-wmi). The standby counter class Win32_PerfFormattedData_PerfOS_Memory is gone: each call
    // makes WmiPrvSE refresh its counters, and no gate reads standbyGB. The empty first field keeps the place of the standby number (it reads as null).
    const cmd = "$o = Get-CimInstance Win32_OperatingSystem -Property FreeVirtualMemory; ' {0}' -f $o.FreeVirtualMemory";
    const r = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { encoding: 'utf8', windowsHide: true, timeout: 20_000 });
    if (r.status === 0) extra = parseMemory(r.stdout);
  } catch { /* nulls */ }
  return { freeGB, ...extra };
}

/** The process table: ids of every process, the command line of node processes only. null when the read fails (fail open). */
export function realProcesses(io = {}) {
  if ((io.platform || process.platform) !== 'win32') return null;
  const spawn = io.spawn || spawnSync;
  // -Property asks WMI for the four properties used here, not all of them (card runlock-sampler-wmi).
  const cmd = "Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CommandLine | ForEach-Object { [pscustomobject]@{ pid = $_.ProcessId; ppid = $_.ParentProcessId; cmd = $(if ($_.Name -eq 'node.exe') { $_.CommandLine }) } } | ConvertTo-Json -Compress";
  try {
    const r = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { encoding: 'utf8', windowsHide: true, timeout: 20_000, maxBuffer: 16 * 1024 * 1024 });
    const list = r.status === 0 ? JSON.parse(r.stdout) : null;
    return Array.isArray(list) ? list : null;
  } catch { return null; }
}

// ---------- CLI ----------

function flag(argv, name, dflt) { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt; }

/** A numeric flag. Text or a non-finite value gives the default and one line on warn; a finite value keeps its minimum. */
export function numFlag(argv, name, dflt, min, warn = console.error) {
  const raw = flag(argv, name, undefined);
  if (raw === undefined) return dflt;
  const n = Number(raw);
  if (!Number.isFinite(n)) { warn(`heavy-slot-sampler: ${name} needs a number, got "${raw}"; using ${dflt}.`); return dflt; }
  return Math.max(min, n);
}

async function watch(argv) {
  const logDir = defaultLogDir();
  const lockDir = defaultLockDir();
  const pollMs = numFlag(argv, '--poll-seconds', 5, 1) * 1000;
  const maxMs = numFlag(argv, '--max-hours', 14, 0.01) * 3_600_000;
  const claim = claimWatch(logDir);
  if (!claim.ok) { console.error(`heavy-slot-sampler: a watch runs already (pid ${claim.holder}).`); return 1; }
  const load = createLoadReader();
  const state = createState();
  const deps = { lockDir, now: Date.now, readMemory: realMemory, readLoad: load.read, readProcesses: realProcesses, pidAlive: realPidAlive, append: (row) => appendRow(logDir, row) };
  const stop = () => { releaseWatch(logDir); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  console.log(`heavy-slot-sampler: watching ${lockDir}, log ${join(logDir, LOG_NAME)}, poll ${pollMs / 1000} s, stops after ${maxMs / 3_600_000} h`);
  const until = Date.now() + maxMs;
  while (Date.now() < until) {
    load.update();
    try { poll(state, deps); } catch (e) { console.error(`heavy-slot-sampler: poll error: ${e.message}`); }
    await new Promise((r) => setTimeout(r, pollMs));
  }
  releaseWatch(logDir);
  return 0;
}

async function cli(argv) {
  const verb = argv[0];
  if (verb === 'watch') return watch(argv.slice(1));
  if (verb === 'sample') {
    const load = createLoadReader();
    console.log(JSON.stringify({ ts: Date.now(), ...realMemory(), loadPct: load.read(), runs: heavyRuns({ lockDir: defaultLockDir() }) }, null, 2));
    return 0;
  }
  if (verb === 'report') {
    const rep = report(readLog(), { day: flag(argv, '--day', undefined) });
    console.log(argv.includes('--json') ? JSON.stringify(rep, null, 2) : formatReport(rep));
    return 0;
  }
  console.error('usage: heavy-slot-sampler.mjs watch [--poll-seconds N] [--max-hours N] | sample | report [--day YYYY-MM-DD] [--json]');
  return 1;
}

/** True when this module is the file node runs. Compares file URLs, so it holds on Windows and on Linux. */
export function isMain(metaUrl, argv1) {
  if (!argv1) return false;
  const fold = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
  try { return fold(pathToFileURL(argv1).href) === fold(metaUrl); } catch { return false; }
}

if (isMain(import.meta.url, process.argv[1])) {
  cli(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(`heavy-slot-sampler: ${e.message}`); process.exit(1); });
}
