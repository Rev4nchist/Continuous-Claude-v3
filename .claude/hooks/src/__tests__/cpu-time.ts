/**
 * A timing bar that counts CPU time, not wall time (card speed-tests-cpu-time).
 * Wall time grows with the load of the machine, so a bar on it fails a correct build. The CPU time of one process
 * does not, because a busy machine gives the process fewer slices, not slower ones. Rows: cpu-time.test.ts.
 *
 * The CPU counter of Windows moves in ticks of 15.6 ms. A single call of a fast input reads 0 or 15.6. So the helper
 * times a batch of calls and divides: probes double the batch (from 2 calls) until it holds at least four ticks of CPU,
 * then the helper measures full batches of that size. Probes are not measurements (a lucky tick in a probe of one or
 * two calls failed B1 in 5 of 20 runs beside a burn, 2026-12-12). The bar is per call. The helper stops at the first
 * batch under the bar, so an idle machine pays one measured batch.
 * The older helper, speed-limit.ts, stays for the rows that still time wall clock (segment-backstop G6 and H2).
 */

/** The counter tick of Windows, in ms. */
export const TICK_MS = 15.6;

/** The bar of the eas rows (E10, F5, F15 of destructive-command-guard-eas.test.ts and B1 of its built twin), per call, in ms of CPU. */
export const EAS_CPU_LIMIT_MS = 50;

/** The total CPU time of this process (user plus system), in ms. */
export function processCpuMs(): number {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
}

export interface CpuRun {
  /** The bar, in ms of CPU per call. */
  limit: number;
  /** The CPU counter in ms. Tests set it; the default is the process counter. */
  cpu?: () => number;
  /** The wall clock in ms. It only stops a batch that waits instead of working. Tests set it. */
  now?: () => number;
  /** A batch must hold this much CPU, in ms. The default is four ticks. */
  targetMs?: number;
  /** A batch stops growing when it has taken this long, in ms. A call that waits spends little CPU. Default 1000. */
  maxWallMs?: number;
  /** A batch stops growing at this many calls. Default 4096. */
  maxCalls?: number;
  /** The most batches measured. Default 5. */
  samples?: number;
}

export interface CpuResult {
  /** The least CPU time per call over the batches, in ms. */
  best: number;
  /** The bar that was in force, in ms. */
  limit: number;
}

/**
 * The least CPU time per call, in ms, and the bar. One warm-up call is not timed.
 * Throws when the counter does not move over the largest batch: a bar on a dead counter would pass every input.
 */
export function cpuBest(run: () => void, opts: CpuRun): CpuResult {
  const cpu = opts.cpu ?? processCpuMs;
  const now = opts.now ?? ((): number => performance.now());
  const target = opts.targetMs ?? 4 * TICK_MS;
  const maxWall = opts.maxWallMs ?? 1000;
  const maxCalls = opts.maxCalls ?? 4096;
  const samples = opts.samples ?? 5;
  const batch = (calls: number): { used: number; wall: number } => {
    const cpu0 = cpu();
    const wall0 = now();
    for (let i = 0; i < calls; i += 1) run();
    return { used: cpu() - cpu0, wall: now() - wall0 };
  };
  run();
  // Calibrate: the batch size at which a batch holds the target. These probes are not measurements: a probe of one or two
  // calls reads whole ticks, and one lucky tick would make it look slow. The size starts at 2 calls.
  let calls = 2;
  for (;;) {
    const { used, wall } = batch(calls);
    if (used >= target || wall >= maxWall) break;
    if (calls >= maxCalls) throw new Error('the CPU counter did not move over ' + calls + ' calls');
    calls = Math.min(maxCalls, calls * 2);
  }
  // Measure: full batches of that size. The least per call counts, and the first batch under the bar ends the run.
  let best = Infinity;
  for (let taken = 0; taken < samples && !(best < opts.limit); taken += 1) best = Math.min(best, batch(calls).used / calls);
  return { best, limit: opts.limit };
}
