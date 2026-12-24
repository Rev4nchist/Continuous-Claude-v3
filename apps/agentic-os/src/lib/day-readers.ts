/**
 * The day readers of the home (card agentic-os-day-readers): today's lands, the session table and the Stuck line.
 * A pure function: no file, no clock, no server. Facts from the facts file of scripts/pages/collect-facts.mjs, no second collector.
 * The notes of the seat (today-notes.json) add two things, as on the Today page: the goal of a session, and which old asks are answered.
 * A goal has no day check, like the Today page. An answered ask follows answeredAsks (waiting-list.ts), the rule of the home list too.
 * That rule is the one place where the home differs from the Today page on purpose: the page hides every old ask marked "none", the home
 * keeps one that may have been asked after the notes (notes of a later day, with no day, or not younger than the ask).
 *
 * The words and the times match the Today page (scripts/pages/today-render.mjs): e2e/day-readers.spec.ts renders that page for the same
 * facts and notes and compares each cell and each Stuck text. The app cannot import a script outside apps/agentic-os, so the few rules are copied
 * here and the spec is the drift check.
 *
 * A source that is missing or not ok gives a reader with `checked: false` and no items. It never reads as "none": a list that says
 * nothing happened while the source failed is the worst answer this page can give.
 *   lands     need the `git` source. The collector writes lands: [] when git fails, so the source decides, not the array.
 *   sessions  need the `lane-export` source (the rows come from the lane export).
 *   Stuck     needs the `lane-export` source too: the collector computes it from the board.
 */

import { answeredAsks } from './waiting-list';

export type DayLand = { pr: number | null; sha: string; mergedAt: string; lanes: string[]; ci: string };
export type DaySession = {
  lane: string;
  holder: string;
  goal: string;
  lastEvent: string;
  band: string | null;
  lapsed: boolean;
  idleHours: number | null;
};
export type DayStuck = { kind: string; n: number; text: string };

export type DayReaders = {
  lands: { checked: boolean; items: DayLand[] };
  sessions: { checked: boolean; items: DaySession[] };
  /** `visible` is false only when the line was checked and nothing is stuck: the Today page shows the line only when true. */
  stuck: { checked: boolean; visible: boolean; items: DayStuck[] };
};

const NOT_CHECKED = 'not checked';

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** One entry of a notes map, by own key only: a lane named constructor must not read an inherited value. */
const entry = (map: unknown, key: string): Record<string, unknown> | null => {
  if (!isRecord(map) || !Object.hasOwn(map, key)) return null;
  const value = map[key];
  return isRecord(value) ? value : null;
};

/** The age past which an ask is stuck: ASK_LIMIT_DAYS of today-render.mjs and collect-facts.mjs. */
const ASK_LIMIT_DAYS = 21;

/** The Stuck texts of today-render.mjs STUCK_TEXT. A Map: a kind named constructor or toString must not read an inherited value. */
const STUCK_TEXT = new Map<string, (n: number) => string>([
  ['asks-over-limit', (n) => `${plural(n, 'ask is', 'asks are')} older than 21 days`],
  ['blocked-no-ask', (n) => `${plural(n, 'blocked lane waits', 'blocked lanes wait')} with no ask to you`],
  ['lapsed-lease', (n) => `${plural(n, 'lane has', 'lanes have')} a lapsed lease`],
  ['idle-live-lease', (n) => `${plural(n, 'lane is', 'lanes are')} idle with a live lease`],
  ['fail-rate', (n) => `pre-pr FAIL rate is ${n} percent`],
  ['export-stale', (n) => `the lane export is ${n} hours old, so the asks, sessions and lease numbers may be old`],
]);

const CHICAGO = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Chicago',
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

/** A time as the Today page prints it: HH:MM on the page day, MM-DD HH:MM on another day. No page day: always with the date. */
function stamp(iso: string, day: string | null): string | null {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const p = Object.fromEntries(CHICAGO.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const hhmm = `${String(Number(p.hour)).padStart(2, '0')}:${String(Number(p.minute)).padStart(2, '0')}`;
  const date = `${p.year}-${p.month}-${p.day}`;
  return date === day ? hhmm : `${date.slice(5)} ${hhmm}`;
}

/** The newer of the last work and the last note, as the Today page picks it: a session that wrote a note is not quiet. */
function lastEvent(row: Record<string, unknown>, day: string | null): string {
  const newest = [row.last_work_at, row.last_note_at]
    .filter((t): t is string => typeof t === 'string' && Number.isFinite(Date.parse(t)))
    .sort((a, b) => Date.parse(b) - Date.parse(a))[0];
  return (newest ? stamp(newest, day) : null) ?? NOT_CHECKED;
}

function sourceOk(facts: Record<string, unknown>, name: string): boolean {
  if (!Array.isArray(facts.sources)) return false;
  const source = facts.sources.find((s) => isRecord(s) && s.name === name);
  return isRecord(source) && source.ok === true;
}

function landsReader(facts: Record<string, unknown>, day: string | null): DayReaders['lands'] {
  const reader: DayReaders['lands'] = { checked: false, items: [] };
  if (!Array.isArray(facts.lands) || !sourceOk(facts, 'git')) return reader;
  reader.checked = true;
  for (const row of facts.lands) {
    if (!isRecord(row) || typeof row.sha !== 'string' || !/^[0-9a-f]{7,40}$/i.test(row.sha)) continue;
    reader.items.push({
      pr: finite(row.pr) ? row.pr : null,
      sha: row.sha.slice(0, 8),
      mergedAt: (typeof row.merged_at === 'string' ? stamp(row.merged_at, day) : null) ?? NOT_CHECKED,
      lanes: Array.isArray(row.lanes) ? row.lanes.filter((l): l is string => typeof l === 'string' && l !== '') : [],
      ci: text(row.ci) ?? NOT_CHECKED,
    });
  }
  return reader;
}

/** The row order of the Today page (today-render.mjs laneWord and WORD_ORDER): working, waits, parked, no state, lapsed, not counted. */
const rowRank = (row: Record<string, unknown>): number => (row.apart ? 5 : row.lapsed ? 4 : row.parked_note ? 2 : row.state === 'active' ? 0 : row.state ? 1 : 3);

function sessionsReader(facts: Record<string, unknown>, day: string | null, notes: unknown): DayReaders['sessions'] {
  const typed = isRecord(notes) ? notes.sessions : null;
  const reader: DayReaders['sessions'] = { checked: false, items: [] };
  if (!isRecord(facts.board) || !Array.isArray(facts.board.sessions) || !sourceOk(facts, 'lane-export')) return reader;
  reader.checked = true;
  for (const row of facts.board.sessions.filter(isRecord).sort((a, b) => rowRank(a) - rowRank(b))) {
    const lane = text(row.lane);
    if (lane === null) continue;
    reader.items.push({
      lane,
      holder: text(row.holder) ?? 'no holder',
      goal: text(entry(typed, lane)?.goal) ?? text(row.goal) ?? text(row.title) ?? lane,
      lastEvent: lastEvent(row, day),
      band: text(row.band),
      lapsed: row.lapsed === true,
      idleHours: finite(row.idle_hours) ? row.idle_hours : null,
    });
  }
  return reader;
}

/** The answered asks among those the collector counts as stuck (over the limit): they leave the count (stuckEntries of today-render.mjs). */
function answeredOverLimit(facts: Record<string, unknown>, notes: unknown): number {
  const board = facts.board;
  if (!isRecord(board) || !isRecord(board.asks) || !Array.isArray(board.asks.rows)) return 0;
  const answered = answeredAsks(facts, notes);
  return board.asks.rows.filter((r) => isRecord(r) && finite(r.age_days) && r.age_days > ASK_LIMIT_DAYS && answered.has(text(r.id) ?? '')).length;
}

function stuckReader(facts: Record<string, unknown>, notes: unknown): DayReaders['stuck'] {
  const reader: DayReaders['stuck'] = { checked: false, visible: true, items: [] };
  if (!Array.isArray(facts.stuck) || !sourceOk(facts, 'lane-export')) return reader;
  reader.checked = true;
  const answered = answeredOverLimit(facts, notes);
  for (const row of facts.stuck) {
    const kind = isRecord(row) ? text(row.kind) : null;
    if (!isRecord(row) || kind === null || !finite(row.n)) continue;
    const n = kind === 'asks-over-limit' ? row.n - answered : row.n;
    if (n === 0) continue;
    reader.items.push({ kind, n, text: STUCK_TEXT.get(kind)?.(n) ?? kind });
  }
  reader.visible = reader.items.length > 0;
  return reader;
}

export function buildDayReaders(facts: unknown, notes: unknown = null): DayReaders {
  if (!isRecord(facts)) {
    return {
      lands: { checked: false, items: [] },
      sessions: { checked: false, items: [] },
      stuck: { checked: false, visible: true, items: [] },
    };
  }
  const day = isRecord(facts.day) ? text(facts.day.date) : null;
  return { lands: landsReader(facts, day), sessions: sessionsReader(facts, day, notes), stuck: stuckReader(facts, notes) };
}
