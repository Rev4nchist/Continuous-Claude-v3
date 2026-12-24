import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { expect, test } from '@playwright/test';

import { clearPagesDir, writePagesFile } from './state-fixture';

/**
 * Card agentic-os-day-readers: the three day readers on the home, below Waiting for you.
 *
 * It runs in both Playwright projects (desktop and the 390 x 844 phone). The server reads the facts from the E2E pages folder
 * (AGENTIC_OS_PAGES_DIR, playwright.config.ts): facts.json. The page only reads: a click is no approval.
 * DONE WHEN (seat ruling 2026-12-02): the readers match the Today page, at desktop and phone width. Row 7 renders the real Today page
 * (scripts/pages/today-render.mjs) for the same facts and compares what the screen shows.
 *
 * Ways the page can fail (one test each):
 *   1 the readers are missing, or sit above Waiting for you, or on a new route
 *   2 a land row loses its time, PR, card, CI state or short sha
 *   3 a session row loses its holder, lane, goal or last event
 *   4 the Stuck line shows while nothing is stuck, or hides while something is
 *   5 a missing facts file shows empty readers instead of "not checked"
 *   6 the page scrolls sideways
 *   7 a screen text differs from the Today page
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..', '..');

const FACTS = {
  day: { date: '2026-12-01', why: 'given' },
  asof: { iso: '2026-12-02T03:51:18.217Z', chicago: '2026-12-01 21:51', tz: 'America/Chicago' },
  lands: [
    { sha: 'ad6faf75aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', merged_at: '2026-12-01T21:40:00-06:00', pr: 890, lanes: ['e2e-shell-card'], ci: 'green' },
    { sha: '73f6644abbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', merged_at: '2026-12-01T22:06:00-06:00', pr: 893, lanes: ['e2e-cache-card', 'e2e-redesign'], ci: 'not checked' },
  ],
  board: {
    asks: { count: 0, oldest_days: 0, over_limit: 0, rows: [] },
    sessions: [
      { lane: 'e2e-redesign', holder: 'Cockpit #b0d8023e', title: 'The redesign lane of the fixture', band: 'P1', last_work_at: '2026-12-02T04:02:44Z', lease_expires_at: '2026-12-02T05:43:00Z', idle_hours: 0, lapsed: false },
      { lane: 'e2e-verifier', holder: null, title: 'The verifier lane of the fixture', band: null, last_work_at: null, lease_expires_at: null, idle_hours: null, lapsed: true },
    ],
  },
  stuck: [{ kind: 'lapsed-lease', n: 1 }],
  sources: [
    { name: 'clock', ok: true },
    { name: 'git', ok: true },
    { name: 'lane-export', ok: true, read_at: '2026-12-02T01:30:02.241Z' },
  ],
};

test.beforeEach(() => {
  clearPagesDir();
  writePagesFile('facts', FACTS);
});
test.afterEach(() => clearPagesDir());

test('1 the three readers sit below Waiting for you, on the home', async ({ page }, testInfo) => {
  await page.goto('/');
  const waiting = page.getByTestId('waiting-home');
  const day = page.getByTestId('day-readers');
  await expect(day).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  const [w, d] = [await waiting.boundingBox(), await day.boundingBox()];
  expect(d!.y).toBeGreaterThanOrEqual(w!.y + w!.height - 1);
  for (const id of ['day-lands', 'day-sessions', 'day-stuck']) await expect(page.getByTestId(id)).toBeVisible();
  const shots = process.env.AGENTIC_OS_SHOT_DIR;
  if (shots) {
    mkdirSync(shots, { recursive: true });
    writeFileSync(join(shots, `day-readers-${testInfo.project.name}.png`), await page.screenshot({ fullPage: true }));
  }
});

test('2 a land row shows its time, PR, card, CI state and short sha', async ({ page }) => {
  await page.goto('/');
  const rows = page.getByTestId('day-land');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('21:40');
  await expect(rows.nth(0)).toContainText('890');
  await expect(rows.nth(0)).toContainText('e2e-shell-card');
  await expect(rows.nth(0)).toContainText('green');
  await expect(rows.nth(0)).toContainText('ad6faf75');
  await expect(rows.nth(1)).toContainText('e2e-cache-card, e2e-redesign');
  await expect(rows.nth(1)).toContainText('not checked');
});

test('3 a session row shows its holder, lane, goal and last event', async ({ page }) => {
  await page.goto('/');
  const rows = page.getByTestId('day-session');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('Cockpit #b0d8023e');
  await expect(rows.nth(0)).toContainText('e2e-redesign');
  await expect(rows.nth(0)).toContainText('The redesign lane of the fixture');
  await expect(rows.nth(0)).toContainText('22:02');
  await expect(rows.nth(1)).toContainText('no holder');
  await expect(rows.nth(1)).toContainText('not checked');
});

test('4 the Stuck line shows only while something is stuck', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('day-stuck')).toContainText('1 lane has a lapsed lease');
  writePagesFile('facts', { ...FACTS, stuck: [] });
  await page.reload();
  await expect(page.getByTestId('day-readers')).toBeVisible();
  await expect(page.getByTestId('day-stuck')).toHaveCount(0);
});

test('5 a missing facts file shows "not checked" in each reader, never an empty list', async ({ page }) => {
  clearPagesDir();
  await page.goto('/');
  for (const id of ['day-lands', 'day-sessions', 'day-stuck']) {
    await expect(page.getByTestId(id)).toContainText('not checked');
  }
  await expect(page.getByTestId('day-land')).toHaveCount(0);
  await expect(page.getByTestId('day-session')).toHaveCount(0);
});

test('6 the page does not scroll sideways', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('day-readers')).toBeVisible();
  const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(over).toBeLessThanOrEqual(0);
});

test('7 the screen shows the same times and words as the Today page', async ({ page }) => {
  const today = (await import(pathToFileURL(join(REPO, 'scripts', 'pages', 'today-render.mjs')).href)) as {
    renderToday: (facts: unknown, notes?: unknown) => string;
  };
  const html = today.renderToday(FACTS, {});
  const stuck = /<div class="stuck"><b>Stuck:<\/b> ([\s\S]*?)<\/div>/.exec(html)?.[1];
  const landTimes = [...(/<h2>Lands<\/h2>[\s\S]*?<tbody>([\s\S]*?)<\/tbody>/.exec(html)?.[1] ?? '').matchAll(/<tr><td>([^<]*)<\/td>/g)].map((m) => m[1]);
  await page.goto('/');
  await expect(page.getByTestId('day-stuck')).toContainText(`${stuck}`.replace(/\.$/, ''));
  const rows = page.getByTestId('day-land');
  for (let i = 0; i < landTimes.length; i++) await expect(rows.nth(i)).toContainText(landTimes[i]);
});

test('9 the goal and the answered asks on the screen follow the notes of the day', async ({ page }, testInfo) => {
  writePagesFile('facts', {
    ...FACTS,
    board: { ...FACTS.board, asks: { count: 1, oldest_days: 30, over_limit: 1, rows: [{ id: 'e2e-old-ask', title: 'An old ask of the fixture', band: 'P1', age_days: 30 }] } },
    stuck: [{ kind: 'asks-over-limit', n: 1 }],
  });
  await page.goto('/');
  await expect(page.getByTestId('day-stuck')).toContainText('1 ask is older than 21 days');
  const laneAsks = page.locator('[data-testid="waiting-item"][data-group="lane-asks"]');
  await expect(laneAsks).toHaveCount(1);
  writePagesFile('today-notes', {
    day: FACTS.day.date,
    sessions: { 'e2e-redesign': { goal: 'The goal that the seat typed for this lane' } },
    decisions: { 'e2e-old-ask': { action: 'none' } },
  });
  await page.reload();
  await expect(page.getByTestId('day-session').nth(0)).toContainText('The goal that the seat typed for this lane');
  await expect(page.getByTestId('day-readers')).toBeVisible();
  await expect(page.getByTestId('day-stuck')).toHaveCount(0);
  await expect(laneAsks).toHaveCount(0);
  const shots = process.env.AGENTIC_OS_SHOT_DIR;
  if (shots) {
    mkdirSync(shots, { recursive: true });
    writeFileSync(join(shots, `day-readers-notes-${testInfo.project.name}.png`), await page.screenshot({ fullPage: true }));
  }
});

test('8 a very long lane id wraps inside the screen (card agentic-os-progress-view, seat ruling 2026-12-02)', async ({ page }) => {
  const longId = `e2e-${'long-lane-segment-'.repeat(8)}end`;
  writePagesFile('facts', {
    ...FACTS,
    lands: [{ ...FACTS.lands[0], lanes: [longId] }],
    board: { ...FACTS.board, sessions: [{ ...FACTS.board.sessions[0], lane: longId }] },
  });
  await page.goto('/');
  await expect(page.getByTestId('day-readers')).toBeVisible();
  const width = page.viewportSize()?.width ?? 0;
  const codes = page.getByTestId('day-readers').locator('code');
  const count = await codes.count();
  expect(count).toBeGreaterThan(1);
  for (let i = 0; i < count; i++) {
    const box = await codes.nth(i).boundingBox();
    expect((box as { x: number; width: number }).x + (box as { x: number; width: number }).width).toBeLessThanOrEqual(width);
  }
  const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(over).toBeLessThanOrEqual(0);
});
