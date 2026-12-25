import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { register } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { buildHome } from '../src/lib/home-items';
import { sessionWaits, toDialogs } from '../src/lib/home-sessions';
import type { HomeFacts, HomeRead, HomeSources, HomeTyped, HomeView, TapAnswer } from '../src/lib/home-types';
import { parseStepFields } from '../src/lib/open-question';
import { maskString } from '../src/lib/listed-id-mask';
import { buildWaitingList, textHash } from '../src/lib/waiting-list';
import { readAnswers } from '../src/server/sources/tap-log';
import { IDS, SHA } from './listed-id-fixtures';

/**
 * Card app-home-page, step 3: the corrections of the list behind the Home page (section 3 of the build contract). PURE: no server, no database.
 *
 * Ways it can fail. The number is the point of section 3; home-items.spec.ts and home-parts.spec.ts hold the rules of step 2.
 *   1 an answer closes a row while nobody knows if the question was asked again
 *   2 a dialog with four questions reads as one question, or a value that is no number of questions goes into the sentence
 *   3 a line of a section takes a partial read for a whole one: "none open", "nothing planned", "0 ..." or a number with no "at least"
 *   4 the rows of the seat vanish at the start of a new day; or they come back as rows of today, stand twice, or stay after their answer
 *   5 a handle that looks like a listed number by chance takes a part of the name of its session away
 *   6 the line Sessions says "quiet", with no word of when or of how that differs from "live"
 */

const NOW = Date.parse('2026-12-24T22:54:00.000Z'); // 16:54 Central, a Thursday
const MIN = 60_000;
const HOUR = 60 * MIN;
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
  nowMs: NOW, feedRepo: REPO, asks: ok([]), dialogs: ok([]), laneAsks: ok([]), typed: ok([]), olderTyped: null, finish: ok([]), pulls: ok([]), taps: ok([]), reminders: ok([]), stalls: ok([]),
  silent: [], facts: { ...FACTS, ...facts }, ...patch,
}, mask);

const typedRow = (patch: Partial<HomeTyped>): HomeTyped => ({ id: 'todo:x', text: 'Look at it.', recommend: null, kind: null, when: null, condition: null, untilMs: null, ...patch });
const pull = (pr: number, ready = true) => ({ pr, head: HEAD, draft: false, ready, lane: null, branch: `card/${pr}` });
const placeOf = (view: HomeView, id: string): string => view.groups.find((group) => group.items.some((item) => item.id === id))?.key ?? 'gone';
const sectionsOf = (view: HomeView) => Object.fromEntries(view.sections.map((section) => [section.key, section]));
const statesOf = (view: HomeView) => Object.fromEntries(view.groups.map(({ key, state }) => [key, state]));

/** `server-only` exists only in a Next server build. Here it is an empty module, so that the real readers load in plain Node. */
const withServerFiles = (): void => {
  register(`data:text/javascript,${encodeURIComponent("export const resolve = (name, context, next) => (name === 'server-only' ? { url: 'data:text/javascript,', shortCircuit: true } : next(name, context));")}`);
};
/** Runs with other environment values, and puts the old ones back. */
async function withEnv<T>(names: Record<string, string>, run: () => Promise<T>): Promise<T> {
  const kept = Object.keys(names).map((name) => [name, process.env[name]] as const);
  Object.assign(process.env, names);
  try {
    return await run();
  } finally {
    for (const [name, value] of kept) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
}
/** An own folder for one test. It goes away after it. */
async function withDir<T>(run: (dir: string) => T | Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'agentic-os-fixes-'));
  try {
    return await run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('1 with a store that cannot be read no answer closes a row, and the groups say that a part is missing', async () => {
  // Breaks when readAnswers gives the rows of the log although the store of the open questions was not read: the question can stand open again.
  const line = (step: string, pr: number) => JSON.stringify({ v: 1, kind: 'tap', at: new Date(NOW - HOUR).toISOString(), step, repo: 'Rev4nchist/Continuous-Claude-v3', pr, head: HEAD, label: 'Keep open' });
  const homeWith = ({ rows, partial }: { rows: TapAnswer[]; partial: boolean }) =>
    home({ pulls: ok([pull(17), pull(18, false)]), typed: ok([typedRow({ id: 'review:18', kind: 'question' })]), taps: ok(rows, { partial }) });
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
  expect(sectionsOf(home({ pulls: ok([pull(17)]) }, nothing)).pulls).toMatchObject({ line: '1 ready to merge', more: [NOT_WHOLE] });

  // Control: a whole read names a zero.
  const whole = sectionsOf(home({}, { pulls: ok({ open: 0, landedToday: 0 }), clock: ok([]), lanes: ok({ boards: 1, inProgress: 0, next: 0, blocked: 0, later: 1 }) }));
  expect([whole.pulls, whole.clock, whole.lanes].map(({ line, more }) => [line, more])).toEqual([['none open', ['0 landed today']], ['nothing planned', []], ['0 in progress', ['0 next', '0 blocked', '1 later']]]);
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
  const olderTyped = { day: '2026-12-24', rows: [typedRow({ id: 'todo:x', kind: 'todo', when: 'now' }), typedRow({ id: 'pick-day', text: 'Pick a day', kind: 'question', recommend: 'Friday' })] };
  const view = home({ typed: UNREAD, olderTyped });
  expect(view.groups.flatMap(({ items }) => items).map(({ id, kind, sentence, recommend, section }) => [id, kind, sentence, recommend, section])).toEqual([
    ['todo:x', 'old', 'Look at it.', null, 'seat'], ['pick-day', 'old', 'Pick a day', 'Friday', 'seat'],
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
  const rows = [typedRow({ id: 'review:18', kind: 'question' }), typedRow({ id: 'land:17', text: 'Land the chart card', recommend: 'Land it' })];
  const answer: TapAnswer = { step: 'review', repo: REPO, pr: 18, head: HEAD, label: 'Free review', atMs: NOW - HOUR };
  const view = home({ typed: UNREAD, olderTyped: { day: '2026-12-24', rows }, pulls: ok([pull(17), pull(18, false)]), taps: ok([answer]) });
  expect(view.groups.flatMap(({ items }) => items).map(({ id, kind, detail, recommend }) => [id, kind, detail, recommend])).toEqual([
    // The words of yesterday stay with their day. They are no recommendation for the pull request of today.
    ['land:17', 'merge', 'The list of 24 December: Land the chart card (recommended: Land it)', null],
  ]);
  expect(placeOf(home({ typed: UNREAD, olderTyped: { day: '2026-12-24', rows }, pulls: ok([pull(18, false)]) }), 'review:18'), 'control: no answer').toBe('old');
});

/** The answer of the server, with files in an own folder. No database answers here, so the lanes and the sessions are not looked up. */
async function serverHome(files: Record<string, unknown>): Promise<HomeView> {
  withServerFiles();
  return withDir((dir) => {
    for (const name of ['state', 'names', 'dash', 'pages', 'taps']) mkdirSync(join(dir, name));
    for (const [name, value] of Object.entries(files)) writeFileSync(join(dir, name), JSON.stringify(value));
    return withEnv({
      AGENTIC_OS_DATABASE_URL: 'postgresql://nobody@127.0.0.1:1/none', AGENTIC_OS_STATE_DIR: join(dir, 'state'), AGENTIC_OS_IDENTITY_DIR: join(dir, 'names'),
      AGENTIC_OS_LANE_DASH_DIR: join(dir, 'dash'), AGENTIC_OS_PAGES_DIR: join(dir, 'pages'), AGENTIC_OS_DECISIONS_FILE: join(dir, 'taps', 'store.json'),
    }, async () => (await import('../src/server/queries/home')).getHomeView(NOW, { ok: true, ids: IDS }));
  });
}

test('4d the server gives the list of the seat from an earlier day', async () => {
  // Breaks when home.ts does not hand the older rows on.
  test.setTimeout(60_000);
  const view = await serverHome({ 'pages/facts.json': FACTS_DAY, 'pages/today-notes.json': { day: '2026-12-24', open_taps: OLD_TAPS } });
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

test('6 the line Sessions says in plain words which sessions went quiet', () => {
  // Breaks when the word "quiet" stands alone again, with no day and no hint that these sessions come on top of the live ones.
  expect(sectionsOf(home()).sessions).toMatchObject({ line: '9 live', more: ['5 working', '6 more went quiet today'] });
});
