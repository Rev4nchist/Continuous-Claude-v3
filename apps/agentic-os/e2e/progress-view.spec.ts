import { expect, test } from '@playwright/test';

import { buildProgressView } from '../src/lib/progress-view';

/**
 * Card agentic-os-progress-view: the Progress view of the cockpit, one row per project of the lane export with its lanes.
 * Pure function, no server, no database. Two inputs, both read-only: `projects.json` and `lanes.json` of ~/.claude/state/lane-dash,
 * each `{ exportedAt, rows }`.
 *
 * DONE WHEN (card): every project row of scripts/coordination/lane-projects.json shows, with its lanes. Seat ruling 2026-12-02:
 * no waves in this card; holder name only (never a session id or handle); a missing or stale file reads "not checked", never 0.
 *
 * Ways the unit can fail (one test each):
 *   1 a project row is lost, reordered or loses its name, goal, status word or terminal count
 *   2 a lane loses its id, title, state, band or holder name
 *   3 a session id or handle (holder_label) reaches the output
 *   4 lanes do not sort held and active first, then ready, blocked, backlog
 *   5 a project with no lane reads "not checked" instead of "no open lane"
 *   6 a missing projects file reads as "no projects" instead of "not checked"
 *   7 a missing lanes file reads as "no lanes" instead of "not checked"
 *   8 a stale file (older than 36 hours) reads as fresh
 *   9 a malformed row or input throws, or shows an empty row
 *   10 a lane of an unknown project vanishes with no count
 *   11 a status word is wrong for done, open, no end, parked or an unknown value
 */

const NOW = Date.parse('2026-12-02T15:30:00Z');
const FRESH = '2026-12-02T15:00:02.033Z';

const project = (over: Record<string, unknown>) => ({
  key: 'p',
  name: 'A project',
  goal: 'The goal of the project.',
  next_goal: null,
  done_when: 'Every terminal lane is done.',
  terminal_lanes: 'p-end',
  terminal_total: 2,
  terminal_done: 1,
  status: 'open',
  parked: false,
  proposed: false,
  focus: false,
  ...over,
});

const lane = (over: Record<string, unknown>) => ({
  id: 'l1',
  title: 'A lane title',
  project: 'p',
  state: 'backlog',
  band: null,
  priority: 50,
  held: false,
  holder: null,
  holder_label: null,
  goal: null,
  parked: false,
  dave_ask_at: null,
  ...over,
});

const PROJECTS = {
  exportedAt: FRESH,
  rows: [
    project({ key: 'review-engine', name: 'Review engine', status: 'done', terminal_done: 1, terminal_total: 1 }),
    project({ key: 'lane-board', name: 'Lane board', status: 'open', terminal_done: 2, terminal_total: 3 }),
    project({ key: 'coordination', name: 'Coordination', status: 'no_end', terminal_done: 0, terminal_total: 0 }),
    project({ key: 'trex', name: 'Trex', status: 'no_end', parked: true, terminal_done: 0, terminal_total: 0 }),
    project({ key: 'unassigned', name: 'Unassigned', status: 'no_end', terminal_done: 0, terminal_total: 0, goal: null, done_when: null }),
  ],
};

const LANES = {
  exportedAt: FRESH,
  rows: [
    lane({ id: 'lb-backlog', project: 'lane-board', state: 'backlog', band: 'P2' }),
    lane({ id: 'lb-blocked', project: 'lane-board', state: 'blocked', band: 'P1' }),
    lane({ id: 'lb-active', project: 'lane-board', state: 'active', band: 'P0', held: true, holder: 'Cockpit', holder_label: 'Cockpit #f86ff611', title: 'The active lane' }),
    lane({ id: 'lb-ready', project: 'lane-board', state: 'ready', band: 'P1' }),
    lane({ id: 'co-held-review', project: 'coordination', state: 'review', held: true, holder: null }),
    lane({ id: 're-program', project: 'review-engine', state: 'active', band: 'P0', held: true, holder: 'RE Program Seat', holder_label: 'RE Program Seat #5eef2437' }),
  ],
};

const view = (over: Record<string, unknown> = {}) =>
  buildProgressView({ projects: PROJECTS, lanes: LANES, nowMs: NOW, ...over });

test('1 every project row shows, in file order, with name, goal, status word and terminal count', () => {
  const v = view();
  expect(v.checked).toBe(true);
  expect(v.projects.map((p) => p.key)).toEqual(['review-engine', 'lane-board', 'coordination', 'trex', 'unassigned']);
  const board = v.projects[1];
  expect(board.name).toBe('Lane board');
  expect(board.goal).toBe('The goal of the project.');
  expect(board.statusWord).toBe('Open');
  expect(board.terminal).toEqual({ done: 2, total: 3 });
  expect(v.projects[4].goal).toBeNull();
});

test('2 a lane shows its id, title, state, band and holder name', () => {
  const active = view().projects[1].lanes.items.find((l) => l.id === 'lb-active');
  expect(active).toMatchObject({ id: 'lb-active', title: 'The active lane', state: 'active', band: 'P0', holder: 'Cockpit', held: true });
  const noName = view().projects[2].lanes.items[0];
  expect(noName).toMatchObject({ id: 'co-held-review', held: true, holder: null });
});

test('3 no session id or handle reaches the output', () => {
  const text = JSON.stringify(view());
  expect(text).not.toContain('#f86ff611');
  expect(text).not.toContain('#5eef2437');
  expect(text).not.toContain('holder_label');
  expect(text).not.toContain('f86ff611');
});

test('4 lanes sort held and active first, then ready, blocked, backlog', () => {
  const ids = view().projects[1].lanes.items.map((l) => l.id);
  expect(ids).toEqual(['lb-active', 'lb-ready', 'lb-blocked', 'lb-backlog']);
});

test('5 a project with no lane says "no open lane", not "not checked"', () => {
  const trex = view().projects[3];
  expect(trex.lanes).toEqual({ checked: true, items: [] });
});

test('6 a missing projects file reads as not checked, with no project rows', () => {
  for (const projects of [null, undefined, 'x', { rows: 'x' }, { exportedAt: FRESH }]) {
    const v = view({ projects });
    expect(v.checked).toBe(false);
    expect(v.projects).toEqual([]);
  }
});

test('7 a missing lanes file keeps the project rows and marks each lane list not checked', () => {
  const v = view({ lanes: null });
  expect(v.checked).toBe(true);
  expect(v.projects).toHaveLength(5);
  for (const p of v.projects) expect(p.lanes).toEqual({ checked: false, items: [] });
});

test('8 a file older than 36 hours reads as not checked', () => {
  const old = '2026-11-30T15:00:00Z';
  expect(view({ projects: { ...PROJECTS, exportedAt: old } }).checked).toBe(false);
  const v = view({ lanes: { ...LANES, exportedAt: old } });
  for (const p of v.projects) expect(p.lanes.checked).toBe(false);
  expect(view({ projects: { ...PROJECTS, exportedAt: 'not a time' } }).checked).toBe(false);
  expect(view().asOf).toBe(FRESH);
});

test('9 a malformed row or input never throws and never shows an empty row', () => {
  const v = view({
    projects: { exportedAt: FRESH, rows: [null, 5, { key: '' }, project({ key: 'ok', name: 'Fine' }), { key: 'bad', name: 3 }] },
    lanes: { exportedAt: FRESH, rows: [null, { id: 3 }, lane({ id: 'good', project: 'ok' }), { id: 'x', title: 'y' }] },
  });
  expect(v.projects.map((p) => p.key)).toEqual(['ok']);
  expect(v.projects[0].lanes.items.map((l) => l.id)).toEqual(['good']);
  expect(v.skipped).toBeGreaterThan(0);
});

test('10 a lane of an unknown project is counted, not lost', () => {
  const v = view({ lanes: { exportedAt: FRESH, rows: [...LANES.rows, lane({ id: 'orphan', project: 'nope' })] } });
  expect(v.unmatched).toBe(1);
  expect(v.projects.flatMap((p) => p.lanes.items.map((l) => l.id))).not.toContain('orphan');
});

test('11 the status word is right for done, open, no end, parked and an unknown value', () => {
  const words = (rows: Record<string, unknown>[]) =>
    buildProgressView({ projects: { exportedAt: FRESH, rows }, lanes: LANES, nowMs: NOW }).projects.map((p) => p.statusWord);
  expect(
    words([
      project({ key: 'a', status: 'done' }),
      project({ key: 'b', status: 'open' }),
      project({ key: 'c', status: 'no_end' }),
      project({ key: 'd', status: 'no_end', parked: true }),
      project({ key: 'e', status: 'surprise' }),
    ]),
  ).toEqual(['Done', 'Open', 'No end set', 'Parked', 'Unknown']);
});

test('12 files of two different exports are never joined: "not checked", reason "mixed export" (CLI run 1 finding, seat ruling 2026-12-02)', () => {
  expect(view().reason).toBeNull();
  const v = view({ lanes: { ...LANES, exportedAt: '2026-12-02T14:30:02.055Z' } });
  expect(v.checked).toBe(false);
  expect(v.reason).toBe('mixed export');
  expect(v.projects).toEqual([]);
  // A missing or stale file keeps its own rule: no reason is given for it.
  expect(view({ lanes: null }).reason).toBeNull();
  expect(view({ projects: null }).reason).toBeNull();
});

test('13 a duplicate project key keeps the first row and counts the second in skipped (CLI run 1 finding, seat ruling 2026-12-02)', () => {
  const v = view({
    projects: { exportedAt: FRESH, rows: [project({ key: 'dup', name: 'First' }), project({ key: 'dup', name: 'Second' }), project({ key: 'other', name: 'Other' })] },
  });
  expect(v.projects.map((p) => p.name)).toEqual(['First', 'Other']);
  expect(v.skipped).toBe(1);
});
