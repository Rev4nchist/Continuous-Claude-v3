import { expect, test } from '@playwright/test';

import { seatWeekly, type LimitSnapshot } from '../src/lib/seat-limits';

/**
 * Pure checks of the seat weekly limit (card agentic-os-redesign, PR 2, seat ruling 2026-11-28 15:19): the percent used and the reset time of the
 * seven_day window, read from the state file of the SEAT session only. A missing file, a missing window, a bad percent or a missing reset time
 * is null ([not checked] on the page), never 0. Each test names the source change that breaks it.
 */

const SEAT = 'aaaaaaaa-1111-4222-8333-444444444444';
const OTHER = 'bbbbbbbb-1111-4222-8333-444444444444';
const RESET = Date.parse('2026-12-05T05:00:00.000Z');
const snap = (sessionId: string, limits: { kind: string; percentUsed: number; resetsAtMs: number | null }[] | null): LimitSnapshot => ({
  sessionId,
  hud: limits === null ? null : { limits },
});

test.describe('seatWeekly', () => {
  // Breaks when the window kind is not seven_day, or the percent and the reset time are read from different rows.
  test('L1 the percent and the reset time are those of the seven_day window of the seat', () => {
    const files = [snap(SEAT, [{ kind: 'five_hour', percentUsed: 12, resetsAtMs: 1 }, { kind: 'seven_day', percentUsed: 37, resetsAtMs: RESET }])];
    expect(seatWeekly(files, SEAT)).toEqual({ pct: 37, resetsAtMs: RESET });
  });

  // Breaks when the file of another session is let in (the newest file wins, as the quota tile does) or the session id is not compared.
  test('L2 the file of another session is not the seat', () => {
    const files = [snap(OTHER, [{ kind: 'seven_day', percentUsed: 90, resetsAtMs: 5 }]), snap(SEAT, [{ kind: 'seven_day', percentUsed: 8, resetsAtMs: RESET }])];
    expect(seatWeekly(files, SEAT)).toEqual({ pct: 8, resetsAtMs: RESET });
  });

  // Breaks when a missing file reads as 0 percent.
  test('L3 no file of the seat gives null and null, never 0', () => {
    expect(seatWeekly([snap(OTHER, [{ kind: 'seven_day', percentUsed: 90, resetsAtMs: 5 }])], SEAT)).toEqual({ pct: null, resetsAtMs: null });
    expect(seatWeekly([], SEAT)).toEqual({ pct: null, resetsAtMs: null });
    expect(seatWeekly(null, SEAT)).toEqual({ pct: null, resetsAtMs: null });
  });

  // Breaks when a file with no hud, or with no seven_day window, reads as 0 percent.
  test('L4 a file with no hud or no seven_day window gives null and null', () => {
    expect(seatWeekly([snap(SEAT, null)], SEAT)).toEqual({ pct: null, resetsAtMs: null });
    expect(seatWeekly([snap(SEAT, [{ kind: 'five_hour', percentUsed: 12, resetsAtMs: 1 }])], SEAT)).toEqual({ pct: null, resetsAtMs: null });
  });

  // Breaks when a percent over 100, under 0 or not a number is shown as is.
  test('L5 a percent outside 0 to 100 or not finite is null; the reset time stays', () => {
    for (const bad of [101, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(seatWeekly([snap(SEAT, [{ kind: 'seven_day', percentUsed: bad, resetsAtMs: RESET }])], SEAT)).toEqual({ pct: null, resetsAtMs: RESET });
    }
  });

  // Breaks when a real 0 percent is turned into null (a quiet week is a real number).
  test('L6 a real 0 percent stays 0 and a missing reset time is null', () => {
    expect(seatWeekly([snap(SEAT, [{ kind: 'seven_day', percentUsed: 0, resetsAtMs: null }])], SEAT)).toEqual({ pct: 0, resetsAtMs: null });
  });
});
