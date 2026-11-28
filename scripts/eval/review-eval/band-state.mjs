// band-state.mjs: the demoted CLI band (card re-prepr-cli-consumer, part A; map.md "Band state (B8)").
// One owner chain: this lane (writer of the CLI-band triggers, reader for pre-pr), then re-repromote-auto (PR-bot triggers).
//
// Three jobs, all fail closed toward "the CLI runs":
//   1. The skip rule pre-pr reads: demotedDecision. The CodeRabbit CLI is skipped for a head only when ALL hold: the risk band of the head is in
//      coderabbit.demoted.prepr_cli (LOW is ignored: the engine never reviews LOW), a qualifying engine record exists for the head, its engine
//      version is the COUNTED version or a version in the PROVED list, and band-state does not re-promote that band. Any doubt, any throw: run the CLI.
//   2. The pair copy: savePair copies the CLI output to <records root>/cli-pairs/<pr>/<sha40>.txt, once, never rewriting (same rule as the sweep).
//   3. The four CLI-band triggers (docs/review-engine/evidence-bar.md "Re-promotion triggers") and the writer of band-state.json.
//
// band-state.json (~/.claude/state/band-state.json): { "<BAND>": { mode: "full", since, reason, triggers: [1..4] } }. A band with a "full" entry is
// re-promoted: pre-pr runs the CLI for it again. The configured list stays; re-promotion is per band. Only Dave clears an entry, by hand.
// shadow.mjs writes the same entry shape to ANOTHER file (local-review-shadow/band-state.json); the two do not share a file.
//
// The counted engine version is the version at the frozen sha that docs/review-engine/decisions.md ("Open after DP1", point (b)) records.
// The proved list is a JSON array of engineVersion strings, band-proved-versions.json, beside band-state.json.
//
// KNOWN LIMITS of part A (each has a test row that pins it):
//   - Trigger 1 and 4 need a model severity label (row.severity). No code writes the label yet (part B: sonnet batch labels). A row with no severity never
//     fires 1 or 4. The 2-day fail-closed rule of trigger 1 and trigger 2 need the file lists of the fix and the blamed merge (ctx.filesOf); with none they
//     do not fire.
//   - Trigger 3 needs the merge count per band in the window (ctx.merges) and a baseline row for the band. With either missing it does not fire.
//   - The date a band became demoted is stored nowhere. ctx.demotedSince is an input; with none, every row of the last 4 weeks counts.
//   - The pr directory of a pair is "none" unless the caller gives a pr: pre-pr has no PR number and no network.
//   - The pre-pr-gate hook denies the stamp reason "demoted" today (an unknown skip reason). Not touched here.
import { copyFileSync, constants as fsc, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bandOf } from '../../github/review-router.mjs';
import { listRecords, stateRoot } from '../../github/local-review/record.mjs';
import { computeVersions, gitIn, listsAt } from './engine-version.mjs';

export const BAND_STATE_FILE = 'band-state.json';
export const PROVED_FILE = 'band-proved-versions.json';
export const DECISIONS_REL = 'docs/review-engine/decisions.md';
const BANDS = ['LOW', 'MID', 'ELEVATED', 'HIGH', 'CRITICAL'];
const DEFAULT_REVIEWED = ['MID', 'ELEVATED', 'HIGH', 'CRITICAL'];
const HEX40 = /^[0-9a-f]{40}$/;
const DAY = 86_400_000;
const WINDOW_DAYS = 28;
const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const oneLine = (e) => String(e?.message ?? e).split(/\r?\n/)[0];

export const defaultBandStatePath = () => path.join(os.homedir(), '.claude', 'state', BAND_STATE_FILE);

// ---------- readers ----------

/** coderabbit.demoted.prepr_cli: the list of risk bands. A missing key or a bad value is the empty list; an unknown entry is dropped. */
export function demotedBands(config) {
  const list = config?.coderabbit?.demoted?.prepr_cli;
  return Array.isArray(list) ? [...new Set(list.filter((b) => BANDS.includes(b)))] : [];
}

/** The bands the engine reviews (local_review.bands); the code fallback is the shipped list. */
function reviewedBands(config) {
  const list = config?.local_review?.bands;
  return Array.isArray(list) ? list.filter((b) => typeof b === 'string') : DEFAULT_REVIEWED;
}

/** band-state.json as an object. A missing, damaged or foreign-shaped file is {}: no change, nothing re-promoted. */
export function readBandState(file) {
  try {
    const v = JSON.parse(readFileSync(file, 'utf8'));
    return isPlain(v) ? v : {};
  } catch { return {}; }
}

/** null when the file is missing (no change) or an object; else one line that says why the skip must not rely on it (a damaged file may hide a re-promotion). */
export function bandStateProblem(file) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch (err) { return err?.code === 'ENOENT' ? null : `${BAND_STATE_FILE} cannot be read (${oneLine(err)})`; }
  try { return isPlain(JSON.parse(text)) ? null : `${BAND_STATE_FILE} is not an object`; } catch { return `${BAND_STATE_FILE} is damaged (not JSON)`; }
}

/** True only for an entry with mode "full". */
export const isRepromoted = (state, band) => isPlain(state?.[band]) && state[band].mode === 'full';

/** The proved engineVersion strings. A missing, damaged or foreign file proves nothing. */
export function readProvedVersions(file) {
  try {
    const v = JSON.parse(readFileSync(file, 'utf8'));
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x !== '') : [];
  } catch { return []; }
}

// One strict pattern, at the line start; two matching lines are "no guess".
const COUNTED_LINE = /^- \(b\) DECIDED[^\n]*? RECORDED \([^)\n]*\): `([0-9a-f]{40})`/gm;

/** The frozen engine sha that decisions.md records, read from the checkout root: { sha } or { problem }. */
export function readCountedSha(root, readFile = readFileSync) {
  let text;
  try { text = String(readFile(path.join(root, ...DECISIONS_REL.split('/')), 'utf8')); } catch (err) { return { problem: `${DECISIONS_REL} cannot be read (${oneLine(err)})` }; }
  const found = [...text.matchAll(COUNTED_LINE)];
  if (found.length !== 1) return { problem: `${DECISIONS_REL} has ${found.length} lines that record the frozen engine sha, not 1` };
  return { sha: found[0][1] };
}

// ---------- the skip rule ----------

/** engineVersion at one sha by the file lists of THAT sha (a pinned copy predates list entries of the checkout), as the sweep does. */
const versionAt = (root) => ({ sha }) => { const git = gitIn(root); return computeVersions({ sha, root, git, lists: listsAt({ sha, git }) }); };

const qualifies = (rec, head) => rec?.status === 'ok' && rec?.coverage?.complete === true && rec?.trusted === true
  && String(rec?.head ?? '').toLowerCase() === head.toLowerCase() && HEX40.test(String(rec?.engineSha ?? ''));

/**
 * { skip: true, detail, notes } when the CodeRabbit CLI may be skipped for this head, else { skip: false, notes } with the lines to print.
 * deps (all optional, for tests): bandStatePath, provedPath, recordsRoot, computeVersions({ sha, root }) -> { engineVersion }.
 * An empty list returns at once and reads nothing. Any throw is "run the CLI".
 */
export function demotedDecision({ config, changedPaths, head, branch, root, deps = {} }) {
  const list = demotedBands(config);
  if (list.length === 0) return { skip: false, notes: [] };
  const notes = [];
  if (list.includes('LOW')) notes.push('pre-pr: LOW in coderabbit.demoted.prepr_cli is ignored: LOW is outside local_review.bands, so the engine never reviews a LOW head and writes no record for it');
  const no = (why) => ({ skip: false, notes: [...notes, `pre-pr: demoted skip not used: ${why}; the CLI review runs`] });
  try {
    const reviewed = reviewedBands(config);
    const band = Array.isArray(changedPaths) ? bandOf(changedPaths, config)?.band : undefined;
    if (!band) return no('the risk band of the head is not known');
    if (!list.includes(band) || !reviewed.includes(band)) return no(`risk band ${band} is not in coderabbit.demoted.prepr_cli (${list.join(', ')}) as a band the engine reviews`);
    const statePath = deps.bandStatePath ?? defaultBandStatePath();
    const stateProblem = bandStateProblem(statePath);
    if (stateProblem) return no(stateProblem);
    if (isRepromoted(readBandState(statePath), band)) return no(`risk band ${band} is re-promoted in ${BAND_STATE_FILE}`);
    const good = listRecords({ branch, head }, { stateRoot: deps.recordsRoot }).records.map((r) => r.record).filter((r) => qualifies(r, head)).reverse();
    if (good.length === 0) return no(`no engine record for head ${head.slice(0, 7)} that is ok, complete and trusted`);
    const counted = readCountedSha(root);
    if (counted.problem) return no(counted.problem);
    const versionOf = deps.computeVersions ?? versionAt(root);
    let countedVersion;
    try { countedVersion = versionOf({ sha: counted.sha, root }).engineVersion; } catch (err) { return no(`the counted engine version at ${counted.sha.slice(0, 12)} cannot be computed (${oneLine(err)})`); }
    if (!countedVersion) return no(`the counted engine version at ${counted.sha.slice(0, 12)} cannot be computed`);
    const proved = readProvedVersions(deps.provedPath ?? path.join(path.dirname(statePath), PROVED_FILE));
    const why = [];
    for (const rec of good) {
      let v;
      try { v = versionOf({ sha: rec.engineSha, root }).engineVersion; } catch (err) { why.push(`the version of record ${rec.runId} cannot be computed (${oneLine(err)})`); continue; }
      if (v === countedVersion || proved.includes(v)) {
        const kind = v === countedVersion ? 'the counted version' : 'a later version that the proved list names';
        return { skip: true, notes, detail: `demoted: risk band ${band} is in coderabbit.demoted.prepr_cli, an engine record of ${kind} (${v}) exists for head ${head.slice(0, 7)}, and ${BAND_STATE_FILE} does not re-promote ${band}; no CLI review was run` };
      }
      why.push(`record ${rec.runId} is of version ${v}: not the counted version ${countedVersion} and not proved`);
    }
    return no(why[0] ?? 'no record qualifies');
  } catch (err) { return no(`the check failed (${oneLine(err)})`); }
}

// ---------- the pair copy ----------

/** The live records root (LOCAL_REVIEW_STATE_DIR, else ~/.claude/state/local-review). Only the pre-pr CLI entry passes it to savePair. */
export const liveRecordsRoot = () => stateRoot({});

/**
 * Copies one CLI output file to <records root>/cli-pairs/<pr>/<sha40>.txt. pr defaults to "none" (a head with no PR number). An existing file is never
 * rewritten (COPYFILE_EXCL): { status: "saved" | "existing" } or { status: "failed", error }. Never throws.
 */
export function savePair({ file, head, recordsRoot, pr }) {
  if (!recordsRoot) return { status: 'skipped' }; // no root given: a test or library caller never writes the live state; the CLI entry passes liveRecordsRoot()
  try {
    const prDir = pr === undefined || pr === null ? 'none' : String(pr);
    if (!HEX40.test(String(head))) throw new Error(`head "${String(head).slice(0, 60)}" is not a 40-character sha`);
    if (!/^(none|\d{1,9})$/.test(prDir)) throw new Error(`pr "${prDir.slice(0, 40)}" is not a number or none`);
    const dst = path.join(stateRoot({ stateRoot: recordsRoot }), 'cli-pairs', prDir, `${head}.txt`);
    if (existsSync(dst)) return { status: 'existing' };
    mkdirSync(path.dirname(dst), { recursive: true });
    try { copyFileSync(file, dst, fsc.COPYFILE_EXCL); } catch (err) { if (err.code === 'EEXIST') return { status: 'existing' }; throw err; }
    return { status: 'saved' };
  } catch (err) { return { status: 'failed', error: oneLine(err) }; }
}

// ---------- the CLI-band triggers ----------
// ctx: { demoted: [bands], now, windowDays = 28, demotedSince?, config (for security_tier), filesOf?(sha) -> [paths] | null, baseline?, merges? }.
// A row (fix-chains.mjs) holds the band of the BLAMED PR, so a trigger fires for the band the escape came from.

const nowOf = (ctx) => new Date(ctx.now ?? Date.now()).getTime();
const sevOf = (r) => String(r?.severity ?? '').trim().toLowerCase();

/** The rows of the demoted bands (never LOW) whose fix merged inside the window, and not before demotedSince. */
function windowRows(rows, ctx) {
  const now = nowOf(ctx);
  const since = Date.parse(ctx.demotedSince ?? '');
  const from = Math.max(now - (ctx.windowDays ?? WINDOW_DAYS) * DAY, Number.isFinite(since) ? since : -Infinity);
  const bands = new Set((ctx.demoted ?? []).filter((b) => b !== 'LOW'));
  return (rows ?? []).filter((r) => { const t = Date.parse(r?.fixMergedAt); return bands.has(r?.band) && t >= from && t <= now; });
}

/** One fire per band that has hits. */
function perBand(hits, trigger, text) {
  const by = new Map();
  for (const r of hits) by.set(r.band, [...(by.get(r.band) ?? []), r]);
  return [...by].map(([band, rs]) => ({ band, trigger, reason: `trigger ${trigger}: ${text(rs.length)}` }));
}

/** True when the commit's changed files include a security_tier file. No filesOf, no list or a throw: false. */
function onTier(sha, ctx) {
  if (typeof ctx.filesOf !== 'function' || !sha) return false;
  try {
    const files = ctx.filesOf(sha);
    return Array.isArray(files) && files.length > 0 && (bandOf(files, ctx.config)?.securityTier?.length ?? 0) > 0;
  } catch { return false; }
}

/** Trigger 1: an escape rated Critical. An unlabelled one older than 2 days counts only when its fix touches a security-tier file (T19). */
export function triggerCritical(rows, ctx) {
  const old = nowOf(ctx) - 2 * DAY;
  const hits = windowRows(rows, ctx).filter((r) => sevOf(r) === 'critical' || (sevOf(r) === '' && Date.parse(r.fixMergedAt) < old && onTier(r.fixSha, ctx)));
  return perBand(hits, 1, (n) => `${n} escape(s) rated Critical, or unlabelled for 2 days with a security-tier fix`);
}

/** Trigger 2: any escape on a security-tier file (the blamed merge or its fix touches one). */
export function triggerSecurityTier(rows, ctx) {
  return perBand(windowRows(rows, ctx).filter((r) => onTier(r.blamedMergeSha, ctx) || onTier(r.fixSha, ctx)), 2, (n) => `${n} escape(s) on a security-tier file`);
}

/** Trigger 3: the escape rate of a band in the window (distinct blamed PRs over the merges of the band) is over its baseline rate (escapes / prsMerged). */
export function triggerRate(rows, ctx) {
  const by = new Map();
  for (const r of windowRows(rows, ctx).filter((x) => x.primary !== false)) by.set(r.band, [...(by.get(r.band) ?? []), r]);
  const out = [];
  for (const [band, rs] of by) {
    const merges = Number(ctx.merges?.[band]);
    const base = (ctx.baseline ?? []).find((b) => b?.band === band);
    if (!(merges > 0) || !(Number(base?.prsMerged) > 0)) continue;
    const escapes = new Set(rs.map((r) => r.blamedPr)).size;
    if (escapes / merges > Number(base.escapes) / Number(base.prsMerged)) out.push({ band, trigger: 3, reason: `trigger 3: ${escapes} of ${merges} merges escaped, over the baseline ${base.escapes} of ${base.prsMerged}` });
  }
  return out;
}

/** Trigger 4: 2 escapes rated Major in the window, in one band (an escape is one mergeSha and blamedPr pair). */
export function triggerMajors(rows, ctx) {
  const by = new Map();
  for (const r of windowRows(rows, ctx).filter((x) => sevOf(x) === 'major')) by.set(r.band, new Set([...(by.get(r.band) ?? []), `${r.mergeSha}:${r.blamedPr}`]));
  return [...by].filter(([, keys]) => keys.size >= 2).map(([band, keys]) => ({ band, trigger: 4, reason: `trigger 4: ${keys.size} escapes rated Major in ${ctx.windowDays ?? WINDOW_DAYS} days` }));
}

/** All four triggers over the rows: one entry per band, { band, triggers: [n], reason }. */
export function evaluateTriggers({ rows, ...ctx }) {
  const fires = [triggerCritical, triggerSecurityTier, triggerRate, triggerMajors].flatMap((t) => t(rows, ctx));
  const by = new Map();
  for (const f of fires) by.set(f.band, [...(by.get(f.band) ?? []), f]);
  return [...by].map(([band, fs]) => ({ band, triggers: fs.map((f) => f.trigger).sort(), reason: fs.map((f) => f.reason).join('; ') }));
}

// ---------- the writer ----------

/** The state for a read-modify-write. A file that exists and does not parse to an object is an error: it is never overwritten. */
function strictState(file) {
  if (!existsSync(file)) return {};
  let v;
  try { v = JSON.parse(readFileSync(file, 'utf8')); } catch { v = null; }
  if (!isPlain(v)) throw new Error(`${BAND_STATE_FILE} at ${file} is damaged: not rewritten; repair or remove it`);
  return v;
}

/** Writes a "full" entry for each fired band that has none. Other bands and an older "since" stay. Returns { written: [bands] }. */
export function writeBandState(file, fires, now = new Date()) {
  if (!fires?.length) return { written: [] };
  const state = strictState(file);
  const written = [];
  for (const f of fires) {
    if (isRepromoted(state, f.band)) continue;
    state[f.band] = { mode: 'full', since: new Date(now).toISOString(), reason: f.reason, triggers: f.triggers };
    written.push(f.band);
  }
  if (written.length === 0) return { written };
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try { writeFileSync(tmp, `${JSON.stringify(state, null, 1)}\n`); renameSync(tmp, file); } catch (err) { try { rmSync(tmp, { force: true }); } catch { /* gone */ } throw err; }
  return { written };
}

/** The files of one commit against its first parent, for the 2-day rule and trigger 2. A value that is not a hex sha is refused (never an option). */
export function gitFilesOf(root) {
  const git = gitIn(root);
  return (sha) => {
    if (!/^[0-9a-f]{7,40}$/i.test(String(sha))) return null;
    const r = git(['diff', '--name-only', `${sha}^`, sha]);
    return r.status === 0 ? r.stdout.split(/\r?\n/).filter(Boolean) : null;
  };
}

/** The baseline rows of the bands: the gold copy when it exists, else the state copy. A missing or damaged file is []. */
export function readBaseline({ goldPath, statePath }) {
  for (const file of [goldPath, statePath].filter(Boolean)) {
    if (!existsSync(file)) continue;
    try { const v = JSON.parse(readFileSync(file, 'utf8')); return Array.isArray(v) ? v : []; } catch { return []; }
  }
  return [];
}

/**
 * Reads the escape rows of stateDir (escape-causes.mjs readEscapeRows, loaded on demand: that module imports pre-pr.mjs), runs the four triggers and
 * writes band-state.json. deps: { stateDir, bandStatePath, demoted, now, config, filesOf?, baseline?, merges?, demotedSince?, windowDays?, readRows? }.
 * Returns { fires, written }. No rows: nothing is written and no file is made.
 */
export async function refreshBandState({ stateDir, bandStatePath = defaultBandStatePath(), readRows, now = new Date(), ...ctx }) {
  const read = readRows ?? (await import('./escape-causes.mjs')).readEscapeRows;
  const rows = read(stateDir);
  const fires = evaluateTriggers({ rows, now, ...ctx });
  return { fires, ...writeBandState(bandStatePath, fires, now) };
}
