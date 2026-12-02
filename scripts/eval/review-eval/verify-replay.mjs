// The false-refute replay of the verifier (lane re-verifier-replay, map D2): feed verify.mjs the CodeRabbit text of the dev-split
// real Majors, with no engine run, and count refuted, uncertain, policy-tagged and confirmed.
//
// Contract:
//   pickCandidates(findings, cfg) -> the real Majors of dev PRs. A holdout, reserve or unknown PR never enters.
//   assertDevPr(pr, cfg) throws { code: 'NOT_DEV' } unless pr is an integer that setOf(pr, cfg) calls 'dev'. The message holds no PR id.
//   runReplay({ findings, cfg, deps }) -> { counts, runs, rows, refuted, notes, reopenVerifier, doneWhenMet }.
// deps (all required; a missing one is a TypeError, so the replay never falls back to a live backend, ledger or fetch):
//   textOf(f)            -> the CodeRabbit text of the finding (the caller strips outcome leaks).
//   treeFor(f)           -> { reviewDir, sha40 }: the PR tree. sha40 must equal f.sha40, the commit the comment was made on.
//   reserve(f)           -> void. Logs one run and checks the cap. A throw with code CAP stops the replay: the rest is not run.
//   call(prompt, f)      -> { text, exitCode, stream }. The caller binds the backend, model and timeout. stream is the raw stream-json.
//   saveStream(f, stream)-> the path of the saved stream, or null when none can be saved.
//   audit({ streamPath, runId, pr, head, round }) -> { patch }. patch.void true means a void run (read-audit.mjs auditReplay).
// A run counts only when it has a verdict, a saved stream and an audit that is not void. Else it is a failed run and no count.
// This file starts no process, reads no ledger and writes no file. The caller wires the real deps.
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { run as cursorRun } from '../../github/local-review/backends/cursor.mjs';
import { verifyFindings } from '../../github/local-review/verify.mjs';
import { MODEL_ALLOWLIST, DEFAULT_REPO, buildAgentEnv, finishRun, parseReviewOutput, prepareReview, reserveRun, resolveAgent, runAgent } from '../../github/cursor-review.mjs';
import { stripBody } from './adjudicate-cr.mjs';
import { budgetFromFile, evalSessionFor } from './budget.mjs';
import { setOf, splitSets } from './dataset.mjs';
import { defaultGh, ghList } from './github.mjs';
import { auditReplay } from './read-audit.mjs';

const DEP_NAMES = ['textOf', 'treeFor', 'reserve', 'call', 'saveStream', 'audit'];

export function assertDevPr(pr, cfg) {
  if (!Number.isInteger(pr) || setOf(pr, cfg) !== 'dev') {
    throw Object.assign(new Error('verify-replay: a finding is not in the dev set'), { code: 'NOT_DEV' });
  }
}

/** The real Majors of dev PRs. splitSets().dev is the only list that leaves out holdout and reserve. */
export function pickCandidates(findings, cfg) {
  return splitSets(findings, cfg).dev;
}

const firstLine = (text) => String(text).trim().split(/\r?\n/)[0].slice(0, 200);

function candidateOf(f, text) {
  return { id: f.key, file: f.path, startLine: f.startLine, endLine: f.endLine, severity: String(f.severity).toLowerCase(), category: 'replay', title: firstLine(text), body: text };
}

const row = (f, counted, reason, extra = {}) => ({ key: f.key, counted, ...(reason ? { reason } : {}), ...extra });

const VERDICT_KEY = /\{\s*"verdict"\s*:/g;

/**
 * The answer from its last verdict object to the end. The cursor backend gives all assistant text glued together (narration, then the
 * object), and verify.mjs parseVerdict reads narration before the object as UNCERTAIN (placement). With no object the whole text stays.
 * A closing fence after the object is cut off: verify-v2 asks for the verdict in a fenced block, and the fence is not part of the object.
 */
export function lastVerdictObject(text) {
  const s = String(text ?? '');
  let at = -1;
  for (const m of s.matchAll(VERDICT_KEY)) at = m.index;
  return at < 0 ? s : s.slice(at).replace(/\s*```\s*$/, '');
}

function classify(v) {
  if (v.policy) return 'policy';
  if (v.verdict === 'REFUTED') return 'refuted';
  if (v.verdict === 'CONFIRMED') return 'confirmed';
  return 'uncertain';
}

/**
 * A failed call still ran the model, so its raw stream is kept and audited (a read outside the tree must show). It never counts.
 * The stream is saved as <key>.failed.stream.jsonl.gz, and the audit gets runOk:false (the run did not report success, so a stream with
 * no result event is no void rule). Returns { streamPath } for the row, or {} when the call gave no stream or none could be saved.
 */
async function keepFailedStream(f, deps, captured) {
  if (!captured?.stream) return {};
  const streamPath = await deps.saveStream(f, captured.stream, { failed: true });
  if (!streamPath) return {};
  await deps.audit({ streamPath, runId: f.key, pr: f.pr, head: f.sha40, round: f.round, runOk: false });
  return { streamPath };
}

/** The file name of a failed run's stream (see keepFailedStream and saveStream). A re-audit refuses it. */
const FAILED_STREAM = /\.failed(\.\d+)?\.stream\.jsonl\.gz$/;

/** One finding. Returns its row and, for a counted run, the verify row. */
async function runOne(f, deps) {
  const text = await deps.textOf(f);
  if (typeof text !== 'string' || text.trim() === '') return { row: row(f, false, 'no-text') };
  const tree = await deps.treeFor(f);
  try { return await runInTree(f, deps, tree, text); } finally { try { tree?.cleanup?.(); } catch { /* best effort */ } }
}

async function runInTree(f, deps, tree, text) {
  if (!tree || tree.sha40 !== f.sha40) return { row: row(f, false, 'wrong-sha') };
  await deps.reserve(f);
  let captured = null;
  const call = async (prompt, finding) => {
    captured = await deps.call(prompt, finding);
    return { text: captured?.text, exitCode: captured?.exitCode };
  };
  const candidate = candidateOf(f, text);
  const out = await verifyFindings([candidate], { call, reviewDir: tree.reviewDir });
  const v = out.verify[0];
  if (!v || v.unverified) return { row: row(f, false, 'unverified', await keepFailedStream(f, deps, captured)) };
  const streamPath = captured?.stream ? await deps.saveStream(f, captured.stream) : null;
  if (!streamPath) return { row: row(f, false, 'no-stream') };
  const { patch } = await deps.audit({ streamPath, runId: f.key, pr: f.pr, head: f.sha40, round: f.round });
  if (patch?.void) return { row: row(f, false, patch.reason ?? 'read-audit: void') };
  // The same answer parsed again from its last verdict object, with the same location check. No second model call.
  const model = (await verifyFindings([candidate], { call: async () => ({ text: lastVerdictObject(captured?.text), exitCode: 0 }), reviewDir: tree.reviewDir })).verify[0];
  const extra = { verdict: v.verdict, ...(v.policy ? { policy: true } : {}), ...(v.refutedAt ? { refutedAt: v.refutedAt } : {}), modelVerdict: model.verdict, ...(model.policy ? { modelPolicy: true } : {}), ...(model.refutedAt ? { modelRefutedAt: model.refutedAt } : {}) };
  return { row: row(f, true, null, extra), v, mv: model };
}

const REASON_FIELD = { 'no-text': 'noText', 'wrong-sha': 'wrongSha', unverified: 'unverified', 'no-stream': 'noStream', 'not-run': 'notRun' };

function report(rows, verifies, modelVerifies = []) {
  const counts = { confirmed: 0, refuted: 0, uncertain: 0, policy: 0 };
  const modelCounts = { confirmed: 0, refuted: 0, uncertain: 0, policy: 0 };
  const runs = { counted: 0, void: 0, noStream: 0, noText: 0, wrongSha: 0, unverified: 0, notRun: 0 };
  for (const r of rows) {
    if (r.counted) runs.counted += 1;
    else if (REASON_FIELD[r.reason]) runs[REASON_FIELD[r.reason]] += 1;
    else runs.void += 1;
  }
  for (const v of verifies) counts[classify(v)] += 1;
  for (const v of modelVerifies) modelCounts[classify(v)] += 1;
  const refuted = rows.filter((r) => r.counted && r.verdict === 'REFUTED' && !r.policy).map((r) => ({ key: r.key, refutedAt: r.refutedAt }));
  const modelRefuted = rows.filter((r) => r.counted && r.modelVerdict === 'REFUTED' && !r.modelPolicy).map((r) => ({ key: r.key, refutedAt: r.modelRefutedAt }));
  const notes = [];
  if (modelVerifies.length > 0 && JSON.stringify(counts) !== JSON.stringify(modelCounts)) notes.push('Diagnostic: the production parse (verify.mjs, the result) and the model verdict (last verdict object) differ: the answer has text before the verdict object (reason placement).');
  if (modelRefuted.length > 0 && refuted.length === 0) notes.push(`Diagnostic: the model refuted ${modelRefuted.length} findings that the production parse kept as UNCERTAIN.`);
  if (runs.noStream > 0) notes.push(`${runs.noStream} runs do not count: no raw stream could be saved.`);
  if (runs.void > 0) notes.push(`${runs.void} runs are void and do not count (read-audit).`);
  if (runs.wrongSha > 0) notes.push(`${runs.wrongSha} runs skipped: the tree was not the commit of the comment.`);
  if (runs.notRun > 0) notes.push(`${runs.notRun} findings not run: the cap stopped the replay.`);
  const reopenVerifier = counts.refuted > 0;
  const doneWhenMet = rows.length > 0 && rows.every((r) => r.counted) && !reopenVerifier;
  return { counts, modelCounts, runs, rows, refuted, modelRefuted, notes, reopenVerifier, doneWhenMet };
}

export async function runReplay({ findings, cfg, deps } = {}) {
  for (const name of DEP_NAMES) {
    if (typeof deps?.[name] !== 'function') throw new TypeError(`verify-replay: dep ${name} is required (no live fallback)`);
  }
  if (!Array.isArray(findings)) throw new TypeError('verify-replay: findings must be an array');
  for (const f of findings) assertDevPr(f?.pr, cfg);
  const rows = [];
  const verifies = [];
  const modelVerifies = [];
  let stopped = false;
  for (const f of findings) {
    if (stopped) { rows.push(row(f, false, 'not-run')); continue; }
    try {
      const r = await runOne(f, deps);
      rows.push(r.row);
      if (r.v) verifies.push(r.v);
      if (r.mv) modelVerifies.push(r.mv);
    } catch (err) {
      if (err?.code !== 'CAP') throw err;
      stopped = true;
      rows.push(row(f, false, 'not-run'));
    }
  }
  return report(rows, verifies, modelVerifies);
}

// ---------- the real deps ----------
// buildRealDeps wires the six deps to the real places: gh for the text, prepareReview for the tree, the P4 ledger, the cursor backend,
// a gzip file for the raw stream and read-audit. Every I/O part sits in `io`, so a test passes fakes. No path has a default under the
// home folder: the caller names the ledger, the audit state file and the stream folder.

const CR_LOGIN = /coderabbit/i;
const MAJOR_WORD = /\bmajor\b|\bcritical\b/i;
const TEXT_LIMIT = 8000;
const lc = (s) => String(s ?? '').toLowerCase();
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const safeName = (s) => String(s).replace(/[^A-Za-z0-9._-]/g, '_');
const isCr = (u) => CR_LOGIN.test(u?.login ?? '');

/** The CodeRabbit text of a finding, without hidden bot text, the fix marker and picture tags. null when nothing is left. */
function cleanText(raw) {
  const text = stripBody(String(raw ?? '')).text.replace(/<picture>[\s\S]*?<\/picture>/gi, '').trim().slice(0, TEXT_LIMIT);
  return text === '' ? null : text;
}

/** Every <details> block of a text, nested ones too, as { start, end }. */
function detailsBlocks(text) {
  const out = [];
  const stack = [];
  for (const m of text.matchAll(/<details>|<\/details>/g)) {
    if (m[0] === '<details>') stack.push(m.index);
    else if (stack.length > 0) out.push({ start: stack.pop(), end: m.index + m[0].length });
  }
  return out;
}

/**
 * The outside-diff item of a CodeRabbit review body for one file: the smallest <details> block that holds `file:line` in backticks.
 * The body is a quote ("> " lines). null when no block or more than one block names the file: it never guesses between two items.
 */
export function outsideDiffItem(reviewBody, file) {
  const text = String(reviewBody ?? '').split(/\r?\n/).map((l) => l.replace(/^>\s?/, '')).join('\n');
  const named = new RegExp(`\`${escapeRe(file)}:\\d+`);
  const hits = detailsBlocks(text).filter((b) => named.test(text.slice(b.start, b.end)));
  const smallest = hits.filter((b) => !hits.some((o) => o !== b && o.start >= b.start && o.end <= b.end));
  return smallest.length === 1 ? text.slice(smallest[0].start, smallest[0].end) : null;
}

const NEEDED = ['cfg', 'root', 'outDir', 'ledgerPath', 'statePath'];

function defaultIo() {
  const git = (root, args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  return {
    gh: defaultGh,
    fetchCommit: (root, pr, sha) => {
      try { git(root, ['cat-file', '-e', `${sha}^{commit}`]); } catch { git(root, ['fetch', '--quiet', 'fork', `pull/${pr}/head`]); }
    },
    prepareReview,
    budgetFromFile,
    reserveRun,
    finishRun,
    resolveAgent,
    buildEnv: (env) => { const e = buildAgentEnv(env); delete e.CLAUDE_CODE_MESSAGING_TOKEN; return e; },
    runAgent,
    backend: cursorRun,
    auditReplay,
    runGit: (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, maxBuffer: 256 * 1024 * 1024 }),
  };
}

/**
 * The six deps of runReplay. opts: { cfg, root, outDir, ledgerPath, statePath, repo, model, timeoutMs, env, io }. The ledger scope is P4.
 * The model must be in MODEL_ALLOWLIST (Grok 4.7): Auto, -fast and haiku never run. reserve throws code CAP when the P4 budget or the
 * weekly cap says no. A run that exits non-zero, times out or names another model is a failed call, never a verdict.
 */
export function buildRealDeps(opts = {}) {
  for (const name of NEEDED) if (opts[name] === undefined || opts[name] === null || opts[name] === '') throw new TypeError(`verify-replay: option ${name} is required (no default under the home folder)`);
  const { cfg, root, outDir, ledgerPath, statePath, repo = DEFAULT_REPO, model = 'grok-4.7-high', timeoutMs = 600_000, env = process.env } = opts;
  if (!MODEL_ALLOWLIST.has(model)) throw new TypeError(`verify-replay: model ${JSON.stringify(model)} is not allowed (Grok 4.7 only)`);
  const io = { ...defaultIo(), ...opts.io };
  const st = { reviewDir: null, runId: null, ref: null };
  const sessionId = evalSessionFor('P4');

  const listOf = async (route) => ghList(io.gh, `repos/${repo}/${route}`);

  async function textOf(f) {
    const commentId = f.resolvedBy === 'comment' ? Number(String(f.key).split(':')[1]) : null;
    if (Number.isInteger(commentId)) return cleanText((await io.gh(['api', `repos/${repo}/pulls/comments/${commentId}`]))?.body);
    if (f.source === 'review_body_outside_diff') {
      const reviews = (await listOf(`pulls/${f.pr}/reviews`)).filter((r) => isCr(r.user) && lc(r.commit_id) === lc(f.sha40));
      const item = outsideDiffItem(reviews.map((r) => r.body ?? '').join('\n'), f.path);
      return item === null ? null : cleanText(item);
    }
    const found = (await listOf(`pulls/${f.pr}/comments`)).filter((c) => isCr(c.user) && lc(c.original_commit_id ?? c.commit_id) === lc(f.sha40) && c.path === f.path && MAJOR_WORD.test(c.body ?? ''));
    return found.length === 1 ? cleanText(found[0].body) : null;
  }

  async function treeFor(f) {
    await io.fetchCommit(root, f.pr, f.sha40);
    const prep = await io.prepareReview({ root, input: { range: `${f.sha40}^..${f.sha40}` } });
    st.reviewDir = prep.dir;
    return { reviewDir: prep.dir, sha40: prep.head, cleanup: prep.cleanup };
  }

  function reserve(f) {
    const budget = io.budgetFromFile(ledgerPath, cfg, { kind: 'eval', need: 1, scope: 'P4' });
    if (!budget.ok) throw Object.assign(new Error(`verify-replay: budget says no (${budget.reason})`), { code: 'CAP' });
    st.ref = `replay-${f.key}`;
    const got = io.reserveRun(ledgerPath, { ref: st.ref, model, band: null, sessionId, repo, purpose: 'eval' });
    if (!got.ok) throw Object.assign(new Error(`verify-replay: ledger says no (${got.reason})`), { code: 'CAP' });
    st.runId = got.id;
  }

  async function call(prompt) {
    const agent = io.resolveAgent();
    if (!agent || agent.error) throw new Error(agent?.error ?? 'verify-replay: no cursor-agent');
    const base = { ref: st.ref, model, band: null, sessionId, repo, purpose: 'eval' };
    let res;
    try {
      res = await io.backend({ reviewDir: st.reviewDir, model, timeoutMs }, { agent, env: io.buildEnv(env), promptArgv: [prompt], runAgent: io.runAgent });
    } catch (err) {
      io.finishRun(ledgerPath, st.runId, { ...base, exit: 1, timedOut: false, error: String(err?.message ?? err).slice(0, 300) });
      throw err;
    }
    const run = res.run ?? {};
    const ok = run.status === 0 && !run.timedOut && !res.parsed?.modelMismatch;
    io.finishRun(ledgerPath, st.runId, { ...base, durationMs: run.durationMs ?? null, exit: ok ? 0 : (run.status || 1), timedOut: Boolean(run.timedOut), modelVerified: res.parsed?.modelVerified ?? false, usage: res.parsed?.usage ?? null });
    return { text: res.parsed?.text ?? '', exitCode: ok ? 0 : (run.status || 1), stream: run.stdout ?? '' };
  }

  async function saveStream(f, stream, { failed = false } = {}) {
    if (typeof stream !== 'string' || stream === '') return null;
    mkdirSync(outDir, { recursive: true });
    const data = gzipSync(Buffer.from(stream, 'utf8'));
    // A second run of one finding gets its own file (<key>.2.stream.jsonl.gz, ...): 'wx' never overwrites a saved stream.
    // The stream of a failed run has .failed. in its name, and a re-audit refuses it.
    for (let n = 1; n <= 1000; n += 1) {
      const file = path.join(outDir, `${safeName(f.key)}${failed ? '.failed' : ''}${n === 1 ? '' : `.${n}`}.stream.jsonl.gz`);
      try { writeFileSync(file, data, { flag: 'wx' }); return file; } catch (err) { if (err?.code !== 'EEXIST') throw err; }
    }
    throw new Error(`verify-replay: no free file name for the stream of ${safeName(f.key)}`);
  }

  // read-audit needs a git function and the head: with no head list it has no glob-parent-name exemption and voids a clean run.
  const git = (args) => {
    const r = io.runGit('git', ['-C', root, ...args]);
    return { status: r.status, stdout: r.stdout };
  };

  function audit({ streamPath, runId, pr, head, round, runOk }) {
    return io.auditReplay({ kind: 'cursor-review', streamPath, runId: st.runId ?? runId, head, pr, round, statePath, git, ...(runOk === false ? { runOk: false } : {}) });
  }

  return { textOf, treeFor, reserve, call, saveStream, audit };
}

const readGz = (file) => gunzipSync(readFileSync(file)).toString('utf8');

/**
 * Audits a saved stream again through the replay's own audit step and counts its answer when the audit passes (no new run, no spend).
 * Returns { row, v?, reaudit: true, greenSha, runId, key }. v is set only for a counted row. deps needs textOf, treeFor and audit;
 * deps.readStream (default: gunzip the file) reads the saved stream. The answer is the result text of the stream.
 * The stream must name the allowed model (default grok-4.7-high, MODEL_ALLOWLIST only). Another model, or none named, is 'model-unverified'.
 */
export async function reauditSaved({ finding: f, streamPath, runId, cfg, deps, greenSha, model = 'grok-4.7-high' }) {
  if (!MODEL_ALLOWLIST.has(model)) throw new TypeError(`verify-replay: model ${JSON.stringify(model)} is not allowed (Grok 4.7 only)`);
  assertDevPr(f?.pr, cfg);
  for (const name of ['textOf', 'treeFor', 'audit']) {
    if (typeof deps?.[name] !== 'function') throw new TypeError(`verify-replay: dep ${name} is required (no live fallback)`);
  }
  const meta = { reaudit: true, greenSha, runId, key: f.key };
  // The stream of a failed run never counts. The refusal goes by file name: a renamed file passes (it guards a slip, not an attacker).
  if (FAILED_STREAM.test(path.basename(String(streamPath ?? '')))) return { row: row(f, false, 'failed-run'), ...meta };
  const text = await deps.textOf(f);
  if (typeof text !== 'string' || text.trim() === '') return { row: row(f, false, 'no-text'), ...meta };
  const tree = await deps.treeFor(f);
  try {
    if (!tree || tree.sha40 !== f.sha40) return { row: row(f, false, 'wrong-sha'), ...meta };
    const parsed = parseReviewOutput(await (deps.readStream ?? readGz)(streamPath), { expectModel: model });
    const answer = parsed.text;
    if (typeof answer !== 'string' || answer.trim() === '') return { row: row(f, false, 'unverified'), ...meta };
    if (!parsed.modelVerified) return { row: row(f, false, 'model-unverified'), ...meta };
    const out = await verifyFindings([candidateOf(f, text)], { call: async () => ({ text: answer, exitCode: 0 }), reviewDir: tree.reviewDir });
    const v = out.verify[0];
    if (!v || v.unverified) return { row: row(f, false, 'unverified'), ...meta };
    const { patch } = await deps.audit({ streamPath, runId, pr: f.pr, head: f.sha40, round: f.round });
    if (patch?.void) return { row: row(f, false, patch.reason ?? 'read-audit: void'), ...meta };
    return { row: row(f, true, null, { verdict: v.verdict, ...(v.policy ? { policy: true } : {}), ...(v.refutedAt ? { refutedAt: v.refutedAt } : {}) }), v, ...meta };
  } finally { try { tree?.cleanup?.(); } catch { /* best effort */ } }
}

// ---------- the command line ----------
// node verify-replay.mjs --list | --proof-text | --run [--only inline|round|outside|all] [--max N] --out <folder>
//   --list         counts of the dev real Majors by text source. No gh call, no spend.
//   --proof-text   fetches the text of each dev real Major with gh (read-only) and prints its length. No spend.
//   --run          the paid replay: one Cursor run for each finding that has text. It reserves each run in the P4 ledger.
// Paths: the dataset and config.json default to the primary checkout; the ledger and audit files are the review-engine defaults.
// The caller (the session) asks Dave for a tap before --run. It prints only keys of dev PRs.

const SOURCE_OF = (f) => (f.source === 'review_body_outside_diff' ? 'outside' : f.resolvedBy === 'comment' ? 'inline' : 'round');
/** The same split for a raw dataset finding, before gh resolves it. */
const SOURCE_OF_RAW = (f) => (f.source === 'review_body_outside_diff' ? 'outside' : f.comment_id ? 'inline' : 'round');

function parseArgs(argv) {
  const out = { mode: null, only: 'all', max: Infinity, out: null, key: null, stream: null, runId: null, green: null, skip: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--reaudit') { out.mode = 'reaudit'; out.key = argv[++i]; }
    else if (a === '--skip') out.skip = String(argv[++i] ?? '').split(',').filter(Boolean);
    else if (a === '--stream') out.stream = argv[++i];
    else if (a === '--run-id') out.runId = argv[++i];
    else if (a === '--green') out.green = argv[++i];
    else if (['--list', '--proof-text', '--run'].includes(a)) out.mode = a.slice(2);
    else if (a === '--only') out.only = argv[++i];
    else if (a === '--max') {
      const value = argv[++i];
      out.max = Number(value);
      if (value === undefined || !Number.isInteger(out.max) || out.max < 1) throw new Error('verify-replay: --max needs a whole number of 1 or more');
    }
    else if (a === '--out') out.out = argv[++i];
    else throw new Error(`verify-replay: unknown argument ${a}`);
  }
  if (!out.mode) throw new Error('verify-replay: pass --list, --proof-text or --run');
  if (!['all', 'inline', 'round', 'outside'].includes(out.only)) throw new Error('verify-replay: --only needs all, inline, round or outside');
  return out;
}

export async function main(argv, env = process.env) {
  const args = parseArgs(argv);
  const { readFileSync } = await import('node:fs');
  const { loadDataset, resolveFindings } = await import('./dataset.mjs');
  const { homedir } = await import('node:os');
  const here = path.dirname(fileURLToPath(import.meta.url));
  const root = path.resolve(here, '..', '..', '..');
  // The dataset and the evidence folder sit in the primary checkout, not in a worktree.
  const wt = root.indexOf(`${path.sep}.claude${path.sep}worktrees${path.sep}`);
  const primary = wt >= 0 ? root.slice(0, wt) : root;
  const datasetFile = env.VERIFY_REPLAY_DATASET ?? path.join(primary, '.claudedocs', '2026-11-01-pr-review-dataset.json');
  const cfg = JSON.parse(readFileSync(path.join(here, 'config.json'), 'utf8'));
  const ds = loadDataset(datasetFile);
  const dev = pickCandidates(ds.findings, cfg);
  if (args.mode === 'list') {
    // Counts from the dataset fields only: no gh call, so the list works offline. A finding with a comment id counts as inline.
    return { total: dev.length, bySource: dev.reduce((a, f) => ({ ...a, [SOURCE_OF_RAW(f)]: (a[SOURCE_OF_RAW(f)] ?? 0) + 1 }), {}) };
  }
  const resolved = (await resolveFindings(ds, { repo: DEFAULT_REPO, filter: (f) => dev.includes(f) })).filter((f) => (args.only === 'all' || SOURCE_OF(f) === args.only) && !args.skip.includes(f.key)).slice(0, args.max);
  const outDir = args.out ?? path.join(primary, '.claudedocs', 'e2e-re-verifier-replay', 'streams');
  const stateDir = path.join(homedir(), '.claude', 'state');
  const deps = buildRealDeps({ cfg, root, outDir, ledgerPath: env.CURSOR_REVIEW_LEDGER ?? path.join(stateDir, 'cursor-review-ledger.jsonl'), statePath: env.READ_AUDIT_LEDGER ?? path.join(stateDir, 'review-engine', 'read-audit.jsonl'), env });
  if (args.mode === 'proof-text') {
    const rows = [];
    for (const f of resolved) { const t = await deps.textOf(f); rows.push({ key: f.key, source: SOURCE_OF(f), textChars: t === null ? null : t.length }); }
    return rows;
  }
  if (args.mode === 'reaudit') {
    const f = resolved.find((x) => x.key === args.key);
    if (!f || !args.stream || !args.runId || !args.green) throw new Error('verify-replay: --reaudit <key> needs --stream <file> --run-id <id> --green <sha>, and a dev key');
    const rec = await reauditSaved({ finding: f, streamPath: args.stream, runId: args.runId, cfg, deps, greenSha: args.green });
    appendFileSync(path.join(path.dirname(args.stream), '..', 'reaudit.jsonl'), `${JSON.stringify({ ts: new Date().toISOString(), ...rec, v: undefined })}\n`);
    return rec;
  }
  const rep = await runReplay({ findings: resolved, cfg, deps });
  return rep;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((r) => { process.stdout.write(`${JSON.stringify(r, null, 2)}\n`); }, (e) => { process.stderr.write(`${e.message}\n`); process.exitCode = 1; });
}
