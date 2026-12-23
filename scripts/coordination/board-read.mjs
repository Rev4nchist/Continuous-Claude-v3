/**
 * board-read -- the ONE module that reads a lane board for other programs: the board MCP server (contract K6) and the /board page (contract K7).
 * It holds the SQL. A caller adds only its policy, its paging and its view shape (decision J1 of the board build proposal, 2026-12-21).
 *
 * STATE: built for migration 0006. With 0007 applied `schema` is 7, and the 0007 fields stay null until P3 and P5 fill them.
 *
 * RULES OF EVERY READ
 *   1. `db` is any object with query(sql, params) that resolves to { rows }: a pg Client or a pg Pool. The read opens and closes no connection, starts
 *      no transaction and runs its statements one after another. It never writes, and the SELECT-only role agentic_os_app is enough.
 *      From about 500 open lanes Postgres compiles the lane query first (JIT): 40 ms for 3 ms of work. A caller can turn that off on its connection.
 *   2. One board. `project` is required and nothing falls back to a default board. No answer and no error text names another board or its cards.
 *      A card of another board reads as null, the same as a card that does not exist. readBoards is the one exception, and the MCP must not call it.
 *   3. Direct messages (lane_event.to_session_id IS NOT NULL) never leave this module: no row, no count, no text.
 *   4. No field holds a full session id. A session is a label: "name #id8", or "#id8" with no name (session-label.mjs). A FREE text can quote one.
 *   5. The column and label rules cut reasons and session names here. Callers that publish board data must pass mask(text) to readBoard,
 *      readCard and readActivity to mask those inputs before the cuts. Run maskDeep and countDeep on the whole result before further cuts.
 *      Mask shortened text again and check the final answer.
 *   6. A key is only added, never renamed or removed. CONTRACT_VERSION goes up when a key changes its meaning. A caller that loads this file at run
 *      time (the app can run an older build) compares the number and stops when it differs.
 *   7. An input that breaks a rule below throws an Error with code 'BAD_INPUT' and a fixed text that never repeats the input.
 *   8. No field holds a PR number as a JSON number or as bare text: write it as "#N", so that the mask can see it. The mask leaves a bare short number as
 *      it is, in both forms, because lease seconds and counters look the same. lane_event.detail is never returned. board-mask.test.mjs holds the closed
 *      list of number fields: a new number field goes on that list first.
 *
 * WORDS IN THE FIELD NOTES
 *   FREE  text that a person or an agent wrote. The caller masks it. The MCP also wraps it as untrusted_text.
 *   KEY   an id that a person typed (a lane id, a board key) or a sha. The mask pass can change it: such a row cannot be opened. Never wrapped.
 *   CODE  a fixed word, a number, a boolean or a time that code made. The mask pass still covers it (rule 5).
 *   TIME  CODE: ISO 8601 text in UTC with milliseconds, from the database clock. The caller formats it.
 *   ID    CODE: a row id as a string of digits, ^[1-9][0-9]{0,17}$. The column is a bigint and pg returns it as text.
 *   0007  null until migration 0007 is applied AND the card that fills it has landed (P3 for notes, P5 for proposals and comments). Never a made-up 0.
 *   [K7] the page uses it. [K6] an MCP tool uses it. [both] both do.
 *
 * CAPS AND PAGES (numbers in CAPS)
 *   readBoard     the open lanes, at most 500, in the shared lane order. The columns are worked out over ALL open lanes before the cut. The cut starts at
 *                 the end of the order and skips every lane whose column is progress, next, waiting or scheduled. So Next is always whole in `lanes`, and `lanes` is longer
 *                 than 500 only when those four alone are. No cursor: the page shows all of them and the MCP pages by offset over `lanes`.
 *                 Done lanes: the last 7 days, newest first, at most 30, on request.
 *   readCard      one card. Events: the newest 30, newest first. Notes, proposals and comments: the newest 20 each, newest first. No cursor. `more`
 *                 says which list was cut. A reply can be in the list when its parent is not.
 *   readActivity  1 to 100 events, 30 when not given, always ascending by id. No `after`: the newest `limit` events. With `after`: the oldest `limit`
 *                 events above it. Send next_after back as `after`. Known limit, the same as `lane.mjs inbox`: ids are given at insert and seen at
 *                 commit, so an event that commits late can stay below the cursor.
 *   readBoards    at most 50 keys, by key.
 *   board_next has no read of its own: take columns.next of readBoard and look each id up in `lanes`.
 *
 * WHERE K6 AND K7 DISAGREE, AND THE SHAPE CHOSEN
 *   D1  Row ids: string (K6), number (K7). String: pg returns a bigint as text, and no caller does sums with an id.
 *   D2  Names: snake_case (K6), camelCase (K7). snake_case: the same keys as `lane.mjs board --json`, so the parity check compares key by key.
 *   D3  Counts: one object or null (K6), numbers that are never null (K7). Each count is a number or null: the tables come in P3, the last counts in P5.
 *   D4  Holder: name plus live (K6), label plus live/quiet/ended/unknown (K7). One `owner` object with the four states. K6 live = owner.state 'live'.
 *   D5  Live: 5 minutes (the lane CLI, K6), 15 minutes (the app today, K7). 5 minutes: the claim rule and the columns use it. idle_min lets the page
 *       draw a softer edge.
 *   D6  Lease: seconds, never negative (K6), text plus a lapsed flag (K7). Signed seconds: below 0 is lapsed, so one number gives both.
 *   D7  Times: ISO (K6), Chicago text (K7). ISO: text cannot be sorted or aged. The page formats it.
 *   D8  Seat: label plus alive (K6), label plus state plus idle minutes (K7). The K7 shape. K6 alive = state 'live'.
 *   D9  Done lanes: all of them on `all` (K6), a strip (K7). The strip of the phone page, plus the total: 887 done lanes (2026-12-22) do not fit an answer.
 *   D10 List size: 20 by offset (K6), the whole board (K7). The whole open board. The MCP pages over it: one query and one cache entry.
 *   D11 Card events: public only (K6), the last 30 of any kind (K7). Public only: rule 3.
 *   D12 Activity: ascending broadcasts (K6), a feed that also holds 0007 events (K7). Ascending broadcasts. The 0007 events are direct messages to the
 *       seat; the page adds the note and proposal rows by time.
 *   D13 Dependencies: id and met (K6), plus sha8 and state (K7). The K7 shape. The MCP drops what it does not show.
 *   D14 Note status: both plans hold no_seat and escalated. Neither is a status (J14): read route_seat and escalations.
 *   D15 Threads on a card: 20 (K6), no cap (K7). 20 with a `more` flag.
 *   D16 `more`: one flag (K6), none (K7). One flag for each list. K6 more = any of them.
 *   D17 scope, session note, rationale, done_when and the reason of a column: left out for counts-only clients (K6), needed (K7). All returned.
 *       board_card shows them too, masked and wrapped (lead ruling R9). board_list and board_next leave them out because of size.
 *   D18 Open dependencies: a list (K6 and K7), and unknown when table lane_dep is missing. null means unknown, never "none" (the render-board rule).
 *   D19 Run order: none (K6), one line of text (K7). The facts, not the line: the page writes the line with orderLine of board-columns.mjs.
 *   D20 Proposal `mine`: K6 only. null when the caller gives no `viewer`.
 *   D21 The count of all notes of a card: K6 only. notes_total, so the MCP can say how many the cap of 20 left out.
 *
 * HOW K7 GETS THE FIELDS THAT ARE NOT HERE
 *   isClaimable = claimable; reclaimable = owner !== null && !held_now; leaseLapsed = lease_left_s < 0; dueChip = dueChip() of board-scheduled-view.mjs,
 *   and no due time on a lane that is done or whose remind_state is 'acked'; waitsOnMore = waits_on past the first 10; owns and never = the page's own
 *   parser over scope; routeTarget = seat plus lane.owner; has0007 = schema === 7; waitingLanes = columns.waiting; doneTotal = totals.done;
 *   inboxUnacked = totals.unacked_notes; database and openPrTaps are not lane data: the page reads them itself.
 */

import { TOKEN } from './board-mask.mjs';
import { ORDER_SQL, blockedReasonSql, columnOf, isClaimable, orderFromEvent, orderLine, placeBoard } from './board-columns.mjs';
import { DONE_DAYS, DONE_MAX, DONE_SQL, pickDone } from './board-done-view.mjs';
import { splitScheduled } from './board-scheduled-view.mjs';
import { landedShaSql, laneMetSql, waitsOnSql } from './lane-dep.mjs';
import { laneOrderSql } from './lane-sort.mjs';
import { label, readIdentity } from './session-label.mjs';

/** Goes up when a key changes its meaning (rule 6). */
export const CONTRACT_VERSION = 1;

/** The caps of the reads. */
export const CAPS = Object.freeze({
  open_lanes: 500, done_lanes: DONE_MAX, done_days: DONE_DAYS, card_events: 30, card_thread: 20, activity: 100, activity_default: 30, boards: 50,
});

/**
 * @typedef {{ query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> }} Db
 *
 * @typedef {'progress'|'next'|'waiting'|'blocked'|'later'} ColumnKey  The keys of BOARD_COLUMNS (board-columns.mjs), in page order.
 *
 * @typedef {object} Owner  The session that holds a lane.
 * @property {string} label  FREE. Session name plus "#id8". Source: lane.owner_session_id and the identity file. [both]
 * @property {'live'|'quiet'|'ended'|'unknown'} state  CODE. unknown: no sessions row, or one with no signal. ended: sessions.ended_at is the newest signal
 *   (it wins over live). live: a signal in the last 5 minutes (GREATEST(last_heartbeat, last_activity_at)). quiet: any other. [both]
 * @property {number|null} idle_min  CODE. Whole minutes since the last signal. null when state is unknown. [K7]
 *
 * @typedef {object} LaneCounts  What waits on one card. Every field: 0007.
 * @property {number|null} open_notes  CODE. Notes with no ack yet (status open or seen). Source: dave_note. [both]
 * @property {number|null} oldest_unacked_min  CODE. Whole minutes since the oldest of them was made. Also null when open_notes is 0. [K7]
 * @property {number|null} open_proposals  CODE. Status open or needs_dave. Source: board_proposal. [both]
 * @property {number|null} comments  CODE. Comments that are not deleted. Source: card_comment. [both]
 *
 * @typedef {object} LaneRow  One card, as a list shows it.
 * @property {string} id  KEY. lane.id. [both]
 * @property {string} title  FREE. lane.title. [both]
 * @property {string} track  FREE. lane.track. [K6]
 * @property {string} state  CODE. lane.state: backlog, ready, active, blocked, review or done. The database does not check the word. [both]
 * @property {'P0'|'P1'|'P2'|null} band  CODE. lane.band. null: Unsorted. [both]
 * @property {number} priority  CODE. lane.priority, the drag rank. Lower runs first. [both]
 * @property {ColumnKey|'scheduled'|'done'} column  CODE. splitScheduled and placeBoard, the same value as `board --json`. [both]
 * @property {string} column_why  FREE. Why the card is in Waiting on Dave or Blocked. It can quote the session note. '' when the column needs no reason. [both]
 * @property {number|null} order_place  CODE. 1-based place in the run order. null outside Next, and in Next for a card that the run order does not name. [both]
 * @property {boolean} deferred  CODE. Put aside on purpose (the later list). [K7]
 * @property {boolean} claimable  CODE. isClaimable of board-columns.mjs: what `lane.mjs next` may offer. false on a done lane. [both]
 * @property {boolean} held_now  CODE. The lane has an owner and is not reclaimable (lane.mjs reclaimableSql). A quiet owner inside its lease still holds. [K7]
 * @property {Owner|null} owner  null: nobody holds it. [both]
 * @property {number|null} lease_left_s  CODE. Whole seconds to lane.lease_expires_at. Below 0: lapsed. null: no owner or no lease. [both]
 * @property {string|null} parked_until  TIME. The lease end of a parked lane: an owner, and more than 91 minutes left, rounded as the CLI rounds. null: not parked. [K7]
 * @property {string|null} due_at  TIME. lane.due_at. null: not a reminder. [K7]
 * @property {'scheduled'|'due'|'needs_dave'|'failed'|'acked'|null} remind_state  CODE. lane.remind_state. null: not a reminder. [K7]
 * @property {string|null} branch  FREE. lane.branch. [K7]
 * @property {string[]|null} waits_on  KEY. The open dependencies, sorted (waitsOnSql of lane-dep.mjs). []: none, and always [] on a done lane. null: table
 *   lane_dep is missing, so unknown. [both]
 * @property {LaneCounts} counts  Always present. Its fields can be null. [both]
 * @property {number} fence  CODE. lane.fence, up by one on each change of owner. [K7]
 * @property {string} updated_at  TIME. lane.updated_at. [both]
 * @property {string|null} done_at  TIME. When it was marked done (DONE_SQL), else lane.updated_at. null on an open lane. [K7]
 *
 * @typedef {object} Seat  The holder of the master card (re-program) of this board.
 * @property {string|null} label  FREE. As Owner.label. null: no seat. [both]
 * @property {'live'|'idle'|'no_seat'} state  CODE. live: as Owner.state. idle: any other seat. no_seat: nobody holds the card, or the board has none. [both]
 * @property {number|null} idle_min  CODE. Whole minutes since the last signal. null: no seat, or no sessions row. The page draws its 2 hour line with it. [K7]
 *
 * @typedef {object} RunOrder  The order that the seat set (`lane.mjs order set`): the newest lane_event of kind `order`.
 * @property {string} by  FREE. Label of the session that set it. [K7]
 * @property {string} at  TIME. lane_event.occurred_at. [K7]
 * @property {boolean} stale  CODE. Older than ORDER_STALE_HOURS (24). [K7]
 * @property {string|null} reason  FREE. The --reason text. [K7]
 *
 * @typedef {object} Totals  Counts of the whole board, before any cap.
 * @property {number} open  CODE. Lanes that are not done. [both]
 * @property {number} done  CODE. Every done lane, not only the ones in `done`. [K7]
 * @property {number} scheduled  CODE. [K7]
 * @property {Record<ColumnKey, number>} by_column  CODE. [K7]
 * @property {number|null} unacked_notes  CODE. 0007. Notes with no ack, board notes (no card) included. [K7]
 * @property {number|null} open_proposals  CODE. 0007. Status open or needs_dave. [K7]
 * @property {number|null} needs_dave_proposals  CODE. 0007. Status needs_dave only. [K7]
 *
 * @typedef {object} BoardRead
 * @property {6|7} schema  CODE. 7 when the three tables of migration 0007 exist, else 6. [both]
 * @property {string} as_of  TIME. The database clock of this read. [both]
 * @property {string} project  KEY. The board key that was asked for. [both]
 * @property {Seat} seat  [both]
 * @property {RunOrder|null} run_order  null: no order set, or a cleared one. [K7]
 * @property {LaneRow[]} lanes  The open lanes in the shared lane order: band, due time, priority, id (laneOrderSql of lane-sort.mjs). At most 500, with the
 *   cut rule above. [both]
 * @property {Record<ColumnKey, string[]>} columns  KEY. The lane ids of each column, in page order (run order first in Next). Only ids that are in `lanes`. [both]
 * @property {string[]} scheduled  KEY. The lane ids of the Scheduled strip, by due time. Only ids that are in `lanes`. [both]
 * @property {LaneRow[]|null} done  Newest first, the last 7 days, at most 30. null: not asked for. [both]
 * @property {Totals} totals  [both]
 * @property {boolean} truncated  CODE. The board has more open lanes than `lanes` holds. [both]
 *
 * @typedef {LaneRow & CardText} CardLane
 *
 * @typedef {object} CardText  The long texts of one card. They are only in readCard.
 * @property {string|null} scope  FREE. lane.scope. It holds file paths. [both]
 * @property {string|null} note  FREE. lane.note, the session note. [both]
 * @property {string|null} rationale  FREE. lane.rationale. [both]
 * @property {string|null} done_when  FREE. lane.done_when. [both]
 *
 * @typedef {object} Dep  One dependency of a card, open or met.
 * @property {string} id  KEY. lane_dep.depends_on. [both]
 * @property {boolean} met  CODE. laneMetSql of lane-dep.mjs: done, with a merged sha. [both]
 * @property {string|null} sha8  KEY. The first 8 characters of the merged sha. null: not met. [K7]
 * @property {string|null} state  CODE. The state of that lane. null: this board has no such lane. [K7]
 *
 * @typedef {object} EventRow  One broadcast of the board (rule 3).
 * @property {string} id  ID. lane_event.id. [both]
 * @property {string|null} lane_id  KEY. null: a message to the whole board. [both]
 * @property {string} kind  CODE. claimed, released, state_changed, note, done, seeded, band, kanban, reminder, order and others. The database does not check the word. [both]
 * @property {string} at  TIME. lane_event.occurred_at. [both]
 * @property {string} by  FREE. Label of the sender. [both]
 * @property {string|null} body  FREE. lane_event.body, whole. lane_event.detail is never returned. [both]
 *
 * @typedef {object} NoteRow  One note that Dave typed (dave_note).
 * @property {string} id  ID. [both]
 * @property {string|null} lane_id  KEY. null: a note to the board. [both]
 * @property {string|null} parent_id  ID. The note that this one answers. [both]
 * @property {'note'|'question'|'request'} kind  CODE. [both]
 * @property {'ui'|'phone'} source  CODE. [K7]
 * @property {'open'|'seen'|'acked'|'answered'|'closed'} status  CODE. The generated column. [both]
 * @property {string} body  FREE. [both]
 * @property {string|null} reply  FREE. The answer of the seat. [both]
 * @property {string|null} route_seat  FREE. Label of the seat that the note went to. null: no seat at that time. [K7]
 * @property {number} escalations  CODE. 0, 1 (sent again at 20 minutes) or 2 (toast at 60 minutes). [K7]
 * @property {string|null} acked_by  FREE. Label. [K7]
 * @property {string} created_at  TIME. K6 age_s = as_of minus this. [both]
 * @property {string|null} seen_at  TIME. [K7]
 * @property {string|null} acked_at  TIME. [K7]
 * @property {string|null} reply_at  TIME. [K7]
 * @property {string|null} closed_at  TIME. [K7]
 *
 * @typedef {object} ProposalFields  Only these keys, and only the ones that were given.
 * @property {string} [scope]  FREE. [K7]
 * @property {string} [done_when]  FREE. [K7]
 * @property {string} [rationale]  FREE. [K7]
 * @property {'P0'|'P1'|'P2'} [suggested_band]  CODE. [K7]
 * @property {string[]} [depends_on]  KEY. [K7]
 *
 * @typedef {object} ProposalRow  One proposal of an agent (board_proposal).
 * @property {string} id  ID. [both]
 * @property {string|null} lane_id  KEY. [both]
 * @property {'new_card'|'card_edit'|'add_dependency'|'state_request'|'close_request'|'band_request'|'question'} kind  CODE. [both]
 * @property {'open'|'needs_dave'|'accepted'|'rejected'|'withdrawn'} status  CODE. [both]
 * @property {string|null} title  FREE. [both]
 * @property {string} body  FREE. [both]
 * @property {ProposalFields} fields  {} when none was given. [K7]
 * @property {string} by  FREE. The actor ("ext-desk"), or the label of a session. [both]
 * @property {boolean|null} mine  CODE. Same actor and origin as `viewer`. null: no viewer given. [K6]
 * @property {string} created_at  TIME. [both]
 * @property {string|null} decided_by  FREE. Label. [K7]
 * @property {string|null} decided_at  TIME. [K7]
 * @property {string|null} decided_verb  FREE. The lane command that the seat says it ran. [K7]
 * @property {string|null} decision_note  FREE. [both]
 *
 * @typedef {object} CommentRow  One comment of an agent (card_comment).
 * @property {string} id  ID. [both]
 * @property {string} lane_id  KEY. [both]
 * @property {string|null} parent_id  ID. [both]
 * @property {string} by  FREE. As ProposalRow.by. [both]
 * @property {string|null} body  FREE. null when deleted: the text does not leave the database. [both]
 * @property {string} created_at  TIME. [both]
 * @property {boolean} deleted  CODE. [both]
 *
 * @typedef {object} CardMore  true: the list was cut at its cap.
 * @property {boolean} events  CODE. [both]
 * @property {boolean} notes  CODE. false while `notes` is null. [both]
 * @property {boolean} proposals  CODE. false while `proposals` is null. [both]
 * @property {boolean} comments  CODE. false while `comments` is null. [both]
 *
 * @typedef {object} CardRead
 * @property {6|7} schema  CODE. As BoardRead.schema. [both]
 * @property {string} as_of  TIME. [both]
 * @property {string} project  KEY. [both]
 * @property {Seat} seat  [K7]
 * @property {CardLane} lane  The LaneRow keys and the CardText keys in one object. A done card also gets them, whatever its age. [both]
 * @property {Dep[]|null} deps  By id. null: table lane_dep is missing, so unknown. [both]
 * @property {EventRow[]} events  Newest first, at most 30. [both]
 * @property {NoteRow[]|null} notes  0007 (P3). Newest first, at most 20. [both]
 * @property {number|null} notes_total  CODE. 0007 (P3). Every note of this card in every status, before the cap of 20. null exactly when `notes` is null. [K6]
 * @property {ProposalRow[]|null} proposals  0007 (P5). Newest first, at most 20. [both]
 * @property {CommentRow[]|null} comments  0007 (P5). Newest first, at most 20. [both]
 * @property {CardMore} more  [both]
 *
 * @typedef {object} ActivityRead
 * @property {string} as_of  TIME. [both]
 * @property {string} project  KEY. [both]
 * @property {EventRow[]} events  Ascending by id. The page turns them round. [both]
 * @property {string|null} next_after  ID. Send it back as `after`. The id of the last event here, else the `after` that was given, else null. [both]
 * @property {boolean} more  CODE. The board has events above next_after now. Always false with no `after`. [both]
 *
 * @typedef {object} BoardsRead
 * @property {string} as_of  TIME. [K7]
 * @property {{ project: string, open: number }[]} boards  project: KEY. open: CODE, the lanes that are not done. Every board that has a lane, by key. [K7]
 *
 * @typedef {(sessionId: string) => string|null} NameOf  The name of a session, or null. Not given: the identity files (session-label.mjs).
 */

// ---------------------------------------------------------------- rules that stand only inside lane.mjs
// lane.mjs runs its command at import, so nothing can import from it. These lines mirror it. Change both in one commit.

/** The master card of a program board: its holder is the seat. lane.mjs MASTER_CARD. */
const MASTER_CARD = 're-program';
/** A lane is parked when its lease ends more than this many minutes from now. lane.mjs laneLine: LEASE_MINUTES + 1. */
const PARK_MINUTES = 91;

/**
 * SQL boolean: lane l has an owner and is not reclaimable (lane.mjs reclaimableSql and COLUMN_FIELDS_SQL). A lane is reclaimable when its lease has
 * ended AND its owner gave no signal for 5 minutes.
 */
const HELD_NOW_SQL = `(l.owner_session_id IS NOT NULL AND NOT (
    (l.lease_expires_at IS NULL OR l.lease_expires_at < now())
    AND NOT EXISTS (SELECT 1 FROM public.sessions s WHERE s.id = l.owner_session_id
      AND GREATEST(s.last_heartbeat, s.last_activity_at) > now() - interval '5 minutes')))`;

/** SQL: state and idle minutes of the session row o (a LEFT JOIN). The ended rule is that of quietCount in lane.mjs. The columns hold UTC with no zone. */
const SIGNAL_SQL = `CASE WHEN GREATEST(o.last_heartbeat, o.last_activity_at) IS NULL THEN 'unknown'
      WHEN COALESCE(o.ended_at >= GREATEST(o.last_heartbeat, COALESCE(o.last_activity_at, o.last_heartbeat)), false) THEN 'ended'
      WHEN GREATEST(o.last_heartbeat, o.last_activity_at) > now() - interval '5 minutes' THEN 'live' ELSE 'quiet' END AS owner_state,
    floor(extract(epoch FROM (now() AT TIME ZONE 'UTC') - GREATEST(o.last_heartbeat, o.last_activity_at)) / 60)::int AS owner_idle_min`;

// ---------------------------------------------------------------- input

const KEY_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** A lane id. lane.mjs (BOARD_KEY_RE) sets no length limit, so this one is only a bound on the input. */
const LANE_RE = /^[a-z0-9][a-z0-9-]{0,199}$/;
const ID_RE = /^[1-9][0-9]{0,17}$/;

/** Rule 7: a fixed text and a code. The input is never repeated. */
function badInput(text) {
  return Object.assign(new Error(`board-read: ${text}`), { code: 'BAD_INPUT' });
}

/** @param {unknown} value @param {string} name */
function checkKey(value, name, form = KEY_RE) {
  if (typeof value !== 'string' || !form.test(value)) throw badInput(`${name} is not a valid key`);
  return value;
}

// ---------------------------------------------------------------- values

const iso = (v) => (v === null || v === undefined ? null : new Date(v).toISOString());

/** Minutes since the last signal. null: no signal at all. A signal a moment ahead of the database clock counts as now. */
const idleMin = (row) => (row.owner_idle_min === null ? null : Math.max(0, row.owner_idle_min));

/** Labels for one read: each session is looked up once. label() keeps the one format "name #id8". */
function labeller(nameOf, mask) {
  const seen = new Map();
  const make = (id) => {
    if (!nameOf && !mask) return label(id);
    const raw = nameOf ? nameOf(id) : readIdentity(id)?.name;
    const name = mask && typeof raw === 'string' ? mask(raw) : raw;
    return label(id, new Map([[id, { name }]]));
  };
  return (id) => {
    if (!seen.has(id)) seen.set(id, make(id));
    return seen.get(id);
  };
}

/** The database clock, and which tables exist. to_regclass gives NULL for a missing table, never an error. */
const FACTS_SQL = `SELECT now() AS now, to_regclass('agentic_os.lane_dep') IS NOT NULL AS has_dep,
  (to_regclass('agentic_os.dave_note') IS NOT NULL AND to_regclass('agentic_os.board_proposal') IS NOT NULL
    AND to_regclass('agentic_os.card_comment') IS NOT NULL) AS has_0007`;

async function readFacts(db) {
  const r = (await db.query(FACTS_SQL)).rows[0];
  return { now: new Date(r.now), hasDep: r.has_dep === true, schema: /** @type {6|7} */ (r.has_0007 === true ? 7 : 6) };
}

// ---------------------------------------------------------------- lanes

/** The one SELECT list of a lane. note, blocked_reason and held_now feed the column rule. Without table lane_dep waits_on is NULL: unknown. */
const laneSelect = (hasDep) => `SELECT l.id, l.title, l.track, l.state, l.band, l.priority, l.note, l.branch, l.fence, l.due_at, l.remind_state,
    l.updated_at, l.owner_session_id, l.lease_expires_at, ${HELD_NOW_SQL} AS held_now, ${blockedReasonSql('l')} AS blocked_reason,
    ${hasDep ? waitsOnSql('l') : 'NULL::text[]'} AS waits_on, ${SIGNAL_SQL}
  FROM agentic_os.lane l LEFT JOIN public.sessions o ON o.id = l.owner_session_id
  WHERE l.project_key = $1::text`;
const openSql = (hasDep) => `${laneSelect(hasDep)} AND l.state <> 'done' ORDER BY ${laneOrderSql('l')}`;
const byIdSql = (hasDep) => `${laneSelect(hasDep)} AND l.id = ANY($2::text[])`;
const CARD_TEXT_SQL = `SELECT l.state, l.scope, l.note, l.rationale, l.done_when FROM agentic_os.lane l WHERE l.project_key = $1::text AND l.id = $2::text`;
const DONE_LIST_SQL = `SELECT l.id, l.state, l.updated_at FROM agentic_os.lane l WHERE l.project_key = $1::text AND l.state = 'done'`;

/** Seconds and minutes to the end of the lease; null with no owner or no lease. The minutes round as the CLI rounds them. */
function leaseOf(row, now) {
  if (!row.owner_session_id || row.lease_expires_at === null) return { left: null, parked: null };
  const ms = new Date(row.lease_expires_at).getTime() - now.getTime();
  return { left: Math.floor(ms / 1000), parked: Math.round(ms / 60000) > PARK_MINUTES ? iso(row.lease_expires_at) : null };
}

/** @returns {LaneCounts} A new object each time: a caller masks and may change its copy. */
const noCounts = () => ({ open_notes: null, oldest_unacked_min: null, open_proposals: null, comments: null });

/** @returns {LaneRow} The answer row. "place" holds what the column rule said about it. */
function toLane(row, place, { now, name }) {
  const lease = leaseOf(row, now);
  return {
    id: row.id, title: row.title, track: row.track, state: row.state, band: row.band, priority: row.priority,
    column: place.column, column_why: place.why, order_place: place.order, deferred: place.deferred,
    claimable: row.state !== 'done' && isClaimable(row, now.getTime()), held_now: row.held_now === true,
    owner: row.owner_session_id ? { label: name(row.owner_session_id), state: row.owner_state, idle_min: idleMin(row) } : null,
    lease_left_s: lease.left, parked_until: lease.parked, due_at: iso(row.due_at), remind_state: row.remind_state, branch: row.branch,
    waits_on: row.state === 'done' ? [] : row.waits_on, counts: noCounts(), fence: row.fence, updated_at: iso(row.updated_at) ?? '', done_at: place.doneAt ?? null,
  };
}

const donePlace = (at) => ({ column: 'done', why: '', order: null, deferred: false, doneAt: iso(at) });

/**
 * The column of every open lane, as withColumns in lane.mjs puts the parts together: the scheduled lanes come out first, placeBoard gets the rest.
 * Returns { placeOf(row), columns, scheduled } over ALL rows, before any cut.
 */
function placeOpen(rows, order, now, mask) {
  const { scheduled, rest } = splitScheduled(rows, now);
  const { columns, facts } = placeBoard(rest, order);
  const placeOf = (row, withReason = true) => {
    const f = facts.get(row.id);
    if (!f) return { column: 'scheduled', why: '', order: null, deferred: false };
    let why = f.why;
    if (mask && why && withReason) {
      // A replacement can change which rule matches. Never change the actual column
      // or quote a reason for another column. Mask before the rule clips its inputs.
      const display = columnOf({
        ...row,
        note: typeof row.note === 'string' ? mask(row.note) : row.note,
        blocked_reason: typeof row.blocked_reason === 'string' ? mask(row.blocked_reason) : row.blocked_reason,
        waits_on: row.waits_on?.map((id) => mask(id)) ?? null,
      }, order);
      why = display.column === f.column ? display.why : TOKEN;
    }
    return { column: f.column, why, order: f.column === 'next' ? f.place : null, deferred: f.deferred };
  };
  return { placeOf, columns, scheduled: scheduled.map((e) => e.lane.id) };
}

/** What the cut never drops: the work of now, and each card that waits for Dave or for its time. Only blocked and later can lose cards. */
const KEPT = new Set(['progress', 'next', 'waiting', 'scheduled']);

/** The cut of CAPS AND PAGES: from the end of the order, and never a lane whose column is in KEPT. */
function cutOpen(rows, placeOf) {
  let over = rows.length - CAPS.open_lanes;
  if (over <= 0) return rows;
  const kept = [];
  for (let i = rows.length - 1; i >= 0; i--) {
    if (over > 0 && !KEPT.has(placeOf(rows[i], false).column)) over -= 1;
    else kept.push(rows[i]);
  }
  return kept.reverse();
}

/** The newest done lanes (pickDone of board-done-view.mjs picks them), each as a full row. */
async function readDone(db, project, ctx) {
  const list = (await db.query(DONE_LIST_SQL, [project])).rows;
  const doneAt = new Map((await db.query(DONE_SQL, [project])).rows.map((r) => [r.id, r.done_at]));
  const { shown } = pickDone(list, doneAt, ctx.now);
  if (!shown.length) return [];
  const full = new Map((await db.query(byIdSql(ctx.hasDep), [project, shown.map((e) => e.lane.id)])).rows.map((r) => [r.id, r]));
  // A lane that opened again between two statements is no longer done: it is left out.
  return shown.filter((e) => full.get(e.lane.id)?.state === 'done').map((e) => toLane(full.get(e.lane.id), donePlace(e.at), ctx));
}

// ---------------------------------------------------------------- seat and run order

const SEAT_SQL = `SELECT l.owner_session_id, ${SIGNAL_SQL}
  FROM agentic_os.lane l LEFT JOIN public.sessions o ON o.id = l.owner_session_id
  WHERE l.project_key = $1::text AND l.id = '${MASTER_CARD}'`;

/** @returns {Promise<Seat>} */
async function readSeat(db, project, name) {
  const r = (await db.query(SEAT_SQL, [project])).rows[0];
  if (!r || !r.owner_session_id) return { label: null, state: 'no_seat', idle_min: null };
  return { label: name(r.owner_session_id), state: r.owner_state === 'live' ? 'live' : 'idle', idle_min: idleMin(r) };
}

const readOrder = async (db, project) => orderFromEvent((await db.query(ORDER_SQL, [project])).rows[0]);

/** @returns {RunOrder|null} */
function toRunOrder(order, now, name) {
  if (!order) return null;
  return { by: order.by ? name(order.by) : '#--------', at: order.at, stale: orderLine(order, now.getTime(), '').stale, reason: order.reason };
}

// ---------------------------------------------------------------- events

/** The columns of a broadcast. detail is never selected (EventRow.body). The filter to_session_id IS NULL is rule 3: every event query has it. */
const EVENT_SELECT = `SELECT e.id, e.lane_id, e.kind, e.occurred_at, e.session_id, e.body FROM agentic_os.lane_event e
  WHERE e.project_key = $1::text AND e.to_session_id IS NULL`;

/** @returns {(e: any) => EventRow} */
const toEvent = (name) => (e) => ({ id: String(e.id), lane_id: e.lane_id, kind: e.kind, at: iso(e.occurred_at) ?? '', by: name(e.session_id), body: e.body });

// ---------------------------------------------------------------- reads

/**
 * One board: its open lanes, each with its column, the seat, the run order and the totals. A key with no lane gives empty lists, not an error.
 * Used by: K7 columns, list and Needs Dave; K6 board_list, board_next and board_whoami (schema only).
 * @param {Db} db
 * @param {{ project: string, done?: boolean, nameOf?: NameOf, mask?: (text: string) => string }} opts  project: ^[a-z0-9][a-z0-9-]{0,63}$. done: also fill `done` (default false).
 * @returns {Promise<BoardRead>}
 */
export async function readBoard(db, opts) {
  const project = checkKey(opts?.project, 'project');
  const facts = await readFacts(db);
  const ctx = { ...facts, mask: opts.mask, name: labeller(opts.nameOf, opts.mask) };
  const order = await readOrder(db, project);
  const open = (await db.query(openSql(ctx.hasDep), [project])).rows;
  const { placeOf, columns, scheduled } = placeOpen(open, order, ctx.now, ctx.mask);
  const lanes = cutOpen(open, placeOf);
  const inAnswer = new Set(lanes.map((l) => l.id));
  const keep = (ids) => ids.filter((id) => inAnswer.has(id));
  const seat = await readSeat(db, project, ctx.name);
  const doneTotal = (await db.query(`SELECT count(*)::int AS n FROM agentic_os.lane l WHERE l.project_key = $1::text AND l.state = 'done'`, [project])).rows[0].n;
  const each = (fn) => /** @type {any} */ (Object.fromEntries(Object.entries(columns).map(([k, ids]) => [k, fn(ids)])));
  return {
    schema: ctx.schema, as_of: ctx.now.toISOString(), project, seat, run_order: toRunOrder(order, ctx.now, ctx.name),
    lanes: lanes.map((l) => toLane(l, placeOf(l), ctx)), columns: each(keep), scheduled: keep(scheduled),
    done: opts.done === true ? await readDone(db, project, ctx) : null,
    totals: {
      open: open.length, done: doneTotal, scheduled: scheduled.length, by_column: each((ids) => ids.length),
      unacked_notes: null, open_proposals: null, needs_dave_proposals: null,
    },
    truncated: lanes.length < open.length,
  };
}

/** The LaneRow of one card. An open card is placed among all open lanes, so its column and its place equal those of readBoard. */
async function readCardLane(db, project, laneId, state, ctx) {
  const one = async () => (await db.query(byIdSql(ctx.hasDep), [project, [laneId]])).rows[0];
  if (state === 'done') {
    const row = await one();
    if (!row) return null;
    const at = (await db.query(`SELECT d.done_at FROM (${DONE_SQL}) d WHERE d.id = $2::text`, [project, laneId])).rows[0]?.done_at;
    return toLane(row, donePlace(at ?? row.updated_at), ctx);
  }
  const order = await readOrder(db, project);
  const open = (await db.query(openSql(ctx.hasDep), [project])).rows;
  const row = open.find((l) => l.id === laneId);
  return row ? toLane(row, placeOpen(open, order, ctx.now, ctx.mask).placeOf(row), ctx) : null;
}

const DEPS_SQL = `SELECT d.depends_on AS id, x.state, COALESCE(${laneMetSql('x')}, false) AS met, left(${landedShaSql('x')}, 8) AS sha8
  FROM agentic_os.lane_dep d LEFT JOIN agentic_os.lane x ON x.id = d.depends_on AND x.project_key = d.project_key
  WHERE d.lane_id = $2::text AND d.project_key = $1::text ORDER BY d.depends_on`;

/** @returns {Promise<Dep[]|null>} */
async function readDeps(db, project, laneId, hasDep) {
  if (!hasDep) return null;
  return (await db.query(DEPS_SQL, [project, laneId])).rows.map((d) => ({ id: d.id, met: d.met, sha8: d.met ? d.sha8 : null, state: d.state ?? null }));
}

/**
 * One card with its texts, dependencies, broadcasts and threads. null when this board has no such card (rule 2).
 * Used by: K7 card detail; K6 board_card.
 * @param {Db} db
 * @param {{ project: string, laneId: string, viewer?: { actor: string, origin: string }, nameOf?: NameOf, mask?: (text: string) => string }} opts  laneId: the pattern of project, up to 200 characters.
 *   viewer: who asks, for ProposalRow.mine. It opens nothing.
 * @returns {Promise<CardRead|null>}
 */
export async function readCard(db, opts) {
  const project = checkKey(opts?.project, 'project');
  const laneId = checkKey(opts.laneId, 'laneId', LANE_RE);
  const text = (await db.query(CARD_TEXT_SQL, [project, laneId])).rows[0];
  if (!text) return null;
  const facts = await readFacts(db);
  const ctx = { ...facts, mask: opts.mask, name: labeller(opts.nameOf, opts.mask) };
  const lane = await readCardLane(db, project, laneId, text.state, ctx);
  if (!lane) return null; // closed or removed between two statements: the next read has it
  const deps = await readDeps(db, project, laneId, ctx.hasDep);
  const events = (await db.query(`${EVENT_SELECT} AND e.lane_id = $2::text ORDER BY e.id DESC LIMIT $3::int`, [project, laneId, CAPS.card_events + 1])).rows;
  return {
    schema: ctx.schema, as_of: ctx.now.toISOString(), project, seat: await readSeat(db, project, ctx.name),
    lane: { ...lane, scope: text.scope, note: text.note, rationale: text.rationale, done_when: text.done_when },
    deps, events: events.slice(0, CAPS.card_events).map(toEvent(ctx.name)),
    notes: null, notes_total: null, proposals: null, comments: null,
    more: { events: events.length > CAPS.card_events, notes: false, proposals: false, comments: false },
  };
}

/** The limit of readActivity: the default when it is not given, else a whole number from 1 to the cap. */
function checkLimit(limit) {
  if (limit === undefined) return CAPS.activity_default;
  if (!Number.isInteger(limit) || limit < 1 || limit > CAPS.activity) throw badInput('limit must be a whole number from 1 to 100');
  return limit;
}

/**
 * The broadcasts of one board, with a cursor. See CAPS AND PAGES.
 * Used by: K7 activity; K6 board_activity.
 * @param {Db} db
 * @param {{ project: string, after?: string, limit?: number, nameOf?: NameOf, mask?: (text: string) => string }} opts  after: an ID. limit: a whole number from 1 to 100, default 30.
 * @returns {Promise<ActivityRead>}
 */
export async function readActivity(db, opts) {
  const project = checkKey(opts?.project, 'project');
  const limit = checkLimit(opts.limit);
  const after = opts.after;
  if (after !== undefined && (typeof after !== 'string' || !ID_RE.test(after))) throw badInput('after is not a valid event id');
  const { now } = await readFacts(db);
  // With a cursor one more row is read, to know if the board has events above this page.
  const rows = after === undefined
    ? (await db.query(`${EVENT_SELECT} ORDER BY e.id DESC LIMIT $2::int`, [project, limit])).rows.reverse()
    : (await db.query(`${EVENT_SELECT} AND e.id > $2::bigint ORDER BY e.id LIMIT $3::int`, [project, after, limit + 1])).rows;
  const events = rows.slice(0, limit).map(toEvent(labeller(opts.nameOf, opts.mask)));
  return { as_of: now.toISOString(), project, events, next_after: events.at(-1)?.id ?? after ?? null, more: rows.length > limit };
}

/**
 * The keys of every board, for the board switcher of the local page. It names private boards: the MCP must not call it (rule 2, condition S2).
 * Used by: K7 only.
 * @param {Db} db
 * @returns {Promise<BoardsRead>}
 */
export async function readBoards(db) {
  const { now } = await readFacts(db);
  const { rows } = await db.query(
    `SELECT l.project_key AS project, count(*) FILTER (WHERE l.state <> 'done')::int AS open FROM agentic_os.lane l
     GROUP BY l.project_key ORDER BY l.project_key LIMIT ${CAPS.boards}`);
  return { as_of: now.toISOString(), boards: rows.map((r) => ({ project: r.project, open: r.open })) };
}

// Later cards add two reads here. Their rows are fixed above: readNotes (P3, NoteRow, newest first, 20 a page, before-id cursor) and
// readProposals (P5, ProposalRow, the same page rule). Each takes a filter, or the oldest open row falls off page 1: readNotes open (no ack and not closed,
// oldest first), readProposals status (open or needs_dave).
