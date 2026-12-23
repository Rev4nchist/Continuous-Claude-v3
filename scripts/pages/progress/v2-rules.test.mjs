import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeTempDir } from '../../lib/temp-tracker.mjs';
import { prDaysOf, weekWindows, gateDeps, goalOfFinish, idleDays, dayNo } from './v2-rules.mjs';
import * as rules from './v2-rules.mjs'; // the card progress-one-clock functions: a missing one fails its own test, not the whole file

const chiDay = (iso) => iso.slice(0, 10);
const BUILD = join(dirname(fileURLToPath(import.meta.url)), 'build-v2-data.mjs');

test('pr days: an unreadable fork owner still counts the pull request merges', () => {
  const lines = ['2026-11-30T10:00:00-06:00\ta b\tMerge pull request #11 from someone/branch-a', '2026-12-01T10:00:00-06:00\ta b\tMerge pull request #12 from someone/branch-b', '2026-12-01T11:00:00-06:00\ta b\tMerge branch main into x'];
  assert.deepEqual(prDaysOf(lines, '', chiDay), ['2026-11-30', '2026-12-01']);
});

test('pr days: a named owner counts only its own pull requests', () => {
  const lines = ['2026-11-30T10:00:00-06:00\ta b\tMerge pull request #11 from Rev4nchist/a', '2026-12-01T10:00:00-06:00\ta b\tMerge pull request #12 from other/b'];
  assert.deepEqual(prDaysOf(lines, 'Rev4nchist', chiDay), ['2026-11-30']);
});

test('weeks: no window ends before the history start', () => {
  const h = dayNo('2026-11-20');
  const ws = weekWindows(dayNo('2026-12-01'), h, 5);
  assert.ok(ws.length > 0);
  for (const w of ws) { assert.ok(w.to >= h, `window ending ${w.to} is before the start`); assert.ok(w.from <= w.to); }
});

test('weeks: a window that straddles the start is cut at the start', () => {
  const h = dayNo('2026-11-27');
  const ws = weekWindows(dayNo('2026-12-01'), h, 5);
  assert.equal(ws.length, 1);
  assert.equal(ws[0].from, h);
});

test('gate deps: a dependency with no lane on the board counts in the total and not as done', () => {
  const laneById = new Map([['a', { id: 'a', state: 'done' }]]);
  const r = gateDeps(new Set(['a', 'b', 'c']), laneById, (l) => l.state);
  assert.equal(r.total, 3);
  assert.equal(r.done, 1);
});

test('finish lane: an id that is part of a longer id does not match', () => {
  const projects = [{ key: 'p1', terminal_lanes: 're-gate-ready-b' }, { key: 'p2', terminal_lanes: 're-gate-ready, other' }];
  assert.equal(goalOfFinish(projects, 're-gate-ready'), 'p2');
  assert.equal(goalOfFinish(projects, 'nothing'), '');
});

test('idle: a lane idle 3.04 days shows 3 and still passes the three day alert', () => {
  const now = Date.parse('2026-12-01T12:00:00Z');
  const lane = { held: true, last_work_at: new Date(now - 3.04 * 864e5).toISOString() };
  const r = idleDays(lane, now);
  assert.equal(r.shown, 3);
  assert.ok(r.raw > 3, `raw ${r.raw} must be above 3`);
});

test('idle: a lane that is not held has no idle days', () => {
  assert.deepEqual(idleDays({ held: false, last_work_at: '2026-12-01T00:00:00Z' }, Date.now()), { shown: '', raw: null });
});

const FACTS = { asof: { iso: '2026-12-06T20:01:49.293Z', chicago: '2026-12-06 14:01', tz: 'America/Chicago' }, day: { date: '2026-12-06', why: 'today' } };

test('clock: the clock and ref come from the facts file asof and default to fork/main', () => {
  const c = rules.clockAndRef(FACTS);
  assert.equal(c.asof, '2026-12-06T20:01:49.293Z');
  assert.equal(c.ms, Date.parse('2026-12-06T20:01:49.293Z'));
  assert.equal(c.day, '2026-12-06');
  assert.equal(c.ref, 'fork/main');
  assert.equal(rules.clockAndRef(FACTS, 'origin/dev').ref, 'origin/dev');
});

test('clock: facts with no asof, a bad time, or a ref that git would read as an option stop the run', () => {
  assert.throws(() => rules.clockAndRef({}), /asof/);
  assert.throws(() => rules.clockAndRef({ asof: { iso: 'not a time' } }), /asof/);
  assert.throws(() => rules.clockAndRef(null), /asof/);
  for (const bad of ['', '--output=x', 'a b', 'main;x', '-x']) assert.throws(() => rules.clockAndRef(FACTS, bad), /ref/, bad);
});

test('run name: updated.by names the run and its day, never the word seat', () => {
  assert.equal(rules.runName(rules.clockAndRef(FACTS)), 'pages-update 2026-12-06');
});

test('stale limit: it is the export value, and a missing or bad value stops the run', () => {
  assert.equal(rules.staleAfterHours({ stale_after_hours: 30 }), 30);
  for (const bad of [{}, { stale_after_hours: 0 }, { stale_after_hours: -1 }, { stale_after_hours: 'x' }, null]) assert.throws(() => rules.staleAfterHours(bad), /stale_after_hours/);
});

test('parked: only the Parked to 2027 section heading of the map counts, and a missing or renamed heading is not parked', () => {
  const map = '# Map\n\nWin 5 is idle on purpose until 2027: see "Parked to 2027 (Dave, 2026-12-05)".\n\n## Parked to 2027 (Dave, 2026-12-05)\n\ntext\n';
  assert.equal(rules.isParked(map), true);
  assert.equal(rules.isParked(map.replace('## Parked to 2027', '## Idle until 2027')), false);
  assert.equal(rules.isParked('Win 5 is idle on purpose until 2027: see "Parked to 2027 (Dave)".'), false, 'a mention in prose is not the heading');
  for (const bad of ['', null, undefined, 42]) assert.equal(rules.isParked(bad), false);
});

test('go-idle alert: it shows when GO is set and nothing is in work, and it is off while the map is parked', () => {
  const idle = { go: true, counts: { byState: { active: 0, review: 0 } }, cap: { used: 0 } };
  assert.equal(rules.goIdleAlert(idle, false), true);
  assert.equal(rules.goIdleAlert(idle, true), false);
  assert.equal(rules.goIdleAlert({ ...idle, go: false }, false), false);
  assert.equal(rules.goIdleAlert({ ...idle, counts: { byState: { active: 1, review: 0 } } }, false), false);
  assert.equal(rules.goIdleAlert({ ...idle, cap: { used: 2 } }, false), false);
  assert.equal(rules.goIdleAlert({ go: true, counts: { byState: {} } }, false), true, 'missing counts read as zero, as the build read them before');
});

// ---- card progress-regions-cut: the lane-to-area map and the by-area rollup -------------------------------------------------------------
const AREA_MAP = JSON.stringify({ schema: 1, lanes: { 'lane-a': 'guards', 'lane-b': 'apps', 'lane-c': '2027', 'lane-gone': 'pr' } });

test('area map: a valid file reads, and the answer for a lane is its area, 2027, or unmapped', () => {
  const m = rules.parseAreaMap(AREA_MAP);
  assert.equal(rules.areaOf('lane-a', m), 'guards');
  assert.equal(rules.areaOf('lane-c', m), '2027');
  assert.equal(rules.areaOf('lane-new', m), 'unmapped', 'a lane the seat has not mapped is never given an area');
  assert.equal(rules.areaOf('lane-a', null), 'unmapped', 'no map file: every lane is unmapped');
  assert.deepEqual(rules.AREA_KEYS, ['guards', 'context', 'continuity', 'coord', 'pr', 'review', 'apps', 't3']);
});

test('area map: an unknown area value, a wrong schema, bad JSON or a non-object lanes stop the build', () => {
  const bad = [JSON.stringify({ schema: 1, lanes: { x: 'billing' } }), JSON.stringify({ schema: 1, lanes: { x: 'unmapped' } }), JSON.stringify({ schema: 2, lanes: {} }),
    '{not json', JSON.stringify({ schema: 1, lanes: ['x'] }), JSON.stringify({ schema: 1 }), JSON.stringify({ schema: 1, lanes: { x: 7 } })];
  for (const t of bad) assert.throws(() => rules.parseAreaMap(t), /lane-areas/, t);
  assert.throws(() => rules.parseAreaMap(JSON.stringify({ schema: 1, lanes: { x: 'billing' } })), /billing/, 'the message names the bad value');
});

test('area map: map rows for lanes that are not on the board are counted, not an error', () => {
  const m = rules.parseAreaMap(AREA_MAP);
  assert.equal(rules.staleMapRows(m, new Set(['lane-a', 'lane-b', 'lane-c', 'lane-new'])), 1);
  assert.equal(rules.staleMapRows(null, new Set(['x'])), 0);
});

test('area rollup: counts per area in the fixed order, the unmapped row is always last and present at zero', () => {
  const L = (area, o = {}) => ({ area, state: 'ready', ask_day: '', has_done_when: 'y', has_next: 'y', ...o });
  const rows = rules.areaRollup([
    L('guards', { state: 'held' }), L('guards', { state: 'blocked', ask_day: '2026-12-01' }), L('guards', { state: 'done' }),
    L('apps', { has_done_when: 'n' }), L('apps', { has_next: 'n' }), L('apps', { has_next: '' }), L('2027', { state: 'active' }),
  ]);
  assert.deepEqual(rows.map((r) => r.area), ['guards', 'context', 'continuity', 'coord', 'pr', 'review', 'apps', 't3', '2027', 'unmapped']);
  const g = rows.find((r) => r.area === 'guards');
  assert.deepEqual([g.open, g.in_work, g.blocked, g.asks], [2, 1, 1, 1], 'a done lane is not open');
  const a = rows.find((r) => r.area === 'apps');
  assert.deepEqual([a.open, a.no_done_when, a.no_next, a.next_unchecked], [3, 1, 1, 1], 'an unknown NEXT flag counts as unchecked, never as no NEXT');
  assert.equal(rows.find((r) => r.area === '2027').in_work, 1, 'a lapsed lease (active) counts as in work, as the gate counts do');
  const u = rows.at(-1);
  assert.equal(u.area, 'unmapped');
  assert.deepEqual([u.open, u.in_work, u.blocked, u.asks, u.no_done_when, u.no_next, u.next_unchecked], [0, 0, 0, 0, 0, 0, 0]);
});

test('area rollup: a lane whose area is not one of the known keys lands in unmapped, never in a new row', () => {
  const rows = rules.areaRollup([{ area: 'billing', state: 'ready', ask_day: '', has_done_when: 'y', has_next: 'y' }]);
  assert.equal(rows.length, 10);
  assert.equal(rows.at(-1).open, 1);
});

test('lane flags: an export flag reads as y or n, and a missing flag reads as not checked (empty)', () => {
  assert.equal(rules.flagOf({ has_next: true }, 'has_next'), 'y');
  assert.equal(rules.flagOf({ has_next: false }, 'has_next'), 'n');
  assert.equal(rules.flagOf({}, 'has_next'), '', 'an export from before the flag existed says nothing');
  assert.equal(rules.flagOf({ has_next: 'true' }, 'has_next'), '', 'only a real boolean counts');
});

// Card pages-v2-data-run-export (repair plan step 2): the build reads the export of its own run, and its windows end on the last full day.
const ASOF = '2026-12-23T14:15:16Z'; // 08:15 in Chicago
const NIGHTLY = '2026-12-23T05:56:24Z'; // 22 Dec 23:56 in Chicago: the export the wrong page of 23 Dec was built from

test('run export: the export of the same run passes, the nightly export stops with one line that names both times', () => {
  assert.doesNotThrow(() => rules.requireExportOfRun('2026-12-23T14:15:16.764Z', ASOF));
  assert.throws(() => rules.requireExportOfRun(NIGHTLY, ASOF), (e) => !/\n/.test(e.message) && e.message.includes(NIGHTLY) && e.message.includes(ASOF));
});

test('run export: more than 10 minutes after the facts clock stops, 10 minutes passes', () => {
  assert.doesNotThrow(() => rules.requireExportOfRun('2026-12-23T14:25:16Z', ASOF));
  assert.throws(() => rules.requireExportOfRun('2026-12-23T14:25:17Z', ASOF), /10 minutes/);
});

test('run export: an export from before this run stops; a database clock 60 seconds behind passes', () => {
  assert.doesNotThrow(() => rules.requireExportOfRun('2026-12-23T14:14:16Z', ASOF));
  assert.throws(() => rules.requireExportOfRun('2026-12-23T14:14:15Z', ASOF), /before this run/);
  assert.throws(() => rules.requireExportOfRun('2026-12-23T14:06:16Z', ASOF), /before this run/);
});

test('run export: another Chicago day stops although the two times are 6 minutes apart; a missing time stops', () => {
  assert.throws(() => rules.requireExportOfRun('2026-12-23T05:57:00Z', '2026-12-23T06:03:00Z'), /day/);
  assert.throws(() => rules.requireExportOfRun(undefined, ASOF));
  assert.throws(() => rules.requireExportOfRun('not a time', ASOF));
});

const days = (w) => [rules.dayOf(w.from), rules.dayOf(w.to)];

test('windows: 1, 7 and 14 days end on the day before the data day, and the earlier window ends where this one starts', () => {
  const today = dayNo('2026-12-23');
  assert.deepEqual(days(rules.dayWindow(today, 1)), ['2026-12-22', '2026-12-22']);
  assert.deepEqual(days(rules.dayWindow(today, 7)), ['2026-12-16', '2026-12-22']);
  assert.deepEqual(days(rules.dayWindow(today, 7, 1)), ['2026-12-09', '2026-12-15']);
  assert.deepEqual(days(rules.dayWindow(today, 14)), ['2026-12-09', '2026-12-22']);
});

// Card pages-v2-data-run-export, steps 4 and 5: parked cards apart, one base, and the open line with its reopened lanes.
const row = (o = {}) => ({ state: 'ready', on_2027_list: 'n', ask_day: '', band: 'P2', never_claimed: false, age_d: 1, idle_raw: null, lease_live: false, parked_note: false, ...o });

test('open lanes at a day end: a reopened lane is open from its reopen to its next close, and a card created as done is never open', () => {
  const lanes = [
    { state: 'done', created_day: '2026-11-01', done_day: '2026-11-08', reopened: [{ done_day: '2026-11-03', reopen_day: '2026-11-05' }] },
    { state: 'ready', created_day: '2026-11-04', done_day: '' },
    { state: 'done', created_day: '2026-11-02', done_day: '' },
  ];
  const at = (day) => rules.openAtEndOf(lanes, day);
  assert.deepEqual(['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-07', '2026-11-08'].map(at), [1, 1, 0, 1, 2, 2, 1]);
});

test('board split: a parked lane leaves waiting and no-ask; blocked stays the sum of parked and waiting', () => {
  const open = [
    row({ state: 'blocked', on_2027_list: 'y' }), row({ state: 'blocked', on_2027_list: 'y', ask_day: '2026-12-01' }),
    row({ state: 'blocked' }), row({ state: 'blocked', ask_day: '2026-12-01' }), row({ state: 'backlog', on_2027_list: 'y' }),
  ];
  assert.deepEqual(rules.boardSplit(open), { blocked: 4, on_list: 3, blocked_2027: 2, waiting: 2, noask: 1 });
});

test('alerts: a parked lane is never unbanded and old, and a lane its holder parked is never idle', () => {
  const limits = { unbanded_days: 14, idle_alert_days: 7 };
  const old = { state: 'blocked', band: '', never_claimed: true, age_d: 30 };
  const idle = { state: 'held', lease_live: true, idle_raw: 9 };
  const a = rules.alertLanes([row({ ...old, id: 'u' }), row({ ...old, id: 'p', on_2027_list: 'y' }), row({ ...idle, id: 'i' }), row({ ...idle, id: 'n', parked_note: true })], limits);
  assert.deepEqual([a.unbanded.map((l) => l.id), a.idle.map((l) => l.id)], [['u'], ['i']]);
});

test('blocked comparison: the parked split of the earlier snapshot, else a text that says why there is no number', () => {
  assert.deepEqual(rules.blockedPrior({ day: '2026-12-15', blocked: 22, blocked_waiting: 4 }, '2026-12-15'), { value: 4, text: 'snapshot of 15 Dec' });
  assert.deepEqual(rules.blockedPrior({ day: '2026-12-15', blocked: 22 }, '2026-12-15'), { value: '', text: 'no earlier count: the snapshot of 15 Dec has no parked split' });
  assert.deepEqual(rules.blockedPrior(undefined, '2026-12-08'), { value: '', text: 'no snapshot for 8 Dec' });
});

test('goal status: the map parks the program only while no open lane of the goal is open for work', () => {
  const goal = (working) => rules.goalStatus({ parkedProject: false, mapParked: true, replaced: 1, gates: 2, fDone: 0, fTotal: 2, open: 3, onList: 2, working }).status;
  assert.equal(goal(0), 'Parked to 2027');
  assert.equal(goal(1), 'Finish line replaced', 'a lane of the program is open for work again');
});

test('open for work: not the master card, not blocked, not parked', () => {
  const lanes = [{ state: 'blocked' }, { state: 'master' }, { state: 'ready', on_2027_list: 'y' }, { state: 'ready' }, { state: 'held' }, { state: 'backlog' }, { state: 'active' }];
  assert.equal(rules.openForWork(lanes), 4);
  assert.equal(rules.openForWork(lanes.slice(0, 3)), 0);
});

test('goal status: only parked open lanes read Parked to 2027, the map parks the program, and a parked project stays Parked', () => {
  const goal = (o) => rules.goalStatus({ parkedProject: false, mapParked: false, replaced: 0, gates: 0, fDone: 0, fTotal: 2, open: 3, onList: 0, ...o }).status;
  assert.equal(goal({ onList: 3 }), 'Parked to 2027');
  assert.equal(goal({ onList: 3, fDone: 2 }), 'Parked to 2027', 'parked comes before the finish lines');
  assert.equal(goal({ onList: 2 }), 'In progress');
  assert.equal(goal({ mapParked: true, replaced: 1, gates: 2 }), 'Parked to 2027');
  assert.equal(goal({ parkedProject: true, onList: 3 }), 'Parked');
  assert.equal(goal({ open: 0, fDone: 2 }), 'Met (close reason not recorded)');
  assert.equal(goal({ replaced: 1, gates: 2 }), 'Finish line replaced');
  assert.equal(goal({ fTotal: 0 }), 'No finish line');
  assert.equal(goal({ fDone: 2 }), 'Finish lanes done, done-when not checked');
});

test('goal tallies: in work counts the goals with a held lane, not the status codes, and Unassigned is no goal', () => {
  const g = (code, held, key = 'g') => ({ key, code, held });
  assert.deepEqual(rules.goalTallies([g('progress', 1), g('progress', 0), g('replaced', 0), g('finish_open', 2), g('met', 0), g('no_end', 1), g('parked', 0), g('no_end', 9, 'unassigned')]), { met: 1, working: 3, finish_open: 1, no_end: 1 });
});

test('forecast: only the lanes that are not parked are left to do, and a parked or replaced goal has none', () => {
  assert.equal(rules.weeksLeft({ code: 'progress', left: 2, net14w: 2 }), 1);
  assert.equal(rules.weeksLeft({ code: 'progress', left: 0, net14w: 2 }), '');
  assert.equal(rules.weeksLeft({ code: 'progress', left: 2, net14w: -1 }), '');
  assert.equal(rules.weeksLeft({ code: 'parked', left: 2, net14w: 2 }), '');
  assert.equal(rules.weeksLeft({ code: 'replaced', left: 2, net14w: 2 }), '');
});

test('a lost split stops the build: the map parks the program and no lane of the export carries the later flag', () => {
  const map = '# Map\n## Parked to 2027 (Dave)\n- `a`\n';
  assert.equal(rules.splitLost([{ id: 'a' }, { id: 'b', later: false }], map), true);
  assert.equal(rules.splitLost([{ id: 'a' }, { id: 'b', later: true }], map), false);
  assert.equal(rules.splitLost([{ id: 'a' }], '# Map\n'), false, 'nothing is parked, so nothing is lost');
});

test('goal status: a program that only the map parks does not claim that every lane waits', () => {
  const at = (o) => rules.goalStatus({ parkedProject: false, mapParked: false, replaced: 0, gates: 0, fDone: 0, fTotal: 2, open: 3, onList: 0, ...o }).why;
  assert.match(at({ mapParked: true }), /The map parks this program to 2027/);
  assert.match(at({ onList: 3 }), /Every open lane/);
});

test('finish and gate rows: a parked lane reads parked, never Blocked', () => {
  assert.equal(rules.rowState({ on_list: true }, 'blocked'), 'parked');
  assert.equal(rules.rowState({ on_list: false }, 'blocked'), 'blocked');
  assert.equal(rules.rowState({ on_list: false }, 'done'), 'done');
  assert.equal(rules.rowState(undefined, 'not on board'), 'not on board');
});

test('area of a lane: the 2027 row holds the parked lanes and no other', () => {
  const map = new Map([['mapped', 'guards'], ['seat-says-later', '2027']]);
  assert.equal(rules.areaFor('mapped', map, false), 'guards');
  assert.equal(rules.areaFor('mapped', map, true), '2027');
  assert.equal(rules.areaFor('seat-says-later', map, false), 'unmapped', 'not parked, so not in the parked row');
  assert.equal(rules.areaFor('new', null, false), 'unmapped');
});

// Card pages-v2-data-run-export, step 8: the remaining counts.
test('pr days: a squash land counts, and a subject that only names a number does not', () => {
  const lines = ['2026-11-30T10:00:00-06:00\ta b\tMerge pull request #11 from Rev4nchist/a', '2026-12-01T10:00:00-06:00\ta\tfix: a squash land (#12)', '2026-12-02T10:00:00-06:00\ta\tfix: see #13 for why', '2026-12-03T10:00:00-06:00\ta b\tMerge pull request #14 from other/b'];
  assert.deepEqual(prDaysOf(lines, 'Rev4nchist', chiDay), ['2026-11-30', '2026-12-01']);
  const upstream = '2026-11-01T10:00:00-06:00\ta\tdocs: from the project this one was forked from (#9)';
  assert.deepEqual(prDaysOf([upstream, ...lines], 'Rev4nchist', chiDay), ['2026-11-30', '2026-12-01'], 'before the first pull request of the fork it is not our land');
});

test('pr days: parents tell a merge from a squash land, not the first word of the title', () => {
  const lines = ['2026-11-30T10:00:00-06:00\ta b\tMerge pull request #11 from Rev4nchist/a', '2026-12-01T10:00:00-06:00\ta\tMerge the two lane readers (#15)', '2026-12-02T10:00:00-06:00\ta b\tMerge branch main into x (#99)'];
  assert.deepEqual(prDaysOf(lines, 'Rev4nchist', chiDay), ['2026-11-30', '2026-12-01']);
});

test('pr days: the fork owner matches without letter case, as on GitHub', () => {
  assert.deepEqual(prDaysOf(['2026-11-30T10:00:00-06:00\ta b\tMerge pull request #11 from Rev4nchist/a'], 'rev4nchist', chiDay), ['2026-11-30']);
});

test('ties:the best day is the latest of the tied days and says how many tie, the longest streak is the later one', () => {
  assert.deepEqual(rules.bestDay([{ day: 'd1', n: 42 }, { day: 'd2', n: 3 }, { day: 'd3', n: 42 }], 'n'), { value: 42, day: 'd3', tied: 2 });
  assert.deepEqual(rules.longestStreak([1, 1, 0, 1, 1]), { length: 2, end: 4 });
  assert.deepEqual(rules.longestStreak([1, 1, 1, 0, 1]), { length: 3, end: 2 });
  assert.deepEqual(rules.longestStreak([0, 0]), { length: 0, end: -1 });
});

test('a closed goal says the day it was closed, before every other state', () => {
  const s = rules.goalStatus({ closedDay: '2026-12-01', parkedProject: true, mapParked: false, replaced: 0, gates: 0, fDone: 0, fTotal: 0, open: 0, onList: 0 });
  assert.deepEqual([s.code, s.status], ['closed', 'Closed 1 Dec']);
});

test('forecast: a closed goal has none', () => {
  assert.equal(rules.weeksLeft({ code: 'closed', left: 2, net14w: 2 }), '');
});

test('next goal: the sentence shows with its day while its card is open, and goes when the card is done or parked', () => {
  const p = { next_goal: 'Build the board page.', next_goal_card: 'c', next_goal_day: '2026-12-23' };
  const lane = (o) => new Map([['c', { state: 'ready', on_list: false, ...o }]]);
  assert.equal(rules.nextGoal(p, lane()), 'Build the board page. (typed 23 Dec)');
  assert.equal(rules.nextGoal(p, lane({ state: 'done' })), '');
  assert.equal(rules.nextGoal(p, lane({ on_list: true })), '');
  assert.equal(rules.nextGoal(p, new Map()), '', 'a card that is not on the board is not a next step');
  assert.equal(rules.nextGoal({ next_goal: 'Untied sentence.' }, lane()), '', 'a sentence with no card cannot be checked');
  assert.equal(rules.nextGoal(undefined, lane()), '');
});

test('streak: a zero on the data day does not end a streak, a zero before it does', () => {
  assert.equal(rules.currentStreak([0, 2, 3, 0]), 2, 'today is not over: count back from yesterday');
  assert.equal(rules.currentStreak([0, 2, 3, 1]), 3, 'a day with work counts today');
  assert.equal(rules.currentStreak([4, 0, 1]), 1);
  assert.equal(rules.currentStreak([4, 0, 0]), 0, 'yesterday was zero');
  assert.equal(rules.currentStreak([0]), 0);
  assert.equal(rules.currentStreak([]), 0);
});

/** Runs the real build with a temp home, so the "live" lane-dash folder of the refusal is a temp folder. The checks run before any library load. */
function buildRun(t, args, { exportedAt, refSha = 'a'.repeat(40) } = {}) {
  const dir = makeTempDir('v2-run-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const live = join(dir, '.claude', 'state', 'lane-dash');
  const scratch = join(dir, 'run', 'lane-dash');
  for (const d of [live, scratch]) mkdirSync(d, { recursive: true });
  const meta = JSON.stringify({ rows: [{ exported_at: exportedAt ?? ASOF }] });
  writeFileSync(join(live, 'meta.json'), meta);
  writeFileSync(join(scratch, 'meta.json'), meta);
  const facts = join(dir, 'run', 'facts.json');
  writeFileSync(facts, JSON.stringify({ asof: { iso: ASOF }, day: { date: '2026-12-23' }, ...(refSha ? { ref: 'fork/main', ref_sha: refSha } : {}) }));
  const out = join(dir, 'run', 'progress');
  const r = spawnSync(process.execPath, [BUILD, '--out', out, '--facts', facts, ...args({ live, scratch })], { encoding: 'utf8', env: { ...process.env, USERPROFILE: dir, HOME: dir }, timeout: 60_000 });
  return { r, out };
}
const refused = ({ r, out }, re) => {
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr.trim(), re);
  assert.equal(r.stderr.trim().split('\n').length, 1, 'one line');
  assert.equal(existsSync(out), false, 'nothing written');
};

test('build: --export is required', (t) => refused(buildRun(t, () => []), /--export/));
test('build: --export that names the live lane-dash folder is refused', (t) => refused(buildRun(t, ({ live }) => ['--export', live]), /live/));
test('build: an export of another run stops the build before anything is written', (t) => refused(buildRun(t, ({ scratch }) => ['--export', scratch], { exportedAt: NIGHTLY }), /not the export of this run/));
test('build: facts that name no commit stop the build, with no fall back to fork/main', (t) => refused(buildRun(t, ({ scratch }) => ['--export', scratch], { refSha: null }), /ref_sha/));
