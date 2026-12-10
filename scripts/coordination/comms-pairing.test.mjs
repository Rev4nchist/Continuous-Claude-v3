/**
 * comms-pairing.test.mjs -- card comms-latency, part (3): the read-only transcript pairing script.
 * Plan: .claudedocs/coordination/comms/2026-12-09-comms-plan.md, section 4.
 *
 * Synthetic transcripts only: every folder is built in a temp dir with made-up labels. Test names P1..P14 are the failure list; each names the
 * source change that turns it red:
 *   P1  a SendMessage pairs with the idle arrival row of the receiver     -> drop the arrival match, or read the wrong row type
 *   P2  a mid-turn arrival (queued_command) counts as busy                  -> treat every arrival as idle
 *   P3  a send with no arrival is counted unpaired and stays out of stats   -> count it as 0 s
 *   P4  two sends with the same first words pair with their own arrivals    -> match on the first words only, or reuse an arrival
 *   P5  the path names the direction: builder to seat, seat to builder      -> label every send the same
 *   P6  median and p90 use nearest rank                                     -> use the mean, or interpolate
 *   P7  the day filter reads the local day of the send                      -> read the UTC day, or no filter
 *   P8  a lane say --to pairs with the first row of the receiver that names its text -> skip the say path
 *   P9  a seat word by say with no --to is counted; a say with --to is not   -> count every say
 *   P10 an arrival with no later tool call has no act time and stays out of the act stats -> count it as 0 s
 *   P11 a damaged line is skipped and counted, the run goes on               -> throw on the first bad line
 *   P12 a WAITS ON lane whose holder has no live heartbeat is counted        -> count every WAITS ON, or none
 *   P13 the CLI writes nothing, exits 2 with no transcript and 1 on a bad flag -> write a cache file, or exit 0 on an empty folder
 *   P14 the report line names no session id, pipe name or message text      -> print the matched text
 *   P15 a WAITS ON of nothing, none, n/a or empty is no wait                  -> count every note that has the words WAITS ON
 *   P16 --day filters the lane say counts too                                 -> count the says of every day
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSession, pairSends, percentile, summarize, countWaitsOnNoWatcher, run } from './comms-pairing.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, 'comms-pairing.mjs');

const SEAT = 'RE Program Seat';
const SID = (n) => `${String(n).padStart(8, '0')}-aaaa-bbbb-cccc-dddddddddddd`;
const T0 = Date.parse('2026-12-09T16:00:00.000Z'); // 10:00 CST
const at = (sec) => new Date(T0 + sec * 1000).toISOString();

const title = (sid, name) => ({ type: 'custom-title', customTitle: name, sessionId: sid });
const sendRow = (sec, to, message) => ({ type: 'assistant', timestamp: at(sec), message: { content: [{ type: 'tool_use', name: 'SendMessage', input: { to, message } }] } });
const toolRow = (sec, name = 'Bash', input = { command: 'echo hi' }) => ({ type: 'assistant', timestamp: at(sec), message: { content: [{ type: 'tool_use', name, input }] } });
const sayRow = (sec, command) => toolRow(sec, 'PowerShell', { command });
const wrapped = (from, body) => `<cross-session-message from="uds:\\\\.\\pipe\\LOCAL\\cc-msg-0001" from-name="${from}" from-mode="bypass">\n${body}\n</cross-session-message>`;
const idleArrival = (sec, from, body) => ({ type: 'user', timestamp: at(sec), message: { role: 'user', content: `Another Claude session sent a message:\n${wrapped(from, body)}` } });
const busyArrival = (sec, from, body) => ({ type: 'attachment', timestamp: at(sec), attachment: { type: 'queued_command', prompt: wrapped(from, body) } });
const bannerRow = (sec, text) => ({ type: 'attachment', timestamp: at(sec), attachment: { type: 'hook_additional_context', content: [`## 1 lane update(s) since you last looked\n- ${text}`] } });

const jsonl = (rows) => rows.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + '\n';
let tmp;
let n = 0;
const folder = () => { const d = path.join(tmp, `case${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };
const write = (dir, sid, rows) => fs.writeFileSync(path.join(dir, `${sid}.jsonl`), jsonl(rows));
const sessionsOf = (specs) => specs.map(([sid, rows]) => parseSession(jsonl(rows), `${sid}.jsonl`));

before(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'comms-pairing-')); });
after(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

describe('P1 P2 P3 the pairing of a SendMessage', () => {
  it('P1 idle: arrive, act and total are read from the three rows', () => {
    const b = [title(SID(1), 'Builder A'), sendRow(10, SEAT, 'READY from Builder A. Result: 12 of 12.')];
    const s = [title(SID(2), SEAT), idleArrival(12, 'Builder A', 'READY from Builder A. Result: 12 of 12.'), toolRow(20)];
    const { pairs, unpaired } = pairSends(sessionsOf([[SID(1), b], [SID(2), s]]));
    assert.equal(pairs.length, 1); assert.equal(unpaired.length, 0);
    assert.equal(pairs[0].kind, 'idle'); assert.equal(pairs[0].arriveS, 2); assert.equal(pairs[0].actS, 8); assert.equal(pairs[0].totalS, 10);
  });
  it('P2 busy: a queued_command arrival is busy', () => {
    const b = [title(SID(1), 'Builder A'), sendRow(10, SEAT, 'END pre-pr PASS on the head.')];
    const s = [title(SID(2), SEAT), busyArrival(40, 'Builder A', 'END pre-pr PASS on the head.'), toolRow(41)];
    const { pairs } = pairSends(sessionsOf([[SID(1), b], [SID(2), s]]));
    assert.equal(pairs[0].kind, 'busy'); assert.equal(pairs[0].arriveS, 30);
  });
  it('P3 no arrival: unpaired, and the stats hold no row for it', () => {
    const b = [title(SID(1), 'Builder A'), sendRow(10, SEAT, 'START pre-pr on the head.')];
    const s = [title(SID(2), SEAT), toolRow(5)];
    const r = pairSends(sessionsOf([[SID(1), b], [SID(2), s]]));
    assert.equal(r.pairs.length, 0); assert.equal(r.unpaired.length, 1);
    assert.equal(summarize(r.pairs).length, 0);
  });
});

describe('P4 P5 the match and the path', () => {
  it('P4 two sends with the same first words pair with their own arrivals, one each', () => {
    const head = 'GO ask from Builder A. '.padEnd(90, 'x');
    const b = [title(SID(1), 'Builder A'), sendRow(10, SEAT, `${head} first`), sendRow(11, SEAT, `${head} second`)];
    const s = [title(SID(2), SEAT), idleArrival(12, 'Builder A', `${head} first`), toolRow(14), idleArrival(14.5, 'Builder A', `${head} second`), toolRow(20)];
    const { pairs } = pairSends(sessionsOf([[SID(1), b], [SID(2), s]]));
    assert.equal(pairs.length, 2);
    assert.deepEqual(pairs.map((p) => p.arriveS), [2, 3.5]); // without the used flag both sends take the 12 s arrival: [2, 1]
  });
  it('P5 the path is builder-to-seat, seat-to-builder or builder-to-builder', () => {
    const a = [title(SID(1), 'Builder A'), sendRow(10, SEAT, 'one to the seat'), sendRow(20, 'Builder B', 'two to a builder')];
    const s = [title(SID(2), SEAT), idleArrival(11, 'Builder A', 'one to the seat'), toolRow(12), sendRow(30, 'Builder A', 'three to a builder')];
    const bb = [title(SID(3), 'Builder B'), idleArrival(21, 'Builder A', 'two to a builder'), toolRow(22)];
    const a2 = [...a, idleArrival(31, SEAT, 'three to a builder'), toolRow(32)];
    const { pairs } = pairSends(sessionsOf([[SID(1), a2], [SID(2), s], [SID(3), bb]]));
    assert.deepEqual(pairs.map((p) => p.path).sort(), ['builder-to-builder', 'builder-to-seat', 'seat-to-builder']);
  });
});

describe('P6 P7 the numbers', () => {
  it('P6 nearest rank: median and p90 of ten values', () => {
    const v = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    assert.equal(percentile(v, 50), 5); assert.equal(percentile(v, 90), 9);
    assert.equal(percentile([7], 90), 7); assert.equal(percentile([], 50), null);
    assert.equal(percentile([10, 1, 5], 50), 5); // unsorted input
  });
  it('P7 the day filter reads the local day of the send', () => {
    const mk = (sec) => ({ path: 'builder-to-seat', kind: 'idle', sendAt: T0 + sec * 1000, arriveS: 1, actS: 1, totalS: 2 });
    const rows = summarize([mk(0), mk(86400)], { day: '2026-12-09', tzOffsetMin: -360 });
    assert.equal(rows.length, 1); assert.equal(rows[0].n, 1);
    const none = summarize([mk(0)], { day: '2026-12-08', tzOffsetMin: -360 });
    assert.equal(none.length, 0);
  });
});

describe('P8 P9 lane say', () => {
  const SAY = 'node C:/Users/dkhay/.claude/scripts/lane.mjs say "READY from Builder A, result 12 of 12" --to "RE Program Seat"';
  it('P8 a say --to pairs with the first receiver row that names its text', () => {
    const b = [title(SID(1), 'Builder A'), sayRow(10, SAY)];
    const s = [title(SID(2), SEAT), bannerRow(25, 'Builder A note: READY from Builder A, result 12 of 12'), toolRow(31)];
    const { pairs } = pairSends(sessionsOf([[SID(1), b], [SID(2), s]]));
    assert.equal(pairs.length, 1); assert.equal(pairs[0].via, 'say'); assert.equal(pairs[0].arriveS, 15); assert.equal(pairs[0].actS, 6);
  });
  it('P9 a seat word by say with no --to is counted; a say with --to is not', () => {
    const rows = [title(SID(1), 'Builder A'),
      sayRow(10, 'node C:/Users/dkhay/.claude/scripts/lane.mjs say "START pre-pr on the head"'),
      sayRow(20, 'node C:/Users/dkhay/.claude/scripts/lane.mjs say "a plain note to all"'),
      sayRow(30, SAY)];
    const sess = sessionsOf([[SID(1), rows]]);
    assert.equal(sess[0].says.length, 3);
    const { sayStats } = pairSends(sess);
    assert.equal(sayStats.total, 3); assert.equal(sayStats.withTo, 1); assert.equal(sayStats.seatWordNoTo, 1);
  });
});

describe('P10 P11 gaps and damage', () => {
  it('P10 no later tool call: no act time, and the act stats skip it', () => {
    const b = [title(SID(1), 'Builder A'), sendRow(10, SEAT, 'a word with no action after it')];
    const s = [title(SID(2), SEAT), idleArrival(12, 'Builder A', 'a word with no action after it')];
    const { pairs } = pairSends(sessionsOf([[SID(1), b], [SID(2), s]]));
    assert.equal(pairs[0].actS, null);
    const row = summarize(pairs)[0];
    assert.equal(row.arrive.median, 2); assert.equal(row.act.median, null);
  });
  it('P11 a damaged line is skipped and counted', () => {
    const rows = [title(SID(1), 'Builder A'), '{"type":"assistant","timestamp":', sendRow(10, SEAT, 'ok word here')];
    const s = parseSession(jsonl(rows), `${SID(1)}.jsonl`);
    assert.equal(s.skipped, 1); assert.equal(s.sends.length, 1);
  });
});

describe('P12 the watcher count', () => {
  const lane = (id, note, sid, state = 'active') => ({ id, state, owner_session_id: sid, note, waits_on: [] });
  it('P12 counts WAITS ON lanes whose holder has no live heartbeat', () => {
    const lanes = [
      lane('a', 'x WAITS ON: the seat. NEXT: y', SID(1)),
      lane('b', 'x WAITS ON: nothing yet. NEXT: y', SID(2)),
      lane('c', 'no wait word here', SID(3)),
      lane('d', 'WAITS ON: the seat', SID(4), 'backlog'),
    ];
    const live = new Set([SID(2).slice(0, 8)]);
    const r = countWaitsOnNoWatcher(lanes, (sid8) => ({ live: live.has(sid8) }));
    assert.equal(r.waiting, 1); assert.equal(r.noWatcher, 1); assert.deepEqual(r.lanes, ['a']);
  });
  it('P15 a WAITS ON of nothing, none, n/a or empty is no wait (the same rule as the Stop nudge)', () => {
    const lanes = [
      lane('n1', 'x WAITS ON: nothing yet. NEXT: y', SID(1)),
      lane('n2', 'WAITS ON: none. NEXT: y', SID(2)),
      lane('n3', 'WAITS ON: N/A; NEXT: y', SID(3)),
      lane('n4', 'WAITS ON: NEXT: y', SID(4)),
      lane('w1', 'WAITS ON: the seat slot word. NEXT: y', SID(5)),
    ];
    const r = countWaitsOnNoWatcher(lanes, () => ({ live: false }));
    assert.equal(r.waiting, 1); assert.deepEqual(r.lanes, ['w1']);
  });
});

describe('P16 the day filter reaches the lane say counts', () => {
  const DAY2 = 24 * 3600;
  const rows = [title(SID(1), 'Builder A'),
    sayRow(10, 'node C:/Users/dkhay/.claude/scripts/lane.mjs say "START pre-pr on the head"'),
    sayRow(DAY2 + 10, 'node C:/Users/dkhay/.claude/scripts/lane.mjs say "START pre-pr on the next day"'),
    sayRow(DAY2 + 20, 'node C:/Users/dkhay/.claude/scripts/lane.mjs say "READY from Builder A, result 12 of 12" --to "RE Program Seat"')];
  it('P16 pairSends with a day counts only the says of that day', () => {
    const sess = sessionsOf([[SID(1), rows]]);
    const all = pairSends(sess).sayStats;
    assert.equal(all.total, 3);
    const one = pairSends(sess, { inDay: (ms) => ms < T0 + DAY2 * 1000 }).sayStats;
    assert.equal(one.total, 1); assert.equal(one.seatWordNoTo, 1); assert.equal(one.withTo, 0);
  });
  it('P16 the CLI with --day prints the say counts of that day only', () => {
    const d = folder();
    write(d, SID(1), rows);
    const r = run(['--dir', d, '--day', '2026-12-09', '--tz-offset-min', '-360', '--no-lanes']);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /lane say: 1 in all, 0 with --to, seat word with no --to \(heuristic by the first word\): 1/);
  });
});

describe('P13 P14 the CLI', () => {
  it('P13 writes nothing, exits 2 with no transcript and 1 on a bad flag', () => {
    const d = folder();
    const before = fs.readdirSync(d);
    const r = spawnSync(process.execPath, [SCRIPT, '--dir', d, '--day', '2026-12-09'], { encoding: 'utf8' });
    assert.equal(r.status, 2);
    assert.deepEqual(fs.readdirSync(d), before);
    const bad = spawnSync(process.execPath, [SCRIPT, '--nope'], { encoding: 'utf8' });
    assert.equal(bad.status, 1);
  });
  it('P14 the report prints counts and times, never an id, a pipe name or the message text', () => {
    const d = folder();
    const text = 'SECRETWORDS ready for the seat with a long enough text';
    write(d, SID(1), [title(SID(1), 'Builder A'), sendRow(10, SEAT, text)]);
    write(d, SID(2), [title(SID(2), SEAT), idleArrival(12, 'Builder A', text), toolRow(20)]);
    const r = run(['--dir', d, '--day', '2026-12-09', '--tz-offset-min', '-360', '--no-lanes']);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /builder-to-seat/);
    assert.doesNotMatch(r.out, /SECRETWORDS|cc-msg|00000001|aaaa-bbbb/);
  });
});
