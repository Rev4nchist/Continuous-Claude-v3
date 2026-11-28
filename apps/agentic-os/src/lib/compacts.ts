import { parseResetsAt } from '../server/sources/hud-parse';

/**
 * Pure compact rules of the Seat page (card agentic-os-redesign, Phase D card 2a). No server-only, no I/O, no clock: the caller passes the rows and the time.
 *
 * The PreCompact hook (.claude/hooks/src/pre-compact-lane-note.ts) writes one `compact` lane event for each lane the session holds,
 * one after another inside a 10 second budget, and a 5 minute cooldown keeps two compacts of one session apart. So the events of
 * one compact are seconds apart and two compacts are minutes apart. Events of one session less than 60 seconds apart are one compact
 * (seat ruling 2026-11-28 12:04: count distinct compacts, never one per lane event). The compact time is its first event.
 */

/** Events this close (inclusive) belong to one compact. Above the 10 second write budget, far below the 5 minute cooldown. */
export const COMPACT_CLUSTER_MS = 60_000;
export const COMPACT_WINDOW_MS = 24 * 60 * 60 * 1000;

export type CompactRow = { sessionId: string; atMs: number };
export type CompactFold = {
  /** Distinct compacts of the session in the last 24 hours, the edge included. */
  count: number;
  /** The time of the newest compact at or before now, in or out of the window. Null when there is none. */
  lastAtMs: number | null;
};

export function foldCompacts(rows: readonly CompactRow[], sessionId: string, nowMs: number): CompactFold {
  const times = rows
    // A NaN time fails the comparison, so it needs no separate finite check (row F9).
    .filter((r) => r.sessionId === sessionId && r.atMs <= nowMs)
    .map((r) => r.atMs)
    .sort((a, b) => a - b);
  const starts: number[] = [];
  let previous: number | null = null;
  for (const t of times) {
    if (previous === null || t - previous > COMPACT_CLUSTER_MS) starts.push(t);
    previous = t;
  }
  const inWindow = starts.filter((t) => nowMs - t <= COMPACT_WINDOW_MS);
  return { count: inWindow.length, lastAtMs: starts.length > 0 ? starts[starts.length - 1] : null };
}

/** The line the breakpoint file starts its facts with: `session: <uuid> | trigger: <word> | at: <ISO time>`. */
const SESSION_LINE = /^session:.*\|\s*at:\s*(\S+)\s*$/;
const HEAD_LINES = 4;

/**
 * Epoch milliseconds of the compact that wrote a breakpoint file (~/.claude/state/breakpoint/<session>.md), read from its session
 * line. Only that line counts: the rest of the file is decisions and notes, free text that can hold "at:". Null when missing or bad.
 */
export function parseBreakpointAt(text: string): number | null {
  if (typeof text !== 'string') return null;
  for (const line of text.split(/\r?\n/).slice(0, HEAD_LINES)) {
    const match = SESSION_LINE.exec(line);
    if (match) return parseResetsAt(match[1]);
  }
  return null;
}
