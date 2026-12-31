import { HOME_GROUPS, type HomeGroup, type HomeGroupKey, type HomeItem, type HomeSection, type HomeSectionKey, type HomeAnswer } from '../../src/lib/home-types';

/**
 * Card app-home-page, step 3: the four made-up lists of Home, in the form of GET /api/home. Used by home-page.spec.ts (pure) and home-page-view.spec.ts (browser).
 *
 *   now     one question, one pull request, six to-dos for later, two guessed stalls, five old marks
 *   quiet   nothing waits, one old mark
 *   busy    seven questions, and more rows in each group than the page shows
 *   broken  the questions, the sessions and the spend were not read
 *
 * Everything here is invented: the names, the numbers, the session handles and the times. The four sentences use words that the code of the app never writes,
 * so a page that builds its own sentence, or that still shows the list of the server, cannot pass for a page that shows this list.
 *
 * SHOWN holds what the page must show of each list. Every number in it was counted by hand from the contract (section 4), not by code.
 */

export type SampleName = 'now' | 'quiet' | 'busy' | 'broken';

/** Times in Central: 16:54, 09:12 and 14:20 on Thursday 24 December. */
const AT_1654 = '2026-12-24T22:54:00.000Z';
const AT_0912 = '2026-12-24T15:12:00.000Z';
const AT_1420 = '2026-12-24T20:20:00.000Z';
/** 16:31 in Central time: the last good read of what `broken` could not read. */
export const AT_1631 = '2026-12-24T22:31:00.000Z';
const AT_1510 = '2026-12-24T21:10:00.000Z';

const HOUR = 60;
const DAY = 24 * HOUR;
export const ago = (readAt: string, minutes: number): string => new Date(Date.parse(readAt) - minutes * 60_000).toISOString();

// ---------------------------------------------------------------- the makers

export const item = (kind: HomeGroupKey, section: HomeSectionKey, id: string, sentence: string, patch: Partial<HomeItem> = {}): HomeItem => ({
  id, kind, section, project: 'made-up-board', words_of: 'made-up-board', sentence, typed: false, since: null, since_at_least: false, certainty: 'sure', detail: null, recommend: null, answer_in: null,
  when: null, condition: null, source: 'made up', source_at: null, opens: { section, ref: null }, ...patch,
});

/** A group that was read whole, unless the patch says something else. */
export const group = (key: HomeGroupKey, items: HomeItem[], patch: Partial<HomeGroup> = {}): HomeGroup =>
  ({ key, state: 'ok', last_ok: AT_1654, count: items.length, items, ...patch });
/** A group with no source that was read. Null: it was never read. */
export const unread = (key: HomeGroupKey, last_ok: string | null): HomeGroup => group(key, [], { state: 'failed', last_ok, count: null });

const section = (key: HomeSectionKey, at: string, line: string, more: string[] = [], patch: Partial<HomeSection> = {}): HomeSection =>
  ({ key, line, state: 'plain', scope: null, at, more, items: [], ...patch });

/** The same list with other groups. The sections name the items of the new groups, as the server does. */
export function withGroups(view: HomeAnswer, groups: HomeGroup[], patch: Partial<HomeAnswer> = {}): HomeAnswer {
  const next = view.groups.map((old) => groups.find(({ key }) => key === old.key) ?? old);
  const idsOf = (key: HomeSectionKey) => next.flatMap(({ items }) => items).filter((one) => one.section === key).map(({ id }) => id);
  return { ...view, groups: next, sections: view.sections.map((one) => ({ ...one, items: idsOf(one.key) })), ...patch };
}

function list(read_at: string, sentence: string, items: Partial<Record<HomeGroupKey, HomeItem[]>>, sections: HomeSection[]): HomeAnswer {
  const empty: HomeAnswer = {
    read_at, sentence, sections, groups: HOME_GROUPS.map((key) => group(key, [], { last_ok: read_at })), sources: { total: 16, ok: 16 }, problems: [], silent: ['Sessions of the second account'],
    masked_since: '2026-12-24T12:00:00.000Z', reading_again: false, age_ms: 0,
  };
  return withGroups(empty, HOME_GROUPS.map((key) => group(key, items[key] ?? [], { last_ok: read_at })));
}

// ---------------------------------------------------------------- the rows

const CHART = { name: 'Chart builder', handle: 'aaaa1111' };
const NIGHT = { name: 'Night shift', handle: 'bbbb2222' };
const LEAD = { name: 'Lead of the shelf', handle: 'cccc3333' };

const ask = (readAt: string, n: number, sentence: string, minutes: number, answer_in: { name: string; handle: string }, patch: Partial<HomeItem> = {}): HomeItem =>
  item('question', 'sessions', `ask:${answer_in.handle}:made-up-${n}`, sentence, {
    typed: true, since: ago(readAt, minutes), detail: sentence, answer_in, source: 'Open questions', source_at: readAt, opens: { section: 'sessions', ref: answer_in.handle }, ...patch,
  });
const measurements = (readAt: string): HomeItem => ask(readAt, 0, 'May the last measurements run until 21:10?', 20, CHART, {
  detail: 'The quiet time of tonight moved from 18:15 to 21:40. May my last measurements (25 faults) run until 21:10, or do the old times 17:45 and 18:15 stay?',
});

const pull = (readAt: string, pr: number, name: string, minutes: number): HomeItem => item('merge', 'pulls', `land:${pr}`, `${name}: all checks passed`, {
  since: ago(readAt, minutes), detail: 'The full test passed. It lands after your tap in its session.', source: 'Pull requests', source_at: readAt, opens: { section: 'pulls', ref: String(pr) },
});

const todo = (id: string, sentence: string, when: 'now' | 'later', condition: string, recommend: string | null, patch: Partial<HomeItem> = {}): HomeItem =>
  item('todo', 'seat', id, sentence, { typed: true, when, condition, recommend, source: 'The list of the seat', ...patch });
const LATER: HomeItem[] = [
  todo('todo-fan', 'Start the test of the fan', 'later', 'This evening, on the word GO', 'On the word STOP nothing is needed from you.'),
  todo('todo-shelf', 'Clear the old shelf', 'later', 'After the test of the fan', 'Do it in the same visit.'),
  todo('todo-login', 'Log in once for the first measurement', 'later', 'After the shelf', 'Do it in the same visit.'),
  todo('todo-copy', 'Start the copy of the drawings', 'later', 'Another evening', 'Start it only on the word READY.'),
  todo('todo-lamp', 'Change the lamp of the workshop', 'later', 'At the workshop', null),
  todo('todo-radio', 'Turn the radio on again', 'later', 'After the last measurement', 'Use another channel.'),
];

const stall = (readAt: string, id: string, where: HomeSectionKey, sentence: string, minutes: number, patch: Partial<HomeItem> = {}): HomeItem =>
  item('stall', where, `stall:${id}`, sentence, { since: ago(readAt, minutes), certainty: 'guessed', source: 'Stalls', source_at: readAt, ...patch });
const seatStalls = (readAt: string): HomeItem[] => [
  stall(readAt, 'waits-on-seat:paint', 'seat', 'Paint card waits on the seat', 24),
  stall(readAt, 'waits-on-seat:shelf', 'seat', 'Shelf card waits on the seat', 11),
];

const OLD_MARKS: [string, HomeSectionKey, string, number][] = [
  ['lane:made-up-board/garden', 'lanes', 'Garden plan is marked as waiting for you', 46],
  ['lane:made-up-board/prints', 'lanes', 'Approve about 60 prints', 49],
  ['lane:made-up-board/frames', 'lanes', 'Approve one frame for each print', 49],
  ['finish:mu-1', 'projects', 'Trial of the new lamp: marked "not asked"', 23],
  ['finish:mu-2', 'projects', 'Second workshop: marked "not asked"', 23],
];
/** The five marks in turn, each one with its own id. */
const old = (readAt: string, count: number): HomeItem[] => Array.from({ length: count }, (_, n) => {
  const [id, where, sentence, days] = OLD_MARKS[n % OLD_MARKS.length];
  const opens = { section: where, ref: where === 'lanes' ? id.replace('lane:', '') : null };
  return item('old', where, n < OLD_MARKS.length ? id : `${id}:${n}`, sentence, { typed: true, since: ago(readAt, days * DAY), opens, source: where === 'lanes' ? 'Lane marks' : 'Finish Line' });
});

// ---------------------------------------------------------------- now, quiet and broken

const nowSections = (at: string): HomeSection[] => [
  section('lanes', ago(at, 8), '9 in progress', ['3 next', '4 blocked', '138 later'], { scope: '3 boards' }),
  section('sessions', at, '1 question for you', ['9 live', '1 working', '7 went quiet today'], { state: 'question', scope: 'this computer' }),
  section('pulls', ago(at, 9), '1 ready to merge', ['1 open', '2 landed today'], { state: 'merge', scope: 'made-up-app' }),
  section('seat', at, '2 lanes wait on it', ['live, 0 unread', '3 compacts in 24 h'], { state: 'stall' }),
  section('projects', ago(at, 17 * HOUR), '4 have no end set', ['12 projects', '5 done', '2 open'], { scope: 'daily export' }),
  section('spend', at, '33% of the week used', ['resets Fri 23:00']),
  section('clock', at, '22:29, a parked lane comes back', ['22:29 a parked lane', '23:55 the daily export']),
];
const NOW = list(AT_1654, 'One question waits, and one pull request can go in.', {
  question: [measurements(AT_1654)], merge: [pull(AT_1654, 990001, 'Package list card', 7)], todo: LATER, stall: seatStalls(AT_1654), old: old(AT_1654, 5),
}, nowSections(AT_1654));

const QUIET = list(AT_0912, 'All is calm, and nothing asks for you.', { old: old(AT_0912, 1) }, [
  section('lanes', AT_0912, '6 in progress', ['4 next', '2 blocked', '139 later'], { scope: '3 boards' }), section('sessions', AT_0912, '7 live', ['5 working', '2 went quiet today']),
  section('pulls', AT_0912, 'none open', ['2 landed today']), section('seat', AT_0912, 'live, 0 unread', ['0 compacts in 24 h']), section('projects', ago(AT_0912, 9 * HOUR), '2 open', ['12 projects', '5 done']),
  section('spend', AT_0912, '4% of the week used'), section('clock', AT_0912, '12:01, a reminder is due'),
]);

const notRead = (one: HomeSection): HomeSection => {
  if (one.key === 'sessions') return { ...one, line: 'not checked since 16:31', state: 'not_checked', at: AT_1631, more: [] };
  return one.key === 'spend' ? { ...one, line: 'not checked since 15:10', state: 'not_checked', at: AT_1510, more: [] } : one;
};
const BROKEN = withGroups({ ...NOW, sections: NOW.sections.map(notRead) }, [unread('question', AT_1631)], {
  sentence: 'Nobody looked at the questions since 16:31, but one pull request can go in.', sources: { total: 16, ok: 13 },
  problems: [{ name: 'Open questions', text: 'not read since 16:31' }, { name: 'Sessions', text: 'not read since 16:31' }, { name: 'Spend', text: 'not read since 15:10' }],
});

// ---------------------------------------------------------------- busy

const REPORT = 'Should the weekly report wait for the slow server, or send the pages that are ready and mark the missing ones, so that you can read most of it before the first meeting?';
const mark = (lane: string, sentence: string, minutes: number): HomeItem => item('question', 'lanes', `lane:made-up-board/${lane}`, sentence, {
  typed: true, since: ago(AT_1420, minutes), certainty: 'guessed', source: 'Lane marks', opens: { section: 'lanes', ref: `made-up-board/${lane}` },
});
const BUSY = list(AT_1420, '7 questions wait, 3 pull requests can go in, and 2 things are to do.', {
  question: [
    measurements(AT_1420), ask(AT_1420, 1, REPORT, 48, NIGHT, { recommend: 'Send the ready pages.' }), ask(AT_1420, 2, 'May the search card take the next place?', 25, LEAD),
    mark('address', 'Keep the old address for one more week?', 50), ask(AT_1420, 3, 'Which of the two names do you want?', 75, CHART), mark('phone', 'Is the test on your phone fine?', 100),
    ask(AT_1420, 4, 'May the export run at noon?', 125, NIGHT),
  ],
  merge: [pull(AT_1420, 990001, 'Package list card', 7), pull(AT_1420, 990002, 'Search card', HOUR), pull(AT_1420, 990003, 'Menu icons card', 4 * HOUR)],
  todo: [
    todo('todo-word', 'Type the word in the first session', 'now', 'Now, from the phone', 'Do it now.', { since: ago(AT_1420, 6) }),
    todo('todo-restart', 'Restart the reader once', 'now', 'Now, at the computer', null, { since: ago(AT_1420, 31) }), ...LATER,
  ],
  stall: [
    stall(AT_1420, 'ci-failed:990004', 'pulls', 'A check failed on the export card', 52, { certainty: 'sure', opens: { section: 'pulls', ref: '990004' } }),
    stall(AT_1420, 'lease-ran-out:upload', 'lanes', 'Time ran out on the upload card, and a session still holds it', HOUR, { certainty: 'sure' }),
    ...seatStalls(AT_1420), stall(AT_1420, 'start-no-end:report', 'lanes', 'Report card started and has no end', 30), stall(AT_1420, 'start-no-end:menu', 'lanes', 'Menu card started and has no end', 39),
    stall(AT_1420, 'start-no-end:phone', 'lanes', 'Phone card started and has no end', 48), stall(AT_1420, 'start-no-end:index', 'lanes', 'Index card started and has no end', 57),
  ],
  old: old(AT_1420, 14),
}, [
  section('lanes', ago(AT_1420, 8), '2 questions for you', ['15 in progress', '9 next', '11 blocked', '138 later'], { state: 'question', scope: '3 boards' }),
  section('sessions', AT_1420, '5 questions for you', ['14 live', '6 working', '2 went quiet today'], { state: 'question' }),
  section('pulls', ago(AT_1420, 9), '3 ready to merge, 1 failed', ['6 open', '9 landed today'], { state: 'merge', scope: 'made-up-app' }),
  section('seat', AT_1420, '2 lanes wait on it', ['live, 11 unread', '6 compacts in 24 h'], { state: 'stall' }),
  section('projects', ago(AT_1420, 14 * HOUR), '4 have no end set', ['12 projects'], { scope: 'daily export' }),
  section('spend', AT_1420, '86% of the week used', ['over the 80% line', 'resets Fri 23:00'], { state: 'stall' }), section('clock', AT_1420, '14:30, a reminder is due'),
]);

export const SAMPLES: Record<SampleName, HomeAnswer> = { now: NOW, quiet: QUIET, busy: BUSY, broken: BROKEN };

// ---------------------------------------------------------------- what the page must show, counted by hand

export type Shown = {
  /** Under the sentence: rows in the open, and rows behind "More questions". */
  questions: { open: number; rest: number };
  /** By the `data-group` of the line, in the order of the page. `word`: the words at the right, null when every row stands in the open. `rest`: the rows that the line opens. */
  groups: Record<string, { open: number; word: string | null; rest: number }>;
  /** Rows of the section that are no old marks: two at most show, the others are a number. Then the old marks. A section with no item is left out. */
  sections: Partial<Record<HomeSectionKey, { open: number; others: number; old: number }>>;
};

const NOW_GROUPS: Shown['groups'] = {
  merge: { open: 1, word: null, rest: 0 }, todo: { open: 0, word: '6 later', rest: 6 }, stall: { open: 0, word: '2 guessed', rest: 2 }, old: { open: 0, word: '5 marks', rest: 5 },
};
export const SHOWN: Record<SampleName, Shown> = {
  now: {
    questions: { open: 1, rest: 0 }, groups: NOW_GROUPS,
    sections: { lanes: { open: 0, others: 0, old: 3 }, sessions: { open: 1, others: 0, old: 0 }, pulls: { open: 1, others: 0, old: 0 }, seat: { open: 2, others: 6, old: 0 }, projects: { open: 0, others: 0, old: 2 } },
  },
  quiet: {
    questions: { open: 0, rest: 0 }, groups: { 'merge todo stall': { open: 0, word: 'none', rest: 0 }, old: { open: 0, word: '1 mark', rest: 1 } },
    sections: { lanes: { open: 0, others: 0, old: 1 } },
  },
  busy: {
    questions: { open: 2, rest: 5 },
    groups: { merge: { open: 2, word: '1 more', rest: 1 }, todo: { open: 2, word: '6 later', rest: 6 }, stall: { open: 2, word: '6 guessed', rest: 6 }, old: { open: 0, word: '14 marks', rest: 14 } },
    sections: { lanes: { open: 2, others: 5, old: 9 }, sessions: { open: 2, others: 3, old: 0 }, pulls: { open: 2, others: 2, old: 0 }, seat: { open: 2, others: 8, old: 0 }, projects: { open: 0, others: 0, old: 5 } },
  },
  broken: {
    questions: { open: 0, rest: 0 }, groups: NOW_GROUPS,
    sections: { lanes: { open: 0, others: 0, old: 3 }, pulls: { open: 1, others: 0, old: 0 }, seat: { open: 2, others: 6, old: 0 }, projects: { open: 0, others: 0, old: 2 } },
  },
};
