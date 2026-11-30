// Judge calibration (re-judge-calibrate): TPR and TNR of the Opus judge against real-or-noise truth labels,
// per rubric, per reviewer family and per slice (seeded, real), with a cluster-bootstrap CI and an optional Rogan-Gladen correction.
//   calibration row: { id, family, rubric, slice: 'seeded' | 'real', truth: 'real' | 'noise', pair, pr? | cluster? }   (JSONL, --rows)
//   verdict row:     { id, verdict: 'real' | 'noise' | 'unclear' | null, judgeVersion, servedModel, effort, error? }    (JSONL, --verdicts)
// The default run is a dry run. A real run needs --run and JUDGE_CALIBRATE_RUN_OK=1. It calls only runJudge (through judgePair).
// It never labels: the labelling runs belong to label-two-family. Every outside call is a dependency, so a test injects fakes.
// Exit codes: 0 ok, 2 usage or refusal, 3 day cap.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chicagoDay, countDay, defaultHeadlessLedger, readHeadlessLedger, runJudge as realRunJudge, servedMatches } from '../../lib/headless.mjs';
import { clusterBootstrap } from './bootstrap.mjs';
import { judgePair } from './judge.mjs';
import { BATCH_SIZE, FAMILIES, LABEL_CAP } from './label-two-family.mjs';
import { RUBRIC_NAMES } from './rubrics/rubric-lint.mjs';

export const MIN_LABELS = 60; // a cell under this is NOT-GATING (map: re-judge-calibrate)
export const JUDGE_CALLS_PER_DAY = 6; // six judge calls a Chicago day (map.md lane section, capacity.md:53): the 7th is refused
export const JUDGE_PURPOSE = 'eval-judge';
export const JUDGE_VERSION = 'judge-v0-opus-5-5-high'; // judge.mjs judgePrompt (prompt v0), Opus 5.5, effort high
export const JUDGE_EFFORT = 'high'; // runJudge fixes it (headless.mjs); it does not report it back, so the run records the requested value
export const GATE_RUBRIC = 'false-positive'; // the only rubric with real-or-noise truth today; its rows feed the top-level n and byFamily
export const SLICES = Object.freeze(['seeded', 'real']);
const CI_SEED = 7;
const CI_ROUNDS = 1000;

const fail = (msg) => new Error(`judge-calibrate: ${msg}`);
const nonEmpty = (v) => typeof v === 'string' && v.trim() !== '';
const isScored = (r) => (r.verdict === 'real' || r.verdict === 'noise') && (r.truth === 'real' || r.truth === 'noise');
const uniq = (values) => [...new Set(values.filter((v) => v !== null && v !== undefined))].sort();

// ---------- pure counting ----------
/** { tp, fn, tn, fp } over rows with truth real|noise and verdict real|noise. Any other verdict (unclear, null) is not counted. */
export function confusion(rows) {
  const c = { tp: 0, fn: 0, tn: 0, fp: 0 };
  for (const r of rows) {
    if (!isScored(r)) continue;
    if (r.truth === 'real') c[r.verdict === 'real' ? 'tp' : 'fn'] += 1;
    else c[r.verdict === 'noise' ? 'tn' : 'fp'] += 1;
  }
  return c;
}

/** { tpr, tnr, nPos, nNeg }. A rate is null when its denominator is 0, never NaN. */
export function rates({ tp, fn, tn, fp }) {
  const nPos = tp + fn;
  const nNeg = tn + fp;
  return { tpr: nPos > 0 ? tp / nPos : null, tnr: nNeg > 0 ? tn / nNeg : null, nPos, nNeg };
}

/** The Rogan-Gladen corrected rate, clamped to [0, 1]. Null for no rate, or when labelSens + labelSpec <= 1 (no divide by zero). */
export function rogenGladen(apparent, labelSens, labelSpec) {
  if (!Number.isFinite(apparent) || !Number.isFinite(labelSens) || !Number.isFinite(labelSpec)) return null;
  const denom = labelSens + labelSpec - 1;
  if (!(denom > 0)) return null;
  return Math.min(1, Math.max(0, (apparent + labelSpec - 1) / denom));
}

// ---------- cells ----------
const clusterKey = (r) => String(r.cluster ?? r.pr ?? r.id);

function clustersOf(rows) {
  const by = new Map();
  for (const r of rows) {
    const k = clusterKey(r);
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(r);
  }
  return [...by.values()];
}

function ciOf(rows, which, B) {
  const { lo, hi } = clusterBootstrap({ clusters: clustersOf(rows), stat: (items) => rates(confusion(items))[which], B, seed: CI_SEED });
  return { lo, hi };
}

/** One cell: counts, TPR, TNR, CIs, and notGating with a reason. rows are the scored rows of the group. */
function summarise(rows, { labelSens, labelSpec, B = CI_ROUNDS } = {}) {
  const c = confusion(rows);
  const r = rates(c);
  const n = c.tp + c.fn + c.tn + c.fp;
  const reasons = [];
  if (n < MIN_LABELS) reasons.push(`fewer than ${MIN_LABELS} labels (n=${n})`);
  const cellOut = { n, ...c, nPos: r.nPos, nNeg: r.nNeg, tpr: r.tpr, tnr: r.tnr, tprCI: ciOf(rows, 'tpr', B), tnrCI: ciOf(rows, 'tnr', B) };
  if (r.nPos === 0) { cellOut.tprReason = 'no positives in slice'; reasons.push(cellOut.tprReason); }
  if (r.nNeg === 0) { cellOut.tnrReason = 'no negatives in slice'; reasons.push(cellOut.tnrReason); }
  cellOut.notGating = reasons.length > 0;
  if (reasons.length > 0) cellOut.reason = reasons.join('; ');
  const supplied = Number.isFinite(labelSens) && Number.isFinite(labelSpec);
  cellOut.corrected = supplied ? { tpr: rogenGladen(r.tpr, labelSens, labelSpec), tnr: rogenGladen(r.tnr, labelSens, labelSpec) } : null;
  return cellOut;
}

function groupBy(rows, keyOf) {
  const by = new Map();
  for (const r of rows) {
    const k = keyOf(r);
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(r);
  }
  return by;
}

const summariseAll = (rows, keyOf, opts) => Object.fromEntries([...groupBy(rows, keyOf)].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, g]) => [k, summarise(g, opts)]));

/** The family view that cli-gate row 4 reads: { n, byFamily: { family: { tpr, tnr } } } over the scored rows of the gate rubric. */
function gateView(rows) {
  const scored = rows.filter((r) => r.rubric === GATE_RUBRIC && isScored(r));
  const byFamily = {};
  for (const [family, g] of groupBy(scored, (r) => r.family)) {
    const c = confusion(g);
    const r = rates(c);
    byFamily[family] = { n: c.tp + c.fn + c.tn + c.fp, tpr: r.tpr, tnr: r.tnr };
  }
  return { n: scored.length, byFamily };
}

/**
 * The report. rows are calibration rows with a joined verdict (joinVerdicts). opts: { labelSens, labelSpec, faults, B }.
 * Top level n and byFamily read the gate rubric (false-positive) with both slices pooled: cli-gate row 4 names. gateViews has the same
 * numbers for the real slice only and the seeded slice only, so the report supports either answer to DP3.6.
 */
export function calibrate(rows, opts = {}) {
  const scored = rows.filter(isScored);
  const gate = scored.filter((r) => r.rubric === GATE_RUBRIC);
  const faults = opts.faults ?? [];
  const supplied = Number.isFinite(opts.labelSens) && Number.isFinite(opts.labelSpec);
  const families = {};
  for (const [family, g] of groupBy(gate, (r) => r.family)) families[family] = summarise(g, opts);
  const judged = rows.filter((r) => r.verdict !== null && r.verdict !== undefined);
  return {
    n: gate.length,
    byFamily: Object.fromEntries(Object.entries(families).sort(([a], [b]) => (a < b ? -1 : 1))),
    gateRubric: GATE_RUBRIC,
    gateViews: { pooled: gateView(rows), realOnly: gateView(rows.filter((r) => r.slice === 'real')), seededOnly: gateView(rows.filter((r) => r.slice === 'seeded')) },
    byRubric: summariseAll(scored, (r) => r.rubric, opts),
    bySlice: summariseAll(scored, (r) => r.slice, opts),
    cells: summariseAll(scored, (r) => `${r.rubric}/${r.family}/${r.slice}`, opts),
    unclear: rows.filter((r) => r.verdict === 'unclear').length,
    unjudged: rows.filter((r) => r.verdict === null || r.verdict === undefined).length,
    minLabels: MIN_LABELS,
    judgeVersion: uniq(judged.map((r) => r.judgeVersion)),
    servedModel: uniq(judged.map((r) => r.servedModel)),
    effort: uniq(judged.map((r) => r.effort)),
    faults,
    rogenGladen: supplied ? { labelSens: opts.labelSens, labelSpec: opts.labelSpec } : { applied: false, reason: 'label sensitivity and specificity not supplied' },
  };
}

// ---------- input ----------
/** Joins verdict rows to calibration rows by id (the last verdict row of an id wins). A run whose served model is not Opus 5.5 is a fault and is not scored. */
export function joinVerdicts(rows, verdictRows) {
  const byId = new Map();
  for (const v of verdictRows) if (v && v.id !== undefined) byId.set(String(v.id), v);
  const faults = [];
  const joined = rows.map((r) => {
    const v = byId.get(String(r.id));
    if (!v) return { ...r, verdict: null };
    const ran = (v.verdict !== null && v.verdict !== undefined) || v.error === 'served-model';
    if (ran && !servedMatches('opus', v.servedModel)) {
      const servedModel = v.servedModel ?? null;
      faults.push({ id: r.id, servedModel, reason: servedModel ? 'served model is not Opus 5.5' : 'served model missing' });
      return { ...r, verdict: null };
    }
    return { ...r, verdict: v.verdict ?? null, judgeVersion: v.judgeVersion ?? null, servedModel: v.servedModel ?? null, effort: v.effort ?? null };
  });
  return { rows: joined, faults };
}

/** JSONL text to rows. An error names the line number, never its content. */
function parseJsonl(text, what) {
  const out = [];
  String(text).split(/\r?\n/).forEach((line, i) => {
    if (line.trim() === '') return;
    try { out.push(JSON.parse(line)); } catch { throw fail(`${what} line ${i + 1} is not valid JSON`); }
  });
  return out;
}

/** The verdict file. A file that does not exist yet is an empty list (the first real run creates it). */
function readVerdicts(read, file) {
  let text;
  try { text = read(file); } catch (e) { if (e?.code === 'ENOENT') return []; throw e; }
  return parseJsonl(text, 'verdicts');
}

/** Throws for a bad row. The message names the row number and the field, never the value. */
function validateRows(rows) {
  const seen = new Set();
  rows.forEach((r, i) => {
    const bad = (field) => fail(`row ${i + 1}: bad ${field}`);
    if (!r || typeof r !== 'object' || Array.isArray(r)) throw bad('row');
    if (!nonEmpty(r.id)) throw bad('id');
    if (seen.has(r.id)) throw fail(`duplicate id at row ${i + 1}`);
    seen.add(r.id);
    if (!FAMILIES.includes(r.family)) throw bad('family');
    if (!RUBRIC_NAMES.includes(r.rubric)) throw bad('rubric');
    if (!SLICES.includes(r.slice)) throw bad('slice');
    if (r.truth !== 'real' && r.truth !== 'noise') throw bad('truth');
    if (!r.pair || typeof r.pair !== 'object') throw bad('pair');
  });
}

// ---------- plan numbers ----------
/** Extra Cursor labelling runs to bring the real slice to MIN_LABELS labels in each of the three families (batches of BATCH_SIZE). */
export function cursorRunsNeeded(rows) {
  return FAMILIES.reduce((sum, family) => {
    const have = rows.filter((r) => r.slice === 'real' && r.family === family).length;
    return sum + Math.ceil(Math.max(0, MIN_LABELS - have) / BATCH_SIZE);
  }, 0);
}

const hasVerdict = (v) => v && v.verdict !== null && v.verdict !== undefined;
const pendingRows = (rows, verdictRows) => {
  const done = new Set(verdictRows.filter(hasVerdict).map((v) => String(v.id)));
  return rows.filter((r) => !done.has(String(r.id)));
};

/** The eval-judge start rows of the Chicago day of ms. Other purposes and other days do not count. */
export const judgeCallsToday = (entries, ms) => countDay(entries.filter((e) => e && e.purpose === JUDGE_PURPOSE), ms);

// ---------- command line ----------
const USAGE = 'usage: judge-calibrate.mjs --rows <file.jsonl> [--verdicts <file.jsonl>] [--out <file.json>] [--label-sens <0-1> --label-spec <0-1>] [--run]   (dry run unless --run and JUDGE_CALIBRATE_RUN_OK=1)\n';
const unit = (s) => { const n = Number(s); return Number.isFinite(n) && n >= 0 && n <= 1 ? n : null; };

function parseArgs(argv) {
  const a = { run: false };
  const withValue = { '--rows': 'rows', '--verdicts': 'verdicts', '--out': 'out' };
  for (let i = 0; i < argv.length; i += 1) {
    const f = argv[i];
    if (f === '--run') a.run = true;
    else if (withValue[f] && argv[i + 1]) { i += 1; a[withValue[f]] = argv[i]; }
    else if ((f === '--label-sens' || f === '--label-spec') && argv[i + 1]) {
      i += 1;
      const v = unit(argv[i]);
      if (v === null) return { error: `${f} needs a number from 0 to 1` };
      a[f === '--label-sens' ? 'labelSens' : 'labelSpec'] = v;
    } else return { error: `unknown or incomplete flag ${String(f).slice(0, 40)}` };
  }
  return a.rows ? a : { error: 'missing --rows' };
}

const appendText = (file, text) => { mkdirSync(path.dirname(file), { recursive: true }); appendFileSync(file, text); };
const writeText = (file, text) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text); };

function dryReport(rows, verdictRows, used) {
  return [
    `rows: ${rows.length}`,
    `Cursor runs needed: ${cursorRunsNeeded(rows)} (cap ${LABEL_CAP})`,
    `judge calls needed: ${pendingRows(rows, verdictRows).length}, slot today: used ${used} of ${JUDGE_CALLS_PER_DAY} (ledger count of purpose ${JUDGE_PURPOSE} for today)`,
    'dry run: nothing written, no model called',
  ];
}

/**
 * Calls the judge for each row without a verdict. It reads the day count once and adds its own calls: a real runJudge also writes the ledger.
 * It stops before the call that would be the JUDGE_CALLS_PER_DAY-th of the day. Each answer is appended to the verdict file at once.
 * Returns { made, stopped: 'cap' | null }.
 */
async function judgeRows({ pending, used, runJudge, append, verdictFile, verdictRows, now }) {
  let count = used;
  let made = 0;
  for (const row of pending) {
    if (count + 1 > JUDGE_CALLS_PER_DAY) return { made, stopped: 'cap' };
    count += 1;
    made += 1;
    let served = null;
    const wrapped = async (prompt) => { const res = await runJudge(prompt); served = res?.servedModel ?? null; return res; };
    const res = await judgePair(row.pair, { runJudge: wrapped });
    if (res.error === 'cap') return { made, stopped: 'cap' }; // the shared headless cap: a stop, no row
    const base = { id: row.id, judgeVersion: JUDGE_VERSION, effort: JUDGE_EFFORT, at: new Date(now()).toISOString() };
    const verdictRow = res.ok
      ? { ...base, verdict: res.verdict, confidence: res.confidence, servedModel: served }
      : { ...base, verdict: null, error: res.error, servedModel: res.servedModel ?? served };
    append(verdictFile, `${JSON.stringify(verdictRow)}\n`);
    verdictRows.push(verdictRow);
  }
  return { made, stopped: null };
}

/**
 * deps: { out, err, env, now, readFile, runJudge, ledger, append, writeFile }. Returns the exit code: 0 ok, 2 usage or refusal, 3 day cap.
 * The default (no --run) is a dry run: no model call, nothing written.
 */
export async function main(argv, deps = {}) {
  const out = deps.out ?? ((s) => process.stdout.write(s));
  const err = deps.err ?? ((s) => process.stderr.write(s));
  const env = deps.env ?? process.env;
  const now = deps.now ?? Date.now;
  const a = parseArgs(argv);
  if (a.error) { err(`${a.error}\n${USAGE}`); return 2; }
  if (a.run && env.JUDGE_CALIBRATE_RUN_OK !== '1') { err('refused: a real run needs --run and JUDGE_CALIBRATE_RUN_OK=1\n'); return 2; }
  if (a.run && !a.verdicts) { err(`refused: a real run needs --verdicts <file> to keep each answer\n${USAGE}`); return 2; }
  const read = deps.readFile ?? ((f) => readFileSync(f, 'utf8'));
  let rows;
  let verdictRows = [];
  try {
    rows = parseJsonl(read(a.rows), 'rows');
    validateRows(rows);
    if (a.verdicts) verdictRows = readVerdicts(read, a.verdicts);
  } catch (e) {
    err(`${e.message}\n`);
    return 2;
  }
  const entries = (deps.ledger ?? (() => readHeadlessLedger(defaultHeadlessLedger(env)).entries))();
  const used = judgeCallsToday(entries, now());
  if (!a.run) { out(`${dryReport(rows, verdictRows, used).join('\n')}\n`); return 0; }

  const run = await judgeRows({
    pending: pendingRows(rows, verdictRows), used, runJudge: deps.runJudge ?? realRunJudge, append: deps.append ?? appendText,
    verdictFile: a.verdicts, verdictRows, now,
  });
  const joined = joinVerdicts(rows, verdictRows);
  const report = { generatedAt: new Date(now()).toISOString(), ...calibrate(joined.rows, { labelSens: a.labelSens, labelSpec: a.labelSpec, faults: joined.faults }) };
  const reportFile = a.out ?? `.claude/cache/e2e/${chicagoDay(now())}-re-judge-calibrate.json`;
  (deps.writeFile ?? writeText)(reportFile, `${JSON.stringify(report, null, 2)}\n`);
  out(`${[`judge calls made: ${run.made}`, `faults: ${joined.faults.length}`, `stopped: ${run.stopped ?? 'no'}`, `report: ${reportFile}`].join('\n')}\n`);
  return run.stopped === 'cap' ? 3 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).then((c) => { process.exitCode = c; });
