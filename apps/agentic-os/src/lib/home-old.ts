import { centralTime } from './home-sentence';
import type { HomeAnswer, HomeSection } from './home-types';

/** A list of Home that is not of now (card app-home-page). PURE. The store of the server and the page use the same words (home-store.ts, HomePage.tsx). */

/** A page that shows a list already keeps the words of it up to this age. Three times the pause between two questions of a page (useLiveData.ts). */
export const LIST_NOW_MS = 15_000;

/** `again`: a new read runs. `stuck`: it runs since long, so something can be broken. `unknown`: no answer came, so nobody knows whether one runs. */
export type NewRead = 'again' | 'stuck' | 'unknown';

/** "none open, read at 00:06". What was not read says its own time already. */
function oldSection(section: HomeSection, time: string): HomeSection {
  if (section.state === 'not_checked') return section;
  const readAt = `read at ${time}`;
  return { ...section, line: `${section.line}, ${readAt}`, more: section.more.length > 0 ? [...section.more, readAt] : [] };
}

/**
 * The same list, with the words of an old one: `reading_again` is true. Its items stay, because each one can still wait. But something new can be missing,
 * and that is what the state `part` says: an empty list proves nothing. A group that was not read stays `failed`. The sentence and the words of each section
 * give the time of the list. A problem comes to it only when no new list does, and the page takes that for an alarm.
 */
export function oldReading(answer: HomeAnswer, nowMs: number, newRead: NewRead): HomeAnswer {
  const at = Date.parse(answer.read_at);
  const time = Number.isFinite(at) ? centralTime(at, nowMs) : 'an unknown time';
  return {
    ...answer,
    reading_again: true,
    sentence: `${newRead === 'unknown' ? '' : 'Reading again. '}This is the list of ${time}.`,
    groups: answer.groups.map((group) => (group.state === 'ok' ? { ...group, state: 'part' as const, whole_then: true as const } : group)),
    sections: answer.sections.map((section) => oldSection(section, time)),
    problems: newRead === 'stuck' ? [...answer.problems, { name: 'Home', text: `no new list since ${time}` }] : answer.problems,
  };
}
