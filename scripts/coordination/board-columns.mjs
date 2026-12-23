/**
 * board-columns -- the ONE rule for the columns of a lane board. Pure: no I/O, no database. render-board.mjs draws the page with it and
 * lane.mjs puts the same answer in `board --json`, so the page and every other reader agree.
 *
 * The columns, first match wins (a done lane is in none; the page takes the scheduled lanes out first, board-scheduled-view.mjs):
 *   1. blocked and deferred (the later list)          -> later
 *   2. the note asks Dave                             -> waiting
 *   3. blocked                                        -> blocked, with one reason
 *   4. `next` of the run order                       -> next, with its place (also when its session sleeps)
 *   5. active with no live holder                     -> blocked; active, or `now` of the run order -> progress
 *   6. review (parked) or ready                       -> next
 *   7. anything else (backlog)                        -> later
 *
 * The run order is one lane_event of kind `order` (lane.mjs order set): detail { now: [id], order: [id], reason }. The newest row of a board counts.
 * It wins over the state because the seat plans cards that sessions already hold: those are active, and wait for their turn.
 *
 * Words the rule reads (rules-ondemand/lane-board.md): `WAITS ON: Dave <what>` or `Needs Dave: <what>` in the note; `deferred:` in the note, or a
 * last blocked reason that starts with `later:` or holds "2027 later list" (Dave's cut list of 2026-12-17).
 */
import { compareLanes } from './lane-sort.mjs';

export const BOARD_COLUMNS = [['progress', 'In progress'], ['next', 'Next'], ['waiting', 'Waiting on Dave'], ['blocked', 'Blocked'], ['later', 'Later']];
/** After this many hours the page marks the run order as old. */
export const ORDER_STALE_HOURS = 24;
const WHY_MAX = 200;

const cut = (s) => { const t = String(s).replace(/\s+/g, ' ').trim(); return t.length > WHY_MAX ? `${t.slice(0, WHY_MAX - 1)}…` : t; };

/**
 * The part of a note that is true now. A kanban note keeps the older text after " || before: ", and a park keeps it after the first " || ":
 * what a card waited for before that is history.
 */
function currentNote(note) {
  if (typeof note !== 'string') return '';
  const text = note.split(' || before: ')[0];
  if (!text.startsWith('PARKED until ')) return text;
  const reason = text.split(' || ')[0];
  const at = reason.indexOf(' -- ');
  return at < 0 ? reason : reason.slice(at + 4);
}

/** What follows `marker` in the note, up to the next step (NEXT, THEN). '' when the marker is not there. */
function after(note, marker) {
  const m = marker.exec(note);
  return m ? note.slice(m.index + m[0].length).split(/\s(?:NEXT|THEN)\b[^:]{0,40}:/)[0].trim() : '';
}

/** "no", "none", "nothing" or "n/a" as the whole phrase. "No PR until you pick" is a phrase that says something. */
const NOTHING = /^(?:no|none|nothing|n\/a)\s*(?:[.;,|]|$)/i;

/** What Dave is asked for, or null. A wait for his /compact is not a decision, and "Needs Dave: no" is not an ask. */
export function askOf(lane) {
  const note = currentNote(lane.note);
  if (note.startsWith('Waiting on Dave (kanban)')) return 'Marked on the board as waiting on Dave';
  const waits = after(note, /\bWAITS ON:\s*(?=Dave\b)/);
  if (waits && !/^Dave\b[^.;,]{0,20}\/compact/.test(waits)) return cut(waits);
  const needs = after(note, /\bNeeds Dave:\s*/);
  if (needs && !NOTHING.test(needs)) return cut(needs);
  return lane.remind_state === 'needs_dave' ? 'A reminder that needs Dave' : null;
}

/** Work put aside on purpose (the later list): blocked, so nobody claims it, but it waits for nothing. */
export function isDeferred(lane) {
  if (lane.state !== 'blocked') return false;
  const reason = typeof lane.blocked_reason === 'string' ? lane.blocked_reason : '';
  if (/2027 later list/i.test(reason) || /^\s*later:/i.test(reason)) return true;
  // The note marker starts the note or a "|" part, with at most a short name before it ("11-11 seat: deferred: ..."). A note that waits on something is not put aside.
  const note = currentNote(lane.note);
  return /(?:^|\|)\s*(?:[^|:.]{1,30}:\s*)?deferred:/i.test(note) && !/\bWAITS ON:/.test(note);
}

function blockedWhy(lane) {
  if (Array.isArray(lane.waits_on) && lane.waits_on.length) return cut(`Waits on ${lane.waits_on.join(', ')}`);
  const waits = after(currentNote(lane.note), /\bWAITS ON:\s*/);
  return cut((NOTHING.test(waits) ? '' : waits) || lane.blocked_reason || 'No reason recorded');
}

/** { column, why, deferred, place } of one open lane. `why` is '' where the column needs no reason. `place` is the raw 1-based place in the order. */
export function columnOf(lane, order = null) {
  const at = (column, why = '', place = null, deferred = false) => ({ column, why, deferred, place });
  if (isDeferred(lane)) return at('later', '', null, true);
  const ask = askOf(lane);
  if (ask) return at('waiting', ask);
  if (lane.state === 'blocked') return at('blocked', blockedWhy(lane));
  const i = order ? order.next.indexOf(lane.id) : -1;
  if (i >= 0) return at('next', '', i + 1);
  if (lane.state === 'active' && lane.held_now === false) return at('blocked', 'No live session holds it, and its lease has ended');
  if (lane.state === 'active' || (order && order.now.includes(lane.id))) return at('progress');
  return at(lane.state === 'review' || lane.state === 'ready' ? 'next' : 'later');
}

/**
 * Every open lane in exactly one column. Returns { columns: { progress, next, waiting, blocked, later }, facts: Map<id, columnOf()>, deferred }.
 * Inside a column: the shared lane order (lane-sort.mjs). Next: the run order first, renumbered 1..n over the cards it shows. Later: cards that can start first.
 */
export function placeBoard(lanes, order = null) {
  const columns = Object.fromEntries(BOARD_COLUMNS.map(([k]) => [k, []]));
  const facts = new Map();
  for (const lane of lanes.filter((l) => l.state !== 'done').sort(compareLanes)) {
    const f = columnOf(lane, order);
    facts.set(lane.id, f);
    columns[f.column].push(lane.id);
  }
  const key = (id) => facts.get(id).place ?? Infinity;
  columns.next.sort((a, b) => (key(a) === key(b) ? 0 : key(a) - key(b)));
  let n = 0;
  for (const id of columns.next) if (facts.get(id).place !== null) facts.get(id).place = ++n;
  columns.later.sort((a, b) => Number(facts.get(a).deferred) - Number(facts.get(b).deferred));
  return { columns, facts, deferred: columns.later.filter((id) => facts.get(id).deferred).length };
}

/** What `lane.mjs next` may offer (its WHERE clause in JS): ready or backlog, no live holder, no open dependency, not a reminder, due time reached. */
export function isClaimable(lane, nowMs) {
  if (lane.state !== 'ready' && lane.state !== 'backlog') return false;
  if (lane.held_now || lane.track === 'reminders' || (Array.isArray(lane.waits_on) && lane.waits_on.length)) return false;
  return lane.due_at === null || lane.due_at === undefined || new Date(lane.due_at).getTime() <= nowMs;
}

const idList = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x !== '') : []);

/** The run order from a lane_event row of kind `order`, or null: no row, a cleared order, or a row that holds no id. */
export function orderFromEvent(row) {
  const d = row && row.detail && typeof row.detail === 'object' ? row.detail : null;
  if (!d) return null;
  const now = idList(d.now);
  const next = idList(d.order);
  if (!now.length && !next.length) return null;
  return { now, next, reason: typeof d.reason === 'string' ? d.reason : null, by: row.session_id ?? null, at: new Date(row.occurred_at).toISOString() };
}

/** The line under the Next heading. `name` is the label of the session that set the order. */
export function orderLine(order, nowMs, name) {
  if (!order) return { text: 'No run order set. Shows parked and ready.', stale: false };
  const when = new Date(order.at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  return { text: `Run order by ${name}, ${when}`, stale: nowMs - Date.parse(order.at) > ORDER_STALE_HOURS * 3600e3 };
}

/** SQL: the newest run order of board $1. The index on (project_key, id) walks back from the newest event. */
export const ORDER_SQL = `SELECT session_id, occurred_at, detail FROM agentic_os.lane_event
  WHERE project_key = $1::text AND kind = 'order' ORDER BY id DESC LIMIT 1`;

/**
 * SQL expression: why lane `alias` was set to blocked (`state --reason`, `release --blocked`), NULL when the block gave no reason or the lane is not blocked.
 * It reads the NEWEST state change only: a kanban card can block a lane too (kind `kanban`, no reason), and the reason of an older block must not come back.
 * A park of a blocked lane also writes state blocked; its reason is the park, not the block, so a park is skipped.
 */
export function blockedReasonSql(alias) {
  if (!/^[a-z_][a-z0-9_]*$/.test(alias)) throw new Error(`blockedReasonSql: bad alias ${JSON.stringify(alias)}`);
  return `(CASE WHEN ${alias}.state = 'blocked' THEN (SELECT CASE WHEN be.detail->>'state' = 'blocked' THEN be.detail->>'reason' END FROM agentic_os.lane_event be
     WHERE be.lane_id = ${alias}.id AND be.project_key = ${alias}.project_key
       AND ((be.kind = 'state_changed' AND be.detail->>'state' IS NOT NULL AND be.detail->>'parked' IS NULL) OR (be.kind = 'kanban' AND be.detail->>'kind' = 'state'))
     ORDER BY be.id DESC LIMIT 1) END)`;
}
