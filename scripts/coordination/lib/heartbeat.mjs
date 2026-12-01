/**
 * heartbeat.mjs -- card coord-seat-send-b. The wake-watch heartbeat: one small file for each session that waits on a watcher.
 *
 *   ~/.claude/state/wake-watch/<SID8>.json   { sid, pid, pidStart, beatAt }   (override: the `dir` argument)
 *
 * sid is the full session id, pid is the pid of the watcher, pidStart is its process start time in epoch ms (Windows reuses pids, so a pid
 * proves nothing alone) and beatAt is the time of the last beat in epoch ms.
 *
 * A reader calls a session live only when ALL hold: the file reads whole, the last beat is under 60 s old (and not more than 5 s ahead of
 * the clock), the pid runs, and its start time is within 2 s of the recorded one (as run-lock.mjs decides "the same process"). A doubt is
 * dead: a failed start-time read ('unknown'), a damaged file, a wrong shape. A heartbeat proves that a watcher runs, never that the session
 * got a turn, so a caller that skips a message for a live receiver must keep its own fallback (plan v2, D3).
 *
 * The writer is for the wake-watch card: temp file in the same folder, then rename, so a reader never sees half a file.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { realPidStart } from '../run-lock.mjs';

export const BEAT_MAX_AGE_MS = 60_000;
const FUTURE_SKEW_MS = 5_000;
const SAME_PROCESS_MS = 2_000;
const SID8 = /^[0-9a-f]{8}$/i;
const SESSION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export const defaultDir = () => path.join(os.homedir(), '.claude', 'state', 'wake-watch');
export const heartbeatPath = (sid8, dir = defaultDir()) => path.join(dir, `${sid8}.json`);

/** The record of one session, or null when the file is missing, damaged or wrongly shaped. Never throws. */
export function readHeartbeat(sid8, { dir = defaultDir() } = {}) {
  if (!SID8.test(String(sid8))) return null;
  try {
    const rec = JSON.parse(fs.readFileSync(heartbeatPath(sid8, dir), 'utf8'));
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return null;
    if (!Number.isInteger(rec.pid) || rec.pid <= 0) return null;
    if (!Number.isFinite(rec.pidStart) || !Number.isFinite(rec.beatAt)) return null;
    // The record must say whose it is: a session id of the 8-4-4-4-12 shape that starts with the sid8 of its own file (coord-seat-wake-watch, ALSO point 1).
    if (typeof rec.sid !== 'string' || !SESSION_ID.test(rec.sid) || rec.sid.slice(0, 8).toLowerCase() !== String(sid8).toLowerCase()) return null;
    return { sid: rec.sid, pid: rec.pid, pidStart: rec.pidStart, beatAt: rec.beatAt };
  } catch { return null; }
}

/** { live, reason }: reason is 'live' or why not: no-heartbeat, future, stale, gone, unknown, pid-reused. */
export function isLive(sid8, { dir = defaultDir(), now = Date.now(), pidStart = realPidStart } = {}) {
  const rec = readHeartbeat(sid8, { dir });
  if (!rec) return { live: false, reason: 'no-heartbeat' };
  const age = now - rec.beatAt;
  if (age < -FUTURE_SKEW_MS) return { live: false, reason: 'future' };
  if (age >= BEAT_MAX_AGE_MS) return { live: false, reason: 'stale' };
  const start = pidStart(rec.pid);
  if (start === null) return { live: false, reason: 'gone' };
  if (typeof start !== 'number' || !Number.isFinite(start)) return { live: false, reason: 'unknown' };
  if (Math.abs(start - rec.pidStart) >= SAME_PROCESS_MS) return { live: false, reason: 'pid-reused' };
  return { live: true, reason: 'live' };
}

/** Write one beat. An id that is not a session id is refused before any file work (it becomes a file name). */
export function writeHeartbeat({ sid, pid, pidStart, now = Date.now() }, { dir = defaultDir() } = {}) {
  if (!SESSION_ID.test(String(sid))) throw new Error('heartbeat: the session id is not a session id (8-4-4-4-12 hex)');
  fs.mkdirSync(dir, { recursive: true });
  const sid8 = String(sid).slice(0, 8);
  const file = heartbeatPath(sid8, dir);
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify({ sid, pid, pidStart, beatAt: now }));
  fs.renameSync(tmp, file);
  return file;
}
