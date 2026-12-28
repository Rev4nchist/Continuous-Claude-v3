import { expect, test } from '@playwright/test';

import { homeSentence } from '../src/lib/home-sentence';
import type { HomeGroup, HomeGroupKey, HomeItem } from '../src/lib/home-types';

/**
 * Card app-home-page, step 2: the one sentence of Home. PURE: no server, no database, no clock.
 *
 * Written from section 6 (lines 2 and 3) and section 10 of the build contract ("The sentence" and "The words of the sentence", rules 1 to 6), before the
 * code. Test 3 never holds a second copy of the rule: `faults` names what is wrong with a sentence, and it must find the one fault of each broken sentence
 * that stands in this file before it may judge the real ones.
 *
 * Ways the sentence can be wrong:
 *   2 the questions were not read, a pull request is ready, and the sentence names only one of the two
 *   3 any mix of counts, failed groups and partial reads gives a wrong number, a lost group, a false "nothing waits", a wrong opening or wrong words
 *
 * What the rules leave open, so no check asks for it: a question is due and another group was read in part (the sentence may say it or not); four groups with
 * four different times; the verb of a part that follows a pull request; which spaces are fixed ones.
 */

/** Thursday 01:30 in Central time. The two times below stand on both sides of midnight there, and both on 24 December in UTC. */
const NOW = Date.parse('2026-12-24T07:30:00.000Z');
const EVENING = '2026-12-24T05:31:00.000Z';
const NIGHT = '2026-12-24T06:20:00.000Z';
/** How the sentence must write each time. A group that never was read has the word "yet". */
const WRITTEN: Record<string, string> = { [EVENING]: 'Wed 23:31', [NIGHT]: '00:20' };

/** The groups that the sentence can name, with the noun of rule 2, and the whole words for one and for more. */
const NAMED = ['question', 'merge', 'todo', 'stall'] as const;
type Named = (typeof NAMED)[number];
const NOUN: Record<Named, RegExp> = { question: /questions?\b/i, merge: /pull requests?\b/i, todo: /things? to do\b/i, stall: /stalls?\b/i };
/** The name of a group that was not read. The rules give the ones of questions and stalls, so a to-do list may have either word. */
const NAME: Record<Named, RegExp> = { ...NOUN, todo: /(?:things? )?to-?\s?dos?\b/i };
const WORDS: Record<Named, [string, string]> = {
  question: ['question for you', 'questions for you'], merge: ['pull request is ready', 'pull requests are ready'], todo: ['thing to do now', 'things to do now'], stall: ['stall', 'stalls'],
};

// ---------------------------------------------------------------- the groups

const item = (kind: HomeGroupKey, n: number, patch: Partial<HomeItem> = {}): HomeItem => ({
  id: `${kind}-${n}`, kind, section: 'lanes', project: null, words_of: null, sentence: `Row ${n}`, typed: false, since: null, since_at_least: false, certainty: 'sure', detail: null,
  recommend: null, answer_in: null, when: null, condition: null, source: 'made up', source_at: null, opens: null, ...patch,
});
const items = (kind: HomeGroupKey, count: number, patch: Partial<HomeItem> = {}) => Array.from({ length: count }, (_, n) => item(kind, n, patch));

const read = (key: HomeGroupKey, list: HomeItem[] = [], state: 'ok' | 'part' = 'ok'): HomeGroup =>
  ({ key, state, last_ok: '2026-12-24T07:30:00.000Z', count: list.length, items: list });
const unread = (key: HomeGroupKey, last_ok: string | null): HomeGroup => ({ key, state: 'failed', last_ok, count: null, items: [] });

/** Five groups, all read and empty. Give only the ones that the test is about. */
const five = (patch: Partial<Record<HomeGroupKey, HomeGroup>> = {}): HomeGroup[] =>
  [patch.question ?? read('question'), patch.merge ?? read('merge'), patch.todo ?? read('todo'), patch.stall ?? read('stall'), patch.old ?? read('old')];

const NOW_TODO = { when: 'now' } as const;
const LATER_TODO = { when: 'later' } as const;

// ---------------------------------------------------------------- what is wrong with a sentence

const STAMP = String.raw`(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) )?\d{2}:\d{2}`;
const NUMBERS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six'];
/** A fixed space (U+00A0) reads as a space. */
const spaced = (text: string): string => text.replace(/\u00a0/g, ' ');

/** What a right sentence must tell of these groups. */
function factsOf(groups: HomeGroup[], allRead: boolean) {
  const rows = (key: HomeGroupKey): HomeItem[] => groups.find((g) => g.key === key)?.items ?? [];
  const due: Record<Named, number> = {
    question: rows('question').length, merge: rows('merge').length, todo: rows('todo').filter((i) => i.when === 'now').length, stall: rows('stall').filter((i) => i.certainty === 'sure').length,
  };
  const failed = groups.flatMap((g) => (g.state === 'failed' && g.key !== 'old' ? [{ key: g.key, told: g.last_ok === null ? 'yet' : WRITTEN[g.last_ok] }] : []));
  return {
    due, failed, times: new Set(failed.map((f) => f.told)).size, waiting: Object.values(due).filter((n) => n > 0).length, whole: allRead && groups.every((g) => g.state === 'ok'),
    later: rows('todo').length > 0, atLeast: due.question > 0 && groups.some((g) => g.key === 'question' && g.state === 'part'),
  };
}
type Facts = ReturnType<typeof factsOf>;

/** Each number of the sentence that is no time: its value, how it is written, the group that its noun names, and the words around it. */
function countsIn(text: string) {
  const bare = text.replace(new RegExp(STAMP, 'g'), 'then');
  return [...bare.matchAll(new RegExp(String.raw`\b(?:${NUMBERS.join('|')}|\d+)\b`, 'gi'))].map((m) => {
    const after = bare.slice(m.index + m[0].length + 1);
    const digits = /\d/.test(m[0]);
    return { n: digits ? Number(m[0]) : NUMBERS.indexOf(m[0].toLowerCase()), digits, after, before: bare.slice(0, m.index).replace(/at least $/i, ''), key: NAMED.find((k) => after.search(NOUN[k]) === 0) };
  });
}
type Count = ReturnType<typeof countsIn>[number];

/** The parts before the first count: one for each time of a failed group, or one for the opening of rule 3. */
const partsBefore = (text: string, facts: Facts): number => facts.times || Number(facts.due.question === 0 || /not everything was read/i.test(text));

function unreadFaults(text: string, { failed }: Facts): string[] {
  const wrong = failed.flatMap(({ key, told }) => {
    const at = text.search(NAME[key]);
    if (at < 0) return [`${key} was not read and is not named`];
    return new RegExp(`${STAMP}|\\byet\\b`).exec(text.slice(at))?.[0] === told ? [] : [`${key} has the wrong time`];
  });
  const twice = [...new Set(failed.map((f) => f.told))].some((told) => (text.match(new RegExp(`\\b${told}\\b`, 'g')) ?? []).length > 1);
  const never = failed.some((f) => f.told === 'yet') && !text.includes('have not been checked yet');
  return [...wrong, ...(twice ? ['one time stands in two parts'] : []), ...(never ? ['a group that never was read has other words'] : [])];
}

/** Rules 3 to 5: how the sentence starts. */
function openingFaults(text: string, facts: Facts): string[] {
  const { due, failed, waiting, whole, later } = facts;
  if (/\bold(?:er)?\b/i.test(text)) return ['the group old is named'];
  if (whole && waiting === 0) return text === (later ? 'Nothing waits for you now.' : 'Nothing waits for you.') ? [] : ['nothing waits, and the sentence does not say so'];
  if (/nothing waits/i.test(text)) return ['"nothing waits" is not proven'];
  if (failed.length > 0) {
    if (!failed.some(({ key }) => text.search(NAME[key]) === 0)) return ['what was not read does not come first'];
    return waiting > 0 && !text.includes(', but ') ? ['no "but" stands before what is due'] : [];
  }
  if (due.question > 0) return countsIn(text)[0]?.before === '' ? [] : ['the questions do not open the sentence'];
  const opening = whole ? 'No question for you, but ' : `No question found, but not everything was read${waiting > 0 ? ', and ' : ''}`;
  return text.startsWith(opening) ? [] : ['the opening is wrong'];
}

function countFaults(text: string, facts: Facts): string[] {
  const counts = countsIn(text);
  const room = Math.max(1, 3 - partsBefore(text, facts));
  const shown = Math.min(facts.waiting, room);
  return [
    ...(counts.some(({ key, n }) => key === undefined || facts.due[key] !== n) || new Set(counts.map((c) => c.key)).size < counts.length ? ['a number is wrong'] : []),
    ...(facts.due.question > 0 && counts[0]?.key !== 'question' ? ['the questions do not come first'] : []),
    ...(counts.length > shown ? ['more than three parts'] : []), ...(counts.length < shown ? ['a count fell away with room for it'] : []),
  ];
}

/** Rule 2: the words of a count, and "there is" or "there are" before it. The first count after an opening needs one, but a pull request has its own verb. */
function wrongWords({ n, key, before, after }: Count, first: boolean, opened: boolean): boolean {
  if (key === undefined) return false;
  const words = WORDS[key][n === 1 ? 0 : 1];
  const there = /\bthere (is|are) $/.exec(before)?.[1];
  if (!new RegExp(`^${words}\\b`).test(after) || (there !== undefined && there !== (n === 1 ? 'is' : 'are'))) return true;
  return key === 'merge' ? there !== undefined : first && opened && there === undefined;
}

function wordFaults(text: string, facts: Facts): string[] {
  const counts = countsIn(text);
  const opened = facts.failed.length > 0 || facts.due.question === 0;
  const said = text.match(/at least/gi)?.length ?? 0;
  const least = facts.atLeast ? said === 1 && /at least \S+ questions?\b/i.test(text) : said === 0;
  // Rule 1, on the parts and the numbers that the sentence shows.
  const inWords = said === 0 && partsBefore(text, facts) + counts.length <= 2 && counts.every((c) => c.n <= 3);
  return [
    ...(least ? [] : ['"at least" is wrong']), ...(counts.some((c, i) => wrongWords(c, i === 0, opened)) ? ['one and more have the wrong words'] : []),
    ...(counts.some((c) => c.digits === inWords) ? ['words and digits are mixed up'] : []), ...(/null|undefined|NaN/.test(text) ? ['a value has no words'] : []),
  ];
}

function faults(raw: string, groups: HomeGroup[], allRead: boolean): string[] {
  const text = spaced(raw);
  const facts = factsOf(groups, allRead);
  return [...openingFaults(text, facts), ...unreadFaults(text, facts), ...countFaults(text, facts), ...wordFaults(text, facts)];
}

// ---------------------------------------------------------------- the tests

test('2 the questions were not read and a pull request is ready: the sentence names both', () => {
  // Breaks when the first fact ends the sentence: a failed group that returns early, or a count that hides what was not read.
  const groups = five({ question: unread('question', EVENING), merge: read('merge', items('merge', 1)) });
  const text = spaced(homeSentence(groups, false, NOW));
  expect(text).toContain('Questions have not been checked since Wed 23:31, but one pull request is ready');
  expect(faults(text, groups, false)).toEqual([]);
});

const question = (n: number, state: 'ok' | 'part' = 'ok') => read('question', items('question', n), state);
const merge = (n: number, state: 'ok' | 'part' = 'ok') => read('merge', items('merge', n), state);
const todo = (n: number, state: 'ok' | 'part' = 'ok') => read('todo', items('todo', n, NOW_TODO), state);
const stall = (n: number) => read('stall', items('stall', n));

/** Sentences written by hand from the six rules. The check must pass each of them. */
const GOOD: [string, HomeGroup[], boolean][] = [
  ['Three questions for you.', five({ question: question(3) }), true],
  ['Three\u00a0questions for you and one\u00a0pull request is ready.', five({ question: question(3), merge: merge(1) }), true],
  ['At least 3 questions for you.', five({ question: question(3, 'part') }), false],
  ['No question for you, but there are two things to do now.', five({ todo: todo(2) }), true],
  ['No question for you, but there is 1 thing to do now and 6 stalls.', five({ todo: todo(1), stall: stall(6) }), true],
  ['No question found, but not everything was read.', five({ old: unread('old', NIGHT) }), false],
  ['No question found, but not everything was read, and one pull request is ready.', five({ merge: merge(1) }), false],
  ['Questions and stalls have not been checked since Wed 23:31.', five({ question: unread('question', EVENING), stall: unread('stall', EVENING) }), false],
  ['Stalls have not been checked yet, but there are 3 questions for you and 4 pull requests are ready.', five({ question: question(3), merge: merge(4), todo: todo(5), stall: unread('stall', null) }), false],
  ['Pull requests have not been checked since 00:20, but there is at least 1 question for you.', five({ question: question(1, 'part'), merge: unread('merge', NIGHT) }), false],
  // Three times stand before it, and one count still shows.
  ['Questions have not been checked since Wed 23:31, pull requests have not been checked since 00:20, things to do have not been checked yet, but there is 1 stall.',
    five({ question: unread('question', EVENING), merge: unread('merge', NIGHT), todo: unread('todo', null), stall: stall(1) }), false],
  ['Nothing waits for you now.', five({ todo: read('todo', items('todo', 2, LATER_TODO)) }), true],
];
/** Each of these has one fault, and the check must find that one and no other. */
const BROKEN: [string, HomeGroup[], boolean, string][] = [
  ['Stalls have not been checked since 00:20. Nothing waits for you.', five({ stall: unread('stall', NIGHT) }), false, '"nothing waits" is not proven'],
  ['Questions have not been checked since Wed 23:31, but 4 pull requests are ready.',
    five({ question: unread('question', EVENING), merge: merge(4), stall: unread('stall', NIGHT) }), false, 'stall was not read and is not named'],
  ['Questions have not been checked since 23:31.', five({ question: unread('question', EVENING) }), false, 'question has the wrong time'],
  ['Questions have not been checked since 00:20, stalls have not been checked since 00:20.',
    five({ question: unread('question', NIGHT), stall: unread('stall', NIGHT) }), false, 'one time stands in two parts'],
  ['No question found, but not everything was read. The old list is missing.', five({ old: unread('old', NIGHT) }), false, 'the group old is named'],
  ['No question for you, but one pull request is ready.', five({ merge: merge(1) }), false, 'the opening is wrong'],
  ['Three questions for you.', five({ question: question(3, 'part') }), false, '"at least" is wrong'],
  ['Two questions for you.', five({ question: question(3) }), true, 'a number is wrong'],
  ['One pull request is ready and three questions for you.', five({ question: question(3), merge: merge(1) }), true, 'the questions do not come first'],
  ['Three questions for you and one pull request is ready.', five({ question: question(3), merge: merge(1), todo: todo(1) }), true, 'a count fell away with room for it'],
  ['No question for you, but 4 pull requests are ready, there are 5 things to do now and 6 stalls.', five({ merge: merge(4), todo: todo(5), stall: stall(6) }), true, 'more than three parts'],
  ['No question for you, but there is two things to do now.', five({ todo: todo(2) }), true, 'one and more have the wrong words'],
  ['No question for you, but one pull requests are ready.', five({ merge: merge(1) }), true, 'one and more have the wrong words'],
  ['3 questions for you.', five({ question: question(3) }), true, 'words and digits are mixed up'],
  ['No question for you, but there are six stalls.', five({ stall: stall(6) }), true, 'words and digits are mixed up'],
];

/** A failed group: read in the evening, read after midnight, or never. Two groups can have the same time, and then they share one part. */
const FAILED = (key: HomeGroupKey): HomeGroup[] => [EVENING, NIGHT, null].map((last_ok) => unread(key, last_ok));
/** Every state of one group that the sentence must tell apart: none, one, a few, and more than three. */
const STATES: Record<HomeGroupKey, HomeGroup[]> = {
  question: [question(0), question(1), question(3), question(4), question(0, 'part'), question(1, 'part'), question(3, 'part'), ...FAILED('question')],
  merge: [merge(0), merge(1), merge(2), merge(4), merge(0, 'part'), merge(2, 'part'), ...FAILED('merge')],
  todo: [todo(0), read('todo', items('todo', 2, LATER_TODO)), todo(1), read('todo', [...items('todo', 5, NOW_TODO), item('todo', 9, LATER_TODO)]), todo(2, 'part'), ...FAILED('todo')],
  stall: [stall(0), read('stall', items('stall', 1, { certainty: 'guessed' })), stall(1), read('stall', [...items('stall', 6), item('stall', 9, { certainty: 'guessed' })]), ...FAILED('stall')],
  old: [read('old'), read('old', items('old', 2)), read('old', items('old', 2), 'part'), unread('old', NIGHT)],
};

/** All mixes. `allRead` is true only when every group is ok, and a mix of ok groups comes a second time with false: a source that gives no group failed. */
function mixes(): { groups: HomeGroup[]; allRead: boolean }[] {
  const all = STATES.question.flatMap((q) => STATES.merge.flatMap((m) => STATES.todo.flatMap((t) => STATES.stall.flatMap((s) => STATES.old.map((o) => [q, m, t, s, o])))));
  return all.flatMap((groups) => (groups.every((g) => g.state === 'ok') ? [true, false] : [false]).map((allRead) => ({ groups, allRead })));
}

test('3 every mix of counts, failed groups and partial reads gives a right sentence', () => {
  // First the check itself: a check that finds nothing in a broken sentence proves nothing.
  for (const [text, groups, allRead] of GOOD) expect(faults(text, groups, allRead), text).toEqual([]);
  for (const [text, groups, allRead, fault] of BROKEN) expect(faults(text, groups, allRead), text).toEqual([fault]);

  // Breaks when a rule of the sentence is dropped: the cap of three takes what was not read, a guessed stall or a later to-do is counted, UTC stands for Central time.
  const all = mixes();
  expect(all).toHaveLength(20_672);
  const wrong: string[] = [];
  for (const { groups, allRead } of all) {
    const text = homeSentence(groups, allRead, NOW);
    const found = faults(text, groups, allRead);
    if (found.length > 0) wrong.push(`${groups.map((g) => `${g.key} ${g.state} ${g.count}`).join(', ')} | ${text} | ${found.join('; ')}`);
  }
  expect(wrong.slice(0, 5), `${wrong.length} of ${all.length} sentences are wrong`).toEqual([]);
});
