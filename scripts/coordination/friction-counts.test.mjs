/**
 * friction-counts.test.mjs -- card seat-friction-counts. The seat reads friction as counts, never as raw log rows.
 *
 * Synthetic rows only: every log file is built in a temp folder with made-up names and sentinel values. A sentinel (a PR number, a sha-shaped head, a
 * session label, a branch, a lane id) must never reach the output. FRICTION_COUNTS_CLI points the tests at another copy of the script (a mutation run).
 * Test names C1..C21 are the failure list of the plan (C14 and C15 came from the CodeRabbit CLI run 1 of the first head; C16 to C21 from the internal pass of PR 741). The file name has no `.db.` part: it needs no database.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DATASET_REL, EVAL_CONFIG_REL } from './board-mask.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = process.env.FRICTION_COUNTS_CLI ? path.resolve(process.env.FRICTION_COUNTS_CLI) : path.join(HERE, 'friction-counts.mjs');

const NOW = Date.parse('2026-11-26T20:00:00.000Z');
const NOW_ISO = new Date(NOW).toISOString();
const HOUR = 3_600_000;
const OWN_START = Math.round(Date.now() - process.uptime() * 1000); // about when this test process started: the start of a lock that this process holds
const iso = (msAgo) => new Date(NOW - msAgo).toISOString();

const SENTINELS = ['9876543', 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef', 'abc12345', 'Sentinel', 'sentinel', 'Continuous-Claude', '424242', 'cafe1234'];

let tmp;
let n = 0;
const folder = () => { const d = path.join(tmp, `case${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };
const jsonl = (rows) => `${rows.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n')}\n`;
const put = (dir, name, rows) => { const f = path.join(dir, name); fs.writeFileSync(f, jsonl(rows)); return f; };
const run = (args) => { const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', cwd: tmp }); return { code: r.status, out: r.stdout || '', err: r.stderr || '' }; };

before(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'friction-counts-')); });
after(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

/** An empty board root: no listed-id list (the script says so on stderr and goes on). */
const bareRoot = () => folder();
/** A board root with a listed-id list: the dataset has one digit comment id, and `extra` more ids (strings). */
function listRoot(extra = []) {
  const root = folder();
  fs.mkdirSync(path.join(root, 'scripts', 'eval', 'review-eval'), { recursive: true });
  fs.mkdirSync(path.dirname(path.join(root, DATASET_REL)), { recursive: true });
  const findings = [{ pr: 7654321, comment_id: 1234567890 }, ...extra.map((id) => ({ pr: 7654321, comment_id: id }))];
  fs.writeFileSync(path.join(root, DATASET_REL), JSON.stringify({ prs: [{ pr: 7654321 }], findings }));
  fs.writeFileSync(path.join(root, EVAL_CONFIG_REL), '{}');
  return root;
}

// A decision-log tap and a runs-log row, with every field that must NOT reach the output set to a sentinel.
const tap = (step, { rec = true, msAgo = HOUR } = {}) => ({
  v: 1, kind: 'tap', id: '11111111-2222-3333-4444-555555555555', at: iso(msAgo), step, key: 'Rev4nchist/Continuous-Claude-v3#9876543',
  repo: 'Rev4nchist/Continuous-Claude-v3', pr: 9876543, branch: 'coord/sentinel-branch', head: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
  label: rec ? 'Land now (Recommended)' : 'Keep open', entry: 'cli', session: 'abc12345 Sentinel', lane: ['sentinel-lane'], tree: null,
});
const start = ({ msAgo = HOUR } = {}) => ({ ts: NOW - msAgo, event: 'start', pid: 424242, head: 'cafe1234', heavy: false, free: 10, load: 20, mode: 'grant' });
const end = (result, failing, minutes, { msAgo = HOUR } = {}) => ({ ts: NOW - msAgo, event: 'end', pid: 424242, head: 'cafe1234', result, failing, minutes });

const args = (dir, d, r, ...more) => ['--decisions', d, '--runs', r, '--now', NOW_ISO, '--root', dir, ...more];
const oneLine = (r) => { assert.equal(r.out.split('\n').length, 2, `one line of output: ${JSON.stringify(r.out)}`); return r.out.trim(); };

describe('counts and shape', () => {
  it('C1: taps are counted per step with the recommended share, and pre-pr starts, ends, FAILs and FAILs under 1 minute by failing step', () => {
    const dir = listRoot();
    const d = put(dir, 'd.jsonl', [tap('land'), tap('land'), tap('land', { rec: false }), tap('open-pr')]);
    const r = put(dir, 'r.jsonl', [start(), start(), start(), start(), end('PASS', null, 10), end('FAIL', 'evidence', 0.8), end('FAIL', 'summary', 2.1)]);
    const out = run(args(dir, d, r));
    assert.equal(out.code, 0, out.err);
    assert.equal(oneLine(out), 'taps (land, open-pr, review) 1d recommended/all: land: 2/3 open-pr: 1/1 review: 0/0 | pre-pr (1d): starts 4 ends 3 FAIL 2 (evidence=1, summary=1) FAIL<1min 1 (evidence=1) ERROR 0 lost 1 | hook-build (1d): starts 0 ends 0 lost 0');
  });

  it('C2: a label without the (Recommended) ending is not a recommended tap', () => {
    const dir = listRoot();
    const d = put(dir, 'd.jsonl', [tap('review', { rec: false }), tap('review', { rec: false })]);
    const r = put(dir, 'r.jsonl', [start()]);
    const out = run(args(dir, d, r));
    assert.match(oneLine(out), /review: 0\/2/);
  });

  it('C3: the window drops rows older than N days and rows in the future; --days 7 brings the older ones back', () => {
    const dir = listRoot();
    const d = put(dir, 'd.jsonl', [tap('land'), tap('land', { msAgo: 2 * 24 * HOUR }), tap('land', { msAgo: -3 * HOUR })]);
    const r = put(dir, 'r.jsonl', [start(), start({ msAgo: 3 * 24 * HOUR }), end('FAIL', 'evidence', 0.5, { msAgo: 3 * 24 * HOUR })]);
    assert.match(oneLine(run(args(dir, d, r))), /^taps \(land, open-pr, review\) 1d recommended\/all: land: 1\/1 .* \| pre-pr \(1d\): starts 1 ends 0 FAIL 0 FAIL<1min 0 ERROR 0 lost 1 \| hook-build \(1d\): starts 0 ends 0 lost 0$/);
    assert.match(oneLine(run(args(dir, d, r, '--days', '7'))), /^taps \(land, open-pr, review\) 7d recommended\/all: land: 2\/2 .* \| pre-pr \(7d\): starts 2 ends 1 FAIL 1 \(evidence=1\) FAIL<1min 1 \(evidence=1\) ERROR 0 lost 1 \| hook-build \(7d\): starts 0 ends 0 lost 0$/);
  });

  it('C11: a step with no row still prints 0/0, so the line keeps one shape; the line begins with the sources', () => {
    const dir = listRoot();
    const d = put(dir, 'd.jsonl', [tap('open-pr')]);
    const r = put(dir, 'r.jsonl', [start()]);
    const out = run(args(dir, d, r));
    const line = oneLine(out);
    assert.ok(line.startsWith('taps (land, open-pr, review)'), line);
    assert.match(line, /land: 0\/0 open-pr: 1\/1 review: 0\/0/);
    assert.match(line, /FAIL 0 FAIL<1min 0 ERROR 0 lost 1 \| hook-build \(1d\): starts 0 ends 0 lost 0$/);
  });

  it('C14: an ERROR end row (pre-pr.mjs writes it when a run dies) counts as an end and prints apart from FAIL as "ERROR n"', () => {
    const dir = listRoot();
    const d = put(dir, 'd.jsonl', [tap('land')]);
    const r = put(dir, 'r.jsonl', [start(), start(), start(), end('PASS', null, 9), end('FAIL', 'evidence', 0.5), { ...end('ERROR', null, 6), exitCode: 130 }]);
    const out = run(args(dir, d, r));
    assert.equal(out.code, 0, out.err);
    assert.match(oneLine(out), /starts 3 ends 3 FAIL 1 \(evidence=1\) FAIL<1min 1 \(evidence=1\) ERROR 1 lost 0 \| hook-build \(1d\): starts 0 ends 0 lost 0$/);
    assert.ok(!out.err.includes('skipped'), 'an ERROR row is a known shape, not a skipped row');
  });

  it('C15: a failing step named like an Object.prototype key (constructor) counts as a step; __proto__ is not a plain name and counts as "other"', () => {
    const dir = listRoot();
    const d = put(dir, 'd.jsonl', [tap('land')]);
    const r = put(dir, 'r.jsonl', [start(), end('FAIL', 'constructor', 0.4), end('FAIL', 'constructor', 5), end('FAIL', '__proto__', 0.2)]);
    const out = run(args(dir, d, r));
    assert.equal(out.code, 0, out.err);
    assert.match(oneLine(out), /FAIL 3 \(constructor=2, other=1\) FAIL<1min 2 \(constructor=1, other=1\) ERROR 0 lost 0 \| hook-build \(1d\): starts 0 ends 0 lost 0$/);
  });

  it('C16: no printed number sits right after "pr " (the listed-id matcher reads that as a PR number): a list with 19, 1 and 7 does not stop the live line shape', () => {
    const dir = listRoot(['19', '1', '7']);
    const d = put(dir, 'd.jsonl', Array.from({ length: 19 }, () => tap('open-pr')));
    const r = put(dir, 'r.jsonl', [start()]);
    for (const days of ['1', '7']) {
      const out = run(args(dir, d, r, '--days', days));
      assert.equal(out.code, 0, `--days ${days}: ${out.err}`);
      assert.match(oneLine(out), new RegExp(`open-pr: 19/19 review: 0/0 \\| pre-pr \\(${days}d\\): starts 1 `));
    }
  });

  it('C17: with short ids in the list, a listed id in a step name still stops the run (exit 3), and so does "pr-19": the guard still bites', () => {
    const dir = listRoot(['19', '1', '7', 'zzcollide']);
    const d = put(dir, 'd.jsonl', [tap('land')]);
    for (const name of ['zzcollide', 'pr-19']) {
      const r = put(dir, `r-${name}.jsonl`, [start(), end('FAIL', name, 0.5)]);
      const out = run(args(dir, d, r));
      assert.equal(out.code, 3, name);
      assert.equal(out.out, '');
      assert.match(out.err, /collided with field "pre-pr FAIL step name"/);
    }
  });

  it('C18: failing steps are listed most first, then by name, whatever the order of the rows', () => {
    const dir = listRoot();
    const d = put(dir, 'd.jsonl', [tap('land')]);
    const r = put(dir, 'r.jsonl', [start(), end('FAIL', 'git:clean', 5), end('FAIL', 'evidence', 5), end('FAIL', 'summary', 5), end('FAIL', 'summary', 5)]);
    assert.match(oneLine(run(args(dir, d, r))), /FAIL 4 \(summary=2, evidence=1, git:clean=1\) FAIL<1min 0 ERROR 0 lost 0 \| hook-build \(1d\): starts 0 ends 0 lost 0$/);
  });

  it('C19: steps after the fixed three print in name order, "other" last (ship, paid-round and cli-skip are real steps of the decision log)', () => {
    const dir = listRoot();
    const d = put(dir, 'd.jsonl', [tap('ship'), tap('paid-round'), tap('cli-skip'), tap('ABC'), tap('land')]);
    const r = put(dir, 'r.jsonl', [start()]);
    assert.match(oneLine(run(args(dir, d, r))), /land: 1\/1 open-pr: 0\/0 review: 0\/0 cli-skip: 1\/1 paid-round: 1\/1 ship: 1\/1 other: 1\/1 \|/);
  });

  it('C20: the window holds a row at exactly now and drops a row at exactly N x 24 hours ago', () => {
    const dir = listRoot();
    const d = put(dir, 'd.jsonl', [tap('land', { msAgo: 0 }), tap('review', { msAgo: 24 * HOUR })]);
    const r = put(dir, 'r.jsonl', [start({ msAgo: 0 }), start({ msAgo: 24 * HOUR })]);
    assert.match(oneLine(run(args(dir, d, r))), /land: 1\/1 open-pr: 0\/0 review: 0\/0 \| pre-pr \(1d\): starts 1 ends 0 /);
  });

  it('C21: a failing step whose plain name ends in "pr" (pr, open-pr, gate:pre-pr) does not put its count right after "pr ": a list with 1 does not stop the line', () => {
    const dir = listRoot(['1']);
    const d = put(dir, 'd.jsonl', [tap('land')]);
    const r = put(dir, 'r.jsonl', [start(), end('FAIL', 'pr', 0.5), end('FAIL', 'open-pr', 5), end('FAIL', 'gate:pre-pr', 5)]);
    const out = run(args(dir, d, r));
    assert.equal(out.code, 0, out.err);
    assert.match(oneLine(out), /FAIL 3 \(gate:pre-pr=1, open-pr=1, pr=1\) FAIL<1min 1 \(pr=1\) ERROR 0 lost 0 \| hook-build \(1d\): starts 0 ends 0 lost 0$/);
  });
});

describe('no PR number, sha or id in the output', () => {
  it('C5: no sentinel of a row (PR number, head, session, branch, lane, pid) reaches stdout or stderr', () => {
    const dir = listRoot();
    const d = put(dir, 'd.jsonl', [tap('land'), tap('open-pr'), tap('review')]);
    const r = put(dir, 'r.jsonl', [start(), end('FAIL', 'evidence', 0.5), end('PASS', null, 9)]);
    const out = run(args(dir, d, r));
    assert.equal(out.code, 0, out.err);
    for (const s of SENTINELS) assert.ok(!out.out.includes(s) && !out.err.includes(s), `the output holds a sentinel: ${s.length > 8 ? 'long one' : s}`);
  });

  it('C6: a step or failing name that is not a plain gate name (a hex run, markup, a long text) counts as "other", never by name', () => {
    const dir = listRoot();
    const d = put(dir, 'd.jsonl', [tap('abcdef1234567'), tap('<b>x</b>')]);
    const r = put(dir, 'r.jsonl', [start(), end('FAIL', 'deadbeefcafe0123', 0.4), end('FAIL', '<script>', 0.4), end('FAIL', 'a'.repeat(60), 5), end('FAIL', null, 5)]);
    const out = run(args(dir, d, r));
    assert.equal(out.code, 0, out.err);
    const line = oneLine(out);
    assert.match(line, /review: 0\/0 other: 2\/2 \|/);
    assert.match(line, /FAIL 4 \(other=4\) FAIL<1min 2 \(other=2\)/);
    for (const bad of ['deadbeef', 'script', 'abcdef12', '<b>', 'aaaaaaaa']) assert.ok(!line.includes(bad), `the line holds ${bad}`);
  });

  it('C7: a listed id that equals a printed word stops the run: exit 3, nothing on stdout', () => {
    const dir = listRoot(['zzcollide']);
    const d = put(dir, 'd.jsonl', [tap('land')]);
    const r = put(dir, 'r.jsonl', [start(), end('FAIL', 'zzcollide', 0.5)]);
    const out = run(args(dir, d, r));
    assert.equal(out.code, 3);
    assert.equal(out.out, '');
  });

  it('C7b: the message names the field that collided and never its value', () => {
    const dir = listRoot(['zzcollide']);
    const d = put(dir, 'd.jsonl', [tap('land')]);
    const r = put(dir, 'r.jsonl', [start(), end('FAIL', 'zzcollide', 0.5)]);
    const out = run(args(dir, d, r));
    assert.equal(out.code, 3);
    assert.match(out.err, /collided with field "pre-pr FAIL step name"/);
    assert.ok(!out.err.includes('zzcollide'), 'the id is not in the message');
  });

  it('C13: an unreadable listed-id list stops the run (exit 3, nothing on stdout); no list at all gives a note on stderr and the line', () => {
    const bad = listRoot();
    fs.writeFileSync(path.join(bad, DATASET_REL), '{ not json');
    const d = put(bad, 'd.jsonl', [tap('land')]);
    const r = put(bad, 'r.jsonl', [start()]);
    const stopped = run(args(bad, d, r));
    assert.equal(stopped.code, 3);
    assert.equal(stopped.out, '');
    const none = bareRoot();
    const d2 = put(none, 'd.jsonl', [tap('land')]);
    const r2 = put(none, 'r.jsonl', [start()]);
    const ok = run(args(none, d2, r2));
    assert.equal(ok.code, 0, ok.err);
    assert.match(ok.err, /no listed-id list/);
    assert.match(ok.out, /^taps \(land, open-pr, review\)/);
  });
});

describe('inputs and errors', () => {
  it('C8: a line that is not JSON, or lacks the shape, is skipped and counted on stderr only', () => {
    const dir = listRoot();
    const d = put(dir, 'd.jsonl', ['not json at all', { kind: 'tap', step: 'land' }, tap('land'), { v: 1, kind: 'other', at: iso(HOUR), step: 'land', label: 'x' }]);
    const r = put(dir, 'r.jsonl', [start(), '{"event":"end","result":"MAYBE","ts":1}', end('PASS', null, 3)]);
    const out = run(args(dir, d, r));
    assert.equal(out.code, 0, out.err);
    assert.match(oneLine(out), /land: 1\/1/);
    assert.match(out.err, /skipped 4 rows/);
    assert.ok(!out.out.includes('skipped'), 'stdout holds the one line only');
  });

  it('C9: both logs missing, or no row of either in the window, exits 2 with nothing on stdout; one missing log prints "no log" for its half', () => {
    const dir = bareRoot();
    const gone = run(args(dir, path.join(dir, 'no-d.jsonl'), path.join(dir, 'no-r.jsonl')));
    assert.equal(gone.code, 2);
    assert.equal(gone.out, '');
    const oldD = put(dir, 'old-d.jsonl', [tap('land', { msAgo: 5 * 24 * HOUR })]);
    const oldR = put(dir, 'old-r.jsonl', [start({ msAgo: 5 * 24 * HOUR })]);
    const empty = run(args(dir, oldD, oldR));
    assert.equal(empty.code, 2);
    assert.equal(empty.out, '');
    const d = put(dir, 'd.jsonl', [tap('land')]);
    const half = run(args(dir, d, path.join(dir, 'no-r.jsonl')));
    assert.equal(half.code, 0, half.err);
    assert.match(oneLine(half), /land: 1\/1 open-pr: 0\/0 review: 0\/0 \| pre-pr \(1d\): no log$/);
  });

  it('C10: the script only reads: both input files are byte-equal after a run, and no other file appears next to them', () => {
    const dir = listRoot();
    const d = put(dir, 'd.jsonl', [tap('land'), tap('review')]);
    const r = put(dir, 'r.jsonl', [start(), end('FAIL', 'evidence', 0.3)]);
    const before = { d: fs.readFileSync(d), r: fs.readFileSync(r), names: fs.readdirSync(dir).sort() };
    const out = run(args(dir, d, r));
    assert.equal(out.code, 0, out.err);
    assert.ok(fs.readFileSync(d).equals(before.d) && fs.readFileSync(r).equals(before.r), 'an input file changed');
    assert.deepEqual(fs.readdirSync(dir).sort(), before.names, 'a file was added or removed');
  });

  it('C12: usage errors exit 1 with nothing on stdout (a bad --days, an unknown argument, a missing value)', () => {
    const dir = bareRoot();
    for (const bad of [['--days', '0'], ['--days', 'x'], ['--nope'], ['--decisions']]) {
      const out = run([...bad, '--root', dir]);
      assert.equal(out.code, 1, `${bad.join(' ')}: ${out.err}`);
      assert.match(out.err, /^friction-counts: /, 'the script names itself in the usage message (a missing module also exits 1)');
      assert.equal(out.out, '');
    }
  });
});

describe('run kinds and lost starts (card friction-counts-kind)', () => {
  // Rows as run-lock.mjs writes them: every row has kind and pid; a hook-build end row has result and minutes but NO failing key.
  const kstart = (kind, pid, { msAgo = HOUR } = {}) => ({ ts: NOW - msAgo, event: 'start', kind, pid, head: 'cafe1234' });
  const kend = (kind, pid, result, failing, { msAgo = HOUR - 1000 } = {}) => ({ ts: NOW - msAgo, event: 'end', kind, pid, head: 'cafe1234', result, ...(failing === undefined ? {} : { failing }), minutes: failing === 'evidence' ? 0.8 : 3 });

  it('C22: a hook-build end row with no failing key is an end, pre-pr and hook-build counts print apart, and lost counts a start with no end and no live lock file (breaks if parseRuns skips the end row or ignores kind)', () => {
    const dir = listRoot();
    const d = put(dir, 'd.jsonl', [tap('land')]);
    const r = put(dir, 'r.jsonl', [
      kstart('pre-pr', 101), kend('pre-pr', 101, 'PASS', null),
      kstart('pre-pr', 102), kend('pre-pr', 102, 'FAIL', 'evidence'),
      kstart('pre-pr', 103), kend('pre-pr', 103, 'PASS', null),
      kstart('pre-pr', process.pid), // in flight: its lock file is below, and its holder (this test process) is alive
      kstart('pre-pr', 105), // no end and no lock file: lost
      kstart('hook-build', 201), kend('hook-build', 201, 'PASS'),
      kstart('hook-build', 202), kend('hook-build', 202, 'PASS'),
      kstart('hook-build', 203), // no end and no lock file: lost
    ]);
    fs.writeFileSync(path.join(dir, `pre-pr-${process.pid}-unknown.lock`), '{}'); // a lock with no known start: the live holder alone keeps it
    const out = run(args(dir, d, r));
    assert.equal(out.code, 0, out.err);
    assert.ok(!out.err.includes('skipped'), `a hook-build end row is a known shape, not a skipped row: ${out.err}`);
    assert.match(oneLine(out), /\| pre-pr \(1d\): starts 5 ends 3 FAIL 1 \(evidence=1\) FAIL<1min 1 \(evidence=1\) ERROR 0 lost 1 \| hook-build \(1d\): starts 3 ends 2 lost 1$/);
  });

  it('C23: an end whose start fell before the window does not cancel a later start with no end (breaks if the open count goes below zero)', () => {
    const dir = listRoot();
    const d = put(dir, 'd.jsonl', [tap('land')]);
    const r = put(dir, 'r.jsonl', [
      kend('pre-pr', 301, 'PASS', null, { msAgo: 23 * HOUR }), // its start is 25 hours old: outside the 1 day window
      kstart('pre-pr', 301, { msAgo: HOUR }), // no end, no lock file: lost
    ]);
    const out = run(args(dir, d, r));
    assert.equal(out.code, 0, out.err);
    assert.match(oneLine(out), /\| pre-pr \(1d\): starts 1 ends 1 FAIL 0 FAIL<1min 0 ERROR 0 lost 1 \| hook-build \(1d\): starts 0 ends 0 lost 0$/);
  });

  it('C24: a lock file that started after the --now time is not a live run at that time (breaks if liveLocks ignores the start time in the file name)', () => {
    const dir = listRoot();
    const d = put(dir, 'd.jsonl', [tap('land')]);
    const r = put(dir, 'r.jsonl', [kstart('pre-pr', 401, { msAgo: 2 * HOUR })]);
    fs.writeFileSync(path.join(dir, `pre-pr-401-${NOW + HOUR}.lock`), '{}');
    const out = run(args(dir, d, r));
    assert.equal(out.code, 0, out.err);
    assert.match(oneLine(out), /\| pre-pr \(1d\): starts 1 ends 0 FAIL 0 FAIL<1min 0 ERROR 0 lost 1 \| hook-build \(1d\): starts 0 ends 0 lost 0$/);
  });

  it('C25: a window with only hook-build rows is a report, not "no row in the log" (breaks if the presence check counts pre-pr rows only)', () => {
    const dir = listRoot();
    const d = put(dir, 'd.jsonl', []);
    const r = put(dir, 'r.jsonl', [kstart('hook-build', 501), kend('hook-build', 501, 'PASS')]);
    const out = run(args(dir, d, r));
    assert.equal(out.code, 0, out.err);
    assert.match(oneLine(out), /\| pre-pr \(1d\): starts 0 ends 0 FAIL 0 FAIL<1min 0 ERROR 0 lost 0 \| hook-build \(1d\): starts 1 ends 1 lost 0$/);
  });
});

describe('lock files and one snapshot (card friction-counts-lock-snapshot)', () => {
  const kstart = (kind, pid, { msAgo = HOUR } = {}) => ({ ts: NOW - msAgo, event: 'start', kind, pid, head: 'cafe1234' });
  /** A pid that ran and ended just now: no process holds it. */
  const deadPid = () => Number(spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout);
  const ONE_LINE = /\| pre-pr \(1d\): starts 1 ends 0 FAIL 0 FAIL<1min 0 ERROR 0 lost (\d) \| hook-build \(1d\): starts 0 ends 0 lost 0$/;

  it('C26: a lock file with the unknown start in its name (run-lock.mjs writes it after a failed start read) is a live run (breaks if the lock name pattern accepts digits only)', () => {
    const dir = listRoot();
    const d = put(dir, 'd.jsonl', [tap('land')]);
    const r = put(dir, 'r.jsonl', [kstart('pre-pr', process.pid)]);
    fs.writeFileSync(path.join(dir, `pre-pr-${process.pid}-unknown.lock`), '{}');
    const out = run(args(dir, d, r));
    assert.equal(out.code, 0, out.err);
    assert.equal(oneLine(out).match(ONE_LINE)?.[1], '0');
  });

  it('C27: a lock file whose holder process is gone is not a live run: the start with no end is lost (breaks if a lock file alone counts as live)', () => {
    const dir = listRoot();
    const gone = deadPid();
    assert.ok(gone > 0, 'a pid of a finished process');
    const d = put(dir, 'd.jsonl', [tap('land')]);
    const r = put(dir, 'r.jsonl', [kstart('pre-pr', gone, { msAgo: 2 * HOUR })]);
    fs.writeFileSync(path.join(dir, `pre-pr-${gone}-${NOW - 2 * HOUR}.lock`), '{}');
    const out = run(args(dir, d, r));
    assert.equal(out.code, 0, out.err);
    assert.equal(oneLine(out).match(ONE_LINE)?.[1], '1');
  });

  /** A run at real time: the start of a lock that this test process holds is its real start, so the rows use the real clock and --now is now. */
  const realTimeLine = (lockStart) => {
    const dir = listRoot();
    const nowMs = Date.now();
    const d = put(dir, 'd.jsonl', []);
    const r = put(dir, 'r.jsonl', [{ ts: nowMs - 3 * HOUR, event: 'start', kind: 'pre-pr', pid: process.pid, head: 'cafe1234' }]);
    fs.writeFileSync(path.join(dir, `pre-pr-${process.pid}-${lockStart}.lock`), '{}');
    const out = run(['--decisions', d, '--runs', r, '--now', new Date(nowMs).toISOString(), '--root', dir]);
    assert.equal(out.code, 0, out.err);
    return oneLine(out).match(ONE_LINE)?.[1];
  };

  it('C29: a lock file whose pid now belongs to another process (Windows reuses pids) is not a live run: its start in the name is not the start of the process (breaks if only the pid is tested)', () => {
    assert.equal(realTimeLine(OWN_START - 2 * HOUR), '1'); // this pid ran a run two hours before this process started
  });

  it('C30: a lock file whose start in the name is the start of its running holder is a live run (breaks if the start compare has no margin)', () => {
    assert.equal(realTimeLine(OWN_START), '0');
  });

  it('C28: the log and the lock list come from one snapshot: a lock seen before or after the log read counts, so a run that starts or ends between the reads is not lost (breaks if the locks are listed once, at one moment)', async () => {
    const mod = await import(pathToFileURL(SCRIPT).href);
    assert.equal(typeof mod.snapshot, 'function', 'friction-counts.mjs exports snapshot(readNames, readLog, now)');
    const calls = [];
    const lists = [[], ['pre-pr-7-unknown.lock']]; // a run starts after the first list and before the second
    const a = mod.snapshot(() => { calls.push('names'); return lists.shift(); }, () => { calls.push('log'); return 'LOG'; }, NOW);
    assert.deepEqual(calls, ['names', 'log', 'names']);
    assert.equal(a.text, 'LOG');
    assert.ok(a.keys.has('pre-pr:7'));
    const lists2 = [['hook-build-8-1795000000000.lock'], []]; // a run ends between the two lists
    const b = mod.snapshot(() => lists2.shift(), () => 'LOG', NOW);
    assert.ok(b.keys.has('hook-build:8'));
  });
});

describe('flakes in the pre-pr run counts (card node-flake-ledger, E3)', () => {
  const kstart = (kind, pid) => ({ ts: NOW - HOUR, event: 'start', kind, pid, head: 'cafe1234' });
  const kend = (kind, pid, flakes) => ({ ts: NOW - HOUR + 1000, event: 'end', kind, pid, head: 'cafe1234', result: 'PASS', minutes: 3, ...(flakes ? { flakes } : {}) });

  it('NF1: the pre-pr count adds "FLAKE n", the number of ended runs that had a FLAKE file, only when n is above 0; no file name is printed (breaks if parseRuns drops the flakes key or the line ignores it)', () => {
    const dir = listRoot();
    const d = put(dir, 'd.jsonl', [tap('land')]);
    const r = put(dir, 'r.jsonl', [
      kstart('pre-pr', 601), kend('pre-pr', 601, ['scripts/x/a.test.mjs', 'scripts/x/b.test.mjs']), // one run, two files: counts once
      kstart('pre-pr', 602), kend('pre-pr', 602, ['scripts/x/c.test.mjs']),
      kstart('pre-pr', 603), kend('pre-pr', 603), // no flakes key: not a flaky run
      kstart('pre-pr', 604), kend('pre-pr', 604, []), // an empty list: not a flaky run
      kstart('hook-build', 701), kend('hook-build', 701, ['scripts/x/d.test.mjs']), // hook-build rows never count
    ]);
    const out = run(args(dir, d, r));
    assert.equal(out.code, 0, out.err);
    assert.match(oneLine(out), /\| pre-pr \(1d\): starts 4 ends 4 FAIL 0 FAIL<1min 0 ERROR 0 lost 0 FLAKE 2 \| hook-build \(1d\): starts 1 ends 1 lost 0$/);
    assert.ok(!oneLine(out).includes('a.test.mjs'), 'no file name is printed');
  });

  it('NF2: with no flaky run the line is the old line (no "FLAKE" word)', () => {
    const dir = listRoot();
    const d = put(dir, 'd.jsonl', [tap('land')]);
    const r = put(dir, 'r.jsonl', [kstart('pre-pr', 611), kend('pre-pr', 611)]);
    const out = run(args(dir, d, r));
    assert.equal(out.code, 0, out.err);
    assert.ok(!/FLAKE/.test(oneLine(out)), oneLine(out));
  });
});
