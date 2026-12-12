/**
 * A timing bar that counts CPU time, not wall time (card speed-tests-cpu-time).
 * Wall time grows with the load of the machine, so a bar on it fails a correct build. The CPU time of one process
 * does not, because a busy machine gives the process fewer slices, not slower ones. Rows: cpu-time.test.ts.
 *
 * The CPU counter of Windows moves in ticks of 15.6 ms. A single call of a fast input reads 0 or 15.6. So the helper
 * times a batch of calls and divides: it doubles the batch until the batch holds at least four ticks of CPU.
 * The bar is per call. The helper stops at the first sample under the bar, so an idle machine pays one batch.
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
  /** The most batches timed. Default 3. */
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
  const samples = opts.samples ?? 3;
  run();
  let best = Infinity;
  let taken = 0;
  let calls = 1;
  for (;;) {
    const cpu0 = cpu();
    const wall0 = now();
    for (let i = 0; i < calls; i += 1) run();
    const used = cpu() - cpu0;
    const wall = now() - wall0;
    if (used >= target || wall >= maxWall || calls >= maxCalls) {
      if (used <= 0 && calls >= maxCalls) throw new Error('the CPU counter did not move over ' + calls + ' calls');
      best = Math.min(best, used / calls);
      taken += 1;
      if (best < opts.limit || taken >= samples) return { best, limit: opts.limit };
    } else {
      calls = Math.min(maxCalls, calls * 2);
    }
  }
}
