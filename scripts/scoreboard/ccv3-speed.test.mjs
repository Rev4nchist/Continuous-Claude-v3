// Card csr-measure: the speed scoreboard. Each test names the change that breaks it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildReport, CI_WORKFLOW, ciJobs, gateRuns, HOOK_FIX_AT, joinRuns, lockStarts, readCiFromGh, weekOf } from './ccv3-speed.mjs';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), 'ccv3-speed.mjs');
const tmp = mkdtempSync(path.join(os.tmpdir(), 'ccv3-speed-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

const gate = (run, ts, over = {}) => ({ ts, branch: 'b', head: 'aaaaaaaa11112222', base: 'main', run_id: run, step: 'gate:tests', status: 'PASS', ms: 10, detail: '', ...over });
const jl = (rows) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';

// SB1: week by the local day, or the Sunday as week start -> a Sunday row lands in the wrong week.
test('SB1: weekOf gives the UTC Monday: Sunday 12-06 and Monday 12-07 are in different weeks', () => {
  assert.equal(weekOf('2026-12-06T23:59:59Z'), '2026-11-30');
  assert.equal(weekOf('2026-12-07T00:00:00Z'), '2026-12-07');
  assert.equal(weekOf('not a time'), null);
});

// SB2: count a row without wallMs (an old run) -> the old rows lower the p50 and the zero-row check never fires.
test('SB2: only a row with a finite wallMs above 0 makes a run; a run with a FAIL row still counts and is marked', () => {
  const rows = [gate('old', '2026-12-09T10:00:00Z'), gate('a', '2026-12-09T10:00:00Z', { wallMs: 1000, crMs: 0, nonCrSumMs: 900 }),
    gate('b', '2026-12-09T11:00:00Z', { wallMs: 2000, status: 'FAIL' }), gate('b', '2026-12-09T11:00:00Z', { wallMs: 2000 }), gate('z', '2026-12-09T12:00:00Z', { wallMs: 0 })];
  const runs = gateRuns(rows);
  assert.deepEqual(runs.map((r) => [r.runId, r.fail]), [['a', false], ['b', true]]);
});

// SB3: take the last wait of a pid, or read a wait of another pid -> lockWaitMs is too small or wrong.
test('SB3: lockWaitMs is the start ts minus the FIRST wait of the same pid; no wait gives 0; another pid is ignored', () => {
  const starts = lockStarts([
    { ts: 1000, event: 'wait', pid: 7 }, { ts: 4000, event: 'wait', pid: 7 }, { ts: 2000, event: 'wait', pid: 9 },
    { ts: 9000, event: 'start', pid: 7, head: 'aaaaaaaa', free: 8.5, load: 31 }, { ts: 9500, event: 'start', pid: 5, head: 'bbbbbbbb', free: 7, load: 10 },
  ]);
  assert.equal(starts[0].lockWaitMs, 8000);
  assert.equal(starts[1].lockWaitMs, 0);
});

// SB4: join by the newest start of any head, or by a start after the run -> free, load and lock wait come from the wrong run.
test('SB4: a run joins the last start of its own 8-character head at or before its time', () => {
  const starts = lockStarts([
    { ts: Date.parse('2026-12-09T09:00:00Z'), event: 'start', pid: 1, head: 'aaaaaaaa', free: 5, load: 20 },
    { ts: Date.parse('2026-12-09T09:30:00Z'), event: 'start', pid: 2, head: 'aaaaaaaa', free: 9, load: 40 },
    { ts: Date.parse('2026-12-09T09:40:00Z'), event: 'start', pid: 3, head: 'cccccccc', free: 1, load: 99 },
    { ts: Date.parse('2026-12-09T11:00:00Z'), event: 'start', pid: 4, head: 'aaaaaaaa', free: 2, load: 80 },
  ]);
  const [j] = joinRuns([{ runId: 'a', ts: '2026-12-09T10:00:00Z', head: 'aaaaaaaa11112222' }], starts);
  assert.deepEqual([j.free, j.load], [9, 40]);
  assert.deepEqual(joinRuns([{ runId: 'n', ts: '2026-12-09T10:00:00Z', head: 'dddddddd' }], starts)[0].free, null);
});

// SB5: drop the cut-off or compare it as text -> trace rows from before the file-claims fix enter the p50.
test('SB5: hook trace rows before the file-claims fix are left out of the report', () => {
  const rep = buildReport({
    gateRows: [gate('a', '2026-12-09T10:00:00Z', { wallMs: 1000 })], runRows: [],
    traceRows: [{ ts: '2026-12-03T10:00:00Z', durationMs: 900 }, { ts: '2026-12-05T10:00:00Z', durationMs: 60 }, { ts: '2026-12-05T11:00:00Z', durationMs: 80 }],
  });
  assert.equal(rep.counts.traceRows, 2);
  assert.equal(rep.hookTrace.length, 1);
  assert.equal(rep.hookTrace[0].durationMs, 60);
  assert.ok(Date.parse(HOOK_FIX_AT) > Date.parse('2026-12-03T10:00:00Z'));
});

// SB6: skip a failed job (drop FAIL runs) or count one with no end time -> the p50 hides slow failing jobs or has a NaN.
test('SB6: CI jobs keep the FAIL runs, skip a job with no end time, and give p50 seconds', () => {
  const jobs = ciJobs([{ jobs: [
    { name: 'checks', started_at: '2026-12-09T10:00:00Z', completed_at: '2026-12-09T10:01:40Z', conclusion: 'success' },
    { name: 'checks', started_at: '2026-12-09T11:00:00Z', completed_at: '2026-12-09T11:05:00Z', conclusion: 'failure' },
    { name: 'checks', started_at: '2026-12-09T12:00:00Z', completed_at: null, conclusion: null },
  ] }]);
  assert.deepEqual(jobs, [{ name: 'checks', n: 2, fails: 1, p50s: 100 }]);
});

// SB10: read the runs of every workflow (drop the workflow file from the path) -> the small route and gitleaks runs give a 0 s p50 for the baseline.
test('SB10: the gh read asks for the ccv3-checks.yml runs on main and then the jobs of each run', () => {
  const calls = [];
  const exec = (_cmd, args) => {
    calls.push(args[1]);
    return JSON.stringify(args[1].includes('/jobs') ? { jobs: [{ name: 'checks', started_at: '2026-12-09T10:00:00Z', completed_at: '2026-12-09T10:02:00Z', conclusion: 'success' }] } : { workflow_runs: [{ id: 5, created_at: '2026-12-09T10:00:00Z' }] });
  };
  const runs = readCiFromGh('o/r', 3, CI_WORKFLOW, exec);
  assert.match(calls[0], /^repos\/o\/r\/actions\/workflows\/ccv3-checks\.yml\/runs\?per_page=3&status=completed&branch=main&page=1$/);
  assert.match(calls[1], /^repos\/o\/r\/actions\/runs\/5\/jobs/);
  assert.equal(runs[0].jobs[0].name, 'checks');
});

// SB11: count a wait that never queued (queued:false) as the start of a lock wait -> a later process that reuses the pid reports a wait of days.
test('SB11: a wait row with queued:false does not start a lock wait; a queued one and one with no flag do', () => {
  const starts = lockStarts([
    { ts: 1000, event: 'wait', pid: 7, queued: false }, { ts: 9000, event: 'start', pid: 7, head: 'aaaaaaaa' },
    { ts: 2000, event: 'wait', pid: 8, queued: true }, { ts: 9000, event: 'start', pid: 8, head: 'bbbbbbbb' },
    { ts: 3000, event: 'wait', pid: 9 }, { ts: 9000, event: 'start', pid: 9, head: 'cccccccc' },
  ]);
  assert.deepEqual(starts.map((s) => s.lockWaitMs), [0, 7000, 6000]);
});

// SB12: widen the join to a start AFTER the run -> a run takes the free memory, load and lock wait of a later run of the same head.
test('SB12: a start of the same head after the run time is not joined; the earlier start is, and no earlier start gives nulls', () => {
  const at = Date.parse('2026-12-09T10:00:00Z');
  const run = { runId: 'a', ts: '2026-12-09T10:00:00Z', head: 'aaaaaaaa11112222' };
  const early = { ts: at - 60000, event: 'start', pid: 1, head: 'aaaaaaaa', free: 9, load: 40 };
  const later = { ts: at + 500, event: 'start', pid: 2, head: 'aaaaaaaa', free: 2, load: 80 };
  assert.deepEqual([joinRuns([run], lockStarts([early, later]))[0].free, joinRuns([run], lockStarts([later]))[0].free], [9, null]);
  assert.equal(joinRuns([run], lockStarts([{ ...later, ts: at }]))[0].free, 2, 'a start stamped exactly at the run time stays eligible');
});

// SB13: ask for one page only -> --jobs-runs above 100 returns at most 100 runs.
test('SB13: the gh read pages until it has the requested number of runs or the list ends', () => {
  const calls = [];
  const exec = (_cmd, args) => {
    calls.push(args[1]);
    if (args[1].includes('/jobs')) return JSON.stringify({ jobs: [] });
    const page = Number(/&page=(\d+)/.exec(args[1])?.[1] ?? 1);
    const n = page === 1 ? 100 : page === 2 ? 50 : 0;
    return JSON.stringify({ workflow_runs: Array.from({ length: n }, (_, i) => ({ id: page * 1000 + i, created_at: '2026-12-09T10:00:00Z' })) });
  };
  assert.equal(readCiFromGh('o/r', 120, CI_WORKFLOW, exec).length, 120);
  assert.match(calls[0], /per_page=100&status=completed&branch=main&page=1$/);
  assert.equal(readCiFromGh('o/r', 500, CI_WORKFLOW, exec).length, 150, 'the list ends at 150 runs');
});

function cli(files, extra = []) {
  const dir = mkdtempSync(path.join(tmp, 'c-'));
  const p = (n) => path.join(dir, n);
  for (const [name, text] of Object.entries(files)) writeFileSync(p(name), text);
  mkdirSync(p('trace'), { recursive: true });
  return spawnSync(process.execPath, [CLI, '--gate-log', p('gates.jsonl'), '--runs', p('runs.jsonl'), '--trace-dir', p('trace'), '--no-ci', ...extra], { encoding: 'utf8', windowsHide: true });
}

// SB7: print a table of zeros and exit 0 when no row has wallMs -> a baseline of nothing passes.
test('SB7: the built script exits 1 and says so when no gate row has wallMs', () => {
  const r = cli({ 'gates.jsonl': jl([gate('old', '2026-12-09T10:00:00Z')]), 'runs.jsonl': '' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no gate row has wallMs/);
});

// SB8: drop the lock-wait join or the week table -> the printed report lacks the nonzero counts the card asks for.
test('SB8: the built script prints nonzero counts per source and a week row with the lock wait', () => {
  const t = Date.parse('2026-12-09T10:00:00Z');
  const r = cli({
    'gates.jsonl': jl([gate('a', '2026-12-09T10:05:00Z', { wallMs: 120000, crMs: 90000, nonCrSumMs: 20000 })]),
    'runs.jsonl': jl([{ ts: t - 60000, event: 'wait', pid: 3 }, { ts: t, event: 'start', pid: 3, head: 'aaaaaaaa', free: 8.2, load: 22 }]),
  }, ['--json']);
  assert.equal(r.status, 0, r.stderr);
  const rep = JSON.parse(r.stdout);
  assert.equal(rep.counts.gateRuns, 1);
  assert.equal(rep.counts.lockStarts, 1);
  assert.deepEqual([rep.gate[0].week, rep.gate[0].wallMs, rep.gate[0].crMs, rep.gate[0].lockWaitMs, rep.gate[0].free, rep.gate[0].load], ['2026-12-07', 120000, 90000, 60000, 8.2, 22]);
});

// SB9: take a bad argument as fine -> a typo like --week runs on the defaults and prints a baseline for the wrong window.
test('SB9: an unknown argument or a bad --weeks exits 2', () => {
  assert.equal(cli({ 'gates.jsonl': '', 'runs.jsonl': '' }, ['--week', '3']).status, 2);
  assert.equal(cli({ 'gates.jsonl': '', 'runs.jsonl': '' }, ['--weeks', '0']).status, 2);
});

// SB14 (card csr-measure-fixes, finding 4): a queued wait whose process timed out writes no end row, so a reused pid must not pair with it a day later.
// Breaks it: the 60 minute wait limit is dropped -> lockWaitMs is 86,400,000 ms, and the stale first wait hides the new wait of the same pid.
test('SB14: a wait older than the 60 minute limit is not paired with a start of the same pid, and a new wait replaces it', () => {
  const H = 3600000;
  const stale = lockStarts([{ ts: 0, event: 'wait', pid: 7 }, { ts: 24 * H, event: 'start', pid: 7, head: 'aaaaaaaa', free: 5, load: 10 }]);
  assert.equal(stale[0].lockWaitMs, 0);
  const replaced = lockStarts([{ ts: 0, event: 'wait', pid: 7 }, { ts: 25 * H, event: 'wait', pid: 7 }, { ts: 25 * H + 5000, event: 'start', pid: 7, head: 'aaaaaaaa', free: 5, load: 10 }]);
  assert.equal(replaced[0].lockWaitMs, 5000);
  const valid = lockStarts([{ ts: 1000, event: 'wait', pid: 7 }, { ts: 1000 + 59 * 60000, event: 'start', pid: 7, head: 'aaaaaaaa', free: 5, load: 10 }]);
  assert.equal(valid[0].lockWaitMs, 59 * 60000);
});
