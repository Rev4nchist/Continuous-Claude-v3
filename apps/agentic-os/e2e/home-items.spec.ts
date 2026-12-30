import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, test } from '@playwright/test';

import { buildHome } from '../src/lib/home-items';
import {
  HOME_GROUPS, HOME_SECTIONS, type HomeAsk, type HomeDialog, type HomeFacts, type HomeFinish, type HomeGroupKey, type HomeItem, type HomeLandAsk, type HomeLaneAsk, type HomePull, type HomeRead,
  type HomeReminder, type HomeSectionKey, type HomeSources, type HomeStall, type HomeTyped, type HomeView, type TapAnswer,
} from '../src/lib/home-types';
import { countListed, maskString } from '../src/lib/listed-id-mask';
import { noteFlags } from '../src/lib/note-flags';
import { computeStalls } from '../src/lib/stalls';
import { buildWaitingList } from '../src/lib/waiting-list';
import { askSince, type NoteEvent } from '../src/server/queries/home-lane-asks';
import { cleanText } from '../src/server/queries/lane-coord';
import { createBoardLoader } from '../src/server/sources/board-shared';
import { parseTapLog } from '../src/server/sources/tap-log';
import { COMMENT, IDS_WITH_WORD, PR, SHA, WORD_ID } from './listed-id-fixtures';

/**
 * Card app-home-page, step 2: the item list of Home. PURE: no server, no database, no clock. Written from the build contract, before the code.
 *
 * Ways the list can be wrong. The numbers are the lines of section 6 of the contract; 2 and 3 stand in home-sentence.spec.ts, 12 in readers-sources.spec.ts,
 * 13 in waiting-list.spec.ts and build-pages.test.mjs, and the read of 8 on a database in home-lane-asks-db.spec.ts.
 *   1  a source that failed reads as "none"
 *   4  a ready pull request stands twice: also as a stall, or as a row of the seat
 *   5  the id of a typed row comes from its place in the list
 *   6  a typed row stays after its answer, or goes with an answer that is not its own
 *   7  the ask of a session that went silent is lost
 *   8  a lane mark never gets old, or an edit of another part of the note makes it young
 *   9  an item stands twice or in no group, or a section names an id that does not exist
 *   10 a session with three open asks shows one
 *   11 a listed id goes out in a text or in an id, or an item with a changed id opens something
 *   14 a path, a full session id, a key or a head sha goes out
 *   15 a row of the tap log that the app does not know closes something, or stops the read
 * One more for each row of the field table of section 10 that no line covers:
 *   F1 dialog, F2 reminder, F3 stall, F4 finish
 */

// ---------------------------------------------------------------- the sources: all good, all empty

/** Thursday 01:30 in Central time. */
const NOW = Date.parse('2026-12-24T07:30:00.000Z');
/** The same Central day, and the evening before it. Both are 24 December in UTC. */
const AT_0105 = Date.parse('2026-12-24T07:05:00.000Z');
const WED_2331 = Date.parse('2026-12-24T05:31:00.000Z');
const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const iso = (ms: number) => new Date(ms).toISOString();

const read = <T>(value: T, patch: { partial?: boolean; atMs?: number } = {}): HomeRead<T> => ({ ok: true, value, atMs: NOW, partial: false, ...patch });
const failed = (lastOkMs: number | null = null): { ok: false; lastOkMs: number | null } => ({ ok: false, lastOkMs });

const FACTS: HomeFacts = {
  lanes: read({ boards: 3, inProgress: 4, next: 2, blocked: 1, later: 5 }), sessions: read({ live: 2, working: 1, quiet: 0 }), pulls: read({ open: 0, landedToday: 0 }),
  seat: read({ live: true, unread: 0, compactsIn24h: 0 }), projects: read({ total: 6, open: 2, done: 4, noEnd: 0 }), spend: read({ weekPct: 40, resetsAtMs: null }), clock: read([]),
};
const REPO = 'made-up/repo';
/** Every source read whole, with nothing in it. A test gives only the field that it is about. */
const sources = (patch: Partial<HomeSources> = {}): HomeSources => ({
  nowMs: NOW, feedRepo: REPO, asks: read([]), dialogs: read([]), laneAsks: read([]), typed: read([]), olderTyped: null, finish: read([]), pulls: read([]), landAsks: read([]),
  pullListWhole: true, pullTimeKnown: true, taps: read([]), reminders: read([]), stalls: read([]), facts: FACTS, silent: [], ...patch,
});
const mask = (text: string): string => maskString(text, IDS_WITH_WORD).text;
const home = (patch: Partial<HomeSources> = {}, with_ = mask): HomeView => buildHome(sources(patch), with_);

// ---------------------------------------------------------------- made-up rows

const SID = 'aaaa1111';
const OTHER_SID = 'bbbb2222';
const HEAD = '0a1b2c3d'.repeat(5);
const OTHER_HEAD = '9f8e7d6c'.repeat(5);

const ask = (patch: Partial<HomeAsk> = {}): HomeAsk =>
  ({ sid8: SID, session: 'Chart builder', project: 'made-up-app', text: 'Which color for the chart?', recommend: 'Blue', sinceMs: NOW - HOUR, lastSignMs: NOW - HOUR, ...patch });
const dialog = (patch: Partial<HomeDialog> = {}): HomeDialog =>
  ({ sid8: SID, session: 'Chart builder', project: 'made-up-app', certainty: 'sure', sinceMs: NOW - HOUR, questions: null, ...patch });
const laneAsk = (patch: Partial<HomeLaneAsk> = {}): HomeLaneAsk =>
  ({ board: 'made-up-board', lane: 'chart-colors', title: 'Chart colors', ask: 'Dave picks the color', sinceMs: NOW - DAY, atLeast: false, holderSid8: null, ...patch });
const typed = (patch: Partial<HomeTyped> = {}): HomeTyped =>
  ({ id: 'pick-color', text: 'Pick the color of the chart', recommend: 'Blue', kind: null, when: null, condition: null, untilMs: null, ...patch });
const finish = (patch: Partial<HomeFinish> = {}): HomeFinish => ({ id: 'aos-1', question: 'Start the app at logon?', recommend: 'Yes', ...patch });
const pull = (pr: number, patch: Partial<HomePull> = {}): HomePull => ({ pr, head: HEAD, draft: false, ready: true, lane: null, branch: `card/made-up-${pr}`, ...patch });
const landPr = (pr: number, patch: Partial<HomeLandAsk> = {}): HomeLandAsk => ({ repo: REPO, pr, head: HEAD, atMs: NOW - HOUR, ...patch });
const answer = (patch: Partial<TapAnswer> = {}): TapAnswer => ({ step: 'review', repo: REPO, pr: 23, head: HEAD, label: 'Free review', atMs: NOW - HOUR, ...patch });
const reminder = (patch: Partial<HomeReminder> = {}): HomeReminder => ({ board: 'made-up-board', lane: 'renew-pass', title: 'Renew the pass', dueMs: NOW - HOUR, ...patch });
const stall = (patch: Partial<HomeStall> = {}): HomeStall =>
  ({ kind: 'lease-ran-out', subject: 'chart-colors', board: 'made-up-board', sentence: 'The lease ended and the lane is still held.', certainty: 'sure', sinceMs: NOW - HOUR, ...patch });

const group = (view: HomeView, key: HomeGroupKey) => {
  const found = view.groups.find((g) => g.key === key);
  if (!found) throw new Error(`no group ${key}`);
  return found;
};
const section = (view: HomeView, key: HomeSectionKey) => {
  const found = view.sections.find((s) => s.key === key);
  if (!found) throw new Error(`no section ${key}`);
  return found;
};
const allItems = (view: HomeView): HomeItem[] => view.groups.flatMap((g) => g.items);
/** The group that holds an id, or "gone". */
const placeOf = (view: HomeView, id: string): string => view.groups.find((g) => g.items.some((i) => i.id === id))?.key ?? 'gone';
/** The sentence with its fixed spaces (U+00A0) as spaces: a check for words must not pass because of a space. */
const sentenceOf = (view: HomeView): string => view.sentence.replace(/\u00a0/g, ' ');
const statesOf = (view: HomeView) => Object.fromEntries(view.groups.map((g) => [g.key, g.state]));

// ---------------------------------------------------------------- the lines of section 6

const ALL_OK = { question: 'ok', merge: 'ok', todo: 'ok', stall: 'ok', old: 'ok' };
type GroupSource = 'asks' | 'dialogs' | 'laneAsks' | 'typed' | 'finish' | 'pulls' | 'landAsks' | 'taps' | 'reminders' | 'stalls';
/** Each source, its name in `problems`, the groups that miss it, and whether it gives items to them or only closes them. */
const EACH_SOURCE: [GroupSource, string, Partial<Record<HomeGroupKey, 'part' | 'failed'>>, 'gives' | 'closes'][] = [
  ['asks', 'Open questions', { question: 'part', old: 'part' }, 'gives'],
  ['dialogs', 'Dialog flags', { question: 'part', old: 'part' }, 'gives'],
  ['laneAsks', 'Lane marks', { question: 'part', old: 'part' }, 'gives'],
  ['typed', 'The list of the seat', { question: 'part', todo: 'part', old: 'part' }, 'gives'],
  ['finish', 'Finish Line', { old: 'part' }, 'gives'],
  ['pulls', 'Pull requests', { merge: 'part' }, 'gives'],
  ['landAsks', 'Land questions', { merge: 'part', old: 'part' }, 'gives'],
  ['taps', 'Your answers', { question: 'part', merge: 'part', todo: 'part' }, 'closes'],
  ['reminders', 'Reminders', { todo: 'part' }, 'gives'],
  ['stalls', 'Stalls', { stall: 'failed' }, 'gives'],
];
const EACH_FACT: [HomeSectionKey, string][] = [
  ['lanes', 'Lanes'], ['sessions', 'Sessions'], ['pulls', 'Pull requests'], ['seat', 'Seat'], ['projects', 'Projects'], ['spend', 'Spend'], ['clock', 'Next on the clock'],
];

test('1 a source that failed makes its groups part or failed, and nothing says that nothing waits', () => {
  // Breaks when a failed read becomes an empty list, a failed group counts 0, a source that only closes items fails its group, or the time of the last read is lost.
  const good = home();
  expect([sentenceOf(good), good.sources, good.problems], 'control: all read, nothing waits').toEqual(['Nothing waits for you.', { total: 17, ok: 17 }, []]);
  for (const [source, name, hit, role] of EACH_SOURCE) {
    const view = home({ [source]: failed(AT_0105) });
    expect(statesOf(view), source).toEqual({ ...ALL_OK, ...hit });
    for (const g of view.groups) {
      expect(g.count, `${source}: the count of ${g.key}`).toBe(g.state === 'failed' ? null : g.items.length);
      expect(g.last_ok, `${source}: the last read of ${g.key}`).toBe(iso(g.state !== 'ok' && role === 'gives' ? AT_0105 : NOW));
    }
    expect([view.problems, view.sources], source).toEqual([[{ name, text: 'not read since 01:05' }], { total: 17, ok: 16 }]);
    // A group that was not read has its own words. Else the sentence says that a part is missing.
    expect(sentenceOf(view), source).toContain(Object.values(hit).includes('failed') ? 'have not been checked since 01:05' : 'No question found, but not everything was read');
  }
  for (const [fact, name] of EACH_FACT) {
    const view = home({ facts: { ...FACTS, [fact]: failed(AT_0105) } });
    expect(statesOf(view), fact).toEqual(ALL_OK);
    expect(section(view, fact), fact).toMatchObject({ state: 'not_checked', line: 'not checked since 01:05' });
    expect([view.problems, view.sources], fact).toEqual([[{ name, text: 'not read since 01:05' }], { total: 17, ok: 16 }]);
    expect(sentenceOf(view), fact).toContain('No question found, but not everything was read');
  }

  // A partial read is no whole read, also when it is the only source of its group.
  const partial = home({ pulls: read([], { partial: true }) });
  expect([statesOf(partial).merge, partial.problems]).toEqual(['part', [{ name: 'Pull requests', text: 'read in part' }]]);
  expect(sentenceOf(partial)).toContain('No question found, but not everything was read');

  // The last whole read of a group is the earliest one of its failed sources, and null when one of them was never read.
  expect(group(home({ asks: failed(AT_0105), dialogs: failed(WED_2331) }), 'question').last_ok).toBe(iso(WED_2331));
  expect(group(home({ asks: failed(AT_0105), dialogs: failed(null) }), 'question').last_ok).toBeNull();

  // Nothing was ever read: no number, no fact, and each source by its name, in the order of the sources.
  const never = failed(null);
  const none = home({
    ...Object.fromEntries(EACH_SOURCE.map(([source]) => [source, never])), facts: Object.fromEntries(EACH_FACT.map(([fact]) => [fact, never])) as unknown as HomeFacts,
  });
  expect(none.groups.map((g) => [g.key, g.state, g.count, g.last_ok, g.items])).toEqual(HOME_GROUPS.map((key) => [key, 'failed', null, null, []]));
  expect(none.sections.map((s) => [s.key, s.state, s.line])).toEqual(HOME_SECTIONS.map((key) => [key, 'not_checked', 'not checked yet']));
  expect(none.problems).toEqual([...EACH_SOURCE, ...EACH_FACT].map(([, name]) => ({ name, text: 'not read yet' })));
  expect(none.sources).toEqual({ total: 17, ok: 0 });
  expect(sentenceOf(none)).toContain('have not been checked yet');
  expect(sentenceOf(none)).not.toMatch(/nothing waits|no question/i);
});

test('4 a ready pull request stands once, not as a stall and not as a typed row too', () => {
  // Breaks when the stall pr-green becomes an item, or the row land:<pr> of the seat is not joined with the feed row.
  const view = home({
    pulls: read([pull(17, { lane: { id: 'chart-colors', title: 'Chart colors' } })]), landAsks: read([landPr(17)]), facts: { ...FACTS, pulls: read({ open: 1, landedToday: 0 }) },
    typed: read([typed({ id: 'land:17', text: 'Land the chart card tonight', recommend: 'Land it' })]),
    stalls: read([stall({ kind: 'pr-green', subject: '#17', certainty: 'guessed' }), stall({ kind: 'pr-green', subject: '#29', certainty: 'guessed' })]),
  });
  expect(allItems(view)).toHaveLength(1);
  const [item] = group(view, 'merge').items;
  expect(item).toMatchObject({
    id: 'land:17', kind: 'merge', section: 'pulls', sentence: 'Chart colors: ready to merge', typed: false, certainty: 'sure', recommend: 'Land it', when: null, answer_in: null,
    opens: { section: 'pulls', ref: '17' },
  });
  expect(item.detail, 'the words of the seat stay').toContain('Land the chart card tonight');
  expect(section(view, 'pulls')).toMatchObject({ state: 'merge', line: '1 ready to merge', items: ['land:17'] });
  // The name: the branch when no lane is sure, the number when the feed has no branch. A draft and one that is not ready wait for nothing.
  const names = home({
    pulls: read([pull(17), pull(23, { branch: null }), pull(29, { draft: true }), pull(31, { ready: false }), pull(37, { ready: null })]),
    landAsks: read([landPr(17), landPr(23), landPr(29), landPr(31)]),
  });
  expect(allItems(names).map((i) => i.sentence).sort()).toEqual(['Pull request 23: ready to merge', 'card/made-up-17: ready to merge']);
});

const NOTES_DAY = '2026-12-24';
/** The rows that the seat typed, as the app reads them from the notes. */
const seatRows = (open_taps: unknown[]) => {
  const list = buildWaitingList({ facts: { day: { date: NOTES_DAY } }, notes: { day: NOTES_DAY, open_taps }, decisions: null });
  return list.groups.find((g) => g.id === 'open-taps')?.items ?? [];
};

test('5 two typed rows change places, and both ids stay', () => {
  // Breaks when an id comes from the place in the list (today it is tap-1, tap-2), or when the list of Home follows the order of the file.
  const first = { text: 'Pick the color of the chart', recommendation: 'Blue' };
  const second = { text: 'Read the plan of the new card', id: 'read-plan', kind: 'todo', when: 'now' };
  const idsOf = (rows: unknown[]) => Object.fromEntries(seatRows(rows).map((r) => [r.title, r.id]));
  const ids = idsOf([first, second]);
  expect(ids[first.text]).toMatch(/^typed:[0-9a-f]{8}$/);
  expect(ids[second.text]).toBe('read-plan');
  expect(idsOf([second, first])).toEqual(ids);
  expect(seatRows([{ ...first, text: '  Pick the  color\nof the chart ' }])[0]?.id, 'white space makes no new id').toBe(ids[first.text]);

  const rows = [typed({ id: ids[first.text], text: first.text }), typed({ id: 'read-plan', text: second.text, recommend: null, kind: 'todo', when: 'now' })];
  const view = home({ typed: read(rows) });
  expect(home({ typed: read([...rows].reverse()) })).toEqual(view);
  // A row with no kind is a to-do for later, and it is never dropped.
  expect(group(view, 'todo').items).toMatchObject([
    { id: 'read-plan', kind: 'todo', section: 'seat', sentence: second.text, typed: true, certainty: 'sure', when: 'now', recommend: null, opens: { section: 'seat', ref: null } },
    { id: ids[first.text], kind: 'todo', section: 'seat', sentence: first.text, typed: true, certainty: 'sure', when: 'later', recommend: 'Blue', opens: { section: 'seat', ref: null } },
  ]);
});

test('6 a typed row goes with the answer at this head, and stays with any other', () => {
  // Breaks when the head, the step, the repo or the number is not compared, when a label such as "Keep open" is no answer, or when an unread source closes a row.
  const row = typed({ id: 'review:23', text: 'Pick the review of the chart card', kind: 'question' });
  const open = read([pull(23, { ready: false })]);
  const cases: [string, Partial<HomeSources>, string][] = [
    ['no answer', { pulls: open }, 'question'],
    ['an answer at this head', { pulls: open, taps: read([answer()]) }, 'gone'],
    ['the answer "Keep open"', { pulls: open, taps: read([answer({ label: 'Keep open' })]) }, 'gone'],
    ['an answer at another head', { pulls: open, taps: read([answer({ head: OTHER_HEAD })]) }, 'question'],
    ['an answer of another step', { pulls: open, taps: read([answer({ step: 'land' })]) }, 'question'],
    ['an answer in another repo', { pulls: open, taps: read([answer({ repo: 'made-up/other' })]) }, 'question'],
    ['an answer for another pull request', { pulls: open, taps: read([answer({ pr: 29 })]) }, 'question'],
    ['the pull request left the feed, and it had an answer', { taps: read([answer({ head: OTHER_HEAD })]) }, 'gone'],
    ['the pull request left the feed, with no answer', {}, 'question'],
    ['the list of the feed was cut', { pulls: read([], { partial: true }), pullListWhole: false, taps: read([answer()]) }, 'question'],
    ['only the checks of another pull request are not known', { pulls: read([pull(29, { ready: null })], { partial: true }), taps: read([answer()]) }, 'gone'],
    ['the feed was not read', { pulls: failed(AT_0105), taps: read([answer()]) }, 'question'],
    ['the log was not read', { pulls: open, taps: failed(AT_0105) }, 'question'],
    ['the end time has passed', { pulls: open, typed: read([{ ...row, untilMs: NOW - 60_000 }]) }, 'old'],
    ['the end time has passed, and it had an answer', { pulls: open, typed: read([{ ...row, untilMs: NOW - 60_000 }]), taps: read([answer()]) }, 'gone'],
    ['the end time is to come', { pulls: open, typed: read([{ ...row, untilMs: NOW + 60_000 }]) }, 'question'],
  ];
  expect(cases.map(([name, patch]) => [name, placeOf(home({ typed: read([row]), ...patch }), 'review:23')])).toEqual(cases.map(([name, , place]) => [name, place]));
  expect(placeOf(home({ typed: read([typed({ kind: 'question' })]), taps: read([answer()]) }), 'pick-color'), 'an id that names no pull request').toBe('question');

  // The same rule for the pull request itself. With no head in the feed it stands (M12).
  const landed = read([answer({ step: 'land', pr: 17 })]);
  const merges = (one: HomePull, landAsks: HomeRead<HomeLandAsk[]> = read([landPr(17, { head: one.head ?? HEAD })])) =>
    placeOf(home({ pulls: read([one]), taps: landed, landAsks }), 'land:17');
  expect([merges(pull(17)), merges(pull(17, { head: OTHER_HEAD })), merges(pull(17, { head: null }), failed(AT_0105))]).toEqual(['gone', 'merge', 'merge']);
});

test('7 an ask of a session that is silent for 25 hours is old, not lost', () => {
  // Breaks when the list takes only live sessions, or the limit is read from the age of the ask and not from the last sign of the session.
  const at = (hours: number) => home({ asks: read([ask({ sinceMs: NOW - 30 * HOUR, lastSignMs: NOW - hours * HOUR })]) });
  const [silent] = group(at(25), 'old').items;
  const [quiet] = group(at(23), 'question').items;
  expect(silent).toMatchObject({ kind: 'old', section: 'sessions', sentence: 'Which color for the chart?', typed: true, since: iso(NOW - 30 * HOUR), recommend: 'Blue' });
  expect(silent.id).toMatch(/^ask:aaaa1111:[0-9a-f]{8}$/);
  expect(quiet.id, 'the id stays when the ask gets old').toBe(silent.id);
  expect([allItems(at(25)).length, allItems(at(23)).length]).toEqual([1, 1]);
  expect(group(at(24), 'question').count, 'old is more than 24 hours').toBe(1);
});

const COORD = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'scripts', 'coordination');

test('8 a lane mark of 8 days is old, one of 6 days is a question, and another edit of the note does not make it young', async () => {
  // Breaks when the time is the one of the newest note, when an older run of the same ask counts too, or when the end of the read is taken for the start of the ask.
  const { columns } = await createBoardLoader(COORD)();
  const askOf = (note: string): string | null => columns.askOf({ note });
  const note = (daysAgo: number, text: string): NoteEvent => ({ atMs: NOW - daysAgo * DAY, note: text });
  const notes = [
    note(1, 'GOAL: a new legend. WAITS ON: Dave picks the color NEXT: build it'),
    note(6, 'GOAL: the chart. WAITS ON: Dave picks the color NEXT: build it'),
    note(8, 'WAITS ON: Dave picks the color'),
    note(9, 'WAITS ON: nothing NEXT: ask for the color'),
    note(20, 'WAITS ON: Dave picks the color'),
  ];
  const today = askOf(notes[0].note) ?? '';
  expect(today, 'control: the note asks Dave').toBe('Dave picks the color');
  expect(askSince(today, notes, askOf, true)).toEqual({ sinceMs: NOW - 8 * DAY, atLeast: false });
  expect(askSince(today, notes.slice(0, 3), askOf, true), 'the first note of the lane is the start').toEqual({ sinceMs: NOW - 8 * DAY, atLeast: false });
  expect(askSince(today, notes.slice(0, 3), askOf, false), 'older notes exist that were not read').toEqual({ sinceMs: NOW - 8 * DAY, atLeast: true });
  expect(askSince(today, notes, askOf, false), 'the start was found before the end of the read').toEqual({ sinceMs: NOW - 8 * DAY, atLeast: false });
  expect(askSince(today, [], askOf, true).sinceMs, 'no note event: the age is not known').toBeNull();

  const marks = home({
    laneAsks: read([
      laneAsk({ sinceMs: NOW - 8 * DAY, atLeast: true }), laneAsk({ lane: 'chart-size', title: 'Chart size', sinceMs: NOW - 6 * DAY }),
      laneAsk({ lane: 'chart-font', title: 'Chart font', sinceMs: null }), laneAsk({ lane: 'chart-axis', title: 'Chart axis', sinceMs: NOW - 7 * DAY }),
    ]),
  });
  // The oldest first, and an unknown age last.
  expect(group(marks, 'question').items.map((i) => i.id)).toEqual(['lane:made-up-board/chart-axis', 'lane:made-up-board/chart-size', 'lane:made-up-board/chart-font']);
  expect(group(marks, 'old').items).toMatchObject([{
    id: 'lane:made-up-board/chart-colors', kind: 'old', section: 'lanes', project: 'made-up-board', sentence: 'Chart colors: Dave picks the color', typed: true, certainty: 'guessed',
    since: iso(NOW - 8 * DAY), since_at_least: true, answer_in: null, when: null, opens: { section: 'lanes', ref: 'made-up-board/chart-colors' },
  }]);
});

test('9 the groups add up to the distinct ids, and a section lists only ids that exist', () => {
  // Breaks when a row falls out of the join, stands in two groups, or a section makes its own ids.
  const view = home({
    asks: read([ask(), ask({ sid8: OTHER_SID, session: 'Quiet one', lastSignMs: NOW - 25 * HOUR })]), dialogs: read([dialog({ sid8: 'cccc3333', session: 'Third one' })]),
    laneAsks: read([laneAsk(), laneAsk({ lane: 'chart-size', title: 'Chart size', sinceMs: NOW - 8 * DAY })]),
    typed: read([typed({ kind: 'question' }), typed({ id: 'read-plan', text: 'Read the plan' }), typed({ id: 'too-late', text: 'Pick a day', kind: 'question', untilMs: NOW - HOUR })]),
    finish: read([finish()]), pulls: read([pull(17), pull(23, { ready: false })]), landAsks: read([landPr(17)]), reminders: read([reminder()]),
    stalls: read([stall(), stall({ kind: 'ci-failed', subject: '#23' }), stall({ kind: 'pr-green', subject: '#17' })]),
  });
  const shape = (key: HomeGroupKey) => group(view, key).items.map((i) => i.id.replace(/^(ask:.{8}:)[0-9a-f]{8}$/, '$1hash')).sort();
  expect(Object.fromEntries(HOME_GROUPS.map((key) => [key, shape(key)]))).toEqual({
    question: ['ask:aaaa1111:hash', 'dialog:cccc3333', 'lane:made-up-board/chart-colors', 'pick-color'], merge: ['land:17'], todo: ['read-plan', 'remind:made-up-board/renew-pass'],
    stall: ['stall:ci-failed:#23', 'stall:lease-ran-out:chart-colors'], old: ['ask:bbbb2222:hash', 'finish:aos-1', 'lane:made-up-board/chart-size', 'too-late'],
  });
  const items = allItems(view);
  const ids = new Set(items.map((i) => i.id));
  expect(view.groups.reduce((sum, g) => sum + (g.count ?? 0), 0)).toBe(ids.size);
  expect([view.groups.map((g) => g.key), view.sections.map((s) => s.key)]).toEqual([[...HOME_GROUPS], [...HOME_SECTIONS]]);
  for (const g of view.groups) expect(g.items.filter((i) => i.kind !== g.key), g.key).toEqual([]);
  for (const s of view.sections) expect([...s.items].sort(), s.key).toEqual(items.filter((i) => i.section === s.key).map((i) => i.id).sort());
});

test('10 a session with three open asks gives three items', () => {
  // Breaks when a session gives its first ask and a number, or when the mark of its lane hides an ask or stands beside it.
  const long = `Should the chart show ${'one more very long word '.repeat(8)}or not?`;
  const asks = [
    ask({ text: long, recommend: null, sinceMs: NOW - HOUR }), ask({ text: 'Which size?', recommend: 'Small', sinceMs: NOW - 2 * HOUR }), ask({ text: 'Which color?', recommend: 'Blue', sinceMs: NOW - 3 * HOUR }),
  ];
  const view = home({ asks: read(asks), laneAsks: read([laneAsk({ holderSid8: SID }), laneAsk({ lane: 'chart-size', title: 'Chart size', sinceMs: NOW - 8 * DAY, holderSid8: SID })]) });
  const { items, count } = group(view, 'question');
  expect(count).toBe(3);
  expect(items.slice(0, 2)).toMatchObject([
    { sentence: 'Which color?', recommend: 'Blue', answer_in: { name: 'Chart builder', handle: SID }, project: 'made-up-app', since: iso(NOW - 3 * HOUR), opens: { section: 'sessions', ref: SID } },
    { sentence: 'Which size?', recommend: 'Small', answer_in: { name: 'Chart builder', handle: SID } },
  ]);
  expect(items[0].detail, 'the lane of the session stands in its oldest ask').toContain('Chart colors');
  expect(items[1].detail ?? '').not.toContain('Chart colors');
  // A long text ends after a whole word, and stands whole in the detail.
  const cut = items[2].sentence;
  expect([cut.length <= 160, cut.endsWith('…'), long.startsWith(`${cut.slice(0, -1).trimEnd()} `)], cut).toEqual([true, true, true]);
  expect(items[2]).toMatchObject({ detail: long, recommend: null });
  expect(group(view, 'old').items.map((i) => i.id), 'an old mark does not join').toEqual(['lane:made-up-board/chart-size']);
  expect(section(view, 'sessions')).toMatchObject({ state: 'question' });
});

test('11 a text with a listed id comes out masked, and an id that the mask changed opens nothing', () => {
  // Breaks when a text skips the mask, when the hash of an id is made from the raw text, or when two ids that become equal lose an item.
  const marks = [laneAsk({ lane: `fix-${COMMENT}`, title: `First ${WORD_ID}`, sinceMs: NOW - 2 * DAY }), laneAsk({ lane: `fix-${SHA.slice(0, 10)}`, title: 'Second' }), laneAsk({ lane: 'plain', title: 'Third', sinceMs: NOW - HOUR })];
  const view = home({
    asks: read([ask({ text: `May PR ${PR} land?`, recommend: `Not before #${PR}`, session: `Job ${COMMENT}` })]), laneAsks: read(marks),
    typed: read([typed({ id: `wait-${COMMENT}`, text: `Read ${SHA}`, condition: `after PR ${PR}` })]), silent: [`the job ${COMMENT}`],
  });
  const lanes = group(view, 'question').items.filter((i) => i.section === 'lanes');
  expect(lanes.map((i) => [i.id, i.sentence, i.opens?.ref ?? null])).toEqual([
    ['lane:made-up-board/fix-masked-id', 'First masked-id: Dave picks the color', null], ['lane:made-up-board/fix-masked-id:2', 'Second: Dave picks the color', null],
    ['lane:made-up-board/plain', 'Third: Dave picks the color', 'made-up-board/plain'],
  ]);
  expect(lanes.map((i) => i.opens === null)).toEqual([true, true, false]);
  expect(section(view, 'lanes').items).toContain('lane:made-up-board/fix-masked-id:2');
  expect(group(view, 'todo').items).toMatchObject([{ id: 'wait-masked-id', sentence: 'Read masked-id', condition: 'after PR masked-id', opens: null }]);
  const [asked] = group(view, 'question').items.filter((i) => i.section === 'sessions');
  expect(asked).toMatchObject({ sentence: 'May PR masked-id land?', recommend: 'Not before #masked-id', answer_in: { name: 'Job masked-id', handle: SID } });
  // The hash of the raw text would tell a reader that the number in it is listed.
  expect(group(home({ asks: read([ask({ text: 'May PR masked-id land?' })]) }), 'question').items[0].id).toBe(asked.id);
  expect(countListed(JSON.stringify(view), IDS_WITH_WORD), 'listed ids in the answer').toBe(0);

  // A listed number in the feed. The joins still see it, and it does not go out: "land:4242" and "Pull request 4242" have no mark that the mask knows.
  const listed = home({ pulls: read([pull(Number(PR), { branch: null })]), landAsks: read([landPr(Number(PR))]), typed: read([typed({ id: `land:${PR}`, text: 'Land it' })]) });
  expect(allItems(listed)).toHaveLength(1);
  expect.soft(JSON.stringify(listed).includes(PR), 'the listed number stands in the answer').toBe(false);
  expect.soft(allItems(listed)[0].opens, 'an item with a listed number opens nothing').toBeNull();
});

test('14 the answer holds no path, no full session id, no key and no head', () => {
  // Breaks when a field goes out without `mask`, when a text is cut before it is cleaned, or when a head of the sources is copied into the answer.
  const made = ['q8Zr2k', 'T9wLx4'].join('');
  const session = '0f1e2d3c-aaaa-4bbb-8ccc-1234567890ab';
  const dirty = `see C:\\Users\\someone\\notes.txt and API_KEY=${made} of ${session} now`;
  // The mask that the server gives: the redaction of the app, then the listed ids.
  const clean = (text: string) => mask(cleanText(text, 2000) ?? '');
  const view = home({
    asks: read([ask({ text: dirty, recommend: dirty, session: dirty, project: dirty }), ask({ text: `${'word '.repeat(28)}${dirty}`, sinceMs: null })]),
    dialogs: read([dialog({ sid8: OTHER_SID, session: dirty, project: dirty })]), laneAsks: read([laneAsk({ title: dirty, ask: dirty }), laneAsk({ lane: 'held', title: dirty, holderSid8: SID })]),
    typed: read([typed({ text: dirty, recommend: dirty, condition: dirty }), typed({ id: 'land:17', text: dirty })]), finish: read([finish({ question: dirty, recommend: dirty })]),
    pulls: read([pull(17, { lane: { id: 'chart-colors', title: dirty } }), pull(23, { branch: dirty })]), landAsks: read([landPr(17), landPr(23)]), taps: read([answer({ head: OTHER_HEAD, label: dirty })]),
    reminders: read([reminder({ title: dirty })]), stalls: read([stall({ subject: dirty, sentence: dirty })]), silent: [dirty],
    facts: { ...FACTS, clock: read([{ kind: 'job', label: dirty, atMs: NOW + HOUR }]) },
  }, clean);
  const out = JSON.stringify(view);
  expect(allItems(view), 'control: no row was dropped').toHaveLength(10);
  expect(out, 'control: the texts are in the answer').toContain('see <path>');
  const secrets = { path: 'someone', key: made, 'half a key': made.slice(0, 6), session, 'a head': HEAD.slice(0, 12), 'the head of an answer': OTHER_HEAD.slice(0, 12) };
  expect(Object.entries(secrets).filter(([, text]) => out.includes(text)).map(([name]) => name)).toEqual([]);
});

test('15 a row of the tap log that the app does not know closes nothing and breaks nothing', () => {
  // Breaks when the log is read without a look at the kind, the length of the head or the number, or when one bad line ends the read.
  const line = (patch: object) => JSON.stringify({ v: 1, kind: 'tap', id: 'made-up', at: '2026-12-24T06:30:00.000Z', step: 'review', repo: 'Made-Up/Repo', pr: 23, branch: null, head: HEAD, label: 'Free review', ...patch });
  const unknown = [
    line({ kind: 'carry' }), line({ kind: 'one-tap' }), line({ head: HEAD.slice(0, 12) }), line({ head: null }), line({ pr: null, branch: 'card/made-up' }), line({ step: undefined }),
    line({}).slice(0, 60), '[1, 2]', 'null',
  ];
  const bad = parseTapLog(`${unknown.join('\n')}\n`);
  expect(bad).toEqual({ rows: [], skipped: unknown.length });
  const good = parseTapLog(`${[...unknown, line({})].join('\n')}\n`);
  expect(good.skipped).toBe(unknown.length);
  expect(good.rows.map((r) => ({ ...r, repo: r.repo.toLowerCase() }))).toEqual([{ step: 'review', repo: REPO, pr: 23, head: HEAD, label: 'Free review', atMs: Date.parse('2026-12-24T06:30:00.000Z') }]);
  expect(parseTapLog('')).toEqual({ rows: [], skipped: 0 });

  const place = (rows: TapAnswer[]) => placeOf(home({ typed: read([typed({ id: 'review:23', kind: 'question' })]), pulls: read([pull(23, { ready: false })]), taps: read(rows) }), 'review:23');
  // The log writes the repo with capitals, and the feed name is in lower case.
  expect([place(bad.rows), place(good.rows)]).toEqual(['question', 'gone']);
});

// ---------------------------------------------------------------- the rows of the field table that no line covers

test('F1 a dialog flag stands alone, goes when its session has an ask, and stays beside an old ask or a lane mark', () => {
  // Breaks when the flag of a session with an ask stays (one wait, two items), or when an old ask or a guess takes it away.
  const [item] = group(home({ dialogs: read([dialog({ certainty: 'guessed', sinceMs: null })]) }), 'question').items;
  expect(item).toMatchObject({
    id: `dialog:${SID}`, section: 'sessions', project: 'made-up-app', sentence: 'A dialog is open in Chart builder', typed: false, certainty: 'guessed', since: null, when: null, recommend: null,
    answer_in: { name: 'Chart builder', handle: SID }, opens: { section: 'sessions', ref: SID },
  });
  const place = (patch: Partial<HomeSources>) => placeOf(home({ dialogs: read([dialog()]), ...patch }), `dialog:${SID}`);
  expect([place({ asks: read([ask()]) }), place({ asks: read([ask({ sid8: OTHER_SID })]) }), place({ asks: read([ask({ lastSignMs: NOW - 25 * HOUR })]) })]).toEqual(['gone', 'question', 'question']);
  const beside = home({ dialogs: read([dialog()]), laneAsks: read([laneAsk({ holderSid8: SID })]) });
  expect(group(beside, 'question').items.map((i) => i.id).sort()).toEqual([`dialog:${SID}`, 'lane:made-up-board/chart-colors']);
});

test('F2 a reminder that is due is a to-do for now', () => {
  // Breaks when a reminder is filed as later: the sentence does not count it then.
  const view = home({ reminders: read([reminder()]) });
  expect(group(view, 'todo').items).toMatchObject([{
    id: 'remind:made-up-board/renew-pass', kind: 'todo', section: 'lanes', project: 'made-up-board', sentence: 'Reminder: Renew the pass', typed: false, certainty: 'sure', when: 'now',
    opens: { section: 'lanes', ref: 'made-up-board/renew-pass' },
  }]);
  expect(sentenceOf(view)).toContain('No question for you, but there is one thing to do now');
});

test('F3 each kind of stall stands in its section, and the line of the section says it', () => {
  // Breaks when all stalls go to Lanes, when a guessed stall reads as sure, or when a plain count hides a stall.
  const kinds: [HomeStall['kind'], string, HomeStall['certainty'], HomeSectionKey][] = [
    ['ci-failed', '#23', 'sure', 'pulls'], ['waits-on-seat', 'chart-size', 'guessed', 'seat'], ['waits-on-seat', 'chart-font', 'guessed', 'seat'], ['lease-ran-out', 'chart-colors', 'sure', 'lanes'],
  ];
  const stalls = read(kinds.map(([kind, subject, certainty]) => stall({ kind, subject, certainty, sentence: 'Made-up words.' })));
  const view = home({ stalls });
  const shape = (i: HomeItem) => [i.id, i.sentence, i.typed, i.certainty, i.section, i.when];
  expect(group(view, 'stall').items.map(shape).sort()).toEqual(kinds.map(([kind, subject, certainty, where]) => [`stall:${kind}:${subject}`, `${subject}: Made-up words.`, false, certainty, where, null]).sort());
  const lines = (v: HomeView) => (['pulls', 'seat', 'lanes'] as const).map((key) => [section(v, key).state, section(v, key).line]);
  expect(lines(view)).toEqual([['stall', '1 failed'], ['stall', '2 lanes wait on it'], ['stall', '1 stuck']]);
  expect(section(view, 'lanes').more.join(' '), 'the plain count is still there').toContain('4 in progress');
  expect(lines(home({ stalls, pulls: read([pull(17)]), landAsks: read([landPr(17)]) }))[0], 'a merge and a stall stand together').toEqual(['merge', '1 ready to merge, 1 failed']);
  expect(section(home({ stalls: read([stall({ kind: 'start-no-end' })]) }), 'lanes').state).toBe('stall');
});

test('F4 a Finish Line entry with no decision is old, and nothing counts it as due', () => {
  // Breaks when the entry is a question: the sentence would name weeks-old decisions first.
  const view = home({ finish: read([finish()]) });
  expect(group(view, 'old').items).toMatchObject([{
    id: 'finish:aos-1', kind: 'old', section: 'projects', sentence: 'Start the app at logon?', typed: true, certainty: 'sure', when: null, recommend: 'Yes', answer_in: null,
  }]);
  expect(sentenceOf(view)).toBe('Nothing waits for you.');
});

// ---------------------------------------------------------------- step 4: words_of and lane stall board (rows A1 to A6)

const CC = 'continuous-claude';
const CC_REPO = 'rev4nchist/continuous-claude-v3';
const OTHER_BOARD = 'other-board';

test('A1 the question and the dialog of a session name no board in words_of, a lane mark and a reminder name theirs', () => {
  // Breaks when an ask or a dialog takes the project of its session as the board of its words, or when a mark or a reminder loses its board.
  const own = laneAsk({ board: CC, lane: 'own-lane', holderSid8: SID });
  const other = laneAsk({ board: OTHER_BOARD, lane: 'other-lane', holderSid8: SID });
  for (const [label, marks] of Object.entries({ 'no mark': [], 'a mark of its own board': [own], 'marks of two boards': [other, own] })) {
    const [item] = group(home({ asks: read([ask({ project: CC })]), laneAsks: read(marks) }), 'question').items;
    expect([item.project, item.words_of], label).toEqual([CC, null]);
  }
  const rest = home({ dialogs: read([dialog({ project: CC })]), laneAsks: read([laneAsk({ board: CC })]), reminders: read([reminder({ board: OTHER_BOARD })]) });
  expect(Object.fromEntries(allItems(rest).map((i) => [i.id, [i.project, i.words_of]]))).toEqual({
    [`dialog:${SID}`]: [CC, null], [`lane:${CC}/chart-colors`]: [CC, CC], [`remind:${OTHER_BOARD}/renew-pass`]: [OTHER_BOARD, OTHER_BOARD],
  });
});

test('A2 a merge item carries the feed board in words_of only when no seat row joined it', () => {
  // Breaks when mergeRow keeps words_of after a typed row of today or an earlier day joins it, or drops the feed board with none.
  const one = (patch: Partial<HomeSources> = {}) => group(home({ feedRepo: CC_REPO, pulls: read([pull(17)]), landAsks: read([landPr(17, { repo: CC_REPO })]), ...patch }), 'merge').items[0];
  const seat = typed({ id: 'land:17', text: 'Land the chart card' });
  expect([one().project, one().words_of], 'no seat row').toEqual([CC, CC]);
  expect([one({ typed: read([seat]) }).project, one({ typed: read([seat]) }).words_of], 'typed row of today').toEqual([CC, null]);
  const old = one({ typed: failed(null), olderTyped: { day: '2026-12-23', rows: [seat] } });
  expect([old.project, old.words_of], 'row of an earlier day only').toEqual([CC, null]);
  const unknown = group(home({ feedRepo: REPO, pulls: read([pull(17)]), landAsks: read([landPr(17)]) }), 'merge').items[0];
  expect([unknown.project, unknown.words_of], 'unknown feed repo').toEqual([null, null]);
});

test('A3 a typed row, an older row and a Finish Line row have words_of null', () => {
  // Breaks when typedRow, olderRow or the Finish Line builder sets words_of to a board instead of null.
  const today = home({ typed: read([typed({ id: 'seat-today', kind: 'question' })]), finish: read([finish()]) });
  const earlier = home({ typed: failed(null), olderTyped: { day: '2026-12-23', rows: [typed({ id: 'seat-old', kind: 'todo' })] } });
  const byId = Object.fromEntries([...allItems(today), ...allItems(earlier)].map((i) => [i.id, i.words_of]));
  expect(byId).toEqual({ 'seat-today': null, 'finish:aos-1': null, 'seat-old': null });
});

test('A4 a lane stall carries its lane board in project and words_of, also through computeStalls; a pull stall carries the feed board', () => {
  // Breaks when computeStalls drops the lane board, stallRow leaves project or words_of null on a lane stall, or a pull stall misses the feed board.
  const computed = computeStalls({
    lanes: [
      { id: 'wait-cc', board: CC, state: 'active', updatedAtMs: NOW - HOUR, ownerHeld: true, leaseExpiresAtMs: NOW + HOUR, flags: noteFlags('WAITS ON: seat GO') },
      { id: 'lease-other', board: OTHER_BOARD, state: 'active', updatedAtMs: NOW - HOUR, ownerHeld: true, leaseExpiresAtMs: NOW - HOUR, flags: noteFlags(null) },
      { id: 'start-none', board: null, state: 'active', updatedAtMs: NOW - HOUR, ownerHeld: true, leaseExpiresAtMs: NOW + HOUR, flags: noteFlags('PRE-PR START 06:47') },
    ],
    prs: [{ pr: 23, head: HEAD, draft: false, ready: false, ci: ['check-failure'], greenSinceMs: null }],
    nowMs: NOW,
  }).map(({ kind, subject, board, sentence, certainty, ageMin }): HomeStall => ({ kind, subject, board, sentence, certainty, sinceMs: ageMin === null ? null : NOW - ageMin * 60_000 }));
  const view = home({ feedRepo: CC_REPO, stalls: read(computed) });
  const fields = Object.fromEntries(group(view, 'stall').items.map((i) => [i.id, [i.project, i.words_of]]));
  expect(fields).toEqual({
    'stall:waits-on-seat:wait-cc': [CC, CC],
    'stall:lease-ran-out:lease-other': [OTHER_BOARD, OTHER_BOARD],
    'stall:start-no-end:start-none': [null, null],
    'stall:ci-failed:PR 23': [CC, CC],
  });
});

test('A5 a duplicate id gets :2 and words_of null while the first keeps its board', () => {
  // Breaks when finished keeps words_of on a suffixed item, or clears words_of on the first item too.
  const marks = [
    laneAsk({ board: CC, lane: `fix-${COMMENT}`, title: 'First', sinceMs: NOW - 2 * DAY }),
    laneAsk({ board: CC, lane: `fix-${SHA.slice(0, 10)}`, title: 'Second', sinceMs: NOW - DAY }),
  ];
  const items = group(home({ laneAsks: read(marks) }), 'question').items;
  expect(items.map((i) => [i.id, i.project, i.words_of])).toEqual([
    [`lane:${CC}/fix-masked-id`, CC, CC],
    [`lane:${CC}/fix-masked-id:2`, CC, null],
  ]);
});

test('A6 a listed word in a board name is masked in words_of as in project', () => {
  // Breaks when words_of skips make.orNull, make.write or the final mask pass.
  const view = home({
    laneAsks: read([laneAsk({ board: WORD_ID })]),
    reminders: read([reminder({ board: WORD_ID })]),
    stalls: read([stall({ board: WORD_ID })]),
  });
  const items = allItems(view);
  expect(items).toHaveLength(3);
  for (const item of items) expect([item.project, item.words_of], item.id).toEqual(['masked-id', 'masked-id']);
  expect(countListed(JSON.stringify(view), IDS_WITH_WORD)).toBe(0);
});

// ---------------------------------------------------------------- package A: the list tells the truth (rows PA1-PA19 and guards)

test('PA1 M1 shows an open Land question newer than F even when the feed is not ready, a draft, and another head', () => {
  // Breaks when M1 checks ready, draft, or head of a feed that is older than the Land question.
  const view = home({
    pulls: read([pull(17, { head: OTHER_HEAD, ready: false, draft: true })]),
    landAsks: read([landPr(17, { atMs: NOW - 5 * MIN })]),
  });
  expect(group(view, 'merge').items).toMatchObject([{
    id: 'land:17', kind: 'merge', section: 'pulls', sentence: 'card/made-up-17: the Land question is open',
    source: 'Land questions', since: iso(NOW - 5 * MIN), opens: { section: 'pulls', ref: '17' },
  }]);
});

test('PA2 M1 shows an open Land question newer than F when the pull request is not in the feed', () => {
  // Breaks when M1 drops an open Land question that is not in the feed yet, or gives it the wrong name.
  const view = home({
    pulls: read([]), pullListWhole: true,
    landAsks: read([landPr(23, { atMs: NOW - 5 * MIN })]),
  });
  expect(group(view, 'merge').items).toMatchObject([{
    id: 'land:23', kind: 'merge', section: 'pulls', sentence: 'Pull request 23: the Land question is open',
    source: 'Land questions', since: iso(NOW - 5 * MIN), opens: { section: 'pulls', ref: '23' },
  }]);
});

test('PA3 M2 shows an open Land question when the feed was not read at all, and marks merge as part', () => {
  // Breaks when a failed feed hides open Land questions or marks the merge group failed instead of part.
  const view = home({
    pulls: failed(AT_0105), pullListWhole: false,
    landAsks: read([landPr(17, { atMs: NOW - 2 * HOUR })]),
  });
  expect(group(view, 'merge').state).toBe('part');
  expect(group(view, 'merge').items).toMatchObject([{
    id: 'land:17', kind: 'merge', section: 'pulls', sentence: 'Pull request 17: the Land question is open',
    source: 'Land questions', since: iso(NOW - 2 * HOUR), opens: { section: 'pulls', ref: '17' },
  }]);
});

test('PA4 M3 a question for another head is dead: no merge row, and the new head counts as not asked', () => {
  // Breaks when M3 leaves a dead Land question in merge, or when it hides that nobody asked for the new head.
  const view = home({
    pulls: read([pull(17, { head: OTHER_HEAD, ready: true })]),
    landAsks: read([landPr(17, { head: HEAD, atMs: NOW - 10 * MIN })]),
    facts: { ...FACTS, pulls: read({ open: 1, landedToday: 0 }) },
  });
  expect(group(view, 'merge').items).toEqual([]);
  expect(group(view, 'stall').items).toEqual([]);
  expect(section(view, 'pulls')).toMatchObject({ state: 'plain', line: '1 passed its checks, no Land question yet', more: ['1 open', '0 landed today'] });
});

test('PA5 M6 shows an open Land question older than F when the feed has ready null at the same head', () => {
  // Breaks when M6 drops a Land question whose feed ready value is null, or says ready to merge.
  const view = home({
    pulls: read([pull(17, { ready: null, draft: false })]),
    landAsks: read([landPr(17, { atMs: NOW - 10 * MIN })]),
  });
  expect(group(view, 'merge').items).toMatchObject([{
    id: 'land:17', kind: 'merge', section: 'pulls', sentence: 'card/made-up-17: the Land question is open',
    source: 'Land questions', since: iso(NOW - 10 * MIN), opens: { section: 'pulls', ref: '17' },
  }]);
});

test('PA6 M7 puts asked checks-not-done words in the pulls line, and first in more beside a merge row', () => {
  // Breaks when M7 drops unready or draft Land questions from landCounts or puts the words after the plain count.
  const asked = [landPr(17, { atMs: NOW - 10 * MIN }), landPr(23, { atMs: NOW - 10 * MIN })];
  const alone = home({
    pulls: read([pull(17, { ready: false }), pull(23, { draft: true, ready: true })]),
    landAsks: read(asked),
    facts: { ...FACTS, pulls: read({ open: 2, landedToday: 0 }) },
  });
  expect(group(alone, 'merge').items).toEqual([]);
  expect(section(alone, 'pulls')).toMatchObject({ state: 'plain', line: '2 asked, checks not done', more: ['2 open', '0 landed today'] });

  const withMerge = home({
    pulls: read([pull(17, { ready: false }), pull(23, { draft: true, ready: true }), pull(29, { ready: true })]),
    landAsks: read([...asked, landPr(29, { atMs: NOW - 10 * MIN })]),
    facts: { ...FACTS, pulls: read({ open: 3, landedToday: 0 }) },
  });
  expect(section(withMerge, 'pulls')).toMatchObject({ state: 'merge', line: '1 ready to merge', more: ['2 asked, checks not done', '3 open', '0 landed today'] });
});

test('PA9 M8 prints no words when a yes answer is younger than F', () => {
  // Breaks when M8 counts a yes answer younger than F as answered and not landed.
  const view = home({
    pulls: read([pull(17, { ready: true })]),
    landAsks: read([]),
    taps: read([answer({ step: 'land', pr: 17, label: 'Land now', atMs: NOW - 5 * MIN })]),
    stalls: read([stall({ kind: 'pr-green', subject: 'PR 17', certainty: 'guessed' })]),
    facts: { ...FACTS, pulls: read({ open: 1, landedToday: 0 }) },
  });
  expect(group(view, 'merge').items).toEqual([]);
  expect(group(view, 'stall').items).toEqual([]);
  expect(section(view, 'pulls')).toMatchObject({ state: 'plain', line: '1 open', more: ['0 landed today'] });
});

test('PA10 M9 gives no merge row and no stall, and names the unasked ready pull requests in the pulls line', () => {
  // Breaks when M9 makes a merge row, raises a pr-green stall, or uses the wrong singular or plural words.
  const one = home({
    pulls: read([pull(17, { ready: true })]),
    landAsks: read([]),
    taps: read([]),
    stalls: read([stall({ kind: 'pr-green', subject: 'PR 17', certainty: 'guessed' })]),
    facts: { ...FACTS, pulls: read({ open: 1, landedToday: 0 }) },
  });
  expect(group(one, 'merge').items).toEqual([]);
  expect(group(one, 'stall').items).toEqual([]);
  expect(section(one, 'pulls')).toMatchObject({ state: 'plain', line: '1 passed its checks, no Land question yet', more: ['1 open', '0 landed today'] });

  const two = home({
    pulls: read([pull(17, { ready: true }), pull(23, { ready: true })]),
    landAsks: read([]),
    facts: { ...FACTS, pulls: read({ open: 2, landedToday: 0 }) },
  });
  expect(section(two, 'pulls')).toMatchObject({ state: 'plain', line: '2 passed their checks, no Land question yet', more: ['2 open', '0 landed today'] });
});

test('PA11 Keep open gives no pr-green stall, while a yes answer older than F still does', () => {
  // Breaks when isStall accepts any land answer instead of only "Land now" or "Land when READY".
  const check = (label: string) => group(home({
    pulls: read([pull(17, { ready: true })]),
    landAsks: read([]),
    taps: read([answer({ step: 'land', pr: 17, label, atMs: NOW - HOUR })]),
    stalls: read([stall({ kind: 'pr-green', subject: 'PR 17', certainty: 'guessed' })]),
  }), 'stall').items.map((item) => item.id);
  expect(check('Keep open')).toEqual([]);
  expect(check('Land now')).toEqual(['stall:pr-green:PR 17']);
  expect(check('Land when READY (from the review pick)')).toEqual(['stall:pr-green:PR 17']);
});

test('PA12 M10 puts a Land question of another repo at most 24 hours old into merge with null board fields and opens null', () => {
  // Breaks when M10 drops another repo, sets project, words_of, or opens, or moves a 24-hour-old question to old too early.
  const view = home({
    landAsks: read([landPr(17, { repo: 'made-up/other', atMs: NOW - DAY })]),
  });
  expect(group(view, 'old').items).toEqual([]);
  expect(group(view, 'merge').items).toMatchObject([{
    id: 'land:other/17', kind: 'merge', section: 'pulls', project: null, words_of: null, opens: null,
    sentence: 'other, pull request 17: the Land question is open',
    source: 'Land questions', since: iso(NOW - DAY),
  }]);
});

test('PA13 M11 moves a Land question of another repo older than 24 hours to old', () => {
  // Breaks when M11 keeps another repo question over 24 hours old in merge or drops it.
  const view = home({
    landAsks: read([landPr(23, { repo: 'made-up/other', atMs: NOW - DAY - 1 })]),
  });
  expect(group(view, 'merge').items).toEqual([]);
  expect(group(view, 'old').items).toMatchObject([{
    id: 'land:other/23', kind: 'old', section: 'pulls', project: null, words_of: null, opens: null,
    sentence: 'other, pull request 23: the Land question is open',
    source: 'Land questions', since: iso(NOW - DAY - 1),
  }]);
});

test('PA14 D1 joins a typed question lane:<id> onto the live continuous-claude mark and clears words_of', () => {
  // Breaks when a typed question with id lane:<lane id> stays beside the lane mark of continuous-claude, or loses its words, recommend, or condition.
  const view = home({
    laneAsks: read([laneAsk({ board: CC, lane: 'chart-colors', title: 'Chart colors', ask: 'Dave picks the color', sinceMs: NOW - DAY })]),
    typed: read([typed({ id: 'lane:chart-colors', text: 'Seat note on chart colors', kind: 'question', recommend: 'Blue', condition: 'After the run', untilMs: NOW + HOUR })]),
  });
  expect(allItems(view)).toHaveLength(1);
  const [item] = group(view, 'question').items;
  expect(item).toMatchObject({
    id: `lane:${CC}/chart-colors`, kind: 'question', section: 'lanes', source: 'Lane marks',
    sentence: 'Chart colors: Dave picks the color', project: CC, words_of: null,
    recommend: 'Blue', condition: 'After the run', opens: { section: 'lanes', ref: `${CC}/chart-colors` },
  });
  expect(item.detail).toContain('Seat note on chart colors');
  expect(section(view, 'lanes').items).toEqual([`lane:${CC}/chart-colors`]);
  expect(section(view, 'seat').items).toEqual([]);
});

test('PA17 an unread Land questions store marks merge as part and names Land questions in problems', () => {
  // Breaks when landAsks is missing from SOURCE_NAMES, homeProblems, or FEEDS.merge.gives.
  const view = home({
    landAsks: failed(AT_0105),
    pulls: read([pull(17, { ready: true })]),
  });
  expect(group(view, 'merge').state).toBe('part');
  expect(group(view, 'merge').items).toMatchObject([{ id: 'land:17', source: 'Pull requests', since: null, sentence: 'card/made-up-17: ready to merge' }]);
  expect(section(view, 'pulls').line, 'a question can wait that nobody read').toBe('at least 1 ready to merge');
  expect(view.problems).toEqual([{ name: 'Land questions', text: 'not read since 01:05' }]);
  expect(view.sources).toEqual({ total: 17, ok: 16 });

  const empty = home({ landAsks: failed(null) });
  expect(group(empty, 'merge').state).toBe('part');
  expect(empty.problems).toEqual([{ name: 'Land questions', text: 'not read yet' }]);
  expect(sentenceOf(empty)).toContain('No question found, but not everything was read');
});

test('PA18 the pulls section line drops the feed time when a merge row comes from Land questions', () => {
  // Breaks when withFeedTime appends the feed time although a merge item has source Land questions.
  const oldAt = NOW - 13 * MIN; // 01:17 Central
  const oldPulls = { pulls: read({ open: 2, landedToday: 0 }, { atMs: oldAt }) };
  const fromQuestion = home({
    pulls: read([], { atMs: oldAt }),
    landAsks: read([landPr(17, { atMs: NOW - 5 * MIN })]),
    facts: { ...FACTS, ...oldPulls },
  });
  expect(section(fromQuestion, 'pulls').line).toBe('1 ready to merge');

  const mixed = home({
    pulls: read([pull(23, { ready: true })], { atMs: oldAt }),
    landAsks: read([landPr(17, { atMs: NOW - 5 * MIN }), landPr(23, { atMs: NOW - HOUR })]),
    facts: { ...FACTS, ...oldPulls },
  });
  expect(section(mixed, 'pulls').line).toBe('2 ready to merge');

  const fromFeed = home({
    pulls: read([pull(23, { ready: true })], { atMs: oldAt }),
    landAsks: read([landPr(23, { atMs: NOW - HOUR })]),
    facts: { ...FACTS, ...oldPulls },
  });
  expect(section(fromFeed, 'pulls').line).toBe('1 ready to merge at 01:17');

  // The time belongs to all these words: "1 passed its checks at 01:17" would name another moment.
  const notAsked = home({ pulls: read([pull(23, { ready: true })], { atMs: oldAt }), facts: { ...FACTS, ...oldPulls } });
  expect(section(notAsked, 'pulls').line).toBe('1 passed its checks, no Land question yet at 01:17');
});

test('PA19 words_of is null on M10 and D1 while plain M5 and plain lane marks keep their board', () => {
  // Breaks when M10 assigns a board or D1 keeps the mark board in words_of after joining the seat words.
  const view = home({
    feedRepo: CC_REPO,
    pulls: read([pull(23, { ready: true })]),
    landAsks: read([
      landPr(17, { repo: 'made-up/other', atMs: NOW - HOUR }),
      landPr(23, { repo: CC_REPO, atMs: NOW - HOUR }),
    ]),
    laneAsks: read([
      laneAsk({ board: CC, lane: 'chart-colors', sinceMs: NOW - DAY }),
      laneAsk({ board: CC, lane: 'plain-card', sinceMs: NOW - DAY }),
    ]),
    typed: read([typed({ id: 'lane:chart-colors', kind: 'question', text: 'Seat words' })]),
  });
  const byId = Object.fromEntries(allItems(view).map((item) => [item.id, [item.project, item.words_of]]));
  expect(byId).toEqual({
    'land:other/17': [null, null],
    'land:23': [CC, CC],
    [`lane:${CC}/chart-colors`]: [CC, null],
    [`lane:${CC}/plain-card`]: [CC, CC],
  });
});

test('PG1 M0 hides a Land question when an answer at its head is not older than the question', () => {
  // Breaks when M0 ignores an answer at the exact time of the question or drops an answer older than the question.
  const atSame = home({
    pulls: read([pull(17, { ready: false })]),
    landAsks: read([landPr(17, { atMs: NOW - 5 * MIN })]),
    taps: read([answer({ step: 'land', pr: 17, label: 'Land now', atMs: NOW - 5 * MIN })]),
  });
  expect(group(atSame, 'merge').items).toEqual([]);

  const newer = home({
    pulls: read([pull(17, { ready: false })]),
    landAsks: read([landPr(17, { atMs: NOW - 5 * MIN })]),
    taps: read([answer({ step: 'land', pr: 17, label: 'Land now', atMs: NOW - 4 * MIN })]),
  });
  expect(group(newer, 'merge').items).toEqual([]);

  const older = home({
    pulls: read([pull(17, { ready: false })]),
    landAsks: read([landPr(17, { atMs: NOW - 5 * MIN })]),
    taps: read([answer({ step: 'land', pr: 17, label: 'Land now', atMs: NOW - 5 * MIN - 1 })]),
  });
  expect(group(older, 'merge').items.map((item) => item.id)).toEqual(['land:17']);
});

test('PG2 M4 uses pullListWhole, not pulls.partial, when a Land question older than F is missing from the feed', () => {
  // Breaks when M4 ignores pullListWhole or checks pulls.partial instead.
  const whole = home({
    pulls: read([], { partial: true }), pullListWhole: true,
    landAsks: read([landPr(17, { atMs: NOW - 10 * MIN })]),
  });
  expect(group(whole, 'merge').items).toEqual([]);

  const notWhole = home({
    pulls: read([], { partial: false }), pullListWhole: false,
    landAsks: read([landPr(17, { atMs: NOW - 10 * MIN })]),
  });
  expect(group(notWhole, 'merge').items).toMatchObject([{
    id: 'land:17', source: 'Land questions', since: iso(NOW - 10 * MIN),
    sentence: 'Pull request 17: the Land question is open',
  }]);
});

test('PG3 M5 shows ready to merge from the feed when the Land question is older than F at the same head', () => {
  // Breaks when M5 uses Land questions as source or drops the time of the question.
  const view = home({
    pulls: read([pull(17, { ready: true, draft: false })]),
    landAsks: read([landPr(17, { atMs: NOW - 10 * MIN })]),
  });
  expect(group(view, 'merge').items).toMatchObject([{
    id: 'land:17', source: 'Pull requests', since: iso(NOW - 10 * MIN),
    sentence: 'card/made-up-17: ready to merge', opens: { section: 'pulls', ref: '17' },
  }]);
});

test('PG4 M12 falls back to the ready rule when landAsks is not read, with since null, and only the answered one counts as passed', () => {
  // Breaks when M12 drops ready pull requests without an answer, sets since, or counts a row of the group a second time under passed.
  const view = home({
    landAsks: failed(AT_0105),
    pulls: read([pull(17, { ready: true }), pull(23, { ready: true }), pull(29, { ready: false })]),
    taps: read([answer({ step: 'land', pr: 23, label: 'Land now', atMs: NOW - HOUR })]),
    facts: { ...FACTS, pulls: read({ open: 3, landedToday: 0 }) },
  });
  expect(group(view, 'merge').state).toBe('part');
  expect(group(view, 'merge').items).toMatchObject([{
    id: 'land:17', source: 'Pull requests', since: null, sentence: 'card/made-up-17: ready to merge',
  }]);
  expect(section(view, 'pulls').more).toEqual(['1 passed its checks', '3 open', '0 landed today']);
});

test('PG5 D2 keeps the typed row separate in every case that does not match D1', () => {
  // Breaks when D1 joins a typed row that is not a live question of today with id lane:<id> on a live non-old continuous-claude mark.
  const liveMark = laneAsk({ board: CC, lane: 'chart-colors', title: 'Chart colors', ask: 'Dave picks the color', sinceMs: NOW - DAY });
  const cases: [string, Partial<HomeSources>, string[]][] = [
    ['no mark', { laneAsks: read([]), typed: read([typed({ id: 'lane:chart-colors', kind: 'question' })]) }, ['lane:chart-colors']],
    ['old mark', { laneAsks: read([{ ...liveMark, sinceMs: NOW - 8 * DAY }]), typed: read([typed({ id: 'lane:chart-colors', kind: 'question' })]) }, [`lane:${CC}/chart-colors`, 'lane:chart-colors']],
    ['mark held by session ask', { asks: read([ask({ sid8: SID })]), laneAsks: read([{ ...liveMark, holderSid8: SID }]), typed: read([typed({ id: 'lane:chart-colors', kind: 'question' })]) }, [`ask:${SID}:hash`, 'lane:chart-colors']],
    ['todo row', { laneAsks: read([liveMark]), typed: read([typed({ id: 'lane:chart-colors', kind: 'todo' })]) }, [`lane:${CC}/chart-colors`, 'lane:chart-colors']],
    ['ended row', { laneAsks: read([liveMark]), typed: read([typed({ id: 'lane:chart-colors', kind: 'question', untilMs: NOW - MIN })]) }, [`lane:${CC}/chart-colors`, 'lane:chart-colors']],
    ['earlier day row', { laneAsks: read([liveMark]), typed: failed(null), olderTyped: { day: '2026-12-23', rows: [typed({ id: 'lane:chart-colors', kind: 'question' })] } }, [`lane:${CC}/chart-colors`, 'lane:chart-colors']],
    ['other id with same words', { laneAsks: read([liveMark]), typed: read([typed({ id: 'board-proposal', text: 'Chart colors: Dave picks the color', kind: 'question' })]) }, ['board-proposal', `lane:${CC}/chart-colors`]],
    ['mark on another board', { laneAsks: read([{ ...liveMark, board: OTHER_BOARD }]), typed: read([typed({ id: 'lane:chart-colors', kind: 'question' })]) }, [`lane:${OTHER_BOARD}/chart-colors`, 'lane:chart-colors']],
  ];
  for (const [label, patch, want] of cases) {
    const got = allItems(home(patch)).map((item) => item.id.replace(/^(ask:.{8}:)[0-9a-f]{8}$/, '$1hash')).sort();
    expect(got, label).toEqual([...want].sort());
  }
});

test('PG6 typed row land:<n> joins M1 and M5 merge rows of this repo and never another repo', () => {
  // Breaks when land:<n> stops joining this repo merge row or joins another repo row with the same number.
  const seat = typed({ id: 'land:17', text: 'Land card 17 tonight', recommend: 'Land it', condition: 'After checks' });
  const m1 = home({ feedRepo: CC_REPO, pulls: read([]), landAsks: read([landPr(17, { repo: CC_REPO, atMs: NOW - 5 * MIN })]), typed: read([seat]) });
  expect(allItems(m1)).toHaveLength(1);
  expect(allItems(m1)[0]).toMatchObject({ id: 'land:17', source: 'Land questions', words_of: null, recommend: 'Land it', condition: 'After checks' });
  expect(allItems(m1)[0].detail).toContain('Land card 17 tonight');

  const m5 = home({ feedRepo: CC_REPO, pulls: read([pull(17)]), landAsks: read([landPr(17, { repo: CC_REPO, atMs: NOW - HOUR })]), typed: read([seat]) });
  expect(allItems(m5)).toHaveLength(1);
  expect(allItems(m5)[0]).toMatchObject({ id: 'land:17', source: 'Pull requests', words_of: null, recommend: 'Land it', condition: 'After checks' });

  const other = home({ landAsks: read([landPr(17, { repo: 'made-up/other', atMs: NOW - HOUR })]), typed: read([seat]) });
  expect(allItems(other).map((item) => item.id).sort()).toEqual(['land:17', 'land:other/17']);
});

test('PG7 a listed number in M1 and M10 and a listed word in an M10 repo name are masked and open nothing', () => {
  // Breaks when M1 or M10 skips make.numberOf or make.idOf, leaking a listed id or leaving opens set.
  const m1 = home({ pulls: read([]), landAsks: read([landPr(Number(PR), { atMs: NOW - 5 * MIN })]) });
  expect(group(m1, 'merge').items).toMatchObject([{
    id: 'land:masked-id', sentence: 'Pull request masked-id: the Land question is open', opens: null,
  }]);
  expect(countListed(JSON.stringify(m1), IDS_WITH_WORD)).toBe(0);

  const m10 = home({ landAsks: read([landPr(Number(PR), { repo: 'made-up/other', atMs: NOW - HOUR })]) });
  expect(group(m10, 'merge').items).toMatchObject([{
    id: 'land:other/masked-id', sentence: 'other, pull request masked-id: the Land question is open', opens: null,
  }]);
  expect(countListed(JSON.stringify(m10), IDS_WITH_WORD)).toBe(0);

  const m10Repo = home({ landAsks: read([landPr(17, { repo: `made-up/${WORD_ID}`, atMs: NOW - HOUR })]) });
  expect(group(m10Repo, 'merge').items).toMatchObject([{
    id: 'land:masked-id/17', sentence: 'masked-id, pull request 17: the Land question is open', opens: null,
  }]);
  expect(countListed(JSON.stringify(m10Repo), IDS_WITH_WORD)).toBe(0);
});

test('PG8 landCounts words keep their order, say at least when pulls is partial, and say passed when taps is unread', () => {
  // Breaks when landCounts reorders its parts, drops "at least" before one of its numbers, or reports answered or unasked while taps cannot be read.
  const ordered = home({
    pulls: read([
      pull(17, { ready: false }), pull(23, { ready: true }), pull(29, { ready: true }), pull(31, { ready: true }),
    ], { partial: true }),
    landAsks: read([landPr(17, { atMs: NOW - 10 * MIN })]),
    taps: read([answer({ step: 'land', pr: 23, label: 'Land now', atMs: NOW - HOUR })]),
    facts: { ...FACTS, pulls: read({ open: 4, landedToday: 0 }) },
  });
  expect(section(ordered, 'pulls')).toMatchObject({
    state: 'plain',
    line: 'at least 1 asked, checks not done, at least 1 answered, not landed, at least 2 passed their checks, no Land question yet',
  });

  const unreadTaps = home({
    pulls: read([pull(17, { ready: true }), pull(23, { ready: true })]),
    landAsks: read([]),
    taps: failed(AT_0105),
    facts: { ...FACTS, pulls: read({ open: 2, landedToday: 0 }) },
  });
  expect(section(unreadTaps, 'pulls')).toMatchObject({ state: 'plain', line: '2 passed their checks' });

  const oneUnreadTaps = home({
    pulls: read([pull(17, { ready: true })]),
    landAsks: read([]),
    taps: failed(AT_0105),
    facts: { ...FACTS, pulls: read({ open: 1, landedToday: 0 }) },
  });
  expect(section(oneUnreadTaps, 'pulls')).toMatchObject({ state: 'plain', line: '1 passed its checks' });
});

// ---------------------------------------------------------------- package A: the points of the two reviews (rows PA21-PA23)

test('PA21 a Land answer at a head that the feed does not know yet counts at once', () => {
  // Breaks when the line or the typed row looks only at the head of the feed: just after his tap Home says that nobody asked, or asks him again.
  const seat = typed({ id: 'land:17', text: 'Land the chart card', kind: 'question' });
  const at = (atMs: number, patch: Partial<HomeSources> = {}) => {
    const view = home({
      pulls: read([pull(17)]), typed: read([seat]), taps: read([answer({ step: 'land', pr: 17, head: OTHER_HEAD, label: 'Land now', atMs })]),
      facts: { ...FACTS, pulls: read({ open: 1, landedToday: 0 }) }, ...patch,
    });
    return [placeOf(view, 'land:17'), section(view, 'pulls').line];
  };
  const JUST_NOW = NOW - 5 * MIN;
  expect(at(JUST_NOW)).toEqual(['gone', '1 open']);
  expect(at(JUST_NOW, { pulls: read([]) })[0], 'the feed does not hold the pull request yet').toBe('gone');
  // The offer of the store can still stand open in the second after the tap (M0).
  expect(at(JUST_NOW, { landAsks: read([landPr(17, { head: OTHER_HEAD, atMs: NOW - 6 * MIN })]) })[0]).toBe('gone');

  // Controls: an answer from before the feed belongs to an earlier head, and nothing leaves while a question can wait.
  expect(at(NOW - 10 * MIN)).toEqual(['question', '1 passed its checks, no Land question yet']);
  expect(at(JUST_NOW, { landAsks: read([landPr(17, { atMs: NOW - 4 * MIN })]) })[0], 'asked again at another head').toBe('merge');
  // A feed that stopped yesterday makes every answer of today look new. The seat can have typed the row after a later push.
  expect(at(NOW - 3 * HOUR, { pulls: read([pull(17)], { atMs: NOW - DAY }), pullListWhole: false })[0], 'the feed is old').toBe('question');
  const notReady = read([pull(17, { ready: false })]);
  expect(at(JUST_NOW, { pulls: notReady, landAsks: failed(AT_0105) })[0], 'the questions were not read').toBe('question');
  expect(at(JUST_NOW, { pulls: notReady, landAsks: read([], { partial: true }) })[0], 'the questions were read in part').toBe('question');
  const review = home({ pulls: read([pull(17)]), typed: read([typed({ id: 'review:17', kind: 'question' })]), taps: read([answer({ pr: 17, head: OTHER_HEAD, atMs: JUST_NOW })]) });
  expect(placeOf(review, 'review:17'), 'only the step land has a list of its open questions').toBe('question');

  // His yes for the earlier head is history as soon as he answers for the new one: nothing is late.
  const taps = (...later: TapAnswer[]) => home({
    pulls: read([pull(17)]), taps: read([answer({ step: 'land', pr: 17, label: 'Land now' }), ...later]), stalls: read([stall({ kind: 'pr-green', subject: 'PR 17', certainty: 'guessed' })]),
    facts: { ...FACTS, pulls: read({ open: 1, landedToday: 0 }) },
  });
  const late = (view: HomeView) => [group(view, 'stall').items.length, section(view, 'pulls').more];
  expect(late(taps()), 'control').toEqual([1, ['1 answered, not landed', '1 open', '0 landed today']]);
  expect(late(taps(answer({ step: 'land', pr: 17, head: OTHER_HEAD, label: 'Keep open', atMs: JUST_NOW })))).toEqual([0, ['0 landed today']]);
});

test('PA22 M10 hides a listed number inside the name of another repo, and tells the same name of another owner apart', () => {
  // Breaks when the repo name passes the mask without the "#" that a short number needs, or when the repo of another owner reads like this one.
  const listed = home({ landAsks: read([landPr(17, { repo: `made-up/app-${PR}` })]) });
  expect(group(listed, 'merge').items).toMatchObject([{ id: 'land:app-masked-id/17', sentence: 'app-masked-id, pull request 17: the Land question is open', opens: null }]);
  expect(JSON.stringify(listed)).not.toContain(PR);

  const twin = home({ pulls: read([pull(17)]), landAsks: read([landPr(17), landPr(17, { repo: 'other-owner/repo' })]) });
  expect(group(twin, 'merge').items.map(({ id, sentence }) => [id, sentence]).sort()).toEqual([
    ['land:17', 'card/made-up-17: ready to merge'], ['land:repo/17', 'repo (another owner), pull request 17: the Land question is open'],
  ]);
});

test('PA23 a feed with no usable time proves nothing about a question, an answer or a typed row', () => {
  // Breaks when the time of the read stands in for the time of the feed: then each question looks older than the feed, and a feed of an earlier head hides it.
  const noTime = { pullTimeKnown: false, pullListWhole: false, facts: { ...FACTS, pulls: read({ open: 1, landedToday: 0 }) } };
  const question = home({ ...noTime, pulls: read([pull(17, { head: OTHER_HEAD })]), landAsks: read([landPr(17)]) });
  expect(group(question, 'merge').items).toMatchObject([{ id: 'land:17', source: 'Land questions', sentence: 'card/made-up-17: the Land question is open' }]);

  const yes = home({
    ...noTime, pulls: read([pull(17)]), taps: read([answer({ step: 'land', pr: 17, label: 'Land now' })]), stalls: read([stall({ kind: 'pr-green', subject: 'PR 17', certainty: 'guessed' })]),
  });
  expect([group(yes, 'stall').items, section(yes, 'pulls').line], 'nobody knows whether the land is late').toEqual([[], '1 open']);

  const row = { pulls: read([pull(17, { ready: false })]), typed: read([typed({ id: 'land:17', kind: 'question' })]), taps: read([answer({ step: 'land', pr: 17, head: OTHER_HEAD, label: 'Land now' })]) };
  expect(placeOf(home({ ...noTime, ...row }), 'land:17'), 'an answer at another head closes nothing').toBe('question');
});

// ---------------------------------------------------------------- package B: the later list of package A (rows PB1 and PB2)

test('PB1 a draft with unknown checks and an older question at the same head waits on its checks: it is not ready to merge', () => {
  // Breaks when M6 (checks unknown) is asked before the draft: then a pull request that nobody can land stands under "ready to merge".
  const at = (patch: Partial<HomePull>, atMs = NOW - 10 * MIN) => {
    const view = home({ pulls: read([pull(17, patch)]), landAsks: read([landPr(17, { atMs })]), facts: { ...FACTS, pulls: read({ open: 1, landedToday: 0 }) } });
    return [placeOf(view, 'land:17'), section(view, 'pulls').line];
  };
  expect(at({ ready: null, draft: true })).toEqual(['gone', '1 asked, checks not done']);
  // Controls: no draft stays a row, and a question that is newer than the feed stays one also for a draft, because the feed may not know the change.
  expect(at({ ready: null, draft: false })).toEqual(['merge', '1 ready to merge']);
  expect(at({ ready: null, draft: true }, NOW - 5 * MIN)).toEqual(['merge', '1 ready to merge']);
});

test('PB2 the number of asked pull requests says "at least" when the Land questions were read in part', () => {
  // Breaks when the words look only at the read of the pull requests: a question that was not read is missing from this number.
  const line = (partial: boolean) => section(home({
    pulls: read([pull(17, { ready: false }), pull(23, { ready: true })]), landAsks: read([landPr(17, { atMs: NOW - 10 * MIN })], { partial }),
    facts: { ...FACTS, pulls: read({ open: 2, landedToday: 0 }) },
  }), 'pulls').line;
  expect(line(true)).toBe('at least 1 asked, checks not done, 1 passed its checks');
  expect(line(false), 'control').toBe('1 asked, checks not done, 1 passed its checks, no Land question yet');
});
