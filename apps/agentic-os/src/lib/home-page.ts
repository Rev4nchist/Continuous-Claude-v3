import type { HomeGroup, HomeItem, HomeSectionKey, HomeView } from './home-types';

/**
 * What the Home page shows, from the answer of GET /api/home (card app-home-page, step 3). PURE: no file, no clock, no server, no browser.
 *
 * The rules are section 4 of the build contract. Every number that the page prints comes from here, next to exactly the rows that it opens.
 */

/** `open`: the rows that stand in the open, two at most. `rest`: the others, behind the line of the group. */
export type GroupRows = { open: HomeItem[]; rest: HomeItem[] };
/** `rest`: a number of rows behind the line. `none` only for a group that was read whole. */
export type GroupWord = { kind: 'rest' | 'none' | 'part' | 'not_checked'; text: string };
export type Address = { href: string; external: boolean };

const notBuilt = (): never => { throw new Error('not built yet'); };

export const groupTitle = (_key: HomeGroup['key']): string => notBuilt();
export const sectionTitle = (_key: HomeSectionKey): string => notBuilt();
export const groupRows = (_group: HomeGroup): GroupRows => notBuilt();
/** The words at the right side of the line of a group. Null: every row stands in the open, so the line has no number. */
export const groupWord = (_group: HomeGroup, _readAt: string): GroupWord | null => notBuilt();
/** "just now", "20 min", "3 h", "2 days", "at least 3 h". Null: no start is known. */
export const ageText = (_since: string | null, _atLeast: boolean, _readAt: string): string | null => notBuilt();
/** "Not read: Lane marks, Reminders (not read since 16:31), The list of the seat (of 24 December)". Null: everything was read. */
export const problemsText = (_problems: HomeView['problems']): string | null => notBuilt();
/** Where an item leads. Null: nowhere. */
export const itemAddress = (_item: Pick<HomeItem, 'opens'>): Address | null => notBuilt();
export const sectionAddress = (_key: HomeSectionKey): Address => notBuilt();
/** The address of an open item on the page itself: "/home?item=...". */
export const openItemAddress = (_id: string): string => notBuilt();
