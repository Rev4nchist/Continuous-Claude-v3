import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { register } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { buildHome } from '../src/lib/home-items';
import { sessionWaits, toDialogs } from '../src/lib/home-sessions';
import type { HomeFacts, HomeRead, HomeSources, HomeTyped, HomeView, TapAnswer } from '../src/lib/home-types';
import { parseStepFields } from '../src/lib/open-question';
import { readAnswers } from '../src/server/sources/tap-log';

/**
 * Card app-home-page, step 3: the corrections of the list behind the Home page (section 3 of the build contract). PURE: no server, no database.
 *
 * Ways it can fail. The number is the point of section 3; home-items.spec.ts and home-parts.spec.ts hold the rules of step 2.
 *   1 an answer closes a row while nobody knows if the question was asked again
 *   2 a dialog with four questions reads as one question, or a value that is no number of questions goes into the sentence
 *   3 a line of a section takes a partial read for a whole one: "none open", "nothing planned", "0 ..." or a number with no "at least"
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
  nowMs: NOW, feedRepo: REPO, asks: ok([]), dialogs: ok([]), laneAsks: ok([]), typed: ok([]), finish: ok([]), pulls: ok([]), taps: ok([]), reminders: ok([]), stalls: ok([]),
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

test('6 the line Sessions says in plain words which sessions went quiet', () => {
  // Breaks when the word "quiet" stands alone again, with no day and no hint that these sessions come on top of the live ones.
  expect(sectionsOf(home()).sessions).toMatchObject({ line: '9 live', more: ['5 working', '6 more went quiet today'] });
});
