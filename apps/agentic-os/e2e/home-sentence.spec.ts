import { expect, test } from '@playwright/test';

import { homeSentence } from '../src/lib/home-sentence';
import type { HomeGroup, HomeGroupKey, HomeItem } from '../src/lib/home-types';

/**
 * Card app-home-page, step 2: the one sentence of Home. PURE: no server, no database, no clock.
 *
 * Written from section 6 (lines 2 and 3) and section 10 of the build contract, before the code. Test 3 never holds a second copy of the rule: `faults`
 * names what is wrong with a sentence, and it must find the fault of six broken sentences that stand in this file before it may judge the real ones.
 *
 * Ways the sentence can be wrong:
 *   2 the questions were not read, a pull request is ready, and the sentence names only one of the two
 *   3 any mix of counts, failed groups and partial reads gives a wrong number, a lost group, a false "nothing waits" or a wrong verb
 *
 * What the contract leaves open, and the reading taken here: a number is written in digits; each number has its own verb ("2 questions and 1 pull request
 * wait" does not pass); all that was not read is one part of the three; the words that name a group are the ones of NAMES.
 */

/** Thursday 01:30 in Central time. The times below stand on both sides of midnight there, and all on 24 December in UTC. */
const NOW = Date.parse('2026-12-24T07:30:00.000Z');
/** The last good read of each group, and how the sentence must write it. */
const LAST: Record<HomeGroupKey, { iso: string; words: string }> = {
  question: { iso: '2026-12-24T05:31:00.000Z', words: 'Wed 23:31' },
  merge: { iso: '2026-12-24T07:05:00.000Z', words: '01:05' },
  todo: { iso: '2026-12-24T04:47:00.000Z', words: 'Wed 22:47' },
  stall: { iso: '2026-12-24T07:12:00.000Z', words: '01:12' },
  old: { iso: '2026-12-24T06:20:00.000Z', words: '00:20' },
};
const NAMES: Record<HomeGroupKey, RegExp> = {
  question: /question/i, merge: /pull request|merge/i, todo: /to-?\s?do/i, stall: /stall|stuck|stands? still/i, old: /\bold(?:er)?\b/i,
};

// ---------------------------------------------------------------- the groups

const item = (kind: HomeGroupKey, n: number, patch: Partial<HomeItem> = {}): HomeItem => ({
  id: `${kind}-${n}`, kind, section: 'lanes', project: null, sentence: `Row ${n}`, typed: false, since: null, since_at_least: false, certainty: 'sure', detail: null,
  recommend: null, answer_in: null, when: null, condition: null, source: 'made up', source_at: null, opens: null, ...patch,
});
const items = (kind: HomeGroupKey, count: number, patch: Partial<HomeItem> = {}) => Array.from({ length: count }, (_, n) => item(kind, n, patch));

const read = (key: HomeGroupKey, list: HomeItem[] = [], state: 'ok' | 'part' = 'ok'): HomeGroup =>
  ({ key, state, last_ok: '2026-12-24T07:30:00.000Z', count: list.length, items: list });
const unread = (key: HomeGroupKey, last_ok: string | null = LAST[key].iso): HomeGroup => ({ key, state: 'failed', last_ok, count: null, items: [] });

/** Five groups, all read and empty. Give only the ones that the test is about. */
const five = (patch: Partial<Record<HomeGroupKey, HomeGroup>> = {}): HomeGroup[] =>
  [patch.question ?? read('question'), patch.merge ?? read('merge'), patch.todo ?? read('todo'), patch.stall ?? read('stall'), patch.old ?? read('old')];

const NOW_TODO = { when: 'now' } as const;
const LATER_TODO = { when: 'later' } as const;

// ---------------------------------------------------------------- what is wrong with a sentence

const STAMP = String.raw`(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) )?\d{2}:\d{2}`;
const itemsOf = (groups: HomeGroup[], key: HomeGroupKey): HomeItem[] => groups.find((g) => g.key === key)?.items ?? [];

/** How many rows of each group wait now. */
const dueOf = (groups: HomeGroup[]) => ({
  question: itemsOf(groups, 'question').length,
  merge: itemsOf(groups, 'merge').length,
  todo: itemsOf(groups, 'todo').filter((i) => i.when === 'now').length,
  stall: itemsOf(groups, 'stall').filter((i) => i.certainty === 'sure').length,
});

/** Each number of the sentence that is no time, with its words up to the next number, mark or "and". */
function countsIn(text: string): { n: number; words: string }[] {
  const plain = text.replace(new RegExp(STAMP, 'g'), '');
  return [...plain.matchAll(/(\d+)((?:(?!\band\b)[^\d.,;:])*)/g)].map((m) => ({ n: Number(m[1]), words: m[2] }));
}

function unreadFaults(text: string, groups: HomeGroup[]): string[] {
  const failed = groups.filter((g) => g.state === 'failed');
  const wrong = failed.flatMap((g) => {
    const at = text.search(NAMES[g.key]);
    if (at < 0) return [`${g.key} was not read and is not named`];
    const told = new RegExp(`${STAMP}|\\byet\\b`).exec(text.slice(at))?.[0];
    return told === (g.last_ok === null ? 'yet' : LAST[g.key].words) ? [] : [`${g.key} has the wrong time`];
  });
  const never = failed.some((g) => g.last_ok === null) && !text.includes('have not been checked yet');
  return never ? [...wrong, 'a group that never was read has other words'] : wrong;
}

function countFaults(text: string, groups: HomeGroup[]): string[] {
  const due = dueOf(groups);
  const waiting = Object.values(due).filter((n) => n > 0);
  const failed = groups.filter((g) => g.state === 'failed').length;
  const counts = countsIn(text);
  const left = [...waiting];
  const out: string[] = [];
  for (const { n } of counts) if (left.includes(n)) left.splice(left.indexOf(n), 1); else out.push('a number is wrong');
  if (due.question > 0 && !(counts[0]?.n === due.question && NAMES.question.test(counts[0].words))) out.push('the questions do not come first');
  if (counts.length + Math.min(failed, 1) > 3) out.push('more than three parts');
  if (waiting.length + failed <= 3 && counts.length < waiting.length) out.push('a count fell away with room for it');
  return out;
}

function wordFaults(text: string, groups: HomeGroup[]): string[] {
  const questions = groups.find((g) => g.key === 'question');
  const atLeast = questions?.state === 'part' && questions.items.length > 0;
  const said = text.match(/at least/gi)?.length ?? 0;
  const right = atLeast ? said === 1 && new RegExp(`at least ${questions.items.length}\\b`, 'i').test(text) : said === 0;
  const verbs = countsIn(text).filter(({ n, words }) => (n === 1
    ? /\b(?:wait|are|need|have|stand)\b|^ (?:questions|pull requests)\b/.test(words)
    : /\b(?:waits|is|needs|has|stands)\b|^ (?:question|pull request)\b/.test(words)));
  return [...(right ? [] : ['"at least" is wrong']), ...(verbs.length > 0 ? ['one and more have the wrong verb'] : []), ...(/null|undefined|NaN/.test(text) ? ['a value has no words'] : [])];
}

function nothingFaults(text: string, groups: HomeGroup[], allRead: boolean): string[] {
  const quiet = allRead && groups.every((g) => g.state === 'ok') && Object.values(dueOf(groups)).every((n) => n === 0);
  if (!quiet) return text.trim() === '' || /nothing waits/i.test(text) ? ['"nothing waits" is not proven'] : [];
  const words = itemsOf(groups, 'todo').length === 0 ? 'Nothing waits for you.' : 'Nothing waits for you now.';
  return text === words ? [] : ['nothing waits, and the sentence does not say so'];
}

const faults = (text: string, groups: HomeGroup[], allRead: boolean): string[] =>
  [...nothingFaults(text, groups, allRead), ...unreadFaults(text, groups), ...countFaults(text, groups), ...wordFaults(text, groups)];

// ---------------------------------------------------------------- the tests

test('2 the questions were not read and a pull request is ready: the sentence names both', () => {
  // Breaks when the first fact ends the sentence: a failed group that returns early, or a count that hides what was not read.
  const groups = five({ question: unread('question'), merge: read('merge', items('merge', 1)) });
  const text = homeSentence(groups, false, NOW);
  expect(text).toMatch(NAMES.question);
  expect(text).toContain('Wed 23:31');
  expect(text).toMatch(/\b1 pull request\b/);
  expect(faults(text, groups, false)).toEqual([]);
});

/** Sentences written by hand. The check must pass the good ones, and find exactly the one fault of each broken one. */
const GOOD: [string, HomeGroup[], boolean][] = [
  ['3 questions wait for you, 4 pull requests are ready to merge. Stalls have not been checked yet.',
    five({ question: read('question', items('question', 3)), merge: read('merge', items('merge', 4)), stall: unread('stall', null) }), false],
  ['At least 1 question waits for you. Pull requests have not been checked since 01:05.', five({ question: read('question', items('question', 1), 'part'), merge: unread('merge') }), false],
  ['Nothing waits for you now.', five({ todo: read('todo', items('todo', 2, LATER_TODO)) }), true],
];
const BROKEN: [string, HomeGroup[], string][] = [
  ['Nothing waits for you. Stalls have not been checked since 01:12.', five({ stall: unread('stall') }), '"nothing waits" is not proven'],
  ['3 questions wait for you, 4 pull requests are ready to merge.',
    five({ question: read('question', items('question', 3)), merge: read('merge', items('merge', 4)), todo: read('todo', items('todo', 5, NOW_TODO)), stall: unread('stall') }),
    'stall was not read and is not named'],
  ['3 questions wait for you.', five({ question: read('question', items('question', 3), 'part') }), '"at least" is wrong'],
  ['4 pull requests are ready to merge, 3 questions wait for you.',
    five({ question: read('question', items('question', 3)), merge: read('merge', items('merge', 4)) }), 'the questions do not come first'],
  ['1 question wait for you.', five({ question: read('question', items('question', 1)) }), 'one and more have the wrong verb'],
  ['Questions have not been checked since 23:31.', five({ question: unread('question') }), 'question has the wrong time'],
];

/** Every state of one group that the sentence must tell apart. The counts of the groups differ, so a number names its group. */
const STATES: Record<HomeGroupKey, HomeGroup[]> = {
  question: [
    read('question'), read('question', items('question', 1)), read('question', items('question', 3)), read('question', [], 'part'),
    read('question', items('question', 1), 'part'), read('question', items('question', 3), 'part'), unread('question'), unread('question', null),
  ],
  merge: [
    read('merge'), read('merge', items('merge', 1)), read('merge', items('merge', 4)), read('merge', [], 'part'), read('merge', items('merge', 4), 'part'), unread('merge'), unread('merge', null),
  ],
  todo: [
    read('todo'), read('todo', items('todo', 2, LATER_TODO)), read('todo', items('todo', 1, NOW_TODO)), read('todo', [...items('todo', 5, NOW_TODO), item('todo', 9, LATER_TODO)]),
    read('todo', items('todo', 5, NOW_TODO), 'part'), unread('todo'), unread('todo', null),
  ],
  stall: [
    read('stall'), read('stall', items('stall', 1, { certainty: 'guessed' })), read('stall', items('stall', 1)),
    read('stall', [...items('stall', 6), item('stall', 9, { certainty: 'guessed' })]), unread('stall'), unread('stall', null),
  ],
  old: [read('old'), read('old', items('old', 2)), read('old', items('old', 2), 'part'), unread('old'), unread('old', null)],
};

/** All mixes. `allRead` is true only when every group is ok, and a mix of ok groups comes a second time with false: a source that gives no group failed. */
function mixes(): { groups: HomeGroup[]; allRead: boolean }[] {
  const all = STATES.question.flatMap((q) => STATES.merge.flatMap((m) => STATES.todo.flatMap((t) => STATES.stall.flatMap((s) => STATES.old.map((o) => [q, m, t, s, o])))));
  return all.flatMap((groups) => (groups.every((g) => g.state === 'ok') ? [true, false] : [false]).map((allRead) => ({ groups, allRead })));
}

test('3 every mix of counts, failed groups and partial reads gives a right sentence', () => {
  // First the check itself: a check that finds nothing in a broken sentence proves nothing.
  for (const [text, groups, allRead] of GOOD) expect(faults(text, groups, allRead), text).toEqual([]);
  for (const [text, groups, fault] of BROKEN) expect(faults(text, groups, false), text).toEqual([fault]);

  // Breaks when a rule of the sentence is dropped: the cap of three takes what was not read, a guessed stall or a later to-do is counted, UTC stands for Central time.
  const all = mixes();
  expect(all).toHaveLength(12_048);
  const wrong: string[] = [];
  for (const { groups, allRead } of all) {
    const text = homeSentence(groups, allRead, NOW);
    const found = faults(text, groups, allRead);
    if (found.length > 0) wrong.push(`${groups.map((g) => `${g.key} ${g.state} ${g.count}`).join(', ')} | ${text} | ${found.join('; ')}`);
  }
  expect(wrong.slice(0, 5), `${wrong.length} of ${all.length} sentences are wrong`).toEqual([]);
});
