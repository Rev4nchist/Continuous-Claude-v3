// The CLI review run 2 tap (card coord-seat-run2-ask; the ship-ask step is card shipask-cli-run2-step).
// pre-pr.mjs refuses a counted run 2 (a finished CLI run before it, new code since, a counted slot left) until Dave's tap for this branch and head
// is recorded. The tap is a ship-ask cli-run2 question, stored as step `cli-skip` with the key `<branch key>!run2` and the head, and is used once.
// The plain branch key of the step cli-skip is the flag skip of pre-pr-gate: a run-2 tap must never read as one, and the other way round.
// The cap override (lib/cap-override.mjs) is a different tap with its own key suffix; this file never reads or changes it.
// With oneTap "on" on main (card prflow-one-tap) run 2 needs no tap, one time for each branch: Dave's word for that value covers it (standingRun2 here, standingFor in
// pre-pr.mjs). The run limit, the daily cap and the cap override stay.
import { readMainConfig } from '../config-stricter.mjs';
import { decisionKey, decisionRead, decisionUse } from './decisions.mjs';

export const CLI_RUN2_LABEL = 'Run CLI review 2';
export const CLI_RUN2_KEEP_LABEL = 'Do not run it';
/** The store step of the tap. */
export const RUN2_STEP = 'cli-skip';
/** The key suffix of a cli-run2 tap. */
export const RUN2_SUFFIX = '!run2';

/** The decision key of a run-2 tap: the branch key plus the suffix. */
export const run2Key = ({ branch, repo }) => `${decisionKey({ branch, ...(repo ? { repo } : {}) })}${RUN2_SUFFIX}`;

/** The tap label that starts run 2 (the recommended suffix is allowed). */
export const isRun2Label = (label) => typeof label === 'string' && new RegExp(`^${CLI_RUN2_LABEL}(?: \\(Recommended\\))?$`).test(label);

/**
 * Claim Dave's tap for this branch and head: read the decision, check the label, use it up. { ok: true, tapAt } or { ok: false, reason }.
 * A second claim is refused (the decision is gone). Any store problem is a refusal (fail closed).
 * The use is bound to the decision that was read: `at` is its time, so a tap that another process re-recorded between the read and the use is refused.
 */
export function claimCliRun2({ branch, head }, deps = {}) {
  try {
    if (!branch || !head) return { ok: false, reason: 'no-branch-or-head' };
    const t = { step: RUN2_STEP, key: run2Key({ branch }), head: String(head).toLowerCase() };
    const d = decisionRead(t);
    if (!d || !isRun2Label(d.label)) return { ok: false, reason: 'no-decision' };
    deps.afterRead?.();
    const used = decisionUse({ ...t, label: d.label, at: d.at });
    return used.ok === true ? { ok: true, tapAt: d.at } : { ok: false, reason: used.reason ?? 'not-used' };
  } catch (err) {
    return { ok: false, reason: `store-error: ${String(err?.message ?? err).split('\n')[0]}` };
  }
}

/** What a run and preflight say when run 2 starts on that value. */
export const STANDING_TEXT = 'CLI review run 2 starts with no question (oneTap is on)';
/** Why run 2 needs the tap although the value is "on". */
export const USED_TEXT = 'oneTap is on, but this branch already had its one run 2 with no question, or a run counter of it cannot be read';
export const STALE_TEXT = 'oneTap is on, but this run did not get main from GitHub, so that value can be old. With a good fetch and the base main the next run needs no tap';
/** The reason of these two that holds for this answer of run2Needed, in brackets, or ''. */
export const whyTapText = (run2) => (run2?.used ? ` (${USED_TEXT})` : run2?.stale ? ` (${STALE_TEXT})` : '');
/** The command that gets the question. ship-ask cannot know that the run found an old main, so after such a refusal the flag asks although main says "on". */
export const askRun2Line = (run2, branch = '<branch>') => `node scripts/github/ship-ask.mjs cli-run2 --branch ${branch}${run2?.stale ? ' --gate-denied' : ''} --json`;

/**
 * True when the router config committed on refs/remotes/fork/main says oneTap "on". Never the file of a branch: a branch must not free itself from the tap. Never the local
 * main of a clone with no fork: a session can write that one. A config that cannot be read, or no main at all, is not "on", so the tap is needed as before.
 * It reads the ref as it is and does not know its age: standingFor in pre-pr.mjs asks for a good fetch by the same run.
 * `git(args)` gives { status, stdout }.
 */
export function standingRun2({ git }) {
  const main = readMainConfig({ git });
  return main.source === 'fork-main' && main.config?.oneTap === 'on';
}

/**
 * How many of these counter rows are runs that started with no tap: such a row says standing: true, written before the CLI starts. A run that died uses no slot of the run
 * limit, so without this rule paid runs could start again and again with no question. The next run needs the tap.
 */
export const standingCount = (runs) => runs.filter((r) => r?.standing === true).length;

/** The head the CLI last reviewed to the end, or null. */
export const lastReviewedOf = (runs) => [...runs].reverse().find((r) => r?.complete === true)?.head ?? null;

/**
 * Will this pre-pr run ask for the run-2 tap? One rule for the claim in pre-pr.mjs and the read-only peek (card prepr-run2-peek), in the
 * run's own order. { needed: true | false | 'unknown', reason }. `runs` is the run counter, null when it cannot be read. `limit` and `counted`
 * come from the caller (this file never imports pre-pr.mjs). A stop before the lock or in preflight needs `true`: 'unknown' goes on, and the
 * claim still fails closed. `standing` (standingFor in pre-pr.mjs) is read last, so every other reason keeps its words: true gives no tap and standing: true in the answer,
 * 'used' gives the tap and used: true, 'stale' gives the tap and stale: true.
 */
export function run2Needed({ skip = false, savedHead = false, runs, newCode, counted, limit, extraRun = false, usageBlocked = false, standing = false }) {
  const no = (reason) => ({ needed: false, reason });
  if (skip) return no('this run starts no CLI review');
  if (savedHead) return no('a saved review of this head is reused');
  if (!Array.isArray(runs)) return { needed: 'unknown', reason: 'the run counter cannot be read' };
  if (!lastReviewedOf(runs)) return no('no finished CLI run: this is run 1');
  if (newCode !== true) return no('no new code since the last reviewed head');
  if (!(counted >= 1)) return no('no counted run: this is run 1');
  if (counted >= limit) return no('both counted runs are used');
  if (extraRun) return no('the extra-run flag is refused below the limit before the claim');
  if (usageBlocked) return no('the usage read stops the run before the claim');
  if (standing === true) return { ...no(STANDING_TEXT), standing: true };
  if (standing === 'used') return { needed: true, used: true, reason: USED_TEXT };
  if (standing === 'stale') return { needed: true, stale: true, reason: STALE_TEXT };
  return { needed: true, reason: 'run 2: new code since the last reviewed head' };
}

/** True when a tap for this branch and head is on record. It reads and never uses the tap. */
export function hasRun2Tap({ branch, head }) {
  try {
    const d = decisionRead({ step: RUN2_STEP, key: run2Key({ branch }), head: String(head).toLowerCase() });
    return Boolean(d) && isRun2Label(d.label);
  } catch { return false; }
}

/** The text of a refusal, for the step detail. `run2` is the answer of run2Needed: `used` or `stale` names why the value "on" did not help. */
export const noRun2TapText = (run2) => `no Dave tap for CLI review run 2 on this branch and head${whyTapText(run2)}. Ask him first: ${askRun2Line(run2)}, pass its JSON to AskUserQuestion word for word, then run pre-pr again. The tap is single use and a push voids it.`;
