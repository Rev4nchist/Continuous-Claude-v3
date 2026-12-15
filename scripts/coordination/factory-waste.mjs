#!/usr/bin/env node
/**
 * factory-waste -- count pre-pr runs that kept going after a FAIL the run cannot fix.
 * Card: factory-waste-detector. Read-only: it writes to no log, no database and no page.
 *
 * Reads ~/.claude/logs/pre-pr-gates.jsonl (one row per gate step) and ~/.claude/state/run-locks/runs.jsonl
 * (start and end rows of each run) and prints:
 *   - slow runs: an end row with result FAIL, a failing step in UNFIXABLE, and more than SLOW_MINUTES of run time
 *   - lost minutes: the sum of the run minutes of those runs
 *   - started behind: distinct runs that have a git:behind FAIL row
 *   - FAIL classes: FAIL rows per step per day (distinct runs)
 *   - CARD OFFER: a step that failed in three or more runs in one day, so the seat asks Dave
 *
 * Usage: node scripts/coordination/factory-waste.mjs [--days 1] [--json] [--gates <file>] [--runs <file>]
 * Exit 2 when a log is missing or an option is wrong. A broken or blank log line is skipped.
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const UNFIXABLE = new Set(['git:behind', 'git:clean', 'git:branch']);
export const SLOW_MINUTES = 2;
export const OFFER_AT = 3;

/** Rows of a JSON-lines file. Lines that are blank or not JSON are skipped. */
export function readJsonl(file) {
  const rows = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      if (r && typeof r === 'object') rows.push(r);
    } catch { /* skip */ }
  }
  return rows;
}

/** Local calendar day (YYYY-MM-DD) of a time in ms. */
export function dayOf(ms) {
  return new Date(ms).toLocaleDateString('en-CA');
}

/** The report for the rows of the last `days` days. */
export function analyze({ gates, runs, days = 7, now = Date.now() }) {
  const since = now - days * 24 * 3600 * 1000;
  const slowRuns = [];
  for (const r of runs) {
    if (r.event !== 'end' || r.result !== 'FAIL' || !UNFIXABLE.has(r.failing)) continue;
    if (typeof r.ts !== 'number' || r.ts < since) continue;
    if (!(Number(r.minutes) > SLOW_MINUTES)) continue;
    slowRuns.push({ head: String(r.head ?? ''), failing: r.failing, minutes: Number(r.minutes), day: dayOf(r.ts) });
  }
  const lostMinutes = slowRuns.reduce((s, x) => s + x.minutes, 0);

  const behind = new Set();
  const perDay = new Map(); // day -> step -> Set(run_id)
  for (const g of gates) {
    if (g.status !== 'FAIL' || typeof g.step !== 'string') continue;
    const t = Date.parse(g.ts);
    if (!Number.isFinite(t) || t < since) continue;
    const id = g.run_id ?? `${g.head}:${g.ts}`;
    if (g.step === 'git:behind') behind.add(id);
    const day = dayOf(t);
    if (!perDay.has(day)) perDay.set(day, new Map());
    const steps = perDay.get(day);
    if (!steps.has(g.step)) steps.set(g.step, new Set());
    steps.get(g.step).add(id);
  }
  const failClasses = {};
  const offers = [];
  for (const [day, steps] of [...perDay].sort((a, b) => a[0].localeCompare(b[0]))) {
    failClasses[day] = {};
    for (const [step, ids] of [...steps].sort((a, b) => a[0].localeCompare(b[0]))) {
      failClasses[day][step] = ids.size;
      if (ids.size >= OFFER_AT) offers.push({ day, step, count: ids.size });
    }
  }
  return { days, slowRuns, lostMinutes, startedBehind: behind.size, failClasses, offers };
}

/** One summary line, plus one CARD OFFER line per offer. */
export function render(report) {
  const lines = [`factory-waste ${report.days}d: slow ${report.slowRuns.length} runs, lost ${Math.round(report.lostMinutes)} min, started behind ${report.startedBehind}`];
  for (const o of report.offers) lines.push(`CARD OFFER ${o.step}: ${o.count} runs failed on it on ${o.day}`);
  return lines.join('\n');
}

function parseArgs(argv) {
  const home = homedir();
  const o = { days: 1, json: false, gates: join(home, '.claude', 'logs', 'pre-pr-gates.jsonl'), runs: join(home, '.claude', 'state', 'run-locks', 'runs.jsonl') };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') o.json = true;
    else if (a === '--days' || a === '--gates' || a === '--runs') {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      if (a === '--days') { o.days = Number(v); if (!(o.days > 0)) throw new Error('--days must be above 0'); } else o[a.slice(2)] = v;
    } else throw new Error(`unknown option ${a}`);
  }
  return o;
}

function main() {
  let o;
  try { o = parseArgs(process.argv.slice(2)); } catch (e) { console.error(`factory-waste: ${e.message}`); return 2; }
  for (const f of [o.gates, o.runs]) {
    if (!existsSync(f)) { console.error(`factory-waste: log not found: ${f}`); return 2; }
  }
  const report = analyze({ gates: readJsonl(o.gates), runs: readJsonl(o.runs), days: o.days });
  console.log(o.json ? JSON.stringify(report) : render(report));
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = main();
