import { expect, test } from '@playwright/test';

import type { HomeItem, HomeView } from '../src/lib/home-types';

/**
 * Card app-home-page, test 8 on a database: the lanes that wait for Dave, on all boards, with the time of the mark, read through GET /api/home.
 * The pure half (askSince, and the limit of 7 days) stands in home-items.spec.ts.
 *
 * Runs ONLY through the scratch harness, and only when it is named, because its seed adds lanes:
 *   node e2e/harness/run-scratch.mjs -- e2e/home-lane-asks-db.spec.ts
 * A plain run skips the file. A run on a database that is no lanes_pr1_ scratch database fails before any request. The spec reads no clock: every time it
 * expects comes from the seed (harness/home-fixture.mjs).
 *
 * Ways the read can be wrong:
 *   the age is the one of the newest note; an older run of the same ask counts; a direct message ends the run; the end of the 50 notes reads as the start;
 *   another board is missing; a done lane still asks; the rest of the note or the full id of the holder goes out; a lane that waits because of its reminder
 *   has the time of an old note, or none
 */

type Mark = { id: string; since: string };
type Facts = { ask: string; canary: string; owner: string; old: Mark; young: Mark; longRun: Mark; otherBoard: Mark & { project: string }; done: { id: string }; reminder: Mark };

test.skip(!process.env.E2E_HOME_FACTS, 'runs only through the scratch harness: run-scratch.mjs -- e2e/home-lane-asks-db.spec.ts');

test.beforeAll(() => {
  const database = new URL(process.env.AGENTIC_OS_DATABASE_URL ?? 'none:/').pathname.replace(/^\//, '');
  if (!database.startsWith('lanes_pr1_')) throw new Error('AGENTIC_OS_DATABASE_URL names no lanes_pr1_ scratch database: no request is sent');
});

test('8 a lane mark has the time of its first note with this ask, on every board', async ({ request }) => {
  // Breaks when the query takes the newest note, one board, a direct message or a done lane, or when it does not say that the 50 notes ended first.
  const facts = JSON.parse(process.env.E2E_HOME_FACTS ?? '{}') as Facts;
  const response = await request.get('/api/home');
  expect(response.status(), 'GET /api/home').toBe(200);
  expect(response.headers()['cache-control']).toContain('no-store');
  const text = await response.text();
  const view = JSON.parse(text) as HomeView;
  const itemsOf = (key: string): HomeItem[] => view.groups.find((g) => g.key === key)?.items ?? [];
  const mark = (key: string, id: string) => itemsOf(key).filter((i) => i.id === id).map((i) => ({ since: i.since, since_at_least: i.since_at_least, project: i.project }));

  const here = { since_at_least: false, project: 'continuous-claude' };
  expect(mark('old', facts.old.id), 'the mark of 8 days').toEqual([{ ...here, since: facts.old.since }]);
  expect(mark('question', facts.young.id), 'the mark of 6 days').toEqual([{ ...here, since: facts.young.since }]);
  expect(mark('question', facts.longRun.id), 'more notes than the read takes').toEqual([{ ...here, since: facts.longRun.since, since_at_least: true }]);
  expect(mark('question', facts.otherBoard.id), 'the other board').toEqual([{ since: facts.otherBoard.since, since_at_least: false, project: facts.otherBoard.project }]);
  expect(mark('question', facts.reminder.id), 'a reminder that needs him, since its due time').toEqual([{ ...here, since: facts.reminder.since }]);
  expect(itemsOf('question').find((i) => i.id === facts.young.id)?.sentence).toBe(`Title of home-young-mark: ${facts.ask}`);

  expect(text, 'a done lane asks nothing').not.toContain(facts.done.id);
  expect([facts.canary, facts.owner].filter((secret) => text.includes(secret)).length, 'the rest of the note, or the full id of the holder').toBe(0);
});
