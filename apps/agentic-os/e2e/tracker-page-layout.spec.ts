import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { expect, test } from '@playwright/test';

/**
 * Layout of the read-only phone page of the lane cards (card aos-tracker-b): scripts/coordination/tracker-page.mjs writes one static HTML file.
 * This spec renders it from fixture lanes (a made-up id list, never the real one) and opens it from disk. It needs no server, but it runs through
 * the scratch harness like the other browser specs (the main config starts the app). Runs in both projects: chromium (1280 px) and phone (390 px).
 * Each test names the source change that breaks it.
 */

test.skip(!Object.keys(process.env).some((k) => k.startsWith('E2E_RD_')), 'runs only through the scratch harness run-scratch.mjs (no E2E_RD_* variable is set)');

const SCRIPT = path.resolve(process.cwd(), '..', '..', 'scripts', 'coordination', 'tracker-page.mjs');
const LONG_WORD = 'x'.repeat(220);

const lanes = [
  { id: 'one-a', title: 'Short title', track: 't', state: 'active', band: 'P0' },
  { id: 'one-b', title: `A title with one very long word ${LONG_WORD}`, track: 't', state: 'ready', band: 'P1' },
  { id: 'one-c', title: 'Keeps its title', track: 't', state: 'blocked', band: 'P2' },
  { id: 'two-a', title: 'No plain line for this one', track: 't', state: 'backlog', band: null },
  { id: 'zzz-1', title: 'A lane that no rule matches, so No project', track: 'zzz', state: 'review', band: 'P2' },
  ...Array.from({ length: 14 }, (_, i) => ({ id: `one-fill-${i}`, title: `Filler lane number ${i} with a middling length title`, track: 't', state: 'ready', band: 'P2' })),
];
const store = {
  version: 1,
  lines: {
    'one-a': { hash: 'x', line: 'Shows the short title lane in a plain sentence of a few words.', at: 'x', by: 'batch' },
    'one-b': { hash: 'x', line: `The plain line also holds a long word ${LONG_WORD} to test wrapping.`, at: 'x', by: 'batch' },
    'one-c': { hash: 'x', line: null, keep: true, at: 'x', by: 'batch' },
  },
};
const rules = { projects: [{ key: 'one', name: 'Project One', idRe: '^one-' }, { key: 'two', name: 'Project Two', idRe: '^two-' }] };

let pageFile = '';

test.beforeAll(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tracker-page-spec-'));
  const files = { lanes: path.join(dir, 'lanes.json'), store: path.join(dir, 'lines.json'), rules: path.join(dir, 'rules.json'), out: path.join(dir, 'page.html') };
  fs.writeFileSync(files.lanes, JSON.stringify({ lanes }));
  fs.writeFileSync(files.store, JSON.stringify(store));
  fs.writeFileSync(files.rules, JSON.stringify(rules));
  const run = spawnSync(process.execPath, [SCRIPT, '--lanes-file', files.lanes, '--store', files.store, '--rules', files.rules, '--out', files.out], {
    encoding: 'utf8',
    env: { ...process.env, TRACKER_PAGE_TEST: '1', TRACKER_PAGE_LISTED_IDS: JSON.stringify(['9000000123']), TRACKER_PAGE_NOW: '2026-11-29T03:30:00.000Z' },
  });
  if (run.status !== 0) throw new Error(`tracker-page.mjs exited ${run.status}: ${run.stdout} ${run.stderr}`);
  pageFile = files.out;
});

// Dave's decision (2026-11-29): every fold starts closed. A closed fold hides its cards, so a check on card text opens them first (page-side only).
async function openAllFolds(page: import('@playwright/test').Page) {
  await page.evaluate(() => document.querySelectorAll('details').forEach((d) => ((d as HTMLDetailsElement).open = true)));
}

test('L1 no sideways scroll: a very long word in a title and in a line wraps', async ({ page }, testInfo) => {
  // Breaks when the body loses overflow-wrap, or a card gets a fixed width wider than the phone.
  await page.goto(`file:///${pageFile.replace(/\\/g, '/')}`);
  await openAllFolds(page);
  const widths = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth, body: document.body.scrollWidth }));
  expect(widths.scroll).toBeLessThanOrEqual(widths.inner);
  expect(widths.body).toBeLessThanOrEqual(widths.inner);
  // A fold clips what overflows it (overflow: hidden), so the page width alone cannot see a cut-off word: every card text must fit its own box.
  const clipped = await page.locator('.card h3, .card .line').evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth + 1).length);
  expect(clipped).toBe(0);
  await page.screenshot({ path: testInfo.outputPath(`tracker-page-${testInfo.project.name}.png`), fullPage: true });
});

test('L2 the Draft label, the as-of time and the project folds are on the page', async ({ page }) => {
  // Breaks when the draft badge, the time or a project heading is dropped or hidden.
  await page.goto(`file:///${pageFile.replace(/\\/g, '/')}`);
  await expect(page.getByText('Draft', { exact: true })).toBeVisible();
  await expect(page.getByText(/as of Sat 28 Nov, 21:30 CST/)).toBeVisible();
  for (const name of ['Project One', 'Project Two', 'No project']) await expect(page.locator('summary', { hasText: name })).toBeVisible();
  await expect(page.locator('summary', { hasText: 'Project One' })).toContainText('17 cards');
});

test('L3 a stored line shows, a kept card shows no line, a card with no line says so', async ({ page }) => {
  // Breaks when the three card kinds read the same, or a keep row prints "No plain line yet".
  await page.goto(`file:///${pageFile.replace(/\\/g, '/')}`);
  await openAllFolds(page);
  await expect(page.getByText('Shows the short title lane in a plain sentence of a few words.')).toBeVisible();
  const kept = page.locator('.card', { hasText: 'Keeps its title' });
  await expect(kept).toBeVisible();
  await expect(kept.locator('.line')).toHaveCount(0);
  await expect(page.locator('.card', { hasText: 'No plain line for this one' }).locator('.line.none')).toHaveText('No plain line yet');
});

test('L4 each fold header is a touch target of 44 px or more', async ({ page }) => {
  // Breaks when the summary padding shrinks below a thumb target.
  await page.goto(`file:///${pageFile.replace(/\\/g, '/')}`);
  const heights = await page.locator('summary').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
  expect(heights.length).toBe(3);
  for (const h of heights) expect(h).toBeGreaterThanOrEqual(44);
});

test('L5 a fold closes and opens by keyboard, with no script', async ({ page }) => {
  // Breaks when the fold becomes a div that needs a script, or loses its focus ring target.
  await page.goto(`file:///${pageFile.replace(/\\/g, '/')}`);
  const first = page.locator('details').first();
  await expect(first).not.toHaveAttribute('open', '');
  await first.locator('summary').focus();
  await page.keyboard.press('Enter');
  await expect(first).toHaveAttribute('open', '');
  await page.keyboard.press('Enter');
  await expect(first).not.toHaveAttribute('open', '');
});

test('L7 every fold starts closed and no card shows until a fold opens', async ({ page }) => {
  // Breaks when a fold gets the open attribute again: the phone page would be 129 cards long on first view.
  await page.goto(`file:///${pageFile.replace(/\\/g, '/')}`);
  expect(await page.locator('details[open]').count()).toBe(0);
  expect(await page.locator('.card:visible').count()).toBe(0);
});

test('L6 the page runs no script and makes no request', async ({ page }) => {
  // Breaks when a script, a font link or an image is added: the page leaves no trace beyond the file.
  const requests: string[] = [];
  page.on('request', (request) => {
    if (!request.url().startsWith('file:')) requests.push(request.url());
  });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`file:///${pageFile.replace(/\\/g, '/')}`);
  expect(await page.locator('script').count()).toBe(0);
  expect(requests).toEqual([]);
  expect(errors).toEqual([]);
});
