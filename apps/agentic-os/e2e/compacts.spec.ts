import { expect, test } from '@playwright/test';

import { COMPACT_CLUSTER_MS, COMPACT_WINDOW_MS, foldCompacts, parseBreakpointAt, type CompactRow } from '../src/lib/compacts';

/**
 * Pure checks of the compact rules of the Seat page (card agentic-os-redesign, Phase D card 2a, seat ruling 2026-11-28 12:04).
 * Compacts in 24 h counts distinct compacts, one per session and compact time, never one per lane event: the PreCompact hook
 * (pre-compact-lane-note.ts) writes one `compact` event for each lane the session holds, one after another inside a 10 second
 * budget, and a 5 minute cooldown keeps two compacts of one session apart. So events of one session less than 60 seconds apart
 * are one compact. Pure Node: no server, no database, no browser. Each test names the source change that breaks it.
 */

const NOW = Date.parse('2026-11-28T20:29:00.000Z');
const SEAT = 'seat-session';
const OTHER = 'other-session';
const at = (iso: string): number => Date.parse(iso);
const row = (sessionId: string, iso: string): CompactRow => ({ sessionId, atMs: at(iso) });

test.describe('foldCompacts', () => {
  // Breaks when the count is one per event: a session with 2 lanes would show 2 compacts for 1.
  test('F1 two lanes of one compact (events 3 seconds apart) are one compact', () => {
    const fold = foldCompacts([row(SEAT, '2026-11-28T20:17:00Z'), row(SEAT, '2026-11-28T20:17:03Z')], SEAT, NOW);
    expect(fold.count).toBe(1);
  });

  // Breaks when events far apart merge: two compacts would show as one.
  test('F2 two compacts 6 minutes apart are two', () => {
    const fold = foldCompacts([row(SEAT, '2026-11-28T20:00:00Z'), row(SEAT, '2026-11-28T20:06:00Z')], SEAT, NOW);
    expect(fold.count).toBe(2);
  });

  // Breaks when the cluster gap moves: 60 seconds is inside one compact, 61 seconds starts the next.
  test('F3 the cluster gap is 60 seconds, inclusive', () => {
    expect(COMPACT_CLUSTER_MS).toBe(60_000);
    expect(foldCompacts([row(SEAT, '2026-11-28T20:10:00Z'), row(SEAT, '2026-11-28T20:11:00Z')], SEAT, NOW).count).toBe(1);
    expect(foldCompacts([row(SEAT, '2026-11-28T20:10:00Z'), row(SEAT, '2026-11-28T20:11:01Z')], SEAT, NOW).count).toBe(2);
  });

  // Breaks when the session filter is gone: the seat would show the compacts of every session.
  test('F4 rows of another session are not counted', () => {
    const fold = foldCompacts([row(OTHER, '2026-11-28T20:00:00Z'), row(SEAT, '2026-11-28T20:17:00Z')], SEAT, NOW);
    expect(fold.count).toBe(1);
    expect(fold.lastAtMs).toBe(at('2026-11-28T20:17:00Z'));
  });

  // Breaks when the 24 hour window is gone or its edge moves. The last compact still shows an old one.
  test('F5 a compact older than 24 hours is not counted but is still the last compact', () => {
    const old = row(SEAT, '2026-11-27T20:10:00Z'); // 24 h 19 min before NOW, and not within 60 s of the edge row
    const edge = row(SEAT, '2026-11-27T20:29:00Z'); // exactly 24 h before NOW: counted
    expect(COMPACT_WINDOW_MS).toBe(24 * 60 * 60 * 1000);
    expect(foldCompacts([old], SEAT, NOW)).toEqual({ count: 0, lastAtMs: old.atMs });
    expect(foldCompacts([old, edge], SEAT, NOW).count).toBe(1);
  });

  // Breaks when no rows becomes 0 as a time or a count of null.
  test('F6 no rows gives count 0 and no last compact', () => {
    expect(foldCompacts([], SEAT, NOW)).toEqual({ count: 0, lastAtMs: null });
  });

  // Breaks when a clock-skewed row in the future is counted: the page would show a compact that has not happened.
  test('F7 a row after now is ignored', () => {
    const fold = foldCompacts([row(SEAT, '2026-11-28T20:17:00Z'), row(SEAT, '2026-11-28T21:00:00Z')], SEAT, NOW);
    expect(fold).toEqual({ count: 1, lastAtMs: at('2026-11-28T20:17:00Z') });
  });

  // Breaks when the fold trusts the order of the rows.
  test('F8 the order of the rows does not change the result', () => {
    const rows = [row(SEAT, '2026-11-28T20:06:00Z'), row(SEAT, '2026-11-28T20:00:03Z'), row(SEAT, '2026-11-28T20:00:00Z')];
    expect(foldCompacts(rows, SEAT, NOW)).toEqual(foldCompacts([...rows].reverse(), SEAT, NOW));
    expect(foldCompacts(rows, SEAT, NOW).count).toBe(2);
  });

  // Breaks when a NaN time is counted or poisons the sort.
  test('F9 a row with no valid time is ignored', () => {
    const fold = foldCompacts([{ sessionId: SEAT, atMs: Number.NaN }, row(SEAT, '2026-11-28T20:17:00Z')], SEAT, NOW);
    expect(fold.count).toBe(1);
  });

  // Breaks when the last compact is the end of a compact instead of its start (the first event is the compact time).
  test('F10 the compact time is the first event of its compact', () => {
    const fold = foldCompacts([row(SEAT, '2026-11-28T20:17:00Z'), row(SEAT, '2026-11-28T20:17:08Z')], SEAT, NOW);
    expect(fold.lastAtMs).toBe(at('2026-11-28T20:17:00Z'));
  });
});

test.describe('parseBreakpointAt', () => {
  const header = (rest: string): string => `# Session breakpoint\nsession: 3f08eeb1-5510-47fe-9368-0d62e28e17c6 | trigger: manual | at: ${rest}\nbranch: x\n`;

  // Breaks when the parser drops the time of the last compact (the breakpoint file is written at each compact).
  test('B1 the time of the session line gives epoch milliseconds', () => {
    expect(parseBreakpointAt(header('2026-11-28T17:30Z'))).toBe(at('2026-11-28T17:30:00Z'));
  });

  // Breaks when a missing time becomes 0.
  test('B2 a file with no time is null', () => {
    expect(parseBreakpointAt('# Session breakpoint\nsession: x | trigger: auto\n')).toBeNull();
    expect(parseBreakpointAt('')).toBeNull();
  });

  // Breaks when a bad time is read in the server zone or let through.
  test('B3 a bad time is null', () => {
    expect(parseBreakpointAt(header('soon'))).toBeNull();
    expect(parseBreakpointAt(header('2026-11-28T17:30'))).toBeNull();
  });

  // Breaks when the parser reads any "at:" in the file: the file holds decisions and notes, free text that can say "at: ...".
  test('B4 only the session line counts, not a later line', () => {
    const text = '# Session breakpoint\nsession: x | trigger: manual\n## Decisions\n- Dave said at: 2026-11-28T17:30Z\n';
    expect(parseBreakpointAt(text)).toBeNull();
  });

  // Breaks when a non-string input throws.
  test('B5 a value that is not text is null', () => {
    expect(parseBreakpointAt(undefined as unknown as string)).toBeNull();
    expect(parseBreakpointAt(42 as unknown as string)).toBeNull();
  });
});
