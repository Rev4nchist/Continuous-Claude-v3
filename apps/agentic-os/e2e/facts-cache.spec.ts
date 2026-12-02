import { expect, test } from '@playwright/test';

import { collectorScript } from '../src/lib/collector-script';
import { createFactsCache } from '../src/lib/facts-cache';

/**
 * Card aos-home-poll-cache: the facts cache of the Waiting for you home. Pure: the collector run and the clock are injected.
 *
 * The rule: a snapshot read never waits for the collector past the client's poll deadline (15 s). It serves the last facts at once and
 * refreshes in the background; a first read with no usable cache waits at most `coldWaitMs` for the first run and then answers null
 * ("not checked"), while the run goes on and fills the cache for the next read. A failed or empty run is never cached.
 *
 * Ways the unit can fail (one test each):
 *   1 a read inside the fresh window starts another collector run
 *   2 a cold read with a slow run waits for the whole run (past the poll deadline), or a fast run is not returned at once
 *   3 the run that outlasted the cold wait is lost: the next read does not get its facts
 *   4 a stale entry makes the read wait, or starts one refresh per concurrent read
 *   5 an entry older than the stale limit is served as if it were current
 *   6 a failed or empty run is cached, or a failed run blocks the next try
 *   7 a hung run (never ends) keeps the read waiting, or is never retried
 *   8 a normal run honours AGENTIC_OS_COLLECT_SCRIPT, so an env value can make the server run any script (the seam is for the e2e harness only)
 */

const FACTS_A = { name: 'A' };
const FACTS_B = { name: 'B' };
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** A run that ends after `ms` with `value`, and counts its starts. */
function slowRun(ms: number, values: unknown[]) {
  const state = { starts: 0 };
  const run = async () => {
    const value = values[Math.min(state.starts, values.length - 1)];
    state.starts += 1;
    await sleep(ms);
    return value;
  };
  return { run, state };
}

const OPTIONS = { freshMs: 1_000, maxStaleMs: 10_000, coldWaitMs: 60 };

test('1 a read inside the fresh window starts no second run', async () => {
  let t = 1_000;
  const { run, state } = slowRun(0, [FACTS_A, FACTS_B]);
  const cache = createFactsCache({ run, now: () => t, ...OPTIONS });
  expect(await cache.read()).toEqual(FACTS_A);
  t += 900;
  expect(await cache.read()).toEqual(FACTS_A);
  expect(state.starts).toBe(1);
});

test('2 a cold read answers within the cold wait when the run is slow, and at once when it is fast', async () => {
  const slow = slowRun(400, [FACTS_A]);
  const cache = createFactsCache({ run: slow.run, ...OPTIONS });
  const t0 = Date.now();
  expect(await cache.read()).toBeNull();
  expect(Date.now() - t0, 'the read waited for the whole slow run').toBeLessThan(300);
  const fast = slowRun(0, [FACTS_A]);
  const warm = createFactsCache({ run: fast.run, ...OPTIONS });
  expect(await warm.read()).toEqual(FACTS_A);
});

test('3 the run that outlasted the cold wait fills the cache for the next read', async () => {
  const { run, state } = slowRun(150, [FACTS_A]);
  const cache = createFactsCache({ run, ...OPTIONS });
  expect(await cache.read()).toBeNull();
  await sleep(250);
  expect(await cache.read()).toEqual(FACTS_A);
  expect(state.starts, 'the next read must use the finished run, not start another').toBe(1);
});

test('4 a stale entry is served at once and refreshed once for any number of reads', async () => {
  let t = 1_000;
  const { run, state } = slowRun(150, [FACTS_A, FACTS_B]);
  const cache = createFactsCache({ run, now: () => t, ...OPTIONS });
  await cache.read(); // cold: null or A, the run is slow
  await sleep(250);
  expect(await cache.read()).toEqual(FACTS_A);
  t += 5_000; // stale, still inside the stale limit
  const t0 = Date.now();
  const reads = await Promise.all([cache.read(), cache.read(), cache.read()]);
  expect(Date.now() - t0, 'a stale read waited for the refresh').toBeLessThan(100);
  expect(reads).toEqual([FACTS_A, FACTS_A, FACTS_A]);
  await sleep(250);
  expect(state.starts, 'one refresh for three concurrent reads').toBe(2);
  expect(await cache.read()).toEqual(FACTS_B);
});

test('5 an entry older than the stale limit is not served as current', async () => {
  let t = 1_000;
  const { run } = slowRun(150, [FACTS_A, FACTS_B]);
  const cache = createFactsCache({ run, now: () => t, ...OPTIONS });
  await cache.read();
  await sleep(250);
  expect(await cache.read()).toEqual(FACTS_A);
  t += 60_000; // far beyond maxStaleMs
  expect(await cache.read(), 'a very old entry must read as not checked while the new run is slow').toBeNull();
});

test('6 a failed or empty run is not cached, and the next read tries again', async () => {
  const state = { starts: 0 };
  const outcomes: Array<() => Promise<unknown>> = [
    async () => { throw new Error('collector failed'); },
    async () => null,
    async () => undefined,
    async () => FACTS_A,
  ];
  const cache = createFactsCache({ run: () => outcomes[Math.min(state.starts++, outcomes.length - 1)](), ...OPTIONS });
  expect(await cache.read()).toBeNull();
  expect(await cache.read()).toBeNull();
  expect(await cache.read()).toBeNull();
  expect(await cache.read()).toEqual(FACTS_A);
  expect(state.starts).toBe(4);
});

test('7 a hung run does not hold a read, and a later run can start after its time limit', async () => {
  const state = { starts: 0 };
  const run = () => {
    state.starts += 1;
    return state.starts === 1 ? new Promise<unknown>(() => undefined) : Promise.resolve(FACTS_A);
  };
  const cache = createFactsCache({ run, runLimitMs: 120, ...OPTIONS });
  const t0 = Date.now();
  expect(await cache.read()).toBeNull();
  expect(Date.now() - t0).toBeLessThan(110);
  await sleep(200); // past the run limit: the hung run is dropped
  expect(await cache.read()).toEqual(FACTS_A);
  expect(state.starts).toBe(2);
});

test('8 AGENTIC_OS_COLLECT_SCRIPT is honoured only in the test harness', () => {
  const real = 'C:/repo/scripts/pages/collect-facts.mjs';
  const fake = 'C:/repo/apps/agentic-os/e2e/fixtures/fake-collector.mjs';
  // a normal run (no flag, development or production): the override is ignored
  expect(collectorScript({ AGENTIC_OS_COLLECT_SCRIPT: fake }, real)).toEqual({ path: real, overridden: false });
  expect(collectorScript({ AGENTIC_OS_COLLECT_SCRIPT: fake, NODE_ENV: 'development' }, real).path).toBe(real);
  expect(collectorScript({ AGENTIC_OS_COLLECT_SCRIPT: fake, NODE_ENV: 'production' }, real).path).toBe(real);
  expect(collectorScript({ AGENTIC_OS_COLLECT_SCRIPT: fake, AGENTIC_OS_E2E: '0' }, real).path).toBe(real);
  // the harness: the e2e flag, or NODE_ENV=test
  expect(collectorScript({ AGENTIC_OS_COLLECT_SCRIPT: fake, AGENTIC_OS_E2E: '1' }, real)).toEqual({ path: fake, overridden: true });
  expect(collectorScript({ AGENTIC_OS_COLLECT_SCRIPT: fake, NODE_ENV: 'test' }, real)).toEqual({ path: fake, overridden: true });
  // an empty or missing value never overrides, flag or not
  expect(collectorScript({ AGENTIC_OS_COLLECT_SCRIPT: '', AGENTIC_OS_E2E: '1' }, real).overridden).toBe(false);
  expect(collectorScript({ AGENTIC_OS_E2E: '1' }, real)).toEqual({ path: real, overridden: false });
});
