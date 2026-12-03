import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, type Page, test } from '@playwright/test';

import { clearLaneDashDir, writeLaneDash } from './state-fixture';

/**
 * Card agentic-os-progress-view: the Progress page (/progress), one section per project of the lane export with its lanes.
 *
 * It runs in both Playwright projects (desktop and the 390 x 844 phone). The server reads the lane export from the E2E lane-dash folder
 * (AGENTIC_OS_LANE_DASH_DIR, playwright.config.ts): projects.json and lanes.json. The page only reads. The listed-id list is the
 * harness fixture root (made-up files, run-scratch.mjs), never the real answer-key files.
 * DONE WHEN (card): the page shows every project row of scripts/coordination/lane-projects.json with its lanes, at both widths.
 *
 * Ways the page can fail (one test each):
 *   1 the home has no way in, or the page misses a project, or the projects come in another order
 *   2 a lane loses its id, state, band or holder name, or a session handle shows
 *   3 a missing export shows "0 projects" instead of "not checked"
 *   4 a missing lanes file shows "no open lane" instead of "not checked"
 *   5 a made-up listed id in a lane title is not masked
 *   6 a long lane id or title makes the page scroll sideways
 *   7 a project row of lane-projects.json is missing from the page
 * Card agentic-os-progress-fold (rows 11 to 17): each project is folded to its goal and counts, with the lane list closed.
 *  11 a project is open on load, or a closed project shows a lane row, or its summary loses the name, status, goal or terminal count
 *  12 a folded project is taller than one 390 px screen, or 140 lanes still make a page of thousands of pixels
 *  13 opening one project does not show its lanes, or opens the others too
 *  14 a project whose lane file was not read says "0 lanes" instead of "lanes not checked"
 *  15 a very long goal or name makes a folded project scroll sideways
 *  16 the summary is not a real control: the keyboard cannot open the project
 *  17 the lane count reads "1 lanes" or says nothing for a project with no open lane
 * Moved pins (rows 2, 5 and 6): they read lane text, which now sits in a closed project, so each opens the project first.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..', '..');

// One export key for the two files of a fixture: files of two different exports are never joined (CLI run 1 finding).
const EXPORT_AT = new Date().toISOString();
const project = (over: Record<string, unknown>) => ({
  key: 'p', name: 'A project', goal: 'The goal of the project.', next_goal: null, done_when: 'Every end lane is done.',
  terminal_lanes: 'p-end', terminal_total: 2, terminal_done: 1, status: 'open', parked: false, proposed: false, focus: false, ...over,
});
const lane = (over: Record<string, unknown>) => ({
  id: 'l1', title: 'A lane title', project: 'p', state: 'backlog', band: null, priority: 50, held: false, holder: null,
  holder_label: null, goal: null, parked: false, dave_ask_at: null, ...over,
});

const PROJECTS = () => ({
  exportedAt: EXPORT_AT,
  rows: [
    project({ key: 'e2e-engine', name: 'E2E review engine', status: 'done', terminal_done: 1, terminal_total: 1 }),
    project({ key: 'e2e-board', name: 'E2E lane board', terminal_done: 2, terminal_total: 3 }),
    project({ key: 'e2e-empty', name: 'E2E empty project', status: 'no_end', terminal_done: 0, terminal_total: 0 }),
  ],
});
const LANES = () => ({
  exportedAt: EXPORT_AT,
  rows: [
    lane({ id: 'e2e-board-backlog', project: 'e2e-board', state: 'backlog', band: 'P2', title: 'The backlog lane of the fixture' }),
    lane({
      id: 'e2e-board-active', project: 'e2e-board', state: 'active', band: 'P0', held: true, holder: 'Cockpit',
      holder_label: 'Cockpit #f86ff611', title: 'The active lane of the fixture',
    }),
    lane({ id: 'e2e-engine-seat', project: 'e2e-engine', state: 'active', band: 'P0', held: true, holder: 'Seat of the fixture', holder_label: 'Seat #5eef2437' }),
  ],
});

/** Card agentic-os-progress-fold: a project is closed on load, and its summary opens it. */
const projectBox = (page: Page, key: string) => page.locator(`[data-testid="progress-project"][data-project="${key}"]`);
const openProject = (page: Page, key: string) => projectBox(page, key).getByTestId('progress-summary').click();

test.beforeEach(() => {
  clearLaneDashDir();
  writeLaneDash('projects', PROJECTS());
  writeLaneDash('lanes', LANES());
});
test.afterEach(() => clearLaneDashDir());

test('1 the home links to the page, and every project shows in file order', async ({ page }, testInfo) => {
  await page.goto('/');
  await page.getByTestId('progress-link').click();
  await expect(page).toHaveURL(/\/progress$/);
  const sections = page.getByTestId('progress-project');
  await expect(sections).toHaveCount(3);
  expect(await sections.evaluateAll((els) => els.map((el) => el.getAttribute('data-project')))).toEqual(['e2e-engine', 'e2e-board', 'e2e-empty']);
  await expect(sections.nth(1).getByTestId('progress-status')).toHaveText('Open');
  await expect(sections.nth(1).getByTestId('progress-terminal')).toContainText('2 of 3');
  await expect(sections.nth(0).getByTestId('progress-status')).toHaveText('Done');
  const shots = process.env.AGENTIC_OS_SHOT_DIR;
  if (shots) {
    mkdirSync(shots, { recursive: true });
    writeFileSync(join(shots, `progress-${testInfo.project.name}.png`), await page.screenshot({ fullPage: true }));
  }
});

test('2 a lane shows its id, state, band and holder name, and no session handle', async ({ page }) => {
  await page.goto('/progress');
  await openProject(page, 'e2e-board');
  const board = page.locator('[data-testid="progress-project"][data-project="e2e-board"]');
  const rows = board.getByTestId('progress-lane');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('e2e-board-active');
  await expect(rows.nth(0)).toContainText('active');
  await expect(rows.nth(0)).toContainText('P0');
  await expect(rows.nth(0)).toContainText('Cockpit');
  await expect(rows.nth(1)).toContainText('e2e-board-backlog');
  const text = await page.getByTestId('progress-page').innerText();
  expect(text).not.toContain('#f86ff611');
  expect(text).not.toContain('#5eef2437');
  await expect(page.locator('[data-testid="progress-project"][data-project="e2e-empty"]')).toContainText('no open lane');
});

test('3 a missing export reads "not checked", not zero projects', async ({ page }) => {
  clearLaneDashDir();
  await page.goto('/progress');
  await expect(page.getByTestId('progress-unchecked')).toContainText('not checked');
  await expect(page.getByTestId('progress-project')).toHaveCount(0);
});

test('4 a missing lanes file keeps the projects and reads "not checked" in each', async ({ page }) => {
  clearLaneDashDir();
  writeLaneDash('projects', PROJECTS());
  await page.goto('/progress');
  await expect(page.getByTestId('progress-project')).toHaveCount(3);
  await expect(page.getByTestId('progress-lanes-unchecked')).toHaveCount(3);
  await expect(page.getByTestId('progress-lane')).toHaveCount(0);
  await expect(page.getByText('no open lane')).toHaveCount(0);
});

test('5 a made-up listed id in a lane title is masked', async ({ page }) => {
  const lanes = LANES();
  lanes.rows.push(lane({ id: 'e2e-board-masked', project: 'e2e-board', state: 'ready', title: 'Fix the review of PR 4242 today' }));
  writeLaneDash('lanes', lanes);
  await page.goto('/progress');
  await openProject(page, 'e2e-board');
  const text = await page.getByTestId('progress-page').innerText();
  expect(text).toContain('PR masked-id');
  expect(text).not.toContain('PR 4242');
});

test('6 a long lane id and title do not make the page scroll sideways', async ({ page }) => {
  const longId = `e2e-${'long-lane-segment-'.repeat(8)}end`;
  const lanes = LANES();
  lanes.rows.push(lane({ id: longId, project: 'e2e-board', state: 'ready', band: 'P1', title: `A very long title ${'word '.repeat(60)}${'x'.repeat(120)}` }));
  writeLaneDash('lanes', lanes);
  await page.goto('/progress');
  await openProject(page, 'e2e-board');
  await expect(page.getByText(longId)).toBeVisible();
  const width = page.viewportSize()?.width ?? 0;
  for (const code of await page.getByTestId('progress-page').locator('code').all()) {
    const box = (await code.boundingBox()) as { x: number; width: number };
    expect(box.x + box.width).toBeLessThanOrEqual(width);
  }
  const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(over).toBeLessThanOrEqual(0);
});

test('7 every project row of lane-projects.json is on the page', async ({ page }) => {
  const rules = JSON.parse(readFileSync(join(REPO, 'scripts', 'coordination', 'lane-projects.json'), 'utf8')) as { projects: { key: string; name: string }[] };
  const rows = [...rules.projects, { key: 'unassigned', name: 'Unassigned' }].map((p) => project({ key: p.key, name: p.name, status: 'no_end', terminal_total: 0, terminal_done: 0 }));
  writeLaneDash('projects', { exportedAt: EXPORT_AT, rows });
  writeLaneDash('lanes', { exportedAt: EXPORT_AT, rows: rows.map((r, i) => lane({ id: `e2e-lane-${i}`, project: r.key as string })) });
  await page.goto('/progress');
  const keys = await page.getByTestId('progress-project').evaluateAll((els) => els.map((el) => el.getAttribute('data-project')));
  expect(keys).toEqual(rows.map((r) => r.key));
  await expect(page.getByTestId('progress-lane')).toHaveCount(rows.length);
});

test('8 files of two different exports read "not checked: mixed export", never a joined page (CLI run 1 finding)', async ({ page }) => {
  writeLaneDash('lanes', { ...LANES(), exportedAt: new Date(Date.parse(EXPORT_AT) - 3_600_000).toISOString() });
  await page.goto('/progress');
  await expect(page.getByTestId('progress-unchecked')).toContainText('mixed export');
  await expect(page.getByTestId('progress-project')).toHaveCount(0);
});

test('9 a left-out row is counted on the page (CLI run 1 finding)', async ({ page }) => {
  const projects = PROJECTS();
  projects.rows.push(project({ key: 'e2e-board', name: 'A second row with the same key' }));
  writeLaneDash('projects', projects);
  await page.goto('/progress');
  await expect(page.getByTestId('progress-project')).toHaveCount(3);
  await expect(page.getByTestId('progress-skipped')).toContainText('1 row');
});

test('10 a held lane says "held by" before the holder name (card agentic-os-polish-1, fault 9)', async ({ page }) => {
  await page.goto('/progress');
  const board = page.locator('[data-testid="progress-project"][data-project="e2e-board"]');
  await expect(board.getByTestId('progress-lane').nth(0)).toContainText('held by Cockpit');
  // The lane that nobody holds has no such label.
  await expect(board.getByTestId('progress-lane').nth(1)).not.toContainText('held by');
});

// ---- Card agentic-os-progress-fold ------------------------------------------------------------------------------------------------------

const isOpen = (page: Page, key: string) => projectBox(page, key).evaluate((el) => (el as HTMLDetailsElement).open);

/** 140 lanes in 10 projects: the size of the real export, which made the phone page about 12,780 px tall. */
const bigExport = (goal = 'A goal that says in one or two sentences what the project is for, and what it will have done when it ends.') => {
  const rows = Array.from({ length: 10 }, (_, i) => project({ key: `e2e-fold-${i}`, name: `Fold project ${i}`, goal, terminal_done: i % 3, terminal_total: 3 }));
  const lanes = rows.flatMap((p, i) =>
    Array.from({ length: 14 }, (_, j) => lane({ id: `e2e-fold-${i}-lane-${j}`, project: p.key as string, state: j % 2 ? 'ready' : 'backlog', band: 'P1', title: `Lane ${j} of project ${i}` })),
  );
  return { projects: { exportedAt: EXPORT_AT, rows }, lanes: { exportedAt: EXPORT_AT, rows: lanes } };
};

test('11 each project is folded on load: goal and counts in the summary, lanes hidden', async ({ page }) => {
  await page.goto('/progress');
  for (const key of ['e2e-engine', 'e2e-board', 'e2e-empty']) expect(await isOpen(page, key)).toBe(false);
  const board = projectBox(page, 'e2e-board');
  const summary = board.getByTestId('progress-summary');
  await expect(summary).toBeVisible();
  await expect(summary).toContainText('E2E lane board');
  await expect(summary.getByTestId('progress-status')).toHaveText('Open');
  await expect(summary).toContainText('The goal of the project.');
  await expect(summary.getByTestId('progress-terminal')).toContainText('2 of 3');
  await expect(board.getByTestId('progress-lane').first()).toBeHidden();
});

test('12 a folded project is under one screen at 390 px, and 140 lanes make a short page', async ({ page }, testInfo) => {
  const big = bigExport();
  writeLaneDash('projects', big.projects);
  writeLaneDash('lanes', big.lanes);
  await page.goto('/progress');
  const boxes = await page.getByTestId('progress-project').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
  expect(boxes).toHaveLength(10);
  const screen = page.viewportSize()?.height ?? 844;
  for (const height of boxes) {
    expect(height).toBeLessThan(screen);
    expect(height).toBeLessThan(260);
  }
  const page_height = await page.evaluate(() => document.documentElement.scrollHeight);
  expect(page_height).toBeLessThan(3000);
  const shots = process.env.AGENTIC_OS_SHOT_DIR;
  if (shots) {
    mkdirSync(shots, { recursive: true });
    writeFileSync(join(shots, `progress-140-lanes-${testInfo.project.name}.png`), await page.screenshot({ fullPage: true }));
  }
});

test('13 opening one project shows its lanes and leaves the others closed', async ({ page }) => {
  await page.goto('/progress');
  await openProject(page, 'e2e-board');
  expect(await isOpen(page, 'e2e-board')).toBe(true);
  await expect(projectBox(page, 'e2e-board').getByTestId('progress-lane')).toHaveCount(2);
  await expect(projectBox(page, 'e2e-board').getByTestId('progress-lane').first()).toBeVisible();
  expect(await isOpen(page, 'e2e-engine')).toBe(false);
  await expect(projectBox(page, 'e2e-engine').getByTestId('progress-lane').first()).toBeHidden();
});

test('14 a project whose lane file was not read says "lanes not checked", never "0 lanes"', async ({ page }) => {
  clearLaneDashDir();
  writeLaneDash('projects', PROJECTS());
  await page.goto('/progress');
  const summary = projectBox(page, 'e2e-board').getByTestId('progress-summary');
  await expect(summary).toContainText('lanes not checked');
  await expect(summary).not.toContainText('0 lanes');
});

test('15 a very long goal and name do not make a folded project scroll sideways', async ({ page }) => {
  const big = bigExport('g'.repeat(280));
  big.projects.rows[0] = project({ key: 'e2e-fold-0', name: `N${'n'.repeat(110)}`, goal: 'g'.repeat(280) });
  writeLaneDash('projects', big.projects);
  writeLaneDash('lanes', big.lanes);
  await page.goto('/progress');
  const width = page.viewportSize()?.width ?? 0;
  for (const box of await page.getByTestId('progress-summary').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().right))) {
    expect(box).toBeLessThanOrEqual(width);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});

test('16 the summary is a real control: Enter opens the project', async ({ page }) => {
  await page.goto('/progress');
  await projectBox(page, 'e2e-board').getByTestId('progress-summary').focus();
  await page.keyboard.press('Enter');
  expect(await isOpen(page, 'e2e-board')).toBe(true);
});

test('17 the lane count reads "2 lanes", "1 lane" and "no open lane"', async ({ page }) => {
  await page.goto('/progress');
  await expect(projectBox(page, 'e2e-board').getByTestId('progress-lane-count')).toHaveText('2 lanes');
  await expect(projectBox(page, 'e2e-engine').getByTestId('progress-lane-count')).toHaveText('1 lane');
  await expect(projectBox(page, 'e2e-empty').getByTestId('progress-lane-count')).toHaveText('no open lane');
});
