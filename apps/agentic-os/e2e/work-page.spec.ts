import { expect, test, type Page } from '@playwright/test';

/**
 * Browser checks of the Work tab (card aos-tracker, step aos-tracker-a). The Work tab sits beside the Board tab until Dave says the Board goes (design rounds first): lane cards that say in plain words
 * what each lane is for, which project it belongs to and where it stands. Two groupings of the same cards: by project (default) and by state.
 * Runs in both projects: chromium (1280 px) and phone (390 px).
 *
 * Runs ONLY through the scratch harness (e2e/harness/run-scratch.mjs, `npm run e2e`): the harness seeds the lanes and writes a project rules
 * file (AGENTIC_OS_PROJECT_RULES_FILE) with one project, "Harness lanes", for every lane id that starts with rd-. The lane re-program matches
 * no rule and reads "No project". A plain run (no E2E_RD_* variable) skips the whole file. Each test names the source change that breaks it.
 */

const need = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set: run this spec through the scratch harness (run-scratch.mjs)`);
  return value;
};

test.skip(!Object.keys(process.env).some((k) => k.startsWith('E2E_RD_')), 'runs only through the scratch harness run-scratch.mjs (no E2E_RD_* variable is set)');

test.beforeAll(() => {
  for (const name of ['AGENTIC_OS_DATABASE_URL', 'E2E_RD_OWNER_SID', 'E2E_RD_LEASE_LANE', 'E2E_RD_WAITS_LANE', 'E2E_RD_UNOWNED_LANE', 'E2E_RD_PLAIN_TEXT', 'E2E_RD_NOTE_CANARY', 'E2E_RD_RULES_PROJECT_NAME']) need(name);
  const database = new URL(need('AGENTIC_OS_DATABASE_URL')).pathname.replace(/^\//, '');
  if (!database.startsWith('lanes_pr1_')) throw new Error(`AGENTIC_OS_DATABASE_URL names "${database}", not a lanes_pr1_ scratch database`);
});

const STATE_WORDS = ['Not started', 'Ready to start', 'In progress', 'Blocked', 'Waiting for review', 'Done'];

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

async function openWork(page: Page): Promise<void> {
  await page.goto('/');
  await waitForHydration(page);
  await page.locator('[data-testid="nav-tab"][data-tab="work"]').click();
  await expect(page.getByTestId('work-view')).toBeVisible();
  await expect(page.locator('[data-testid="work-card"]').first()).toBeVisible();
}

const card = (page: Page, id: string) => page.locator(`[data-testid="work-card"][data-id="${id}"]`);

test.describe('Work tab (WK)', () => {
  test('WK1 a Work tab is live and the address opens it', async ({ page }) => {
    // Breaks when the Work tab is missing or disabled, or the view is not in the address. The Board tab stays until Dave's replace word.
    await openWork(page);
    const tab = page.locator('[data-testid="nav-tab"][data-tab="work"]');
    await expect(tab).toBeEnabled();
    await expect(tab).toHaveAttribute('aria-current', 'page');
    await expect(page).toHaveURL(/[?&]view=work\b/);
    await page.goto('/?view=work');
    await waitForHydration(page);
    await expect(page.getByTestId('work-view')).toBeVisible();
  });

  test('WK2 by project (the default): the project of the rules file, and "No project" last', async ({ page }) => {
    // Breaks when the rules file is not read, the groups are not by project, or a lane that matches no rule gets a guess.
    await openWork(page);
    await expect(page.locator('[data-testid="work-group-toggle"][data-group="project"]')).toHaveAttribute('aria-pressed', 'true');
    const names = await page.locator('[data-testid="work-group"] [data-testid="work-group-name"]').allTextContents();
    expect(names).toEqual([need('E2E_RD_RULES_PROJECT_NAME'), 'No project']);
    const harness = page.locator(`[data-testid="work-group"][data-project="harness-lanes"]`);
    await expect(harness.locator(`[data-testid="work-card"][data-id="${need('E2E_RD_LEASE_LANE')}"]`)).toBeVisible();
    const none = page.locator('[data-testid="work-group"][data-project=""]');
    await expect(none.locator('[data-testid="work-card"][data-id="re-program"]')).toBeVisible();
  });

  test('WK3 a card front: the title, "No plain line yet", the state in plain words; the project chip only where the group does not say it', async ({ page }) => {
    // Breaks when the line shows the raw title or nothing, the state keeps its database word (active, backlog), or a chip repeats its group heading
    // (by project the group names the project: no project chip; by state the group names the state: no state chip, the project chip shows).
    await openWork(page);
    const c = card(page, need('E2E_RD_LEASE_LANE'));
    await expect(c.locator('[data-testid="work-card-heading"]')).not.toHaveText('');
    await expect(c.locator('[data-testid="work-card-line"]')).toHaveText(need('E2E_RD_PLAIN_TEXT'));
    await expect(card(page, need('E2E_RD_UNOWNED_LANE')).locator('[data-testid="work-card-line"]')).toHaveText('No plain line yet');
    await expect(c.locator('[data-testid="work-card-state"]')).toHaveText('In progress');
    await expect(c.locator('[data-testid="work-card-project"]')).toHaveCount(0);
    expect(await c.innerText()).not.toMatch(/\b(active|backlog|ready|review|blocked)\b/);
    await page.locator('[data-testid="work-group-toggle"][data-group="state"]').click();
    const s = card(page, need('E2E_RD_LEASE_LANE'));
    await expect(s.locator('[data-testid="work-card-project"]')).toHaveText(need('E2E_RD_RULES_PROJECT_NAME'));
    await expect(s.locator('[data-testid="work-card-state"]')).toHaveCount(0);
    await expect(card(page, 're-program').locator('[data-testid="work-card-project"]')).toHaveText('No project');
  });

  test('WK3b a keep-the-title lane shows no line under its title, and a stored line shows as text', async ({ page }) => {
    // Breaks when a keep record shows "No plain line yet" or an empty paragraph, or the stored file is not read.
    await openWork(page);
    await expect(card(page, need('E2E_RD_WAITS_LANE')).locator('[data-testid="work-card-line"]')).toHaveCount(0);
    await expect(card(page, need('E2E_RD_LEASE_LANE')).locator('[data-testid="work-card-line"]')).toContainText(need('E2E_RD_PLAIN_TEXT'));
  });

  test('WK4 by state: six columns in the fixed order, in plain words, the same cards', async ({ page }) => {
    // Breaks when the toggle does nothing, a column is missing or out of order, or a card lands in the wrong column.
    await openWork(page);
    await page.locator('[data-testid="work-group-toggle"][data-group="state"]').click();
    await expect(page.locator('[data-testid="work-group-toggle"][data-group="state"]')).toHaveAttribute('aria-pressed', 'true');
    const names = await page.locator('[data-testid="work-group"] [data-testid="work-group-name"]').allTextContents();
    expect(names).toEqual(STATE_WORDS);
    const progress = page.locator('[data-testid="work-group"][data-state="active"]');
    await expect(progress.locator(`[data-testid="work-card"][data-id="${need('E2E_RD_LEASE_LANE')}"]`)).toBeVisible();
    const total = await page.locator('[data-testid="work-card"]').count();
    await page.locator('[data-testid="work-group-toggle"][data-group="project"]').click();
    expect(await page.locator('[data-testid="work-card"]').count()).toBe(total);
  });

  test('WK5 no sideways scroll at this width', async ({ page }, testInfo) => {
    // Breaks when a column or a card is wider than the screen.
    await openWork(page);
    for (const group of ['project', 'state']) {
      await page.locator(`[data-testid="work-group-toggle"][data-group="${group}"]`).click();
      const scroll = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
      expect(scroll.sw).toBeLessThanOrEqual(scroll.cw);
      await testInfo.attach(`work-${group}-${testInfo.project.name}`, { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
    }
  });

  test('WK6 no console error, no note text and no session id on the page', async ({ page }) => {
    // Breaks when the front shows the lane note (a canary), the holder session id, or a script error.
    const errors = watchErrors(page);
    await openWork(page);
    const text = await page.locator('[data-testid="work-view"]').innerText();
    expect(text).not.toContain(need('E2E_RD_NOTE_CANARY'));
    const sid = need('E2E_RD_OWNER_SID');
    expect(text).not.toContain(sid);
    expect(text).not.toContain(sid.slice(0, 8));
    expect(errors).toEqual([]);
  });

  test('WK7 the page only reads: a card has one open control and no input, link or select', async ({ page }) => {
    // Breaks when a card gets a write control: a click on this page is no approval. The one button opens the detail.
    await openWork(page);
    await expect(page.locator('[data-testid="work-card"] :is(a, input, select, textarea)')).toHaveCount(0);
    const cards = await page.locator('[data-testid="work-card"]').count();
    await expect(page.locator('[data-testid="work-card"] button')).toHaveCount(cards);
    await expect(page.locator('[data-testid="work-card"] [data-testid="work-card-open"]')).toHaveCount(cards);
  });

  const detail = (page: Page, field: string) => page.locator(`[data-testid="work-detail"] [data-field="${field}"]`);

  test('WK8 opening a card shows its detail: the wait, the builder facts, and "Not written" where the lane has no text', async ({ page }) => {
    // Breaks when the open button does nothing, the note part WAITS ON is not read, a missing part is blank, or the full session id is shown.
    await openWork(page);
    await card(page, need('E2E_RD_WAITS_LANE')).locator('[data-testid="work-card-open"]').click();
    const dialog = page.getByTestId('work-detail');
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute('role', 'dialog');
    await expect(detail(page, 'id')).toContainText(need('E2E_RD_WAITS_LANE'));
    await expect(detail(page, 'waits-on')).toContainText('seat GO');
    await expect(detail(page, 'owns')).toContainText('Not written');
    await expect(detail(page, 'what-for')).toContainText('The title says it.');
    const sid = need('E2E_RD_OWNER_SID');
    await expect(detail(page, 'holder')).toContainText(`#${sid.slice(0, 8)}`);
    expect(await dialog.innerText()).not.toContain(sid);
    expect(await dialog.innerText()).not.toContain('active');
  });

  test('WK9 the detail closes with the close button and with Escape, and has no input or link', async ({ page }) => {
    // Breaks when the panel cannot be closed, or gets a write control.
    await openWork(page);
    const open = card(page, need('E2E_RD_WAITS_LANE')).locator('[data-testid="work-card-open"]');
    await open.click();
    await expect(page.getByTestId('work-detail')).toBeVisible();
    await expect(page.locator('[data-testid="work-detail"] :is(a, input, select, textarea)')).toHaveCount(0);
    await page.locator('[data-testid="work-detail-close"]').click();
    await expect(page.getByTestId('work-detail')).toHaveCount(0);
    await open.click();
    await expect(page.getByTestId('work-detail')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('work-detail')).toHaveCount(0);
  });

  test('WK11 the keyboard follows the dialog: focus moves in on open and back to the card button on close', async ({ page }) => {
    // Breaks when the dialog opens with focus left on the card behind it, or Escape / Close leaves focus on the page body.
    await openWork(page);
    const open = card(page, need('E2E_RD_WAITS_LANE')).locator('[data-testid="work-card-open"]');
    await open.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('work-detail')).toBeVisible();
    await expect(page.getByTestId('work-detail')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('work-detail')).toHaveCount(0);
    await expect(open).toBeFocused();
    await open.click();
    await page.locator('[data-testid="work-detail-close"]').click();
    await expect(open).toBeFocused();
  });

  test('WK12 a switch between cards keeps the keyboard with the dialog, and close gives focus to the card now open', async ({ page }) => {
    // Breaks when the dialog stays mounted across a switch and keeps the FIRST opener (close then focuses the wrong card button),
    // or a switch leaves focus on the card button behind the dialog. Keys, not clicks: the phone sheet can cover the second card.
    await openWork(page);
    const first = card(page, need('E2E_RD_WAITS_LANE')).locator('[data-testid="work-card-open"]');
    const second = card(page, need('E2E_RD_UNOWNED_LANE')).locator('[data-testid="work-card-open"]');
    await first.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('work-detail')).toBeFocused();
    await second.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('work-detail')).toHaveAttribute('aria-label', new RegExp(`^Card `));
    await expect(detail(page, 'id')).toContainText(need('E2E_RD_UNOWNED_LANE'));
    await expect(page.getByTestId('work-detail')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('work-detail')).toHaveCount(0);
    await expect(second).toBeFocused();
    await expect(first).not.toBeFocused();
  });

  test('WK10 the open detail fits the screen: no sideways scroll, the panel inside the viewport', async ({ page }, testInfo) => {
    // Breaks when the panel is wider than the screen or pushes the page sideways.
    await openWork(page);
    await card(page, need('E2E_RD_WAITS_LANE')).locator('[data-testid="work-card-open"]').click();
    const dialog = page.getByTestId('work-detail');
    await expect(dialog).toBeVisible();
    const box = await dialog.boundingBox();
    const view = page.viewportSize();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual((view?.width ?? 0) + 1);
    const scroll = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
    expect(scroll.sw).toBeLessThanOrEqual(scroll.cw);
    await testInfo.attach(`work-detail-${testInfo.project.name}`, { body: await page.screenshot(), contentType: 'image/png' });
  });

  test('WK13 by state, a group that the read cut says "shown of all": the Done group shows the newest ten of the true count', async ({ page }) => {
    // Breaks when a state group counts only the cards shown, so a cut Done column reads "10" while the board holds more done lanes (PR 803 minor).
    await openWork(page);
    await page.locator('[data-testid="work-group-toggle"][data-group="state"]').click();
    const done = page.locator('[data-testid="work-group"][data-state="done"]');
    await expect(done.locator('[data-testid="work-card"]')).toHaveCount(Number(need('E2E_RD_DONE_SHOWN')));
    await expect(done.locator('[data-testid="work-group-count"]')).toHaveText(`${need('E2E_RD_DONE_SHOWN')} of ${need('E2E_RD_DONE_TOTAL')}`);
    // A group the read did not cut keeps its plain number.
    const waiting = page.locator('[data-testid="work-group"][data-state="ready"] [data-testid="work-group-count"]');
    await expect(waiting).toHaveText(/^\d+$/);
  });

  test('WK14 a lane with the longest id (64 characters) opens its card: the id is never clipped', async ({ page }) => {
    // Breaks when the board read clips a lane id under 64 characters, so the card shows a clipped id and its detail request names no lane.
    const longId = need('E2E_RD_LONG_ID_LANE');
    expect(longId).toHaveLength(64);
    await openWork(page);
    await expect(card(page, longId)).toBeVisible();
    await card(page, longId).locator('[data-testid="work-card-open"]').click();
    const dialog = page.getByTestId('work-detail');
    await expect(dialog).toBeVisible();
    // Breaks when the detail lookup finds no lane: the panel then shows the card id and "Not written" all the same (PR 832 known limit 4).
    await expect(dialog).toHaveAttribute('data-detail-state', 'ready');
    await expect(detail(page, 'id')).toContainText(longId);
    await expect(detail(page, 'owns')).toContainText('Not written');
    expect(await dialog.innerText()).not.toContain('Could not be read');
    expect(await dialog.innerText()).not.toContain('Loading');
  });
});
