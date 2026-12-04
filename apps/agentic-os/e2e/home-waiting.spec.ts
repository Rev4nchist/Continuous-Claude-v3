import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { clearPagesDir, writePagesFile } from './state-fixture';

/**
 * Card agentic-os-shell: the home page is the Waiting for you list, not the project grid.
 *
 * It runs in both Playwright projects (desktop and the 390 x 844 phone). The server reads its three inputs from the E2E pages folder
 * (AGENTIC_OS_PAGES_DIR, playwright.config.ts): facts.json, today-notes.json and criteria.json. The page only reads: a click is no approval.
 *
 * Ways the page can fail (one test each):
 *   1 the home still shows the project grid, or no Waiting for you block
 *   2 an item is missing, in the wrong group or in the wrong order
 *   3 a group count differs from the items under it
 *   4 a missing input shows an empty list instead of "not checked"
 *   5 the page scrolls sideways, or the block starts below the first phone screen
 *   6 an item carries a control that looks like an approval
 *   7 a long list pushes the sessions below the first screen: items after the fourth fold into one disclosure
 * Card agentic-os-card-row (card 3 of nine): the three group lists became ONE ranked list (band, then age, a card row of four, one fold). The
 * `waiting-group` element is now a count chip of its group; an item carries data-group and sits in rank order, not under its group. Rows 2, 3,
 * 4, 7, 8 and 9 moved with that change (selectors by data-group; rows 2 and 7 follow the new order and the fold after four).
 */

// The notes count only when their `day` is the day of the facts (card pages-today-notes-file, ruling (b)).
const DAY = '2026-12-02';
const FACTS = {
  day: { date: DAY, why: 'today' },
  asof: { iso: '2026-12-02T01:51:18.217Z', chicago: '2026-12-01 19:51', tz: 'America/Chicago' },
  board: {
    asks: {
      count: 3,
      rows: [
        { id: 'e2e-old-card', title: 'The oldest lane ask of the fixture', band: 'P2', age_days: 29 },
        { id: 'e2e-mid-card', title: 'The middle lane ask of the fixture', band: null, age_days: 12 },
        { id: 'e2e-new-card', title: 'The newest lane ask of the fixture', band: 'P1', age_days: 1 },
      ],
    },
  },
  sources: [{ name: 'lane-export', ok: true, read_at: '2026-12-02T01:30:02.241Z' }],
};
// The real shape of today-notes.json: an open tap is { text, recommendation } (scripts/pages/today-render.mjs:71).
const NOTES = {
  day: DAY,
  open_taps: [{ text: 'Land PR 999 after CI and the seat word.', recommendation: 'Land it when the builder asks.' }],
  asks: { 'e2e-old-card': 'Park it for one more week.' },
};
const CRITERIA = {
  decisions: [
    { id: 'e2e-dec-0', area: 'review', q: 'An answered question that stays hidden.', r: 'Yes.', decided: true },
    { id: 'e2e-dec-1', area: 'review', q: 'Add the engine gate to READY?', r: 'Yes, flip card P2.' },
  ],
};

test.beforeEach(() => {
  clearPagesDir();
  writePagesFile('facts', FACTS);
  writePagesFile('today-notes', NOTES);
  writePagesFile('criteria', CRITERIA);
});
test.afterEach(() => clearPagesDir());

test('1 the home is Waiting for you, and the project grid is gone', async ({ page }, testInfo) => {
  await page.goto('/');
  const home = page.getByTestId('waiting-home');
  await expect(home).toBeVisible();
  await expect(home.getByRole('heading', { name: 'Waiting for you' })).toBeVisible();
  await expect(page.getByText('click to filter sessions')).toHaveCount(0);
  // The picture of the home at this width is an artifact of the card: AGENTIC_OS_SHOT_DIR names the folder for it; a plain run writes none.
  const shots = process.env.AGENTIC_OS_SHOT_DIR;
  if (shots) {
    mkdirSync(shots, { recursive: true });
    writeFileSync(join(shots, `home-${testInfo.project.name}.png`), await page.screenshot({ fullPage: true }));
  }
});

test('2 every item shows, ranked by band then age', async ({ page }) => {
  await page.goto('/');
  const lane = page.locator('[data-testid="waiting-item"][data-group="lane-asks"]');
  await expect(lane).toHaveCount(3);
  // band first: P1 before P2 before no band
  await expect(lane.nth(0)).toContainText('e2e-new-card');
  await expect(lane.nth(1)).toContainText('e2e-old-card');
  await expect(lane.nth(1)).toContainText('29 d');
  await expect(lane.nth(1)).toContainText('Park it for one more week.');
  await expect(lane.nth(2)).toContainText('e2e-mid-card');
  const taps = page.locator('[data-testid="waiting-item"][data-group="open-taps"]');
  await expect(taps).toHaveCount(1);
  await expect(taps.first()).toContainText('Land PR 999');
  await expect(taps.first()).toContainText('Recommended: Land it when the builder asks.');
  const decisions = page.locator('[data-testid="waiting-item"][data-group="finish-decisions"]');
  await expect(decisions).toHaveCount(1);
  await expect(decisions.first()).toContainText('Add the engine gate to READY?');
  await expect(page.getByText('An answered question that stays hidden.')).toHaveCount(0);
});

test('3 the counts match the items', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('waiting-total')).toHaveText('5');
  for (const [group, count] of [['lane-asks', 3], ['open-taps', 1], ['finish-decisions', 1]] as const) {
    const block = page.locator(`[data-testid="waiting-group"][data-group="${group}"]`);
    await expect(block.getByTestId('waiting-group-count')).toHaveText(String(count));
    await expect(page.locator(`[data-testid="waiting-item"][data-group="${group}"]`)).toHaveCount(count);
  }
});

test('4 a missing input reads "not checked", not "none"', async ({ page }) => {
  clearPagesDir();
  writePagesFile('today-notes', NOTES);
  await page.goto('/');
  const lane = page.locator('[data-testid="waiting-group"][data-group="lane-asks"]');
  await expect(lane).toHaveAttribute('data-checked', 'false');
  await expect(lane).toContainText('not checked');
  // no facts: nothing proves the day of the notes, so the open taps read "not checked" too (ruling (b)); only the decisions could count
  const taps = page.locator('[data-testid="waiting-group"][data-group="open-taps"]');
  await expect(taps).toHaveAttribute('data-checked', 'false');
  await expect(page.locator('[data-testid="waiting-item"][data-group="open-taps"]')).toHaveCount(0);
  await expect(page.getByTestId('waiting-total')).toHaveText('0');
});

test('5 no sideways scroll, and the Waiting for you block starts in the first screen', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('waiting-home')).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  // The block header must start inside the first screen. The first ITEM is not pinned: on a phone it sits near the fold, and the lane
  // board block above it changes height with its clock times (the seeded reminders), so a bound on the item flakes by a few pixels.
  const home = await page.getByTestId('waiting-home').boundingBox();
  const height = page.viewportSize()?.height ?? 0;
  expect(home, 'the block has a box').not.toBeNull();
  expect((home as { y: number }).y).toBeLessThan(height);
});

test('6 an item has no approve, answer, land or merge control', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('waiting-item').first()).toBeVisible();
  const controls = page.getByTestId('waiting-home').getByRole('button', { name: /approve|answer|land|merge|yes|accept/i });
  await expect(controls).toHaveCount(0);
});

test('7 items after the fourth fold into one closed disclosure', async ({ page }) => {
  const rows = Array.from({ length: 8 }, (_, i) => ({ id: `e2e-many-${i}`, title: `Ask number ${i}`, band: 'P2', age_days: 20 - i }));
  writePagesFile('facts', { ...FACTS, board: { asks: { count: 8, rows } } });
  await page.goto('/');
  const home = page.getByTestId('waiting-home');
  await expect(home.locator('[data-testid="waiting-group"][data-group="lane-asks"]').getByTestId('waiting-group-count')).toHaveText('8');
  // 8 lane asks + the tap + the decision of the fixture = 10 items: the cards follow the width (4 from 1100 px, 2 from 768, 1 below), the rest are in the one fold
  await expect(home.getByTestId('waiting-item')).toHaveCount(10);
  const width = page.viewportSize()?.width ?? 1280;
  const cards = width >= 1100 ? 4 : width >= 768 ? 2 : 1;
  const more = home.getByTestId('waiting-more');
  await expect(more).toHaveCount(1);
  await expect(more).toContainText(`${10 - cards} more`);
  expect(await more.evaluate((el) => (el as HTMLDetailsElement).open)).toBe(false);
  await expect(home.getByText('Ask number 7')).toBeHidden();
  await more.locator('summary').click();
  await expect(home.getByText('Ask number 7')).toBeVisible();
});

test('8 notes of another day read as not checked, and notes of the facts day show (card pages-today-notes-file)', async ({ page }) => {
  const taps = page.locator('[data-testid="waiting-group"][data-group="open-taps"]');
  const tapItems = page.locator('[data-testid="waiting-item"][data-group="open-taps"]');
  writePagesFile('facts', { ...FACTS, day: { date: '2026-12-02', why: 'today' } });
  writePagesFile('today-notes', { ...NOTES, day: '2026-11-30' });
  await page.goto('/');
  await expect(taps).toHaveAttribute('data-checked', 'false');
  await expect(taps).toContainText('not checked');
  await expect(tapItems).toHaveCount(0);
  // the same notes stamped with the day of the facts show their tap
  writePagesFile('today-notes', { ...NOTES, day: '2026-12-02' });
  await page.reload();
  await expect(taps).toHaveAttribute('data-checked', 'true');
  await expect(tapItems).toHaveCount(1);
});

test('9 a very long lane id in a lane ask wraps inside the screen (card agentic-os-progress-view, seat ruling 2026-12-02)', async ({ page }) => {
  const longId = `e2e-${'long-lane-segment-'.repeat(8)}end`;
  writePagesFile('facts', { ...FACTS, board: { asks: { count: 1, rows: [{ id: longId, title: 'A lane ask with a very long id', band: 'P1', age_days: 3 }] } } });
  await page.goto('/');
  const code = page.locator('[data-testid="waiting-item"][data-group="lane-asks"]').locator('code').first();
  await expect(code).toBeVisible();
  const box = (await code.boundingBox()) as { x: number; width: number };
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0);
  const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(over).toBeLessThanOrEqual(0);
});
