import { expect, test } from '@playwright/test';

import { NOT_CHECKED, formatCtDateTime, outcomeWords, resetHint, seatFacts, type SeatLike } from '../src/lib/seat-words';

/**
 * Pure checks of the words of the Seat page (card agentic-os-redesign, PR 2). A fact is a label, a value and an optional hint; every value is a
 * fixed plain phrase, a time in the Chicago zone, or "[not checked]". A missing value is never 0 and never a blank. Each test names the change that breaks it.
 */

const NOW = Date.parse('2026-11-28T20:30:00.000Z'); // 14:30 CST
const RESET = Date.parse('2026-12-05T05:00:00.000Z'); // Fri 4 Dec 23:00 CST
const ok = (over: Partial<Extract<SeatLike, { ok: true }>> = {}): SeatLike => ({
  ok: true,
  compactsIn24h: 2,
  lastCompactAtMs: Date.parse('2026-11-28T20:17:00.000Z'),
  breakpointAtMs: Date.parse('2026-11-28T20:20:00.000Z'),
  handoffAtMs: Date.parse('2026-11-28T20:12:00.000Z'),
  handoffOutcome: 'PARTIAL_PLUS',
  inbox: null,
  weeklyPct: 37,
  weeklyResetsAtMs: RESET,
  ...over,
});
const fact = (seat: SeatLike, id: string) => {
  const found = seatFacts(seat, NOW).find((f) => f.id === id);
  if (found === undefined) throw new Error(`no fact ${id}`);
  return found;
};

test.describe('seatFacts', () => {
  // Breaks when a fact is dropped, renamed or reordered: the page and the specs find facts by these ids.
  test('W1 the facts have the nine fixed ids in page order', () => {
    expect(seatFacts(ok(), NOW).map((f) => f.id)).toEqual([
      'seat-week', 'seat-reset', 'seat-ctx', 'seat-cost', 'seat-compacts', 'seat-last-compact', 'seat-breakpoint', 'seat-handoff-date', 'seat-handoff-outcome',
    ]);
  });

  // Breaks when the percent loses its sign, or the reset time is shown in the host zone or without the day.
  test('W2 the weekly limit is a percent and the reset time is a Chicago date and clock with a hint', () => {
    expect(fact(ok(), 'seat-week').value).toBe('37%');
    expect(fact(ok(), 'seat-reset')).toMatchObject({ value: 'Fri 4 Dec, 23:00 CST', hint: 'in 6 days', checked: true });
  });

  // Breaks when a null reads as 0 percent or as a blank.
  test('W3 a missing percent and a missing reset time read [not checked], not 0', () => {
    const seat = ok({ weeklyPct: null, weeklyResetsAtMs: null });
    expect(fact(seat, 'seat-week')).toMatchObject({ value: NOT_CHECKED, checked: false });
    expect(fact(seat, 'seat-reset')).toMatchObject({ value: NOT_CHECKED, checked: false });
    expect(fact(ok({ weeklyPct: 0 }), 'seat-week').value).toBe('0%');
  });

  // Breaks when context or cost is filled with an invented value before a card reads it.
  test('W4 context and cost are [not checked] until a card reads them', () => {
    expect(fact(ok(), 'seat-ctx')).toMatchObject({ value: NOT_CHECKED, checked: false });
    expect(fact(ok(), 'seat-cost')).toMatchObject({ value: NOT_CHECKED, checked: false });
  });

  // Breaks when the compact count is shown as a time, the last compact has no age, or a null time reads as the epoch.
  test('W5 compacts, last compact and breakpoint', () => {
    expect(fact(ok(), 'seat-compacts').value).toBe('2');
    expect(fact(ok(), 'seat-last-compact')).toMatchObject({ value: 'Sat 28 Nov, 14:17 CST', hint: '13 min ago' });
    expect(fact(ok(), 'seat-breakpoint')).toMatchObject({ value: 'Sat 28 Nov, 14:20 CST', hint: '10 min ago' });
    const none = ok({ lastCompactAtMs: null, breakpointAtMs: null });
    expect(fact(none, 'seat-last-compact')).toMatchObject({ value: NOT_CHECKED, checked: false });
    expect(fact(none, 'seat-breakpoint')).toMatchObject({ value: NOT_CHECKED, checked: false });
    expect(fact(ok({ compactsIn24h: 0 }), 'seat-compacts')).toMatchObject({ value: '0', checked: true }); // zero compacts is a real answer
  });

  // Breaks when the outcome shows as the raw code or when no handoff reads as success.
  test('W6 the handoff outcome is a plain phrase, and no handoff is [not checked]', () => {
    expect(fact(ok(), 'seat-handoff-date')).toMatchObject({ value: 'Sat 28 Nov, 14:12 CST', hint: '18 min ago' });
    expect(fact(ok(), 'seat-handoff-outcome').value).toBe('Mostly done, small issues left');
    expect(outcomeWords('SUCCEEDED')).toBe('Done');
    expect(outcomeWords('PARTIAL_MINUS')).toBe('Some progress, big issues left');
    expect(outcomeWords('FAILED')).toBe('Abandoned or blocked');
    const none = ok({ handoffAtMs: null, handoffOutcome: null });
    expect(fact(none, 'seat-handoff-date')).toMatchObject({ value: NOT_CHECKED, checked: false });
    expect(fact(none, 'seat-handoff-outcome')).toMatchObject({ value: NOT_CHECKED, checked: false });
  });

  // Breaks when a seat that is not read shows any number, or the reason is dropped.
  test('W7 no seat holder: every fact is [not checked] and the first carries the reason', () => {
    const facts = seatFacts({ ok: false, reason: 'no seat holder' }, NOW);
    expect(facts).toHaveLength(9);
    for (const f of facts) expect(f).toMatchObject({ value: NOT_CHECKED, checked: false });
    expect(facts[0]?.hint).toBe('no seat holder');
  });
});

test.describe('time words', () => {
  // Breaks when the zone is the host zone (a CDT date shows an hour off) or the format changes shape.
  test('T1 the date and clock are in Chicago: CST in winter, CDT in summer', () => {
    expect(formatCtDateTime(Date.parse('2026-07-01T17:00:00.000Z'))).toBe('Wed 1 Jul, 12:00 CDT');
    expect(formatCtDateTime(Date.parse('2026-12-05T05:00:00.000Z'))).toBe('Fri 4 Dec, 23:00 CST');
  });

  // Breaks when the hint rounds up, or a reset time in the past still says "in".
  test('T2 the reset hint: minutes, hours, days, and passed', () => {
    expect(resetHint(NOW + 40 * 60_000, NOW)).toBe('in 40 min');
    expect(resetHint(NOW + 5 * 3_600_000, NOW)).toBe('in 5 h');
    expect(resetHint(NOW + 3 * 86_400_000 + 3_600_000, NOW)).toBe('in 3 days');
    expect(resetHint(NOW - 60_000, NOW)).toBe('already passed');
  });
});
