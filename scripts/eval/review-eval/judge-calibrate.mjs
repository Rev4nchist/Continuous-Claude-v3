// Judge calibration (re-judge-calibrate): TPR and TNR of the Opus judge against real-or-noise truth labels,
// per rubric, per reviewer family and per slice (seeded, real), with a cluster-bootstrap CI and a Rogan-Gladen prevalence correction.
//   calibration row: { id, family, rubric, slice: 'seeded' | 'real', truth: 'real' | 'noise', pair, pr? | cluster? }   (JSONL, --rows)
//   verdict row:     { id, verdict: 'real' | 'noise' | 'unclear' | null, judgeVersion, servedModel, effort, error? }    (JSONL, --verdicts)
// The default run is a dry run. A real run needs --run and JUDGE_CALIBRATE_RUN_OK=1. It calls only runJudge (through judgePair).
// It never labels: the labelling runs belong to label-two-family. Every outside call is a dependency, so a test injects fakes.
// Exit codes: 0 ok, 2 usage or refusal, 3 day cap.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withLock } from '../../github/lib/file-lock.mjs';
import { chicagoDay, countDay, defaultHeadlessLedger, readHeadlessLedger, runJudge as realRunJudge, servedMatches } from '../../lib/headless.mjs';
import { clusterBootstrap } from './bootstrap.mjs';
import { judgePair } from './judge.mjs';
import { BATCH_SIZE, FAMILIES, LABEL_CAP } from './label-two-family.mjs';
import { RUBRIC_NAMES } from './rubrics/rubric-lint.mjs';

export const MIN_LABELS = 60; // a cell under this is NOT-GATING (map: re-judge-calibrate)
export const MIN_CLUSTERS = 2; // one cluster gives no spread to resample
export const JUDGE_CALLS_PER_DAY = 6; // six judge calls a Chicago day (map.md lane section, capacity.md:53): the 7th is refused
export const JUDGE_PURPOSE = 'eval-judge';
export const JUDGE_VERSION = 'judge-v0-opus-5-5-high'; // judge.mjs judgePrompt (prompt v0), Opus 5.5, effort high
export const JUDGE_EFFORT = 'high'; // runJudge fixes it (headless.mjs); it does not report it back, so the run records the requested value
export const GATE_RUBRIC = 'false-positive'; // the only rubric with real-or-noise truth today; its rows feed the top-level n and byFamily
export const SLICES = Object.freeze(['seeded', 'real']);
const CI_SEED = 7;
const CI_ROUNDS = 1000;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..', '..');

const fail = (msg) => new Error(`judge-calibrate: ${msg}`);
const nonEmpty = (v) => typeof v === 'string' && v.trim() !== '';
const isScored = (r) => (r.verdict === 'real' || r.verdict === 'noise') && (r.truth === 'real' || r.truth === 'noise');
const uniq = (values) => [...new Set(values.filter((v) => v !== null && v !== undefined))].sort();
/** The served model as text, or null: a number, an object or an empty string is a missing model. */
const servedOf = (v) => (typeof v?.servedModel === 'string' && v.servedModel !== '' ? v.servedModel : null);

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

/**
 * The Rogan-Gladen corrected prevalence: (apparent + spec - 1) / (sens + spec - 1), clamped to [0, 1].
 * apparent is the rate of positive calls; sens and spec are those of the test that made the calls (here the judge).
 * Null for a missing input, or when sens + spec <= 1 (no divide by zero).
 */
export function rogenGladen(apparent, sens, spec) {
  if (!Number.isFinite(apparent) || !Number.isFinite(sens) || !Number.isFinite(spec)) return null;
  const denom = sens + spec - 1;
  if (!(denom > 0)) return null;
  return Math.min(1, Math.max(0, (apparent + spec - 1) / denom));
}

// ---------- cells ----------
/** The cluster of a row, with a kind prefix so a PR id and a row id never collide. */
function clusterKey(r) {
  if (r.cluster !== undefined && r.cluster !== null) return `cluster:${r.cluster}`;
  if (r.pr !== undefined && r.pr !== null) return `pr:${r.pr}`;
  return `id:${r.id}`;
}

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

/** The counts of a group of rows, and the reasons it does not gate. Rows with no scored verdict stay out of the counts. */
function measure(rows) {
  const scored = rows.filter(isScored);
  const c = confusion(scored);
  const r = rates(c);
  const n = c.tp + c.fn + c.tn + c.fp;
  const clusters = clustersOf(scored).length;
  const reasons = [];
  if (n < MIN_LABELS) reasons.push(`fewer than ${MIN_LABELS} labels (n=${n})`);
  if (n > 0 && clusters < MIN_CLUSTERS) reasons.push(`under ${MIN_CLUSTERS} clusters`);
  if (r.nPos === 0) reasons.push('no positives in slice');
  if (r.nNeg === 0) reasons.push('no negatives in slice');
  return { scored, c, r, n, clusters, reasons };
}

/** One cell: counts, TPR, TNR, CIs, coverage, correctedPrevalence and notGating with a reason. rows are every row of the group. */
function summarise(rows, { B = CI_ROUNDS } = {}) {
  const m = measure(rows);
  const { c, r } = m;
  const apparentRealRate = m.n > 0 ? (c.tp + c.fp) / m.n : null;
  const cellOut = {
    n: m.n, ...c, nPos: r.nPos, nNeg: r.nNeg, clusters: m.clusters, tpr: r.tpr, tnr: r.tnr,
    tprCI: ciOf(m.scored, 'tpr', B), tnrCI: ciOf(m.scored, 'tnr', B),
    apparentRealRate, correctedPrevalence: rogenGladen(apparentRealRate, r.tpr, r.tnr),
    coverage: {
      judged: m.n, unclear: rows.filter((x) => x.verdict === 'unclear').length,
      unjudged: rows.filter((x) => x.verdict === null || x.verdict === undefined).length, total: rows.length,
    },
  };
  if (r.nPos === 0) cellOut.tprReason = 'no positives in slice';
  if (r.nNeg === 0) cellOut.tnrReason = 'no negatives in slice';
  cellOut.notGating = m.reasons.length > 0;
  if (m.reasons.length > 0) cellOut.reason = m.reasons.join('; ');
  return cellOut;
}

/** The family entry cli-gate row 4 reads. A family that does not gate has tpr and tnr null (row 4 fails it); the measured rates stay in observed. */
function familyEntry(m) {
  const gating = m.reasons.length === 0;
  return {
    n: m.n, tpr: gating ? m.r.tpr : null, tnr: gating ? m.r.tnr : null, notGating: !gating,
    ...(gating ? {} : { reason: m.reasons.join('; ') }), observed: { tpr: m.r.tpr, tnr: m.r.tnr },
  };
}

function groupBy(rows, keyOf) {
  const by = new Map();
  for (const r of rows) {
    const k = keyOf(r);
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(r);
  }
  return [...by].sort(([a], [b]) => (a < b ? -1 : 1));
}

const summariseAll = (rows, keyOf, opts) => Object.fromEntries(groupBy(rows, keyOf).map(([k, g]) => [k, summarise(g, opts)]));

/** { n, byFamily } over the gate rubric: the shape cli-gate row 4 reads. n counts scored rows. */
function gateView(rows) {
  const gate = rows.filter((r) => r.rubric === GATE_RUBRIC);
  return { n: gate.filter(isScored).length, byFamily: Object.fromEntries(groupBy(gate, (r) => r.family).map(([f, g]) => [f, familyEntry(measure(g))])) };
}

/**
 * The report. rows are calibration rows with a joined verdict (joinVerdicts). opts: { faults, B }.
 * Top level n and byFamily read the gate rubric (false-positive) with both slices pooled: the names cli-gate row 4 reads.
 * gateViews has the same shape for the real slice only and the seeded slice only, so the report supports either answer to DP3.6.
 * correctedPrevalence is Rogan-Gladen of the judge's real-rate with the judge's own TPR and TNR on the same cell.
 */
export function calibrate(rows, opts = {}) {
  const judged = rows.filter((r) => r.verdict !== null && r.verdict !== undefined);
  return {
    ...gateView(rows),
    byFamilyDetail: summariseAll(rows.filter((r) => r.rubric === GATE_RUBRIC), (r) => r.family, opts),
    gateRubric: GATE_RUBRIC,
    gateViews: { pooled: gateView(rows), realOnly: gateView(rows.filter((r) => r.slice === 'real')), seededOnly: gateView(rows.filter((r) => r.slice === 'seeded')) },
    byRubric: summariseAll(rows, (r) => r.rubric, opts),
    bySlice: summariseAll(rows, (r) => r.slice, opts),
    cells: summariseAll(rows, (r) => `${r.rubric}/${r.family}/${r.slice}`, opts),
    unclear: rows.filter((r) => r.verdict === 'unclear').length,
    unjudged: rows.filter((r) => r.verdict === null || r.verdict === undefined).length,
    minLabels: MIN_LABELS,
    judgeVersion: uniq(judged.map((r) => r.judgeVersion)),
    servedModel: uniq(judged.map((r) => r.servedModel)),
    effort: uniq(judged.map((r) => r.effort)),
    faults: opts.faults ?? [],
  };
}

// ---------- input ----------
/** The last verdict row of each id wins. */
const latestById = (verdictRows) => {
  const byId = new Map();
  for (const v of verdictRows) if (v && v.id !== undefined) byId.set(String(v.id), v);
  return byId;
};

/** Joins verdict rows to calibration rows by id. A run whose served model is not Opus 5.5 is a fault and is not scored. */
export function joinVerdicts(rows, verdictRows) {
  const byId = latestById(verdictRows);
  const faults = [];
  const joined = rows.map((r) => {
    const v = byId.get(String(r.id));
    if (!v) return { ...r, verdict: null };
    const ran = (v.verdict !== null && v.verdict !== undefined) || v.error === 'served-model';
    const served = servedOf(v);
    if (ran && !servedMatches('opus', served)) {
      faults.push({ id: r.id, servedModel: served, reason: served ? 'served model is not Opus 5.5' : 'served model missing' });
      return { ...r, verdict: null };
    }
    return { ...r, verdict: v.verdict ?? null, judgeVersion: v.judgeVersion ?? null, servedModel: served, effort: v.effort ?? null };
  });
  return { rows: joined, faults };
}

/** JSONL text to { rows, skipped }. An error names the line number, never its content. lenient skips an unreadable line and counts it. */
function parseJsonl(text, what, { lenient = false } = {}) {
  const rows = [];
  let skipped = 0;
  String(text).split(/\r?\n/).forEach((line, i) => {
    if (line.trim() === '') return;
    try { rows.push(JSON.parse(line)); } catch {
      if (!lenient) throw fail(`${what} line ${i + 1} is not valid JSON`);
      skipped += 1;
    }
  });
  return { rows, skipped };
}

/**
 * The verdict file. A file that does not exist yet is an empty list (the first real run creates it).
 * An unreadable line (a write cut short by a crash) is skipped and counted: the row is judged again, and the run goes on.
 */
function readVerdicts(read, file) {
  let text;
  try { text = read(file); } catch (e) { if (e?.code === 'ENOENT') return { rows: [], skipped: 0 }; throw e; }
  return parseJsonl(text, 'verdicts', { lenient: true });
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
/** Extra Cursor labelling runs to bring the real slice to MIN_LABELS labels in each Cursor family (batches of BATCH_SIZE). Opus labels through the headless judge: it is no Cursor run (label-two-family.mjs). */
export function cursorRunsNeeded(rows) {
  return FAMILIES.filter((family) => family !== 'opus').reduce((sum, family) => {
    const have = rows.filter((r) => r.slice === 'real' && r.family === family).length;
    return sum + Math.ceil(Math.max(0, MIN_LABELS - have) / BATCH_SIZE);
  }, 0);
}

/**
 * Rows to judge: rows of the gate rubric with no verdict row, or a last verdict row that is not a verdict or whose served model is not Opus 5.5.
 * The judge prompt asks one question (is the engine finding a real defect), which is the false-positive question only: a row of another rubric stays unjudged.
 */
const pendingRows = (rows, verdictRows) => {
  const byId = latestById(verdictRows);
  const done = (v) => v && v.verdict !== null && v.verdict !== undefined && servedMatches('opus', servedOf(v));
  return rows.filter((r) => r.rubric === GATE_RUBRIC && !done(byId.get(String(r.id))));
};

/** "missed-bug 2, severity 1" for the rows of other rubrics, or '' when there are none. */
const unjudgedByRubric = (rows) => {
  const by = new Map();
  for (const r of rows) if (r.rubric !== GATE_RUBRIC) by.set(r.rubric, (by.get(r.rubric) ?? 0) + 1);
  return [...by].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, n]) => `${k} ${n}`).join(', ');
};

/** The eval-judge start rows of the Chicago day of ms. Other purposes and other days do not count. */
export const judgeCallsToday = (entries, ms) => countDay(entries.filter((e) => e && e.purpose === JUDGE_PURPOSE), ms);

// ---------- command line ----------
const USAGE = 'usage: judge-calibrate.mjs --rows <file.jsonl> [--verdicts <file.jsonl>] [--out <file.json>] [--run]   (dry run unless --run and JUDGE_CALIBRATE_RUN_OK=1)\n';

function parseArgs(argv) {
  const a = { run: false };
  const withValue = { '--rows': 'rows', '--verdicts': 'verdicts', '--out': 'out' };
  for (let i = 0; i < argv.length; i += 1) {
    const f = argv[i];
    if (f === '--run') a.run = true;
    else if (withValue[f]) {
      const v = argv[i + 1];
      if (v === undefined || String(v).startsWith('--')) return { error: `${f} needs a value` };
      i += 1;
      a[withValue[f]] = v;
    } else return { error: `unknown flag ${String(f).slice(0, 40)}` };
  }
  return a.rows ? a : { error: 'missing --rows' };
}

/** Appends text. A file that does not end in a newline gets one first, so a cut-short last line never joins the new row. */
export const appendText = (file, text) => {
  mkdirSync(path.dirname(file), { recursive: true });
  let prefix = '';
  try {
    const buf = readFileSync(file);
    if (buf.length > 0 && buf[buf.length - 1] !== 0x0a) prefix = '\n';
  } catch (e) { if (e?.code !== 'ENOENT') throw e; }
  appendFileSync(file, `${prefix}${text}`);
};
const writeText = (file, text) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text); };
const defaultLock = (file, fn) => { mkdirSync(path.dirname(file), { recursive: true }); return withLock(file, {}, fn); };

const pathKey = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);

/** { out } with the resolved report path, or { error }. --rows, --verdicts and --out must differ. --out must be a file under <repo>/.claude/cache/e2e. */
function checkPaths(a, root, defaultOut) {
  const e2e = path.join(root, '.claude', 'cache', 'e2e');
  const out = a.out ? path.resolve(root, a.out) : path.join(e2e, defaultOut);
  const named = [a.rows && path.resolve(a.rows), a.verdicts && path.resolve(a.verdicts), out].filter(Boolean).map(pathKey);
  if (new Set(named).size !== named.length) return { error: 'refused: --rows, --verdicts and --out must not be the same path' };
  const rel = path.relative(e2e, out);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return { error: 'refused: --out must be a file under .claude/cache/e2e' };
  return { out };
}

function dryReport(rows, verdictRows, used, skipped) {
  const other = rows.filter((r) => r.rubric !== GATE_RUBRIC).length;
  return [
    ...(other > 0 ? [`rows left unjudged, rubric is not ${GATE_RUBRIC}: ${other} (${unjudgedByRubric(rows)})`] : []),
    `rows: ${rows.length}`,
    ...(skipped > 0 ? [`verdict lines skipped: ${skipped}`] : []),
    `Cursor runs needed: ${cursorRunsNeeded(rows)} (cap ${LABEL_CAP})`,
    `judge calls needed: ${pendingRows(rows, verdictRows).length}, slot today: used ${used} of ${JUDGE_CALLS_PER_DAY} (ledger count of purpose ${JUDGE_PURPOSE} for today)`,
    'dry run: nothing written, no model called',
  ];
}

/**
 * Calls the judge for each row that is pending. It reads the day count once and adds its own calls: a real runJudge also writes the ledger.
 * It stops before the call that would pass JUDGE_CALLS_PER_DAY. A call that the shared headless cap refused ran nothing: it is not counted
 * and writes no row. Each answer is appended to the verdict file at once. Returns { made, stopped: 'cap' | null }.
 */
async function judgeRows({ pending, used, runJudge, append, verdictFile, verdictRows, now, recount }) {
  let count = used;
  let day = chicagoDay(now());
  let made = 0;
  for (const row of pending) {
    if (made > 0) { // a second run may have logged calls since: read the day count again under the lock; our own tally never goes down within one Chicago day
      const fresh = recount();
      if (typeof fresh !== 'number') return { made, stopped: 'lock' };
      const today = chicagoDay(now());
      count = today === day ? Math.max(count, fresh) : fresh; // past Chicago midnight the old day's tally is not the new day's count
      day = today;
    }
    if (count + 1 > JUDGE_CALLS_PER_DAY) return { made, stopped: 'cap' };
    let served = null;
    const wrapped = async (prompt) => { const res = await runJudge(prompt); served = servedOf(res); return res; };
    const res = await judgePair(row.pair, { runJudge: wrapped });
    if (res.error === 'cap') return { made, stopped: 'cap' };
    count += 1;
    made += 1;
    const base = { id: row.id, judgeVersion: JUDGE_VERSION, effort: JUDGE_EFFORT, at: new Date(now()).toISOString() };
    const verdictRow = res.ok
      ? { ...base, verdict: res.verdict, confidence: res.confidence, servedModel: served }
      : { ...base, verdict: null, error: res.error, servedModel: typeof res.servedModel === 'string' ? res.servedModel : served };
    append(verdictFile, `${JSON.stringify(verdictRow)}\n`);
    verdictRows.push(verdictRow);
  }
  return { made, stopped: null };
}

/**
 * deps: { out, err, env, now, readFile, runJudge, ledger, ledgerFile, withLock, append, writeFile, repoRoot }.
 * Returns the exit code: 0 ok, 2 usage or refusal, 3 day cap. The default (no --run) is a dry run: no model call, nothing written, no lock.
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
  const checked = checkPaths(a, deps.repoRoot ?? REPO_ROOT, `${chicagoDay(now())}-re-judge-calibrate.json`);
  if (checked.error) { err(`${checked.error}\n`); return 2; }
  const read = deps.readFile ?? ((f) => readFileSync(f, 'utf8'));
  let rows;
  let verdicts = { rows: [], skipped: 0 };
  try {
    rows = parseJsonl(read(a.rows), 'rows').rows;
    validateRows(rows);
    if (a.verdicts) verdicts = readVerdicts(read, a.verdicts);
  } catch (e) {
    err(`${e.message}\n`);
    return 2;
  }
  const verdictRows = verdicts.rows;
  const ledgerFile = deps.ledgerFile ?? defaultHeadlessLedger(env);
  const readEntries = deps.ledger ?? (() => readHeadlessLedger(ledgerFile).entries);
  const countToday = () => judgeCallsToday(readEntries(), now());
  if (!a.run) { out(`${dryReport(rows, verdictRows, countToday(), verdicts.skipped).join('\n')}\n`); return 0; }

  const recount = () => (deps.withLock ?? defaultLock)(ledgerFile, countToday); // the count is taken under the ledger lock, as reserveHeadless does
  const used = recount();
  if (typeof used !== 'number') { err('refused: the ledger lock is busy, try again\n'); return 2; }
  const run = await judgeRows({
    pending: pendingRows(rows, verdictRows), used, runJudge: deps.runJudge ?? realRunJudge, append: deps.append ?? appendText,
    verdictFile: a.verdicts, verdictRows, now, recount,
  });
  const joined = joinVerdicts(rows, verdictRows);
  const report = { generatedAt: new Date(now()).toISOString(), ...calibrate(joined.rows, { faults: joined.faults }) };
  (deps.writeFile ?? writeText)(checked.out, `${JSON.stringify(report, null, 2)}\n`);
  const lines = [`judge calls made: ${run.made}`, `faults: ${joined.faults.length}`, `stopped: ${run.stopped ?? 'no'}`, `report: ${checked.out}`];
  if (verdicts.skipped > 0) lines.push(`verdict lines skipped: ${verdicts.skipped}`);
  out(`${lines.join('\n')}\n`);
  return run.stopped === 'cap' ? 3 : run.stopped === 'lock' ? 2 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).then((c) => { process.exitCode = c; });
