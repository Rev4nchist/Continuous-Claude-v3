import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { expect, test } from '@playwright/test';

import { buildDayReaders } from '../src/lib/day-readers';

/**
 * Card agentic-os-day-readers: the three day readers of the home (lands, sessions, the Stuck line). Pure function, no server, no database.
 * One source: the facts of scripts/pages/collect-facts.mjs. No second collector.
 *
 * DONE WHEN (seat ruling 2026-12-02): the readers match the Today page. So the spec renders the real Today page
 * (scripts/pages/today-render.mjs, renderToday) for the same facts and compares cell by cell. A text copied by hand would
 * pass its own test and drift from the page: the rows below read the page, never a copy of its words.
 *
 * Ways the unit can fail (one test each):
 *   1 a land loses its PR, card, CI state or short sha, or the order changes
 *   2 a land time differs from the Today page cell (same Chicago clock, date shown only outside the page day)
 *   3 a missing facts file reads as "no lands, no sessions, nothing stuck" instead of "not checked"
 *   4 a failed git source (the collector then writes lands: []) reads as "no lands"
 *   5 a session row loses its holder fallback, goal, last event or lease flags
 *   6 sessions and the Stuck line show while the lane export is not ok
 *   7 a Stuck text differs from the Today page for a kind (each kind, one and many)
 *   8 a Stuck line is shown while the facts say nothing is stuck
 *   9 an unknown Stuck kind throws or shows an empty line
 *   10 a malformed row throws or shows an empty line
 *   11 the last event ignores a newer note, or a note-only session reads "not checked" (card pages-today-v1-line)
 *   12 the session rows come in another order than on the Today page (card pages-v2-data-run-export)
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..', '..');

type TodayRender = { renderToday: (facts: unknown, notes?: unknown) => string };
let today: TodayRender;

test.beforeAll(async () => {
  today = (await import(pathToFileURL(join(REPO, 'scripts', 'pages', 'today-render.mjs')).href)) as TodayRender;
});

const SOURCES_OK = [
  { name: 'clock', ok: true },
  { name: 'git', ok: true },
  { name: 'lane-export', ok: true, read_at: '2026-12-02T01:30:02.241Z' },
];

const FACTS = {
  day: { date: '2026-12-01', why: 'given' },
  asof: { iso: '2026-12-02T03:51:18.217Z', chicago: '2026-12-01 21:51', tz: 'America/Chicago' },
  lands: [
    { sha: 'ad6faf75aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', merged_at: '2026-12-01T21:40:00-06:00', pr: 890, lanes: ['agentic-os-shell'], ci: 'green' },
    { sha: '73f6644abbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', merged_at: '2026-12-01T22:06:00-06:00', pr: 893, lanes: ['aos-home-poll-cache', 'agentic-os-redesign'], ci: 'not checked' },
    { sha: '0123456789abcdef0123456789abcdef01234567', merged_at: '2026-11-30T23:58:00-06:00', pr: null, lanes: [], ci: 'red' },
  ],
  board: {
    asks: { count: 0, oldest_days: 0, over_limit: 0, rows: [] },
    sessions: [
      { lane: 'agentic-os-redesign', holder: 'Cockpit #b0d8023e', title: 'Agentic OS redesign', band: 'P1', last_work_at: '2026-12-02T04:02:44Z', lease_expires_at: '2026-12-02T05:43:00Z', idle_hours: 0, lapsed: false },
      { lane: 're-verifier', holder: null, title: 'P4.2: refute-only verifier', band: null, last_work_at: null, lease_expires_at: null, idle_hours: null, lapsed: true },
    ],
  },
  stuck: [{ kind: 'lapsed-lease', n: 1 }],
  sources: SOURCES_OK,
};

/** The cells of the rows of one table of the Today page, between the `<h2>` that starts with `name` and the next `<h2>`. */
function pageRows(html: string, name: string): string[][] {
  const start = html.indexOf(`<h2>${name}`);
  expect(start, `the Today page holds a heading that starts with "${name}"`).toBeGreaterThan(-1);
  const end = html.indexOf('<h2>', start + 1);
  const part = html.slice(start, end === -1 ? undefined : end);
  const body = /<tbody>([\s\S]*?)<\/tbody>/.exec(part)?.[1] ?? '';
  return [...body.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map((row) =>
    [...row[1].matchAll(/<td>([\s\S]*?)<\/td>/g)].map((c) => c[1].replace(/<[^>]+>/g, '')),
  );
}

/** The session rows as the home reads them: holder, lane, goal, last event. The page also has a State column (3rd), which the home does not show. */
const sessionCells = (html: string): string[][] => pageRows(html, 'Held lanes').map((c) => [c[0], c[1], c[3], c[4]]);

function pageStuck(html: string): string | null {
  const m = /<div class="stuck"><b>Stuck:<\/b> ([\s\S]*?)<\/div>/.exec(html);
  return m ? m[1] : null;
}

test('1 lands keep their order, PR, card, CI state and short sha', () => {
  const r = buildDayReaders(FACTS);
  expect(r.lands.checked).toBe(true);
  expect(r.lands.items.map((l) => l.pr)).toEqual([890, 893, null]);
  expect(r.lands.items[1]).toMatchObject({ lanes: ['aos-home-poll-cache', 'agentic-os-redesign'], ci: 'not checked', sha: '73f6644a' });
  expect(r.lands.items[2]).toMatchObject({ ci: 'red', lanes: [] });
});

test('2 a land time equals the Today page cell, with a date only outside the page day', () => {
  const r = buildDayReaders(FACTS);
  const rows = pageRows(today.renderToday(FACTS, {}), 'Lands');
  expect(rows).toHaveLength(3);
  expect(r.lands.items.map((l) => l.mergedAt)).toEqual(rows.map((row) => row[0]));
  // The third land is on the day before the page day: the cell carries the date, so it never reads as today.
  expect(rows[2][0]).toMatch(/^\d\d-\d\d \d\d:\d\d$/);
});

test('3 a missing facts file is "not checked" in all three readers', () => {
  for (const facts of [null, undefined, 'x', {}, { lands: 'no' }]) {
    const r = buildDayReaders(facts);
    expect([r.lands.checked, r.sessions.checked, r.stuck.checked]).toEqual([false, false, false]);
    expect([r.lands.items, r.sessions.items, r.stuck.items]).toEqual([[], [], []]);
  }
});

test('4 a failed git source is "not checked", never "no lands"', () => {
  const sources = SOURCES_OK.map((s) => (s.name === 'git' ? { ...s, ok: false } : s));
  const r = buildDayReaders({ ...FACTS, lands: [], sources });
  expect(r.lands.checked).toBe(false);
  // A readable git source with no merges is a real "none".
  const none = buildDayReaders({ ...FACTS, lands: [] });
  expect(none.lands).toMatchObject({ checked: true, items: [] });
});

test('5 a session row equals the Today page cell: holder, lane, goal and last event', () => {
  const r = buildDayReaders(FACTS);
  const rows = sessionCells(today.renderToday(FACTS, {}));
  expect(r.sessions.checked).toBe(true);
  expect(r.sessions.items.map((s) => [s.holder, s.lane, s.goal, s.lastEvent])).toEqual(rows);
  expect(r.sessions.items[1]).toMatchObject({ holder: 'no holder', lastEvent: 'not checked', lapsed: true, idleHours: null });
  expect(r.sessions.items[0]).toMatchObject({ lapsed: false, idleHours: 0, band: 'P1' });
});

test('11 the last event is the newer of the last work and the last note, as on the Today page', () => {
  const row = (lane: string, last_work_at: string | null, last_note_at: string | null) => ({ ...FACTS.board.sessions[0], lane, last_work_at, last_note_at });
  const sessions = [
    row('note-newer', '2026-12-01T17:00:00Z', '2026-12-01T18:00:00Z'),
    row('work-newer', '2026-12-01T19:00:00Z', '2026-12-01T18:00:00Z'),
    row('note-only', null, '2026-12-01T18:00:00Z'),
    row('bad-note', '2026-12-01T17:00:00Z', 'not a time'),
  ];
  const facts = { ...FACTS, board: { ...FACTS.board, sessions } };
  const home = buildDayReaders(facts).sessions.items.map((s) => s.lastEvent);
  expect(home).toEqual(['12:00', '13:00', '12:00', '11:00']);
  expect(home).toEqual(sessionCells(today.renderToday(facts, {})).map((cells) => cells[3]));
});

test('12 the rows keep the order of the Today page: working, waiting, parked, no state, lapsed, not counted', () => {
  const row = (lane: string, more: Record<string, unknown>) => ({ ...FACTS.board.sessions[0], lane, ...more });
  const sessions = [row('apart', { apart: true }), row('lapsed', { lapsed: true }), row('none', {}), row('parked', { parked_note: true }), row('waits', { state: 'review' }), row('working', { state: 'active' })];
  const facts = { ...FACTS, board: { ...FACTS.board, sessions } };
  const home = buildDayReaders(facts).sessions.items.map((s) => s.lane);
  expect(home).toEqual(['working', 'waits', 'parked', 'none', 'lapsed', 'apart']);
  expect(home).toEqual(sessionCells(today.renderToday(facts, {})).map((cells) => cells[1]));
});

test('6 sessions and Stuck are "not checked" while the lane export is not ok, even with rows present', () => {
  const bad = SOURCES_OK.map((s) => (s.name === 'lane-export' ? { ...s, ok: false } : s));
  const r = buildDayReaders({ ...FACTS, sources: bad });
  expect([r.sessions.checked, r.stuck.checked]).toEqual([false, false]);
  expect(r.sessions.items).toEqual([]);
  expect(r.lands.checked).toBe(true);
  const none = buildDayReaders({ ...FACTS, sources: [] });
  expect([none.sessions.checked, none.stuck.checked]).toEqual([false, false]);
});

const KINDS = ['asks-over-limit', 'blocked-no-ask', 'lapsed-lease', 'idle-live-lease', 'fail-rate', 'export-stale'];

test('7 each Stuck text equals the Today page text, for one and for many', () => {
  for (const kind of KINDS) {
    for (const n of [1, 2, 7]) {
      const facts = { ...FACTS, stuck: [{ kind, n }] };
      const page = pageStuck(today.renderToday(facts, {}));
      const r = buildDayReaders(facts);
      expect(page, `${kind} ${n}: the page shows a Stuck line`).not.toBeNull();
      // The page joins the texts with "; " and ends with "."; one kind gives one text.
      expect(`${r.stuck.items[0].text}.`, `${kind} ${n}`).toBe(page);
    }
  }
});

test('8 the Stuck reader is hidden when it was checked and nothing is stuck', () => {
  const none = buildDayReaders({ ...FACTS, stuck: [] });
  expect(none.stuck).toMatchObject({ checked: true, items: [], visible: false });
  expect(pageStuck(today.renderToday({ ...FACTS, stuck: [] }, {}))).toBeNull();
  const some = buildDayReaders(FACTS);
  expect(some.stuck.visible).toBe(true);
  // Not checked is shown: a hidden line would read as "nothing stuck".
  expect(buildDayReaders(null).stuck.visible).toBe(true);
});

test('9 an unknown Stuck kind shows its kind, as the Today page does', () => {
  const facts = { ...FACTS, stuck: [{ kind: 'a-new-kind', n: 3 }] };
  const r = buildDayReaders(facts);
  expect(r.stuck.items[0].text).toBe('a-new-kind');
  expect(`${r.stuck.items[0].text}.`).toBe(pageStuck(today.renderToday(facts, {})));
});

/** The notes the seat types for the day of FACTS, as save-notes.mjs stamps them. */
const NOTES = (more: Record<string, unknown>): Record<string, unknown> => ({ day: FACTS.day.date, ...more });

/** Two asks past the 21 day limit, one at the limit and one young one. The collector counts the two past it as stuck. */
const ASK_ROWS = [
  { id: 'ask-old-a', title: 'Old ask A', band: 'P1', age_days: 30 },
  { id: 'ask-old-b', title: 'Old ask B', band: 'P1', age_days: 22 },
  { id: 'ask-at-limit', title: 'Ask at the limit', band: 'P1', age_days: 21 },
  { id: 'ask-young', title: 'Young ask', band: 'P1', age_days: 3 },
];
const ASK_FACTS = { ...FACTS, board: { ...FACTS.board, asks: { count: 4, oldest_days: 30, over_limit: 2, rows: ASK_ROWS } }, stuck: [{ kind: 'asks-over-limit', n: 2 }] };
const answered = (...ids: string[]) => NOTES({ decisions: Object.fromEntries(ids.map((id) => [id, { action: 'none' }])) });

test('13 a session goal is the goal of the notes, then of the row, then the title, as on the Today page', () => {
  const row = (lane: string, more: Record<string, unknown>) => ({ ...FACTS.board.sessions[0], lane, title: `Title of ${lane}`, ...more });
  const sessions = [row('from-notes', { goal: 'Goal of the row' }), row('from-row', { goal: 'Goal of the row' }), row('from-title', { goal: '' })];
  const facts = { ...FACTS, board: { ...FACTS.board, sessions } };
  const notes = NOTES({ sessions: { 'from-notes': { goal: 'Goal of the notes' }, 'from-title': { goal: '' } } });
  const home = buildDayReaders(facts, notes).sessions.items.map((s) => s.goal);
  expect(home).toEqual(['Goal of the notes', 'Goal of the row', 'Title of from-title']);
  expect(home).toEqual(sessionCells(today.renderToday(facts, notes)).map((cells) => cells[2]));
});

test('14 an ask that the notes mark answered is not stuck, as on the Today page', () => {
  for (const notes of [answered('ask-old-a'), answered('ask-old-a', 'ask-old-b'), answered('ask-at-limit', 'ask-young')]) {
    const page = pageStuck(today.renderToday(ASK_FACTS, notes));
    const home = buildDayReaders(ASK_FACTS, notes).stuck;
    expect(home.items.map((i) => `${i.text}.`).join(''), JSON.stringify(notes.decisions)).toBe(page ?? '');
    expect(home.visible).toBe(page !== null);
  }
  expect(buildDayReaders(ASK_FACTS, answered('ask-old-a')).stuck.items).toEqual([{ kind: 'asks-over-limit', n: 1, text: '1 ask is older than 21 days' }]);
});

// A goal and an answered ask belong to a lane, not to a day. The Today page reads them with no day check, so the home does the same:
// with a day check the answered ask would be back on the home every morning until the next pages run.
test('15 notes of another day count, as on the Today page, and no notes change nothing', () => {
  const facts = { ...ASK_FACTS, board: { ...ASK_FACTS.board, sessions: [{ ...FACTS.board.sessions[0], goal: 'Goal of the row' }] } };
  const notes = { day: '2026-11-30', sessions: { 'agentic-os-redesign': { goal: 'Goal of the day before' } }, decisions: { 'ask-old-a': { action: 'none' } } };
  const home = buildDayReaders(facts, notes);
  expect(home.sessions.items[0].goal).toBe('Goal of the day before');
  expect(home.sessions.items.map((s) => s.goal)).toEqual(sessionCells(today.renderToday(facts, notes)).map((cells) => cells[2]));
  expect(`${home.stuck.items[0].text}.`).toBe(pageStuck(today.renderToday(facts, notes)));
  for (const none of [null, {}, { decisions: 'x', sessions: [] }]) {
    const r = buildDayReaders(facts, none);
    expect([r.sessions.items[0].goal, r.stuck.items[0].n]).toEqual(['Goal of the row', 2]);
  }
  // As today-render.mjs stuckEntries: a count of 0 is no entry, of any kind.
  expect(buildDayReaders({ ...FACTS, stuck: [{ kind: 'lapsed-lease', n: 0 }] }).stuck).toMatchObject({ items: [], visible: false });
});

test('10 malformed rows are dropped without a throw or an empty line', () => {
  const facts = {
    ...FACTS,
    lands: [null, 'x', { sha: 'abc' }, { sha: 'deadbeefdeadbeef', merged_at: 'not a time', pr: 5, lanes: 'no', ci: 7 }, FACTS.lands[0]],
    board: { ...FACTS.board, sessions: [null, 3, { holder: 'x' }, FACTS.board.sessions[0]] },
    stuck: [null, { n: 2 }, { kind: 'lapsed-lease' }, { kind: 'lapsed-lease', n: 1 }],
  };
  const r = buildDayReaders(facts);
  expect(r.sessions.items.map((s) => s.lane)).toEqual(['agentic-os-redesign']);
  expect(r.stuck.items).toHaveLength(1);
  expect(r.lands.items.every((l) => l.sha.length === 8 && Array.isArray(l.lanes) && typeof l.ci === 'string' && l.ci !== '')).toBe(true);
  expect(r.lands.items.at(-1)?.pr).toBe(890);
});
