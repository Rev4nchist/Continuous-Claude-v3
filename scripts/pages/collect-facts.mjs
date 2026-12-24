#!/usr/bin/env node
/**
 * collect-facts -- one facts file for the tracking pages (card pages-update, phase 1).
 * Reads the clock, git, gh, the decision log, the runs log and the lane export. Uses no model.
 * Every time in the output comes from the clock or from a source. A source that fails prints ok:false.
 *
 * Usage: node scripts/pages/collect-facts.mjs [--day YYYY-MM-DD] [--now <iso>] [--out <file>] [--no-gh]
 *          [--state <dir>] [--lane-dash <dir>] [--export <dir>] [--repo <dir>] [--ref <git ref>]
 * --export <dir>: run the lane export (scripts/coordination/export-dash-data.mjs --out <dir>) into a folder of this run, then read it from there.
 *   The folder must not be the live lane-dash folder (compared by real path). A failed export run exits 2 and reads no older export.
 *   --lane-dash <dir> stays the read-only input of a run with no --export. --exporter <file> (tests only, env PAGES_COLLECT_TEST=1) names another program.
 * Day: a Chicago calendar day. Before 06:00 Chicago the default is the last work day, and the run prints the day it chose.
 * Exit: 0 ok | 1 usage | 2 the clock, git or the lane export failed (the page must not go on).
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseDecisions, parseRuns, tapCounts, runCounts, snapshot, aliveKeys } from '../coordination/friction-counts.mjs';
import { blockedSplit, isBoardLane, mapParkedIds, onLaterList, MAP_SPEC, MASTER_CARDS } from './lane-base.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO = path.join(HERE, '..', '..');
const TZ = 'America/Chicago';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const CUTOFF_HOUR = 6;
const ASK_LIMIT_DAYS = 21;
const IDLE_HOURS = 4;
const FAIL_PCT_LIMIT = 30;
// The lane export is written by the 23:55 snapshot task and by a /pages-update run (collect --export), not by a timer: past 3 hours the page calls it old.
export const LANE_EXPORT_STALE_HOURS = 3;
const EXPORT_RUN_MS = 120_000;

const fmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});

/** { date: 'YYYY-MM-DD', hour, minute } of an instant in Chicago time (Intl, never a fixed offset). */
export function chicago(ms) {
  const p = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), minute: Number(p.minute) };
}

/** The Chicago day to build: the given day, else today, else the day before when the clock is before 06:00. */
export function pickDay(nowMs, given) {
  if (given) return { day: given, why: 'given' };
  const c = chicago(nowMs);
  if (c.hour >= CUTOFF_HOUR) return { day: c.date, why: 'today' };
  // The day before is a calendar step on the Chicago date, not 24 hours: at 00:30 after a DST change 24 hours back is two dates away.
  const [y, m, d] = c.date.split('-').map(Number);
  return { day: new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10), why: `before ${String(CUTOFF_HOUR).padStart(2, '0')}:00, last work day` };
}

/** { start, end } in ms of a Chicago calendar day. A day is 23, 24 or 25 hours. */
export function dayBounds(day) {
  const [y, m, d] = day.split('-').map(Number);
  const startOf = (yy, mm, dd) => {
    for (const off of [5, 6]) {
      const t = Date.UTC(yy, mm - 1, dd, off);
      const c = chicago(t);
      if (c.hour === 0 && c.minute === 0 && c.date === `${yy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`) return t;
    }
    throw new Error(`no Chicago midnight for ${yy}-${mm}-${dd}`);
  };
  const next = new Date(Date.UTC(y, m - 1, d + 1));
  return { start: startOf(y, m, d), end: startOf(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate()) };
}

/** The land taps of the decision log in a window, with the card ids of the `lane` field (the join key). */
export function landRows(text, start, end) {
  const out = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    let r = null;
    try { r = JSON.parse(line); } catch { continue; }
    const at = r && typeof r.at === 'string' ? Date.parse(r.at) : NaN;
    if (!r || r.kind !== 'tap' || r.step !== 'land' || !(at >= start && at < end)) continue;
    out.push({ at, pr: Number.isInteger(r.pr) ? r.pr : null, lanes: Array.isArray(r.lane) ? r.lane.filter((x) => typeof x === 'string') : [] });
  }
  return out;
}

/** Board facts from the lane export rows: open pile, asks with the oldest age, blocked lanes with no ask. */
export function boardFacts(rows, nowMs, parkIds = new Set(), leaseAtMs = nowMs) {
  // Leases are judged at the export time, as Lane Progress judges them: the two pages hold one set of held lanes.
  // One base with Lane Progress (lane-base.mjs): reminder lanes are out of the counts, the master card is apart, parked is not waiting.
  const board = rows.filter(isBoardLane);
  const open = board.filter((r) => r.state !== 'done');
  // The ask list keeps every lane, a reminder too: Dave answers all of them.
  const asks = rows.filter((r) => r.state !== 'done' && r.dave_ask_at);
  const oldest = asks.reduce((m, r) => Math.min(m, Date.parse(r.dave_ask_at)), Infinity);
  const age = (r) => Math.floor((nowMs - Date.parse(r.dave_ask_at)) / DAY);
  const held = rows.filter((r) => r.held && r.state !== 'done');
  const when = (v) => (v ? Date.parse(v) : NaN);
  const lastSign = (r) => { const t = [when(r.last_work_at), when(r.last_note_at)].filter(Number.isFinite); return t.length ? Math.max(...t) : NaN; };
  return {
    lanes: board.length,
    open: open.length,
    done: board.length - open.length,
    asks: {
      count: asks.length,
      oldest_days: asks.length ? Math.floor((nowMs - oldest) / DAY) : 0,
      over_limit: asks.filter((r) => age(r) > ASK_LIMIT_DAYS).length,
      rows: asks.map((r) => ({ id: r.id, title: r.title, band: r.band || null, age_days: age(r) })).sort((a, b) => b.age_days - a.age_days),
    },
    blocked_no_ask: blockedSplit(rows, parkIds, leaseAtMs).waiting_no_ask,
    parked: open.filter((r) => onLaterList(r, parkIds, leaseAtMs)).length,
    sessions: held.map((r) => ({
      // The master card and a reminder stay in the session list and out of the held count. A park note says the holder put it aside.
      ...(isBoardLane(r) && !MASTER_CARDS.has(r.id) ? {} : { apart: true }), ...(r.parked === true ? { parked_note: true } : {}),
      // holder is the session's chosen name (the export's `holder`); the label with its handle is the fallback. goal is the GOAL sentence of the note.
      lane: r.id, holder: r.holder_name || r.holder || r.holder_label || null, goal: r.goal || null, title: r.title, band: r.band || null, state: r.state || null,
      last_work_at: r.last_work_at || null, last_note_at: r.last_note_at || null, lease_expires_at: r.lease_expires_at || null,
      has_next: typeof r.has_next === 'boolean' ? r.has_next : null,
      // B2: a session that wrote a note is not idle. The idle time counts from the newer of the last work and the last note, to the export
      // time, as the lease is judged: from the run time, an old export made every held lane read as idle. A note written during the
      // export is 0, not negative.
      idle_hours: Number.isFinite(lastSign(r)) ? Math.max(0, Math.floor((leaseAtMs - lastSign(r)) / HOUR)) : null,
      lapsed: Number.isFinite(when(r.lease_expires_at)) ? when(r.lease_expires_at) <= leaseAtMs : false,
    })),
  };
}

/** The Stuck line triggers that the facts can prove. GO-with-no-lane needs the program status, a later source: it is not checked here. */
export function stuckFrom(board, runs) {
  const out = [];
  if (board.asks.over_limit) out.push({ kind: 'asks-over-limit', n: board.asks.over_limit });
  if (board.blocked_no_ask) out.push({ kind: 'blocked-no-ask', n: board.blocked_no_ask });
  const lapsed = board.sessions.filter((s) => s.lapsed && !s.apart).length;
  if (lapsed) out.push({ kind: 'lapsed-lease', n: lapsed });
  const idle = board.sessions.filter((s) => !s.lapsed && !s.apart && !s.parked_note && s.idle_hours !== null && s.idle_hours >= IDLE_HOURS).length;
  if (idle) out.push({ kind: 'idle-live-lease', n: idle });
  // The threshold compares the exact rate; only the printed number rounds (7 of 23 is 30.4 percent, over the limit, and prints 30).
  // The same runs as the pre-pr line of the page: with a pairing, a run that began before the day is not counted.
  const p = runs?.pair;
  const ran = p ? p.pass + p.fail + p.error : runs?.ends, failed = p ? p.fail : runs?.fail;
  if (ran > 0 && (100 * failed) / ran > FAIL_PCT_LIMIT) out.push({ kind: 'fail-rate', n: Math.round((100 * failed) / ran) });
  return out;
}

const sh = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: 'utf8', timeout: 60_000, windowsHide: true, maxBuffer: 16 << 20 });

function readText(file) { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } }

/** The lands on the ref in the window (first parent): a pull request merge of the fork owner, or a squash land, which is one commit whose subject ends in "(#N)". */
export function landsFromGit(repo, ref, start, end) {
  const iso = (t) => new Date(t).toISOString();
  const raw = sh('git', ['-C', repo, 'log', ref, '--first-parent', `--since=${iso(start)}`, `--until=${iso(end - 1)}`, '--format=%H|%cI|%P|%s'], repo);
  // The same rule as Lane Progress and the recount. GitHub owner names have no letter case.
  let owner = '';
  try { owner = /github\.com[:/]([^/]+)\//.exec(sh('git', ['-C', repo, 'remote', 'get-url', 'fork'], repo))?.[1] ?? ''; } catch { owner = ''; }
  return raw.split('\n').filter(Boolean).flatMap((l) => {
    const [sha, at, parents, ...rest] = l.split('|');
    const subject = rest.join('|');
    const merge = parents.includes(' ');
    const m = (merge ? /^Merge pull request #(\d+)(?: from ([^/\s]+)\/)?/ : /\(#(\d+)\)\s*$/).exec(subject);
    const pr = m && (!merge || !owner || m[2]?.toLowerCase() === owner.toLowerCase()) ? Number(m[1]) : null;
    return pr !== null ? [{ sha, merged_at: at, pr }] : [];
  });
}

/** The day's pre-pr runs, each start paired with its end by process. A run that began before the day ends apart (`carried`). */
export function pairRuns(rows, start, end, live) {
  const out = { starts: 0, pass: 0, fail: 0, error: 0, running: 0, lost: 0, carried: 0 };
  const open = new Map();
  for (const r of [...rows].sort((a, b) => a.ts - b.ts)) {
    if (r.kind !== 'pre-pr' || r.ts < start || r.ts >= end) continue;
    const key = `${r.kind}:${r.pid}`, n = open.get(key) ?? 0;
    if (r.event === 'start') { out.starts += 1; open.set(key, n + 1); continue; }
    if (!n) { out.carried += 1; continue; }
    open.set(key, n - 1);
    out[r.error ? 'error' : r.fail ? 'fail' : 'pass'] += 1;
  }
  // A start with no end: still on when its process holds the run lock, else lost.
  for (const [key, n] of open) { const on = n && live.has(key) ? 1 : 0; out.running += on; out.lost += n - on; }
  return out;
}

/**
 * The CI state of one merge from its workflow runs. Zero runs is "not checked", never green. A run still going is "running".
 * A cancelled run (a superseded concurrency run) is not a failure: it is left out of the count, and a merge whose runs are all cancelled reads "cancelled".
 */
export function ciState(runs) {
  if (!runs.length) return 'not checked';
  if (runs.some((r) => r.status !== 'completed')) return 'running';
  const counted = runs.filter((r) => r.conclusion !== 'cancelled');
  if (!counted.length) return 'cancelled';
  return counted.every((r) => ['success', 'skipped', 'neutral'].includes(r.conclusion)) ? 'green' : 'red';
}

/**
 * Main CI state of one merge, and whether the GitHub read worked: { state, ok }. A short sha returns zero runs, so the full sha is used.
 * The read asks for 100 runs a page and follows the pages, so a merge with many runs never reads green on the first page alone.
 * A failed read is "not checked", with ok false so the gh source says so.
 */
export function ciRead(repo, slug, sha) {
  try {
    const raw = sh('gh', ['api', '--paginate', `repos/${slug}/actions/runs?head_sha=${sha}&per_page=100`, '--jq', '.workflow_runs[] | {head_sha, status, conclusion}'], repo);
    const runs = raw.split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.head_sha === sha);
    return { state: ciState(runs), ok: true };
  } catch { return { state: 'not checked', ok: false }; }
}

/** The gh source. It is ok only when the run read at least one land and every read worked: a day with no land read nothing, so it is "not checked". */
export function ghStatus(useGh, reads) {
  return { ok: Boolean(useGh) && reads.length > 0 && reads.every((r) => r.ok) };
}

/**
 * The age of the lane export. A time that is missing or not a time is not ok (the age cannot be proved). Past the limit the export is stale:
 * the Waits, asks, idle and lapsed-lease numbers still print, and the source row and the Stuck line say the export is old.
 */
export function exportAge(exportedAt, nowMs) {
  const t = Date.parse(exportedAt);
  if (!Number.isFinite(t)) return { ok: false, stale: false, hours: null };
  return { ok: true, stale: (nowMs - t) / HOUR > LANE_EXPORT_STALE_HOURS, hours: Math.max(0, Math.floor((nowMs - t) / HOUR)) };
}

function arg(argv, name) { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; }

/** The real path of a folder that may not exist yet: the real path of its nearest existing parent plus the rest. Lower case on Windows, no trailing separator. */
export function canonicalFolder(p) {
  let abs = path.resolve(p);
  const rest = [];
  const norm = (s) => { const t = s.replace(/[\\/]+$/, ''); return process.platform === 'win32' ? t.toLowerCase() : t; };
  for (;;) {
    try { return norm(path.join(fs.realpathSync.native(abs), ...rest.reverse())); } catch {
      const parent = path.dirname(abs);
      if (parent === abs) return norm(path.join(abs, ...rest.reverse()));
      rest.push(path.basename(abs)); abs = parent;
    }
  }
}

/**
 * Run the lane export into `dir` (a folder of this run). Returns { ok } or { ok: false, line }, line one line for the error.
 * The export program is the repo's export-dash-data.mjs; a test may name another with --exporter (checked by the caller).
 */
function runExport(dir, exporter, repo, env, liveDir) {
  // A path that is a file, or a parent that cannot be made: the failure line goes the same way as a failed exporter (exit 2), with no stack.
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { return { ok: false, line: `cannot make the export folder (${e.code || 'error'}): ${path.basename(dir)}`.slice(0, 160) }; }
  // The exporter adds today's row to the snapshot rows of its --out folder: give it the live rows first, or the page has nothing to compare with.
  try { fs.copyFileSync(path.join(liveDir, 'snapshots.json'), path.join(dir, 'snapshots.json')); } catch (e) {
    if (e.code !== 'ENOENT') return { ok: false, line: `cannot copy the live snapshot rows (${e.code || 'error'})` };
  }
  const r = spawnSync(process.execPath, [exporter, '--out', dir], { cwd: repo, env, encoding: 'utf8', timeout: EXPORT_RUN_MS, windowsHide: true });
  if (r.status === 0 && !r.error) return { ok: true };
  const text = `${r.stderr || ''}${r.stdout || ''}`.trim().split('\n').filter(Boolean).pop() || r.error?.message || `exit ${r.status}`;
  return { ok: false, line: String(text).slice(0, 160) };
}

export function collect(argv, env = process.env) {
  const nowMs = arg(argv, '--now') ? Date.parse(arg(argv, '--now')) : Date.now();
  if (!Number.isFinite(nowMs)) return { code: 1, err: 'collect-facts: --now is not a time' };
  const given = arg(argv, '--day');
  if (given && !/^\d{4}-\d{2}-\d{2}$/.test(given)) return { code: 1, err: 'collect-facts: --day is YYYY-MM-DD' };
  const home = env.USERPROFILE || env.HOME || os.homedir();
  const repo = path.resolve(arg(argv, '--repo') || DEFAULT_REPO);
  const stateDir = arg(argv, '--state') || path.join(home, '.claude', 'state');
  const laneDir = arg(argv, '--lane-dash') || path.join(stateDir, 'lane-dash');
  const ref = arg(argv, '--ref') || 'fork/main';
  // --export <dir>: run the lane export into this run's own folder and read it from there. The live folder is never written.
  // A flag that is present must carry its value: a trailing flag, or a flag where the value should be, is a usage error. It is never read as an
  // absent flag, because a run that skips the export would read the older live export and still exit 0.
  const valueOf = (name) => { const i = argv.indexOf(name); if (i < 0) return {}; const v = argv[i + 1]; return v === undefined || v.startsWith('--') ? { bad: true } : { value: v }; };
  const exportFlag = valueOf('--export');
  const exporterFlag = valueOf('--exporter');
  if (exportFlag.bad) return { code: 1, err: 'collect-facts: --export needs a folder of this run (a value that does not start with --)' };
  if (exporterFlag.bad) return { code: 1, err: 'collect-facts: --exporter needs a program file (a value that does not start with --)' };
  const exportDir = exportFlag.value;
  const exporterArg = exporterFlag.value;
  if (exporterArg !== undefined && env.PAGES_COLLECT_TEST !== '1') return { code: 1, err: 'collect-facts: --exporter is for tests only (set PAGES_COLLECT_TEST=1); the run uses the repo export program' };
  if (exporterArg !== undefined && exportDir === undefined) return { code: 1, err: 'collect-facts: --exporter needs --export <dir>' };
  if (exportDir !== undefined) {
    const target = canonicalFolder(exportDir);
    const live = [laneDir, path.join(home, '.claude', 'state', 'lane-dash')].map(canonicalFolder);
    if (live.includes(target)) return { code: 1, err: 'collect-facts: --export names the live lane-dash folder; give a folder of this run (the export would overwrite the live files and mark the FleetOps refresh pending)' };
  }
  const exportRun = exportDir !== undefined ? runExport(path.resolve(exportDir), exporterArg || path.join(repo, 'scripts', 'coordination', 'export-dash-data.mjs'), repo, env, laneDir) : null;
  const readDir = exportRun ? path.resolve(exportDir) : laneDir;
  const { day, why } = pickDay(nowMs, given);
  const { start, end } = dayBounds(day);
  const sources = [];
  const note = (name, ok, read_at) => sources.push({ name, ok, read_at });
  const c = chicago(nowMs);
  const facts = {
    asof: { iso: new Date(nowMs).toISOString(), chicago: `${c.date} ${String(c.hour).padStart(2, '0')}:${String(c.minute).padStart(2, '0')}`, tz: TZ },
    day: { date: day, why, start: new Date(start).toISOString(), end: new Date(end).toISOString() },
  };
  note('clock', true, facts.asof.iso);

  // The ref is resolved once: the lands here, the progress build and the recount (reconcile.mjs) then read the same commit.
  let lands = [];
  facts.ref = ref;
  facts.ref_sha = null;
  try {
    facts.ref_sha = sh('git', ['-C', repo, 'rev-parse', '--verify', `${ref}^{commit}`], repo).trim();
    lands = landsFromGit(repo, facts.ref_sha, start, end);
    note('git', true, facts.asof.iso);
  } catch { note('git', false, null); }
  const decisionText = readText(path.join(stateDir, 'ccv3-mods', 'decision-log.jsonl'));
  const lane = new Map(landRows(decisionText || '', start, end).filter((r) => r.pr !== null).map((r) => [r.pr, r.lanes]));
  const slug = 'Rev4nchist/Continuous-Claude-v3';
  const useGh = !argv.includes('--no-gh');
  const reads = lands.map((l) => (useGh ? ciRead(repo, slug, l.sha) : { state: 'not checked', ok: false }));
  facts.lands = lands.map((l, i) => ({ ...l, lanes: lane.get(l.pr) || [], ci: reads[i].state }));
  const ghOk = ghStatus(useGh, reads).ok;
  note('gh', ghOk, ghOk ? facts.asof.iso : null);

  if (decisionText === null) note('decision-log', false, null);
  else {
    const rows = parseDecisions(decisionText).rows;
    const steps = tapCounts(rows, end, (end - start) / DAY);
    facts.taps = { label: 'PR taps', count: steps.reduce((n, s) => n + s[2], 0), by_step: Object.fromEntries(steps.map((s) => [s[0], { recommended: s[1], all: s[2] }])) };
    note('decision-log', true, facts.asof.iso);
  }

  // The log and the lock files of one moment: a run that is still on holds a lock, so it is not lost.
  const lockDir = path.join(stateDir, 'run-locks');
  const snap = snapshot(() => { try { return fs.readdirSync(lockDir); } catch { return []; } }, () => readText(path.join(lockDir, 'runs.jsonl')), nowMs);
  if (snap.text === null) note('runs', false, null);
  else {
    const rows = parseRuns(snap.text).rows, live = aliveKeys(snap.keys);
    const r = runCounts(rows, end, (end - start) / DAY, live);
    facts.runs = { starts: r.starts, ends: r.ends, fail: r.fail, error: r.error, lost: r.lost, fail_pct: r.ends ? Math.round((100 * r.fail) / r.ends) : null, pair: pairRuns(rows, start, end, live) };
    note('runs', true, facts.asof.iso);
  }

  // A failed export run reads nothing: the older export of another folder is never a fallback.
  const exportFailed = exportRun !== null && !exportRun.ok;
  const exp = exportFailed ? null : readText(path.join(readDir, 'lanes-all.json'));
  let board = null;
  try { board = exp && JSON.parse(exp); } catch { /* ok:false below */ }
  let age = null;
  // The same park list that the export and the build read. Unreadable is unknown, never empty: no lane facts then.
  let parkIds = null;
  try { parkIds = mapParkedIds(sh('git', ['-C', repo, 'show', MAP_SPEC], repo)); } catch { /* unknown */ }
  if (parkIds && board && Array.isArray(board.rows)) {
    facts.board = boardFacts(board.rows, nowMs, parkIds, Date.parse(board.exportedAt) || nowMs);
    facts.board.new_cards = board.rows.filter((r) => isBoardLane(r) && r.created_day === day).length;
    age = exportAge(board.exportedAt, nowMs);
    note('lane-export', age.ok, board.exportedAt || null);
    if (age.stale) sources[sources.length - 1].stale = true;
  } else note('lane-export', false, null);

  if (facts.board) {
    facts.stuck = stuckFrom(facts.board, facts.runs);
    if (age && age.stale) facts.stuck.push({ kind: 'export-stale', n: age.hours });
  }
  facts.sources = sources;
  const need = ['clock', 'git', 'lane-export'].filter((n) => !sources.find((s) => s.name === n && s.ok));
  const why2 = exportFailed ? ` (the lane export run failed: ${exportRun.line})` : '';
  return { code: need.length ? 2 : 0, facts, err: need.length ? `collect-facts: source failed: ${need.join(', ')}${why2}` : '' };
}

export function main(argv) {
  const r = collect(argv);
  if (r.err) console.error(r.err);
  if (!r.facts) return r.code;
  const out = arg(argv, '--out');
  const text = `${JSON.stringify(r.facts, null, 2)}\n`;
  if (out) { fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true }); fs.writeFileSync(out, text); }
  console.log(`day ${r.facts.day.date} (${r.facts.day.why}); lands ${r.facts.lands.length}; taps ${r.facts.taps ? r.facts.taps.count : 'not checked'}; runs ${r.facts.runs ? `${r.facts.runs.starts} starts, ${r.facts.runs.fail} FAIL of ${r.facts.runs.ends} ended` : 'not checked'}`);
  for (const s of r.facts.sources) console.log(`  ${s.name}: ${s.ok ? (s.stale ? 'stale' : 'ok') : 'not checked'}${s.read_at ? ` @ ${s.read_at}` : ''}`);
  return r.code;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
