import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { clearStateDir, secondsAgo, writeState } from './state-fixture';

/**
 * Card agentic-os-app-health: the health strip on the home. App process, auto-start word, each reader's last refresh with a stale mark.
 *
 * It runs in both Playwright projects (desktop and the 390 x 844 phone). The server reads state files from the E2E state folder
 * (AGENTIC_OS_STATE_DIR); the auto-start word comes from AGENTIC_OS_AUTOSTART_WORD (playwright.config.ts), so no row spawns schtasks.
 * DONE WHEN (card): a stopped reader shows stale within one refresh, at both widths. The "stopped reader" here is the open-question
 * reader: its data time is the newest write of any session state file, so old files mean the writer stopped.
 *
 * Ways the page can fail (one test each):
 *   1 the strip is missing, or sits above Waiting for you (it must not push the waiting list off the first screen), or shows no app word and no auto-start word
 *   2 a stopped reader (old state files) shows fresh
 *   3 a live reader (new state file) shows stale
 *   4 the summary word does not follow the readers
 *   5 the page scrolls sideways
 */

test.beforeEach(() => clearStateDir());
test.afterEach(() => clearStateDir());

test('1 the strip sits below Waiting for you with the app word and the auto-start word', async ({ page }, testInfo) => {
  writeState('11111111-aaaa-4aaa-8aaa-111111111111', { at: secondsAgo(30) });
  await page.goto('/');
  const strip = page.getByTestId('health-strip');
  await expect(strip).toBeVisible();
  await expect(page.getByTestId('health-app')).toContainText(/App up/);
  await expect(page.getByTestId('health-autostart')).toHaveText('Auto-start: not set');
  const [s, w] = [await strip.boundingBox(), await page.getByTestId('waiting-home').boundingBox()];
  expect(s!.y).toBeGreaterThanOrEqual(w!.y + w!.height - 1);
  const shots = process.env.AGENTIC_OS_SHOT_DIR;
  if (shots) {
    mkdirSync(shots, { recursive: true });
    writeFileSync(join(shots, `health-strip-${testInfo.project.name}.png`), await page.screenshot({ fullPage: true }));
  }
});

test('2 a stopped reader (state files 40 minutes old) shows stale with its age', async ({ page }) => {
  writeState('22222222-aaaa-4aaa-8aaa-222222222222', { at: secondsAgo(40 * 60) });
  await page.goto('/');
  const reader = page.getByTestId('health-reader-open-question');
  await expect(reader).toHaveAttribute('data-stale', 'true');
  await expect(reader).toContainText('stale');
  await expect(reader).toContainText(/\b4\d min/);
  await expect(page.getByTestId('health-summary')).toContainText(/\d+ stale/);
});

test('3 a live reader (state file 30 seconds old) shows fresh', async ({ page }) => {
  writeState('33333333-aaaa-4aaa-8aaa-333333333333', { at: secondsAgo(30) });
  await page.goto('/');
  const reader = page.getByTestId('health-reader-open-question');
  await expect(reader).toHaveAttribute('data-stale', 'false');
  await expect(reader).toContainText('fresh');
});

test('4 the stale mark follows the data: old files, then a new write, within one refresh', async ({ page }) => {
  const id = '44444444-aaaa-4aaa-8aaa-444444444444';
  writeState(id, { at: secondsAgo(40 * 60) });
  await page.goto('/');
  const reader = page.getByTestId('health-reader-open-question');
  await expect(reader).toHaveAttribute('data-stale', 'true');
  writeState(id, { at: secondsAgo(5) });
  await page.reload();
  await expect(reader).toHaveAttribute('data-stale', 'false');
});

test('5 the page does not scroll sideways', async ({ page }) => {
  writeState('55555555-aaaa-4aaa-8aaa-555555555555', { at: secondsAgo(40 * 60) });
  await page.goto('/');
  await expect(page.getByTestId('health-strip')).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
