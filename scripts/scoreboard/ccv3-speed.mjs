#!/usr/bin/env node
/**
 * ccv3-speed -- the speed scoreboard (card csr-measure, CSR Wave 0). It prints p50 by week for three sources and the load of each run:
 *
 *   gate rows   ~/.claude/logs/pre-pr-gates.jsonl: only rows that carry wallMs (a row of an older run has none). One run = one run_id.
 *               Per week: runs, p50 wallMs, p50 crMs, p50 nonCrSumMs. A run with a FAIL row counts too: a FAIL is a run.
 *               Zero rows with wallMs fail the report (exit 1): a table of zero is not a baseline.
 *   lock wait   ~/.claude/state/run-locks/runs.jsonl (read only). lockWaitMs of a start row = its ts minus the first `wait` row of the same pid.
 *               A start with no wait row waited 0. The run-lock code is not touched.
 *   hook trace  ~/.claude/cache/hook-trace-*.jsonl: live rows from the file-claims fix on (PR 934, 12-04 UTC) only. Per week: rows, p50 durationMs.
 *   CI          gh api: the jobs of the last completed ccv3-checks.yml runs on main. Per job name: runs, p50 seconds, FAIL runs included.
 *
 * Load and free memory: each gate run is joined to the last run-lock start row of the same head (8 characters) at or before it.
 * That row holds the free GB and load percent the run was granted at. A run with no start row prints "-".
 *
 * Usage: node scripts/scoreboard/ccv3-speed.mjs [--gate-log f] [--runs f] [--trace-dir d] [--ci-json f | --no-ci] [--repo owner/name]
 *          [--jobs-runs N] [--weeks N] [--json]
 *   --ci-json  reads {"runs":[{"id","created_at","jobs":[{"name","started_at","completed_at","conclusion"}]}]} instead of calling gh (tests use it).
 *   --no-ci    skips the CI source (prints "ci: skipped").
 * Exit 0 with the report, 1 when no gate row has wallMs, 2 on a usage error. A missing trace or CI source prints a line and does not fail.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dayFilesInWindow, liveRows, percentile } from '../hooks/hook-trace-report.mjs';

/** PR 934 (hook-guard-latency, the file-claims prefilter) merged 2026-12-03 19:29 -0600. Trace rows before this carry the slow file-claims. */
export const HOOK_FIX_AT = '2026-12-04T01:29:31.000Z';
/** The CI workflow whose jobs are the baseline: the required checks of main. The small workflows (route, gitleaks) are not speed work. */
export const CI_WORKFLOW = 'ccv3-checks.yml';
const DAY_MS = 24 * 3600 * 1000;
const MAX_WAIT_MS = 60 * 60 * 1000; // the run-lock wait limit (run-lock.mjs): a longer queued wait has no start to pair with

/** The Monday (UTC, YYYY-MM-DD) of the week of a timestamp (ms, ISO text or Date), or null when it is not a time. */
export function weekOf(ts) {
  const t = ts instanceof Date ? ts.getTime() : typeof ts === 'number' ? ts : Date.parse(ts);
  if (!Number.isFinite(t)) return null;
  const d = new Date(t);
  const back = (d.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - back)).toISOString().slice(0, 10);
}

/** Lines of a JSONL file as objects. A missing file gives []. A line that is not JSON is skipped. */
export function readJsonl(file) {
  if (!file || !existsSync(file)) return [];
  const rows = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { const r = JSON.parse(line); if (r && typeof r === 'object') rows.push(r); } catch { /* skip */ }
  }
  return rows;
}

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const p50 = (xs) => percentile(xs, 50);

/** Gate rows with a finite wallMs above 0, folded to one object per run_id: { runId, ts, head, wallMs, crMs, nonCrSumMs, criticalPath, fail }. */
export function gateRuns(rows) {
  const byRun = new Map();
  for (const r of rows) {
    if (!finite(r.wallMs) || r.wallMs <= 0 || typeof r.run_id !== 'string') continue;
    const run = byRun.get(r.run_id) ?? { runId: r.run_id, ts: r.ts, head: String(r.head ?? ''), wallMs: r.wallMs, crMs: r.crMs ?? 0, nonCrSumMs: r.nonCrSumMs ?? 0, criticalPath: r.criticalPath ?? null, fail: false };
    if (r.status === 'FAIL') run.fail = true;
    byRun.set(r.run_id, run);
  }
  return [...byRun.values()];
}

/** The run-lock start rows with their wait: [{ts, head, pid, free, load, lockWaitMs}]. lockWaitMs is the start ts minus the first wait row of the same pid before it, else 0. */
export function lockStarts(rows) {
  const firstWait = new Map();
  const starts = [];
  for (const r of rows) {
    if (!finite(r.ts)) continue;
    // A wait row with queued:false is a refusal that did not queue: that process exits 75 with no start, and a later process may reuse its pid.
    // A queued wait that timed out writes no end row (run-lock.mjs waitForGrant): a wait older than the 60 minute limit is dead. A later wait of the same pid replaces it.
    const old = firstWait.get(r.pid);
    const dead = finite(old) && r.ts - old > MAX_WAIT_MS;
    if (r.event === 'wait' && r.queued !== false && r.pid !== undefined && (!firstWait.has(r.pid) || dead)) firstWait.set(r.pid, r.ts);
    if (r.event === 'start') {
      const w = dead ? undefined : old;
      starts.push({ ts: r.ts, head: String(r.head ?? ''), pid: r.pid, free: finite(r.free) ? r.free : null, load: finite(r.load) ? r.load : null, lockWaitMs: finite(w) && w <= r.ts ? r.ts - w : 0 });
      firstWait.delete(r.pid);
    }
  }
  return starts;
}

/** Joins each run to the last start row of the same 8-character head at or before the run's time. A run with no such row gets nulls. */
export function joinRuns(runs, starts) {
  return runs.map((run) => {
    const at = Date.parse(run.ts);
    const h8 = run.head.slice(0, 8);
    const s = starts.filter((x) => h8 !== '' && x.head.slice(0, 8) === h8 && x.ts <= at).sort((a, b) => b.ts - a.ts)[0];
    return { ...run, free: s?.free ?? null, load: s?.load ?? null, lockWaitMs: s?.lockWaitMs ?? null };
  });
}

/** Groups items by week and gives { week, n, ...fields }. `pick` maps an item to { key: number|null }. Weeks are oldest first; the newest `weeks` are kept. */
export function byWeek(items, tsOf, pick, weeks) {
  const groups = new Map();
  for (const it of items) {
    const w = weekOf(tsOf(it));
    if (w === null) continue;
    (groups.get(w) ?? groups.set(w, []).get(w)).push(it);
  }
  const out = [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([week, list]) => {
    const row = { week, n: list.length };
    const cols = list.map(pick);
    for (const key of Object.keys(cols[0] ?? {})) row[key] = p50(cols.map((c) => c[key]).filter(finite));
    return row;
  });
  return weeks > 0 ? out.slice(-weeks) : out;
}

/** Jobs of the CI runs: per job name { name, n, fails, p50s } where p50s is the p50 seconds. A job with no end time is skipped. FAIL jobs count. */
export function ciJobs(runs) {
  const by = new Map();
  for (const run of runs) {
    for (const j of run.jobs ?? []) {
      const s = Date.parse(j.started_at);
      const e = Date.parse(j.completed_at);
      if (!Number.isFinite(s) || !Number.isFinite(e) || e < s) continue;
      const row = by.get(j.name) ?? { name: j.name, secs: [], fails: 0 };
      row.secs.push(Math.round((e - s) / 1000));
      if (j.conclusion === 'failure') row.fails += 1;
      by.set(j.name, row);
    }
  }
  return [...by.values()].map((r) => ({ name: r.name, n: r.secs.length, fails: r.fails, p50s: p50(r.secs) })).sort((a, b) => a.name.localeCompare(b.name));
}

/** Reads the last completed CI runs and their jobs through gh. Throws when gh fails: the caller prints one line and goes on. */
export function readCiFromGh(repo, count, workflow = CI_WORKFLOW, exec = execFileSync) {
  const gh = (args) => JSON.parse(exec('gh', ['api', ...args], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, windowsHide: true }));
  // GitHub gives at most 100 runs a page: read pages until `count` runs are collected or a page comes back short.
  const perPage = Math.min(count, 100);
  const found = [];
  for (let page = 1; found.length < count; page += 1) {
    const got = gh([`repos/${repo}/actions/workflows/${workflow}/runs?per_page=${perPage}&status=completed&branch=main&page=${page}`]).workflow_runs ?? [];
    found.push(...got);
    if (got.length < perPage) break;
  }
  return found.slice(0, count).map((run) => ({ id: run.id, created_at: run.created_at, jobs: gh([`repos/${repo}/actions/runs/${run.id}/jobs?per_page=100`]).jobs ?? [] }));
}

/** The report object from the read sources. Pure: nothing is read here. */
export function buildReport({ gateRows, runRows, traceRows, ciRuns, weeks = 4, hookFixAt = HOOK_FIX_AT }) {
  const runs = joinRuns(gateRuns(gateRows), lockStarts(runRows));
  const gate = byWeek(runs, (r) => r.ts, (r) => ({ wallMs: r.wallMs, crMs: r.crMs, nonCrSumMs: r.nonCrSumMs, lockWaitMs: r.lockWaitMs, free: r.free, load: r.load }), weeks);
  const cutoff = Date.parse(hookFixAt);
  const trace = (traceRows ?? []).filter((r) => Date.parse(r.ts) >= cutoff && finite(r.durationMs));
  return {
    counts: { gateRuns: runs.length, gateRunsFailed: runs.filter((r) => r.fail).length, lockStarts: lockStarts(runRows).length, traceRows: trace.length, ciJobRows: ciRuns ? ciJobs(ciRuns).reduce((n, j) => n + j.n, 0) : null },
    gate,
    hookTrace: byWeek(trace, (r) => r.ts, (r) => ({ durationMs: r.durationMs }), weeks),
    ci: ciRuns ? ciJobs(ciRuns) : null,
    hookFixAt,
  };
}

const cell = (v, d = 0) => (v === null || v === undefined ? '-' : Number(v).toFixed(d));

export function formatReport(rep, notes = []) {
  const out = [`CCv3 speed scoreboard (gate runs ${rep.counts.gateRuns}, failed ${rep.counts.gateRunsFailed}; run-lock starts ${rep.counts.lockStarts}; trace rows ${rep.counts.traceRows}; ci job rows ${rep.counts.ciJobRows ?? 'skipped'})`];
  out.push('', 'pre-pr by week (p50): week n wallMs crMs nonCrSumMs lockWaitMs freeGB load');
  for (const w of rep.gate) out.push(`  ${w.week} ${w.n} ${cell(w.wallMs)} ${cell(w.crMs)} ${cell(w.nonCrSumMs)} ${cell(w.lockWaitMs)} ${cell(w.free, 1)} ${cell(w.load)}`);
  out.push('', `hook trace by week (p50 durationMs, rows from ${rep.hookFixAt} on): week n durationMs`);
  for (const w of rep.hookTrace) out.push(`  ${w.week} ${w.n} ${cell(w.durationMs, 1)}`);
  out.push('', 'CI jobs (last completed runs on main; FAIL runs included): name n fails p50 seconds');
  for (const j of rep.ci ?? []) out.push(`  ${j.name} ${j.n} ${j.fails} ${cell(j.p50s)}`);
  for (const n of notes) out.push('', n);
  return out.join('\n');
}

function parseArgs(argv) {
  const a = { weeks: 4, jobsRuns: 10, repo: 'Rev4nchist/Continuous-Claude-v3', json: false, noCi: false };
  const val = (i) => { if (argv[i + 1] === undefined) throw new Error(`${argv[i]} needs a value`); return argv[i + 1]; };
  for (let i = 0; i < argv.length; i += 1) {
    const k = argv[i];
    if (k === '--json') a.json = true;
    else if (k === '--no-ci') a.noCi = true;
    else if (['--gate-log', '--runs', '--trace-dir', '--ci-json', '--repo'].includes(k)) { a[k.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = val(i); i += 1; }
    else if (k === '--weeks' || k === '--jobs-runs') { const n = Number(val(i)); if (!Number.isInteger(n) || n < 1) throw new Error(`${k} must be a whole number above 0`); a[k === '--weeks' ? 'weeks' : 'jobsRuns'] = n; i += 1; }
    else throw new Error(`unknown argument ${k}`);
  }
  return a;
}

export function main(argv = process.argv.slice(2), env = process.env, now = Date.now()) {
  let a;
  try { a = parseArgs(argv); } catch (err) { console.error(`ccv3-speed: ${err.message}`); return 2; }
  const home = env.USERPROFILE || env.HOME || homedir();
  const gateRows = readJsonl(a.gateLog ?? env.PRE_PR_GATE_LOG ?? join(home, '.claude', 'logs', 'pre-pr-gates.jsonl'));
  const runRows = readJsonl(a.runs ?? join(env.RUN_LOCK_DIR || join(home, '.claude', 'state', 'run-locks'), 'runs.jsonl'));
  const notes = [];
  const traceDir = a.traceDir ?? join(home, '.claude', 'cache');
  const days = Math.ceil((now - Date.parse(HOOK_FIX_AT)) / DAY_MS) + 1;
  let traceRows = [];
  try { traceRows = liveRows(traceDir, dayFilesInWindow(traceDir, days, now)); } catch (err) { notes.push(`hook trace: not read (${err.message})`); }
  let ciRuns = null;
  if (a.noCi) notes.push('ci: skipped');
  else {
    try { ciRuns = a.ciJson ? JSON.parse(readFileSync(a.ciJson, 'utf8')).runs ?? [] : readCiFromGh(a.repo, a.jobsRuns); } catch (err) { notes.push(`ci: not read (${String(err.message).split('\n')[0]})`); }
  }
  const rep = buildReport({ gateRows, runRows, traceRows, ciRuns, weeks: a.weeks });
  console.log(a.json ? JSON.stringify({ ...rep, notes }, null, 2) : formatReport(rep, notes));
  if (rep.counts.gateRuns === 0) { console.error('ccv3-speed: no gate row has wallMs. Run a pre-pr from the card branch first: a table of zero is not a baseline.'); return 1; }
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(main());
