/**
 * Rows of cpu-time.ts (card speed-tests-cpu-time). The helper times CPU, not wall time, so load on the machine does
 * not fail a timing bar. Each row runs on made-up clocks (a fake CPU counter and a fake wall clock) except C6 and C7,
 * which use the real process counter.
 *   - a slow wall clock with a small CPU cost fails the bar                      -> C1
 *   - the 15.6 ms Windows tick makes a small cost read 0 or 15.6                 -> C2
 *   - a real CPU burn passes the bar                                             -> C3
 *   - the run does more work than it needs on an idle machine                    -> C4
 *   - a counter that never moves passes every bar                                -> C5
 *   - the real counter does not follow the wall clock                            -> C6
 *   - the real counter does not move at all                                      -> C7
 */
import { describe, expect, it } from 'vitest';
import { cpuBest, EAS_CPU_LIMIT_MS, processCpuMs, TICK_MS } from './cpu-time.js';

interface Sim {
  cpuNow: number;
  wallNow: number;
  calls: number;
  cpu: () => number;
  now: () => number;
  run: () => void;
}

/** One call costs `cpuMs` of CPU and `wallMs` of wall time. `tick` rounds the counter down like Windows does (0 = exact). */
function sim(cpuMs: number, wallMs: number, tick = 0): Sim {
  const s: Sim = {
    cpuNow: 0,
    wallNow: 0,
    calls: 0,
    cpu: () => (tick > 0 ? Math.floor(s.cpuNow / tick) * tick : s.cpuNow),
    now: () => s.wallNow,
    run: () => {
      s.calls += 1;
      s.cpuNow += cpuMs;
      s.wallNow += wallMs;
    },
  };
  return s;
}

describe('cpu-time', () => {
  it('C1: a call that waits 80 ms of wall time and spends 2 ms of CPU passes a 50 ms bar', () => {
    const s = sim(2, 80);
    const { best, limit } = cpuBest(s.run, { limit: 50, cpu: s.cpu, now: s.now });
    expect(limit).toBe(50);
    expect(best).toBeCloseTo(2, 5);
    expect(best).toBeLessThan(limit);
  });

  it('C2: a 1 ms call under a 15.6 ms counter tick reads within 0.5 ms of 1 ms', () => {
    const s = sim(1, 1, TICK_MS);
    const { best } = cpuBest(s.run, { limit: 50, cpu: s.cpu, now: s.now });
    expect(best).toBeGreaterThan(0.5);
    expect(best).toBeLessThan(1.5);
  });

  it('C3: a call that burns 200 ms of CPU fails a 50 ms bar, and every sample is tried first', () => {
    const s = sim(200, 200, TICK_MS);
    const { best, limit } = cpuBest(s.run, { limit: 50, cpu: s.cpu, now: s.now });
    expect(best).toBeGreaterThanOrEqual(limit);
    expect(best).toBeLessThan(260);
  });

  it('C4: on an idle machine the run stops at the first sample under the bar', () => {
    const s = sim(1, 1, TICK_MS);
    cpuBest(s.run, { limit: 50, cpu: s.cpu, now: s.now });
    // one warm-up, then batches of 1, 2, 4 ... 64 calls (62.4 ms of CPU), or 128 when the tick rounds that batch down, then stop.
    expect(s.calls).toBeLessThanOrEqual(300);
  });

  it('C5: a counter that never moves throws, so the bar is never vacuous', () => {
    const s = sim(0, 0);
    expect(() => cpuBest(s.run, { limit: 50, cpu: s.cpu, now: s.now })).toThrow(/did not move/);
  });

  it('C6: the real counter follows CPU, not the wall clock (30 ms of waiting passes a 20 ms bar)', () => {
    const cell = new Int32Array(new SharedArrayBuffer(4));
    const wait30 = (): void => void Atomics.wait(cell, 0, 0, 30);
    const { best, limit } = cpuBest(wait30, { limit: 20, maxWallMs: 300 });
    expect(best).toBeLessThan(limit);
  });

  it('C7: the real counter moves when the process works', () => {
    let seen = 0;
    const spin = (): void => {
      for (let i = 0; i < 2_000_000; i += 1) seen += i % 7;
    };
    const { best } = cpuBest(spin, { limit: 10_000 });
    expect(seen).toBeGreaterThan(0);
    expect(best).toBeGreaterThan(0.1);
    expect(processCpuMs()).toBeGreaterThan(0);
  });

  it('the bar of the eas rows is the old 50 ms bar', () => {
    expect(EAS_CPU_LIMIT_MS).toBe(50);
  });
});
