/**
 * wait-nudge: card comms-latency, part (2). The pure rule that picks the line a lane holder sees when its turn ends.
 * Seat ruling 12-09 11:2x CST. Input: the text of the holder's lane note and one flag (a live wake-watch heartbeat).
 *
 *   WAITS ON names a real thing and no wake-watch is live  -> WAIT_NO_WATCHER_LINE (a lane DM cannot wake an idle session without a watcher)
 *   WAITS ON is "nothing" or empty and the note has a NEXT step -> NEXT_NO_WAIT_LINE (the session ended its turn with work it can do)
 *   anything else (no WAITS ON in the note, a live watcher, no NEXT step, no note) -> null
 *
 * It returns a line and never blocks. How the line reaches the session is the hook's business: a Stop hook can speak to the model only by
 * blocking (reason), and its systemMessage goes to Dave only. This module has no I/O, no clock and no database: the caller reads the note
 * and the heartbeat (lib/heartbeat.mjs isLive).
 */

export const WAIT_NO_WATCHER_LINE = 'WAITS ON is in your lane note and no wake-watch runs. Start node C:/Users/dkhay/continuous-claude/scripts/coordination/wake-watch.mjs with run_in_background, once.';

export const NEXT_NO_WAIT_LINE = 'Your lane note names a NEXT step and nothing it waits on. Do the NEXT step, or write what it waits on.';

export interface ParsedNote {
  /** WAITS ON names a real thing. */
  waits: boolean;
  /** The note has a WAITS ON part at all (a value of "nothing" or an empty one counts). */
  hasWaitsOn: boolean;
  /** The note has a NEXT: step with text after it. */
  next: boolean;
}

const WAITS_RE = /\bWAITS\s+ON\s*:\s*([\s\S]*?)(?=\bNEXT\s*:|$)/i;
const NEXT_RE = /\bNEXT\s*:\s*\S/i;
const NOTHING_RE = /^(?:nothing|none|n\/a)\b/i;
const COMPACT_WAIT_RE = /^Dave\s+\/compact\b/i;
/** Card ctx-auto-cycle (W1): the ctx-cycle mod compacts by itself. The note is no wait only while its cycle runs (the caller reads the mirror file). */
const AUTO_COMPACT_WAIT_RE = /^auto\s+\/compact\b/i;

/** Read a lane note. The WAITS ON value ends at "NEXT:" (or the end of the note). "nothing", "nothing yet", "none" and an empty value are no wait. */
export function parseLaneNote(note: string | null | undefined, cycleActive = false): ParsedNote {
  const text = typeof note === 'string' ? note : '';
  const m = WAITS_RE.exec(text);
  const value = m ? m[1].replace(/^[\s.,;:-]+|[\s.,;:-]+$/g, '') : '';
  // Card context-ask-50: "WAITS ON: Dave /compact" ends when Dave types, no lane DM can end it: not a wait and not a missing one.
  if (COMPACT_WAIT_RE.test(value) || (cycleActive && AUTO_COMPACT_WAIT_RE.test(value))) return { waits: false, hasWaitsOn: false, next: NEXT_RE.test(text) };
  const waits = m !== null && value !== '' && !NOTHING_RE.test(value);
  return { waits, hasWaitsOn: m !== null, next: NEXT_RE.test(text) };
}

/** The line for this note, or null. `watcherLive` is the heartbeat flag of the holder session. */
export function waitNudge({ note, watcherLive, cycleActive = false }: { note: string | null | undefined; watcherLive: boolean; cycleActive?: boolean }): string | null {
  const p = parseLaneNote(note, cycleActive);
  if (p.waits) return watcherLive ? null : WAIT_NO_WATCHER_LINE;
  if (p.hasWaitsOn && p.next) return NEXT_NO_WAIT_LINE;
  return null;
}
