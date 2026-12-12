/**
 * send-word.test.mjs -- card coord-clock-send.
 *
 * `node scripts/coordination/send-word.mjs --file <text> --to <name> [--to <name2> ...] --lane <lane> [--log <file>] [--no-time] [--allow-typed]`
 * reads the clock ONCE, fills the tokens TIME ("HH:MM CST") and TIME_S ("HH:MM:SS CST"), scans the filled text with scan-listed.mjs on stdin,
 * sends one lane DM per receiver, appends one log line after the sends, and prints the marker line and the filled text whole as the last output.
 * Exit 0 sent. Exit 1 the scan stopped the send or a say failed. Exit 2 a refusal (usage, no TIME token, a typed clock time).
 *
 * Rows run the real send-word.mjs as a child process. Two fake scripts stand in for lane.mjs and scan-listed.mjs, so no test sends a real DM
 * and no test writes a listed id anywhere. The seams are read only when SEND_WORD_ALLOW_ENV is exactly "1":
 * SEND_WORD_NOW_SEQ (a file with one ISO instant per line, one line is consumed per clock read), SEND_WORD_LANE_CLI, SEND_WORD_SCAN_CLI.
 *
 *   W1  a scan hit stops the send                 -> exit 1, no say call, no log line, no text on stdout
 *   W2  the scan sees the filled text             -> the stdin of the scan holds the clock time and no token
 *   W3  an unusable scan stops the send           -> scan exit 2 and a scan that cannot start: exit 1, nothing sent, no log
 *   W4  a time comes from the clock               -> TIME and TIME_S are the injected instant in Chicago time (CST and CDT); a typed time is refused
 *   W5  no TIME token is refused                  -> exit 2; --no-time passes
 *   W6  a text cut before the end                -> the block after the marker equals the filled text byte for byte (20 KB), and it is last
 *   W7  two receivers get the same text           -> two say calls, equal text, one per --to, same --lane
 *   W8  the log                                   -> no line on any stop; one line after a clean send, appended
 *   W9  a failed say                              -> exit 1, the failed receiver named on stderr and in the log line, the text still printed
 *   W10 one clock read                            -> TIME and TIME_S agree when the clock crosses a minute; one line of the sequence is consumed
 *   W11 the seams are ignored without the ALLOW variable
 *   W12 the real scan-listed passes a clean text (exit 0)
 *   W13 bad flags                                 -> exit 2 before any say call
 *   W14 a text that starts with two hyphens       -> exit 2, nothing sent
 *   W15 a log write that fails after the sends    -> exit 1, the error and the send result named, the text still printed
 * W12 skips with 'listed-id dataset absent' where the git-ignored dataset is missing (CI); it runs in a checkout that has it.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SEND = path.join(HERE, 'send-word.mjs');
const MARKER = '=== SEND-WORD TEXT (copy this into SendMessage, nothing else) ===';
// 2026-11-27 14:06:08 in Chicago (CST, UTC-6) and 2026-07-01 13:30:00 (CDT, UTC-5).
const T_CST = '2026-11-27T20:06:08Z';
const T_CST_LATE = '2026-11-27T20:07:02Z';
const T_CDT = '2026-07-01T18:30:00Z';
let tmp;
let fakeLane;
let fakeScan;

const FAKE_LANE = `
import fs from 'node:fs';
import path from 'node:path';
const dir = process.env.FAKE_DIR;
const argv = process.argv.slice(2);
fs.appendFileSync(path.join(dir, 'calls.jsonl'), JSON.stringify(argv) + '\\n');
if (argv[0] === 'inbox' && argv.includes('--id')) {
  // The stub for inbox --id N --json: FAKE_EVENT_AT is the occurred_at of every event; FAKE_EVENT_MISSING makes the read fail.
  if (process.env.FAKE_EVENT_MISSING) { console.error('REFUSED inbox no-such-event'); process.exit(1); }
  process.stdout.write(JSON.stringify({ id: argv[argv.indexOf('--id') + 1], kind: 'note', occurred_at: process.env.FAKE_EVENT_AT || '2026-11-27T19:55:00.000Z' }));
  process.exit(0);
}
if (argv[0] === 'board') {
  // The stub board for group targets: FAKE_BOARD names a JSON file; no file means a failing board read.
  if (!process.env.FAKE_BOARD) { console.error('fake board failure'); process.exit(1); }
  process.stdout.write(fs.readFileSync(process.env.FAKE_BOARD, 'utf8'));
  process.exit(0);
}
const to = argv[argv.indexOf('--to') + 1];
const fail = (process.env.FAKE_SAY_FAIL || '').split(',').filter(Boolean);
if (process.env.FAKE_SAY_SLEEP) await new Promise((r) => setTimeout(r, Number(process.env.FAKE_SAY_SLEEP)));
if (fail.includes(to)) {
  const code = Number(process.env.FAKE_SAY_EXIT || 1);
  console.error(code === 1 ? 'not confirmed: fake failure' : 'fake hard failure');
  process.exit(code);
}
console.log('sent to ' + to);
`;
const FAKE_SCAN = `
import fs from 'node:fs';
import path from 'node:path';
const dir = process.env.FAKE_DIR;
fs.writeFileSync(path.join(dir, 'scan-in.txt'), fs.readFileSync(0));
fs.appendFileSync(path.join(dir, 'scan-args.txt'), process.argv.slice(2).join(' ') + '\\n');
if (process.env.FAKE_SCAN_OUT) process.stdout.write(fs.readFileSync(process.env.FAKE_SCAN_OUT, 'utf8'));
process.exit(Number(process.env.FAKE_SCAN_EXIT || 0));
`;

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'send-word-test-'));
  fakeLane = path.join(tmp, 'fake-lane.mjs');
  fakeScan = path.join(tmp, 'fake-scan.mjs');
  fs.writeFileSync(fakeLane, FAKE_LANE);
  fs.writeFileSync(fakeScan, FAKE_SCAN);
});
after(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

function newCase(text, { clock = [T_CST], log = null } = {}) {
  const dir = fs.mkdtempSync(path.join(tmp, 'case-'));
  const file = path.join(dir, 'word.txt');
  fs.writeFileSync(file, text);
  const seq = path.join(dir, 'clock-seq.txt');
  fs.writeFileSync(seq, `${clock.join('\n')}\n`);
  const logFile = log === null ? path.join(dir, 'milestone.md') : log;
  return { dir, file, seq, logFile };
}
const callsOf = (c) => {
  const f = path.join(c.dir, 'calls.jsonl');
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
};

function run(c, argv, env = {}) {
  const r = spawnSync(process.execPath, [SEND, ...argv], {
    env: { ...process.env, SEND_WORD_ALLOW_ENV: '1', SEND_WORD_NOW_SEQ: c.seq, SEND_WORD_LANE_CLI: fakeLane, SEND_WORD_SCAN_CLI: fakeScan, FAKE_DIR: c.dir,
      // A run reads no live state unless a row names it: the seat flag file and the heartbeat folder are the case's own (the live flag words.laneDmOnlyWhenWatched is on since 16:18 CST 2026-12-01).
      SEND_WORD_FLAGS: path.join(c.dir, 'no-flags.json'), SEND_WORD_HEARTBEAT_DIR: path.join(c.dir, 'wake-watch'), ...env },
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    timeout: 60000,
  });
  return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '' };
}
const baseArgs = (c, extra = []) => ['--file', c.file, '--to', 'alpha', '--lane', 'coord-clock-send', '--log', c.logFile, ...extra];
const printedText = (out) => out.slice(out.indexOf(`${MARKER}\n`) + MARKER.length + 1);

describe('W1 a scan hit stops the send', () => {
  it('exits 1 with no say call, no log line and no text on stdout', () => {
    const c = newCase('Seat word at TIME: one line.\n');
    const r = run(c, baseArgs(c), { FAKE_SCAN_EXIT: '1' });
    assert.equal(r.code, 1);
    assert.equal(callsOf(c).length, 0);
    assert.equal(fs.existsSync(c.logFile), false);
    assert.equal(r.out, '');
    assert.match(r.err, /scan/i);
  });
});

describe('W2 the scan sees the filled text', () => {
  it('feeds the scan the text with the clock time and no token, on stdin', () => {
    const c = newCase('Word at TIME and TIME_S now.\n');
    const r = run(c, baseArgs(c));
    assert.equal(r.code, 0, r.err);
    const seen = fs.readFileSync(path.join(c.dir, 'scan-in.txt'), 'utf8');
    assert.match(seen, /14:06 CST/);
    assert.match(seen, /14:06:08 CST/);
    assert.doesNotMatch(seen, /\bTIME(_S)?\b/);
    assert.match(fs.readFileSync(path.join(c.dir, 'scan-args.txt'), 'utf8'), /^--json -$/m);
  });
});

describe('W3 an unusable scan stops the send', () => {
  it('scan exit 2 sends nothing and writes no log', () => {
    const c = newCase('Word at TIME.\n');
    const r = run(c, baseArgs(c), { FAKE_SCAN_EXIT: '2' });
    assert.equal(r.code, 1);
    assert.equal(callsOf(c).length, 0);
    assert.equal(fs.existsSync(c.logFile), false);
    assert.equal(r.out, '');
  });
  it('a scan that cannot start sends nothing and writes no log', () => {
    const c = newCase('Word at TIME.\n');
    const r = run(c, baseArgs(c), { SEND_WORD_SCAN_CLI: path.join(c.dir, 'no-such-scan.mjs') });
    assert.equal(r.code, 1);
    assert.equal(callsOf(c).length, 0);
    assert.equal(fs.existsSync(c.logFile), false);
    assert.equal(r.out, '');
  });
});

describe('W4 a time comes from the clock', () => {
  it('fills TIME and TIME_S from the injected instant in Chicago time (CST)', () => {
    const c = newCase('Clock read TIME; with seconds TIME_S.\n');
    const r = run(c, baseArgs(c));
    assert.equal(r.code, 0, r.err);
    assert.equal(printedText(r.out), 'Clock read 14:06 CST; with seconds 14:06:08 CST.\n');
    assert.equal(callsOf(c)[0][1], 'Clock read 14:06 CST; with seconds 14:06:08 CST.');
  });
  it('uses the CDT label in summer', () => {
    const c = newCase('At TIME_S.\n', { clock: [T_CDT] });
    const r = run(c, baseArgs(c));
    assert.equal(r.code, 0, r.err);
    assert.equal(printedText(r.out), 'At 13:30:00 CDT.\n');
  });
  it('refuses a typed clock time by default: exit 2, nothing sent, no log', () => {
    const c = newCase('Merged at 13:59 and noted at TIME.\n');
    const r = run(c, baseArgs(c));
    assert.equal(r.code, 2);
    assert.equal(callsOf(c).length, 0);
    assert.equal(fs.existsSync(c.logFile), false);
    assert.equal(r.out, '');
    assert.match(r.err, /typed/i);
  });
  it('--allow-typed passes the typed time and the log line records the flag', () => {
    const c = newCase('GitHub merged at 13:59; noted at TIME.\n');
    const r = run(c, baseArgs(c, ['--allow-typed']));
    assert.equal(r.code, 0, r.err);
    assert.equal(printedText(r.out), 'GitHub merged at 13:59; noted at 14:06 CST.\n');
    assert.match(fs.readFileSync(c.logFile, 'utf8'), /typed-time allowed/);
  });
  it('the filled time is never a time typed in the file: a file with no typed time and a different clock gives the clock', () => {
    const c = newCase('Now TIME.\n', { clock: ['2026-11-27T15:00:00Z'] });
    const r = run(c, baseArgs(c));
    assert.equal(printedText(r.out), 'Now 09:00 CST.\n');
  });
});

describe('W5 no TIME token', () => {
  it('is refused: exit 2, nothing sent, no log', () => {
    const c = newCase('A word with no time token.\n');
    const r = run(c, baseArgs(c));
    assert.equal(r.code, 2);
    assert.equal(callsOf(c).length, 0);
    assert.equal(fs.existsSync(c.logFile), false);
  });
  it('passes with --no-time', () => {
    const c = newCase('A word with no time token.\n');
    const r = run(c, baseArgs(c, ['--no-time']));
    assert.equal(r.code, 0, r.err);
    assert.equal(callsOf(c).length, 1);
    assert.equal(printedText(r.out), 'A word with no time token.\n');
  });
});

describe('W6 a text cut before the end', () => {
  it('prints the filled text whole after the marker, byte for byte, as the last output (20 KB)', () => {
    const lines = ['Head at TIME_S.'];
    for (let i = 0; i < 320; i++) lines.push(`Row ${i} of the long word, padded with some plain words to make it long.`);
    lines.push('Last line ends here.');
    const text = `${lines.join('\n')}\n`;
    assert.ok(text.length > 20000);
    const c = newCase(text);
    const r = run(c, baseArgs(c));
    assert.equal(r.code, 0, r.err);
    const expected = text.replace('TIME_S', '14:06:08 CST');
    assert.equal(printedText(r.out), expected);
    assert.ok(r.out.endsWith(expected), 'the text is the last output');
    assert.equal(r.out.split(MARKER).length, 2, 'one marker line');
    assert.equal(callsOf(c)[0][1], expected.replace(/\n+$/, ''));
  });
});

describe('W6b a text too long for one command line', () => {
  it('is refused: exit 2, nothing sent, no log', () => {
    const c = newCase(`Word at TIME.\n${'a long plain line of words\n'.repeat(1200)}`);
    const r = run(c, baseArgs(c));
    assert.equal(r.code, 2);
    assert.equal(callsOf(c).length, 0);
    assert.equal(fs.existsSync(c.logFile), false);
  });
});

describe('W7 two receivers get the same text', () => {
  it('makes one say call per --to with equal text and the same lane', () => {
    const c = newCase('Shared word at TIME.\n');
    const r = run(c, ['--file', c.file, '--to', 'alpha', '--to', 'beta', '--lane', 'coord-clock-send', '--log', c.logFile]);
    assert.equal(r.code, 0, r.err);
    const calls = callsOf(c);
    assert.equal(calls.length, 2);
    assert.equal(calls[0][0], 'say');
    assert.equal(calls[0][1], calls[1][1]);
    assert.deepEqual(calls.map((x) => x[x.indexOf('--to') + 1]), ['alpha', 'beta']);
    assert.deepEqual(calls.map((x) => x[x.indexOf('--lane') + 1]), ['coord-clock-send', 'coord-clock-send']);
  });
});

describe('W8 the log', () => {
  it('writes one line after a clean send, appended to what is there', () => {
    const c = newCase('Logged word at TIME.\n');
    fs.writeFileSync(c.logFile, '- earlier entry\n');
    const r = run(c, ['--file', c.file, '--to', 'alpha', '--to', 'beta', '--lane', 'coord-clock-send', '--log', c.logFile]);
    assert.equal(r.code, 0, r.err);
    const log = fs.readFileSync(c.logFile, 'utf8');
    assert.ok(log.startsWith('- earlier entry\n'));
    const added = log.slice('- earlier entry\n'.length).split('\n').filter(Boolean);
    assert.equal(added.length, 1);
    assert.match(added[0], /14:06 CST/);
    assert.match(added[0], /alpha/);
    assert.match(added[0], /beta/);
    assert.match(added[0], /Logged word/);
  });
  it('writes no line on any stop: scan hit, scan error, no token, typed time', () => {
    const cases = [
      [newCase('Word TIME.\n'), { FAKE_SCAN_EXIT: '1' }],
      [newCase('Word TIME.\n'), { FAKE_SCAN_EXIT: '2' }],
      [newCase('Word.\n'), {}],
      [newCase('Word 12:00 TIME.\n'), {}],
    ];
    for (const [c, env] of cases) {
      const r = run(c, baseArgs(c), env);
      assert.notEqual(r.code, 0);
      assert.equal(fs.existsSync(c.logFile), false);
    }
  });
});

describe('W9 a failed say', () => {
  it('exits 1, names the failed receiver, marks it in the log, and still prints the scanned text', () => {
    const c = newCase('Two receivers at TIME.\n');
    const r = run(c, ['--file', c.file, '--to', 'alpha', '--to', 'beta', '--lane', 'coord-clock-send', '--log', c.logFile], { FAKE_SAY_FAIL: 'beta', FAKE_SAY_EXIT: '3' });
    assert.equal(r.code, 1);
    assert.match(r.err, /beta/);
    assert.match(r.err, /alpha/);
    assert.equal(callsOf(c).length, 2);
    assert.match(fs.readFileSync(c.logFile, 'utf8'), /FAILED: beta/);
    assert.equal(printedText(r.out), 'Two receivers at 14:06 CST.\n');
  });
});

describe('W10 one clock read', () => {
  it('shows the same minute for TIME and TIME_S when the clock crosses a minute, and consumes one line', () => {
    const c = newCase('Pair TIME and TIME_S.\n', { clock: [T_CST, T_CST_LATE] });
    const r = run(c, baseArgs(c));
    assert.equal(r.code, 0, r.err);
    assert.equal(printedText(r.out), 'Pair 14:06 CST and 14:06:08 CST.\n');
    assert.deepEqual(fs.readFileSync(c.seq, 'utf8').split('\n').filter(Boolean), [T_CST_LATE]);
  });
});

describe('W11 the seams are ignored without SEND_WORD_ALLOW_ENV', () => {
  it('readClock, laneCliPath and scanCliPath give the real values', async () => {
    const m = await import(pathToFileURL(SEND).href);
    const c = newCase('x\n');
    const env = { SEND_WORD_NOW_SEQ: c.seq, SEND_WORD_LANE_CLI: fakeLane, SEND_WORD_SCAN_CLI: fakeScan };
    const real = m.readClock(env);
    assert.ok(Math.abs(real.getTime() - Date.now()) < 60000, 'the real clock, not the sequence file');
    assert.match(m.laneCliPath(env).replace(/\\/g, '/'), /\.claude\/scripts\/lane\.mjs$/);
    assert.match(m.scanCliPath(env).replace(/\\/g, '/'), /scripts\/coordination\/scan-listed\.mjs$/);
    const withAllow = m.readClock({ ...env, SEND_WORD_ALLOW_ENV: '1' });
    assert.equal(withAllow.toISOString(), '2026-11-27T20:06:08.000Z');
    assert.equal(m.laneCliPath({ ...env, SEND_WORD_ALLOW_ENV: '1' }), fakeLane);
  });
  it('ALLOW must be exactly 1', async () => {
    const m = await import(pathToFileURL(SEND).href);
    assert.match(m.scanCliPath({ SEND_WORD_ALLOW_ENV: 'true', SEND_WORD_SCAN_CLI: fakeScan }).replace(/\\/g, '/'), /scan-listed\.mjs$/);
  });
});

describe('W12 the real scan-listed passes a clean text', () => {
  it('exit 0 with the real scan and a fake lane CLI', (t) => {
    // The listed-id dataset is git-ignored: a checkout without it (CI) makes scan-listed exit 2 for every text. That row only runs where the dataset is.
    const probe = spawnSync(process.execPath, [path.join(HERE, 'scan-listed.mjs'), '-'], { input: 'plain\n', encoding: 'utf8' });
    if (probe.status === 2) { t.skip('listed-id dataset absent'); return; }
    const c = newCase('A plain clean word at TIME.\n');
    const r = run(c, baseArgs(c), { SEND_WORD_SCAN_CLI: '' });
    assert.equal(r.code, 0, r.err);
    assert.equal(callsOf(c).length, 1);
  });
});

describe('W14 a text that starts with two hyphens', () => {
  it('is refused: exit 2, nothing sent, no log', () => {
    const c = newCase('--force is a flag word at TIME.\n');
    const r = run(c, baseArgs(c));
    assert.equal(r.code, 2);
    assert.equal(callsOf(c).length, 0);
    assert.equal(fs.existsSync(c.logFile), false);
    assert.equal(r.out, '');
  });
});

describe('W15 a log write that fails after the sends', () => {
  it('names the error, keeps the send result, still prints the text, exits 1', () => {
    const c = newCase('Logged word at TIME.\n');
    const blocker = path.join(c.dir, 'a-file');
    fs.writeFileSync(blocker, 'x');
    const r = run(c, ['--file', c.file, '--to', 'alpha', '--lane', 'coord-clock-send', '--log', path.join(blocker, 'sub', 'milestone.md')]);
    assert.equal(r.code, 1);
    assert.equal(callsOf(c).length, 1, 'the say call was made');
    assert.match(r.err, /sent to alpha/);
    assert.match(r.err, /log line was NOT written/);
    assert.equal(printedText(r.out), 'Logged word at 14:06 CST.\n');
  });
});

describe('W13 bad flags', () => {
  const cases = [
    ['no --to', (c) => ['--file', c.file, '--lane', 'coord-clock-send']],
    ['no --lane', (c) => ['--file', c.file, '--to', 'alpha']],
    ['no --file', () => ['--to', 'alpha', '--lane', 'coord-clock-send']],
    ['an unknown flag', (c) => [...baseArgs(c), '--frobnicate']],
    ['a missing file', (c) => ['--file', path.join(c.dir, 'nope.txt'), '--to', 'alpha', '--lane', 'coord-clock-send']],
  ];
  for (const [name, args] of cases) {
    it(`${name}: exit 2 and no say call`, () => {
      const c = newCase('Word TIME.\n');
      const r = run(c, args(c));
      assert.equal(r.code, 2);
      assert.equal(callsOf(c).length, 0);
    });
  }
});

// Card coord-followups-1127. W16 to W19 and W21 fail on main 5e496be1.
//   W16  a say that exits 1 ("not confirmed", lane.mjs M4.1) -> stderr and log say UNCONFIRMED and that the DM may already be on the board, not FAILED
//   W17  a say that exits with another code                   -> stays FAILED (guards the split)
//   W18  17000 double quotes (17 KB raw, over 32000 units once Windows escapes each quote) -> exit 2, "command line", nothing sent
//   W19  20000 backslashes then a quote (the backslashes double before the quote)           -> exit 2, nothing sent
//   W21  a say that outlives the say timeout                  -> UNCONFIRMED (the insert may have run), not FAILED
describe('W16 a say that exits 1 is unconfirmed, not failed', () => {
  it('names the receiver as unconfirmed on stderr and in the log, and says it may already be on the board', () => {
    const c = newCase('Two receivers at TIME.\n');
    const r = run(c, ['--file', c.file, '--to', 'alpha', '--to', 'beta', '--lane', 'coord-clock-send', '--log', c.logFile], { FAKE_SAY_FAIL: 'beta' });
    assert.equal(r.code, 1);
    assert.match(r.err, /unconfirmed/i);
    assert.match(r.err, /already be on the board/i);
    const log = fs.readFileSync(c.logFile, 'utf8');
    assert.match(log, /UNCONFIRMED: beta/);
    assert.doesNotMatch(log, /FAILED: beta/);
    assert.equal(printedText(r.out), 'Two receivers at 14:06 CST.\n');
  });
});

describe('W17 a say that exits with another code stays failed', () => {
  it('says failed on stderr and FAILED in the log, not unconfirmed', () => {
    const c = newCase('One receiver at TIME.\n');
    const r = run(c, ['--file', c.file, '--to', 'beta', '--lane', 'coord-clock-send', '--log', c.logFile], { FAKE_SAY_FAIL: 'beta', FAKE_SAY_EXIT: '3' });
    assert.equal(r.code, 1);
    assert.match(r.err, /say failed for beta/);
    const log = fs.readFileSync(c.logFile, 'utf8');
    assert.match(log, /FAILED: beta/);
    assert.doesNotMatch(log, /UNCONFIRMED/);
  });
});

describe('W18 and W19 the length limit counts the command line as Windows escapes it', () => {
  for (const [name, body] of [['17000 double quotes', '"'.repeat(17000)], ['20000 backslashes then a quote', `${'\\'.repeat(20000)}"`]]) {
    it(`refuses ${name} with exit 2 and sends nothing`, () => {
      const c = newCase(`${body} at TIME.\n`);
      const r = run(c, baseArgs(c));
      assert.equal(r.code, 2, r.err.slice(0, 300));
      assert.match(r.err, /command line/i);
      assert.equal(callsOf(c).length, 0);
      assert.equal(fs.existsSync(c.logFile), false);
    });
  }
});

describe('W21 a say that outlives the say timeout is unconfirmed', () => {
  it('reports UNCONFIRMED, since the insert may have run', () => {
    const c = newCase('Slow say at TIME.\n');
    const r = run(c, baseArgs(c), { FAKE_SAY_SLEEP: '3000', SEND_WORD_SAY_TIMEOUT_MS: '500' });
    assert.equal(r.code, 1, r.err.slice(0, 300));
    assert.match(r.err, /unconfirmed/i);
    assert.match(fs.readFileSync(c.logFile, 'utf8'), /UNCONFIRMED: alpha/);
  });
});

// Card coord-edge-batch-1127. W22 and W23 fail on main 110d007a.
//   W22  the quote trigger is a space, a tab or a double quote (libuv quote_cmd_arg): a newline or carriage return alone wraps nothing
//   W23  commandUnits takes the longest receiver by escaped units, not by raw length
describe('W22 the count quotes an argument only on a space, a tab or a double quote', () => {
  it('a newline or a carriage return alone adds no quotes', async () => {
    const { escapedUnits } = await import(pathToFileURL(SEND).href);
    assert.equal(escapedUnits('a\nb'), 3);
    assert.equal(escapedUnits('a\r\nb'), 4);
    assert.equal(escapedUnits('a\fb'), 3);
  });
  it('a space, a tab or a double quote still wraps (guards)', async () => {
    const { escapedUnits } = await import(pathToFileURL(SEND).href);
    assert.equal(escapedUnits('a b'), 5);
    assert.equal(escapedUnits('a\tb'), 5);
    assert.equal(escapedUnits('a"b'), 6);
  });
  // The count must match what Windows takes. The largest plain token (newlines at the end, no space, tab or quote) that the real spawn takes is found
  // by bisection; the count of that command line must be the proven Windows limit, 32766, and the next token one unit longer must not spawn.
  const onWindows = process.platform === 'win32';
  it('the real spawn takes a plain token with newlines up to the counted limit and refuses one unit more', { skip: onWindows ? false : 'the Windows command line limit' }, async () => {
    const { escapedUnits } = await import(pathToFileURL(SEND).href);
    const head = [process.execPath, '-e', '0'];
    const tokenOf = (len) => `${'x'.repeat(len - 2)}\n\n`;
    // A token counts as too long only for the command line length error Windows gives (ENAMETOOLONG on this machine). Any other spawn error or a
    // non-zero exit (a spawn that fails under load) throws with its code, so the bisection never lands low for a wrong reason.
    const spawns = (len) => {
      const r = spawnSync(head[0], [...head.slice(1), tokenOf(len)], { encoding: 'utf8' });
      if (r.error) {
        if (r.error.code === 'ENAMETOOLONG') return false;
        throw new Error(`the spawn failed with ${r.error.code}, not the command line length error`);
      }
      if (r.status !== 0) throw new Error(`the spawn exited with ${r.status} (signal ${r.signal})`);
      return true;
    };
    let lo = 3; let hi = 40000; // lo spawns, hi does not
    assert.ok(spawns(lo) && !spawns(hi));
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (spawns(mid)) lo = mid; else hi = mid; }
    const count = (len) => [...head, tokenOf(len)].reduce((n, a) => n + escapedUnits(a), 0) + head.length;
    assert.equal(count(lo), 32766, 'the largest token that spawns is counted as the 32766 unit command line');
    assert.equal(count(hi), 32767, 'one unit more is counted over the limit');
  });
});

describe('W23 the longest receiver is the one with the most escaped units', () => {
  it('a short name full of quotes beats a longer plain name', async () => {
    const { commandUnits } = await import(pathToFileURL(SEND).href);
    assert.equal(commandUnits('x', ['aaaa', '""'], 'l'), commandUnits('x', ['""'], 'l'));
  });
  it('with plain names the longest raw name still wins (guard)', async () => {
    const { commandUnits } = await import(pathToFileURL(SEND).href);
    assert.equal(commandUnits('x', ['aa', 'bbbb'], 'l'), commandUnits('x', ['bbbb'], 'l'));
  });
});

// ---- card coord-seat-send-a: group targets, a scan reason without the token, an inline source time ----
const sayCalls = (c) => callsOf(c).filter((a) => a[0] === 'say');
const sayNames = (c) => sayCalls(c).map((a) => a[a.indexOf('--to') + 1]).sort();
function boardFile(c, lanes, me = 'Sender') {
  const f = path.join(c.dir, 'board.json');
  fs.writeFileSync(f, JSON.stringify({ board: 'continuous-claude', lanes, me_name: me }));
  return f;
}
const lane = (id, owner_name, state = 'active') => ({ id, owner_name, state });
const STUB = [
  lane('l-1', 'Alpha'), lane('l-2', 'Beta'), lane('l-3', 'Gamma'), lane('l-4', 'Alpha'),
  lane('l-5', 'Sender'), lane('l-6', null, 'ready'), lane('l-7', 'Delta', 'done'),
];

describe('W24 --to holders sends to every live holder and not to the sender', () => {
  it('3 of 3 holders get one say call each; the sender, a duplicate owner, an ownerless lane and a done lane get none', () => {
    const c = newCase('Wrap word at TIME.\n');
    const r = run(c, ['--file', c.file, '--to', 'holders', '--lane', 'coord-seat-send-a', '--log', c.logFile], { FAKE_BOARD: boardFile(c, STUB) });
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(sayNames(c), ['Alpha', 'Beta', 'Gamma']);
    const log = fs.readFileSync(c.logFile, 'utf8');
    for (const n of ['Alpha', 'Beta', 'Gamma']) assert.match(log, new RegExp(n));
    assert.doesNotMatch(log, /Sender|Delta/);
    assert.equal(log.split('\n').filter((l) => l.includes('send-word to')).length, 1);
  });
  it('a board that cannot be read refuses (exit 2) with nothing sent and no log', () => {
    const c = newCase('Wrap word at TIME.\n');
    const r = run(c, ['--file', c.file, '--to', 'holders', '--lane', 'x', '--log', c.logFile]);
    assert.equal(r.code, 2);
    assert.equal(sayCalls(c).length, 0);
    assert.equal(fs.existsSync(c.logFile), false);
  });
  it('no holder besides the sender refuses (exit 2): nobody to send to', () => {
    const c = newCase('Wrap word at TIME.\n');
    const r = run(c, ['--file', c.file, '--to', 'holders', '--lane', 'x'], { FAKE_BOARD: boardFile(c, [lane('l-5', 'Sender')]) });
    assert.equal(r.code, 2);
    assert.equal(sayCalls(c).length, 0);
  });
  it('holders next to named receivers sends to the union, each once', () => {
    const c = newCase('Wrap word at TIME.\n');
    const r = run(c, ['--file', c.file, '--to', 'holders', '--to', 'Beta', '--to', 'Zeta', '--lane', 'x'], { FAKE_BOARD: boardFile(c, STUB) });
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(sayNames(c), ['Alpha', 'Beta', 'Gamma', 'Zeta']);
  });
});

describe('W25 --to owner-of LANE names one receiver', () => {
  it('sends one say call to the owner of that lane', () => {
    const c = newCase('Word at TIME.\n');
    const r = run(c, ['--file', c.file, '--to', 'owner-of', 'l-2', '--lane', 'x'], { FAKE_BOARD: boardFile(c, STUB) });
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(sayNames(c), ['Beta']);
  });
  it('an unknown lane, a lane with no owner and a missing lane id each refuse (exit 2) with nothing sent', () => {
    for (const argv of [['--to', 'owner-of', 'no-such-lane'], ['--to', 'owner-of', 'l-6'], ['--to', 'owner-of']]) {
      const c = newCase('Word at TIME.\n');
      const r = run(c, ['--file', c.file, ...argv, '--lane', 'x'], { FAKE_BOARD: boardFile(c, STUB) });
      assert.equal(r.code, 2, argv.join(' '));
      assert.equal(sayCalls(c).length, 0);
    }
  });
});

// Card cascade-target-fixes: a landed lane has state done and its owner may be cleared. That lane must not stop a send that has other receivers.
describe('W25b owner-of skips a lane on the board that has no owner, and still refuses a lane that is not on the board', () => {
  it('an ownerless lane next to a good receiver is skipped with one line naming it; the good receiver gets the word', () => {
    const c = newCase('Word at TIME.\n');
    const r = run(c, ['--file', c.file, '--to', 'owner-of', 'l-6', '--to', 'owner-of', 'l-2', '--lane', 'x'], { FAKE_BOARD: boardFile(c, STUB) });
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(sayNames(c), ['Beta']);
    assert.match(`${r.out}\n${r.err}`, /l-6.*no owner.*skipped/i);
  });
  it('an ownerless lane alone gives a refusal that says no receiver, and does not blame holders', () => {
    const c = newCase('Word at TIME.\n');
    const r = run(c, ['--file', c.file, '--to', 'owner-of', 'l-6', '--lane', 'x'], { FAKE_BOARD: boardFile(c, STUB) });
    assert.equal(r.code, 2);
    assert.equal(sayCalls(c).length, 0);
    assert.match(r.err, /no receiver/i);
    assert.doesNotMatch(r.err, /holders names no one/);
  });
  it('a lane that is not on the board still refuses the whole send, though another receiver is good', () => {
    const c = newCase('Word at TIME.\n');
    const r = run(c, ['--file', c.file, '--to', 'owner-of', 'no-such-lane', '--to', 'owner-of', 'l-2', '--lane', 'x'], { FAKE_BOARD: boardFile(c, STUB) });
    assert.equal(r.code, 2);
    assert.equal(sayCalls(c).length, 0);
  });
});

describe('W26 a stopped scan prints the rule names and the hit count, never a place or the token', () => {
  const SCAN_OUT = JSON.stringify({
    files: [{ file: '<stdin>', gate: 2, strict: 2, hits: [
      { line: 71234, col: 90517, rule: 'pr-ref', ctx: 'see PR ####SECRETCTX####' },
      { line: 71240, col: 90611, rule: 'bare', ctx: 'and ####SECRETCTX####' }] }], gate: 2, strict: 2,
  });
  it('names pr-ref and bare, says 2 hits, and prints no line, no column and no context', () => {
    const c = newCase('Word at TIME.\n');
    const out = path.join(c.dir, 'scan-out.json');
    fs.writeFileSync(out, SCAN_OUT);
    const r = run(c, baseArgs(c), { FAKE_SCAN_EXIT: '1', FAKE_SCAN_OUT: out });
    assert.equal(r.code, 1);
    assert.match(r.err, /pr-ref/);
    assert.match(r.err, /bare/);
    assert.match(r.err, /\b2 hits?\b/);
    for (const hidden of ['71234', '90517', '71240', '90611', 'SECRETCTX']) {
      assert.equal((r.out + r.err).includes(hidden), false, `${hidden} must not appear`);
    }
    assert.equal(r.out, '');
    assert.equal(sayCalls(c).length, 0);
    assert.equal(fs.existsSync(c.logFile), false);
  });
  it('a scan that prints nothing readable keeps the plain stop line (exit 1, nothing sent)', () => {
    const c = newCase('Word at TIME.\n');
    const r = run(c, baseArgs(c), { FAKE_SCAN_EXIT: '1' });
    assert.equal(r.code, 1);
    assert.match(r.err, /scan/i);
    assert.equal(sayCalls(c).length, 0);
  });
  it('a rule name with odd characters is not echoed', () => {
    const c = newCase('Word at TIME.\n');
    const out = path.join(c.dir, 'scan-out.json');
    fs.writeFileSync(out, JSON.stringify({ files: [{ hits: [{ line: 1, col: 1, rule: 'EVIL id 9999999', ctx: 'x' }] }], gate: 1, strict: 1 }));
    const r = run(c, baseArgs(c), { FAKE_SCAN_EXIT: '1', FAKE_SCAN_OUT: out });
    assert.equal(r.code, 1);
    assert.equal(r.err.includes('9999999'), false);
    assert.equal(r.err.includes('EVIL'), false);
  });
});

describe('W27 SRCTIME{HH:MM} exempts that one time and no other', () => {
  it('passes, and the sent text holds the plain time with no token', () => {
    const c = newCase('Merged at SRCTIME{14:03} on GitHub. Sent at TIME.\n');
    const r = run(c, baseArgs(c));
    assert.equal(r.code, 0, r.err);
    const sent = sayCalls(c)[0][1];
    assert.match(sent, /Merged at 14:03 on GitHub\./);
    assert.match(sent, /Sent at 14:06 CST\./);
    assert.doesNotMatch(sent, /SRCTIME/);
    assert.equal(printedText(r.out).trim(), sent);
  });
  it('a bare typed time next to it still exits 2, also the same time written bare', () => {
    for (const text of ['Merged at SRCTIME{14:03}, then 15:44 and TIME.\n', 'Merged at SRCTIME{14:03} and again 14:03, TIME.\n']) {
      const c = newCase(text);
      const r = run(c, baseArgs(c));
      assert.equal(r.code, 2, text);
      assert.equal(sayCalls(c).length, 0);
    }
  });
  it('a token that is not a valid HH:MM exits 2 and sends nothing', () => {
    for (const text of ['At SRCTIME{25:99} and TIME.\n', 'At SRCTIME{noon} and TIME.\n', 'At SRCTIME{} and TIME.\n']) {
      const c = newCase(text);
      const r = run(c, baseArgs(c));
      assert.equal(r.code, 2, text);
      assert.equal(sayCalls(c).length, 0);
    }
  });
  it('--allow-typed keeps its old meaning (every time passes)', () => {
    const c = newCase('Typed 15:44 and TIME.\n');
    assert.equal(run(c, baseArgs(c, ['--allow-typed'])).code, 0);
  });
});

// ---- card coord-seat-send-b: names folded like lane.mjs, owner by session id, --kind GATE lines, the heartbeat flag ----
const SID_B1 = 'bbbbbbbb-1111-4111-8111-111111111111';
const SID_B2 = 'cccccccc-2222-4222-8222-222222222222';
const SID_G = 'dddddddd-3333-4333-8333-333333333333';
const withId = (l, owner_session_id) => ({ ...l, owner_session_id });
const BOARD_IDS = [
  withId(lane('l-2', 'Beta'), SID_B1), withId(lane('l-8', 'Beta'), SID_B2), withId(lane('l-3', 'Gamma'), SID_G),
  lane('l-5', 'Sender'),
];
const sayTargets = (c) => sayCalls(c).map((a) => a[a.indexOf('--to') + 1]).sort();

describe('W28 receiver names fold the way lane.mjs folds them', () => {
  it('Alpha and alpha are one receiver; the first spelling is the one addressed', () => {
    const c = newCase('Word at TIME.\n');
    const r = run(c, ['--file', c.file, '--to', 'Alpha', '--to', 'alpha', '--to', '  ALPHA ', '--lane', 'x']);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(sayCalls(c).map((a) => a[a.indexOf('--to') + 1]), ['Alpha']);
  });
  it('a named receiver that the board also gives as a holder is one receiver, not two', () => {
    const c = newCase('Word at TIME.\n');
    const r = run(c, ['--file', c.file, '--to', 'alpha', '--to', 'holders', '--lane', 'x'], { FAKE_BOARD: boardFile(c, STUB) });
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(sayTargets(c), ['Beta', 'Gamma', 'alpha']); // the first spelling (alpha) is the one addressed
  });
  it('two names that differ only by case are not two log entries', () => {
    const c = newCase('Word at TIME.\n');
    const r = run(c, ['--file', c.file, '--to', 'Beta', '--to', 'beta', '--lane', 'x', '--log', c.logFile]);
    assert.equal(r.code, 0, r.err);
    const line = fs.readFileSync(c.logFile, 'utf8').split('\n').find((l) => l.includes('send-word to'));
    assert.equal((line.match(/beta/gi) || []).length, 1);
  });
});

describe('W29 a group receiver is addressed by its session id when the board gives one', () => {
  it('owner-of sends --to the first 8 hex of owner_session_id, even when two sessions share the name', () => {
    const c = newCase('Word at TIME.\n');
    const r = run(c, ['--file', c.file, '--to', 'owner-of', 'l-2', '--lane', 'x', '--log', c.logFile], { FAKE_BOARD: boardFile(c, BOARD_IDS) });
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(sayTargets(c), ['bbbbbbbb']);
    assert.match(fs.readFileSync(c.logFile, 'utf8'), /Beta/);
  });
  it('holders reaches both sessions that share a name, one call each', () => {
    const c = newCase('Word at TIME.\n');
    const r = run(c, ['--file', c.file, '--to', 'holders', '--lane', 'x'], { FAKE_BOARD: boardFile(c, BOARD_IDS) });
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(sayTargets(c), ['bbbbbbbb', 'cccccccc', 'dddddddd']);
  });
  it('a lane with no owner_session_id falls back to the name', () => {
    const c = newCase('Word at TIME.\n');
    const r = run(c, ['--file', c.file, '--to', 'owner-of', 'l-2', '--lane', 'x'], { FAKE_BOARD: boardFile(c, STUB) });
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(sayTargets(c), ['Beta']);
  });
});

const gateLinesOf = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter((l) => /^GATE /.test(l)) : []);
const kindArgs = (c, extra = []) => ['--file', c.file, '--to', 'alpha', '--lane', 'coord-seat-send-b', '--log', c.logFile, ...extra];

describe('W30 --kind appends one GATE line from the same clock read', () => {
  it('--kind GO --reply-to --head: one line at column 0, the ask from the event, and gate-lines reads it as a wait', async () => {
    const c = newCase('Go word at TIME.\n', { clock: [T_CST, T_CST_LATE] });
    const r = run(c, kindArgs(c, ['--kind', 'GO', '--head', 'abc1234', '--reply-to', '77']));
    assert.equal(r.code, 0, r.err);
    const lines = gateLinesOf(c.logFile);
    assert.deepEqual(lines, ['GATE 2026-11-27T14:06-06:00 kind=GO to=alpha head=abc1234 ask=2026-11-27T13:55-06:00']);
    assert.equal(fs.readFileSync(c.seq, 'utf8').split('\n').filter(Boolean).length, 1, 'one clock read, so the word time and the GATE time agree');
    assert.match(sayCalls(c)[0][1], /14:06 CST/);
    const { parseGateLine, countText } = await import(pathToFileURL(path.join(HERE, 'gate-lines.mjs')).href);
    assert.equal(parseGateLine(lines[0]).ok, true);
    const c2 = countText(fs.readFileSync(c.logFile, 'utf8'), { fromMs: Date.parse('2026-11-27T00:00:00Z'), toMs: Date.parse('2026-11-28T00:00:00Z') });
    assert.equal(c2.inWindow, 1);
    assert.equal(c2.waits.count, 1);
  });
  it('a word with no head writes head=-, and with no --reply-to writes ask=-', () => {
    const c = newCase('Word at TIME.\n');
    assert.equal(run(c, kindArgs(c, ['--kind', 'NOTE'])).code, 0);
    assert.deepEqual(gateLinesOf(c.logFile), ['GATE 2026-11-27T14:06-06:00 kind=NOTE to=alpha head=- ask=-']);
  });
  it('the new kinds WRAP, RESUME, LIFT, CARD, PATH and READ are accepted', () => {
    for (const k of ['WRAP', 'RESUME', 'LIFT', 'CARD', 'PATH', 'READ']) {
      const c = newCase('Word at TIME.\n');
      assert.equal(run(c, kindArgs(c, ['--kind', k])).code, 0, k);
      assert.match(gateLinesOf(c.logFile)[0], new RegExp(`kind=${k} `));
    }
  });
  it('more than one receiver writes to=all; a name with a space writes an underscore', () => {
    const c = newCase('Word at TIME.\n');
    const r = run(c, ['--file', c.file, '--to', 'RE program seat', '--lane', 'x', '--log', c.logFile, '--kind', 'RULING']);
    assert.equal(r.code, 0, r.err);
    assert.match(gateLinesOf(c.logFile)[0], / kind=RULING to=RE_program_seat head=- ask=-$/);
    const c2 = newCase('Word at TIME.\n');
    assert.equal(run(c2, ['--file', c2.file, '--to', 'a', '--to', 'b', '--lane', 'x', '--log', c2.logFile, '--kind', 'RULING']).code, 0);
    assert.match(gateLinesOf(c2.logFile)[0], / to=all /);
  });
  it('refuses (exit 2, nothing sent) with no --log, an unknown kind, a bad head or a bad --reply-to', () => {
    const base = (c) => ['--file', c.file, '--to', 'alpha', '--lane', 'x'];
    const cases = [
      (c) => [...base(c), '--kind', 'GO'],
      (c) => [...base(c), '--log', c.logFile, '--kind', 'MAYBE'],
      (c) => [...base(c), '--log', c.logFile, '--kind', 'GO', '--head', 'zzz'],
      (c) => [...base(c), '--log', c.logFile, '--kind', 'GO', '--reply-to', 'abc'],
      (c) => [...base(c), '--log', c.logFile, '--head', 'abc1234'],
      (c) => [...base(c), '--log', c.logFile, '--reply-to', '5'],
    ];
    for (const build of cases) {
      const c = newCase('Word at TIME.\n');
      const r = run(c, build(c));
      assert.equal(r.code, 2, build(c).join(' '));
      assert.equal(sayCalls(c).length, 0);
      assert.equal(gateLinesOf(c.logFile).length, 0);
    }
  });
  it('an event that cannot be read refuses (exit 2) before any send', () => {
    const c = newCase('Word at TIME.\n');
    const r = run(c, kindArgs(c, ['--kind', 'GO', '--reply-to', '77']), { FAKE_EVENT_MISSING: '1' });
    assert.equal(r.code, 2);
    assert.equal(sayCalls(c).length, 0);
    assert.equal(gateLinesOf(c.logFile).length, 0);
  });
  it('a scan stop and a word that reached nobody write no GATE line', () => {
    const c = newCase('Word at TIME.\n');
    assert.equal(run(c, kindArgs(c, ['--kind', 'GO']), { FAKE_SCAN_EXIT: '1' }).code, 1);
    assert.equal(gateLinesOf(c.logFile).length, 0);
    const c2 = newCase('Word at TIME.\n');
    assert.equal(run(c2, kindArgs(c2, ['--kind', 'GO']), { FAKE_SAY_FAIL: 'alpha' }).code, 1);
    assert.equal(gateLinesOf(c2.logFile).length, 0);
  });
  it('without --kind no GATE line is written (the old log line only)', () => {
    const c = newCase('Word at TIME.\n');
    assert.equal(run(c, baseArgs(c)).code, 0);
    assert.equal(gateLinesOf(c.logFile).length, 0);
  });
});

describe('W31 words.laneDmOnlyWhenWatched leaves out the SendMessage block for a watched receiver', () => {
  const flagFile = (c, on) => {
    const f = path.join(c.dir, 'seat-flags.json');
    fs.writeFileSync(f, JSON.stringify({ words: { laneDmOnlyWhenWatched: on } }));
    return f;
  };
  async function watch(c, sid) {
    const { realPidStart } = await import(pathToFileURL(path.join(HERE, 'run-lock.mjs')).href);
    const { writeHeartbeat } = await import(pathToFileURL(path.join(HERE, 'lib', 'heartbeat.mjs')).href);
    const dir = path.join(c.dir, 'wake-watch');
    // The test process is alive while the child runs, so its pid and start time stand for a live watcher.
    writeHeartbeat({ sid, pid: process.pid, pidStart: realPidStart(process.pid), now: Date.now() }, { dir });
    return dir;
  }
  const holdersArgs = (c) => ['--file', c.file, '--to', 'Beta', '--to', 'Gamma', '--lane', 'x'];
  // One session for each name here: Beta is ambiguous on BOARD_IDS (two sessions share it), and an ambiguous name is never watched.
  const BOARD_W31 = [withId(lane('l-2', 'Beta'), SID_B1), withId(lane('l-3', 'Gamma'), SID_G), lane('l-5', 'Sender')];
  const envOf = (c, extra = {}) => ({ FAKE_BOARD: boardFile(c, BOARD_W31), SEND_WORD_HEARTBEAT_DIR: path.join(c.dir, 'wake-watch'), ...extra });

  it('flag off (no file, or false): the SendMessage block is printed, whoever is watched', async () => {
    const c = newCase('Word at TIME.\n');
    await watch(c, SID_B1);
    const noFile = run(c, holdersArgs(c), envOf(c, { SEND_WORD_FLAGS: path.join(c.dir, 'no-such-flags.json') }));
    assert.equal(noFile.code, 0, noFile.err);
    assert.ok(noFile.out.startsWith(`${MARKER}\n`));
    const c2 = newCase('Word at TIME.\n');
    await watch(c2, SID_B1);
    const off = run(c2, holdersArgs(c2), envOf(c2, { SEND_WORD_FLAGS: flagFile(c2, false) }));
    assert.ok(off.out.startsWith(`${MARKER}\n`));
    assert.equal(sayCalls(c2).length, 2);
  });
  it('flag on, one of two receivers watched: the block stays, and stderr names who needs SendMessage and who does not', async () => {
    const c = newCase('Word at TIME.\n');
    await watch(c, SID_B1);
    const r = run(c, holdersArgs(c), envOf(c, { SEND_WORD_FLAGS: flagFile(c, true) }));
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.startsWith(`${MARKER}\n`));
    assert.match(r.err, /lane DM only: Beta/);
    assert.match(r.err, /SendMessage: Gamma/);
    assert.equal(sayCalls(c).length, 2, 'the lane DM goes to every receiver');
  });
  it('flag on, every receiver watched: no SendMessage block at all', async () => {
    const c = newCase('Word at TIME.\n');
    await watch(c, SID_B1);
    await watch(c, SID_G);
    const r = run(c, holdersArgs(c), envOf(c, { SEND_WORD_FLAGS: flagFile(c, true) }));
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out.includes(MARKER), false);
    assert.match(r.err, /no SendMessage needed/);
    assert.equal(sayCalls(c).length, 2);
  });
  it('flag on, two sessions share the name Beta: the name is ambiguous, so the receiver is not watched', async () => {
    const c = newCase('Word at TIME.\n');
    await watch(c, SID_B1);
    const env = envOf(c, { SEND_WORD_FLAGS: flagFile(c, true) });
    env.FAKE_BOARD = boardFile(c, BOARD_IDS); // after envOf: both write the same board.json, and this board must be the last
    const r = run(c, ['--file', c.file, '--to', 'Beta', '--lane', 'x'], env);
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.startsWith(`${MARKER}\n`));
    assert.doesNotMatch(r.err, /lane DM only/);
  });
  it('flag on, a stale or missing heartbeat, or a receiver not on the board: not watched, so the block stays', async () => {
    const c = newCase('Word at TIME.\n');
    const { writeHeartbeat } = await import(pathToFileURL(path.join(HERE, 'lib', 'heartbeat.mjs')).href);
    const { realPidStart } = await import(pathToFileURL(path.join(HERE, 'run-lock.mjs')).href);
    writeHeartbeat({ sid: SID_B1, pid: process.pid, pidStart: realPidStart(process.pid), now: Date.now() - 120_000 }, { dir: path.join(c.dir, 'wake-watch') });
    const r = run(c, ['--file', c.file, '--to', 'Beta', '--to', 'Zeta', '--lane', 'x'], envOf(c, { SEND_WORD_FLAGS: flagFile(c, true) }));
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.startsWith(`${MARKER}\n`));
    assert.doesNotMatch(r.err, /lane DM only/);
  });
  it('flag on but the flag file is damaged: off', async () => {
    const c = newCase('Word at TIME.\n');
    await watch(c, SID_B1);
    const f = path.join(c.dir, 'seat-flags.json');
    fs.writeFileSync(f, '{broken');
    const r = run(c, ['--file', c.file, '--to', 'Beta', '--lane', 'x'], envOf(c, { SEND_WORD_FLAGS: f }));
    assert.equal(r.code, 0, r.err);
    assert.ok(r.out.startsWith(`${MARKER}\n`));
  });
});

// ---- card coord-seat-wake-watch, ALSO point 2 (CodeRabbit CLI run 1 on coord-seat-send-b 818abbfe): the 10-minute no-ack rule of D3 ----
// With words.laneDmOnlyWhenWatched on, a receiver that got the lane DM only has no SendMessage copy. If its watcher dies before the session takes a turn,
// nothing tells the seat. So send-word records each DM-only receiver in <heartbeat dir>/dm-only-pending.jsonl, and `send-word.mjs --due-acks` lists the ones
// that are 10 minutes old with no ack. An ack is the receiver's watcher mark (<SID8>.mark, written by wake-watch.mjs when an event ends a wait) changed after the
// word was sent. A record is read once: acked or reported, it is removed. The rule is the flag's: with the flag off, no record is written.
//   W32  a DM-only send writes one record per watched receiver; flag off, an unwatched receiver and a failed say write none
//   W33  --due-acks: under 10 minutes nothing is due; 10 minutes with no ack is due (exit 4, one line naming the receiver); an ack clears it silently
//   W34  --due-acks reads each record once, survives a damaged file, and takes no other flag
describe('W32 and W33 the 10-minute no-ack rule behind words.laneDmOnlyWhenWatched', () => {
  const PENDING = 'dm-only-pending.jsonl';
  const flagFile = (c, on) => { const f = path.join(c.dir, 'seat-flags.json'); fs.writeFileSync(f, JSON.stringify({ words: { laneDmOnlyWhenWatched: on } })); return f; };
  async function watching(c, sid) {
    const { realPidStart } = await import(pathToFileURL(path.join(HERE, 'run-lock.mjs')).href);
    const { writeHeartbeat } = await import(pathToFileURL(path.join(HERE, 'lib', 'heartbeat.mjs')).href);
    writeHeartbeat({ sid, pid: process.pid, pidStart: realPidStart(process.pid), now: Date.now() }, { dir: path.join(c.dir, 'wake-watch') });
  }
  const BOARD_W32 = [withId(lane('l-2', 'Beta'), SID_B1), withId(lane('l-3', 'Gamma'), SID_G), lane('l-5', 'Sender')];
  const envOf = (c, on = true, extra = {}) => ({ FAKE_BOARD: boardFile(c, BOARD_W32), SEND_WORD_HEARTBEAT_DIR: path.join(c.dir, 'wake-watch'), SEND_WORD_FLAGS: flagFile(c, on), ...extra });
  const pendingFile = (c) => path.join(c.dir, 'wake-watch', PENDING);
  const pending = (c) => (fs.existsSync(pendingFile(c)) ? fs.readFileSync(pendingFile(c), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const dueArgs = ['--due-acks'];
  const putRecord = (c, rec) => { fs.mkdirSync(path.join(c.dir, 'wake-watch'), { recursive: true }); fs.appendFileSync(pendingFile(c), `${JSON.stringify(rec)}\n`); };
  const T0 = Date.parse(T_CST);

  it('W32: flag on, a watched receiver gets the lane DM only and one pending record (sid8, name, sent time, lane); an unwatched one gets none', async () => {
    const c = newCase('Word at TIME.\n');
    await watching(c, SID_B1);
    const r = run(c, ['--file', c.file, '--to', 'Beta', '--to', 'Gamma', '--lane', 'wake-lane'], envOf(c));
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(pending(c), [{ sid8: 'bbbbbbbb', name: 'Beta', sentAtMs: T0, lane: 'wake-lane' }]);
  });
  it('W32: flag off, a failed say and an unconfirmed say write no record', async () => {
    const off = newCase('Word at TIME.\n');
    await watching(off, SID_B1);
    assert.equal(run(off, ['--file', off.file, '--to', 'Beta', '--lane', 'x'], envOf(off, false)).code, 0);
    assert.deepEqual(pending(off), []);
    const bad = newCase('Word at TIME.\n');
    await watching(bad, SID_B1);
    const r = run(bad, ['--file', bad.file, '--to', 'Beta', '--lane', 'x'], envOf(bad, true, { FAKE_SAY_FAIL: 'Beta' }));
    assert.equal(r.code, 1);
    assert.deepEqual(pending(bad), []);
  });

  it('W33: a record under 10 minutes old is not due (exit 0, nothing printed) and stays', () => {
    const c = newCase('x', { clock: [new Date(T0 + 9 * 60_000 + 59_000).toISOString()] });
    putRecord(c, { sid8: 'bbbbbbbb', name: 'Beta', sentAtMs: T0, lane: 'x' });
    const r = run(c, dueArgs, envOf(c));
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out, '');
    assert.equal(pending(c).length, 1);
  });
  it('W33: at 10 minutes with no ack it is due: exit 4, one line naming the receiver and SendMessage, and the record is removed', () => {
    const c = newCase('x', { clock: [new Date(T0 + 10 * 60_000).toISOString()] });
    putRecord(c, { sid8: 'bbbbbbbb', name: 'Beta', sentAtMs: T0, lane: 'x' });
    const r = run(c, dueArgs, envOf(c));
    assert.equal(r.code, 4, r.err);
    const lines = r.out.split('\n').filter(Boolean);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /Beta/);
    assert.match(lines[0], /SendMessage/);
    assert.match(lines[0], /10 min/);
    assert.deepEqual(pending(c), []);
  });
  it('W33: a mark file changed after the word is the ack: nothing is due and the record is removed', () => {
    const c = newCase('x', { clock: [new Date(T0 + 11 * 60_000).toISOString()] });
    putRecord(c, { sid8: 'bbbbbbbb', name: 'Beta', sentAtMs: T0, lane: 'x' });
    const mark = path.join(c.dir, 'wake-watch', 'bbbbbbbb.mark');
    fs.writeFileSync(mark, '88');
    fs.utimesSync(mark, new Date(T0 + 2 * 60_000), new Date(T0 + 2 * 60_000));
    const r = run(c, dueArgs, envOf(c));
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out, '');
    assert.deepEqual(pending(c), []);
  });
  it('W33: a mark file older than the word is no ack', () => {
    const c = newCase('x', { clock: [new Date(T0 + 11 * 60_000).toISOString()] });
    putRecord(c, { sid8: 'bbbbbbbb', name: 'Beta', sentAtMs: T0, lane: 'x' });
    const mark = path.join(c.dir, 'wake-watch', 'bbbbbbbb.mark');
    fs.writeFileSync(mark, '88');
    fs.utimesSync(mark, new Date(T0 - 5 * 60_000), new Date(T0 - 5 * 60_000));
    assert.equal(run(c, dueArgs, envOf(c)).code, 4);
  });

  it('W34: each record is read once (a second run is silent); two due records give two lines; a young record stays', () => {
    const c = newCase('x', { clock: [new Date(T0 + 12 * 60_000).toISOString(), new Date(T0 + 13 * 60_000).toISOString()] });
    putRecord(c, { sid8: 'bbbbbbbb', name: 'Beta', sentAtMs: T0, lane: 'x' });
    putRecord(c, { sid8: 'dddddddd', name: 'Gamma', sentAtMs: T0 + 1000, lane: 'x' });
    putRecord(c, { sid8: 'cccccccc', name: 'Young', sentAtMs: T0 + 5 * 60_000, lane: 'x' });
    const first = run(c, dueArgs, envOf(c));
    assert.equal(first.code, 4);
    assert.equal(first.out.split('\n').filter(Boolean).length, 2);
    assert.deepEqual(pending(c).map((x) => x.name), ['Young']);
    const second = run(c, dueArgs, envOf(c));
    assert.equal(second.code, 0);
    assert.equal(second.out, '');
  });
  it('W34: a damaged or missing pending file is exit 0 and silent, never a throw; a damaged line is skipped', () => {
    const c = newCase('x', { clock: [new Date(T0 + 12 * 60_000).toISOString(), new Date(T0 + 12 * 60_000).toISOString()] });
    assert.equal(run(c, dueArgs, envOf(c)).code, 0);
    fs.mkdirSync(path.join(c.dir, 'wake-watch'), { recursive: true });
    fs.writeFileSync(pendingFile(c), '{broken\n[]\n"text"\n{"sid8":5}\n');
    const r = run(c, dueArgs, envOf(c));
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out, '');
  });
  it('W34: --due-acks with any other flag is a usage error (exit 2)', () => {
    const c = newCase('x');
    for (const extra of [['--file', c.file], ['--to', 'Beta'], ['--lane', 'x'], ['--no-time']]) {
      assert.equal(run(c, [...dueArgs, ...extra], envOf(c)).code, 2, extra.join(' '));
    }
    assert.deepEqual(callsOf(c), [], 'no say call');
  });
});

// Fix round 1 (CodeRabbit CLI run 1 on e79f64e1). Each row names the source change that turns it red.
//   W35  a record that send-word appends while --due-acks works survives                 -> --due-acks writes back only what it read, so the new record is lost
//   W36  a receiver whose no-ack record could not be written stays in the SendMessage fallback -> the failed record still counts as lane DM only
describe('W35 and W36 the no-ack file under two writers and a failed write', () => {
  const T0 = Date.parse(T_CST);
  it('W35: a record appended between the read and the write-back is kept', async () => {
    const c = newCase('x', { clock: [new Date(T0 + 12 * 60_000).toISOString()] });
    const hb = path.join(c.dir, 'wake-watch');
    fs.mkdirSync(hb, { recursive: true });
    const file = path.join(hb, 'dm-only-pending.jsonl');
    const old = { sid8: 'bbbbbbbb', name: 'Beta', sentAtMs: T0, lane: 'x' };
    const young = { sid8: 'cccccccc', name: 'Young', sentAtMs: T0 + 8 * 60_000, lane: 'x' };
    const fresh = { sid8: 'dddddddd', name: 'Fresh', sentAtMs: T0 + 12 * 60_000, lane: 'x' };
    fs.writeFileSync(file, `${JSON.stringify(old)}\n${JSON.stringify(young)}\n`);
    const { dueAcks } = await import(pathToFileURL(SEND).href);
    const env = { SEND_WORD_ALLOW_ENV: '1', SEND_WORD_NOW_SEQ: c.seq, SEND_WORD_HEARTBEAT_DIR: hb };
    let hookRan = false;
    const out = [];
    const code = dueAcks(env, { out: (s) => out.push(s), err: () => {} }, { afterRead: () => { hookRan = true; fs.appendFileSync(file, `${JSON.stringify(fresh)}\n`); } });
    assert.equal(hookRan, true, 'the seam between the read and the write-back ran');
    assert.equal(code, 4);
    assert.equal(out.length, 1);
    const left = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).name).sort();
    assert.deepEqual(left, ['Fresh', 'Young'], 'the young record and the one appended during the check both stay');
  });

  it('W36: a receiver whose pending record cannot be written is named for SendMessage, and the text block is printed', async () => {
    const c = newCase('Word at TIME.\n');
    const { realPidStart } = await import(pathToFileURL(path.join(HERE, 'run-lock.mjs')).href);
    const { writeHeartbeat } = await import(pathToFileURL(path.join(HERE, 'lib', 'heartbeat.mjs')).href);
    const hb = path.join(c.dir, 'wake-watch');
    writeHeartbeat({ sid: SID_B1, pid: process.pid, pidStart: realPidStart(process.pid), now: Date.now() }, { dir: hb });
    fs.mkdirSync(path.join(hb, 'dm-only-pending.jsonl')); // a folder where the file should be: the append fails
    const flags = path.join(c.dir, 'seat-flags.json');
    fs.writeFileSync(flags, JSON.stringify({ words: { laneDmOnlyWhenWatched: true } }));
    const board = boardFile(c, [withId(lane('l-2', 'Beta'), SID_B1), lane('l-5', 'Sender')]);
    const r = run(c, ['--file', c.file, '--to', 'Beta', '--lane', 'x'], { FAKE_BOARD: board, SEND_WORD_HEARTBEAT_DIR: hb, SEND_WORD_FLAGS: flags });
    assert.match(r.err, /NOT written/);
    assert.ok(r.out.startsWith(`${MARKER}\n`), 'the SendMessage block is printed');
    assert.match(r.err, /NOT written .*send the SendMessage copy to them/);
    assert.doesNotMatch(r.err, /lane DM only|no SendMessage needed/, 'the receiver is no longer counted as lane DM only');
  });
});

// Card send-word-pending-failure-paths (CodeRabbit CLI run 2 on coord-seat-wake-watch, head 2c4d3361): the error paths of the pending-file claim.
// Each row names the source change that turns it red:
//   W37  a leftover .claimed file of an earlier run is read by the next --due-acks     -> the claim reads the pending file only, so a kept record that sits in a leftover is never checked
//   W37b a leftover younger than 60 s is a live run's file and is left alone           -> the leftover rule reads every .claimed file, also one that another run holds
//   W38  a claimed file that cannot be read stays on disk and the exit is 1            -> the read failure is treated as an empty file and the file is deleted (exit 0)
//   W39  a failed write-back exits 1, keeps the claimed file, and the next run recovers the kept record -> the failure is only a stderr line and the exit is 0
describe('W37 to W39 the failure paths of --due-acks', () => {
  const T0 = Date.parse(T_CST);
  const caseAt = (minutes) => newCase('x', { clock: [new Date(T0 + minutes * 60_000).toISOString(), new Date(T0 + (minutes + 1) * 60_000).toISOString()] });
  const hbOf = (c) => path.join(c.dir, 'wake-watch');
  const pendingOf = (c) => path.join(hbOf(c), 'dm-only-pending.jsonl');
  const claimedIn = (c) => (fs.existsSync(hbOf(c)) ? fs.readdirSync(hbOf(c)).filter((n) => /\.claimed-/.test(n)) : []);
  const names = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).name).sort() : []);
  const envOf = (c) => ({ SEND_WORD_HEARTBEAT_DIR: hbOf(c) });
  const aged = (file, secondsAgo) => { const t = new Date(Date.now() - secondsAgo * 1000); fs.utimesSync(file, t, t); };
  const rec = (name, sid8, atMin) => ({ sid8, name, sentAtMs: T0 + atMin * 60_000, lane: 'x' });

  it('W37: a leftover .claimed file older than 60 s is read: its due record is named and the file is removed', () => {
    const c = caseAt(15);
    fs.mkdirSync(hbOf(c), { recursive: true });
    const left = `${pendingOf(c)}.claimed-4242`;
    fs.writeFileSync(left, `${JSON.stringify(rec('Beta', 'bbbbbbbb', 0))}\n${JSON.stringify(rec('Young', 'cccccccc', 12))}\n`);
    aged(left, 300);
    const r = run(c, ['--due-acks'], envOf(c));
    assert.equal(r.code, 4, r.err);
    assert.match(r.out, /Beta/);
    assert.deepEqual(claimedIn(c), [], 'the leftover is gone');
    assert.deepEqual(names(pendingOf(c)), ['Young'], 'the young record went back to the pending file');
  });

  it('W37b: a leftover younger than 60 s belongs to a run that may still work: it is not read and not removed', () => {
    const c = caseAt(15);
    fs.mkdirSync(hbOf(c), { recursive: true });
    const left = `${pendingOf(c)}.claimed-4242`;
    fs.writeFileSync(left, `${JSON.stringify(rec('Beta', 'bbbbbbbb', 0))}\n`);
    const r = run(c, ['--due-acks'], envOf(c));
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out, '');
    assert.equal(claimedIn(c).length, 1, 'the live run file stays');
  });

  it('W38: a claimed file that cannot be read stays on disk and the exit is 1', () => {
    const c = caseAt(15);
    fs.mkdirSync(pendingOf(c), { recursive: true }); // a folder where the file should be: the rename works, the read fails
    const r = run(c, ['--due-acks'], envOf(c));
    assert.equal(r.code, 1, `${r.out}${r.err}`);
    assert.match(r.err, /cannot be read/);
    assert.equal(claimedIn(c).length, 1, 'the claimed entry is kept, not deleted');
  });

  it('W39: a failed write-back exits 1 and keeps the claimed file; after the cause is gone the next run recovers the kept record', async () => {
    const c = caseAt(15);
    fs.mkdirSync(hbOf(c), { recursive: true });
    fs.writeFileSync(pendingOf(c), `${JSON.stringify(rec('Beta', 'bbbbbbbb', 0))}\n${JSON.stringify(rec('Young', 'cccccccc', 12))}\n`);
    const { dueAcks } = await import(pathToFileURL(SEND).href);
    const env = { SEND_WORD_ALLOW_ENV: '1', SEND_WORD_NOW_SEQ: c.seq, SEND_WORD_HEARTBEAT_DIR: hbOf(c) };
    const out = [];
    const err = [];
    const code = dueAcks(env, { out: (s) => out.push(s), err: (s) => err.push(s) }, { afterRead: () => fs.mkdirSync(pendingOf(c)) }); // the pending path becomes a folder: the append fails
    assert.equal(code, 1, `${out.join('')}${err.join('')}`);
    assert.match(err.join(''), /could not be given back/);
    assert.equal(claimedIn(c).length, 1, 'the claimed file keeps the young record');
    fs.rmSync(pendingOf(c), { recursive: true, force: true });
    aged(path.join(hbOf(c), claimedIn(c)[0]), 300);
    const second = dueAcks(env, { out: () => {}, err: () => {} });
    assert.equal(second, 0);
    assert.deepEqual(claimedIn(c), [], 'the leftover was read and removed');
    assert.deepEqual(names(pendingOf(c)), ['Young'], 'the kept record is checkable again');
  });
});

// Card send-word-pending-failure-paths, fix round (CodeRabbit CLI run 1 on head f5fdb6f5: one major, three minor in the claim design).
// Each row names the source change that turns it red:
//   W40  a claim of the same pid left by an earlier call is not overwritten            -> the claim name is claimed-<pid> for every call, and a rename over it deletes the kept records (major)
//   W41  the claim is touched after the rename, so a second run cannot take it as old  -> the rename keeps the old mtime of the pending file (minor)
//   W42  a cleanup failure after the records went back is not a failed give-back        -> the fallback treats a removal error as a failed append (minor)
//   W43  two runs that see one abandoned claim: one acquires it, the other skips it    -> both read the same path, so one run fails on the file the other removed (minor)
describe('W40 to W43 the claim design of --due-acks', () => {
  const T0 = Date.parse(T_CST);
  const caseAt = (minutes) => newCase('x', { clock: [new Date(T0 + minutes * 60_000).toISOString(), new Date(T0 + (minutes + 1) * 60_000).toISOString(), new Date(T0 + (minutes + 2) * 60_000).toISOString()] });
  const hbOf = (c) => path.join(c.dir, 'wake-watch');
  const pendingOf = (c) => path.join(hbOf(c), 'dm-only-pending.jsonl');
  const claimedIn = (c) => (fs.existsSync(hbOf(c)) ? fs.readdirSync(hbOf(c)).filter((n) => /\.claimed-/.test(n)) : []);
  const textOf = (c) => fs.readdirSync(hbOf(c)).filter((n) => /^dm-only-pending\.jsonl/.test(n) && fs.statSync(path.join(hbOf(c), n)).isFile()).map((n) => fs.readFileSync(path.join(hbOf(c), n), 'utf8')).join('');
  const envFor = (c) => ({ SEND_WORD_ALLOW_ENV: '1', SEND_WORD_NOW_SEQ: c.seq, SEND_WORD_HEARTBEAT_DIR: hbOf(c) });
  const aged = (file, secondsAgo) => { const t = new Date(Date.now() - secondsAgo * 1000); fs.utimesSync(file, t, t); };
  const rec = (name, sid8, atMin) => ({ sid8, name, sentAtMs: T0 + atMin * 60_000, lane: 'x' });
  const line = (r) => `${JSON.stringify(r)}\n`;
  const load = async () => (await import(pathToFileURL(SEND).href)).dueAcks;
  const quiet = { out: () => {}, err: () => {} };

  it('W40: a claim of the same pid from an earlier call keeps its records when a new call claims the pending file', async () => {
    const c = caseAt(15);
    fs.mkdirSync(hbOf(c), { recursive: true });
    fs.writeFileSync(`${pendingOf(c)}.claimed-${process.pid}`, line(rec('Kept', 'dddddddd', 12)));
    fs.writeFileSync(pendingOf(c), line(rec('Young', 'cccccccc', 12)));
    const dueAcks = await load();
    const code = dueAcks(envFor(c), quiet);
    assert.equal(code, 0);
    const all = textOf(c);
    assert.match(all, /Kept/, 'the kept record of the earlier claim is still on disk');
    assert.match(all, /Young/);
  });

  it('W41: the claim is fresh after the rename, so a second run does not take it while the first reads', async () => {
    const c = caseAt(15);
    fs.mkdirSync(hbOf(c), { recursive: true });
    fs.writeFileSync(pendingOf(c), line(rec('Beta', 'bbbbbbbb', 0)));
    aged(pendingOf(c), 600); // an old pending file: a rename keeps this mtime
    const dueAcks = await load();
    const inner = { code: null, out: [] };
    let outerClaim = null;
    const code = dueAcks(envFor(c), quiet, {
      afterRead: () => {
        outerClaim = claimedIn(c)[0];
        inner.code = dueAcks({ ...envFor(c) }, { out: (s) => inner.out.push(s), err: () => {} });
      },
    });
    assert.ok(outerClaim, 'the outer run holds a claim while it reads');
    assert.equal(inner.code, 0, 'the second run found nothing it may take');
    assert.deepEqual(inner.out, [], 'the second run named no record');
    assert.equal(code, 4, 'the outer run still names Beta');
  });

  it('W42: a removal error after the records went back says so and does not requeue them', async () => {
    const c = caseAt(15);
    fs.mkdirSync(hbOf(c), { recursive: true });
    fs.writeFileSync(pendingOf(c), line(rec('Young', 'cccccccc', 12)));
    const dueAcks = await load();
    const err = [];
    const code = dueAcks(envFor(c), { out: () => {}, err: (s) => err.push(s) }, {
      afterAppend: () => { // the claim cannot be removed: a folder with a file in it stands where it was
        const claim = path.join(hbOf(c), claimedIn(c)[0]);
        fs.rmSync(claim, { force: true });
        fs.mkdirSync(claim);
        fs.writeFileSync(path.join(claim, 'x'), 'x');
      },
    });
    assert.equal(code, 1);
    assert.match(err.join(''), /could not be removed/);
    assert.doesNotMatch(err.join(''), /could not be given back/);
    assert.equal((textOf(c).match(/Young/g) || []).length, 1, 'the record went back once');
  });

  it('W43: when another run takes the abandoned claim first, this run skips it with no failure and no second report', async () => {
    const c = caseAt(15);
    fs.mkdirSync(hbOf(c), { recursive: true });
    const left = `${pendingOf(c)}.claimed-4242`;
    fs.writeFileSync(left, line(rec('Beta', 'bbbbbbbb', 0)));
    aged(left, 300);
    const dueAcks = await load();
    const inner = { code: null, out: [] };
    let scanned = false;
    const out = [];
    const code = dueAcks(envFor(c), { out: (s) => out.push(s), err: () => {} }, {
      afterScan: () => { scanned = true; inner.code = dueAcks(envFor(c), { out: (s) => inner.out.push(s), err: () => {} }); },
    });
    assert.ok(scanned, 'the scan seam ran');
    assert.equal(inner.code, 4);
    assert.match(inner.out.join(''), /Beta/);
    assert.equal(code, 0, 'the run that lost the race has nothing to read and no failure');
    assert.deepEqual(out, []);
  });
});

// Card send-word-claim-window (CodeRabbit CLI run 2 on send-word-pending-failure-paths, head 47f87f33): two small gaps in the claim of --due-acks.
// Each row names the source change that turns it red:
//   W44  a claim is fresh at the moment of the rename, not only after a later touch  -> the touch runs after the rename, so a second run in that gap reads the old time of the pending file and takes the claim
//   W45  a failed scan of the claim folder exits 1 and prints one line               -> the scan error is swallowed and the run reports nothing (exit 0)
//   W45b a claim folder that does not exist yet is not an error                      -> the scan treats every error alike and fails on the normal first run
describe('W44 and W45 the claim window and the folder scan of --due-acks', () => {
  const T0 = Date.parse(T_CST);
  const caseAt = (minutes) => newCase('x', { clock: [new Date(T0 + minutes * 60_000).toISOString(), new Date(T0 + (minutes + 1) * 60_000).toISOString()] });
  const hbOf = (c) => path.join(c.dir, 'wake-watch');
  const pendingOf = (c) => path.join(hbOf(c), 'dm-only-pending.jsonl');
  const envFor = (c) => ({ SEND_WORD_ALLOW_ENV: '1', SEND_WORD_NOW_SEQ: c.seq, SEND_WORD_HEARTBEAT_DIR: hbOf(c) });
  const load = async () => (await import(pathToFileURL(SEND).href)).dueAcks;

  it('W44: the claim is fresh at the moment of the rename, so no second run can see it as old', async () => {
    const c = caseAt(15);
    fs.mkdirSync(hbOf(c), { recursive: true });
    fs.writeFileSync(pendingOf(c), `${JSON.stringify({ sid8: 'bbbbbbbb', name: 'Beta', sentAtMs: T0, lane: 'x' })}\n`);
    const old = new Date(Date.now() - 600_000);
    fs.utimesSync(pendingOf(c), old, old);
    const dueAcks = await load();
    const ages = [];
    dueAcks(envFor(c), { out: () => {}, err: () => {} }, {
      afterRename: (claim) => { ages.push(Date.now() - fs.statSync(claim).mtimeMs); },
    });
    assert.equal(ages.length, 1, 'the rename seam ran once');
    assert.ok(ages[0] < 5000, `the claim was ${ages[0]} ms old at the rename`);
  });

  it('W45: a failed scan of the claim folder is reported once and the exit is 1', async () => {
    const c = caseAt(15);
    fs.mkdirSync(hbOf(c), { recursive: true });
    const dueAcks = await load();
    const err = [];
    const code = dueAcks(envFor(c), { out: () => {}, err: (s) => err.push(s) }, {
      readdir: () => { throw Object.assign(new Error('access denied'), { code: 'EACCES' }); },
    });
    assert.equal(code, 1);
    assert.equal(err.length, 1);
    assert.match(err.join(''), /cannot be scanned/);
  });

  it('W45b: a claim folder that does not exist yet is the normal first run: exit 0, no line', async () => {
    const c = caseAt(15);
    const dueAcks = await load();
    const err = [];
    const code = dueAcks(envFor(c), { out: () => {}, err: (s) => err.push(s) }, {
      readdir: () => { throw Object.assign(new Error('no folder'), { code: 'ENOENT' }); },
    });
    assert.equal(code, 0);
    assert.deepEqual(err, []);
  });
});

// Card coord-word-receiver-fix: the GATE line names a receiver by its handle (#sid8), so a session name with a colon or a comma no longer breaks it.
describe('W46 the GATE line names the receiver by its handle', () => {
  const COLON_NAME = 'Compaction investigation: lane-context-end-clock built';
  const COMMA_NAME = 'Compaction, investigation';
  const SID_C = 'eeeeeeee-5555-4555-8555-555555555555';
  const boardWith = (name) => [withId(lane('l-9', name), SID_C), lane('l-5', 'Sender')];
  const gateArgs = (c, to) => ['--file', c.file, '--to', to, '--lane', 'x', '--log', c.logFile, '--kind', 'GO', '--head', 'abc1234'];

  it('W46a a name with a colon: the GATE line is to=#sid8 and the say call keeps the full name', () => {
    const c = newCase('Go word at TIME.\n');
    const r = run(c, gateArgs(c, COLON_NAME), { FAKE_BOARD: boardFile(c, boardWith(COLON_NAME)) });
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(gateLinesOf(c.logFile), ['GATE 2026-11-27T14:06-06:00 kind=GO to=#eeeeeeee head=abc1234 ask=-']);
    assert.deepEqual(sayTargets(c), [COLON_NAME]);
  });
  it('W46b a name with a comma: the same', () => {
    const c = newCase('Go word at TIME.\n');
    const r = run(c, gateArgs(c, COMMA_NAME), { FAKE_BOARD: boardFile(c, boardWith(COMMA_NAME)) });
    assert.equal(r.code, 0, r.err);
    assert.match(gateLinesOf(c.logFile)[0], / to=#eeeeeeee /);
  });
  it('W46c a handle given as --to: one say call to the handle, GATE to=#sid8', () => {
    const c = newCase('Go word at TIME.\n');
    const r = run(c, gateArgs(c, '#eeeeeeee'), { FAKE_BOARD: boardFile(c, boardWith(COLON_NAME)) });
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(gateLinesOf(c.logFile), ['GATE 2026-11-27T14:06-06:00 kind=GO to=#eeeeeeee head=abc1234 ask=-']);
    assert.deepEqual(sayTargets(c), ['#eeeeeeee']);
  });
  it('W46d a bad name the board cannot map to an id still refuses (exit 2, nothing sent) and says to give the handle', () => {
    const c = newCase('Go word at TIME.\n');
    const r = run(c, gateArgs(c, COLON_NAME));
    assert.equal(r.code, 2);
    assert.match(r.err, /handle/);
    assert.equal(sayCalls(c).length, 0);
  });
  it('W46e owner-of a lane whose owner name has a colon: GATE to=#sid8', () => {
    const c = newCase('Go word at TIME.\n');
    const r = run(c, ['--file', c.file, '--to', 'owner-of', 'l-9', '--lane', 'x', '--log', c.logFile, '--kind', 'GO'], { FAKE_BOARD: boardFile(c, boardWith(COLON_NAME)) });
    assert.equal(r.code, 0, r.err);
    assert.match(gateLinesOf(c.logFile)[0], / to=#eeeeeeee /);
  });
});

// ---- card sendword-quiet-receiver: one unconfirmed QUIET receiver (no live wake-watch) does not fail the send ----
//   Q1 a holder with no watcher is unconfirmed, every other receiver is confirmed        -> exit 0, the quiet one is named, its copy is still printed
//   Q2 an unconfirmed receiver that HAS a live watcher                                   -> exit 1 (it should have answered)
//   Q3 nobody confirmed the word (every receiver unconfirmed, all quiet)                 -> exit 1
//   Q4 a say that FAILED (exit 3) for a quiet receiver                                   -> exit 1
//   Q5 an unconfirmed quiet receiver and a confirmed one: one say each, never a resend   -> two say calls
describe('Q a quiet receiver does not fail a send that reached the others', () => {
  const BOARD_Q = [withId(lane('l-2', 'Beta'), SID_B1), withId(lane('l-3', 'Gamma'), SID_G), lane('l-5', 'Sender')];
  const gamma = SID_G.slice(0, 8);
  const beta = SID_B1.slice(0, 8);
  async function watch(c, sid) {
    const { realPidStart } = await import(pathToFileURL(path.join(HERE, 'run-lock.mjs')).href);
    const { writeHeartbeat } = await import(pathToFileURL(path.join(HERE, 'lib', 'heartbeat.mjs')).href);
    writeHeartbeat({ sid, pid: process.pid, pidStart: realPidStart(process.pid), now: Date.now() }, { dir: path.join(c.dir, 'wake-watch') });
  }
  const args = (c) => ['--file', c.file, '--to', 'holders', '--lane', 'x', '--log', c.logFile];
  const envOf = (c, extra = {}) => ({ FAKE_BOARD: boardFile(c, BOARD_Q), ...extra });

  it('Q1: exit 0 when only a quiet holder is unconfirmed, and its SendMessage copy is still printed', async () => {
    const c = newCase('Word at TIME.\n');
    await watch(c, SID_B1);
    const r = run(c, args(c), envOf(c, { FAKE_SAY_FAIL: gamma }));
    assert.equal(r.code, 0, r.err);
    assert.match(r.err, /unconfirmed for Gamma/);
    assert.match(r.err, /quiet/i);
    assert.ok(r.out.startsWith(`${MARKER}\n`));
    assert.match(fs.readFileSync(c.logFile, 'utf8'), /UNCONFIRMED: Gamma/);
  });
  it('Q2: exit 1 when the unconfirmed holder has a live watcher', async () => {
    const c = newCase('Word at TIME.\n');
    await watch(c, SID_B1);
    await watch(c, SID_G);
    assert.equal(run(c, args(c), envOf(c, { FAKE_SAY_FAIL: gamma })).code, 1);
  });
  it('Q3: exit 1 when nobody confirmed, though every receiver is quiet', () => {
    const c = newCase('Word at TIME.\n');
    assert.equal(run(c, args(c), envOf(c, { FAKE_SAY_FAIL: `${beta},${gamma}` })).code, 1);
  });
  it('Q4: exit 1 when the say of a quiet holder failed (exit 3), not unconfirmed', () => {
    const c = newCase('Word at TIME.\n');
    assert.equal(run(c, args(c), envOf(c, { FAKE_SAY_FAIL: gamma, FAKE_SAY_EXIT: '3' })).code, 1);
  });
  it('Q5: a quiet unconfirmed holder gets one say call, never a second one', () => {
    const c = newCase('Word at TIME.\n');
    run(c, args(c), envOf(c, { FAKE_SAY_FAIL: gamma }));
    assert.equal(sayCalls(c).length, 2);
  });
});
