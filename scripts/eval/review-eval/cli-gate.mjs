// CLI gate rows 1 to 4 of the re-retire-prepr-cli bar (re-label-two-family). It only reads. It prints each row with its source file and the counts per risk band.
//   pair: { pr, head, mergedAt (ISO text), cliOnlyMajors: [findingId], engineFindings: [findingId], escapes: number }. A counted pair: see countsPair.
//   label row: { findingId, by, verdict, judgeVersion, labeledAt }
//   bands: the frozen band set { head: band } (Dave 2026-11-28). The live bandOf is never called.
//   judgeCalibration: { n, byFamily: { family: { tpr, tnr } } } or null.
//   A row is { row: 1..4, status: 'PASS' | 'FAIL' | 'NOTE', n, byBand, source }.
// Every outside read is a dependency (deps.readLines, deps.loadInputs, deps.out). No test touches a real state file.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LABEL_VERSION, newestLabels, verdictOf } from './label-two-family.mjs';
import { isMajor, matchFindings } from './match.mjs';
import { newestByRunId, readLines } from './read-audit.mjs';

export const BANDS = Object.freeze(['LOW', 'MID', 'ELEVATED', 'HIGH', 'CRITICAL']);
const DAY = 86_400_000;
const MIN_ENGINE_LABELS = 30;
const MIN_CALIBRATION_LABELS = 60;
const SOURCES = {
  1: 'label-two-family.labels.jsonl; counted pair files; frozen band set',
  2: 'label-two-family.labels.jsonl; counted pair files',
  3: 'counted pair files (cli-pairs/*.json: escapes, mergedAt); link writer state file',
  4: 'judge calibration result file (re-judge-calibrate, calibration.json)',
};

// ---------- pair and audit lines ----------
const num = (v) => typeof v === 'number' && Number.isFinite(v);

/** True only for a pass line of audit version 2 or later, with runOk true and at least one result event. */
export function countsPair(auditLine) {
  const l = auditLine;
  return Boolean(l) && l.verdict === 'pass' && l.runOk === true && num(l.resultEvents) && l.resultEvents >= 1 && num(l.auditVersion) && l.auditVersion >= 2;
}

/** A replay row counts only when its status is ok and its audit line has symlinkCheck pass. */
export function replayRowOk(row, line) {
  return row?.status === 'ok' && line?.symlinkCheck === 'pass';
}

/** The newest read-audit line per runId over many files (the sweep file and the lane re-audit file). A newer line from either file wins. */
export function newestLines(files, deps = {}) {
  const read = deps.readLines ?? readLines;
  return newestByRunId(files.flatMap((f) => read(f)));
}

/**
 * The stored streams to feed read-audit.mjs, as it is. strictHeads: heads of the counted set. streamPathOf(head): a path, a list of paths, or null.
 * Returns { plan: [{ head, streamPath, argv }], missing: [head] }. argv is the single-stream form of read-audit.mjs. The run is done by the caller.
 */
export function reauditPlan({ strictHeads, streamPathOf, statePath, repo }) {
  const plan = [];
  const missing = [];
  for (const head of strictHeads) {
    const found = [streamPathOf(head)].flat().filter(Boolean);
    if (found.length === 0) missing.push(head);
    for (const streamPath of found) {
      const argv = [streamPath, '--kind', 'cli-gate', '--head', head, ...(repo ? ['--repo', repo] : []), ...(statePath ? ['--state', statePath] : [])];
      plan.push({ head, streamPath, argv });
    }
  }
  return { plan, missing };
}

/** The CLI-only Major findings of one head: Majors of the CLI with no engine match. A finding that waits for a judge stays in (it leans against the engine). */
export function cliOnlyMajors(cliFindings, engineFindings, opts = {}) {
  const m = matchFindings(cliFindings, engineFindings, opts);
  return [...m.crOnly, ...m.toJudge.map((j) => j.cr)].filter((f) => isMajor(f.sev));
}

// ---------- bands ----------
/** The band of a head from the frozen set. An unknown head gives null. A name such as toString is no head. */
export function frozenBandOf(head, frozenSet) {
  const set = frozenSet ?? {};
  return Object.hasOwn(set, head) && typeof set[head] === 'string' ? set[head] : null;
}

const rank = (band) => BANDS.indexOf(band);

/** One cluster per PR: all heads of a PR. The band is the highest band of its heads. A PR with no known band has band null. */
function clusters(pairs, bands) {
  const byPr = new Map();
  for (const p of pairs) {
    const c = byPr.get(p.pr) ?? { pr: p.pr, pairs: [], band: null };
    const b = frozenBandOf(p.head, bands);
    if (rank(b) > rank(c.band)) c.band = b;
    c.pairs.push(p);
    byPr.set(p.pr, c);
  }
  return [...byPr.values()];
}

const emptyBands = () => Object.fromEntries(BANDS.map((b) => [b, { n: 0, events: 0 }]));

// ---------- labels ----------
/** { findingId: [{ by, verdict }] } over the newest labels of ONE judgeVersion (default: the lane version). Rows of another version never score. */
function labelIndex(labels, judgeVersion = LABEL_VERSION) {
  const idx = {};
  for (const r of newestLabels((labels ?? []).filter((l) => l.judgeVersion === judgeVersion))) (idx[r.findingId] ??= []).push({ by: r.by, verdict: r.verdict });
  return idx;
}

/** The verdict of a finding, or null when it lacks the two labels of its families. */
function verdictFor(idx, id, source) {
  const want = source === 'cli-only' ? ['opus', 'grok-4.7'] : ['opus', 'composer-2.5'];
  const ls = want.map((by) => (idx[id] ?? []).find((l) => l.by === by)).filter(Boolean);
  return ls.length === 2 ? verdictOf(ls, source) : null;
}

// ---------- row 1 ----------
function row1(pairs, idx, bands, bar, sources) {
  const byBand = emptyBands();
  let unlabeled = 0;
  let unplaced = 0;
  const all = clusters(pairs, bands);
  for (const c of all) {
    const verdicts = c.pairs.flatMap((p) => p.cliOnlyMajors ?? []).map((id) => verdictFor(idx, id, 'cli-only'));
    unlabeled += verdicts.filter((v) => v === null).length;
    if (c.band === null) { unplaced += 1; continue; }
    byBand[c.band].n += 1;
    if (verdicts.includes('real')) byBand[c.band].events += 1;
  }
  const uncovered = BANDS.filter((b) => byBand[b].n === 0);
  const full = uncovered.length === 0 && unlabeled === 0 && unplaced === 0;
  const status = full && typeof bar === 'function' ? bar({ byBand, n: all.length }) : 'NOTE';
  return { row: 1, status, n: all.length, byBand, uncovered, unlabeled, unplaced, source: sources[1] };
}

// ---------- row 2 ----------
/** Wilson score lower bound, 95%. */
function wilsonLower(k, n) {
  if (n === 0) return 0;
  const z = 1.96;
  const p = k / n;
  const d = 1 + (z * z) / n;
  return (p + (z * z) / (2 * n) - z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
}

function row2(pairs, idx, bands, sources) {
  const byBand = emptyBands();
  let n = 0;
  let real = 0;
  for (const c of clusters(pairs, bands)) {
    for (const id of new Set(c.pairs.flatMap((p) => p.engineFindings ?? []))) {
      const v = verdictFor(idx, id, 'engine-only');
      if (v === null) continue;
      n += 1;
      if (v === 'real') real += 1;
      if (c.band) { byBand[c.band].n += 1; if (v === 'real') byBand[c.band].events += 1; }
    }
  }
  const ok = n >= MIN_ENGINE_LABELS && real / n >= 0.78 && wilsonLower(real, n) >= 0.65;
  const status = n < MIN_ENGINE_LABELS ? 'NOTE' : ok ? 'PASS' : 'FAIL';
  return { row: 2, status, n, real, byBand, source: sources[2] };
}

// ---------- row 3 ----------
const young = (iso, now) => !(now - Date.parse(iso) >= 30 * DAY); // an unreadable time is young: fail closed

function row3(pairs, bands, o, sources) {
  const byBand = emptyBands();
  const all = clusters(pairs, bands);
  for (const c of all) if (c.band) byBand[c.band].n += 1;
  const escapes = pairs.reduce((s, p) => s + (p.escapes ?? 0), 0);
  const note = !o.linkWriterRan || young(o.lastMergeAt, o.now) || pairs.some((p) => young(p.mergedAt, o.now));
  const status = note ? 'NOTE' : escapes > 0 ? 'FAIL' : 'PASS';
  return { row: 3, status, n: all.length, escapes, byBand, source: sources[3] };
}

// ---------- row 4 ----------
function row4(cal, sources) {
  const fams = Object.values(cal?.byFamily ?? {});
  const below = fams.some((f) => !(f.tpr >= 0.8 && f.tnr >= 0.8));
  const short = !cal || typeof cal.n !== 'number' || !(cal.n >= MIN_CALIBRATION_LABELS) || fams.length < 2; // a missing or non-number n is short: it never passes
  const status = below ? 'FAIL' : short ? 'NOTE' : 'PASS';
  return { row: 4, status, n: cal?.n ?? 0, byBand: {}, source: sources[4] };
}

/** Rows 1 to 4. now is epoch ms. lastMergeAt is ISO text. bar({ byBand, n }) is the row 1 table row Dave picks (DP3): none gives NOTE. sources overrides the source texts. */
export function rowsOneToFour(o) {
  const sources = { ...SOURCES, ...(o.sources ?? {}) };
  const idx = labelIndex(o.labels, o.judgeVersion ?? LABEL_VERSION);
  const bands = o.bands ?? {};
  return [row1(o.pairs, idx, bands, o.bar, sources), row2(o.pairs, idx, bands, sources), row3(o.pairs, bands, o, sources), row4(o.judgeCalibration, sources)];
}

// ---------- output ----------
function bandText(byBand) {
  const parts = BANDS.filter((b) => byBand[b]).map((b) => `${b} n=${byBand[b].n} events=${byBand[b].events}`);
  return parts.join(', ');
}

function rowLines(r) {
  const head = `row ${r.row}: ${r.status}  n=${r.n}  source: ${r.source}`;
  const extra = [];
  if (r.byBand && Object.keys(r.byBand).length > 0) extra.push(`  bands: ${bandText(r.byBand)}`);
  if (r.uncovered?.length) extra.push(`  not covered by the sample (row 1 does not pass for them): ${r.uncovered.join(', ')}`);
  return [head, ...extra];
}

const USAGE = 'usage: cli-gate.mjs --inputs <file.json>   (reads only; prints rows 1 to 4)\n';

/** The inputs file: { pairs, bands, linkWriterRan, lastMergeAt, judgeCalibration, labelFile | labels, sources? }. */
export function defaultLoadInputs(argv, deps = {}) {
  const i = argv.indexOf('--inputs');
  if (i < 0 || !argv[i + 1]) throw new Error('missing --inputs <file>');
  const read = deps.readFile ?? ((f) => readFileSync(f, 'utf8'));
  const o = JSON.parse(read(argv[i + 1]));
  const labels = o.labels ?? (o.labelFile ? (deps.readLines ?? readLines)(o.labelFile) : []);
  return { ...o, labels };
}

/** deps: { out, err, loadInputs(argv), now, bar }. Prints rows 1 to 4. Returns the exit code: 0 whatever the rows say, 2 for a bad input. */
export function main(argv, deps = {}) {
  const out = deps.out ?? ((s) => process.stdout.write(s));
  const err = deps.err ?? ((s) => process.stderr.write(s));
  let rows;
  try {
    const inputs = (deps.loadInputs ?? ((a) => defaultLoadInputs(a, deps)))(argv);
    rows = rowsOneToFour({ now: deps.now?.() ?? Date.now(), bar: deps.bar, ...inputs });
  } catch (e) { err(`${e.message}\n${USAGE}`); return 2; }
  out(`${rows.flatMap(rowLines).join('\n')}\n`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
