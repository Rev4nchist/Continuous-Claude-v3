// Card prepr-wait-queue, round 4 (Dave 12-15, "Simpler design"; counsel HOLD at f39b8171, TIGERs T1 to T8).
// pre-pr --wait-lock keeps its four slots. Before the wait it needs fork/main merged into the head. After the grant it reads fork/main again:
// a moved main stops the run before any gate (VOID, exit 75, nothing ran). The script writes the START, END and VOID lane lines and
// the seat line itself. A plain run (no --wait-lock) writes none. No live store, no network: every read is injected.
//
// How it can fail, one test each:
//   W1   a branch name that is no lane, or starts with a dash, still gets lane lines
//   W2   END FAIL, ERROR or VOID text says "push" or "Open PR" (counsel T7)
//   W3   the lane reporter writes no note or no seat line, or hides a failed lane command (T8)
//   W4   a moved, unread or unknown main tip is read as "unchanged"
//   W5   the pre-wait check passes a head that has not merged fork/main, or an unread tip
//   W6   a grant with main unmoved logs no START line to the lane (T8)
//   W7   a grant with main moved runs the gates, or leaves no VOID line (T8)
//   W8   a refused grant, a timeout or a lock error leaves the lane and the seat silent (T8)
//   W9   a plain run (no --wait-lock) writes lane lines
//   W10  END FAIL or an ERROR exit writes a lane line that says push (T7), or writes none (T8)
//   W11  a lock error in warn mode starts the run with no START line (T6), or returns no held run so no END line follows
//   W14  a lock error in warn mode skips the fork/main re-read
//   W15  a plain run in warn mode gets a held run or a lane line
//   W16  the START text is one the wrap table does not count as open, or END and VOID do not close it
//   W17  a refusal before the wait is silent on the lane and the seat; a pass writes a line
//   W18  a git error from the ancestor check reads as "does not contain"
//   W19  readMainTip reads a failed fetch, a bad ref or a short answer as a tip, or refuses a 64 hex name
//   W20  a timed-out grant leaves the lane silent
//   W21  main() does not build the reporter first, use prepareWait, or report an early stop (wiring)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as prePr from './pre-pr.mjs';

const wait = () => import('./lib/prepr-wait.mjs');
const A = 'aaaaaaa1111111111111111111111111111111aa';
const B = 'bbbbbbb2222222222222222222222222222222bb';

/** A lock that records its calls. `grant` is the answer of acquire and waitForGrant. */
function fakeLock(calls, { grant = { granted: true, lines: [], file: 'x.lock', freeGB: 8, loadPct: 10, mode: 'grant' }, error = null, mode = 'grant' } = {}) {
  const answer = async () => { if (error) throw error; return grant; };
  return {
    mode: () => mode,
    acquire: async () => { calls.push(['acquire']); return answer(); },
    waitForGrant: async () => { calls.push(['wait']); return answer(); },
    setPhase: () => {}, setHeavy: () => ({ changed: false }),
    logRun: (row) => calls.push(['log', row]),
  };
}

/** takeRunLock with the new `watch` seams. Returns the calls, the exit codes and the reported lane events. */
async function take({ waitMode = true, tipBefore = A, tipNow = A, lockOpts = {}, watch = true } = {}) {
  const calls = [];
  const exits = [];
  const events = [];
  const said = [];
  await prePr.takeRunLock({
    bodyPath: 'body.md', wait: waitMode, factsOf: () => ({ head: 'ccccccc3', heavy: false }),
    lock: fakeLock(calls, lockOpts), say: (t) => said.push(t), install: () => {}, exit: (c) => exits.push(c), sleep: async () => {}, pid: 101,
    ...(watch ? { watch: { report: (e) => events.push(e), tip: { before: tipBefore, read: () => tipNow } } } : {}),
  });
  return { calls, exits, events, said, starts: calls.filter((c) => c[0] === 'log' && c[1].event === 'start') };
}

test('W1: only a card branch is a lane, and a name that starts with a dash is none', async () => {
  const { laneOfBranch } = await wait();
  assert.equal(laneOfBranch('card/prepr-wait-queue'), 'prepr-wait-queue');
  assert.equal(laneOfBranch('card/-rf'), null);
  assert.equal(laneOfBranch('feature/x'), null);
  assert.equal(laneOfBranch(undefined), null);
});

test('W2: only END PASS tells the builder to push; END FAIL, END ERROR and VOID never do', async () => {
  const { noteText } = await wait();
  const at = new Date('2026-12-15T22:00:00Z');
  const pass = noteText({ word: 'END', result: 'PASS', head: 'abc12345', now: at });
  assert.match(pass, /PRE-PR END PASS abc12345/);
  assert.match(pass, /push/i);
  for (const t of [
    noteText({ word: 'END', result: 'FAIL', failing: 'gate:github-tests', head: 'abc12345', now: at }),
    noteText({ word: 'END', result: 'ERROR', head: 'abc12345', now: at }),
    noteText({ word: 'VOID', reason: 'fork/main moved', head: 'abc12345', now: at }),
  ]) {
    assert.doesNotMatch(t, /push/i, t);
    assert.doesNotMatch(t, /open pr/i, t);
  }
  assert.match(noteText({ word: 'END', result: 'FAIL', failing: 'gate:github-tests', head: 'abc12345', now: at }), /gate:github-tests/);
  assert.match(noteText({ word: 'VOID', reason: 'fork/main moved', head: 'abc12345', now: at }), /PRE-PR VOID .*nothing ran/);
});

test('W3: the reporter writes one lane note and one seat line, and names a lane command that failed', async () => {
  const { laneReporter } = await wait();
  const started = [];
  const said = [];
  // The reporter starts `node <lane cli> note|say ...`: args[0] is the lane CLI path.
  const child = (code) => ({ on: (ev, fn) => { if (ev === 'exit') queueMicrotask(() => fn(code)); }, unref: () => {} });
  const report = laneReporter({ lane: 'x', say: (t) => said.push(t), start: (cmd, args) => { started.push(args.slice(1)); return child(args[1] === 'say' ? 1 : 0); }, now: () => new Date('2026-12-15T22:00:00Z'), cli: 'lane.mjs' });
  report({ word: 'START', head: 'abc12345' });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(started.map((a) => a[0]), ['note', 'say']);
  assert.equal(started[0][1], 'x');
  assert.deepEqual(started[1].slice(-2), ['--to', 'RE Program Seat']);
  assert.ok(said.some((t) => /was not written, send it by hand/.test(t)), 'a failed say command is named');
});

test('W4: main moved, unread or never read is a reason; the same tip is none', async () => {
  const { mainMovedReason } = await wait();
  assert.equal(mainMovedReason({ before: A, now: A }), null);
  assert.match(mainMovedReason({ before: A, now: B }), /aaaaaaa.*bbbbbbb/);
  assert.match(mainMovedReason({ before: A, now: null }), /could not be read/);
  assert.match(mainMovedReason({ before: null, now: A }), /not read before the wait/);
});

test('W5: before the wait, a head that has not merged fork/main, or an unread tip, is refused', async () => {
  const { beforeWaitRefusal } = await wait();
  assert.equal(beforeWaitRefusal({ tip: A, contains: true }), null);
  assert.match(beforeWaitRefusal({ tip: A, contains: false }), /merge fork\/main/);
  assert.match(beforeWaitRefusal({ tip: null, contains: null }), /could not be read/);
});

test('W6: a grant with main unmoved reports START once and runs on', async () => {
  const r = await take();
  assert.deepEqual(r.exits, []);
  assert.deepEqual(r.events.map((e) => e.word), ['START']);
  assert.equal(r.starts.length, 1);
});

test('W7: a grant with main moved stops before any gate: VOID line, exit 75, no START row', async () => {
  const r = await take({ tipNow: B });
  assert.deepEqual(r.exits, [75]);
  assert.deepEqual(r.events.map((e) => e.word), ['VOID']);
  assert.match(r.events[0].reason, /moved/);
  assert.equal(r.starts.length, 0, 'no START row: nothing ran');
});

test('W8: a refused grant, a timeout and a lock error each report VOID and exit 75', async () => {
  const refused = await take({ lockOpts: { grant: { granted: false, lines: ['wait 5 min'], file: null, mode: 'grant' } } });
  assert.deepEqual(refused.exits, [75]);
  assert.deepEqual(refused.events.map((e) => e.word), ['VOID']);
  const broke = await take({ lockOpts: { error: new Error('store gone') } });
  assert.deepEqual(broke.exits, [75]);
  assert.deepEqual(broke.events.map((e) => e.word), ['VOID']);
  assert.match(broke.events[0].reason, /run lock/);
});

test('W9: a plain run, with no --wait-lock, writes no lane line', async () => {
  const r = await take({ waitMode: false, watch: false });
  assert.deepEqual(r.events, []);
  assert.equal(r.starts.length, 1);
});

test('W10: END FAIL and an ERROR exit each write one END line with no push text', async () => {
  const events = [];
  const lock = { logRun: () => {} };
  prePr.reportRunEnd({ pid: 7, head: 'abc12345', run: { ok: false, results: [{ step: 'gate:github-tests', status: 'FAIL' }] }, startedAt: Date.now(), lock, say: () => {}, state: { started: null, ended: false }, report: (e) => events.push(e) });
  assert.deepEqual(events.map((e) => [e.word, e.result, e.failing]), [['END', 'FAIL', 'gate:github-tests']]);
  const errEvents = [];
  const state = { started: { pid: 7, head: 'abc12345', at: Date.now() }, ended: false };
  assert.equal(prePr.endRowAtExit(3, { state, lock, report: (e) => errEvents.push(e) }), true);
  assert.deepEqual(errEvents.map((e) => [e.word, e.result]), [['END', 'ERROR']]);
});

// The why-new-head field of the card (plan item 1): the START row says why the head is new.
test('W12: why a head is new: first, same, merge of main, new commits, rewritten', async () => {
  const { whyNewHead } = await wait();
  const gitOf = ({ ancestor = true, ownCommits = '' }) => (args) => (args[0] === 'merge-base' ? { status: ancestor ? 0 : 1, stdout: '' } : { status: 0, stdout: ownCommits });
  const why = (lastHead, git = gitOf({})) => whyNewHead({ lastHead, head: B, git });
  assert.equal(why(null), 'first');
  assert.equal(why(B), 'same-head');
  assert.equal(why(A), 'merge-main');
  assert.equal(why(A, gitOf({ ownCommits: 'c0ffee\n' })), 'new-commits');
  assert.equal(why(A, gitOf({ ancestor: false })), 'rewritten');
  assert.equal(why('--output=x'), 'first', 'a log value that is no object name never reaches git');
});

test('W13: the START row names why the head is new', async () => {
  const calls = [];
  await prePr.takeRunLock({ bodyPath: 'body.md', why: () => 'merge-main', factsOf: () => ({ head: 'aaaaaaa1', heavy: false }), lock: fakeLock(calls), say: () => {}, install: () => {}, pid: 101 });
  assert.equal(calls.find((c) => c[0] === 'log' && c[1].event === 'start')[1].why, 'merge-main');
});

test('W11: a lock error in warn mode starts the run, reports START, and returns a run that reports its END', async () => {
  const calls = [];
  const events = [];
  const held = await prePr.takeRunLock({
    bodyPath: 'body.md', wait: true, factsOf: () => ({ head: 'ccccccc3', heavy: false }),
    lock: fakeLock(calls, { error: new Error('store gone'), mode: 'warn' }), say: () => {}, install: () => {}, exit: () => {}, sleep: async () => {}, pid: 101,
    watch: { report: (e) => events.push(e), tip: { before: A, read: () => A } },
  });
  assert.deepEqual(events.map((e) => e.word), ['START']);
  assert.match(events[0].note ?? '', /no run lock/);
  // main() writes the END only for a run it holds: START with no END would stay open on the lane and the seat's stall check.
  assert.ok(held, 'a run that reported START returns a held run, so reportRunEnd runs');
  assert.equal(typeof held.onPhase, 'function');
  assert.doesNotThrow(() => held.onPhase('test'));
});

test('W14: a lock error in warn mode still reads fork/main again; a moved main stops the run (VOID, 75, no START)', async () => {
  const calls = [];
  const events = [];
  const exits = [];
  await prePr.takeRunLock({
    bodyPath: 'body.md', wait: true, factsOf: () => ({ head: 'ccccccc3', heavy: false }),
    lock: fakeLock(calls, { error: new Error('store gone'), mode: 'warn' }), say: () => {}, install: () => {}, exit: (c) => exits.push(c), sleep: async () => {}, pid: 101,
    watch: { report: (e) => events.push(e), tip: { before: A, read: () => B } },
  });
  assert.deepEqual(exits, [75]);
  assert.deepEqual(events.map((e) => e.word), ['VOID']);
  assert.match(events[0].reason, /moved/);
});

test('W15: a plain run in warn mode with a lock error returns no held run and writes no lane line', async () => {
  const events = [];
  const held = await prePr.takeRunLock({
    bodyPath: 'body.md', wait: false, factsOf: () => ({ head: 'ccccccc3', heavy: false }),
    lock: fakeLock([], { error: new Error('store gone'), mode: 'warn' }), say: () => {}, install: () => {}, exit: () => {}, sleep: async () => {}, pid: 101,
  });
  assert.equal(held, undefined);
  assert.deepEqual(events, []);
});

test('W16: the START text of the script is one the wrap table counts as an open run, and END or VOID closes it', async () => {
  const { noteText } = await wait();
  const { noteSignals } = await import('../coordination/wrap-all-table.mjs');
  const at = new Date('2026-12-15T22:00:00Z');
  assert.equal(noteSignals(noteText({ word: 'START', head: 'abc12345', now: at })).prePrOpen, true, 'a START with no END is open');
  const both = `${noteText({ word: 'START', head: 'abc12345', now: at })} ${noteText({ word: 'END', result: 'PASS', head: 'abc12345', now: at })}`;
  assert.equal(noteSignals(both).prePrOpen, false);
});

test('W17: before the wait, a refusal reports VOID to the lane and the seat; a pass writes nothing and returns the watch', async () => {
  const { prepareWait } = await wait();
  const gitOf = (status) => (args) => (args[0] === 'merge-base' ? { status, stdout: '' } : { status: 0, stdout: '' });
  const make = (status, tip = A) => {
    const events = [];
    const report = (e) => events.push(e);
    const r = prepareWait({ git: gitOf(status), fetch: () => ({ state: 'ok' }), readTip: () => tip, head: 'ccccccc3', report });
    return { r, events, report };
  };
  const missing = make(1);
  assert.match(missing.r.refused, /merge fork\/main/);
  assert.deepEqual(missing.events.map((e) => e.word), ['VOID']);
  assert.match(missing.events[0].reason, /merge fork\/main/);
  const unread = make(0, null);
  assert.match(unread.r.refused, /could not be read/);
  assert.deepEqual(unread.events.map((e) => e.word), ['VOID']);
  const ok = make(0);
  assert.equal(ok.r.refused, null);
  assert.deepEqual(ok.events, [], 'a pass writes no line: the START comes at the grant');
  assert.equal(ok.r.watch.tip.before, A);
  assert.equal(ok.r.watch.report, ok.report);
  assert.equal(ok.r.watch.tip.read(), A);
});

test('W18: a git error (exit 128) from the ancestor check is "could not be read", not "does not contain"', async () => {
  const { prepareWait } = await wait();
  const git = (args) => (args[0] === 'merge-base' ? { status: 128, stdout: '' } : { status: 0, stdout: '' });
  const r = prepareWait({ git, fetch: () => ({ state: 'ok' }), readTip: () => A, head: 'ccccccc3', report: () => {} });
  assert.match(r.refused, /could not be read/);
  assert.doesNotMatch(r.refused, /merge fork\/main/);
});

test('W19: readMainTip returns null for a failed fetch, a bad ref and a short answer, and takes a 40 or 64 hex name', async () => {
  const { readMainTip } = await wait();
  const rev = (status, stdout) => () => ({ status, stdout });
  const read = (fetch, git) => readMainTip({ git, fetch: () => fetch });
  assert.equal(read({ state: 'failed' }, rev(0, `${A}\n`)), null);
  assert.equal(read({ state: 'ok' }, rev(128, '')), null);
  assert.equal(read({ state: 'ok' }, rev(0, 'abc\n')), null);
  assert.equal(read({ state: 'ok' }, rev(0, `${A}\n`)), A);
  const long = 'a'.repeat(64);
  assert.equal(read({ state: 'ok' }, rev(0, `${long}\n`)), long);
  assert.equal(readMainTip({ git: rev(0, `${A}\n`), fetch: () => { throw new Error('boom'); } }), null);
});

test('W20: a grant that timed out reports VOID and exits 75', async () => {
  const r = await take({ lockOpts: { grant: { granted: false, timedOut: true, lines: [], file: null, mode: 'grant' } } });
  assert.deepEqual(r.exits, [75]);
  assert.deepEqual(r.events.map((e) => e.word), ['VOID']);
});

test('W21: main() builds the reporter and the refusal before the wait (wiring)', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('./pre-pr.mjs', import.meta.url), 'utf8');
  const main = src.slice(src.indexOf('async function main'));
  assert.match(main, /prepareWait\(/, 'main() uses prepareWait before the wait');
  assert.ok(main.indexOf('laneReporter(') < main.indexOf('summaryBeforeLock('), 'the reporter exists before the early stops');
  assert.match(main, /earlyFail[\s\S]{0,400}word: 'VOID'/, 'an early stop on a --wait-lock run reports VOID');
});
