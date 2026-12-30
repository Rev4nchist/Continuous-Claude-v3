import { centralTime } from './home-sentence';
import type { HomeAnswer } from './home-types';

/** A list that is not of now (card app-home-page). PURE. The store of the server and the page use the same words (home-store.ts, HomePage.tsx). */

/** A list of up to this age counts as one of now. Three times the pause between two questions of a page (useLiveData.ts). */
export const LIST_NOW_MS = 15_000;

/**
 * The same list, as one that is read again. Its items stay, because each one can still wait. But something new can be missing, and that is what the state
 * `part` says: an empty list proves nothing. A group that was not read stays `failed`. The sentence gives the time and makes no claim about what waits.
 */
export function oldReading(answer: HomeAnswer, nowMs: number): HomeAnswer {
  const at = Date.parse(answer.read_at);
  const time = Number.isFinite(at) ? centralTime(at, nowMs) : 'an unknown time';
  const groups = answer.groups.map((group) => (group.state === 'ok' ? { ...group, state: 'part' as const } : group));
  return { ...answer, groups, sentence: `Reading again. This is the list of ${time}.`, reading_again: true };
}
