import { isDue } from './home-due';
import { centralTime } from './home-sentence';
import { DATA_NOW_MS, HOME_GROUPS, HOME_SECTIONS, type HomeGroup, type HomeGroupKey, type HomeItem, type HomeSection, type HomeSectionKey, type HomeView } from './home-types';

/**
 * What the Home page shows, from the answer of GET /api/home (card app-home-page, step 3). PURE: no file, no clock, no server, no browser.
 *
 * The rules are section 4 of the build contract. Every number that the page prints comes from here, next to exactly the rows that it opens.
 * The one sentence of the page is not made here: it comes ready from the server (home-sentence.ts).
 */

/** `open`: the rows that stand in the open, two at most. `rest`: the others, behind the line of the group. */
export type GroupRows = { open: HomeItem[]; rest: HomeItem[] };
/** `rest`: a number of rows behind the line. `none` only for a group that was read whole. */
export type GroupWord = { kind: 'rest' | 'none' | 'part' | 'not_checked'; text: string };
export type Address = { href: string; external: boolean };

/** More rows than this never stand in the open, in a group and in the fold of a section. */
const OPEN_MAX = 2;

const GROUP_TITLES: Record<HomeGroupKey, string> = {
  question: 'Waiting for you', merge: 'Ready to merge', todo: 'To do for you', stall: 'Stalls', old: 'Old, please check',
};
const SECTION_TITLES: Record<HomeSectionKey, string> = {
  lanes: 'Lanes', sessions: 'Sessions', pulls: 'Pull requests', seat: 'Seat', projects: 'Projects', spend: 'Spend', clock: 'Next on the clock',
};

export const groupTitle = (key: HomeGroup['key']): string => GROUP_TITLES[key];
export const sectionTitle = (key: HomeSectionKey): string => SECTION_TITLES[key];

// ---------------------------------------------------------------- times

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** From this age on, the data of a section is old and its line says so. */
const OLD_DATA_MS = 12 * HOUR_MS;

/** The milliseconds from `since` to the read, or null when one of the two is no time. */
function passed(since: string | null, readAt: string): number | null {
  const ms = since === null ? NaN : Date.parse(readAt) - Date.parse(since);
  return Number.isFinite(ms) ? ms : null;
}

/** The time of day of a read in Central time, with the day when it is not the day of the list. Null: no time is known. */
const timeOf = (at: string | null, readAt: string): string | null => (passed(at, readAt) === null || at === null ? null : centralTime(Date.parse(at), Date.parse(readAt)));

/** "just now", "20 min", "3 h", "2 days", "at least 3 h". Null: no start is known, or an "at least" age is under one minute. */
export function ageText(since: string | null, atLeast: boolean, readAt: string): string | null {
  const ms = passed(since, readAt);
  if (ms === null) return null;
  // Also a time after the read: two clocks, or a row that was written during the read. With "at least", under one minute proves no age.
  if (ms < MINUTE_MS) return atLeast ? null : 'just now';
  const days = Math.floor(ms / DAY_MS);
  const text = ms < HOUR_MS ? `${Math.floor(ms / MINUTE_MS)} min` : ms < DAY_MS ? `${Math.floor(ms / HOUR_MS)} h` : `${days} ${days === 1 ? 'day' : 'days'}`;
  return atLeast ? `at least ${text}` : text;
}

/** The age of the data of a section. Null: it is fresh, or the line of the section says already that it was not checked. */
export function dataAge({ at, state }: Pick<HomeSection, 'at' | 'state'>, readAt: string): { text: string; old: boolean } | null {
  const age = ageText(at, false, readAt);
  if (state === 'not_checked' || age === null || age === 'just now') return null;
  const old = (passed(at, readAt) ?? 0) >= OLD_DATA_MS;
  return { text: old ? `Old data, read ${age} ago` : `Read ${age} ago`, old };
}

// ---------------------------------------------------------------- groups

/** The rows that Dave can act on now stand in the open, two at most. All the others are the rest: no row falls away. */
export function groupRows({ items }: HomeGroup): GroupRows {
  const open = items.filter(isDue).slice(0, OPEN_MAX);
  return { open, rest: items.filter((item) => !open.includes(item)) };
}

/**
 * " at 11:00" when the group is empty or every row comes from a feed that is not of now. The other groups are read at the time of the list. A row holds the
 * time of the feed itself: `last_ok` can be the last good read of the Land questions.
 */
function feedTime({ key, state, last_ok, items }: HomeGroup, readAt: string): string {
  const fromFeed = items.every(({ source }) => source === 'Pull requests');
  const at = items[0]?.source_at ?? last_ok;
  const old = key === 'merge' && state !== 'failed' && fromFeed && (passed(at, readAt) ?? 0) > DATA_NOW_MS;
  return old ? ` at ${timeOf(at, readAt)}` : '';
}

/** The number of the rows behind a line, with the word that is true for every one of them. */
function restText(key: HomeGroupKey, rest: HomeItem[]): string {
  const n = rest.length;
  if (key === 'question') return String(n);
  if (key === 'old') return `${n} ${n === 1 ? 'mark' : 'marks'}`;
  if (key === 'todo' && rest.every(({ when }) => when === 'later')) return `${n} later`;
  if (key === 'stall' && rest.every(({ certainty }) => certainty === 'guessed')) return `${n} guessed`;
  return `${n} more`;
}

/** The words at the right side of the line of a group. Null: every row stands in the open, so the line has no number. `old`: HomeAnswer.reading_again. */
export function groupWord(group: HomeGroup, readAt: string, old = false): GroupWord | null {
  if (group.state === 'failed') {
    const since = timeOf(group.last_ok, readAt);
    return { kind: 'not_checked', text: since === null ? 'not checked yet' : `not checked since ${since}` };
  }
  if (group.items.length === 0 && group.state === 'ok') return { kind: 'none', text: `none${feedTime(group, readAt)}` };
  if (group.items.length === 0) return { kind: 'part', text: [...(group.whole_then ? [] : ['not everything was read']), ...(old ? [`read at ${readTime(readAt)}`] : [])].join(', ') };
  const { rest } = groupRows(group);
  return rest.length === 0 ? null : { kind: 'rest', text: restText(group.key, rest) };
}

/** One line of the index: one group, or the empty groups that stand side by side (`groups` has more than one). */
export type IndexLine = { groups: HomeGroup[]; title: string };

/** Read whole, now, and empty: only such groups share one line "none". */
const isEmpty = (group: HomeGroup, readAt: string): boolean => group.state === 'ok' && group.items.length === 0 && feedTime(group, readAt) === '';
/** "Ready to merge, to do for you, stalls". The title of the old marks has a comma in it, so it gets another name in a row of names. */
const joinedTitle = (groups: HomeGroup[]): string =>
  groups.length === 1 ? groupTitle(groups[0].key) : groups.map(({ key }, i) => (key === 'old' ? 'old marks' : i === 0 ? groupTitle(key) : groupTitle(key).toLowerCase())).join(', ');

/** The groups under the sentence, in their order. The questions are not here: they stand under the sentence. */
export function indexLines(groups: readonly HomeGroup[], readAt: string): IndexLine[] {
  const runs: HomeGroup[][] = [];
  for (const key of HOME_GROUPS.filter((one) => one !== 'question')) {
    const group = groups.find((one) => one.key === key);
    const last = runs.at(-1);
    if (!group) continue;
    if (last && [group, ...last].every((one) => isEmpty(one, readAt))) last.push(group);
    else runs.push([group]);
  }
  // With rows the time stands behind the name, because the line can have no word at its right side.
  return runs.map((run) => ({ groups: run, title: joinedTitle(run) + (run[0].items.length > 0 ? feedTime(run[0], readAt) : '') }));
}

// ---------------------------------------------------------------- what was not read

/** The weaker of the two reasons of a problem (home-sections.ts). */
const READ_IN_PART = 'read in part';

/** "Not fully read: Lane marks, Reminders (not read since 16:31), The list of the seat (of 24 December)". Null: everything was read. */
export function problemsText(problems: HomeView['problems']): string | null {
  // "Pull requests" is the name of a source of items and of a section. It shows once, with the reason that says more.
  const reasons = new Map<string, string>();
  for (const { name, text } of problems) if ((reasons.get(name) ?? READ_IN_PART) === READ_IN_PART) reasons.set(name, text);
  const byText = new Map<string, string[]>();
  for (const [name, text] of reasons) byText.set(text, [...(byText.get(text) ?? []), name]);
  return byText.size === 0 ? null : `Not fully read: ${[...byText].map(([text, names]) => `${names.join(', ')} (${text})`).join(', ')}`;
}

/** True when a question can wait that the page does not show: nobody read the questions, or a part of them was read and it held none. */
export function questionHidden(groups: readonly HomeGroup[]): boolean {
  const group = groups.find(({ key }) => key === 'question');
  return group === undefined || group.state === 'failed' || (group.state === 'part' && group.items.length === 0);
}

/**
 * The line for an item that the list does not hold. "Gone" is a claim, and only a whole read of its source gives it: else a question that still waits looks
 * settled. `source`: the one of the open item. Null: no list of this visit held the id, so nobody knows its source, and then everything must be read.
 * `old`: an old list proves nothing, because the item can be newer (HomeAnswer.reading_again).
 */
export function goneText(problems: HomeView['problems'], source: string | null, old = false): string {
  const unread = old || (source === null ? problems.length > 0 : problems.some(({ name }) => name === source));
  return unread ? 'Not in the list now, and not everything was read. It can still wait.' : 'This is gone. It was answered or it moved.';
}

export const readTime = (readAt: string): string => timeOf(readAt, readAt) ?? 'an unknown time';
export const footText = ({ read_at, silent }: Pick<HomeView, 'read_at' | 'silent'>): string =>
  `Read at ${readTime(read_at)}.${silent.length > 0 ? ` Not seen here: ${silent.join(', ')}.` : ''}`;

// ---------------------------------------------------------------- sections

/** What the fold of a section shows: two live rows, the number of the other live rows, and the old marks apart. */
export function sectionRows(section: Pick<HomeSection, 'items'>, groups: readonly HomeGroup[]): { live: HomeItem[]; others: number; old: HomeItem[] } {
  const ids = new Set(section.items);
  const mine = groups.flatMap(({ items }) => items).filter(({ id }) => ids.has(id));
  const live = mine.filter(({ kind }) => kind !== 'old').sort((a, b) => Number(isDue(b)) - Number(isDue(a)));
  return { live: live.slice(0, OPEN_MAX), others: Math.max(0, live.length - OPEN_MAX), old: mine.filter(({ kind }) => kind === 'old') };
}

/** More characters than this do not fit in one row of a phone. */
const LINE_MAX = 44;
/** The words of a section in two parts when they are long: on the phone the second part stands in a row of its own. */
export function lineParts({ key, line }: Pick<HomeSection, 'key' | 'line'>): [string, string | null] {
  const cut = line.indexOf(', ');
  return cut < 0 || sectionTitle(key).length + line.length <= LINE_MAX ? [line, null] : [line.slice(0, cut), line.slice(cut + 2)];
}

// ---------------------------------------------------------------- addresses

/** The one repo that the pull request feed may hold (src/server/queries/home.ts). An item carries only the number. */
const PULLS = 'https://github.com/rev4nchist/continuous-claude-v3/pull/';
const SECTION_PATHS: Record<HomeSectionKey, string> = {
  lanes: '/?view=board', sessions: '/?view=sessions', pulls: '/?view=overview', seat: '/?view=seat', projects: '/progress', spend: '/?view=spend', clock: '/?view=board',
};
/** The exact form of each reference. A text of any other form never gets into an address. */
const LANE_REF = /^([a-z0-9][a-z0-9-]{0,63})\/[a-z0-9][a-z0-9-]{0,199}$/;
const SESSION_REF = /^[0-9a-f]{8}$/;
const PULL_REF = /^[1-9]\d{0,6}$/;

export const sectionAddress = (key: HomeSectionKey): Address => ({ href: SECTION_PATHS[key], external: false });

/** Where an item leads. Null: nowhere. */
export function itemAddress({ opens }: Pick<HomeItem, 'opens'>): Address | null {
  if (opens === null) return null;
  const { section, ref } = opens;
  if (section === 'pulls' && ref !== null) return PULL_REF.test(ref) ? { href: `${PULLS}${ref}`, external: true } : null;
  if (section === 'sessions' && ref !== null) return SESSION_REF.test(ref) ? { href: `${SECTION_PATHS.sessions}&session=${ref}`, external: false } : null;
  if (section === 'lanes' && ref !== null) {
    const board = LANE_REF.exec(ref)?.[1];
    return board === undefined ? null : { href: `${SECTION_PATHS.lanes}&project=${board}`, external: false };
  }
  // The other sections have no form of a reference, so their items lead to the section.
  return sectionAddress(section);
}

/** The address of an open item on the page itself: "/home?item=...". */
export const openItemAddress = (id: string): string => `/home?item=${encodeURIComponent(id)}`;

/** The menu: the seven sections, then the two pages that have no section of their own. */
export const HOME_MENU: { title: string; href: string }[] = [
  ...HOME_SECTIONS.map((key) => ({ title: sectionTitle(key), href: SECTION_PATHS[key] })),
  { title: 'Overview', href: '/?view=overview' },
  { title: 'Progress', href: '/progress' },
];

// ---------------------------------------------------------------- one item

export const findItem = ({ groups }: Pick<HomeView, 'groups'>, id: string): HomeItem | undefined => groups.flatMap(({ items }) => items).find((item) => item.id === id);

/** Who asks. A session with no name shows its handle, else nobody can find it. */
export function asker({ answer_in, section }: Pick<HomeItem, 'answer_in' | 'section'>): string {
  if (answer_in !== null) return `${answer_in.name ?? `Session ${answer_in.handle}`} asks`;
  return section === 'seat' ? 'The seat asks' : section === 'lanes' ? 'A lane asks' : 'A session asks';
}

/** True when the server cut the sentence and `detail` starts with the whole text: then two rows of the title are enough. Somebody can also type the dots. */
export const isCut = ({ sentence, detail }: Pick<HomeItem, 'sentence' | 'detail'>): boolean =>
  sentence.endsWith('\u2026') && detail !== null && detail.startsWith(sentence.slice(0, -1));

/** The small words at the right of a row: the condition of a later to do, else the age. */
export const rowNote = (item: HomeItem, readAt: string): string | null =>
  item.when === 'later' && item.condition !== null ? item.condition : ageText(item.since, item.since_at_least, readAt);

function placeText({ id, kind, section, answer_in }: HomeItem): string | null {
  // The list does not say who holds the lane, so the text names both places. The seat can type an id with "lane:" too, so the section counts.
  if (section === 'lanes' && id.startsWith('lane:')) return 'In the session that holds this lane. When none holds it: in the session of the seat. This page only reads.';
  if (answer_in !== null) return `In the session ${answer_in.name ?? `${answer_in.handle}, which has no name`}. This page only reads.`;
  if (kind !== 'question') return null;
  return `${section === 'seat' ? 'In the session of the seat' : 'In the session that asks'}. This page only reads.`;
}

function sourceText({ id, source, source_at, certainty }: HomeItem, readAt: string): string {
  const at = timeOf(source_at, readAt);
  const guess = id.startsWith('dialog:') ? 'guessed: the session wrote nothing after the dialog opened' : 'guessed from the words of a note';
  return [source, ...(at === null ? [] : [`read ${at}`]), ...(certainty === 'guessed' ? [guess] : [])].join(', ');
}

/** The facts of an open item, only the ones that exist, in the order of the page. */
export function itemFacts(item: HomeItem, readAt: string): { name: string; text: string }[] {
  const facts: [string, string | null][] = [
    ['When', item.condition], ['Recommended', item.recommend], ['Where you answer', placeText(item)], ['Source', sourceText(item, readAt)],
  ];
  return facts.flatMap(([name, text]) => (text ? [{ name, text }] : []));
}

/** The words of the link of an open item. Fixed words, and at most the name of the session. */
export function itemLinkText({ opens, answer_in }: Pick<HomeItem, 'opens' | 'answer_in'>): string {
  if (opens?.section === 'pulls' && opens.ref !== null) return `Open pull request ${opens.ref} on GitHub`;
  const name = opens?.section === 'sessions' ? answer_in?.name : null;
  return opens === null ? '' : `Open ${sectionTitle(opens.section)}${name ? `, ${name}` : ''}`;
}
