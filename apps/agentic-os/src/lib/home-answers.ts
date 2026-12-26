import type { HomePull, HomeRead, HomeSources, HomeTyped, TapAnswer } from './home-types';

/**
 * Which answers of Dave close a row of Home (card app-home-page). PURE: no file, no clock, no server.
 *
 * An answer closes a row only when it surely belongs to it: the same step, repo, number and full head. Without the feed or the log nobody knows, and the
 * row stays.
 */

const DAY_MS = 24 * 60 * 60_000;
/** The only two typed ids that an answer of Dave can close. The word is the step of the answer. */
const TAP_ID = /^(land|review):([1-9]\d{0,6})$/;
/** The store of the answers forgets an open offer after 7 days, so an older answer could hide a question that was asked again. */
const ANSWER_MAX_MS = 7 * DAY_MS;
/** The export of the feed reads its list first, and writes its time at the end of a run of 7 minutes at most (scripts/github/open-prs.mjs). */
export const FEED_RUN_MS = 7 * 60_000;

/** The rows of a read, and none when it failed. */
export const valueOf = <T>(read: HomeRead<T[]>): T[] => (read.ok ? read.value : []);

function answersOf({ taps, feedRepo }: HomeSources, step: string, pr: number): TapAnswer[] {
  return valueOf(taps).filter((tap) => tap.step === step && tap.pr === pr && tap.repo.toLowerCase() === feedRepo.toLowerCase());
}

/** The answers to an open pull request at its present head. With no head in the feed there is none. */
export const answersAtHead = (sources: HomeSources, step: string, { pr, head }: HomePull): TapAnswer[] =>
  answersOf(sources, step, pr).filter((tap) => tap.head === head && sources.nowMs - tap.atMs <= ANSWER_MAX_MS);

/**
 * Has Dave answered this typed row? At the present head of the pull request, or, when a whole feed does not hold it any more, at any head: else the row
 * would come back after the land. There only an answer from before the feed counts: a pull request that was opened after the export is not in it yet.
 * Every label is an answer. Without the feed or the log nobody knows, and the row stays.
 */
export function isAnswered(row: HomeTyped, sources: HomeSources): boolean {
  const key = TAP_ID.exec(row.id);
  if (key === null || !sources.taps.ok || !sources.pulls.ok) return false;
  const { value: pulls, atMs: feedMs, partial } = sources.pulls;
  const pull = pulls.find(({ pr }) => pr === Number(key[2]));
  if (pull) return answersAtHead(sources, key[1], pull).length > 0;
  return !partial && answersOf(sources, key[1], Number(key[2])).some(({ atMs }) => atMs < feedMs - FEED_RUN_MS);
}

/** A ready pull request that waits for his Land answer at this head. */
export const isMerge = (pull: HomePull, sources: HomeSources): boolean => pull.ready === true && !pull.draft && answersAtHead(sources, 'land', pull).length === 0;
