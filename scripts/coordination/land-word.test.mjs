// Tests for land-word.mjs (card coord-seat-land-tail, part 1: precheck, word, go).
// Every row uses a stubbed gh (an injected function), a temp seat-facts store, a temp land lock path and a stubbed child runner.
// Run: node --test scripts/coordination/land-word.test.mjs
import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { landWord, parseArgs } from './land-word.mjs';
import { readRows, writeRow } from './seat-facts.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = 'Rev4nchist/Continuous-Claude-v3';
const GO_HEAD = 'a'.repeat(40);
const OTHER_HEAD = 'b'.repeat(40);
const LANE = 'coord-test-lane';
const dirs = [];
afterEach(() => { while (dirs.length) fs.rmSync(dirs.pop(), { recursive: true, force: true }); });

/** A fixture: temp store, lock path, flags file, a gh stub fed by `world`, and a child runner that records every call. */
function fixture(world = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'land-word-'));
  dirs.push(dir);
  const env = { SEAT_FACTS_ALLOW_ENV: '1', SEAT_FACTS_DIR: path.join(dir, 'rows'), LAND_WORD_ALLOW_ENV: '1', LAND_WORD_LOCK: path.join(dir, 'land.lock'), LAND_WORD_RUN_LOCKS: path.join(dir, 'run-locks'), LAND_WORD_FLAGS: path.join(dir, 'seat-flags.json'), LAND_WORD_LOG: path.join(dir, 're-program.md') };
  const w = {
    pull: { state: 'open', merged: false, mergeable_state: 'clean', head: { sha: GO_HEAD } },
    runs: [{ name: 'ccv3-checks', status: 'completed', conclusion: 'success' }],
    status: { state: 'success', total_count: 1 },
    tap: 0,
    ...world,
  };
  const calls = { gh: [], run: [], texts: [] };
  const gh = (endpoint) => {
    calls.gh.push(endpoint);
    const pullNo = /\/pulls\/(\d+)$/.exec(endpoint);
    if (pullNo && w.pullFails?.includes(Number(pullNo[1]))) throw new Error(`gh: HTTP 502 for PR ${pullNo[1]}`);
    if (pullNo) return (w.pulls && w.pulls[pullNo[1]]) || w.pull;
    const m = /\/check-runs\?per_page=(\d+)&page=(\d+)$/.exec(endpoint);
    if (m) { const per = Number(m[1]); const page = Number(m[2]); return { total_count: w.runsTotal ?? w.runs.length, check_runs: w.runs.slice((page - 1) * per, page * per) }; }
    if (/\/status$/.test(endpoint)) return w.status;
    throw new Error(`unexpected gh call ${endpoint}`);
  };
  const run = (file, args) => {
    calls.run.push({ file: path.basename(file), full: file, args });
    if (/land-decision/.test(file)) return { status: w.tap, stdout: w.tap === 0 ? 'LAND TAP OK' : 'no land tap for this head', stderr: '' };
    if (/send-word/.test(file)) {
      const f = args[args.indexOf('--file') + 1];
      const body = fs.readFileSync(f, 'utf8');
      calls.texts.push(body);
      calls.sendArgs = args;
      if (w.sendRefused) return { status: 1, stdout: '', stderr: 'send-word: the scan stopped the send (exit 1); rules listed-id; 1 hit: nothing sent, no log line, no text printed' };
      if (w.sendStatus) return { status: w.sendStatus, stdout: `=== SEND-WORD TEXT (copy this into SendMessage, nothing else) ===\n${body}\n`, stderr: 'send-word: say failed for Builder; sent to nobody' };
      return { status: 0, stdout: `=== SEND-WORD TEXT (copy this into SendMessage, nothing else) ===\n${body}\n`, stderr: '' };
    }
    // The review:none pick check (card land-precheck-none-pick). Default: it needs no record.
    if (/land-none-check/.test(file)) return { status: w.noneStatus === undefined ? 0 : w.noneStatus, stdout: w.noneOut ?? 'land-none-check: PR #807 needs no record (band MID needs no record)', stderr: w.noneErr ?? '' };
    throw new Error(`unexpected child ${file}`);
  };
  const go = (head = GO_HEAD, lane = LANE) => writeRow({ kind: 'go', lane, head, files: ['a.mjs'], result: 'PASS', facts: {}, writer: 'seat' }, { env });
  // alive: a pid is alive unless the world lists the live ones and it is not there (card land-word-nosync).
  const alive = (pid) => (w.alivePids ? w.alivePids.includes(pid) : true);
  return { dir, env, w, calls, deps: { gh, run, env, alive, now: () => new Date('2026-11-28T20:00:00Z') }, go };
}

const text = (r) => r.lines.join('\n');

describe('precheck', () => {
  test('L1 PASS on a clean open PR at the GO head, and a land-precheck row is written', () => {
    const f = fixture(); f.go();
    const r = landWord({ mode: 'precheck', pr: 807, lane: LANE, repo: REPO }, f.deps);
    assert.equal(r.exitCode, 0, text(r));
    assert.match(r.lines[0], /^PASS precheck PR 807/);
    const rows = readRows({ kind: 'land-precheck', lane: LANE }, { env: f.env });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].row.result, 'PASS');
    assert.equal(rows[0].row.head, GO_HEAD);
  });

  test('L2 FAIL when the head is not a GO head (no go row for it)', () => {
    const f = fixture(); f.go(OTHER_HEAD);
    const r = landWord({ mode: 'precheck', pr: 807, lane: LANE, repo: REPO }, f.deps);
    assert.equal(r.exitCode, 1);
    assert.match(text(r), /head .* is not a GO head/);
    assert.equal(readRows({ kind: 'land-precheck' }, { env: f.env })[0].row.result, 'FAIL');
  });

  test('L2b a go-kept head counts as the GO head', () => {
    const f = fixture();
    writeRow({ kind: 'go-kept', lane: LANE, head: GO_HEAD, files: [], result: 'PASS', facts: { anchor: 'x' }, writer: 't' }, { env: f.env });
    const r = landWord({ mode: 'precheck', pr: 807, lane: LANE, repo: REPO }, f.deps);
    assert.equal(r.exitCode, 0, text(r));
  });

  test('L3 FAIL when mergeable_state is not clean', () => {
    const f = fixture({ pull: { state: 'open', merged: false, mergeable_state: 'behind', head: { sha: GO_HEAD } } }); f.go();
    const r = landWord({ mode: 'precheck', pr: 807, lane: LANE, repo: REPO }, f.deps);
    assert.equal(r.exitCode, 1);
    assert.match(text(r), /mergeable_state is behind, not clean/);
  });

  test('L4 FAIL on a failed check-run on page two of 101 check-runs', () => {
    const runs = Array.from({ length: 100 }, (_, i) => ({ name: `ok-${i}`, status: 'completed', conclusion: 'success' }));
    runs.push({ name: 'late-failure', status: 'completed', conclusion: 'failure' });
    const f = fixture({ runs }); f.go();
    const r = landWord({ mode: 'precheck', pr: 807, lane: LANE, repo: REPO }, f.deps);
    assert.equal(r.exitCode, 1);
    assert.match(text(r), /late-failure/);
    assert.ok(f.calls.gh.some((e) => /page=2$/.test(e)), 'page two was read');
    assert.ok(f.calls.gh.some((e) => /per_page=100&/.test(e)), 'per_page is the most, 100');
  });

  test('L4c (fix b) a check-run list shorter than total_count is a FAIL: a missing run could be a failing one', () => {
    const f = fixture({ runs: [{ name: 'a', status: 'completed', conclusion: 'success' }, { name: 'b', status: 'completed', conclusion: 'success' }], runsTotal: 3 }); f.go();
    const r = landWord({ mode: 'precheck', pr: 807, lane: LANE, repo: REPO }, f.deps);
    assert.equal(r.exitCode, 1);
    assert.match(text(r), /check-run list is incomplete \(read 2 of 3\)/);
    assert.equal(readRows({ kind: 'land-precheck' }, { env: f.env })[0].row.result, 'FAIL');
  });

  test('L4d (fix b) a list that holds exactly total_count runs still passes', () => {
    const f = fixture({ runs: [{ name: 'a', status: 'completed', conclusion: 'success' }, { name: 'b', status: 'completed', conclusion: 'success' }], runsTotal: 2 }); f.go();
    assert.equal(landWord({ mode: 'precheck', pr: 807, lane: LANE, repo: REPO }, f.deps).exitCode, 0);
  });

  test('L4b skipped and success check-runs both pass; a run still in progress fails', () => {
    const f = fixture({ runs: [{ name: 'a', status: 'completed', conclusion: 'success' }, { name: 'b', status: 'completed', conclusion: 'skipped' }] }); f.go();
    assert.equal(landWord({ mode: 'precheck', pr: 807, lane: LANE, repo: REPO }, f.deps).exitCode, 0);
    const g = fixture({ runs: [{ name: 'slow', status: 'in_progress', conclusion: null }] }); g.go();
    const r = landWord({ mode: 'precheck', pr: 807, lane: LANE, repo: REPO }, g.deps);
    assert.equal(r.exitCode, 1);
    assert.match(text(r), /check-run slow is still in_progress/);
  });

  test('L5 FAIL on a failed combined commit status', () => {
    const f = fixture({ status: { state: 'failure', total_count: 2 } }); f.go();
    const r = landWord({ mode: 'precheck', pr: 807, lane: LANE, repo: REPO }, f.deps);
    assert.equal(r.exitCode, 1);
    assert.match(text(r), /commit status is failure/);
  });

  test('L5b a commit status with no statuses at all (pending, total 0) does not block', () => {
    const f = fixture({ status: { state: 'pending', total_count: 0 } }); f.go();
    assert.equal(landWord({ mode: 'precheck', pr: 807, lane: LANE, repo: REPO }, f.deps).exitCode, 0);
  });

  test('L6 FAIL when the PR is closed or already merged', () => {
    const closed = fixture({ pull: { state: 'closed', merged: false, mergeable_state: 'clean', head: { sha: GO_HEAD } } }); closed.go();
    const a = landWord({ mode: 'precheck', pr: 807, lane: LANE, repo: REPO }, closed.deps);
    assert.equal(a.exitCode, 1);
    assert.match(text(a), /is not open/);
    const merged = fixture({ pull: { state: 'closed', merged: true, mergeable_state: 'unknown', head: { sha: GO_HEAD } } }); merged.go();
    assert.match(text(landWord({ mode: 'precheck', pr: 807, lane: LANE, repo: REPO }, merged.deps)), /already merged/);
  });

  test('L6b an unreadable PR (gh throws) is exit 2, never a PASS', () => {
    const f = fixture(); f.go();
    f.deps.gh = () => { throw new Error('gh: HTTP 502'); };
    const r = landWord({ mode: 'precheck', pr: 807, lane: LANE, repo: REPO }, f.deps);
    assert.equal(r.exitCode, 2);
    assert.match(text(r), /HTTP 502/);
    assert.equal(readRows({ kind: 'land-precheck' }, { env: f.env }).length, 0);
  });
});

describe('go', () => {
  test('L7 go with no Land tap for this head: FAIL, nothing sent', () => {
    const f = fixture({ tap: 1 }); f.go();
    const r = landWord({ mode: 'go', pr: 807, lane: LANE, repo: REPO, to: ['Builder'] }, f.deps);
    assert.equal(r.exitCode, 1);
    assert.match(text(r), /no Land tap on record for this head/);
    assert.equal(f.calls.texts.length, 0);
    assert.ok(f.calls.run.some((c) => /land-decision/.test(c.file) && c.args.includes('check') && c.args.includes(GO_HEAD)), 'land-decision check ran as a child with the head');
  });

  test('L8 go while a land lock is live: WAIT, names the land in flight, nothing sent', () => {
    const f = fixture(); f.go();
    fs.writeFileSync(f.env.LAND_WORD_LOCK, JSON.stringify({ pr: 812, who: 'Other builder' }));
    const r = landWord({ mode: 'go', pr: 807, lane: LANE, repo: REPO, to: ['Builder'] }, f.deps);
    assert.equal(r.exitCode, 3);
    assert.match(r.lines[0], /^WAIT/);
    assert.match(text(r), /another land is in flight/);
    assert.equal(f.calls.texts.length, 0);
  });

  // The fixed clock of every fixture is 2026-11-28T20:00:00Z. A land-go row blocks only while its PR is open AND the row is under 30 minutes old.
  const landGoRow = (f, atIso) => writeRow({ kind: 'land-go', lane: 'coord-other', head: OTHER_HEAD, files: [], result: 'PASS', facts: { pr: 811 }, writer: 'seat' }, { env: f.env, now: atIso });
  const OPEN_811 = { state: 'open', merged: false, mergeable_state: 'clean', head: { sha: OTHER_HEAD } };

  test('L8b an open PR with a land-go row under 30 minutes old and no land-recheck row: WAIT naming that PR', () => {
    const f = fixture({ pulls: { 811: OPEN_811 } }); f.go();
    landGoRow(f, '2026-11-28T19:50:00.000Z');
    const r = landWord({ mode: 'go', pr: 807, lane: LANE, repo: REPO, to: ['Builder'] }, f.deps);
    assert.equal(r.exitCode, 3);
    assert.match(text(r), /PR 811/);
    assert.equal(f.calls.texts.length, 0);
  });

  test('L8d a land-go row whose PR is merged does not block (the land is over)', () => {
    const f = fixture({ pulls: { 811: { ...OPEN_811, state: 'closed', merged: true } } }); f.go();
    landGoRow(f, '2026-11-28T19:50:00.000Z');
    const r = landWord({ mode: 'go', pr: 807, lane: LANE, repo: REPO, to: ['Builder'] }, f.deps);
    assert.equal(r.exitCode, 0, text(r));
  });

  test('L8e a land-go row over 30 minutes old does not block, even for an open PR (a failed land leaves no recheck row)', () => {
    const f = fixture({ pulls: { 811: OPEN_811 } }); f.go();
    landGoRow(f, '2026-11-28T19:29:00.000Z');
    const r = landWord({ mode: 'go', pr: 807, lane: LANE, repo: REPO, to: ['Builder'] }, f.deps);
    assert.equal(r.exitCode, 0, text(r));
  });

  test('L8f a land-go row whose PR is closed without a merge does not block', () => {
    const f = fixture({ pulls: { 811: { ...OPEN_811, state: 'closed', merged: false } } }); f.go();
    landGoRow(f, '2026-11-28T19:55:00.000Z');
    assert.equal(landWord({ mode: 'go', pr: 807, lane: LANE, repo: REPO, to: ['Builder'] }, f.deps).exitCode, 0);
  });

  test('L8c a land-go row that has its land-recheck row is not in flight', () => {
    const f = fixture(); f.go();
    writeRow({ kind: 'land-go', lane: 'coord-other', head: OTHER_HEAD, files: [], result: 'PASS', facts: { pr: 811 }, writer: 'seat' }, { env: f.env });
    writeRow({ kind: 'land-recheck', lane: 'coord-other', head: OTHER_HEAD, files: [], result: 'PASS', facts: { pr: 811 }, writer: 'seat' }, { env: f.env });
    const r = landWord({ mode: 'go', pr: 807, lane: LANE, repo: REPO, to: ['Builder'] }, f.deps);
    assert.equal(r.exitCode, 0, text(r));
  });

  test('L9 go with a fresh PASS, a tap and no land in flight sends the go text with the retry rule and writes a land-go row', () => {
    const f = fixture(); f.go();
    const r = landWord({ mode: 'go', pr: 807, lane: LANE, repo: REPO, to: ['Builder'] }, f.deps);
    assert.equal(r.exitCode, 0, text(r));
    assert.equal(f.calls.texts.length, 1);
    const sent = f.calls.texts[0];
    assert.match(sent, /GO LAND 807/);
    assert.match(sent, /another land is in progress/);
    assert.match(sent, /wait 60 s/);
    assert.match(sent, /three times/);
    assert.match(sent, /TIME/, 'the clock token is left for send-word to fill');
    const rows = readRows({ kind: 'land-go', lane: LANE }, { env: f.env });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].row.facts.pr, 807);
  });

  test('L9f a failed send still leaves a land-go row, prints SEND FAILED and names SendMessage as the fallback (card coord-word-receiver-fix)', () => {
    const f = fixture({ sendStatus: 1 }); f.go();
    const r = landWord({ mode: 'go', pr: 807, lane: LANE, repo: REPO, to: ['Builder'] }, f.deps);
    assert.equal(r.exitCode, 1);
    assert.match(r.lines[0], /^SEND FAILED go PR 807/);
    assert.match(text(r), /SendMessage/);
    assert.match(text(r), /GO LAND 807/, 'the go text is printed so it can be pasted into SendMessage');
    const rows = readRows({ kind: 'land-go', lane: LANE }, { env: f.env });
    assert.equal(rows.length, 1, 'the go was given: the row exists although the send failed');
    assert.equal(rows[0].row.facts.pr, 807);
  });

  test('L9g a send-word refusal (scan stop) prints no go text: SEND REFUSED, the row stays (CLI minor, seat ruling 19:14)', () => {
    const f = fixture({ sendRefused: true }); f.go();
    const r = landWord({ mode: 'go', pr: 807, lane: LANE, repo: REPO, to: ['Builder'] }, f.deps);
    assert.equal(r.exitCode, 1);
    assert.match(r.lines[0], /^SEND REFUSED go PR 807/);
    assert.match(text(r), /the seat writes the go by hand/);
    assert.doesNotMatch(text(r), /GO LAND 807/, 'a text that the scan refused is never printed');
    assert.equal(readRows({ kind: 'land-go', lane: LANE }, { env: f.env }).length, 1);
  });

  test('L9c the sent text has no carriage return and no trailing newline, and no unfilled {FIELD}', () => {
    const f = fixture(); f.go();
    landWord({ mode: 'go', pr: 807, lane: LANE, repo: REPO, to: ['Builder'] }, f.deps);
    assert.equal(f.calls.texts.length, 1);
    assert.doesNotMatch(f.calls.texts[0], /\r|\n$|\{[A-Z0-9]+\}/);
  });

  test('L9d the send-word text block is printed after the result line (the seat pastes it into SendMessage)', () => {
    const f = fixture(); f.go();
    const r = landWord({ mode: 'go', pr: 807, lane: LANE, repo: REPO, to: ['Builder'] }, f.deps);
    assert.match(r.lines[0], /^PASS go PR 807/);
    const marker = r.lines.findIndex((l) => l.startsWith('=== SEND-WORD TEXT'));
    assert.ok(marker > 0, 'the marker line follows the result line');
    assert.match(r.lines[marker + 1], /^GO LAND 807/);
  });

  test('L9e go passes --log (the re-program milestone file), --kind GO and --head to send-word, so the GATE line has the same clock read', () => {
    const f = fixture(); f.go();
    landWord({ mode: 'go', pr: 807, lane: LANE, repo: REPO, to: ['Builder'] }, f.deps);
    const a = f.calls.sendArgs;
    assert.equal(a[a.indexOf('--log') + 1], f.env.LAND_WORD_LOG);
    assert.equal(a[a.indexOf('--kind') + 1], 'GO');
    assert.equal(a[a.indexOf('--head') + 1], GO_HEAD);
  });

  test('L9b go runs a fresh precheck first: a head that moved since the last PASS is a FAIL', () => {
    const f = fixture({ pull: { state: 'open', merged: false, mergeable_state: 'clean', head: { sha: OTHER_HEAD } } }); f.go();
    const r = landWord({ mode: 'go', pr: 807, lane: LANE, repo: REPO, to: ['Builder'] }, f.deps);
    assert.equal(r.exitCode, 1);
    assert.match(text(r), /is not a GO head/);
    assert.equal(f.calls.texts.length, 0);
  });

  test('L10 go --self with the flag off: WARN, nothing sent', () => {
    const f = fixture(); f.go();
    const r = landWord({ mode: 'go', pr: 807, lane: LANE, repo: REPO, self: true }, f.deps);
    assert.equal(r.exitCode, 0);
    assert.match(r.lines[0], /^WARN/);
    assert.match(text(r), /seat\.builderSelfGo is off/);
    assert.equal(f.calls.texts.length, 0);
    assert.equal(readRows({ kind: 'land-go' }, { env: f.env }).length, 0);
  });

  test('L10b go --self with the flag exactly true still needs the tap and the precheck, and never skips the seat for an ignore-review land', () => {
    const f = fixture({ tap: 1 }); f.go();
    fs.writeFileSync(f.env.LAND_WORD_FLAGS, JSON.stringify({ seat: { builderSelfGo: true } }));
    const r = landWord({ mode: 'go', pr: 807, lane: LANE, repo: REPO, self: true }, f.deps);
    assert.equal(r.exitCode, 1);
    assert.match(text(r), /no Land tap on record for this head/);
    const g = fixture(); g.go();
    fs.writeFileSync(g.env.LAND_WORD_FLAGS, JSON.stringify({ seat: { builderSelfGo: true } }));
    const ign = landWord({ mode: 'go', pr: 807, lane: LANE, repo: REPO, self: true, ignoreReview: true }, g.deps);
    assert.equal(ign.exitCode, 1);
    assert.match(text(ign), /-IgnoreReview .* needs the seat go/);
  });
});

describe('word', () => {
  test('L11 word sends one text per PASS PR to the owner of its lane and sends nothing for a FAIL PR', () => {
    const f = fixture(); f.go();
    const calls = [];
    const r = landWord({ mode: 'word', repo: REPO, items: [{ pr: 807, lane: LANE }, { pr: 808, lane: 'coord-missing' }] }, {
      ...f.deps,
      run: (file, args) => { calls.push(args); return f.deps.run(file, args); },
    });
    assert.equal(f.calls.texts.length, 1, text(r));
    assert.match(f.calls.texts[0], /LAND WORD PR 807/);
    assert.ok(calls.some((a) => a.includes('owner-of') && a.includes(LANE)), 'sent to the owner of the lane');
    assert.match(text(r), /PR 808: FAIL/);
    assert.equal(r.exitCode, 1, 'one PR failed its precheck, so the action is not clean');
    const a = f.calls.sendArgs;
    assert.equal(a[a.indexOf('--kind') + 1], 'LAND-WORD');
    assert.equal(a[a.indexOf('--head') + 1], GO_HEAD);
    assert.equal(a[a.indexOf('--log') + 1], f.env.LAND_WORD_LOG);
    assert.ok(r.lines.some((l) => l.startsWith('=== SEND-WORD TEXT')), 'the text block of the sent word is printed');
  });
});

describe('word, a failed read', () => {
  test('L11b (fix c) a failed read of one PR is that PR\'s line; the text blocks of the PRs sent before it are kept; exit 2', () => {
    const f = fixture({ pullFails: [808] }); f.go();
    const r = landWord({ mode: 'word', repo: REPO, items: [{ pr: 807, lane: LANE }, { pr: 808, lane: LANE }] }, f.deps);
    assert.equal(r.exitCode, 2, text(r));
    assert.equal(f.calls.texts.length, 1, 'the word for PR 807 was sent');
    assert.ok(r.lines.some((l) => l.startsWith('=== SEND-WORD TEXT')), 'its text block is kept');
    assert.match(text(r), /PR 808: UNREADABLE .*HTTP 502/);
  });

  test('L11c a failed read of the first PR does not stop the PRs after it', () => {
    const f = fixture({ pullFails: [807] }); f.go();
    const r = landWord({ mode: 'word', repo: REPO, items: [{ pr: 807, lane: LANE }, { pr: 808, lane: LANE }] }, f.deps);
    assert.equal(f.calls.texts.length, 1);
    assert.match(text(r), /PR 807: UNREADABLE/);
    assert.match(text(r), /PR 808: PASS word sent/);
  });
});

describe('command line', () => {
  test('L12 a bad mode or a missing --pr is exit 2 with a usage line', () => {
    const run = (args) => spawnSync(process.execPath, [path.join(HERE, 'land-word.mjs'), ...args], { encoding: 'utf8' });
    const a = run(['frobnicate', '--pr', '1']);
    assert.equal(a.status, 2);
    assert.match(a.stderr, /usage: node scripts\/coordination\/land-word.mjs/);
    assert.equal(run(['precheck']).status, 2);
  });
});

// Card land-precheck-none-pick: the review:none pick check ran only inside the land step, after Dave's Land tap (7 stops since 12-01).
// The precheck spawns the land-none-check.mjs entry (never an import of its core): exit 0 holds, exit 1 and any other exit are causes.
const noneCalls = (f) => f.calls.run.filter((c) => c.file === 'land-none-check.mjs');
const REFUSAL = 'REFUSED: PR #807 review:none at band HIGH has no record of a pick: the record is for head 21a84a4';

describe('precheck: the review:none pick', () => {
  const pre = (f, repo = REPO) => landWord({ mode: 'precheck', pr: 807, lane: LANE, repo }, f.deps);

  test('N1 the entry is spawned with the PR, the repo and the PR head, and exit 0 passes', () => {
    const f = fixture(); f.go();
    const r = pre(f);
    assert.equal(r.exitCode, 0, text(r));
    assert.deepEqual(noneCalls(f).map((c) => c.args), [['807', '--repo', REPO, '--head', GO_HEAD]]);
  });

  test('N2 exit 1 is a cause with the check line and the next step, and the row says FAIL', () => {
    const f = fixture({ noneStatus: 1, noneOut: REFUSAL }); f.go();
    const r = pre(f);
    assert.equal(r.exitCode, 1, text(r));
    assert.match(text(r), /review:none pick check refused: .*record is for head 21a84a4/);
    assert.match(text(r), /pr_checkpoint/);
    assert.equal(readRows({ kind: 'land-precheck' }, { env: f.env })[0].row.result, 'FAIL');
  });

  test('N3 exit 2 and a spawn that dies fail closed', () => {
    for (const noneStatus of [2, null]) {
      const f = fixture({ noneStatus, noneOut: 'land-none-check: could not determine (gh read failed)' }); f.go();
      const r = pre(f);
      assert.equal(r.exitCode, 1, `${noneStatus}: ${text(r)}`);
      assert.match(text(r), /review:none pick check could not decide/);
    }
  });

  test('N4 a merged or closed PR is not checked', () => {
    const f = fixture({ pull: { state: 'closed', merged: true, head: { sha: GO_HEAD } } }); f.go();
    pre(f);
    assert.deepEqual(noneCalls(f), []);
  });

  test('N5 a PR of another repo takes the CCv3 base for the band code', () => {
    const f = fixture(); f.go();
    pre(f, 'Rev4nchist/some-app');
    assert.deepEqual(noneCalls(f)[0].args, ['807', '--repo', 'Rev4nchist/some-app', '--head', GO_HEAD, '--band-base', 'main']);
  });

  test('N6 go mode stops at a refused pick: no tap read, no land-go row', () => {
    const f = fixture({ noneStatus: 1, noneOut: REFUSAL }); f.go();
    const r = landWord({ mode: 'go', pr: 807, lane: LANE, repo: REPO }, f.deps);
    assert.equal(r.exitCode, 1, text(r));
    assert.equal(f.calls.run.some((c) => /land-decision|send-word/.test(c.file)), false);
    assert.equal(readRows({ kind: 'land-go' }, { env: f.env }).length, 0);
  });

  // CLI finding at a3eba0f: land-pr -IgnoreReview only warns on this check, so the seat go of such a land must not stop on it.
  test('N7 a go with the seat waiver warns on a refused pick and goes on, and prints the check line', () => {
    const f = fixture({ noneStatus: 1, noneOut: REFUSAL }); f.go();
    const r = landWord({ mode: 'go', pr: 807, lane: LANE, repo: REPO, ignoreReview: true }, f.deps);
    assert.equal(r.exitCode, 0, text(r));
    assert.match(text(r), /WARN review:none pick check refused: .*record is for head 21a84a4/);
    assert.equal(readRows({ kind: 'land-go' }, { env: f.env }).length, 1);
  });
});

// Pre-slot review of b92a603b (critic 1 high and mediums, aegis 1 low).
describe('precheck: the review:none pick, after the review pass', () => {
  const run = (f, extra) => landWord({ mode: 'precheck', pr: 807, lane: LANE, repo: REPO, ...extra }, f.deps);
  const goRun = (f, extra) => landWord({ mode: 'go', pr: 807, lane: LANE, repo: REPO, ...extra }, f.deps);

  test('N8 the entry of the primary checkout runs, so a card worktree behind main is not judged by its own band code', () => {
    const f = fixture(); f.go();
    run(f);
    const git = spawnSync('git', ['-C', HERE, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' });
    assert.equal(path.resolve(noneCalls(f)[0].full), path.resolve(path.dirname(git.stdout.trim()), 'scripts', 'github', 'land-none-check.mjs'));
  });

  test('N9 a band-code refusal names the checkout, not a new pick; exit 1 with no REFUSED line is not a refusal', () => {
    const code = fixture({ noneStatus: 1, noneOut: 'REFUSED: band code differs from the base branch: review-router.mjs' }); code.go();
    const first = run(code);
    assert.match(text(first), /checkout of main/);
    assert.doesNotMatch(text(first), /pr_checkpoint/);
    const crash = fixture({ noneStatus: 1, noneOut: '', noneErr: 'Error: Cannot find module' }); crash.go();
    const second = run(crash);
    assert.match(text(second), /could not decide \(exit 1\): Error: Cannot find module/);
    assert.doesNotMatch(text(second), /pr_checkpoint/);
  });

  test('N10 the seat waiver only warns for every child exit, and the warning stays on a go that fails', () => {
    for (const noneStatus of [1, 2, null]) {
      const f = fixture({ noneStatus, noneOut: REFUSAL }); f.go();
      const r = goRun(f, { ignoreReview: true });
      assert.equal(r.exitCode, 0, `${noneStatus}: ${text(r)}`);
      assert.equal(readRows({ kind: 'land-precheck' }, { env: f.env })[0].row.facts.warns.length, 1);
    }
    for (const world of [{ tap: 1 }, { sendRefused: true }]) {
      const f = fixture({ noneStatus: 1, noneOut: REFUSAL, ...world }); f.go();
      const r = goRun(f, { ignoreReview: true });
      assert.equal(r.exitCode, 1, text(r));
      assert.match(text(r), /WARN review:none pick check refused/, JSON.stringify(world));
    }
  });

  test('N11 the waiver is a go option only, and --repo is owner/name', () => {
    const base = ['--pr', '807', '--lane', LANE];
    assert.equal(parseArgs(['go', ...base, '--ignore-review']).ignoreReview, true);
    for (const mode of ['precheck', 'word']) assert.throws(() => parseArgs([mode, ...base, '--ignore-review']), /--ignore-review/, mode);
    assert.throws(() => parseArgs(['precheck', ...base, '--repo', '--warn']), /--repo/);
    const f = fixture({ noneStatus: 1, noneOut: REFUSAL }); f.go();
    assert.equal(run(f, { ignoreReview: true }).exitCode, 1, 'precheck mode never takes the waiver');
  });

  test('N12 another letter case of the CCv3 repo takes no app base', () => {
    const f = fixture(); f.go();
    run(f, { repo: REPO.toLowerCase() });
    assert.deepEqual(noneCalls(f)[0].args, ['807', '--repo', REPO.toLowerCase(), '--head', GO_HEAD]);
  });
});

// Card land-word-nosync (seat ruling 12-15): the go adds -NoSync when a run lock is held, and a land lock whose process is gone is not a land in flight.
// Why: PR 1115 landed from a go with no -NoSync while a pre-pr run was open, and a land stopped by hand left a dead land.lock that blocked the PR 1116 go.
describe('go: run locks and a dead land lock', () => {
  const runLock = (f, name, rec) => {
    fs.mkdirSync(f.env.LAND_WORD_RUN_LOCKS, { recursive: true });
    fs.writeFileSync(path.join(f.env.LAND_WORD_RUN_LOCKS, name), JSON.stringify({ kind: 'pre-pr', head: 'abcd1234', ...rec }));
  };
  const goOnce = (f) => landWord({ mode: 'go', pr: 807, lane: LANE, repo: REPO, to: ['Builder'] }, f.deps);

  test('NS1 a live run lock puts -NoSync in the land command of the go text and says why in the result', () => {
    const f = fixture(); f.go();
    runLock(f, 'pre-pr-4242-1.lock', { pid: 4242 });
    const r = goOnce(f);
    assert.equal(r.exitCode, 0, text(r));
    assert.match(f.calls.texts[0], /land-pr\.ps1 -Pr 807 -NoSync now/);
    assert.match(f.calls.texts[0], /SYNC NOW/);
    assert.match(text(r), /run lock/i);
    assert.match(text(r), /-NoSync/);
  });

  test('NS2 no run lock: the go text has no -NoSync (a fixed -NoSync would stop the sync for every land)', () => {
    const f = fixture(); f.go();
    const r = goOnce(f);
    assert.equal(r.exitCode, 0, text(r));
    assert.match(f.calls.texts[0], /land-pr\.ps1 -Pr 807 now/);
    assert.doesNotMatch(f.calls.texts[0], /-NoSync/);
  });

  test('NS3 a run lock whose process is gone does not count: no -NoSync', () => {
    const f = fixture({ alivePids: [] }); f.go();
    runLock(f, 'pre-pr-4242-1.lock', { pid: 4242 });
    const r = goOnce(f);
    assert.equal(r.exitCode, 0, text(r));
    assert.doesNotMatch(f.calls.texts[0], /-NoSync/);
  });

  test('NS3b a run lock file that cannot be read counts as held (the safe side is -NoSync)', () => {
    const f = fixture(); f.go();
    fs.mkdirSync(f.env.LAND_WORD_RUN_LOCKS, { recursive: true });
    fs.writeFileSync(path.join(f.env.LAND_WORD_RUN_LOCKS, 'pre-pr-9-1.lock'), '{not json');
    const r = goOnce(f);
    assert.equal(r.exitCode, 0, text(r));
    assert.match(f.calls.texts[0], /-Pr 807 -NoSync now/);
  });

  // Counsel E1 (PR 1122): a pre-pr --wait-lock waiter holds a record under the name of its future lock, phase "wait", for up to 60 minutes. It holds no place and runs nothing,
  // so it must not stop the sync of a land.
  test('NS6 a wait record (phase wait) whose process runs is not a held run lock: no -NoSync; a running record still counts', () => {
    const f = fixture(); f.go();
    runLock(f, 'pre-pr-4242-1.lock', { pid: 4242, phase: 'wait' });
    const waiting = goOnce(f);
    assert.equal(waiting.exitCode, 0, text(waiting));
    assert.doesNotMatch(f.calls.texts[0], /-NoSync/);
    const g = fixture(); g.go();
    runLock(g, 'pre-pr-4242-1.lock', { pid: 4242, phase: 'wait' });
    runLock(g, 'pre-pr-4243-1.lock', { pid: 4242, phase: 'test' });
    const running = goOnce(g);
    assert.equal(running.exitCode, 0, text(running));
    assert.match(g.calls.texts[0], /-Pr 807 -NoSync now/);
  });

  test('NS4 a land lock of this machine whose pid is gone is stale: the go is sent, and the result names the dead lock', () => {
    const f = fixture({ alivePids: [] }); f.go();
    fs.writeFileSync(f.env.LAND_WORD_LOCK, JSON.stringify({ pid: 31337, host: os.hostname(), pr: 1115, started: '2026-11-28T19:30:00Z' }));
    const r = goOnce(f);
    assert.equal(r.exitCode, 0, text(r));
    assert.equal(f.calls.texts.length, 1);
    assert.match(text(r), /land lock.*PR 1115.*pid 31337.*not running/i);
  });

  test('NS5 a land lock whose pid still runs keeps the WAIT', () => {
    const f = fixture({ alivePids: [31337] }); f.go();
    fs.writeFileSync(f.env.LAND_WORD_LOCK, JSON.stringify({ pid: 31337, host: os.hostname(), pr: 1115, started: '2026-11-28T19:30:00Z' }));
    const r = goOnce(f);
    assert.equal(r.exitCode, 3);
    assert.match(text(r), /another land is in flight/);
    assert.equal(f.calls.texts.length, 0);
  });

  test('NS6 a land lock of another machine, or with no pid, keeps the WAIT (fail closed: the pid cannot be checked)', () => {
    for (const rec of [{ pid: 31337, host: 'SOME-OTHER-MACHINE', pr: 1115 }, { pr: 1115, who: 'old format' }]) {
      const f = fixture({ alivePids: [] }); f.go();
      fs.writeFileSync(f.env.LAND_WORD_LOCK, JSON.stringify(rec));
      const r = goOnce(f);
      assert.equal(r.exitCode, 3, text(r));
      assert.equal(f.calls.texts.length, 0);
    }
  });
});
