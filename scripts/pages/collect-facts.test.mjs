import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { dayBounds, pickDay, boardFacts, landRows, collect, stuckFrom } from './collect-facts.mjs';

test('a Chicago day in standard time starts at 06:00 UTC', () => {
  const b = dayBounds('2026-11-30');
  assert.equal(new Date(b.start).toISOString(), '2026-11-30T06:00:00.000Z');
  assert.equal(new Date(b.end).toISOString(), '2026-12-01T06:00:00.000Z');
});

test('the spring DST day is 23 hours and the fall DST day is 25 hours', () => {
  const spring = dayBounds('2026-03-08');
  const fall = dayBounds('2026-11-01');
  assert.equal((spring.end - spring.start) / 3_600_000, 23);
  assert.equal((fall.end - fall.start) / 3_600_000, 25);
});

test('before 06:00 Chicago the run takes the last work day and says so', () => {
  const r = pickDay(Date.parse('2026-12-01T10:00:00Z'));
  assert.equal(r.day, '2026-11-30');
  assert.match(r.why, /last work day/);
  assert.equal(pickDay(Date.parse('2026-12-01T16:30:00Z')).day, '2026-12-01');
  assert.equal(pickDay(Date.parse('2026-12-01T10:00:00Z'), '2026-11-29').day, '2026-11-29');
});

test('boardFacts counts asks on open lanes only and the blocked lanes with no ask', () => {
  const now = Date.parse('2026-12-01T00:00:00Z');
  const rows = [
    { state: 'blocked', dave_ask_at: '2026-11-21T00:00:00Z' },
    { state: 'blocked', dave_ask_at: null },
    { state: 'done', dave_ask_at: '2026-10-01T00:00:00Z' },
    { state: 'ready', dave_ask_at: null },
  ];
  const b = boardFacts(rows, now);
  assert.equal(b.asks.count, 1);
  assert.equal(b.asks.oldest_days, 10);
  assert.deepEqual(b.asks.rows.map((r) => [r.id, r.age_days]), [[undefined, 10]]);
  assert.equal(b.blocked_no_ask, 1);
  assert.equal(b.open, 3);
});

test('landRows joins a land tap to its card by the lane field and ignores other steps and days', () => {
  const text = [
    { kind: 'tap', step: 'land', at: '2026-11-30T12:00:00Z', pr: 849, lane: ['card-a'] },
    { kind: 'tap', step: 'open-pr', at: '2026-11-30T12:00:00Z', pr: 850, lane: ['card-b'] },
    { kind: 'tap', step: 'land', at: '2026-11-29T12:00:00Z', pr: 800, lane: ['card-c'] },
  ].map((r) => JSON.stringify(r)).join('\n');
  const rows = landRows(text, Date.parse('2026-11-30T06:00:00Z'), Date.parse('2026-12-01T06:00:00Z'));
  assert.deepEqual(rows.map((r) => [r.pr, r.lanes]), [[849, ['card-a']]]);
});

test('a missing lane export stops the run with exit 2', () => {
  const r = collect(['--no-gh', '--lane-dash', 'Z:/no/such/dir', '--state', 'Z:/no/such/state']);
  assert.equal(r.code, 2);
  assert.match(r.err, /lane-export/);
});

test('stuckFrom flags each provable trigger and stays empty when nothing is wrong', async () => {
  const { stuckFrom } = await import('./collect-facts.mjs');
  const now = Date.parse('2026-12-01T12:00:00Z');
  const rows = [
    { id: 'a', state: 'blocked', dave_ask_at: '2026-10-20T00:00:00Z', held: false },
    { id: 'b', state: 'blocked', dave_ask_at: null, held: false },
    { id: 'c', state: 'active', held: true, last_work_at: '2026-12-01T01:00:00Z', lease_expires_at: '2026-12-01T20:00:00Z' },
    { id: 'd', state: 'active', held: true, last_work_at: '2026-12-01T11:00:00Z', lease_expires_at: '2026-12-01T03:00:00Z' },
  ];
  const kinds = stuckFrom(boardFacts(rows, now), { fail: 33, ends: 100 }).map((s) => s.kind).sort();
  assert.deepEqual(kinds, ['asks-over-limit', 'blocked-no-ask', 'fail-rate', 'idle-live-lease', 'lapsed-lease']);
  const calm = [{ id: 'e', state: 'active', held: true, last_work_at: '2026-12-01T11:30:00Z', lease_expires_at: '2026-12-01T20:00:00Z' }];
  assert.deepEqual(stuckFrom(boardFacts(calm, now), { fail: 10, ends: 100 }), []);
});

test('a FAIL rate of 7 of 23 is over the 30 percent limit although it rounds to 30', () => {
  const calm = boardFacts([{ id: 'e', state: 'active', held: true, last_work_at: '2026-12-01T11:30:00Z', lease_expires_at: '2026-12-01T20:00:00Z' }], Date.parse('2026-12-01T12:00:00Z'));
  assert.deepEqual(stuckFrom(calm, { fail: 7, ends: 23 }), [{ kind: 'fail-rate', n: 30 }]);
  assert.deepEqual(stuckFrom(calm, { fail: 6, ends: 20 }), []);
  assert.deepEqual(stuckFrom(calm, { fail: 0, ends: 0 }), []);
});

test('the day before is a calendar step on the Chicago date, also just after a DST change', () => {
  assert.equal(pickDay(Date.parse('2026-03-09T05:30:00Z')).day, '2026-03-08');
  assert.equal(pickDay(Date.parse('2026-11-01T06:30:00Z')).day, '2026-10-31');
  assert.equal(pickDay(Date.parse('2026-03-01T07:30:00Z')).day, '2026-02-28');
});

test('a failed gh read makes the gh source not ok, and ciRead reports the read apart from the CI state', async () => {
  const { ciRead } = await import('./collect-facts.mjs');
  const r = ciRead('Z:/no/such/repo', 'x/y', 'a'.repeat(40));
  assert.deepEqual(r, { state: 'not checked', ok: false });
});

// ---- card pages-collector-hardening: abnormal-day defects (a) to (d) ----

test('(a) the gh source is ok only when at least one CI read ran and every read worked', async () => {
  const { ghStatus } = await import('./collect-facts.mjs');
  assert.equal(ghStatus(true, []).ok, false, 'no land was read: not checked, never ok');
  assert.equal(ghStatus(true, [{ ok: true }, { ok: true }]).ok, true);
  assert.equal(ghStatus(true, [{ ok: true }, { ok: false }]).ok, false);
  assert.equal(ghStatus(false, [{ ok: true }]).ok, false, '--no-gh is never ok');
});

test('(b) a cancelled run is not red, a failed run is, and only cancelled runs read as cancelled', async () => {
  const { ciState } = await import('./collect-facts.mjs');
  const done = (conclusion) => ({ status: 'completed', conclusion });
  assert.equal(ciState([done('success'), done('cancelled')]), 'green', 'a superseded run does not turn the merge red');
  assert.equal(ciState([done('success'), done('failure')]), 'red');
  assert.equal(ciState([done('cancelled'), done('cancelled')]), 'cancelled');
  assert.equal(ciState([done('success'), { status: 'in_progress', conclusion: null }]), 'running');
  assert.equal(ciState([]), 'not checked');
});

test('(b) ciRead asks for 100 runs a page and follows the pages', () => {
  const src = fs.readFileSync(new URL('./collect-facts.mjs', import.meta.url), 'utf8');
  assert.match(src, /per_page=100/);
  assert.match(src, /--paginate/);
});

test('(c) a lane export older than the limit is marked stale and the Stuck line says so; a missing time is not ok', async () => {
  const { exportAge } = await import('./collect-facts.mjs');
  const now = Date.parse('2026-12-01T20:00:00Z');
  assert.deepEqual(exportAge('2026-12-01T19:30:00Z', now), { ok: true, stale: false, hours: 0 });
  const old = exportAge('2026-12-01T10:00:00Z', now);
  assert.equal(old.ok, true);
  assert.equal(old.stale, true);
  assert.equal(old.hours, 10);
  assert.equal(exportAge(undefined, now).ok, false);
  assert.equal(exportAge('not a time', now).ok, false);
});

test('(c) collect marks an old export stale in its source row and adds an export-stale Stuck entry', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pch-stale-'));
  try {
    const lane = path.join(dir, 'lane-dash');
    fs.mkdirSync(lane);
    fs.writeFileSync(path.join(lane, 'lanes-all.json'), JSON.stringify({ exportedAt: '2026-11-29T10:00:00Z', rows: [] }));
    const r = collect(['--no-gh', '--day', '2026-11-30', '--now', '2026-12-01T20:00:00Z', '--lane-dash', lane, '--state', path.join(dir, 'state')]);
    const src = r.facts.sources.find((s) => s.name === 'lane-export');
    assert.equal(src.ok, true);
    assert.equal(src.stale, true);
    assert.ok(r.facts.stuck.some((s) => s.kind === 'export-stale'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('(a) collect adds a projects source row: ok with a good projects.json, not ok when it is missing or malformed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puf-proj-'));
  try {
    const lane = path.join(dir, 'lane-dash');
    fs.mkdirSync(lane);
    fs.writeFileSync(path.join(lane, 'lanes-all.json'), JSON.stringify({ exportedAt: '2026-12-01T19:00:00Z', rows: [] }));
    const run = () => collect(['--no-gh', '--day', '2026-11-30', '--now', '2026-12-01T20:00:00Z', '--lane-dash', lane, '--state', path.join(dir, 'state')]);
    const row = (r) => r.facts.sources.find((s) => s.name === 'projects');
    assert.equal(row(run()).ok, false, 'missing file');
    assert.equal(run().facts.finish, undefined, 'no finish facts without projects');
    fs.writeFileSync(path.join(lane, 'projects.json'), '{not json');
    assert.equal(row(run()).ok, false, 'malformed file');
    fs.writeFileSync(path.join(lane, 'projects.json'), JSON.stringify({ exportedAt: '2026-12-01T19:00:00Z', rows: [] }));
    const good = run();
    assert.equal(row(good).ok, true, 'good file');
    assert.ok(good.facts.finish, 'finish facts present');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
