import type { BoardColumnKey } from '../../lib/board-types';
import type { HomeFacts, HomeLaneAsk, HomeReminder } from '../../lib/home-types';
import type { BoardModules } from '../sources/board-shared';

import { boardGuard, fromDatabase, type BoardContext } from './board-view';
import { REMINDER_DUE_WHERE } from './lane-coord';

/**
 * What waits for Dave on the lane boards (card app-home-page): the lanes in the column Waiting on Dave of every board, with the time of the mark, and the
 * reminders that are due. The boards come from the reads that the /board page uses (board-read.mjs), so the two pages show the same column.
 *
 * The answers are raw for the join, with one exception: the ask of a lane passes the mask before board-columns.mjs cuts it at 200 characters. home-items.ts
 * masks every text again.
 *
 * No 'server-only' here, as in board-view.ts: the pure spec imports this file in plain Node.
 */

/** One note of a lane, newest first in a list. */
export type NoteEvent = { atMs: number; note: string };

/** The notes read for each waiting lane. A mark that is older than all of them is "at least" as old as the last one. */
const NOTES_MAX = 50;
const REMINDERS_MAX = 50;

/**
 * Since when a lane asks Dave what it asks now: the first event of the unbroken run of notes that gives the same ask. `askOf` is the rule of
 * scripts/coordination/board-columns.mjs. `whole` is false when older notes exist than the ones read: then a run that reaches the end is "at least".
 */
export function askSince(ask: string, notes: readonly NoteEvent[], askOf: (note: string) => string | null, whole: boolean): { sinceMs: number | null; atLeast: boolean } {
  const other = notes.findIndex(({ note }) => askOf(note) !== ask);
  const run = other < 0 ? notes : notes.slice(0, other);
  return { sinceMs: run.at(-1)?.atMs ?? null, atLeast: run.length > 0 && other < 0 && !whole };
}

// ---------------------------------------------------------------- the notes of the waiting lanes

type LaneKey = { board: string; lane: string };
type LaneNow = {
  project_key: string; id: string; title: string | null; note: string | null; remind_state: string | null; owner_session_id: string | null;
  /** When its reminder is due. Null: it has none. */
  due_ms: string | number | null;
};
type MarkTime = { sinceMs: number | null; atLeast: boolean };
type NoteRow = { project_key: string; lane_id: string; kind: string; body: string | null; state: string | null; reason: string | null; parked: boolean; at_ms: string | number };

const KEYS_SQL = 'unnest($1::text[], $2::text[]) AS w(board, lane)';
const LANES_SQL = `SELECT l.project_key, l.id, l.title, l.note, l.remind_state, l.owner_session_id, extract(epoch FROM l.due_at) * 1000 AS due_ms
  FROM ${KEYS_SQL} JOIN agentic_os.lane l ON l.id = w.lane AND l.project_key = w.board`;

/**
 * The newest events of each lane that wrote its note: a note, a note typed on the kanban page, a state change with a note, or a park. Direct messages are no
 * notes. "e.id + 0" is on purpose: with a plain "ORDER BY e.id DESC LIMIT" Postgres can walk the whole table backwards by its key, to find the few notes of
 * one quiet lane. With the sum it reads the events of that lane from lane_event_lane_idx, and sorts those.
 */
export const NOTES_SQL = `SELECT w.board AS project_key, w.lane AS lane_id, e.kind, e.body, e.state, e.reason, e.parked, e.at_ms
  FROM ${KEYS_SQL} CROSS JOIN LATERAL (
    SELECT e.kind, e.body, e.detail->>'state' AS state, e.detail->>'reason' AS reason, COALESCE(e.detail->>'parked' = 'true', false) AS parked,
      extract(epoch FROM e.occurred_at) * 1000 AS at_ms, e.id
    FROM agentic_os.lane_event e
    WHERE e.lane_id = w.lane AND e.project_key = w.board AND e.to_session_id IS NULL
      AND (e.kind = 'note' OR (e.kind = 'kanban' AND e.detail->>'kind' = 'note')
        OR (e.kind = 'state_changed' AND (e.detail->>'parked' = 'true' OR e.body LIKE '%(%)')))
    ORDER BY e.id + 0 DESC LIMIT ${NOTES_MAX + 1}) e
  ORDER BY w.board, w.lane, e.id DESC`;

/**
 * The note that an event wrote, or null when it wrote none. A state change has its note in brackets at the end of the body (stateChange of lane.mjs). A park
 * puts its reason before the old note and takes it away again, so it is a note only while the lane is parked.
 */
export function noteOf(event: Pick<NoteRow, 'kind' | 'body' | 'state' | 'reason' | 'parked'>, lane: string, parkedNow: boolean): string | null {
  if (event.kind !== 'state_changed') return event.body;
  if (event.parked) return parkedNow ? event.reason : null;
  const start = `${lane} -> ${event.state} (`;
  return event.body !== null && event.body.startsWith(start) && event.body.endsWith(')') && event.body !== `${start}released)` ? event.body.slice(start.length, -1) : null;
}

const keyOf = (board: string, lane: string): string => `${board}/${lane}`;

/**
 * Since when a lane asks what it asks now, with its reminder. A reminder asks from its due time on. When a note broke the run of the reminder ask after the
 * due time, the start is the first note after that break. When no read note broke the run and older notes were not read, an oldest read note younger than the
 * due time gives "at least" since that note. Otherwise the start is the due time.
 */
function markTime(lane: LaneNow, notes: NoteEvent[], whole: boolean, askOf: BoardModules['columns']['askOf']): MarkTime {
  const { remind_state, due_ms } = lane;
  const ask = askOf({ note: lane.note, remind_state });
  if (ask === null) return { sinceMs: null, atLeast: false };
  const askWith = (note: string): string | null => askOf({ note, remind_state });
  const mark = askSince(ask, notes, askWith, whole);
  if (due_ms === null || askOf({ note: lane.note }) !== null) return mark;
  const dueMs = Number(due_ms);
  const broken = notes.some(({ note }) => askWith(note) !== ask);
  return mark.sinceMs !== null && mark.sinceMs > dueMs && (broken || mark.atLeast) ? mark : { sinceMs: dueMs, atLeast: false };
}

/** The time of each mark, by board and lane. The compare runs on the raw notes: two listed numbers have the same masked text. */
async function readMarks(ctx: BoardContext, keys: LaneKey[]): Promise<Map<string, { lane: LaneNow } & MarkTime>> {
  const params = [keys.map(({ board }) => board), keys.map(({ lane }) => lane)];
  const lanes = (await fromDatabase(() => ctx.db.query(LANES_SQL, params))).rows as LaneNow[];
  const events = (await fromDatabase(() => ctx.db.query(NOTES_SQL, params))).rows as NoteRow[];
  return new Map(lanes.map((lane) => {
    const mine = events.filter((row) => row.lane_id === lane.id && row.project_key === lane.project_key);
    const parkedNow = lane.note?.startsWith('PARKED until ') ?? false;
    const notes = mine.slice(0, NOTES_MAX).flatMap((row): NoteEvent[] => {
      const note = noteOf(row, lane.id, parkedNow);
      return note === null ? [] : [{ atMs: Number(row.at_ms), note }];
    });
    return [keyOf(lane.project_key, lane.id), { lane, ...markTime(lane, notes, mine.length <= NOTES_MAX, ctx.modules.columns.askOf) }];
  }));
}

// ---------------------------------------------------------------- the boards

type RawBoard = Awaited<ReturnType<BoardModules['read']['readBoard']>>;
export type LaneState = {
  asks: HomeLaneAsk[];
  facts: Extract<HomeFacts['lanes'], { ok: true }>['value'];
  /** Is the holder of the master card of the default board live? Null: that board was not read. */
  seatLive: boolean | null;
  partial: boolean;
};

const SEAT_BOARD = 'continuous-claude';
const sid8Of = (sessionId: string | null): string | null => sessionId?.slice(0, 8) ?? null;

/** The boards with an open lane, one after the other: the pool is small, and other pages read at the same time. A board that fails makes the answer partial. */
async function readBoards(ctx: BoardContext): Promise<{ boards: RawBoard[]; partial: boolean }> {
  const { read } = ctx.modules;
  const guard = boardGuard(ctx);
  const known = (await fromDatabase(() => read.readBoards(ctx.db))).boards;
  const boards: RawBoard[] = [];
  let failed: unknown = null;
  for (const { project, open } of known) {
    if (open === 0) continue;
    try {
      boards.push(await fromDatabase(() => read.readBoard(ctx.db, { project, ...guard.readOptions })));
    } catch (error) {
      failed = error;
    }
  }
  if (boards.length === 0 && failed !== null) throw failed;
  return { boards, partial: failed !== null || known.length >= read.CAPS.boards };
}

/** The lanes that wait for Dave on all boards, and the numbers behind the line Lanes. It throws when no board was read. */
export async function readLaneState(ctx: BoardContext): Promise<LaneState> {
  const { boards, partial } = await readBoards(ctx);
  const waiting = boards.flatMap((board) => {
    const why = new Map(board.lanes.map((lane) => [lane.id, lane.column_why]));
    return board.columns.waiting.map((lane) => ({ board: board.project, lane, ask: why.get(lane) ?? '' }));
  });
  const marks = waiting.length === 0 ? new Map() as Awaited<ReturnType<typeof readMarks>> : await readMarks(ctx, waiting);
  const sum = (key: BoardColumnKey): number => boards.reduce((total, board) => total + board.totals.by_column[key], 0);
  const seat = boards.find((board) => board.project === SEAT_BOARD)?.seat;
  return {
    asks: waiting.map(({ board, lane, ask }): HomeLaneAsk => {
      const mark = marks.get(keyOf(board, lane));
      return { board, lane, title: mark?.lane.title ?? lane, ask, sinceMs: mark?.sinceMs ?? null, atLeast: mark?.atLeast ?? false, holderSid8: sid8Of(mark?.lane.owner_session_id ?? null) };
    }),
    facts: { boards: boards.length, inProgress: sum('progress'), next: sum('next'), blocked: sum('blocked'), later: sum('later') },
    seatLive: seat ? seat.state === 'live' : null,
    partial,
  };
}

// ---------------------------------------------------------------- the reminders

const REMINDERS_SQL = `SELECT l.project_key, l.id, l.title, extract(epoch FROM l.due_at) * 1000 AS due_ms
  FROM agentic_os.lane l WHERE ${REMINDER_DUE_WHERE} ORDER BY l.due_at, l.id LIMIT ${REMINDERS_MAX + 1}`;

/** The reminders that are due on all boards, by the rule of `remind list --due`. An acknowledged one is not due any more. */
export async function readDueReminders(ctx: BoardContext): Promise<{ rows: HomeReminder[]; partial: boolean }> {
  const rows = (await fromDatabase(() => ctx.db.query(REMINDERS_SQL))).rows as { project_key: string; id: string; title: string | null; due_ms: string | number }[];
  return {
    rows: rows.slice(0, REMINDERS_MAX).map((row) => ({ board: row.project_key, lane: row.id, title: row.title ?? row.id, dueMs: Number(row.due_ms) })),
    partial: rows.length > REMINDERS_MAX,
  };
}
