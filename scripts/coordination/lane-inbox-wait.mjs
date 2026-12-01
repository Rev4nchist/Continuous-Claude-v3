/**
 * lane-inbox-wait -- the pure part of `lane.mjs inbox --wait [--timeout N]` (card coord-inbox-wait).
 *
 * No database and no clock of its own: the caller passes `poll`, `sleep` and `now`, so a test can count the polls exactly.
 * Tests: scripts/coordination/lane-inbox-wait.test.mjs (W6 flags, W8 the loop).
 */

export const WAIT_DEFAULT_S = 600;
export const WAIT_MAX_S = 3600;
export const WAIT_POLL_S = 15;

const USAGE = 'usage: lane.mjs inbox --wait [--timeout N] [--after EVENT_ID] (N is a whole number of seconds from 1 to 3600, default 600; EVENT_ID is a positive whole number of at most 18 digits, and --after needs --wait; --wait does not combine with --peek or --id; nothing was run)';

/** An event id: a positive whole number of at most 18 digits (the id is a bigint; a longer number would reach Postgres as an out of range error). */
const EVENT_ID = /^[1-9]\d{0,17}$/;

/** True when the flags carry --after in any form, with or without a value (the parser has no --k=v form: `--after=5` is the key "after=5"). */
export const hasAfterFlag = (flags) => flags.after !== undefined || Object.keys(flags).some((k) => k.startsWith('after='));

/**
 * The time limit in seconds and the mark, from the parsed flags: { timeoutS, afterId }. afterId is null with no --after, else the id as a string.
 * Throws the usage error, before any query, for anything else.
 */
export function parseWaitFlags(flags) {
  const keys = Object.keys(flags);
  if (flags.wait !== true || keys.some((k) => k.startsWith('wait=') || k.startsWith('timeout=') || k.startsWith('after=')) || flags.peek !== undefined || flags.id !== undefined || keys.some((k) => k.startsWith('id='))) {
    throw new Error(USAGE);
  }
  let afterId = null;
  if (flags.after !== undefined) {
    if (typeof flags.after !== 'string' || !EVENT_ID.test(flags.after)) throw new Error(USAGE);
    afterId = flags.after;
  }
  if (flags.timeout === undefined) return { timeoutS: WAIT_DEFAULT_S, afterId };
  const raw = flags.timeout;
  if (typeof raw !== 'string' || !/^[1-9]\d{0,3}$/.test(raw) || Number(raw) > WAIT_MAX_S) throw new Error(USAGE);
  return { timeoutS: Number(raw), afterId };
}

/**
 * The poll interval in ms: 15 s, or LANE_WAIT_POLL_MS (a whole number) when LANE_ALLOW_AS is exactly "1" (drills, probes and tests).
 */
export function pollMs(env = process.env) {
  const raw = env.LANE_WAIT_POLL_MS;
  if (env.LANE_ALLOW_AS === '1' && typeof raw === 'string' && /^[1-9]\d{0,6}$/.test(raw)) return Number(raw);
  return WAIT_POLL_S * 1000;
}

/**
 * Polls until `poll()` returns a row, or the limit. The first poll runs at once; then one every `pollS` seconds; one last poll at the
 * limit, so an event that arrived just before it is not lost. Returns { event } or { timedOut: true }. An error from `poll` is not caught.
 */
export async function waitForEvent({ poll, sleep, now, timeoutS, pollS = WAIT_POLL_S, pollMsOverride }) {
  const stepMs = pollMsOverride ?? pollS * 1000;
  const start = now();
  for (;;) {
    const event = await poll();
    if (event) return { event };
    const left = timeoutS * 1000 - (now() - start);
    if (left <= 0) return { timedOut: true };
    await sleep(Math.min(stepMs, left));
  }
}
