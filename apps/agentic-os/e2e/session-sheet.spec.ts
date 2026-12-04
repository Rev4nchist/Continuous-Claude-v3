import { expect, test } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { clearPagesDir, writePagesFile } from './state-fixture';

/**
 * Card agentic-os-session-sheet (card 6 of the nine, design round 2, Dave's tap 2026-12-03 answer 2): on a phone the session detail opens as a
 * bottom sheet, not as a block above "Waiting for you". On a desktop it stays where it is (the right column).
 * The page only reads: opening or closing the sheet changes the view, never an answer.
 *
 * The scratch database has no live session, so the spec opens `/?session=<uuid>`. The panel then shows "Session not available" or "Loading
 * session": the sheet is the frame around whatever panel shows, so its geometry is testable without a live row.
 *
 * Ways the page can fail (one test each):
 *   1 phone: the panel is not a sheet pinned to the bottom edge, or it covers more than 85 percent of the screen
 *   2 phone: no backdrop, or a tap on the backdrop does not close the sheet
 *   3 phone: Esc does not close the sheet
 *   4 phone: the close button is smaller than the 44 px touch target
 *   5 phone: the page behind the sheet can scroll while it is open (no scroll lock)
 *   6 desktop: the panel is a fixed sheet, or a backdrop shows
 */

const DAY = '2026-12-02';
const SESSION = '3f2a9c1e-5b7d-4e86-9a10-c4d2e8b6f7a1';
const FACTS = {
  day: { date: DAY, why: 'today' },
  asof: { iso: '2026-12-02T01:51:18.217Z', chicago: '2026-12-01 19:51', tz: 'America/Chicago' },
  board: { asks: { count: 1, rows: [{ id: 'e2e-sheet-0', title: 'Sheet ask', band: 'P1', age_days: 2 }] } },
  sources: [{ name: 'lane-export', ok: true, read_at: '2026-12-02T01:30:02.241Z' }],
};

const isPhone = (page: import('@playwright/test').Page) => (page.viewportSize()?.width ?? 1280) < 640;
const open = async (page: import('@playwright/test').Page) => {
  await page.goto(`/?session=${SESSION}`);
  await expect(page.getByTestId('waiting-home')).toHaveAttribute('data-hydrated', 'true');
};
/** With E2E_SHOT_DIR set, a row saves its page as a picture there (the evidence folder); a plain run saves nothing. */
const shot = async (page: import('@playwright/test').Page, name: string, project: string) => {
  const dir = process.env.E2E_SHOT_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: join(dir, `${name}-${project}.png`) });
};
const sheet = (page: import('@playwright/test').Page) => page.getByTestId('session-sheet');

test.beforeEach(() => {
  clearPagesDir();
  writePagesFile('facts', FACTS);
  writePagesFile('today-notes', { day: DAY, open_taps: [], asks: {} });
  writePagesFile('criteria', { decisions: [] });
});
test.afterEach(() => clearPagesDir());

test('1 phone: the session panel is a sheet pinned to the bottom edge, at most 85 percent of the screen', async ({ page }, testInfo) => {
  test.skip(!isPhone(page), 'phone only');
  await open(page);
  await expect(sheet(page)).toBeVisible();
  await shot(page, 'card6-sheet-open', testInfo.project.name);
  const box = (await sheet(page).boundingBox())!;
  const screen = page.viewportSize()!.height;
  expect(box.y + box.height, `sheet bottom ${Math.round(box.y + box.height)} equals the screen bottom ${screen}`).toBeGreaterThanOrEqual(screen - 1);
  expect(box.height, `sheet height ${Math.round(box.height)} is at most 85 percent of ${screen}`).toBeLessThanOrEqual(screen * 0.85 + 1);
  expect(await sheet(page).evaluate((el) => getComputedStyle(el).position)).toBe('fixed');
});

test('2 phone: a backdrop shows, and a tap on it closes the sheet', async ({ page }) => {
  test.skip(!isPhone(page), 'phone only');
  await open(page);
  const backdrop = page.getByTestId('session-sheet-backdrop');
  await expect(backdrop).toBeVisible();
  await backdrop.click({ position: { x: 10, y: 10 } });
  await expect(sheet(page)).toHaveCount(0);
  expect(new URL(page.url()).searchParams.get('session'), 'the address no longer names the session').toBeNull();
});

test('3 phone: Esc closes the sheet', async ({ page }) => {
  test.skip(!isPhone(page), 'phone only');
  await open(page);
  await expect(sheet(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);
});

test('4 phone: the close button is at least 44 px tall', async ({ page }) => {
  test.skip(!isPhone(page), 'phone only');
  await open(page);
  const close = sheet(page).getByRole('button', { name: 'Close' });
  await expect(close).toBeVisible();
  const box = (await close.boundingBox())!;
  expect(box.height, `close button height ${Math.round(box.height)} >= 44`).toBeGreaterThanOrEqual(44);
});

test('5 phone: the page behind an open sheet does not scroll', async ({ page }) => {
  test.skip(!isPhone(page), 'phone only');
  await open(page);
  await expect(sheet(page)).toBeVisible();
  const overflow = await page.evaluate(() => getComputedStyle(document.body).overflow);
  expect(overflow, 'body overflow while the sheet is open').toBe('hidden');
  await sheet(page).getByRole('button', { name: 'Close' }).click();
  expect(await page.evaluate(() => getComputedStyle(document.body).overflow), 'body overflow after close').not.toBe('hidden');
});

test('6 desktop: the panel is not a fixed sheet and no backdrop shows', async ({ page }, testInfo) => {
  test.skip(isPhone(page), 'desktop only');
  await open(page);
  await expect(sheet(page)).toBeVisible();
  await shot(page, 'card6-inline', testInfo.project.name);
  expect(await sheet(page).evaluate((el) => getComputedStyle(el).position)).not.toBe('fixed');
  await expect(page.getByTestId('session-sheet-backdrop')).toBeHidden();
});
