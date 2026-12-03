import { expect, test } from '@playwright/test';

import { clearPagesDir, clearStateDir, writePagesFile } from './state-fixture';

/**
 * Card agentic-os-header (card 1 of the nine, design round 2, Dave's taps 2026-12-03): the top bar.
 *
 * It runs in both Playwright projects (desktop and the 390 x 844 phone). The page only reads: a click here is no approval.
 *
 * Ways the page can fail (one test each):
 *   1 the bar scrolls away with the page, so the tabs and the data age are out of reach on a long page
 *   2 the three unbuilt tabs (Workflows, Notes, Swarm) still take a slot in the row; they must sit in one "Soon" menu
 *     (they stay real disabled buttons with their NEXT or LATER tag, in the page, so nothing is lost)
 *   3 the phone data age is a thin text line, not a tap target: the "updated Ns ago" button must be visible, in the bar, and 44 px tall
 *   4 the bar makes the page scroll sideways at 390 px
 *   5 the sticky bar covers the heading it scrolls to (a focus or hash jump hides its target under the bar)
 */

const DAY = '2026-12-02';
const FACTS = {
  day: { date: DAY, why: 'today' },
  asof: { iso: '2026-12-02T01:51:18.217Z', chicago: '2026-12-01 19:51', tz: 'America/Chicago' },
  board: { asks: { count: 1, rows: [{ id: 'e2e-header-card', title: 'A lane ask of the header fixture', band: 'P1', age_days: 2 }] } },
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

test('1 the top bar stays at the top of the screen after a long scroll', async ({ page }) => {
  await page.goto('/');
  const bar = page.getByTestId('top-bar');
  await expect(bar).toBeVisible();
  const pageHeight = await page.evaluate(() => document.documentElement.scrollHeight);
  const screen = page.viewportSize()?.height ?? 900;
  test.skip(pageHeight < screen + 300, 'the page is too short to scroll');
  await page.evaluate(() => window.scrollTo(0, 400));
  const top = await bar.evaluate((el) => Math.round(el.getBoundingClientRect().top));
  expect(top, 'the bar top after a scroll of 400 px').toBe(0);
  await expect(bar).toBeInViewport();
});

test('2 Workflows, Notes and Swarm sit in one Soon menu; the live tabs stay in the row', async ({ page }) => {
  await page.goto('/');
  const soon = page.getByTestId('nav-soon');
  await expect(soon).toHaveCount(1);
  // The three unbuilt tabs are still in the page as real disabled buttons with their tag.
  for (const [tab, tag] of [['workflows', 'NEXT'], ['notes', 'NEXT'], ['swarm', 'LATER']] as const) {
    const button = soon.locator(`[data-testid="nav-tab"][data-tab="${tab}"]`);
    await expect(button).toHaveCount(1);
    await expect(button).toBeDisabled();
    await expect(button.getByTestId('nav-tab-tag')).toHaveText(tag);
  }
  // The row outside the menu holds the seven live tabs, in the mockup order.
  const live = page.locator('[data-testid="nav-tabs"] > [data-testid="nav-tab"]');
  expect(await live.evaluateAll((els) => els.map((el) => el.getAttribute('data-tab')))).toEqual([
    'overview', 'board', 'work', 'sessions', 'seat', 'flow', 'spend',
  ]);
  // The menu opens by its summary and the three show; closed, none takes room.
  await expect(soon).not.toHaveJSProperty('open', true);
  await soon.locator('summary').click();
  await expect(soon.locator('[data-testid="nav-tab"]:visible')).toHaveCount(3);
});

test('3 the data age is a visible button in the bar, at least 44 px tall on a phone', async ({ page }) => {
  await page.goto('/');
  const bar = page.getByTestId('top-bar');
  const refresh = bar.getByRole('button', { name: /updated \d+s ago|^live$/ });
  await expect(refresh).toBeVisible();
  const width = page.viewportSize()?.width ?? 1280;
  test.skip(width >= 640, 'the 44 px tap target is a phone rule; desktop controls are 36 to 42 px (Dave, 2026-12-03)');
  const box = (await refresh.boundingBox())!;
  expect(box.height, 'the refresh button height').toBeGreaterThanOrEqual(44);
  const barBox = (await bar.boundingBox())!;
  expect(box.y + box.height, 'the button sits inside the bar').toBeLessThanOrEqual(barBox.y + barBox.height + 1);
});

test('4 the bar does not make the page scroll sideways at 390 px', async ({ page }) => {
  await page.goto('/');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

test('6 on a phone the bar is two lines at most (100 px), and the Soon menu is not clipped on desktop', async ({ page }) => {
  await page.goto('/');
  const width = page.viewportSize()?.width ?? 1280;
  const bar = (await page.getByTestId('top-bar').boundingBox())!;
  if (width < 640) {
    expect(bar.height, 'the phone bar height (first measure: about 108 px, three lines)').toBeLessThanOrEqual(100);
    return;
  }
  test.skip(width < 1024, 'below 1024 px the menu opens inline in the scrolling row');
  await page.getByTestId('nav-soon').locator('summary').click();
  const items = page.getByTestId('nav-soon').locator('[data-testid="nav-tab"]:visible');
  await expect(items).toHaveCount(3);
  for (const box of await items.evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right }; }))) {
    expect(box.right, 'a menu item must stay inside the screen').toBeLessThanOrEqual(width);
    expect(box.left).toBeGreaterThanOrEqual(0);
  }
  const hit = await items.first().evaluate((el) => { const r = el.getBoundingClientRect(); const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return el === top || el.contains(top); });
  expect(hit, 'the first menu item must be the top element at its centre, not covered by the Progress link').toBe(true);
});

test('5 a heading reached by focus is not hidden under the bar', async ({ page }) => {
  await page.goto('/');
  const barBottom = await page.getByTestId('top-bar').evaluate((el) => Math.round(el.getBoundingClientRect().bottom));
  const padding = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0);
  expect(padding, 'scroll-padding-top must clear the bar').toBeGreaterThanOrEqual(barBottom);
});
