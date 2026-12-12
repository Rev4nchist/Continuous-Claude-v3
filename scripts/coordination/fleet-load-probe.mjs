#!/usr/bin/env node
/**
 * fleet-load-probe.mjs: fleet card 0 (phase A). Measures load, memory and CPU per process family, and counts hook
 * spawns, fail-opens and near-misses from the hook-trace rows. It edits no hook source, no settings file, no lock file
 * and writes no lane row. It starts no heavy run. One sampler process: one PowerShell read every 30 s or slower.
 *
 * Usage:
 *   node scripts/coordination/fleet-load-probe.mjs run --mode idle|window --minutes 10 [--interval 30] [--out <file.json>]
 *   node scripts/coordination/fleet-load-probe.mjs compare <a.json> <b.json>      two idle runs: pass within 15 percent
 *   node scripts/coordination/fleet-load-probe.mjs sample                           print one reading, write nothing
 *
 * Families (matched in this order): probe (this process and its children), claude.exe, T3-Code, hook node (the command
 * line holds .claude/hooks/dist), embedding-daemon, desktop-commander, MsMpEng, WmiPrvSE, pollers (wake-watch,
 * heavy-slot-sampler), other. A command line is used to classify and is never saved.
 *
 * CPU-s per hour: for each process (pid plus creation time) the CPU at its last sample minus its CPU at its first sample
 * (zero when it started inside the window), summed per family, scaled to one hour. A process that exits mid-window keeps
 * its last seen CPU. A process that starts and ends between two samples is missed: for hook node the trace rows are the
 * count, and the process CPU is a lower bound.
 *
 * FAIL-OPEN COUNT (cards 1 and 5 read it). The hook-trace rows carry no call id. A PreToolUse call writes one row from the
 * anchor hook (lane-agent-tag), so one anchor row is one tool call. For each anchor row, each other hook the template
 * registers for that tool and that is in HOT_PROGRAMS must have a row of its own: the NEAREST UNUSED row with the same
 * sessionId, tool and event inside a 15 second MATCH WINDOW. No such row is a fail-open. A row whose startupMs plus
 * durationMs reaches 90 percent of its template timeout is a near-miss, reported apart. LOWER BOUND: a hook killed at its
 * timeout writes no row, and when the anchor is killed too the call is not seen, so the fail-open count is a lower bound.
 * Rows with a source other than live are ignored. Exit code 2 is a deny, not a fail-open.
 *
 * Fails closed (exit 2, verdict REFUSED): fewer than six claude.exe at any sample, a resident family with zero processes
 * at any sample, zero live hook rows inside the window, or a count that cannot be computed (template or HOT_PROGRAMS
 * unreadable). An idle run needs no pre-pr and no hook build open: the seat sends the WINDOW word.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MIN_CLAUDE = 6;
export const MIN_INTERVAL_S = 30;
export const MATCH_WINDOW_MS = 15_000;
export const NEAR_FRACTION = 0.9;
export const ANCHOR = 'lane-agent-tag';
export const AGREE_FRACTION = 0.15;
/** Seat ruling 12-12 09:07 CST: a family also passes when its absolute gap is under this many CPU-s per hour. The total has no floor. */
export const AGREE_ABS_CPU_S_HR = 100;
export const RESIDENT = ['claude.exe', 'T3-Code', 'embedding-daemon', 'desktop-commander', 'MsMpEng'];
export const FAMILIES = ['probe', 'claude.exe', 'T3-Code', 'hook-node', 'embedding-daemon', 'desktop-commander', 'MsMpEng', 'WmiPrvSE', 'pollers', 'other'];
const AGREE_FAMILIES = ['claude.exe', 'MsMpEng', 'WmiPrvSE', 'embedding-daemon'];
const here = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(here, '..', '..');

// ---- classification (pure) ----

/** @param {{name:string, cmd?:string, pid:number, ppid:number}} p @param {Set<number>} probePids */
export function familyOf(p, probePids = new Set()) {
  const name = String(p.name || '').toLowerCase();
  const cmd = String(p.cmd || '').toLowerCase().replace(/\\/g, '/');
  if (probePids.has(p.pid)) return 'probe';
  if (name === 'claude.exe') return 'claude.exe';
  if (name === 'msmpeng.exe') return 'MsMpEng';
  if (name === 'wmiprvse.exe') return 'WmiPrvSE';
  if (/t3[ -]?code/.test(name) || /t3[ -]?code/.test(cmd)) return 'T3-Code';
  if (cmd.includes('embedding_daemon')) return 'embedding-daemon';
  if (cmd.includes('desktop-commander')) return 'desktop-commander';
  if (cmd.includes('wake-watch') || cmd.includes('heavy-slot-sampler')) return 'pollers';
  if (name === 'node.exe' && cmd.includes('.claude/hooks/dist')) return 'hook-node';
  return 'other';
}

/** Pids of this process and all its descendants in one process table. */
export function probeTree(table, rootPid) {
  const set = new Set([rootPid]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const p of table) if (!set.has(p.pid) && set.has(p.ppid)) { set.add(p.pid); grew = true; }
  }
  return set;
}

// ---- sampling ----

const PS_READ =
  "$o = Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ pid = $_.ProcessId; ppid = $_.ParentProcessId; name = $_.Name; " +
  "cmd = $(if ($_.CommandLine) { $_.CommandLine.Substring(0, [Math]::Min(300, $_.CommandLine.Length)) } else { '' }); " +
  "ws = [double]$_.WorkingSetSize; priv = [double]$_.PrivatePageCount; cpu100ns = [double]($_.UserModeTime + $_.KernelModeTime); " +
  "born = $(if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString('o') } else { '' }) } }; " +
  "$l = (Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average; " +
  "[pscustomobject]@{ load = $l; procs = $o } | ConvertTo-Json -Compress -Depth 4";

/** One reading: the process table and the CPU load percent. Throws on a failed read. */
export function readOnce() {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PS_READ], {
    encoding: 'utf8', windowsHide: true, timeout: 60_000, maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status !== 0 || !r.stdout) throw new Error(`process read failed: status ${r.status} ${String(r.stderr || '').slice(0, 120)}`);
  const j = JSON.parse(r.stdout);
  const procs = (Array.isArray(j.procs) ? j.procs : [j.procs]).filter(Boolean);
  return { ts: Date.now(), loadPct: Number(j.load), freeGB: os.freemem() / 2 ** 30, procs };
}

// ---- aggregation (pure) ----

/** @param {{ts:number, loadPct:number, freeGB:number, procs:any[]}[]} samples */
export function aggregate(samples, probePid = process.pid) {
  if (samples.length < 2) throw new Error('need at least two samples');
  const t0 = samples[0].ts, t1 = samples.at(-1).ts;
  const hours = (t1 - t0) / 3_600_000;
  const first = new Map(), last = new Map(), fam = new Map();
  const perSample = [];
  for (const s of samples) {
    const tree = probeTree(s.procs, probePid);
    const row = {};
    for (const f of FAMILIES) row[f] = { n: 0, wsGB: 0, privGB: 0 };
    for (const p of s.procs) {
      if (p.pid === 0) continue; // System Idle Process: its CPU time is the idle time of every core, not load
      const f = familyOf(p, tree);
      const key = `${p.pid}|${p.born}`;
      fam.set(key, f);
      const cpuS = p.cpu100ns / 1e7;
      if (!first.has(key)) first.set(key, { cpuS, born: Date.parse(p.born) || 0 });
      last.set(key, cpuS);
      row[f].n += 1; row[f].wsGB += p.ws / 2 ** 30; row[f].privGB += p.priv / 2 ** 30;
    }
    perSample.push({ ts: s.ts, loadPct: s.loadPct, freeGB: s.freeGB, fam: row });
  }
  const cpuTotal = Object.fromEntries(FAMILIES.map((f) => [f, 0]));
  for (const [key, cpuLast] of last) {
    const f0 = first.get(key);
    const base = f0.born > t0 ? 0 : f0.cpuS;
    cpuTotal[fam.get(key)] += Math.max(0, cpuLast - base);
  }
  const out = { families: {}, minClaude: Math.min(...perSample.map((p) => p.fam['claude.exe'].n)), samples: samples.length, hours };
  let totalCpu = 0;
  for (const f of FAMILIES) {
    const ns = perSample.map((p) => p.fam[f].n);
    const avg = (k) => perSample.reduce((a, p) => a + p.fam[f][k], 0) / perSample.length;
    const cpuHr = hours > 0 ? cpuTotal[f] / hours : 0;
    totalCpu += cpuHr;
    out.families[f] = { avgProcs: avg('n'), minProcs: Math.min(...ns), maxProcs: Math.max(...ns), wsGB: avg('wsGB'), privGB: avg('privGB'), cpuSPerHr: cpuHr };
  }
  out.totalCpuSPerHr = totalCpu;
  const loads = perSample.map((p) => p.loadPct).filter(Number.isFinite).sort((a, b) => a - b);
  out.load = { avg: loads.reduce((a, b) => a + b, 0) / (loads.length || 1), p95: loads[Math.floor(loads.length * 0.95)] ?? null, max: loads.at(-1) ?? null };
  out.freeGB = { min: Math.min(...perSample.map((p) => p.freeGB)), avg: perSample.reduce((a, p) => a + p.freeGB, 0) / perSample.length };
  out.window = { startTs: t0, endTs: t1 };
  // One small row per sample so a later read can slice a sub-window (for example the pre-pr minutes) without a new run.
  out.series = perSample.map((p) => ({ ts: p.ts, loadPct: p.loadPct, freeGB: Number(p.freeGB.toFixed(2)) }));
  return out;
}

// ---- hook trace: spawns, fail-opens, near-misses ----

/** The HOT_PROGRAMS names, read from the trace-boot source text. Returns null when unreadable. */
export function readHotPrograms(repo = REPO) {
  try {
    const src = readFileSync(join(repo, '.claude', 'hooks', 'src', 'lib', 'trace-boot.ts'), 'utf8');
    const m = src.match(/HOT_PROGRAMS[^=]*=\s*\[([\s\S]*?)\]/);
    if (!m) return null;
    const names = [...m[1].matchAll(/'([\w-]+)'/g)].map((x) => x[1]);
    return names.length ? new Set(names) : null;
  } catch { return null; }
}

/** Expected hooks for one event and tool: Map(name -> timeoutMs), from the template, limited to HOT_PROGRAMS. */
export function expectedFor(template, event, tool, hot) {
  const out = new Map();
  for (const m of template?.hooks?.[event] ?? []) {
    let re;
    try { re = new RegExp(`^(?:${m.matcher})$`); } catch { continue; }
    if (!re.test(tool)) continue;
    for (const h of m.hooks ?? []) {
      const a = `${(h.args || []).join(' ')} ${h.command || ''}`;
      const n = (a.match(/([\w-]+)\.mjs/) || [])[1];
      if (n && hot.has(n)) out.set(n, (h.timeout || 60) * 1000);
    }
  }
  return out;
}

/** Counts per tool. rows: trace rows. window: {startTs, endTs}. */
export function countHooks(rows, template, hot, window, { anchor = ANCHOR, event = 'PreToolUse' } = {}) {
  const live = rows.filter((r) => r.source === 'live').map((r) => ({ ...r, t: Date.parse(r.ts) }));
  const inWindow = live.filter((r) => r.t >= window.startTs && r.t <= window.endTs);
  const byName = {};
  for (const r of inWindow) byName[r.name] = (byName[r.name] || 0) + 1;
  const result = { rowsInWindow: inWindow.length, spawnsByHook: byName, tools: {}, failOpen: 0, nearMiss: 0, calls: 0, failOpenRows: [], nearMissRows: [] };
  const pre = live.filter((r) => r.event === event && r.t >= window.startTs - MATCH_WINDOW_MS && r.t <= window.endTs + MATCH_WINDOW_MS);
  const tools = new Set(pre.filter((r) => r.name === anchor && r.t >= window.startTs && r.t <= window.endTs).map((r) => r.tool));
  for (const tool of tools) {
    const expected = expectedFor(template, event, tool, hot);
    const t = { calls: 0, failOpen: 0, nearMiss: 0 };
    const rs = pre.filter((r) => r.tool === tool);
    const sess = {};
    for (const r of rs) (sess[r.sessionId] ??= []).push(r);
    for (const sid in sess) {
      const list = sess[sid].sort((a, b) => a.t - b.t);
      const used = new Set();
      const near = (r, to) => {
        if (r.startupMs + r.durationMs >= NEAR_FRACTION * to) {
          t.nearMiss += 1; result.nearMissRows.push({ ts: r.ts, hook: r.name, tool, ms: r.startupMs + r.durationMs, timeoutMs: to });
        }
      };
      for (const a of list.filter((r) => r.name === anchor && r.t >= window.startTs && r.t <= window.endTs)) {
        t.calls += 1;
        used.add(a);
        for (const [name, to] of expected) {
          if (name === anchor) { near(a, to); continue; }
          let best = null;
          for (const r of list) {
            if (r.name !== name || used.has(r)) continue;
            const d = Math.abs(r.t - a.t);
            if (d <= MATCH_WINDOW_MS && (!best || d < Math.abs(best.t - a.t))) best = r;
          }
          if (!best) { t.failOpen += 1; result.failOpenRows.push({ ts: a.ts, sessionId: sid, tool, hook: name }); continue; }
          used.add(best); near(best, to);
        }
      }
    }
    result.tools[tool] = t;
    result.calls += t.calls; result.failOpen += t.failOpen; result.nearMiss += t.nearMiss;
  }
  return result;
}

/** Trace rows whose day files touch the window. dir: the folder that holds hook-trace-YYYY-MM-DD.jsonl. */
export function readTraceRows(dir, window) {
  const days = new Set();
  for (let t = window.startTs - MATCH_WINDOW_MS; t <= window.endTs + MATCH_WINDOW_MS + 86_400_000; t += 86_400_000) days.add(new Date(t).toISOString().slice(0, 10));
  days.add(new Date(window.endTs + MATCH_WINDOW_MS).toISOString().slice(0, 10));
  const rows = [];
  for (const d of days) {
    const f = join(dir, `hook-trace-${d}.jsonl`);
    if (!existsSync(f)) continue;
    for (const l of readFileSync(f, 'utf8').split('\n')) {
      if (!l) continue;
      try { rows.push(JSON.parse(l)); } catch { /* skip a torn line */ }
    }
  }
  return rows;
}

// ---- verdict (pure) ----

export const DEFINITION =
  'Fail-open = a tool call in the window (one lane-agent-tag PreToolUse row) with no row from a registered HOT_PROGRAMS hook: ' +
  'nearest unused row, same sessionId, tool and event, inside 15 s. Near-miss = a row with startupMs+durationMs at 90 percent or more of its template timeout. ' +
  'Lower bound: a hook killed at its timeout writes no row, and a killed anchor hides the call. Exit code 2 is a deny, not a fail-open. Rows with source other than live are ignored.';

export function verdictOf(agg, hooks, hookError) {
  const reasons = [];
  if (agg.minClaude < MIN_CLAUDE) reasons.push(`fewer than ${MIN_CLAUDE} claude.exe at a sample (min ${agg.minClaude})`);
  for (const f of RESIDENT) if (agg.families[f].minProcs === 0) reasons.push(`resident family ${f} had zero processes at a sample`);
  if (hookError) reasons.push(`hook count not computable: ${hookError}`);
  else if (!hooks || hooks.rowsInWindow === 0) reasons.push('zero live hook-trace rows inside the window');
  return reasons.length ? { verdict: 'REFUSED', reasons } : { verdict: 'OK', reasons: [] };
}

/** The host of a record as text: two runs compare only on the same host. */
export function hostKey(rec) { return `cpus=${rec.host?.cpus ?? '?'};gb=${Math.round(rec.host?.totalGB ?? -1)}`; }

/** The resident process counts as text. Printed as an info row only: they drift between real idle runs (seat 12-12 14:59). */
export function residentCounts(rec) {
  return RESIDENT.map((f) => `${f}=${Math.round(rec.families?.[f]?.avgProcs ?? -1)}`).join(',');
}

/** Two idle runs: same claude.exe count; the total within 15 percent relative; each of four families within 15 percent relative OR under 100 CPU-s/hr absolute (seat ruling 12-12 09:07 CST). */
export function compareRuns(a, b) {
  const rows = [];
  // A REFUSED run measured nothing it can stand behind: it never counts as a baseline run.
  rows.push({ metric: 'both records OK', a: a.verdict === 'OK' ? 1 : 0, b: b.verdict === 'OK' ? 1 : 0, ok: a.verdict === 'OK' && b.verdict === 'OK' });
  // A window or build run holds a pre-pr or a hook build: it is never an idle baseline (CLI run 2, line 264).
  rows.push({ metric: 'both runs are idle runs', a: a.mode === 'idle' ? 1 : 0, b: b.mode === 'idle' ? 1 : 0, ok: a.mode === 'idle' && b.mode === 'idle' });
  // Same fleet size (CLI run 2, line 266): the same host here and the same claude.exe count below. Other resident counts only print.
  rows.push({ metric: 'same host', a: hostKey(a), b: hostKey(b), ok: hostKey(a) === hostKey(b) });
  rows.push({ metric: 'resident counts (info, never fails)', a: residentCounts(a), b: residentCounts(b), ok: true, info: true });
  const rel = (x, y) => (Math.max(x, y) === 0 ? 0 : Math.abs(x - y) / Math.max(x, y));
  const sameClaude = Math.round(a.families['claude.exe'].avgProcs) === Math.round(b.families['claude.exe'].avgProcs);
  rows.push({ metric: 'claude.exe count', a: a.families['claude.exe'].avgProcs, b: b.families['claude.exe'].avgProcs, ok: sameClaude });
  rows.push({ metric: 'total CPU-s/hr', a: a.totalCpuSPerHr, b: b.totalCpuSPerHr, gap: rel(a.totalCpuSPerHr, b.totalCpuSPerHr), ok: rel(a.totalCpuSPerHr, b.totalCpuSPerHr) <= AGREE_FRACTION });
  for (const f of AGREE_FAMILIES) {
    const x = a.families[f].cpuSPerHr, y = b.families[f].cpuSPerHr;
    rows.push({ metric: `${f} CPU-s/hr`, a: x, b: y, gap: rel(x, y), absGap: Math.abs(x - y), ok: rel(x, y) <= AGREE_FRACTION || Math.abs(x - y) < AGREE_ABS_CPU_S_HR });
  }
  return { agree: rows.every((r) => r.ok), rows };
}

// ---- CLI ----

function arg(argv, k, d) { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; }
/** A positive finite number from a flag, or the default when absent. Throws on text, NaN, Infinity, zero or a negative. */
export function numArg(argv, k, d) {
  const raw = arg(argv, k, undefined);
  if (raw === undefined) return d;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${k} needs a positive number, got "${raw}"`);
  return n;
}
/** Milliseconds to wait after the last sample so the trace rows of the last calls are written (match window plus 2 s). */
export function traceHorizonWaitMs(endTs, now) { return Math.max(0, endTs + MATCH_WINDOW_MS + 2000 - now); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function runProbe(argv) {
  const mode = arg(argv, '--mode', 'idle');
  const minutes = numArg(argv, '--minutes', 10);
  const interval = Math.max(MIN_INTERVAL_S, numArg(argv, '--interval', 30));
  const home = arg(argv, '--home', os.homedir());
  const repo = arg(argv, '--repo', REPO);
  const out = arg(argv, '--out', join(repo, '.claudedocs', 'e2e-fleet-load-probe', `${new Date().toISOString().replace(/[:.]/g, '-')}-${mode}.json`));
  const samples = [];
  const end = Date.now() + minutes * 60_000;
  while (true) {
    samples.push(readOnce());
    if (Date.now() + interval * 1000 > end) break;
    await sleep(interval * 1000);
  }
  if (samples.length < 2) { await sleep(interval * 1000); samples.push(readOnce()); }
  const agg = aggregate(samples);
  await sleep(traceHorizonWaitMs(agg.window.endTs, Date.now()));
  let hooks = null, hookError = null;
  try {
    const hot = readHotPrograms(repo);
    if (!hot) throw new Error('HOT_PROGRAMS unreadable');
    const template = JSON.parse(readFileSync(join(repo, '.claude', 'settings.json.template'), 'utf8'));
    const rows = readTraceRows(process.env.CCV3_HOOK_TRACE_READ_DIR || join(home, '.claude', 'cache'), agg.window);
    hooks = countHooks(rows, template, hot, agg.window);
  } catch (e) { hookError = e.message; }
  const v = verdictOf(agg, hooks, hookError);
  const record = {
    mode, intervalS: interval, minutes, startedAt: new Date(agg.window.startTs).toISOString(), endedAt: new Date(agg.window.endTs).toISOString(),
    host: { cpus: os.cpus().length, totalGB: os.totalmem() / 2 ** 30 }, ...agg,
    probeOwn: { cpuSPerHr: agg.families.probe.cpuSPerHr, readsSpawned: samples.length, note: 'one PowerShell read per sample; this family is the probe itself' },
    hooks, hookError, definition: DEFINITION, ...v,
  };
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(record, null, 2));
  console.log(`${v.verdict} ${out}`);
  for (const r of v.reasons) console.log(`  refused: ${r}`);
  return v.verdict === 'OK' ? 0 : 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'run') {
    try { process.exit(await runProbe(rest)); } catch (e) { console.error(`fleet-load-probe: ${e.message}`); process.exit(64); }
  }
  else if (cmd === 'sample') { const s = readOnce(); console.log(JSON.stringify({ ts: s.ts, loadPct: s.loadPct, freeGB: s.freeGB, procs: s.procs.length })); }
  else if (cmd === 'compare') {
    const [a, b] = rest.map((f) => JSON.parse(readFileSync(f, 'utf8')));
    const c = compareRuns(a, b);
    for (const r of c.rows) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.metric}: ${typeof r.a === 'string' ? r.a : Number(r.a).toFixed(1)} vs ${typeof r.b === 'string' ? r.b : Number(r.b).toFixed(1)}${r.gap !== undefined ? ` (gap ${(r.gap * 100).toFixed(1)}%${r.absGap !== undefined ? `, ${r.absGap.toFixed(0)} CPU-s/hr` : ''})` : ''}`);
    process.exit(c.agree ? 0 : 1);
  } else { console.error('usage: fleet-load-probe.mjs run|sample|compare ...'); process.exit(64); }
}
