import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prDaysOf, weekWindows, gateDeps, goalOfFinish, idleDays, dayNo } from './v2-rules.mjs';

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
