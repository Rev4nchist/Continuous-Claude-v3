// Tests of scripts/coordination/seat-exceptions.mjs part 1 (card coord-seat-queue): snapshot, exceptions, --json, resume, ack.
// How each part can fail, and the row that catches it (written before the code):
//   a clean fixture prints no read count, or "no exceptions" is a vacuous pass            -> Q1, Q2
//   one exception kind is missed, or prints twice, or another kind fires with it          -> Q3..Q14 (one row each)
//   a row kind that is not in the store (land-*) is read as a failure or as clean         -> Q15, Q16
//   the snapshot has no row for a builder, or a wrong head, run, ready or wait            -> Q17
//   resume does not name lane, head and wait                                              -> Q18
//   ack writes outside the state folder, or an unknown row is accepted                    -> Q19, Q20
//   the CLI exits 0 with an exception, takes an unknown flag, or writes outside its folder-> Q21..Q24
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, 'seat-exceptions.mjs');
const mod = await import('./seat-exceptions.mjs');
const { exceptionsOf, snapshotOf, resumeText, renderText, plainView, STALL_MIN } = mod;

const MIN = 60_000;
const NOW = Date.parse('2026-11-29T04:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const ago = (min) => NOW - min * MIN;
const H40 = 'a'.repeat(40);
const SEAT_SID = '1dcd1fc7-0000-4000-8000-000000000001';
const BLD_SID = '74bbfc88-0000-4000-8000-000000000002';

/** A clean input: the seat holds re-program, one builder holds one lane, nothing is wrong. */
function base(over = {}) {
  return {
    nowMs: NOW,
    lanes: [
      { id: 're-program', owner_session_id: SEAT_SID, owner_name: 'RE program seat', state: 'active', note: 'seat note', updated_at: iso(ago(1)), branch: null },
      { id: 'card-a', owner_session_id: BLD_SID, owner_name: 'Coord standard', state: 'active', note: 'working on it', updated_at: iso(ago(2)), branch: 'coord/card-a' },
    ],
    rows: [{ name: '1-go-aaaaaaaa-1-x.json', row: { kind: 'go', lane: 'card-a', head: H40, result: 'PASS', facts: { sessionId: SEAT_SID }, writer: 'RE program seat #1dcd1fc7', at: iso(ago(30)) } }],
    runs: [], locks: [], openPrs: { rows: [], landed: { rows: [] } }, taps: { offers: [], unused: [] }, gateLines: [],
    ci: { state: 'ok', detail: '3 of 3 check runs success' }, freeGB: 9, audited: new Set(['1-go-aaaaaaaa-1-x.json']), readySeen: {}, isAlive: () => false,
    gatePath: 'C:/primary/.claudedocs/coordination/milestones/re-program.md',
    ...over,
  };
}
const kindsOf = (input) => exceptionsOf(input).exceptions.map((e) => e.kind);
const only = (input, kind) => {
  const r = exceptionsOf(input);
  assert.deepEqual(r.exceptions.map((e) => e.kind), [kind], JSON.stringify(r.exceptions));
  return r.exceptions[0];
};

test('Q1: a clean fixture prints the read count first and "no exceptions"', () => {
  const r = exceptionsOf(base());
  assert.deepEqual(r.exceptions, []);
  const lines = renderText(r).split('\n');
  assert.match(lines[0], /^read: 2 lane\(s\), 1 fact row\(s\)/);
  assert.ok(lines.includes('no exceptions'), lines.join('\n'));
});

test('Q2: the read line names every input with its count and the GATE log path it read', () => {
  const r = exceptionsOf(base({ gateLines: [{ timeMs: ago(60), kind: 'NOTE', to: 'all', head: '-', askMs: null }] }));
  const first = renderText(r).split('\n')[0];
  for (const part of ['1 GATE line(s)', 're-program.md', '0 run(s)', '0 lock(s)', '0 open PR(s)', '0 tap(s)']) assert.ok(first.includes(part), `${part} in: ${first}`);
});

test('Q3: a FAIL fact row is one fail-row exception, and a later PASS of the same lane and kind clears it', () => {
  const failRow = { name: '2-head-report-bbbbbbbb-1-x.json', row: { kind: 'head-report', lane: 'card-a', head: H40, result: 'FAIL', facts: {}, writer: 'x', at: iso(ago(20)) } };
  const e = only(base({ rows: [...base().rows, failRow], audited: new Set(['1-go-aaaaaaaa-1-x.json', failRow.name]) }), 'fail-row');
  assert.equal(e.key, failRow.name);
  const later = { name: '3-head-report-cccccccc-1-x.json', row: { ...failRow.row, result: 'PASS', at: iso(ago(5)) } };
  assert.deepEqual(kindsOf(base({ rows: [...base().rows, failRow, later], audited: new Set(['1-go-aaaaaaaa-1-x.json', failRow.name, later.name]) })), []);
});

test('Q4: READY with no land-precheck row for 5 minutes is one ready-no-precheck exception', () => {
  const pre = { name: '4-land-precheck-dddddddd-1-x.json', row: { kind: 'land-precheck', lane: 'other', head: 'b'.repeat(40), result: 'PASS', facts: {}, writer: 'x', at: iso(ago(60)) } };
  const input = base({
    rows: [...base().rows, pre], audited: new Set(['1-go-aaaaaaaa-1-x.json', pre.name]),
    openPrs: { rows: [{ pr: 7, headRef: 'coord/card-a', head: H40, ready: true }], landed: { rows: [] } },
    readySeen: { [`7:${H40.slice(0, 7)}`]: ago(STALL_MIN.readyNoPrecheck + 1) },
  });
  only(input, 'ready-no-precheck');
  assert.deepEqual(kindsOf({ ...input, readySeen: { [`7:${H40.slice(0, 7)}`]: ago(STALL_MIN.readyNoPrecheck - 1) } }), [], 'under 5 minutes is no exception');
});

test('Q5: a merge with no land-recheck row is one merge-no-recheck exception', () => {
  const rec = { name: '5-land-recheck-eeeeeeee-1-x.json', row: { kind: 'land-recheck', lane: 'other', head: 'c'.repeat(40), result: 'PASS', facts: { sha: 'c'.repeat(40) }, writer: 'x', at: iso(ago(90)) } };
  const input = base({
    rows: [...base().rows, rec], audited: new Set(['1-go-aaaaaaaa-1-x.json', rec.name]),
    openPrs: { rows: [], landed: { rows: [{ pr: 9, mergedAt: iso(ago(20)), sha: 'd'.repeat(40) }] } },
  });
  only(input, 'merge-no-recheck');
});

// Card seat-exceptions-recheck-join. post-land.mjs:539-542 writes head = the PR head and facts = { pr, mergeSha, builder, standsIn, failed }.
// It never writes facts.sha. The landed list holds the GitHub merge commit sha, which differs from the PR head.
const recheckRow = (name, head, facts, over = {}) => ({ name, row: { kind: 'land-recheck', lane: 'other', head, result: 'PASS', facts: { builder: true, standsIn: true, failed: [], ...facts }, writer: 'post-land recheck PR 9', at: iso(ago(5)), ...over } });
const landedInput = (rec, landedRow) => base({
  rows: [...base().rows, rec], audited: new Set(['1-go-aaaaaaaa-1-x.json', rec.name]),
  openPrs: { rows: [], landed: { rows: [landedRow] } },
});

test('Q5b: a builder recheck row (head = PR head, facts.mergeSha = the merge sha) clears the merge', () => {
  const rec = recheckRow('6-land-recheck-bbbbbbbb-1-x.json', 'b'.repeat(40), { pr: 9, mergeSha: 'd'.repeat(40) });
  assert.deepEqual(kindsOf(landedInput(rec, { pr: 9, mergedAt: iso(ago(20)), sha: 'd'.repeat(40) })), []);
});

test('Q5c: the PR number is a second key: a recheck row of PR 9 clears PR 9 when the landed list has no usable merge sha', () => {
  const rec = recheckRow('7-land-recheck-bbbbbbbb-1-x.json', 'b'.repeat(40), { pr: 9, mergeSha: 'f'.repeat(40) });
  assert.deepEqual(kindsOf(landedInput(rec, { pr: 9, mergedAt: iso(ago(20)), sha: null })), []);
});

test('Q5b2: the merge sha alone clears the merge when the row has no facts.pr', () => {
  const rec = recheckRow('6b-land-recheck-bbbbbbbb-1-x.json', 'b'.repeat(40), { mergeSha: 'd'.repeat(40) });
  assert.deepEqual(kindsOf(landedInput(rec, { pr: 9, mergedAt: iso(ago(20)), sha: 'd'.repeat(40) })), []);
});

test('Q5d: a recheck row of another PR with another merge sha does not clear PR 9', () => {
  const rec = recheckRow('8-land-recheck-eeeeeeee-1-x.json', 'e'.repeat(40), { pr: 10, mergeSha: '9'.repeat(40) });
  const e = only(landedInput(rec, { pr: 9, mergedAt: iso(ago(20)), sha: 'd'.repeat(40) }), 'merge-no-recheck');
  assert.equal(e.key, '9');
});

test('Q5e: a merge younger than 5 minutes with no row is not yet an exception', () => {
  const rec = recheckRow('9-land-recheck-eeeeeeee-1-x.json', 'e'.repeat(40), { pr: 10, mergeSha: '9'.repeat(40) });
  assert.deepEqual(kindsOf(landedInput(rec, { pr: 9, mergedAt: iso(ago(2)), sha: 'd'.repeat(40) })), []);
});

test('Q6: a START with no END for 25 minutes is one start-no-end exception; an END or a younger START is none', () => {
  const start = { ts: ago(STALL_MIN.startNoEnd + 1), event: 'start', pid: 111, head: 'aaaaaaaa' };
  const e = only(base({ runs: [start] }), 'start-no-end');
  assert.match(e.text, /aaaaaaaa/);
  assert.deepEqual(kindsOf(base({ runs: [start, { ts: ago(3), event: 'end', pid: 111, head: 'aaaaaaaa', result: 'PASS' }] })), []);
  assert.deepEqual(kindsOf(base({ runs: [{ ...start, ts: ago(STALL_MIN.startNoEnd - 1) }] })), []);
});

test('Q7: a live lock whose head no lane note names is one lock-note-disagree exception', () => {
  const lock = { kind: 'pre-pr', pid: 4242, head: 'f'.repeat(40), session: 'x', holder: 'x', startedAt: ago(8), expiresAt: NOW + 20 * MIN };
  const e = only(base({ locks: [lock], runs: [{ ts: ago(8), event: 'start', pid: 4242, head: 'ffffffff' }], isAlive: () => true }), 'lock-note-disagree');
  assert.match(e.text, /lock/);
});

test('Q8: a note that says PRE-PR START with no END, and no run or lock in the log, is one lock-note-disagree exception', () => {
  const lanes = base().lanes.map((l) => (l.id === 'card-a' ? { ...l, note: 'PRE-PR START sent 21:00 on head 9e19b938. WAITS ON: END of the run.', updated_at: iso(ago(12)) } : l));
  const e = only(base({ lanes }), 'lock-note-disagree');
  assert.match(e.text, /note/);
  const planned = base().lanes.map((l) => (l.id === 'card-a' ? { ...l, note: 'WAITS ON: CI. NEXT: PRE-PR START later.', updated_at: iso(ago(12)) } : l));
  assert.deepEqual(kindsOf(base({ lanes: planned })), [], 'a START after NEXT: is a plan');
});

test('Q9: main CI red, or a short check list, is one ci-red exception; "not checked" is a notChecked line, not an exception', () => {
  only(base({ ci: { state: 'red', detail: 'ccv3-checks failure' } }), 'ci-red');
  only(base({ ci: { state: 'short', detail: 'listed 90 of 95 check runs' } }), 'ci-red');
  const r = exceptionsOf(base({ ci: { state: 'not-checked', detail: 'gh failed' } }));
  assert.deepEqual(r.exceptions, []);
  assert.ok(r.notChecked.some((l) => /CI/.test(l)), r.notChecked.join('\n'));
});

test('Q10: free memory under 3 GB (the V7.3 floor since card run-lock-heavy-4) is one low-memory exception; 3 and 4.9 are none; unknown is not checked', () => {
  only(base({ freeGB: 2.9 }), 'low-memory');
  assert.deepEqual(kindsOf(base({ freeGB: 3 })), []);
  assert.deepEqual(kindsOf(base({ freeGB: 4.9 })), [], 'between 3 and 5 GB the lock grants, so no exception');
  assert.ok(exceptionsOf(base({ freeGB: null })).notChecked.some((l) => /memory/.test(l)));
});

test('Q11: a go row whose writer session is not the re-program holder is one go-writer-not-holder exception', () => {
  const bad = { name: '6-go-ffffffff-1-x.json', row: { kind: 'go', lane: 'card-a', head: 'e'.repeat(40), result: 'PASS', facts: { sessionId: 'other-sid' }, writer: 'Someone #other', at: iso(ago(10)) } };
  const e = only(base({ rows: [...base().rows, bad], audited: new Set(['1-go-aaaaaaaa-1-x.json', bad.name]) }), 'go-writer-not-holder');
  assert.equal(e.key, bad.name);
});

test('Q12: a row of a self-certified kind that is not acked is one unaudited-row exception; ack clears it', () => {
  const kept = { name: '7-go-kept-11111111-1-x.json', row: { kind: 'go-kept', lane: 'card-a', head: H40, result: 'PASS', facts: { via: 'v7.10' }, writer: 'seat-facts.mjs check-go', at: iso(ago(15)) } };
  const e = only(base({ rows: [...base().rows, kept] }), 'unaudited-row');
  assert.equal(e.key, kept.name);
  assert.deepEqual(kindsOf(base({ rows: [...base().rows, kept], audited: new Set(['1-go-aaaaaaaa-1-x.json', kept.name]) })), []);
});

test('Q13: a seat word with no builder event in the 10 minutes after it is one seat-word-no-event exception', () => {
  const word = { timeMs: ago(STALL_MIN.seatWord + 5), kind: 'LAND-WORD', to: 'Coord_standard', head: H40.slice(0, 8), askMs: null };
  const lanes = base().lanes.map((l) => (l.id === 'card-a' ? { ...l, updated_at: iso(ago(60)) } : l));
  only(base({ gateLines: [word], lanes }), 'seat-word-no-event');
  assert.deepEqual(kindsOf(base({ gateLines: [word], lanes: base().lanes })), [], 'a lane update after the word is a builder event');
  assert.deepEqual(kindsOf(base({ gateLines: [{ ...word, timeMs: ago(3) }], lanes })), [], 'under 10 minutes is none');
  assert.deepEqual(kindsOf(base({ gateLines: [{ ...word, kind: 'NOTE' }], lanes })), [], 'a NOTE word asks for no event');
});

test('Q14: a note that waited on the seat for 10 minutes is one note-waits-on-seat exception; a PARKED lane and a young note are none', () => {
  const mk = (note, min) => base().lanes.map((l) => (l.id === 'card-a' ? { ...l, note, updated_at: iso(ago(min)) } : l));
  only(base({ lanes: mk('WAITS ON: seat land word, then Dave. NEXT: land.', 12) }), 'note-waits-on-seat');
  assert.deepEqual(kindsOf(base({ lanes: mk('PARKED until 2026-11-30 -- WAITS ON: seat word', 12) })), []);
  assert.deepEqual(kindsOf(base({ lanes: mk('WAITS ON: seat land word', 4) })), []);
  assert.deepEqual(kindsOf(base({ lanes: mk('WAITS ON: CI on PR 9. NEXT: send the seat READY', 40) })), [], 'work for the seat is not a wait on the seat');
});

test('Q15: a tap open for more than 5 minutes is one tap-open exception', () => {
  const e = only(base({ taps: { offers: [{ session: 'sid', step: 'open-pr', pr: 7, head7: 'aaaaaaa', ageMin: 6 }], unused: [] } }), 'tap-open');
  assert.match(e.text, /open-pr/);
  assert.deepEqual(kindsOf(base({ taps: { offers: [{ session: 'sid', step: 'open-pr', pr: 7, head7: 'aaaaaaa', ageMin: 4 }], unused: [] } })), []);
});

test('Q16: with no land-precheck or land-recheck kind in the store, the READY and merge checks are "not checked", never clean and never a failure', () => {
  const r = exceptionsOf(base({
    openPrs: { rows: [{ pr: 7, headRef: 'x', head: H40, ready: true }], landed: { rows: [{ pr: 9, mergedAt: iso(ago(30)), sha: 'd'.repeat(40) }] } },
    readySeen: { [`7:${H40.slice(0, 7)}`]: ago(30) },
  }));
  assert.deepEqual(r.exceptions, []);
  assert.ok(r.notChecked.some((l) => /land-precheck/.test(l)), r.notChecked.join('\n'));
  assert.ok(r.notChecked.some((l) => /land-recheck/.test(l)), r.notChecked.join('\n'));
  assert.match(renderText(r), /land-tail has not landed/);
});

test('Q17: the snapshot has one row per builder (not the seat) with lane, label, head, last fact, open run, ready, wait and taps', () => {
  const input = base({
    runs: [{ ts: ago(4), event: 'start', pid: 5, head: 'aaaaaaaa' }],
    openPrs: { rows: [{ pr: 7, headRef: 'coord/card-a', head: H40, ready: true }], landed: { rows: [] } },
    taps: { offers: [{ session: 'sid', step: 'land', pr: 7, head7: 'aaaaaaa', ageMin: 2 }], unused: [] },
    lanes: base().lanes.map((l) => (l.id === 'card-a' ? { ...l, note: 'WAITS ON: seat word', updated_at: iso(ago(7)) } : l)),
  });
  const snap = snapshotOf(input);
  assert.equal(snap.builders.length, 1);
  const b = snap.builders[0];
  assert.equal(b.lane, 'card-a');
  assert.equal(b.label, 'Coord standard #74bbfc88');
  assert.equal(b.head, H40);
  assert.deepEqual({ kind: b.lastFact.kind, result: b.lastFact.result }, { kind: 'go', result: 'PASS' });
  assert.equal(b.openRun.head, 'aaaaaaaa');
  assert.equal(b.ready, true);
  assert.equal(b.waitsOnAgeMin, 7);
  assert.equal(b.taps, 1);
  assert.equal(snap.read.lanes, 2);
});

test('Q18: resume names each builder lane, head and wait, and the read count', () => {
  const input = base({ lanes: base().lanes.map((l) => (l.id === 'card-a' ? { ...l, note: 'WAITS ON: seat word', updated_at: iso(ago(7)) } : l)) });
  const text = resumeText(input);
  assert.match(text, /^read:/);
  assert.match(text, /card-a/);
  assert.match(text, /Coord standard #74bbfc88/);
  assert.match(text, /head aaaaaaa/);
  assert.match(text, /waits 7 min/);
});

test('Q25: a lane that the re-program holder also holds (a seat-held card) is not a builder row, and its note is no wait on the seat', () => {
  const lanes = [...base().lanes, { id: 'factory-eval', owner_session_id: SEAT_SID, owner_name: 'RE program seat', state: 'active', note: 'WAITS ON: seat word', updated_at: iso(ago(60)), branch: null }];
  const input = base({ lanes });
  assert.deepEqual(snapshotOf(input).builders.map((b) => b.lane), ['card-a']);
  assert.deepEqual(kindsOf(input), []);
  assert.doesNotMatch(resumeText(input), /factory-eval/);
});

// ---- CLI rows: the real script as a child process, every input a stub or a temp folder ----
// The facts store drops a row whose digest is wrong (seat-facts.mjs digestOf): the stub rows carry the real digest.
const canon = (v) => (Array.isArray(v) ? '[' + v.map(canon).join(',') + ']' : v && typeof v === 'object' ? '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}' : (JSON.stringify(v) ?? 'null'));
const storedRow = (row) => { const base = { schema: 1, files: [], script: 'seat-facts.mjs', ...row }; return { ...base, digest: createHash('sha256').update(canon(base)).digest('hex') }; };

function world(over = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'seat-exc-'));
  const mk = (name) => { const p = path.join(dir, name); mkdirSync(p, { recursive: true }); return p; };
  const w = { dir, view: mk('view'), facts: mk('facts'), locks: mk('locks'), other: mk('other') };
  const input = base(over.input ?? {});
  writeFileSync(path.join(dir, 'board.json'), JSON.stringify({ lanes: input.lanes }));
  writeFileSync(path.join(dir, 'open-prs.json'), JSON.stringify(input.openPrs));
  writeFileSync(path.join(dir, 'taps.json'), JSON.stringify(input.taps));
  writeFileSync(path.join(dir, 'ci.json'), JSON.stringify(input.ci));
  writeFileSync(path.join(dir, 'gate.md'), over.gate ?? 'GATE 2026-11-29T03:00:00Z kind=NOTE to=all head=- ask=-\n');
  for (const { name, row } of input.rows) writeFileSync(path.join(w.facts, name), JSON.stringify(storedRow(row)));
  writeFileSync(path.join(w.locks, 'runs.jsonl'), input.runs.map((r) => JSON.stringify(r)).join('\n'));
  w.env = {
    ...process.env, SEAT_QUEUE_ALLOW_ENV: '1', SEAT_FACTS_ALLOW_ENV: '1', SEAT_FACTS_DIR: w.facts, RUN_LOCK_DIR: w.locks, SEAT_VIEW_DIR: w.view,
    SEAT_QUEUE_BOARD: path.join(dir, 'board.json'), SEAT_QUEUE_OPEN_PRS: path.join(dir, 'open-prs.json'), SEAT_QUEUE_TAPS: path.join(dir, 'taps.json'),
    SEAT_QUEUE_CI: path.join(dir, 'ci.json'), SEAT_QUEUE_GATE_LOG: path.join(dir, 'gate.md'), SEAT_QUEUE_FREE_GB: String(input.freeGB), SEAT_QUEUE_NOW: iso(NOW),
  };
  return w;
}
const cli = (w, ...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env: w.env, windowsHide: true });
const listing = (dir) => readdirSync(dir, { recursive: true }).sort().join('|');

test('Q19: ack writes the audit file in the state folder only, and clears the unaudited-row exception', () => {
  const kept = { name: '7-go-kept-11111111-1-x.json', row: { kind: 'go-kept', lane: 'card-a', head: H40, result: 'PASS', facts: { via: 'v7.10' }, writer: 'seat-facts.mjs check-go', at: iso(ago(15)) } };
  const w = world({ input: { rows: [...base().rows, kept] } });
  const before = [listing(w.facts), listing(w.locks), listing(w.other)];
  const first = cli(w);
  assert.equal(first.status, 1, first.stdout + first.stderr);
  assert.match(first.stdout, /unaudited-row/);
  const ack = cli(w, 'ack', kept.name);
  assert.equal(ack.status, 0, ack.stdout + ack.stderr);
  assert.ok(existsSync(path.join(w.view, 'audited.json')));
  assert.equal(cli(w).status, 0);
  assert.deepEqual([listing(w.facts), listing(w.locks), listing(w.other)], before, 'no write outside the state folder');
});

test('Q20: ack of a row name that is not in the store is a usage error (exit 2) and writes nothing', () => {
  const w = world();
  const r = cli(w, 'ack', 'no-such-row.json');
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.equal(existsSync(path.join(w.view, 'audited.json')), false);
});

test('Q21: the CLI on a clean world exits 0, prints the read line first and "no exceptions"', () => {
  const r = cli(world());
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const lines = r.stdout.split('\n');
  assert.match(lines[0], /^read: /);
  assert.ok(lines.includes('no exceptions'), r.stdout);
});

test('Q22: the CLI with one exception exits 1 and prints it once', () => {
  const w = world({ input: { freeGB: 2.5 } });
  const r = cli(w);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal((r.stdout.match(/low-memory/g) ?? []).length, 1, r.stdout);
});

test('Q23: an unknown flag or command is a usage error (exit 2) and nothing runs', () => {
  const w = world();
  assert.equal(cli(w, '--bogus').status, 2);
  assert.equal(cli(w, 'nonsense').status, 2);
  assert.deepEqual(readdirSync(w.view), [], 'the state folder stays empty');
});

test('Q24: --json writes snapshot.json in the state folder with the read counts and one row per builder, and resume prints the block', () => {
  const w = world();
  const before = [listing(w.facts), listing(w.locks), listing(w.other)];
  const r = cli(w, '--json');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const snap = JSON.parse(readFileSync(path.join(w.view, 'snapshot.json'), 'utf8'));
  assert.equal(snap.builders.length, 1);
  assert.equal(snap.read.lanes, 2);
  assert.equal(JSON.parse(r.stdout).builders[0].lane, 'card-a');
  const res = cli(w, 'resume');
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /card-a/);
  assert.deepEqual([listing(w.facts), listing(w.locks), listing(w.other)], before, 'no write outside the state folder');
});

// Part 2a (card coord-seat-queue): a failed read must print "not checked", never a clean count.
test('Q26: an unread open-PR list is "not checked" and the read line says "open PRs not read", never "0 open PR(s)"', () => {
  for (const bad of [null, {}, []]) {
    const r = exceptionsOf(base({ openPrs: bad }));
    assert.deepEqual(r.exceptions, []);
    assert.ok(r.notChecked.some((l) => /open PRs not checked/.test(l)), JSON.stringify(bad) + r.notChecked.join('\n'));
    const first = renderText(r).split('\n')[0];
    assert.ok(first.includes('open PRs not read') && !first.includes('0 open PR(s)'), first);
  }
});

test('Q27: the CLI with a corrupt or a missing open-prs.json exits 0 and prints "not checked: open PRs not checked", not a clean count', () => {
  const corrupt = world();
  writeFileSync(corrupt.env.SEAT_QUEUE_OPEN_PRS, '{ not json');
  const missing = world();
  writeFileSync(missing.env.SEAT_QUEUE_OPEN_PRS + '.gone', '');
  const env = { ...missing.env, SEAT_QUEUE_OPEN_PRS: path.join(missing.dir, 'absent-open-prs.json') };
  for (const r of [cli(corrupt), spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8', env, windowsHide: true })]) {
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /not checked: open PRs not checked/);
    assert.match(r.stdout.split('\n')[0], /open PRs not read/);
  }
});

test('Q28: ciFrom never reports ok when the combined-status read failed; ok, red and short keep their old verdicts', () => {
  const { ciFrom } = mod;
  const head = 'c'.repeat(40);
  const runs = [['a', 'completed', 'success'], ['b', 'completed', 'skipped']];
  const good = { head, total: '2', runs, status: 'success', statusOk: true };
  assert.equal(ciFrom(good).state, 'ok');
  const failed = ciFrom({ ...good, statusOk: false, status: '' });
  assert.equal(failed.state, 'not-checked');
  assert.match(failed.detail, /combined status/);
  assert.equal(ciFrom({ ...good, status: 'failure' }).state, 'red');
  assert.equal(ciFrom({ ...good, runs: [['a', 'completed', 'failure']] }).state, 'short');
  assert.equal(ciFrom({ ...good, runs: [['a', 'completed', 'failure'], ['b', 'completed', 'success']] }).state, 'red');
  // red wins over a failed status read: a failing run is known whatever the status read did
  assert.equal(ciFrom({ ...good, runs: [['a', 'completed', 'failure'], ['b', 'completed', 'success']], statusOk: false, status: '' }).state, 'red');
});

test('Q29: a GATE log that was not read makes the seat-word check "not checked" and the read line says "GATE log not read", never "0 GATE line(s)"', () => {
  const word = { timeMs: ago(30), kind: 'GO', to: 'COORD_STANDARD', head: '-', askMs: null };
  const old = base({ gateLines: [word] });
  old.lanes = old.lanes.map((l) => (l.id === 'card-a' ? { ...l, owner_name: 'Coord standard', updated_at: iso(ago(60)) } : l));
  assert.deepEqual(kindsOf(old), ['seat-word-no-event'], 'the check fires when the log was read');
  const r = exceptionsOf({ ...old, gateLines: [], gateRead: false });
  assert.deepEqual(r.exceptions, []);
  assert.ok(r.notChecked.some((l) => /GATE log not checked/.test(l)), r.notChecked.join('\n'));
  const first = renderText(r).split('\n')[0];
  assert.ok(first.includes('GATE log not read') && !first.includes('0 GATE line(s)'), first);
});

test('Q30: the CLI with an absent or unreadable GATE log exits 0 and prints "not checked: GATE log not checked"', () => {
  const w = world();
  for (const gate of [path.join(w.dir, 'absent-gate.md'), w.dir]) {
    const r = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8', env: { ...w.env, SEAT_QUEUE_GATE_LOG: gate }, windowsHide: true });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /not checked: GATE log not checked/);
    assert.match(r.stdout.split('\n')[0], /GATE log not read/);
  }
});

test('Q31: an END that is older than a START of the same pid and head does not close it (a reused pid); a later END does', () => {
  const key = { pid: 111, head: 'aaaaaaaa' };
  const oldEnd = { ts: ago(120), event: 'end', ...key };
  const start = { ts: ago(STALL_MIN.startNoEnd + 5), event: 'start', ...key };
  assert.equal(only(base({ runs: [oldEnd, start] }), 'start-no-end').key, '111:aaaaaaaa');
  assert.deepEqual(kindsOf(base({ runs: [start, { ts: ago(2), event: 'end', ...key }] })), []);
  assert.deepEqual(kindsOf(base({ runs: [{ ts: start.ts, event: 'end', ...key }, start] })), [], 'an END at the same time closes it');
});

test('Q32: a tap store in the "not checked" state is "open taps not checked" and "taps not read", never "0 tap(s)"', () => {
  const r = exceptionsOf(base({ taps: { store: 'not checked', prs: 'ok', offers: [], unused: [] } }));
  assert.deepEqual(r.exceptions, []);
  assert.ok(r.notChecked.some((l) => /open taps not checked/.test(l)), r.notChecked.join('\n'));
  assert.ok(renderText(r).split('\n')[0].includes('taps not read'));
  const ok = exceptionsOf(base({ taps: { store: 'ok', prs: 'ok', offers: [], unused: [] } }));
  assert.ok(!ok.notChecked.some((l) => /open taps/.test(l)) && renderText(ok).split('\n')[0].includes('0 tap(s)'));
});

test('Q33: a tap on a branch before a PR exists (no pr, session = the branch or its worktree) counts for the builder that holds that branch, and for no other', () => {
  const lanes = [...base().lanes, { id: 'card-b', owner_session_id: '99999999-0000-4000-8000-000000000003', owner_name: 'Other builder', state: 'active', note: 'x', updated_at: iso(ago(2)), branch: 'coord/card-b' }];
  const mk = (session) => snapshotOf(base({ lanes, taps: { offers: [{ session, step: 'open', pr: null, head7: 'aaaaaaa', ageMin: 2 }], unused: [] } })).builders;
  const byBranch = mk('coord/card-a');
  assert.deepEqual(byBranch.map((b) => [b.lane, b.taps]), [['card-a', 1], ['card-b', 0]]);
  const byTree = mk('card-a');
  assert.deepEqual(byTree.map((b) => [b.lane, b.taps]), [['card-a', 1], ['card-b', 0]], 'a worktree folder named for the card');
  assert.deepEqual(mk('somebody-else').map((b) => b.taps), [0, 0]);
});

test('Q34: gate.lock and a .lock file with no kind or no pid are no run record; a real record (kind and pid) is one lock', () => {
  const w = world();
  writeFileSync(path.join(w.locks, 'gate.lock'), JSON.stringify({ pid: 4242, pidStart: 1, nonce: 'n' }));
  writeFileSync(path.join(w.locks, 'junk.lock'), JSON.stringify({ pid: 4243 }));
  writeFileSync(path.join(w.locks, 'junk2.lock'), JSON.stringify({ kind: 'pre-pr' }));
  assert.match(cli(w).stdout.split('\n')[0], /, 0 lock\(s\),/);
  writeFileSync(path.join(w.locks, 'real.lock'), JSON.stringify({ kind: 'pre-pr', pid: 4244, head: 'aaaaaaaa' }));
  assert.match(cli(w).stdout.split('\n')[0], /, 1 lock\(s\),/);
});

test('Q35: six acks at the same time all reach audited.json (the read-modify-write is serialized), and no lock file is left', async () => {
  const mkRow = (i) => ({ name: `${i}-head-report-${String(i).repeat(8)}-1-x.json`, row: { kind: 'head-report', lane: 'card-a', head: H40, result: 'PASS', facts: {}, writer: 'x', at: iso(ago(20 + i)) } });
  const rows = [1, 2, 3, 4, 5, 6].map(mkRow);
  const w = world({ input: { rows } });
  const { spawn } = await import('node:child_process');
  const errs = [];
  const runAck = (name) => new Promise((resolve) => {
    const c = spawn(process.execPath, [SCRIPT, 'ack', name], { env: w.env, windowsHide: true });
    let err = ""; c.stderr.on("data", (d) => { err += d; }); c.on("close", (code) => { errs.push(err); resolve(code); });
  });
  const codes = await Promise.all(rows.map((r) => runAck(r.name)));
  assert.deepEqual(codes, [0, 0, 0, 0, 0, 0], errs.join("|"));
  const names = JSON.parse(readFileSync(path.join(w.view, 'audited.json'), 'utf8')).names;
  assert.deepEqual(names, rows.map((r) => r.name).sort());
  assert.ok(!readdirSync(w.view).some((f) => f.endsWith('.lock') || f.endsWith('.tmp')), readdirSync(w.view).join('|'));
});

test('Q36: a seat word to the builder that is newer than its note clears note-waits-on-seat; an older word, a word to another builder and an unread GATE log do not', () => {
  const lanes = base().lanes.map((l) => (l.id === 'card-a' ? { ...l, owner_name: 'Coord standard', note: 'WAITS ON: seat land word. NEXT: land.', updated_at: iso(ago(40)) } : l));
  const word = (to, min, kind = 'LAND-WORD') => ({ timeMs: ago(min), kind, to, head: '-', askMs: null });
  only(base({ lanes }), 'note-waits-on-seat');
  assert.deepEqual(kindsOf(base({ lanes, gateLines: [word('COORD_STANDARD', 5)] })), [], 'a seat word 5 min ago, note 40 min ago');
  assert.deepEqual(kindsOf(base({ lanes, gateLines: [word('COORD_STANDARD', 20)] })), ['seat-word-no-event'], 'the wait is answered; the builder is now the silent one');
  only(base({ lanes, gateLines: [word('COORD_STANDARD', 50)] }), 'note-waits-on-seat');
  only(base({ lanes, gateLines: [word('AGENTIC_OS_BUILDER', 20)] }), 'note-waits-on-seat');
  only(base({ lanes, gateLines: [word('COORD_STANDARD', 20)], gateRead: false }), 'note-waits-on-seat');
  only(base({ lanes, gateLines: [{ ...word('COORD_STANDARD', 20), kind: 'NOTE' }] }), 'note-waits-on-seat');
});

test('Q37: a green main CI prints one "checked: main CI ok" line with the sha, so silence never means unknown; a red or unread CI prints no ok line', () => {
  const ok = renderText(exceptionsOf(base({ ci: { state: 'ok', detail: '3 check run(s) on abcdef12, none failing' } })));
  assert.equal(ok.split('\n').filter((l) => /^checked: main CI ok/.test(l)).length, 1, ok);
  assert.match(ok, /checked: main CI ok: 3 check run\(s\) on abcdef12/);
  for (const ci of [{ state: 'red', detail: 'x on abcdef12' }, { state: 'short', detail: 'y' }, { state: 'not-checked', detail: 'z' }, null]) {
    assert.ok(!/checked: main CI ok/.test(renderText(exceptionsOf(base({ ci })))), JSON.stringify(ci));
  }
});

test('Q38: gate.lock is no run record even when it carries a kind and a pid', () => {
  const w = world();
  writeFileSync(path.join(w.locks, 'gate.lock'), JSON.stringify({ kind: 'pre-pr', pid: 4242, head: 'aaaaaaaa' }));
  assert.match(cli(w).stdout.split('\n')[0], /, 0 lock\(s\),/);
});

test('Q39: ack waits for a fresh audited.lock and gives up with exit 2 and no write; a stale audited.lock is removed and the ack goes through', async () => {
  const { utimesSync } = await import('node:fs');
  const rows = [{ name: '1-head-report-11111111-1-x.json', row: { kind: 'head-report', lane: 'card-a', head: H40, result: 'PASS', facts: {}, writer: 'x', at: iso(ago(20)) } }];
  const w = world({ input: { rows } });
  const env = { ...w.env, SEAT_QUEUE_ACK_WAIT_MS: '300' };
  const lock = path.join(w.view, 'audited.lock');
  writeFileSync(lock, '1');
  const blocked = spawnSync(process.execPath, [SCRIPT, 'ack', rows[0].name], { encoding: 'utf8', env, windowsHide: true });
  assert.equal(blocked.status, 2, blocked.stdout + blocked.stderr);
  assert.match(blocked.stderr, /locked/);
  assert.ok(!existsSync(path.join(w.view, 'audited.json')), 'no write while the lock is held');
  const old = new Date(Date.now() - 120_000);
  utimesSync(lock, old, old);
  const freed = spawnSync(process.execPath, [SCRIPT, 'ack', rows[0].name], { encoding: 'utf8', env, windowsHide: true });
  assert.equal(freed.status, 0, freed.stdout + freed.stderr);
  assert.deepEqual(JSON.parse(readFileSync(path.join(w.view, 'audited.json'), 'utf8')).names, [rows[0].name]);
  assert.ok(!existsSync(lock));
});

// Part 2b (card coord-seat-queue). CLI run 1 of PR 813, finding (b): one tap must never count for two builders.
test('Q40: a tap with no PR counts for one builder only; an ambiguous name (two builders share the folder name) counts for none, an exact branch match wins', () => {
  const mkLane = (id, sid, branch) => ({ id, owner_session_id: sid, owner_name: id, state: 'active', note: 'x', updated_at: iso(ago(2)), branch });
  const lanes = [...base().lanes.filter((l) => l.id === 're-program'),
    mkLane('card-a', '11111111-0000-4000-8000-000000000001', 'coord/card-a'),
    mkLane('card-b', '22222222-0000-4000-8000-000000000002', 'other/card-a')];
  const taps = (session) => ({ offers: [{ session, step: 'open', pr: null, head7: 'aaaaaaa', ageMin: 2 }], unused: [] });
  const counts = (session) => snapshotOf(base({ lanes, taps: taps(session) })).builders.map((b) => [b.lane, b.taps]);
  assert.deepEqual(counts('card-a'), [['card-a', 0], ['card-b', 0]], 'both trees are named card-a: ambiguous');
  assert.deepEqual(counts('coord/card-a'), [['card-a', 1], ['card-b', 0]], 'the exact branch wins');
  assert.deepEqual(counts('other/card-a'), [['card-a', 0], ['card-b', 1]]);
  assert.deepEqual(counts('card-b'), [['card-a', 0], ['card-b', 1]], 'the lane id names one builder');
  const total = (session) => counts(session).reduce((n, [, t]) => n + t, 0);
  for (const s of ['card-a', 'coord/card-a', 'other/card-a', 'card-b', 'nobody']) assert.ok(total(s) <= 1, `${s} counted ${total(s)} times`);
});

// CLI run 1 of PR 813, finding (a): stale-lock recovery must never delete a replacement lock.
test('Q41: taking over a stale lock removes only the stale one that was seen; a replacement lock stays, and a release removes only its own token', async () => {
  const { utimesSync, mkdtempSync: mk } = await import('node:fs');
  const { lockTakeOverStale, lockRelease } = mod;
  assert.equal(typeof lockTakeOverStale, 'function');
  assert.equal(typeof lockRelease, 'function');
  const dir = mk(path.join(tmpdir(), 'seat-lock-'));
  const lock = path.join(dir, 'audited.lock');
  const age = () => { const old = new Date(Date.now() - 120_000); utimesSync(lock, old, old); };
  const left = () => readdirSync(dir).filter((f) => f !== 'audited.lock');
  // the lock is the stale one that was seen: removed
  writeFileSync(lock, 'T1'); age();
  assert.equal(lockTakeOverStale(lock, { text: 'T1' }), true);
  assert.ok(!existsSync(lock));
  assert.deepEqual(left(), []);
  // another process replaced it after the stale check: it stays, untouched
  writeFileSync(lock, 'T2');
  assert.equal(lockTakeOverStale(lock, { text: 'T1' }), false);
  assert.equal(readFileSync(lock, 'utf8'), 'T2');
  assert.deepEqual(left(), [], 'no stale-named leftover');
  // a lock that is gone is not an error
  lockRelease(lock, 'T2');
  assert.ok(!existsSync(lock));
  assert.equal(lockTakeOverStale(lock, { text: 'T1' }), false);
  // a release removes only its own token
  writeFileSync(lock, 'T3');
  lockRelease(lock, 'T2');
  assert.equal(readFileSync(lock, 'utf8'), 'T3');
  lockRelease(lock, 'T3');
  assert.ok(!existsSync(lock));
});

// Part 2b: stats --since. Seeded words with exact waits (the clock of every row is UTC: the offset seam is 0).
const T = (hhmm) => `2026-11-29T${hhmm}:00Z`;
const GATE_SEED = [
  `GATE ${T('03:30')} kind=GO to=Coord_hooks head=-  ask=${T('03:15')}`.replace('head=-  ask', 'head=- ask'),
  `GATE ${T('03:50')} kind=LAND-WORD to=Coord_hooks head=- ask=${T('03:46')}`,
  `GATE ${T('02:10')} kind=GO to=Agentic_OS_builder head=- ask=${T('01:50')}`,
  `GATE ${T('03:20')} kind=NOTE to=all head=- ask=-`,
  `GATE ${T('01:00')} kind=GO to=Coord_hooks head=- ask=${T('00:40')}`,
].join('\n') + '\n';

test('Q42: statsOf returns the seeded ask-to-word waits exactly, per kind, per builder and per hour; a no-ask word and an ask after the word are no wait; words outside the window are out', async () => {
  const { statsOf } = mod;
  assert.equal(typeof statsOf, 'function');
  const gate = await import('./gate-lines.mjs');
  const parsed = gate.readGateLines(GATE_SEED);
  assert.equal(parsed.bad.length, 0);
  // the parser refuses an ask later than the word (a bad line), so that case is fed by hand: statsOf must not trust it
  const lines = [...parsed.lines, { timeMs: Date.parse(T('03:40')), kind: 'RULING', to: 'Coord_hooks', head: '-', askMs: Date.parse(T('03:55')) }];
  const s = statsOf({ lines, nowMs: NOW, sinceMs: NOW - 2 * 60 * MIN, tzOffsetMin: 0, gatePath: 'G' });
  assert.deepEqual(s.read, { lines: 6, inWindow: 5, withWait: 3, askAfterWord: 1, noAsk: 1, gatePath: 'G', sinceMs: NOW - 120 * MIN });
  assert.deepEqual(s.byKind, [
    { key: 'GO', n: 2, totalMin: 35, meanMin: 17.5, maxMin: 20 },
    { key: 'LAND-WORD', n: 1, totalMin: 4, meanMin: 4, maxMin: 4 },
  ]);
  assert.deepEqual(s.byBuilder, [
    { key: 'Agentic_OS_builder', n: 1, totalMin: 20, meanMin: 20, maxMin: 20 },
    { key: 'Coord_hooks', n: 2, totalMin: 19, meanMin: 9.5, maxMin: 15 },
  ]);
  assert.deepEqual(s.byHour, [
    { key: '2026-11-29 02:00', n: 1, totalMin: 20, meanMin: 20, maxMin: 20 },
    { key: '2026-11-29 03:00', n: 2, totalMin: 19, meanMin: 9.5, maxMin: 15 },
  ]);
  const shifted = statsOf({ lines, nowMs: NOW, sinceMs: NOW - 120 * MIN, tzOffsetMin: -360, gatePath: 'G' });
  assert.deepEqual(shifted.byHour.map((h) => h.key), ['2026-11-28 20:00', '2026-11-28 21:00'], 'the hour is in the offset given');
});

test('Q43: the CLI stats prints the read count first, then the seeded waits; --json has the same numbers; nothing is written', () => {
  const w = world({ gate: GATE_SEED });
  w.env.SEAT_QUEUE_TZ_OFFSET_MIN = '0';
  const before = [listing(w.view), listing(w.facts), listing(w.locks)];
  const r = cli(w, 'stats', '--since', '2h');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const out = r.stdout.split('\n');
  assert.match(out[0], /^stats: 5 GATE line\(s\) read from .*gate\.md, 4 in the window, 3 with a wait/);
  assert.ok(out.includes('by kind: GO n=2 total=35 mean=17.5 max=20'), r.stdout);
  assert.ok(out.includes('by kind: LAND-WORD n=1 total=4 mean=4 max=4'), r.stdout);
  assert.ok(out.includes('by builder: Coord_hooks n=2 total=19 mean=9.5 max=15'), r.stdout);
  assert.ok(out.includes('by hour: 2026-11-29 03:00 n=2 total=19 mean=9.5 max=15'), r.stdout);
  const j = JSON.parse(cli(w, 'stats', '--since', '2h', '--json').stdout);
  assert.equal(j.byKind[0].totalMin, 35);
  assert.equal(j.read.inWindow, 4);
  assert.equal(j.bad, 0);
  assert.deepEqual([listing(w.view), listing(w.facts), listing(w.locks)], before, 'stats writes nothing');
});

test('Q44: stats with a missing or unreadable log, or no word in the window, is "not checked" (exit 3), never "0 waits"; a bad --since or flag is exit 2', () => {
  const w = world({ gate: GATE_SEED });
  w.env.SEAT_QUEUE_TZ_OFFSET_MIN = '0';
  for (const gate of [path.join(w.dir, 'absent.md'), w.dir]) {
    const r = spawnSync(process.execPath, [SCRIPT, 'stats', '--since', '2h'], { encoding: 'utf8', env: { ...w.env, SEAT_QUEUE_GATE_LOG: gate }, windowsHide: true });
    assert.equal(r.status, 3, r.stdout + r.stderr);
    assert.match(r.stdout, /not checked: GATE log/);
    assert.ok(!/0 waits/.test(r.stdout));
  }
  const empty = cli(w, 'stats', '--since', '5m');
  assert.equal(empty.status, 3, empty.stdout + empty.stderr);
  assert.match(empty.stdout, /not checked: no GATE line in the window/);
  assert.equal(cli(w, 'stats', '--since', 'soon').status, 2);
  assert.equal(cli(w, 'stats', '--bogus').status, 2);
  assert.equal(cli(w, 'stats', '--since').status, 2);
});

// Part 2b: --watch. One line per NEW exception; a key repeats only after 60 minutes; a failed read never goes quiet.
test('Q45: watchTick prints one line per new exception key, repeats a key only after 60 minutes, prints a second lane of the same kind at once, and does not repeat a key that cleared and came back inside the hour', () => {
  const { watchTick, WATCH_REPEAT_MIN } = mod;
  assert.equal(WATCH_REPEAT_MIN, 60);
  const ex = (kind, key) => ({ kind, key, text: `${kind} of ${key}` });
  const run = (sent, nowMin, exceptions, notChecked = []) => watchTick({ exceptions, notChecked }, sent, NOW + nowMin * MIN, WATCH_REPEAT_MIN * MIN);
  let r = run({}, 0, [ex('note-waits-on-seat', 'card-a')]);
  assert.deepEqual(r.lines, ['WATCH note-waits-on-seat card-a: note-waits-on-seat of card-a']);
  r = run(r.sent, 30, [ex('note-waits-on-seat', 'card-a')]);
  assert.deepEqual(r.lines, [], 'the same key 30 minutes later');
  r = run(r.sent, 31, [ex('note-waits-on-seat', 'card-a'), ex('note-waits-on-seat', 'card-b')]);
  assert.deepEqual(r.lines, ['WATCH note-waits-on-seat card-b: note-waits-on-seat of card-b'], 'a second lane of the same kind prints at once');
  r = run(r.sent, 40, []);
  assert.deepEqual(r.lines, [], 'a clean tick prints nothing');
  r = run(r.sent, 45, [ex('note-waits-on-seat', 'card-a')]);
  assert.deepEqual(r.lines, [], 'cleared and back inside the hour: no repeat');
  r = run(r.sent, 60, [ex('note-waits-on-seat', 'card-a')]);
  assert.equal(r.lines.length, 1, 'a full 60 minutes after the first print');
  const old = run({ 'x|y': NOW - 2 * 60 * MIN }, 0, []);
  assert.deepEqual(old.sent, {}, 'a record older than 60 minutes is dropped');
});

test('Q46: a read that fails never goes quiet: not-checked lines print once per 60 minutes, the always-on seat-DM line is skipped, and a log that turns unreadable mid-watch prints "WATCH not-checked"', async () => {
  const { watchTick, watchLoop, WATCH_REPEAT_MIN } = mod;
  const perm = { exceptions: [], notChecked: ['seat DMs not read: no read-only verb gives the seat\'s sent DMs (GATE lines only)'] };
  assert.deepEqual(watchTick(perm, {}, NOW, WATCH_REPEAT_MIN * MIN).lines, [], 'the permanent line is no news');
  const lines = [];
  const clean = base();
  const loads = [
    () => ({ ...clean }),                                                   // tick 0: clean, log read
    () => ({ ...clean, gateLines: [], gateRead: false }),                   // tick 1: the seat log turned unreadable
    () => ({ ...clean, gateLines: [], gateRead: false }),                   // tick 2: still unreadable, 10 minutes later
    () => { throw new Error('the board could not be read'); },              // tick 3: the whole read fails
  ];
  let sent = {};
  await watchLoop({
    load: async (tick) => loads[tick](), nowOf: (tick) => NOW + tick * 10 * MIN, emit: (l) => lines.push(l), maxTicks: 4, intervalMs: 0,
    readState: () => sent, writeState: (s) => { sent = s; },
  });
  assert.equal(lines.length, 2, lines.join('\n'));
  assert.match(lines[0], /^WATCH not-checked GATE log not checked/);
  assert.match(lines[1], /^WATCH not-checked read failed: the board could not be read/);
});

test('Q47: the CLI --watch prints one line for one exception over ticks 25 minutes apart (two prints in 75 minutes), nothing on a clean world, writes only inside its state folder and leaves no lock', () => {
  const run = (w, extra = []) => spawnSync(process.execPath, [SCRIPT, '--watch', '--interval', '0.01', '--max-ticks', '4', ...extra], { encoding: 'utf8', env: { ...w.env, SEAT_QUEUE_NOW_STEP_MIN: '25' }, windowsHide: true });
  const bad = world({ input: { freeGB: 2.5 } });
  const others = [listing(bad.facts), listing(bad.locks), listing(bad.other)];
  const r = run(bad);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const out = r.stdout.split('\n').filter(Boolean);
  assert.equal(out.length, 2, r.stdout);
  assert.ok(out.every((l) => /^WATCH low-memory /.test(l)), r.stdout);
  assert.ok(existsSync(path.join(bad.view, 'watch-state.json')));
  assert.ok(!readdirSync(bad.view).some((f) => f.endsWith('.lock') || f.endsWith('.tmp')), readdirSync(bad.view).join('|'));
  assert.deepEqual([listing(bad.facts), listing(bad.locks), listing(bad.other)], others, 'no write outside the state folder');
  const quiet = run(world());
  assert.equal(quiet.status, 0, quiet.stdout + quiet.stderr);
  assert.equal(quiet.stdout.trim(), '', 'a clean world prints nothing');
});

test('Q48: a second --watch while watch.lock is fresh is refused (exit 2); a stale watch.lock is taken over; a bad --interval or --max-ticks is exit 2', async () => {
  const { utimesSync } = await import('node:fs');
  const w = world();
  const lock = path.join(w.view, 'watch.lock');
  const go = (...a) => spawnSync(process.execPath, [SCRIPT, '--watch', '--max-ticks', '1', '--interval', '0.01', ...a], { encoding: 'utf8', env: w.env, windowsHide: true });
  writeFileSync(lock, 'someone-else');
  const refused = go();
  assert.equal(refused.status, 2, refused.stdout + refused.stderr);
  assert.match(refused.stderr, /locked/);
  assert.equal(readFileSync(lock, 'utf8'), 'someone-else', 'the other watch keeps its lock');
  const old = new Date(Date.now() - 10 * 60_000);
  utimesSync(lock, old, old);
  assert.equal(go().status, 0);
  assert.ok(!existsSync(lock));
  for (const bad of [['--interval', '0'], ['--interval', 'x'], ['--max-ticks', '0'], ['--max-ticks', 'x']]) {
    assert.equal(spawnSync(process.execPath, [SCRIPT, '--watch', ...bad], { encoding: 'utf8', env: w.env, windowsHide: true }).status, 2, bad.join(' '));
  }
  assert.equal(spawnSync(process.execPath, [SCRIPT, '--interval', '5'], { encoding: 'utf8', env: w.env, windowsHide: true }).status, 2, '--interval needs --watch');
});

test('Q49: the watch reads CI on the first tick and then once per 5 minutes; between reads the last CI result is carried (a red CI stays seen, a carried ok stays ok)', async () => {
  const { watchLoop, WATCH_CI_EVERY_MIN } = mod;
  assert.equal(WATCH_CI_EVERY_MIN, 5);
  const reads = [];
  const seen = [];
  let sent = {};
  await watchLoop({
    load: async (tick, { readCi }) => {
      if (readCi) reads.push(tick * 2);
      return { ...base(), ci: readCi ? { state: 'red', detail: `read at tick ${tick}` } : undefined };
    },
    nowOf: (tick) => NOW + tick * 2 * MIN, emit: (l) => seen.push(l), maxTicks: 6, intervalMs: 0,
    readState: () => sent, writeState: (s) => { sent = s; },
  });
  assert.deepEqual(reads, [0, 6], 'minutes at which CI was read: tick 0, then the first tick 5 or more minutes later');
  assert.equal(seen.filter((l) => /^WATCH ci-red /.test(l)).length, 1, 'a carried red CI is the same key: one line');
});

test('Q50: the watch carries the READY first-seen time into later ticks: a PR READY at tick 0 with no land-precheck row prints ready-no-precheck once, at the first tick 5 or more minutes later, and a failed read in between keeps that state', async () => {
  const { watchLoop } = mod;
  const pre = { name: '4-land-precheck-dddddddd-1-x.json', row: { kind: 'land-precheck', lane: 'other', head: 'b'.repeat(40), result: 'PASS', facts: {}, writer: 'x', at: iso(ago(60)) } };
  // every load reads an empty first-seen map, as the screen does when ready-seen.json has nothing: the loop alone must remember it
  const ok = () => base({
    rows: [...base().rows, pre], audited: new Set(['1-go-aaaaaaaa-1-x.json', pre.name]),
    openPrs: { rows: [{ pr: 7, headRef: 'coord/card-a', head: H40, ready: true }], landed: { rows: [] } },
    readySeen: {},
  });
  const loads = [ok, () => { throw new Error('the board could not be read'); }, ok, ok];
  const lines = [];
  let sent = {};
  await watchLoop({
    load: async (tick) => loads[tick](), nowOf: (tick) => NOW + tick * 3 * MIN, emit: (l) => lines.push(l), maxTicks: 4, intervalMs: 0,
    readState: () => sent, writeState: (s) => { sent = s; },
  });
  const ready = lines.filter((l) => /^WATCH ready-no-precheck /.test(l));
  assert.equal(ready.length, 1, `one ready line over 4 ticks:\n${lines.join('\n')}`);
  assert.match(ready[0], /READY for [5-9] min/, 'the age counts from tick 0, not from the tick that printed it');
});

test('Q51: an open-prs list that cannot be read keeps the last READY first-seen times (it says nothing about READY), and a list that is read drops a PR that is no longer READY', () => {
  const key = `7:${H40.slice(0, 7)}`;
  const kept = exceptionsOf(base({ openPrs: null, readySeen: { [key]: ago(9) } }));
  assert.deepEqual(kept.readySeen, { [key]: ago(9) });
  const dropped = exceptionsOf(base({ openPrs: { rows: [{ pr: 7, headRef: 'coord/card-a', head: H40, ready: false }], landed: { rows: [] } }, readySeen: { [key]: ago(9) } }));
  assert.deepEqual(dropped.readySeen, {});
});

test('Q52: resume is a block for a new seat: each builder line has the last fact, the open run, READY and the taps; then the open PRs, the exceptions (or "exceptions: none"), what was not checked, and the checked CI line', () => {
  const pre = { name: '4-land-precheck-dddddddd-1-x.json', row: { kind: 'land-precheck', lane: 'other', head: 'b'.repeat(40), result: 'PASS', facts: {}, writer: 'x', at: iso(ago(60)) } };
  const input = base({
    rows: [...base().rows, pre], audited: new Set(['1-go-aaaaaaaa-1-x.json', pre.name]),
    openPrs: { rows: [{ pr: 7, headRef: 'coord/card-a', head: H40, ready: true, lastTap: { step: 'land' } }], landed: { rows: [] } },
    readySeen: { [`7:${H40.slice(0, 7)}`]: ago(STALL_MIN.readyNoPrecheck + 1) },
  });
  const text = resumeText(input);
  const lines = text.split('\n');
  const builder = lines.find((l) => l.startsWith('card-a |'));
  assert.match(builder, /last go PASS/);
  assert.match(builder, /no open run/);
  assert.match(builder, /READY/);
  assert.match(builder, /0 tap\(s\)/);
  assert.ok(lines.some((l) => /^open PRs: /.test(l) && /PR 7 coord\/card-a head aaaaaaa READY/.test(l) && /tap on record/.test(l)), text);
  assert.ok(lines.some((l) => /^exceptions: 1$/.test(l)), text);
  assert.ok(lines.some((l) => /^ {2}ready-no-precheck /.test(l)), text);
  assert.ok(lines.some((l) => /^checked: main CI ok/.test(l)), text);
  const clean = resumeText(base()).split('\n');
  assert.ok(clean.includes('exceptions: none'), clean.join('\n'));
  assert.ok(clean.includes('open PRs: none'), clean.join('\n'));
  const unread = resumeText(base({ openPrs: null })).split('\n');
  assert.ok(unread.includes('open PRs: not read'), unread.join('\n'));
  assert.ok(unread.some((l) => /^not checked: open PRs not checked/.test(l)), unread.join('\n'));
});

test('Q53: the resume builder line shows an open run of its head with its age, and "no open run" once an END closes it', () => {
  const open = base({ runs: [{ ts: ago(12), event: 'start', pid: 111, head: 'aaaaaaaa' }] });
  const line = (input) => resumeText(input).split('\n').find((l) => l.startsWith('card-a |'));
  assert.match(line(open), /run open 12 min/);
  const closed = base({ runs: [{ ts: ago(12), event: 'start', pid: 111, head: 'aaaaaaaa' }, { ts: ago(3), event: 'end', pid: 111, head: 'aaaaaaaa', result: 'PASS' }] });
  assert.match(line(closed), /no open run/);
});

// Card seat-resume-plain-view: three buckets (Needs Dave, In flight, Stuck over N h) and one blurb line per open PR. Read only, no exception rule changes.
const OLD = iso(ago(5 * 60));
const lane = (id, over = {}) => ({ id, title: `Title of ${id}`, owner_session_id: BLD_SID, owner_name: 'Coord standard', state: 'active', note: 'working', updated_at: iso(ago(2)), lease_expires_at: iso(NOW + 60 * MIN), branch: `card/${id}`, ...over });
const pr = (n, id, over = {}) => ({ pr: n, headRef: `card/${id}`, head: H40, draft: false, ready: true, lastTap: null, ...over });
const viewInput = (lanes, prs) => base({ lanes: [base().lanes[0], ...lanes], openPrs: { rows: prs, landed: { rows: [] } } });
const where = (view, text) => Object.entries(view.buckets).filter(([, lines]) => lines.some((l) => l.includes(text))).map(([k]) => k);

test('Q26: the view lists every open PR once, one line each, and its PR count equals the open-PR count', () => {
  const ids = ['a1', 'b2', 'c3', 'd4'];
  const view = plainView(viewInput(ids.map((id) => lane(id)), [pr(11, 'a1'), pr(12, 'b2', { draft: true, ready: false }), pr(13, 'c3', { ready: false }), pr(14, 'd4', { lastTap: { step: 'land', headMatches: true } })]));
  assert.equal(view.openPrs, 4);
  assert.equal(view.prsListed, 4);
  const lines = Object.values(view.buckets).flat();
  for (const n of [11, 12, 13, 14]) assert.equal(lines.filter((l) => l.startsWith(`PR ${n}:`)).length, 1, `PR ${n}`);
});

test('Q27: a READY PR with no Land tap and a draft need Dave; a tapped or unready PR is in flight; a quiet unready one is stuck', () => {
  const lanes = [lane('a1'), lane('b2'), lane('c3'), lane('d4', { updated_at: OLD }), lane('e5')];
  const view = plainView(viewInput(lanes, [pr(11, 'a1'), pr(12, 'b2', { draft: true, ready: false }), pr(13, 'c3', { ready: false }), pr(14, 'd4', { ready: false }), pr(15, 'e5', { lastTap: { step: 'land', headMatches: true } })]));
  assert.deepEqual(where(view, 'PR 11:'), ['needsDave']);
  assert.deepEqual(where(view, 'PR 12:'), ['needsDave']);
  assert.deepEqual(where(view, 'PR 13:'), ['inFlight']);
  assert.deepEqual(where(view, 'PR 14:'), ['stuck']);
  assert.deepEqual(where(view, 'PR 15:'), ['inFlight']);
  const stale = plainView(viewInput([lane('a1')], [pr(11, 'a1', { lastTap: { step: 'land', headMatches: false } })]));
  assert.deepEqual(where(stale, 'PR 11:'), ['needsDave'], 'a Land tap for an older head is no tap');
});

test('Q28: a card with no PR is listed once: waiting on Dave, stuck when quiet past the limit, never stuck while parked', () => {
  const lanes = [lane('w1', { note: 'WAITS ON: Dave tap for the card' }), lane('s1', { updated_at: OLD }), lane('p1', { updated_at: OLD, lease_expires_at: iso(NOW + 5 * 60 * MIN) }), lane('f1')];
  const view = plainView(viewInput(lanes, []));
  assert.deepEqual(where(view, 'card w1:'), ['needsDave']);
  assert.deepEqual(where(view, 'card s1:'), ['stuck']);
  assert.deepEqual(where(view, 'card p1:'), ['inFlight']);
  assert.deepEqual(where(view, 'card f1:'), ['inFlight']);
});

test('Q29: the blurb is the card title on one line, and a PR with no card names its branch', () => {
  const view = plainView(viewInput([lane('a1', { title: 'Two\nlines here' })], [pr(11, 'a1'), pr(12, 'zz-none')]));
  const lines = Object.values(view.buckets).flat();
  assert.ok(lines.some((l) => l.startsWith('PR 11: Two lines here (')), lines.join('\n'));
  assert.ok(lines.some((l) => l.startsWith('PR 12: card/zz-none (no card) (')), lines.join('\n'));
});

test('Q30: resume prints the view after the read line, and an unread PR list is said, not counted as zero', () => {
  const text = resumeText(viewInput([lane('a1')], [pr(11, 'a1')])).split('\n');
  assert.match(text[0], /^read:/);
  assert.match(text[1], /^plain view/);
  assert.ok(text.some((l) => l === 'open PRs in this view: 1 of 1'), text.join('\n'));
  const unread = resumeText(base({ openPrs: null }));
  assert.match(unread, /open PRs in this view: not read/);
});

// ---------- card seat-approval-checks, check 2 and the two faults of rules 10 and 11 ----------
const noted = (note, over = {}) => {
  const lanes = base().lanes;
  lanes[1] = { ...lanes[1], note, updated_at: iso(ago(12)), lease_expires_at: iso(NOW + 60 * MIN), ...over };
  return lanes;
};
const ask = (over = {}) => mod.askBlockers({ nowMs: NOW, sessionId: SEAT_SID, lanes: noted('WAITS ON: seat MERGE NOW. NEXT: merge.'), question: 'Which band for the new card?', ...over });
const waitsFor = (note, over) => kindsOf(base({ lanes: noted(note, over) })).includes('note-waits-on-seat');

test('W1: the slot and merge wordings are a wait on the seat', () => {
  for (const w of ['seat MERGE NOW', 'seat slot word', 'the HOOK BUILD slot word', 'seat pre-pr slot word']) {
    assert.equal(waitsFor(`WAITS ON: ${w}. NEXT: go.`), true, w);
  }
});

test('W2: a clause that starts with nothing or none is no wait', () => {
  for (const n of ['WAITS ON: nothing for the plan; a seat ruling before any hook. NEXT: plan.', 'WAITS ON: none, the seat word came. NEXT: run.']) {
    assert.equal(waitsFor(n), false, n);
  }
});

test('W3: the seat as a place or a source is no wait (control)', () => {
  for (const n of ['WAITS ON: my reply to the seat. NEXT: x.', 'WAITS ON: the seat page render. NEXT: x.', 'WAITS ON: seat answer slots. NEXT: x.']) {
    assert.equal(waitsFor(n), false, n);
  }
});

test('W4: a held lane in state review or ready with a live wait counts', () => {
  for (const state of ['review', 'ready']) assert.equal(waitsFor('WAITS ON: the seat ruling. NEXT: go.', { state }), true, state);
});

test('W5: a parked lane is no wait (state review and a lease far ahead)', () => {
  assert.equal(waitsFor('WAITS ON: the seat ruling. NEXT: go.', { state: 'review', lease_expires_at: iso(NOW + 24 * 60 * MIN) }), false);
});

test('W6: a GATE line to the session handle answers a note (rule 11) and counts for rule 10', () => {
  const word = { timeMs: ago(11), kind: 'GO', to: `#${BLD_SID.slice(0, 8)}`, head: '-', askMs: null };
  assert.deepEqual(kindsOf(base({ lanes: noted('WAITS ON: the seat ruling. NEXT: go.'), gateLines: [word] })).filter((k) => k === 'note-waits-on-seat'), []);
  const lanes = base().lanes;
  lanes[1] = { ...lanes[1], updated_at: iso(ago(40)) };
  assert.ok(kindsOf(base({ gateLines: [word], lanes })).includes('seat-word-no-event'));
});

test('W7: a GATE line to the session name still answers a note (control)', () => {
  const word = { timeMs: ago(11), kind: 'GO', to: 'Coord_standard', head: '-', askMs: null };
  assert.equal(kindsOf(base({ lanes: noted('WAITS ON: the seat ruling. NEXT: go.'), gateLines: [word] })).includes('note-waits-on-seat'), false);
});

test('W8: a queued wait does not refuse a question', () => {
  const r = ask({ lanes: noted('WAITS ON: QUEUED MERGE NOW after the PR-A2 LAND DONE. NEXT: merge.') });
  assert.equal(r.refuse, false);
  assert.deepEqual(r.waiting, []);
});

test('A1: a planted waiting note refuses the question and names the builder', () => {
  const r = ask();
  assert.equal(r.refuse, true);
  assert.deepEqual(r.waiting.map((w) => w.lane), ['card-a']);
  assert.match(r.text, /card-a/);
  assert.match(r.text, /Coord standard/);
});

test('A2: a question that names the waiting builder passes (lane id, name or handle)', () => {
  for (const question of ['Land card-a now?', 'Does coord standard get the merge word?', `Answer for #${BLD_SID.slice(0, 8)}?`]) {
    assert.equal(ask({ question }).refuse, false, question);
  }
});

test('A3: a session that does not hold re-program is never refused', () => {
  assert.equal(ask({ sessionId: BLD_SID }).refuse, false);
});

test('A4: with two waiting builders, a question that names one passes and the text names the other', () => {
  const lanes = noted('WAITS ON: seat MERGE NOW. NEXT: merge.');
  lanes.push({ ...lanes[1], id: 'card-b', owner_session_id: '99999999-0000-4000-8000-000000000003', owner_name: 'Other builder' });
  const r = ask({ lanes, question: 'Merge card-a now?' });
  assert.equal(r.refuse, false);
  assert.match(r.text, /card-b/);
});

// The verb: a question file, the board from the seam, exit 1 for a refusal.
function askCheck(board, sessionId = SEAT_SID, payload = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'seat-ask-'));
  const q = path.join(dir, 'question.json');
  const b = path.join(dir, 'board.json');
  writeFileSync(q, JSON.stringify({ ...payload, questions: [{ question: 'Which band for the new card?', header: 'Band', options: [{ label: 'P1', description: 'now' }] }] }));
  if (board !== null) writeFileSync(b, JSON.stringify(board));
  const env = { ...process.env, SEAT_QUEUE_ALLOW_ENV: '1', SEAT_QUEUE_BOARD: b, SEAT_QUEUE_SESSION_ID: sessionId, SEAT_VIEW_DIR: path.join(dir, 'view'), SEAT_QUEUE_NOW: iso(NOW) };
  delete env.CLAUDE_CODE_SESSION_ID; // the session under test comes from the seam or the payload, never from the runner
  const r = spawnSync(process.execPath, [SCRIPT, 'ask-check', '--file', q], { encoding: 'utf8', env, timeout: 60_000 });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

test('A1b: ask-check exits 1 and names the builder for a waiting note', () => {
  const r = askCheck(noted('WAITS ON: seat MERGE NOW. NEXT: merge.'));
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /card-a/);
});

test('A5: ask-check passes with a notice when the board cannot be read', () => {
  const r = askCheck(null);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /not checked/);
});

test('A6: with no session id in the environment, ask-check reads session_id from the hook payload', () => {
  const r = askCheck(noted('WAITS ON: seat MERGE NOW. NEXT: merge.'), '', { session_id: SEAT_SID });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /card-a/);
});

test('A7: the snapshot shows no wait age for a parked lane', () => {
  const lanes = noted('WAITS ON: the seat ruling. NEXT: go.', { state: 'review', lease_expires_at: iso(NOW + 24 * 60 * MIN) });
  assert.equal(snapshotOf(base({ lanes })).builders[0].waitsOnAgeMin, null);
});
