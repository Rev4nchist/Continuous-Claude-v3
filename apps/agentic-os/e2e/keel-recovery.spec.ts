import { renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, resolve } from 'node:path';
import { expect, type Page } from '@playwright/test';

import {
  api,
  artifact,
  builder,
  feed,
  ids,
  inspector,
  open,
  poll,
  refresh,
  report,
  roster,
  row,
  rows,
  tab,
  test,
} from './keel-fixture';
import { assertScratchDatabase } from './db-guard';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test('a 503 keeps the last good roster, selected detail and open log until recovery', async ({ page }) => {
  await open(page, ids.builders[2]);
  await inspector(page).getByText('Full observation log').click();
  await page.route('**/api/mission-control*', (route) =>
    route.fulfill({ status: 503, json: { error: 'Feed unavailable' } }),
  );
  await refresh(page).click();
  await expect(feed(page)).toContainText('Failed');
  await expect(page.getByText(/Feed failed.*Last snapshot/)).toBeVisible();
  await expect(rows(page)).toHaveCount(6);
  await expect(inspector(page).getByRole('heading')).toHaveText('Memory read');
  await page.unroute('**/api/mission-control*');
  await poll(page);
  await expect(inspector(page).locator('details[open] summary')).toHaveText('Full observation log');
  await expect(inspector(page)).toContainText('Observation gap');
});

test('an unsuccessful source inside 200 retains original ages without a false departure', async ({ page }, info) => {
  const url = '**/api/mission-control*';
  await open(page);
  await refresh(page).focus();
  let failed = 'active-sessions';
  await page.route(url, async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    data.sources.find((s: { id: string }) => s.id === failed).status =
      failed === 'state-files' ? 'degraded' : 'error';
    if (failed === 'database') data.database.ok = false;
    if (failed !== 'state-files') {
      data.cards = [];
      data.active.sessions = [];
    }
    data.ready = [];
    data.seatFeed.bay.status = 'failed';
    await route.fulfill({ response, json: data });
  });
  for (failed of ['active-sessions', 'database']) {
    await poll(page);
    await expect(page.getByText(/Roster unavailable.*Showing the roster/)).toBeVisible();
    await expect(rows(page)).toHaveCount(6);
    // A failed read cannot establish a zero count or cause a departure.
    await expect(tab(page, 'changed')).toContainText('—');
    await expect(rows(page).filter({ hasText: 'Left live view' })).toHaveCount(0);
    await expect(page.getByText('Run state unavailable', { exact: true }).filter({ visible: true })).toBeVisible();
    await expect(inspector(page)).toContainText('Should the next trial');
  }
  failed = 'state-files';
  builder(0, 'Read the amended specification', true);
  await poll(page);
  const incomplete = page.getByText(/Task and request coverage incomplete.*Last complete state/);
  await expect(incomplete).toBeVisible();
  const stamp = await incomplete.textContent();
  await expect(tab(page, 'requests')).toContainText('02');
  await expect(row(page, ids.builders[0])).toContainText('Confirm the scope');
  await poll(page);
  expect(await incomplete.textContent()).toBe(stamp);
  await page.screenshot({ path: artifact('incomplete-' + info.project.name + '.png'), fullPage: true });
  await page.unroute(url);
  await poll(page);
  await expect(tab(page, 'requests')).toContainText('01');
  await expect(tab(page, 'changed')).toContainText('01');
  await expect(inspector(page)).not.toContainText('Left live view');
  await expect(inspector(page)).toContainText('Changed during gap. Time unknown.');
  await expect(inspector(page)).toContainText('Request cleared.');
  await expect(refresh(page)).toBeFocused();
});

test('delayed A, immediate B and removal of B never display A or silently select C', async ({ page }, info) => {
  await open(page);
  const [, a, b] = ids.builders;
  const held = deferred();
  const started = deferred();
  await page.route('**/api/mission-control*', async (route) => {
    if (new URL(route.request().url()).searchParams.get('session') !== a) return route.continue();
    const response = await route.fetch();
    started.resolve();
    await held.promise;
    await route.fulfill({ response }).catch(() => {});
  });
  try {
    await row(page, a).click();
    await started.promise;
    await expect(inspector(page)).toContainText('Loading selected detail');
    await row(page, b).click();
    await expect(inspector(page)).toContainText('Measure read latency');
    held.resolve();
    await expect(inspector(page)).not.toContainText('Run the regression suite');
    await expect(inspector(page).getByRole('heading')).toHaveText('Memory read');
    await expect(page).toHaveURL(new RegExp('session=' + b));
    await row(page, b).focus();
    await roster(2);
    await expect(rows(page)).toHaveCount(2, { timeout: 12_000 });
    await expect(inspector(page)).toContainText('Left live view.');
    await expect(inspector(page)).toContainText('older than 24 h');
    await expect(inspector(page)).toBeFocused();
    await expect(inspector(page)).not.toContainText('Run the regression suite');
    await expect(page).toHaveURL(new RegExp('session=' + b));
    await page.screenshot({ path: artifact('departed-' + info.project.name + '.png'), fullPage: true });
    await tab(page, 'changed').click();
    await expect(row(page, b)).toContainText('Left live view');
  } finally {
    held.resolve();
  }
});

async function visibility(page: Page, hidden: boolean) {
  await page.evaluate((value) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => value });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
}

test('hide pauses polls, immediate return compares one net change and preserves the log', async ({ page }, info) => {
  let calls = 0;
  page.on('request', (request) => {
    if (api(request.url())) calls++;
  });
  await open(page, ids.builders[4]);
  await inspector(page).getByText('Full observation log').click();
  await visibility(page, true);
  await expect(feed(page)).toContainText('Paused');
  const before = calls;
  const start = Date.now();
  builder(4, 'Unobserved intermediate state');
  // A full ordinary interval must pass with no request. Avoid advancing the server's clock.
  await page.waitForTimeout(5_600);
  expect(calls).toBe(before);
  builder(4, 'Checked the final reporting totals');
  const gate = deferred();
  await page.route('**/api/mission-control*', async (route) => {
    await gate.promise;
    await route.continue();
  });
  const resumed = page.waitForRequest((req) => api(req.url()), { timeout: 2_000 });
  const returning = Date.now();
  try {
    await visibility(page, false);
    await resumed;
    await expect(feed(page)).toContainText('Reconnecting');
    report('visibility-' + info.project.name, {
      visibilityEvent: 'document.hidden and visibilitychange',
      hiddenMs: returning - start,
      callsWhileHidden: 0,
      firstResumeRequestMs: Date.now() - returning,
    });
  } finally {
    gate.resolve();
  }
  await expect(inspector(page)).toContainText('Checked the final reporting totals');
  await expect(inspector(page)).toContainText('Changed during gap. Time unknown.');
  await expect(inspector(page)).toContainText('Checking the new reporting totals');
  await expect(inspector(page)).not.toContainText('Unobserved intermediate state');
  await expect(inspector(page).locator('details[open] summary')).toHaveText('Full observation log');
  await expect(tab(page, 'changed')).toContainText('01');
  await expect(row(page, ids.builders[4]).locator('svg pattern')).toHaveCount(1);
  await page.screenshot({ path: artifact('gap-' + info.project.name + '.png'), fullPage: true });
});

test('a hung read goes stale before the deadline, then times out once and recovers', async ({ page }, info) => {
  test.setTimeout(75_000);
  await open(page, ids.builders[2]);
  let calls = 0;
  let started = 0;
  const gate = deferred();
  const url = '**/api/mission-control*';
  await page.route(url, async (route) => {
    calls++;
    if (!started) started = Date.now();
    await gate.promise;
    await route.abort().catch(() => {});
  });
  try {
    // Wait for the ordinary five-second poll so the previous success is older than the pending request.
    await expect.poll(() => calls).toBe(1);
    await refresh(page).click();
    await refresh(page).click();
    await expect(feed(page)).toContainText('Stale', { timeout: 14_000 });
    const staleMs = Date.now() - started;
    await expect(feed(page)).toContainText('Failed', { timeout: 9_000 });
    const timeoutMs = Date.now() - started;
    await expect(page.getByText(/No response in 15 seconds/)).toBeVisible();
    await expect(inspector(page).getByRole('heading')).toHaveText('Memory read');
    await expect(rows(page)).toHaveCount(6);
    expect(timeoutMs).toBeGreaterThanOrEqual(14_500);
    expect(timeoutMs).toBeLessThan(18_000);
    expect(calls).toBe(1);
    report('timeout-' + info.project.name, { calls, staleMs, timeoutMs, extraRefreshClicks: 2 });
    await page.screenshot({ path: artifact('timeout-' + info.project.name + '.png'), fullPage: true });
  } finally {
    gate.resolve();
    await page.unroute(url);
  }
  await poll(page);
  await expect(inspector(page)).toContainText('Observation gap');
});

test('cold snapshot failure offers Fleet and retry with no invented sessions', async ({ page }, info) => {
  test.setTimeout(110_000);
  assertScratchDatabase(process.env);
  const dir = resolve(process.env.AGENTIC_OS_LISTED_ID_ROOT!);
  const fixture = dirname(dir);
  if (
    dirname(fixture) !== resolve(tmpdir()) ||
    !/^agentic-os-keel-[\w-]{6}$/.test(basename(fixture)) ||
    basename(dir) !== 'listed-root'
  )
    throw new Error('Expected harness-only input directory');
  const missing = dir + '-unavailable';
  renameSync(dir, missing);
  try {
    // A good list is cached for up to 60 seconds. Check the server-rendered route
    // itself, since the API and page may have separate module caches.
    const began = Date.now();
    await expect
      .poll(
        async () => {
          const doc = await page.request.get('/keel');
          return !(await doc.text()).includes('data-testid="rows"');
        },
        { timeout: 80_000, intervals: [5_000] },
      )
      .toBe(true);
    report('cold-' + info.project.name, { waitedForCacheMs: Date.now() - began });
    await page.goto('/keel');
    await expect(page.getByText('Session data unavailable. No snapshot to display.')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Open Fleet' })).toHaveAttribute('href', '/');
    await expect(page.getByRole('button', { name: 'Retry' })).toBeAttached();
    await expect(rows(page)).toHaveCount(0);
    await expect(page.locator('main')).not.toContainText('Ledger & taste');
    await page.screenshot({
      path: artifact('cold-' + info.project.name + '.png'),
      style: 'nextjs-portal{display:none!important}',
    });
  } finally {
    renameSync(missing, dir);
  }
  // Next's development error overlay is separate from the product's recovery action.
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(rows(page)).toHaveCount(6);
  await expect(inspector(page)).toContainText('Should the next trial');
  await expect(feed(page)).not.toContainText('Awaiting');
});

test('a disconnected browser keeps the selection and last known time', async ({ page, context }) => {
  await open(page, ids.builders[1]);
  const title = inspector(page).getByRole('heading');
  await expect(title).toHaveText('Factory contract');
  await context.setOffline(true);
  try {
    await refresh(page).click();
    await expect(feed(page)).toContainText('Failed');
    await expect(page.getByText(/Feed failed.*Last snapshot/)).toBeVisible();
    await expect(title).toHaveText('Factory contract');
  } finally {
    await context.setOffline(false);
  }
  await poll(page);
  await expect(title).toHaveText('Factory contract');
  await expect(inspector(page)).toContainText('Observation gap');
});
