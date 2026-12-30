import type { HomeLandAsk, HomePull, HomeRead, HomeSources, HomeTyped, TapAnswer } from './home-types';

/**
 * Which questions still wait for Dave (card app-home-page). PURE: no file, no clock, no server.
 *
 * An answer closes a row only when it surely belongs to it: the same step, repo, number and full head. Without the feed or the log nobody knows, and the
 * row stays. A Land question names its own head. The feed can still hold an earlier one.
 */

const DAY_MS = 24 * 60 * 60_000;
const FULL_HEAD = /^[0-9a-f]{40}$/i;
/** The only two typed ids that an answer of Dave can close. The word is the step of the answer. */
const TAP_ID = /^(land|review):([1-9]\d{0,6})$/;
/** The store of the answers forgets an open offer after 7 days, so an older answer could hide a question that was asked again. */
export const ANSWER_MAX_MS = 7 * DAY_MS;
/** The export of the feed reads its list first, and writes its time at the end of a run of 7 minutes at most (scripts/github/open-prs.mjs). */
export const FEED_RUN_MS = 7 * 60_000;
/** Two clocks can differ by some minutes (reader-sources.ts has the same limit). A time that is later than this proves nothing. */
export const CLOCK_SKEW_MS = 5 * 60_000;

/** The rows of a read, and none when it failed. */
export const valueOf = <T>(read: HomeRead<T[]>): T[] => (read.ok ? read.value : []);

/** The review pick and a carried approval keep the same start of the label as the Land dialog. */
export const isLandYes = (label: string): boolean => /^Land (?:now|when READY)\b/.test(label);

function answersOf({ taps, feedRepo }: HomeSources, step: string, pr: number, repo = feedRepo): TapAnswer[] {
  return valueOf(taps).filter((tap) => tap.step === step && tap.pr === pr && tap.repo.toLowerCase() === repo.toLowerCase());
}

/** A missing or short head cannot identify an answer. */
export function answersAtHead(sources: HomeSources, step: string, row: HomePull | HomeLandAsk): TapAnswer[] {
  const head = row.head?.toLowerCase();
  if (!head || !FULL_HEAD.test(head)) return [];
  return answersOf(sources, step, row.pr, 'repo' in row ? row.repo : sources.feedRepo)
    .filter((tap) => tap.head.toLowerCase() === head && sources.nowMs - tap.atMs <= ANSWER_MAX_MS);
}

/** When the export read its list, at the earliest. Null: no feed, or one with no usable time. Then nothing is surely older than the feed. */
const listMs = ({ pulls, pullTimeKnown }: HomeSources): number | null => (pulls.ok && pullTimeKnown ? pulls.atMs - FEED_RUN_MS : null);

/** M0. The log is read before the store, so an offer can still stand open there for a moment after the tap. */
const isQuestionAnswered = (sources: HomeSources, ask: HomeLandAsk): boolean => answersAtHead(sources, 'land', ask).some(({ atMs }) => atMs >= ask.atMs);

/** Surely no Land question of this repo waits for this number. A read in part proves nothing. */
const noLandQuestion = (sources: HomeSources, pr: number): boolean => sources.landAsks.ok && !sources.landAsks.partial
  && !sources.landAsks.value.some((ask) => ask.pr === pr && ask.repo.toLowerCase() === sources.feedRepo.toLowerCase() && !isQuestionAnswered(sources, ask));

/**
 * Has Dave answered this typed row? Every label is an answer. Without the feed or the log nobody knows, and the row stays. Three ways:
 * - at the head that the feed holds;
 * - a Land answer that is newer than the feed, at any head, when no Land question waits: the feed does not know the head of the question yet;
 * - at any head from before the feed, when it does not hold the number: else the row would come back after the land. A newer answer does not count there,
 *   because a pull request that was opened after the export is not in it yet.
 * The last two need a whole feed of now: for one that stopped, every answer looks new, and the row can belong to a later push.
 */
export function isAnswered(row: HomeTyped, sources: HomeSources): boolean {
  const key = TAP_ID.exec(row.id);
  if (key === null || !sources.taps.ok || !sources.pulls.ok) return false;
  const [step, pr] = [key[1], Number(key[2])];
  const pull = sources.pulls.value.find((one) => one.pr === pr);
  if (pull && answersAtHead(sources, step, pull).length > 0) return true;
  const feedMs = listMs(sources);
  if (feedMs === null || !sources.pullListWhole) return false;
  const answers = answersOf(sources, step, pr);
  if (step === 'land' && noLandQuestion(sources, pr) && answers.some(({ atMs }) => atMs >= feedMs)) return true;
  return !pull && answers.some(({ atMs }) => atMs < feedMs);
}

/** What Home says about the Land step of the pull requests. */
export type LandRow = {
  place: 'merge' | 'old';
  /** Only the feed can say ready. */
  words: 'ready' | 'asked';
  repo: string; pr: number;
  pull: HomePull | null;
  /** Time of the question. Null when the store was not read. */
  sinceMs: number | null;
};

type Counts = { asked: number; answered: number; unasked: number; passed: number };
type LandTable = { rows: LandRow[]; counts: Counts; stuck: Set<number> };

/** M0 comes first, even for another repo. A feed that may predate the question cannot disprove it. */
function questionResult(sources: HomeSources, ask: HomeLandAsk, pull: HomePull | null): LandRow | 'checks' | null {
  const { feedRepo, nowMs, pullListWhole } = sources;
  const { repo, pr, atMs } = ask;
  const feedMs = listMs(sources);
  if (isQuestionAnswered(sources, ask)) return null;
  const row: LandRow = { repo, pr, pull, sinceMs: atMs, place: 'merge', words: 'asked' };
  if (repo.toLowerCase() !== feedRepo.toLowerCase()) return nowMs - atMs > DAY_MS ? { ...row, place: 'old' } : row;
  if (feedMs === null || atMs >= feedMs) return row;
  if (!pull) return pullListWhole ? null : row;
  // A missing or abbreviated head proves neither a change of head nor readiness at this head.
  if (!pull.head || !FULL_HEAD.test(pull.head)) return row;
  if (pull.head.toLowerCase() !== ask.head.toLowerCase()) return null;
  if (pull.ready === true && !pull.draft) return { ...row, words: 'ready' };
  // Unknown checks prove nothing against the question, but a draft cannot land.
  return pull.ready === null && !pull.draft ? row : 'checks';
}

/** M8 and M9. A refusal is an answer, but no land is due. A newer tap replaces the earlier one. */
function withoutQuestion(sources: HomeSources, pull: HomePull, table: LandTable): void {
  const { pulls, landAsks, taps, feedRepo } = sources;
  if (!pulls.ok || pull.ready !== true || pull.draft) return;
  const answers = answersAtHead(sources, 'land', pull);
  if (!landAsks.ok && answers.length === 0) {
    // M12 falls back to the feed. The same pull request must not also count as passed.
    table.rows.push({ repo: feedRepo, pr: pull.pr, pull, sinceMs: null, place: 'merge', words: 'ready' });
    return;
  }
  const feedMs = listMs(sources);
  const last = answers.reduce<TapAnswer | null>((a, b) => (!a || b.atMs >= a.atMs ? b : a), null);
  // An answer that is not surely older than the feed can belong to a head that the feed does not know: then somebody did ask, and an earlier yes is history.
  const answeredSince = answersOf(sources, 'land', pull.pr).some(({ atMs }) => feedMs === null || atMs >= feedMs);
  const stuck = last !== null && isLandYes(last.label) && !answeredSince;
  if (stuck) table.stuck.add(pull.pr);
  if (!landAsks.ok || landAsks.partial || !taps.ok || taps.partial) table.counts.passed += 1;
  else if (stuck) table.counts.answered += 1;
  else if (!last && !answeredSince) table.counts.unasked += 1;
}

/** The items, the section line and the stalls all ask this one table. A pull request stands in it one time: with its question, or without one. */
function landTable(sources: HomeSources): LandTable {
  const table: LandTable = { rows: [], counts: { asked: 0, answered: 0, unasked: 0, passed: 0 }, stuck: new Set() };
  const remaining = new Map(valueOf(sources.pulls).map((pull) => [pull.pr, pull]));
  for (const ask of valueOf(sources.landAsks)) {
    const local = ask.repo.toLowerCase() === sources.feedRepo.toLowerCase();
    const pull = local ? remaining.get(ask.pr) ?? null : null;
    const result = questionResult(sources, ask, pull);
    // A dead question is no question: for the new head nobody has asked yet.
    if (local && result) remaining.delete(ask.pr);
    if (result === 'checks') table.counts.asked += 1;
    else if (result) table.rows.push(result);
  }
  for (const pull of remaining.values()) withoutQuestion(sources, pull, table);
  return table;
}

export function landRows(sources: HomeSources): LandRow[] {
  return landTable(sources).rows;
}

export function landCounts(sources: HomeSources): Counts {
  return landTable(sources).counts;
}

export function isLandStuck(sources: HomeSources, pr: number): boolean {
  return landTable(sources).stuck.has(pr);
}
