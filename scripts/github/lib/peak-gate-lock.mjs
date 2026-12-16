// Card prepr-peak-gate-lock. One machine-wide lock for the pre-pr gates that fail under load.
//
// Two pre-pr runs at once peak at full load. The gates below fail first (github-tests, test-scripts and the main hooks-vitest pass).
// A run takes `<dir>/pre-pr-peak-gate.lock` for the length of one of them and gives it back after. Every other gate may overlap.
//
// - The lock file holds "<pid> <token> <gate id> <head>". Create it with 'wx'.
// - A lock whose owner process is gone is taken over at once. A live holder keeps its lock, however old it is.
// - The check-and-take step runs under `<dir>/pre-pr-peak-gate.admit.lock` (withLock), so two takers never both remove a dead lock and
//   then one of them removes the fresh lock of the other. That mutex is held for a few file calls only.
// - The wait is async (setTimeout). Do not wait with withLock or sleepSync: the CLI review's timers share this event loop.
// - The wait does not count in the gate's own timeout: the caller starts the gate clock inside fn.
// - After maxWaitMs (60 minutes, the run lock's own wait) the answer is { ok: false, reason: 'gate-lock wait' }. The gate never runs unlocked.
// - Release deletes the file only while it still holds this run's token.
// Known limit: a process id reused by an unrelated live process makes a dead lock look live. The wait then ends at the ceiling.
import { randomUUID } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readFileSync, unlinkSync, writeSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pidAlive, withLock } from './file-lock.mjs';

export const PEAK_GATES = new Set(['github-tests', 'test-scripts', 'hooks-vitest']);
export const PEAK_WAIT_MAX_MS = 60 * 60 * 1000;
export const PEAK_POLL_MS = 250;
export const PEAK_LOCK_NAME = 'pre-pr-peak-gate.lock';
const ADMIT_FILE = 'pre-pr-peak-gate.admit';
const HELD_CODES = new Set(['EEXIST', 'EPERM', 'EACCES']);

/** The folder of the lock file: PRE_PR_PEAK_LOCK_DIR (tests), else ~/.claude/state. */
export const peakLockDir = () => process.env.PRE_PR_PEAK_LOCK_DIR || path.join(os.homedir(), '.claude', 'state');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const readLock = (file) => { try { return readFileSync(file, 'utf8'); } catch { return null; } };

/** Splits the lock text into { pid, gate, head }. A text with no whole-number pid gives null. */
function holderOf(text) {
  if (typeof text !== 'string') return null;
  const [pidText, , gate = '', head = ''] = text.trim().split(/\s+/);
  const pid = Number.parseInt(pidText, 10);
  return Number.isInteger(pid) && pid > 0 ? { pid, gate, head } : null;
}

function createExclusive(file, text) {
  const fd = openSync(file, 'wx');
  try { writeSync(fd, text); } finally { closeSync(fd); }
}

/** One attempt, under the admit mutex. Returns { got: true } or { got: false, holder }. holder is null when the lock text is not readable yet. */
function attempt(dir, file, text) {
  const admitted = withLock(path.join(dir, ADMIT_FILE), { lockWaitMs: 5000, lockStaleMs: 30_000 }, () => {
    for (let round = 0; round < 2; round += 1) {
      try { createExclusive(file, text); return { got: true }; } catch (err) {
        if (!HELD_CODES.has(err.code)) throw err;
      }
      const holder = holderOf(readLock(file));
      if (!holder || pidAlive(holder.pid)) return { got: false, holder }; // a live holder, or a lock being written: leave it
      try { unlinkSync(file); } catch { return { got: false, holder }; } // dead owner: remove, then create again in the next round
    }
    return { got: false, holder: holderOf(readLock(file)) };
  });
  return admitted && admitted.ok === false ? { got: false, holder: holderOf(readLock(file)) } : admitted;
}

/**
 * Runs fn while this run holds the peak-gate lock when gate is a peak gate. Any other gate runs at once and the lock is not touched.
 * Returns { ok: true, waitedMs, value } or { ok: false, reason: 'gate-lock wait', detail, waitedMs } (fn did not run).
 * onWait({ gate, waitedMs, holderPid, holderGate, holderHead }) is called once, after a wait that ended with the lock held.
 */
export async function withPeakGate(gate, fn, { dir = peakLockDir(), pollMs = PEAK_POLL_MS, maxWaitMs = PEAK_WAIT_MAX_MS, head = '', onWait } = {}) {
  if (!PEAK_GATES.has(gate)) return { ok: true, waitedMs: 0, value: await fn() };
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, PEAK_LOCK_NAME);
  const token = `${process.pid} ${randomUUID()}`;
  const text = `${token} ${gate} ${head}`;
  const began = Date.now();
  let holder = null;
  for (;;) {
    const r = attempt(dir, file, text);
    if (r.got) break;
    holder = r.holder ?? holder;
    const waitedMs = Date.now() - began;
    if (waitedMs >= maxWaitMs) {
      const who = holder ? `pid ${holder.pid}, gate ${holder.gate || 'unknown'}, head ${holder.head || 'unknown'}` : 'an owner that is not readable';
      return { ok: false, reason: 'gate-lock wait', waitedMs, detail: `gate-lock wait: ${gate} waited ${Math.round(waitedMs / 1000)} s for the peak-gate lock, held by ${who} (lock file ${file})` };
    }
    await sleep(pollMs);
  }
  const waitedMs = holder ? Date.now() - began : 0;
  if (waitedMs > 0 && typeof onWait === 'function') {
    try { onWait({ gate, waitedMs, holderPid: holder?.pid ?? null, holderGate: holder?.gate ?? '', holderHead: holder?.head ?? '' }); } catch { /* a log line never stops a gate */ }
  }
  try {
    return { ok: true, waitedMs, value: await fn() };
  } finally {
    try { if (readLock(file)?.startsWith(token)) unlinkSync(file); } catch { /* already gone */ }
  }
}
