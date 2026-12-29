#!/usr/bin/env node
/**
 * ship-ask.mjs: builds the AskUserQuestion spec of one ship step and writes the offer to the decision store (pathway-flow-v2, design N1).
 * Tests: scripts/github/ship-ask.test.mjs. Store: scripts/github/lib/decisions.mjs.
 *
 * --gate-denied (open-pr, cli-run2): ask although no question is needed. For open-pr after decision-gate denied a standing create, for cli-run2 after pre-pr refused run 2.
 * Usage: node scripts/github/ship-ask.mjs <commit-and-push|open-pr|land|paid-round|cli-skip|cap-override|cli-run2> [--pr N | --branch B] [--msg file] [--usd N] [--extra-run] [--gate-denied] (--json | --text) [--facts f.json]
 *   cap-override: Dave decides to lift the CLI cap for ONE run. --usd N is the USD cap of that run (above the config cap), --extra-run lifts the per-branch
 *   run count; give one or both. The tap binds branch + head + the flag set + N and is used once by pre-pr.mjs or cr-fix.mjs (lib/cap-override.mjs).
 *   commit-and-push, open-pr, cli-skip: --branch B (default: the current branch). --msg is the commit message file (commit-and-push only).
 *   cli-skip: Dave decides to skip the CLI review for the head of a flag stamp (pre-pr.mjs --skip-cr); pre-pr-gate then accepts it once.
 *   land, paid-round: --pr N.
 *   --json   print { header, question, options: [{ label, description }] } as one JSON object. Pass it to AskUserQuestion unchanged.
 *            One of --json or --text is required (card tooling-quick-wins-1127). The hook records a tap only on the exact stored spec, and the text
 *            form joins header and question, so an ask built from it records nothing (PR 759: the first Land tap was lost). Without either flag
 *            the script exits 2 with one line and writes no offer.
 *   --text   print the human text of the question. It writes NO offer and its last line says no tap can be recorded from it. Not with --json.
 *   --facts  read the step data from a JSON file, not from git, gh and the ledger (tests). Honoured only in test mode.
 *   SHIP_ASK_STATUS_SCRIPT  replaces review-status.mjs for land (tests). Honoured only in test mode.
 *   Test mode = SHIP_ASK_TEST=1 and CCV3_DECISIONS_FILE set to a path other than the default real store.
 *   Outside test mode both are ignored, with one warning on stderr, and the real data path runs.
 * The recommended option is first and its label ends with " (Recommended)". The question has at most 3 lines (land: at most 5).
 * land starts with three lines, "Why:", "What it does:" and "You will see:" (the Problem, Change and You will see fields of the pre-pr
 * summary), only when the summary's stamp binds to the PR head. Then one line that starts with "State:".
 * With oneTap "on" and a saved card for the head (pr-card.mjs save), the card text stands in place of those lines and the tap is bound to its hash.
 * The store step of commit-and-push is `ship`. An open offer is what lets the AskUserQuestion hook record Dave's tap.
 * Exit 0 = the offer is written and the spec printed (--text: the text is printed and no offer is written). 1 = no question can be asked (the
 * reason is on stderr, nothing written). 2 = bad usage, or neither --json nor --text. 3 = internal error.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadStricterConfig, readMainConfig, stricterFromRead, viewOf } from './config-stricter.mjs';
import { cliCapOf } from './cr-paid.mjs';
import { CAP_KEEP_LABEL, CAP_LIFT_LABEL, CAP_STEP, FLAG_EXTRA, FLAG_USD, capOverrideKey, takeCapFlags } from './lib/cap-override.mjs';
import { CLI_RUN2_KEEP_LABEL, CLI_RUN2_LABEL, run2Key } from './lib/cli-run2.mjs';
import { DECISIONS_ENV, LAND_PICK_LABEL, decisionKey, decisionRowRead, decisionsPath, offerWrite } from './lib/decisions.mjs';
import { cardForQuestion, cardTapProblem } from './lib/live-card.mjs';
import { bandOf, makeGh } from './review-router.mjs';
import { CR_CENTS_PER_FILE, CR_RUN_LIMIT, carriesNewCode, crPaths, makeGit, runUsesSlot, standingFor } from './pre-pr.mjs';
import { DRAFT_REASON } from './review-status.mjs';
import { SUMMARY_REL, changeOf, hashOf, summaryFieldsOf } from './lib/pr-summary.mjs';
import { canonRepo, repoOfFolder } from './lib/repo-of-folder.mjs';
import { checkGo, readRows } from '../coordination/seat-facts.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const DEFAULT_REPO = 'Rev4nchist/Continuous-Claude-v3';
const RECOMMENDED = ' (Recommended)';
const PAID_PER_FILE = 0.25;
const PATHWAY_OF_LABEL = { 'review:none': 'none', 'review:coderabbit': 'coderabbit', 'review:deep': 'both' };

/** The ship-ask step word -> the store step. */
export const STORE_STEP = Object.freeze({ 'commit-and-push': 'ship', 'open-pr': 'open-pr', land: 'land', 'paid-round': 'paid-round', 'cli-skip': 'cli-skip', 'cap-override': CAP_STEP, 'cli-run2': 'cli-skip' });

const one = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();
const clip = (text, n) => (one(text).length > n ? `${one(text).slice(0, n - 1)}…` : one(text));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const usd = (n) => `$${Number(n).toFixed(2)}`;
const opt = (label, description, first = false) => ({ label: `${label}${first ? RECOMMENDED : ''}`, description });

// ---------- the specs: pure ----------

/** Nothing is staged, commits are ahead of fork/main and the HEAD tree is known: the one case that offers "Push only". */
const pushOnlyOf = ({ staged, ahead, headTree }) => staged === 0 && typeof ahead === 'number' && ahead > 0 && Boolean(headTree);

/** commit-and-push. data: { branch, head, headTree, staged, ahead (number or null), subject (string or null) }. */
export function shipSpec({ branch, head, headTree, staged, ahead, subject }) {
  if (pushOnlyOf({ staged, ahead, headTree })) {
    const lines = [`Push ${clip(branch, 60)} to fork? Nothing is staged.`, `No commit is made. HEAD is ${String(head ?? '').slice(0, 7)}.`, `${plural(ahead, 'commit')} ahead of fork/main.`];
    return { header: 'Push', question: lines.join('\n'), options: [
      opt('Push only', `Runs git-safe push fork ${clip(branch, 60)}. No commit is made.`, true),
      opt('Show the commits first', 'Prints git log fork/main..HEAD --oneline, then asks again.'),
      opt('Stop here', 'Nothing runs.'),
    ] };
  }
  const ready = staged > 0;
  const lines = [
    ready ? `Commit ${plural(staged, 'file')} on ${clip(branch, 60)} and push to fork?` : `Nothing is staged on ${clip(branch, 60)}.`,
    subject ? `Message: '${clip(subject, 90)}'.` : 'No commit message file was given.',
    typeof ahead === 'number' ? `${plural(ahead, 'commit')} ahead of fork/main.` : 'Commits ahead of fork/main: unknown.',
  ];
  const go = opt('Commit and push', `Runs git commit -F <msg> && git-safe push fork ${clip(branch, 60)}, joined by &&.`, ready);
  const diff = opt('Show the diff first', 'Prints git diff --cached --stat and the message, then asks again.');
  const stop = opt('Stop here', 'Nothing runs. The work stays uncommitted.', !ready);
  return { header: 'Commit', question: lines.join('\n'), options: ready ? [go, diff, stop] : [stop, diff] };
}

const ageText = (min) => (min < 60 ? `${min} min` : `${Math.round(min / 60)} h`);

/** open-pr when the stamp names this head. data: { branch, head, stampHead, stampAt, now, rows, fails, change, cliDetail, costUsd }. change is the Change sentence of the summary, or null. */
export function openPrSpec(d) {
  const min = Math.max(0, Math.round((Date.parse(d.now) - Date.parse(d.stampAt)) / 60000));
  // The Change sentence replaces the CLI cost line. With no summary for this stamp the CLI line stays.
  const second = d.change ? `Change: ${clip(d.change, 140)}` : `CLI: ${clip(d.cliDetail ?? 'no CLI result in the stamp', 100)} pre-pr cost ${usd(d.costUsd ?? 0)}.`;
  const lines = [
    `pre-pr passed at ${String(d.head).slice(0, 7)}, ${ageText(min)} ago (${plural(d.rows, 'row')} checked, ${d.fails} failed).`,
    second,
    `Open a draft PR for ${clip(d.branch, 60)} on fork?`,
  ];
  return { header: 'Open PR', question: lines.join('\n'), options: [
    opt('Open draft PR', 'Runs gh api .../pulls -X POST -F draft=true -F body=@<file>. pre-pr-gate still checks the stamp.', true),
    opt('Show the PR body first', 'Prints the body file, then asks again.'),
    opt('Stop here', 'No PR opens.'),
  ] };
}

const RERUN_CMD = 'Runs node scripts/github/pre-pr.mjs --body <file>.';
const PER_FILE = usd(CR_CENTS_PER_FILE / 100);

/**
 * open-pr when no PR can open: no stamp, a failed row, or a head that moved. data: { branch, head, stampHead, fails, capLeftUsd, capWhy }.
 * capLeftUsd is a number when the cap and the ledger read. Else capWhy says why (card coord-shipask-cap-unknown), and the text says what pre-pr then does:
 *   'config'  the review config cannot be read: pre-pr stops at its config read, no gate, no CLI review, no cost.  Stop here first.
 *   'ledger'  the paid ledger cannot be read: the CLI step of pre-pr fails, no CLI review starts.                    Stop here first.
 *   'no-key'  no daily cap is set: pre-pr runs the CLI with no daily cap; free only while the included reviews last.  Re-run first.
 * An unknown capWhy is treated as 'config' (the safe side: no CLI run is promised).
 */
export function rerunPrePrSpec({ branch, head, stampHead, fails, capLeftUsd, capWhy }) {
  const why = !stampHead ? `No pre-pr stamp for ${clip(branch, 60)}.`
    : fails > 0 ? `The pre-pr stamp has ${plural(fails, 'failed row')}.`
      : `The head moved: the stamp is for ${String(stampHead).slice(0, 7)}, the branch is at ${String(head).slice(0, 7)}.`;
  const need = 'A draft PR needs a pre-pr stamp for the pushed head.';
  const stop = (first, text) => opt('Stop here', text, first);
  if (typeof capLeftUsd === 'number') {
    return { header: 'Open PR', question: `${why}\n${need}\nRe-run pre-pr first?`, options: [
      opt(`Re-run pre-pr (up to ${usd(capLeftUsd)} CLI)`, `${RERUN_CMD} The CLI review is free inside the hourly allowance.`, true),
      stop(false, 'No PR opens.'),
    ] };
  }
  if (capWhy === 'no-key') {
    return { header: 'Open PR', question: `${why}\n${need}\nRe-run pre-pr first?`, options: [
      opt('Re-run pre-pr (no daily CLI cap set)', `${RERUN_CMD} No daily cap applies. The CLI review is free only while included reviews last, then ${PER_FILE} a file.`, true),
      stop(false, 'No PR opens.'),
    ] };
  }
  if (capWhy === 'ledger') {
    return { header: 'Open PR', question: `${why}\n${need} The paid CLI ledger cannot be read.\nRe-run pre-pr anyway?`, options: [
      stop(true, 'No PR opens. Fix the paid ledger first.'),
      opt('Re-run pre-pr anyway', `${RERUN_CMD} The CLI step fails, so no CLI review starts.`),
    ] };
  }
  return { header: 'Open PR', question: `${why}\n${need} The review config cannot be read.\nRe-run pre-pr anyway?`, options: [
    stop(true, 'No PR opens. Fix the review config first.'),
    opt('Re-run pre-pr anyway', `${RERUN_CMD} It stops at the config read: no gate runs, no CLI review, no cost.`),
  ] };
}

/** The tap that lets pre-pr-gate accept a flag skip (pre-pr-gate.ts CLI_SKIP_LABEL). */
export const CLI_SKIP_LABEL = 'Skip the CLI review for this head';
export const CLI_KEEP_LABEL = 'Keep the CLI review';

/**
 * cli-skip: Dave decides that the CodeRabbit CLI review is skipped for this head. data: { branch, head, runsSpent, unreviewed }.
 * The skip is recommended only when the run cap is spent (2 runs): no CLI path is left. Else keeping the review is first.
 */
export function cliSkipSpec(d) {
  const spent = Number(d.runsSpent) || 0;
  // Missing coverage is not zero coverage: with no counter row that holds a count, the text says the coverage is unknown (CodeRabbit, PR 576).
  const known = Number.isInteger(d.unreviewed);
  const unreviewed = known ? d.unreviewed : 0;
  const lines = [
    `The CodeRabbit CLI review of ${clip(d.branch, 60)} at ${String(d.head).slice(0, 7)} did not finish.`,
    known ? `${plural(spent, 'CLI run')} spent of 2; the CLI left ${plural(unreviewed, 'file')} unreviewed.` : `${plural(spent, 'CLI run')} spent of 2; the files the CLI left unreviewed are unknown (no coverage count on record).`,
    'Skip the CLI review for this head and open the PR?',
  ];
  const skip = opt(CLI_SKIP_LABEL, 'pre-pr-gate lets the flag stamp open the PR once for this branch and head. A push voids this answer.', spent >= 2);
  const keep = opt(CLI_KEEP_LABEL, 'The PR stays blocked. Fix the findings, run pre-pr again.', spent < 2);
  return { header: 'CLI skip', question: lines.join('\n'), options: spent >= 2 ? [skip, keep] : [keep, skip] };
}

/** The tap that lets pre-pr start the CLI review run 2 (card shipask-cli-run2-step). The labels and the key live in lib/cli-run2.mjs, which pre-pr.mjs reads too. */
export { CLI_RUN2_KEEP_LABEL, CLI_RUN2_LABEL };

/**
 * cli-run2: Dave decides that pre-pr may start a real CLI review run 2 on a branch that has no PR yet. data: { branch, head, lastReviewed, files (a number or null), standing }.
 * With `standing` 'used' or 'stale' one more line says why he gets the question although oneTap is on.
 * The question is built only when pre-pr would start a run (planOf checks that). The cost is the unfiltered file count x the per-file price, as in cap-override.
 */
export function cliRun2Spec(d) {
  const known = Number.isInteger(d.files);
  const cost = known ? `${plural(d.files, 'file')} x ${usd(PAID_PER_FILE)} = up to ${usd(d.files * PAID_PER_FILE)}` : 'file count unknown, cost unknown';
  const lines = [
    `CLI review run 2 of ${CR_RUN_LIMIT} for ${clip(d.branch, 60)} at ${String(d.head).slice(0, 7)}: new code since ${String(d.lastReviewed).slice(0, 7)}, the last reviewed head.`,
    `pre-pr starts a real CLI run and uses the last counted run on this branch. Cost: ${cost}.`,
    ...(d.standing === 'used' ? ['The plain card is on, but this branch already had its one second review with no question, or its record cannot be read.'] : []),
    ...(d.standing === 'stale' ? ['The plain card is on, but the check did not get the newest main from GitHub, so that value can be old.'] : []),
    'Run the CLI review now?',
  ];
  return { header: 'CLI run 2', question: lines.join('\n'), options: [
    opt(CLI_RUN2_LABEL, 'pre-pr runs the CodeRabbit CLI on this head. A push voids this answer.', true),
    opt(CLI_RUN2_KEEP_LABEL, 'No CLI run starts. Nothing is spent.'),
  ] };
}

/** Two sentences for a bad checkout config: what cr-fix does (the main side decides) and that pre-pr stops. '' when the main side could not be read. */
function crFixSentence(crFixCap, mainSource) {
  const unreadable = /unreadable|git-error/.test(String(mainSource));
  const fix = typeof crFixCap === 'number'
    ? (crFixCap === 0 && mainSource === 'none' ? `cr-fix has no main config to compare, so its cap is ${usd(0)}.`
      : crFixCap === 0 && unreadable ? `cr-fix cannot read the main config, so its cap is ${usd(0)}.`
        : `cr-fix runs under the main cap ${usd(crFixCap)}.`)
    : crFixCap === null ? 'cr-fix runs with no cap, as main sets none.' : '';
  return fix ? `${fix} pre-pr stops at its config read, so the tap lifts nothing for pre-pr.` : '';
}

/**
 * cap-override (card coord-cap-override, PART B): Dave decides to lift the CLI cap for ONE run. data: { branch, head, usd (a number or null),
 * extraRun (boolean), total (today's paid CLI spend), cap (the config daily cap, or null), files, estimateUsd }. The question names the exact flag
 * set and the USD value; the tap binds branch + head + that flag set + value and is used once (lib/cap-override.mjs, decision-gate capOverrideDeny).
 * Keeping the cap is first and spends nothing.
 */
export function capOverrideSpec(d) {
  const flags = [d.usd != null ? `${FLAG_USD} ${d.usd}` : '', d.extraRun ? FLAG_EXTRA : ''].filter(Boolean).join(' and ');
  const capKnown = typeof d.cap === 'number';
  const capText = capKnown ? `the ${usd(d.cap)} daily cap` : d.capWhy === 'config' ? 'a daily cap that cannot be read' : 'no daily cap';
  // Without a cap, cliCapOf keeps the cap null: the USD flag changes nothing. Only the run count flag acts (card coord-shipask-cap-unknown).
  // A bad checkout config (card coord-cap-unreadable-agree): cr-fix runs under the main side's cap, pre-pr stops. The USD flag then acts for cr-fix.
  const crFixNote = !capKnown && d.capWhy === 'config' ? crFixSentence(d.crFixCap, d.mainSource) : '';
  const usdIdle = !capKnown && d.usd != null && typeof d.crFixCap !== 'number';
  // An unknown value (null) is printed as unknown: never as $0.00 or 0 files. A real zero stays zero.
  const known = (v) => typeof v === 'number' && Number.isFinite(v);
  const spend = known(d.total) ? usd(d.total) : 'unknown';
  const filesText = Number.isInteger(d.files) ? plural(d.files, 'file') : 'unknown files';
  const estimate = known(d.estimateUsd) ? usd(d.estimateUsd) : 'unknown';
  const lines = [
    `The CLI review of ${clip(d.branch, 60)} at ${String(d.head).slice(0, 7)} is stopped by a cap. Today's paid CLI spend is ${spend} against ${capText}; ${filesText}, up to ${estimate}.`,
    `${crFixNote ? `${crFixNote} ` : ''}Flags for one run: ${flags} (${[d.usd != null ? 'the USD cap' : '', d.extraRun ? 'the run count' : ''].filter(Boolean).join(' and ')}).${usdIdle ? ' The USD flag lifts nothing without a cap.' : ''}`,
    'Lift the cap for this one run?',
  ];
  return { header: 'CLI cap', question: lines.join('\n'), options: [
    opt(CAP_KEEP_LABEL, 'The cap stays. No flag runs.', true),
    opt(CAP_LIFT_LABEL, `The command with exactly these flags may run once for this branch and head. A push voids this answer.${usdIdle ? ' The USD flag changes nothing here.' : ''}`),
  ] };
}

const LAND_LABELS = ['Land now', 'Land when READY', 'Keep open', 'Return to draft'];
const NO_SUMMARY = 'What it does: no checked summary for this head. Read the PR body before you answer.';
const SUMMARY_MAX = 200;

const WITHHELD = 'text withheld (it reads like the state line or an option). Read the PR body.';

// Control, format, private-use and lone surrogate characters, and the line and paragraph separators. None may reach the question:
// a zero-width or bidi character can hide the start of a field, and a separator can add a line.
// Also the blank-looking letters (braille blank, Hangul fillers) that draw as nothing and could pad a row (aegis minor 2, card land-tap-plain-description).
const UNSAFE_CHARS = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Zl}\p{Zp}⠀ᅟᅠㅤﾠ]/gu;
/** Text in one plain form: NFKC (full-width letters become ASCII), no unsafe character, one line, single spaces. */
const plainOf = (text) => one(String(text ?? '').normalize('NFKC').replace(UNSAFE_CHARS, ' '));
// READY or NOT READY as the first word, after any run of characters that are not letters or digits ("**READY**", "- NOT READY").
const STARTS_AS_STATE = /^[^\p{L}\p{N}]*(?:not[^\p{L}\p{N}]+ready|ready)(?![\p{L}\p{N}])/iu;
/** clip by code point: a cut never leaves half a character (the ledger needs the question word for word). */
function clipPoints(text, n) {
  const points = [...text];
  return points.length > n ? `${points.slice(0, n - 1).join('')}…` : text;
}

/**
 * One summary field as one line of at most SUMMARY_MAX characters, or null when the field is empty. The text comes from a file the building
 * session wrote and shows above the machine facts. A field that could pose as them is not shown: one that holds an option label, or starts
 * with READY, NOT READY (also behind punctuation, an invisible character or full-width letters), or holds "state:" anywhere.
 * Its line says WITHHELD, so Dave sees that a text was there.
 */
function summaryLine(text) {
  const t = plainOf(text);
  if (!t) return null;
  const low = t.toLowerCase();
  const poses = STARTS_AS_STATE.test(t) || /state\s*:/i.test(t) || LAND_LABELS.some((l) => low.includes(l.toLowerCase()));
  return poses ? WITHHELD : clipPoints(t, SUMMARY_MAX);
}

// Card land-tap-plain-description. A builder row that states a machine fact (band, mergeable, open thread) is withheld: the State line is the only place for them.
const MACHINE_FACT = /\bband\b|\bmergeable\b|\bopen threads?\b/i;
// A line of the review-pick screen itself: its recommendation, its slot line and its option labels (aegis minor 1).
const PICK_LINE = /recommended\s*:|coderabbit\s+slot\s*:|\(recommended\)|keep as draft|land on ci|land when ready|coderabbit now|coderabbit review|coderabbit \+ greptile|may cost up to/i;
/** summaryLine, and a row that holds a machine fact reads WITHHELD (it adds no line). A pick row also withholds text that poses as the pick screen. */
function builderLine(text, forPick = false) {
  const line = summaryLine(text);
  const plain = plainOf(text);
  return line && line !== WITHHELD && (MACHINE_FACT.test(plain) || (forPick && PICK_LINE.test(plain))) ? WITHHELD : line;
}
/**
 * True when a line of a PR card (pr-card.mjs) must not stand on Dave's question: a builder row with this text reads WITHHELD, or the text holds a character that draws as
 * nothing, a full-width letter or a run of spaces. The card rules are the rules of the rows that the card takes the place of.
 */
export function posesOnScreen(text) {
  const t = String(text ?? '');
  return t.replace(UNSAFE_CHARS, '') !== t || /[\uff00-\uffef]|\s{2}/.test(t) || builderLine(t, true) === WITHHELD;
}
/** Not included: n/a, tbd and a dash read "not written"; "none" reads "nothing named."; any other text is a builder row. */
function notIncludedLine(text, forPick = false) {
  const t = plainOf(text);
  if (!t) return null;
  if (/^(?:n\/a|tbd|-)$/i.test(t)) return 'not written';
  if (/^none\.?$/i.test(t)) return 'nothing named.';
  return builderLine(text, forPick);
}
const LAND_ROWS = [['Why', 'problem'], ['What it does', 'change'], ['How you use it', 'youWillSee'], ['Impact', 'impact'], ['What it does not do', 'notIncluded']];
const PICK_ROWS = LAND_ROWS.filter(([, key]) => key !== 'impact');
/** The rows of the plain block, one line each, in order. A row with no text is not there. */
function blockRows(summary, keys, forPick = false) {
  const rows = keys.map(([label, key]) => {
    const text = key === 'notIncluded' ? notIncludedLine(summary?.[key], forPick) : builderLine(summary?.[key], forPick);
    return text ? `${label}: ${text}` : null;
  });
  return rows.filter(Boolean);
}

/**
 * The description lines of the Land question: Why, What it does, How you use it, Impact, What it does not do (card land-tap-plain-description).
 * At most five lines, so the State line and the last line make seven. With no field at all: the one NO_SUMMARY line.
 */
function describeLines(summary) {
  const lines = blockRows(summary, LAND_ROWS);
  return lines.length > 0 ? lines : [NO_SUMMARY];
}

/**
 * The four rows of the review-pick question (Why, What it does, How you use it, What it does not do). With no summary, or none with text, the one NO_SUMMARY line:
 * a HIGH or CRITICAL pick that skips the Land question must not read as silence (counsel T3).
 */
export function reviewBlockLines(summary) {
  const lines = blockRows(summary, PICK_ROWS, true);
  return lines.length > 0 ? lines : [NO_SUMMARY];
}

/** reviewBlockLines for a PR head and its branch, read from the checked pre-pr summary of this repo's checkouts. Never throws: any error is the NO_SUMMARY line. */
export function reviewBlockFor(prHead, branch) {
  try {
    return reviewBlockLines(summaryOf(prHead, branch).summary);
  } catch { return reviewBlockLines(null); }
}

// A file name goes on the State line only when it is made of plain path characters. The PR author picks file names (.githooks/** is a forced-HIGH path),
// so a name with a space, a quote, a bracket or a dot-space can not carry a fake sentence onto the screen.
const PLAIN_PATH = /^[A-Za-z0-9._\-/@+]{1,80}$/;
const NAMED_MAX = 3;

/** At most NAMED_MAX plain file names, then "and N more". A name that is not plain reads "(unusual name)". */
function namedFiles(names) {
  const all = [...new Set(names)].map((n) => (PLAIN_PATH.test(String(n)) ? String(n) : '(unusual name)'));
  const shown = all.slice(0, NAMED_MAX).join(', ');
  return all.length > NAMED_MAX ? `${shown} and ${all.length - NAMED_MAX} more` : shown;
}

/** Why a CRITICAL band is CRITICAL: the risk:high label, a trust-boundary file, or else an r3 path. */
function criticalWhy(b) {
  if (b.labelHigh) return ', the risk:high label';
  if (b.trustFiles?.length) return `, trust-boundary file ${namedFiles(b.trustFiles)}`;
  return ', an r3 path';
}

/** The band of a PR on the State line, from a bandOf result: band, score and what raised it. A missing band reads "Band unknown." */
function bandText(b) {
  if (!b?.band) return 'Band unknown.';
  const named = namedFiles([...(b.securityTier ?? []), ...(b.forceHighFiles ?? [])]);
  const forced = b.forcedHigh && named ? `, forced HIGH by ${named}` : '';
  const critical = b.band === 'CRITICAL' && b.L ? criticalWhy(b) : '';
  return `Band ${plainOf(b.band)} (score ${plainOf(b.score)}: ${plainOf(b.G ?? 0)} gate file(s)${b.C ? ', a review config file' : ''}${b.K ? ', logic code' : ''}${forced}${critical}).`;
}

const SUGGEST_NOT_READ = 'Suggestions: not read (no checked stamp for this head).';

/** The last line of a READY screen: the advisory findings, or a defined line when none were read. Each item passes summaryLine, then the joined line is cut at SUMMARY_MAX. */
function suggestionLine(suggestions) {
  if (!Array.isArray(suggestions)) return SUGGEST_NOT_READ;
  const items = suggestions.filter((s) => typeof s === 'string').map(summaryLine).filter(Boolean);
  if (items.length === 0) return 'Suggestions, not blocking: none.';
  const text = clipPoints(items.join('; '), SUMMARY_MAX);
  return `Suggestions, not blocking: ${text}${/[.…]$/.test(text) ? '' : '.'}`;
}

/**
 * The advisory rows of a pre-pr stamp as short lines: coderabbit, osv, zizmor, pssa. null when the stamp has no rows to read. A step that did not run reads
 * "not run", never "0 findings". A failing gate and the engine row are never suggestions: only these four advisory steps are.
 */
export function suggestionsOf(results) {
  if (!Array.isArray(results)) return null;
  const rowOf = (step) => results.find((r) => r?.step === step);
  const detailOf = (row) => String(row?.detail ?? '');
  const out = [];
  // coderabbit: PASS with a count is the count; FAIL is "failed" (the CLI ran and stopped, with the count it read when the detail holds one); a SKIP or no row is "not run".
  const cr = rowOf('coderabbit');
  const count = /^(?:the CLI did not finish[^;]*; the )?(\d+) finding\(s\)(?: \(([^)]*)\))?/.exec(detailOf(cr));
  const found = count ? `${count[1]} finding${count[1] === '1' ? '' : 's'}${count[2] ? ` (${count[2]})` : ''}` : null;
  if (cr?.status === 'PASS') out.push(found ? `coderabbit ${found}` : 'coderabbit ran (read the stamp)');
  else if (cr?.status === 'FAIL') out.push(found ? `coderabbit failed after ${found}` : 'coderabbit failed');
  else out.push('coderabbit not run');
  // osv: the "new N" of its own line only ("N high/unscored advisory group(s) in M lockfile(s), baseline B, new N, ..."). Any other detail is a skip note.
  const osv = rowOf('osv');
  if (osv) {
    const fresh = /^\d+ high\/unscored advisory group\(s\) in \d+ lockfile\(s\), baseline \d+, new (\d+)\b/.exec(detailOf(osv))?.[1];
    out.push(fresh === undefined ? 'osv not run' : `osv ${fresh} new`);
  }
  // zizmor and pssa: a skip note reads "not run"; any other detail is shown cut to 60 characters.
  for (const step of ['zizmor', 'pssa']) {
    const row = rowOf(step);
    if (!row) continue;
    out.push(/^(skipped|skip)\b|\bnot found\b|\bnot installed\b/i.test(detailOf(row).trim()) ? `${step} not run` : `${step} ${clip(plainOf(row.detail), 60)}`);
  }
  return out;
}

/**
 * True when no option of a Land question with a PR card may be Recommended: the card says so (HIGH, CRITICAL, a critical file, or a check that was not green when it was
 * made), or the band now is not one of the three low ones. A missing word counts as true.
 */
const holdsFirst = (d) => d.card.row?.hold !== false || !['LOW', 'MID', 'ELEVATED'].includes(d.band?.band);

// Card app-one-click (Dave, 2026-12-27): the Land click of an app PR also marks its draft ready (the decision gate reads the tap, land-pr.ps1 still waits for READY).
const GREPTILE_WAITS_FOR_READY = /^no Greptile check on the head commit yet\b/;
/** A reason that a draft carries only because it is a draft: it ends when the PR is ready. GitHub answers clean, draft or blocked for the merge state of a green draft. */
const isDraftOnly = (reason) => reason === DRAFT_REASON || /^mergeable_state is "(?:draft|blocked)"$/.test(reason) || GREPTILE_WAITS_FOR_READY.test(reason);

/** Why no Land question is asked for a draft, or null for an app draft that only waits for its ready step. A CCv3 draft always gets the old text. */
function draftRefusal(data, pr) {
  if (!data.repo) return `PR #${pr} is a draft. Call pr_checkpoint {pr} first: land needs a ready PR.`;
  const reasons = [].concat(data.reasons ?? []);
  if (!reasons.includes(DRAFT_REASON)) return `PR #${pr} is a draft, and its status does not say so. Read node '${HERE.replace(/\\/g, '/')}/review-status.mjs' ${pr} --repo ${data.repo} first.`;
  const open = reasons.filter((r) => !isDraftOnly(r));
  return open.length === 0 ? null : `PR #${pr} is a draft that is not green yet: ${open.map(plainOf).join('; ')}. Ask the Land question again when this is done.`;
}

/** The Land question of an app draft with green checks: the question of landSpec, with a last line and a first option that name the ready step. */
function draftLandSpec(d) {
  const spec = landSpec(d);
  const review = d.reasons.some((r) => GREPTILE_WAITS_FOR_READY.test(r)) ? ' The Greptile review starts then, and the land waits for it.' : '';
  const lines = [...spec.question.split('\n').slice(0, -1), `This is a draft with green checks. The Land click also marks it ready.${review}`];
  return { ...spec, question: lines.join('\n'), options: [
    opt('Land when READY', 'Marks the draft ready for review, then runs land-pr.ps1 once READY is true for this head. The land is for this head only: a push needs a new Land click.', true),
    opt('Keep open', 'Nothing runs. The PR stays a draft.'),
  ] };
}

/** land. With `card` ({ text, tree, row }, lib/live-card.mjs) the card text stands in place of the description lines. data: { pr, head, ready, reasons, mergeable, unresolved, pathway, by, summary, band, suggestions }. summary is { problem, change, youWillSee, impact, notIncluded } of the pre-pr summary that binds to this exact head and branch, or null (the NO_SUMMARY line). band is the bandOf result for the PR files, or null. suggestions is suggestionsOf of the stamp, or null. */
export function landSpec(d) {
  const state = d.ready ? 'READY' : 'NOT READY';
  const review = d.noBot ? 'no bot reviews this repo' : d.pathway ? `review ${d.pathway}${d.by ? `, recorded by ${d.by}` : ''}` : 'no review recorded';
  // The description first, then the machine facts on one line that starts with "State:", then one last line: every blocker (never cut) or the suggestions. At most 7 lines.
  const blockers = [].concat(d.reasons ?? []).map(plainOf).filter(Boolean);
  const lines = [
    ...(d.card ? [d.card.text] : describeLines(d.summary)),
    `State: PR #${d.pr} is ${state} at ${String(d.head).slice(0, 7)}: mergeable ${d.mergeable ?? 'unknown'}, ${plural(d.unresolved ?? 0, 'open thread')}. ${bandText(d.band)} Review: ${review}.`,
    d.ready ? suggestionLine(d.suggestions) : `Not ready: ${blockers.length ? blockers.join('; ') : 'no reason given'}.`,
  ];
  const hold = Boolean(d.card) && holdsFirst(d);
  const go = d.ready ? opt('Land now', 'Runs land-pr.ps1 for this head. A push voids this answer.', !hold) : opt('Land when READY', 'Run land-pr.ps1 once READY is true for this head. A push voids this answer.', !hold);
  const keep = opt('Keep open', 'Nothing runs. The PR stays open.');
  return { header: 'Land', question: lines.join('\n'), options: [...(hold ? [keep, go] : [go, keep]), opt('Return to draft', 'Runs gh pr ready --undo. The review pick starts again.')] };
}

/** paid-round. data: { pr, round, files, today, paidRounds, verdict ('ALLOW'|'ESCALATE'|null), reasons, reason, caps: { round, day, rounds }, mergeOnly, from, head }. mergeOnly (from cr-paid) makes it a full review. */
export function paidRoundSpec(d) {
  const caps = d.caps ?? { round: 5, day: 15, rounds: 2 };
  // The price counts the UNFILTERED files (`total`): path_filters billing is unproven, and `cr-paid.mjs post` compares its cost with the label on that count.
  const billed = Number.isInteger(d.total) ? d.total : d.files;
  const cost = typeof billed === 'number' ? billed * PAID_PER_FILE : null;
  const allow = d.verdict === 'ALLOW';
  const verdict = allow ? 'cr-paid says ALLOW.'
    : d.verdict === 'ESCALATE' ? `cr-paid says ESCALATE: ${clip((d.reasons ?? []).join('; '), 100)}. No paid round is offered: it is over the cap.`
      : `cr-paid gave no verdict: ${clip(d.reason ?? 'unknown', 80)}. No paid round is offered without an ALLOW.`;
  // A head that only merges main over a reviewed commit: the paid round is a FULL review of every PR file (cr-paid.mjs mergeOnly). The text equals FULL_PAID_COMMENT there; a test pins the two.
  const full = d.mergeOnly === true;
  const kind = full ? 'a full review of ' : '';
  const lines = [
    cost === null ? `PR #${d.pr}: a paid CodeRabbit round costs ${usd(PAID_PER_FILE)} a file, size unknown.` : `PR #${d.pr}: paid CodeRabbit round ${d.round ?? '?'}, ${kind}${plural(billed, 'file')} x ${usd(PAID_PER_FILE)} = up to ${usd(cost)}.`,
    ...(full ? [`Head ${String(d.head ?? '').slice(0, 7)} only merges main over the reviewed ${String(d.from ?? '').slice(0, 7)}. The plain request gets "already reviewed", so this round asks for the full form.`] : []),
    `Today ${usd(d.today ?? 0)} of ${usd(caps.day)}. Paid rounds on this PR ${d.paidRounds ?? 0} of ${caps.rounds}. Round cap ${usd(caps.round)}.`,
    verdict,
  ];
  const free = opt('No, keep it free', 'Posts nothing. The PR keeps its free-slot path.', true);
  const paidText = full ? '@coderabbitai full review --use-credits' : '@coderabbitai review --use-credits';
  // Dave 2026-11-06: a paid round is offered only on cr-paid ALLOW. ESCALATE and a missing verdict get no pay row.
  const rows = allow ? [free, opt(`Yes, pay up to ${usd(cost ?? 0)}`, `Then run node scripts/github/cr-paid.mjs post --pr ${d.pr}: it records the round, then posts ${paidText}. The price is a cap: a higher cost at the post is refused.`)]
    : [free, opt('Stop here', 'Posts nothing. The reason is in the question above.')];
  return { header: 'Paid round', question: lines.join('\n'), options: rows };
}

// ---------- the data: git, gh, ledger ----------

function git(args, cwd) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? r.stdout.trim() : null;
}

// One answer per folder: the question asks for the top folder many times, and each answer is a git call.
const topCache = new Map();
const topOf = () => { const cwd = process.cwd(); if (!topCache.has(cwd)) topCache.set(cwd, git(['rev-parse', '--show-toplevel'], cwd) ?? ROOT); return topCache.get(cwd); };

/**
 * The head of branch B: refs/heads/B, else fork/B. `null` when neither exists.
 * With no --branch, or when B is the checked-out branch, the head is HEAD and the tree is the index (what a commit would hold).
 * With another branch, the head and the tree are those of the ref, never of the checkout.
 */
function branchTarget(branch, cwd) {
  const current = git(['branch', '--show-current'], cwd);
  if (branch === undefined || branch === current) return { name: current, head: git(['rev-parse', 'HEAD'], cwd), tree: git(['write-tree'], cwd), headTree: git(['rev-parse', 'HEAD^{tree}'], cwd), ref: 'HEAD' };
  for (const ref of [`refs/heads/${branch}`, `refs/remotes/fork/${branch}`]) {
    const head = git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], cwd);
    if (head) { const tree = git(['rev-parse', `${ref}^{tree}`], cwd); return { name: branch, head, tree, headTree: tree, ref }; }
  }
  return { name: branch, head: null, tree: null, ref: null, missing: true };
}

/** { branch, head, tree, headTree, staged, ahead, subject } of --branch B (default: the checkout in the cwd). `missing` is set when B has no ref. */
export function gatherShip({ branch, msg }) {
  const cwd = process.cwd();
  const t = branchTarget(branch, cwd);
  const staged = (git(['diff', '--cached', '--name-only'], cwd) ?? '').split('\n').filter(Boolean).length;
  const ahead = t.ref ? git(['rev-list', '--count', `fork/main..${t.ref}`], cwd) : null;
  let subject = null;
  try { subject = msg ? readFileSync(msg, 'utf8').split(/\r?\n/)[0] : null; } catch { /* no message file */ }
  return { branch: t.name, head: t.head, tree: t.tree, headTree: t.headTree ?? null, staged, ahead: ahead === null ? null : Number(ahead), subject, missing: t.missing === true };
}

/** The stamp of the checkout at root (default: this checkout), or null. */
function readStamp(root = topOf()) {
  try { return JSON.parse(readFileSync(path.join(root, '.claude', 'cache', 'pre-pr', 'stamp.json'), 'utf8')); } catch { return null; }
}

const costOfDetail = (detail) => Number(/billed \$([0-9.]+)/.exec(detail ?? '')?.[1] ?? 0);

/**
 * The CLI daily cap pre-pr ENFORCES for the checkout at `root`: its config file made stricter by fork/main (loadStricterConfig, as pre-pr reads it), not the
 * checkout file alone. A checkout cap of 6 over a fork/main cap of 3 is 3; with no main ref at all it is 0. Null when the config cannot be read or has no cap.
 */
export function stricterCapOf(root) {
  return capStateOf(root).cap;
}

/**
 * Why the cap is or is not known (card coord-shipask-cap-unknown): { kind, cap }.
 *   'known'   cap is a number (no main ref at all is cap 0).
 *   'no-key'  the config reads and no valid coderabbit.cli_daily_cap_usd is set: pre-pr runs the CLI with no daily cap.
 *   'config'  the checkout config is missing or not a JSON object: loadStricterConfig throws and pre-pr stops at its config read.
 */
export function capStateOf(root) {
  const gitIn = (args) => { const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 }); return { status: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }; };
  try {
    const cap = viewOf(loadStricterConfig({ root, git: gitIn, readFile: readFileSync })).cap;
    return cap === null ? { kind: 'no-key', cap: null } : { kind: 'known', cap };
  } catch { return { kind: 'config', cap: null, ...crFixCapOf(gitIn) }; }
}

/**
 * The cap cr-fix applies when the checkout config is unreadable (card coord-cap-unreadable-agree): readCliCap in cr-fix.mjs reads a bad checkout as an
 * empty branch config, so the main side decides: the main cap, 0 for an unreadable or missing main, none (null) for a main with no cap key. pre-pr
 * does not do this: loadStricterConfig throws and pre-pr stops. { crFixCap, mainSource }; both undefined when the main side cannot be read at all.
 */
function crFixCapOf(gitIn) {
  try {
    const read = readMainConfig({ git: gitIn });
    return { crFixCap: cliCapOf(stricterFromRead(read, {})), mainSource: read.source };
  } catch { return {}; }
}

/** { usd, why }: the CLI daily cap left today in dollars (why null), or usd null and why 'config', 'no-key' or 'ledger' (the paid ledger cannot be read). */
async function capLeft() {
  const state = capStateOf(topOf());
  if (state.kind !== 'known') return { usd: null, why: state.kind };
  try {
    const { cliTodayOf } = await import('./cr-paid.mjs');
    return { usd: Math.max(0, state.cap - cliTodayOf().total), why: null };
  } catch { return { usd: null, why: 'ledger' }; }
}

/** The text of the summary file under root, only when the stamp's summary row is PASS and the file is the one the stamp hashed (stamp.summary_sha256). Else null. */
function checkedSummaryText(stamp, root = topOf()) {
  try {
    if (!stamp?.summary_sha256) return null;
    // PASS, or a NOTE the check marked ok (an older Head, a long sentence). A NOTE that hides a real problem has no summary_ok.
    if (!Array.isArray(stamp.results) || !(stamp.summary_ok === true || stamp.results.find((r) => r.step === 'summary')?.status === 'PASS')) return null;
    const text = readFileSync(path.join(root, SUMMARY_REL), 'utf8');
    return hashOf(text) === stamp.summary_sha256 ? text : null;
  } catch { return null; }
}

/** The Change sentence of the checked summary of this checkout, or null. */
const readChange = (stamp) => changeOf(checkedSummaryText(stamp));

const SHA = /^[0-9a-f]{7,40}$/i;
// The summary lookup must never stop the question: each of its git calls ends after this time, and a call that did not end is a failure.
const SUMMARY_GIT_MS = 10000;
const gitQuick = (args, cwd) => spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, timeout: SUMMARY_GIT_MS });
const gitOk = (args, cwd) => gitQuick(args, cwd).status === 0;
/** stdout of a git call inside the time limit, or null. */
const gitText = (args, cwd) => { const r = gitQuick(args, cwd); return r.status === 0 ? r.stdout.trim() : null; };

/**
 * True when a summary that pre-pr checked at stampHead still describes the PR at prHead:
 * the two are the same commit, or stampHead is an ancestor and every commit after it that is not on main is a merge commit.
 * Named limit (seat ruling): a merge commit that carries new code still binds. The gate does not use this text.
 * A fix commit after pre-pr does not bind: pre-pr never saw it. Any git failure (a commit this repo does not hold, no main ref) does not bind.
 */
function bindsTo(stampHead, prHead, cwd) {
  const from = String(stampHead ?? '').toLowerCase();
  const to = String(prHead ?? '').toLowerCase();
  if (!SHA.test(from) || !SHA.test(to)) return false;
  if (from.length === 40 && from === to) return true;
  // fork/main when this repo has it; the local main only when it does not. Both together would hide a fix commit that reached the local main only.
  const main = ['refs/remotes/fork/main', 'refs/heads/main'].find((ref) => gitOk(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], cwd));
  if (!main || !gitOk(['merge-base', '--is-ancestor', from, to], cwd)) return false;
  return gitText(['rev-list', '--no-merges', `${from}..${to}`, `^${main}`], cwd) === '';
}

/**
 * The cheap test before any per-checkout git call (card land-tap-plain-description, timing run: 56 stamped worktrees cost 15 s of merge-base calls per question).
 * A stamp can describe this PR only when its head is the PR head or one of the commits of the PR (reachable from the PR head, not from main). One rev-list, run
 * once and only when a stamp needs it, gives that set. A stamp head that is on main, or that no ancestry line joins to the PR head, costs no call. Named limit: a
 * stamp of work already on main never binds, even to a PR that holds only merge commits. A short stamp head keeps the old exact check.
 */
function stampFilter(prHead) {
  const to = String(prHead ?? '').toLowerCase();
  let commits = null;
  return (stampHead) => {
    const from = String(stampHead ?? '').toLowerCase();
    if (!SHA.test(from) || !SHA.test(to)) return false;
    if (from.length < 40 || from === to) return true;
    if (commits === null) {
      const here = topOf();
      const main = ['refs/remotes/fork/main', 'refs/heads/main'].find((ref) => gitOk(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], here));
      const listed = main ? gitText(['rev-list', to, `^${main}`], here) : null;
      commits = new Set((listed ?? '').split(/\r?\n/).map((l) => l.trim().toLowerCase()).filter(Boolean));
    }
    return commits.has(from);
  };
}

/** This checkout first, then every other worktree of the repo. */
function checkoutRoots() {
  const here = topOf();
  const listed = (gitText(['worktree', 'list', '--porcelain'], here) ?? '').split(/\r?\n/).filter((l) => l.startsWith('worktree ')).map((l) => l.slice('worktree '.length).trim());
  const seen = new Set();
  return [here, ...listed].filter((root) => { const k = path.resolve(root).toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
}

/**
 * { summary } for a PR head and its branch: the checked summary whose stamp binds to this exact head and branch, else summary null (the NO_SUMMARY line).
 * There is no older-summary path: a summary that pre-pr did not check at this head, or one written for another branch, is never shown (counsel T1, T5; Dave, 12-16).
 */
function summaryOf(prHead, branch) {
  return { summary: readSummaryFor(prHead, branch, candidatesOf(prHead)) };
}

/** The checkouts whose stamp can describe prHead: [{ root, stamp }], read once and cut by stampFilter. Never throws: a read error is an empty list. */
function candidatesOf(prHead) {
  try {
    const may = stampFilter(prHead);
    return checkoutRoots().map((root) => ({ root, stamp: readStamp(root) })).filter(({ stamp }) => may(stamp?.head));
  } catch { return []; }
}

/**
 * The candidate whose stamp binds to prHead for this branch: { root, stamp }, or null. The stamp must name the PR's branch (a stamp with no branch field cannot show it
 * was written for this one, and an unknown PR branch matches nothing: the lookup fails closed). Two passes, so the order of the worktrees cannot decide (counsel T2):
 * first a stamp at exactly the PR head, then a stamp whose head is an ancestor with only merge commits after it (bindsTo).
 */
function boundCandidate(prHead, branch, cands) {
  const own = typeof branch === 'string' && branch !== '' ? cands.filter(({ stamp }) => stamp && stamp.branch === branch) : [];
  const to = String(prHead ?? '').toLowerCase();
  const exact = own.find(({ stamp }) => String(stamp.head ?? '').toLowerCase() === to);
  if (exact) return exact;
  return own.find(({ root, stamp }) => bindsTo(stamp.head, prHead, root)) ?? null;
}

/** { problem, change, youWillSee, impact, notIncluded } of the checked pre-pr summary whose stamp binds to prHead and branch, or null. Never throws: any read error is null. */
function readSummaryFor(prHead, branch, cands = candidatesOf(prHead)) {
  try {
    // The first candidate in order whose summary file passes the check; the pass order is exact head first, then merge-only ancestors.
    const checked = cands.filter(({ root, stamp }) => checkedSummaryText(stamp, root));
    const hit = boundCandidate(prHead, branch, checked);
    return hit ? summaryFieldsOf(checkedSummaryText(hit.stamp, hit.root)) : null;
  } catch { /* the question shows the NO_SUMMARY line */ }
  return null;
}

/**
 * The suggestions of the stamp that binds to prHead and branch: suggestionsOf of its result rows, or null when no checkout holds a stamp for that head.
 * Never throws: a read error is null, and the screen says the suggestions were not read.
 */
function readSuggestionsFor(prHead, branch) {
  try {
    const hit = boundCandidate(prHead, branch, candidatesOf(prHead).filter(({ stamp }) => stamp));
    if (hit) return suggestionsOf(hit.stamp.results);
  } catch { /* the screen says the suggestions were not read */ }
  return null;
}

/**
 * The rows of `git diff --name-status -M -z`: tokens split on NUL, a rename or copy row "R100 old new" keeps both names. Same result shape as
 * pr-checkpoint.mjs parseNameStatus (a rename is one file with two names), but -z keeps a non-ASCII or quoted name whole.
 */
export function parseNameStatusZ(text) {
  const tokens = String(text ?? '').split('\0');
  const out = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const status = tokens[i];
    if (!status) continue;
    if (/^[RC]/.test(status)) {
      const [from, to] = [tokens[i + 1], tokens[i + 2]];
      i += 2;
      if (to) out.push({ filename: to, ...(status[0] === 'R' && from ? { previous_filename: from } : {}) });
    } else {
      const name = tokens[i + 1];
      i += 1;
      if (name) out.push({ filename: name });
    }
  }
  return out;
}

const HEAD_SHA = /^[0-9a-f]{7,40}$/i;

/**
 * The bandOf result for the files the PR changes at prHead, or null. The same call pr-checkpoint makes (renames kept as one file), with the labels of the PR.
 * Two rules keep the band honest: the router config is the one COMMITTED on fork/main (readMainConfig), never the checkout file, because a PR that edits
 * its own config must not lower its own band; and a base that cannot be read, a list of no file, or a config with no matrix is null.
 * Of the bases fork/main and main, the one with the fewest changed files counts: a base that is behind only adds files, so the band can read too
 * high on a stale ref, never too low. Any read problem is null: the screen says "Band unknown." and never skips the word.
 */
function readBandFor(prHead, labels) {
  try {
    if (!HEAD_SHA.test(String(prHead))) return null;
    const cwd = topOf();
    const gitIn = (args) => { const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 }); return { status: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }; };
    const { config } = readMainConfig({ git: gitIn });
    if (!config?.matrix) return null;
    let files = null;
    for (const base of ['fork/main', 'main']) {
      const r = gitIn(['diff', '--name-status', '-M', '-z', `${base}...${prHead}`]);
      if (r.status !== 0) continue;
      const rows = parseNameStatusZ(r.stdout);
      if (rows.length > 0 && (files === null || rows.length < files.length)) files = rows;
    }
    return files === null ? null : bandOf(files, config, { labels: labels ?? [] });
  } catch { /* the screen says "Band unknown." */ }
  return null;
}

/** One line: why this open-pr question was asked (prflow-one-tap). Printed to stderr by main, never put in the question text. */
function openPrWhy(data, args, stampOk) {
  const h7 = (x) => String(x ?? '').slice(0, 7);
  const reasons = [];
  if (!data.stampHead) reasons.push('no pre-pr stamp in this folder');
  else if (String(data.stampHead).toLowerCase() !== String(data.head).toLowerCase()) reasons.push(`stamp head ${h7(data.stampHead)} is not the branch head ${h7(data.head)}`);
  else if (data.fails > 0) reasons.push(`the stamp has ${data.fails} failed row${data.fails === 1 ? '' : 's'}`);
  if (stampOk) {
    if (data.ccv3 !== true) reasons.push('this folder is not a CCv3 checkout (the standing yes is for CCv3 only)');
    if (data.enforced !== true) reasons.push('decisions.enforce is off, so the gate only warns');
    if (data.ccv3 === true && data.goRow !== true) reasons.push(`no seat GO row at ${h7(data.head)}${data.goWhy ? ` (${data.goWhy})` : ''}`);
  }
  if (args?.gateDenied === true) reasons.unshift('decision-gate denied the create');
  return reasons.join('; ') || 'the standing yes did not apply (no reason found)';
}

/** True when decisions.enforce is true. With the flag false the gate only warns, so the question is then asked. */
function isEnforced() {
  try { return JSON.parse(readFileSync(path.join(ROOT, 'review-router.config.json'), 'utf8'))?.decisions?.enforce === true; } catch { return false; }
}

/** True when the folder is a CCv3 checkout (the standing yes is for CCv3 only). An unreadable folder is false. */
function isCcv3Folder() {
  try { return canonRepo(repoOfFolder(process.cwd(), { ccv3Root: ROOT, defaultRepo: DEFAULT_REPO }), DEFAULT_REPO) === DEFAULT_REPO; } catch { return false; }
}

const KEPT_WALK = 11; // V7.10 keeps a GO over at most 10 merges: the GO head is within 11 first-parent steps of the head.
const gitOut = (cwd, args) => { const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }); return r.status === 0 ? r.stdout.trim() : null; };

const plain = (s, n) => String(s ?? '').replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, n);

/**
 * A kept head (prflow-one-tap, seat ruling 12-17): the head is a stored GO head plus merges of fork/main. The proof is the seat's own check-go
 * verb (seat-facts.mjs checkGo: same lane, the seat's file list, v710-check on each merge). On a pass it writes the go-kept row that decision-gate
 * reads, so "no question" is said only when the gate will allow the create. No file the builder wrote counts: the go row is seat-written.
 * `rows` are the store rows already read (one scan). { ok, lane, go, why } - why is set when it is not ok.
 */
export function keptGoOf(head, cwd = process.cwd(), rows = null) {
  try {
    const top = gitOut(cwd, ['rev-parse', '--show-toplevel']) ?? cwd;
    if (gitOut(top, ['rev-parse', '--verify', '--quiet', 'refs/remotes/fork/main']) === null) return { ok: false, why: 'refs/remotes/fork/main is missing: run git fetch fork' };
    const chain = (gitOut(top, ['rev-list', '--first-parent', '-n', String(KEPT_WALK), head]) ?? '').split(/\r?\n/).filter(Boolean).slice(1);
    const all = rows ?? readRows({});
    const found = chain.map((c) => all.find(({ row }) => row.head === c && row.kind === 'go' && row.result === 'PASS')).find(Boolean);
    if (!found) return { ok: false, why: 'no seat GO row on the first 10 parents either' };
    const { lane, head: go } = found.row;
    const r = checkGo({ lane, head, cwd: top });
    if (r.exitCode === 0) return { ok: true, lane, go };
    const causes = r.lines.map((l) => String(l).trim()).filter((l) => l.startsWith('cause:'));
    const cause = causes.find((l) => /FAIL/.test(l) && !l.startsWith('cause: row ')) ?? causes[0] ?? r.lines[0];
    return { ok: false, lane, go, why: `V7.10 check-go against GO head ${go.slice(0, 7)} did not keep it: ${plain(String(cause).replace(/^cause:\s*/, ''), 170)}` };
  } catch (err) {
    return { ok: false, why: `V7.10 not checked: ${plain(String(err.message).split('\n')[0], 80)}` };
  }
}

/** { branch, head, stampHead, stampAt, rows, fails, change, cliDetail, costUsd, capLeftUsd, now, ccv3, goRow, goVia, goWhy, enforced } for open-pr. */
export async function gatherOpenPr({ branch }) {
  const t = branchTarget(branch, process.cwd());
  const stamp = readStamp();
  const results = Array.isArray(stamp?.results) ? stamp.results : [];
  const cli = results.find((r) => r.step === 'coderabbit');
  const left = await capLeft();
  const ccv3 = isCcv3Folder();
  const canSkip = ccv3 && String(stamp?.head ?? '').toLowerCase() === String(t.head ?? '').toLowerCase(); // the store scan is slow: only when the skip can happen
  let goRow = false;
  let goVia = null;
  let goWhy = null;
  if (canSkip) {
    let rows = null;
    try { rows = readRows({}); } catch { goWhy = 'the seat GO store could not be read'; }
    if (rows !== null) {
      goRow = rows.some(({ row }) => row.head === t.head && ['go', 'go-kept'].includes(row.kind) && row.result === 'PASS');
      if (goRow) goVia = 'row';
      else {
        const kept = keptGoOf(t.head, process.cwd(), rows);
        goRow = kept.ok;
        goVia = kept.ok ? 'v710' : null;
        goWhy = kept.ok ? null : kept.why;
      }
    }
  }
  return {
    branch: t.name, head: t.head, missing: t.missing === true, stampHead: stamp?.head ?? null, stampAt: stamp?.at ?? null,
    rows: results.length, fails: results.filter((r) => r.status === 'FAIL').length, change: readChange(stamp), cliDetail: cli?.detail ?? null, costUsd: costOfDetail(cli?.detail),
    capLeftUsd: left.usd, capWhy: left.why, now: new Date().toISOString(), ccv3, goRow, goVia, goWhy, enforced: isEnforced(),
  };
}

const CHICAGO_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' });
/** The Chicago calendar day of an ISO time ("2026-10-27"), or '' when the time cannot be read. An explicit zone: the machine zone is not the rule. */
const chicagoDay = (iso) => { const t = Date.parse(iso); return Number.isFinite(t) ? CHICAGO_DAY.format(t) : ''; };

/**
 * How many counter rows use a slot of the run cap, as pre-pr.mjs counts them (the same countedRuns logic as pre-pr.mjs; a copy, not an import:
 * one source for both is a follow-up of Coord standard; the one-row rule runUsesSlot is imported from pre-pr.mjs, so a killed or reused row cannot differ). A row on a head with no new code uses none. A row whose run failed a test gate (gateFailed) and did not finish its
 * review (complete is not true) uses none, but only the first such row of each Chicago day: the next one counts. A finished review always counts. A time that cannot be read counts (fail closed).
 */
export function countedRuns(rows) {
  const freeDays = new Set();
  let counted = 0;
  let freeNothing = 0;
  // A started row with no complete and no saved output (a killed run) and a reused row use no slot: runUsesSlot of pre-pr.mjs (card shipask-killed-run-slot).
  for (const r of rows.filter((x) => x?.newCode !== false && x?.extraRun !== true && runUsesSlot(x))) {
    // Same rule as countedRuns in pre-pr.mjs: a row marked reviewedNothing uses no slot while fewer than 2 marked rows were free in this counter file.
    // It takes the day path first when it is gateFailed and the day is free, else the marked path. Every free marked row counts against the 2.
    // The true bound is two marked rows plus one day slot per Chicago day: a marked row over the limit of two still falls to the day check, as an unfinished gateFailed row does (Dave, 2026-11-25) (cards prepr-cli-slot-provider-failure and rename-readers-both-paths).
    const day = r?.gateFailed === true && r?.complete !== true ? chicagoDay(r.at) : '';
    const dayFree = day !== '' && !freeDays.has(day);
    if (r?.reviewedNothing === true && freeNothing < 2) {
      if (dayFree) freeDays.add(day);
      freeNothing += 1;
      continue;
    }
    if (dayFree) { freeDays.add(day); continue; }
    counted += 1;
  }
  return counted;
}

/** { branch, head, stampHead, stampSkip, runsSpent, unreviewed } for cli-skip: the stamp of this checkout and the run counter of the branch. */
export async function gatherCliSkip({ branch }) {
  const t = branchTarget(branch, process.cwd());
  const stamp = readStamp();
  let runs = [];
  try {
    const { crPaths } = await import('./pre-pr.mjs');
    const counter = JSON.parse(readFileSync(crPaths(topOf(), t.name).counter, 'utf8'));
    runs = Array.isArray(counter?.runs) ? counter.runs : [];
  } catch { /* no counter: 0 runs */ }
  // null (unknown) when no row holds a count: a missing counter must not read as "0 files unreviewed".
  const counts = runs.filter((r) => Number.isInteger(r?.unreviewed)).map((r) => r.unreviewed);
  const unreviewed = counts.length > 0 ? Math.max(...counts) : null;
  return {
    branch: t.name, head: t.head, missing: t.missing === true, stampHead: stamp?.head ?? null,
    stampSkip: stamp?.cr_skipped === true ? stamp.cr_skip_reason ?? null : null, runsSpent: countedRuns(runs), unreviewed,
  };
}

/**
 * { branch, head, missing, lastReviewed, counted, newCode, files, standing } for cli-run2, read the way pre-pr.mjs reads them (reviewUnderLock): the run counter of the
 * branch, the head the CLI last reviewed to the end, and carriesNewCode (the same call) against the config pre-pr uses. A config that cannot be read, or a git
 * failure, gives newCode true: the safe side is to ask. `files` is the changed file count against the base, null when the diff cannot be read.
 * `standing` is the answer of standingFor in pre-pr.mjs: true when run 2 starts with no tap (oneTap is "on" on main), 'used' when this branch had that start before.
 * This script makes no fetch, so it takes main as new. The run checks that. When it refuses, its text names --gate-denied (planOf).
 */
export async function gatherCliRun2({ branch }) {
  const t = branchTarget(branch, process.cwd());
  const root = topOf();
  const { counter } = crPaths(root, t.name);
  let runs = [];
  try {
    const doc = JSON.parse(readFileSync(counter, 'utf8'));
    runs = Array.isArray(doc?.runs) ? doc.runs : [];
  } catch { /* no counter: no finished run */ }
  const lastReviewed = [...runs].reverse().find((r) => r?.complete === true)?.head ?? null;
  const git = makeGit(root);
  let config = null;
  try { config = loadStricterConfig({ root, git, readFile: readFileSync }); } catch { /* carriesNewCode reads a missing config as new code */ }
  const newCode = carriesNewCode(git, 'main', lastReviewed, t.head, config);
  const base = ['refs/remotes/fork/main', 'refs/heads/main'].find((ref) => gitOk(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], root));
  const { files } = capFactsOf({ readTotal: () => 0, readNames: () => (base && t.head ? gitText(['diff', '--no-renames', '--name-only', `${base}...${t.head}`], root) : null) });
  return { branch: t.name, head: t.head, missing: t.missing === true, lastReviewed, counted: countedRuns(runs), newCode, files, standing: standingFor({ counter, branch: t.name, git, mainFetched: true }) };
}

/**
 * The cost facts of the cap-override question: { total, files, estimateUsd }. A read that fails or gives nothing usable is null (unknown), never zero:
 * Dave must not tap on a made-up $0.00 or 0 files (CLI finding 3). A real zero (no spend today, an empty diff) stays zero.
 * `readTotal()` is today's paid CLI spend in dollars; `readNames()` is the text of `git diff --no-renames --name-only` (a moved file is 2 names, as in PR 778), or null when the diff could not be read.
 */
export function capFactsOf({ readTotal, readNames }) {
  let total = null;
  try { const t = readTotal(); total = typeof t === 'number' && Number.isFinite(t) && t >= 0 ? t : null; } catch { total = null; }
  let files = null;
  try { const names = readNames(); files = typeof names === 'string' ? names.split(/\r?\n/).filter(Boolean).length : null; } catch { files = null; }
  return { total, files, estimateUsd: files === null ? null : files * PAID_PER_FILE };
}

/** { branch, head, missing, usd, extraRun, total, cap, files, estimateUsd } for cap-override: today's CLI spend, the config cap and the changed files against the base. An unread value is null. */
export async function gatherCapOverride({ branch, usd, extraRun }) {
  const t = branchTarget(branch, process.cwd());
  const { cliTodayOf } = await import('./cr-paid.mjs');
  const { cap, kind: capWhy, crFixCap, mainSource } = capStateOf(topOf());
  const base = ['refs/remotes/fork/main', 'refs/heads/main'].find((ref) => gitOk(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], topOf()));
  const facts = capFactsOf({ readTotal: () => cliTodayOf().total, readNames: () => (base && t.head ? gitText(['diff', '--no-renames', '--name-only', `${base}...${t.head}`], topOf()) : null) });
  return { branch: t.name, head: t.head, missing: t.missing === true, usd: usd ?? null, extraRun: extraRun === true, cap, capWhy, crFixCap, mainSource, ...facts };
}

/** True only when SHIP_ASK_TEST=1 and CCV3_DECISIONS_FILE names a store other than the default real one. The test seams (--facts, SHIP_ASK_STATUS_SCRIPT) need both. */
function seamsOn(env = process.env) {
  if (env.SHIP_ASK_TEST !== '1' || !env[DECISIONS_ENV]) return false;
  return path.resolve(env[DECISIONS_ENV]) !== path.resolve(decisionsPath({}));
}
const warnSeam = (name) => console.error(`ship-ask: ignored ${name}: it is a test seam and needs SHIP_ASK_TEST=1 and a temp CCV3_DECISIONS_FILE. The real data path runs.`);

/** The script that reports PR status: review-status.mjs, or SHIP_ASK_STATUS_SCRIPT in test mode only. */
export function statusScriptOf(env = process.env) {
  const real = path.join(HERE, 'review-status.mjs');
  if (!env.SHIP_ASK_STATUS_SCRIPT) return real;
  if (seamsOn(env)) return env.SHIP_ASK_STATUS_SCRIPT;
  warnSeam('SHIP_ASK_STATUS_SCRIPT');
  return real;
}

/** The router config committed on main, or null. The value of oneTap comes from there, so a branch that sets it to `on` shows no card before Dave approved that change. */
function mainConfig() {
  try { return readMainConfig({ git: (args) => spawnSync('git', args, { cwd: topOf(), encoding: 'utf8', windowsHide: true }) }).config; } catch { return null; }
}
const titleOnGitHub = (pr) => makeGh()(['api', `repos/${DEFAULT_REPO}/pulls/${pr}`]).title;

/**
 * { pr, head, ready, reasons, mergeable, unresolved, isDraft, prState, pathway, by, summary, card? } for land. Runs review-status.mjs (read-only). `config` and `titleNow` say
 * if the question may show a card (cardForQuestion in lib/live-card.mjs); a test gives its own.
 */
export function gatherLand({ pr, repo }, env = process.env, { config = mainConfig(), titleNow = () => titleOnGitHub(pr) } = {}) {
  const script = statusScriptOf(env);
  // The repo comes from the folder (the CCv3 clone and its worktrees keep the CCv3 default), or from --repo. An unknown folder stops loudly.
  // One spelling before the key is built: GitHub names ignore case, so the CCv3 name in any case is DEFAULT_REPO and an app name is lowercase.
  const named = repo ?? repoOfFolder(process.cwd(), { ccv3Root: ROOT, defaultRepo: DEFAULT_REPO });
  const repoName = canonRepo(named, DEFAULT_REPO);
  const r = spawnSync(process.execPath, [script, String(pr), '--repo', repoName, '--json'], { encoding: 'utf8', windowsHide: true, cwd: topOf() });
  let s;
  try { s = JSON.parse(r.stdout); } catch { throw new Error(`review-status.mjs gave no JSON for PR #${pr} (${one(r.stderr).slice(0, 120)})`); }
  const record = readJson(path.join(topOf(), '.claude', 'cache', 'pre-pr', 'pathway.json'));
  // The record holds a head and no repo (written by pr-checkpoint for a CCv3 PR). It speaks for the CCv3 target only: the same head can stand in an app repo too.
  const mine = repoName === DEFAULT_REPO && record && String(record.head).toLowerCase() === String(s.head).toLowerCase() ? record : null;
  const label = (s.labels ?? []).map((l) => (typeof l === 'string' ? l : l?.name)).find((n) => String(n).startsWith('review:'));
  // The contract of an app can say that no bot reviews it. READY then reads no label, so the question names none (card one-tap-follow-up, aegis M2 of PR 1219).
  const noBot = repoName !== DEFAULT_REPO && s.routing?.source === 'app-config';
  // Card high-pick-land-when-ready: a review pick "No review, land when READY" left a land decision at this head (CCv3 only). The Land question has nothing to add.
  // A pick whose card does not hold any more is no pick: the land step refuses it and sends the model here, so the question must come back.
  const pick = repoName === DEFAULT_REPO ? decisionRowRead({ step: 'land', key: decisionKey({ pr }), head: s.head }) : null;
  const pickLand = pick?.label === LAND_PICK_LABEL && cardTapProblem({ pr, tree: pick.tree }) === null;
  // The tap that this read saw, for the write of the question (offerWrite `seen`). The taps of an app are not read here, so nothing is said about them.
  const tapSeen = repoName !== DEFAULT_REPO ? undefined : pick ? { label: pick.label, at: pick.at } : null;
  // The band and the stamp rows are CCv3 facts: another repo has no config or stamp here, so its screen says "Band unknown." and "not read".
  const labelNames = (s.labels ?? []).map((l) => (typeof l === 'string' ? l : l?.name)).filter(Boolean);
  const band = repoName === DEFAULT_REPO && isCcv3Folder() ? readBandFor(s.head, labelNames) : null;
  const suggestions = repoName === DEFAULT_REPO ? readSuggestionsFor(s.head, s.branch) : null;
  // After a review pick, and for a draft, planOf asks no Land question: then no card is read and Dave has nothing to hear about one.
  const card = repoName === DEFAULT_REPO && !pickLand && s.isDraft !== true ? cardForQuestion({ config, pr: Number(pr), head: s.head, band: band?.band, titleNow, say: (line) => console.error(`ship-ask: tell Dave before the question: ${line}`) }) : null;
  return { pr, head: s.head, ready: s.ready === true, reasons: s.reasons ?? [], mergeable: s.mergeable_state, unresolved: s.unresolved, isDraft: s.isDraft === true, prState: s.prState, pathway: noBot ? null : mine?.pathway ?? PATHWAY_OF_LABEL[label] ?? null, by: mine?.decided_by ?? null, ...(noBot ? { noBot } : {}), ...summaryOf(s.head, s.branch), band, suggestions, pickLand, ...(tapSeen === undefined ? {} : { tapSeen }), ...(card ? { card } : {}), ...(repoName === DEFAULT_REPO ? {} : { repo: repoName }) };
}

function readJson(file) {
  try { return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null; } catch { return null; }
}

/** { pr, head, round, files, today, paidRounds, verdict, reasons, reason, caps } for paid-round. Runs the cr-paid estimate (reads GitHub). */
export async function gatherPaid({ pr }) {
  const { checkPr, LIMITS } = await import('./cr-paid.mjs');
  const r = checkPr({ pr });
  return { ...r, caps: { round: LIMITS.roundCents / 100, day: LIMITS.dayCents / 100, rounds: LIMITS.paidRounds } };
}

// ---------- plan: data -> { spec, key, head, tree } ----------

/** { spec, key, head, tree } for a step and its data, or { refuse } when no question can be asked. */
export function planOf(step, data, args) {
  if (data.missing) return { refuse: `branch ${data.branch} does not exist (no refs/heads/${data.branch} and no fork/${data.branch}). Pass a branch that exists.` };
  if (step === 'commit-and-push') {
    // Push only binds HEAD's tree (no index tree exists to bind: nothing is staged). Commit and push binds the staged tree.
    const spec = shipSpec(data);
    const tree = spec.options[0].label.startsWith('Push only') ? data.headTree : data.tree;
    return { spec, key: decisionKey({ branch: data.branch }), head: data.head, tree: tree ?? null };
  }
  if (step === 'open-pr') {
    const ok = data.stampHead && data.fails === 0 && String(data.stampHead).toLowerCase() === String(data.head).toLowerCase();
    // The standing yes (Dave, 12-08): decision-gate allows the create with no tap. A question here would spend a tap it does not need.
    // This is no check: decision-gate stays the only judge, and after its deny --gate-denied asks the tap.
    if (ok && data.ccv3 === true && data.goRow === true && data.enforced === true && args?.gateDenied !== true) {
      const kept = data.goVia === 'v710' ? ' The GO is kept: seat-facts check-go ran V7.10 against the stored GO head and wrote the go-kept row the gate reads.' : '';
      return { refuse: `No question needed: run the draft create alone (the form is in "Standing yes for a draft open"). Ask only if decision-gate denies it, with ship-ask open-pr --gate-denied --json.${kept}` };
    }
    return { spec: ok ? openPrSpec(data) : rerunPrePrSpec(data), key: decisionKey({ branch: data.branch }), head: data.head, tree: null, why: openPrWhy(data, args, ok) };
  }
  if (step === 'cli-skip') {
    const same = data.stampHead && data.head && String(data.stampHead).toLowerCase() === String(data.head).toLowerCase();
    if (data.stampSkip !== 'flag' || !same) return { refuse: 'No question needed: pre-pr runs the CLI review by default. Ask only to skip it, and the skip needs a flag stamp first: pre-pr --skip-cr --body <file> starts a full pre-pr run without the CLI review (it asks nothing before it runs), so take the V7.3 reads and the START word first. The question comes after its stamp, bound to that head, and is used once at open-pr.' };
    return { spec: cliSkipSpec(data), key: decisionKey({ branch: data.branch }), head: data.head, tree: null };
  }
  if (step === 'cli-run2') {
    // Asked only when pre-pr would start a real run 2: a finished run before it, new code since, and a counted slot left (pre-pr.mjs reviewUnderLock).
    if (!data.lastReviewed) return { refuse: 'No question needed: pre-pr runs CLI run 1 by default, with no question. Ask only before a run 2: a head with new code after a finished CLI run.' };
    if (data.newCode !== true) return { refuse: `No question needed: pre-pr reuses the saved CLI output for ${String(data.lastReviewed).slice(0, 7)} (no new code since), so no run starts and nothing is spent.` };
    if ((Number(data.counted) || 0) >= CR_RUN_LIMIT) return { refuse: `No question: ${CR_RUN_LIMIT} of ${CR_RUN_LIMIT} CLI runs are spent on ${data.branch}. A run 3 needs the cap-override step: ship-ask cap-override --branch ${data.branch}.` };
    if (data.standing === true && args?.gateDenied !== true) return { refuse: 'No question needed: oneTap is on in the router config on main, so pre-pr starts CLI run 2 one time with no tap. The run limit stays, and so does a daily cap when one is set. Start pre-pr. Only when it refuses on an old main, ask with --gate-denied.' };
    return { spec: cliRun2Spec(data.standing === true ? { ...data, standing: 'stale' } : data), key: run2Key({ branch: data.branch }), head: data.head, tree: null };
  }
  if (step === 'cap-override') {
    if (data.usd == null && data.extraRun !== true) return { refuse: 'no flag was named. Pass --usd N, --extra-run or both: the question names the exact flag set and the tap binds to it.' };
    return { spec: capOverrideSpec(data), key: capOverrideKey({ branch: data.branch, usd: data.usd ?? null, extraRun: data.extraRun === true }), head: data.head, tree: null };
  }
  const key = decisionKey({ repo: data.repo, pr: args.pr }); // data.repo is the repo of the folder (land); unset keeps the CCv3 default
  if (step === 'paid-round') return { spec: paidRoundSpec(data), key, head: data.head, tree: null };
  const draft = data.isDraft ? draftRefusal(data, args.pr) : null;
  if (draft !== null) return { refuse: draft };
  if (data.prState && data.prState !== 'open') return { refuse: `PR #${args.pr} is ${data.prState}, not open.` };
  if (data.isDraft) return { spec: draftLandSpec(data), key, head: data.head, tree: null };
  if (data.pickLand === true) return { refuse: `No question needed: Dave's review pick for PR #${args.pr} at ${String(data.head).slice(0, 7)} already says "land when READY". Land once READY is true, with the seat's go. A push voids it and the Land question comes back.` };
  return { spec: landSpec(data), key, head: data.head, tree: data.card?.tree ?? null }; // "card:<sha256>" binds the tap to the card text (offerWrite in lib/decisions.mjs)
}

// ---------- CLI ----------

const VALUE_FLAGS = ['--pr', '--branch', '--msg', '--facts', '--usd', '--repo'];

function parseArgs(argv) {
  const [step, ...rest] = argv;
  if (!Object.hasOwn(STORE_STEP, step ?? '')) return { error: `the step must be one of ${Object.keys(STORE_STEP).join(', ')}` };
  const o = { step, json: false, text: false };
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--json') { o.json = true; continue; }
    if (rest[i] === '--text') { o.text = true; continue; }
    if (rest[i] === '--extra-run') { o.extraRun = true; continue; }
    if (rest[i] === '--gate-denied') { o.gateDenied = true; continue; }
    if (!VALUE_FLAGS.includes(rest[i]) || rest[i + 1] === undefined || rest[i + 1].startsWith('--')) return { error: `bad argument ${rest[i]}` };
    o[rest[i].slice(2)] = rest[++i];
  }
  if (o.json && o.text) return { error: '--text and --json cannot be used together' };
  const byPr = step === 'land' || step === 'paid-round';
  if (byPr && !/^[1-9]\d*$/.test(o.pr ?? '')) return { error: `${step} needs --pr N` };
  if (!byPr && o.pr !== undefined) return { error: `${step} takes --branch, not --pr` };
  if (!['open-pr', 'cli-run2'].includes(step) && o.gateDenied) return { error: '--gate-denied is an open-pr and a cli-run2 flag' };
  if (step !== 'commit-and-push' && o.msg !== undefined) return { error: '--msg is a commit-and-push flag' };
  if (o.repo !== undefined && (step !== 'land' || !/^[\w.-]+\/[\w.-]+$/.test(o.repo))) return { error: '--repo owner/name is a land flag' };
  if (step !== 'cap-override' && (o.usd !== undefined || o.extraRun)) return { error: '--usd and --extra-run are cap-override flags' };
  if (step === 'cap-override') {
    // The same canonical value and the same rules as the USD flag of pre-pr and cr-fix: one text per number.
    const t = takeCapFlags(o.usd === undefined ? [] : [FLAG_USD, o.usd]);
    if (t.error) return { error: t.error.replace(FLAG_USD, '--usd') };
    if (t.usd === null && !o.extraRun) return { error: 'cap-override needs --usd N, --extra-run or both' };
    return { o: { ...o, pr: undefined, usd: t.usd, extraRun: o.extraRun === true } };
  }
  return { o: { ...o, pr: byPr ? Number(o.pr) : undefined } };
}

async function dataOf(o) {
  if (o.facts) {
    if (seamsOn()) return JSON.parse(readFileSync(o.facts, 'utf8'));
    warnSeam('--facts');
  }
  if (o.step === 'commit-and-push') return gatherShip({ branch: o.branch, msg: o.msg });
  if (o.step === 'open-pr') return gatherOpenPr({ branch: o.branch });
  if (o.step === 'cli-skip') return gatherCliSkip({ branch: o.branch });
  if (o.step === 'cli-run2') return gatherCliRun2({ branch: o.branch });
  if (o.step === 'cap-override') return gatherCapOverride({ branch: o.branch, usd: o.usd, extraRun: o.extraRun });
  return o.step === 'land' ? gatherLand({ pr: o.pr, repo: o.repo }) : gatherPaid({ pr: o.pr });
}

const textOf = (spec) => [`${spec.header}: ${spec.question}`, ...spec.options.map((x, i) => `  ${i + 1}. ${x.label} - ${x.description}`)].join('\n');

async function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.error) {
    console.error(`ship-ask: usage: ${parsed.error}. node scripts/github/ship-ask.mjs <commit-and-push|open-pr|land|paid-round|cli-skip|cap-override|cli-run2> [--pr N | --branch B] [--msg file] [--usd N] [--extra-run] [--gate-denied] (--json | --text) [--facts f.json]`);
    process.exit(2);
  }
  const { o } = parsed;
  // Before any read and before the offer is written: an ask built from the text form records no tap (PR 759).
  if (!o.json && !o.text) { console.error('ship-ask: pass --json: an answer is recorded only from the JSON text (--text prints a view, and no tap can be recorded from it).'); process.exit(2); }
  try {
    const data = await dataOf(o);
    const plan = planOf(o.step, data, o);
    if (plan.refuse) { console.error(`ship-ask: no question: ${plan.refuse}`); process.exit(1); }
    if (!plan.head || !plan.key) { console.error('ship-ask: no question: the head or the branch could not be read.'); process.exit(1); }
    if (o.text) { if (plan.why) console.error(`ship-ask: asked because: ${plan.why}`); console.log(`${textOf(plan.spec)}\nship-ask: no offer was written and no tap can be recorded from this text. Ask with --json.`); return; }
    const w = offerWrite({ step: STORE_STEP[o.step], key: plan.key, head: plan.head, spec: plan.spec, tree: plan.tree, cwd: process.cwd(), ...(o.step === 'land' && data.tapSeen !== undefined ? { seen: data.tapSeen } : {}) });
    if (!w.ok) { console.error(`ship-ask: the offer was not written (${w.reason}). Do not ask.${['tap-changed', 'unreadable-store'].includes(w.reason) ? ' Dave tapped meanwhile, or the store could not be read. Run this command again.' : ''}`); process.exit(1); }
    if (plan.why) console.error(`ship-ask: asked because: ${plan.why}`);
    console.log(JSON.stringify(plan.spec));
  } catch (err) {
    console.error(`ship-ask: could not build the question (${String(err.message).split('\n')[0]})`);
    process.exit(3);
  }
}

function isDirectRun() {
  if (!process.argv[1]) return false;
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url)); }
}
if (isDirectRun()) await main();
