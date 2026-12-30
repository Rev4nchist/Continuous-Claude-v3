import { expect, test } from '@playwright/test';

import { ageText, goneText, groupRows, groupWord, itemAddress, openItemAddress, sectionAddress } from '../src/lib/home-page';
import type { HomeGroup, HomeGroupKey, HomeItem, HomeSectionKey } from '../src/lib/home-types';
import { ago, AT_1631, group as sampleGroup, item, SAMPLES, SHOWN, type SampleName, unread } from './harness/home-samples';

/**
 * Card app-home-page, step 3: what the Home page shows, from the answer of GET /api/home. PURE: no server, no database, no clock.
 *
 * Written from sections 4, 6 and 9 of the build contract, before the code. The numbers are the lines of section 6; 5 to 15 stand in home-page-view.spec.ts.
 * No rule stands in here as code: each table gives rows and the answer, written by hand.
 *
 * Ways the page can be wrong:
 *   1  a row is lost or stands twice, a row that is not due stands in the open, or the number of the line is not the number of its rows
 *   2  a group that was not read, or that was read in part, reads as "none"
 *   2b an old list says "none", or that an item is gone
 *   3  an age is rounded up, jumps at a wrong border, loses its "at least", or comes from the clock of the computer
 *   4  an address is wrong, or a text that is no number, no handle and no lane becomes a part of an address
 */

/** 20:00 in Central time on Thursday 24 December. In UTC it is Friday already, so AT_1631 is the same day in Central time and another one in UTC. */
const READ_AT = '2026-12-25T02:00:00.000Z';

/** A group whose data is of the read itself. An older feed has its own test (home-page-parts.spec.ts, 14). */
const group: typeof sampleGroup = (key, items, patch) => sampleGroup(key, items, { last_ok: READ_AT, ...patch });

const KEYS: HomeGroupKey[] = ['question', 'merge', 'todo', 'stall', 'old'];
const rowOf = (kind: HomeGroupKey, n: number, patch: Partial<HomeItem> = {}): HomeItem => item(kind, 'lanes', `${kind}-${n}`, `Row ${n}`, patch);

/** One letter for each row: q a question, m a merge, n a to-do for now, l one for later, s a sure stall, g a guessed one, o an old mark. */
const ROW: Record<string, (n: number) => HomeItem> = {
  q: (n) => rowOf('question', n), m: (n) => rowOf('merge', n), n: (n) => rowOf('todo', n, { when: 'now' }), l: (n) => rowOf('todo', n, { when: 'later' }),
  s: (n) => rowOf('stall', n), g: (n) => rowOf('stall', n, { certainty: 'guessed' }), o: (n) => rowOf('old', n),
};
const rows = (letters: string): HomeItem[] => [...letters].map((letter, n) => ROW[letter](n));
const ids = (items: HomeItem[]): string[] => items.map(({ id }) => id);
/** The number in the words of a line. No number and more than one number are both no answer. */
const numberIn = (text: string | undefined): number | null => (/^\D*(\d+)\D*$/.exec(text ?? '') ? Number(/\d+/.exec(text ?? '')?.[0]) : null);

// ---------------------------------------------------------------- 1

/** The rows of a group, eight of them, and how many stand in the open when the group has the first 0, 1, 2 ... 8 of them. */
const OPEN_ROWS: [HomeGroupKey, string, number[]][] = [
  ['question', 'qqqqqqqq', [0, 1, 2, 2, 2, 2, 2, 2, 2]],
  ['merge', 'mmmmmmmm', [0, 1, 2, 2, 2, 2, 2, 2, 2]],
  ['todo', 'nnnlllll', [0, 1, 2, 2, 2, 2, 2, 2, 2]],
  ['todo', 'nlllllll', [0, 1, 1, 1, 1, 1, 1, 1, 1]],
  ['todo', 'llllllll', [0, 0, 0, 0, 0, 0, 0, 0, 0]],
  // The list puts "now" first. When it does not, the due rows still stand in the open.
  ['todo', 'lllnllnn', [0, 0, 0, 0, 1, 1, 1, 2, 2]],
  ['stall', 'sssggggg', [0, 1, 2, 2, 2, 2, 2, 2, 2]],
  ['stall', 'sggggggg', [0, 1, 1, 1, 1, 1, 1, 1, 1]],
  ['stall', 'gggggggg', [0, 0, 0, 0, 0, 0, 0, 0, 0]],
  ['old', 'oooooooo', [0, 0, 0, 0, 0, 0, 0, 0, 0]],
];
/** The words of a line (contract section 9, ruling 2). A word such as "later" is right only when all hidden rows are of that sort: a due row behind "3 later" is lost. */
const LINE_WORDS: [HomeGroupKey, string, string | null][] = [
  ['merge', 'mm', null], ['merge', 'mmm', '1 more'], ['merge', 'mmmmmmmm', '6 more'], ['todo', 'n', null], ['todo', 'l', '1 later'], ['todo', 'nnllllll', '6 later'],
  ['stall', 'ss', null], ['stall', 'gg', '2 guessed'], ['stall', 'sggg', '3 guessed'], ['old', 'o', '1 mark'], ['old', 'oooooo', '6 marks'],
  // One hidden row is due and two are not. Then: all hidden rows are due.
  ['todo', 'nnnll', '3 more'], ['stall', 'sssgg', '3 more'], ['todo', 'nnnn', '2 more'], ['stall', 'ssss', '2 more'],
];

test('1 the rows in the open and the rows behind the line are all rows of the group, and the number is right', () => {
  // Breaks when the cap of two takes a row away from both sides, when a row that is not due stands in the open, or when the line counts all rows or only the due ones.
  for (const [key, letters, open] of OPEN_ROWS) {
    for (let count = 0; count <= 8; count += 1) {
      const all = rows(letters.slice(0, count));
      const what = `${key} ${letters.slice(0, count) || 'with no row'}`;
      const shown = groupRows(group(key, all));
      expect(shown.open.length, `${what}: rows in the open`).toBe(open[count]);
      expect(ids([...shown.open, ...shown.rest]).sort(), `${what}: every row stands in one place`).toEqual(ids(all).sort());
      const word = groupWord(group(key, all), READ_AT);
      if (count > open[count]) expect(numberIn(word?.text), `${what}: the number of the line`).toBe(count - open[count]);
      else expect(word?.kind ?? null, `${what}: a line that opens nothing has no number`).toBe(count === 0 ? 'none' : null);
    }
  }
  expect(ids(groupRows(group('todo', rows('lllnllnn'))).open), 'the due rows, in the order of the list').toEqual(['todo-3', 'todo-6']);
  for (const [key, letters, text] of LINE_WORDS) expect(groupWord(group(key, rows(letters)), READ_AT)?.text ?? null, `${key} ${letters}`).toBe(text);

  // The four samples, with the numbers that the browser tests expect too.
  for (const name of Object.keys(SAMPLES) as SampleName[]) {
    const groups = new Map(SAMPLES[name].groups.map((one): [string, HomeGroup] => [one.key, one]));
    for (const [keys, want] of Object.entries(SHOWN[name].groups)) {
      for (const one of keys.split(' ').map((key) => groups.get(key) as HomeGroup)) {
        const { open, rest } = groupRows(one);
        expect({ open: open.length, word: groupWord(one, SAMPLES[name].read_at)?.text ?? null, rest: rest.length }, `${name}, ${one.key}`).toEqual(want);
      }
    }
  }
});

// ---------------------------------------------------------------- 2

/** Groups that were read last on Wednesday, in Central time. In the second row both times are 24 December in UTC. The last field is the time of the read. */
const OTHER_DAY: [string, string, string][] = [
  ['2026-12-23T22:31:00.000Z', 'not checked since Wed 16:31', READ_AT], ['2026-12-24T05:31:00.000Z', 'not checked since Wed 23:31', '2026-12-24T07:30:00.000Z'],
];

test('2 "none" stands only on a group that was read whole and is empty', () => {
  // Breaks when an empty list is enough for "none", when a failed group shows a count, when its time is the one of UTC, or when a time of yesterday reads as one of today.
  const one = { question: 'q', merge: 'm', todo: 'l', stall: 'g', old: 'o' };
  for (const key of KEYS) {
    const word = (of: HomeGroup) => groupWord(of, READ_AT);
    expect(word(group(key, [])), `${key}: read whole and empty`).toEqual({ kind: 'none', text: 'none' });
    expect(word(group(key, [], { state: 'part' })), `${key}: read in part and empty`).toEqual({ kind: 'part', text: 'not everything was read' });
    expect(word(unread(key, AT_1631)), `${key}: not read since 16:31`).toEqual({ kind: 'not_checked', text: 'not checked since 16:31' });
    expect(word(unread(key, null)), `${key}: never read`).toEqual({ kind: 'not_checked', text: 'not checked yet' });
    for (const [lastOk, text, readAt] of OTHER_DAY) expect(groupWord(unread(key, lastOk), readAt), `${key}: read on another day`).toEqual({ kind: 'not_checked', text });
    for (const state of ['ok', 'part'] as const) {
      const full = word(group(key, rows(one[key].repeat(3)), { state }));
      expect(full?.kind, `${key}: three rows, ${state}`).not.toBe('none');
      expect(full?.text ?? '', `${key}: three rows, ${state}`).not.toMatch(/\bnone\b/i);
    }
  }
});

// ---------------------------------------------------------------- 3

const SECOND = 1 / 60;
const HOUR = 60;
const DAY = 24 * HOUR;
/** Minutes before the read, and the words. Each border has the last moment before it and the first one after it. */
const AGES: [number, string][] = [
  [0, 'just now'], [59 * SECOND, 'just now'], [1, '1 min'], [2 - SECOND, '1 min'], [20, '20 min'], [HOUR - SECOND, '59 min'], [HOUR, '1 h'], [2 * HOUR - SECOND, '1 h'],
  [3 * HOUR, '3 h'], [DAY - SECOND, '23 h'], [DAY, '1 day'], [2 * DAY - SECOND, '1 day'], [2 * DAY, '2 days'], [46 * DAY, '46 days'],
  // The clocks of two programs are not equal: a start just after the read is no age below zero.
  [-1, 'just now'],
];

test('2b an old list gives its time in place of "none", and calls no item gone', () => {
  // Breaks when the page takes the empty list of some minutes ago for "nothing waits now".
  expect(groupWord(group('merge', [], { state: 'part', whole_then: true }), READ_AT, true)).toEqual({ kind: 'part', text: 'read at 20:00' });
  expect(groupWord(group('merge', [], { state: 'part' }), READ_AT, true), 'a source was missing in the old list too').toEqual({ kind: 'part', text: 'not everything was read, read at 20:00' });
  expect(groupWord(group('merge', [], { state: 'part' }), READ_AT, false)?.text).toBe('not everything was read');
  expect(groupWord(unread('merge', null), READ_AT, true)?.text, 'what was not read stays not read').toBe('not checked yet');
  for (const source of [null, 'Lane marks']) {
    expect(goneText([], source, true)).toBe('Not in the list now, and not everything was read. It can still wait.');
    expect(goneText([], source, false)).toBe('This is gone. It was answered or it moved.');
  }
});

test('3 an age has the right words at each border, and "at least" when the start is not known', () => {
  // Breaks when an age is rounded up, when a border moves, or when the clock of the computer stands in for the time of the read.
  for (const [minutes, text] of AGES) expect(ageText(ago(READ_AT, minutes), false, READ_AT), `${minutes} minutes`).toBe(text);
  for (const [minutes, text] of [[20, 'at least 20 min'], [3 * HOUR, 'at least 3 h'], [2 * DAY, 'at least 2 days']] as const) {
    expect(ageText(ago(READ_AT, minutes), true, READ_AT), `at least ${minutes} minutes`).toBe(text);
  }
  expect([ageText(null, false, READ_AT), ageText(null, true, READ_AT)], 'no start is known').toEqual([null, null]);
});

// ---------------------------------------------------------------- 4

const SECTION_ADDRESSES: Record<HomeSectionKey, string> = {
  lanes: '/?view=board', sessions: '/?view=sessions', pulls: '/?view=overview', seat: '/?view=seat', projects: '/progress', spend: '/?view=spend', clock: '/?view=board',
};
const GOOD_REFS: [HomeSectionKey, string, string][] = [
  ['lanes', 'made-up-board/chart-colors', '/?view=board&project=made-up-board'],
  ['sessions', 'aaaa1111', '/?view=sessions&session=aaaa1111'],
];
const BAD_REFS: [HomeSectionKey, string[]][] = [
  ['pulls', ['990001abc', '12a', '1e5', '0x10', '-5', '990001/files', '../../settings', '//example.invalid/1', 'javascript:alert(1)', '990001?x=1', '990001#x']],
  ['sessions', ['aaaa111', 'aaaa11112', 'zzzz1111', 'aaaa1111&view=seat', '../aaaa1', 'aaaa1111-0000-4000-8000-000000000000', 'javascript:alert(1)', 'C:/x/y.json']],
  ['lanes', ['made-up-board', 'made-up-board/a/b', '../../settings', '//example.invalid/x', '/etc/hosts', 'javascript:alert(1)/x', 'made-up-board&x=1/lane', 'made up board/lane', 'C:/x']],
];
/** Ids as the list writes them, and one that wants to be more than an id. */
const ITEM_IDS = ['ask:aaaa1111:made-up-1', 'lane:made-up-board/chart-colors', 'land:990001', 'typed:1f2e3d4c:2', 'a&item=b#c?d=e+f %41"><i>'];

test('4 each address of the table is right, and a ref of a wrong form has no address', () => {
  // Breaks when an address is built from any text, when a wrong ref falls back to some page, or when an id goes into the address as it is.
  const opens = (section: HomeSectionKey, ref: string | null) => itemAddress({ opens: { section, ref } });
  for (const [key, href] of Object.entries(SECTION_ADDRESSES) as [HomeSectionKey, string][]) {
    expect(sectionAddress(key), `the section ${key}`).toEqual({ href, external: false });
    expect(opens(key, null), `an item of ${key} with no ref leads to its section`).toEqual({ href, external: false });
  }
  for (const [section, ref, href] of GOOD_REFS) expect(opens(section, ref), `${section} ${ref}`).toEqual({ href, external: false });
  // The case of the letters in the name of the repo is free on GitHub.
  const pull = opens('pulls', '990001');
  expect({ href: pull?.href.toLowerCase(), external: pull?.external }).toEqual({ href: 'https://github.com/rev4nchist/continuous-claude-v3/pull/990001', external: true });

  expect(itemAddress({ opens: null }), 'an item that opens nothing').toBeNull();
  for (const [section, refs] of BAD_REFS) for (const ref of refs) expect(opens(section, ref), `${section} "${ref}"`).toBeNull();

  for (const id of ITEM_IDS) {
    const address = new URL(openItemAddress(id), 'http://app.invalid');
    expect([address.origin, address.pathname, address.hash, [...address.searchParams]], id).toEqual(['http://app.invalid', '/home', '', [['item', id]]]);
  }
});
