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
import { verifyFindings } from '../../github/local-review/verify.mjs';
import { setOf, splitSets } from './dataset.mjs';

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

function classify(v) {
  if (v.policy) return 'policy';
  if (v.verdict === 'REFUTED') return 'refuted';
  if (v.verdict === 'CONFIRMED') return 'confirmed';
  return 'uncertain';
}

/** One finding. Returns its row and, for a counted run, the verify row. */
async function runOne(f, deps) {
  const text = await deps.textOf(f);
  if (typeof text !== 'string' || text.trim() === '') return { row: row(f, false, 'no-text') };
  const tree = await deps.treeFor(f);
  if (!tree || tree.sha40 !== f.sha40) return { row: row(f, false, 'wrong-sha') };
  await deps.reserve(f);
  let captured = null;
  const call = async (prompt, finding) => {
    captured = await deps.call(prompt, finding);
    return { text: captured?.text, exitCode: captured?.exitCode };
  };
  const out = await verifyFindings([candidateOf(f, text)], { call, reviewDir: tree.reviewDir });
  const v = out.verify[0];
  if (!v || v.unverified) return { row: row(f, false, 'unverified') };
  const streamPath = captured?.stream ? await deps.saveStream(f, captured.stream) : null;
  if (!streamPath) return { row: row(f, false, 'no-stream') };
  const { patch } = await deps.audit({ streamPath, runId: f.key, pr: f.pr, head: f.sha40, round: f.round });
  if (patch?.void) return { row: row(f, false, patch.reason ?? 'read-audit: void') };
  return { row: row(f, true, null, { verdict: v.verdict, ...(v.policy ? { policy: true } : {}), ...(v.refutedAt ? { refutedAt: v.refutedAt } : {}) }), v };
}

const REASON_FIELD = { 'no-text': 'noText', 'wrong-sha': 'wrongSha', unverified: 'unverified', 'no-stream': 'noStream', 'not-run': 'notRun' };

function report(rows, verifies) {
  const counts = { confirmed: 0, refuted: 0, uncertain: 0, policy: 0 };
  const runs = { counted: 0, void: 0, noStream: 0, noText: 0, wrongSha: 0, unverified: 0, notRun: 0 };
  for (const r of rows) {
    if (r.counted) runs.counted += 1;
    else if (REASON_FIELD[r.reason]) runs[REASON_FIELD[r.reason]] += 1;
    else runs.void += 1;
  }
  for (const v of verifies) counts[classify(v)] += 1;
  const refuted = rows.filter((r) => r.counted && r.verdict === 'REFUTED' && !r.policy).map((r) => ({ key: r.key, refutedAt: r.refutedAt }));
  const notes = [];
  if (runs.noStream > 0) notes.push(`${runs.noStream} runs do not count: no raw stream could be saved.`);
  if (runs.void > 0) notes.push(`${runs.void} runs are void and do not count (read-audit).`);
  if (runs.wrongSha > 0) notes.push(`${runs.wrongSha} runs skipped: the tree was not the commit of the comment.`);
  if (runs.notRun > 0) notes.push(`${runs.notRun} findings not run: the cap stopped the replay.`);
  const reopenVerifier = counts.refuted > 0;
  const doneWhenMet = rows.length > 0 && rows.every((r) => r.counted) && !reopenVerifier;
  return { counts, runs, rows, refuted, notes, reopenVerifier, doneWhenMet };
}

export async function runReplay({ findings, cfg, deps } = {}) {
  for (const name of DEP_NAMES) {
    if (typeof deps?.[name] !== 'function') throw new TypeError(`verify-replay: dep ${name} is required (no live fallback)`);
  }
  if (!Array.isArray(findings)) throw new TypeError('verify-replay: findings must be an array');
  for (const f of findings) assertDevPr(f?.pr, cfg);
  const rows = [];
  const verifies = [];
  let stopped = false;
  for (const f of findings) {
    if (stopped) { rows.push(row(f, false, 'not-run')); continue; }
    try {
      const r = await runOne(f, deps);
      rows.push(r.row);
      if (r.v) verifies.push(r.v);
    } catch (err) {
      if (err?.code !== 'CAP') throw err;
      stopped = true;
      rows.push(row(f, false, 'not-run'));
    }
  }
  return report(rows, verifies);
}
