#!/usr/bin/env node
/**
 * wake-watch.mjs -- card coord-seat-wake-watch. What a builder starts with run_in_background at each wait, and first after an adopt, a resume or a compact.
 *
 *   node scripts/coordination/wake-watch.mjs [--total N]      N is 1 to 3600 seconds, default 3600. The session id comes from CLAUDE_CODE_SESSION_ID.
 *
 * It runs `lane.mjs inbox --wait --timeout <T> [--after MARK]` as a child, again and again, for at most N seconds in all (each wait is at most 600 s):
 *   - the mark is <dir>/<SID8>.mark: the id of the last event this watch reported, a whole number. No mark, or a damaged one, means no --after.
 *   - exit 0 of the wait: it prints the event line, writes the new mark (a temp file, then a rename), removes the heartbeat and exits 0. The line has the
 *     event id, the sender and the kind, never the body: read the body on the next prompt page, or with `lane.mjs inbox --id <N>`.
 *   - exit 75 of the wait (its time ran out): it waits again with the same mark, until N seconds have passed. Then it exits 75, with one line on stderr.
 *   - another exit code of the wait is passed on, with its stderr.
 *   - the heartbeat file (lib/heartbeat.mjs) is written before the first wait and every 30 s, and removed at the end. A watcher that is killed cannot remove
 *     it: the reader of the send-word card calls the file dead when the pid is gone or the last beat is 60 s old.
 * The mark moves only when an event ends a wait. That is what makes the next wait quiet: the wait writes no cursor of its own, so an event it already
 * reported would end the next wait at once. It proves that the watcher saw the event, never that the session took a turn.
 *
 * Test seams, read ONLY when WAKE_WATCH_ALLOW_ENV is exactly "1": WAKE_WATCH_LANE_CLI (a script that stands in for lane.mjs), WAKE_WATCH_DIR (the folder of the
 * mark and the heartbeat). It never edits a lane, and it never writes a cursor.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { realPidStart } from './run-lock.mjs';
import { defaultDir, heartbeatPath, writeHeartbeat } from './lib/heartbeat.mjs';

export const TOTAL_S = 3600;
export const WAIT_S = 600;
export const BEAT_MS = 30_000;
const EVENT_ID = /^[1-9]\d{0,17}$/;
const SESSION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const EVENT_LINE = /^inbox wait: event ([1-9]\d{0,17}) from \S/m;
const USAGE = 'usage: node scripts/coordination/wake-watch.mjs [--total N] (N is a whole number of seconds from 1 to 3600, default 3600; the session id is CLAUDE_CODE_SESSION_ID)';

const seamsOn = (env) => env.WAKE_WATCH_ALLOW_ENV === '1';
export const markPath = (sid8, dir = defaultDir()) => path.join(dir, `${sid8}.mark`);

/** The mark of one session as a string of digits, or null (no file, a damaged file, a number that is not an event id). Never throws. */
export function readMark(sid8, dir = defaultDir()) {
  try {
    const text = fs.readFileSync(markPath(sid8, dir), 'utf8').trim();
    return EVENT_ID.test(text) ? text : null;
  } catch { return null; }
}

/** Writes the mark (a temp file, then a rename). Returns null, or the reason when it failed: the event line must still reach the builder (CodeRabbit CLI run 1). */
function writeMark(sid8, dir, id) {
  const file = markPath(sid8, dir);
  const tmp = `${file}.tmp-${process.pid}`;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(tmp, id);
    fs.renameSync(tmp, file);
    return null;
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* nothing more to do */ }
    return err.message;
  }
}

function removeQuietly(file) { try { fs.rmSync(file, { force: true }); } catch { /* a file that stays reads as dead */ } }

/**
 * The watch loop. `runWait({ afterId, timeoutS })` runs one `inbox --wait` and returns { code, out, err }. Returns { code, eventId?, line?, err? }.
 * `now` is the clock of the total time (a test passes a fake one); the heartbeat uses the real clock. The heartbeat is removed on every way out.
 */
export async function runWatch({ sid, dir = defaultDir(), runWait, pid = process.pid, pidStart = realPidStart(process.pid), totalS = TOTAL_S, waitS = WAIT_S, heartbeatMs = BEAT_MS, now = Date.now }) {
  // One lower case id for every file name: the heartbeat, the mark and the cleanup, and the readers (send-word reads <sid8 in lower case>.json).
  const sidLower = String(sid).toLowerCase();
  const sid8 = sidLower.slice(0, 8);
  const beat = () => { try { writeHeartbeat({ sid: sidLower, pid, pidStart, now: Date.now() }, { dir }); } catch { /* a beat that fails is a dead reading, never a crash */ } };
  const start = now();
  // A wait that ends with 75 has used its whole time-out, so the time used is the larger of the clock and the sum of those time-outs: a wait that ends
  // early with 75 (a test, a fault) never turns this loop into a hot loop of child processes.
  let spentS = 0;
  beat();
  const timer = setInterval(beat, heartbeatMs);
  try {
    for (;;) {
      const left = totalS - Math.max(spentS, Math.floor((now() - start) / 1000));
      if (left <= 0) return { code: 75, err: `wake-watch: no event in ${totalS} s` };
      const timeoutS = Math.min(waitS, left);
      const r = await runWait({ afterId: readMark(sid8, dir), timeoutS });
      if (r.code === 0) {
        const m = EVENT_LINE.exec(String(r.out));
        if (!m) return { code: 1, err: 'wake-watch: the wait ended with no event id in its text; the mark is kept' };
        const markError = writeMark(sid8, dir, m[1]);
        return { code: 0, eventId: m[1], line: String(r.out).split('\n').map((l) => l.trim()).find((l) => /^inbox wait: event [1-9]/.test(l)), ...(markError ? { markError } : {}) };
      }
      if (r.code !== 75) return { code: r.code, err: String(r.err ?? '').trim() || `wake-watch: the wait exited ${r.code}` };
      spentS += timeoutS;
    }
  } finally {
    clearInterval(timer);
    removeQuietly(heartbeatPath(sid8, dir));
  }
}

/** One `lane.mjs inbox --wait` as a child process. A child that cannot start is a code 1. */
function childWait(laneCli) {
  return ({ afterId, timeoutS }) => new Promise((resolve) => {
    const args = [laneCli, 'inbox', '--wait', '--timeout', String(timeoutS), ...(afterId === null ? [] : ['--after', afterId])];
    const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => resolve({ code: 1, out, err: `wake-watch: cannot start lane.mjs: ${e.message}` }));
    child.on('close', (code) => resolve({ code: code ?? 1, out, err }));
  });
}

function parseArgs(argv) {
  let totalS = TOTAL_S;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] !== '--total') throw new Error(USAGE);
    const v = argv[i + 1];
    if (typeof v !== 'string' || !/^[1-9]\d{0,3}$/.test(v) || Number(v) > TOTAL_S) throw new Error(USAGE);
    totalS = Number(v);
    i += 1;
  }
  return { totalS };
}

export async function main(argv, env = process.env, io = { out: (s) => process.stdout.write(s), err: (s) => process.stderr.write(s) }) {
  let totalS;
  try { ({ totalS } = parseArgs(argv)); } catch (e) { io.err(`${e.message}\n`); return 2; }
  const sid = env.CLAUDE_CODE_SESSION_ID;
  if (typeof sid !== 'string' || !SESSION_ID.test(sid)) { io.err(`${USAGE}\nwake-watch: CLAUDE_CODE_SESSION_ID is not a session id\n`); return 2; }
  const laneCli = (seamsOn(env) && env.WAKE_WATCH_LANE_CLI) || path.join(os.homedir(), '.claude', 'scripts', 'lane.mjs');
  const dir = (seamsOn(env) && env.WAKE_WATCH_DIR) || defaultDir();
  const r = await runWatch({ sid, dir, runWait: childWait(laneCli), totalS });
  if (r.code === 0) {
    io.out(`${r.line}\n`);
    if (r.markError) io.err(`wake-watch: the mark was NOT written (${r.markError}): the next watch may report this event again\n`);
  } else io.err(`${r.err}\n`);
  return r.code;
}

const isMain = (() => { try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (isMain) process.exitCode = await main(process.argv.slice(2));
