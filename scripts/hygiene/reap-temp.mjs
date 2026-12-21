#!/usr/bin/env node
/**
 * reap-temp.mjs: REPORT ONLY. A read-only count of the top level of %TEMP% (card temp-run-owned, PR B).
 * Removal is on HOLD (Astra review and Dave's yes). This file has no removal code. A new word from Dave is needed to add any.
 * The name stays for the later apply step. Plan: .claudedocs/system-monitor/2026-12-18-storage-advisor/06-synthesis.md section 5, and the
 * review .claudedocs/adversarial/2026-12-18-system-monitor-review.md section 4 (caps, count each reason apart, refuse a partial result).
 *
 * It reads the top level of the root as a stream of directory entries (opendir). It never follows a link or junction. The counts use the
 * entry's own type only: no stat. Only the owned run roots (names that start with ccv3-run-) get the extra check below.
 *
 * WOULD-REMOVE LIST (card temp-reaper-apply-prep): a run root is listed only when its owner record (<home>/.claude/state/temp-runs)
 * matches it by name, place, dev and ino, the run state is known, the owner pid is dead and the record is 24 h old or more. The
 * records and the root are then read a second time. Both reads must name the same folders; if not, exit 1 and the list is not signable.
 * The list goes to <home>/.claude/state/temp-reaper/would-remove.json. Nothing is done with it here.
 * Every entry gets exactly one reason:
 *   reparse     a symlink or junction (checked first: a junction named like a family is still a link)
 *   never       an exact name of the never list in temp-prefixes.json (Temp\claude, swap.vhdx, node-compile-cache)
 *   gate:<p>    a name that starts with a gate prefix   (made by the repo gate scripts)
 *   extra:<p>   a name that starts with an extra prefix (made by other tools; reported only)
 *   unknown     any other name
 *   unreadable  an entry of a type that is no file, folder or link
 * The counters are kept apart from the total, so `sumMatches` can fail when an entry is lost or counted twice. Only counters are kept,
 * plus up to 20 sample names per reason in last-run.json. The log row holds counts only.
 *
 * Caps: wall time (--max-ms, default 8 minutes). At the cap the run stops and says partial:true with the count so far. No concurrency.
 * Refuses (exit 2): --apply or any other unknown flag, a missing or unparsable prefixes file, a root that is not a folder, a prefixes file that lists a prefix twice, a state or log folder that is the root, inside it (links resolved)
 * or holds it.
 * Skips (exit 10, a warn exit): free memory under 3 GiB. A skip leaves last-run.json as it was.
 * Exit 1: the folder could not be read to the end (partial:true), the two reads of the would-remove list differ, or the state could not be written.
 *
 * It writes nothing inside the root. State: <home>/.claude/state/temp-reaper/last-run.json, and one summary row in
 * <home>/.claude/logs/temp-reaper/<YYYY-MM-DD>.jsonl. A MODE file under that state folder changes nothing: this file never reads it.
 *
 * Usage: node scripts/hygiene/reap-temp.mjs [--root <dir>] [--home <dir>] [--max-ms <n>] [--prefixes <file>] [--min-free-gib <n>]
 */
import { appendFileSync, lstatSync, mkdirSync, opendirSync, readFileSync, realpathSync, statSync, statfsSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GIB = 1024 ** 3;
export const DEFAULT_MAX_MS = 8 * 60 * 1000;
export const DEFAULT_MIN_FREE_GIB = 3;
const SAMPLE_LIMIT = 20;
const HOLD = 'removal is on HOLD (Astra review and a new word from Dave); this is a report only';

const RUN_PREFIX = 'ccv3-run-';
const MIN_AGE_MS = 24 * 60 * 60 * 1000;
const RUN_STATES = new Set(['running', ...['live', 'signal', 'exit', 'error', 'timeout', 'busy', 'nested'].map((s) => `kept: ${s}`)]);

const refuse = (text) => ({ code: 2, line: `temp-reaper REFUSED: ${text}` });

/**
 * Reads and checks the prefixes file. Throws an Error with a plain text when it is missing or malformed.
 * The text names the file and the fault only: a JSON error message quotes bytes of the file, so it is never echoed.
 */
export function loadPrefixes(file) {
  let raw;
  try { raw = readFileSync(file, 'utf8'); } catch { throw new Error(`cannot read ${file}`); }
  let cfg;
  try { cfg = JSON.parse(raw); } catch { throw new Error(`${file} is not valid JSON`); }
  const ok = Array.isArray(cfg?.prefixes) && cfg.prefixes.length > 0
    && cfg.prefixes.every((p) => typeof p?.prefix === 'string' && p.prefix.length > 0 && (p.kind === 'gate' || p.kind === 'extra'))
    && Array.isArray(cfg.never) && cfg.never.every((n) => typeof n === 'string' && n.length > 0);
  if (!ok) throw new Error(`${file} must hold "prefixes" (each with a prefix and the kind gate or extra) and a "never" list of names`);
  const seen = new Set();
  for (const p of cfg.prefixes) {
    const key = p.prefix.toLowerCase();
    if (seen.has(key)) throw new Error(`${file} lists the same prefix twice (names compare in lower case)`);
    seen.add(key);
  }
  return {
    // The longest prefix wins, so a longer family is never hidden behind a shorter one.
    prefixes: cfg.prefixes.map((p) => ({ prefix: p.prefix.toLowerCase(), kind: p.kind })).sort((a, b) => b.prefix.length - a.prefix.length),
    never: new Set(cfg.never.map((n) => n.toLowerCase())),
  };
}

/** The one reason of a directory entry: reparse, never, gate:<prefix>, extra:<prefix>, unknown or unreadable. Uses the entry's own type only. */
export function classify(ent, cfg) {
  if (ent.isSymbolicLink()) return 'reparse';
  if (!ent.isDirectory() && !ent.isFile()) return 'unreadable';
  const name = String(ent.name).toLowerCase();
  if (cfg.never.has(name)) return 'never';
  const hit = cfg.prefixes.find((p) => name.startsWith(p.prefix));
  return hit ? `${hit.kind}:${hit.prefix}` : 'unknown';
}

const FLAGS = new Set(['--root', '--home', '--max-ms', '--prefixes', '--min-free-gib']);

/** { opts } or { error }. Every flag takes one value. Anything else, --apply included, is refused. */
function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i];
    if (flag === '--apply') return { error: `--apply is refused: ${HOLD}` };
    if (!FLAGS.has(flag)) return { error: `unknown argument ${JSON.stringify(flag)}; ${HOLD}` };
    if (i + 1 >= argv.length || String(argv[i + 1]).startsWith('--')) return { error: `${flag} needs a value` };
    opts[flag.slice(2)] = argv[i + 1];
  }
  for (const n of ['max-ms', 'min-free-gib']) {
    if (n in opts && !(Number.isFinite(Number(opts[n])) && Number(opts[n]) >= 0)) return { error: `--${n} needs a number of 0 or more` };
  }
  if (Number(opts['max-ms']) === 0 && 'max-ms' in opts) return { error: '--max-ms needs a number above 0' };
  return { opts };
}

/** A path with its links resolved. A part that does not exist yet is kept as written, after the resolved part that does. */
function realPath(p) {
  const rest = [];
  let cur = path.resolve(p);
  for (;;) {
    try { return path.join(realpathSync.native(cur), ...rest.reverse()); } catch { /* go up one folder */ }
    const parent = path.dirname(cur);
    if (parent === cur) return path.resolve(p);
    rest.push(path.basename(cur));
    cur = parent;
  }
}

/** Windows paths compare without case; other file systems keep case (/tmp/Temp and /tmp/temp are two folders). */
const norm = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));

const sameOrInside = (parent, child) => {
  const rel = path.relative(norm(parent), norm(child));
  // Only a whole leading '..' segment leaves the parent: a child named '..home' is still inside.
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};

/** Why an output file must not be written, or null. A link (symbolic or hard) or a file that resolves into the root would carry the write into the root. */
function unsafeOutput(file, realRoot) {
  let st = null;
  try { st = lstatSync(file); } catch { /* absent: the write creates a plain file, but its folder can still lead into the root */ }
  if (st?.isSymbolicLink()) return `${file} is a link`;
  if (st && st.nlink > 1) return `${file} has ${st.nlink} hard links`;
  return sameOrInside(realRoot, realPath(file)) ? `${file} resolves inside the root` : null;
}

const localDay = (ms) => {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

/** The prior run for the growth figure: null when absent, unreadable, of another root, partial or inconsistent (such a total would show false growth). */
function readPrior(file, root) {
  try {
    const j = JSON.parse(readFileSync(file, 'utf8'));
    const same = typeof j.root === 'string' && norm(j.root) === norm(root);
    return same && typeof j.at === 'string' && Number.isFinite(j.total) && j.partial === false && j.sumMatches === true ? { at: j.at, total: j.total, root: j.root } : null;
  } catch { return null; }
}

/** Free bytes of the volume that holds a path, or null. */
function freeBytesOf(target, statfs) {
  try { const s = statfs(target); return Number(s.bavail) * Number(s.bsize); } catch { return null; }
}

/** A signal 0 probe. Only "no such process" counts as dead; every other answer (EPERM included) keeps the folder. */
function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (err) { return err.code !== 'ESRCH'; }
}

/** { record } or { reason }. */
function readRecord(file) {
  let raw;
  try { raw = readFileSync(file, 'utf8'); } catch (err) { return { reason: err.code === 'ENOENT' ? 'no owner record' : 'record malformed' }; }
  try {
    const record = JSON.parse(raw);
    return typeof record?.root === 'string' && record.root.length > 0 ? { record } : { reason: 'record malformed' };
  } catch { return { reason: 'record malformed' }; }
}

/** True for the record's root itself, a tombstone beside it (<leaf>.<suffix>) or the `root` folder inside such a tombstone. */
function isPathOfRecord(target, recordRoot) {
  const leaf = path.basename(recordRoot).toLowerCase();
  const beside = (p) => norm(path.dirname(p)) === norm(path.dirname(recordRoot)) && path.basename(p).toLowerCase().startsWith(`${leaf}.`);
  return norm(target) === norm(recordRoot) || beside(target) || (path.basename(target) === 'root' && beside(path.dirname(target)));
}

/** Why the folder on disk is not the one the record names, or null. A link is never followed, at the path or at its tombstone parent. */
function diskProblem(target, record, lstat) {
  let st;
  try {
    if (norm(path.dirname(target)) !== norm(path.dirname(record.root)) && lstat(path.dirname(target), { bigint: true }).isSymbolicLink()) return 'link';
    st = lstat(target, { bigint: true });
  } catch { return 'unreadable'; }
  if (st.isSymbolicLink()) return 'link';
  return st.isDirectory() && String(st.dev) === record.dev && String(st.ino) === record.ino ? null : 'identity';
}

/** Why the record does not allow the folder to be listed, or null. */
function ownerProblem(record, now, isAlive) {
  if (!RUN_STATES.has(record.state)) return `state ${record.state}`;
  if (!Number.isInteger(record.pid) || record.pid <= 0) return 'record has no usable pid';
  if (isAlive(record.pid)) return 'owner pid is alive';
  const started = Date.parse(record.startedAt);
  if (!Number.isFinite(started)) return 'record has no usable start time';
  return now - started < MIN_AGE_MS ? 'younger than 24 h' : null;
}

/** The full identity check of one folder against its owner record. Reads only, never throws: { ok: true, dev, ino } or { ok: false, reason }. */
export function checkIdentity({ path: target, recordFile }, { root, cfg, now = Date.now(), isAlive = pidAlive, lstat = lstatSync }) {
  const no = (reason) => ({ ok: false, reason });
  const { record, reason } = readRecord(recordFile);
  if (!record) return no(reason);
  const leaf = path.basename(record.root);
  if (path.basename(recordFile).toLowerCase() !== `${leaf}.json`.toLowerCase()) return no('record leaf does not match its root');
  const asEntry = { name: leaf, isSymbolicLink: () => false, isDirectory: () => true, isFile: () => false };
  if (classify(asEntry, cfg) !== `gate:${RUN_PREFIX}`) return no('not a run root name');
  if (norm(realPath(path.dirname(record.root))) !== norm(realPath(root))) return no('outside the root');
  if (!isPathOfRecord(target, record.root)) return no('not a path of this record');
  const bad = diskProblem(target, record, lstat) ?? ownerProblem(record, now, isAlive);
  return bad ? no(bad) : { ok: true, dev: record.dev, ino: record.ino };
}

/** What became of a listed folder: 'gone' or a 'kept: ...' reason. Reads only. An unreadable path is never 'gone'. */
export function verifyOutcome({ path: target, dev, ino }, { lstat = lstatSync } = {}) {
  let st;
  try { st = lstat(target, { bigint: true }); } catch (err) { return err.code === 'ENOENT' ? 'gone' : 'kept: unreadable'; }
  if (st.isSymbolicLink()) return 'kept: link';
  return st.isDirectory() && String(st.dev) === dev && String(st.ino) === ino ? 'kept: still there' : 'kept: identity';
}

/** One run-root name from a listing: checked at its own path, then (tombstone only) at its `root` subfolder. */
function judge(name, ctx) {
  const leaf = name.split('.')[0];
  const recordFile = path.join(ctx.recordsDir, `${leaf}.json`);
  let target = path.join(ctx.root, name);
  let res = checkIdentity({ path: target, recordFile }, ctx);
  if (!res.ok && res.reason === 'identity' && name !== leaf) {
    const inner = path.join(target, 'root');
    const deeper = checkIdentity({ path: inner, recordFile }, ctx);
    if (deeper.ok || (deeper.reason !== 'unreadable' && deeper.reason !== 'identity')) { res = deeper; target = inner; }
  }
  return res.ok ? { path: target, dev: res.dev, ino: res.ino } : { path: target, reason: res.reason };
}

/** One read of the list: every name judged now. { candidates, kept }. */
function judgeAll(names, ctx) {
  const rows = names.map((name) => judge(name, ctx));
  return { candidates: rows.filter((r) => !r.reason), kept: rows.filter((r) => r.reason) };
}

/** The run-root names of a fresh listing, or { error } when it cannot be read to the end before `deadline`: both reads share one time cap. */
function listRuns(openDir, root, cfg, now, deadline) {
  const names = [];
  let dir;
  try { dir = openDir(root); } catch (err) { return { error: err.message }; }
  try {
    for (let ent = dir.readSync(); ent; ent = dir.readSync()) {
      if (now() >= deadline) return { error: 'time cap reached' };
      if (classify(ent, cfg) === `gate:${RUN_PREFIX}`) names.push(String(ent.name));
    }
  } catch (err) { return { error: err.message }; } finally {
    try { dir.closeSync(); } catch { /* nothing to do */ }
  }
  return { names };
}

/**
 * The would-remove list from two reads. `names` are the run roots of the counting pass; `again()` lists the root a second time.
 * A partial pass or a failed second read gives a list that names no folder and is not signable.
 */
function dryRun(names, again, ctx, partial, betweenReads) {
  const none = (error) => ({ candidates: [], kept: [], counts: { first: 0, second: null }, countMatch: false, vacuous: false, signable: false, error });
  if (partial) return none('the count was partial');
  const first = judgeAll(names, ctx);
  betweenReads();
  const listing = again();
  if (listing.error) return none(`second read: ${listing.error}`);
  const second = judgeAll(listing.names, ctx);
  const key = (rows) => rows.map((c) => `${c.path}|${c.dev}|${c.ino}`).sort().join('\n');
  const counts = { first: first.candidates.length, second: second.candidates.length };
  const countMatch = counts.first === counts.second && key(first.candidates) === key(second.candidates);
  const vacuous = counts.first === 0 && counts.second === 0;
  return { candidates: countMatch ? first.candidates : [], kept: second.kept, counts, countMatch, vacuous, signable: countMatch && !vacuous, error: null };
}

/**
 * Runs the report. Never exits the process. deps (all for tests): now() ms clock, freeMem() bytes, statfs(path), openDir(path), isAlive(pid), betweenReads().
 * Returns { code, line }. 0 done (a time cap included), 1 read or write error, 2 refused, 10 skipped for low memory.
 */
export function main(argv, deps = {}) {
  const now = deps.now ?? Date.now;
  const freeMem = deps.freeMem ?? os.freemem;
  const statfs = deps.statfs ?? statfsSync;
  const openDir = deps.openDir ?? ((p) => opendirSync(p));

  const parsed = parseArgs(argv);
  if (parsed.error) return refuse(parsed.error);
  const { opts } = parsed;
  const root = path.resolve(opts.root ?? os.tmpdir());
  const home = path.resolve(opts.home ?? os.homedir());
  const maxMs = 'max-ms' in opts ? Number(opts['max-ms']) : DEFAULT_MAX_MS;
  const minFree = ('min-free-gib' in opts ? Number(opts['min-free-gib']) : DEFAULT_MIN_FREE_GIB) * GIB;

  let cfg;
  try { cfg = loadPrefixes(opts.prefixes ?? path.join(HERE, 'temp-prefixes.json')); } catch (err) { return refuse(err.message); }
  let isDir = false;
  try { isDir = statSync(root).isDirectory(); } catch { /* reported below */ }
  if (!isDir) return refuse(`the root ${root} is not a folder`);
  const stateDir = path.join(home, '.claude', 'state', 'temp-reaper');
  const logDir = path.join(home, '.claude', 'logs', 'temp-reaper');
  // The report writes nothing in the root. Links are resolved first (a junction under home can lead into the root), and both ways are checked.
  const realRoot = realPath(root);
  for (const dir of [stateDir, logDir]) {
    const real = realPath(dir);
    if (sameOrInside(realRoot, real) || sameOrInside(real, realRoot)) return refuse(`${dir} and the root ${root} contain one another: the report writes nothing in the root`);
  }
  const lastFile = path.join(stateDir, 'last-run.json');
  const at = new Date(now()).toISOString();

  const mem = freeMem();
  if (!(mem >= minFree)) {
    const text = `free memory ${(mem / GIB).toFixed(1)} GiB is under the ${(minFree / GIB).toFixed(1)} GiB floor`;
    try {
      mkdirSync(logDir, { recursive: true });
      const logFile = path.join(logDir, `${localDay(now())}.jsonl`);
      if (!unsafeOutput(logFile, realRoot)) appendFileSync(logFile, `${JSON.stringify({ at, root, skipped: 'low-memory', freeMemBytes: mem })}\n`);
    } catch { /* a skip stays a skip */ }
    return { code: 10, line: `temp-reaper SKIPPED: ${text}` };
  }

  const started = now();
  const reasons = {};
  const samples = {};
  let total = 0;
  const runNames = [];
  let partial = false;
  let readError = null;
  let capped = false;
  let dir;
  try { dir = openDir(root); } catch (err) { return { code: 1, line: `temp-reaper ERROR: cannot open ${root}: ${err.message}` }; }
  try {
    for (;;) {
      let ent;
      try { ent = dir.readSync(); } catch (err) { readError = err.message; partial = true; break; }
      if (!ent) break;
      if (now() - started >= maxMs) { capped = true; partial = true; break; }
      const key = classify(ent, cfg);
      total += 1;
      if (key === `gate:${RUN_PREFIX}`) runNames.push(String(ent.name));
      reasons[key] = (reasons[key] ?? 0) + 1;
      const list = (samples[key] ??= []);
      if (list.length < SAMPLE_LIMIT) list.push(String(ent.name));
    }
  } finally {
    try { dir.closeSync(); } catch { /* nothing to do */ }
  }

  const sum = Object.values(reasons).reduce((a, b) => a + b, 0);
  const ctx = { root, cfg, now: now(), isAlive: deps.isAlive ?? pidAlive, recordsDir: path.join(home, '.claude', 'state', 'temp-runs') };
  const list = dryRun(runNames, () => listRuns(openDir, root, cfg, now, started + maxMs), ctx, partial, deps.betweenReads ?? (() => {}));
  const mismatch = !partial && !list.countMatch;
  const run = {
    at, root, total, reasons, partial, sumMatches: sum === total, elapsedMs: now() - started,
    freeBytes: freeBytesOf(root, statfs), prior: readPrior(lastFile, root),
    wouldRemove: { first: list.counts.first, second: list.counts.second, countMatch: list.countMatch, vacuous: list.vacuous },
  };
  if (readError) run.error = readError;
  const logFile = path.join(logDir, `${localDay(now())}.jsonl`);
  const listFile = path.join(stateDir, 'would-remove.json');
  const unsafe = unsafeOutput(lastFile, realRoot) ?? unsafeOutput(logFile, realRoot) ?? unsafeOutput(listFile, realRoot);
  if (unsafe) return refuse(`${unsafe}: the report writes nothing in the root`);
  try {
    mkdirSync(stateDir, { recursive: true });
    mkdirSync(logDir, { recursive: true });
    writeFileSync(listFile, `${JSON.stringify({ at, root, ...list }, null, 2)}\n`);
    writeFileSync(lastFile, `${JSON.stringify({ ...run, samples }, null, 2)}\n`);
    const { prior: _prior, ...row } = run;
    appendFileSync(logFile, `${JSON.stringify(row)}\n`);
  } catch (err) {
    return { code: 1, line: `temp-reaper ERROR: cannot write the state under ${home}: ${err.message}` };
  }

  const parts = Object.entries(reasons).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join(' ');
  const free = run.freeBytes === null ? 'unknown' : `${(run.freeBytes / GIB).toFixed(1)} GiB`;
  const flag = readError ? ` PARTIAL (read error: ${readError})` : capped ? ` PARTIAL (time cap ${maxMs} ms)` : '';
  const line = `temp-reaper REPORT ONLY (removal on HOLD): root=${root} total=${total}${flag} sumMatches=${run.sumMatches} free=${free} elapsed=${run.elapsedMs} ms; would-remove=${list.counts.first} second-read=${list.counts.second ?? 'none'}${mismatch ? ` MISMATCH${list.error ? ` (${list.error})` : ''}` : ''}; ${parts || 'no entries'}`;
  return { code: readError || mismatch ? 1 : 0, line };
}

const realOrResolved = (p) => { try { return realpathSync.native(p); } catch { return path.resolve(p); } };
// Both paths are resolved through links: node resolves the module path, but argv[1] keeps a link (a junction to this folder would start nothing).
const isCli = Boolean(process.argv[1]) && realOrResolved(process.argv[1]).toLowerCase() === realOrResolved(fileURLToPath(import.meta.url)).toLowerCase();
if (isCli) {
  const r = main(process.argv.slice(2));
  (r.code === 0 || r.code === 10 ? process.stdout : process.stderr).write(`${r.line}\n`);
  process.exitCode = r.code;
}
