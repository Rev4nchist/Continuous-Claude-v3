import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, test } from '@playwright/test';

import { buildHome } from '../src/lib/home-items';
import { notSeen, sessionWaits, toDialogs } from '../src/lib/home-sessions';
import type { HomeFacts, HomeLandAsk, HomeRead, HomeSources, HomeTyped, HomeView, TapAnswer } from '../src/lib/home-types';
import { parseStepFields } from '../src/lib/open-question';
import { maskString } from '../src/lib/listed-id-mask';
import { buildWaitingList, textHash } from '../src/lib/waiting-list';
import type { BoardContext } from '../src/server/queries/board-view';
import { readLaneState } from '../src/server/queries/home-lane-asks';
import { createBoardLoader } from '../src/server/sources/board-shared';
import { readAnswers } from '../src/server/sources/tap-log';
import { HOUR, MIN, NOW, withDir, withEnv, withServer, withServerFiles } from './home-helpers';
import { IDS, PR, SHA } from './listed-id-fixtures';

/**
 * Card app-home-page, step 3: the corrections of the list behind the Home page (section 3 of the build contract). PURE: no server, no database.
 *
 * Ways it can fail. The number is the point of section 3; home-items.spec.ts and home-parts.spec.ts hold the rules of step 2.
 *   1 an answer closes a row while nobody knows if the question was asked again
 *   2 a dialog with four questions reads as one question, or a value that is no number of questions goes into the sentence
 *   2b a session that still runs the plugin of before 25 December holds an open dialog, and nothing says that Home cannot see it
 *   3 a line of a section takes a partial read for a whole one: "none open", "nothing planned", "0 ..." or a number with no "at least"
 *   4 the rows of the seat vanish at the start of a new day; or they come back as rows of today, stand twice, or stay after their answer
 *   5 a handle that looks like a listed number by chance takes a part of the name of its session away
 *   6 the line Sessions says "quiet", with no word of when or of how that differs from "live"
 *   8 a feed of 13 minutes ago reads as now: "none open" while a pull request was opened since then
 *   9 an id that the seat typed is replaced by a hash; or a lane that waits because of its reminder has no start time, or one from before the reminder was due
 */

const DAY = 24 * HOUR;
const REPO = 'rev4nchist/continuous-claude-v3';
const HEAD = 'a1b2c3d4'.repeat(5);

const ok = <T>(value: T, patch: { partial?: boolean; atMs?: number } = {}): HomeRead<T> => ({ ok: true, value, atMs: NOW, partial: false, ...patch });
const plain = (text: string): string => text;
const FACTS: HomeFacts = {
  lanes: ok({ boards: 3, inProgress: 5, next: 3, blocked: 4, later: 9 }), sessions: ok({ live: 9, working: 5, quiet: 6 }), pulls: ok({ open: 2, landedToday: 1 }),
  seat: ok({ live: true, unread: 0, compactsIn24h: 1 }), projects: ok({ total: 12, open: 2, done: 5, noEnd: 1 }), spend: ok({ weekPct: 40, resetsAtMs: NOW + DAY }), clock: ok([]),
};
const home = (patch: Partial<HomeSources> = {}, facts: Partial<HomeFacts> = {}, mask = plain): HomeView => buildHome({
  nowMs: NOW, feedRepo: REPO, asks: ok([]), dialogs: ok([]), laneAsks: ok([]), typed: ok([]), olderTyped: null, finish: ok([]), pulls: ok([]), landAsks: ok([]), pullListWhole: true, pullTimeKnown: true,
  taps: ok([]), reminders: ok([]), stalls: ok([]), silent: [], facts: { ...FACTS, ...facts }, ...patch,
}, mask);

const typedRow = (patch: Partial<HomeTyped>): HomeTyped => ({ id: 'todo:x', text: 'Look at it.', recommend: null, kind: null, when: null, condition: null, untilMs: null, ...patch });
const pull = (pr: number, ready = true) => ({ pr, head: HEAD, draft: false, ready, lane: null, branch: `card/${pr}` });
const landPr = (pr: number, patch: Partial<HomeLandAsk> = {}): HomeLandAsk => ({ repo: REPO, pr, head: HEAD, atMs: NOW - HOUR, ...patch });
const placeOf = (view: HomeView, id: string): string => view.groups.find((group) => group.items.some((item) => item.id === id))?.key ?? 'gone';
const sectionsOf = (view: HomeView) => Object.fromEntries(view.sections.map((section) => [section.key, section]));
const statesOf = (view: HomeView) => Object.fromEntries(view.groups.map(({ key, state }) => [key, state]));

test('1 with a store that cannot be read no answer closes a row, and the groups say that a part is missing', async () => {
  // Breaks when readAnswers gives the rows of the log although the store of the open questions was not read: the question can stand open again.
  const line = (step: string, pr: number) => JSON.stringify({ v: 1, kind: 'tap', at: new Date(NOW - HOUR).toISOString(), step, repo: 'Rev4nchist/Continuous-Claude-v3', pr, head: HEAD, label: 'Keep open' });
  const homeWith = ({ rows, partial }: { rows: TapAnswer[]; partial: boolean }) =>
    home({ pulls: ok([pull(17), pull(18, false)]), landAsks: ok([landPr(17, { atMs: NOW - 2 * HOUR })]), typed: ok([typedRow({ id: 'review:18', kind: 'question' })]), taps: ok(rows, { partial }) });
  await withDir(async (dir) => {
    const [log, store] = [join(dir, 'taps.jsonl'), join(dir, 'store.json')];
    writeFileSync(log, `${line('review', 18)}\n${line('land', 17)}\n`);
    const unread = homeWith(await readAnswers({ log, store }));
    expect([placeOf(unread, 'review:18'), placeOf(unread, 'land:17')], 'both rows stay').toEqual(['question', 'merge']);
    expect(statesOf(unread)).toEqual({ question: 'part', merge: 'part', todo: 'part', stall: 'ok', old: 'ok' });
    for (const broken of ['', '{', '{"version":2,"offers":{}}']) {
      writeFileSync(store, broken);
      expect(await readAnswers({ log, store }), `a store that holds "${broken}"`).toEqual({ rows: [], partial: true });
    }
    writeFileSync(store, JSON.stringify({ version: 1, offers: {}, decisions: {}, misses: {} }));
    const read = homeWith(await readAnswers({ log, store }));
    expect([placeOf(read, 'review:18'), placeOf(read, 'land:17'), statesOf(read).question], 'control: with a good store both answers count').toEqual(['gone', 'gone', 'ok']);
  });
});

test('2 the sentence of a dialog says how many questions it holds, from the state file on', async () => {
  // Breaks when the number of the plugin is not read (only a list is), when state-files.ts or home-sessions.ts drops it, or when "1 questions" or "9 questions" goes out.
  const count = (questions: unknown, tool = 'AskUserQuestion') => parseStepFields({ tool, label: '', startedAt: NOW, questions })?.questions;
  expect([1, 4, [{}, {}], 0, 5, 2.5, '3', [], undefined].map((value) => count(value))).toEqual([1, 4, 2, null, null, null, null, null, null]);
  expect(count(3, 'Bash'), 'another tool holds no questions').toBeNull();

  withServerFiles();
  const { readStateFiles } = await import('../src/server/sources/state-files');
  const files = await withDir((dir) => withEnv({ AGENTIC_OS_STATE_DIR: dir }, () => {
    [4, 1, 9, undefined].forEach((questions, i) => writeFileSync(join(dir, `${i}.json`), JSON.stringify({
      sessionId: `${i}${i}${i}${i}aaaa-x`, at: NOW - MIN, step: { tool: 'AskUserQuestion', label: '', startedAt: NOW - MIN, ...(questions === undefined ? {} : { questions }) },
    })));
    return readStateFiles(NOW);
  }));
  const names = new Map([['0000aaaa-x', 'lion'], ['1111aaaa-x', 'wolf'], ['2222aaaa-x', 'hawk']]);
  const dialogs = toDialogs(sessionWaits(files, new Map(), NOW)?.sessions ?? [], names);
  const items = home({ dialogs: ok(dialogs) }).groups[0].items;
  expect(Object.fromEntries(items.map(({ id, sentence }) => [id, sentence]))).toEqual({
    'dialog:0000aaaa': 'A dialog with 4 questions is open in lion', 'dialog:1111aaaa': 'A dialog is open in wolf', 'dialog:2222aaaa': 'A dialog is open in hawk',
    'dialog:3333aaaa': 'A dialog is open in a session with no name',
  });
});

test('2b Home names the open dialogs that it cannot see, for as long as such sessions can live', () => {
  // Breaks when the line is dropped (an old session writes no open dialog, so "nothing waits" would be a guess), or when it stays for ever.
  const at = (time: string) => notSeen({ tooMany: 2 }, Date.parse(time));
  const line = 'open dialogs of sessions from before 25 December, 10:29';
  expect(at('2026-12-25T17:00:00Z')).toEqual(['Sessions of the Claude Max account', '2 older session files', line]);
  expect(at('2027-01-01T16:28:59Z')).toContain(line);
  expect(at('2027-01-01T16:29:00Z'), 'seven days later').toEqual(['Sessions of the Claude Max account', '2 older session files']);
  expect(notSeen(null, Date.parse('2026-12-25T17:00:00Z')), 'also when no file was read').toEqual(['Sessions of the Claude Max account', line]);
});

const PARTIAL = { partial: true };
const NOT_WHOLE = 'not everything was read';

test('3 a partial read says "at least", and with nothing found it says that not everything was read', () => {
  // Breaks when a line does not look at `partial`: then "none open" stands there although a part of the list is missing.
  const job = { kind: 'job' as const, label: 'Copy the drive', atMs: NOW + HOUR };
  const found = sectionsOf(home({}, {
    lanes: ok({ boards: 2, inProgress: 5, next: 3, blocked: 0, later: 9 }, PARTIAL), sessions: ok({ live: 9, working: 0, quiet: 6 }, PARTIAL), pulls: ok({ open: 2, landedToday: 0 }, PARTIAL),
    projects: ok({ total: 1, open: 2, done: 0, noEnd: 1 }, PARTIAL), clock: ok([job], PARTIAL),
  }));
  expect(Object.values(found).map(({ key, line, more }) => [key, line, more])).toEqual([
    ['lanes', 'at least 5 in progress', ['at least 3 next', 'at least 9 later']], ['sessions', 'at least 9 live', ['at least 6 more went quiet today']], ['pulls', 'at least 2 open', []],
    ['seat', 'live, 0 unread', ['1 compact in 24 h']], ['projects', 'at least 1 has no end set', ['at least 1 project', 'at least 2 open']], ['spend', '40% of the week used', ['resets Fri 16:54']],
    // The first job that was found can be later than one that was not read.
    ['clock', `17:54, a scheduled job, ${NOT_WHOLE}`, ['17:54 Copy the drive']],
  ]);

  const nothing: Partial<HomeFacts> = {
    lanes: ok({ boards: 2, inProgress: 0, next: 0, blocked: 0, later: 0 }, PARTIAL), sessions: ok({ live: 0, working: 0, quiet: 0 }, PARTIAL), pulls: ok({ open: 0, landedToday: 0 }, PARTIAL),
    projects: ok({ total: 0, open: 0, done: 0, noEnd: 0 }, PARTIAL), clock: ok([], PARTIAL),
  };
  const empty = sectionsOf(home({}, nothing));
  for (const key of ['lanes', 'sessions', 'pulls', 'projects', 'clock']) expect([empty[key].line, empty[key].more, empty[key].state], key).toEqual([NOT_WHOLE, [], 'plain']);
  // Another fact takes the line, and the doubt stays behind it.
  expect(sectionsOf(home({ pulls: ok([pull(17)]), landAsks: ok([landPr(17)]) }, nothing)).pulls).toMatchObject({ line: 'at least 1 ready to merge', more: [NOT_WHOLE] });

  // Control: a whole read names a zero.
  const whole = sectionsOf(home({}, { pulls: ok({ open: 0, landedToday: 0 }), clock: ok([]), lanes: ok({ boards: 1, inProgress: 0, next: 0, blocked: 0, later: 1 }) }));
  expect([whole.pulls, whole.clock, whole.lanes].map(({ line, more }) => [line, more])).toEqual([['none open', ['0 landed today']], ['nothing planned', []], ['0 in progress', ['0 next', '0 blocked', '1 later']]]);
});

test('3b a line that counts items says "at least" too, when their source was read in part or not at all', () => {
  // Breaks when the line of a section takes the number of its items for the whole one: the sentence says "at least 1 question", and the line below it "1 question for you".
  const ask = { sid8: 'aaaa1111', session: 'lion', project: null, text: 'Which color?', recommend: null, sinceMs: NOW, lastSignMs: NOW };
  const mark = { board: 'x', lane: 'free', title: 'Free card', ask: 'Dave picks', sinceMs: NOW, atLeast: false, holderSid8: null };
  const stuck = { kind: 'lease-ran-out' as const, subject: 'old-card', board: 'x', sentence: 'It stands still.', certainty: 'sure' as const, sinceMs: NOW };
  const line = (key: string, patch: Partial<HomeSources>, facts: Partial<HomeFacts> = {}) => sectionsOf(home(patch, facts))[key].line;
  expect(line('sessions', { asks: ok([ask], PARTIAL) })).toBe('at least 1 question for you');
  expect(line('sessions', { asks: ok([ask]), dialogs: { ok: false, lastOkMs: null } }), 'the dialogs were not read').toBe('at least 1 question for you');
  expect(line('lanes', { laneAsks: ok([mark, { ...mark, lane: 'two' }], PARTIAL) })).toBe('at least 2 questions for you');
  expect(line('pulls', { pulls: ok([pull(17)], PARTIAL), landAsks: ok([landPr(17)]) })).toBe('at least 1 ready to merge');
  expect(line('lanes', { stalls: ok([stuck], PARTIAL) })).toBe('at least 1 stuck');
  expect(line('sessions', { asks: ok([ask]) }, { sessions: ok({ live: 9, working: 5, quiet: 6 }, PARTIAL) }), 'the fact of the section').toBe('at least 1 question for you');
  // Two sources in one line: only the number that can be too low says so.
  const failed = { kind: 'ci-failed' as const, subject: 'PR 18', board: null, sentence: 'A check failed.', certainty: 'sure' as const, sinceMs: NOW };
  expect(line('pulls', { pulls: ok([pull(17)]), landAsks: ok([landPr(17)]), stalls: ok([failed], PARTIAL) })).toBe('1 ready to merge, at least 1 failed');
  expect(line('pulls', { pulls: ok([pull(17)], PARTIAL), landAsks: ok([landPr(17)]), stalls: ok([failed]) })).toBe('at least 1 ready to merge, 1 failed');
  // Control: a whole read, and a source that gives nothing to this line.
  expect(line('sessions', { asks: ok([ask]), laneAsks: ok([], PARTIAL) })).toBe('1 question for you');
});

const UNREAD = { ok: false as const, lastOkMs: null };
const FACTS_DAY = { day: { date: '2026-12-25' } };
const OLD_TAPS = [{ text: 'Pick the review', recommendation: 'Free review', id: 'review:18', kind: 'question' }, { text: 'Read the plan' }];

test('4a the list of the seat from an earlier day stands apart, and the group stays not checked', () => {
  // Breaks when notes of an earlier day are dropped, when they count as the notes of today, or when a later day or no day passes as an earlier one.
  const groupOf = (facts: unknown, day: unknown, open_taps: unknown = OLD_TAPS) => {
    const list = buildWaitingList({ facts, notes: { day, open_taps }, decisions: null });
    return { ...list.groups.find(({ id }) => id === 'open-taps'), total: list.total };
  };
  for (const day of ['2026-12-24', '2025-12-25']) {
    expect(groupOf(FACTS_DAY, day), day).toMatchObject({ checked: false, items: [], total: 0, older: { day, items: [
      { id: 'review:18', title: 'Pick the review', recommended: 'Free review', kind: 'question' }, { id: `typed:${textHash('Read the plan')}`, title: 'Read the plan' },
    ] } });
  }
  expect(groupOf(FACTS_DAY, '2026-12-25')).toMatchObject({ checked: true, total: 2, older: null });
  for (const day of ['2026-12-26', undefined, null, 'yesterday', 20261224, '2026-12-24T00:00:00Z']) expect(groupOf(FACTS_DAY, day), String(day)).toMatchObject({ checked: false, older: null });
  for (const facts of [null, {}, { day: {} }]) expect(groupOf(facts, '2026-12-24').older, 'nothing says which day it is').toBeNull();
  expect(groupOf(FACTS_DAY, '2026-12-24', 'no list').older).toBeNull();
});

test('4b the rows of an earlier day are old marks, each with its own id, and nothing counts them', () => {
  // Breaks when a row of yesterday is a question or a to-do of today, when the problem line says "not read yet", or when the groups read as whole.
  const olderTyped = { day: '2026-12-24', rows: [typedRow({ id: 'todo:x', kind: 'todo', when: 'now' }), typedRow({ id: 'pick-day', text: 'Pick a day', kind: 'question', recommend: 'Friday', condition: 'This evening' })] };
  const view = home({ typed: UNREAD, olderTyped });
  // "This evening" and "Friday" were words for that day. Beside an old mark of today they would be wrong advice, so they stand behind their day.
  expect(view.groups.flatMap(({ items }) => items).map(({ id, kind, sentence, section, detail, recommend, condition, when }) => [id, kind, sentence, section, detail, recommend, condition, when])).toEqual([
    ['pick-day', 'old', 'Pick a day', 'seat', 'From the list of 24 December, when: This evening, recommended: Friday', null, null, null],
    ['todo:x', 'old', 'Look at it.', 'seat', 'From the list of 24 December', null, null, null],
  ]);
  expect(statesOf(view)).toEqual({ question: 'part', merge: 'ok', todo: 'part', stall: 'ok', old: 'part' });
  expect(view.problems).toEqual([{ name: 'The list of the seat', text: 'of 24 December' }]);
  expect(view.sentence).toBe('No question found, but not everything was read.');
  expect(home({ typed: UNREAD }).problems, 'with no older list the line stays').toEqual([{ name: 'The list of the seat', text: 'not read yet' }]);
  // These rows are the only thing that was read: a number beside them is no secret.
  const alone = home({ typed: UNREAD, olderTyped, asks: UNREAD, dialogs: UNREAD, laneAsks: UNREAD, finish: UNREAD }).groups[4];
  expect([alone.state, alone.count, alone.items.length]).toEqual(['part', 2, 2]);
});

test('4c a row of an earlier day goes with its answer, and stands once beside its pull request', () => {
  // Breaks when an answered question of yesterday comes back in the morning, or when land:17 stands as a merge and as an old mark too.
  const rows = [typedRow({ id: 'review:18', kind: 'question' }), typedRow({ id: 'land:17', text: 'Land the chart card', recommend: 'Land it', condition: 'after the run' })];
  const answer: TapAnswer = { step: 'review', repo: REPO, pr: 18, head: HEAD, label: 'Free review', atMs: NOW - HOUR };
  const view = home({ typed: UNREAD, olderTyped: { day: '2026-12-24', rows }, pulls: ok([pull(17), pull(18, false)]), landAsks: ok([landPr(17)]), taps: ok([answer]) });
  expect(view.groups.flatMap(({ items }) => items).map(({ id, kind, detail, recommend }) => [id, kind, detail, recommend])).toEqual([
    // The words of yesterday stay with their day. They are no recommendation for the pull request of today.
    ['land:17', 'merge', 'The list of 24 December: Land the chart card (when: after the run, recommended: Land it)', null],
  ]);
  expect(placeOf(home({ typed: UNREAD, olderTyped: { day: '2026-12-24', rows }, pulls: ok([pull(18, false)]) }), 'review:18'), 'control: no answer').toBe('old');
});

test('4d the server gives the list of the seat from an earlier day', async () => {
  // Breaks when home.ts does not hand the older rows on.
  test.setTimeout(60_000);
  const view = await withServer({ 'pages/facts.json': FACTS_DAY, 'pages/today-notes.json': { day: '2026-12-24', open_taps: OLD_TAPS } }, async () =>
    (await import('../src/server/queries/home')).getHomeView(NOW, { ok: true, ids: IDS }));
  expect(placeOf(view, 'review:18')).toBe('old');
  expect(view.problems).toContainEqual({ name: 'The list of the seat', text: 'of 24 December' });
});

test('5 a handle that looks like a listed number leaves the name of the session whole', () => {
  // Breaks when home-items.ts joins the name and the handle to one text again, before or after the mask.
  const session = { sid8: SHA.slice(0, 8), session: 'Chart 17 builder', project: null };
  const view = home({
    dialogs: ok([{ ...session, certainty: 'sure', sinceMs: NOW, questions: null }]), asks: ok([{ ...session, sid8: 'aaaa1111', text: 'Which color?', recommend: null, sinceMs: NOW, lastSignMs: NOW }]),
  }, {}, (text) => maskString(text, IDS).text);
  const byId = Object.fromEntries(view.groups[0].items.map((item) => [item.id.slice(0, 6), item]));
  expect(byId.dialog).toMatchObject({ id: 'dialog:masked-id', sentence: 'A dialog is open in Chart 17 builder', answer_in: { name: 'Chart 17 builder', handle: 'masked-id' }, opens: null });
  expect(byId['ask:aa'].answer_in, 'control: another handle stays').toEqual({ name: 'Chart 17 builder', handle: 'aaaa1111' });
});

test('8 a line about pull requests says of what time the feed is when it is older than 5 minutes', () => {
  // Breaks when the time of the feed does not reach the line, or the group behind "Ready to merge": Dave reads "none open" as now.
  const read = (atMs: number, pulls = [pull(17)], patch = {}) => home({
    pulls: ok(pulls, { atMs, ...patch }), landAsks: ok(pulls.filter((one) => one.ready).map(({ pr }) => landPr(pr))),
  }, { pulls: ok({ open: pulls.length, landedToday: 0 }, { atMs, ...patch }) });
  const lineAt = (atMs: number, ...more: [ReturnType<typeof pull>[]?, object?]) => sectionsOf(read(atMs, ...more)).pulls.line;
  expect(lineAt(NOW - 13 * MIN, [])).toBe('none open at 16:41');
  expect(lineAt(NOW - 13 * MIN)).toBe('1 ready to merge at 16:41');
  expect(lineAt(NOW - 13 * MIN, [pull(17, false)])).toBe('1 open at 16:41');
  // On the phone a long line breaks at its comma. The time belongs to the first number, so it stands there.
  const failed = { kind: 'ci-failed' as const, subject: 'PR 18', board: null, sentence: 'A check failed.', certainty: 'sure' as const, sinceMs: NOW };
  const both = home({ pulls: ok([pull(17)], { atMs: NOW - 13 * MIN }), landAsks: ok([landPr(17)]), stalls: ok([failed]) }, { pulls: ok({ open: 1, landedToday: 0 }, { atMs: NOW - 13 * MIN }) });
  expect(sectionsOf(both).pulls.line).toBe('1 ready to merge at 16:41, 1 failed');
  expect([lineAt(NOW - 5 * MIN, []), lineAt(NOW - 5 * MIN - 1, [])], 'the border').toEqual(['none open', 'none open at 16:48']);
  expect(lineAt(NOW - 13 * MIN, [], { partial: true }), 'nothing is known, so no time').toBe(NOT_WHOLE);
  const merge = (view: HomeView) => view.groups.find(({ key }) => key === 'merge')?.last_ok;
  expect([merge(read(NOW - 13 * MIN, [])), merge(read(NOW))]).toEqual([new Date(NOW - 13 * MIN).toISOString(), new Date(NOW).toISOString()]);
  // Control: another section keeps its words, also when its data is a day old.
  expect(sectionsOf(home({}, { projects: ok({ total: 12, open: 2, done: 5, noEnd: 1 }, { atMs: NOW - DAY }) })).projects.line).toBe('1 has no end set');
});

test('9a only an automatic id is made again from the cleaned text', () => {
  // Breaks when each id that starts with "typed:" is hashed again (the seat may type one), or when the form with a number behind it goes out with the hash of the raw text.
  const mask = (text: string) => maskString(text, IDS).text;
  const idsOf = (id: string, text = 'Look at it.') => home({ typed: ok([typedRow({ id, text })]) }, {}, mask).groups[2].items.map((item) => [item.id, item.opens !== null])[0];
  expect(idsOf('typed:review-plan')).toEqual(['typed:review-plan', true]);
  expect(idsOf(`typed:fix-${PR}`), 'a listed number in a typed id').toEqual(['typed:fix-masked-id', false]);
  const made = `typed:${textHash('Land PR masked-id')}`;
  const raw = textHash(`Land PR ${PR}`);
  for (const id of [`typed:${raw}`, `typed:${raw}:2`]) expect(idsOf(id, `Land PR ${PR}`), id).toEqual([made, true]);
});

const COORD = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'scripts', 'coordination');

test('9b a lane that waits only because of its reminder waits since the reminder was due', async () => {
  // Breaks when readMarks asks askOf with no remind_state (then there is no start), or when a note from before the due time is the start: after 7 days the row would be an old mark.
  const modules = await createBoardLoader(COORD)();
  const REMINDER = modules.columns.askOf({ note: '', remind_state: 'needs_dave' });
  const nothing = 'GOAL: the chart. WAITS ON: nothing';
  const asks = 'WAITS ON: Dave picks the color';
  /** One lane: its notes as [hours ago, text], newest first, and the hours since its reminder was due. */
  const startOf = async (notes: [number, string][], due: number | null) => {
    const note = notes[0]?.[1] ?? null;
    const row = { project_key: 'made-up-board', id: 'renew-pass', title: 'Renew the pass', note, remind_state: 'needs_dave', owner_session_id: null, due_ms: due === null ? null : String(NOW - due * HOUR) };
    const events = notes.map(([ago, body]) => ({ project_key: row.project_key, lane_id: row.id, kind: 'note', body, state: null, reason: null, parked: false, at_ms: String(NOW - ago * HOUR) }));
    const board = { project: row.project_key, lanes: [{ id: row.id, column_why: modules.columns.askOf(row) }], columns: { waiting: [row.id] }, totals: { by_column: {} }, seat: { state: 'no_seat' } };
    const read = { ...modules.read, readBoards: async () => ({ boards: [{ project: row.project_key, open: 1 }] }), readBoard: async () => board };
    const context = { modules: { ...modules, read }, ids: IDS, nameOf: () => null, db: { query: async (sql: string) => ({ rows: sql.includes('CROSS JOIN LATERAL') ? events : [row] }) } };
    const [mark] = (await readLaneState(context as unknown as BoardContext)).asks;
    return [mark.ask, mark.sinceMs === null ? null : (NOW - mark.sinceMs) / HOUR, mark.atLeast];
  };
  expect(await startOf([[30, nothing], [400, nothing]], 2), 'the notes are older than the due time').toEqual([REMINDER, 2, false]);
  expect(await startOf([], 2), 'a lane with no note').toEqual([REMINDER, 2, false]);
  expect(await startOf([[1, nothing], [5, asks]], 9), 'until one hour ago it asked something else').toEqual([REMINDER, 1, false]);
  expect(await startOf([[3, nothing]], null), 'no due time: the first note').toEqual([REMINDER, 3, false]);
  expect(await startOf([[3, asks], [300, asks]], 2), 'control: the note asks, and the reminder changes nothing').toEqual(['Dave picks the color', 300, false]);
});

test('PA15 S1 a reminder whose notes after the due time ask nothing keeps the due time when all notes were read', async () => {
  // Breaks when markTime takes a younger note that asks nothing as the start of a reminder, instead of the due time (or drops atLeast when older notes exist).
  const modules = await createBoardLoader(COORD)();
  const REMINDER = modules.columns.askOf({ note: '', remind_state: 'needs_dave' });
  const nothing = 'GOAL: the chart. WAITS ON: nothing';
  const asks = 'WAITS ON: Dave picks the color';
  const startOf = async (notes: [number, string][], due: number) => {
    const note = notes[0]?.[1] ?? null;
    const row = { project_key: 'made-up-board', id: 'renew-pass', title: 'Renew the pass', note, remind_state: 'needs_dave', owner_session_id: null, due_ms: String(NOW - due * HOUR) };
    const events = notes.map(([ago, body]) => ({ project_key: row.project_key, lane_id: row.id, kind: 'note', body, state: null, reason: null, parked: false, at_ms: String(NOW - ago * HOUR) }));
    const board = { project: row.project_key, lanes: [{ id: row.id, column_why: modules.columns.askOf(row) }], columns: { waiting: [row.id] }, totals: { by_column: {} }, seat: { state: 'no_seat' } };
    const read = { ...modules.read, readBoards: async () => ({ boards: [{ project: row.project_key, open: 1 }] }), readBoard: async () => board };
    const context = { modules: { ...modules, read }, ids: IDS, nameOf: () => null, db: { query: async (sql: string) => ({ rows: sql.includes('CROSS JOIN LATERAL') ? events : [row] }) } };
    const [mark] = (await readLaneState(context as unknown as BoardContext)).asks;
    return [mark.ask, mark.sinceMs === null ? null : (NOW - mark.sinceMs) / HOUR, mark.atLeast];
  };
  expect(await startOf([[1, nothing]], 9), 'one note after the due time, all notes read').toEqual([REMINDER, 9, false]);
  expect(await startOf([[1, nothing], [3, nothing]], 9), 'two notes after the due time, all notes read').toEqual([REMINDER, 9, false]);
  expect(await startOf([[1, nothing], [5, asks]], 9), 'a note after the due time asked something else').toEqual([REMINDER, 1, false]);
  const cut = Array.from({ length: 51 }, (_, i): [number, string] => [i + 1, nothing]);
  expect(await startOf(cut, 60), 'older notes were not read and oldest note read is younger than due').toEqual([REMINDER, 50, true]);
  expect(await startOf(cut, 9), 'older notes were not read and oldest note read is older than due').toEqual([REMINDER, 9, false]);
});

test('6b the line of a section counts questions and says so, also when one session asks three', () => {
  // Breaks when the words leave out what is counted: "Sessions: 3 wait for you" reads as three sessions.
  const ask = (text: string) => ({ sid8: 'aaaa1111', session: 'lion', project: null, text, recommend: null, sinceMs: NOW, lastSignMs: NOW });
  const view = home({ asks: ok(['Which color?', 'Which size?', 'Which day?'].map(ask)), typed: ok([typedRow({ id: 'pick-day', kind: 'question' })]) });
  expect([sectionsOf(view).sessions.line, sectionsOf(view).seat.line]).toEqual(['3 questions for you', '1 question for you']);
});

test('6 the line Sessions says in plain words which sessions went quiet', () => {
  // Breaks when the word "quiet" stands alone again, with no day and no hint that these sessions come on top of the live ones.
  expect(sectionsOf(home()).sessions).toMatchObject({ line: '9 live', more: ['5 working', '6 more went quiet today'] });
});
