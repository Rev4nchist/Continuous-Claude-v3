// The two-call protocol of the PR checkpoint (pathway-flow-v2, design section 2 step 3). Used by pr-checkpoint.mjs when
// checkpoint.ledger is true in review-router.config.json. Tests: scripts/github/pr-checkpoint-ledger.test.mjs.
//
// Call 1 of `pr_checkpoint {pr}` gets a question spec. The model asks it with AskUserQuestion. The AskUserQuestion hook records Dave's tap
// (decisions.mjs). Call 2 reads the tap. There is ONE question: the label of a paid row carries its price, and Dave's tap on it records the
// pick (card prflow-review-pick). One question; a paid row shows its price. A paid row is never row 0: a dialog that returns
// row 0 with no tap records nothing.
// Only when the tap exists does the engine let `--confirm <pathway> --by dave` record (ledgerConfirmProblem).
//
// Binding: the review question is step `review`, key `<repo>#<pr>`, head. (The plain key `<repo>#<pr>` of step `paid-round` is the
// ship-ask question for a paid round. The cr-paid.mjs limits stay hard stops when a paid round runs.)
import * as store from './decisions.mjs';

const PER_FILE = 0.25;
const GREPTILE_CREDITS = 3;
const usd = (n) => `$${n.toFixed(2)}`;
const one = (t) => String(t ?? '').replace(/\s+/g, ' ').trim();
const clip = (t, n) => (one(t).length > n ? `${one(t).slice(0, n - 1)}…` : one(t));
const RECOMMENDED = ' (Recommended)';

const NAMES = { none: 'No review, land on CI', coderabbit: 'CodeRabbit review', both: 'CodeRabbit + Greptile', wait: 'Keep as draft' };

// Card high-pick-land-when-ready (plan D4): at HIGH and CRITICAL one more row records the pick `none` AND Dave's Land decision for the same head.
// It is a row of the question, not a pathway of the engine: its value in the offer is `none`; pr-checkpoint.mjs reads the tapped label to see the row.
const NONE_LAND = 'none-land';
const LAND_ROW_LABEL = 'No review, land when READY ($0)';
const LAND_ROW_LINE = 'Only "No review, land when READY" approves the merge. With another option you get the Land question later.';
const NO_LAND_ROW_LINE = 'No option here approves the merge. You get the Land question later.';
const LAND_BANDS = ['HIGH', 'CRITICAL'];
const MAX_ROWS = 4;
/** True when the tapped label is the row "No review, land when READY". */
export const isLandRowLabel = (label) => /^No review, land when READY \(\$0\)/.test(String(label ?? ''));

/** A free fact older than this is no longer a fact: the slot may have gone. The same figure as FREE_FACT_MAX_AGE_MS in the mod (model.ts). */
const FREE_FACT_MAX_AGE_MS = 5 * 60_000;
/** A checkedAt this far after the clock is clock skew and still fresh. Further ahead it cannot be trusted. The same figure as FUTURE_SKEW_MS in the mod. */
const FUTURE_SKEW_MS = 60_000;

/**
 * The CodeRabbit slot state at `nowMs`: 'free', 'wait' or 'unknown'. The same rule as slotOf in the mod (model.ts), so both copies of the question
 * read one fact the same way. A free fact with no readable checkedAt, one older than 5 minutes, or one more than 1 minute after the clock is unknown
 * (it fails closed, so the row is paid). So is a wait fact whose nextSlotAt has passed. A wait fact with no readable nextSlotAt has no time to pass,
 * so it ages out the way a free fact does. A null clock reads the fact as printed.
 */
export function slotStateOf(capacity, nowMs) {
  const cap = capacity && typeof capacity === 'object' ? capacity : {};
  const printed = cap.state === 'free' || cap.state === 'wait' ? cap.state : 'unknown';
  if (nowMs === null || nowMs === undefined) return printed;
  const checked = typeof cap.checkedAt === 'string' ? Date.parse(cap.checkedAt) : Number.NaN;
  const next = typeof cap.nextSlotAt === 'string' ? Date.parse(cap.nextSlotAt) : Number.NaN;
  const stale = !(nowMs - checked <= FREE_FACT_MAX_AGE_MS && checked - nowMs <= FUTURE_SKEW_MS);
  if (printed === 'free') return stale ? 'unknown' : 'free';
  if (printed === 'wait') return (Number.isFinite(next) ? next <= nowMs : stale) ? 'unknown' : 'wait';
  return 'unknown';
}

/** A paid row spends money: Greptile credits always, CodeRabbit unless the slot is free. `slot` is slotStateOf of the result's capacity. */
const isPaid = (pathway, slot) => pathway === 'both' || (pathway === 'coderabbit' && slot !== 'free');

/** The file count a paid label prices: the UNFILTERED size.total (cr-paid.mjs total), or size.files when the result has none. The same rule as paidCountOf in the mod (model.ts). */
export function paidCountOf(size) {
  return Number.isInteger(size.total) && size.total >= 0 ? size.total : size.files;
}

/** The label of a pathway row, with its cost. The words are the mod's (model.ts labelFor): both copies must give one text. The land row ("No review, land when READY")
 *  is in both copies at HIGH and CRITICAL of a CCv3 PR (the mod copy adds it after "none" under the same 4-row limit); a test compares them (checkpoint-two-copy TC8).
 *  Only the engine, with the ledger on, writes Dave's Land decision for it. */
function labelOf(pathway, result, slot) {
  const up = usd(paidCountOf(result.size) * PER_FILE);
  if (pathway === 'none') return 'No review, land on CI ($0)';
  if (pathway === NONE_LAND) return LAND_ROW_LABEL;
  if (pathway === 'wait') return 'Keep as draft ($0)';
  if (pathway === 'both') return `CodeRabbit + Greptile (may cost up to ${up} + ${GREPTILE_CREDITS} credits)`;
  return slot === 'free' ? 'CodeRabbit now (free slot, $0)' : `CodeRabbit review (may cost up to ${up})`;
}

/** The recommendation of the question. A held recommendation (not among the open options) falls back to the safe pick: Keep as draft. */
function recommendedOf(result) {
  const rec = result.recommended;
  const open = result.options.some((o) => o.pathway === rec && o.available);
  return rec === 'wait' || open ? rec : 'wait';
}

/**
 * The pathways of the question, at most 4. Row 0 is Keep as draft, or none when none is the recommendation: both cost $0. Then the free-slot
 * CodeRabbit row, then the paid rows (the recommendation first), then none. A paid row is never row 0. The free-slot and the paid CodeRabbit row
 * have different labels. The order depends only on the result and the clock, so a re-ask at the same time shows the same rows.
 * With a PR card in the question (HIGH and CRITICAL) row 0 is always Keep as draft: nothing is recommended there.
 */
function rowsOf(result, slot, repo, card) {
  const open = result.options.filter((o) => o.available && o.pathway !== 'wait').map((o) => o.pathway);
  const rec = recommendedOf(result);
  const crs = open.filter((p) => p !== 'none');
  const paid = crs.filter((p) => isPaid(p, slot)).sort((a, b) => Number(b === rec) - Number(a === rec));
  const lead = rec === 'none' && !card ? ['none'] : [];
  const rows = [...new Set([...lead, 'wait', ...crs.filter((p) => !isPaid(p, slot)), ...paid, ...(open.includes('none') ? ['none'] : [])])];
  // The land row follows "No review, land on CI", at HIGH and CRITICAL only, and only while the question stays within the 4 options a store offer holds.
  // A factory app repo PR gets no land row: its land decision has its own key and the pick writes none for it (CLI run 1, finding b).
  const at = rows.indexOf('none');
  if (store.isCcv3Repo(repo) && LAND_BANDS.includes(result.auto?.band) && at >= 0 && rows.length < MAX_ROWS) rows.splice(at + 1, 0, NONE_LAND);
  return rows;
}

function describe(pathway, result, first, slot) {
  if (pathway === NONE_LAND) return 'Records the pick none and your Land decision for this head. The land runs once READY is true, with no Land question. A push voids both. No bot review, $0.';
  const o = result.options.find((x) => x.pathway === pathway);
  const base = pathway === 'wait' ? 'Records nothing. The PR stays a draft.' : one(o?.reason ?? '');
  const spend = isPaid(pathway, slot) ? ' This tap records it and can cost money.' : '';
  const drift = first && result.config_drift ? ` Warning: ${result.config_drift_why ?? 'branch config differs from main'}.` : '';
  return `${base}${spend}${drift}`.trim() || 'No details.';
}

/** Below a card, `card` is true: the count is that of the card (every file), and one line says which option is the merge, because the card asks to approve and merge. */
function questionOf(pr, result, slotLine, block = [], card = false, landRow = false) {
  const [why] = result.why.map((w) => w.replace(/[.\s]+$/, '')).filter(Boolean);
  const files = card ? paidCountOf(result.size) : result.size.files;
  const rec = recommendedOf(result);
  const because = rec === result.recommended ? why : `${NAMES[result.recommended]} is held`;
  return [
    ...(Array.isArray(block) ? block.filter((l) => typeof l === 'string' && l) : []),
    `PR #${pr}, band ${result.auto?.band ?? 'unknown'}, ${files} ${files === 1 ? 'file' : 'files'}.`,
    card ? (landRow ? LAND_ROW_LINE : NO_LAND_ROW_LINE) : `Recommended: ${NAMES[rec]}${because ? `, because ${clip(because, 140)}` : ''}.`,
    `CodeRabbit slot: ${slotLine}`,
  ].join('\n');
}

/**
 * The review question. { header, question, options, values }: values maps each label to its pathway and stays in the store (the print drops it).
 * The recommendation carries " (Recommended)" at its row. Row 0 is a $0 row (Keep as draft, or none when it is the recommendation). 2 to 4 options.
 * `now` is the clock in ms: the CodeRabbit slot is read at that time (slotStateOf). Tests inject it.
 * `card`: `block` holds a PR card (lib/live-card.mjs). Then no label and no line says Recommended, because a card at HIGH or CRITICAL must not lead Dave to a yes.
 */
export function askSpecOf(pr, result, slotLine, now = Date.now(), repo = undefined, block = [], card = false) {
  const slot = slotStateOf(result.capacity, now);
  const rows = rowsOf(result, slot, repo, card);
  const rec = card ? null : recommendedOf(result);
  const options = rows.map((p, i) => ({ label: `${labelOf(p, result, slot)}${p === rec ? RECOMMENDED : ''}`, description: describe(p, result, i === 0, slot) }));
  const values = Object.fromEntries(rows.map((p, i) => [options[i].label, p === NONE_LAND ? 'none' : p]));
  return { header: clip(`PR #${pr}`, 12), question: questionOf(pr, result, slotLine, block, card, rows.includes(NONE_LAND)), options, values };
}

const printable = ({ header, question, options }) => ({ header, question, options });
/** `repo` is the PR's own repo (a factory app PR, card pr-checkpoint-app-repo-ledger). Unset: the CCv3 key, as before. */
const keyOf = (pr, repo) => store.prKeyOf(pr, repo);
/**
 * What the question of a tap says: `pathway` is its value at the tapped label, or null. `card` is true when it showed a PR card: its labels have no " (Recommended)", so the tap is
 * judged against labels built the same way, and the land row keeps the card. `asked` is false when no offer was read. All come from ONE read of the offer. A second read can find a store that another process writes at that
 * moment, and a tap on a card then looked like a tap with no card (counsel T2 of the one-tap switch). Here such a read gives no pathway, and Dave is asked again.
 */
function questionTapped(triple, d, tap) {
  const offer = d.offerRead(triple);
  return { pathway: offer?.spec?.values?.[tap?.label] ?? null, card: store.isCardTree(offer?.tree), asked: Boolean(offer) };
}

/**
 * True when the tap was made before the PR went back to draft (`repickSince`, an ISO time: the mod's re-pick marker). No value means no marker, so
 * the drop of the taps (decisions.mjs dropKey) already ran. A value that does not parse, or a tap with no readable time, is stale: it fails closed.
 */
const isStale = (tap, repickSince) => repickSince !== null && repickSince !== undefined && !(Date.parse(tap?.at) >= Date.parse(repickSince));

/**
 * Opens (or re-opens) the question. An open offer with no tap is a miss: count it, and stop after MAX_REASKS re-asks.
 * `note` says why Dave sees the question again (a tap that was not recorded). It leads the text for the model and is also its own field.
 * `tree` binds the tap to the PR card of the question ("card:<sha256>"), or is null when the question shows no card.
 * `seen` is the tap that the caller judged, or null when it saw none (offerWrite): another tap in the store gives { state: 'unseen' } and nothing is written.
 */
function askAgain(pr, triple, spec, d, tree, seen, note = null) {
  const reopened = d.offerRead(triple)?.open === true;
  const missed = reopened ? d.missBump(triple) : d.missCount(triple);
  if (missed > d.MAX_REASKS) return { state: 'stop', text: `Stop. PR #${pr} stays a draft. Nothing was recorded. Tell Dave.` };
  const w = d.offerWrite({ ...triple, spec, tree, cwd: process.cwd(), seen });
  if (w.reason === 'tap-changed') return { state: 'unseen' };
  if (!w.ok) return { state: 'stop', text: `Stop. The question could not be saved (${w.reason}). PR #${pr} stays a draft. Nothing was recorded. Tell Dave.` };
  const again = missed > 0 ? ` No tap was recorded for the last question. This is re-ask ${missed} of ${d.MAX_REASKS}.` : '';
  const lead = note ? `${note} ` : '';
  return { state: 'ask', ask: printable(spec), reasked: missed, ...(note ? { note } : {}), text: `${lead}Call AskUserQuestion with ask, word for word, with the options in the order given.${again} Then call pr_checkpoint {pr} again.` };
}

/** How many times one call judges a tap that Dave replaced meanwhile, before it stops. */
const MAX_JUDGED = 3;
const SLOT_CHANGED_NOTE = 'The CodeRabbit slot changed. Your tap was not recorded.';
const QUESTION_CHANGED_NOTE = 'The question changed. Your tap was not recorded.';
const REPICK_NOTE = 'The PR went back to draft. Your earlier tap was not recorded.';

// Why the results of decisionUse are ignored in `kept` and in the askAgain branches of ledgerStep (unlike ledgerUse, which a record needs):
// `kept` records nothing, so a tap that stays leaves the next call at Keep as draft again. In an askAgain branch the offerWrite of askAgain
// deletes the old decision of the triple, and when that write fails too (the lock) askAgain returns `stop`. Nothing records on any path.
// Each triple of `kept` carries the label and the time of the tap that was judged, so a newer tap made meanwhile is not used up (the next call judges it).
const kept = (pr, d, triples) => { triples.forEach((t) => d.decisionUse(t)); return { state: 'kept-draft', text: `Nothing was recorded. PR #${pr} stays a draft. Call pr_checkpoint {pr} when Dave wants to pick again.` }; };

/**
 * Why a tapped label is no row of the question now: the slot (it is the CodeRabbit label of the other slot state) or the question itself (the price, the
 * rows). Both notes say the tap was not recorded.
 */
function changedNote(result, label, pathway) {
  const bare = String(label).endsWith(RECOMMENDED) ? String(label).slice(0, -RECOMMENDED.length) : String(label);
  const slotLabels = ['free', 'wait'].map((state) => labelOf('coderabbit', result, state));
  return pathway === 'coderabbit' && slotLabels.includes(bare) ? SLOT_CHANGED_NOTE : QUESTION_CHANGED_NOTE;
}

/**
 * ledgerStep({ pr, result, slotLine, askAnyway, now, repickSince, d }) -> { state, ask?, pathway?, by?, reasked?, text }. d is the decisions module (a test seam).
 * A refused tap is used up only if it is still the tap that was judged (same label and time, under the store lock). A newer tap made meanwhile stays
 * and is judged by a second pass (at most MAX_JUDGED); the old call used the tap up whatever it was and the re-ask then deleted the newer one.
 * repickSince is an ISO time (--repick-since, the mod's re-pick marker): a tap made before it is used up and the question is asked again with a note
 * (REPICK_NOTE); a value that does not parse makes every tap stale. Null: no marker.
 * now is the clock in ms: the slot is read at that time (default Date.now(); a test injects it).
 * Call 2 builds the question again from the current result. A tap records only when its label is still a row of that question with the same
 * pathway (a free-slot tap is no yes once the slot is gone). Otherwise the tap is used up and the question is asked again with a `note` that
 * says why (the slot changed, or the question changed) and that the tap was not recorded; that is no miss.
 * Keep as draft records nothing, so it stays kept whatever the slot does.
 * askAnyway skips the auto-eligible short-circuit: the mod passes it (--ask-anyway) when auto-confirm failed, so Dave still gets the question.
 * card is the PR card of the question ({ text, tree }, cardForQuestion in live-card.mjs) or null. Its text takes the place of `block` and the offer holds its tree.
 * state: none (no question: a stop or an auto-confirm), ask, record (run --confirm <pathway> --by dave; the tap records the pick),
 * kept-draft (nothing recorded), stop (the re-asks are used up).
 */
export function ledgerStep(args) {
  const { pr, repo, result, slotLine, askAnyway = false, now = Date.now(), repickSince = null, d = store, judged = 0, block = [], card = null } = args;
  if (result.recommended === null || (result.auto?.eligible === true && askAnyway !== true) || result.options.length === 0) return { state: 'none', text: 'No question is needed.' };
  const triple = { step: 'review', key: keyOf(pr, repo), head: result.head };
  const spec = askSpecOf(pr, result, slotLine, now, repo, card ? [card.text] : block, card !== null);
  const tree = card?.tree ?? null;
  const tapped = d.decisionRead(triple);
  const { pathway, card: cardTapped, asked } = questionTapped(triple, d, tapped);
  /**
   * The question again. When another tap stands in the store than the one this pass saw (Dave tapped meanwhile, or the store could not be read), that tap is judged: a new
   * question would delete it (critic of 2026-12-27). After MAX_JUDGED passes the call stops and leaves it.
   */
  const again = (seen, note) => {
    const out = askAgain(pr, triple, spec, d, tree, seen, note);
    if (out.state !== 'unseen') return out;
    if (judged < MAX_JUDGED) return ledgerStep({ ...args, judged: judged + 1 });
    return { state: 'stop', text: `Stop. A tap of Dave's for PR #${pr} stands in the store, and it could not be read. PR #${pr} stays a draft. Nothing was asked or recorded. Call pr_checkpoint {pr} again in a moment.` };
  };
  if (pathway === null) {
    // A tap with no question: the read of the question can have failed, so look again before the tap goes. A carried tap has none for good and ends in a new question.
    if (tapped !== null && !asked && judged < MAX_JUDGED) return ledgerStep({ ...args, judged: judged + 1 });
    return again(tapped);
  }
  // A tap that is refused is used up and the question is asked again. The use names the tap it judged (label and time): when Dave tapped again meanwhile,
  // the newer tap stays and is judged on its own (a re-ask would reopen the offer and delete it).
  const refuse = (note) => {
    const used = d.decisionUse({ ...triple, label: tapped.label, at: tapped.at });
    if (used.ok === false && (used.reason === 'tap-changed' || used.reason === 'label-changed')) {
      if (judged >= MAX_JUDGED) return { state: 'stop', text: `Stop. Dave's tap on PR #${pr} changed ${MAX_JUDGED} times while it was judged. PR #${pr} stays a draft. Nothing was recorded. Call pr_checkpoint {pr} again.` };
      return ledgerStep({ ...args, judged: judged + 1 });
    }
    return again(used.ok === true ? null : tapped, note);
  };
  if (isStale(tapped, repickSince)) return refuse(REPICK_NOTE);
  if (pathway === 'wait') return kept(pr, d, [{ ...triple, label: tapped.label, at: tapped.at }]);
  // The labels of the question that Dave answered: a card can be saved, or go, between his tap and this call.
  const rows = askSpecOf(pr, result, slotLine, now, repo, [], cardTapped).values;
  if (rows[tapped.label] !== pathway) return refuse(changedNote(result, tapped.label, pathway));
  return { state: 'record', pathway, by: 'dave', text: `Dave picked ${pathway}. Record it.` };
}

/**
 * Why `--confirm <pathway> --by <by>` must refuse while the ledger flag is on, and the tap it read. { problem, label, at }: problem is null when the
 * confirm may go on; label and at are the tap's label and time (null for --by auto, which has no tap), the ones ledgerUse must use up.
 * Dave's pick needs his tap on the review question (the label of a paid row carries its price; the tap records the pick). One question; a paid row shows its price.
 * --by default never records. --by auto is not a tap and keeps its own rules. A tap made before `repickSince` (see ledgerStep) is refused with REPICK_NOTE.
 * With `result` (and `now`, in ms) the tapped label must also be a row of the question as it stands now, with the same pathway: a tap on a
 * free-slot row is refused once the slot is gone. Without `result` only the tap is checked. A refusal does not use the tap up (ledgerStep does).
 * `card: true` is in the answer only when the question of the tap showed a PR card.
 */
export function ledgerConfirmCheck({ pr, repo, head, pathway, by, result = null, now = Date.now(), repickSince = null, d = store }) {
  const no = (problem) => ({ problem, label: null, at: null });
  if (by === 'auto') return no(null);
  if (by === 'default') return no("checkpoint.ledger is on: --by default records nothing. Only Dave's tap (--by dave) or an eligible auto-confirm records.");
  if (pr === null) return no('checkpoint.ledger is on: --confirm needs --pr <number>, the PR whose question Dave answered.');
  const triple = { step: 'review', key: keyOf(pr, repo), head };
  const tapped = d.decisionRead(triple);
  const { pathway: tappedPathway, card } = questionTapped(triple, d, tapped);
  if (tappedPathway !== pathway) return no(`No tap of Dave's for ${pathway} on PR #${pr} at ${String(head).slice(0, 7)}. Call pr_checkpoint {pr}: it asks Dave.`);
  if (isStale(tapped, repickSince)) return no(`${REPICK_NOTE} Call pr_checkpoint {pr}: it asks Dave again.`);
  const yes = { problem: null, label: tapped.label, at: tapped.at, ...(card ? { card } : {}) };
  if (result === null) return yes;
  const row = askSpecOf(pr, result, '', now, repo, [], card).values[tapped.label];
  return row === pathway ? yes : no(`Dave's tap for ${pathway} on PR #${pr} is no longer a row of the question (the CodeRabbit slot changed). Nothing was recorded. Call pr_checkpoint {pr}: it asks Dave again.`);
}

/** The refusal text of ledgerConfirmCheck, or null. */
export const ledgerConfirmProblem = (args) => ledgerConfirmCheck(args).problem;

/**
 * Uses up the tap of a pathway and returns the result of decisionUse: { ok: true }, or { ok: false, reason } (no-decision, label-changed, lock).
 * --confirm --by dave calls it BEFORE it writes the record and refuses on a failure, so one tap never gives two records. `label` is the label that
 * ledgerConfirmCheck read: a tap Dave made in between is label-changed and stays. No label: the tap is used whatever its label (--by auto).
 * `at` (the tap time ledgerConfirmCheck read) makes a newer tap of the SAME label tap-changed. `check(row)` is judged inside the store lock: false is
 * slot-changed (see decisionUse). Both optional.
 * `returnRow: true` adds the used row's { label, at, tapAt, entry } to an ok result, read inside the lock before the delete.
 * `paidRound: true` writes the paid-round row of the used tap in the same lock (the result then has `paid`, see decisionUse): the tap and its paid row are one step.
 */
export function ledgerUse({ pr, repo, head, label, at, check, returnRow = false, paidRound = false, landRow = false, d = store }) {
  return d.decisionUse({ step: 'review', key: keyOf(pr, repo), head, label, at, check, returnRow, paidRound, landRow });
}

/** ledgerUse for a tap on "No review, land when READY" whose question showed a PR card: the land row keeps the card (landPickFromCard). The answer has the shape of ledgerUse. */
export function ledgerUseCard({ pr, repo, head, label, at, check, d = store }) {
  return d.landPickFromCard({ key: keyOf(pr, repo), head, label, at, check });
}

/**
 * The paid yes of a confirmed pick, or null when the pick is not a paid one (no price in its label). `row` is the used tap { label, tapAt, entry }.
 * A priced label is the paid yes whatever the slot is; the price is the cap (decisions.mjs capCentsOfLabel). Pure.
 */
export function paidYesOf(row, d = store) {
  const cents = d.capCentsOfLabel(row?.label);
  return cents === null ? null : { label: row.label, tapAt: row.tapAt ?? null, entry: row.entry ?? null, capCents: cents };
}
