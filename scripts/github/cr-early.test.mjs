// Card prepr-cli-early: CLI review run 1 on the GO head while the card waits in the queue, outside the run slot.
// Design: .claudedocs/e2e-prepr-cli-early/plan.md. No network, no real CodeRabbit run, no run lock: a fake runner and a temp root.
//
// How it can fail, one test each:
//   no early run        nothing runs the CLI alone, or its output is not saved where pre-pr reads it
//   wrong head          the early run reviews a head that has no seat GO, or a dirty tree
//   spends run 2        the early run starts after a finished run, so it is a second paid run
//   slot wasted         pre-pr starts while the early run holds the CLI lock, and fails after its gates
//   no reuse (guard)    a later review of the same head starts the CLI again. Passes today: the design rests on it.
//   orphan review       a signal ends the early run and its CodeRabbit child runs on: a slot held, the result lost
//   false START         the seat gets EARLY CR START for a step that starts no review (a saved review is reused)
import { EventEmitter } from 'node:events';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import * as prePr from './pre-pr.mjs';
import { STAMP_REL, crPaths, defaultCrRunner, run2BeforeLock, runCodeRabbit, runPreflight } from './pre-pr.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const HEAD = 'a'.repeat(40);
const BASE40 = 'c'.repeat(40);
const BRANCH = 'card/early';

const ev = (...objs) => `${objs.map((o) => JSON.stringify(o)).join('\n')}\n`;
const CONTEXT = { type: 'review_context', workingDirectory: '/x', currentBranch: BRANCH, baseBranch: 'main', expectedDuration: 120 };
const DONE = { type: 'complete', status: 'review_completed', findings: 0, outcome: 'completed' };
const USAGE_OK = ev({ type: 'usage', remaining: 5, fullCapacityInMs: 0 });

/** A temp root with REVIEW.md, a fake cr runner, a temp ledger and a counter with `runs` finished runs. */
function fixture({ runs = 0 } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'cr-early-'));
  writeFileSync(path.join(root, 'REVIEW.md'), readFileSync(path.join(REPO, 'REVIEW.md'), 'utf8'));
  const calls = [];
  const runner = (o) => {
    if (o.args[0] === 'usage') return { status: 0, stdout: USAGE_OK, stderr: '' };
    calls.push(o);
    return { status: 0, stdout: ev(CONTEXT, DONE), stderr: '' };
  };
  const counter = crPaths(root, BRANCH).counter;
  mkdirSync(path.dirname(counter), { recursive: true });
  writeFileSync(counter, JSON.stringify({ branch: BRANCH, runs: Array.from({ length: runs }, (_, i) => ({ head: String(i + 1).repeat(40), at: `2026-12-10T0${i}:00:00.000Z`, outcome: 'finished', complete: true, newCode: true })) }));
  const ledgerPath = path.join(mkdtempSync(path.join(os.tmpdir(), 'cr-early-ledger-')), 'paid.jsonl');
  const seams = { reads: async () => ({ freeGB: 8, loadPct: 10 }), sleep: async () => {}, lockFile: path.join(mkdtempSync(path.join(os.tmpdir(), 'cr-early-lock-')), 'cr-early.lock') };
  return { root, calls, counter, seams, opts: { root, branch: BRANCH, head: HEAD, base: 'main', now: new Date('2026-12-10T20:00:00Z'), runner, ledgerPath, crStore: null, baseCommit: BASE40, guardPaths: ['src/clean.mjs'], cliCapUsd: 3 } };
}

/** What the script reads before it may run: the tree is clean and the head is the seat GO head. */
const READY = { treeClean: true, goHead: HEAD, v710Exit: 0 };

async function early(f, change = {}) {
  const mod = await import('./cr-early.mjs').catch(() => ({}));
  assert.equal(typeof mod.earlyReview, 'function', 'scripts/github/cr-early.mjs exports earlyReview');
  return mod.earlyReview({ ...f.opts, ...f.seams, ...READY, ...change });
}

test('the early run calls the CLI once and writes one finished counter row', async () => {
  const f = fixture();
  const r = await early(f);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(f.calls.length, 1);
  const rows = JSON.parse(readFileSync(f.counter, 'utf8')).runs;
  assert.deepEqual(rows.map((x) => [x.head, x.complete]), [[HEAD, true]]);
});

test('no GO head, a head the GO does not cover, or a dirty tree: no CLI call', async () => {
  for (const change of [{ goHead: null }, { goHead: 'b'.repeat(40), v710Exit: 1 }, { treeClean: false }]) {
    const f = fixture();
    const r = await early(f, change);
    assert.equal(r.ok, false, JSON.stringify(change));
    assert.equal(f.calls.length, 0, JSON.stringify(change));
  }
});

test('after a finished run the early run is refused: it is run 1 only', async () => {
  const f = fixture({ runs: 1 });
  const r = await early(f);
  assert.equal(r.ok, false);
  assert.equal(f.calls.length, 0);
});

test('preflight fails while a CLI review holds the lock of this branch, so no slot is spent', async () => {
  const f = fixture();
  const { lock } = crPaths(f.root, BRANCH);
  writeFileSync(lock, JSON.stringify({ pid: process.pid, head: HEAD, at: new Date().toISOString() }));
  const git = (args) => ({ status: 0, stderr: '', stdout: args.includes('--show-current') ? `${BRANCH}\n` : args[0] === 'rev-parse' ? `${HEAD}\n` : '' });
  const config = JSON.parse(readFileSync(path.join(REPO, 'review-router.config.json'), 'utf8'));
  const summaryCheck = () => ({ result: { step: 'summary', status: 'PASS', detail: 'ok', notes: [] }, ok: true });
  const r = await runPreflight({ root: f.root, bodyText: '', config, git, fetch: () => ({ state: 'ok' }), summaryCheck, envCheck: () => ({ gates: [], others: [], blocked: new Set() }) });
  assert.match(r.lines.join('\n'), /FAIL coderabbit - .*in progress/);
});

test('guard: a second review of the same head reuses the saved output and starts no CLI', async () => {
  const f = fixture();
  assert.equal((await runCodeRabbit(f.opts)).status, 'PASS');
  const again = await runCodeRabbit(f.opts);
  assert.match(again.detail, /reused the saved CLI output .*no run, no slot used/);
  assert.equal(f.calls.length, 1);
});

test('a busy machine at the first or the second read: no CLI call', async () => {
  for (const seq of [[{ freeGB: 8, loadPct: 75 }], [{ freeGB: 8, loadPct: 10 }, { freeGB: 2.5, loadPct: 10 }]]) {
    const f = fixture();
    let i = 0;
    const r = await early(f, { reads: async () => seq[Math.min(i++, seq.length - 1)] });
    assert.equal(r.ok, false);
    assert.equal(f.calls.length, 0);
  }
});

test('one early review at a time on the machine: a live holder refuses, and the lock is freed after a run', async () => {
  const busy = fixture();
  writeFileSync(busy.seams.lockFile, JSON.stringify({ pid: process.pid, branch: 'card/other' }));
  assert.equal((await early(busy)).ok, false);
  assert.equal(busy.calls.length, 0);
  const free = fixture();
  assert.equal((await early(free)).ok, true);
  assert.equal(existsSync(free.seams.lockFile), false);
});

test('the row of an early run is marked early, and a later gate FAIL is written on it', async () => {
  const f = fixture();
  await early(f);
  const rows = () => JSON.parse(readFileSync(f.counter, 'utf8')).runs;
  assert.equal(rows()[0].early, true);
  assert.equal(typeof prePr.markEarlyGateFail, 'function', 'pre-pr.mjs exports markEarlyGateFail');
  prePr.markEarlyGateFail(f.counter, BRANCH, 'gate:hooks-vitest');
  assert.equal(rows()[0].failedGate, 'gate:hooks-vitest');
  assert.equal(rows()[0].complete, true, 'it stays run 1');
});

test('the run-2 stop before the lock removes the old stamp of this checkout', () => {
  const f = fixture();
  const stamp = path.join(f.root, STAMP_REL);
  mkdirSync(path.dirname(stamp), { recursive: true });
  writeFileSync(stamp, JSON.stringify({ head: HEAD }));
  const git = (args) => ({ status: 0, stderr: '', stdout: args.includes('--show-current') ? `${BRANCH}\n` : `${HEAD}\n` });
  const config = JSON.parse(readFileSync(path.join(REPO, 'review-router.config.json'), 'utf8'));
  const r = run2BeforeLock({ root: f.root, config, git, peek: () => ({ needed: true, tapped: false }) });
  assert.equal(r.status, 'FAIL');
  assert.equal(existsSync(stamp), false);
});

test('after a counted run that did not finish, the early run is refused: it would be a second paid run with no tap', async () => {
  const f = fixture({ runs: 1 });
  const doc = JSON.parse(readFileSync(f.counter, 'utf8'));
  doc.runs[0] = { ...doc.runs[0], outcome: 'failed', complete: false };
  writeFileSync(f.counter, JSON.stringify(doc));
  assert.equal((await early(f)).ok, false);
  assert.equal(f.calls.length, 0);
});

// Seat finding at 380931e1: a second write after the review could drop a row that another run wrote in between.
test('the early mark is on the row from its first write, and a row another run adds during the review survives', async () => {
  const f = fixture();
  let during = null;
  const runner = (o) => {
    if (o.args[0] === 'usage') return f.opts.runner(o);
    const doc = JSON.parse(readFileSync(f.counter, 'utf8'));
    during = doc.runs.at(-1);
    doc.runs.push({ head: 'f'.repeat(40), at: '2026-12-10T21:00:00.000Z', outcome: 'finished', complete: true, newCode: true });
    writeFileSync(f.counter, JSON.stringify(doc));
    return f.opts.runner(o);
  };
  assert.equal((await early(f, { runner })).ok, true);
  assert.equal(during.early, true, 'the row is early while the CLI runs: no later write marks it');
  const rows = JSON.parse(readFileSync(f.counter, 'utf8')).runs;
  assert.deepEqual(rows.map((r) => [r.head, r.early === true]), [[HEAD, true], ['f'.repeat(40), false]]);
});

test('a gate FAIL mark writes nothing while another run holds the CLI lock', async () => {
  const f = fixture();
  await early(f);
  const { lock } = crPaths(f.root, BRANCH);
  writeFileSync(lock, JSON.stringify({ pid: process.pid, head: HEAD, at: new Date().toISOString() }));
  const before = readFileSync(f.counter, 'utf8');
  prePr.markEarlyGateFail(f.counter, BRANCH, 'gate:hooks-vitest', lock);
  assert.equal(readFileSync(f.counter, 'utf8'), before);
  assert.equal(existsSync(lock), true, 'the lock of the other run stays');
});

test('a signal during the review stops the CodeRabbit child, and the handlers are removed after the run', async () => {
  const f = fixture();
  const proc = new EventEmitter();
  const exits = [];
  proc.exit = (code) => exits.push(code);
  let stops = 0;
  const runner = (o) => {
    if (o.args[0] !== 'usage') proc.emit('SIGTERM');
    return f.opts.runner(o);
  };
  await early(f, { runner, proc, stopChild: () => { stops += 1; } });
  assert.deepEqual([stops, exits], [1, [143]]);
  assert.deepEqual(proc.eventNames(), [], 'no handler stays after the run');
});

test('START is announced once for a real review, and not for a step that reuses a saved one', async () => {
  const f = fixture();
  let starts = 0;
  const onStart = () => { starts += 1; };
  assert.equal((await early(f, { onStart })).started, true);
  assert.equal(starts, 1);
  writeFileSync(f.counter, JSON.stringify({ branch: BRANCH, runs: [] }));
  const again = await early(f, { onStart });
  assert.equal(f.calls.length, 1, 'the second step reused the saved review');
  assert.deepEqual([again.started, starts], [false, 1]);
});

// Review pass on 75bc8874 (aegis 2 low, critic 1 high and mediums).
const rowsOf = (f) => JSON.parse(readFileSync(f.counter, 'utf8')).runs;
const writeRows = (f, runs) => writeFileSync(f.counter, JSON.stringify({ branch: BRANCH, runs }));
const OPEN_ROW = { head: 'b'.repeat(40), at: '2026-12-10T19:00:00.000Z', outcome: 'started', newCode: true };
const FAILED_ROW = { ...OPEN_ROW, outcome: 'failed', complete: false };

test('run 1 is checked again under the CLI lock: a row written during the reads, or a stopped run, starts no CLI', async () => {
  for (const row of [FAILED_ROW, OPEN_ROW]) {
    const f = fixture();
    const r = await early(f, { sleep: async () => writeRows(f, [row]) });
    assert.equal(r.ok, false, row.outcome);
    assert.equal(f.calls.length, 0, row.outcome);
    assert.equal(rowsOf(f).length, 1, row.outcome);
  }
});

test('a signal removes the early lock before the exit', async () => {
  const f = fixture();
  const proc = new EventEmitter();
  let lockAtExit = null;
  proc.exit = () => { lockAtExit = existsSync(f.seams.lockFile); };
  const runner = (o) => { if (o.args[0] !== 'usage') proc.emit('SIGINT'); return f.opts.runner(o); };
  await early(f, { runner, proc, stopChild: () => {} });
  assert.equal(lockAtExit, false);
});

test('an early lock older than the longest review is replaced, also when its pid is alive', async () => {
  const f = fixture();
  writeFileSync(f.seams.lockFile, JSON.stringify({ pid: process.pid, branch: 'card/other', at: new Date(Date.now() - 3_600_000).toISOString() }));
  assert.equal((await early(f)).ok, true);
});

test('the review does not wait for the START line, and a throw after START still sends an END line', async () => {
  const mod = await import('./cr-early.mjs');
  assert.equal(typeof mod.announced, 'function', 'cr-early.mjs exports announced');
  const sent = [];
  let release;
  const slow = new Promise((r) => { release = r; });
  const send = (text) => { sent.push(text.split(' ').slice(0, 3).join(' ')); return slow; };
  let wentOn = false;
  const review = async ({ onStart }) => { onStart(); wentOn = true; release(); throw new Error('counter write failed'); };
  await assert.rejects(mod.announced({ head: HEAD }, send, review), /counter write failed/);
  assert.equal(wentOn, true);
  assert.deepEqual(sent, ['EARLY CR START', 'EARLY CR END']);
});

test('preflight ignores a CLI lock when the run uses no CLI, or when the lock is older than a review', async () => {
  const config = JSON.parse(readFileSync(path.join(REPO, 'review-router.config.json'), 'utf8'));
  const summaryCheck = () => ({ result: { step: 'summary', status: 'PASS', detail: 'ok', notes: [] }, ok: true });
  const git = (args) => ({ status: 0, stderr: '', stdout: args.includes('--show-current') ? `${BRANCH}\n` : args[0] === 'rev-parse' ? `${HEAD}\n` : '' });
  for (const [at, skipCr] of [[new Date(), true], [new Date(Date.now() - 3_600_000), false]]) {
    const f = fixture();
    writeFileSync(crPaths(f.root, BRANCH).lock, JSON.stringify({ pid: process.pid, head: HEAD, at: at.toISOString() }));
    const r = await runPreflight({ root: f.root, bodyText: '', config, git, skipCr, fetch: () => ({ state: 'ok' }), summaryCheck, envCheck: () => ({ gates: [], others: [], blocked: new Set() }) });
    assert.doesNotMatch(r.lines.join('\n'), /in progress/, `skipCr ${skipCr}`);
  }
});

test('a signal during the review sends one END line, and a run with no signal sends none that way', async () => {
  const mod = await import('./cr-early.mjs');
  for (const signalled of [true, false]) {
    const f = fixture();
    const proc = new EventEmitter();
    // As the real process does: exit() raises 'exit' before it ends.
    proc.exit = () => { proc.emit('exit'); };
    const runner = (o) => { if (signalled && o.args[0] !== 'usage') queueMicrotask(() => proc.emit('SIGHUP')); return f.opts.runner(o); };
    const last = [];
    await mod.announced({ ...f.opts, ...f.seams, ...READY, runner: async (o) => { const out = runner(o); await null; return out; }, proc, stopChild: () => {} }, async () => {}, mod.earlyReview, (text) => last.push(text.split(' ').slice(0, 4).join(' ')));
    assert.deepEqual(last, signalled ? ['EARLY CR END INTERRUPTED'] : [], `signalled ${signalled}`);
  }
});

// Breaks if the default stopChild goes by number again. The tree walk that follows finds no process for this pid, so it stops nothing.
test('a signal stops the live review child on Windows by its handle', { skip: process.platform !== 'win32' }, async () => {
  const f = fixture();
  const proc = Object.assign(new EventEmitter(), { exit: () => {} });
  const calls = [];
  const stream = () => Object.assign(new EventEmitter(), { setEncoding: () => {} });
  const child = Object.assign(new EventEmitter(), { pid: 2 ** 30, stdout: stream(), stderr: stream(), kill: (signal) => calls.push(signal) });
  const runner = (o) => {
    if (o.args[0] !== 'usage') {
      defaultCrRunner({ cwd: f.root, args: o.args, timeoutMs: 60_000 }, { spawnFn: () => child, tickMs: 60_000 });
      proc.emit('SIGTERM');
      child.emit('close', 0); // ends that run and its timers
    }
    return f.opts.runner(o);
  };
  const realKill = process.kill;
  const byNumber = [];
  process.kill = (pid, signal) => (pid === child.pid ? byNumber.push(signal) > 0 : realKill.call(process, pid, signal));
  try { await early(f, { runner, proc }); } finally { process.kill = realKill; }
  assert.deepEqual([calls[0], byNumber], ['SIGKILL', []], JSON.stringify(calls));
});
