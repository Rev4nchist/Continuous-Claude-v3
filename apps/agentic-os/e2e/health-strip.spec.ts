import { expect, test } from '@playwright/test';

import { createCachedProbe } from '../src/lib/cached-probe';
import { autoStartWord, buildHealthStrip, STALE_SEC } from '../src/lib/health-strip';

/**
 * Card agentic-os-app-health: one health strip on the cockpit. App process, auto-start, and each reader's last refresh with a stale mark.
 * Pure function: no server, no database, no spawn. Inputs are injected: the reader rows (reader-sources.ts shape), the auto-start answer, the clock.
 *
 * DONE WHEN (card): a stopped reader shows stale within one refresh. Seat ruling 2026-12-02: auto-start is a read-only check, cached 5 minutes,
 * "not checked" on any error; nothing is registered or written.
 *
 * Ways the unit can fail (one test each):
 *   1 a reader older than the limit shows fresh
 *   2 the limit is off by one (exactly the limit is fresh, one second over is stale)
 *   3 a degraded or error reader shows fresh, whatever its age
 *   4 a reader loses its id, label or refresh age
 *   5 no readers at all reads "all fresh" instead of "not checked"
 *   6 an unknown auto-start value reads as set
 *   7 the stale count or the summary word is wrong
 *   8 a malformed row or input throws
 *   9 a negative or non-finite age reads as fresh
 */

const NOW = Date.parse('2026-12-02T17:00:00Z');
const row = (over: Record<string, unknown>) => ({ id: 'clock', label: 'Next on the clock', status: 'ok', ageSec: 60, detail: 'read 11:00, age 1 min', ...over });
const strip = (readers: unknown[], over: Record<string, unknown> = {}) =>
  buildHealthStrip({ readers, autoStart: 'set', appUpSinceMs: NOW - 3_600_000, nowMs: NOW, ...over });

test('1 a reader older than the limit is stale', () => {
  const out = strip([row({ ageSec: STALE_SEC + 600 })]);
  expect(out.readers[0].stale).toBe(true);
  expect(out.staleCount).toBe(1);
});

test('2 the limit: exactly STALE_SEC is fresh, one second over is stale', () => {
  expect(strip([row({ ageSec: STALE_SEC })]).readers[0].stale).toBe(false);
  expect(strip([row({ ageSec: STALE_SEC + 1 })]).readers[0].stale).toBe(true);
});

test('2b the limit value is 30 minutes, pinned by literals', () => {
  expect(STALE_SEC).toBe(1800);
  expect(strip([row({ ageSec: 1800 })]).readers[0].stale).toBe(false);
  expect(strip([row({ ageSec: 1801 })]).readers[0].stale).toBe(true);
});

test('3 a degraded or error reader is stale at any age', () => {
  const out = strip([row({ id: 'a', status: 'degraded', ageSec: 5 }), row({ id: 'b', status: 'error', ageSec: 0, detail: 'read failed: x' })]);
  expect(out.readers.map((r: { stale: boolean }) => r.stale)).toEqual([true, true]);
  expect(out.readers[1].detail).toContain('read failed');
});

test('4 a reader keeps its id, label and refresh age in minutes', () => {
  const r = strip([row({ id: 'tasks', label: 'Scheduled tasks', ageSec: 7 * 60 + 20 })]).readers[0];
  expect([r.id, r.label, r.ageMin]).toEqual(['tasks', 'Scheduled tasks', 7]);
});

test('5 no readers reads not checked, never all fresh', () => {
  const out = strip([]);
  expect(out.summary).toBe('not checked');
  expect(out.staleCount).toBeNull();
});

test('6 auto-start: set, not set, and anything else is not checked', () => {
  expect(strip([row({})], { autoStart: 'set' }).autoStart).toBe('set');
  expect(strip([row({})], { autoStart: 'not set' }).autoStart).toBe('not set');
  expect(strip([row({})], { autoStart: 'yes' }).autoStart).toBe('not checked');
  expect(strip([row({})], { autoStart: undefined }).autoStart).toBe('not checked');
});

test('7 the stale count and the summary word', () => {
  expect(strip([row({}), row({ id: 'b' })]).summary).toBe('all fresh');
  const out = strip([row({}), row({ id: 'b', ageSec: STALE_SEC + 1 }), row({ id: 'c', status: 'error' })]);
  expect(out.staleCount).toBe(2);
  expect(out.summary).toBe('2 stale');
});

test('8 malformed input does not throw', () => {
  expect(() => strip([null, 5, 'x', {}, row({})])).not.toThrow();
  expect(() => buildHealthStrip(null)).not.toThrow();
  expect(() => buildHealthStrip({})).not.toThrow();
  expect(strip([null, 5, row({})]).readers).toHaveLength(1);
});

test('9 a negative or non-finite age is stale, not fresh', () => {
  for (const ageSec of [-1, Number.NaN, Number.POSITIVE_INFINITY, '5']) {
    expect(strip([row({ ageSec })]).readers[0].stale).toBe(true);
  }
});

// Auto-start word from two read-only answers: the exit code of `schtasks /Query /TN <name>` (null: it could not run or timed out)
// and whether a startup-folder entry exists (null: the folder could not be read).
test('10 auto-start word: task found or startup entry found is set', () => {
  expect(autoStartWord({ taskExit: 0, startupEntry: false })).toBe('set');
  expect(autoStartWord({ taskExit: 0, startupEntry: null })).toBe('set');
  expect(autoStartWord({ taskExit: 1, startupEntry: true })).toBe('set');
  expect(autoStartWord({ taskExit: null, startupEntry: true })).toBe('set');
});

test('11 auto-start word: not set only when both reads answered and found nothing', () => {
  expect(autoStartWord({ taskExit: 1, startupEntry: false })).toBe('not set');
});

test('12 auto-start word: a failed read without a find is not checked, never not set', () => {
  expect(autoStartWord({ taskExit: null, startupEntry: false })).toBe('not checked');
  expect(autoStartWord({ taskExit: 1, startupEntry: null })).toBe('not checked');
  expect(autoStartWord({ taskExit: 5, startupEntry: false })).toBe('not checked');
  expect(autoStartWord({ taskExit: null, startupEntry: null })).toBe('not checked');
  expect(autoStartWord(null)).toBe('not checked');
});

// CLI run 1 minor (auto-start.ts:51): the cache was set after the probe ended, so two cold polls could each spawn schtasks.
// createCachedProbe keeps the pending promise, so overlapping calls share one probe.
const gate = <T,>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
};

test('13 two overlapping calls run the probe once and both get its value', async () => {
  let runs = 0;
  const g = gate<string>();
  const get = createCachedProbe(() => (runs++, g.promise), 300_000, 'fallback');
  const [a, b] = [get(1000), get(1005)];
  g.resolve('set');
  expect([await a, await b, runs]).toEqual(['set', 'set', 1]);
});

test('14 inside the TTL no probe runs; at the TTL it runs again', async () => {
  let runs = 0;
  const get = createCachedProbe(async () => ++runs, 300_000, -1);
  expect(await get(1000)).toBe(1);
  expect(await get(1000 + 299_999)).toBe(1);
  expect(await get(1000 + 300_000)).toBe(2);
  expect(runs).toBe(2);
});

test('15 a failed probe gives the fallback, is not pending after, and probes again after the TTL', async () => {
  let runs = 0;
  const get = createCachedProbe(async () => {
    runs++;
    if (runs === 1) throw new Error('boom');
    return 'set';
  }, 300_000, 'not checked');
  expect(await get(1000)).toBe('not checked');
  expect(await get(2000)).toBe('not checked');
  expect(runs).toBe(1);
  expect(await get(1000 + 300_000)).toBe('set');
  expect(runs).toBe(2);
});

test('16 a clock that goes backward probes again, and a throw in the probe call itself is a failure too', async () => {
  let runs = 0;
  const get = createCachedProbe(() => {
    runs++;
    if (runs === 2) throw new Error('sync throw');
    return Promise.resolve('ok');
  }, 300_000, 'fb');
  expect(await get(10_000)).toBe('ok');
  expect(await get(5_000)).toBe('fb');
  expect(runs).toBe(2);
});

test('app process: up with a start time, not checked without', () => {
  expect(strip([row({})]).app).toEqual({ up: true, upMin: 60 });
  expect(strip([row({})], { appUpSinceMs: null }).app).toEqual({ up: true, upMin: null });
});
