// Card prepr-wait-queue: a builder arms a ready head (--queue). The run waits for the one slot, then merges main, runs the
// V7.10 check and writes START and END itself. Design: .claudedocs/e2e-prepr-wait-queue/plan.md.
// No live store, no real gate, no network: the lock store is a temp folder and every machine read is injected.
//
// How it can fail, one test each:
//   two at once     an armed run is granted beside a running pre-pr, because LIMITS allows 4
//   no merge        the grant logs START on the old head, with no merge of main
//   merge conflict  a failed merge or V7.10 check still logs START and runs the gates
//   gives up        a waiter behind a long queue ends after 60 minutes
//   silent run      the seat gets no START line with the merged head
//   unsafe head     a HIGH, CRITICAL, unknown-band or head-bound-tap card is armed
//   no cause        the START row does not say why the head is new
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as prePr from './pre-pr.mjs';
import { acquire, releaseSync, waitForGrant } from '../coordination/run-lock.mjs';
import * as armedLib from './lib/prepr-armed.mjs';
import { mergeBase } from './lib/merge-base.mjs';
import { openStarts } from './land-wrap.mjs';

const T0 = Date.parse('2026-12-10T23:00:00Z');
const made = [];
after(() => { for (const p of made) { try { rmSync(p, { recursive: true, force: true }); } catch { /* a leftover shows in the folder count */ } } });

/** A lock store in a temp folder, in grant mode with the live limits (4 and 4). */
function store() {
  const dir = mkdtempSync(join(tmpdir(), 'prepr-queue-'));
  made.push(dir);
  writeFileSync(join(dir, 'MODE'), 'grant');
  writeFileSync(join(dir, 'LIMITS'), '{"test":4,"heavy":4}');
  const alive = new Map([[100, 1100], [101, 1101], [9000, 9900]]);
  return {
    dir, alive,
    d: { dir, now: () => T0, sleep: async () => {}, samples: async () => ({ free: [8, 8, 8], load: [10, 10, 10] }), pidStart: (pid) => alive.get(pid) ?? null, prePrProcs: () => [], selfPid: 9000 },
  };
}

test('an armed run is not granted beside a running pre-pr, although LIMITS allows 4', async () => {
  const s = store();
  assert.equal((await acquire({ kind: 'pre-pr', pid: 100, holder: 'running' }, s.d)).granted, true);
  const armed = await acquire({ kind: 'pre-pr', pid: 101, holder: 'armed', maxRunning: 1, wait: true }, s.d);
  assert.equal(armed.granted, false, 'maxRunning 1 holds the armed run while pid 100 is in its test phase');
});

/** takeRunLock with a lock that grants at once. It records the calls in order. */
function fakeLock(calls) {
  const grant = { granted: true, lines: [], file: 'x.lock', freeGB: 8, loadPct: 10, mode: 'grant' };
  return {
    mode: () => 'grant',
    acquire: async () => grant,
    waitForGrant: async (opts, deps, limits) => { calls.push(['wait', typeof opts === 'function' ? opts() : opts, limits]); return grant; },
    setPhase: () => {}, setHeavy: () => ({ changed: false }),
    logRun: (row) => calls.push(['log', row]),
  };
}

async function arm({ mergeOk = true } = {}) {
  const calls = [];
  const exits = [];
  let head = 'aaaaaaa1';
  const queue = {
    maxWaitMs: 4 * 60 * 60_000,
    merge: async () => { calls.push(['merge']); if (mergeOk) head = 'bbbbbbb2'; return mergeOk ? { ok: true, lines: [] } : { ok: false, lines: ['merge-base: REFUSED conflict in a.mjs'] }; },
    report: (event) => calls.push(['report', event]),
  };
  await prePr.takeRunLock({ bodyPath: 'body.md', wait: true, queue, factsOf: () => ({ head, heavy: false }), lock: fakeLock(calls), say: () => {}, install: () => {}, exit: (code) => exits.push(code), pid: 101 });
  const starts = calls.filter((c) => c[0] === 'log' && c[1].event === 'start').map((c) => c[1]);
  return { calls, exits, starts };
}

test('on grant: main is merged first, then START names the merged head', async () => {
  const { calls, starts } = await arm();
  assert.equal(calls.filter((c) => c[0] === 'merge').length, 1, 'the merge ran once');
  assert.equal(starts.length, 1);
  assert.equal(starts[0].head, 'bbbbbbb2', 'START names the head after the merge');
});

test('a refused merge or V7.10 check ends with exit 1 and no START row', async () => {
  const { exits, starts } = await arm({ mergeOk: false });
  assert.deepEqual(exits, [1]);
  assert.equal(starts.length, 0);
});

test('an armed run waits with its own limit of 4 hours, not 60 minutes', async () => {
  const { calls } = await arm();
  const wait = calls.find((c) => c[0] === 'wait');
  assert.equal(wait[2]?.maxMs, 4 * 60 * 60_000);
  assert.equal(wait[1].maxRunning, 1);
});

test('the armed run reports START with the merged head for the lane line', async () => {
  const { calls } = await arm();
  const start = calls.find((c) => c[0] === 'report')?.[1];
  assert.deepEqual(start && { word: start.word, head: start.head }, { word: 'START', head: 'bbbbbbb2' });
});

// The arm refusals. Each row is one head that must keep today's flow.
const SAFE = { band: { band: 'MID', tapFiles: [] }, goRow: { head: 'a' }, v710Exit: 0, capFlag: false, run2: false };
const REFUSED = [
  ['band HIGH', { band: { band: 'HIGH', tapFiles: [] } }],
  ['band CRITICAL', { band: { band: 'CRITICAL', tapFiles: [] } }],
  ['band not known', { band: null }],
  ['a tap-list file', { band: { band: 'MID', tapFiles: ['.claude/hooks/src/x-guard.ts'] } }],
  ['no GO row', { goRow: null }],
  ['V7.10 fails now', { v710Exit: 1 }],
  ['a cap flag', { capFlag: true }],
  ['CLI run 2 in play', { run2: true }],
];

test('arm refusals: a safe MID head is armed, each unsafe head gets a reason', () => {
  assert.equal(typeof prePr.queueRefusal, 'function', 'pre-pr.mjs exports queueRefusal');
  assert.equal(prePr.queueRefusal(SAFE), null);
  for (const [name, change] of REFUSED) assert.equal(typeof prePr.queueRefusal({ ...SAFE, ...change }), 'string', name);
});

/** A git that answers the two reads of whyNewHead. */
const gitOf = ({ ancestor = true, ownCommits = '' }) => (args) => (args[0] === 'merge-base' ? { status: ancestor ? 0 : 1, stdout: '' } : { status: 0, stdout: ownCommits });

test('why a head is new: first, same, merge of main, new commits, rewritten', () => {
  assert.equal(typeof prePr.whyNewHead, 'function', 'pre-pr.mjs exports whyNewHead');
  const why = (lastHead, git = gitOf({})) => prePr.whyNewHead({ lastHead, head: 'b', git });
  assert.equal(why(null), 'first');
  assert.equal(why('b'), 'same-head');
  assert.equal(why('a'), 'merge-main');
  assert.equal(why('a', gitOf({ ownCommits: 'c0ffee\n' })), 'new-commits');
  assert.equal(why('a', gitOf({ ancestor: false })), 'rewritten');
});

test('two queued heads run back to back: the second is granted within 90 s of the release', async () => {
  const s = store();
  let now = T0;
  let releasedAt = null;
  const deps = { ...s.d, now: () => now, sleep: async (ms) => {
    now += ms;
    if (!releasedAt && now - T0 >= 5 * 60_000) { releasedAt = now; releaseSync({ pid: 100, kind: 'pre-pr' }, s.d); }
  } };
  assert.equal((await acquire({ kind: 'pre-pr', pid: 100, holder: 'first' }, deps)).granted, true);
  const r = await waitForGrant({ kind: 'pre-pr', pid: 101, holder: 'second', maxRunning: 1 }, deps, { maxMs: 4 * 60 * 60_000 });
  assert.equal(r.granted, true);
  assert.ok(releasedAt !== null && now >= releasedAt, 'not before the first run freed its place');
  assert.ok(now - releasedAt <= 90_000, `idle gap ${(now - releasedAt) / 1000} s`);
});

test('the START row names why the head is new', async () => {
  const calls = [];
  await prePr.takeRunLock({ bodyPath: 'body.md', why: () => 'merge-main', factsOf: () => ({ head: 'aaaaaaa1', heavy: false }), lock: fakeLock(calls), say: () => {}, install: () => {}, pid: 101 });
  assert.equal(calls.find((c) => c[0] === 'log' && c[1].event === 'start')[1].why, 'merge-main');
});

test('the lane lines are the words land-wrap reads, and a failed write is printed', () => {
  const sent = [];
  const said = [];
  const handles = [];
  const start = (cmd, args) => { sent.push(args.slice(1)); const h = { on: (ev, fn) => { h[ev] = fn; }, unref: () => {} }; handles.push(h); return h; };
  const report = armedLib.laneReporter({ lane: 'card-x', say: (l) => said.push(l), start });
  report({ word: 'START', head: 'bbbbbbb2' });
  assert.equal(openStarts([{ id: 'card-x', state: 'active', note: sent[0][2] }]).length, 1, 'START reads as an open run');
  assert.equal(sent[1][0], 'say');
  handles[0].exit(0);
  handles[1].exit(1);
  assert.equal(said.length, 1, 'the failed say is printed when its command ends');
  report({ word: 'END', head: 'bbbbbbb2', result: 'PASS' });
  assert.deepEqual(openStarts([{ id: 'card-x', state: 'active', note: sent[2][2] }]), [], 'END closes it');
});

test('a run stopped by an error still writes its END line', () => {
  const lines = [];
  prePr.endRowAtExit(3, { state: { started: { pid: 1, head: 'bbbbbbb2', at: T0, report: (e) => lines.push(e) }, ended: false }, lock: { logRun: () => {} } });
  assert.deepEqual(lines, [{ word: 'END', head: 'bbbbbbb2', result: 'ERROR' }]);
});

// Card prepr-wait-queue, round 2 (review 2026-12-11, Dave's yes 12-15, seat ruling B). Each row names the failure it catches.
//   own-limit block   an armed waiter that only its own maxRunning 1 holds keeps every newer plain pre-pr behind it
//   queue order       the fix above must not let a newer run pass an older waiter that the global limit holds
//   moved head        the grant merges main although the branch or head is no longer the armed one
//   touched file      the grant merges main although main changed scripts, the router config, a guard or a critical file
//   blind read        a change-set read that failed reads as "nothing touched"
//   blocking lane     two lane calls of up to 30 s each run before the END row and the lock release
//   bad lane name     a branch card/-x is read as lane -x
//   other base        --queue arms against a base other than main, but V7.10 always uses fork/main

test('an armed waiter that only its own limit of 1 holds does not block a newer plain pre-pr', async () => {
  const s = store();
  s.alive.set(102, 1102);
  assert.equal((await acquire({ kind: 'pre-pr', pid: 100, holder: 'running' }, s.d)).granted, true);
  const armed = await acquire({ kind: 'pre-pr', pid: 101, holder: 'armed', maxRunning: 1, wait: true }, s.d);
  assert.equal(armed.granted, false, 'the armed run waits for its own limit');
  const plain = await acquire({ kind: 'pre-pr', pid: 102, holder: 'plain', wait: true }, s.d);
  assert.equal(plain.granted, true, 'LIMITS allows 4 and one run is in its test phase: the plain run is granted');
});

test('a plain waiter that the global limit holds still keeps its place ahead of a newer run', async () => {
  const s = store();
  s.alive.set(102, 1102);
  writeFileSync(join(s.dir, 'LIMITS'), '{"test":1,"heavy":4}');
  assert.equal((await acquire({ kind: 'pre-pr', pid: 100, holder: 'running' }, s.d)).granted, true);
  assert.equal((await acquire({ kind: 'pre-pr', pid: 101, holder: 'older', wait: true }, s.d)).granted, false);
  const newer = await acquire({ kind: 'pre-pr', pid: 102, holder: 'newer', wait: true }, s.d);
  assert.equal(newer.granted, false, 'the older waiter comes first');
  assert.ok(newer.keys?.includes('queue') || /older waiter/.test((newer.lines ?? []).join('\n')), 'the refusal names the queue');
});

const ARMED = { branch: 'card/x', head: 'aaaaaaa1' };

test('grant check: the same branch and head pass, a moved branch or head is refused with a reason', () => {
  assert.equal(typeof armedLib.grantRefusal, 'function', 'prepr-armed.mjs exports grantRefusal');
  assert.equal(armedLib.grantRefusal({ armed: ARMED, now: { ...ARMED } }), null);
  assert.equal(typeof armedLib.grantRefusal({ armed: ARMED, now: { ...ARMED, branch: 'card/y' } }), 'string', 'another branch');
  assert.equal(typeof armedLib.grantRefusal({ armed: ARMED, now: { ...ARMED, head: 'ccccccc3' } }), 'string', 'a commit during the wait');
  assert.equal(typeof armedLib.grantRefusal({ armed: ARMED, now: { branch: '', head: '' } }), 'string', 'a read that failed');
});

const LOW = { band: 'LOW', tapFiles: [], gateFiles: [], trustFiles: [], forceHighFiles: [] };

test('merge check: what main changed decides, scripts, the router config, guards and critical files refuse', () => {
  assert.equal(typeof armedLib.mergeRefusal, 'function', 'prepr-armed.mjs exports mergeRefusal');
  const refuse = (paths, band = LOW) => armedLib.mergeRefusal({ paths, band });
  assert.equal(refuse([], LOW), null, 'main brought nothing');
  assert.equal(refuse(['docs/a.md']), null, 'a doc is not a trust change');
  assert.equal(typeof refuse(['scripts/github/x.mjs']), 'string', 'scripts/**');
  assert.equal(typeof refuse(['review-router.config.json']), 'string', 'the router config');
  assert.equal(typeof refuse(['a.md'], { ...LOW, tapFiles: ['.claude/hooks/src/x-guard.ts'] }), 'string', 'a guard on the tap list');
  assert.equal(typeof refuse(['a.md'], { ...LOW, gateFiles: ['.claude/hooks/src/decision-gate.ts'] }), 'string', 'a gate file');
  assert.equal(typeof refuse(['a.md'], { ...LOW, band: 'HIGH' }), 'string', 'a HIGH band');
  assert.equal(typeof refuse(['a.md'], { ...LOW, band: 'CRITICAL' }), 'string', 'a CRITICAL band');
  assert.equal(typeof refuse(null, null), 'string', 'a failed read is never "nothing touched"');
  assert.equal(typeof refuse(['a.md'], null), 'string', 'no band is never LOW');
});

test('guarded merge: a moved head or a touched trust file stops before the merge and says why', async () => {
  assert.equal(typeof armedLib.guardedMerge, 'function', 'prepr-armed.mjs exports guardedMerge');
  const run = async ({ now = ARMED, paths = ['docs/a.md'], band = LOW } = {}) => {
    const calls = [];
    const r = await armedLib.guardedMerge({
      armed: ARMED, readNow: () => now, incoming: () => paths, bandOf: () => band,
      merge: async () => { calls.push('merge'); return { ok: true, lines: ['merged'] }; },
    });
    return { r, calls };
  };
  const ok = await run();
  assert.deepEqual([ok.r.ok, ok.calls], [true, ['merge']], 'a quiet main is merged');
  const moved = await run({ now: { ...ARMED, head: 'ccccccc3' } });
  assert.deepEqual([moved.r.ok, moved.calls], [false, []], 'a moved head is not merged');
  assert.match(moved.r.lines.join('\n'), /head|branch/i);
  const touched = await run({ paths: ['scripts/github/pre-pr.mjs'] });
  assert.deepEqual([touched.r.ok, touched.calls], [false, []], 'a touched script is not merged');
  assert.match(touched.r.lines.join('\n'), /scripts/);
  const blind = await run({ paths: null });
  assert.deepEqual([blind.r.ok, blind.calls], [false, []], 'a failed read is not merged');
});

test('the lane lines are started without waiting for the lane command', () => {
  const started = [];
  const said = [];
  const handles = [];
  const report = armedLib.laneReporter({
    lane: 'card-x', say: (l) => said.push(l),
    run: () => { throw new Error('a blocking run must not be used before the END row'); },
    start: (cmd, args) => { started.push(args.slice(1)); const h = { on: (ev, fn) => { h[ev] = fn; }, unref: () => {} }; handles.push(h); return h; },
  });
  report({ word: 'START', head: 'bbbbbbb2' });
  assert.equal(started.length, 2, 'the note and the say are both started at once');
  assert.deepEqual(said, [], 'nothing printed while the commands run');
  handles[1].exit?.(1);
  assert.equal(said.length, 1, 'a failed lane line is printed when its command ends');
});

test('a branch name that starts with a dash is not a lane', () => {
  assert.equal(armedLib.laneOfBranch('card/x'), 'x');
  assert.equal(armedLib.laneOfBranch('card/-x'), null);
  assert.equal(armedLib.laneOfBranch('card/--help'), null);
});

test('arm refusal: a base other than main is refused (the V7.10 check always uses fork/main)', () => {
  assert.equal(prePr.queueRefusal({ ...SAFE, base: 'main' }), null);
  assert.equal(typeof prePr.queueRefusal({ ...SAFE, base: 'dev' }), 'string');
});

// RED round 3 (aegis P2 and P3-1 to P3-3, critic 1 major, 4 minors, nits; seat ruling 13:20: one fix commit). Each row names the failure it catches.
//   two tips       the guard reads fork/main once and the merge fetches again: a main commit that lands between the two reads is merged unchecked
//   short ref      a local branch called fork/main wins over the bare name: the guard diffs the wrong tip
//   path forms     a quoted non-ASCII path, a case change or .claude/scripts/** slips past the scripts/ test
//   moved head     a commit between the grant check and the merge is merged
//   queue order    nothing runs, an older armed waiter exists, and a newer plain run passes it
//   blocking lane  the default lane starter is not detached; a failed END lane line is never printed
//   END order      endRowAtExit starts the lane calls before it writes the END row
//   wrong line     "a merged head stays" is printed when nothing was merged

/** A git runner that answers what mergeBase and incomingPaths ask. `state.tip` is what refs/remotes/fork/main shows now. */
function fakeGit({ branch = 'card/x', head = 'aaaaaaa1', tip = 'bbbbbbb2', base = 'mmmmmmm0', diff = '', dirty = '', behind = '2' } = {}) {
  const calls = [];
  const state = { head, tip };
  const run = (args) => {
    const a = args.join(' ');
    calls.push(a);
    const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
    if (a === 'rev-parse -q --verify MERGE_HEAD') return { status: 1, stdout: '', stderr: '' };
    if (a === 'branch --show-current') return ok(`${branch}\n`);
    if (a === 'rev-parse HEAD') return ok(`${state.head}\n`);
    if (a === 'status --porcelain') return ok(dirty);
    if (a === 'rev-parse --verify refs/remotes/fork/main') return ok(`${state.tip}\n`);
    if (a.startsWith('rev-list --count')) return ok(`${behind}\n`);
    if (a.startsWith('merge-base HEAD')) return ok(`${base}\n`);
    if (/(^| )diff .*--name-only/.test(a) && a.includes('-z')) return ok(diff);
    if (a.startsWith('diff --name-only')) return ok('');
    if (a.startsWith('merge --no-edit')) { state.head = 'ccccccc3'; return ok(''); }
    return ok('');
  };
  return { run, calls, state };
}
const noPr = () => ({ open: false });

test('mergeBase with a pin merges that commit, and refuses when the ref no longer shows it', () => {
  const same = fakeGit({ tip: 'bbbbbbb2' });
  const ok = mergeBase({ git: same.run, base: 'main', fork: 'fork', openPr: noPr, fetch: () => ({ state: 'ok' }), pin: 'bbbbbbb2', expectedHead: 'aaaaaaa1' });
  assert.equal(ok.ok, true, ok.lines?.join('\n'));
  assert.ok(same.calls.some((c) => /^merge --no-edit --commit --no-squash bbbbbbb2$/.test(c)), 'the pinned sha is merged, not the ref');
  const moved = fakeGit({ tip: 'ddddddd4' });
  const stop = mergeBase({ git: moved.run, base: 'main', fork: 'fork', openPr: noPr, fetch: () => ({ state: 'ok' }), pin: 'bbbbbbb2', expectedHead: 'aaaaaaa1' });
  assert.equal(stop.ok, false);
  assert.match(stop.lines.join('\n'), /moved|pin/i);
  assert.ok(!moved.calls.some((c) => c.startsWith('merge --no-edit')), 'nothing is merged');
});

test('mergeBase with an expected head refuses a head that is not the armed one', () => {
  const g = fakeGit({ head: 'eeeeeee5' });
  const r = mergeBase({ git: g.run, base: 'main', fork: 'fork', openPr: noPr, fetch: () => ({ state: 'ok' }), pin: 'bbbbbbb2', expectedHead: 'aaaaaaa1' });
  assert.equal(r.ok, false);
  assert.ok(!g.calls.some((c) => c.startsWith('merge --no-edit')), 'nothing is merged');
});

test('incomingPaths reads the full remote ref once, with no quoting, split on NUL', async () => {
  assert.equal(typeof armedLib.incomingPaths, 'function', 'prepr-armed.mjs exports incomingPaths');
  const g = fakeGit({ diff: 'scripts/a.mjs\0docs/\u00e9x.md\0' });
  let fetched = 0;
  const r = armedLib.incomingPaths({ git: g.run, fork: 'fork', base: 'main', fetch: () => { fetched += 1; return { state: 'ok' }; } });
  assert.deepEqual(r, { paths: ['scripts/a.mjs', 'docs/\u00e9x.md'], tip: 'bbbbbbb2' });
  assert.equal(fetched, 1, 'one fetch');
  const diffCall = g.calls.find((c) => /diff/.test(c));
  assert.match(diffCall, /core\.quotepath=false/);
  assert.match(diffCall, /--no-renames/);
  assert.match(diffCall, /bbbbbbb2/, 'the diff names the sha it read, not a ref that can move');
  assert.ok(!g.calls.some((c) => /(^|[ .])fork\/main/.test(c) && !c.includes('refs/remotes/fork/main')), 'never the bare fork/main name');
  assert.equal(armedLib.incomingPaths({ git: g.run, fork: 'fork', base: 'main', fetch: () => ({ state: 'failed' }) }), null, 'a failed fetch is a failed read');
});

test('merge check: .claude/scripts, a case change and a quoted path are refused', () => {
  const refuse = (paths) => armedLib.mergeRefusal({ paths, band: LOW });
  assert.equal(typeof refuse(['.claude/scripts/lane.mjs']), 'string');
  assert.equal(typeof refuse(['.claude/scripts/scheduled/run.bat']), 'string');
  assert.equal(typeof refuse(['Scripts/x.mjs']), 'string', 'Windows keeps one folder under two spellings');
  assert.equal(typeof refuse(['"scripts/\\303\\251x.mjs"']), 'string', 'a quoted path never passes');
  assert.equal(refuse(['docs/a.md']), null);
});

test('queue order: nothing runs, an older armed waiter holds its place against a newer plain run', async () => {
  const s = store();
  s.alive.set(102, 1102);
  const busy = { ...s.d, samples: async () => ({ free: [8, 8, 8], load: [95, 95, 95] }) };
  const armed = await acquire({ kind: 'pre-pr', pid: 101, holder: 'armed', maxRunning: 1, wait: true }, busy);
  assert.equal(armed.granted, false, 'the machine is busy: the armed run waits');
  const plain = await acquire({ kind: 'pre-pr', pid: 102, holder: 'plain', wait: true }, s.d);
  assert.equal(plain.granted, false, 'nothing runs, so the armed waiter is next and the plain run waits behind it');
});

test('queueMergeFor: a main change in scripts/ is not merged, a quiet main is merged once from the pinned commit', async () => {
  assert.equal(typeof prePr.queueMergeFor, 'function', 'pre-pr.mjs exports queueMergeFor');
  const run = async (diff) => {
    const g = fakeGit({ diff });
    let fetched = 0;
    let kept = 0;
    const merge = prePr.queueMergeFor({
      git: g.run, base: 'main', fork: 'fork', branch: 'card/x', head: 'aaaaaaa1', bandOf: () => LOW,
      fetch: () => { fetched += 1; return { state: 'ok' }; }, openPr: noPr,
      keeps: () => { kept += 1; return { exitCode: 0, lines: [] }; },
    });
    const r = await merge();
    return { r, g, fetched, kept };
  };
  const touched = await run('scripts/github/pre-pr.mjs\0');
  assert.equal(touched.r.ok, false);
  assert.ok(!touched.g.calls.some((c) => c.startsWith('merge --no-edit')), 'no merge');
  assert.equal(touched.r.merged, false, 'the line "a merged head stays" must not follow');
  const quiet = await run('docs/a.md\0');
  assert.equal(quiet.r.ok, true, quiet.r.lines?.join('\n'));
  assert.equal(quiet.fetched, 1, 'one fetch for the guard and the merge together');
  assert.ok(quiet.g.calls.some((c) => /^merge --no-edit --commit --no-squash bbbbbbb2$/.test(c)), 'the commit the guard read');
  assert.equal(quiet.kept, 1, 'V7.10 runs on the merged head');
});

test('the default lane starter is detached and silent, and a failed END line is always printed', () => {
  assert.equal(typeof armedLib.startDetached, 'function', 'prepr-armed.mjs exports startDetached');
  const seen = [];
  const child = armedLib.startDetached('node', ['x'], (cmd, args, opts) => { seen.push({ cmd, args, opts }); return { on: () => {}, unref: () => {} }; });
  assert.equal(seen[0].opts.detached, true);
  assert.equal(seen[0].opts.stdio, 'ignore');
  assert.equal(typeof child.on, 'function');
  const said = [];
  const report = armedLib.laneReporter({ lane: 'card-x', say: (l) => said.push(l), start: () => ({ on: () => {}, unref: () => {} }) });
  report({ word: 'START', head: 'bbbbbbb2' });
  assert.deepEqual(said, [], 'a START prints nothing');
  report({ word: 'END', head: 'bbbbbbb2', result: 'PASS' });
  assert.equal(said.length, 1, 'the END text is printed, so the builder can send it by hand');
  assert.match(said[0], /PRE-PR END PASS bbbbbbb2/);
});

test('an error exit writes the END row before it starts the lane lines', () => {
  const order = [];
  prePr.endRowAtExit(3, { state: { started: { pid: 1, head: 'bbbbbbb2', at: T0, report: () => order.push('lane') }, ended: false }, lock: { logRun: () => order.push('row') } });
  assert.deepEqual(order, ['row', 'lane']);
});

test('a refused grant says "a merged head stays" only when a merge was made', async () => {
  const said = [];
  const go = (merged) => prePr.takeRunLock({
    bodyPath: 'body.md', wait: true, factsOf: () => ({ head: 'aaaaaaa1', heavy: false }), lock: fakeLock([]),
    queue: { maxWaitMs: 1, merge: async () => ({ ok: false, merged, lines: ['x'] }), report: () => {} },
    say: (l) => said.push(l), install: () => {}, exit: () => {}, pid: 101,
  });
  await go(false);
  assert.ok(!said.some((l) => /merged head stays/.test(l)));
  said.length = 0;
  await go(true);
  assert.ok(said.some((l) => /merged head stays/.test(l)));
});
