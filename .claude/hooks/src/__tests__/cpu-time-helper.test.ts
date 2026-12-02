/**
 * Card hooks-timing-tests-under-load: tests of the CPU-time helper (helpers/cpu-time.ts).
 *
 * Rule B of the card: a speed test measures the CPU time of its own process (user + system), not wall time. A stall (the process is
 * descheduled, waits for memory or a disk) costs wall time and no CPU time, so a busy suite cannot fail it. Measured on this machine
 * (experiment-cpu.json): 24 busy loops on 20 cores made wall time 4.68x and CPU time 1.24x; a waiting process used 0 ms of CPU.
 * Vitest 4 runs each test file in its own forked process (default pool), so process.cpuUsage() is that file's own work.
 *
 * Ways the helper can fail (one test each):
 *  1. user and system time are not added, or the unit is not milliseconds
 *  2. the clock goes backwards between two reads (a delta would be negative)
 *  3. a process that only waits shows CPU time (the helper measures wall time by mistake)
 *  4. cpuTimed does not return the value of the function
 */
import { describe, it, expect } from 'vitest';
import { cpuMs, cpuTimed, cpuBest, cpuBestAsync, BEST_SAMPLES, type Usage } from './helpers/cpu-time.js';

// Card cpu-time-test-bound. Row 3 asserts a waiting process uses far less CPU than a busy one. It must hold under pre-pr load.
// waitsFarLessThanBusy(waitMs, busyMs, wallMs): true when the waiting reading is accepted.
const waitsFarLessThanBusy = (waitMs: number, busyMs: number, _wallMs: number): boolean => waitMs < busyMs / 2;

// Card cpu-time-row3-load. The row-3 procedure, with the usage function injected. Wait WAIT_MS, then spin a busy control.
// The wait is longer than half of BUSY_TARGET_MS, so a helper that reads wall time reads at least WAIT_MS and fails the rule.
const WAIT_MS = 300;
const BUSY_TARGET_MS = 400;
const SPIN_GUARD_MS = 20000;
async function measureWaitVsBusy(usage: Usage): Promise<{ waitCpu: number; busyCpu: number; wall: number; spin: number }> {
  const c0 = cpuMs(usage);
  const w0 = Date.now();
  await new Promise((r) => setTimeout(r, WAIT_MS));
  const wall = Date.now() - w0;
  const waitCpu = cpuMs(usage) - c0;
  // The busy control runs to a CPU target, not a wall time: load cannot shrink what it reads (pre-pr 12-02: 120 ms of spin read 110 ms).
  // The guard is under the 30 s test timeout, so a starved spin fails with this message and not with a silent kill.
  const b0 = cpuMs(usage);
  const guardEnd = Date.now() + SPIN_GUARD_MS;
  let spin = 0;
  while (cpuMs(usage) - b0 < BUSY_TARGET_MS) {
    if (Date.now() > guardEnd) throw new Error(`busy control reached only ${cpuMs(usage) - b0} of ${BUSY_TARGET_MS} ms of CPU in ${SPIN_GUARD_MS} ms of wall time`);
    spin++;
  }
  return { waitCpu, busyCpu: cpuMs(usage) - b0, wall, spin };
}

describe('cpuMs', () => {
  it('1. adds user and system time and gives milliseconds (the usage is in microseconds)', () => {
    expect(cpuMs(() => ({ user: 1500, system: 500 }))).toBe(2);
    expect(cpuMs(() => ({ user: 0, system: 0 }))).toBe(0);
  });
  it('2. never goes backwards between two reads of the real clock', () => {
    const a = cpuMs();
    let x = 0;
    for (let i = 0; i < 20000; i++) x += i;
    const b = cpuMs();
    expect(x).toBeGreaterThan(0);
    expect(b).toBeGreaterThanOrEqual(a);
  });
  it('3. a process that only waits uses almost no CPU time (wall time is not measured)', async () => {
    const { waitCpu, busyCpu, wall, spin } = await measureWaitVsBusy(() => process.cpuUsage());
    expect(wall).toBeGreaterThanOrEqual(WAIT_MS * 0.9);
    expect(spin).toBeGreaterThan(0);
    expect(busyCpu, `busy control ${busyCpu} ms, target ${BUSY_TARGET_MS} ms`).toBeGreaterThanOrEqual(BUSY_TARGET_MS);
    expect(waitsFarLessThanBusy(waitCpu, busyCpu, wall), `wait ${waitCpu} ms, busy control ${busyCpu} ms`).toBe(true);
  });
  it('3d. a helper that reads WALL time fails the real row-3 procedure (failure mode 3 stays caught)', async () => {
    // A scheduler pause of 800 ms right after the spin starts (the 4th read): the wall reading of the busy control jumps far over its target.
    let reads = 0;
    const wallUsage = () => ({ user: (Date.now() + (++reads > 3 ? 800 : 0)) * 1000, system: 0 });
    const { waitCpu, busyCpu, wall } = await measureWaitVsBusy(wallUsage);
    expect(waitCpu).toBeGreaterThanOrEqual(WAIT_MS * 0.9);
    // The reference is the CPU target, not the measured busy reading: the spin guarantees a minimum, so a pause must not inflate it.
    expect(waitsFarLessThanBusy(waitCpu, BUSY_TARGET_MS, wall), `wait ${waitCpu} ms, busy target ${BUSY_TARGET_MS} ms (measured ${busyCpu} ms)`).toBe(false);
  });
  it('3e. the busy control still reaches its CPU target when the spin is starved of CPU (the pre-pr failure of 12-02: wait 62, busy 110)', async () => {
    const starved = () => {
      const u = process.cpuUsage();
      return { user: u.user * 0.25, system: u.system * 0.25 };
    };
    const { busyCpu } = await measureWaitVsBusy(starved);
    expect(busyCpu, `busy control ${busyCpu} ms, target ${BUSY_TARGET_MS} ms`).toBeGreaterThanOrEqual(BUSY_TARGET_MS);
  });
  it('3b. a waiting reading of 63 ms (seen under pre-pr load, 12-01) is far less than a busy control of 400 ms', () => {
    // Under load every reading inflates, the busy one too. The rule compares the two, not a fixed number.
    expect(waitsFarLessThanBusy(63, 400, 120)).toBe(true);
  });
  it('3c. the rule still fails a waiting process that uses as much CPU as the busy control (wall time measured by mistake)', () => {
    expect(waitsFarLessThanBusy(380, 400, 120)).toBe(false);
  });
});

// Seat condition 1, 11-14 22:4x. A full-suite proof run showed CPU time is not load-proof: R5 F7b took 1047 ms of CPU against 361 ms alone
// (about 2.9x) while other sessions ran test files. A disturbed sample is only ever SLOWER, so the minimum of 3 samples is the honest reading.
describe('cpuBest: the minimum CPU time of several samples', () => {
  it('6. gives the minimum of the samples, so one disturbed (slow) sample does not decide', () => {
    const seq = [90, 40, 700]; // one sample 17x slower than the best
    let i = 0;
    expect(cpuBest(() => seq[i++])).toBe(40);
  });
  it('7. takes exactly BEST_SAMPLES samples (3) by default, and a given count when asked', () => {
    expect(BEST_SAMPLES).toBe(3);
    let n = 0;
    cpuBest(() => { n++; return 1; });
    expect(n).toBe(3);
    let m = 0;
    cpuBest(() => { m++; return 1; }, 5);
    expect(m).toBe(5);
  });
  it('8. the async form awaits each sample and gives the minimum', async () => {
    const seq = [120, 30, 60];
    let i = 0;
    expect(await cpuBestAsync(async () => seq[i++])).toBe(30);
  });
  it('9. a limit check on the best sample still fails when EVERY sample is slow (a real slowdown is not hidden)', () => {
    const seq = [1500, 1700, 1600]; // all three over a 1000 ms limit
    let i = 0;
    expect(cpuBest(() => seq[i++])).toBeGreaterThan(1000);
  });
});

describe('the pool this clock needs', () => {
  // cpuMs() reads process.cpuUsage(). That is the work of ONE test file only when vitest runs each file in its own forked child process
  // (default pool `forks`, vitest 4). Under `--pool=threads` the files share one process and cpuUsage() counts the other threads too, so a
  // speed row would measure the work of other test files. The fault direction is safe (more CPU, never less: a false red, not a false green),
  // but a later change of the pool must not slip in unseen.
  it('5. this test file runs in a forked child process, not in a worker thread (seat delta read, 11-14)', async () => {
    const { isMainThread } = await import('node:worker_threads');
    expect(isMainThread, 'a worker thread: the pool is threads, process.cpuUsage() counts other files').toBe(true);
    expect(typeof process.send, 'no IPC channel: this is not a forked child of the vitest main process').toBe('function');
  });
});

describe('cpuTimed', () => {
  it('4. returns the value of the function and the CPU time it used', () => {
    let t = 0;
    const usage = () => ({ user: (t += 3000), system: 1000 }); // each read: user +3 ms
    const r = cpuTimed(() => 'result', usage);
    expect(r.value).toBe('result');
    expect(r.ms).toBe(3);
  });
  it('4b. works for an async function and returns its resolved value', async () => {
    let t = 0;
    const usage = () => ({ user: (t += 2000), system: 0 });
    const r = await cpuTimed(async () => 42, usage);
    expect(r.value).toBe(42);
    expect(r.ms).toBe(2);
  });
});
