/**
 * wake-watch.test.mjs -- card coord-seat-wake-watch.
 *
 * `node scripts/coordination/wake-watch.mjs` is what a builder starts with run_in_background at each wait (and first after an adopt, a resume or a compact):
 * it waits for the first unread direct message or `say` broadcast above its mark, prints the event line, writes the new mark and exits 0. It keeps a heartbeat
 * file (lib/heartbeat.mjs) while it runs. Exit 75 means the total time (3600 s) passed with no event. The lane.mjs call is injected, so no row needs a database.
 *
 *   WW1  the mark                      -> read from <dir>/<SID8>.mark; the wait gets --after MARK, or no --after with no mark; a damaged mark is no mark
 *   WW2  an event                      -> exit 0 and the line, the new mark written, the heartbeat removed
 *   WW3  exit 75 from one wait         -> waits again with the same mark, until an event or the total time
 *   WW4  the total time                -> the last wait gets only the time that is left; the result is 75; the heartbeat is removed
 *   WW5  the heartbeat                 -> a live file while it waits (this pid, the real start time), refreshed every beat, removed at the end
 *   WW6  another exit code             -> returned as it is, the mark kept, the heartbeat removed
 *   WW7  a line with no event id       -> exit 1, the mark kept
 *   WW8  the CLI                       -> prints the line, writes the mark, passes --after, needs a session id (exit 2 without)
 *   WW9  a killed watcher              -> leaves a file that the reader of the send-word card reads as dead
 *   WW10 the seams                     -> read only when WAKE_WATCH_ALLOW_ENV is exactly "1"
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { realPidStart } from './run-lock.mjs';
import { heartbeatPath, isLive } from './lib/heartbeat.mjs';
import { markPath, readMark, runWatch, TOTAL_S, WAIT_S } from './wake-watch.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WATCH = path.join(HERE, 'wake-watch.mjs');
const SID = 'eeeeeeee-5555-4555-8555-555555555555';
const SID8 = 'eeeeeeee';
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wake-watch-test-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LINE = (id) => `inbox wait: event ${id} from Seat #1dcd1fc7 kind note\n`;
const own = () => ({ pid: process.pid, pidStart: realPidStart(process.pid) });
/** A fake clock for the total time: every wait that runs advances it by what the wait was given, as a wait that ends in a time-out does. */
function clock() { let t = 1_000_000; return { now: () => t, advance: (ms) => { t += ms; } }; }
function fakeWait(script, clk) {
  const calls = [];
  const fn = async (args) => {
    calls.push(args);
    const step = script[Math.min(calls.length - 1, script.length - 1)];
    if (clk && step.code === 75) clk.advance(args.timeoutS * 1000);
    if (step.delay) await sleep(step.delay);
    return { code: step.code, out: step.out ?? '', err: step.err ?? '' };
  };
  fn.calls = calls;
  return fn;
}
const watch = (dir, runWait, extra = {}) => runWatch({ sid: SID, dir, runWait, heartbeatMs: 20, ...own(), ...extra });

describe('WW1 the mark', () => {
  it('constants: 3600 s in all, waits of at most 600 s', () => {
    assert.equal(TOTAL_S, 3600);
    assert.equal(WAIT_S, 600);
  });
  it('no mark file: the wait gets no --after; a mark file: the wait gets --after with that id', async () => {
    const dir = tmpDir();
    const a = fakeWait([{ code: 0, out: LINE(7) }]);
    await watch(dir, a);
    assert.equal(a.calls[0].afterId, null);
    assert.equal(a.calls[0].timeoutS, 600);
    fs.writeFileSync(markPath(SID8, dir), '41');
    const b = fakeWait([{ code: 0, out: LINE(50) }]);
    await watch(dir, b);
    assert.equal(b.calls[0].afterId, '41');
  });
  it('a damaged mark is no mark: letters, zero, a decimal, a negative, an empty file, a huge number', async () => {
    for (const bad of ['abc', '0', '1.5', '-4', '', '   ', '12345678901234567890', '4 1']) {
      const dir = tmpDir();
      fs.writeFileSync(markPath(SID8, dir), bad);
      assert.equal(readMark(SID8, dir), null, JSON.stringify(bad));
      const w = fakeWait([{ code: 0, out: LINE(9) }]);
      await watch(dir, w);
      assert.equal(w.calls[0].afterId, null, JSON.stringify(bad));
    }
  });
  it('a mark with a trailing newline is read', () => {
    const dir = tmpDir();
    fs.writeFileSync(markPath(SID8, dir), '41\n');
    assert.equal(readMark(SID8, dir), '41');
  });
});

describe('WW2 an event', () => {
  it('exit 0 with the line, the new mark written whole, the heartbeat removed', async () => {
    const dir = tmpDir();
    const r = await watch(dir, fakeWait([{ code: 0, out: LINE(57) }]));
    assert.equal(r.code, 0);
    assert.equal(r.eventId, '57');
    assert.equal(r.line, LINE(57).trim());
    assert.equal(fs.readFileSync(markPath(SID8, dir), 'utf8'), '57');
    assert.deepEqual(fs.readdirSync(dir).sort(), [`${SID8}.mark`], 'no heartbeat and no temp file is left');
  });
  it('the next watch starts from the new mark', async () => {
    const dir = tmpDir();
    await watch(dir, fakeWait([{ code: 0, out: LINE(57) }]));
    const w = fakeWait([{ code: 0, out: LINE(60) }]);
    await watch(dir, w);
    assert.equal(w.calls[0].afterId, '57');
  });
});

describe('WW3 exit 75 from one wait', () => {
  it('waits again with the same mark until an event comes', async () => {
    const dir = tmpDir();
    fs.writeFileSync(markPath(SID8, dir), '41');
    const clk = clock();
    const w = fakeWait([{ code: 75 }, { code: 75 }, { code: 0, out: LINE(77) }], clk);
    const r = await watch(dir, w, { now: clk.now });
    assert.equal(r.code, 0);
    assert.equal(w.calls.length, 3);
    assert.deepEqual(w.calls.map((c) => c.afterId), ['41', '41', '41']);
    assert.equal(fs.readFileSync(markPath(SID8, dir), 'utf8'), '77');
  });
});

describe('WW4 the total time', () => {
  it('the last wait gets only the time that is left, and the result is 75', async () => {
    const dir = tmpDir();
    const clk = clock();
    const w = fakeWait([{ code: 75 }], clk);
    const r = await watch(dir, w, { now: clk.now, totalS: 1500, waitS: 600 });
    assert.equal(r.code, 75);
    assert.deepEqual(w.calls.map((c) => c.timeoutS), [600, 600, 300]);
    assert.deepEqual(fs.readdirSync(dir), [], 'the heartbeat is removed and no mark is written');
  });
  it('a total under one wait gives one wait of that length', async () => {
    const dir = tmpDir();
    const clk = clock();
    const w = fakeWait([{ code: 75 }], clk);
    await watch(dir, w, { now: clk.now, totalS: 45, waitS: 600 });
    assert.deepEqual(w.calls.map((c) => c.timeoutS), [45]);
  });
});

// On Windows a rename over a file that a reader has open can fail for a moment, and a reader that sees no file calls the session dead (a doubt is dead): the test reads again.
// It polls up to 3 s for a file that parses and, when `accept` is given, passes it (a later beat).
async function readBeat(file, accept = () => true) {
  const until = Date.now() + 3000;
  while (Date.now() < until) {
    try { const beat = JSON.parse(fs.readFileSync(file, 'utf8')); if (accept(beat)) return beat; } catch { /* the file is not there yet or is mid-rename */ }
    await sleep(10);
  }
  throw new Error('no heartbeat file (or no later beat) in 3 s');
}

describe('WW5 the heartbeat', () => {
  it('is a live file while the wait runs, is refreshed each beat, and is gone after it', async () => {
    const dir = tmpDir();
    // No fixed sleep decides the result: under load the first file or the next beat can come late, so each read polls up to 3 s (the wait outlasts a normal run of both).
    const w = fakeWait([{ code: 0, out: LINE(3), delay: 4500 }]);
    const done = watch(dir, w);
    const first = await readBeat(heartbeatPath(SID8, dir));
    assert.equal(isLive(SID8, { dir }).live, true, 'live while it waits');
    assert.equal(first.sid, SID);
    assert.equal(first.pid, process.pid);
    const later = await readBeat(heartbeatPath(SID8, dir), (b) => b.beatAt > first.beatAt);
    assert.ok(later.beatAt > first.beatAt, 'a later beat');
    await done;
    assert.equal(fs.existsSync(heartbeatPath(SID8, dir)), false);
    assert.equal(isLive(SID8, { dir }).live, false);
  });
  it('the first beat is written before the first wait starts', async () => {
    const dir = tmpDir();
    let seen = null;
    await watch(dir, async () => { seen = fs.existsSync(heartbeatPath(SID8, dir)); return { code: 0, out: LINE(1), err: '' }; });
    assert.equal(seen, true);
  });
});

describe('WW6 another exit code', () => {
  it('is returned as it is; the mark is kept and the heartbeat removed', async () => {
    const dir = tmpDir();
    fs.writeFileSync(markPath(SID8, dir), '41');
    const r = await watch(dir, fakeWait([{ code: 1, err: 'usage: bad' }]));
    assert.equal(r.code, 1);
    assert.match(r.err, /usage: bad/);
    assert.equal(fs.readFileSync(markPath(SID8, dir), 'utf8'), '41');
    assert.deepEqual(fs.readdirSync(dir), [`${SID8}.mark`]);
  });
});

describe('WW7 a line with no event id', () => {
  it('exit code 0 from the wait but no id in the text: exit 1, the mark kept', async () => {
    const dir = tmpDir();
    fs.writeFileSync(markPath(SID8, dir), '41');
    const r = await watch(dir, fakeWait([{ code: 0, out: 'something else\n' }]));
    assert.equal(r.code, 1);
    assert.equal(fs.readFileSync(markPath(SID8, dir), 'utf8'), '41');
  });
});

// The CLI: a fake lane.mjs stands in for the real one. Seams are read only when WAKE_WATCH_ALLOW_ENV is exactly "1".
const FAKE_LANE = `
import fs from 'node:fs';
import path from 'node:path';
const argv = process.argv.slice(2);
fs.appendFileSync(path.join(process.env.FAKE_DIR, 'calls.jsonl'), JSON.stringify(argv) + '\\n');
if (process.env.FAKE_SLEEP) await new Promise((r) => setTimeout(r, Number(process.env.FAKE_SLEEP)));
if (process.env.FAKE_EXIT === '75') { console.error('inbox wait: no new event in 1 s'); process.exit(75); }
console.log('inbox wait: event 9 from Seat #1dcd1fc7 kind note');
`;
function cliCase() {
  const dir = tmpDir();
  const lane = path.join(dir, 'fake-lane.mjs');
  fs.writeFileSync(lane, FAKE_LANE);
  const hb = path.join(dir, 'wake-watch');
  const env = { ...process.env, WAKE_WATCH_ALLOW_ENV: '1', WAKE_WATCH_LANE_CLI: lane, WAKE_WATCH_DIR: hb, FAKE_DIR: dir, CLAUDE_CODE_SESSION_ID: SID };
  const calls = () => (fs.existsSync(path.join(dir, 'calls.jsonl')) ? fs.readFileSync(path.join(dir, 'calls.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { dir, hb, env, calls };
}

describe('WW8 the CLI', () => {
  it('prints the event line, writes the mark, passes --after from the mark, exits 0', () => {
    const c = cliCase();
    fs.mkdirSync(c.hb, { recursive: true });
    fs.writeFileSync(markPath(SID8, c.hb), '4');
    const r = spawnSync(process.execPath, [WATCH], { env: c.env, encoding: 'utf8', timeout: 30000 });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), 'inbox wait: event 9 from Seat #1dcd1fc7 kind note');
    assert.equal(fs.readFileSync(markPath(SID8, c.hb), 'utf8'), '9');
    assert.deepEqual(c.calls(), [['inbox', '--wait', '--timeout', '600', '--after', '4']]);
    assert.equal(fs.existsSync(heartbeatPath(SID8, c.hb)), false);
  });
  it('no mark: no --after on the call', () => {
    const c = cliCase();
    const r = spawnSync(process.execPath, [WATCH], { env: c.env, encoding: 'utf8', timeout: 30000 });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(c.calls(), [['inbox', '--wait', '--timeout', '600']]);
  });
  it('--total N: the wait gets at most N seconds, and the end of the time is exit 75 with one line on stderr and nothing on stdout', () => {
    const c = cliCase();
    const r = spawnSync(process.execPath, [WATCH, '--total', '1'], { env: { ...c.env, FAKE_EXIT: '75' }, encoding: 'utf8', timeout: 30000 });
    assert.equal(r.status, 75, r.stderr);
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /wake-watch: no event in 1 s/);
    assert.deepEqual(c.calls().map((a) => a[3]), ['1']);
  });
  it('no session id is a usage error (exit 2) and no call is made', () => {
    const c = cliCase();
    const env = { ...c.env };
    delete env.CLAUDE_CODE_SESSION_ID;
    const r = spawnSync(process.execPath, [WATCH], { env, encoding: 'utf8', timeout: 30000 });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /usage|session/i);
    assert.deepEqual(c.calls(), []);
  });
  it('a bad --total (0, 3601, letters, the equals form) is a usage error (exit 2)', () => {
    const c = cliCase();
    for (const args of [['--total', '0'], ['--total', '3601'], ['--total', 'abc'], ['--total=5'], ['--total'], ['--nope']]) {
      const r = spawnSync(process.execPath, [WATCH, ...args], { env: c.env, encoding: 'utf8', timeout: 30000 });
      assert.equal(r.status, 2, `${args.join(' ')}: ${r.stderr}`);
    }
    assert.deepEqual(c.calls(), []);
  });
});

describe('WW9 a killed watcher', () => {
  it('leaves its heartbeat file, and the reader reads it as dead (the pid is gone)', async () => {
    const c = cliCase();
    const child = spawn(process.execPath, [WATCH], { env: { ...c.env, FAKE_SLEEP: '8000' }, stdio: 'ignore' });
    const file = heartbeatPath(SID8, c.hb);
    const until = Date.now() + 10000;
    while (!fs.existsSync(file) && Date.now() < until) await sleep(50);
    assert.equal(fs.existsSync(file), true, 'the watcher wrote its heartbeat');
    assert.equal(isLive(SID8, { dir: c.hb }).live, true, 'live while it runs');
    child.kill('SIGKILL');
    await new Promise((r) => child.on('close', r));
    assert.equal(fs.existsSync(file), true, 'a killed watcher cannot remove its file');
    const after = isLive(SID8, { dir: c.hb });
    assert.equal(after.live, false);
    assert.match(after.reason, /gone|pid-reused|stale/);
  });
  it('a watcher that ends on its own removes the file', async () => {
    const c = cliCase();
    const r = spawnSync(process.execPath, [WATCH], { env: c.env, encoding: 'utf8', timeout: 30000 });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.existsSync(heartbeatPath(SID8, c.hb)), false);
  });
});

describe('WW11 the probe refuses a database that is not a scratch one', () => {
  it('wake-watch-probe.mjs with a live-looking url exits 1 before it opens a connection', () => {
    const r = spawnSync(process.execPath, [path.join(HERE, 'wake-watch-probe.mjs'), '--skip-banner'], {
      env: { ...process.env, WAKE_WATCH_PROBE_URL: 'postgresql://postgres:postgres@127.0.0.1:5432/continuous_claude' }, encoding: 'utf8', timeout: 30000,
    });
    assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /FAIL 6 SCRATCH/);
    assert.doesNotMatch(r.stdout, /PASS 1 WOKE/);
  });
});

// Fix round 1 (CodeRabbit CLI run 1 on e79f64e1). Each row names the source change that turns it red.
//   WW12 a mark that cannot be written still prints the event line     -> runWatch lets the writeMark error escape and the line is lost
//   WW13 the heartbeat, the mark and the cleanup share one file name   -> a session id in capitals gives a heartbeat file name in capitals (a cleanup on a case-sensitive disk misses it)
//   WW14 the banner counters (pure)                                    -> the scope column counts something else than the scope lines of the peers
describe('WW12 a mark that cannot be written', () => {
  it('the event line is still returned (exit 0) with the mark error, and no temp file is left', async () => {
    const dir = tmpDir();
    fs.mkdirSync(markPath(SID8, dir), { recursive: true }); // a folder where the mark file should be: the rename fails
    const r = await watch(dir, fakeWait([{ code: 0, out: LINE(57) }]));
    assert.equal(r.code, 0);
    assert.equal(r.eventId, '57');
    assert.equal(r.line, LINE(57).trim());
    assert.equal(typeof r.markError, 'string');
    assert.deepEqual(fs.readdirSync(dir), [`${SID8}.mark`], 'only the folder is there: no heartbeat and no temp file');
  });
  it('the CLI prints the line, names the mark error on stderr and exits 0', () => {
    const c = cliCase();
    fs.mkdirSync(markPath(SID8, c.hb), { recursive: true });
    const r = spawnSync(process.execPath, [WATCH], { env: c.env, encoding: 'utf8', timeout: 30000 });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), 'inbox wait: event 9 from Seat #1dcd1fc7 kind note');
    assert.match(r.stderr, /mark was NOT written/);
  });
});

describe('WW13 one file name for the heartbeat, the mark and the cleanup', () => {
  it('a session id in capitals gives lower case names, and the heartbeat is removed at the end', async () => {
    const dir = tmpDir();
    const w = fakeWait([{ code: 0, out: LINE(5), delay: 300 }]);
    const done = runWatch({ sid: SID.toUpperCase(), dir, runWait: w, heartbeatMs: 20, ...own() });
    await sleep(100);
    assert.deepEqual(fs.readdirSync(dir).sort(), [`${SID8}.json`], 'the heartbeat file name is lower case');
    await done;
    assert.deepEqual(fs.readdirSync(dir).sort(), [`${SID8}.mark`]);
  });
});

describe('WW14 the banner counters', () => {
  it('count the DM lines, the waiting DMs, the +N more peers line and the smallest peer scope; a collapsed header reads 0 peer scopes', async () => {
    const { readText } = await import('./wake-watch-banner.mjs');
    const full = [
      'SEAT: #aaaaaaaa', '## Lane board b (concurrent sessions on this board)', 'You hold: -- l-1', 'Other live sessions and their scope — do not edit inside these:',
      '  #bbbbbbbb holds l-2', `     scope: ${'x'.repeat(30)}`, '  #cccccccc holds l-3', `     scope: ${'y'.repeat(12)}`, '  +3 more sessions', '',
      '## 6 lane update(s) since you last looked', '- #bbbbbbbb note [l-2] (direct to you): one', '- #cccccccc note [l-3] (direct to you): two',
      '  (4 more unread, 3 direct to you. Later prompts show them, oldest first, or run: node x inbox)',
    ].join('\n');
    const a = readText('builder', 5, full, 0);
    assert.equal(a.shown, 2);
    assert.equal(a.waiting, 3);
    assert.equal(a.more, '3');
    assert.equal(a.scopeLines, 2);
    assert.equal(a.scope, 12);
    assert.equal(a.cut, '-');
    const collapsed = readText('seat', 5, 'SEAT: #aaaaaaaa\n  #bbbbbbbb holds l-2\n     scopes: node x board\n', 0);
    assert.equal(collapsed.scopeLines, 0);
    assert.equal(collapsed.scope, 0);
    assert.equal(readText('b', 1, 'CUT, NOT READ: 41, 42\nbody', 0).cut, '41, 42');
  });
});

// Card send-word-pending-failure-paths, item 3 (CodeRabbit CLI run 2): the banner row must not pass when the hook exits nonzero but printed text.
// Change that breaks it: measureBanner calls a text with a failed exit status a good reading.
describe('WW15 the banner row reads the exit status of the hook', () => {
  it('a hook that prints text but exits 1 makes the row fail and the detail names it', async () => {
    const { measureBanner } = await import('./wake-watch-banner.mjs');
    const dir = tmpDir();
    const hook = path.join(dir, 'fake-hook.mjs');
    fs.writeFileSync(hook, `process.stdout.write(JSON.stringify({ hookSpecificOutput: { additionalContext: 'SEAT: #aaaaaaaa\\nsome banner text' } })); process.exit(1);\n`);
    const fakeDb = { query: async () => ({ rows: [] }) };
    const r = await measureBanner({ db: fakeDb, url: 'postgresql://x@127.0.0.1:1/scratch', repo: dir, registry: path.join(dir, 'registry.json'), tmp: dir, board: 'b', seat: 'aaaaaaaa-0000-4000-8000-000000000000', hook });
    assert.equal(r.ok, false);
    assert.match(r.detail, /exit/);
  });
  it('a hook that exits 0 with text still passes', async () => {
    const { measureBanner } = await import('./wake-watch-banner.mjs');
    const dir = tmpDir();
    const hook = path.join(dir, 'fake-hook.mjs');
    fs.writeFileSync(hook, `process.stdout.write(JSON.stringify({ hookSpecificOutput: { additionalContext: 'SEAT: #aaaaaaaa\\nsome banner text' } }));\n`);
    const fakeDb = { query: async () => ({ rows: [] }) };
    const r = await measureBanner({ db: fakeDb, url: 'postgresql://x@127.0.0.1:1/scratch', repo: dir, registry: path.join(dir, 'registry.json'), tmp: dir, board: 'b', seat: 'aaaaaaaa-0000-4000-8000-000000000000', hook });
    assert.equal(r.ok, true, r.detail);
  });
});

describe('WW10 the seams', () => {
  it('WAKE_WATCH_LANE_CLI and WAKE_WATCH_DIR are ignored unless WAKE_WATCH_ALLOW_ENV is exactly 1', () => {
    const c = cliCase();
    const env = { ...c.env, WAKE_WATCH_ALLOW_ENV: 'yes', HOME: c.dir, USERPROFILE: c.dir };
    const r = spawnSync(process.execPath, [WATCH, '--total', '1'], { env, encoding: 'utf8', timeout: 30000 });
    assert.deepEqual(c.calls(), [], 'the fake lane was not run');
    assert.equal(fs.existsSync(c.hb), false, 'the injected folder was not used');
    assert.notEqual(r.status, undefined);
  });
});
