import { expect, test } from '@playwright/test';

import { parseResetsAt } from '../src/server/sources/hud-parse';

/**
 * Pure checks of the weekly limit reset time (card agentic-os-redesign, Phase D card 1, seat ruling 2026-11-28 12:04).
 * The session state file carries hud.limits[].resetsAt as an ISO time (writer: writeSnapshot). The Seat page shows it in local time.
 * A missing or bad value is null, and the page then shows [not checked]. Pure Node: no server, no database, no browser.
 * state-files.ts imports `server-only`, so parseHud itself is reached by the Seat page spec in the browser project (a later card).
 * Each test names the source change that breaks it.
 */

const UTC_MS = Date.parse('2026-12-05T05:00:00.000Z');

test.describe('parseResetsAt', () => {
  // Breaks when the parser drops the value, or reads it as local time instead of the stated zone.
  test('H1 an ISO time with Z gives epoch milliseconds', () => {
    expect(parseResetsAt('2026-12-05T05:00:00.000Z')).toBe(UTC_MS);
  });

  // Breaks when the parser accepts only Z, or ignores the offset.
  test('H2 an ISO time with an offset is the same instant', () => {
    expect(parseResetsAt('2026-12-04T23:00:00-06:00')).toBe(UTC_MS);
  });

  // Breaks when a missing value becomes 0 or NaN instead of null.
  test('H3 a missing value is null', () => {
    expect(parseResetsAt(undefined)).toBeNull();
    expect(parseResetsAt(null)).toBeNull();
  });

  // Breaks when a wrong type is accepted ("a wrong type is absent", the rule of every helper in state-files.ts).
  test('H4 a number, an object and a boolean are null', () => {
    expect(parseResetsAt(UTC_MS)).toBeNull();
    expect(parseResetsAt({ at: '2026-12-05T05:00:00Z' })).toBeNull();
    expect(parseResetsAt(true)).toBeNull();
  });

  // Breaks when text that is not a date becomes a date or throws.
  test('H5 text that is not a time is null', () => {
    expect(parseResetsAt('soon')).toBeNull();
    expect(parseResetsAt('')).toBeNull();
    expect(parseResetsAt('   ')).toBeNull();
  });

  // Breaks when a time with no zone is read in the server's zone: the page would show a wrong reset time.
  test('H6 an ISO time with no zone is null', () => {
    expect(parseResetsAt('2026-12-05T05:00:00')).toBeNull();
    expect(parseResetsAt('2026-12-05')).toBeNull();
  });

  // Breaks when an impossible date is let through.
  test('H7 an impossible date is null', () => {
    expect(parseResetsAt('2026-13-45T00:00:00Z')).toBeNull();
  });

  // Breaks when a day that the month does not have is let through: Date.parse rolls 2026-02-31 over to 3 March, so the page would show a wrong reset time.
  test('H10 a day the month does not have is null, and a real last day is kept', () => {
    for (const bad of ['2026-02-31T05:00:00Z', '2026-02-30T05:00:00Z', '2026-04-31T05:00:00Z', '2026-11-31T05:00:00Z', '2027-02-29T05:00:00Z', '2026-06-00T05:00:00Z']) {
      expect(parseResetsAt(bad), bad).toBeNull();
    }
    expect(parseResetsAt('2028-02-29T05:00:00Z')).toBe(Date.parse('2028-02-29T05:00:00Z')); // a leap day is real
    expect(parseResetsAt('2026-04-30T05:00:00Z')).toBe(Date.parse('2026-04-30T05:00:00Z'));
    expect(parseResetsAt('2026-12-31T23:59:59-06:00')).toBe(Date.parse('2026-12-31T23:59:59-06:00')); // the offset does not change the day check
  });

  // Breaks when a year far from now is accepted: a reset in year 1 or 9999 is a bad write, not a reset time.
  test('H8 a year outside 2020 to 2100 is null', () => {
    expect(parseResetsAt('0001-01-01T00:00:00Z')).toBeNull();
    expect(parseResetsAt('9999-12-31T00:00:00Z')).toBeNull();
    expect(parseResetsAt('2101-01-01T00:00:00Z')).toBeNull();
    expect(parseResetsAt('2019-12-31T23:59:59Z')).toBeNull();
  });

  // Breaks when the length bound is gone (a long string reaches Date.parse).
  test('H9 a string over 40 characters is null', () => {
    expect(parseResetsAt(`2026-12-05T05:00:00.000Z${' '.repeat(40)}`)).toBeNull();
    expect(parseResetsAt(`2026-12-05T05:00:00.${'0'.repeat(60)}Z`)).toBeNull();
  });
});
