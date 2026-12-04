import { expect, test } from '@playwright/test';

import { clearPagesDir, writePagesFile } from './state-fixture';

/**
 * Card agentic-os-phone-fold (card 5 of the nine, design round 2, Dave's taps 2026-12-03): the fold under the ranked list is easy to use on a
 * phone. Reading of the card (mock A, a-triage-inbox/mock.html:164-168 and :810-812, and Dave's 44 px phone floor; the seat was told):
 * the fold summary is a real tap target, it says what a tap does, and Esc closes an open fold and returns focus to it.
 * Not in this card: a row that expands when tapped (card 6, the bottom sheet) and any change of the stat tiles (Dave: four tiles stay).
 * The page only reads: a click here changes the view, never an answer.
 *
 * It runs in both Playwright projects (desktop and the 390 x 844 phone). Inputs are the E2E pages folder (AGENTIC_OS_PAGES_DIR).
 *
 * Ways the page can fail (one test each):
 *   1 the fold summary is smaller than the touch target (phone 44 px, desktop floor 24 px)
 *   2 the summary does not say what a tap does: "N more" closed, "show fewer" open
 *   3 Esc does not close an open fold, or focus does not return to the summary
 *   4 Esc closes the fold while focus is outside the box
 *   5 with the fold closed on a phone the stat tiles end after the first screen (fleet-layout.spec.ts:385-392; ranked-home row 8)
 */

const DAY = '2026-12-02';
const ROWS = Array.from({ length: 8 }, (_, i) => ({ id: `e2e-fold-${i}`, title: `Fold ask number ${i}`, band: 'P1', age_days: 10 - i }));
const FACTS = {
  day: { date: DAY, why: 'today' },
  asof: { iso: '2026-12-02T01:51:18.217Z', chicago: '2026-12-01 19:51', tz: 'America/Chicago' },
  board: { asks: { count: ROWS.length, rows: ROWS } },
  sources: [{ name: 'lane-export', ok: true, read_at: '2026-12-02T01:30:02.241Z' }],
};

const open = async (page: import('@playwright/test').Page) => {
  await page.goto('/');
  await expect(page.getByTestId('waiting-home')).toHaveAttribute('data-hydrated', 'true');
};
const summary = (page: import('@playwright/test').Page) => page.locator('[data-testid="waiting-more"] > summary');

test.beforeEach(() => {
  clearPagesDir();
  writePagesFile('facts', FACTS);
  writePagesFile('today-notes', { day: DAY, open_taps: [], asks: {} });
  writePagesFile('criteria', { decisions: [] });
});
test.afterEach(() => clearPagesDir());

test('1 the fold summary is at least the touch size: 44 px on a phone, 24 px floor on a desktop', async ({ page }) => {
  const width = page.viewportSize()?.width ?? 1280;
  await open(page);
  const box = (await summary(page).boundingBox())!;
  const floor = width < 640 ? 44 : 24;
  expect(box.height, `summary height ${Math.round(box.height)} >= ${floor}`).toBeGreaterThanOrEqual(floor);
});

test('2 the summary says what a tap does: "N more" closed, "show fewer" open', async ({ page }) => {
  await open(page);
  await expect(summary(page)).toContainText(/\d+ more/);
  await summary(page).click();
  await expect(summary(page)).toContainText('show fewer');
  await summary(page).click();
  await expect(summary(page)).toContainText(/\d+ more/);
});

test('3 Esc closes an open fold and returns focus to its summary', async ({ page }) => {
  await open(page);
  await summary(page).click();
  await expect(page.getByTestId('waiting-more')).toHaveAttribute('open', '');
  // Focus must be inside the box but off the summary, so the last check proves the page moved it back (PR 942 CLI finding: an `li` has no tabindex).
  await page.getByTestId('band-cell').first().focus();
  await expect(summary(page)).not.toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('waiting-more')).not.toHaveAttribute('open', '');
  await expect(summary(page)).toBeFocused();
});

test('4 Esc does nothing to the fold while focus is outside the box', async ({ page }) => {
  await open(page);
  await summary(page).click();
  await page.locator('body').click({ position: { x: 1, y: 1 } });
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('waiting-more')).toHaveAttribute('open', '');
});

test('5 with the fold closed on a phone the stat tiles still end inside the first screen', async ({ page }) => {
  const width = page.viewportSize()?.width ?? 1280;
  test.skip(width >= 640, 'a phone-only bound');
  await open(page);
  const tiles = (await page.getByTestId('stat-tiles').boundingBox())!;
  const screen = page.viewportSize()?.height ?? 844;
  expect(tiles.y + tiles.height, `the tile row ends inside ${screen}`).toBeLessThanOrEqual(screen);
});
