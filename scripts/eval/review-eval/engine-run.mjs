// One replayed round, reviewed by the local review engine (reviewHead in local-review.mjs) instead of cursor-review.mjs runReview.
// What the replay changes about the engine run, and nothing else:
//  - the head is the round's sha (the PR's real head may be later), and the base is the round's base: the gh answer for the PR is patched;
//  - the band config comes from the current checkout, because every dataset PR predates the matrix block and the engine refuses a base config without one;
//  - the run is --fresh and --engine-here, so the record says trusted:false;
//  - records and slots go to a state folder of this run, never under a local-review/ folder (LR-PIN reads there).
// toEvalFindings turns the engine record into the { file, line, lineEnd, severity, title } shape that evaluateRuns reads.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DEFAULT_REPO, NO_FILES, prepareReview as realPrepareReview } from '../../github/cursor-review.mjs';
import { readAtSha as realReadAtSha } from '../../github/local-review/context.mjs';
import { reviewHead as realReviewHead } from '../../github/local-review.mjs';
import { defaultGh } from './github.mjs';

const CONFIG_FILE = 'review-router.config.json';

/** Duration and numeric usage summed over every attempt of a record (a retry costs too), or null when no attempt has one. */
function costOf(attempts) {
  const durations = attempts.map((a) => a.durationMs).filter((d) => typeof d === 'number');
  const usage = {};
  let any = false;
  for (const a of attempts) for (const [k, v] of Object.entries(a.usage ?? {})) if (typeof v === 'number') { usage[k] = (usage[k] ?? 0) + v; any = true; }
  return { durationMs: durations.length > 0 ? durations.reduce((x, y) => x + y, 0) : null, usage: any ? usage : null };
}

/**
 * The engine record as eval findings: { findings, funnel, withdrawn, tracePath, runId, model, cursorAgentVersion, promptSha256, durationMs, usage }.
 * Only open findings count. line is the engine's startLine (the shape evaluateRuns and the cursor-review findings file use).
 */
export function toEvalFindings(record, { tracePath = null } = {}) {
  const attempts = record.runs ?? [];
  const last = attempts.at(-1) ?? {};
  const { durationMs, usage } = costOf(attempts);
  return {
    runId: record.runId, model: record.model ?? null, cursorAgentVersion: record.cursorAgentVersion ?? null, promptSha256: record.promptSha256 ?? null,
    durationMs, usage, modelVerified: Boolean(last.modelVerified), trusted: record.trusted === true,
    funnel: record.funnel ?? null, withdrawn: record.withdrawn ?? [], tracePath,
    armId: record.armId ?? null, promptVersion: record.promptVersion ?? null, uncertainMajors: record.uncertainMajors ?? 0,
    findings: (record.findings ?? []).filter((f) => (f.status ?? 'open') === 'open').map((f) => ({
      id: f.id, file: f.file, line: f.startLine ?? null, lineEnd: f.endLine ?? f.startLine ?? null, severity: f.severity, title: f.title, confidence: f.confidence ?? null,
    })),
  };
}

/** gh with the PR answer patched to the round: head sha, base sha, not a draft, no labels (the band then comes from the files only). */
function roundGh({ gh, repo, pr, sha40, base40 }) {
  return async (args) => {
    const out = await gh(args);
    const isPull = args[0] === 'api' && String(args[1]).endsWith(`/pulls/${pr}`);
    if (!isPull) return out;
    return { ...out, draft: false, labels: [], head: { ...out.head, sha: sha40 }, base: { ...out.base, sha: base40 } };
  };
}

/**
 * The refusal of a range with no reviewable file. The engine has no such path of its own: stepRun would send an empty tree to the agent. So the prepareReview that
 * reviewHead gets throws NO_FILES on an empty tree, and reviewHead turns the throw into a refusal whose reason starts with it. A skip of that target, not a failed run.
 */
const NO_FILES_RE = new RegExp(`^${NO_FILES}:`);
const noFilesPrepare = (prepare) => async (a) => {
  const prep = await prepare(a);
  if (prep.files.length > 0) return prep;
  prep.cleanup?.();
  throw new Error(`${NO_FILES}: ${prep.ref ?? 'the range'} has no changed file that the review tree keeps: nothing to review`);
};

/** The reviewHead options of an arm (the engine's own flags). No arm: none, so a v1 run asks the engine for nothing it did not ask for before. */
const armOptions = (arm) => (arm ? { promptVersion: arm.promptVersion, model: arm.model, backend: arm.backend, arm: arm.armId } : {});

/**
 * Runs the engine on one round, or on one range target. Never throws.
 * args: { pr, sha40, base40, root, stateRoot, stateDir, ledgerPath, env, configText, repo, gh, log, bodyMode, range, arm }
 * range ('<base>..<head>', instead of pr): the gh answer is not patched, there is no PR. arm { promptVersion, model, backend, armId }: passed to reviewHead as its flags.
 * bodyMode 'withheld' (the default) keeps the PR body out of CONTEXT.md: the body of a merged PR holds the findings and their fixes. 'full' keeps it.
 * deps (tests): { reviewHead, readAtSha, readFile }
 * -> { status: 'ok' | 'incomplete' | 'failed' | 'cap' | 'skipped', reason?, reasonCode? ('no-files' on a skip), record|null, recordPath|null, tracePath|null, baseConfig: { source, sha256 } }
 */
export async function runEngine(args, deps = {}) {
  const { pr, sha40, base40, range, arm, root, stateRoot, stateDir, ledgerPath, env, configText, repo = DEFAULT_REPO, log = () => {}, bodyMode = 'withheld' } = args;
  const reviewHead = deps.reviewHead ?? realReviewHead;
  const base = deps.readAtSha ?? realReadAtSha;
  const baseConfig = { source: 'current checkout', sha256: createHash('sha256').update(configText).digest('hex') };
  const readAtSha = (r, s, p) => (p === CONFIG_FILE ? configText : base(r, s, p));
  const gh = range === undefined ? roundGh({ gh: args.gh ?? defaultGh, repo, pr, sha40, base40 }) : (args.gh ?? defaultGh);
  const target = range === undefined ? { pr } : { range };
  let res;
  try {
    res = await reviewHead({ ...target, fresh: true, engineHere: true, withholdBody: bodyMode !== 'full', evalRun: true, root, repo, ...armOptions(arm) }, { env, gh, readAtSha, stateRoot, stateDir, cursorLedger: ledgerPath, stderr: log, prepareReview: noFilesPrepare(deps.prepareReview ?? realPrepareReview) });
  } catch (err) {
    return { status: 'failed', reason: `reviewHead threw: ${err.message}`, record: null, recordPath: null, tracePath: null, baseConfig };
  }
  if (res.exit === 3) return { status: 'cap', reason: res.reason ?? 'cap reached', record: null, recordPath: null, tracePath: null, baseConfig };
  if (!res.recordPath && NO_FILES_RE.test(String(res.reason ?? ''))) return { status: 'skipped', reasonCode: 'no-files', reason: res.reason, record: null, recordPath: null, tracePath: null, baseConfig };
  if (!res.recordPath) return { status: 'failed', reason: res.skipReason ? `skipped: ${res.skipReason}` : (res.reason ?? `exit ${res.exit}`), record: null, recordPath: null, tracePath: null, baseConfig };
  let record;
  try { record = JSON.parse((deps.readFile ?? ((f) => readFileSync(f, 'utf8')))(res.recordPath)); } catch (err) {
    return { status: 'failed', reason: `cannot read the record: ${err.message}`, record: null, recordPath: res.recordPath, tracePath: null, baseConfig };
  }
  const tracePath = res.recordPath.replace(/\.json$/, '.trace.json');
  // Same rule as isComplete in local-review.mjs: an ok record that did not cover every file is 'incomplete', never ok (its Majors would score as misses).
  const done = res.exit === 0 && record.status === 'ok';
  const ok = done && record.coverage?.complete === true;
  const status = ok ? 'ok' : done ? 'incomplete' : 'failed';
  const why = record.problems?.length ? record.problems.join('; ').slice(0, 300) : (res.reason ?? (done ? 'coverage incomplete' : `record status ${record.status}`));
  return { status, ...(ok ? {} : { reason: why }), record, recordPath: res.recordPath, tracePath, baseConfig };
}
