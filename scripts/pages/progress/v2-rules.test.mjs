import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { prDaysOf, weekWindows, gateDeps, goalOfFinish, idleDays, dayNo } from './v2-rules.mjs';
import * as rules from './v2-rules.mjs'; // the card progress-one-clock functions: a missing one fails its own test, not the whole file

const chiDay = (iso) => iso.slice(0, 10);
const BUILD = join(dirname(fileURLToPath(import.meta.url)), 'build-v2-data.mjs');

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
  const dir = mkdtempSync(join(tmpdir(), 'v2-run-'));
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
