import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, test } from '@playwright/test';

import { BOARD_COLUMN_KEYS, needsDaveOf, type BoardProblem, type BoardView } from '../src/lib/board-types';
import type { ListedIds } from '../src/lib/listed-id-mask';
import { readCardView } from '../src/server/queries/board-card';
import {
  TITLE_MAX, answerBoard, boardGuard, checkedNames, createBoardStore, createFailureLog, listedOrStop, nameLookup, readActivityView, readyPrsOf, type BoardContext, type BoardReads,
} from '../src/server/queries/board-view';
import type { PrFeedView, PrRowView } from '../src/server/queries/pr-feed-parse';
import { BOARD_CONTRACT, BoardUnavailable, createBoardLoader, type BoardModules } from '../src/server/sources/board-shared';
import { COMMENT, IDS_WITH_WORD, PR, SHA } from './listed-id-fixtures';

/**
 * Card board-mcp-p2-app-read-only: the /board page loads the board modules of scripts/coordination at run time. PURE: no server, no database.
 *
 * Ways the loader can fail (one test each):
 *   1 a module is gone, or its contract number is not the one that the app was built for
 *   2 the modules load one after another, so a land between two loads mixes two versions; or a second read loads them again
 *   3 another contract number is served as if it were known
 *   4 one failed load is kept, and the page stays down until a restart
 */

const REAL = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'scripts', 'coordination');

/** Five made-up modules. `contract` is the number that board-read gives. */
function fakeFiles(contract: number) {
  const asked: string[] = [];
  const release: (() => void)[] = [];
  const importOne = (href: string) => {
    asked.push(href);
    return new Promise<unknown>((done) => { release.push(() => done({ CONTRACT_VERSION: contract })); });
  };
  return { asked, importOne, releaseAll: () => release.splice(0).forEach((go) => go()) };
}

const codeOf = async (run: Promise<unknown>): Promise<string> => {
  try {
    await run;
    return 'no error';
  } catch (error) {
    return error instanceof BoardUnavailable ? error.code : 'another error';
  }
};

test('1 the real modules load, and their contract number is the one of the app', async () => {
  const { read, mask, columns, scheduled, label } = await createBoardLoader(REAL)();
  expect(read.CONTRACT_VERSION).toBe(BOARD_CONTRACT);
  const used = { readBoard: read.readBoard, readCard: read.readCard, readActivity: read.readActivity, readBoards: read.readBoards, maskDeep: mask.maskDeep, countDeep: mask.countDeep, orderLine: columns.orderLine, dueChip: scheduled.dueChip, label: label.label };
  expect(Object.entries(used).filter(([, fn]) => typeof fn !== 'function').map(([name]) => name)).toEqual([]);
});

test('2 all five modules are asked for in one step, once', async () => {
  const files = fakeFiles(BOARD_CONTRACT);
  const load = createBoardLoader(REAL, files.importOne);
  const first = load();
  const second = load();
  // None has answered yet, and all five are asked for.
  expect(files.asked.map((href) => href.split('/').at(-1)).sort()).toEqual(['board-columns.mjs', 'board-mask.mjs', 'board-read.mjs', 'board-scheduled-view.mjs', 'session-label.mjs']);
  files.releaseAll();
  expect(await first).toBe(await second);
  await load();
  expect(files.asked).toHaveLength(5);
});

test('3 another contract number stops the read', async () => {
  const files = fakeFiles(BOARD_CONTRACT + 1);
  const run = createBoardLoader(REAL, files.importOne)();
  files.releaseAll();
  expect(await codeOf(run)).toBe('contract');
});

test('4 a failed load is not kept, and its error text holds no path', async () => {
  let broken = true;
  const load = createBoardLoader(REAL, async (href) => {
    if (broken) throw new Error(`cannot find ${href}`);
    return { CONTRACT_VERSION: BOARD_CONTRACT };
  });
  const failed = await load().catch((error: unknown) => error);
  expect(failed).toBeInstanceOf(BoardUnavailable);
  expect((failed as BoardUnavailable).code).toBe('modules');
  expect((failed as BoardUnavailable).message).not.toMatch(/[\\/]|mjs/);
  broken = false;
  expect((await load()).read.CONTRACT_VERSION).toBe(BOARD_CONTRACT);
});

// ---------------------------------------------------------------- the view of a board, with made-up rows

/**
 * Ways the answer can be wrong (one test each, 5 to 20). The rows come from a made-up readBoard, readCard or readActivity; the mask and the app's
 * redaction are the real ones. Every id is made up (listed-id-fixtures.ts).
 *   5  a count that is not known yet becomes 0
 *   6  Needs Dave shows a reminder that he has acked, or misses one that needs him
 *   7  two lanes whose ids mask to the same text become one card, get each other's title, or can be opened
 *   8  a cut makes a listed number that was not in the whole text, and it goes out
 *   9  no id list, or an empty one, reads as "nothing to mask"
 *   10 a lane that was closed between two statements of the read stands in two lists
 *   11 a secret, a path or a full session id in a card text goes out; or a cut name shows the first part of a listed id
 *   12 a read runs without the mask, so its own cuts go through an id
 *   13 a pull request that Dave has answered stands in the list, one that waits for him does not, or an unread list reads as "nothing waits"
 *   14 an activity cursor that the mask changed goes out, and the page asks with it
 *   15 the card of a masked id, or a dependency on a masked id, can be opened; unknown dependencies read as "none"
 *   16 requests at the same time read the database once each; or a failed read is kept
 *   17 a key that is no board grows the store
 *   18 a bad input reaches a read, is repeated, or falls back to the default board
 *   19 "no such card" says why
 *   20 an error text or the log line holds the message of the database
 *   21 each poll of each open tab writes a log line while the database is away
 *   22 a fault in our own view code goes out, or looks like a leak in the log
 *   23 a board key of a request comes back in the answer, or a listed id in it changes the answer: then anybody can ask which numbers are listed
 *   24 a reason is cut before a secret or a session id is taken out of it, and the first part goes out
 *   25 a listed number with an invisible character inside is joined after the mask, and a cut leaves its first digits
 *   26 a flag that says "this is not all" or "this is old" is lost on the way
 *   27 the card of a listed id is answered with no read, so its time, or its status while the database is away, names the id
 */

type RawBoard = Awaited<ReturnType<BoardModules['read']['readBoard']>>;
type RawLane = RawBoard['lanes'][number];
type RawCard = NonNullable<Awaited<ReturnType<BoardModules['read']['readCard']>>>;
type RawActivity = Awaited<ReturnType<BoardModules['read']['readActivity']>>;

const TIME = '2026-12-24T21:00:00.000Z';
const NO_COUNTS = { open_notes: null, oldest_unacked_min: null, open_proposals: null, comments: null };
const NO_SEAT: RawBoard['seat'] = { label: null, state: 'no_seat', idle_min: null };

const lane = (id: string, patch: Partial<RawLane> = {}): RawLane => ({
  id, title: `Title of ${id}`, track: 'harness', state: 'ready', band: 'P1', priority: 50, column: 'next', column_why: '', order_place: null, deferred: false,
  claimable: true, held_now: false, owner: null, lease_left_s: null, parked_until: null, due_at: null, remind_state: null, branch: null, waits_on: [],
  counts: { ...NO_COUNTS }, fence: 0, updated_at: TIME, done_at: null, ...patch,
});

/** A raw board whose id lists come from the column of each lane, as readBoard gives them. */
function rawBoard(lanes: RawLane[], done: RawLane[] = []): RawBoard {
  const of = (column: string) => lanes.filter((l) => l.column === column).map((l) => l.id);
  const columns = { progress: of('progress'), next: of('next'), waiting: of('waiting'), blocked: of('blocked'), later: of('later') };
  const by_column = { progress: columns.progress.length, next: columns.next.length, waiting: columns.waiting.length, blocked: columns.blocked.length, later: columns.later.length };
  return {
    schema: 6, as_of: TIME, project: 'made-up-board', seat: NO_SEAT, run_order: null, lanes, columns, scheduled: of('scheduled'), done,
    totals: { open: lanes.length, done: done.length, scheduled: of('scheduled').length, by_column, unacked_notes: null, open_proposals: null, needs_dave_proposals: null },
    truncated: false,
  };
}

const rawCard = (patch: Partial<RawCard['lane']> = {}, deps: RawCard['deps'] = null): RawCard => ({
  schema: 6, as_of: TIME, project: 'made-up-board', seat: NO_SEAT, lane: { ...lane('one'), scope: null, note: null, rationale: null, done_when: null, ...patch }, deps,
  events: [], notes: null, notes_total: null, proposals: null, comments: null, more: { events: false, notes: false, proposals: false, comments: false },
});

const NO_PRS: PrFeedView = {
  status: 'absent', exportedAt: null, ageMinutes: null, stale: true, capped: false, skipped: 0, rows: [], landed: [], landedSource: 'none', landedAgeMinutes: null,
};

type ReadOptions = { project?: string; mask?: (text: string) => string };
type Fakes = { board?: RawBoard | (() => Promise<RawBoard>); card?: RawCard | null; activity?: RawActivity; prs?: PrFeedView };

/** A context with made-up reads and the real mask. `calls` holds the options of each read. */
async function fakeContext({ board, card, activity, prs = NO_PRS }: Fakes) {
  const real = await createBoardLoader(REAL)();
  const calls: { read: string; opts: ReadOptions }[] = [];
  const answer = <T>(read: string, value: T | (() => Promise<T>) | undefined) => async (_db: unknown, opts: ReadOptions = {}) => {
    calls.push({ read, opts });
    if (value === undefined) throw new Error(`${read} was not expected`);
    return typeof value === 'function' ? (value as () => Promise<T>)() : value;
  };
  const read = {
    ...real.read, readBoard: answer('readBoard', board), readCard: answer('readCard', card), readActivity: answer('readActivity', activity),
    readBoards: answer('readBoards', { as_of: TIME, boards: ['continuous-claude', 'made-up-board'].map((project) => ({ project, open: 1 })) }),
  } as unknown as BoardModules['read'];
  const context: BoardContext = {
    modules: { ...real, read }, ids: IDS_WITH_WORD, nameOf: () => null, prFeed: async () => prs,
    db: { query: async () => { throw new Error('a made-up read asked the database'); } },
  };
  return { context, calls };
}

async function boardOf(fakes: Fakes, project = 'made-up-board'): Promise<BoardView> {
  const { context } = await fakeContext(fakes);
  return createBoardStore(async () => context).board(project);
}

/** How many listed ids an answer holds. A failed check names no id. */
const leaks = async (answer: unknown): Promise<number> => (await createBoardLoader(REAL)()).mask.countDeep(answer, IDS_WITH_WORD);

/** The reads of the route with only `board` in it. */
const readsOf = (board: BoardReads['board']): BoardReads => ({
  knows: async () => true, board, activity: async () => { throw new Error('not asked for'); }, card: async () => { throw new Error('not asked for'); },
});
const silent = () => {};

test('5 a count that is null stays null, on a card and in the totals, and a real 0 stays 0', async () => {
  // Breaks with `?? 0`, Number(null) or a test of the schema number.
  const view = await boardOf({ board: { ...rawBoard([lane('one'), lane('two', { counts: { ...NO_COUNTS, open_notes: 0 } })]), schema: 7 } });
  expect(view.columns.next.map((l) => l.counts)).toEqual([NO_COUNTS, { ...NO_COUNTS, open_notes: 0 }]);
  expect(view.totals).toMatchObject({ open: 2, done: 0, unacked_notes: null, open_proposals: null, needs_dave_proposals: null });
});

test('6 Needs Dave holds the waiting lanes, the reminder that needs him and the ready pull requests, not another reminder', async () => {
  // Breaks when the view takes every scheduled row, only the waiting column, or a reminder in any state.
  const view = await boardOf({
    board: rawBoard([
      lane('asks', { column: 'waiting', column_why: 'pick a color' }), lane('ready'), lane('needs-him', { column: 'scheduled', due_at: TIME, remind_state: 'needs_dave' }),
      lane('later-one', { column: 'scheduled', due_at: TIME, remind_state: 'scheduled' }), lane('acked', { column: 'later', due_at: TIME, remind_state: 'acked' }),
    ]),
  });
  const ready_prs = { as_of: TIME, stale: false, complete: true, rows: [{ pr: '#17', lane_id: null, openable: false }] };
  const rows = needsDaveOf({ ...view, ready_prs });
  expect(rows.map((r) => [r.kind, r.kind === 'pr-tap' ? r.ready.pr : r.lane.id])).toEqual([['lane', 'asks'], ['reminder', 'needs-him'], ['pr-tap', '#17']]);
  expect(needsDaveOf({ ...view, ready_prs: null }).map((r) => r.kind)).toEqual(['lane', 'reminder']);
  expect([view.columns.later[0]?.due_at, view.scheduled[0]?.due_at], 'a finished reminder has no due time any more').toEqual([null, TIME]);
});

test('7 two ids that mask to the same text stay two cards with their own titles, and neither opens', async () => {
  // Breaks when the rows are looked up by the masked id, or `openable` is worked out from another row.
  const view = await boardOf({ board: rawBoard([lane(`fix-${COMMENT}`, { title: 'first' }), lane(`fix-${SHA.slice(0, 10)}`, { title: 'second' }), lane('plain', { title: 'third' })]) });
  const shown = view.columns.next;
  expect(shown.map((l) => l.title)).toEqual(['first', 'second', 'third']);
  expect(shown.map((l) => l.id)).toEqual(['fix-masked-id', 'fix-masked-id', 'plain']);
  expect(shown.map((l) => l.openable)).toEqual([false, false, true]);
  expect(await leaks(view)).toBe(0);
});

test('8 a listed number that only a cut makes is masked', async () => {
  // Breaks when the view is not masked again after the cuts. The number with one more digit is not listed; cut after four digits it is.
  const start = 'word '.repeat(80).slice(0, TITLE_MAX - 3 - ` PR ${PR}`.length);
  const title = `${start} PR ${PR}1 and more words after the place of the cut`;
  expect(await leaks(title), 'control: the whole title holds no listed id').toBe(0);
  const view = await boardOf({ board: rawBoard([lane('long', { title })]) });
  expect(await leaks(view)).toBe(0);
  expect(view.columns.next[0]?.title, 'control: the cut did make the number').toContain('PR masked-id');
});

test('9 no id list gives the code ids, and no text of the board', async () => {
  // Breaks when an absent, broken or empty list reads as "nothing to mask".
  const lists: ListedIds[] = [{ ok: false, reason: 'absent' }, { ok: false, reason: 'bad' }, { ok: true, ids: [] }];
  for (const list of lists) {
    const { context, calls } = await fakeContext({ board: rawBoard([lane('one-more-card')]) });
    const store = createBoardStore(async () => ({ ...context, ids: listedOrStop(list) }));
    const { status, body } = await answerBoard(new URLSearchParams({ project: 'made-up-board' }), readsOf(store.board), silent);
    expect([status, (body as BoardProblem).code]).toEqual([503, 'ids']);
    expect(JSON.stringify(body)).not.toContain('one-more-card');
    expect(calls, 'the database is not asked').toEqual([]);
  }
  expect(listedOrStop({ ok: true, ids: IDS_WITH_WORD })).toEqual(IDS_WITH_WORD);
});

test('10 a lane that was closed between two statements stands only in done', async () => {
  // Breaks when the open lanes and the done lanes are joined with no look at each other: readBoard reads them one after another.
  const view = await boardOf({ board: rawBoard([lane('stays'), lane('closed', { column: 'progress' })], [lane('closed', { column: 'done', state: 'done', done_at: TIME })]) });
  const all = [...BOARD_COLUMN_KEYS.flatMap((key) => view.columns[key]), ...view.scheduled, ...view.done].map((l) => l.id);
  expect(all).toEqual(['stays', 'closed']);
  expect(view.done.map((l) => l.id)).toEqual(['closed']);
});

const SESSION = '0f1e2d3c-aaaa-4bbb-8ccc-1234567890ab';

test('11 a card text goes out with no secret, no path, no full session id, and a name is masked before it is cut', async () => {
  // Breaks when a text skips the app's redaction, or when a name is cut first: the cut leaves the first digits of a listed id.
  const made = ['q8Zr2k', 'T9wLx4'].join('');
  const text = `see C:\\Users\\someone\\notes.txt, API_KEY=${made} and session ${SESSION}`;
  const event = { id: '5', lane_id: 'one', kind: 'note', at: TIME, by: '#0f1e2d3c', body: text };
  const { context } = await fakeContext({
    board: rawBoard([lane('one', { title: text, column: 'blocked', column_why: text, branch: text })]), card: rawCard({ scope: text, note: text, rationale: text, done_when: text }),
    activity: { as_of: TIME, project: 'made-up-board', events: [event], next_after: '5', more: false },
  });
  const answers = [await createBoardStore(async () => context).board('made-up-board'), await readActivityView(context, 'made-up-board'), await readCardView(context, 'made-up-board', 'one')];
  for (const answer of answers) {
    const out = JSON.stringify(answer);
    expect(['someone', made, SESSION].filter((secret) => out.includes(secret)).length).toBe(0);
    expect(out).toContain('see <path>');
  }
  const mask = (s: string) => context.modules.mask.maskText(s, IDS_WITH_WORD).text;
  const firstTen = (v: unknown) => (typeof v === 'string' ? v.slice(0, 10) : null);
  expect(nameLookup(() => `job ${COMMENT} x`, mask, firstTen)(SESSION)).toBe('job masked');
  expect(nameLookup(() => undefined, mask, firstTen)(SESSION), 'a session with no name').toBeNull();
  const drop = (v: unknown) => (typeof v === 'string' ? v.split('\u0001').join('').slice(0, 10) : null);
  expect(nameLookup(() => `j ${COMMENT.slice(0, 4)}\u0001${COMMENT.slice(4)}`, mask, drop)(SESSION), 'an invisible character in the number').toBe('j masked-i');
});

test('12 every read of the board module gets the mask', async () => {
  // Breaks when an option object leaves the mask out: the module then cuts a reason or a name in the middle of an id.
  const { context, calls } = await fakeContext({ board: rawBoard([lane('one')]), card: null, activity: { as_of: TIME, project: 'made-up-board', events: [], next_after: null, more: false } });
  await createBoardStore(async () => context).board('made-up-board');
  await readActivityView(context, 'made-up-board');
  await readCardView(context, 'made-up-board', 'one');
  const texts = calls.filter((c) => c.read !== 'readBoards').map((c) => [c.read, c.opts.mask?.(`PR ${PR}`)]);
  expect(texts).toEqual([['readBoard', 'PR masked-id'], ['readActivity', 'PR masked-id'], ['readCard', 'PR masked-id']]);
});

test('13 the pull requests are the ready ones that Dave has not answered at this head, and an unread list is null', async () => {
  // Breaks when an answered pull request stays in the list, an old answer hides a new head, an unknown state reads as "nothing waits", or the number goes out bare.
  const tap = (step: string, headMatches: boolean) => ({ step, label: 'Made up', at: TIME, headMatches });
  const row = (pr: number, patch: Partial<PrRowView> = {}): PrRowView => ({
    pr, draft: false, lane: { kind: 'none' }, band: null, tap: null, reviewPath: null, spend: { state: 'no-data' }, ci: [], ready: true, status: 'ok', landSha: null, ...patch,
  });
  const prs: PrFeedView = {
    ...NO_PRS, status: 'ok', stale: false, exportedAt: TIME,
    rows: [
      row(11, { lane: { kind: 'one', id: 'one' } }), row(12, { tap: tap('land', true) }), row(13, { tap: tap('land', false) }), row(14, { tap: tap('review', true) }),
      row(15, { ready: false }), row(18, { draft: true }), row(Number(PR), { lane: { kind: 'one', id: `fix-${COMMENT}` } }), row(16, { lane: { kind: 'many', count: 2 } }),
    ],
  };
  const { ready_prs } = await boardOf({ board: rawBoard([]), prs }, 'continuous-claude');
  expect(ready_prs?.rows.map((r) => [r.pr, r.lane_id, r.openable])).toEqual([
    ['#11', 'one', true], ['#13', null, false], ['#14', null, false], ['#masked-id', 'fix-masked-id', false], ['#16', null, false],
  ]);
  expect([ready_prs?.as_of, ready_prs?.stale, ready_prs?.complete]).toEqual([TIME, false, true]);
  const unknown = { ...prs, rows: [row(17, { ready: null })] };
  expect(readyPrsOf(unknown), 'a pull request with no known state').toMatchObject({ rows: [], complete: false });
  expect(readyPrsOf({ ...prs, rows: [row(19, { draft: true, ready: null })] }), 'a draft never waits for him').toMatchObject({ rows: [], complete: true });
  for (const cut of [{ ...prs, capped: true }, { ...prs, skipped: 1 }]) expect(readyPrsOf(cut)?.complete, 'a list that was cut').toBe(false);
  expect(readyPrsOf(NO_PRS)).toBeNull();
  expect((await boardOf({ board: rawBoard([]), prs })).ready_prs, 'the list is of another board').toBeNull();
});

test('14 the activity keeps its order and its cursor, and a cursor that the mask changed stops the answer', async () => {
  // Breaks when the events are turned round on the server, or a masked id goes out as the cursor of the next page.
  const event = (id: string, lane_id: string | null) => ({ id, lane_id, kind: 'note', at: TIME, by: '#0f1e2d3c', body: `see #${PR}` });
  const activity = { as_of: TIME, project: 'made-up-board', events: [event('7', 'one'), event('8', null), event('9', `fix-${COMMENT}`)], next_after: '9', more: true };
  const { context, calls } = await fakeContext({ activity });
  const view = await readActivityView(context, 'made-up-board', '6');
  expect(calls[0]?.opts).toMatchObject({ project: 'made-up-board', after: '6' });
  expect(view.events.map((e) => [e.id, e.openable, e.body])).toEqual([['7', true, 'see #masked-id'], ['8', false, 'see #masked-id'], ['9', false, 'see #masked-id']]);
  expect([view.next_after, view.more]).toEqual(['9', true]);
  const nothingNew = await fakeContext({ activity: { ...activity, events: [], next_after: COMMENT, more: false } });
  expect((await readActivityView(nothingNew.context, 'made-up-board', COMMENT)).next_after, 'nothing newer: the page keeps its own cursor').toBeNull();
  const bad = await fakeContext({ activity: { ...activity, events: [event(COMMENT, null)], next_after: COMMENT } });
  expect(await codeOf(readActivityView(bad.context, 'made-up-board'))).toBe('mask');
});

test('15 a card shows its scope parts and its dependencies; a masked card is no card, and a masked dependency does not open', async () => {
  // Breaks when the detail looks a shown id up, when null dependencies become [], or when the card of a masked id goes out.
  const deps = [{ id: 'met-one', met: true, sha8: 'fedcba98', state: 'done' }, { id: `fix-${COMMENT}`, met: false, sha8: null, state: 'ready' }, { id: 'gone', met: false, sha8: null, state: null }];
  const { context, calls } = await fakeContext({ card: rawCard({ scope: `GOAL: read #${PR}. OWNS: one.ts. NEVER: two.ts`, note: `head ${SHA} pushed` }, deps) });
  const view = await readCardView(context, 'made-up-board', 'one');
  expect(view?.lane).toMatchObject({ id: 'one', openable: true, goal: 'read #masked-id', owns: 'one.ts', never: 'two.ts', note: 'head masked-id pushed', done_when: null });
  expect(view?.deps?.map((d) => [d.id, d.openable, d.met])).toEqual([['met-one', true, true], ['fix-masked-id', false, false], ['gone', false, false]]);
  expect(await leaks(view)).toBe(0);
  const unknown = await readCardView((await fakeContext({ card: rawCard() })).context, 'made-up-board', 'one');
  expect(unknown?.deps, 'unknown dependencies').toBeNull();
  calls.length = 0;
  for (const id of [`fix-${COMMENT}`, 'fix-masked-id']) expect(await readCardView(context, 'made-up-board', id), 'a masked card').toBeNull();
  expect(calls.length, 'a masked card is read like any other, or its time would name it').toBe(2);
});

// ---------------------------------------------------------------- the store

test('16 requests at the same time share one read, a good read is kept 3 seconds, a failed one is not kept', async () => {
  // Breaks when each request reads for itself, when the age is counted from another moment, or when a rejected promise stays in the store.
  let clock = 1000;
  let broken = true;
  const readOrFail = async () => {
    if (broken) throw Object.assign(new Error('away'), { code: 'ECONNREFUSED' });
    return rawBoard([lane('one')]);
  };
  const { context, calls } = await fakeContext({ board: readOrFail });
  const store = createBoardStore(async () => context, { now: () => clock, keepMs: 3000 });
  const reads = () => calls.filter((c) => c.read === 'readBoard').length;
  const failed = await Promise.all([1, 2].map(() => codeOf(store.board('made-up-board'))));
  expect([failed, reads()]).toEqual([['database', 'database'], 1]);
  broken = false;
  const views = await Promise.all([1, 2, 3].map(() => store.board('made-up-board')));
  expect([new Set(views).size, reads()]).toEqual([1, 2]);
  clock += 2999;
  await store.board('made-up-board');
  expect(reads(), 'inside the 3 seconds').toBe(2);
  clock += 1;
  await store.board('made-up-board');
  expect(reads(), 'after the 3 seconds').toBe(3);
  context.ids = [...IDS_WITH_WORD];
  await store.board('made-up-board');
  expect(reads(), 'a new id list: the kept answer was masked with the old one').toBe(4);
});

test('17 a key that is no board gives an empty board and does not grow the store', async () => {
  // Breaks when the store takes its keys from the request.
  const { context } = await fakeContext({ board: rawBoard([]) });
  const store = createBoardStore(async () => context);
  await store.board('made-up-board');
  expect(store.size()).toBe(1);
  for (const key of ['no-board-1', 'no-board-2', 'constructor']) expect((await store.board(key)).columns.next).toEqual([]);
  expect(store.size()).toBe(1);
});

/**
 * The board list ends at 50 (CAPS.boards of board-read.mjs), so it cannot say that a board does not exist (review of pull request 1199). The real
 * readBoards runs here on a made-up database with 51 boards, which answers the list with its LIMIT, and any other statement with the board it asks for.
 */
async function manyBoards(count: number) {
  const { context } = await fakeContext({ board: rawBoard([]) });
  const { read } = await createBoardLoader(REAL)();
  const keys = Array.from({ length: count }, (_, i) => `made-up-${String(i + 1).padStart(3, '0')}`);
  const asked: string[] = [];
  context.modules.read.readBoards = read.readBoards;
  context.db = { query: async (sql, params = []) => {
    if (sql.includes('to_regclass')) return { rows: [{ now: TIME, has_dep: true, has_0007: false }] };
    asked.push(sql);
    const limit = Number(/LIMIT (\d+)/.exec(sql)?.[1] ?? Infinity);
    return { rows: keys.filter((key) => params.length === 0 || params.includes(key)).slice(0, limit).map((project) => ({ project, open: 1 })) };
  } };
  return { store: createBoardStore(async () => context), asked };
}

test('31 board 51 is a board, and a key that is none stays unknown', async () => {
  // Breaks when "is there such a board" is answered from the list, which stops at 50.
  const { store } = await manyBoards(51);
  expect([await store.knows('made-up-050'), await store.knows('made-up-051'), await store.knows('made-up-052')]).toEqual([true, true, false]);
  const whole = await manyBoards(3);
  expect([await whole.store.knows('made-up-004'), whole.asked.length], 'a list that is not full holds every board: one read is enough').toEqual([false, 1]);
});

// ---------------------------------------------------------------- the answers of the route

/** Reads that note what they were asked for. There is no card. */
function noteReads() {
  const asked: string[] = [];
  const reads = {
    knows: async () => true,
    board: async (project: string) => { asked.push(`board ${project}`); return { project }; },
    activity: async (project: string, after?: string) => { asked.push(`activity ${project} ${after}`); return { project }; },
    card: async (project: string, id: string) => { asked.push(`card ${project} ${id}`); return null; },
  } as unknown as BoardReads;
  return { asked, reads };
}

test('18 a bad input gets 400 with one fixed text for its kind, and no read runs', async () => {
  // Breaks when an empty or bad value falls back to the default, reaches a read, or stands in the answer.
  const { asked, reads } = noteReads();
  const kinds = {
    part: ['part=', 'part=Zz', 'part=card%20'],
    project: ['project=', 'project=Zz', 'project=-a', `project=${'a'.repeat(65)}`, 'part=card&card=one&project='],
    card: ['part=card&card=', 'part=card&card=Zz', 'part=card&card=../a', 'card=Zz'],
    noCard: ['part=card', 'part=card&project=made-up-board'],
    after: ['part=activity&after=', 'part=activity&after=Zz', 'part=activity&after=0', 'part=activity&after=-1', `part=activity&after=${'1'.repeat(19)}`],
  };
  const texts: string[] = [];
  for (const [kind, queries] of Object.entries(kinds)) {
    const answers = await Promise.all(queries.map((q) => answerBoard(new URLSearchParams(q), reads, silent)));
    expect(answers.map((a) => a.status), kind).toEqual(queries.map(() => 400));
    const bodies = [...new Set(answers.map((a) => JSON.stringify(a.body)))];
    expect([bodies.length, bodies.some((b) => b.includes('Zz'))], kind).toEqual([1, false]);
    texts.push(...bodies);
  }
  expect(new Set(texts).size, 'each kind has its own text').toBe(Object.keys(kinds).length);
  expect(asked).toEqual([]);
  await answerBoard(new URLSearchParams(), reads, silent);
  await answerBoard(new URLSearchParams('part=activity&project=other&after=12'), reads, silent);
  expect(asked, 'control: a good input reaches its read, and no project is the default board').toEqual(['board continuous-claude', 'activity other 12']);
});

test('19 a card that is not on this board and a masked card get the same 404', async () => {
  // Breaks when an answer says why there is no card.
  const { context } = await fakeContext({ card: null });
  const reads: BoardReads = { ...noteReads().reads, card: (project, id) => readCardView(context, project, id) };
  const get = (id: string) => answerBoard(new URLSearchParams({ part: 'card', project: 'made-up-board', card: id }), reads, silent);
  const none = await get('no-such-card');
  expect(none.status).toBe(404);
  expect(await get(`fix-${COMMENT}`)).toEqual(none);
  expect(await get('fix-masked-id')).toEqual(none);
});

test('20 a failed read gets 503 with a fixed text and code, and the log line holds only the code of the database', async () => {
  // Breaks when the message of an error goes out or into the log. 42501 (no read right) must not look like a database that is away.
  const lines: string[] = [];
  const log = createFailureLog((line) => lines.push(line));
  const answerFor = async (error: Error) => {
    const { context } = await fakeContext({ board: async () => { throw error; } });
    return answerBoard(new URLSearchParams({ project: 'made-up-board' }), readsOf(createBoardStore(async () => context).board), log);
  };
  const denied = await answerFor(Object.assign(new Error('permission denied for table zz_table'), { code: '42501' }));
  const odd = await answerFor(Object.assign(new Error('zz_table'), { code: 'zz not a code' }));
  expect([denied.status, (denied.body as BoardProblem).code]).toEqual([503, 'database']);
  expect(odd).toEqual(denied);
  expect(JSON.stringify(denied.body)).not.toMatch(/42501|zz|permission/);
  expect(lines).toHaveLength(2);
  expect(lines[0]).toContain('database 42501');
  expect(lines.join(' ')).not.toMatch(/zz|permission/);
});

test('21 the same failure writes one log line a minute, and another failure writes at once', async () => {
  // Breaks when each poll writes its line (a page asks every 5 seconds), or when a new cause waits for the minute of the old one.
  const lines: string[] = [];
  let clock = 0;
  const log = createFailureLog((line) => lines.push(line), () => clock);
  const fail = (error: Error) => answerBoard(new URLSearchParams(), readsOf(async () => { throw error; }), log);
  const away = new BoardUnavailable('database', 'ECONNREFUSED');
  for (clock = 0; clock < 60_000; clock += 5000) await fail(away);
  expect(lines).toHaveLength(1);
  await fail(away);
  expect(lines, 'after one minute').toHaveLength(2);
  await fail(new BoardUnavailable('database', '42501'));
  await fail(new BoardUnavailable('ids'));
  expect(lines.slice(2).map((line) => line.split(': ')[1])).toEqual(['database 42501', 'ids']);
});

test('22 a fault in the view stays closed with the code mask, and the log names the kind of fault', async () => {
  // Breaks when a plain fault goes out as it is, or when the log shows the same line for it as for a listed id that was left.
  const faultOf = async (raw: RawBoard) => {
    const error = await boardOf({ board: raw }).catch((e: unknown) => e);
    return error instanceof BoardUnavailable ? [error.code, error.detail] : 'another error';
  };
  expect(await faultOf(rawBoard([lane('one', { counts: undefined as unknown as RawLane['counts'] })])), 'our own fault').toEqual(['mask', 'TypeError']);
  expect(await faultOf(rawBoard([lane('one', { title: 5n as unknown as string })])), 'a coded error of board-mask').toEqual(['mask', 'MASK_INPUT']);
  const { context } = await fakeContext({ board: rawBoard([lane('one')]) });
  const run = createBoardStore(async () => ({ ...context, ids: [...IDS_WITH_WORD, ''] })).board('made-up-board');
  expect(await codeOf(run), 'a list that the mask refuses is no fault of the database').toBe('mask');
});

test('23 a key that is no board gets one 404 for all three parts, and the answer does not tell if a number in it is listed', async () => {
  // Breaks when `project` goes into an answer, or when an unknown board gives an empty one: the masked key then names a listed id.
  const { context, calls } = await fakeContext({ board: rawBoard([]), card: rawCard(), activity: { as_of: TIME, project: 'x', events: [], next_after: null, more: false } });
  const store = createBoardStore(async () => context);
  const reads: BoardReads = {
    knows: store.knows, board: store.board, activity: (project, after) => readActivityView(context, project, after), card: (project, id) => readCardView(context, project, id),
  };
  const answers = [];
  for (const key of [`br-${COMMENT}`, 'br-1000000001', `pr-${PR}`, 'constructor']) {
    for (const query of ['', '&part=activity', '&part=card&card=one']) answers.push(await answerBoard(new URLSearchParams(`project=${key}${query}`), reads, silent));
  }
  expect(new Set(answers.map((a) => JSON.stringify(a))).size, 'the same bytes for each').toBe(1);
  expect([answers[0]?.status, (answers[0]?.body as BoardProblem).code]).toEqual([404, 'no_board']);
  expect(calls.filter((c) => c.read !== 'readBoards'), 'no board is read for it').toEqual([]);
  expect((await answerBoard(new URLSearchParams('project=made-up-board'), reads, silent)).status, 'control: a real board').toBe(200);
});

test('a board whose own key holds a listed id is shown with the token and cannot be opened', async () => {
  // Breaks when the board switcher takes the raw key.
  const key = `br-${COMMENT}`;
  const { context } = await fakeContext({ board: { ...rawBoard([]), project: key } });
  context.modules.read.readBoards = async () => ({ as_of: TIME, boards: [{ project: key, open: 1 }] });
  const view = await createBoardStore(async () => context).board(key);
  expect([view.project, view.boards, await leaks(view)]).toEqual(['br-masked-id', [{ project: 'br-masked-id', openable: false, open: 1 }], 0]);
});

test('24 a reason is cut only after the secrets and the session ids are out of it', async () => {
  // Breaks when the read gets the listed-id mask alone: the column rule cuts at 200 characters, and half a token has no pattern any more.
  const { context } = await fakeContext({});
  const { mask } = boardGuard(context).readOptions;
  const token = ['ghp', '_', 'A1b2'.repeat(9)].join('');
  for (const [name, secret, first] of [['a session id', SESSION, SESSION.slice(0, 13)], ['a token', token, token.slice(0, 8)]] as const) {
    for (const before of [150, 165, 180]) {
      const reason = mask(`${'reason '.repeat(30).slice(0, before)} ${secret} and more words`);
      const place = context.modules.columns.columnOf({ ...lane('one'), state: 'blocked', blocked_reason: reason, note: null, waits_on: [] });
      expect([place.column, place.why.includes(first)], `${name} after ${before} characters`).toEqual(['blocked', false]);
    }
  }
  for (const [name, secret, first] of [['a session id', SESSION, SESSION.slice(0, 13)], ['a token', token, token.slice(0, 8)]] as const) {
    const long = mask(`${'word '.repeat(4100).slice(0, 19_975)} ${secret}`);
    expect([long.length > 15_000, long.includes(first)], `${name} across the end of a very long text`).toEqual([true, false]);
  }
  expect(mask(`PR ${PR}`), 'control: the listed ids are still masked').toBe('PR masked-id');
});

test('25 a listed number with an invisible character inside is masked before a cut', async () => {
  // Breaks when the invisible characters go out after the first mask: the digits join, and the cut leaves the first of them.
  const hidden = `${COMMENT.slice(0, 4)}\u0001${COMMENT.slice(4)}`;
  const title = `${'word '.repeat(80).slice(0, TITLE_MAX - 3 - 7)}${hidden} and more words`;
  const view = await boardOf({ board: rawBoard([lane('long', { title })]) });
  expect(view.columns.next[0]?.title.includes(COMMENT.slice(0, 7))).toBe(false);
  expect(await leaks(view)).toBe(0);
});

test('26 each flag that says "this is not all" or "this is old" reaches the answer', async () => {
  // Breaks when a flag is set by hand, or when an unknown list becomes an empty one.
  const many = Array.from({ length: 12 }, (_, i) => `dep-${i}`);
  const old: PrFeedView = { ...NO_PRS, status: 'ok', stale: true, exportedAt: TIME };
  const board = { ...rawBoard([lane('many', { waits_on: many }), lane('unknown', { waits_on: null })]), truncated: true };
  const view = await boardOf({ board, prs: old }, 'continuous-claude');
  expect([view.truncated, view.ready_prs?.stale]).toEqual([true, true]);
  expect(view.columns.next.map((l) => [l.waits_on?.length ?? null, l.waits_on_more])).toEqual([[10, 2], [null, 0]]);
  const raw = rawCard();
  const card = await readCardView((await fakeContext({ card: { ...raw, more: { ...raw.more, events: true } } })).context, 'made-up-board', 'one');
  expect(card?.events_more).toBe(true);
});

test('27 while the database is away, a listed card and any other card get the same answer', async () => {
  // Breaks when a masked card is answered before the read: 404 for a listed number and 503 for another one.
  const { context } = await fakeContext({});
  context.modules.read.readCard = async () => { throw Object.assign(new Error('away'), { code: 'ECONNREFUSED' }); };
  const reads: BoardReads = { ...noteReads().reads, card: (project, id) => readCardView(context, project, id) };
  const answers = await Promise.all([`fix-${COMMENT}`, `pr-${PR}`, 'fix-1000000001'].map((card) => answerBoard(new URLSearchParams({ part: 'card', card }), reads, silent)));
  expect(answers.map((a) => [a.status, (a.body as BoardProblem).code])).toEqual([[503, 'database'], [503, 'database'], [503, 'database']]);
});

// ---------------------------------------------------------------- the files of the session names (review of pull request 1199)

/**
 * The names stand in one small file for each session, written by the hooks. Ways the read of one can go wrong:
 *   28 a link in the folder makes the page show the "name" of any other JSON file on the disk
 *   29 a file of any size is read whole, or something that is no file is opened
 *   30 a board with very many holders reads one file for each of them on every poll
 */
const sid = (n: number): string => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;

/** A folder with name files, and the reader that the app uses for it. */
function nameFolder() {
  const dir = mkdtempSync(join(tmpdir(), 'agentic-os-names-'));
  const write = (id: string, value: unknown) => writeFileSync(join(dir, `${id}.json`), JSON.stringify(value));
  return { dir, write, read: checkedNames(dir), remove: () => rmSync(dir, { recursive: true, force: true }) };
}

test('28 a session name is not read through a link', async () => {
  // Breaks when the file is opened with no lstat before it.
  const { dir, write, read, remove } = nameFolder();
  try {
    write(sid(1), { name: 'lion' });
    writeFileSync(join(dir, 'other-file.txt'), JSON.stringify({ name: 'not a session' }));
    let linked = true;
    try {
      symlinkSync(join(dir, 'other-file.txt'), join(dir, `${sid(2)}.json`), 'file');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
      linked = false;
    }
    test.skip(!linked, 'Creating a symbolic link needs a privilege this account lacks (EPERM).');
    expect([read(sid(1)), read(sid(2)) ?? null]).toEqual(['lion', null]);
  } finally {
    remove();
  }
});

test('29 a name file over 16 KiB, a folder in its place, a broken file and a bad id give no name', async () => {
  // Breaks when one of the checks of identity-names.ts is missing here.
  const { dir, write, read, remove } = nameFolder();
  try {
    write(sid(1), { name: 'big', filler: 'x'.repeat(16 * 1024) });
    mkdirSync(join(dir, `${sid(2)}.json`));
    writeFileSync(join(dir, `${sid(3)}.json`), '{');
    write(sid(4), ['name']);
    write(sid(5), { name: 'edge', filler: 'x'.repeat(16 * 1024 - 27) });
    expect([sid(1), sid(2), sid(3), sid(4), '../other-file', ''].map((id) => read(id) ?? null)).toEqual([null, null, null, null, null, null]);
    expect(read(sid(5)), 'control: a file of just 16 KiB').toBe('edge');
  } finally {
    remove();
  }
});

test('30 one read opens at most 300 name files', async () => {
  // Breaks when the number of files has no limit. The page then shows the first 8 characters of the id, as for a session with no name.
  const { write, read, remove } = nameFolder();
  try {
    for (let n = 1; n <= 301; n += 1) write(sid(n), { name: `n${n}` });
    const names = Array.from({ length: 301 }, (_, i) => read(sid(i + 1)) ?? null);
    expect([names[299], names[300], read(sid(1))]).toEqual(['n300', null, 'n1']);
  } finally {
    remove();
  }
});

test('a lane id with an invisible character cannot be opened, and a value that is no plain object is not turned into an empty one', async () => {
  // Breaks when the characters go out before the check of the ids, or when a Date becomes {} and the mask has nothing to stop on.
  const { context } = await fakeContext({});
  const guard = boardGuard(context);
  expect([...guard.clearIds(['one', 'on\u0001e', `fix-${COMMENT.slice(0, 4)}\u0001${COMMENT.slice(4)}`])]).toEqual(['one']);
  expect(await codeOf((async () => guard.send({ at: new Date(TIME) } as never, (v) => v))())).toBe('mask');
});
