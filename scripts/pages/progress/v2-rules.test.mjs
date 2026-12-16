import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prDaysOf, weekWindows, gateDeps, goalOfFinish, idleDays, dayNo } from './v2-rules.mjs';
import * as rules from './v2-rules.mjs'; // the card progress-one-clock functions: a missing one fails its own test, not the whole file

const chiDay = (iso) => iso.slice(0, 10);

test('pr days: an unreadable fork owner still counts the pull request merges', () => {
  const lines = ['2026-11-30T10:00:00-06:00\tMerge pull request #11 from someone/branch-a', '2026-12-01T10:00:00-06:00\tMerge pull request #12 from someone/branch-b', '2026-12-01T11:00:00-06:00\tMerge branch main into x'];
  assert.deepEqual(prDaysOf(lines, '', chiDay), ['2026-11-30', '2026-12-01']);
});

test('pr days: a named owner counts only its own pull requests', () => {
  const lines = ['2026-11-30T10:00:00-06:00\tMerge pull request #11 from Rev4nchist/a', '2026-12-01T10:00:00-06:00\tMerge pull request #12 from other/b'];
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

// Card pages-v2-data-run-export: the build reads the lane export that collect-facts wrote for this run (the sibling lane-dash folder of facts.json),
// never the live ~/.claude/state/lane-dash folder. RED on main: rules.laneExportDir and rules.requireLaneExport do not exist yet.
const RUN_FACTS = 'C:/runs/2026-12-15-pages/facts.json';
const LIVE_DIR = 'C:/Users/x/.claude/state/lane-dash';

test('export dir: a real run reads the lane-dash folder beside facts.json, not the live folder', () => {
  const dir = rules.laneExportDir({ factsPath: RUN_FACTS });
  assert.equal(dir.replace(/\\/g, '/'), 'C:/runs/2026-12-15-pages/lane-dash');
  assert.notEqual(dir.replace(/\\/g, '/'), LIVE_DIR);
});

test('export dir: --export names the folder only in test mode', () => {
  assert.equal(rules.laneExportDir({ factsPath: RUN_FACTS, exportFlag: 'C:/t/export', testMode: true }).replace(/\\/g, '/'), 'C:/t/export');
  assert.equal(rules.laneExportDir({ factsPath: RUN_FACTS, exportFlag: 'C:/t/export', testMode: false }).replace(/\\/g, '/'), 'C:/runs/2026-12-15-pages/lane-dash', 'a real run ignores the flag');
});

test('export dir: a missing export stops with one line that names the folder and the fix', () => {
  assert.throws(() => rules.requireLaneExport('C:/runs/2026-12-15-pages/lane-dash', () => false),
    (e) => !/\n/.test(e.message) && /lane-dash/.test(e.message) && /collect-facts/.test(e.message) && /--export/.test(e.message));
  assert.doesNotThrow(() => rules.requireLaneExport('C:/runs/2026-12-15-pages/lane-dash', () => true));
});

test('export dir: the stop checks the files the build needs, not only the folder', () => {
  const seen = [];
  rules.requireLaneExport('C:/r/lane-dash', (p) => { seen.push(p.replace(/\\/g, '/').split('/').pop()); return true; });
  for (const f of ['meta.json', 'projects.json', 'snapshots.json', 'targets.json']) assert.ok(seen.includes(f), `${f} is checked`);
});
