/**
 * The stamp lock and the carried rows (a review pick and a Land tap that a carry put at a head): a failing run or a handled
 * signal must drop them (cards prepr-stamp-disjoint-merge and others). Real git repos, a fake CLI runner.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { STAMP_REL } from './pre-pr.mjs';
import { makeTempDir, registerTempCleanup } from '../lib/temp-tracker.mjs';
import { CONFIG, HERE, REPO_ROOT, SUMMARY_OK, git, makeRepo, NO_ENV, okExec, prePr } from './pre-pr-partial-run.fixtures.mjs';

registerTempCleanup();

// Card prepr-stamp-disjoint-merge: the stamp has one lock (`<stamp>.lock`), shared with the carry (stamp-keep.mjs).
test('SKL1: a held stamp lock makes the run a FAIL with no stamp; with no lock the stamp is written and no lock file stays', async () => {
  // Breaks when: pre-pr writes the stamp without the lock (a carry could write at the same time), or reports PASS when the lock stayed held.
  const repo = makeRepo();
  const stampFile = path.join(repo.dir, STAMP_REL);
  mkdirSync(path.dirname(stampFile), { recursive: true });
  writeFileSync(`${stampFile}.lock`, `${process.pid} held-by-the-test`);
  // Counsel T4: an older stamp is on disk when the lock stays held. The run cannot replace it, so it must void it with the marker.
  const oldAt = new Date(Date.now() - 3600_000).toISOString(); // an hour ago, from the clock (CodeRabbit pre-pr-partial-run.test.mjs:414: a fixed date fails on an earlier clock)
  writeFileSync(stampFile, JSON.stringify({ head: 'a'.repeat(40), branch: 'old', at: oldAt }));
  const prior = process.env.PRE_PR_STAMP_LOCK_WAIT_MS;
  process.env.PRE_PR_STAMP_LOCK_WAIT_MS = '200'; // the real wait is 12 s
  let held;
  try { held = await prePr(repo, { bodyText: 'Proof type: docs\n' }); } finally { if (prior === undefined) delete process.env.PRE_PR_STAMP_LOCK_WAIT_MS; else process.env.PRE_PR_STAMP_LOCK_WAIT_MS = prior; }
  assert.equal(held.result.ok, false, held.result.lines.join('\n'));
  assert.match(held.result.results.find((r) => r.step === 'stamp-lock')?.detail ?? '', /stamp lock is held/);
  assert.equal(JSON.parse(readFileSync(stampFile, 'utf8')).at, oldAt, 'the stamp of the locked run was not written: the old one is untouched');
  const marker = JSON.parse(readFileSync(`${stampFile}.void`, 'utf8'));
  assert.ok(Date.parse(marker.at) > Date.parse(oldAt), 'the void marker is newer than the old stamp, so the hook refuses the old stamp');
  unlinkSync(`${stampFile}.lock`);
  const free = await prePr(repo, { bodyText: 'Proof type: docs\n' });
  assert.equal(free.result.ok, true, free.result.lines.join('\n'));
  assert.equal(existsSync(stampFile), true);
  assert.notEqual(JSON.parse(readFileSync(stampFile, 'utf8')).at, oldAt, 'a good run replaces the old stamp');
  assert.equal(existsSync(`${stampFile}.void`), false, 'a good stamp write removes the void marker');
  assert.equal(existsSync(`${stampFile}.lock`), false, 'the lock is released');
});
test('SKL2: the void marker has the time of the failure, not the start time of the run (counsel T4-B)', async () => {
  // Breaks when: pre-pr writes the run start time into the marker: a run that started before the old stamp was written leaves a marker older than that stamp, and the stamp stands.
  const repo = makeRepo();
  const stampFile = path.join(repo.dir, STAMP_REL);
  mkdirSync(path.dirname(stampFile), { recursive: true });
  writeFileSync(`${stampFile}.lock`, `${process.pid} held-by-the-test`);
  const oldAt = new Date(Date.now() - 3600_000).toISOString(); // from the clock, not a fixed date
  writeFileSync(stampFile, JSON.stringify({ head: 'a'.repeat(40), branch: 'old', at: oldAt }));
  const prior = process.env.PRE_PR_STAMP_LOCK_WAIT_MS;
  process.env.PRE_PR_STAMP_LOCK_WAIT_MS = '200';
  try {
    const held = await prePr(repo, { bodyText: 'Proof type: docs\n', now: new Date(Date.parse(oldAt) - 60_000) }); // the run "started" a minute before the old stamp was written
    assert.equal(held.result.ok, false);
  } finally { if (prior === undefined) delete process.env.PRE_PR_STAMP_LOCK_WAIT_MS; else process.env.PRE_PR_STAMP_LOCK_WAIT_MS = prior; unlinkSync(`${stampFile}.lock`); }
  const marker = JSON.parse(readFileSync(`${stampFile}.void`, 'utf8'));
  assert.ok(Date.parse(marker.at) > Date.parse(oldAt), 'the marker is newer than the old stamp although the run start time was older');
  assert.ok(Date.now() - Date.parse(marker.at) < 120_000, 'the marker time is the time of the failure');
});

// Card prflow-one-tap: a run that dies in the middle must not leave the stamp of an earlier run. The stamp used to go only at the END of a run, so the old one stayed valid for
// 24 hours for the same head and body. It now goes when the base is pinned. How that can fail, one row each:
//   SKL21  an error after the pin keeps the old stamp                    -> the removal goes back to the end of the run
//   SKL22  a stop signal or a hard kill keeps it                         -> the removal moves into an error or exit handler
//   SKL23  the stamp lock is held at the pin and no void marker goes down -> the result of the removal is not used
//   SKL24  a stop BEFORE the pin, or a preflight, removes it             -> the removal moves to the first line, or into code that a preflight shares
//   SKL25  another process brings an older stamp and the lock after the pin -> the void marker of the END of the run goes away (the one of the pin hides that in SKL1)
//   SKL26  a void marker that cannot be removed: PASS with a stamp that the gate refuses -> the check before the stamp write goes away
//   SKL27  neither the removal nor the marker worked, and the gates run  -> the FAIL row at the pin goes away
// Exit 75 (no place, a dead host) keeps it too: the first row and the dead host row of pre-pr-run-lock.test.mjs.
/** A repo with the good stamp of a passing run at its head, and the text of that stamp. */
async function stampedRepo() {
  const repo = makeRepo();
  const good = await prePr(repo);
  assert.equal(good.result.ok, true, good.result.lines.join('\n'));
  const stampFile = path.join(repo.dir, STAMP_REL);
  const text = readFileSync(stampFile, 'utf8');
  assert.equal(JSON.parse(text).head, repo.head, 'control: the stamp of the first run is good for this head');
  return { repo, stampFile, text };
}
const breaksIn = (seam) => ({ [seam]: () => { throw new Error(`${seam} broke`); } });
/** Runs fn with a short wait for the stamp lock (the real wait is 12 s, two times). */
async function shortLockWait(fn) {
  const prior = process.env.PRE_PR_STAMP_LOCK_WAIT_MS;
  process.env.PRE_PR_STAMP_LOCK_WAIT_MS = '100';
  try { return await fn(); } finally { if (prior === undefined) delete process.env.PRE_PR_STAMP_LOCK_WAIT_MS; else process.env.PRE_PR_STAMP_LOCK_WAIT_MS = prior; }
}
const lockRow = (run) => run.result.results.find((r) => r.step === 'stamp-lock');

test('SKL21: a second run that stops by an error after the base is pinned leaves no stamp of the first run', async () => {
  const { repo, stampFile } = await stampedRepo();
  await assert.rejects(prePr(repo, breaksIn('envCheck')), /envCheck broke/);
  assert.equal(existsSync(stampFile), false);
});

test('SKL22: a stop signal and a hard kill in the middle of a second run leave no stamp of the first run', async () => {
  const { repo, stampFile, text } = await stampedRepo();
  const temp = makeTempDir('prepr-skl22-'); // a killed child runs no cleanup, so its own temp folders go into this one
  const script = path.join(temp, 'child.mjs');
  const url = (f) => JSON.stringify(pathToFileURL(path.join(HERE, f)).href);
  // process.emit runs the real signal handlers of a run: Windows cannot deliver a SIGTERM to a node handler. SIGKILL runs no handler at all.
  // READY goes out with writeSync: console.log to a pipe is not finished when a kill comes on Windows.
  writeFileSync(script, `import { writeSync } from 'node:fs';
import { installRunLockHandlers } from ${url('pre-pr.mjs')};
import { NO_ENV, prePr } from ${url('pre-pr-partial-run.fixtures.mjs')};
const [dir, how] = process.argv.slice(2);
installRunLockHandlers();
await prePr({ dir }, { envCheck: (o) => { writeSync(1, 'READY\\n'); if (how === 'SIGKILL') process.kill(process.pid, how); else process.emit(how); return NO_ENV(o); } });
console.log('STILL ALIVE');
`);
  for (const how of ['SIGTERM', 'SIGKILL']) {
    writeFileSync(stampFile, text);
    const r = spawnSync(process.execPath, [script, repo.dir, how], { encoding: 'utf8', timeout: 60_000, windowsHide: true, env: { ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp, RUN_LOCK_DIR: path.join(temp, 'locks') } });
    assert.equal(r.error, undefined, 'the child ended by itself, not by the time limit');
    assert.match(r.stdout, /READY/, r.stderr);
    assert.doesNotMatch(r.stdout, /STILL ALIVE/, `control: ${how} ended the run in the middle`);
    if (how === 'SIGTERM') assert.equal(r.status, 143, `control: the handler of the run ended it, not another error: ${r.stderr}`);
    else if (process.platform !== 'win32') assert.equal(r.signal, 'SIGKILL');
    assert.equal(existsSync(stampFile), false, `${how}: the old stamp is gone`);
  }
});

test('SKL23: the stamp lock is held when the base is pinned and the run then dies: the void marker is newer than the old stamp', async () => {
  const { repo, stampFile, text } = await stampedRepo();
  writeFileSync(`${stampFile}.lock`, `${process.pid} held-by-the-test`);
  const said = [];
  await assert.rejects(shortLockWait(() => prePr(repo, { ...breaksIn('envCheck'), log: (line) => said.push(line) })), /envCheck broke/);
  const marker = JSON.parse(readFileSync(`${stampFile}.void`, 'utf8'));
  assert.equal(marker.void, true);
  assert.ok(Date.parse(marker.at) > Date.parse(JSON.parse(text).at), 'the gate hook refuses a stamp that is not newer than the marker');
  assert.match(said.join('\n'), /the stamp lock is held: the old stamp was not removed/, 'the run says so');
});

test('SKL24: a stop before the base is pinned and a preflight keep the stamp: nothing ran on the head', async () => {
  const { repo, stampFile, text } = await stampedRepo();
  for (const seam of ['fetch', 'summaryCheck']) { // one stop before the config is read, one after it
    await assert.rejects(prePr(repo, breaksIn(seam)), new RegExp(`${seam} broke`));
    assert.equal(readFileSync(stampFile, 'utf8'), text, `an error in ${seam}`);
  }
  const { runPreflight } = await import('./pre-pr.mjs');
  const pf = await runPreflight({ root: repo.dir, config: CONFIG, bodyText: 'Proof type: docs\n', exec: okExec(), fetch: () => null, envCheck: NO_ENV, summaryCheck: SUMMARY_OK, skipCr: true });
  assert.equal(pf.ok, true, pf.lines.join('\n'));
  assert.equal(readFileSync(stampFile, 'utf8'), text, 'a preflight that passes');
});

test('SKL25: another process brings an older stamp and holds the stamp lock after the pin: the run is a FAIL and voids that stamp', async () => {
  const repo = makeRepo();
  const stampFile = path.join(repo.dir, STAMP_REL);
  const oldAt = new Date(Date.now() - 3600_000).toISOString();
  const envCheck = (o) => {
    mkdirSync(path.dirname(stampFile), { recursive: true });
    writeFileSync(stampFile, JSON.stringify({ head: 'a'.repeat(40), branch: 'old', at: oldAt }));
    writeFileSync(`${stampFile}.lock`, `${process.pid} held-by-the-test`);
    assert.equal(existsSync(`${stampFile}.void`), false, 'control: the pin wrote no marker');
    return NO_ENV(o);
  };
  const run = await shortLockWait(() => prePr(repo, { envCheck, now: new Date(Date.parse(oldAt) - 60_000) })); // the run "started" before the old stamp was written
  assert.equal(run.result.ok, false);
  assert.match(lockRow(run)?.detail ?? '', /stamp lock is held/);
  assert.ok(Date.parse(JSON.parse(readFileSync(`${stampFile}.void`, 'utf8')).at) > Date.parse(oldAt), 'the marker is newer than the stamp that the other process wrote');
});

test('SKL26: a void marker that cannot be removed makes a good run a FAIL with no stamp: the gate hook would refuse that stamp', async () => {
  const repo = makeRepo();
  const stampFile = path.join(repo.dir, STAMP_REL);
  mkdirSync(`${stampFile}.void`, { recursive: true }); // a folder in its place: unlink fails on every system
  const run = await prePr(repo);
  assert.equal(run.result.ok, false, run.result.lines.join('\n'));
  assert.match(lockRow(run)?.detail ?? '', /void marker could not be removed/);
  assert.doesNotMatch(lockRow(run).detail, /held by another process/, 'the row names the real cause');
  assert.equal(existsSync(stampFile), false);
});

test('SKL27: when the old stamp can neither be removed nor voided at the pin, the run fails before its gates', async () => {
  const { repo, stampFile } = await stampedRepo();
  writeFileSync(`${stampFile}.lock`, `${process.pid} held-by-the-test`);
  mkdirSync(`${stampFile}.void`); // the marker cannot be written
  for (const keepGoing of [false, true]) { // the run can write no stamp, so its gates prove nothing: --keep-going does not run them
    const run = await shortLockWait(() => prePr(repo, { keepGoing }));
    assert.equal(run.result.ok, false);
    const steps = run.result.results.map((r) => `${r.step} ${r.status}`);
    assert.ok(steps.includes('stamp-lock FAIL') && steps.indexOf('stamp-lock FAIL') < steps.findIndex((s) => s.startsWith('changes ')), steps.join(', '));
    assert.match(lockRow(run).detail, /old stamp may still stand/);
    assert.deepEqual(steps.filter((s) => s.startsWith('gate:')), ['gate:context-budget SKIP'], `keepGoing ${keepGoing}`);
  }
});

test('SKL3: a failing run at the head drops the review pick and Land tap that a carry put there, and keeps every other row (counsel E-1)', async () => {
  // Breaks when: the carried rows stay after a run at their head fails: a Land tap would outlive a failing pre-pr.
  const dec = await import(`./lib/decisions.mjs?skl3=${Date.now()}`);
  const root = makeTempDir('prepr-skl3-store-');
  const savedEnv = { d: process.env.CCV3_DECISIONS_FILE, l: process.env.CCV3_DECISION_LOG_FILE, w: process.env.PRE_PR_STAMP_LOCK_WAIT_MS };
  process.env.CCV3_DECISIONS_FILE = path.join(root, 'decisions.json');
  process.env.CCV3_DECISION_LOG_FILE = path.join(root, 'decision-log.jsonl');
  process.env.PRE_PR_STAMP_LOCK_WAIT_MS = '200';
  const repo = makeRepo();
  const key = 'Rev4nchist/Continuous-Claude-v3#900';
  const tap = (step, label) => {
    const spec = { header: 'Q', question: 'q?', options: [{ label }, { label: label === 'Keep open' ? 'Other' : 'Keep open' }] };
    assert.equal(dec.offerWrite({ step, key, head: repo.head, spec, tree: 't'.repeat(40), cwd: '/x' }).ok, true);
    assert.equal(dec.decisionRecord({ step, key, head: repo.head, label, entry: 'cli' }).ok, true);
  };
  const stampFile = path.join(repo.dir, STAMP_REL);
  try {
    tap('review', 'No review, land on CI ($0)'); tap('land', 'Keep open'); tap('paid-round', 'Keep open');
    const store = JSON.parse(readFileSync(process.env.CCV3_DECISIONS_FILE, 'utf8'));
    for (const step of ['review', 'land']) store.decisions[`${step}\n${key}\n${repo.head}`].carriedFrom = 'b'.repeat(40); // what a carry writes
    writeFileSync(process.env.CCV3_DECISIONS_FILE, JSON.stringify(store));
    const read = (step) => dec.decisionRead({ step, key, head: repo.head });
    // A good run keeps the carried rows.
    const good = await prePr(repo, { bodyText: 'Proof type: docs\n' });
    assert.equal(good.result.ok, true, good.result.lines.join('\n'));
    assert.ok(read('review') && read('land'), 'a passing run keeps the carried rows');
    // A failing run (the stamp lock is held) drops them and keeps the tap that was not carried.
    writeFileSync(`${stampFile}.lock`, `${process.pid} held-by-the-test`);
    const bad = await prePr(repo, { bodyText: 'Proof type: docs\n' });
    assert.equal(bad.result.ok, false);
    assert.equal(read('review'), null, 'the carried review pick is gone');
    assert.equal(read('land'), null, 'the carried Land tap is gone');
    assert.ok(read('paid-round'), 'a row that no carry wrote stays');
  } finally {
    for (const [k, v] of [['CCV3_DECISIONS_FILE', savedEnv.d], ['CCV3_DECISION_LOG_FILE', savedEnv.l], ['PRE_PR_STAMP_LOCK_WAIT_MS', savedEnv.w]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    try { unlinkSync(`${stampFile}.lock`); } catch { /* the lock is gone */ }
  }
});

// Counsel T1-C (third read): a carried review pick or Land tap must not outlive a failing run at its head on ANY fail path: the early stops before the run lock
// (summary, run-2 tap), a HEAD that moved during the run, and a drop that fails (the failure is a FAIL detail, never swallowed).
const KEY_C = 'Rev4nchist/Continuous-Claude-v3#900';
async function sklStore() {
  const dec = await import(`./lib/decisions.mjs?sklc=${Date.now()}${Math.random()}`);
  const root = makeTempDir('prepr-sklc-store-');
  const saved = { d: process.env.CCV3_DECISIONS_FILE, l: process.env.CCV3_DECISION_LOG_FILE, w: process.env.PRE_PR_STAMP_LOCK_WAIT_MS };
  process.env.CCV3_DECISIONS_FILE = path.join(root, 'decisions.json');
  process.env.CCV3_DECISION_LOG_FILE = path.join(root, 'decision-log.jsonl');
  const restore = () => { for (const [k, v] of [['CCV3_DECISIONS_FILE', saved.d], ['CCV3_DECISION_LOG_FILE', saved.l], ['PRE_PR_STAMP_LOCK_WAIT_MS', saved.w]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } };
  const tap = (step, label, head, { carried = false } = {}) => {
    const spec = { header: 'Q', question: 'q?', options: [{ label }, { label: label === 'Keep open' ? 'Other' : 'Keep open' }] };
    assert.equal(dec.offerWrite({ step, key: KEY_C, head, spec, tree: 't'.repeat(40), cwd: '/x' }).ok, true);
    assert.equal(dec.decisionRecord({ step, key: KEY_C, head, label, entry: 'cli' }).ok, true);
    if (carried) { // what a carry writes
      const store = JSON.parse(readFileSync(process.env.CCV3_DECISIONS_FILE, 'utf8'));
      store.decisions[`${step}\n${KEY_C}\n${head}`].carriedFrom = 'b'.repeat(40);
      writeFileSync(process.env.CCV3_DECISIONS_FILE, JSON.stringify(store));
    }
  };
  const read = (step, head) => dec.decisionRead({ step, key: KEY_C, head });
  return { dec, tap, read, restore };
}

test('SKL4: an early stop before the run lock (summary FAIL, run-2 tap missing) drops the carried pick and Land tap at HEAD and keeps a tap Dave gave directly (T1-C)', async () => {
  // Breaks when: main() stops on summaryBeforeLock or run2BeforeLock and leaves the carried rows: land-decision.mjs check would still exit 0 for a head whose run failed.
  const { tap, read, restore } = await sklStore();
  try {
    const repo = makeRepo();
    tap('review', 'No review, land on CI ($0)', repo.head, { carried: true });
    tap('land', 'Land now', repo.head, { carried: true });
    tap('paid-round', 'Keep open', repo.head); // Dave's own tap at the same head: no carriedFrom
    const { dropCarriedOnEarlyFail } = await import('./pre-pr.mjs');
    for (const fail of [{ step: 'summary', status: 'FAIL', detail: 'no summary file', notes: [] }, { step: 'coderabbit', status: 'FAIL', detail: 'run 2 has no tap', notes: [] }]) {
      tap('review', 'No review, land on CI ($0)', repo.head, { carried: true });
      tap('land', 'Land now', repo.head, { carried: true });
      const out = await dropCarriedOnEarlyFail({ root: repo.dir, earlyFail: fail });
      assert.equal(out.detail, fail.detail, 'a good drop leaves the FAIL text as it was');
      assert.equal(read('review', repo.head), null, `${fail.step}: the carried review pick is gone`);
      assert.equal(read('land', repo.head), null, `${fail.step}: the carried Land tap is gone`);
      assert.ok(read('paid-round', repo.head), `${fail.step}: a row that no carry wrote stays`);
    }
    // A drop that fails shows in the FAIL detail.
    const failed = await dropCarriedOnEarlyFail({ root: repo.dir, earlyFail: { step: 'summary', status: 'FAIL', detail: 'no summary file', notes: [] }, drop: () => ({ ok: false, reason: 'store-locked' }) });
    assert.match(failed.detail, /no summary file/);
    assert.match(failed.detail, /could not be dropped.*store-locked/s);
  } finally { restore(); }
});

test('SKL4b: the real command line, stopped by a missing summary, drops the carried rows at HEAD (T1-C, seat review item B)', async () => {
  // Breaks when: main() stops on summaryBeforeLock and no longer calls dropCarriedOnEarlyFail (the call at pre-pr.mjs main()): SKL4 calls the function by hand and stays green, this row runs the command.
  const { tap, read, restore } = await sklStore();
  try {
    const cfgText = readFileSync(path.join(REPO_ROOT, 'review-router.config.json'), 'utf8');
    const repo = makeRepo({ files: { 'docs/a.md': 'hello\n', 'review-router.config.json': cfgText } });
    tap('review', 'No review, land on CI ($0)', repo.head, { carried: true });
    tap('land', 'Land now', repo.head, { carried: true });
    tap('paid-round', 'Keep open', repo.head);
    const scratch = makeTempDir('prepr-skl4b-');
    const body = path.join(scratch, 'body.md');
    writeFileSync(body, 'Proof type: docs\n');
    // A scratch run lock, gate log and counter: the command must never take a grant of the shared run lock.
    const env = { ...process.env, PRE_PR_GATE_LOG: path.join(scratch, 'pre-pr-gates.jsonl'), RUN_LOCK_DIR: path.join(scratch, 'run-locks'), CLAUDE_PROJECT_DIR: '', CCV3_COUNTER_ROOT: '' };
    const r = spawnSync(process.execPath, [path.join(HERE, 'pre-pr.mjs'), '--body', body], { cwd: repo.dir, encoding: 'utf8', env, timeout: 240_000 });
    assert.match(r.stdout, /stopped before the run lock/, `the command took the early stop: ${r.stdout.slice(-300)} ${String(r.stderr).slice(0, 200)}`);
    // CodeRabbit pre-pr-partial-run.test.mjs:555: the run-2 early stop prints the same first words. Only the summary stop says why: this row must prove the summary path.
    assert.match(r.stdout, /stopped before the run lock: the summary check failed/, 'the stop is the missing-summary stop, not the run-2 stop');
    assert.notEqual(r.status, 0);
    assert.equal(read('review', repo.head), null, 'the carried review pick is gone');
    assert.equal(read('land', repo.head), null, 'the carried Land tap is gone');
    assert.ok(read('paid-round', repo.head), 'a tap that no carry wrote stays');
  } finally { restore(); }
});

test('SKL7: a throw inside the run still drops the carried rows at HEAD, and the error goes on (seat review, item C)', async () => {
  // Breaks when: runPrePr has no catch: a throw from resolveConfig, a log write or a step leaves the carried Land tap at a head whose run died (exit 3).
  const { tap, read, restore } = await sklStore();
  try {
    const repo = makeRepo();
    tap('review', 'No review, land on CI ($0)', repo.head, { carried: true });
    tap('land', 'Land now', repo.head, { carried: true });
    tap('paid-round', 'Keep open', repo.head);
    await assert.rejects(prePr(repo, { bodyText: 'Proof type: docs\n', summaryCheck: () => { throw new Error('boom in a step'); } }), /boom in a step/);
    assert.equal(read('review', repo.head), null, 'the carried review pick is gone');
    assert.equal(read('land', repo.head), null, 'the carried Land tap is gone');
    assert.ok(read('paid-round', repo.head), 'a tap that no carry wrote stays');
  } finally { restore(); }
});

test('SKL10: an early refusal while HEAD moves from A to B drops the carried rows at A and at B (CodeRabbit pre-pr.mjs:2586)', async () => {
  // Breaks when: the early-stop cleanup reads only the HEAD of the moment: the stamp removal can wait for a lock for seconds, HEAD moves to B, and the carried Land tap at A, the head that failed, stays.
  const { tap, read, restore } = await sklStore();
  try {
    const repo = makeRepo();
    const headA = repo.head;
    git(repo.dir, 'commit', '-q', '--allow-empty', '-m', 'moved during the stamp removal');
    const headB = git(repo.dir, 'rev-parse', 'HEAD');
    for (const h of [headA, headB]) { tap('review', 'No review, land on CI ($0)', h, { carried: true }); tap('land', 'Land now', h, { carried: true }); }
    tap('paid-round', 'Keep open', headB); // Dave's own tap at B: no carriedFrom
    const { dropCarriedOnEarlyFail } = await import('./pre-pr.mjs');
    const fail = { step: 'summary', status: 'FAIL', detail: 'no summary file', notes: [] };
    const out = await dropCarriedOnEarlyFail({ root: repo.dir, earlyFail: fail, startHead: headA });
    assert.equal(out.detail, fail.detail, 'a good drop leaves the FAIL text as it was');
    for (const h of [headA, headB]) {
      assert.equal(read('review', h), null, `the carried review pick at ${h.slice(0, 7)} is gone`);
      assert.equal(read('land', h), null, `the carried Land tap at ${h.slice(0, 7)} is gone`);
    }
    assert.ok(read('paid-round', headB), 'a tap that no carry wrote stays');
  } finally { restore(); }
});

test('SKL11: a throw in a step after HEAD moved from A to B drops the carried rows at A and at B, and the error goes on (CodeRabbit pre-pr.mjs:2596)', async () => {
  // Breaks when: the catch in runPrePr drops only the HEAD it reads after the throw (B): a run that started at A leaves A, the head it was checking, with its carried Land tap.
  const { tap, read, restore } = await sklStore();
  try {
    const repo = makeRepo();
    const headA = repo.head;
    tap('review', 'No review, land on CI ($0)', headA, { carried: true });
    tap('land', 'Land now', headA, { carried: true });
    let headB = null;
    const summaryCheck = () => { // runs after runPrePrSteps read its start head: move HEAD like a push from another session, then fail
      git(repo.dir, 'commit', '-q', '--allow-empty', '-m', 'moved during the run');
      headB = git(repo.dir, 'rev-parse', 'HEAD');
      tap('review', 'No review, land on CI ($0)', headB, { carried: true });
      tap('land', 'Land now', headB, { carried: true });
      throw new Error('boom after the move');
    };
    await assert.rejects(prePr(repo, { bodyText: 'Proof type: docs\n', summaryCheck }), /boom after the move/);
    for (const h of [headA, headB]) {
      assert.equal(read('review', h), null, `the carried review pick at ${h.slice(0, 7)} is gone`);
      assert.equal(read('land', h), null, `the carried Land tap at ${h.slice(0, 7)} is gone`);
    }
  } finally { restore(); }
});

test('SKL12: a handled signal drops the carried rows at the start head and at HEAD after the lock is freed and before the tree walk, and still exits (CodeRabbit pre-pr.mjs:3023-3031)', async () => {
  // Breaks when: the handler ends the process with no cleanup (a closed console or Ctrl+C leaves a carried Land tap), or the drop moves before the END row and the lock: the old order is children, END row, lock, tree walk.
  const { dec, tap, read, restore } = await sklStore();
  try {
    const repo = makeRepo();
    const headA = repo.head;
    git(repo.dir, 'commit', '-q', '--allow-empty', '-m', 'moved while the run was in a gate');
    const headB = git(repo.dir, 'rev-parse', 'HEAD');
    for (const h of [headA, headB]) { tap('review', 'No review, land on CI ($0)', h, { carried: true }); tap('land', 'Land now', h, { carried: true }); }
    tap('paid-round', 'Keep open', headB); // Dave's own tap: no carriedFrom
    const { handleRunSignal } = await import('./pre-pr.mjs');
    const calls = [];
    const stubs = { root: repo.dir, startHead: headA, headNow: () => headB, now: () => 0, stopChildren: () => calls.push('children'), endRow: (c) => calls.push(`end-row ${c}`), release: () => calls.push('lock'), killTrees: () => calls.push('trees'), exit: (c) => calls.push(`exit ${c}`) };
    handleRunSignal(143, { ...stubs, drop: ({ head }) => { calls.push(`drop ${head.slice(0, 7)}`); return dec.decisionDropCarried({ head }); } });
    assert.deepEqual(calls, ['children', 'end-row 143', 'lock', `drop ${headA.slice(0, 7)}`, `drop ${headB.slice(0, 7)}`, 'trees', 'exit 143'], 'the old order stays; the drop sits between the lock and the tree walk');
    for (const h of [headA, headB]) {
      assert.equal(read('review', h), null, `the carried review pick at ${h.slice(0, 7)} is gone`);
      assert.equal(read('land', h), null, `the carried Land tap at ${h.slice(0, 7)} is gone`);
    }
    assert.ok(read('paid-round', headB), 'a tap that no carry wrote stays');
    // A drop that fails is named on stderr and never stops the exit.
    const warned = [];
    const calls2 = [];
    handleRunSignal(130, { ...stubs, exit: (c) => calls2.push(`exit ${c}`), drop: () => ({ ok: false, reason: 'store-locked' }), warn: (text) => warned.push(text) });
    assert.match(warned.join('\n'), /could not be dropped.*store-locked/s);
    assert.deepEqual(calls2.slice(-1), ['exit 130'], 'the process still exits with the signal code');
    // After a lock refusal the second head is not tried: each try would wait for the lock again, and the process ends soon (seat pre-slot review, should-fix).
    const tried = [];
    handleRunSignal(129, { ...stubs, exit: () => {}, drop: ({ head }) => { tried.push(head.slice(0, 7)); return { ok: false, reason: 'lock' }; }, warn: () => {} });
    assert.deepEqual(tried, [headA.slice(0, 7)], 'the second head is skipped after a lock refusal');
  } finally { restore(); }
});

// The clock and the HEAD read are seams of these two rows: neither reads the wall clock nor waits for git, so machine load cannot change the result.
const signalDropStubs = (root, startHead, headB) => ({ root, startHead, headNow: () => headB, stopChildren: () => {}, endRow: () => {}, release: () => {}, killTrees: () => {}, exit: () => {} });
const twoHeads = () => {
  const repo = makeRepo();
  const headA = repo.head;
  git(repo.dir, 'commit', '-q', '--allow-empty', '-m', 'moved while the run was in a gate');
  return { repo, headA, headB: git(repo.dir, 'rev-parse', 'HEAD') };
};

test('SKL18: the drops of a handled signal share one deadline: the second head gets only the time that the first one left (CodeRabbit PR 1090, pre-pr.mjs:3052)', async () => {
  // Breaks when: each drop gets the full lock wait again: two heads then wait twice, and Windows ends node about 5 s after a closed console, before the tree walk.
  const { handleRunSignal } = await import('./pre-pr.mjs');
  const { repo, headA, headB } = twoHeads();
  let clock = 10_000;
  const waits = [];
  handleRunSignal(143, { ...signalDropStubs(repo.dir, headA, headB), now: () => clock, drop: ({ lockWaitMs }) => { waits.push(lockWaitMs); clock += 1200; return { ok: true }; } });
  assert.deepEqual(waits, [1500, 300], 'the first drop may wait 1.5 s, the second only what is left of that');
});

test('SKL19: with no time left the next head is not dropped and is named on stderr; a wait of 0 is never passed on (decisionDropCarried reads 0 as its 5 s default)', async () => {
  // Breaks when: a used-up deadline still calls the drop: with a wait of 0 the store then waits its default 5 s, longer than before the deadline.
  const { handleRunSignal } = await import('./pre-pr.mjs');
  const { repo, headA, headB } = twoHeads();
  let clock = 10_000;
  const tried = [];
  const warned = [];
  handleRunSignal(143, { ...signalDropStubs(repo.dir, headA, headB), now: () => clock, warn: (text) => warned.push(text), drop: ({ head }) => { tried.push(head); clock += 1500; return { ok: true }; } });
  assert.deepEqual(tried, [headA], 'only the first head is tried');
  assert.match(warned.join('\n'), new RegExp(`could not be dropped.*${headB.slice(0, 7)}: not tried`, 's'));
});

test('SKL20: with no headNow seam a handled signal reads the HEAD of now from git (the wire proof that SKL12 had)', async () => {
  // Breaks when: the default of the headNow seam no longer reads git (d.headNow ?? signalHeadNow): a HEAD that moved during the run keeps its carried rows.
  const { handleRunSignal } = await import('./pre-pr.mjs');
  const { repo, headA, headB } = twoHeads();
  const { headNow: _seam, ...stubs } = signalDropStubs(repo.dir, headA, headB);
  const seen = new Set();
  // The real read is bounded to 1 s, so a loaded machine can miss it: the call is repeated, at most 30 times.
  for (let i = 0; i < 30 && !seen.has(headB); i += 1) handleRunSignal(143, { ...stubs, now: () => 0, drop: ({ head }) => { seen.add(head); return { ok: true }; } });
  assert.ok(seen.has(headB), 'the head that git reads now was dropped');
});

test('SKL14: a handled signal in the middle of a real run drops the carried rows with no seam but the process actions (seat pre-slot review, must-fix 2)', async () => {
  // Breaks when: runPrePrSteps never sets the run state the handler reads (activeRun), or the default drop (the createRequire load of decisions.mjs, the real store) does not work: SKL12 injects root, startHead and drop, so neither shows there.
  const { tap, read, restore } = await sklStore();
  try {
    const repo = makeRepo();
    tap('review', 'No review, land on CI ($0)', repo.head, { carried: true });
    tap('land', 'Land now', repo.head, { carried: true });
    tap('paid-round', 'Keep open', repo.head); // Dave's own tap: no carriedFrom
    const { handleRunSignal } = await import('./pre-pr.mjs');
    const exits = [];
    let during = null;
    const summaryCheck = () => { // runs after runPrePrSteps set its run state: a signal arrives now
      handleRunSignal(143, { stopChildren: () => {}, endRow: () => {}, release: () => {}, killTrees: () => {}, exit: (c) => exits.push(c) });
      during = { review: read('review', repo.head), land: read('land', repo.head), paid: read('paid-round', repo.head) }; // read BEFORE the run ends: the catch of runPrePr would drop them too
      throw new Error('stop the run here');
    };
    await assert.rejects(prePr(repo, { bodyText: 'Proof type: docs\n', summaryCheck }), /stop the run here/);
    assert.deepEqual(exits, [143], 'the handler exited with the signal code');
    assert.equal(during.review, null, 'the carried review pick was dropped by the handler');
    assert.equal(during.land, null, 'the carried Land tap was dropped by the handler');
    assert.ok(during.paid, 'a tap that no carry wrote stays');
  } finally { restore(); }
});

test('SKL16: a signal that arrives after the run returned drops nothing (activeRun is cleared; seat re-review, nit 2)', async () => {
  // Breaks when: runPrePr leaves the run state set: a late signal then drops the carried rows of a run that PASSED, and the stamp it wrote loses its Land tap.
  const { tap, read, restore } = await sklStore();
  try {
    const repo = makeRepo();
    tap('review', 'No review, land on CI ($0)', repo.head, { carried: true });
    tap('land', 'Land now', repo.head, { carried: true });
    const done = await prePr(repo, { bodyText: 'Proof type: docs\n' });
    assert.equal(done.result.ok, true, `the run passed: ${done.result.lines.join('\n')}`);
    assert.ok(read('land', repo.head), 'a good run keeps the carried Land tap');
    const { handleRunSignal } = await import('./pre-pr.mjs');
    const exits = [];
    handleRunSignal(143, { stopChildren: () => {}, endRow: () => {}, release: () => {}, killTrees: () => {}, exit: (c) => exits.push(c) });
    assert.deepEqual(exits, [143], 'the handler still exits');
    assert.ok(read('land', repo.head), 'the carried Land tap of the passed run is still there after the late signal');
    assert.ok(read('review', repo.head), 'and the review pick');
  } finally { restore(); }
});

test('SKL17: the head read of a handled signal is bounded to 1 s and never throws (seat re-review, nit 1)', async () => {
  // Breaks when: the head read in the signal drop has no timeout: a hung git holds the handler, and Windows ends node about 5 s after a closed console before the lock and the tree walk finish.
  const { signalHeadNow } = await import('./pre-pr.mjs');
  const repo = makeRepo();
  const unbounded = (command, args, opts) => spawnSync(command, args, { ...opts, timeout: 60_000 }); // a real git read with no race against the 1 s bound
  assert.equal(signalHeadNow(repo.dir, unbounded), repo.head, 'a real read returns the HEAD of the folder');
  let seen = null;
  const hung = (command, args, opts) => { seen = { command, args, opts }; return { status: null, error: new Error('spawnSync git ETIMEDOUT') }; };
  assert.equal(signalHeadNow(repo.dir, hung), null, 'a timed-out read gives no head and no throw');
  assert.equal(seen.opts.timeout, 1000, 'the read has a timeout of 1 s');
  assert.deepEqual(seen.args, ['rev-parse', 'HEAD']);
  assert.equal(signalHeadNow(repo.dir, () => { throw new Error('boom'); }), null, 'a throw gives no head');
  assert.equal(signalHeadNow(null), null, 'no folder gives no head');
});

test('SKL15: installRunLockHandlers installs one handler per signal that calls handleRunSignal with the signal code, and removes them (seat pre-slot review, must-fix 2)', async () => {
  // Breaks when: a handler is wired to anything but handleRunSignal, or loses its exit code. The listeners are called directly: emitting SIGINT on this process would reach the test runner too.
  const { installRunLockHandlers } = await import('./pre-pr.mjs');
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  const before = Object.fromEntries([...signals, 'exit'].map((s) => [s, process.listeners(s)]));
  const seen = [];
  const realExit = process.exit;
  const exited = [];
  process.exit = (code) => { exited.push(code); }; // a handler that ignores the `handle` seam would end this test process: it must fail the row instead
  const uninstall = installRunLockHandlers({ handle: (code) => seen.push(code) });
  try {
    for (const signal of signals) {
      const mine = process.listeners(signal).filter((l) => !before[signal].includes(l));
      assert.equal(mine.length, 1, `one new ${signal} listener`);
      mine[0]();
    }
  } finally { uninstall(); process.exit = realExit; }
  assert.deepEqual(exited, [], 'no handler reached process.exit: each one called the injected handle');
  assert.deepEqual(seen, [130, 143, 129], 'each handler passed its exit code to handleRunSignal');
  for (const s of [...signals, 'exit']) assert.deepEqual(process.listeners(s), before[s], `${s}: the listeners are as they were after the uninstall`);
});

test('SKL13: an early refusal that can neither remove the old stamp nor write the void marker says the old stamp may still stand (CodeRabbit pre-pr.mjs:1342)', async () => {
  // Breaks when: removeStampLocked drops the result of writeVoidMarker: the summary refusal then says only "the stamp lock is held" while no marker voids the old stamp.
  const { restore } = await sklStore();
  const repo = makeRepo();
  const stampFile = path.join(repo.dir, STAMP_REL);
  mkdirSync(path.dirname(stampFile), { recursive: true });
  writeFileSync(stampFile, JSON.stringify({ head: 'a'.repeat(40) }));
  writeFileSync(`${stampFile}.lock`, `${process.pid} held-by-the-test`);
  mkdirSync(`${stampFile}.void`); // a folder where the marker file must go: the write fails
  process.env.PRE_PR_STAMP_LOCK_WAIT_MS = '100';
  try {
    const { summaryBeforeLock } = await import('./pre-pr.mjs');
    const summaryCheck = () => ({ result: { step: 'summary', status: 'FAIL', detail: 'no summary file', notes: [] }, sha: null });
    const config = JSON.parse(readFileSync(path.join(REPO_ROOT, 'review-router.config.json'), 'utf8')); // the scratch repo has none, and a missing config ends the check before the stamp removal
    const out = summaryBeforeLock({ root: repo.dir, config, summaryCheck, gateLogFile: path.join(repo.dir, 'gate-log.jsonl') });
    assert.equal(out.status, 'FAIL');
    assert.match(out.detail, /no summary file/);
    assert.match(out.detail, /may still stand/);
    // Control: only the lock is held (the marker can be written): the old text stays.
    rmSync(`${stampFile}.void`, { recursive: true, force: true });
    const out2 = summaryBeforeLock({ root: repo.dir, config, summaryCheck, gateLogFile: path.join(repo.dir, 'gate-log.jsonl') });
    assert.match(out2.detail, /the stamp lock is held: the old stamp was not removed/);
    assert.doesNotMatch(out2.detail, /may still stand/);
  } finally { restore(); try { unlinkSync(`${stampFile}.lock`); } catch { /* the lock is gone */ } }
});

test('SKL9: a void marker that cannot be written is named in the stamp-lock FAIL row (seat review, item H)', async () => {
  // Breaks when: writeVoidMarker swallows its error and the row stays silent: the run says only "lock held" while an older stamp may still stand with no marker to void it.
  const { restore } = await sklStore();
  const repo = makeRepo();
  const stampFile = path.join(repo.dir, STAMP_REL);
  mkdirSync(path.dirname(stampFile), { recursive: true });
  writeFileSync(`${stampFile}.lock`, `${process.pid} held-by-the-test`);
  mkdirSync(`${stampFile}.void`); // a folder where the marker file must go: the write fails
  process.env.PRE_PR_STAMP_LOCK_WAIT_MS = '200';
  try {
    const { writeVoidMarker } = await import('./pre-pr.mjs');
    assert.equal(writeVoidMarker(stampFile), false, 'a failed marker write answers false');
    const bad = await prePr(repo, { bodyText: 'Proof type: docs\n' });
    const row = bad.result.results.find((r) => r.step === 'stamp-lock');
    assert.equal(row?.status, 'FAIL', bad.result.lines.join('\n'));
    assert.match(row.detail, /void marker could not be written/);
    const other = path.join(repo.dir, 'other', 'stamp.json');
    assert.equal(writeVoidMarker(other), true, 'a good marker write answers true');
  } finally { restore(); try { unlinkSync(`${stampFile}.lock`); } catch { /* the lock is gone */ } }
});

test('SKL8: every test file that runs pre-pr in this process or starts the command points the decision store at a temp file (seat review, item A)', () => {
  // Breaks when: a harness calls runPrePr or the command with the account store: a failing run then reads, locks and may rewrite Dave live decisions.json (the account home ignores HOME).
  const runs = /\brunPrePr(?:Steps)?\(|join\(HERE, 'pre-pr\.mjs'\), '--body'/;
  const files = readdirSync(HERE).filter((f) => /\.(?:test|cases|fixtures)\.mjs$/.test(f));
  assert.ok(files.length > 20, 'the scan found the test files');
  // CodeRabbit pre-pr-partial-run.test.mjs:604: the word alone in a comment or a string is not a store setting. Only an assignment, an env entry or a dropCarried option counts.
  // A setting needs a value: an empty string, undefined or null is no override (seat pre-slot review, should-fix).
  const VALUE = '\\s*(?!(?:\'\'|""|``|undefined\\b|null\\b|[,;})]))\\S';
  const sets = new RegExp(`process\\.env\\.CCV3_DECISIONS_FILE\\s*=(?!=)${VALUE}|\\bCCV3_DECISIONS_FILE\\s*:${VALUE}|\\[DECISIONS_ENV\\]\\s*:${VALUE}|\\bdropCarried\\s*:${VALUE}`, 'm');
  for (const [text, want] of [
    ["process.env.CCV3_DECISIONS_FILE = tmp('x', 'd.json');", true], ["env = { CCV3_DECISIONS_FILE: store }", true], ["const env = { [DECISIONS_ENV]: store };", true], ['await run({ dropCarried: () => ({ ok: true }) })', true],
    ["process.env.CCV3_DECISIONS_FILE = '';", false], ['process.env.CCV3_DECISIONS_FILE = undefined;', false], ["env = { CCV3_DECISIONS_FILE: '' }", false], ['env = { CCV3_DECISIONS_FILE: null }', false], ['dropCarried: undefined', false], ['const x = 1;', false],
  ]) assert.equal(sets.test(text), want, `the setting check on: ${text}`);
  const noComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''); // a setting that sits in a comment is not a setting
  const bad = files.filter((f) => { const t = noComments(readFileSync(path.join(HERE, f), 'utf8')); return runs.test(t) && !sets.test(t); });
  assert.deepEqual(bad, [], `these files run pre-pr and set neither a temp decision store nor a dropCarried seam: ${bad.join(', ')}`);
});

test('SKL5: HEAD moves during the run: the carried rows at the start head and at the new head are both dropped (T1-C)', async () => {
  // Breaks when: runPrePrSteps drops only the start head: the run FAILs on git:stable, and a carried Land tap at the NEW head (the one the card now stands on) stays.
  const { tap, read, restore } = await sklStore();
  try {
    const repo = makeRepo();
    const startHead = repo.head;
    tap('review', 'No review, land on CI ($0)', startHead, { carried: true });
    tap('land', 'Land now', startHead, { carried: true });
    let movedHead = null;
    const envCheck = (o) => { // runs once, before git:stable: move HEAD like a push or a merge from another session would
      git(repo.dir, 'commit', '-q', '--allow-empty', '-m', 'moved during the run');
      movedHead = git(repo.dir, 'rev-parse', 'HEAD');
      tap('review', 'No review, land on CI ($0)', movedHead, { carried: true });
      tap('land', 'Land now', movedHead, { carried: true });
      tap('paid-round', 'Keep open', movedHead);
      return NO_ENV(o);
    };
    const run = await prePr(repo, { bodyText: 'Proof type: docs\n', envCheck });
    assert.equal(run.result.ok, false);
    assert.ok(run.result.results.some((r) => r.step === 'git:stable' && r.status === 'FAIL'), 'the run failed on the moved HEAD');
    for (const h of [startHead, movedHead]) {
      assert.equal(read('review', h), null, `the carried review pick at ${h.slice(0, 7)} is gone`);
      assert.equal(read('land', h), null, `the carried Land tap at ${h.slice(0, 7)} is gone`);
    }
    assert.ok(read('paid-round', movedHead), 'a row that no carry wrote stays');
  } finally { restore(); }
});

test('SKL6: a drop that fails is a FAIL detail of the run, not swallowed (T1-C)', async () => {
  // Breaks when: the { ok: false } of decisionDropCarried is ignored (a try/catch around the call): the run reports no sign that a carried Land tap may still stand.
  const { restore } = await sklStore();
  const repo = makeRepo();
  const stampFile = path.join(repo.dir, STAMP_REL);
  mkdirSync(path.dirname(stampFile), { recursive: true });
  writeFileSync(`${stampFile}.lock`, `${process.pid} held-by-the-test`); // a failing run
  process.env.PRE_PR_STAMP_LOCK_WAIT_MS = '200';
  try {
    const bad = await prePr(repo, { bodyText: 'Proof type: docs\n', dropCarried: () => ({ ok: false, reason: 'store-locked' }) });
    assert.equal(bad.result.ok, false);
    const row = bad.result.results.find((r) => r.step === 'carried-rows');
    assert.equal(row?.status, 'FAIL', bad.result.lines.join('\n'));
    assert.match(row.detail, /store-locked/);
    // A drop that throws is the same.
    const thrown = await prePr(repo, { bodyText: 'Proof type: docs\n', dropCarried: () => { throw new Error('boom'); } });
    assert.match(thrown.result.results.find((r) => r.step === 'carried-rows')?.detail ?? '', /boom/);
  } finally { restore(); try { unlinkSync(`${stampFile}.lock`); } catch { /* the lock is gone */ } }
});
