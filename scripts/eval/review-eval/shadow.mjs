#!/usr/bin/env node
// Transition shadow protocol: pair every CodeRabbit round with an engine run at the same 40-hex sha, score each band, decide demotion.
// Subcommands: retro | sync | scorecard | decide. Exit 0 ok, 1 failed, 2 refused, 3 repromote. It never blocks READY or land.
// State root: ~/.claude/state/local-review-shadow (override: CCV3_SHADOW_ROOT or --root). Replay output never goes under local-review/.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { codeRabbitOutsideFindings, codeRabbitSeverity, isCodeRabbitUser } from '../../github/review-status.mjs';
import { defaultLedgerPath, readLedger } from '../../github/cursor-review.mjs';
import { withLock } from '../../github/lib/file-lock.mjs';
import { chicagoDay } from '../../lib/headless.mjs';
import { SHADOW_SESSION, cursorBudget } from './budget.mjs';
import { loadConfig, underLocalReview } from './config.mjs';
import { computeVersions as realComputeVersions } from './engine-version.mjs';
import { stateDirOf } from './escape-causes.mjs';
import { engineVersion, promptSha256 } from './freeze.mjs';
import { defaultGh, ghList, inlineComments, roundData, roundsFrom } from './github.mjs';
import { isoWeek } from './labels.mjs';
import { judgeSameIssue, resolveJudged } from './judge.mjs';
import { foldSev, isMajor, matchFindings } from './match.mjs';
import { makeGit, replayRun as realReplayRun } from './replay.mjs';

export { judgeSameIssue, matchFindings };
export const SHADOW_ROOT = process.env.CCV3_SHADOW_ROOT || path.join(os.homedir(), '.claude', 'state', 'local-review-shadow');
export const PAIR_STATES = ['cr_pending', 'engine_pending', 'paired', 'void_sha', 'void_partial', 'excluded', 'skipped'];
// Final states: a stored row in one of these is never re-run or replaced (spec section 3).
const FINAL_STATES = new Set(PAIR_STATES.filter((s) => s !== 'cr_pending' && s !== 'engine_pending'));
export const crRounds = roundsFrom;

/** The retro arm: the v1 prompt on Grok 4.7 through the engine (prompt v1 rows go stale when P4 flips the prompt). */
export const SHADOW_ARM = Object.freeze({ promptVersion: 'v1', model: 'grok-4.7-high', backend: 'cursor', armId: 'v1-grok-4.7-high-cursor' });
/** The retro makes 10 engine runs in all and at most 6 in a Chicago day (map: re-shadow-retro; the other 30 belong to re-p4-winner-evidence). */
export const RETRO_TOTAL = 10;
export const RETRO_DAILY = 6;

const lc = (s) => String(s ?? '').toLowerCase();
const REPO = 'Rev4nchist/Continuous-Claude-v3';

// ---------- CodeRabbit side ----------

/** Inline roots of this round (by original_commit_id, original_* lines) and the outside-diff findings of its review body. */
export function crFindings({ round, review, inline = [] }) {
  const out = [];
  for (const c of inline) {
    if (!isCodeRabbitUser(c?.user) || c.in_reply_to_id != null || lc(c.original_commit_id) !== lc(round.sha40)) continue;
    const end = c.original_line ?? c.line ?? null;
    const start = c.original_start_line ?? end;
    const body = String(c.body ?? '');
    out.push({ src: 'cr', id: String(c.id), file: c.path, start, end, sev: codeRabbitSeverity(body), inDiff: true, title: body.split(/\r?\n/).find((l) => l.trim() && !/^<|^\*\*<picture/.test(l.trim()))?.replace(/[*_`]/g, '').slice(0, 160) ?? '', body });
  }
  if (!review) return out;
  const body = String(review.body ?? '');
  const { findings } = codeRabbitOutsideFindings({ reviews: [review] });
  let from = 0;
  for (const f of findings) {
    const at = body.indexOf(f.id);
    const segment = at >= 0 ? body.slice(from, at) : '';
    if (at >= 0) from = at;
    const m = /^(.*?):(\d+)(?:[-–](\d+))?$/.exec(String(f.location ?? ''));
    out.push({ src: 'cr', id: f.id, file: m ? m[1] : null, start: m ? Number(m[2]) : null, end: m ? Number(m[3] ?? m[2]) : null, sev: codeRabbitSeverity(segment), inDiff: false, title: '', body: segment.slice(0, 2000) });
  }
  return out;
}

/** The range a round covers: round 1 from merge-base(sha40, origin/main), round k from round k-1. git(args) => { status, stdout }. */
export function crRange(rounds, i, { git }) {
  const head = rounds[i].sha40;
  if (i > 0) return { base: rounds[i - 1].sha40, head };
  const r = git(['merge-base', head, 'origin/main']);
  return { base: r.status === 0 ? r.stdout.trim() : null, head };
}

// ---------- pair state ----------

/** { state, reason }. round: a CR round or null; engine: { sha40, coverage, timedOut, failed } or null; pr: { author, merged, closed, drawnAt, shaGone }. */
export function pairState({ round, engine, pr = {}, now, ttlMs }) {
  if (round?.notice) return { state: 'excluded', reason: `notice: ${round.notice}` };
  if (round?.tooManyFiles) return { state: 'excluded', reason: 'too many files' };
  if (/dependabot/i.test(pr.author ?? '')) return { state: 'excluded', reason: 'dependabot' };
  if (!round) {
    if (pr.merged) return { state: 'skipped', reason: 'merged' };
    if (pr.closed) return { state: 'skipped', reason: 'closed' };
    if (pr.drawnAt != null && now - pr.drawnAt > ttlMs) return { state: 'skipped', reason: 'ttl' };
    return { state: 'cr_pending', reason: null };
  }
  if (!engine) return pr.shaGone ? { state: 'void_sha', reason: 'sha gone' } : { state: 'engine_pending', reason: 'no engine record' };
  if (engine.sha40 !== round.sha40) return pr.shaGone ? { state: 'void_sha', reason: 'engine head differs and the CR sha is gone' } : { state: 'engine_pending', reason: 'engine head differs' };
  // A skip is final only for the sha of its own round: it comes after the sha check.
  if (engine.skipped) return { state: 'skipped', reason: engine.reason ?? 'engine skipped the round' };
  const cov = engine.coverage ?? {};
  if (engine.timedOut || engine.failed) return { state: 'void_partial', reason: engine.timedOut ? 'timed out' : 'failed' };
  if (Number.isFinite(cov.selected) && Number.isFinite(cov.reviewed) && cov.reviewed < cov.selected) return { state: 'void_partial', reason: 'part coverage' };
  if (Number.isFinite(round.filesSelected) && Number.isFinite(cov.selected) && round.filesSelected !== cov.selected) return { state: 'void_partial', reason: 'file count differs from CR' };
  return { state: 'paired', reason: null };
}

/** Where a replayed engine record goes. Never under a local-review/ folder (LR-PIN reads there). */
export function engineRecordPath({ pr, sha40 }, { root = SHADOW_ROOT } = {}) {
  if (underLocalReview(root)) throw new Error(`the shadow root must not sit under local-review: ${root}`);
  return path.join(root, String(pr), `${sha40}.json`);
}

// ---------- scoring ----------

const BAND_DEFAULT = { holdoutRecall: 0.8, precision: 0.78, minMajors: 20, minLabels: 30 };

/** Clusters of one pair: each match is one cluster, each unmatched finding is its own. */
function clustersOf(pair) {
  const cr = new Map((pair.cr ?? []).map((f) => [f.id, f]));
  const eng = new Map((pair.eng ?? []).map((f) => [f.id, f]));
  const out = [];
  const usedC = new Set();
  const usedE = new Set();
  for (const m of pair.matches ?? []) {
    if (!cr.has(m.crId) || !eng.has(m.engId)) continue;
    usedC.add(m.crId);
    usedE.add(m.engId);
    out.push({ cr: [cr.get(m.crId)], eng: [eng.get(m.engId)] });
  }
  for (const [id, f] of cr) if (!usedC.has(id)) out.push({ cr: [f], eng: [] });
  for (const [id, f] of eng) if (!usedE.has(id)) out.push({ cr: [], eng: [f] });
  return out;
}

const LABEL_RANK = { dave: 4, dataset: 3, disposition: 2, judge: 1 };

/**
 * finding id -> 'real' | 'noise' | other, over the labels that count for precision. Dave and dataset labels count as before.
 * A disposition label (by: 'disposition', verdict real or noise) counts. A judge label (a judgeVersion and a family in `by`, as label-two-family writes it)
 * counts for ONE judgeVersion: the one asked for, else the only one present; two versions never mix. An unclear disposition or judge verdict leaves the finding unverified.
 * The higher kind wins (dave, dataset, disposition, judge); among equals the later row wins.
 * The judge writes one row per family: its label counts only when the newest row of every family agrees (real or noise); else the finding stays unverified.
 */
function verdictsOf(labels, judgeVersion) {
  const isJudge = (l) => typeof l.judgeVersion === 'string' && l.judgeVersion !== '' && l.by !== 'dave' && l.by !== 'dataset' && l.by !== 'disposition';
  const versions = [...new Set(labels.filter(isJudge).map((l) => l.judgeVersion))];
  const version = judgeVersion ?? (versions.length === 1 ? versions[0] : null);
  const kindOf = (l) => (l.by === 'dave' || l.by === 'dataset' || l.by === 'disposition' ? l.by : isJudge(l) && l.judgeVersion === version ? 'judge' : null);
  const best = new Map();
  const families = new Map(); // finding id -> family -> newest verdict
  for (const l of labels) {
    const kind = kindOf(l);
    if (kind === null) continue;
    const v = lc(l.verdict);
    if (kind === 'judge') { families.set(l.findingId, new Map([...(families.get(l.findingId) ?? []), [l.by, v]])); continue; }
    if (kind === 'disposition' && v !== 'real' && v !== 'noise') continue;
    const held = best.get(l.findingId);
    if (!held || LABEL_RANK[kind] >= held.rank) best.set(l.findingId, { rank: LABEL_RANK[kind], verdict: v });
  }
  for (const [id, byFamily] of families) {
    const verdicts = new Set(byFamily.values());
    if (verdicts.size === 1 && (verdicts.has('real') || verdicts.has('noise')) && !best.has(id)) best.set(id, { rank: LABEL_RANK.judge, verdict: [...verdicts][0] });
  }
  return new Map([...best].map(([id, h]) => [id, h.verdict]));
}

/** BandScore for one band and one engine version. Other versions are out of every count. */
export function scoreBand(pairs, labels, opts) {
  const { band, engineVersion: version } = opts;
  const mine = pairs.filter((p) => p.band === band && p.engineVersion === version);
  const states = Object.fromEntries(PAIR_STATES.map((s) => [s, 0]));
  const byKind = { sample: 0, required: 0, retro: 0 };
  for (const p of mine) { states[p.state] = (states[p.state] ?? 0) + 1; byKind[p.kind] = (byKind[p.kind] ?? 0) + 1; }
  const samples = mine.filter((p) => p.kind === 'sample' && (p.state === 'paired' || p.state === 'skipped'));
  const skipRate = samples.length ? samples.filter((p) => p.state === 'skipped').length / samples.length : 0;
  const sampleStarved = skipRate > 0.5 && (opts.priorSkipRate ?? 0) > 0.5;

  const verdictOf = verdictsOf(labels, opts.judgeVersion);
  const paired = mine.filter((p) => p.state === 'paired').sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
  const isReal = (f) => verdictOf.get(f.id) === 'real';
  let union = 0; let engFound = 0; let crFound = 0; let unionIn = 0; let engIn = 0; let downgrades = 0;
  let real = 0; let noise = 0; let unverified = 0;
  const missedPairs = new Set();
  for (const p of paired) {
    for (const m of p.matches ?? []) {
      const c = (p.cr ?? []).find((f) => f.id === m.crId);
      const e = (p.eng ?? []).find((f) => f.id === m.engId);
      if (c && e && isMajor(c.sev) && !isMajor(e.sev)) downgrades += 1;
    }
    for (const cl of clustersOf(p)) {
      const crHas = cl.cr.some((f) => isMajor(f.sev));
      const engHas = cl.eng.some((f) => isMajor(f.sev));
      if (![...cl.cr, ...cl.eng].some(isReal) || !(crHas || engHas)) continue;
      const inDiff = [...cl.cr, ...cl.eng].some((f) => f.inDiff);
      union += 1; if (inDiff) unionIn += 1;
      if (engHas) { engFound += 1; if (inDiff) engIn += 1; }
      if (crHas) crFound += 1;
      if (crHas && !engHas) missedPairs.add(p);
    }
    for (const f of p.eng ?? []) {
      const v = verdictOf.get(f.id);
      if (v === 'real') real += 1; else if (v === 'noise') noise += 1; else unverified += 1;
    }
  }
  const recent = paired.filter((p) => p.kind === 'sample').slice(-10);
  const recentMisses = recent.filter((p) => missedPairs.has(p)).length;
  const holdout = opts.holdout && opts.holdout.engineVersion === version ? opts.holdout : null;
  const pairedPerWeek = opts.pairedPerWeek ?? 0;
  const score = {
    pairs: states, byKind, skipRate, sampleStarved, majorsUnion: union, majorsCumulative: union + (holdout?.majors ?? 0),
    engineRecall: union ? engFound / union : null, engineRecallInDiff: unionIn ? engIn / unionIn : null, crRecall: union ? crFound / union : null,
    holdoutRecall: holdout ? holdout.recall : null, precision: { real, noise, unverified, value: real + noise > 0 ? real / (real + noise) : null },
    severityDowngrades: downgrades, securityEscapes4w: opts.securityEscapes4w ?? 0, waivers4w: opts.waivers4w ?? 0, escapeRate4w: opts.escapeRate4w ?? null,
    escapeBaseline: opts.escapeBaseline ?? null, pairedBar: holdout?.pairedBar ?? null, recentMisses, grokRuns: paired.filter((p) => p.engineSource === 'shadow').length, judgeRuns: opts.judgeRuns ?? 0,
    weeksTo20Majors: pairedPerWeek > 0 ? Math.max(0, 20 - (union + (holdout?.majors ?? 0))) / (pairedPerWeek * 0.55) : null,
  };
  const d = decideBand(score, opts.bar ?? BAND_DEFAULT, opts.prior);
  return { ...score, verdict: d.verdict, failed: d.failed, rows: d.rows };
}

/**
 * { verdict: 'hold' | 'eligible' | 'repromote', failed: [name], proposal, rows }. Re-promotion wins over every other row.
 * rows is the stable list the scoreboard reads: [{ name, value, verdict: 'PASS' | 'FAIL' | 'NOTE' }], eight names in one fixed order. A NOTE row never fails the band:
 * escapeRate is NOTE while the frozen baseline or the 4-week rate is null, and pairedBar is NOTE while its open item is open (re-p4-winner-evidence).
 */
export function decideBand(score, bar = BAND_DEFAULT, prior) {
  const failed = [];
  if (score.holdoutRecall == null || score.holdoutRecall < bar.holdoutRecall) failed.push('holdoutRecall');
  if (score.engineRecall == null || score.crRecall == null || score.engineRecall < score.crRecall) failed.push('shadowRecall');
  const labelled = (score.precision?.real ?? 0) + (score.precision?.noise ?? 0);
  if (score.precision?.value == null || score.precision.value < bar.precision || labelled < (bar.minLabels ?? 0)) failed.push('precision');
  if (!(score.majorsCumulative >= bar.minMajors) || score.sampleStarved) failed.push('minMajors');
  if (score.securityEscapes4w > 0) failed.push('securityEscape');
  if (score.waivers4w > 0) failed.push('waivers');
  const escapeKnown = score.escapeBaseline != null && score.escapeRate4w != null;
  if (escapeKnown && score.escapeRate4w > score.escapeBaseline) failed.push('escapeRate');
  const repromote = score.securityEscapes4w >= 1 || score.recentMisses >= 2;
  const verdict = repromote ? 'repromote' : failed.length ? 'hold' : 'eligible';
  const row = (name, value, verdictOf = failed.includes(name) ? 'FAIL' : 'PASS') => ({ name, value: value ?? null, verdict: verdictOf });
  const rows = [
    row('holdoutRecall', score.holdoutRecall), row('shadowRecall', score.engineRecall), row('precision', score.precision?.value), row('minMajors', score.majorsCumulative),
    row('securityEscape', score.securityEscapes4w), row('waivers', score.waivers4w), row('escapeRate', score.escapeRate4w, escapeKnown ? undefined : 'NOTE'),
    row('pairedBar', score.pairedBar, 'NOTE'),
  ];
  return { verdict, failed, proposal: verdict === 'eligible' && prior?.verdict === 'eligible', rows };
}

// ---------- command line ----------

/** The rows of escape-baseline.json, or [] when the file is missing or unreadable. */
function readBaselineRows(file) {
  try { const v = JSON.parse(readFileSync(file, 'utf8')); return Array.isArray(v) ? v : []; } catch { return []; }
}
/** escapes / prsMerged of the band row, or null with no row, no merged PR or a bad number. */
function baselineRate(rows, band) {
  const r = rows.find((x) => x?.band === band);
  return r && Number.isFinite(r.escapes) && Number.isFinite(r.prsMerged) && r.prsMerged > 0 ? r.escapes / r.prsMerged : null;
}

const readJsonl = (file) => (existsSync(file) ? readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }) : []);
const flag = (argv, name, d) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : d; };

function toEngineFinding(f, i) {
  const start = Number.isFinite(f.line) ? f.line : null;
  return { src: 'engine', id: f.id ?? `e${i}`, file: f.file, start, end: Number.isFinite(f.lineEnd) ? f.lineEnd : start, sev: lc(f.severity), inDiff: true, title: f.title ?? '', body: f.body ?? '' };
}
export { toEngineFinding };

/** One PR: its rounds, their CR findings, pair state, and (when an engine record exists) the match. */
async function pairsForPr(pr, { gh, git, engine, runJudge, cfg, now, dryRun, kind, band, version, budget, finalKeys = new Set() }) {
  const [pull, data, inline] = await Promise.all([gh(['api', `repos/${REPO}/pulls/${pr}`]), roundData(pr, { gh, repo: REPO }), inlineComments(pr, { gh, repo: REPO })]);
  const rounds = roundsFrom({ ...data, commentEdits: {} });
  const rows = [];
  for (const [i, round] of rounds.entries()) {
    // A final stored row for (pr, sha40, version): no engine call, and no new row, so the write keeps the stored one.
    if (finalKeys.has(`${pr}|${round.sha40}`)) continue;
    const review = data.reviews.find((r) => r.id === round.reviewId);
    const cr = crFindings({ round, review, inline });
    const base = git ? crRange(rounds, i, { git }).base : null;
    const has = () => git(['cat-file', '-e', `${round.sha40}^{commit}`]).status === 0;
    if (git && !has()) git(['fetch', '--quiet', 'fork', `pull/${pr}/head`]); // a sha that is still missing after the fetch is gone
    const shaGone = git ? !has() : false;
    let eng = null;
    // rank: the round's place among the non-notice rounds, the numbering fetchPr and replayRun use.
    const rank = rounds.slice(0, i + 1).filter((r) => !r.notice).length;
    const prInfo = { author: pull.user?.login, merged: Boolean(pull.merged_at), closed: pull.state === 'closed', shaGone };
    const ttlMs = (cfg.shadow?.ttlHours ?? 12) * 3_600_000;
    // A round that pairState excludes (notice, too many files, dependabot) never gets a paid engine run.
    const excluded = pairState({ round, engine: null, pr: prInfo, now, ttlMs }).state === 'excluded';
    if (!dryRun && !excluded && engine && budget.left > 0) { budget.left -= 1; eng = await engine({ pr, round: i + 1, rank, sha40: round.sha40, base }); }
    const st = pairState({ round, engine: eng, pr: prInfo, now, ttlMs });
    const row = { v: 1, ts: new Date(now).toISOString(), pr, sha40: round.sha40, round: i + 1, kind, band, crBase: base, engineSource: eng ? 'shadow' : null, engineVersion: version, state: st.state, reason: st.reason, paid: false, cr: cr.map(({ id, sev, inDiff, file, start, end }) => ({ id, sev, inDiff, file, start, end })), eng: [], matches: [], crOnly: [], engOnly: [], disputed: [] };
    if (st.state === 'paired') {
      const engF = eng.findings;
      const res = matchFindings(cr, engF, { tol: cfg.shadow?.tol ?? 3 });
      const matches = res.matches.map((m) => ({ crId: m.cr.id, engId: m.eng.id, how: 'line' }));
      const usedE = new Set(res.matches.map((m) => m.eng.id));
      const disputed = [];
      let pending = false;
      for (const j of res.toJudge) {
        // After a served-model fault no judge call is made: each would be spent for no verdict. The pair stays pending.
        if (budget.judgeStop) { pending = true; continue; }
        const judged = await judgeSameIssue({ cr: j.cr, eng: j.candidates[0], hunk: '' }, { runJudge });
        if (judged.error === 'served-model') { budget.judgeStop = { servedModel: judged.servedModel, pr }; pending = true; continue; }
        const verdict = resolveJudged(judged, { minConfidence: cfg.shadow?.minConfidence ?? 4 });
        if (verdict.kind === 'match') { matches.push({ crId: j.cr.id, engId: j.candidates[0].id, how: 'judge' }); usedE.add(j.candidates[0].id); } else if (verdict.kind === 'disputed') disputed.push(j.cr.id); else if (verdict.kind === 'pending') pending = true;
      }
      Object.assign(row, { eng: engF.map(({ id, sev, inDiff, file, start, end }) => ({ id, sev, inDiff, file, start, end })), matches, disputed, crOnly: res.crOnly.map((f) => f.id), engOnly: engF.filter((f) => !usedE.has(f.id)).map((f) => f.id) });
      if (pending) Object.assign(row, { state: 'engine_pending', reason: 'judge unavailable' });
    }
    rows.push(row);
    if (budget.judgeStop) break; // no engine call for a later round of this PR
  }
  return { rows, rounds, pull };
}

const rootOf = (argv, deps) => deps.root ?? flag(argv, '--root', SHADOW_ROOT);
// The checkout this file sits in (scripts/eval/review-eval/ is three levels down). The scheduled task's cwd is not the repo.
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/**
 * The engine a direct CLI run uses: replayRun with kind 'shadow', output under the shadow root.
 * ok -> { sha40, timedOut, failed: false, findings }; failed or tree_unbuildable -> { failed: true }; cap, frozen or refused -> null
 * (no engine record: the round stays engine_pending and a later sync retries it).
 */
/**
 * Append-only mirror of the shadow ledger into the live ledger: each start or end line whose phase and id the live ledger lacks is appended, under the
 * lock that reserveRun uses. Nothing is edited or deleted, and a line is never written twice. The live readers (reserveRun, the CLI cap, the sweep) then count
 * the retro starts against the shared week. liveClash never reads ledger rows, so a mirrored row cannot refuse a live run. { ok, copied } | { ok: false, reason }.
 */
export function mirrorLedger(shadowLedger, liveLedger) {
  // A source that is missing or cannot be read is not a finished copy: a caller that retries a pending copy (replay.mjs healPending) must keep its entry.
  if (!existsSync(shadowLedger)) return { ok: false, reason: 'source-missing' };
  try { readFileSync(shadowLedger, 'utf8'); } catch { return { ok: false, reason: 'source-unreadable' }; }
  const mine = readLedger(shadowLedger).entries.filter((e) => e.id && (e.phase === 'start' || e.phase === 'end'));
  if (mine.length === 0) return { ok: true, copied: 0 };
  mkdirSync(path.dirname(liveLedger), { recursive: true });
  return withLock(liveLedger, {}, () => {
    const have = new Set(readLedger(liveLedger).entries.map((e) => `${e.phase}:${e.id}`));
    const add = mine.filter((e) => !have.has(`${e.phase}:${e.id}`));
    if (add.length > 0) appendFileSync(liveLedger, add.map((e) => `${JSON.stringify(e)}
`).join(''));
    return { ok: true, copied: add.length };
  });
}

export function defaultShadowEngine({ cfg, gh, root, repoRoot = REPO_ROOT, replayRun = realReplayRun, liveLedgerPath = defaultLedgerPath(), now = Date.now, mirror = mirrorLedger }) {
  return async ({ pr, rank, sha40 }) => {
    // The arm is a flag run, and local-review liveClash refuses a flag run on the live cursor ledger: the replay gets its own ledger under the
    // shadow root. The weekly headroom reads both ledgers (read only), so the retro runs count against the same shared week as the live runs.
    const shadowLedger = path.join(root, 'ledger.jsonl');
    // Catch-up first: a crash between an earlier replay and its mirror leaves a start the live week cannot see. A mirror that fails (the lock) stops the run.
    const caught = mirror(shadowLedger, liveLedgerPath);
    if (caught.ok !== true && caught.reason !== 'source-missing') return null; // no shadow ledger yet: nothing to copy
    const week = cursorBudget([...readLedger(liveLedgerPath).entries, ...readLedger(shadowLedger).entries], cfg, { now: now(), kind: 'shadow', need: 1 });
    if (!week.ok) return null;
    // The retro runs the engine with the v1 Grok arm; replayRun judges it by the freeze of that prompt version.
    const res = await replayRun({ pr, round: rank, set: 'shadow', kind: 'shadow', reviewer: 'engine', arm: SHADOW_ARM }, { root: repoRoot, cfg, gh, outRoot: path.join(root, 'replay'), runsPath: path.join(root, 'runs.jsonl'), ledgerPath: shadowLedger });
    mirror(shadowLedger, liveLedgerPath); // the starts of this replay; a failure heals at the next call
    const at = res.record?.sha40 ?? sha40;
    if (res.status === 'ok') {
      let found = {};
      try { found = JSON.parse(readFileSync(res.findingsPath, 'utf8')); } catch { return { sha40: at, failed: true }; }
      return { sha40: at, timedOut: Boolean(found.timedOut), failed: false, findings: (found.findings ?? []).map(toEngineFinding) };
    }
    // A target with no reviewable file is a skip of that round: not an engine failure, and not pending.
    // The reason code sits on the run row (res.record), not on the returned object.
    if (res.status === 'skipped' && (res.record?.reasonCode ?? res.reasonCode) === 'no-files') return { sha40: at, skipped: true, reason: 'no-files', failed: false };
    // An incomplete run was paid for: it is a final void_partial row, never pending (a pending row would be paid for again).
    if (res.status === 'failed' || res.status === 'tree_unbuildable' || res.status === 'incomplete') return { sha40: at, failed: true, timedOut: /timed out/i.test(String(res.reason ?? '')) };
    return null;
  };
}

/** { branch, primary } of the checkout at root: the retro's paid runs start only from the primary checkout on main. */
export function checkoutOf(root) {
  const run = (args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  try { return { branch: run(['branch', '--show-current']), primary: path.resolve(root, run(['rev-parse', '--git-dir'])) === path.resolve(root, run(['rev-parse', '--git-common-dir'])) }; } catch { return { branch: '', primary: false }; }
}

/** { version, error? }: the engine version of the checkout head (engine-version.mjs). When the head cannot be read, version is the old freeze hash and error says why. */
function headVersion({ deps, cfg, git, repoRoot }) {
  try {
    const sha = String(git(['rev-parse', 'HEAD']).stdout ?? '').trim();
    return { version: (deps.computeVersions ?? realComputeVersions)({ sha, root: repoRoot }).engineVersion };
  } catch (e) { return { version: engineVersion({ model: 'grok-4.7-high', promptSha256: cfg.freeze?.promptSha256 ?? promptSha256() }), error: String(e?.message ?? e).split(/\r?\n/)[0] }; }
}

/**
 * The shadow engine runs so far: the larger of two counts, so neither can hide a run. { total, today } by the Chicago day of `now`.
 * Rows: runs.jsonl rows of set shadow that made a run (one row for each replay). Starts: engine starts in the shadow ledger (one for each attempt:
 * a retry is a second start under one row). A start with a notStarted end line used no run. A row with no usable time counts as today: fail closed.
 */
function shadowRunsUsed(root, now) {
  const isToday = (r) => Number.isNaN(Date.parse(r.ts)) || chicagoDay(Date.parse(r.ts)) === chicagoDay(now);
  const made = readJsonl(path.join(root, 'runs.jsonl')).filter((r) => r.set === 'shadow' && ['ok', 'incomplete', 'failed'].includes(r.status));
  const entries = readLedger(path.join(root, 'ledger.jsonl')).entries;
  const unstarted = new Set(entries.filter((e) => e.notStarted === true && e.id).map((e) => e.id));
  const started = new Map();
  entries.forEach((e, i) => { if (e.phase === 'start' && e.sessionId === SHADOW_SESSION && !unstarted.has(e.id)) started.set(e.id ?? `line-${i}`, e); });
  const starts = [...started.values()];
  return { total: Math.max(made.length, starts.length), today: Math.max(made.filter(isToday).length, starts.filter(isToday).length) };
}

/** The judge-calibrate report marks every family GATING (and there is at least one). */
function calibrateGating(file) {
  try {
    const families = Object.values(JSON.parse(readFileSync(file, 'utf8')).byFamily ?? {});
    return families.length > 0 && families.every((f) => f?.notGating === false);
  } catch { return false; }
}

export async function main(argv, deps = {}) {
  const [cmd] = argv;
  const out = deps.stdout ?? ((s) => console.log(s));
  const err = deps.stderr ?? ((s) => console.error(s));
  const root = rootOf(argv, deps);
  if (underLocalReview(root)) { err(`shadow: the state root must not sit under local-review: ${root}`); return 2; }
  const cfg = deps.cfg ?? loadConfig();
  const now = (deps.now ?? Date.now)();
  mkdirSync(root, { recursive: true });

  if (cmd === 'retro' || cmd === 'sync') {
    const gh = deps.gh ?? defaultGh;
    const dryRun = argv.includes('--dry-run');
    // Injected deps win (tests, callers); a direct CLI run gets the real replay engine, git in this checkout, and the headless judge.
    const repoRoot = deps.repoRoot ?? REPO_ROOT;
    const git = deps.git ?? makeGit(repoRoot);
    const head = deps.engineVersion === undefined ? headVersion({ deps, cfg, git, repoRoot }) : { version: deps.engineVersion };
    const version = head.version;
    // The real engine spends Cursor runs: only the primary checkout on main starts them (never a P4 worktree), and only with a readable head version.
    if (!dryRun && deps.engine === undefined) {
      const at = (deps.checkout ?? checkoutOf)(repoRoot);
      if (at.branch !== 'main' || at.primary !== true) { err(`shadow ${cmd}: paid runs start only from the primary checkout on main (this is ${at.branch || 'no branch'}${at.primary ? '' : ', not the primary checkout'})`); return 2; }
      if (head.error) { err(`shadow ${cmd}: the engine version of the head cannot be read: ${head.error}`); return 2; }
    }
    if (cmd === 'sync' && !argv.includes('--force')) {
      // Live sync stays off until the retro has its pairs of this engine version (at most the 10 runs the retro makes) and the judge-calibrate report marks every family GATING (read now, from --calibrate-report).
      // A void retro row cannot pair, and the 10 run cap allows no rerun, so one void keeps live sync off until a new engine version or the P4 winner evidence carries it.
      // This is the bar on purpose (Dave, 2026-12-03, "Keep the bar, document"): the bar is a spend bar. Only --force passes it. Test R24 pins it.
      const need = Math.min(cfg.shadow?.liveMinPaired ?? 20, RETRO_TOTAL);
      const retroPaired = readJsonl(path.join(root, 'pairs.jsonl')).filter((p) => p.kind === 'retro' && p.state === 'paired' && p.engineVersion === version).length;
      const reportFile = flag(argv, '--calibrate-report', deps.calibrateReport ?? null);
      const judgePass = reportFile !== null && existsSync(reportFile) && calibrateGating(reportFile);
      if (retroPaired < need || !judgePass) {
        out(`shadow sync is off: ${retroPaired} of ${need} retro pairs, judge gate ${judgePass ? 'passed' : 'not passed'}`);
        return 0;
      }
    }
    const from = Number(flag(argv, '--from', cmd === 'sync' ? cfg.shadowFromPr : NaN));
    const toArg = flag(argv, '--to', NaN);
    const to = toArg === 'latest' ? Number((await gh(['api', `repos/${REPO}/pulls?state=all&sort=created&direction=desc&per_page=1`]))[0]?.number) : Number(toArg);
    if (!Number.isInteger(from) || !Number.isInteger(to) || from > to) { err('shadow retro: --from N --to M are required'); return 2; }
    let max = Number(flag(argv, '--max', cmd === 'retro' ? RETRO_TOTAL : cfg.shadow?.retroMax ?? 40));
    if (cmd === 'retro') {
      // Catch-up before the cap check (card tool-followups-1203, item 6): a failed post-replay mirror after the last run would otherwise stay unmirrored,
      // because the cap return below never reaches the engine's own catch-up. Real runs always mirror; an injected engine mirrors only when given a live ledger.
      if (!dryRun && (deps.engine === undefined || deps.liveLedgerPath !== undefined)) (deps.mirror ?? mirrorLedger)(path.join(root, 'ledger.jsonl'), deps.liveLedgerPath ?? defaultLedgerPath());
      const used = shadowRunsUsed(root, now);
      max = Math.min(max, RETRO_TOTAL - used.total, RETRO_DAILY - used.today);
      if (max <= 0) { err(`shadow retro: no run left (${used.total} of ${RETRO_TOTAL} in all, ${used.today} of ${RETRO_DAILY} a day)`); return 2; }
    }
    const budget = { left: max };
    const engine = deps.engine ?? defaultShadowEngine({ cfg, gh, root, repoRoot, replayRun: deps.replayRun, liveLedgerPath: deps.liveLedgerPath });
    const runJudge = deps.runJudge ?? (await import('../../lib/headless.mjs')).runJudge;
    const finalKeys = new Set(readJsonl(path.join(root, 'pairs.jsonl')).filter((p) => p.engineVersion === version && FINAL_STATES.has(p.state)).map((p) => `${p.pr}|${p.sha40}`));
    // Spec section 2: sync is live L2, the MID/ELEVATED sample. [Follow-up] L1 kind 'required' (HIGH/CRITICAL or labelled PRs) is not built yet.
    const kind = cmd === 'retro' ? 'retro' : 'sample';
    const all = [];
    const failures = [];
    for (let pr = from; pr <= to; pr += 1) {
      try {
        const { rows } = await pairsForPr(pr, { gh, git, engine, runJudge, cfg, now, dryRun, kind, band: deps.band ?? 'MID', version, budget, finalKeys });
        all.push(...rows);
      } catch (e) { failures.push({ pr, error: String(e.message).slice(0, 200) }); }
      if (budget.judgeStop) break; // no engine or judge call for the next PRs
    }
    if (budget.judgeStop) err(`shadow ${cmd}: stopped at PR ${budget.judgeStop.pr}: the judge was served by ${budget.judgeStop.servedModel ?? 'no reported model'}, not Opus 5.5. No more judge or engine calls; the rows so far are kept as engine_pending.`);
    writeFileSync(path.join(root, 'retro-rounds.json'), `${JSON.stringify({ at: new Date(now).toISOString(), from, to, rounds: all.map(({ pr, sha40, round, state, reason }) => ({ pr, sha40, round, state, reason })) }, null, 1)}\n`);
    if (!dryRun) {
      const file = path.join(root, 'pairs.jsonl');
      const keep = readJsonl(file).filter((p) => !all.some((a) => a.pr === p.pr && a.sha40 === p.sha40 && a.engineVersion === p.engineVersion));
      writeFileSync(file, [...keep, ...all].map((r) => `${JSON.stringify(r)}\n`).join(''));
    }
    const counts = Object.fromEntries(PAIR_STATES.map((s) => [s, all.filter((r) => r.state === s).length]));
    const result = { command: cmd, from, to, dryRun, engineVersion: version, rounds: all.length, counts, failures, pairs: all.map(({ pr, round, sha40, state, reason, cr, matches, crOnly, engOnly, disputed }) => ({ pr, round, sha40, state, reason, crFindings: cr.length, matches: matches.length, crOnly: crOnly.length, engOnly: engOnly.length, disputed: disputed.length })) };
    out(argv.includes('--json') ? JSON.stringify(result, null, 1) : `shadow ${cmd}: ${all.length} rounds, ${JSON.stringify(counts)}`);
    if (budget.judgeStop) return 1;
    return failures.length && all.length === 0 ? 1 : 0;
  }

  if (cmd === 'scorecard' || cmd === 'decide') {
    const pairs = readJsonl(path.join(root, 'pairs.jsonl'));
    const labels = readJsonl(path.join(root, 'labels.jsonl'));
    const week = flag(argv, '--week', isoWeek(new Date(now)));
    // The same version the retro writes: the engine version of the checkout head. --engine-version names another one.
    const repoRoot = deps.repoRoot ?? REPO_ROOT;
    const version = flag(argv, '--engine-version', undefined) ?? deps.engineVersion ?? headVersion({ deps, cfg, git: deps.git ?? makeGit(repoRoot), repoRoot }).version;
    const holdoutFile = deps.holdoutPath ?? path.join(root, 'holdout.json');
    const holdout = existsSync(holdoutFile) ? JSON.parse(readFileSync(holdoutFile, 'utf8')) : null;
    // The frozen per-band escape baseline (fix-chains.mjs, the one writer): the rate of a band is escapes over prsMerged. A band with no row or no merged PR has none (null).
    const baselineRows = readBaselineRows(deps.escapeBaselinePath ?? path.join(stateDirOf(undefined, deps.env ?? process.env), 'escape-baseline.json'));
    const dir = path.join(root, 'scorecard');
    mkdirSync(dir, { recursive: true });
    const prevFile = path.join(dir, `${week}.json`);
    const prior = existsSync(prevFile) ? JSON.parse(readFileSync(prevFile, 'utf8')) : null;
    const bands = {};
    for (const band of ['MID', 'ELEVATED', 'HIGH', 'CRITICAL']) bands[band] = scoreBand(pairs, labels, { band, engineVersion: version, judgeVersion: flag(argv, '--judge-version', undefined), holdout, escapeBaseline: baselineRate(baselineRows, band), bar: cfg.shadow?.bar, prior: prior?.bands?.[band] });
    const card = { v: 1, week, engineVersion: version, bands };
    writeFileSync(prevFile, `${JSON.stringify(card, null, 1)}\n`);
    if (cmd === 'scorecard') { out(argv.includes('--json') ? JSON.stringify(card, null, 1) : `shadow scorecard ${week}: ${Object.entries(bands).map(([b, s]) => `${b} ${s.verdict}`).join(', ')}`); return 0; }
    const band = flag(argv, '--band', 'HIGH');
    const s = bands[band];
    if (!s) { err(`shadow decide: unknown band ${band}`); return 2; }
    appendFileSync(path.join(root, 'decisions.jsonl'), `${JSON.stringify({ ts: new Date(now).toISOString(), week, band, verdict: s.verdict, failed: s.failed })}\n`);
    if (s.verdict === 'repromote') {
      const state = deps.bandStatePath ?? path.join(root, 'band-state.json'); // local-review-shadow/, never the LR-PIN folder (main spec 5.2, 8)
      mkdirSync(path.dirname(state), { recursive: true });
      writeFileSync(state, `${JSON.stringify({ [band]: { mode: 'full', since: new Date(now).toISOString(), reason: 'engine missed real Majors or a security-tier escape' } }, null, 1)}\n`);
      out(`shadow decide ${band}: repromote`);
      return 3;
    }
    out(`shadow decide ${band}: ${s.verdict}${s.failed.length ? ` (${s.failed.join(', ')})` : ''}`);
    return 0;
  }

  err('shadow: use retro | sync | scorecard | decide');
  return 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (e) => { console.error(e.stack || e.message); process.exit(1); });
}
// foldSev and ghList stay exported for the CLI report.
export { foldSev, ghList };
