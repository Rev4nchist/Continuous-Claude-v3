/**
 * The speed limit of a timing bar that follows the load of the machine (card hooks-vitest-load-timeouts).
 * A fixed number loses to load: the input and the machine slow down together. So the limit is a multiple of a
 * reference workload, timed next to the input, between a floor and a cap. The floor is the bar on an idle machine.
 * The cap keeps a real slowdown failing however slow the machine is. Rows: speed-limit.test.ts (made-up timings).
 * The same pattern is in destructive-command-guard-segment-backstop.test.ts (PR 1042), which keeps its own copy.
 */

export interface SpeedLimit {
  /** The bar on an idle machine, in ms. The limit never goes under it. */
  floor: number;
  /** The limit never goes over it, in ms. */
  max: number;
  /** The limit is this many times the reference. */
  ratio: number;
}

export interface SpeedRun extends SpeedLimit {
  /** The reference time in ms. Tests set it; the default times a real workload. */
  reference?: () => number;
}

/** The limit in ms for a reference time. Pure. */
export function limitFor(referenceMs: number, { floor, max, ratio }: SpeedLimit): number {
  return Math.min(max, Math.max(floor, ratio * referenceMs));
}

/** A fixed, linear text workload. The best of two runs, in ms. */
export function referenceMs(): number {
  const text = 'az rest curl -X DELETE '.repeat(2000);
  let best = Infinity;
  let seen = 0;
  for (let run = 0; run < 2; run += 1) {
    const start = performance.now();
    for (let i = 0; i < 15; i += 1) seen += text.split(/\s+/).length + (/curl\s+-X\s+PATCH/.test(text) ? 1 : 0);
    best = Math.min(best, performance.now() - start);
  }
  if (seen <= 0) throw new Error('reference workload did nothing');
  return best;
}

/**
 * The best time of up to six runs and the limit in force for it. The first run is a warm-up and is not timed.
 * It stops at the first timed run under the limit, so an idle machine pays two runs.
 */
export function bestUnderLimit(run: () => void, opts: SpeedRun): { best: number; limit: number } {
  const limit = limitFor((opts.reference ?? referenceMs)(), opts);
  let best = Infinity;
  for (let i = 0; i < 6 && best >= limit; i += 1) {
    const start = performance.now();
    run();
    if (i > 0) best = Math.min(best, performance.now() - start);
  }
  return { best, limit };
}
