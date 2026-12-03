// The CLI review run 2 tap (card coord-seat-run2-ask; the ship-ask step is card shipask-cli-run2-step).
// pre-pr.mjs refuses a counted run 2 (a finished CLI run before it, new code since, a counted slot left) until Dave's tap for this branch and head
// is recorded. The tap is a ship-ask cli-run2 question, stored as step `cli-skip` with the key `<branch key>!run2` and the head, and is used once.
// The plain branch key of the step cli-skip is the flag skip of pre-pr-gate: a run-2 tap must never read as one, and the other way round.
// The cap override (lib/cap-override.mjs) is a different tap with its own key suffix; this file never reads or changes it.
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

/** The text of a refusal, for the step detail. */
export const noRun2TapText = () => 'no Dave tap for CLI review run 2 on this branch and head. Ask him first: node scripts/github/ship-ask.mjs cli-run2 --branch <branch> --json, pass its JSON to AskUserQuestion word for word, then run pre-pr again. The tap is single use and a push voids it.';
