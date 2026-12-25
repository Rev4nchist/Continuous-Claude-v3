#!/usr/bin/env node
/**
 * cr-early.mjs: CLI review run 1 on the seat GO head, while the card waits in the queue (card prepr-cli-early).
 *
 * Usage: node scripts/github/cr-early.mjs        (in the card's worktree, after the GO, before the slot word)
 *
 * It runs runCodeRabbit() of pre-pr.mjs alone: no gates, no run lock, no stamp. pre-pr later reuses the saved review on the same
 * head, or on that head plus clean merges of fork/main. It is run 1 only: it never claims the run 2 tap or the cap tap.
 * It reads the machine twice (3 GB free, load under 70) and takes one small lock file of its own: one early review at a time.
 * It is a separate file because run-lock counts a lock-less pre-pr.mjs process as a running pre-pr.
 * Exit: 0 reviewed, 1 refused or the review did not finish, 2 an unreadable fact.
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnDetachedHidden } from '../lib/spawn-hidden.mjs';
import { bothSidePaths, changedFiles, countedRuns, crPaths, defaultCrRunner, fetchBase, guardBaseOf, isDocsOnly, killActiveCr, makeGit, resolveBaseCommit, resolveConfig, runCodeRabbit } from './pre-pr.mjs';
import { killChild } from './lib/proc.mjs';
import { cliCapOf } from './cr-paid.mjs';
import { liveRecordsRoot } from '../eval/review-eval/band-state.mjs';
import { realSamples } from '../coordination/run-lock.mjs';

const MIN_FREE_GB = 3;
const MAX_LOAD = 70;
const SECOND_READ_MS = 30_000;
const TIMEOUT_MS = 30 * 60_000;
const SEAT = 'RE Program Seat';

const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const defaultLockFile = () => path.join(os.homedir(), '.claude', 'state', 'cr-early.lock');
async function machineRead() {
  const s = await realSamples();
  return { freeGB: median(s.free), loadPct: median(s.load) };
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}

/** The machine-wide early-review lock. false when a live process holds it. A dead holder's file is replaced. */
function takeLock(file, info) {
  mkdirSync(path.dirname(file), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try { writeFileSync(file, JSON.stringify(info), { flag: 'wx' }); return true; } catch (err) { if (err.code !== 'EEXIST') throw err; }
    let holder = null;
    try { holder = JSON.parse(readFileSync(file, 'utf8')); } catch { return false; } // half written: another run is taking it
    if (pidAlive(holder.pid) && !(Date.now() - Date.parse(holder.at) > TIMEOUT_MS + 10 * 60_000)) return false; // Windows reuses pids
    rmSync(file, { force: true });
  }
  return false;
}

/** The counter rows of this branch. A missing file is no run; a file that cannot be read throws. */
function counterRows(file) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch (err) { if (err.code === 'ENOENT') return []; throw err; }
  return JSON.parse(text).runs;
}

/** Why this head may not be reviewed early, or null. */
function refusal({ treeClean, goHead, head, v710Exit, rows }) {
  if (!treeClean) return 'the tree is not clean: the review reads committed work only';
  if (!goHead) return 'no seat GO row for this lane: ask the seat for a GO first';
  if (head !== goHead && v710Exit !== 0) return 'this head is not covered by the seat GO (V7.10 check)';
  if (countedRuns(rows) > 0 || rows.some((r) => r.complete === true)) return 'this branch has a CLI run already: the early review is run 1 only';
  return null;
}

const readPasses = (r) => r.freeGB >= MIN_FREE_GB && r.loadPct < MAX_LOAD;

/** Stop the live review child. By pid first: a closed terminal gives node about 5 s, and each table read of the tree walk can take that long. */
const stopReviewChild = () => killActiveCr((c) => {
  try { process.kill(c.pid, 'SIGKILL'); } catch { /* gone already */ }
  killChild(c);
});

/** A signal ends this process with no 'exit' event unless a handler asks for one. Returns the call that removes the handlers. */
function stopOnSignal(proc, stop) {
  const signals = [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129], ...(process.platform === 'win32' ? [['SIGBREAK', 149]] : [])];
  const handlers = [['exit', stop], ...signals.map(([signal, code]) => [signal, () => { stop(); proc.exit(code); }])];
  for (const [name, handler] of handlers) proc.on(name, handler);
  return () => { for (const [name, handler] of handlers) proc.removeListener(name, handler); };
}

/**
 * { ok, lines }. `o` holds the options of runCodeRabbit plus the facts the caller read (treeClean, goHead, v710Exit) and the seams
 * reads, sleep, lockFile, proc and stopChild. `onStart` runs once, when a review really starts: a reuse or a skip announces nothing.
 */
export async function earlyReview(o) {
  const { treeClean, goHead, v710Exit, reads = machineRead, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), lockFile = defaultLockFile(), onStart = () => {}, proc = process, stopChild = stopReviewChild, onStop = () => {}, ...run } = o;
  const no = (why) => ({ ok: false, started: false, lines: [`REFUSED: ${why}. No CLI review was started.`] });
  const counter = crPaths(run.root, run.branch, run.base).counter;
  const why = refusal({ treeClean, goHead, head: run.head, v710Exit, rows: counterRows(counter) });
  if (why) return no(why);
  const first = await reads();
  if (!readPasses(first)) return no(`first machine read: ${first.freeGB.toFixed(1)} GB free, load ${first.loadPct} (floor ${MIN_FREE_GB} GB, load under ${MAX_LOAD})`);
  await sleep(SECOND_READ_MS);
  const second = await reads();
  if (!readPasses(second)) return no(`second machine read: ${second.freeGB.toFixed(1)} GB free, load ${second.loadPct}`);
  if (!takeLock(lockFile, { pid: process.pid, branch: run.branch, at: new Date().toISOString() })) return no(`another early review holds ${lockFile}`);
  let stopped = false; // a signal raises 'exit' too: stop once
  const removeHandlers = stopOnSignal(proc, () => {
    if (stopped) return;
    stopped = true;
    stopChild();
    rmSync(lockFile, { force: true }); // the exit skips the finally below
    onStop();
  });
  let started = false;
  const onSpawned = (spawned) => {
    if (!spawned || started) return;
    started = true;
    onStart();
  };
  try {
    const refuse = () => ({ ok: false, reason: 'early-review' });
    // early: the counter row says so from its first write, under the CLI lock. This script writes the counter nowhere else.
    const r = await runCodeRabbit({ ...run, capOverride: null, claimRun2: refuse, claimOverride: refuse, early: true, onSpawned });
    return { ok: r.status === 'PASS', started, status: r.status, lines: [`${r.status} coderabbit - ${r.detail}`, ...(r.notes ?? []).map((n) => `    ${n}`)] };
  } finally {
    removeHandlers();
    rmSync(lockFile, { force: true });
  }
}

// ---------- the script ----------

/** The facts of this checkout: the GO row, the V7.10 check, the tree, the band config. Loaded here: v710-check imports pre-pr.mjs. */
async function factsOfCheckout() {
  const top = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', windowsHide: true });
  if (top.status !== 0) throw new Error('this folder is not a git checkout');
  const root = path.resolve(top.stdout.trim());
  const git = makeGit(root);
  const branch = git(['branch', '--show-current']).stdout.trim();
  const lane = /^card\/([A-Za-z0-9._-]+)$/.exec(branch)?.[1];
  if (!lane) throw new Error(`the branch ${branch || '(none)'} is not a card branch`);
  if (fetchBase(root, 'main')?.state !== 'ok') throw new Error('the fetch of fork/main failed');
  const [{ readRows }, { v710Check }] = await Promise.all([import('../coordination/seat-facts.mjs'), import('../coordination/v710-check.mjs')]);
  const goRow = readRows({ kind: 'go', lane }).map(({ row }) => row).sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).at(-1) ?? null;
  const head = git(['rev-parse', 'HEAD']).stdout.trim();
  const baseCommit = resolveBaseCommit(git, 'main');
  if (!baseCommit) throw new Error('the base commit cannot be read');
  const config = resolveConfig({ root, git });
  const paths = changedFiles(git, 'main', baseCommit).paths;
  const status = git(['status', '--porcelain']);
  return {
    root, branch, lane, head, baseCommit, config, base: 'main', now: new Date(), runner: defaultCrRunner, timeoutMs: TIMEOUT_MS,
    log: (line) => console.error(line), cliCapUsd: cliCapOf(config), changedPaths: paths, docsOnly: isDocsOnly(paths, config),
    guardPaths: bothSidePaths(git, `${baseCommit}...HEAD`), guardBase: guardBaseOf(git, 'main'), headGit: git, bandDeps: { recordsRoot: liveRecordsRoot() },
    treeClean: status.status === 0 && status.stdout.trim() === '', goHead: goRow?.head ?? null,
    v710Exit: goRow ? v710Check({ cwd: root, go: goRow.head, head, files: goRow.files }).exitCode : 1,
  };
}

/** The two lane tool calls of one line: the note of this lane and the message to the seat. */
function laneCalls(lane, text) {
  const clock = new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short' });
  return {
    cli: path.join(os.homedir(), '.claude', 'scripts', 'lane.mjs'),
    calls: [['note', lane, `${clock} ${text}`], ['say', `lane ${lane}: ${clock} ${text}`, '--to', SEAT]],
  };
}

/**
 * The lane note and the seat line. A line that cannot be written is printed, so the builder sends it by hand. Never spawnSync:
 * the START line goes out while the review child runs, and a blocked loop runs no signal handler.
 */
async function laneLine(lane, text) {
  const { cli, calls } = laneCalls(lane, text);
  for (const args of calls) {
    const ok = await new Promise((resolve) => {
      const child = spawn(process.execPath, [cli, ...args], { stdio: 'ignore', windowsHide: true, timeout: 30_000 });
      child.on('error', () => resolve(false));
      child.on('close', (code) => resolve(code === 0));
    });
    if (!ok) console.error(`cr-early: this lane line was not written, send it by hand: ${args.join(' ')}`);
  }
}

/** The END of a stopped review: detached children that outlive this process, with no console window. */
function lastLaneLine(lane, text) {
  const { cli, calls } = laneCalls(lane, text);
  for (const args of calls) spawnDetachedHidden(process.execPath, [cli, ...args], { stdio: 'ignore' }).unref();
}

/**
 * The review with its START and END lines. The lines run one after the other and never hold the review back. A START always gets
 * an END: the seat holds the branch until it reads one. A signal ends the process with no finally, so it uses sendLast, which
 * must not wait.
 */
export async function announced(facts, send, review = earlyReview, sendLast = () => {}) {
  const short = String(facts.head).slice(0, 8);
  let started = false;
  let sent = Promise.resolve();
  const say = (text) => { sent = sent.then(() => send(text)); };
  let end = 'ERROR';
  try {
    const out = await review({
      ...facts,
      onStart: () => { started = true; say(`EARLY CR START ${short}. No PRE-PR START on this branch until it ends.`); },
      onStop: () => { if (started) sendLast(`EARLY CR END INTERRUPTED ${short}. The review was stopped and has no result.`); },
    });
    end = out.status;
    return out;
  } finally {
    if (started) say(`EARLY CR END ${end} ${short}. NEXT: send the findings to the seat before a slot word.`);
    await sent;
  }
}

async function main() {
  const { lane, ...facts } = await factsOfCheckout();
  const out = await announced(facts, (text) => laneLine(lane, text), earlyReview, (text) => lastLaneLine(lane, text));
  for (const line of out.lines) console.log(line);
  process.exit(out.ok ? 0 : 1);
}

// realpath as in pre-pr.mjs: a junction or another drive-letter case must not make a run that does nothing exit 0.
function isDirectRun() {
  if (!process.argv[1]) return false;
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url)); }
}

if (isDirectRun()) {
  main().catch((err) => { console.error(`cr-early: ${err.message}`); process.exit(2); });
}
