import { expect, test } from '@playwright/test';

import { ageText, asker, dataAge, footText, goneText, groupWord, indexLines, isCut, itemFacts, itemLinkText, lineParts, problemsText, questionHidden, rowNote, sectionRows } from '../src/lib/home-page';
import type { HomeGroup, HomeGroupKey, HomeItem } from '../src/lib/home-types';

/**
 * Small tests of the Home page (card app-home-page, step 3): the parts of home-page.ts that the test thread does not cover from the contract.
 *
 * Ways it can fail (one test each):
 *   1 a group that was not read joins the shared line "none", so a failed read looks calm
 *   2 the shared line reads "stalls, old, please check": two names look like three
 *   3 a question that nobody could read shows no red box
 *   4 the fold of a section drops a row, or counts an old mark as live
 *   5 a day-old export looks as fresh as a read of one minute ago
 *   6 the second half of a long section line is lost
 *   7 a session with no name cannot be found
 *   8 a fact that does not exist shows as an empty line, or a dialog says that its words came from a note
 *   9 (no failure of its own: the last line, the note of a row and the words of a link)
 *  10 the page says "It was answered" about an item whose source nobody could read, so a question that waits looks settled
 *  11 a title that somebody typed with "..." at its end loses its words, although no other place on the page holds them
 *  12 one name stands in the line two times, with two reasons
 *  14 "Ready to merge: none" comes from a feed of 13 minutes ago, and Dave reads it as now
 *  13 a lane mark sends Dave to "the session that asks", and no session asked
 */

const READ = '2026-12-25T15:49:00.000Z';

const item = (id: string, kind: HomeGroupKey, more: Partial<HomeItem> = {}): HomeItem => ({
  id, kind, section: 'sessions', project: null, words_of: null, sentence: id, typed: false, since: null, since_at_least: false, certainty: 'sure', detail: null, recommend: null,
  answer_in: null, when: null, condition: null, source: 'Open questions', source_at: null, opens: null, ...more,
});
const group = (key: HomeGroupKey, items: HomeItem[] = [], state: HomeGroup['state'] = 'ok'): HomeGroup =>
  ({ key, state, last_ok: READ, count: state === 'failed' ? null : items.length, items });
const lines = (...groups: HomeGroup[]) => indexLines(groups, READ).map(({ groups: run, title }) => [run.map(({ key }) => key).join(' '), title]);

test('1 only empty groups that were read whole share a line, and only side by side', () => {
  expect(lines(group('question'), group('merge'), group('todo', [], 'part'), group('stall'), group('old'))).toEqual([
    ['merge', 'Ready to merge'], ['todo', 'To do for you'], ['stall old', 'Stalls, old marks'],
  ]);
  expect(lines(group('merge'), group('todo', [], 'failed'), group('stall', [item('a', 'stall')]), group('old')).map(([keys]) => keys)).toEqual(['merge', 'todo', 'stall', 'old']);
});

test('2 the old marks have a name without a comma in a shared line, and their own title alone', () => {
  expect(lines(group('merge'), group('todo'), group('stall'), group('old'))).toEqual([['merge todo stall old', 'Ready to merge, to do for you, stalls, old marks']]);
  expect(lines(group('old'))).toEqual([['old', 'Old, please check']]);
});

test('14 the group "Ready to merge" says of what time its feed is when it is older than 5 minutes', () => {
  const at = (minutes: number, items: HomeItem[] = []): HomeGroup => ({ ...group('merge', items), last_ok: new Date(Date.parse(READ) - minutes * 60_000).toISOString() });
  expect([groupWord(at(13), READ)?.text, groupWord(at(5), READ)?.text]).toEqual(['none at 09:36', 'none']);
  // With an old feed it is no "none" of now, so it does not stand in one line with groups that were read now.
  expect(lines(at(13), group('todo'), group('stall'))).toEqual([['merge', 'Ready to merge'], ['todo stall', 'To do for you, stalls']]);
  expect(lines(at(13, [item('land:1', 'merge', { source: 'Pull requests' })]), group('todo')), 'with rows the time stands behind the name').toEqual([['merge', 'Ready to merge at 09:36'], ['todo', 'To do for you']]);
  expect(lines(at(5, [item('land:1', 'merge', { source: 'Pull requests' })]))).toEqual([['merge', 'Ready to merge']]);
  // Control: the other groups come from reads of now. Their last_ok says something else when a source failed.
  expect(groupWord({ ...at(13), key: 'stall' }, READ)?.text).toBe('none');
});

test('3 a question can be hidden when the questions were not read, or in part with none found', () => {
  expect(questionHidden([group('question', [], 'failed')])).toBe(true);
  expect(questionHidden([group('question', [], 'part')])).toBe(true);
  expect(questionHidden([])).toBe(true);
  expect(questionHidden([group('question', [item('q', 'question')], 'part')])).toBe(false);
  expect(questionHidden([group('question')])).toBe(false);
});

test('4 a section shows two live rows, the ones for now first, the number of the others, and the old marks apart', () => {
  const groups = [group('question', [item('q1', 'question')]), group('todo', [item('later', 'todo', { when: 'later' }), item('now', 'todo', { when: 'now' })]), group('old', [item('o1', 'old'), item('o2', 'old')])];
  const { live, others, old } = sectionRows({ items: ['later', 'now', 'q1', 'o1', 'o2'] }, groups);
  expect(live.map(({ id }) => id)).toEqual(['q1', 'now']);
  expect(others).toBe(1);
  expect(old.map(({ id }) => id)).toEqual(['o1', 'o2']);
  expect(sectionRows({ items: ['q1'] }, groups)).toMatchObject({ others: 0, old: [] });
});

test('5 the data of a section is old from 12 hours on, and a fresh read says nothing', () => {
  const at = (minutes: number) => new Date(Date.parse(READ) - minutes * 60_000).toISOString();
  expect(dataAge({ at: at(0), state: 'plain' }, READ)).toBeNull();
  expect(dataAge({ at: at(8), state: 'plain' }, READ)).toEqual({ text: 'Read 8 min ago', old: false });
  expect(dataAge({ at: at(12 * 60 - 1), state: 'plain' }, READ)).toEqual({ text: 'Read 11 h ago', old: false });
  expect(dataAge({ at: at(12 * 60), state: 'plain' }, READ)).toEqual({ text: 'Old data, read 12 h ago', old: true });
  expect(dataAge({ at: at(30 * 60), state: 'plain' }, READ)).toEqual({ text: 'Old data, read 1 day ago', old: true });
  expect(dataAge({ at: at(30), state: 'not_checked' }, READ), 'its line says since when').toBeNull();
});

test('6 a long line has two parts that hold every word, and a short line has one', () => {
  expect(lineParts({ key: 'clock', line: '22:29, a parked lane comes back' })).toEqual(['22:29', 'a parked lane comes back']);
  expect(lineParts({ key: 'seat', line: 'live, 0 unread' })).toEqual(['live, 0 unread', null]);
});

test('7 who asks: the name, else the handle, else the kind of the asker', () => {
  expect(asker(item('a', 'question', { answer_in: { name: 'Relayworks v1', handle: 'a1b2c3d4' } }))).toBe('Relayworks v1 asks');
  expect(asker(item('a', 'question', { answer_in: { name: null, handle: 'a1b2c3d4' } }))).toBe('Session a1b2c3d4 asks');
  expect(asker(item('a', 'question', { section: 'seat' }))).toBe('The seat asks');
  expect(asker(item('a', 'question', { section: 'lanes' }))).toBe('A lane asks');
});

test('8 an open item shows only the facts that exist, and a guess says where it comes from', () => {
  const facts = (one: HomeItem) => Object.fromEntries(itemFacts(one, READ).map(({ name, text }) => [name, text]));
  expect(facts(item('land:7', 'merge', { source: 'Pull requests', source_at: '2026-12-25T15:42:00.000Z' }))).toEqual({ Source: 'Pull requests, read 09:42' });
  expect(facts(item('dialog:a1b2c3d4', 'question', { source: 'Dialog flags', certainty: 'guessed', answer_in: { name: 'Lead', handle: 'a1b2c3d4' } }))).toEqual({
    'Where you answer': 'In the session Lead. This page only reads.', Source: 'Dialog flags, guessed: the session wrote nothing after the dialog opened',
  });
  expect(facts(item('stall:x', 'stall', { source: 'Stalls', certainty: 'guessed' })).Source).toBe('Stalls, guessed from the words of a note');
});

test('9 the last line, the note of a row and the words of a link', () => {
  expect(footText({ read_at: READ, silent: [] })).toBe('Read at 09:49.');
  expect(footText({ read_at: READ, silent: ['a', 'b'] })).toBe('Read at 09:49. Not seen here: a, b.');
  expect(rowNote(item('t', 'todo', { when: 'later', condition: 'This evening', since: READ }), READ)).toBe('This evening');
  expect(rowNote(item('t', 'todo', { when: 'now', condition: 'At the computer', since: READ }), READ)).toBe('just now');
  expect(itemLinkText(item('land:7', 'merge', { opens: { section: 'pulls', ref: '7' } }))).toBe('Open pull request 7 on GitHub');
  expect(itemLinkText(item('typed:1', 'todo', { opens: { section: 'pulls', ref: null } }))).toBe('Open Pull requests');
});

test('10 an item is gone only when its source was read whole, and an unknown id only when everything was', () => {
  const GONE = 'This is gone. It was answered or it moved.';
  const NOT_SURE = 'Not in the list now, and not everything was read. It can still wait.';
  const problems = [{ name: 'Open questions', text: 'read in part' }, { name: 'Spend', text: 'not read yet' }];
  expect(goneText(problems, 'Open questions')).toBe(NOT_SURE);
  expect(goneText(problems, 'Spend')).toBe(NOT_SURE);
  expect(goneText(problems, 'Lane marks'), 'its own source was read whole').toBe(GONE);
  expect(goneText(problems, null), 'nobody knows the source of an unknown id').toBe(NOT_SURE);
  expect(goneText([], 'Open questions')).toBe(GONE);
  expect(goneText([], null)).toBe(GONE);
});

test('11 a title is cut only when the detail starts with the same words', () => {
  expect(isCut({ sentence: 'Should the report wait\u2026', detail: 'Should the report wait for the server?' })).toBe(true);
  expect(isCut({ sentence: 'Should the report wait\u2026', detail: 'Should the report wait for the server?\nLane a/b, Title: note' })).toBe(true);
  expect(isCut({ sentence: 'Wait for the word\u2026', detail: 'The seat sends it in the evening.' }), 'somebody typed the dots').toBe(false);
  expect(isCut({ sentence: 'Wait for the word\u2026', detail: null })).toBe(false);
  expect(isCut({ sentence: 'Is it fine?', detail: 'Is it fine to go on?' }), 'the server did not cut it').toBe(false);
});

test('12 a name shows once, with the reason that is not "read in part"', () => {
  const part = { name: 'Pull requests', text: 'read in part' };
  const not = { name: 'Pull requests', text: 'not read since 16:31' };
  const other = { name: 'Lane marks', text: 'read in part' };
  expect(problemsText([part, other, not])).toBe('Not fully read: Pull requests (not read since 16:31), Lane marks (read in part)');
  expect(problemsText([not, other, part])).toBe('Not fully read: Pull requests (not read since 16:31), Lane marks (read in part)');
  expect(problemsText([part, part])).toBe('Not fully read: Pull requests (read in part)');
});

test('13 a lane mark names the place where Dave answers it, also when it is old', () => {
  const place = (one: HomeItem) => itemFacts(one, READ).find(({ name }) => name === 'Where you answer')?.text;
  const words = 'In the session that holds this lane. When none holds it: in the session of the seat. This page only reads.';
  expect(place(item('lane:board/card', 'question', { section: 'lanes' }))).toBe(words);
  expect(place(item('lane:board/card', 'old', { section: 'lanes' }))).toBe(words);
  // The seat can type an id that starts with "lane:". Then the seat asks, and no lane.
  expect(place(item('lane:chart-card', 'question', { section: 'seat' }))).toBe('In the session of the seat. This page only reads.');
  expect(place(item('stall:start-no-end:card', 'stall', { section: 'lanes' })), 'a stall is no question').toBeUndefined();
  expect(place(item('q-1', 'question', { section: 'seat' }))).toBe('In the session of the seat. This page only reads.');
});

// ---------------------------------------------------------------- package A: the page words (rows PA16 and PA18)

test('PA16 S2 ageText returns null for an age under one minute with at least', () => {
  // Breaks when ageText returns "just now" for an age under one minute with atLeast true.
  const at = (offsetMs: number) => new Date(Date.parse(READ) + offsetMs).toISOString();
  expect(ageText(READ, true, READ)).toBeNull();
  expect(ageText(at(-30_000), true, READ)).toBeNull();
  expect(ageText(at(-59_000), true, READ)).toBeNull();
  expect(ageText(at(30_000), true, READ), 'a start after the read with at least').toBeNull();
  expect(ageText(at(-60_000), true, READ)).toBe('at least 1 min');
  expect(ageText(at(-30_000), false, READ)).toBe('just now');
});

test('PA18 feedTime is omitted from Ready to merge when any merge item comes from Land questions', () => {
  // Breaks when feedTime adds the feed time to Ready to merge although a merge item has source Land questions.
  const old = (items: HomeItem[]): HomeGroup => ({ ...group('merge', items), last_ok: new Date(Date.parse(READ) - 13 * 60_000).toISOString() });
  expect(lines(old([item('land:1', 'merge', { source: 'Land questions' })]))).toEqual([['merge', 'Ready to merge']]);
  expect(lines(old([item('land:1', 'merge', { source: 'Pull requests' }), item('land:2', 'merge', { source: 'Land questions' })]))).toEqual([['merge', 'Ready to merge']]);
  expect(lines(old([item('land:1', 'merge', { source: 'Pull requests' })]))).toEqual([['merge', 'Ready to merge at 09:36']]);
  expect(groupWord(old([]), READ)?.text).toBe('none at 09:36');
});

test('PA24 rows of the feed show the time of the feed, not the last good read of a store that failed', () => {
  // Breaks when feedTime takes last_ok of the group: with the Land questions unread it is the time of that store, or null.
  const minutesAgo = (minutes: number) => new Date(Date.parse(READ) - minutes * 60_000).toISOString();
  const rows = [item('land:1', 'merge', { source: 'Pull requests', source_at: minutesAgo(13) })];
  const part = (last_ok: string | null, items = rows): HomeGroup => ({ ...group('merge', items, 'part'), last_ok });
  expect(lines(part(minutesAgo(100)))).toEqual([['merge', 'Ready to merge at 09:36']]);
  expect(lines(part(null)), 'the store was never read').toEqual([['merge', 'Ready to merge at 09:36']]);
  expect(lines(part(minutesAgo(100), [item('land:1', 'merge', { source: 'Pull requests', source_at: minutesAgo(2) })])), 'a feed of now').toEqual([['merge', 'Ready to merge']]);
});
