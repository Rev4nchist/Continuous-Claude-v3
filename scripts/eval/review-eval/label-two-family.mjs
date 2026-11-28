// Two-family labels (re-label-two-family): a real-or-noise label for each finding from two model families, each blind to the other and to the source.
// Dev PRs only. The lane writes its own label file and never an escape row.
// Every outside call is a dependency: deps.append(file, text), deps.readLines(file), deps.ledger(), deps.judge(req), deps.runCursor(req), deps.now(), deps.setOf.
// The real versions are built by realDeps(). They are used only by `main --run` with LABEL_RUN_OK=1. No test touches them.
//   finding: { id, pr, file, line, text, hunk, source: 'cli-only' | 'engine-only' | 'both' }
//   label row: { findingId, by, verdict: 'real' | 'noise' | 'unclear', judgeVersion, labeledAt }
//   batch request: { family, batch: [{ findingId, prompt }] }. The answer is [{ findingId, verdict }].
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { agreementOf } from './agreement.mjs';
import { loadConfig } from './config.mjs';
import { setOf as realSetOf } from './dataset.mjs';

export const LABEL_SESSION = 'review-label';
export const LABEL_CAP = 25; // Cursor runs of this lane (Dave, seat session tap 2026-11-28 12:37 CST, full stage 2). 15 of the cap of 40 stay for the gate's label runs.
export const BATCH_SIZE = 10;
export const FAMILIES = Object.freeze(['opus', 'grok-4.7', 'composer-2.5']);
export const VERDICTS = Object.freeze(['real', 'noise', 'unclear']);
export const LABEL_VERSION = 'two-family-v4'; // v1: a 20-line file slice (50 percent unclear). v2: the whole PR diff hunk, clipped from the start (40 percent). v3: 30 diff lines each side of the finding line, title only (35 percent). v4: v3 plus the finding body, scrubbed of source marks.
const CUT_RADIUS = 30;
/** The Cursor models of this lane. Never auto, never a fast variant. */
// The Cursor CLI model ids (read from cursor-agent --list-models, 2026-11-28): there is no bare grok-4.7 id; the lane uses grok-4.7-high, as the review lane does.
const LABEL_MODELS = Object.freeze({ 'grok-4.7': 'grok-4.7-high', 'composer-2.5': 'composer-2.5' });
const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_LABEL_FILE = path.join(HERE, 'label-two-family.labels.jsonl');
const MAX_HUNK = 8000;
const BATCH_FILE = 'batch.md';
const FILE_PROMPT = `Read the file ${BATCH_FILE} in the current folder. It holds numbered items and the reply form. Answer as the file says, one line per item, with no other text.`;

const fail = (msg) => new Error(`label-two-family: ${msg}`);

// ---------- dev PRs only ----------
/** Throw unless the PR is a dev PR. setOf has the semantics of dataset.setOf. The text holds the set name, never the PR id. */
export function assertDevPr(pr, cfg, setOf = realSetOf, live = null) {
  const set = setOf(pr, cfg, live);
  if (set === 'dev') return;
  if (set === 'holdout' || set === 'reserve') throw fail(`refused: the PR is in the ${set} set; only dev PRs are labelled`);
  throw fail('refused: the PR set is not dev');
}

/** The live-PR facts for setOf: the merge time of the finding's PR and the dataset PRs that stay holdout (deps.holdoutPrs). */
export const liveOf = (finding, deps = {}) => ({ mergedAt: finding?.mergedAt, holdoutPrs: deps.holdoutPrs ?? [] });

// ---------- families and prompt ----------
/** The labellers of a finding. The engine runs on Grok 4.7, so an engine finding never goes to Grok. */
export function familiesFor(finding) {
  if (finding?.source === 'cli-only') return ['opus', 'grok-4.7'];
  if (finding?.source === 'engine-only' || finding?.source === 'both') return ['opus', 'composer-2.5'];
  throw fail(`unknown finding source ${JSON.stringify(finding?.source)}`);
}

/** Tool names in the finding text would show the source. They are replaced. */
// A name inside a path (.claude/hooks/x.ts, tools/cursor/a.mjs) is a path, not a tool name: it stays.
const scrub = (text) => String(text ?? '').replace(/(?<![\w./-])(coderabbit|code rabbit|cursor|grok|composer|opus|sonnet|claude)(?![\w/-])/gi, 'the reviewer');

/**
 * The hunk cut to CUT_RADIUS diff lines each side of the finding line (a new-file line number). The header stays.
 * Context and added lines carry a new-file number, removed lines carry none. A line outside the hunk takes the nearest numbered line.
 * A text with no "@@" header, or no numbered line, is returned whole.
 */
export function cutHunk(hunk, line, radius = CUT_RADIUS) {
  const text = String(hunk ?? '');
  const lines = text.split('\n');
  const at = lines.findIndex((l) => /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/.test(l));
  const want = Number(line);
  if (at < 0 || !Number.isFinite(want)) return text;
  let next = Number(/\+(\d+)/.exec(lines[at])[1]);
  const numbered = [];
  for (let i = at + 1; i < lines.length; i += 1) {
    if (lines[i].startsWith('-') || lines[i].startsWith('\\')) continue;
    numbered.push({ i, n: next });
    next += 1;
  }
  if (numbered.length === 0) return text;
  const centre = numbered.reduce((best, x) => (Math.abs(x.n - want) < Math.abs(best.n - want) ? x : best));
  const keep = lines.slice(at + 1).filter((_, k) => Math.abs(at + 1 + k - centre.i) <= radius);
  return [...lines.slice(0, at + 1), ...keep].join('\n');
}

const MAX_BODY = 1500;

/**
 * The finding body with its source marks removed, trimmed to MAX_BODY. Both forms (a CLI comment, an engine body) come out the same:
 * the title line, severity tags and lines, emoji, details blocks (suggestion, agent prompt), suggestion fences and sign-offs go.
 */
export function scrubBody(body) {
  const noBlocks = String(body ?? '').replace(/<details[\s\S]*?(?:<\/details>|$)/gi, '').replace(/```suggestion[\s\S]*?```/gi, '');
  const kept = [];
  for (const raw of noBlocks.split('\n')) {
    const line = raw.replace(/\p{Extended_Pictographic}️?/gu, '').replace(/^\s*#+\s*/, '').trim();
    if (/^[_\s|]*(?:(?:potential issue|refactor suggestion|nitpick|trivial|minor|major|critical)[_\s|]*)+$/i.test(line)) continue;
    if (/^severity\s*:/i.test(line) || /generated with|reviewed by|^[-—–]+\s*(reviewed|generated)/i.test(raw)) continue;
    kept.push(line);
  }
  const first = kept.findIndex((l) => l !== '');
  if (first >= 0 && (/^\*\*.*\*\*$/.test(kept[first]) || /^(critical|major|minor|nitpick)\s*:/i.test(kept[first]))) kept.splice(first, 1);
  return scrub(kept.join('\n').replace(/\*\*/g, '').replace(/\n{3,}/g, '\n\n').trim()).slice(0, MAX_BODY);
}

/** The blind prompt. Only file, line, text, body and hunk go in. The source and every other field stay out. */
export function buildPrompt(finding) {
  let radius = CUT_RADIUS;
  let hunk = cutHunk(finding.hunk, finding.line, radius);
  while (hunk.length > MAX_HUNK && radius > 0) { radius = Math.max(0, radius - 3); hunk = cutHunk(finding.hunk, finding.line, radius); } // shrink toward the finding line, never cut from the start
  hunk = hunk.slice(0, MAX_HUNK);
  const body = scrubBody(finding.body);
  return [
    'You label one code review finding. Judge it against the diff hunk only.',
    `File: ${finding.file}`,
    `Line: ${finding.line}`,
    `Finding: ${scrub(finding.text)}`,
    ...(body ? [`Details: ${body}`] : []),
    'Diff hunk:',
    hunk,
    'Is the finding a real defect in this code? Answer with one word: real (a true defect), noise (a false alarm or harmless), or unclear (you cannot tell).',
  ].join('\n');
}

// ---------- tie rule ----------
/** The verdict of two labels. CLI-only: real unless both say noise. Engine: real only when both say real; unclear is not noise. */
export function verdictOf(labels, source) {
  if (!Array.isArray(labels) || labels.length !== 2) throw fail('a verdict needs two labels');
  const [a, b] = labels.map((l) => l?.verdict);
  if (![a, b].every((v) => VERDICTS.includes(v))) throw fail('a label verdict is not real, noise or unclear');
  if (source === 'cli-only') return a === 'noise' && b === 'noise' ? 'noise' : 'real';
  if (source !== 'engine-only' && source !== 'both') throw fail(`unknown finding source ${JSON.stringify(source)}`);
  if (a === 'real' && b === 'real') return 'real';
  return a === 'unclear' || b === 'unclear' ? 'unclear' : 'noise';
}

// ---------- label file ----------
const nonEmpty = (v) => typeof v === 'string' && v.trim() !== '';

function checkRow(row) {
  if (!nonEmpty(row?.judgeVersion)) throw fail('a label row needs a non-empty judgeVersion');
  if (!nonEmpty(row.findingId)) throw fail('a label row needs a findingId');
  if (!FAMILIES.includes(row.by)) throw fail('a label row needs a known labeller in by');
  if (!VERDICTS.includes(row.verdict)) throw fail('a label row verdict is not real, noise or unclear');
  if (!nonEmpty(row.labeledAt)) throw fail('a label row needs labeledAt');
}

/** Append one row. Append-only. It never writes an escape file. */
export function writeLabel(file, row, deps) {
  if (/escape/i.test(String(file))) throw fail('refused: this lane never writes an escape file');
  checkRow(row);
  const { findingId, by, verdict, judgeVersion, labeledAt } = row;
  deps.append(file, `${JSON.stringify({ findingId, by, verdict, judgeVersion, labeledAt })}\n`);
}

/** Every row of the label file, in file order. */
export function readLabels(file, deps) {
  return deps.readLines(file);
}

/** The newest row per finding and labeller. By labeledAt; on a tie, or an unreadable time, the later line wins. */
export function newestLabels(rows) {
  const best = new Map();
  rows.forEach((r, i) => {
    const key = `${r.findingId}|${r.by}`;
    const t = Date.parse(r.labeledAt);
    const prev = best.get(key);
    if (!prev || !(t < prev.t)) best.set(key, { t, i, r });
  });
  return [...best.values()].sort((a, b) => a.i - b.i).map((x) => x.r);
}

// ---------- report ----------
/** { id: { by: verdict } } over the newest rows. */
function byFinding(rows) {
  const out = {};
  for (const r of newestLabels(rows)) (out[r.findingId] ??= {})[r.by] = r.verdict;
  return out;
}

function figures(ids, labelsOf) {
  const a = {};
  const b = {};
  for (const id of ids) {
    const other = labelsOf[id]['grok-4.7'] ?? labelsOf[id]['composer-2.5'];
    a[id] = labelsOf[id].opus;
    b[id] = other;
  }
  const g = agreementOf(a, b);
  return { n: g.n, agreement: g.raw, kappa: g.kappa };
}

/** { n, agreement, kappa, engine: { n, agreement, kappa } }. Only findings with an opus label and a second label count. */
export function report(rows, { judgeVersion } = {}) {
  const versions = [...new Set(rows.map((r) => r.judgeVersion))];
  if (judgeVersion === undefined && versions.length > 1) throw fail(`rows hold ${versions.length} judgeVersions: name the one to score`); // never mix two versions in one score
  const labelsOf = byFinding(judgeVersion === undefined ? rows : rows.filter((r) => r.judgeVersion === judgeVersion));
  const two = Object.keys(labelsOf).filter((id) => labelsOf[id].opus && (labelsOf[id]['grok-4.7'] || labelsOf[id]['composer-2.5']));
  const engine = two.filter((id) => labelsOf[id]['composer-2.5']);
  return { ...figures(two, labelsOf), engine: figures(engine, labelsOf) };
}

// ---------- run cap ----------
/** The number of ledger start lines of one session id. A line without an id counts on its own. */
export function labelRunsUsed(ledgerEntries, sessionId) {
  const ids = new Set();
  let anon = 0;
  for (const e of ledgerEntries) {
    if (e?.phase === 'start' && e.sessionId === sessionId) ids.add(e.id ?? `anon-${anon++}`);
  }
  return ids.size;
}

/** Throw when used has reached the cap. */
export function refuseAtCap(used, cap = LABEL_CAP) {
  if (used >= cap) throw fail(`run cap reached: ${used} of ${cap} Cursor runs used`);
}

// ---------- batches ----------
/** Groups of up to `size` findings that this family labels. One family per group. */
export function planBatches(findings, family, size = BATCH_SIZE) {
  if (!FAMILIES.includes(family)) throw fail(`unknown family ${JSON.stringify(family)}`);
  if (!Number.isInteger(size) || size < 1) throw fail('the batch size must be a whole number of 1 or more');
  const mine = findings.filter((f) => familiesFor(f).includes(family));
  const out = [];
  for (let i = 0; i < mine.length; i += size) out.push(mine.slice(i, i + size));
  return out;
}

// ---------- the run ----------
const goodAnswer = (a, ids) => a && ids.has(a.findingId) && VERDICTS.includes(a.verdict);

function saveAnswers(answers, ctx) {
  const ids = new Set(ctx.ids);
  for (const a of answers ?? []) {
    if (!goodAnswer(a, ids)) { ctx.state.skipped += 1; continue; }
    const row = { findingId: a.findingId, by: ctx.family, verdict: a.verdict, judgeVersion: ctx.deps.judgeVersion, labeledAt: new Date(ctx.deps.now()).toISOString() };
    writeLabel(ctx.file, row, ctx.deps);
    ctx.state.written += 1;
  }
}

/** True when the cap allows one more Cursor run. A refusal is the clean stop. */
function capAllows(deps) {
  try { refuseAtCap(labelRunsUsed(deps.ledger(), deps.sessionId ?? LABEL_SESSION), deps.cap ?? LABEL_CAP); return true; } catch (err) {
    if (/run cap/.test(String(err.message))) return false;
    throw err;
  }
}

async function labelBatch(family, batch, ctx) {
  const req = { family, batch: batch.map((f) => ({ findingId: f.id, prompt: buildPrompt(f) })) };
  const ids = req.batch.map((b) => b.findingId);
  if (family === 'opus') return saveAnswers(await ctx.deps.judge(req), { ...ctx, family, ids });
  const answers = await ctx.deps.runCursor(req);
  ctx.state.cursorRuns += 1;
  return saveAnswers(answers, { ...ctx, family, ids });
}

/**
 * Label every finding with every family of familiesFor. Resolves { written, skipped, cursorRuns, stopped: 'cap' | null }.
 * A holdout or reserve PR is refused before any call. The cap is read before each Cursor run; at the cap the run stops and keeps its rows.
 */
export async function runLabels({ findings, deps }) {
  // Fail closed: the dataset PRs stay holdout, so a run needs that list (an array, even an empty one) and the name of its source, before any call.
  if (!Array.isArray(deps.holdoutPrs) || !nonEmpty(deps.holdoutSource)) throw fail('refused: a run needs the holdout list read from the dataset (deps.holdoutPrs, an array) and its source (deps.holdoutSource)');
  for (const f of findings) assertDevPr(f.pr, deps.cfg, deps.setOf, liveOf(f, deps));
  if (!nonEmpty(deps.judgeVersion)) throw fail('a run needs a non-empty judgeVersion');
  const state = { written: 0, skipped: 0, cursorRuns: 0, stopped: null };
  const ctx = { deps, state, file: deps.labelFile ?? DEFAULT_LABEL_FILE };
  for (const family of FAMILIES) {
    for (const batch of planBatches(findings, family)) {
      if (family !== 'opus' && !capAllows(deps)) return { ...state, stopped: 'cap' };
      await labelBatch(family, batch, ctx);
    }
  }
  return state;
}

// ---------- batch prompt and answer (real runners) ----------
/** One prompt for a batch. Items are numbered; the finding ids stay out of the text. */
export function batchPrompt(batch) {
  const items = batch.map((b, i) => `Item ${i + 1}\n${b.prompt}`).join('\n\n---\n\n');
  return `${items}\n\nReply with one line per item in the form "<number>: <word>", where the word is real, noise or unclear. No other text.`;
}

/** [{ findingId, verdict }] from the reply text. The first line for an item wins. A line out of range or with another word is ignored. */
export function parseBatchAnswer(text, batch) {
  const seen = new Map();
  for (const line of String(text ?? '').split(/\r?\n/)) {
    // A line start, or an item glued to a preamble sentence with no line break ("...reply form.1: unclear"): the number then follows . ! or ?.
    const m = /^[\s>*_`#-]*(?:item\s*)?(\d+)\s*[:.)\-–—=]\s*\W*(real|noise|unclear)\b/i.exec(line) ?? /[.!?](\d+)\s*[:=]\s*\W*(real|noise|unclear)\b/i.exec(line);
    const at = m ? Number(m[1]) - 1 : -1;
    if (m && at >= 0 && at < batch.length && !seen.has(at)) seen.set(at, m[2].toLowerCase());
  }
  if (seen.size === 0) return bareAnswer(text, batch);
  return [...seen].map(([at, verdict]) => ({ findingId: batch[at].findingId, verdict }));
}

/** A reply of bare verdict words, one per line, no numbers (Composer did this twice in v4). Read by position, and only when the count equals the batch size. */
function bareAnswer(text, batch) {
  const words = String(text ?? '').split(/\r?\n/).map((l) => /^[\s>*_`#-]*(real|noise|unclear)\W*$/i.exec(l)?.[1]?.toLowerCase()).filter(Boolean);
  const lines = String(text ?? '').split(/\r?\n/).filter((l) => l.trim() !== '');
  if (words.length !== batch.length || lines.length !== batch.length) return [];
  return words.map((verdict, at) => ({ findingId: batch[at].findingId, verdict }));
}

/** The Cursor model of a lane family. Never auto, never a fast variant, nothing outside the lane list. */
export function labelModelFor(family) {
  if (/fast|auto/i.test(String(family))) throw fail(`model ${JSON.stringify(family)} is refused: never auto, never fast`);
  if (!Object.hasOwn(LABEL_MODELS, family)) throw fail(`family ${JSON.stringify(family)} has no Cursor model in this lane`);
  return LABEL_MODELS[family];
}

// ---------- real dependencies (never used by a test) ----------
/** The Opus judge: Opus at effort high through lib/headless.mjs runJudge (it checks the served model). */
export function makeOpusJudge({ timeoutMs = 300_000, headless, rawLog } = {}) {
  return async ({ batch }) => {
    const { runJudge } = headless ?? await import('../../lib/headless.mjs');
    const res = await runJudge(batchPrompt(batch), { timeoutMs });
    if (!res.ok) throw fail(`the opus judge failed: ${res.reason ?? res.error ?? 'unknown'}`);
    rawLog?.({ family: 'opus', at: Date.now(), reply: String(res.result ?? '') });
    return parseBatchAnswer(res.result, batch);
  };
}

function resultText(stdout, cursor) {
  const line = cursor.resultFromStream(stdout);
  try { return line ? String(JSON.parse(line).result ?? '') : ''; } catch { return ''; }
}

/** The Cursor runner, composed from the exports of cursor-review.mjs. One reserved run per batch, under the lane's own session id. */
export function makeCursorRunner({ env = process.env, ledgerPath, timeoutMs = 1_200_000, sessionId = LABEL_SESSION, cursor, rawLog } = {}) {
  return async ({ family, batch }) => {
    const c = cursor ?? await import('../../github/cursor-review.mjs');
    const model = labelModelFor(family);
    const prompt = FILE_PROMPT; // the batch itself goes in batch.md in the run folder, so the command line stays short
    const agent = c.resolveAgent({ env });
    if (agent.error) throw fail(agent.error);
    const file = ledgerPath ?? c.defaultLedgerPath(env);
    const ref = `label-${family}-${Date.now()}`;
    const reserved = c.reserveRun(file, { ref, model, band: null, sessionId, repo: null, purpose: 'eval' });
    if (!reserved.ok) throw fail(`the Cursor ledger refused the run: ${reserved.reason}`);
    const cwd = mkdtempSync(path.join(os.tmpdir(), 'label-run-'));
    let run;
    try {
      writeFileSync(path.join(cwd, BATCH_FILE), batchPrompt(batch));
      const args = [...(agent.prefixArgs ?? []), '-p', '--mode', 'ask', '--trust', '--output-format', 'stream-json', '--model', model, prompt];
      run = await c.runAgent({ command: agent.cmd, args, cwd, timeoutMs, env: c.buildAgentEnv(env) });
    } finally { try { rmSync(cwd, { recursive: true, force: true, maxRetries: 3 }); } catch { /* left for the OS */ } }
    const ok = run.status === 0 && !run.timedOut && !run.error;
    c.finishRun(file, reserved.id, { ref, model, sessionId, exit: ok ? 0 : 1, timedOut: Boolean(run.timedOut), durationMs: run.durationMs ?? null, ...(run.notStarted ? { notStarted: true } : {}) });
    if (!ok) throw fail(`the Cursor run failed: ${run.error ?? `status ${run.status}`}`);
    const reply = resultText(run.stdout, c);
    rawLog?.({ family, at: Date.now(), reply });
    return parseBatchAnswer(reply, batch);
  };
}

const appendText = (file, text) => { mkdirSync(path.dirname(file), { recursive: true }); appendFileSync(file, text); };
const readJsonl = (file) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l)) : []);

/** The real deps for a run. Opus judge, Cursor runner, the real ledger and the real label file. */
export async function realDeps(env = process.env) {
  const c = await import('../../github/cursor-review.mjs');
  const ledgerPath = c.defaultLedgerPath(env);
  const rawFile = path.join(path.dirname(ledgerPath), 'review-label-raw.jsonl'); // the raw reply of every batch, so a missing row can be read later
  const rawLog = (entry) => appendText(rawFile, `${JSON.stringify(entry)}\n`);
  return {
    cfg: loadConfig(), sessionId: LABEL_SESSION, judgeVersion: LABEL_VERSION, now: Date.now, append: appendText, readLines: readJsonl,
    ledger: () => c.readLedger(ledgerPath).entries, judge: makeOpusJudge({ rawLog }), runCursor: makeCursorRunner({ env, ledgerPath, cursor: c, rawLog }),
  };
}

// ---------- command line ----------
const USAGE = 'usage: label-two-family.mjs --findings <file.json> [--label-file <file>] [--run]   (dry run unless --run and LABEL_RUN_OK=1)\n';

function parseArgs(argv) {
  const a = { run: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--run') a.run = true;
    else if (argv[i] === '--findings' && argv[i + 1]) { i += 1; a.findings = argv[i]; }
    else if (argv[i] === '--label-file' && argv[i + 1]) { i += 1; a.labelFile = argv[i]; }
    else if (argv[i] === '--dataset' && argv[i + 1]) { i += 1; a.dataset = argv[i]; }
    else return { error: `unknown or incomplete flag ${argv[i]}` };
  }
  return a.findings ? a : { error: 'missing --findings' };
}

/** The dataset PRs (they stay holdout). From deps.holdoutPrs, else the --dataset file ({ prs: [{ pr }] }). A real run without either is refused: fail closed. */
function datasetPrs(a, deps, read) {
  if (Array.isArray(deps.holdoutPrs)) return deps.holdoutPrs;
  if (!a.dataset) {
    if (a.run) throw fail('refused: a real run needs --dataset <file> so the dataset PRs stay holdout');
    return [];
  }
  const ds = JSON.parse(read(a.dataset));
  if (!Array.isArray(ds?.prs)) throw fail('refused: the dataset file has no prs list');
  return ds.prs.map((p) => p?.pr);
}

function dryReport(findings) {
  const out = [`findings: ${findings.length}`];
  for (const family of FAMILIES) {
    const b = planBatches(findings, family);
    out.push(`${family}: ${b.reduce((s, x) => s + x.length, 0)} findings in ${b.length} batch(es)`);
  }
  const runs = FAMILIES.filter((f) => f !== 'opus').reduce((s, f) => s + planBatches(findings, f).length, 0);
  out.push(`Cursor runs needed: ${runs} (cap ${LABEL_CAP})`, 'dry run: nothing written, no model called');
  return out;
}

/** deps: { out, err, env, readFile, cfg, realDeps, ...runLabels deps }. Dry run unless --run and LABEL_RUN_OK=1. Returns the exit code: 0 ok, 2 usage or refusal, 3 cap. */
export async function main(argv, deps = {}) {
  const out = deps.out ?? ((s) => process.stdout.write(s));
  const err = deps.err ?? ((s) => process.stderr.write(s));
  const env = deps.env ?? process.env;
  const a = parseArgs(argv);
  if (a.error) { err(`${a.error}\n${USAGE}`); return 2; }
  const read = deps.readFile ?? ((f) => readFileSync(f, 'utf8'));
  const findings = JSON.parse(read(a.findings));
  try {
    const held = datasetPrs(a, deps, read);
    for (const f of findings) assertDevPr(f.pr, deps.cfg ?? loadConfig(), deps.setOf, liveOf(f, { holdoutPrs: held }));
    if (!a.run) { out(`${dryReport(findings).join('\n')}\n`); return 0; }
    if (env.LABEL_RUN_OK !== '1') { err('refused: a real run needs --run and LABEL_RUN_OK=1\n'); return 2; }
    const real = await (deps.realDeps ?? realDeps)(env);
    const res = await runLabels({ findings, deps: { ...real, holdoutPrs: held, holdoutSource: a.dataset ?? 'injected deps', ...(a.labelFile ? { labelFile: a.labelFile } : {}) } });
    out(`written ${res.written}, skipped ${res.skipped}, Cursor runs ${res.cursorRuns}, stopped ${res.stopped ?? 'no'}\n`);
    return res.stopped === 'cap' ? 3 : 0;
  } catch (e) { err(`${e.message}\n`); return 2; }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).then((c) => { process.exitCode = c; });
