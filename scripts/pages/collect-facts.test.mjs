import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { makeTempDir } from '../lib/temp-tracker.mjs';
import { dayBounds, pickDay, boardFacts, landRows, collect, stuckFrom, landsFromGit, pairRuns } from './collect-facts.mjs';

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

// Card pages-v2-data-run-export, step 4: Today counts the same lanes as Lane Progress.
test('boardFacts counts one base: reminders out, parked apart, the master card apart, and the asks keep every lane', () => {
  const now = Date.parse('2026-12-01T12:00:00Z');
  const live = '2026-12-01T20:00:00Z';
  const held = (id, o = {}) => ({ id, state: 'active', track: 'ops', held: true, lease_expires_at: live, ...o });
  const rows = [
    { id: 'flag', state: 'blocked', track: 'ops', later: true }, { id: 'mapped', state: 'blocked', track: 'ops' }, { id: 'stuck', state: 'blocked', track: 'ops' },
    { id: 'reminder', state: 'blocked', track: 'reminders', later: true, dave_ask_at: '2026-11-30T00:00:00Z' },
    held('re-program', { last_work_at: '2026-11-20T00:00:00Z' }), held('quiet', { parked: true, last_work_at: '2026-11-20T00:00:00Z' }),
  ];
  const b = boardFacts(rows, now, new Set(['mapped']));
  assert.deepEqual([b.lanes, b.open, b.done], [5, 5, 0]);
  assert.equal(b.asks.count, 1, 'the ask of a reminder lane stays on the list');
  assert.deepEqual([b.blocked_no_ask, b.parked], [1, 2]);
  assert.deepEqual(b.sessions.map((s) => [s.lane, s.apart === true, s.parked_note === true]), [['re-program', true, false], ['quiet', false, true]]);
  assert.deepEqual(stuckFrom(b, null).map((s) => s.kind), ['blocked-no-ask'], 'the master card and a lane its holder parked are not idle');
});

test('a lease is judged at the export time, the time Lane Progress uses', () => {
  const rows = [{ id: 'a', state: 'active', held: true, lease_expires_at: '2026-12-01T12:00:15Z' }];
  const clock = Date.parse('2026-12-01T12:00:00Z');
  assert.equal(boardFacts(rows, clock).sessions[0].lapsed, false);
  assert.equal(boardFacts(rows, clock, new Set(), Date.parse('2026-12-01T12:00:30Z')).sessions[0].lapsed, true);
});

// Card pages-v2-data-run-export, step 8: a squash land is a land.
test('landsFromGit counts a merge and a squash land of the first parent, and no other commit', () => {
  const dir = makeTempDir('lands-');
  const git = (...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { encoding: 'utf8' });
  const commit = (text) => git('commit', '-q', '--allow-empty', '-m', text);
  execFileSync('git', ['init', '-q', '-b', 'main', dir]);
  git('config', 'core.hooksPath', 'no-hooks');
  commit('start');
  git('checkout', '-q', '-b', 'side');
  commit('work (#99)');
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-ff', '-m', 'Merge pull request #5 from o/side', 'side');
  commit('feat: a squash land (#7)');
  commit('chore: a direct commit, see #8');
  const lands = landsFromGit(dir, 'main', Date.now() - 3_600_000, Date.now() + 3_600_000);
  assert.deepEqual(lands.map((l) => l.pr).sort((a, b) => a - b), [5, 7]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('landsFromGit: a merge from another owner, or of a branch, is not a land, as on Lane Progress', () => {
  const dir = makeTempDir('lands-owner-');
  const git = (...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { encoding: 'utf8' });
  execFileSync('git', ['init', '-q', '-b', 'main', dir]);
  git('config', 'core.hooksPath', 'no-hooks');
  git('remote', 'add', 'fork', 'https://github.com/ours/repo.git');
  git('commit', '-q', '--allow-empty', '-m', 'start');
  for (const [n, owner] of [[5, 'ours'], [6, 'other']]) {
    git('checkout', '-q', '-b', `b${n}`);
    git('commit', '-q', '--allow-empty', '-m', 'work');
    git('checkout', '-q', 'main');
    git('merge', '-q', '--no-ff', '-m', `Merge pull request #${n} from ${owner}/b${n}`, `b${n}`);
  }
  git('checkout', '-q', '-b', 'side');
  git('commit', '-q', '--allow-empty', '-m', 'work');
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-ff', '-m', 'Merge branch side', 'side');
  const lands = landsFromGit(dir, 'main', Date.now() - 3_600_000, Date.now() + 3_600_000);
  assert.deepEqual(lands.map((l) => l.pr), [5]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a lapsed lease of a row that the held count leaves out is not stuck', () => {
  const board = boardFacts([], Date.parse('2026-12-01T12:00:00Z'));
  board.sessions.push({ lapsed: true, apart: true, idle_hours: null });
  assert.deepEqual(stuckFrom(board, null), []);
  board.sessions.push({ lapsed: true, apart: false, idle_hours: null });
  assert.deepEqual(stuckFrom(board, null), [{ kind: 'lapsed-lease', n: 1 }]);
});

test('the fail-rate alert counts the same runs as the pre-pr line', () => {
  const board = boardFacts([], Date.parse('2026-12-01T12:00:00Z'));
  const runs = { fail: 4, ends: 10, pair: { pass: 9, fail: 1, error: 0 } };
  assert.deepEqual(stuckFrom(board, runs), [], '1 of the 10 runs of the day failed');
  assert.deepEqual(stuckFrom(board, { ...runs, pair: { pass: 1, fail: 1, error: 0 } }), [{ kind: 'fail-rate', n: 50 }]);
});

test('pre-pr runs are paired by process: a run still on is not lost, and an end from before the day stands apart', () => {
  const day = Date.parse('2026-12-23T06:00:00Z'), now = day + 8 * 3_600_000;
  const start = (pid, at) => ({ ts: at, event: 'start', kind: 'pre-pr', pid });
  const end = (pid, at, fail = false) => ({ ts: at, event: 'end', kind: 'pre-pr', pid, error: false, fail });
  const rows = [
    start(1, day - 3_600_000), end(1, day + 100), // began the day before
    start(2, day + 200), end(2, day + 300), start(3, day + 400), end(3, day + 500, true),
    start(4, day + 600), start(5, day + 700), // 4 still has its process, 5 has none
    { ts: day + 800, event: 'start', kind: 'hook-build', pid: 6 },
  ];
  assert.deepEqual(pairRuns(rows, day, now, new Set(['pre-pr:4'])), { starts: 4, pass: 1, fail: 1, error: 0, running: 1, lost: 1, carried: 1 });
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

test('(d) a park map that cannot be read gives no lane facts, never an empty park list', (t) => {
  const dir = makeTempDir('pch-nomap-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lane = path.join(dir, 'lane-dash');
  fs.mkdirSync(lane);
  fs.writeFileSync(path.join(lane, 'lanes-all.json'), JSON.stringify({ exportedAt: '2026-12-01T19:00:00Z', rows: [] }));
  const repo = path.join(dir, 'no-map');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  const r = collect(['--no-gh', '--day', '2026-11-30', '--now', '2026-12-01T20:00:00Z', '--lane-dash', lane, '--state', path.join(dir, 'state'), '--repo', repo]);
  assert.equal(r.facts.sources.find((s) => s.name === 'lane-export').ok, false);
  assert.ok(!r.facts.board, 'no board is built from an unknown park list');
});

test('(a) collect no longer reads projects.json: no projects source row and no finish facts, with the file present', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'puf-proj-'));
  try {
    const lane = path.join(dir, 'lane-dash');
    fs.mkdirSync(lane);
    fs.writeFileSync(path.join(lane, 'lanes-all.json'), JSON.stringify({ exportedAt: '2026-12-01T19:00:00Z', rows: [] }));
    fs.writeFileSync(path.join(lane, 'projects.json'), JSON.stringify({ exportedAt: '2026-12-01T19:00:00Z', rows: [{ key: 'p', name: 'P', terminal_total: 1, terminal_done: 0 }] }));
    const r = collect(['--no-gh', '--day', '2026-11-30', '--now', '2026-12-01T20:00:00Z', '--lane-dash', lane, '--state', path.join(dir, 'state')]);
    assert.equal(r.facts.sources.find((s) => s.name === 'projects'), undefined, 'the Finish Line page is retired: its projects source is gone');
    assert.equal(r.facts.finish, undefined);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

/*
 * Card pages-export-refresh (A3): collect-facts --export <dir> runs the lane export into a scratch folder of the run and reads it, so the page
 * never shows an export older than the run. The live folder (~/.claude/state/lane-dash) is never written.
 *
 * Ways it can fail (one test each):
 *   E1 a stale export is read although --export asked for a fresh one (the footer read time is before the run start)
 *   E2 --export names the live folder (same path, a trailing slash, another case) and the exporter runs and overwrites it
 *   E3 the exporter fails and the run falls back to the older export in the live folder
 *   E4 the exporter runs with no --out and writes its default folder, which is the live one; or any file of the live folder changes
 *   E5 --exporter is honoured without the test flag: a caller picks the program the run executes
 *   E6 goal and holder name are dropped from the session rows
 *   E7 (guard, passes on main) without --export the run reads --lane-dash as before
 */
const NOW = '2026-12-01T20:00:00Z';
const OLD = '2026-11-29T10:00:00Z';

/** A temp tree: a live-like lane-dash folder with an old export, a state folder, and a stub exporter script (a real child process). */
function exportRig(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pch-export-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const live = path.join(dir, 'lane-dash');
  fs.mkdirSync(live);
  fs.writeFileSync(path.join(live, 'lanes-all.json'), JSON.stringify({ exportedAt: OLD, rows: [] }));
  fs.writeFileSync(path.join(live, 'refresh.json'), JSON.stringify({ pending: false, key: OLD }));
  fs.writeFileSync(path.join(live, 'publish.json'), JSON.stringify({ rows: [] }));
  const marker = path.join(dir, 'exporter-called.txt');
  const stub = path.join(dir, 'stub-exporter.mjs');
  // The stub is the export: with --out it writes there; with no --out it writes the live folder (the bug E4 must catch).
  fs.writeFileSync(stub, [
    "import * as fs from 'node:fs'; import * as path from 'node:path';",
    `fs.appendFileSync(${JSON.stringify(marker)}, 'called\\n');`,
    "if (process.env.STUB_FAIL) { console.error('stub exporter failed on purpose'); process.exit(1); }",
    "const i = process.argv.indexOf('--out');",
    "const out = i >= 0 ? process.argv[i + 1] : process.env.STUB_LIVE_DIR;",
    "fs.mkdirSync(out, { recursive: true });",
    "const rows = [{ id: 'held-card', title: 't', state: 'active', held: true, holder: 'Seat Name', holder_label: 'Seat Name #abcd1234', goal: 'GOAL: x', last_work_at: process.env.STUB_EXPORTED_AT, lease_expires_at: '2026-12-02T00:00:00Z', dave_ask_at: null }];",
    "fs.writeFileSync(path.join(out, 'lanes-all.json'), JSON.stringify({ exportedAt: process.env.STUB_EXPORTED_AT, rows }));",
    "fs.writeFileSync(path.join(out, 'projects.json'), JSON.stringify({ exportedAt: process.env.STUB_EXPORTED_AT, rows: [] }));",
  ].join('\n'));
  const env = { ...process.env, PAGES_COLLECT_TEST: '1', STUB_EXPORTED_AT: NOW, STUB_LIVE_DIR: live };
  const scratch = path.join(dir, 'run', 'lane-dash');
  const argv = (...extra) => ['--no-gh', '--day', '2026-12-01', '--now', NOW, '--lane-dash', live, '--state', path.join(dir, 'state'), ...extra];
  return { dir, live, marker, stub, env, scratch, argv };
}
/** One hash of the whole folder: every file name and its bytes. */
function folderHash(folder) {
  const h = crypto.createHash('sha256');
  for (const n of fs.readdirSync(folder).sort()) { h.update(n); h.update(fs.readFileSync(path.join(folder, n))); }
  return h.digest('hex');
}

test('E1 --export runs the export into the run folder and the lane export read time is not before the run start', (t) => {
  const g = exportRig(t);
  const r = collect(g.argv('--export', g.scratch, '--exporter', g.stub), g.env);
  assert.equal(r.code, 0, r.err);
  const src = r.facts.sources.find((s) => s.name === 'lane-export');
  assert.equal(src.ok, true);
  assert.ok(Date.parse(src.read_at) >= Date.parse(NOW), `read ${src.read_at} is before the run start ${NOW}`);
  assert.notEqual(src.stale, true);
  assert.ok(fs.existsSync(path.join(g.scratch, 'lanes-all.json')));
});

/** --export names the live folder in some spelling: exit 1, the message names the live folder, and the exporter never runs. */
function refuseLive(t, spell) {
  const g = exportRig(t);
  const r = collect(g.argv('--export', spell(g.live), '--exporter', g.stub), g.env);
  assert.equal(r.code, 1);
  assert.match(r.err, /live/);
  assert.equal(fs.existsSync(g.marker), false, 'the exporter never ran');
}
test('E2 --export that names the live folder exits 1 and runs no exporter', (t) => refuseLive(t, (live) => live));
test('E2b the live folder with a trailing separator is the live folder', (t) => refuseLive(t, (live) => `${live}${path.sep}`));
test('E2c the live folder in another case is the live folder (Windows file names ignore case)', { skip: process.platform !== 'win32' }, (t) => refuseLive(t, (live) => live.toUpperCase()));
test('E2d a folder that reaches the live folder through a dot segment is the live folder', (t) => refuseLive(t, (live) => path.join(live, '..', path.basename(live))));

test('E3 a failing exporter exits 2 with its line and never reads the older export of the live folder', (t) => {
  const g = exportRig(t);
  const r = collect(g.argv('--export', g.scratch, '--exporter', g.stub), { ...g.env, STUB_FAIL: '1' });
  assert.equal(r.code, 2);
  assert.match(r.err, /export/);
  assert.equal(r.facts?.board, undefined, 'no board from the older export');
});

test('E4 the run passes --out to the exporter and every file of the live folder stays byte for byte, refresh.json and publish.json included', (t) => {
  const g = exportRig(t);
  const before = folderHash(g.live);
  const refresh = fs.readFileSync(path.join(g.live, 'refresh.json'), 'utf8');
  const r = collect(g.argv('--export', g.scratch, '--exporter', g.stub), g.env);
  assert.equal(r.code, 0, r.err);
  assert.equal(folderHash(g.live), before, 'the live folder changed');
  assert.equal(fs.readFileSync(path.join(g.live, 'refresh.json'), 'utf8'), refresh, 'refresh.json is not marked pending');
});

test('E5 --exporter without the test flag is a usage error and the program does not run', (t) => {
  const g = exportRig(t);
  const env = { ...g.env }; delete env.PAGES_COLLECT_TEST;
  const r = collect(g.argv('--export', g.scratch, '--exporter', g.stub), env);
  assert.equal(r.code, 1);
  assert.match(r.err, /tests only/);
  assert.equal(fs.existsSync(g.marker), false);
});

test('E6 session rows carry the goal and the holder name of the export, and the label when the name is missing', () => {
  const now = Date.parse('2026-12-01T20:00:00Z');
  const row = (over) => ({ id: 'c', title: 't', state: 'active', held: true, last_work_at: null, lease_expires_at: '2026-12-02T00:00:00Z', ...over });
  const b = boardFacts([row({ holder: 'Seat Name', holder_label: 'Seat Name #abcd1234', goal: 'GOAL: ship it' }), row({ id: 'd', holder: null, holder_label: 'Other #ef012345', goal: '' })], now);
  assert.equal(b.sessions[0].holder, 'Seat Name');
  assert.equal(b.sessions[0].goal, 'GOAL: ship it');
  assert.equal(b.sessions[1].holder, 'Other #ef012345', 'falls back to the label');
  assert.equal(b.sessions[1].goal, null, 'an empty goal is no goal');
  const full = boardFacts([row({ holder: 'Lane board hando', holder_name: 'Lane board handoff plan', state: 'review' })], now).sessions[0];
  assert.deepEqual([full.holder, full.state], ['Lane board handoff plan', 'review']);
});

test('E8 a command that ends in --export (no folder) is a usage error naming --export, not a read of the older export', (t) => {
  const g = exportRig(t);
  const r = collect(g.argv('--export'), g.env);
  assert.equal(r.code, 1);
  assert.match(r.err, /--export/);
  assert.equal(r.facts, undefined, 'no facts from the older export');
  assert.equal(fs.existsSync(g.marker), false);
});

test('E9 a command that ends in --exporter (no program) is a usage error naming --exporter', (t) => {
  const g = exportRig(t);
  const r = collect(g.argv('--exporter'), g.env);
  assert.equal(r.code, 1);
  assert.match(r.err, /--exporter/);
  assert.equal(r.facts, undefined);
});

test('E10 a flag in place of the --export folder (--export --out x) is a usage error, and no export runs', (t) => {
  const g = exportRig(t);
  const here = process.cwd();
  process.chdir(g.dir); // the old code would take "--out" as a folder name: keep any stray folder inside the temp tree
  try {
    const r = collect(g.argv('--exporter', g.stub, '--export', '--out', path.join(g.dir, 'facts.json')), g.env);
    assert.equal(r.code, 1);
    assert.match(r.err, /--export/);
    assert.equal(fs.existsSync(g.marker), false, 'the exporter never ran');
  } finally { process.chdir(here); }
});

test('E11 a flag in place of the --exporter program (--exporter --export x) is a usage error naming --exporter', (t) => {
  const g = exportRig(t);
  const r = collect(g.argv('--exporter', '--export', g.scratch), g.env);
  assert.equal(r.code, 1);
  assert.match(r.err, /--exporter/);
});

test('E7 guard: without --export the run reads the --lane-dash folder as before', (t) => {
  const g = exportRig(t);
  const r = collect(g.argv(), g.env);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.facts.sources.find((s) => s.name === 'lane-export').read_at, OLD);
  assert.equal(fs.existsSync(g.marker), false);
});

test('E12 --export that names an existing file (not a folder) exits 2 with the export failure line, throws nothing and runs no exporter', (t) => {
  // Breaks if mkdirSync in runExport throws an uncaught error: the run dies with a stack and no exit 2 line (CLI run 2 of PR 965).
  const g = exportRig(t);
  fs.mkdirSync(path.dirname(g.scratch), { recursive: true });
  fs.writeFileSync(g.scratch, 'a file, not a folder');
  const r = collect(g.argv('--export', g.scratch, '--exporter', g.stub), g.env);
  assert.equal(r.code, 2);
  assert.match(r.err, /the lane export run failed: /);
  assert.ok(r.err.includes(path.basename(g.scratch)), 'the line names the folder');
  assert.doesNotMatch(r.err, /\n\s+at /, 'no stack trace');
  assert.equal(r.facts?.board, undefined, 'no board from the older export');
  assert.equal(fs.existsSync(g.marker), false, 'the exporter never ran');
});

test('E13 idle hours count from the newer of the last work and the last note, and the session row carries last_note_at (B2)', () => {
  // Breaks if a session that wrote a note ten minutes ago is called idle for 59 hours because its last work event is old.
  const now = Date.parse('2026-12-01T20:00:00Z');
  const row = (over) => ({ id: 'c', title: 't', state: 'active', held: true, last_work_at: '2026-11-29T09:00:00Z', last_note_at: null, lease_expires_at: '2026-12-02T00:00:00Z', ...over });
  const s = boardFacts([
    row({ id: 'a', last_note_at: '2026-12-01T19:30:00Z' }),
    row({ id: 'b' }),
    row({ id: 'c', last_work_at: null, last_note_at: '2026-12-01T18:00:00Z' }),
    row({ id: 'd', last_work_at: null }),
    row({ id: 'e', last_work_at: '2026-12-01T19:00:00Z', last_note_at: '2026-11-30T10:00:00Z' }),
  ], now).sessions;
  const by = Object.fromEntries(s.map((x) => [x.lane, x]));
  assert.equal(by.a.idle_hours, 0, 'a note 30 minutes ago');
  assert.equal(by.a.last_note_at, '2026-12-01T19:30:00Z');
  assert.equal(by.b.idle_hours, 59, 'no note: the work time as before');
  assert.equal(by.b.last_note_at, null);
  assert.equal(by.c.idle_hours, 2, 'no work event, a note');
  assert.equal(by.d.idle_hours, null, 'neither');
  assert.equal(by.e.idle_hours, 1, 'an older note does not make a newer work event older');
});

test('E19 idle hours count to the export time, so an old export adds no idle lane', () => {
  // Breaks if the run time is the base: the app home reads the nightly export, and hours later every held lane read as idle.
  const exported = Date.parse('2026-12-01T12:00:00Z');
  const run = exported + 5 * 3600e3;
  const row = (over) => ({ id: 'a', title: 't', state: 'active', held: true, last_work_at: '2026-12-01T11:30:00Z', last_note_at: null, lease_expires_at: '2026-12-01T13:00:00Z', ...over });
  // c wrote its note a minute after the export began: idle is 0, never a negative number.
  const b = boardFacts([row(), row({ id: 'b', last_work_at: '2026-12-01T06:00:00Z' }), row({ id: 'c', last_note_at: '2026-12-01T12:01:00Z' })], run, new Set(), exported);
  const by = Object.fromEntries(b.sessions.map((s) => [s.lane, s.idle_hours]));
  assert.deepEqual(by, { a: 0, b: 6, c: 0 });
  assert.deepEqual(stuckFrom(b, null), [{ kind: 'idle-live-lease', n: 1 }], 'only the lane that was quiet for 4 hours at the export');
});

test('E14 the session row carries has_next of the export, and null when the export has no boolean (B3)', () => {
  const row = (id, over) => ({ id, title: 't', state: 'active', held: true, lease_expires_at: '2026-12-02T00:00:00Z', ...over });
  const s = boardFacts([row('a', { has_next: true }), row('b', { has_next: false }), row('c', {}), row('d', { has_next: 'true' })], Date.parse('2026-12-01T20:00:00Z')).sessions;
  assert.deepEqual(s.map((x) => x.has_next), [true, false, null, null]);
});

// Card pages-v2-data-run-export (step 2a): the exporter adds today's row to the snapshot rows of its --out folder, so the run folder needs the old rows first.
test('E15 --export copies the live snapshot rows into the run folder before the exporter starts', (t) => {
  const g = exportRig(t);
  const rows = JSON.stringify({ rows: [{ day: '2026-11-30', blocked: 7 }] });
  fs.writeFileSync(path.join(g.live, 'snapshots.json'), rows);
  fs.appendFileSync(g.stub, "\nfs.writeFileSync(path.join(out, 'seen.txt'), fs.existsSync(path.join(out, 'snapshots.json')) ? fs.readFileSync(path.join(out, 'snapshots.json'), 'utf8') : 'none');");
  const r = collect(g.argv('--export', g.scratch, '--exporter', g.stub), g.env);
  assert.equal(r.code, 0, r.err);
  assert.equal(fs.readFileSync(path.join(g.scratch, 'seen.txt'), 'utf8'), rows);
  assert.equal(fs.readFileSync(path.join(g.live, 'snapshots.json'), 'utf8'), rows, 'the live file is only read');
});

test('E17 the facts name the commit they read, so the build and the recount read the same one', (t) => {
  const g = exportRig(t);
  const tip = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const r = collect(g.argv('--ref', 'HEAD'), g.env);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.facts.ref, 'HEAD');
  assert.equal(r.facts.ref_sha, tip);
});

test('E18 a ref that does not resolve leaves no sha and marks git as not ok', (t) => {
  const g = exportRig(t);
  const r = collect(g.argv('--ref', 'no/such-ref'), g.env);
  assert.equal(r.facts.ref_sha, null);
  assert.equal(r.facts.sources.find((s) => s.name === 'git').ok, false);
});

test('E16 with no live snapshot rows the run folder gets none and the export still runs', (t) => {
  const g = exportRig(t);
  fs.appendFileSync(g.stub, "\nfs.writeFileSync(path.join(out, 'seen.txt'), fs.existsSync(path.join(out, 'snapshots.json')) ? 'rows' : 'none');");
  const r = collect(g.argv('--export', g.scratch, '--exporter', g.stub), g.env);
  assert.equal(r.code, 0, r.err);
  assert.equal(fs.readFileSync(path.join(g.scratch, 'seen.txt'), 'utf8'), 'none');
});
