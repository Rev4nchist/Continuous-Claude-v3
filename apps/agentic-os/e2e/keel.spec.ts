import { expect, type Page, type Request } from '@playwright/test';

import { PR } from './listed-id-fixtures';
import {
  api,
  artifact,
  builder,
  feed,
  ids,
  inspector,
  open,
  poll,
  report,
  roster,
  row,
  rows,
  tab,
  test,
} from './keel-fixture';
import { ask, makeBrief, writeState } from './state-fixture';

test('masked server paint joins six builders, a single Seat and independent requests', async ({ page }, info) => {
  test.setTimeout(120_000);
  if (info.project.name === 'chromium') await page.setViewportSize({ width: 1280, height: 800 });
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(error.name));
  builder(5, 'Review PR ' + PR + ' parsing tests');
  const first = page.waitForResponse((res) => api(res.url()));
  const now = Date.now();
  const doc = await open(page, '');
  const html = await doc.text();
  const poll = await first;
  expect(poll.request().method()).toBe('GET');
  expect(new URL(poll.url()).searchParams.get('session')).toBe(ids.builders[0]);
  expect(poll.headers()['cache-control']).toContain('no-store');
  const snapshot = await poll.json();
  expect(snapshot.cards).toHaveLength(7);
  expect(snapshot.detail.id).toBe(ids.builders[0]);
  expect(snapshot.active.recentlyEnded.some((session: { id: string }) => session.id === ids.ended)).toBe(true);
  expect(snapshot.seatFeed.bay.open.kind).toBe('pre-pr');
  expect(snapshot.seatFeed.seatWords.words).toHaveLength(1);
  expect(snapshot.ready.map((r: { sessionId: string }) => r.sessionId)).toEqual([ids.builders[0], ids.quiet]);
  expect(snapshot.ready[0].openAsks).toBe(2);
  expect(snapshot.ready[1].live).toBe(false);
  // Card fleet-floor-card-step-ask: the step text is scrubbed at the source, so the PR number is already "[pr]" before the mask runs.
  const reviewCard = snapshot.cards.find((c: { id: string }) => c.id === ids.builders[5]);
  expect(reviewCard.workSummary.text).toBe('Review [pr] parsing tests');
  expect(reviewCard.stepText).toBe('Review [pr] parsing tests');
  expect(html.includes('Review PR ' + PR)).toBe(false);
  const server = await page.evaluate((source) => {
    const doc = new DOMParser().parseFromString(source, 'text/html');
    return Array.from(doc.querySelectorAll('[data-session]')).map((el) => el.textContent);
  }, html);
  expect(server).toHaveLength(7);
  expect(server.join(' ')).toContain('Review [pr] parsing tests');
  expect(server.join(' ')).toContain('Checking rules against changed files');
  await expect(rows(page)).toHaveCount(6);
  await expect(page.locator('button[data-session="' + ids.owner + '"]')).toHaveCount(1);
  await expect(row(page, ids.builders[2])).toContainText('Waiting for the index rebuild');
  await expect(row(page, ids.builders[1])).not.toContainText('Superseded');
  await expect(inspector(page)).toContainText('Should the next trial include the two deferred checks?');
  await expect(inspector(page)).toContainText('2 open');
  await expect(inspector(page)).toContainText('Include both checks.');
  await expect(tab(page, 'requests')).toContainText('02');
  await expect(tab(page, 'blocked')).toContainText('01');
  await expect(tab(page, 'changed')).toContainText('00');
  expect(problems).toEqual([]);
  report('paint-' + info.project.name, {
    elapsedMs: Date.now() - now,
    htmlSessions: server.length,
    masked: true,
    requests: snapshot.ready.length,
    sourceStates: snapshot.sources.map((s: { id: string; status: string }) => [s.id, s.status]),
  });
  await page.screenshot({ path: artifact('paint-' + info.project.name + '.png'), fullPage: true });
  await row(page, ids.builders[2]).click();
  await expect(inspector(page)).toContainText('Measure read latency');
  await tab(page, 'requests').click();
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).first()).toContainText('Ledger & taste');
  await expect(rows(page).last()).toContainText('Quiet');
  await row(page, ids.quiet).click();
  await expect(inspector(page)).toContainText('Quiet session');
  await expect(inspector(page)).toContainText('Check the overnight sample?');
  await tab(page, 'all').click();
  await row(page, ids.builders[3]).click();
  await expect(inspector(page)).toContainText('96%');
  await expect(inspector(page)).not.toContainText('Decision required');
});

const screenshot = (page: Page, name: string) =>
  page.screenshot({
    path: artifact(name + '.png'),
    fullPage: true,
    // Exclude only Next's dev toolbar, which is absent from the installed build.
    style: 'nextjs-portal { display: none !important }',
  });

test('reference sizes, type, control targets and reading order', async ({ page }, info) => {
  const phone = info.project.name === 'phone';
  const sizes = phone
    ? [
        [390, 844],
        [320, 740],
      ]
    : [
        [1920, 1080],
        [1440, 900],
        [1366, 768],
        [1280, 800],
        [1024, 768],
      ];
  const measures = [];
  await open(page);
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    await page.mouse.move(1, 1);
    await page.evaluate(() => document.fonts.ready);
    await expect(rows(page)).toHaveCount(6);
    await expect(page.getByText('Reviewing the factory checks', { exact: true }).first()).toBeVisible();
    await expect(page.getByRole('link', { name: 'Fleet', exact: true })).toBeVisible();
    const metrics = await page.evaluate(() => {
      const list = [...document.querySelectorAll<HTMLElement>('[data-testid=rows] button')];
      const targets = [...document.querySelectorAll<HTMLElement>('main :is(button,input,summary,a)')]
        .filter((e) => e.getClientRects().length && e.getBoundingClientRect().height < 44)
        .map((e) => e.getAttribute('aria-label') || e.textContent?.trim().slice(0, 26));
      const heading = document.querySelector('aside h2')!;
      const work = list.map((e) => e.querySelector('[data-kind]')!.parentElement!);
      const left = list[0].getBoundingClientRect();
      const right = document.querySelector('aside')!.getBoundingClientRect();
      const font = (el: Element) => parseFloat(getComputedStyle(el).fontSize);
      return {
        overflow: document.documentElement.scrollWidth - innerWidth,
        rows: list.map((e) => Math.round(e.getBoundingClientRect().height)),
        lastBottom: list.at(-1)!.getBoundingClientRect().bottom,
        beforeInspector: right.top >= list.at(-1)!.getBoundingClientRect().bottom,
        sideBySide: right.left >= left.right,
        inspectorWidth: right.width,
        title: font(heading),
        jobs: work.map((el) => font(el)),
        clipped: work.filter((el) => el.scrollHeight > el.clientHeight + 1).length,
        mono: getComputedStyle(document.querySelector('#keel-mark')!.parentElement!).fontFamily,
        targets,
      };
    });
    measures.push({ width, height, ...metrics });
    report('layout-' + info.project.name, measures);
    await screenshot(page, 'keel-' + width);
    expect(metrics.overflow).toBeLessThanOrEqual(0);
    expect(metrics.jobs.every((n) => n >= 14)).toBe(true);
    expect(metrics.title).toBeGreaterThanOrEqual(26);
    expect(metrics.mono.toLowerCase()).toContain('jetbrains');
    expect(metrics.clipped).toBe(0);
    if (width >= 1280) {
      expect(metrics.sideBySide).toBe(true);
      expect(metrics.lastBottom).toBeLessThanOrEqual(height);
      expect(metrics.inspectorWidth).toBeGreaterThanOrEqual(322);
      expect(metrics.inspectorWidth).toBeLessThanOrEqual(450);
    } else expect(metrics.beforeInspector).toBe(true);
    if (phone) expect(metrics.targets).toEqual([]);
    if (width <= 1060) {
      const blocked = row(page, ids.builders[2]);
      await blocked.click();
      await expect(inspector(page)).toBeFocused();
      await expect(inspector(page)).toContainText('Measure read latency');
      await inspector(page).getByRole('button', { name: 'Back to session list' }).click();
      await expect(blocked).toBeFocused();
      await rows(page).first().click();
      await inspector(page).getByRole('button', { name: 'Back to session list' }).click();
      await page.evaluate(() => window.scrollTo(0, 0));
    }
  }
});

test('long task wraps at the 200 percent reflow viewport, including unbroken text', async ({
  browser,
  baseURL,
}, info) => {
  const phone = info.project.name === 'phone';
  const context = await browser.newContext({
    baseURL,
    viewport: phone ? { width: 320, height: 740 } : { width: 640, height: 400 },
    deviceScaleFactor: phone ? 1 : 2,
    reducedMotion: 'reduce',
    hasTouch: phone,
  });
  try {
    const page = await context.newPage();
    const long =
      'Compare the incoming report with the previous sample before the rerun. ' + 'longidentifier'.repeat(8);
    builder(1, long);
    await open(page, ids.builders[1]);
    await expect(inspector(page)).toContainText(long);
    await expect(row(page, ids.builders[1])).toContainText('Compare the incoming report');
    const metric = await page.evaluate(() => ({
      inner: innerWidth,
      ratio: devicePixelRatio,
      width: document.documentElement.scrollWidth,
      inspectorOverflow: document.querySelector('aside')!.scrollWidth - document.querySelector('aside')!.clientWidth,
    }));
    report('long-' + info.project.name, metric);
    expect(metric.width).toBe(metric.inner);
    expect(metric.inspectorOverflow).toBeLessThanOrEqual(1);
    await screenshot(page, phone ? 'long-320' : 'reflow-200');
    if (phone) {
      const scale = page.getByRole('slider');
      const box = (await scale.boundingBox())!;
      await scale.scrollIntoViewIfNeeded();
      const visible = (await scale.boundingBox())!;
      await page.touchscreen.tap(visible.x + box.width * 0.25, visible.y + visible.height / 2);
      await expect.poll(async () => Number(await scale.inputValue())).toBeLessThan(800);
    }
  } finally {
    await context.close();
  }
});

test('zero through 25 builders stay reachable with stable names, search and compact rows', async ({ page }, info) => {
  test.setTimeout(100_000);
  await roster(0, false);
  await open(page, '');
  await expect(rows(page)).toHaveCount(0);
  await expect(page.getByText('No live sessions')).toBeVisible();
  await expect(page.getByText('Seat unconfirmed')).toBeVisible();
  await tab(page, 'requests').click();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText('Quiet reviewer');
  await tab(page, 'all').click();
  for (const size of [1, 6, 7, 25]) {
    await roster(size);
    await poll(page);
    await expect(rows(page)).toHaveCount(size);
    const visibleIds = await rows(page).evaluateAll((elements) =>
      elements.map((el) => el.getAttribute('data-session')),
    );
    expect(visibleIds).toEqual(ids.builders.slice(0, size));
  }
  await page.getByRole('button', { name: 'Compact' }).click();
  if (info.project.name === 'chromium') {
    const height = (await rows(page).last().boundingBox())!.height;
    expect(height).toBeGreaterThanOrEqual(52);
    expect(height).toBeLessThanOrEqual(58);
  }
  for (const index of [1, 6, 24]) {
    const id = ids.builders[index];
    await row(page, id).click();
    await expect(inspector(page)).toContainText('#' + id.slice(0, 8));
    await expect(inspector(page)).toContainText(index === 1 ? 'Run the regression suite' : 'Report the result');
    await expect(page).toHaveURL(new RegExp('session=' + id));
  }
  const search = page.getByRole('searchbox');
  await search.fill('factory contract');
  await expect(rows(page)).toHaveCount(2);
  await search.fill('CCv3');
  await expect(rows(page)).toHaveCount(25);
  await search.fill('memory-index');
  await expect(rows(page)).toHaveCount(1);
  await expect(tab(page, 'requests')).toContainText('02');
  await search.press('a');
  await expect(tab(page, 'all')).toHaveAttribute('aria-pressed', 'true');
  await search.fill('memory-index');
  await poll(page);
  await expect(search).toHaveValue('memory-index');
  await page.getByRole('button', { name: /Clear.*24 hidden/ }).click();
  await expect(rows(page)).toHaveCount(25);
  await rows(page).last().scrollIntoViewIfNeeded();
  await screenshot(page, 'dense-' + info.project.name);
  await expect(rows(page).last()).toBeInViewport();
  await expect(page.locator('main')).toBeVisible();
});

test('A J K Enter Escape, marker boundaries and cleared requests preserve selection', async ({ page }) => {
  await open(page);
  await page.keyboard.press('a');
  await expect(tab(page, 'requests')).toHaveAttribute('aria-pressed', 'true');
  await expect(rows(page).first()).toBeFocused();
  await page.keyboard.press('j');
  await expect(rows(page).last()).toBeFocused();
  await page.keyboard.press('k');
  await page.keyboard.press('Enter');
  await expect(inspector(page)).toContainText('Ledger & taste');
  await page.keyboard.press('Escape');
  await expect(tab(page, 'all')).toHaveAttribute('aria-pressed', 'true');
  await expect(rows(page).first()).toBeFocused();
  const marker = page.getByRole('slider');
  await marker.press('Home');
  await expect.poll(async () => +(await marker.inputValue())).toBeLessThan(2);
  await marker.press('ArrowRight');
  await expect.poll(async () => +(await marker.inputValue())).toBeGreaterThan(56);
  await expect(marker).toHaveAttribute('aria-valuetext', /Central.*ago/);
  await page.getByRole('button', { name: 'Set mark now' }).click();
  await poll(page);
  await expect(tab(page, 'changed')).toContainText('00');
  builder(0, 'Run the agreed checks', true);
  await poll(page);
  await expect(tab(page, 'requests')).toContainText('01');
  await expect(inspector(page)).toContainText('Request cleared.');
  await expect(inspector(page).getByRole('heading')).toHaveText('Ledger & taste');
  await expect(tab(page, 'changed')).toContainText('01');
  await tab(page, 'changed').click();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first().locator('[aria-label*="changed since mark"]')).toHaveCount(1);
  await marker.press('End');
  await expect(tab(page, 'changed')).toContainText('00');
  await expect(inspector(page)).toContainText('Ledger & taste');
});

test('card and inspector agree on tasks, brief, empty and completed plans', async ({ page, request }) => {
  const empty = ids.builders[3],
    completed = ids.builders[4];
  writeState(empty, { chip: 'waiting-on-dave', brief: makeBrief({ goal: 'Check availability' }) });
  writeState(completed, { chip: 'done', tasks: [{ id: 'A', subject: 'Deliver checks', status: 'completed' }] });
  writeState(ids.builders[2], {
    chip: 'blocked',
    brief: makeBrief({
      goal: 'Report the blocker',
      ask: [ask('Which report should I use?', undefined, { source: 'parsed' })],
    }),
  });
  await open(page, empty);
  await expect(inspector(page)).toContainText('No plan reported');
  await expect(inspector(page)).toContainText('Unknown');
  await expect(inspector(page)).toContainText('Waiting status');
  await row(page, ids.builders[2]).click();
  await expect(inspector(page)).toContainText('Blocked');
  await expect(inspector(page)).toContainText('Parsed request');
  await expect(inspector(page)).toContainText('Reason unknown');
  for (const [index, source, total, done, unproven] of [
    [0, 'brief', 5, 3, 2],
    [1, 'tasks', 7, 4, 3],
    [3, 'none', 0, 0, 0],
    [4, 'tasks', 1, 1, 1],
  ] as const) {
    const id = ids.builders[index];
    const response = await request.get('/api/mission-control?session=' + id);
    const data = await response.json();
    const card = data.cards.find((c: { id: string }) => c.id === id);
    const counts = { planDone: done, planTotal: total, unproven };
    expect(card).toMatchObject(counts);
    expect(data.detail).toMatchObject({ id, planSource: source, ...counts });
    if (index < 2) {
      expect(card.workSummary).toMatchObject({ kind: 'doing', source });
      expect(data.detail.steps.find((s: { status: string }) => s.status === 'doing').text).toBe(
        card.workSummary.text,
      );
    } else expect(card.workSummary).toBeNull();
  }
});

for (const size of [6, 25]) {
  test('one in-flight GET over three ordinary polls with ' + size + ' builders', async ({ page }, info) => {
    test.setTimeout(100_000);
    await roster(size);
    const timings: number[] = [];
    const startTimes: number[] = [];
    const flights = new Map<Request, number>();
    const selected = new Set<string | null>();
    let peak = 0;
    let errors = 0;
    page.on('request', (request) => {
      if (!api(request.url())) return;
      if (request.method() !== 'GET') errors++;
      selected.add(new URL(request.url()).searchParams.get('session'));
      startTimes.push(Date.now());
      flights.set(request, Date.now());
      peak = Math.max(peak, flights.size);
    });
    page.on('requestfinished', (request) => {
      if (!flights.has(request)) return;
      timings.push(Date.now() - flights.get(request)!);
      flights.delete(request);
    });
    page.on('requestfailed', (request) => {
      if (flights.delete(request)) errors++;
    });
    const start = Date.now();
    await open(page, ids.builders[1]);
    const ready = Date.now() - start;
    await expect(rows(page)).toHaveCount(size);
    await expect.poll(() => timings.length).toBe(1);
    const changedAt = Date.now();
    const message = 'Validating the incoming update for ' + size + ' builders';
    builder(1, message);
    await expect(row(page, ids.builders[1])).toContainText(message, { timeout: 10_000 });
    const updateMs = Date.now() - changedAt;
    await expect(inspector(page)).toContainText(message);
    await expect.poll(() => timings.length, { timeout: 20_000 }).toBe(4);
    const intervals = startTimes.slice(1).map((t, i) => t - startTimes[i]);
    report('polls-' + size + '-' + info.project.name, {
      builders: size,
      pageAndFirstResponseMs: ready,
      firstFetchMs: timings[0],
      normalPollMs: timings.slice(1),
      startIntervalsMs: intervals,
      peak,
      errors,
      selectedIds: selected.size,
      updateMs,
    });
    expect(updateMs).toBeLessThanOrEqual(10_000);
    expect(peak).toBe(1);
    expect(errors).toBe(0);
    expect([...selected]).toEqual([ids.builders[1]]);
    expect(intervals.every((t) => t > 4_000 && t < 6_500)).toBe(true);
    await expect(feed(page)).not.toContainText('Failed');
  });
}

test('an older Seat request stays reachable, and disclosures keep unrelated counts separate', async ({ page }) => {
  const at = Date.now() - 57 * 60_000;
  writeState(ids.owner, {
    at,
    chip: 'waiting-on-dave',
    brief: makeBrief({
      updatedAt: at,
      goal: 'Coordinate the builders',
      ask: [ask('Review the order of the checks?')],
    }),
  });
  const first = page.waitForResponse((r) => api(r.url()));
  await open(page, 'not-a-session');
  const response = await first;
  expect(new URL(response.url()).searchParams.get('session')).toBe(ids.owner);
  await expect(inspector(page).getByRole('heading')).toHaveText('Program Seat');
  await expect(rows(page)).toHaveCount(6);
  await expect(row(page, ids.owner)).toHaveCount(0);
  await expect(tab(page, 'requests')).toContainText('03');
  await feed(page).click();
  const sources = page.getByRole('region', { name: 'Feed sources' });
  await expect(sources).toContainText('Last healthy');
  await sources.getByText('Seat reports and heavy runs').click();
  await expect(sources).toContainText('Slot order unknown');
  await expect(sources).toContainText('pre-pr');
  await sources.getByText('Other decisions, lane questions and reminders').click();
  await expect(sources).toContainText('Open decisions');
  await poll(page);
  await expect(sources.locator('details[open]')).toHaveCount(2);
  await feed(page).click();
  await page.keyboard.press('a');
  await expect(rows(page).first()).toHaveAttribute('data-session', ids.owner);
  await expect(rows(page)).toHaveCount(3);
  await expect(inspector(page)).toContainText('Review the order of the checks?');
  await inspector(page).getByText('Plan, lanes and proof').click();
  await expect(inspector(page).getByRole('link')).toHaveAttribute('href', '/?view=sessions&session=' + ids.owner);
  await expect(inspector(page)).toContainText('re-program');
});

test('an empty live window shows real sources, then selects only the first arrival', async ({ page }, info) => {
  await roster(0, false);
  writeState(ids.quiet, { chip: 'idle' });
  await open(page, '');
  await expect(rows(page)).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'No live sessions' })).toBeVisible();
  await expect(page.getByText(/Live window.*15 min/i)).toBeVisible();
  await expect(inspector(page).getByRole('heading', { name: 'Source status' })).toBeVisible();
  await expect(inspector(page)).toContainText('Live roster');
  await expect(inspector(page)).toContainText('Recent Seat reports');
  await expect(tab(page, 'requests')).toContainText('00');
  await screenshot(page, 'empty-' + info.project.name);
  await roster(1, true);
  await poll(page);
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toHaveAttribute('aria-pressed', 'true');
  await expect(inspector(page)).toContainText('Include both checks.');
  await expect(tab(page, 'changed')).toContainText('02');
  await expect(inspector(page)).not.toContainText('Source status');
});
