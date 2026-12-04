import { expect, test } from '@playwright/test';

import { clearPagesDir, writePagesFile } from './state-fixture';

/**
 * Card agentic-os-card-row (card 3 of the nine, design round 2, Dave's taps 2026-12-03): the Waiting for you box shows ONE ranked list.
 * The first four asks are cards, the rest sit in one closed fold as rows. Every item carries a band chip and an age chip with heat ticks.
 * The order is rankWaiting (card 2): band, then oldest first. The page only reads: a click here is no approval.
 *
 * It runs in both Playwright projects (desktop and the 390 x 844 phone). Inputs are the E2E pages folder: facts.json, today-notes.json and
 * criteria.json (AGENTIC_OS_PAGES_DIR).
 *
 * The card count follows the screen (mock D): 4 cards from 1100 px, 2 from 768 px, 1 below that. The rest sit in the one fold.
 *
 * Ways the page can fail (one test each):
 *   1 the page lists the groups one after the other instead of one ranked list (band, then age)
 *   2 the wrong number of cards shows for the screen width, or the rest are not in one closed fold, or an item shows twice
 *   3 the age chip has no heat: no tick under 7 days, one from 7, two from 14
 *   4 the band chip is missing, or an ask with no band says nothing about where it comes from (open tap, decision, no band)
 *   5 a group is not a count chip, or a group that was not read shows a count (it must say "not checked")
 *   6 with every group read and nothing waiting the box says nothing, or says "not checked"
 *   7 on a phone the box with ten items is taller than one screen
 *   8 on a phone with twelve asks the stat tiles are pushed below the first screen (fleet-layout.spec.ts:385-392 pins the tile row inside it)
 *   9 before the page hydrates (the server markup) a phone shows four cards for a moment, then jumps to one
 */

/** Cards drawn at a width: mock D's cardsN(). */
const cardsFor = (width: number) => (width >= 1100 ? 4 : width >= 768 ? 2 : 1);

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
const NOTES = {
  day: DAY,
  open_taps: [{ text: 'Land PR 999 after CI and the seat word.', recommendation: 'Land it when the builder asks.' }],
  asks: { 'e2e-old-card': 'Park it for one more week.' },
};
const CRITERIA = {
  decisions: [
    { id: 'e2e-dec-1', area: 'review', q: 'Add the engine gate to READY?', r: 'Yes, flip card P2.' },
  ],
};
const MANY = Array.from({ length: 8 }, (_, i) => ({ id: `e2e-many-${i}`, title: `Ask number ${i}`, band: 'P2', age_days: 20 - i }));

test.beforeEach(() => {
  clearPagesDir();
  writePagesFile('facts', FACTS);
  writePagesFile('today-notes', NOTES);
  writePagesFile('criteria', CRITERIA);
});
test.afterEach(() => clearPagesDir());

test('1 one ranked list: band first, then the oldest ask, no-band last in group order', async ({ page }) => {
  await page.goto('/');
  const items = page.getByTestId('waiting-home').getByTestId('waiting-item');
  await expect(items).toHaveCount(5);
  const texts = await items.evaluateAll((els) => els.map((el) => el.textContent ?? ''));
  const order = ['e2e-new-card', 'e2e-old-card', 'e2e-mid-card', 'Land PR 999', 'Add the engine gate'];
  order.forEach((needle, i) => expect(texts[i], `item ${i + 1} should hold "${needle}"`).toContain(needle));
});

test('2 the cards follow the screen width, then one closed fold with the rest as rows', async ({ page }) => {
  writePagesFile('facts', { ...FACTS, board: { asks: { count: 8, rows: MANY } } });
  await page.goto('/');
  const home = page.getByTestId('waiting-home');
  await expect(home.getByTestId('waiting-item')).toHaveCount(10);
  const cards = cardsFor(page.viewportSize()?.width ?? 1280);
  await expect(home.locator('[data-testid="waiting-item"][data-card]')).toHaveCount(cards);
  await expect(home.locator('[data-testid="waiting-item"][data-row]')).toHaveCount(10 - cards);
  const more = home.getByTestId('waiting-more');
  await expect(more).toHaveCount(1);
  expect(await more.evaluate((el) => (el as HTMLDetailsElement).open)).toBe(false);
  // the rows are inside the fold, the cards are not
  await expect(more.locator('[data-testid="waiting-item"][data-row]')).toHaveCount(10 - cards);
  await expect(more).toContainText(`${10 - cards} more`);
  await expect(more.locator('[data-testid="waiting-item"][data-card]')).toHaveCount(0);
});

test('3 the age chip has heat: none under 7 days, one tick from 7, two from 14', async ({ page }) => {
  await page.goto('/');
  const heat = async (id: string) =>
    page.locator('[data-testid="waiting-item"]', { hasText: id }).getByTestId('waiting-age').getAttribute('data-heat');
  expect(await heat('e2e-new-card')).toBe('0');
  expect(await heat('e2e-mid-card')).toBe('1');
  expect(await heat('e2e-old-card')).toBe('2');
  await expect(page.locator('[data-testid="waiting-item"]', { hasText: 'e2e-old-card' }).getByTestId('waiting-age')).toContainText('29 d');
});

test('4 every item says where it ranks: the band, or what kind of ask it is', async ({ page }) => {
  await page.goto('/');
  const band = (needle: string) =>
    page.locator('[data-testid="waiting-item"]', { hasText: needle }).getByTestId('waiting-band');
  await expect(band('e2e-new-card')).toHaveText('P1');
  await expect(band('e2e-old-card')).toHaveText('P2');
  await expect(band('e2e-mid-card')).toHaveText('no band');
  await expect(band('Land PR 999')).toHaveText('open tap');
  await expect(band('Add the engine gate')).toHaveText('decision');
});

test('5 each group is a count chip; a group that was not read says "not checked" and has no count', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('waiting-group')).toHaveCount(3);
  const chip = (g: string) => page.locator(`[data-testid="waiting-group"][data-group="${g}"]`);
  await expect(chip('lane-asks').getByTestId('waiting-group-count')).toHaveText('3');
  await expect(chip('open-taps').getByTestId('waiting-group-count')).toHaveText('1');
  await expect(chip('finish-decisions').getByTestId('waiting-group-count')).toHaveText('1');
  clearPagesDir();
  writePagesFile('today-notes', NOTES);
  await page.reload();
  await expect(chip('lane-asks')).toHaveAttribute('data-checked', 'false');
  await expect(chip('lane-asks')).toContainText('not checked');
  await expect(chip('lane-asks').getByTestId('waiting-group-count')).toHaveCount(0);
});

test('6 every group read and nothing waiting: the box says "none waiting", not "not checked"', async ({ page }) => {
  clearPagesDir();
  writePagesFile('facts', { ...FACTS, board: { asks: { count: 0, rows: [] } } });
  writePagesFile('today-notes', { day: DAY, open_taps: [], asks: {} });
  writePagesFile('criteria', { decisions: [] });
  await page.goto('/');
  const home = page.getByTestId('waiting-home');
  await expect(home.getByTestId('waiting-item')).toHaveCount(0);
  await expect(home.getByTestId('waiting-empty')).toContainText('none waiting');
  await expect(home).not.toContainText('not checked');
});

test('7 on a phone the box with ten items is not taller than one screen (first measure, then a bound)', async ({ page }) => {
  const width = page.viewportSize()?.width ?? 1280;
  test.skip(width >= 640, 'a phone-only bound');
  writePagesFile('facts', { ...FACTS, board: { asks: { count: 8, rows: MANY } } });
  await page.goto('/');
  const box = (await page.getByTestId('waiting-home').boundingBox())!;
  const screen = page.viewportSize()?.height ?? 844;
  expect(box.height, `the box height with ten items (screen ${screen})`).toBeLessThanOrEqual(screen);
});

test('8 on a phone with twelve asks the stat tiles still end inside the first screen', async ({ page }) => {
  const width = page.viewportSize()?.width ?? 1280;
  test.skip(width >= 640, 'a phone-only bound (first measure with four cards: the tile row started at 854 px of 844)');
  const rows = Array.from({ length: 12 }, (_, i) => ({
    id: `lane-${i}`, title: `Ask number ${i} about a question that wraps onto a second line on a phone`, band: i < 3 ? 'P0' : 'P1', age_days: 20 - i,
  }));
  writePagesFile('facts', { ...FACTS, board: { asks: { count: rows.length, rows } } });
  await page.goto('/');
  // Wait for the settled page: after hydration a phone draws one card (the first run of this row measured too early and flaked).
  await expect(page.locator('[data-testid="waiting-item"][data-card]')).toHaveCount(1);
  const tiles = (await page.getByTestId('stat-tiles').boundingBox())!;
  const screen = page.viewportSize()?.height ?? 844;
  expect(tiles.y + tiles.height, `the tile row (top ${Math.round(tiles.y)}, height ${Math.round(tiles.height)}) ends inside ${screen}`).toBeLessThanOrEqual(screen);
});

test('9 the server markup alone already shows the right number of cards (no flash before hydration)', async ({ browser, page }, info) => {
  const width = page.viewportSize()?.width ?? 1280;
  const height = page.viewportSize()?.height ?? 844;
  writePagesFile('facts', { ...FACTS, board: { asks: { count: 8, rows: MANY } } });
  // No script runs in this context, so the page stays as the server drew it.
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width, height }, baseURL: info.project.use.baseURL });
  const plain = await context.newPage();
  await plain.goto('/');
  await expect(plain.locator('[data-testid="waiting-item"][data-card]:visible')).toHaveCount(cardsFor(width));
  await context.close();
});
