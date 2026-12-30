import { expect, type Locator, type Page, test } from '@playwright/test';

import { oldReading } from '../src/lib/home-old';
import type { HomeAnswer } from '../src/lib/home-types';
import { AT_1631, group, item, SAMPLES, SHOWN, type Shown, unread, withGroups } from './harness/home-samples';

/**
 * Card app-home-page, step 3: the Home page in a browser (/home). The numbers are the lines of section 6 of the build contract; 1 to 4 stand in home-page.spec.ts.
 *
 * Written from sections 4, 6 and 9 of the contract, before the page. Runs through the scratch harness:
 *   node e2e/harness/run-scratch.mjs -- e2e/home-page-view.spec.ts
 * The test gives the list: it answers GET /api/home itself, with the made-up lists of harness/home-samples.ts. The first paint still comes from the server, so
 * every test waits until the made-up sentence stands on the page. Only test 14 uses the list of the server.
 *
 * Ways the page can be wrong:
 *   5  it builds a second sentence            6  a number opens another number of rows      7  what was not read reads as "none" or as a number
 *   8  an item does not open, Back leaves it open, the focus is lost                        9  a new list closes what Dave reads
 *   8c a second item needs two Backs      8d a reload makes Close forget its step      8e Close does nothing, for ever      9c "gone" with no whole read
 *   10 the app does not answer and the page looks calm                                      11 a text of the list becomes markup, a link or code
 *   12 the page scrolls sideways, a target is too small, the question is under the fold     13 the page writes, or asks another host
 *   14 the server draws another sentence than /api/home gives                               15 a page of the app is not in the menu
 * 8b, 9b and 15 come from the rulings in section 9 of the contract, and 8c, 8d, 8e and 9c from section 10.
 */

/** The page must write Central time in every browser, so this one stands far away. `hasTouch`: test 8 taps. */
test.use({ timezoneId: 'Asia/Tokyo', hasTouch: true });
/** The first test waits until the dev server has built the page. */
test.describe.configure({ timeout: 120_000 });

const QUESTION = SAMPLES.now.groups[0].items[0];
const LAND = SAMPLES.now.groups[1].items[0];
const TODOS = SAMPLES.now.groups[2].items;

const say = (page: Page): Locator => page.getByTestId('home-say');
const groupOf = (page: Page, keys: string): Locator => page.locator(`[data-testid="home-group"][data-group="${keys}"]`);
const sectionOf = (page: Page, key: string): Locator => page.locator(`[data-testid="home-section"][data-section="${key}"]`);
const itemRow = (page: Page, id: string): Locator => page.locator(`[data-testid="home-now"][data-item="${id}"]`);
const rows = (part: Locator): Locator => part.getByTestId('home-row').filter({ visible: true });
const keysOf = (parts: Locator, name: string) => parts.evaluateAll((all, attribute) => all.map((one) => one.getAttribute(attribute)), name);
/** This number, and not a part of a longer one. */
const alone = (n: number): RegExp => new RegExp(`(?<!\\d)${n}(?!\\d)`);

/** Opens the page with a made-up list. The test can change `view` later; null is a read that fails. `reads` counts the answers. */
async function openHome(page: Page, first: HomeAnswer, address = '/home') {
  const given: { view: HomeAnswer | null; reads: number } = { view: first, reads: 0 };
  await page.route('**/api/home', async (route) => {
    if (given.view) await route.fulfill({ json: given.view });
    else await route.fulfill({ status: 503, json: { error: 'made-up failure', code: 'failed' } });
    given.reads += 1;
  });
  await page.goto(address);
  await expect(say(page), 'the made-up list is on the page').toHaveText(first.sentence, { timeout: 30_000 });
  return given;
}

/** Opens a fold and gives the part that it opened. */
async function unfold(page: Page, toggle: Locator): Promise<Locator> {
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  return page.locator(`[id="${await toggle.getAttribute('aria-controls')}"]`);
}

// ---------------------------------------------------------------- 5

test('5 the sentence of the page is the one of the list, on all four lists', async ({ page }) => {
  // Breaks when the page makes the sentence from the groups, adds a second one, or draws it as something else than the one h1.
  for (const view of Object.values(SAMPLES)) {
    await openHome(page, view);
    await expect(page.locator('h1')).toHaveCount(1);
    expect(await say(page).evaluate((el) => el.tagName)).toBe('H1');
    // The words of the code (home-sentence.ts) stand nowhere on the page. The lines of the sections are left out: "4 questions for you" is right there.
    const words = await page.getByTestId('home-page').evaluate((el) => {
      const copy = el.cloneNode(true) as Element;
      for (const section of copy.querySelectorAll('[data-testid="home-section"]')) section.remove();
      return copy.textContent ?? '';
    });
    expect(words).toContain(view.sentence);
    expect(words).not.toMatch(/nothing\swaits\sfor\syou|questions?\sfor\syou|pull\srequests?\s(is|are)\sready|have\snot\sbeen\schecked/i);
  }
});

// ---------------------------------------------------------------- 6

async function checkQuestions(page: Page, want: Shown['questions']): Promise<void> {
  await expect(page.getByTestId('home-question'), 'questions in the open').toHaveCount(want.open);
  const more = page.getByTestId('home-toggle').filter({ hasText: 'More questions' });
  await expect(more).toHaveCount(want.rest > 0 ? 1 : 0);
  if (want.rest === 0) return;
  await expect(more).toHaveText(alone(want.rest));
  await expect(rows(await unfold(page, more)), 'more questions').toHaveCount(want.rest);
}

async function checkGroup(page: Page, keys: string, want: Shown['groups'][string]): Promise<void> {
  const part = groupOf(page, keys);
  await expect(part.getByTestId('home-now'), `${keys}: rows in the open`).toHaveCount(want.open);
  const word = part.getByTestId('home-group-word');
  if (want.word === null) await expect(word, `${keys}: no number`).toHaveCount(0);
  else await expect(word, `${keys}: the word`).toHaveText(want.word);
  const toggle = part.getByTestId('home-toggle');
  await expect(toggle, `${keys}: a fold only when it holds rows`).toHaveCount(want.rest > 0 ? 1 : 0);
  if (want.rest > 0) await expect(rows(await unfold(page, toggle)), `${keys}: ${want.word}`).toHaveCount(want.rest);
}

/** The sections that have more than two live items in a sample, by the name that Dave reads. */
const OTHERS_IN: Record<string, string> = { lanes: 'Lanes', sessions: 'Sessions', pulls: 'Pull\\srequests', seat: 'Seat' };

async function checkSection(page: Page, key: string, line: string, want = { open: 0, others: 0, old: 0 }): Promise<void> {
  const part = sectionOf(page, key);
  // A narrow page can break the line at its comma.
  await expect(part.getByTestId('home-section-line'), key).toHaveText(new RegExp(`^\\s*${line.split(', ').join(',?\\s*')}\\s*$`));
  const fold = await unfold(page, part.getByTestId('home-toggle').first());
  await expect(rows(fold), `${key}: rows`).toHaveCount(want.open);
  await expect(fold.getByTestId('home-section-link'), `${key}: the link`).toBeVisible();
  // The others are plain text, for example "3 more in Lanes". The old marks are the only fold in here.
  if (want.others === 0) await expect(fold, `${key}: no others`).not.toContainText(/more\sin/);
  else await expect(fold, `${key}: the others`).toContainText(new RegExp(`(?<!\\d)${want.others}\\smore\\sin\\s${OTHERS_IN[key]}`));
  const old = fold.getByTestId('home-toggle');
  await expect(old, `${key}: old marks`).toHaveCount(want.old > 0 ? 1 : 0);
  if (want.old === 0) return;
  await expect(old).toHaveText(new RegExp(`(?<!\\d)${want.old}\\sold,\\splease\\scheck`));
  await expect(rows(await unfold(page, old)), `${key}: ${want.old} old`).toHaveCount(want.old);
}

test('6 every number on the page opens exactly that many rows', async ({ page }) => {
  // Breaks when a number is counted from another list than the rows behind it, when a cap cuts the rows of a fold, or when old marks are mixed with live rows.
  for (const name of ['now', 'quiet', 'busy'] as const) {
    await openHome(page, SAMPLES[name]);
    await expect(rows(page.getByTestId('home-page')), 'every fold starts closed').toHaveCount(0);
    expect(await keysOf(page.getByTestId('home-group'), 'data-group'), name).toEqual(Object.keys(SHOWN[name].groups));
    expect(await keysOf(page.getByTestId('home-section'), 'data-section'), name).toEqual(['lanes', 'sessions', 'pulls', 'seat', 'projects', 'spend', 'clock']);
    await checkQuestions(page, SHOWN[name].questions);
    for (const [keys, want] of Object.entries(SHOWN[name].groups)) await checkGroup(page, keys, want);
    for (const { key, line } of SAMPLES[name].sections) await checkSection(page, key, line, SHOWN[name].sections[key]);
  }
});

// ---------------------------------------------------------------- 7

/** No group was read whole. */
const UNREAD = withGroups(SAMPLES.broken, [unread('merge', AT_1631), group('todo', [], { state: 'part' }), unread('stall', null), group('old', [], { state: 'part' })]);
const UNREAD_WORDS = { merge: 'not checked since 16:31', todo: 'not everything was read', stall: 'not checked yet', old: 'not everything was read' };
const PART_AND_EMPTY = withGroups(SAMPLES.broken, [group('question', [], { state: 'part' })]);
const PART_WITH_ONE = withGroups(SAMPLES.now, [group('question', [QUESTION], { state: 'part' })], { problems: [{ name: 'Lane marks', text: 'read in part' }] });

test('7 what was not read never reads as "none" or as a number, and the page says so on the first screen', async ({ page }) => {
  // Breaks when an empty group is "none" without a look at its state, when the box needs a failed group only, or when the line stands at the end of the page.
  for (const view of [UNREAD, PART_AND_EMPTY]) {
    await openHome(page, view);
    const box = page.getByTestId('home-blind');
    await expect(box).toContainText('A question may be waiting in a session.');
    const line = box.getByTestId('home-problems');
    await expect(line).toContainText('Not fully read: Open questions, Sessions (not read since 16:31), Spend (not read since 15:10)');
    await expect(line, 'on the first screen').toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId('home-question')).toHaveCount(0);
  }
  await openHome(page, UNREAD);
  for (const [key, words] of Object.entries(UNREAD_WORDS)) {
    await expect(groupOf(page, key).getByTestId('home-group-word'), key).toHaveText(words);
    await expect(groupOf(page, key).getByTestId('home-toggle'), `${key}: nothing to open`).toHaveCount(0);
  }
  await expect(page.getByTestId('home-page')).not.toContainText(/\bnone\b/i);
  await expect(sectionOf(page, 'sessions').getByTestId('home-section-line')).toHaveText('not checked since 16:31');

  // One question was found, so no box: the line stands between the sentence and the question.
  await openHome(page, PART_WITH_ONE);
  await expect(page.getByTestId('home-problems')).toContainText('Not fully read: Lane marks (read in part)');
  await expect(page.getByTestId('home-problems'), 'on the first screen').toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId('home-blind')).toHaveCount(0);
  const tops = await Promise.all(['home-say', 'home-problems', 'home-question'].map(async (id) => (await page.getByTestId(id).boundingBox())?.y ?? -1));
  expect(tops, 'the sentence, the line, the question').toEqual([...tops].sort((a, b) => a - b));

  await openHome(page, SAMPLES.now);
  await expect(page.getByTestId('home-problems'), 'everything was read').toHaveCount(0);
  await expect(page.getByTestId('home-blind')).toHaveCount(0);
});

// ---------------------------------------------------------------- 8

const GONE = 'This is gone. It was answered or it moved.';
/** The same place, when a source was not read: nobody knows whether the item still waits. */
const NOT_SURE = 'Not in the list now, and not everything was read. It can still wait.';
const itemInAddress = (page: Page) => { const { pathname, searchParams } = new URL(page.url()); return [pathname, searchParams.get('item')]; };

async function expectOpen(page: Page, { id, sentence }: { id: string; sentence: string }): Promise<void> {
  await expect(page.getByTestId('home-item-title')).toHaveText(sentence);
  await expect.poll(() => itemInAddress(page), 'the address names the item').toEqual(['/home', id]);
}
async function expectClosed(page: Page): Promise<void> {
  await expect(page.getByTestId('home-item')).toBeHidden();
  await expect.poll(() => itemInAddress(page), 'the address names no item').toEqual(['/home', null]);
}

test('8 an item opens by tap, by Enter and by its address, Back closes it, and the focus returns', async ({ page }) => {
  // Breaks when opening adds no step to the history, when the item is no part of the address, or when closing leaves the focus on the page.
  await openHome(page, SAMPLES.now);
  const question = page.getByTestId('home-question');
  await question.tap();
  await expectOpen(page, QUESTION);
  await expect(page.getByTestId('home-item')).toContainText('In the session Chart builder. This page only reads.');
  await expect(page.getByTestId('home-item-link')).toHaveAttribute('href', '/?view=sessions&session=aaaa1111');
  await page.goBack();
  await expectClosed(page);
  await expect(question, 'the focus after Back').toBeFocused();

  const land = itemRow(page, LAND.id);
  await land.focus();
  await page.keyboard.press('Enter');
  await expectOpen(page, LAND);
  await page.keyboard.press('Escape');
  await expectClosed(page);
  await expect(land, 'the focus after Escape').toBeFocused();

  await openHome(page, SAMPLES.now, `/home?item=${encodeURIComponent(LAND.id)}`);
  await expectOpen(page, LAND);
  await page.reload();
  await expectOpen(page, LAND);
  await page.getByTestId('home-item-close').tap();
  await expectClosed(page);
});

test('8b an item that is gone says so, and the page stays usable', async ({ page }) => {
  // Breaks when an unknown id shows an empty item or nothing at all, or when its text stands in a sheet: then the tap on the row under it does nothing.
  await openHome(page, SAMPLES.now, '/home?item=ask%3A00000000%3Agone');
  await expect(page.getByTestId('home-item-gone')).toHaveText(GONE);
  await expect(page.getByTestId('home-item-title')).toHaveCount(0);
  await itemRow(page, LAND.id).tap();
  await expectOpen(page, LAND);
  await expect(page.getByTestId('home-item-gone')).toHaveCount(0);
});

const SHEET = 'on the phone the sheet covers the rows, so no second item can open over the first';
/** The place in the history of the tab. Close must go back to the step before the item, not leave a second one with the same page. */
const stepOf = (page: Page): Promise<number> => page.evaluate(() => (window as unknown as { navigation: { currentEntry: { index: number } } }).navigation.currentEntry.index);

test('8c a second item takes the place of the first one, and one Back closes it', async ({ page }, testInfo) => {
  // Breaks when each item adds its own step to the history: then Back shows the first item again, or the same page a second time.
  test.skip(testInfo.project.name === 'phone', SHEET);
  await openHome(page, SAMPLES.now);
  const before = await stepOf(page);
  await page.getByTestId('home-question').tap();
  await expectOpen(page, QUESTION);
  await itemRow(page, LAND.id).tap();
  await expectOpen(page, LAND);
  expect(await stepOf(page), 'two items, one step').toBe(before + 1);
  await page.goBack();
  await expectClosed(page);
  await expect(itemRow(page, LAND.id), 'the focus is on the row of the second item').toBeFocused();
});

test('8d after a reload, Close still goes back to the step before the item', async ({ page }) => {
  // Breaks when the page keeps in its own memory that it opened the item: a reload empties that memory, and then Close adds nothing but a copy of the page.
  await openHome(page, SAMPLES.now);
  const before = await stepOf(page);
  await page.getByTestId('home-question').tap();
  await expectOpen(page, QUESTION);
  expect(await stepOf(page), 'opening adds one step').toBe(before + 1);
  await page.reload();
  await expectOpen(page, QUESTION);
  await page.getByTestId('home-item-close').tap();
  await expectClosed(page);
  expect(await stepOf(page), 'Close takes the step back').toBe(before);
});

test('8e Close and Escape work when the item of the address comes back while another one is open', async ({ page }, testInfo) => {
  // Breaks when the page waits for a new id to know that its step back is done: here the step before has the same id, so it waits for ever.
  test.skip(testInfo.project.name === 'phone', SHEET);
  const withoutLand = withGroups(SAMPLES.now, [group('merge', [])], { sentence: 'One question waits here, and no more.' });
  for (const leave of [() => page.getByTestId('home-item-close').tap(), () => page.keyboard.press('Escape')]) {
    const given = await openHome(page, withoutLand, `/home?item=${encodeURIComponent(LAND.id)}`);
    await expect(page.getByTestId('home-item-gone')).toHaveText(GONE);
    await page.getByTestId('home-question').tap();
    await expectOpen(page, QUESTION);
    given.view = SAMPLES.now;
    await expect(say(page)).toHaveText(SAMPLES.now.sentence, { timeout: 15_000 });
    await itemRow(page, LAND.id).tap();
    await expectOpen(page, LAND);
    await leave();
    await expectClosed(page);
    // And the next item opens and closes too.
    await page.getByTestId('home-question').tap();
    await expectOpen(page, QUESTION);
    await leave();
    await expectClosed(page);
  }
});

test('8f an item opened from the step of a gone one takes that step, so Back never stands still', async ({ page }) => {
  // Breaks when the page adds a step behind an address whose item is gone: then the history holds two equal steps, and one Back does nothing.
  const withoutLand = withGroups(SAMPLES.now, [group('merge', [])], { sentence: 'One question waits here, and no more.' });
  const given = await openHome(page, SAMPLES.now);
  await itemRow(page, LAND.id).tap();
  await expectOpen(page, LAND);
  await page.getByTestId('home-item-close').tap();
  await expectClosed(page);
  given.view = withoutLand;
  await expect(say(page)).toHaveText(withoutLand.sentence, { timeout: 15_000 });
  await page.goForward();
  await expect(page.getByTestId('home-item-gone')).toHaveText(GONE);
  const steps = await page.evaluate(() => window.history.length);
  await page.getByTestId('home-question').tap();
  await expectOpen(page, QUESTION);
  expect(await page.evaluate(() => window.history.length), 'no new step').toBe(steps);
  await page.goBack();
  await expectClosed(page);
});

// ---------------------------------------------------------------- 9

/** The new row comes first, so every other row gets another place. */
const LATER_ONE = item('todo', 'seat', 'todo-new', 'Water the plants', { when: 'later', typed: true });
const NEXT = withGroups(SAMPLES.now, [group('todo', [LATER_ONE, ...TODOS])], { sentence: 'The second list stands here now.', read_at: '2026-12-24T22:54:05.000Z' });
const NEXT_LIST: HomeAnswer = { ...NEXT, sections: NEXT.sections.map((one) => (one.key === 'lanes' ? { ...one, line: '10 in progress' } : one)) };

test('9 a new list changes the numbers and closes no item and no fold', async ({ page }) => {
  // Breaks when the open item is kept by its place in the list, when a new list draws the page again from nothing, or when it takes the focus.
  const given = await openHome(page, SAMPLES.now);
  const todo = groupOf(page, 'todo').getByTestId('home-toggle');
  const lanes = sectionOf(page, 'lanes').getByTestId('home-toggle').first();
  const old = sectionOf(page, 'lanes').getByTestId('home-toggle').filter({ hasText: 'old, please check' });
  const later = await unfold(page, todo);
  await unfold(page, lanes);
  await unfold(page, old);
  await rows(later).first().tap();
  await expectOpen(page, TODOS[0]);
  await page.waitForTimeout(500); // the item may take the focus after it is drawn
  const focused = await page.evaluateHandle(() => document.activeElement);

  given.view = NEXT_LIST;
  await expect(say(page)).toHaveText(NEXT_LIST.sentence, { timeout: 15_000 });
  await expect(groupOf(page, 'todo').getByTestId('home-group-word')).toHaveText('7 later');
  await expect(sectionOf(page, 'lanes').getByTestId('home-section-line')).toHaveText('10 in progress');
  for (const toggle of [todo, lanes, old]) await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(rows(later)).toHaveCount(7);
  await expectOpen(page, TODOS[0]);
  expect(await page.evaluate((el) => el === document.activeElement, focused), 'the focus did not move').toBe(true);
});

/** Dave answered the question in its session, so the next list has none. */
const ANSWERED = withGroups(SAMPLES.now, [group('question', [])], { sentence: 'Only one pull request can go in now.' });

/** The list of protected ids changed: the pull request has another id and another text now. */
const NEW_MASK = withGroups(SAMPLES.now, [group('merge', [item('merge', 'pulls', 'land:masked-id', 'Card masked-id: ready to merge', { opens: null })])],
  { sentence: 'The same things, with a new mask.', masked_since: '2026-12-24T22:54:03.000Z' });

test('9d an open item goes from the screen and from the address when the list of protected ids changed and the new list does not hold it', async ({ page }) => {
  // Breaks when the page keeps the text of an item that only an older mask has seen: the number that the new mask hides stays on the screen (9b is the other case).
  for (const address of ['/home', `/home?item=${encodeURIComponent(LAND.id)}`]) {
    const given = await openHome(page, SAMPLES.now, address);
    if (address === '/home') await itemRow(page, LAND.id).tap();
    await expectOpen(page, LAND);
    given.view = NEW_MASK;
    await expect(say(page)).toHaveText(NEW_MASK.sentence, { timeout: 15_000 });
    await expectClosed(page);
    await expect(page.locator('body')).not.toContainText(LAND.sentence);
    // The step ahead must not bring the old id back.
    await page.goForward().catch(() => null);
    expect(itemInAddress(page)).toEqual(['/home', null]);
    // And the page still works.
    await page.getByTestId('home-question').tap();
    await expectOpen(page, QUESTION);
    await page.getByTestId('home-item-close').tap();
    await expectClosed(page);
  }
});

test('9e a new mask in the moment of Close makes no second step back', async ({ page }) => {
  // Breaks when the page goes back for the new mask although its own step back is on its way: two steps back can leave the page. Here the browser never lands the first one.
  const given = await openHome(page, SAMPLES.now);
  await itemRow(page, LAND.id).tap();
  await expectOpen(page, LAND);
  await page.evaluate(() => { (window as unknown as { backs: number }).backs = 0; window.history.back = () => { (window as unknown as { backs: number }).backs += 1; }; });
  await page.getByTestId('home-item-close').tap();
  given.view = NEW_MASK;
  await expect(say(page)).toHaveText(NEW_MASK.sentence, { timeout: 15_000 });
  await expectClosed(page);
  expect(await page.evaluate(() => (window as unknown as { backs: number }).backs)).toBe(1);
});

test('9b an open item that leaves the list stays open with its text, and says that it is gone', async ({ page }) => {
  // Breaks when the open item is only looked up in the newest list, when it closes by itself, or when it still looks like a question that waits.
  const given = await openHome(page, SAMPLES.now);
  await page.getByTestId('home-question').tap();
  await expectOpen(page, QUESTION);
  await expect(page.getByTestId('home-item-gone'), 'the list still holds it').toHaveCount(0);
  const staysOpen = async (): Promise<void> => {
    await expectOpen(page, QUESTION);
    await expect(page.getByTestId('home-item')).toContainText(String(QUESTION.detail));
    await expect(page.getByTestId('home-item').getByTestId('home-item-gone')).toHaveText(GONE);
  };

  given.view = ANSWERED;
  await expect(say(page)).toHaveText(ANSWERED.sentence, { timeout: 15_000 });
  await staysOpen();
  const reads = given.reads;
  await expect.poll(() => given.reads, { message: 'one more read', timeout: 15_000 }).toBeGreaterThan(reads);
  await staysOpen();
  await page.getByTestId('home-item-close').tap();
  await expectClosed(page);
  await expect(page.getByTestId('home-question'), 'the new list has no question').toHaveCount(0);
});

test('9c an item that the list does not hold is not called gone while its source was not read', async ({ page }) => {
  // Breaks when the page takes "not in this list" for "answered": then a question that still waits looks settled.
  const given = await openHome(page, SAMPLES.now);
  await page.getByTestId('home-question').tap();
  await expectOpen(page, QUESTION);
  const line = page.getByTestId('home-item').getByTestId('home-item-gone');
  given.view = SAMPLES.broken; // the questions were not read
  await expect(say(page)).toHaveText(SAMPLES.broken.sentence, { timeout: 15_000 });
  await expectOpen(page, QUESTION);
  await expect(line).toHaveText(NOT_SURE);
  given.view = ANSWERED; // everything was read, and it is not there
  await expect(line, 'the claim of a whole read').toHaveText(GONE, { timeout: 15_000 });

  await openHome(page, SAMPLES.broken, '/home?item=ask%3A00000000%3Agone');
  await expect(page.getByTestId('home-item-gone'), 'an unknown id').toHaveText(NOT_SURE);
  await expect(page.getByTestId('home-item')).toHaveCount(0);
});

/** The quiet list as the server gives it from its memory. `age_ms`: how old it is then. */
const oldQuiet = (age_ms: number): HomeAnswer => oldReading({ ...SAMPLES.quiet, age_ms }, Date.parse(SAMPLES.quiet.read_at) + age_ms, 'again');
/** Hides the tab, or shows it again, as the browser tells it to the page. */
const setHidden = (page: Page, hidden: boolean) => page.evaluate((value) => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => value });
  document.dispatchEvent(new Event('visibilitychange'));
}, hidden);

test('9f while the server reads again no line says "none" without a time, and the page asks again after 1 second', async ({ page }) => {
  // Breaks when an old empty list looks calm, when the page waits 5 seconds for the new one, or when it goes on asking each second after it came or in a hidden tab.
  const given = await openHome(page, oldQuiet(240_000), '/home?item=ask%3A00000000%3Anew');
  await expect(say(page)).toHaveText('Reading again. This is the list of 09:12.');
  await expect(groupOf(page, 'merge').getByTestId('home-group-word')).toHaveText('read at 09:12');
  await expect(sectionOf(page, 'pulls').getByTestId('home-section-line')).toHaveText(/none open,?\s*read at 09:12/);
  for (const word of await page.locator('[data-testid="home-group-word"], [data-testid="home-section-line"]').allTextContents()) expect(word).not.toMatch(/\b(none|nothing|no)\b(?!.*read at 09:12)/i);
  await expect(page.getByTestId('home-blind'), 'no alarm: the new list is on its way').toHaveCount(0);
  await expect(page.getByTestId('home-item-gone'), 'the item can be newer than this list').toHaveText(NOT_SURE);
  const reads = given.reads;
  await page.waitForTimeout(3500);
  expect(given.reads - reads, 'about one each second').toBeGreaterThanOrEqual(2);
  await setHidden(page, true);
  await page.waitForTimeout(300); // a request that was on its way
  const hidden = given.reads;
  await page.waitForTimeout(3000);
  expect(given.reads, 'a hidden tab asks nothing').toBe(hidden);
  await setHidden(page, false);
  given.view = SAMPLES.quiet;
  await expect(say(page)).toHaveText(SAMPLES.quiet.sentence, { timeout: 5000 });
  const after = given.reads;
  await page.waitForTimeout(3500);
  expect(given.reads - after, 'every 5 seconds again').toBeLessThanOrEqual(1);
});

test('9j a group that was read in part says so in an old list too, and the line fits', async ({ page }) => {
  // Breaks when the time takes the place of "not everything was read", or when both together push the page wider than a phone.
  const part = withGroups(SAMPLES.quiet, [group('merge', [], { state: 'part' })], { age_ms: 240_000, problems: [{ name: 'Pull requests', text: 'read in part' }] });
  await openHome(page, oldReading(part, Date.parse(part.read_at) + part.age_ms, 'again'));
  await expect(groupOf(page, 'merge').getByTestId('home-group-word')).toHaveText('not everything was read, read at 09:12');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 'no sideways scroll').toBeLessThanOrEqual(0);
});

test('9h the sentence stands still while the page already shows that list and it is young', async ({ page }) => {
  // Breaks when the sentence jumps to "Reading again" and back at each question on a busy computer, or when the page keeps the calm words of a list for too long.
  const given = await openHome(page, SAMPLES.quiet);
  given.view = oldQuiet(6000);
  const reads = given.reads;
  await expect.poll(() => given.reads, { timeout: 15_000 }).toBeGreaterThan(reads + 1);
  await expect(say(page), 'the same list, 6 seconds old').toHaveText(SAMPLES.quiet.sentence);
  given.view = oldQuiet(15_001);
  await expect(say(page), 'the same list, too old').toHaveText('Reading again. This is the list of 09:12.', { timeout: 5000 });
  given.view = SAMPLES.quiet;
  await expect(say(page)).toHaveText(SAMPLES.quiet.sentence, { timeout: 5000 });
  given.view = { ...oldQuiet(6000), read_at: '2026-12-24T15:11:00.000Z' };
  await expect(say(page), 'a list that the page did not show').toHaveText('Reading again. This is the list of 09:12.', { timeout: 10_000 });
});

test('9g a list on the screen gets old words after 15 seconds with no answer, and keeps them when the app stops', async ({ page }, testInfo) => {
  // Breaks when the screen goes on saying the sentence of the last list while no newer one comes: a phone that wakes up, or a server that hangs.
  test.skip(testInfo.project.name === 'phone', 'the same code, and it takes 45 seconds');
  test.setTimeout(120_000);
  await openHome(page, SAMPLES.quiet);
  await page.waitForTimeout(1000);
  await page.unroute('**/api/home');
  await page.route('**/api/home', () => undefined); // no answer, no failure
  await expect(say(page)).toHaveText('This is the list of 09:12.', { timeout: 25_000 });
  await expect(groupOf(page, 'merge').getByTestId('home-group-word')).toHaveText('read at 09:12');
  await expect(page.getByTestId('home-blind'), 'one question with no answer is no alarm').toHaveCount(0);
  await expect(page.getByTestId('home-blind')).toContainText('The app does not answer now.', { timeout: 40_000 });
  await expect(say(page), 'the calm words do not come back').toHaveText('This is the list of 09:12.');
});

test('9i the list of the server gets old words too when the first question of the page has no answer', async ({ page }, testInfo) => {
  // Breaks when the age counts only from the first answer: a page that opens just before the server hangs would say "nothing waits" for as long as it is open.
  test.skip(testInfo.project.name === 'phone', 'the same code, and it takes 20 seconds');
  test.setTimeout(90_000);
  await page.route('**/api/home', () => undefined);
  await page.goto('/home');
  await expect(say(page)).not.toHaveText(/This is the list of/);
  await expect(say(page)).toHaveText(/^This is the list of \d\d:\d\d\.$/, { timeout: 25_000 });
});

// ---------------------------------------------------------------- 10

/** How bright the sentence is: the colour and the opacity of the element itself. Dim on a part around it would take the questions along. */
const inkOf = (page: Page): Promise<string> => say(page).evaluate((el) => `${getComputedStyle(el).color} ${getComputedStyle(el).opacity}`);

test('10 two failed reads in a row show the box with the time, and one good read takes it away', async ({ page }) => {
  // Breaks when one failed read is enough, when all failed reads are added up, when the time is the one of the browser, or when the data goes away.
  await page.clock.install({ time: new Date('2026-12-24T22:54:30.000Z') });
  const given = await openHome(page, SAMPLES.now);
  // The clock of the page jumps ahead by ten minutes and stops. From here one step is one read: the page asks every 5 seconds.
  const before = given.reads;
  await page.clock.pauseAt(new Date('2026-12-24T23:04:30.000Z'));
  await expect.poll(() => given.reads).toBeGreaterThan(before);
  await page.clock.runFor(200);
  const read = async (view: HomeAnswer | null): Promise<void> => {
    const done = given.reads + 1;
    given.view = view;
    await page.clock.runFor(4_900);
    await expect.poll(() => given.reads).toBe(done);
    await page.waitForTimeout(250); // the answer is out: the page draws it
    await page.clock.runFor(100);
  };
  const box = page.getByTestId('home-blind');
  await read(SAMPLES.now);
  const bright = await inkOf(page);
  await expect(page.getByTestId('home-question'), 'the age comes from the list, not from the clock').toContainText('20 min');

  await read(null);
  await expect(box, 'one failed read').toHaveCount(0);
  await read(SAMPLES.now);
  await read(null);
  await expect(box, 'a good read stood between the two').toHaveCount(0);
  await read(null);
  await expect(box).toContainText('This is the state of 16:54. The app does not answer now.');
  await expect.poll(() => inkOf(page), 'the sentence is dim').not.toBe(bright);
  await expect(say(page)).toHaveText(SAMPLES.now.sentence);
  await expect(page.getByTestId('home-question'), 'the data stays').toContainText(QUESTION.sentence);

  await read(SAMPLES.now);
  await expect(box, 'one good read').toHaveCount(0);
  await expect.poll(() => inkOf(page), 'the sentence is bright again').toBe(bright);
});

// ---------------------------------------------------------------- 11

const TRAP = item('todo', 'seat', 'todo-trap', 'Is <img src="x" onerror="window.homeRan = 1"> fine?', {
  typed: true, when: 'now', opens: null, detail: 'Look: <script>window.homeRan = 1</script> and [this](https://example.invalid/a).', condition: 'After https://example.invalid/b is open',
});
const TRAPS = withGroups(SAMPLES.now, [group('todo', [TRAP])], { sentence: 'One <img src="x" onerror="window.homeRan = 1"> stands here.' });

test('11 markup, code and addresses in the texts of the list show as plain text', async ({ page }) => {
  // Breaks when a text goes into the page as HTML or markdown, or when an address in a text becomes a link.
  await openHome(page, TRAPS);
  expect(await say(page).textContent()).toBe(TRAPS.sentence);
  await itemRow(page, TRAP.id).tap();
  await expect(page.getByTestId('home-item-title')).toBeVisible();
  expect(await page.getByTestId('home-item-title').textContent()).toBe(TRAP.sentence);
  await expect(page.getByTestId('home-item')).toContainText(TRAP.detail ?? '');
  await expect(page.getByTestId('home-item')).toContainText(TRAP.condition ?? '');
  await expect(page.locator('img[src="x"]')).toHaveCount(0);
  await expect(page.locator('a[href*="example.invalid"]')).toHaveCount(0);
  await expect(page.getByTestId('home-item-link'), 'the item opens nothing').toHaveCount(0);
  expect(await page.evaluate(() => 'homeRan' in window), 'nothing ran').toBe(false);
});

// ---------------------------------------------------------------- 12

/** What Dave can press on the page and in an open item. A sheet can stand outside the page element. */
const TARGETS = ['home-page', 'home-item'].flatMap((id) => ['a[href]', 'button', 'summary'].map((tag) => `[data-testid="${id}"] ${tag}`)).join(', ');

/** Everything that is wrong with the size of the page at one width. A part of 1 px or less is not drawn: a closed fold, or a text for a screen reader. */
const sizeFaults = (page: Page): Promise<string[]> => page.locator(TARGETS).evaluateAll((all) => {
  const drawn = all.map((el) => ({ box: el.getBoundingClientRect(), name: (el.textContent ?? '').trim().slice(0, 40) })).filter(({ box }) => box.width > 1 && box.height > 1);
  const root = document.documentElement;
  return [
    ...(root.scrollWidth > root.clientWidth ? [`the page is ${root.scrollWidth} px wide`] : []), ...(drawn.length < 15 ? [`only ${drawn.length} targets`] : []),
    ...drawn.filter(({ box }) => box.height < 43.5).map(({ box, name }) => `"${name}" is ${box.height} px high`),
    ...drawn.filter(({ box }) => box.left < -0.5 || box.right > root.clientWidth + 0.5).map(({ name }) => `"${name}" stands outside`),
  ];
});

const LONG_WORD = item('merge', 'pulls', 'land:990009', `Card ${'x'.repeat(140)}`, { opens: { section: 'pulls', ref: '990009' } });
const WIDE = withGroups(SAMPLES.busy, [group('merge', [LONG_WORD, ...SAMPLES.busy.groups[1].items])]);

test('12 no sideways scroll, targets of 44 px, and the question on the first screen of the phone', async ({ page }, testInfo) => {
  // Breaks when a long word or a long line pushes the page, when a row or a link is lower than 44 px, when more space stands above the first group, or when an open item
  // closes while the window gets wider or smaller than 960 px.
  test.skip(testInfo.project.name === 'phone', 'this test sets its own widths: one project is enough');
  const check = async (what: string): Promise<void> => {
    for (const width of [360, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      expect(await sizeFaults(page), `${what}, ${width} px`).toEqual([]);
    }
  };
  await openHome(page, WIDE);
  await check('all closed');
  await unfold(page, page.getByTestId('home-toggle').filter({ hasText: 'More questions' }));
  for (const { key } of WIDE.groups.slice(1)) await unfold(page, groupOf(page, key).getByTestId('home-toggle'));
  for (const { key } of WIDE.sections) await unfold(page, sectionOf(page, key).getByTestId('home-toggle').first());
  await check('all open');
  await itemRow(page, LONG_WORD.id).click();
  await expect(page.getByTestId('home-item')).toBeVisible();
  await check('an item is open');
  // From 960 px up the sheet of the phone is a panel. The item that he reads stays open on both sides of that width.
  await expect(page.getByTestId('home-item')).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId('home-item')).toBeVisible();
  await openHome(page, SAMPLES.now);
  await expect(page.getByTestId('home-question')).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId('home-group').first()).toBeInViewport({ ratio: 1 });
});

// ---------------------------------------------------------------- 13

test('13 the page sends only GET, and only to the app', async ({ page, baseURL }) => {
  // Breaks when the page gets a button that writes, a beacon, or a font, a picture or a script of another host.
  const sent: { method: string; url: URL }[] = [];
  page.on('request', (request) => sent.push({ method: request.method(), url: new URL(request.url()) }));
  page.on('websocket', (socket) => sent.push({ method: 'GET', url: new URL(socket.url()) }));
  const given = await openHome(page, SAMPLES.busy);
  await unfold(page, groupOf(page, 'todo').getByTestId('home-toggle'));
  await unfold(page, sectionOf(page, 'pulls').getByTestId('home-toggle').first());
  await itemRow(page, LAND.id).tap();
  await expect(page.getByTestId('home-item-link')).toBeVisible();
  const reads = given.reads;
  await expect.poll(() => given.reads, { message: 'one more read', timeout: 15_000 }).toBeGreaterThan(reads);

  const { host } = new URL(baseURL ?? '');
  const outside = sent.filter(({ url }) => !['data:', 'blob:'].includes(url.protocol) && url.host !== host);
  // The dev server of Next reports to itself under /__nextjs. The built app has no such address.
  const writes = sent.filter(({ method, url }) => method !== 'GET' && !url.pathname.startsWith('/__nextjs'));
  expect([...outside, ...writes].map(({ method, url }) => `${method} ${url.origin}${url.pathname}`)).toEqual([]);
  expect(sent.filter(({ url }) => url.pathname === '/api/home').length, 'the requests were seen').toBeGreaterThan(1);
});

// ---------------------------------------------------------------- 14

test('14 with no made-up list, the page of the server shows the sentence of /api/home', async ({ page, request }) => {
  // Breaks when the server part reads something else than the route does, or draws the page with no list.
  const sentence = async (): Promise<string> => {
    const response = await request.get('/api/home');
    expect(response.status(), 'GET /api/home').toBe(200);
    return ((await response.json()) as HomeAnswer).sentence.replace(/\s+/g, ' ');
  };
  // The page gets no list of its own, so what it shows is what the server drew.
  await page.route('**/api/home', (route) => route.abort());
  const before = await sentence();
  await page.goto('/home');
  await expect(say(page)).toBeVisible();
  const shown = ((await say(page).textContent()) ?? '').replace(/\s+/g, ' ');
  // The list can change between two reads, so the sentence before the page and the one after it are both right.
  expect([before, await sentence()]).toContain(shown);
  expect(shown).toMatch(/\.$/);
});

// ---------------------------------------------------------------- 15

/** The seven sections with the names and the addresses of the contract, then the two pages that are no section. */
const MENU: [string, string][] = [
  ['Lanes', '/?view=board'], ['Sessions', '/?view=sessions'], ['Pull requests', '/?view=overview'], ['Seat', '/?view=seat'], ['Projects', '/progress'], ['Spend', '/?view=spend'],
  ['Next on the clock', '/?view=board'], ['Overview', '/?view=overview'], ['Progress', '/progress'],
];

test('15 the menu leads to the seven sections, Overview and Progress', async ({ page }) => {
  // Breaks when a page of the app falls out of the menu, when two addresses are mixed up, or when the word "Menu" opens nothing.
  await openHome(page, SAMPLES.now);
  const links = page.getByTestId('home-menu').locator('a[href]');
  if (!(await links.first().isVisible())) await page.getByText('Menu', { exact: true }).first().tap();
  await expect(links).toHaveCount(MENU.length);
  for (const [name, href] of MENU) {
    const link = links.filter({ hasText: new RegExp(`^\\s*${name}`) });
    await expect(link, name).toBeVisible();
    await expect(link, name).toHaveAttribute('href', href);
  }
});
