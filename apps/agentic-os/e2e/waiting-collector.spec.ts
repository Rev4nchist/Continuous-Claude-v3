import { expect, test } from '@playwright/test';

import { clearPagesDir, writePagesFile } from './state-fixture';

/**
 * Card aos-home-poll-cache: the snapshot never waits for the facts collector past the client's poll deadline.
 *
 * The server runs the FAKE collector (e2e/fixtures/fake-collector.mjs, set as AGENTIC_OS_COLLECT_SCRIPT in playwright.config.ts) when the
 * pages folder holds no facts.json. The fake waits `delayMs` from collector.json. The timing rules are proven pure in facts-cache.spec.ts;
 * this row proves the server is wired to them.
 *
 * The server keeps the collector's facts in memory for a minute, and both Playwright projects share one server, so this spec runs ONCE, on
 * the desktop project: a second run would find the cache already full. The server consults the fake collector, and so the cache, only while
 * collector.json is in the pages folder, so no other row reads what this one leaves behind.
 */

const POLL_DEADLINE_MS = 15_000;
const FACTS = {
  asof: { iso: '2026-12-02T01:51:18.217Z', chicago: '2026-12-01 19:51', tz: 'America/Chicago' },
  board: { asks: { count: 2, rows: [
    { id: 'e2e-slow-a', title: 'A lane ask that arrives with the slow collector', band: 'P2', age_days: 4 },
    { id: 'e2e-slow-b', title: 'A second lane ask of the slow collector', band: null, age_days: 2 },
  ] } },
  sources: [{ name: 'lane-export', ok: true, read_at: '2026-12-02T01:30:02.241Z' }],
};

type Group = { id: string; checked: boolean; items: { id: string }[] };

test.afterEach(() => clearPagesDir());

test('a slow collector does not hold the snapshot; its facts show on a later poll', async ({ request }, testInfo) => {
  test.skip(testInfo.project.name === 'phone', 'the server cache is shared by both projects: this row runs once, on desktop');
  clearPagesDir();
  writePagesFile('collector', { delayMs: 5_000, facts: FACTS });

  // Cold cache, slow collector: the answer comes back well before the poll deadline, with the lane asks "not checked".
  const t0 = Date.now();
  const first = await request.get('/api/mission-control');
  const elapsed = Date.now() - t0;
  expect(first.status()).toBe(200);
  expect(elapsed, `the snapshot took ${elapsed} ms with a collector that needs 5000 ms`).toBeLessThan(POLL_DEADLINE_MS / 2);
  const lane = ((await first.json()) as { waiting: { groups: Group[] } }).waiting.groups.find((g) => g.id === 'lane-asks');
  expect(lane?.checked, 'a cold read with a slow collector must say not checked, never an empty list').toBe(false);
  expect(lane?.items).toEqual([]);

  // The run goes on in the background and fills the cache: a later poll shows the lane asks, with no new wait.
  await expect
    .poll(
      async () => {
        const next = await request.get('/api/mission-control');
        const group = ((await next.json()) as { waiting: { groups: Group[] } }).waiting.groups.find((g) => g.id === 'lane-asks');
        return group?.checked ? group.items.map((i) => i.id) : null;
      },
      { timeout: 20_000, intervals: [1_000] },
    )
    .toEqual(['e2e-slow-a', 'e2e-slow-b']);
});
