import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { holderViews, outsideLaneNotes, withoutHolder } from './lane-notes-allowed';
import { clearStateDir, IDENTITY_DIR, writeState } from './state-fixture';

/**
 * Browser checks of the Seat page (card agentic-os-redesign, PR 2): the Seat tab, its five sections and the facts the snapshot already carries.
 * Runs in both projects: chromium (1280 px wide, the default Playwright viewport) and phone (390 px).
 *
 * Runs ONLY through the scratch harness (e2e/harness/run-scratch.mjs, `npm run e2e`): it reads the seat the harness seeded (compacts, handoff,
 * inbox of the owner of the re-program lane). A plain run (no E2E_RD_* variable) skips the whole file; a harness run with a missing variable, or a
 * database that is not a lanes_pr1_ scratch database, fails in beforeAll. Each test names the source change that breaks it.
 */

const need = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set: run this spec through the scratch harness (run-scratch.mjs)`);
  return value;
};

const SCRATCH_VARS = ['AGENTIC_OS_DATABASE_URL', 'E2E_RD_OWNER_SID', 'E2E_RD_COMPACT_COUNT', 'E2E_RD_INBOX_COUNT', 'E2E_RD_INBOX_STARTS_WITH', 'E2E_RD_INBOX_SENDER_SID', 'E2E_RD_INBOX_CANARY', 'E2E_RD_HANDOFF_CANARY'];

test.skip(!Object.keys(process.env).some((k) => k.startsWith('E2E_RD_')), 'runs only through the scratch harness run-scratch.mjs (no E2E_RD_* variable is set)');

test.beforeAll(() => {
  for (const name of SCRATCH_VARS) need(name);
  const database = new URL(need('AGENTIC_OS_DATABASE_URL')).pathname.replace(/^\//, '');
  if (!database.startsWith('lanes_pr1_')) throw new Error(`AGENTIC_OS_DATABASE_URL names "${database}", not a lanes_pr1_ scratch database`);
});

const RESET_ISO = '2026-12-05T05:00:00.000Z';
const SECTIONS = [
  ['seat-state', 'Seat now'],
  ['seat-waits', 'Waits on the seat'],
  ['seat-answer', 'What you must answer'],
  ['seat-feed', 'What reached the seat'],
  ['seat-ctx', 'Context, compacts and handoff'],
] as const;
const LABELS: Record<string, string> = {
  'seat-week': 'Weekly limit used',
  'seat-reset': 'Weekly limit resets',
  'seat-ctx': 'Context',
  'seat-cost': 'Cost since start',
  'seat-compacts': 'Compacts in 24 h',
  'seat-last-compact': 'Last compact',
  'seat-breakpoint': 'Breakpoint saved',
  'seat-handoff-date': 'Newest handoff',
  'seat-handoff-outcome': 'Outcome',
};

/** SSR buttons have no handlers. Always wait for this before a click. */
async function waitForHydration(page: Page): Promise<void> {
  await expect(page.getByRole('button', { name: /updated \d+s ago/ })).toBeVisible({ timeout: 15_000 });
}

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console.error: ${message.text()}`);
  });
  return errors;
}

const fact = (page: Page, id: string) => page.locator(`[data-testid="seat-view"] [data-id="${id}"]`);

/** The seat state file (weekly limit) and the name file of the named inbox sender: the two inputs a spec controls. Removed after. */
async function withSeatFiles<T>(run: () => Promise<T>): Promise<T> {
  const sender = need('E2E_RD_INBOX_SENDER_SID');
  const nameFile = join(IDENTITY_DIR, `${sender}.json`);
  clearStateDir();
  writeState(need('E2E_RD_OWNER_SID'), { hud: { costUsd: 1.5, limits: [{ kind: 'seven_day', percentUsed: 37, resetsAt: RESET_ISO }] } });
  writeFileSync(nameFile, JSON.stringify({ uuid: sender, short: sender.slice(0, 8), name: 'Coord hooks' }));
  try {
    return await run();
  } finally {
    rmSync(nameFile, { force: true });
    clearStateDir();
  }
}

async function openSeat(page: Page): Promise<void> {
  await page.goto('/');
  await waitForHydration(page);
  await page.locator('[data-testid="nav-tab"][data-tab="seat"]').click();
  await expect(page.getByTestId('seat-view')).toBeVisible();
}

test.describe('Seat page (SP)', () => {
  test('SP1 a Seat tab opens the Seat view with the five sections in order; the address opens it too', async ({ page }, testInfo) => {
    // Breaks when the tab is missing, is not live, the view is not in the address, or a section is missing or out of order.
    await withSeatFiles(async () => {
      await openSeat(page);
      await expect(page.locator('[data-testid="nav-tab"][data-tab="seat"]')).toHaveAttribute('aria-current', 'page');
      await expect(page).toHaveURL(/[?&]view=seat\b/);
      const sections = page.locator('[data-testid="seat-view"] [data-testid="seat-section"]');
      expect(await sections.evaluateAll((els) => els.map((el) => el.getAttribute('data-section')))).toEqual(SECTIONS.map(([id]) => id));
      for (const [id, heading] of SECTIONS) {
        await expect(page.locator(`[data-section="${id}"] h2`)).toHaveText(heading);
      }
      await testInfo.attach(`seat-page-${testInfo.project.name}`, { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
      await page.goto('/?view=seat');
      await waitForHydration(page);
      await expect(page.getByTestId('seat-view')).toBeVisible();
    });
  });

  test('SP2 the facts are the seat values: weekly limit, reset time, compacts and the handoff outcome in plain words', async ({ page }) => {
    // Breaks when a fact is read from another session, shown raw (PARTIAL_PLUS, an epoch time), in the host zone, or not wired to the snapshot.
    await withSeatFiles(async () => {
      await openSeat(page);
      await expect(fact(page, 'seat-week')).toContainText('37%');
      await expect(fact(page, 'seat-reset')).toContainText('Fri 4 Dec, 23:00 CST');
      await expect(fact(page, 'seat-compacts')).toContainText(need('E2E_RD_COMPACT_COUNT'));
      await expect(fact(page, 'seat-handoff-outcome')).toContainText('Mostly done, small issues left');
      await expect(page.getByTestId('seat-view')).not.toContainText('PARTIAL_PLUS');
    });
  });

  test('SP3 the feed shows the 3 directed messages newest first as fixed sentences, with one marked unread', async ({ page }) => {
    // Breaks when a row is missing, the order is oldest first, the sender name is lost, or the unread mark is wrong.
    await withSeatFiles(async () => {
      await openSeat(page);
      const rows = page.locator('[data-testid="seat-view"] [data-testid="seat-inbox-row"]');
      await expect(rows).toHaveCount(Number(need('E2E_RD_INBOX_COUNT')));
      await expect(rows.first()).toContainText(need('E2E_RD_INBOX_STARTS_WITH'));
      expect(await rows.evaluateAll((els) => els.map((el) => el.getAttribute('data-unread')))).toEqual(['true', 'false', 'false']);
      await expect(page.locator('[data-section="seat-feed"]')).toContainText('1 unread');
    });
  });

  test('SP4 context, cost and the answers still to come read [not checked], never 0 and never a number from the mock', async ({ page }) => {
    // Breaks when an empty slot shows a number, or the slot is dropped.
    await withSeatFiles(async () => {
      await openSeat(page);
      for (const id of ['seat-ctx', 'seat-cost']) {
        await expect(fact(page, id)).toContainText('[not checked]');
        await expect(fact(page, id)).toHaveAttribute('data-checked', 'false');
      }
      await expect(page.locator('[data-section="seat-answer"]')).toContainText('[not checked]');
      await expect(page.getByTestId('seat-view')).not.toContainText('668.12');
    });
  });

  test('SP5 no sideways scroll, and every fact keeps its label at this width', async ({ page }) => {
    // Breaks when a section is wider than the page, or a phone layout drops the label of a value.
    await withSeatFiles(async () => {
      await openSeat(page);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, 'horizontal overflow in px').toBeLessThanOrEqual(0);
      for (const [id, label] of Object.entries(LABELS)) {
        await expect(fact(page, id), `fact ${id}`).toBeVisible();
        await expect(fact(page, id), `label of ${id}`).toContainText(label);
      }
      const width = page.viewportSize()?.width ?? 0;
      const boxes = await page.locator('[data-testid="seat-section"]').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().right));
      for (const right of boxes) expect(right).toBeLessThanOrEqual(width);
    });
  });

  test('SP6 no console error, no message text, no sender id, and the seat session id only in the lane notes', async ({ page, request }) => {
    // Breaks when the view hydrates with a mismatch, or the page carries a body, a detail text or a full session id.
    const errors = watchErrors(page);
    await withSeatFiles(async () => {
      await openSeat(page);
      const html = await page.content();
      const sid = need('E2E_RD_OWNER_SID');
      const answer = await (await request.get('/api/mission-control')).text();
      expect(outsideLaneNotes(answer)).not.toContain(sid);
      expect(html).not.toContain(need('E2E_RD_INBOX_CANARY'));
      expect(html).not.toContain(need('E2E_RD_HANDOFF_CANARY'));
      expect(html).not.toContain(need('E2E_RD_INBOX_SENDER_SID'));
      expect(withoutHolder(html, sid, holderViews(answer, sid))).not.toContain(sid);
    });
    expect(errors, errors.join('\n')).toEqual([]);
  });
});
