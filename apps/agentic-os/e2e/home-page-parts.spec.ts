import { expect, test } from '@playwright/test';

import { asker, dataAge, footText, indexLines, itemFacts, itemLinkText, lineParts, questionHidden, rowNote, sectionRows } from '../src/lib/home-page';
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
 */

const READ = '2026-12-25T15:49:00.000Z';

const item = (id: string, kind: HomeGroupKey, more: Partial<HomeItem> = {}): HomeItem => ({
  id, kind, section: 'sessions', project: null, sentence: id, typed: false, since: null, since_at_least: false, certainty: 'sure', detail: null, recommend: null,
  answer_in: null, when: null, condition: null, source: 'Open questions', source_at: null, opens: null, ...more,
});
const group = (key: HomeGroupKey, items: HomeItem[] = [], state: HomeGroup['state'] = 'ok'): HomeGroup =>
  ({ key, state, last_ok: READ, count: state === 'failed' ? null : items.length, items });
const lines = (...groups: HomeGroup[]) => indexLines(groups).map(({ groups: run, title }) => [run.map(({ key }) => key).join(' '), title]);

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
    'Where you answer': 'In the session Lead. This page only reads.', Source: 'Dialog flags, guessed, the session wrote nothing since',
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
