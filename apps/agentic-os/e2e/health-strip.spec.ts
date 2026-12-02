import { expect, test } from '@playwright/test';

import { buildHealthStrip, STALE_SEC } from '../src/lib/health-strip';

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

test('app process: up with a start time, not checked without', () => {
  expect(strip([row({})]).app).toEqual({ up: true, upMin: 60 });
  expect(strip([row({})], { appUpSinceMs: null }).app).toEqual({ up: true, upMin: null });
});
