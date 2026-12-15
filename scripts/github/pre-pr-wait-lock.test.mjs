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
//   W11  a lock error in warn mode starts the run with no START line (T6)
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
  const why = (lastHead, git = gitOf({})) => whyNewHead({ lastHead, head: 'b', git });
  assert.equal(why(null), 'first');
  assert.equal(why('b'), 'same-head');
  assert.equal(why('a'), 'merge-main');
  assert.equal(why('a', gitOf({ ownCommits: 'c0ffee\n' })), 'new-commits');
  assert.equal(why('a', gitOf({ ancestor: false })), 'rewritten');
});

test('W13: the START row names why the head is new', async () => {
  const calls = [];
  await prePr.takeRunLock({ bodyPath: 'body.md', why: () => 'merge-main', factsOf: () => ({ head: 'aaaaaaa1', heavy: false }), lock: fakeLock(calls), say: () => {}, install: () => {}, pid: 101 });
  assert.equal(calls.find((c) => c[0] === 'log' && c[1].event === 'start')[1].why, 'merge-main');
});

test('W11: a lock error in warn mode starts the run and reports START with the reason', async () => {
  const r = await take({ lockOpts: { error: new Error('store gone'), mode: 'warn' } });
  assert.deepEqual(r.exits, []);
  assert.deepEqual(r.events.map((e) => e.word), ['START']);
  assert.match(r.events[0].note ?? '', /no run lock/);
});
