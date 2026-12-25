import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { BOARD_COLUMN_KEYS } from '@/lib/board-types';
import type {
  BoardActivity, BoardCard, BoardColumnKey, BoardEvent, BoardLane, BoardProblem, BoardReadyPrs, BoardSeat, BoardTotals, BoardView,
} from '@/lib/board-types';
import type { ListedIds } from '@/lib/listed-id-mask';
import { BoardUnavailable, databaseCode, loadBoardModules, type BoardModules } from '@/server/sources/board-shared';
import { stripControl } from '@/server/sources/safe-message';

import { bandOf, cleanText } from './lane-coord';
import type { PrFeedView } from './pr-feed-parse';

/**
 * The reads of the /board page (card board-mcp-p2-app-read-only): one board, and its activity. board-card.ts has the read of one card.
 *
 * They run on the app's one pool (db.$client), never on a second one. The SQL and the column rule stand in scripts/coordination/board-read.mjs.
 *
 * THE ORDER OF THE MASK (boardGuard). No raw id leaves the server, also not in an error or a log line.
 *   1. The read gets `mask`, because it cuts reasons and names itself. Secrets, paths and session ids go out in this step too, before that cut.
 *   2. The invisible characters go out, then maskDeep on the raw answer. The rows are put into their lists BEFORE this step: after it two ids can be the same text.
 *   3. The view: redaction, path scrub and cuts (cleanText).
 *   4. maskDeep on the view: a cut can make a listed id that the whole text did not hold.
 *   5. countDeep of the view must be 0, or nothing goes out (code `mask`).
 *
 * No 'server-only' here, as in board-shared.ts: the pure spec e2e/board-view.spec.ts imports this file in plain Node. So the files that do have it
 * (the database, the id list, the names, the PR feed) are imported inside appBoardContext.
 */

type RawBoard = Awaited<ReturnType<BoardModules['read']['readBoard']>>;
type RawBoards = Awaited<ReturnType<BoardModules['read']['readBoards']>>;
type RawLane = RawBoard['lanes'][number];
type RawEvent = Awaited<ReturnType<BoardModules['read']['readActivity']>>['events'][number];
/** A raw row that knows if its card can be opened. The flag is set before the mask. */
type Marked<T> = T & { openable: boolean };

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };

/** What one read needs. `ids` is the listed-id list: a context with no list does not exist (code `ids`). */
export type BoardContext = {
  modules: BoardModules;
  ids: string[];
  db: Db;
  nameOf: (sessionId: string) => string | null;
  prFeed: () => Promise<PrFeedView>;
};

export type BoardReads = {
  knows: (project: string) => Promise<boolean>;
  board: (project: string) => Promise<BoardView>;
  activity: (project: string, after?: string) => Promise<BoardActivity>;
  card: (project: string, laneId: string) => Promise<BoardCard | null>;
};

/** The longest texts, in characters. A lane id has 200 at most (LANE_RE of board-read.mjs). */
export const TITLE_MAX = 300;
export const TEXT_MAX = 6000;
const ID_MAX = 200;
const REASON_MAX = 300;
const LABEL_MAX = 120;
const WORD_MAX = 40;
const EVENT_MAX = 2000;
const WAITS_SHOWN = 10;

/** The board of the open pull request list (the feed holds that one repo). */
const PR_BOARD = 'continuous-claude';
const DEFAULT_BOARD = 'continuous-claude';
const KEEP_MS = 3000;
const LOG_AGAIN_MS = 60_000;

// ---------------------------------------------------------------- the context

/** The ids of a good list. An absent, broken or empty list stops the read: it never means "nothing to mask". */
export function listedOrStop(list: ListedIds): string[] {
  if (!list.ok || list.ids.length === 0) throw new BoardUnavailable('ids');
  return list.ids;
}

/**
 * The name of a session for its label. The mask comes before the cut: `clean` cuts at 16 characters, and a cut leaves the first digits of a listed id. The
 * invisible characters go out before the mask, or `clean` would join the digits of a number that the mask did not see.
 */
export function nameLookup(readName: (sessionId: string) => unknown, mask: (text: string) => string, clean: (value: unknown) => string | null) {
  return (sessionId: string): string | null => {
    const name = readName(sessionId);
    return typeof name === 'string' ? clean(mask(stripControl(name))) : null;
  };
}

/** The limits of identity-names.ts, which holds the same rules for a list of ids. Change both when one changes. */
const NAME_ID = /^[0-9a-fA-F-]{8,64}$/;
const NAME_BYTES = 16 * 1024;
const NAME_FILES = 300;

/** The `name` of one identity file, or null: never through a link, never a folder, never a file over the size limit. */
function readName(path: string): unknown {
  try {
    const info = lstatSync(path);
    if (info.isSymbolicLink() || !info.isFile() || info.size > NAME_BYTES) return null;
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as { name?: unknown }).name : null;
  } catch {
    return null;
  }
}

/**
 * The raw session names of one folder, for one read of the board. The board module asks for a name in the middle of a row, so this cannot wait as
 * readSessionNames does. It gives the name as it stands in the file, because the mask must come before the cut (nameLookup). At most NAME_FILES files
 * are opened, each one once: a session over the limit shows as one with no name.
 */
export function checkedNames(dir: string): (sessionId: string) => unknown {
  const seen = new Map<string, unknown>();
  return (sessionId) => {
    if (!NAME_ID.test(sessionId)) return null;
    if (!seen.has(sessionId) && seen.size < NAME_FILES) seen.set(sessionId, readName(join(dir, `${sessionId}.json`)));
    return seen.get(sessionId) ?? null;
  };
}

/** Everything that a read needs, from the running app. The id list comes before the database: with no list nothing is read. */
export async function appBoardContext(): Promise<BoardContext> {
  const modules = await loadBoardModules();
  const ids = listedOrStop((await import('@/server/sources/listed-ids')).readListedIds());
  const { cleanName, identityDir } = await import('@/server/sources/identity-names');
  const { db } = await fromDatabase(() => import('@/db'));
  return {
    modules,
    ids,
    db: db.$client,
    nameOf: nameLookup(checkedNames(identityDir()), (text) => modules.mask.maskText(text, ids).text, cleanName),
    prFeed: async () => (await import('@/server/sources/pr-feed')).readPrFeed(),
  };
}

/** Runs a read of the board module. Any error is `database`, with the code of the driver for the server log. */
export async function fromDatabase<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    throw new BoardUnavailable('database', databaseCode(error));
  }
}

// ---------------------------------------------------------------- the mask

/** What the log may say of a fault in steps 2 to 5: the code of board-mask.mjs, else the class of the error. Never its message. */
const faultOf = (error: unknown): string | null => databaseCode(error) ?? (error instanceof Error ? error.constructor.name : null);

/** cleanText takes at most this much of a text, before it redacts. So a longer text ends here after a whole word: half a token has no pattern. */
const READ_MAX = 20_000;
const wholeWords = (text: string): string => (text.length <= READ_MAX ? text : text.slice(0, Math.max(0, text.lastIndexOf(' ', READ_MAX))));

/** Every text without its invisible characters. They go out before the first mask: taken out later, they would join the digits of a listed number. */
function plainDeep<T>(value: T): T {
  if (typeof value === 'string') return stripControl(value) as T;
  if (Array.isArray(value)) return value.map(plainDeep) as T;
  if (value === null || typeof value !== 'object') return value;
  // A Date or a Map stays what it is: maskDeep refuses it, and {} would hide it.
  if (![Object.prototype, null].includes(Object.getPrototypeOf(value))) return value;
  return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, plainDeep(one)])) as T;
}

/** The mask steps of the file header for one context. */
export function boardGuard({ modules: { mask }, ids, nameOf }: BoardContext) {
  const masked = (text: string): string => mask.maskText(text, ids).text;
  return {
    /**
     * Step 1: what every read of the board module gets. The module cuts a reason and a name with it, and half a token or half a session id has no pattern
     * any more. So the app's redaction runs here too, between two masks: the first needs the whole text, the second sees what the redaction joined.
     */
    readOptions: { nameOf, mask: (text: string): string => masked(cleanText(wholeWords(masked(text)), READ_MAX) ?? '') },
    /**
     * The ids that the page can open: the mask does not change them, and the token does not stand in them already. All of them go through the matcher
     * in one call, because one call for each id costs as much as the whole answer.
     */
    clearIds(all: (string | null)[]): Set<string | null> {
      let shown: (string | null)[];
      try {
        shown = mask.maskDeep(plainDeep(all), ids).value as (string | null)[];
      } catch (error) {
        throw new BoardUnavailable('mask', faultOf(error));
      }
      return new Set(all.filter((id, i) => id !== null && shown[i] === id && !id.includes(mask.TOKEN)));
    },
    /** Steps 2 to 5. */
    send<Raw, View>(raw: Raw, toView: (masked: Raw) => View): View {
      try {
        const view = toView(mask.maskDeep(plainDeep(raw), ids).value as Raw);
        const sent = mask.maskDeep(view, ids).value as View;
        if (mask.countDeep(sent, ids) === 0) return sent;
      } catch (error) {
        throw new BoardUnavailable('mask', faultOf(error));
      }
      throw new BoardUnavailable('mask'); // with no detail: an id is left
    },
  };
}

// ---------------------------------------------------------------- the rows of the view

/** A number, else null. The mask turns a listed number into the token, and a missing count is null: neither is a 0. */
export const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const word = (value: unknown): string => cleanText(value, WORD_MAX) ?? '';
const labelOf = (value: unknown): string => cleanText(value, LABEL_MAX) ?? '';

/** An id as the page shows it. It opens a card only when no step changed it. */
export function shownId(row: { id: string; openable: boolean }): { id: string; openable: boolean } {
  const id = cleanText(row.id, ID_MAX) ?? '';
  return { id, openable: row.openable && id === row.id };
}

export const toSeat = (seat: RawBoard['seat']): BoardSeat => ({ label: cleanText(seat.label, LABEL_MAX), state: seat.state, idle_min: num(seat.idle_min) });

export function toLane(row: Marked<RawLane>): BoardLane {
  // A done card and an acked reminder have no due time any more (the rule of laneCoordFields).
  const closed = row.state === 'done' || row.remind_state === 'acked';
  return {
    ...shownId(row), title: cleanText(row.title, TITLE_MAX) ?? '', track: word(row.track), state: word(row.state), band: bandOf(row.band), priority: num(row.priority),
    column: row.column, column_why: cleanText(row.column_why, REASON_MAX) ?? '', order_place: num(row.order_place), deferred: row.deferred,
    claimable: row.claimable, held_now: row.held_now,
    owner: row.owner && { label: labelOf(row.owner.label), state: row.owner.state, idle_min: num(row.owner.idle_min) },
    lease_left_s: num(row.lease_left_s), parked_until: row.parked_until, due_at: closed ? null : row.due_at, remind_state: cleanText(row.remind_state, WORD_MAX),
    branch: cleanText(row.branch, LABEL_MAX), waits_on: row.waits_on && row.waits_on.slice(0, WAITS_SHOWN).map((id) => cleanText(id, ID_MAX) ?? ''),
    waits_on_more: Math.max(0, (row.waits_on?.length ?? 0) - WAITS_SHOWN),
    counts: {
      open_notes: num(row.counts.open_notes), oldest_unacked_min: num(row.counts.oldest_unacked_min),
      open_proposals: num(row.counts.open_proposals), comments: num(row.counts.comments),
    },
    updated_at: row.updated_at, done_at: row.done_at,
  };
}

export const markEvent = (clear: Set<string | null>) => (event: RawEvent): Marked<RawEvent> => ({ ...event, openable: clear.has(event.lane_id) });

/** The card that a row belongs to. No card opens nothing. */
function shownLane({ lane_id, openable }: { lane_id: string | null; openable: boolean }): { lane_id: string | null; openable: boolean } {
  if (lane_id === null) return { lane_id, openable: false };
  const shown = shownId({ id: lane_id, openable });
  return { lane_id: shown.id, openable: shown.openable };
}

export function toEvent(event: Marked<RawEvent>): BoardEvent {
  return { id: event.id, ...shownLane(event), kind: word(event.kind), at: event.at, by: labelOf(event.by), body: cleanText(event.body, EVENT_MAX) };
}

/**
 * The pull requests that wait for Dave: ready to merge (the word READY of review-status.mjs), no draft, and no land tap of him at the present head. The feed names a
 * tap by its step, and `land` is the one step of a merge. The tap in the feed is an answer that he gave and that nothing has used yet, so it takes the
 * row away, also when the answer was "Keep open". A tap for an older head does not count. The number is text, so that the mask can see it.
 * Known limit: the feed holds only the newest tap of a pull request, so a later tap of another step at the same head brings the row back.
 */
export function readyPrsOf(feed: PrFeedView): BoardReadyPrs | null {
  if (feed.status !== 'ok') return null;
  const waiting = feed.rows.filter(({ draft, ready, tap }) => ready === true && !draft && !(tap?.step === 'land' && tap.headMatches));
  return {
    as_of: feed.exportedAt === null ? null : new Date(feed.exportedAt).toISOString(), stale: feed.stale,
    complete: !feed.capped && feed.skipped === 0 && feed.rows.every(({ draft, ready }) => draft || ready !== null),
    rows: waiting.map(({ pr, lane }) => ({ pr: `#${pr}`, lane_id: lane.kind === 'one' ? lane.id : null, openable: lane.kind === 'one' })),
  };
}

// ---------------------------------------------------------------- one board

const eachColumn = <T>(of: (key: BoardColumnKey) => T): Record<BoardColumnKey, T> =>
  Object.fromEntries(BOARD_COLUMN_KEYS.map((key) => [key, of(key)])) as Record<BoardColumnKey, T>;

/**
 * The rows of each list. readBoard gives the lists as ids and the rows apart, so they are joined here, on the raw ids. Each row is taken once, and a
 * lane that was closed between the two statements of the read (it is in `lanes` and in `done`) stands only in `done`.
 */
function joinLists(raw: RawBoard, clear: Set<string | null>) {
  const mark = (row: RawLane): Marked<RawLane> => ({ ...row, openable: clear.has(row.id) });
  const done = raw.done ?? [];
  const closed = new Set(done.map((row) => row.id));
  const open = new Map(raw.lanes.filter((row) => !closed.has(row.id)).map((row) => [row.id, mark(row)]));
  const take = (ids: string[]) => ids.flatMap((id) => {
    const row = open.get(id);
    open.delete(id);
    return row ? [row] : [];
  });
  return { columns: eachColumn((key) => take(raw.columns[key])), scheduled: take(raw.scheduled), done: done.map(mark) };
}

const toTotals = (totals: RawBoard['totals']): BoardTotals => ({
  open: num(totals.open), done: num(totals.done), scheduled: num(totals.scheduled), by_column: eachColumn((key) => num(totals.by_column[key])),
  unacked_notes: num(totals.unacked_notes), open_proposals: num(totals.open_proposals), needs_dave_proposals: num(totals.needs_dave_proposals),
});

/** The whole answer before the mask: each id has its flag, and each row stands in its list. */
function joinBoard(raw: RawBoard, project: string, known: RawBoards, ready: BoardReadyPrs | null, guard: ReturnType<typeof boardGuard>) {
  const lanes = [...raw.lanes, ...(raw.done ?? [])].map((row) => row.id);
  const clear = guard.clearIds([...lanes, ...known.boards.map((board) => board.project), ...(ready?.rows ?? []).map((row) => row.lane_id)]);
  const { schema, as_of, seat, run_order, totals, truncated } = raw;
  return {
    schema, as_of, project, seat, run_order, totals, truncated, ...joinLists(raw, clear),
    boards: known.boards.map((board) => ({ id: board.project, open: board.open, openable: clear.has(board.project) })),
    ready_prs: ready && { ...ready, rows: ready.rows.map((row) => ({ ...row, openable: clear.has(row.lane_id) })) },
  };
}

function toBoardView(masked: ReturnType<typeof joinBoard>): BoardView {
  const { run_order: order, ready_prs: ready } = masked;
  return {
    schema: num(masked.schema), as_of: masked.as_of, project: masked.project,
    boards: masked.boards.map((board) => { const { id, openable } = shownId(board); return { project: id, openable, open: num(board.open) }; }),
    seat: toSeat(masked.seat), run_order: order && { by: labelOf(order.by), at: order.at, stale: order.stale, reason: cleanText(order.reason, REASON_MAX) },
    totals: toTotals(masked.totals), columns: eachColumn((key) => masked.columns[key].map(toLane)), scheduled: masked.scheduled.map(toLane), done: masked.done.map(toLane),
    truncated: masked.truncated, ready_prs: ready && { ...ready, rows: ready.rows.map((row) => ({ pr: row.pr, ...shownLane(row) })) },
  };
}

async function readBoardView(ctx: BoardContext, project: string, known: RawBoards): Promise<BoardView> {
  const guard = boardGuard(ctx);
  const raw = await fromDatabase(() => ctx.modules.read.readBoard(ctx.db, { project, done: true, ...guard.readOptions }));
  // The page must not stop because of a feed that only adds rows to Needs Dave.
  const ready = project === PR_BOARD ? await ctx.prFeed().then(readyPrsOf, () => null) : null;
  return guard.send(joinBoard(raw, project, known, ready, guard), toBoardView);
}

/**
 * The broadcasts of one board, ascending. An event id that the mask changed cannot come back as a cursor, so the answer stops. With nothing newer there is
 * no cursor: the `after` of the request does not come back, because its masked form would tell if that number is listed.
 */
export async function readActivityView(ctx: BoardContext, project: string, after?: string): Promise<BoardActivity> {
  const guard = boardGuard(ctx);
  const raw = await fromDatabase(() => ctx.modules.read.readActivity(ctx.db, { project, after, ...guard.readOptions }));
  const events = raw.events.map(markEvent(guard.clearIds(raw.events.map((event) => event.lane_id))));
  const next_after = raw.events.length === 0 ? null : raw.next_after;
  const view = guard.send({ ...raw, next_after, events }, (masked): BoardActivity => (
    { as_of: masked.as_of, project: masked.project, events: masked.events.map(toEvent), next_after: masked.next_after, more: masked.more }));
  if (view.next_after !== next_after || view.events.some((event, i) => event.id !== raw.events[i]?.id)) throw new BoardUnavailable('mask');
  return view;
}

// ---------------------------------------------------------------- the store

type Keep<T> = (read: () => Promise<T>) => Promise<T>;

/** One kept value. Calls at the same time share one read. A good value stays for `keepMs` after it came, a failed read is not kept. */
function keeper<T>(now: () => number, keepMs: number): Keep<T> {
  let entry: { value: Promise<T>; until: number } | null = null;
  return (read) => {
    if (entry !== null && now() < entry.until) return entry.value;
    const mine = { value: read(), until: Infinity };
    entry = mine;
    mine.value.then(() => { mine.until = now() + keepMs; }, () => { if (entry === mine) entry = null; });
    return mine.value;
  };
}

/** One board has lanes, or it does not exist. An index scan on project_key (lane_project_track_priority_idx) that stops at the first row. */
const ONE_BOARD_SQL = 'SELECT 1 AS found FROM agentic_os.lane l WHERE l.project_key = $1::text LIMIT 1';

/**
 * The answers of part=board, each kept for about 3 seconds, so that open tabs do not each read the board. A key goes in only when readBoards returned it:
 * a request cannot make the store grow. A new id list empties it, because the kept answers were masked with the old one.
 */
export function createBoardStore(context: () => Promise<BoardContext>, { now = Date.now, keepMs = KEEP_MS }: { now?: () => number; keepMs?: number } = {}) {
  const views = new Map<string, Keep<BoardView>>();
  const boards = keeper<RawBoards>(now, keepMs);
  let maskedWith: string[] | null = null;
  const boardsOf = (ctx: BoardContext) => boards(() => fromDatabase(() => ctx.modules.read.readBoards(ctx.db)));
  return {
    size: (): number => views.size,
    /**
     * Is there a board with this key? The default board always counts: a new database has no lane yet. readBoards gives the first 50 boards, so a full
     * list proves nothing about a key that is not in it: then the database is asked for that one board.
     */
    async knows(project: string): Promise<boolean> {
      if (project === DEFAULT_BOARD) return true;
      const ctx = await context();
      const { boards: first } = await boardsOf(ctx);
      if (first.some((board) => board.project === project)) return true;
      if (first.length < ctx.modules.read.CAPS.boards) return false;
      return (await fromDatabase(() => ctx.db.query(ONE_BOARD_SQL, [project]))).rows.length > 0;
    },
    async board(project: string): Promise<BoardView> {
      const ctx = await context();
      const known = await boardsOf(ctx);
      const read = () => readBoardView(ctx, project, known);
      if (!known.boards.some((board) => board.project === project)) return read();
      if (ctx.ids !== maskedWith) views.clear();
      maskedWith = ctx.ids;
      const keep = views.get(project) ?? keeper<BoardView>(now, keepMs);
      views.set(project, keep);
      return keep(read);
    },
  };
}

// ---------------------------------------------------------------- the route

/** The board of the running app: one store for the process that imports this file. */
export const boardStore = createBoardStore(appBoardContext);

/** Writes the reason of a failed read to the server log: at once when it is another reason than the last one, else once a minute. Each open tab asks every 5 seconds. */
export function createFailureLog(write: (line: string) => void = console.error, now: () => number = Date.now) {
  let last = { line: '', at: 0 };
  return ({ code, detail }: BoardUnavailable): void => {
    const line = `/api/board was not read: ${code}${detail === null ? '' : ` ${detail}`}`;
    if (line === last.line && now() - last.at < LOG_AGAIN_MS) return;
    last = { line, at: now() };
    write(line);
  };
}
const logFailure = createFailureLog();

type Answer = { status: number; body: BoardView | BoardActivity | BoardCard | BoardProblem };

const problem = (status: number, code: string, error: string): Answer => ({ status, body: { error, code } });
const PARTS = ['board', 'card', 'activity'];
/** The patterns of board-read.mjs (KEY_RE, LANE_RE, ID_RE), which checks its input again. */
const PROJECT = /^[a-z0-9][a-z0-9-]{0,63}$/;
const CARD = /^[a-z0-9][a-z0-9-]{0,199}$/;
const EVENT_ID = /^[1-9][0-9]{0,17}$/;

/** The 400 of a bad input, else null. An empty value is a bad input, never "not given". */
function badInput(params: URLSearchParams): Answer | null {
  const [part, project, card, after] = ['part', 'project', 'card', 'after'].map((name) => params.get(name));
  if (part !== null && !PARTS.includes(part)) return problem(400, 'bad_part', 'the part is not board, card or activity');
  if (project !== null && !PROJECT.test(project)) return problem(400, 'bad_project', 'the project key is not valid');
  if (card !== null && !CARD.test(card)) return problem(400, 'bad_card', 'the card id is not valid');
  if (after !== null && !EVENT_ID.test(after)) return problem(400, 'bad_after', 'the event id is not valid');
  return part === 'card' && card === null ? problem(400, 'no_card_given', 'part=card needs a card id') : null;
}

/**
 * The answer of GET /api/board for one query. Each text of a problem is fixed: it repeats no input, no path and no message of the database. A key that is no
 * board gets the same 404 for each part, and no read runs: an empty board under that key would show if a number in the key is listed. A failed read
 * also goes to the server log (createFailureLog), with the code, and with the SQLSTATE or the Node error code when there is one. Without it a missing
 * read right looks the same as a database that is away.
 */
export async function answerBoard(params: URLSearchParams, reads: BoardReads, log: (reason: BoardUnavailable) => void = logFailure): Promise<Answer> {
  const bad = badInput(params);
  if (bad !== null) return bad;
  const part = params.get('part') ?? 'board';
  const project = params.get('project') ?? DEFAULT_BOARD;
  try {
    if (!(await reads.knows(project))) return problem(404, 'no_board', 'there is no such board');
    if (part === 'activity') return { status: 200, body: await reads.activity(project, params.get('after') ?? undefined) };
    if (part === 'board') return { status: 200, body: await reads.board(project) };
    const card = await reads.card(project, params.get('card') ?? '');
    return card === null ? problem(404, 'no_card', 'this board has no such card') : { status: 200, body: card };
  } catch (error) {
    const reason = error instanceof BoardUnavailable ? error : new BoardUnavailable('database', databaseCode(error));
    log(reason);
    return problem(503, reason.code, reason.message);
  }
}
