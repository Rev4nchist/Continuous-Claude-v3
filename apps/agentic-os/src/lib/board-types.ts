/**
 * The answers of GET /api/board (card board-mcp-p2-app-read-only), as the page gets them. Types, and one pure function; no server code, so a client
 * component may import this file. The names are those of scripts/coordination/board-read.mjs, which says what each field means.
 *
 * Rules of every field
 *   - Each text is masked, redacted, free of absolute paths and cut on the server. The page shows it as text, never as HTML.
 *   - A count is a number or null. null means "not known yet" and is never a 0. Test the count, never the schema number.
 *   - A time is ISO 8601 text in UTC. A lease is in seconds, and below 0 it has lapsed. The page writes both in words.
 *   - `openable` is false when the id is not the real one (a part of it was masked). Such a row is shown and opens nothing.
 */

export const BOARD_COLUMN_KEYS = ['progress', 'next', 'waiting', 'blocked', 'later'] as const;
export type BoardColumnKey = (typeof BOARD_COLUMN_KEYS)[number];

export type BoardOwner = { label: string; state: 'live' | 'quiet' | 'ended' | 'unknown'; idle_min: number | null };

export type BoardCounts = {
  open_notes: number | null;
  oldest_unacked_min: number | null;
  open_proposals: number | null;
  comments: number | null;
};

/** One card of a list. */
export type BoardLane = {
  id: string;
  openable: boolean;
  title: string;
  track: string;
  state: string;
  band: 'P0' | 'P1' | 'P2' | null;
  priority: number | null;
  column: BoardColumnKey | 'scheduled' | 'done';
  /** Why the card is in Waiting on Dave or Blocked. '' when the column needs no reason. */
  column_why: string;
  order_place: number | null;
  deferred: boolean;
  claimable: boolean;
  held_now: boolean;
  owner: BoardOwner | null;
  lease_left_s: number | null;
  parked_until: string | null;
  due_at: string | null;
  remind_state: string | null;
  branch: string | null;
  /** The first open dependencies. null: unknown. */
  waits_on: string[] | null;
  /** How many open dependencies `waits_on` leaves out. */
  waits_on_more: number;
  counts: BoardCounts;
  updated_at: string;
  done_at: string | null;
};

export type BoardSeat = { label: string | null; state: 'live' | 'idle' | 'no_seat'; idle_min: number | null };

/** The order that the seat set. The page writes the line under the Next heading from it. */
export type BoardRunOrder = { by: string; at: string; stale: boolean; reason: string | null };

export type BoardTotals = {
  open: number | null;
  done: number | null;
  scheduled: number | null;
  by_column: Record<BoardColumnKey, number | null>;
  unacked_notes: number | null;
  open_proposals: number | null;
  needs_dave_proposals: number | null;
};

/** One entry of the board switcher. The read gives the first 50 boards by key. */
export type BoardKey = { project: string; openable: boolean; open: number | null };

/** A pull request that is ready to merge and has no answer of Dave yet at its present head. `pr` is "#N". `lane_id` null: no card, more than one, or not known. */
export type BoardReadyPr = { pr: string; lane_id: string | null; openable: boolean };

/** `as_of` is the time of the feed, which is written every 15 minutes. `complete` false: for some open pull request it is not known if it waits. */
export type BoardReadyPrs = { as_of: string | null; stale: boolean; complete: boolean; rows: BoardReadyPr[] };

/** part=board. Each lane stands in exactly one of the lists: a column, `scheduled` or `done`. */
export type BoardView = {
  schema: number | null;
  as_of: string;
  project: string;
  boards: BoardKey[];
  seat: BoardSeat;
  run_order: BoardRunOrder | null;
  totals: BoardTotals;
  columns: Record<BoardColumnKey, BoardLane[]>;
  scheduled: BoardLane[];
  done: BoardLane[];
  truncated: boolean;
  /** null: the feed of open pull requests was not read, or it is not of this board. null and `complete` false never mean "nothing waits". */
  ready_prs: BoardReadyPrs | null;
};

export type BoardEvent = {
  id: string;
  lane_id: string | null;
  /** Can the card of this event be opened? false with no card. */
  openable: boolean;
  kind: string;
  at: string;
  by: string;
  body: string | null;
};

/** part=activity. Ascending by id: the page turns the events round. Send `next_after` back as `after`. null: nothing is newer, so keep the cursor that you have. */
export type BoardActivity = { as_of: string; project: string; events: BoardEvent[]; next_after: string | null; more: boolean };

export type BoardDep = { id: string; openable: boolean; met: boolean; sha8: string | null; state: string | null };

/** part=card. The threads are null until their tables exist. */
export type BoardCard = {
  schema: number | null;
  as_of: string;
  project: string;
  seat: BoardSeat;
  lane: BoardLane & {
    fence: number | null;
    scope: string | null;
    /** Parts of the scope, by their labels. null when the scope does not name them. */
    goal: string | null;
    owns: string | null;
    never: string | null;
    note: string | null;
    rationale: string | null;
    done_when: string | null;
  };
  /** null: unknown, never "none". */
  deps: BoardDep[] | null;
  /** Newest first. */
  events: BoardEvent[];
  events_more: boolean;
  notes_total: number | null;
};

/** Every answer that is not a 200. Both texts are fixed: nothing of the request, a path or the database stands in them. */
export type BoardProblem = { error: string; code: string };

export type NeedsDaveRow =
  | { kind: 'lane'; lane: BoardLane }
  | { kind: 'reminder'; lane: BoardLane }
  | { kind: 'pr-tap'; ready: BoardReadyPr };

/** What waits for Dave: the column Waiting on Dave, each scheduled reminder that needs him, and the ready pull requests (they wait for his tap). */
export function needsDaveOf(board: Pick<BoardView, 'columns' | 'scheduled' | 'ready_prs'>): NeedsDaveRow[] {
  return [
    ...board.columns.waiting.map((lane) => ({ kind: 'lane' as const, lane })),
    ...board.scheduled.filter((lane) => lane.remind_state === 'needs_dave').map((lane) => ({ kind: 'reminder' as const, lane })),
    ...(board.ready_prs?.rows ?? []).map((ready) => ({ kind: 'pr-tap' as const, ready })),
  ];
}
