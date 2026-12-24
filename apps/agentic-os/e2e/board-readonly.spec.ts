import { expect, test, type APIRequestContext, type APIResponse, type Locator, type Page } from '@playwright/test';
import { Client } from 'pg';

import { TOKEN, countDeep, countListed, maskDeep, maskText, readIdList, readerView } from '../../../scripts/coordination/board-mask.mjs';
import { readActivity, readBoard, readCard } from '../../../scripts/coordination/board-read.mjs';
import { COMMENT, DM_TEXT, PR, SHA } from '../../../scripts/coordination/fixtures/leak-corpus.mjs';

/**
 * Browser checks of the read-only /board page and its route GET /api/board (card board-mcp-p2-app-read-only). Written from the build contract
 * before the page existed, by another builder than the page. Runs in both projects: chromium (1280 px) and phone (390 px).
 *
 * Runs ONLY through the scratch harness, with this file named in the command (the harness seeds the two boards only then):
 *   node e2e/harness/run-scratch.mjs -- e2e/board-readonly.spec.ts
 *
 * Every expected list comes from the real scripts/coordination/board-read.mjs on the same scratch database, masked by the real board-mask.mjs.
 * No column rule and no mask rule is copied here. Every listed id is made up. A failed leak check names the kind of leak, never the text.
 *
 * Each test names the source change that breaks it. NOT covered here: the 503 answers (they need a server with a broken id list or no database),
 * the keys j, k and g, the pr-tap rows, what the command bar lists, and a hidden tab that
 * must not poll.
 */

const need = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set: run this spec with node e2e/harness/run-scratch.mjs -- e2e/board-readonly.spec.ts`);
  return value;
};

test.skip(!Object.keys(process.env).some((k) => k.startsWith('E2E_RD_')), 'runs only through the scratch harness run-scratch.mjs (no E2E_RD_* variable is set)');
test.describe.configure({ timeout: 120_000 }); // the dev server compiles the page and the route on the first hit

type Board = Awaited<ReturnType<typeof readBoard>>;
type LaneView = { id: string; openable: boolean; remind_state?: string | null };
type BoardAnswer = {
  as_of: string; project: string; totals: unknown; truncated: boolean;
  columns: Record<string, LaneView[]>; scheduled: LaneView[]; done: LaneView[];
};

const COLUMNS = ['progress', 'next', 'waiting', 'blocked', 'later'] as const;
const VIEWS = { columns: 'board-columns', list: 'board-list', 'needs-dave': 'needs-dave-view', activity: 'board-activity-view' } as const;
const PHONE_MAX = 640;

let client: Client;
let ids: string[];
let env: Record<'board' | 'otherBoard' | 'otherCard' | 'otherCanary' | 'ownerSid' | 'deps' | 'depMet' | 'depOpen' | 'plain' | 'leakTitle' | 'leakId' | 'remindNeeds' | 'remindAcked', string>;
const db = { query: (text: string, values?: unknown[]) => client.query(text, values) };
const maskOne = (text: string): string => maskText(text, ids).text;
const noName = () => null;

test.beforeAll(async () => {
  env = {
    board: need('E2E_BR_BOARD'), otherBoard: need('E2E_BR_OTHER_BOARD'), otherCard: need('E2E_BR_OTHER_CARD'), otherCanary: need('E2E_BR_OTHER_CANARY'),
    ownerSid: need('E2E_BR_OWNER_SID'), deps: need('E2E_BR_DEPS_CARD'), depMet: need('E2E_BR_DEP_MET'), depOpen: need('E2E_BR_DEP_OPEN'),
    plain: need('E2E_BR_PLAIN_CARD'), leakTitle: need('E2E_BR_LEAK_TITLE_CARD'), leakId: need('E2E_BR_LEAK_ID_CARD'),
    remindNeeds: need('E2E_BR_REMIND_NEEDS'), remindAcked: need('E2E_BR_REMIND_ACKED'),
  };
  ids = readIdList(need('AGENTIC_OS_LISTED_ID_ROOT')); // the list that the server under test reads
  expect([PR, COMMENT, SHA].every((id) => ids.includes(id)), 'control: the planted ids stand in the list of the server').toBe(true);
  client = new Client({ connectionString: need('AGENTIC_OS_DATABASE_URL') }); // playwright.config.ts refuses a url that is not a scratch database
  await client.connect();
});
test.afterAll(async () => { await client?.end(); });

// ---------------------------------------------------------------- what the real module says

/** The board as the page may show it: the real read with the mask, then maskDeep on the whole answer. */
async function expectedBoard(): Promise<Board> {
  const raw = await readBoard(db, { project: env.board, done: true, nameOf: noName, mask: maskOne });
  return maskDeep(raw, ids).value as Board;
}

/** All rows of the lane table and the number of events: equal before and after means that nothing was written. */
async function databaseState(): Promise<unknown> {
  const { rows } = await client.query(`SELECT (SELECT md5(string_agg(l::text, '|' ORDER BY l.id)) FROM agentic_os.lane l) AS lanes,
    (SELECT count(*)::int FROM agentic_os.lane_event) AS events`);
  return rows[0];
}

/** The id of the one direct message of the board. */
async function directMessageId(): Promise<string> {
  const { rows } = await client.query('SELECT id, body FROM agentic_os.lane_event WHERE project_key = $1 AND to_session_id IS NOT NULL', [env.board]);
  expect(rows.map((r) => r.body), 'control: the board has one direct message').toEqual([DM_TEXT]);
  return String(rows[0].id);
}

// ---------------------------------------------------------------- the route

const apiUrl = (query: Record<string, string>): string => `/api/board?${new URLSearchParams(query)}`;
const isBoardApi = (url: string): boolean => new URL(url).pathname === '/api/board';
const isBoardPart = (url: string): boolean => isBoardApi(url) && (new URL(url).searchParams.get('part') ?? 'board') === 'board';

async function boardAnswer(request: APIRequestContext): Promise<BoardAnswer> {
  const answer = await request.get(apiUrl({ project: env.board }));
  expect(answer.status()).toBe(200);
  expect(answer.headers()['cache-control']).toContain('no-store');
  return answer.json();
}

const laneIds = (lanes: LaneView[]): string[] => lanes.map((l) => l.id);

/** The kinds of leak in a text that left the server. Never the text itself: a failed check must not print an id. */
function leaksIn(text: string): string[] {
  const found: string[] = [];
  if (countListed(text, ids) + countListed(readerView(text), ids) > 0) found.push('a listed id');
  if (text.includes(COMMENT.slice(0, 7))) found.push('the first part of a listed id that a cut went through');
  if (text.includes(DM_TEXT)) found.push('the text of a direct message');
  if (text.includes(env.ownerSid)) found.push('a full session id');
  if (text.includes(env.otherCanary) || text.includes(env.otherCard)) found.push('a card of another board');
  return found;
}

/** leaksIn, and for JSON also the ids that only the parsed values show (a line break, an escape). */
function leaksInAnswer(body: string): string[] {
  let value: unknown = null;
  try { value = JSON.parse(body); } catch { return leaksIn(body); }
  return countDeep(value, ids) > 0 ? [...leaksIn(body), 'a listed id in a parsed value'] : leaksIn(body);
}

const sameAnswer = async (answer: APIResponse) => ({
  status: answer.status(), body: (await answer.body()).toString('base64'), type: answer.headers()['content-type'], cache: answer.headers()['cache-control'],
});

// ---------------------------------------------------------------- the page

/** Opens the page of a board and waits for its first good poll. After that poll the page has its handlers: a click before it does nothing. */
async function openBoard(page: Page): Promise<void> {
  const [poll] = await Promise.all([
    page.waitForResponse((r) => isBoardPart(r.url()) && r.ok(), { timeout: 90_000 }),
    page.goto(`/board?project=${env.board}`),
  ]);
  expect(new URL(poll.url()).searchParams.get('project'), 'the page polls the board of its address').toBe(env.board);
  await expect(page.getByTestId('board-app')).toBeVisible();
}

const tab = (page: Page, id: keyof typeof VIEWS): Locator => page.locator(`[data-testid="board-tab"][data-tab="${id}"]`);
const column = (page: Page, key: string): Locator => page.locator(`[data-testid="board-col"][data-col="${key}"]`);
const card = (page: Page, id: string): Locator => page.locator(`[data-testid="board-card"][data-lane-id="${id}"]`);
const attrs = (rows: Locator, name: string): Promise<(string | null)[]> => rows.evaluateAll((els, n) => els.map((el) => el.getAttribute(n)), name);
const cardIds = (section: Locator): Promise<(string | null)[]> => attrs(section.getByTestId('board-card'), 'data-lane-id');
const isPhone = (page: Page): boolean => (page.viewportSize()?.width ?? 1280) < PHONE_MAX;

async function openView(page: Page, id: keyof typeof VIEWS): Promise<Locator> {
  await tab(page, id).click();
  const view = page.getByTestId(VIEWS[id]);
  await expect(view).toBeVisible();
  return view;
}

/** Opens a section that is closed (contract 5a.3): a summary, or a button with aria-expanded="false". A toggle inside a card is not the section's. */
async function openSection(section: Locator): Promise<void> {
  await section.evaluate((el) => {
    const closed = [...el.querySelectorAll<HTMLElement>('details:not([open]) > summary, button[aria-expanded="false"]')];
    closed.find((toggle) => toggle.closest('[data-testid="board-card"]') === null)?.click();
  });
}

async function openAllSections(page: Page): Promise<void> {
  for (const key of COLUMNS) await openSection(column(page, key));
  await openSection(page.getByTestId('board-scheduled'));
  await openSection(page.getByTestId('board-done'));
}

/** The requests of the page that are no read. The dev server's own calls are left out. */
function watchWrites(page: Page): string[] {
  const writes: string[] = [];
  page.on('request', (r) => {
    const { pathname } = new URL(r.url());
    if (!['GET', 'HEAD'].includes(r.method()) && !pathname.startsWith('/__next') && !pathname.startsWith('/_next')) writes.push(`${r.method()} ${pathname}`);
  });
  return writes;
}

/** A time as the page may write it in Central time: "3:24", "03:24" or "15:24". */
function centralTime(iso: string): RegExp {
  const parts = (cycle: 'h12' | 'h23') => Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit', hourCycle: cycle }).formatToParts(new Date(iso)).map((p) => [p.type, p.value]),
  );
  const h12 = String(Number(parts('h12').hour));
  const h23 = String(Number(parts('h23').hour));
  return new RegExp(`(?<![\\d:])(?:0?${h12}|0?${h23}):${parts('h12').minute}(?!\\d)`);
}

/** Every number whose key names a note, a proposal or a comment. These counts have no table yet, so no answer may hold a number there. */
function numbersOfMissingTables(value: unknown, key = ''): string[] {
  if (typeof value === 'number') return /note|proposal|comment|unacked/i.test(key) ? [`${key}=${value}`] : [];
  if (value === null || typeof value !== 'object') return [];
  if (Array.isArray(value)) return value.flatMap((v) => numbersOfMissingTables(v, key));
  return Object.entries(value).flatMap(([k, v]) => numbersOfMissingTables(v, k));
}

// ================================================================ the route

test.describe('GET /api/board (BA)', () => {
  test('BA1 each list of the answer holds the lanes that readBoard gives, in its order', async ({ request }) => {
    // Breaks when the route sorts, filters or places lanes by a rule of its own, drops one of two lanes with the same masked id, or shows a lane twice.
    const expected = await expectedBoard();
    for (const key of COLUMNS) expect(expected.columns[key].length, `control: the seed has a lane in ${key}`).toBeGreaterThan(0);
    expect(expected.columns.next.slice(0, 2), 'control: the cards of the run order stand first').toEqual(
      expected.lanes.filter((l) => l.order_place !== null).sort((a, b) => a.order_place! - b.order_place!).map((l) => l.id));
    const answer = await boardAnswer(request);
    expect(answer.project).toBe(env.board);
    for (const key of COLUMNS) expect(laneIds(answer.columns[key]), key).toEqual(expected.columns[key]);
    expect(laneIds(answer.scheduled)).toEqual(expected.scheduled);
    expect(laneIds(answer.done)).toEqual(expected.done!.map((l) => l.id));
    expect(answer.totals).toMatchObject(expected.totals);
    expect(answer.truncated).toBe(expected.truncated);
    const byDefault = await request.get('/api/board');
    expect((await byDefault.json()).project, 'the board with no project in the address').toBe('continuous-claude');
  });

  test('BA2 no answer holds a planted id, a direct message, a full session id or a card of another board', async ({ request }) => {
    // Breaks when a mask step is left out, a text is cut before the mask, a read shows direct messages, or an error text repeats the input.
    const raw = await readBoard(db, { project: env.board, done: true, nameOf: noName });
    expect(countDeep(raw, ids), 'control: the seed has planted ids').toBeGreaterThan(0);
    const dmId = await directMessageId();
    const cards = [...raw.lanes, ...raw.done!].map((l) => ({ part: 'card', project: env.board, card: l.id }));
    const queries: Record<string, string>[] = [
      { project: env.board }, { part: 'activity', project: env.board }, { part: 'activity', project: env.board, after: '1' }, ...cards,
      { project: `PR ${PR}` }, { part: 'card', project: env.board, card: `#${PR}` }, { part: 'activity', project: env.board, after: `x${COMMENT}` },
      { part: 'card', project: env.board, card: `br-none-${COMMENT}` },
    ];
    for (const [i, query] of queries.entries()) {
      const answer = await request.get(apiUrl(query));
      const body = await answer.text();
      expect(leaksInAnswer(body), `query ${i} (part ${query.part ?? 'board'}, status ${answer.status()})`).toEqual([]);
      expect(body.includes(`"id":"${dmId}"`), `query ${i}: the row of the direct message`).toBe(false);
    }
    const planted = await request.get(apiUrl({ part: 'card', project: env.board, card: env.leakTitle }));
    expect(planted.status(), 'control: the card with planted texts is answered').toBe(200);
    expect(await planted.text(), 'control: its texts are masked, not left out').toContain(TOKEN);
  });

  test('BA3 a card of the other board answers with the same bytes as a card that does not exist', async ({ request }) => {
    // Breaks when the route looks a card up without its board, or says "on another board" in the text, the status or a header.
    const get = async (project: string, id: string) => sameAnswer(await request.get(apiUrl({ part: 'card', project, card: id })));
    expect((await get(env.otherBoard, env.otherCard)).status, 'control: the card exists on its own board').toBe(200);
    const none = await get(env.board, 'br-no-such-card');
    expect(none.status).toBe(404);
    expect(await get(env.board, env.otherCard)).toEqual(none);
    expect(await get(env.otherBoard, env.plain), 'the same in the other direction').toEqual(none);
    expect(await get(env.board, maskOne(env.leakId)), 'a masked id is no card').toEqual(none);
  });

  test('BA4 an input that breaks its pattern gives 400 with one fixed text that does not repeat it', async ({ request }) => {
    // Breaks when a bad key falls back to the default board, reaches the database, or stands in the answer.
    const canary = 'ZzInputCanary';
    const bad: Record<string, Record<string, string>[]> = {
      project: ['', canary, '-lead', 'two words', '../board', `a'; ${canary}--`, `a${'b'.repeat(64)}`].map((project) => ({ project })),
      card: ['', canary, '-lead', '../card', `a'; ${canary}--`].map((id) => ({ part: 'card', project: env.board, card: id })),
      after: [canary, '-1', '0', '1.5', '1'.repeat(19)].map((after) => ({ part: 'activity', project: env.board, after })),
    };
    for (const [field, queries] of Object.entries(bad)) {
      const bodies = new Set<string>();
      for (const [i, query] of queries.entries()) {
        const answer = await request.get(apiUrl(query));
        const body = await answer.text();
        expect(answer.status(), `${field}, input ${i}`).toBe(400);
        expect(body.toLowerCase(), `${field}, input ${i} is repeated`).not.toContain(canary.toLowerCase());
        bodies.add(body);
      }
      expect(bodies.size, `${field}: one fixed text for every bad input`).toBe(1);
    }
    const empty = await request.get(apiUrl({ project: 'br-board-with-no-lane' }));
    expect(empty.status(), 'control: a good key with no lane is no bad input').toBe(200);
    expect(Object.values((await empty.json()).columns).flat()).toEqual([]);
  });

  test('BA5 POST, PUT, PATCH and DELETE are refused, and nothing is written', async ({ request }) => {
    // Breaks when the route file exports another method than GET.
    const before = await databaseState();
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const answer = await request.fetch(apiUrl({ part: 'card', project: env.board, card: env.plain }), { method, data: { state: 'done', note: 'x' } });
      expect(answer.status(), method).toBe(405);
    }
    expect(await databaseState()).toEqual(before);
  });
});

// ================================================================ the page

test.describe('the /board page (BP)', () => {
  test('BP1 each column shows the lanes that readBoard gives, with its count and the run order', async ({ page }) => {
    // Breaks when the page places a lane by its state or its band, hides one, or counts only what it draws.
    const expected = await expectedBoard();
    await openBoard(page);
    expect(await attrs(page.getByTestId('board-col'), 'data-col')).toEqual([...COLUMNS]);
    await openAllSections(page);
    for (const key of COLUMNS) {
      await expect.poll(() => cardIds(column(page, key)), { message: key }).toEqual(expected.columns[key]);
      const count = (await column(page, key).getByTestId('board-col-count').innerText()).match(/\d+/)?.[0];
      expect(count, `the count of ${key}`).toBe(String(expected.totals.by_column[key]));
    }
    const places = expected.columns.next.map((id) => expected.lanes.find((l) => l.id === id)!.order_place);
    const shown = await attrs(column(page, 'next').getByTestId('board-card'), 'data-order-place');
    expect(shown.map((v) => (v ? Number(v) : null)), 'the places of the run order').toEqual(places);
    await expect.poll(() => attrs(page.getByTestId('board-scheduled').locator('[data-lane-id]'), 'data-lane-id')).toEqual(expected.scheduled);
    await expect.poll(() => attrs(page.getByTestId('board-done').locator('[data-lane-id]'), 'data-lane-id')).toEqual(expected.done!.map((l) => l.id));
  });

  test('BP2 Needs Dave shows the waiting lanes and the reminder that needs Dave, not the acked one', async ({ page }) => {
    // Breaks when the view takes only the waiting column, every scheduled row, or a reminder in any state.
    const expected = await expectedBoard();
    const byId = new Map(expected.lanes.map((l) => [l.id, l]));
    const reminders = expected.scheduled.filter((id) => byId.get(id)!.remind_state === 'needs_dave');
    expect(reminders, 'control: the seed has the reminder').toEqual([env.remindNeeds]);
    expect(expected.scheduled.length, 'control: another scheduled row does not need Dave').toBeGreaterThan(1);
    expect(byId.get(env.remindAcked)?.remind_state, 'control: the seed has the acked one').toBe('acked');
    await openBoard(page);
    const view = await openView(page, 'needs-dave');
    const rows = (kind: string) => view.locator(`[data-testid="needs-dave-row"][data-kind="${kind}"]`);
    await expect.poll(async () => (await attrs(rows('lane'), 'data-lane-id')).sort()).toEqual([...expected.columns.waiting].sort());
    await expect.poll(() => attrs(rows('reminder'), 'data-lane-id')).toEqual(reminders);
    await expect(rows('reminder')).toContainText('Reminder needs Dave');
    await expect(rows('reminder'), 'the due time in Central time').toContainText(centralTime(byId.get(env.remindNeeds)!.due_at!));
    await expect(view.locator(`[data-lane-id="${env.remindAcked}"]`)).toHaveCount(0);
  });

  test('BP3 a card cannot be dragged', async ({ page }) => {
    // Breaks when a card gets draggable, becomes a link (a browser drags links), or a drag library moves it. Also when a drop writes.
    const writes = watchWrites(page);
    const before = await databaseState();
    await openBoard(page);
    await openAllSections(page);
    await expect(page.locator('[data-testid="board-app"] [draggable="true"]')).toHaveCount(0);
    const draggable = await page.getByTestId('board-card').evaluateAll((els) => els.filter((el) => (el as HTMLElement).draggable).length);
    expect(draggable, 'cards that the browser can drag').toBe(0);
    await page.evaluate(() => {
      document.addEventListener('dragstart', () => { document.documentElement.dataset.dragStarted = 'yes'; }, true);
    });
    const source = card(page, env.plain);
    await source.scrollIntoViewIfNeeded();
    const columnsBefore = await Promise.all(COLUMNS.map((key) => cardIds(column(page, key))));
    await source.hover();
    const box = (await source.boundingBox())!;
    const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const height = page.viewportSize()?.height ?? 720;
    const target = isPhone(page) ? null : (await column(page, 'blocked').boundingBox())!;
    const to = { x: target ? target.x + target.width / 2 : from.x, y: from.y > height / 2 ? from.y - 200 : from.y + 200 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 12 });
    const during = (await source.boundingBox())!;
    await page.mouse.up();
    expect(Math.hypot(during.x - box.x, during.y - box.y), 'px that the card went with the mouse (a press style may move it a little)').toBeLessThan(10);
    expect(await page.evaluate(() => document.documentElement.dataset.dragStarted ?? 'no'), 'a drag started').toBe('no');
    expect(await Promise.all(COLUMNS.map((key) => cardIds(column(page, key))))).toEqual(columnsBefore);
    expect(writes).toEqual([]);
    expect(await databaseState()).toEqual(before);
  });

  test('BP4 no view of the page holds a planted id, a direct message, a full session id or a card of another board', async ({ page, request }) => {
    // Breaks when the first server paint skips the mask, or the page shows a raw field of an answer.
    const bodies: Promise<string>[] = [];
    page.on('response', (r) => { if (isBoardApi(r.url())) bodies.push(r.text().catch(() => '')); });
    const dmId = await directMessageId();
    const expected = await expectedBoard();
    const firstPaint = await request.get(`/board?project=${env.board}`);
    expect(leaksIn(await firstPaint.text()), 'the first server paint').toEqual([]);
    await openBoard(page);
    await openAllSections(page);
    const masked = maskOne(env.leakId);
    await expect(card(page, masked), 'control: both lanes with a planted id are on the page').toHaveCount(expected.lanes.filter((l) => l.id === masked).length);
    const check = async (label: string) => {
      expect(leaksIn(await page.content()), `${label}: the document`).toEqual([]);
      expect(leaksIn(await page.locator('body').innerText()), `${label}: the text`).toEqual([]);
    };
    await check('columns');
    await card(page, env.leakTitle).click();
    await expect(page.getByTestId('card-detail')).toHaveAttribute('data-lane-id', env.leakTitle);
    await expect(page.getByTestId('card-session-note'), 'control: the note is masked, not left out').toContainText(TOKEN);
    await check('card detail');
    await page.getByTestId('card-detail-close').click();
    await openView(page, 'list');
    await check('list');
    await openView(page, 'needs-dave');
    await check('needs-dave');
    const activity = await openView(page, 'activity');
    const events = (await readActivity(db, { project: env.board, nameOf: noName, mask: maskOne })).events.map((e) => e.id);
    await expect.poll(async () => (await attrs(activity.getByTestId('board-activity-row'), 'data-event-id')).sort()).toEqual([...events].sort());
    expect(events, 'control: the real read has no direct message').not.toContain(dmId);
    await check('activity');
    const answers = await Promise.all(bodies);
    expect(answers.filter((b) => b !== '').length, 'control: answers were read').toBeGreaterThan(0);
    expect(answers.flatMap(leaksInAnswer), 'the answers that the page got').toEqual([]);
  });

  test('BP5 a card whose id was masked does not open, and every other card can', async ({ page }) => {
    // Breaks when openable is not worked out from the masked id, or when the card ignores it on a click or on Enter.
    const asked: string[] = [];
    page.on('request', (r) => { if (isBoardApi(r.url()) && new URL(r.url()).searchParams.get('part') === 'card') asked.push(new URL(r.url()).searchParams.get('card') ?? ''); });
    await openBoard(page);
    await openAllSections(page);
    const flags = await page.getByTestId('board-card').evaluateAll((els) => els.map((el) => [el.getAttribute('data-lane-id'), el.getAttribute('data-openable')]));
    for (const [id, openable] of flags) expect(openable, `data-openable of ${id}`).toBe(String(!id!.includes(TOKEN)));
    const closed = card(page, maskOne(env.leakId)).first();
    await closed.scrollIntoViewIfNeeded();
    await closed.click({ force: true }); // force: a disabled card is a good answer too
    await expect(page.getByTestId('card-detail')).toBeHidden();
    await closed.focus();
    if (await closed.evaluate((el) => el === document.activeElement)) await page.keyboard.press('Enter');
    await expect(page.getByTestId('card-detail')).toBeHidden();
    // A normal card opens after it. So the page did take clicks, and its answer came later than any answer for the masked card.
    await card(page, env.plain).click();
    await expect(page.getByTestId('card-detail')).toHaveAttribute('data-lane-id', env.plain);
    expect([...new Set(asked)], 'the cards that the page asked for').toEqual([env.plain]);
  });

  test('BP6 a count that is null says "later" and never 0', async ({ page, request }) => {
    // Breaks when null becomes 0 on the server (?? 0, Number(null)) or in the page, or when the page tests the schema number and not the count.
    test.slow(); // it waits for polls
    const answer = await boardAnswer(request);
    const expected = await expectedBoard();
    expect(expected.totals.unacked_notes, 'control: the real read has no such count yet').toBeNull();
    expect(numbersOfMissingTables(answer), 'counts of tables that do not exist').toEqual([]);
    let schema7 = 0;
    await page.route((url) => isBoardPart(url.href), async (route) => {
      if (schema7 === 0) return route.continue();
      const real = await route.fetch();
      schema7 += 1;
      return route.fulfill({ response: real, json: { ...(await real.json()), schema: 7 } });
    });
    await openBoard(page);
    await openAllSections(page);
    const checkCounts = async (label: string) => {
      const counts = await page.getByTestId('board-count').evaluateAll((els) => els.map((el) => ({ of: el.getAttribute('data-count'), state: el.getAttribute('data-state'), text: el.textContent ?? '' })));
      expect(counts.length, `${label}: control, the page shows counts`).toBeGreaterThan(0);
      expect(counts.filter((c) => c.state !== 'later' || /\d/.test(c.text)), label).toEqual([]);
      return counts.map((c) => c.of);
    };
    const onCards = await checkCounts('columns');
    await card(page, env.plain).click();
    await expect(page.getByTestId('card-detail')).toBeVisible();
    const all = new Set([...onCards, ...(await checkCounts('card detail'))]);
    expect([...all].sort()).toEqual(['comments', 'open-notes', 'open-proposals']);
    await page.getByTestId('card-detail-close').click();
    schema7 = 1; // from now on the answers say schema 7, and the counts stay null
    await expect.poll(() => schema7, { timeout: 60_000, message: 'two polls with schema 7' }).toBeGreaterThan(2);
    await checkCounts('schema 7 with null counts');
  });

  test('BP7 a failed poll keeps the cards and says from what time they are', async ({ page }) => {
    // Breaks when an error clears the data, shows only an error page, or gives the time of the failure (or no time) in place of the time of the data.
    test.slow(); // it waits for polls
    let fail: 'status' | 'network' | null = null;
    let failed = 0;
    let lastGood = '';
    page.on('response', async (r) => {
      if (isBoardPart(r.url()) && r.ok()) lastGood = ((await r.json().catch(() => null)) as BoardAnswer | null)?.as_of ?? lastGood;
    });
    await page.route((url) => isBoardPart(url.href), async (route) => {
      if (fail === null) return route.continue();
      failed += 1;
      if (fail === 'network') return route.abort('connectionrefused');
      return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'scratch failure' }) });
    });
    await openBoard(page);
    const banner = page.getByTestId('board-stale-banner');
    await expect(banner).toBeHidden();
    await expect.poll(() => lastGood, { message: 'control: the time of the first good answer' }).not.toBe('');
    const before = await cardIds(page.getByTestId('board-columns'));
    expect(before.length, 'control: cards are on the page').toBeGreaterThan(0);
    for (const kind of ['status', 'network'] as const) {
      fail = kind;
      const seen = failed;
      await expect.poll(() => failed, { timeout: 60_000, message: `a failed poll (${kind})` }).toBeGreaterThan(seen);
      await expect(banner, kind).toBeVisible();
      await expect(banner, `${kind}: the time of the last good data, Central time`).toContainText(centralTime(lastGood));
      expect(await cardIds(page.getByTestId('board-columns')), `${kind}: the cards stay`).toEqual(before);
      await expect(page.getByTestId('board-card').first()).toBeVisible();
    }
    fail = null;
    await expect(banner, 'the banner goes away with the next good answer').toBeHidden({ timeout: 60_000 });
  });

  test('BP8 no view makes the page scroll sideways', async ({ page }) => {
    // Breaks when the columns, a long id or the top bar is wider than the screen.
    await openBoard(page);
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    await openAllSections(page);
    expect(await overflow(), 'columns').toBeLessThanOrEqual(0);
    await card(page, env.leakTitle).click();
    await expect(page.getByTestId('card-detail')).toBeVisible();
    expect(await overflow(), 'card detail').toBeLessThanOrEqual(0);
    await page.getByTestId('card-detail-close').click();
    for (const id of ['list', 'needs-dave', 'activity'] as const) {
      await openView(page, id);
      expect(await overflow(), id).toBeLessThanOrEqual(0);
    }
  });

  test('BP9 on the phone the top bar is 100 px at most, Later and Done start closed, and every tap target is 44 px', async ({ page }) => {
    // Breaks when the bar wraps to a third line, a closed section starts open, or a control keeps its desktop size.
    test.skip(!isPhone(page), 'a phone rule: the desktop has smaller controls and all sections open');
    await openBoard(page);
    const bar = (await page.getByTestId('board-top-bar').boundingBox())!;
    expect(bar.height, 'the top bar').toBeLessThanOrEqual(100);
    await expect(column(page, 'later').locator('[data-testid="board-card"]:visible')).toHaveCount(0);
    await expect(page.getByTestId('board-done').locator('[data-lane-id]:visible')).toHaveCount(0);
    const small = () => page.evaluate(() => {
      const targets = 'a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"], [data-testid="board-card"], [data-testid="board-list-row"]';
      return [...document.querySelectorAll<HTMLElement>(targets)].flatMap((el) => {
        const { width, height } = (el.matches('input[type="checkbox"], input[type="radio"]') ? el.closest('label') ?? el : el).getBoundingClientRect();
        const shown = width > 1 && height > 1 && getComputedStyle(el).visibility !== 'hidden'; // 1 px: a label for a screen reader only
        const name = el.dataset.testid ?? el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 30) ?? '';
        return shown && (width < 43.5 || height < 43.5) ? [`${el.tagName.toLowerCase()} "${name}" ${Math.round(width)}x${Math.round(height)}`] : [];
      });
    });
    await openAllSections(page);
    expect(await small(), 'columns').toEqual([]);
    await card(page, env.plain).click();
    await expect(page.getByTestId('card-detail')).toBeVisible();
    expect(await small(), 'card detail').toEqual([]);
    await page.getByTestId('card-detail-close').click();
    for (const id of ['list', 'needs-dave', 'activity'] as const) {
      await openView(page, id);
      expect(await small(), id).toEqual([]);
    }
  });

  test('BP10 Ctrl+K opens the command bar, and Esc closes it and gives the focus back', async ({ page }) => {
    // Breaks when the key is not bound, the input does not take the focus, or the focus goes to the body after Esc.
    await openBoard(page);
    const bar = page.getByTestId('command-bar');
    await expect(bar).toBeHidden();
    const start = tab(page, 'list');
    await start.focus();
    await expect(start, 'control: the tab has the focus').toBeFocused();
    await page.keyboard.press('Control+k');
    await expect(bar).toBeVisible();
    await expect(page.getByTestId('command-bar-input')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(bar).toBeHidden();
    await expect(start, 'the focus is back').toBeFocused();
  });

  test('BP11 Enter opens a card with its met and open dependencies, and Esc gives the focus back to the card', async ({ page }) => {
    // Breaks when the detail shows only open dependencies, takes "done" for "met", or loses the focus when it closes.
    const real = await readCard(db, { project: env.board, laneId: env.deps, nameOf: noName, mask: maskOne });
    const deps = real!.deps!.map((d) => [d.id, String(d.met)]);
    expect(deps, 'control: one met and one open').toEqual([[env.depMet, 'true'], [env.depOpen, 'false']]);
    await openBoard(page);
    const source = card(page, env.deps);
    await source.press('Enter');
    const detail = page.getByTestId('card-detail');
    await expect(detail).toHaveAttribute('data-lane-id', env.deps);
    await expect.poll(() => detail.getByTestId('card-dep').evaluateAll((els) => els.map((el) => [el.getAttribute('data-dep-id'), el.getAttribute('data-met')]))).toEqual(deps);
    await page.keyboard.press('Escape');
    await expect(detail).toBeHidden();
    await expect(source, 'the focus is back').toBeFocused();
  });
});
