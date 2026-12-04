import { expect, test } from '@playwright/test';

import { clearPagesDir, clearStateDir, writePagesFile } from './state-fixture';

/**
 * Card agentic-os-polish-1: ten faults of the home and the Progress page at desktop and phone width (seat ruling 2026-12-02).
 *
 * It runs in both Playwright projects (desktop and the 390 x 844 phone). One row group per fault; each row was RED on the
 * commit before its fix. The page only reads: a click here is no approval.
 *
 * Ways the page can fail (one test each, numbered by the fault):
 *   1 the home shows two lists of what waits for Dave (Ready for Dave and Waiting for you), each with its own heading
 *   2 the phone nav wraps to several rows (ten tabs), so the first screen holds the nav and little else; the tabs must sit in ONE row
 *     (a phone-only fault: the desktop project passes this row before and after the fix)
 *   3 the four stat tiles are big on a phone: each tile is over 90 px tall or the block is over 180 px, and the first screen goes to numbers
 *     (a phone-only fault; the extra lines of a tile stay in the page for desktop and for the text reads)
 *   4 The day says "not checked: the source could not be read" once per reader (three times) when its input is missing; it must say it ONCE
 *   6 Data sources lists the five reader rows again under the App health strip, which shows them already; those rows must be folded (still in the page)
 *   7 the accounting block (seven bucket tiles and a long Reconciled paragraph) is a tall block; it must be one compact line of chips, with the
 *     long text folded (still in the page), and the words smoke.spec.ts reads (Attributed, Unaccounted, Duplicates, No project, Reconciled.) still visible
 *   8 the desktop right column draws an empty panel as a big dashed box (the session placeholder, the PR panel with no PR); an empty panel
 *     must be one quiet line (no dashed box, at most 40 px). Desktop only: the placeholder is hidden on a phone
 *   10 the phone home is a long page; measured first, then a bound
 *   5 the health strip shows the AGE of a reader that failed or is degraded ("stale, 57 min"); it must show the REASON ("missing") and no age
 */

const DAY = '2026-12-02';
const FACTS = {
  day: { date: DAY, why: 'today' },
  asof: { iso: '2026-12-02T01:51:18.217Z', chicago: '2026-12-01 19:51', tz: 'America/Chicago' },
  board: { asks: { count: 1, rows: [{ id: 'e2e-polish-card', title: 'A lane ask of the polish fixture', band: 'P1', age_days: 2 }] } },
  sources: [{ name: 'lane-export', ok: true, read_at: '2026-12-02T01:30:02.241Z' }],
};

test.beforeEach(() => {
  clearStateDir();
  clearPagesDir();
  writePagesFile('facts', FACTS);
  writePagesFile('today-notes', { day: DAY, open_taps: [], asks: {} });
  writePagesFile('criteria', { decisions: [] });
});
test.afterEach(() => {
  clearStateDir();
  clearPagesDir();
});

test('1 one waiting list: the session asks sit inside the Waiting for you box, under one heading', async ({ page }) => {
  await page.goto('/');
  const home = page.getByTestId('waiting-home');
  await expect(home).toBeVisible();
  // The session-ask strip keeps its testid and its text, but it is a part of the one box.
  await expect(home.getByTestId('ready-for-dave')).toHaveCount(1);
  // One top heading for the whole list: neither "Ready for Dave" nor "Waiting for you" appears twice as a box title.
  await expect(page.getByRole('heading', { level: 2, name: /^(Waiting for you|Ready for Dave)/ })).toHaveCount(1);
});

test('2 the nav tabs sit in one row, and the page does not scroll sideways', async ({ page }) => {
  await page.goto('/');
  // Card agentic-os-header: the three unbuilt tabs sit in the closed Soon menu, so the row holds the seven live ones; all ten stay in the page.
  await expect(page.getByTestId('nav-tab')).toHaveCount(10);
  const tabs = page.locator('[data-testid="nav-tab"]:visible');
  await expect(tabs).toHaveCount(7);
  const tops = await tabs.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
  expect(new Set(tops).size, `tab tops ${JSON.stringify(tops)}`).toBe(1);
  // The row may scroll inside the nav, never the page.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

test('2b the page does not scroll sideways at a tablet width (700 px)', async ({ page }) => {
  // Critic finding on head 60992ac3: from 640 px up the nav had no shrink, so ten tabs pushed the page wider than the screen.
  await page.setViewportSize({ width: 700, height: 900 });
  await page.goto('/');
  await expect(page.getByTestId('nav-tab')).toHaveCount(10);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, 'the page is wider than a 700 px screen').toBeLessThanOrEqual(0);
});

test('3 the stat tiles are compact on a phone: each tile at most 90 px, the block at most 180 px', async ({ page }) => {
  await page.goto('/');
  const block = page.getByTestId('stat-tiles');
  await expect(block).toBeVisible();
  const width = page.viewportSize()?.width ?? 1280;
  test.skip(width >= 640, 'a phone-only fault: tiles on a wide screen keep their lines');
  const visible = page.locator('[data-testid="stat-tile"]:visible');
  await expect(visible).toHaveCount(4);
  const heights = await visible.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().height)));
  expect(Math.max(...heights), `tile heights ${JSON.stringify(heights)}`).toBeLessThanOrEqual(90);
  const total = (await block.boundingBox())!.height;
  expect(total, 'the block height').toBeLessThanOrEqual(180);
});

test('5 a reader that did not answer shows its reason, not an age', async ({ page }) => {
  await page.goto('/');
  // The scratch run has no open-PR feed, so the stalls reader fails with the reason "missing" (readers.ts).
  const reader = page.getByTestId('health-reader-stalls');
  await expect(reader).toHaveAttribute('data-stale', 'true');
  await expect(reader).toContainText('missing');
  await expect(reader).not.toContainText(/\d+ min/);
  await expect(reader).toHaveAttribute('data-status', /error|degraded/);
});

test('4 The day says "could not be read" once when no input was read, and every reader still says "not checked"', async ({ page }) => {
  clearPagesDir(); // no facts file: the three readers are unchecked
  await page.goto('/');
  const day = page.getByTestId('day-readers');
  await expect(day).toBeVisible();
  const text = (await day.innerText()).replace(/\s+/g, ' ');
  expect((text.match(/could not be read/g) ?? []).length, text).toBe(1);
  for (const id of ['day-lands', 'day-sessions']) await expect(page.getByTestId(id)).toContainText('not checked');
});

test('6 Data sources keeps its own rows open and folds the reader rows the health strip already shows', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('health-reader-stalls')).toBeVisible();
  for (const id of ['database', 'state-files', 'lane-registry']) await expect(page.getByTestId(`source-${id}`)).toBeVisible();
  // The reader row is in the page (text reads) but folded.
  await expect(page.getByTestId('source-stalls')).toHaveCount(1);
  await expect(page.getByTestId('source-stalls')).toBeHidden();
  await page.getByTestId('source-readers-fold').locator('summary').click();
  await expect(page.getByTestId('source-stalls')).toBeVisible();
});

test('7 the accounting block is compact: chips in a short block, the long text folded', async ({ page }) => {
  await page.goto('/');
  for (const label of ['Attributed', 'Unaccounted', 'Duplicates', 'No project']) {
    await expect(page.getByText(label, { exact: true })).toBeVisible();
  }
  await expect(page.getByText('Reconciled.')).toBeVisible();
  const block = page.getByText('Attributed', { exact: true }).locator('xpath=ancestor::section[1]');
  const height = (await block.boundingBox())!.height;
  expect(height, 'accounting block height').toBeLessThanOrEqual(130);
  const long = page.getByText(/hand-authored alias mapping/);
  await expect(long).toHaveCount(1);
  await expect(long).toBeHidden();
});

test('8 empty panels of the right column are one quiet line, not a dashed box', async ({ page }) => {
  const width = page.viewportSize()?.width ?? 1280;
  test.skip(width < 1024, 'the right column sits beside the left one from 1024 px');
  await page.goto('/');
  const empties = [
    page.getByText('Select a session to see its goal, plan and asks.'),
    page.getByTestId('pr-panel-empty'),
  ];
  for (const empty of empties) {
    await expect(empty).toBeVisible();
    const look = await empty.evaluate((el) => ({ border: getComputedStyle(el).borderTopStyle, height: Math.round(el.getBoundingClientRect().height) }));
    expect(look.border, 'an empty panel draws no dashed box').not.toBe('dashed');
    expect(look.height, 'an empty panel is at most 40 px tall').toBeLessThanOrEqual(40);
  }
});

test('10 the first phone screen holds the waiting box, the stat tiles and the start of the health strip', async ({ page }) => {
  const width = page.viewportSize()?.width ?? 1280;
  test.skip(width >= 640, 'a phone-only fault');
  await page.goto('/');
  await expect(page.getByTestId('health-strip')).toBeVisible();
  const screen = page.viewportSize()?.height ?? 844;
  const top = async (id: string) => Math.round((await page.getByTestId(id).boundingBox())!.y);
  const tops = { waiting: await top('waiting-home'), tiles: await top('stat-tiles'), coord: await top('ready-coord'), health: await top('health-strip') };
  expect(tops.waiting, JSON.stringify(tops)).toBeLessThan(screen);
  expect(tops.tiles, JSON.stringify(tops)).toBeLessThan(screen);
  // The strip starts at least one header line above the fold, so the first screen shows it.
  expect(tops.health, JSON.stringify(tops)).toBeLessThanOrEqual(screen - 40);
  // The lane-board section follows the strip (order-3), so it never pushes the strip down.
  expect(tops.coord, JSON.stringify(tops)).toBeGreaterThan(tops.health);
});
