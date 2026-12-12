/**
 * The shared speed limit of the timing bars (card hooks-vitest-load-timeouts).
 * A fixed 50 ms bar failed under load: eas F5 took 57.3 ms when its input costs 15 to 16 ms on an idle machine.
 * The limit follows a reference workload timed next to the input, between a floor and a cap.
 * These rows use made-up timings, so they never depend on the load of this machine.
 *   S1 an idle machine keeps the floor
 *   S2 a slow machine gets a longer limit (the 57.3 ms of F5 passes at three to four times the idle reference)
 *   S3 a real slowdown still fails, idle and under load
 *   S4 the cap holds however slow the reference is
 *   S5 the loop stops at the first run under the limit, and tries up to six times otherwise
 */
import { describe, expect, it, vi } from 'vitest';
import { bestUnderLimit, EAS_LIMIT, limitFor } from './speed-limit.js';

const EAS = EAS_LIMIT; // the constant the eas timing bars use: a change to it is a change to every row below

describe('speed-limit: the limit of a timing bar', () => {
  it('S1: an idle machine keeps the floor', () => {
    expect(limitFor(5, EAS)).toBe(50);
    expect(limitFor(12, EAS)).toBe(50);
  });

  it('S2: a slow machine gets a longer limit: 57.3 ms passes when the reference is 3 times idle', () => {
    expect(limitFor(36, EAS)).toBeGreaterThan(57.3);
  });

  it('S3: a real slowdown still fails, idle and at three times the load', () => {
    const idleCost = 16; // ms, the F5 input on an idle machine
    expect(idleCost * 10).toBeGreaterThan(limitFor(12, EAS));
    expect(idleCost * 10 * 3).toBeGreaterThan(limitFor(36, EAS));
  });

  it('S4: the cap holds, so a 1 s read fails however slow the machine is', () => {
    expect(limitFor(10_000, EAS)).toBe(200);
    expect(1000).toBeGreaterThan(limitFor(10_000, EAS));
  });

  // The clock is a fake that moves a fixed step at each reading, so a run costs exactly that step and a pause of the worker
  // cannot change the count of runs (CLI review of 099e21bd: a real 60 ms spin could be joined by a real pause).
  const withClock = (step: number, body: () => void): void => {
    let now = 0;
    const spy = vi.spyOn(performance, 'now').mockImplementation(() => { now += step; return now; });
    try { body(); } finally { spy.mockRestore(); }
  };

  it('S5: it stops at the first run under the limit, and tries six times when none is', () => {
    withClock(1, () => {
      let fast = 0;
      const quick = bestUnderLimit(() => { fast += 1; }, { ...EAS, reference: () => 10 });
      expect(fast).toBe(2); // the warm-up and one timed run
      expect(quick.best).toBeLessThan(quick.limit);
    });
    withClock(60, () => {
      let slow = 0;
      const late = bestUnderLimit(() => { slow += 1; }, { ...EAS, reference: () => 10 });
      expect(slow).toBe(6); // every timed run costs 60 ms, which is over the limit of 50
      expect(late.best).toBeGreaterThanOrEqual(late.limit);
    });
  });
});
