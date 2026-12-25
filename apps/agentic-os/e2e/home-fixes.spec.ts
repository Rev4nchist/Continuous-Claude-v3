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
