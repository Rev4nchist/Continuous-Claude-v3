import { expect, test } from '@playwright/test';

import { clearPagesDir, writePagesFile } from './state-fixture';

/**
 * Card agentic-os-band-digest (card 4 of the nine, design round 2, Dave's taps 2026-12-03): the Waiting for you box gets a band digest.
 * Four cells (P0, P1, P2, No band) with a count and the oldest age each. A cell filters the ranked list by band. The keys 1 to 4 do the
 * same, but only while focus is inside the Ready box. The card also carries the hydration fix of PR 936: if the page never hydrates,
 * every ask is still reachable (server-drawn fallback rows for the cards that CSS hides on a narrow screen).
 * The page only reads: a click on a cell changes the view, never an answer.
 *
 * It runs in both Playwright projects (desktop and the 390 x 844 phone). Inputs are the E2E pages folder (AGENTIC_OS_PAGES_DIR).
 *
 * Ways the page can fail (one test each):
 *   1 a band cell is missing, or its count or oldest age is wrong
 *   2 the lane-ask group was not read and a band cell shows "0" (it must say "not checked")
 *   3 a click on a cell does not filter the list to that band, or a second click does not clear it
 *   4 a filter that matches nothing says "none waiting" instead of naming the band
 *   5 a key 1 to 4 filters while focus is outside the Ready box, or does not filter while focus is inside it
 *   6 the hydration fallback: with scripts off, an ask hidden as a card on a narrow screen is not reachable in the fold
 *   7 a cell is smaller than the touch target (phone 44 px, desktop floor 24 px)
 */

const DAY = '2026-12-02';
const FACTS = {
  day: { date: DAY, why: 'today' },
  asof: { iso: '2026-12-02T01:51:18.217Z', chicago: '2026-12-01 19:51', tz: 'America/Chicago' },
  board: {
    asks: {
      count: 6,
      rows: [
        { id: 'e2e-p0-a', title: 'P0 ask, older', band: 'P0', age_days: 9 },
        { id: 'e2e-p0-b', title: 'P0 ask, newer', band: 'P0', age_days: 2 },
        { id: 'e2e-p1-a', title: 'P1 ask', band: 'P1', age_days: 15 },
        { id: 'e2e-p2-a', title: 'P2 ask', band: 'P2', age_days: 4 },
        { id: 'e2e-nb-a', title: 'No band ask', band: null, age_days: 6 },
        { id: 'e2e-nb-b', title: 'No band ask without age', band: null, age_days: null },
      ],
    },
  },
  sources: [{ name: 'lane-export', ok: true, read_at: '2026-12-02T01:30:02.241Z' }],
};
const NOTES = { day: DAY, open_taps: [], asks: {} };
const CRITERIA = { decisions: [] };

const cell = (page: import('@playwright/test').Page, band: string) =>
  page.locator(`[data-testid="band-cell"][data-cell="${band}"]`);
const shown = (page: import('@playwright/test').Page) => page.getByTestId('waiting-home').getByTestId('waiting-item');

/** Wait until the page has hydrated (data-hydrated): before that a click does nothing and the fallback rows still add to the item count. */
const open = async (page: import('@playwright/test').Page) => {
  await page.goto('/');
  await expect(page.getByTestId('waiting-home')).toHaveAttribute('data-hydrated', 'true');
};

test.beforeEach(() => {
  clearPagesDir();
  writePagesFile('facts', FACTS);
  writePagesFile('today-notes', NOTES);
  writePagesFile('criteria', CRITERIA);
});
test.afterEach(() => clearPagesDir());

test('1 four band cells with the count and the oldest age of each band', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('band-digest')).toBeVisible();
  await expect(page.getByTestId('band-cell')).toHaveCount(4);
  await expect(cell(page, 'P0')).toContainText('2');
  await expect(cell(page, 'P0')).toContainText('9 d');
  await expect(cell(page, 'P1')).toContainText('15 d');
  await expect(cell(page, 'P2')).toContainText('4 d');
  await expect(cell(page, 'NB')).toContainText('2');
});

test('2 a band cell of a group that was not read says "not checked", never 0', async ({ page }) => {
  writePagesFile('facts', { ...FACTS, board: undefined, sources: [{ name: 'lane-export', ok: false, read_at: null }] });
  await page.goto('/');
  await expect(cell(page, 'P0')).toContainText('not checked');
  await expect(cell(page, 'P0')).not.toContainText(/\b0\b/);
});

test('3 a click on a band cell filters the list to that band; a second click clears it', async ({ page }) => {
  await open(page);
  const total = await shown(page).count();
  await cell(page, 'P0').click();
  await expect(cell(page, 'P0')).toHaveAttribute('aria-pressed', 'true');
  await expect(shown(page)).toHaveCount(2);
  await cell(page, 'P0').click();
  await expect(cell(page, 'P0')).toHaveAttribute('aria-pressed', 'false');
  await expect(shown(page)).toHaveCount(total);
});

test('4 a filter with no match names the band, it does not say "none waiting"', async ({ page }) => {
  writePagesFile('facts', { ...FACTS, board: { asks: { count: 1, rows: [FACTS.board.asks.rows[2]] } } });
  await open(page);
  await cell(page, 'P0').click();
  await expect(page.getByTestId('waiting-empty')).toContainText('P0');
  await expect(page.getByTestId('waiting-empty')).not.toContainText('none waiting');
});

test('5 keys 1 to 4 filter only while focus is inside the Ready box', async ({ page }) => {
  await open(page);
  const total = await shown(page).count();
  await page.locator('body').click({ position: { x: 1, y: 1 } });
  await page.keyboard.press('1');
  await expect(shown(page)).toHaveCount(total);
  await cell(page, 'P1').focus();
  await page.keyboard.press('1');
  await expect(cell(page, 'P0')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('1');
  await expect(cell(page, 'P0')).toHaveAttribute('aria-pressed', 'false');
});

test('6 with scripts off every ask is reachable: cards plus fold rows hold all six', async ({ browser, page }, info) => {
  const width = page.viewportSize()?.width ?? 1280;
  const height = page.viewportSize()?.height ?? 844;
  // No script runs here, so the page stays as the server drew it (PR 936 CLI minor: cards 2 to 4 are hidden by CSS on a phone).
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width, height }, baseURL: info.project.use.baseURL });
  const plain = await context.newPage();
  await plain.goto('/');
  await plain.locator('[data-testid="waiting-more"] > summary').click().catch(() => undefined);
  const reachable = await plain.evaluate(() => {
    const visible = (el: Element) => {
      const s = getComputedStyle(el);
      return s.display !== 'none' && s.visibility !== 'hidden' && el.getClientRects().length > 0;
    };
    const ids = Array.from(document.querySelectorAll('[data-testid="waiting-item"], [data-testid="waiting-fallback"]'))
      .filter(visible)
      .map((el) => el.textContent ?? '');
    const more = document.querySelector('[data-testid="waiting-more"]') as HTMLDetailsElement | null;
    const rows = more ? Array.from(more.querySelectorAll('[data-testid="waiting-item"], [data-testid="waiting-fallback"]')).map((el) => el.textContent ?? '') : [];
    return [...ids, ...rows];
  });
  for (const needle of ['P0 ask, older', 'P0 ask, newer', 'P1 ask', 'P2 ask', 'No band ask', 'without age']) {
    expect(reachable.some((t) => t.includes(needle)), `"${needle}" is reachable without scripts`).toBe(true);
  }
  await context.close();
});

test('7 a band cell is at least the touch size: 44 px on a phone, 24 px floor on a desktop', async ({ page }) => {
  const width = page.viewportSize()?.width ?? 1280;
  await page.goto('/');
  const box = (await cell(page, 'P0').boundingBox())!;
  const floor = width < 640 ? 44 : 24;
  expect(box.height, `cell height ${Math.round(box.height)} >= ${floor}`).toBeGreaterThanOrEqual(floor);
});

test('8 a band whose group turns "not checked" on a refresh stops filtering (CLI minor of PR 940)', async ({ page }) => {
  await open(page);
  await cell(page, 'P0').click();
  await expect(cell(page, 'P0')).toHaveAttribute('aria-pressed', 'true');
  // The next poll (every 5 s) reads a lane export that failed: the lane asks are "not checked" and the P0 cell is disabled.
  writePagesFile('facts', { ...FACTS, board: undefined, sources: [{ name: 'lane-export', ok: false, read_at: null }] });
  await expect(cell(page, 'P0')).toBeDisabled({ timeout: 20_000 });
  await expect(cell(page, 'P0')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByTestId('waiting-empty')).not.toContainText('none in P0');
});
