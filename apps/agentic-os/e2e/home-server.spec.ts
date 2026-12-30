import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { expect, test } from '@playwright/test';

import { createHomeStore } from '../src/lib/home-store';
import type { HomeView } from '../src/lib/home-types';
import type { ListedIds } from '../src/lib/listed-id-mask';
import { ListedIdsUnavailable } from '../src/lib/snapshot-mask';
import { MIN, withServer } from './home-helpers';
import { IDS, IDS_WITH_WORD } from './listed-id-fixtures';

/**
 * Card app-home-page, step 3: the store of the answer of Home, and the address of a session (contract section 3, points 7 and 8). PURE: no server and no
 * database run.
 *
 * Ways it can fail:
 *   7a each open tab reads all sources for itself, or an answer stays for longer than 3 seconds
 *   7b a failed read stays, and Home does not come back when its sources do
 *   7c an answer that was masked with an old id list goes out after the list changed, or an answer goes out while there is no list
 *   7d the route does not use the store
 *   7f the page cannot know that the id list changed, so it keeps a text that the new mask hides; or an answer of the old list looks like one of the new list
 *   7e one read that never ends blocks Home until the app starts again
 *   8  the 8 characters that Home gives open no session, or open one of two that start with them
 * On a full computer one read took 52.7 s (measured 2026-12-30), so the last reading answers while a new one runs:
 *   10a the caller waits for a slow read, or a second read starts beside it
 *   10b an old reading looks like one of now: it says "nothing waits" or "none open", or it hides its time
 *   10c an answer from the memory has no mark, also when it is only some seconds old; or a new one that comes in time has one
 *   10d a reading that is older than 10 minutes answers
 *   10e the memory hides that the new read failed
 *   10f a reading that was masked with another id list answers, or one answers with no usable list
 *   10g a dead read that ends late takes the place of a newer reading, or fills the memory after a newer read failed
 *   10h nobody asks for hours, so the next caller finds no reading; or each call starts a timer of its own
 *   10i the id list is read once for each part of the app, or its files stop the whole server while they are read, or a failed read of them is kept
 *   10j the clock goes back, new readings are not remembered, and a list of some minutes ago counts as one of now
 *   10k a read of 52 seconds gets a second one beside it, or its result never becomes the list of now
 *   10l a source hangs, and Home says "reading again" for 10 minutes with no alarm
 */

const good = (ids: string[]): ListedIds => ({ ok: true, ids });

/** A store on a made-up clock, and a reader that counts. Each answer names the read that made it. */
function storeWith() {
  const at = { now: 1000 };
  const used: string[][] = [];
  const get = createHomeStore({ now: () => at.now, keepMs: 3000 });
  const read = async (list: { ids: string[] }): Promise<HomeView> => {
    used.push(list.ids);
    return { sentence: `read ${used.length}` } as HomeView;
  };
  return { at, used, get: async (list: ListedIds = good(IDS)) => (await get(list, read)).sentence, raw: get };
}

test('7a calls at the same time share one read, and a good answer stays for 3 seconds', async () => {
  // Breaks when each call reads for itself, or when the 3 seconds count from the start of the read or never end.
  const { at, get } = storeWith();
  expect(await Promise.all([get(), get(), get()])).toEqual(['read 1', 'read 1', 'read 1']);
  at.now += 2999;
  expect(await get(), 'inside the 3 seconds').toBe('read 1');
  at.now += 1;
  expect(await get(), 'after them').toBe('read 2');
});

test('7b a failed read is not kept', async () => {
  // Breaks when a rejected promise stays in the store: Home would be blind for longer than its sources are.
  const { get, raw } = storeWith();
  const broken = () => Promise.reject(new TypeError('away'));
  expect((await Promise.allSettled([raw(good(IDS), broken), raw(good(IDS), broken)])).map(({ status }) => status)).toEqual(['rejected', 'rejected']);
  expect(await get()).toBe('read 1');
});

test('7c a new id list empties the store, and with no list nothing goes out', async () => {
  // Breaks when the kept answer does not look at the list that masked it, or when two bundles with the same list empty the store of each other.
  const { used, get } = storeWith();
  expect(await get()).toBe('read 1');
  expect(await get(good([...IDS])), 'the same ids in another array').toBe('read 1');
  expect(await get(good(IDS_WITH_WORD)), 'one id more').toBe('read 2');
  expect(used[1], 'the read gets the new list').toEqual(IDS_WITH_WORD);
  // A list that changes while a read is open: the caller of now does not get the answer of then.
  expect(await Promise.all([get(good(IDS)), get(good(IDS_WITH_WORD))])).toEqual(['read 3', 'read 4']);
  for (const list of [{ ok: false, reason: 'absent' }, good([])] as ListedIds[]) await expect(get(list)).rejects.toThrow(ListedIdsUnavailable);
  expect(used.length, 'no read without a list').toBe(4);
});

test('7f each answer says since when its id list is in use, and says nothing about the list', async () => {
  // Breaks when the time stays the same after a change of the list, when it changes without one, or when a slow read of the old list gets the time of the new one.
  const { at, raw } = storeWith();
  const since = async (ids: string[], read = async () => ({ sentence: 'x' }) as HomeView) => (await raw(good(ids), read)).masked_since;
  const first = await since(IDS);
  at.now += 10_000;
  expect(await since([...IDS]), 'the same ids').toBe(first);
  let finish: (view: HomeView) => void = () => undefined;
  at.now += 10_000;
  const slow = since(IDS, () => new Promise((done) => { finish = done; }));
  const second = await since(IDS_WITH_WORD);
  finish({ sentence: 'old' } as HomeView);
  expect(await slow, 'a read of the old list keeps its time').toBe(first);
  expect(Date.parse(second)).toBeGreaterThan(Date.parse(first));
  // Back to the first list in the same moment: a new time again, or a text of the second list would count as one of the first.
  expect(Date.parse(await since(IDS))).toBeGreaterThan(Date.parse(second));
  expect(second).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
});

test('7e a read that never ends gives its place to a new one after 90 seconds', async () => {
  // Breaks when the store waits without an end: the client gives up after 15 seconds, and each later request would wait for the same dead read.
  const { at, get, raw } = storeWith();
  const dead = raw(good(IDS), () => new Promise<HomeView>(() => undefined));
  const first = (call: Promise<unknown>) => Promise.race([call, new Promise((done) => setTimeout(() => done('still waiting'), 50))]);
  at.now += 89_999;
  expect(await first(get()), 'before the limit it shares the read that runs').toBe('still waiting');
  at.now += 1;
  expect(await first(get()), 'after it').toBe('read 1');
  expect(await first(dead), 'the dead read stays dead').toBe('still waiting');
  expect(await get(), 'and the new answer is kept').toBe('read 1');
});

// ---------------------------------------------------------------- 10: the last reading

const AT = Date.parse('2026-12-30T06:06:00.000Z'); // 00:06 in Central time
const MINUTE = 60_000;
const NOTHING = 'Nothing waits for you.';
/** A store with one reading of 00:06 in it, in which nothing waits. `slow`: a read that ends when the test says so. */
async function storeAt0006() {
  const at = { now: AT };
  const get = createHomeStore({ now: () => at.now, waitMs: 20 });
  const view = (sentence: string): HomeView => ({
    read_at: new Date(at.now).toISOString(), sentence, sources: { total: 1, ok: 1 }, problems: [], silent: [],
    sections: [
      { key: 'pulls', line: 'none open', state: 'plain', scope: null, at: null, more: ['none landed'], items: [] },
      { key: 'spend', line: 'not checked yet', state: 'not_checked', scope: null, at: null, more: [], items: [] },
    ],
    groups: [
      { key: 'question', state: 'ok', last_ok: null, count: 0, items: [] },
      { key: 'merge', state: 'failed', last_ok: null, count: null, items: [] },
      { key: 'stall', state: 'part', last_ok: null, count: 0, items: [] },
    ],
  });
  const open: { end: (sentence?: string) => void; fail: () => void }[] = [];
  const slow = () => new Promise<HomeView>((done, fail) => { open.push({ end: (sentence = 'new') => done(view(sentence)), fail: () => fail(new TypeError('away')) }); });
  const quick = async () => view(NOTHING);
  const first = await get(good(IDS), quick);
  return { at, get: (read: () => Promise<HomeView> = slow, list = good(IDS)) => get(list, read), open, first, quick, view };
}
const waits = (call: Promise<unknown>) => Promise.race([call.then(() => 'answers', () => 'fails'), new Promise((done) => setTimeout(() => done('waits'), 200))]);

test('10a the last reading answers while one new reading runs', async () => {
  const { at, get, open, first } = await storeAt0006();
  expect(first, 'a new reading').toMatchObject({ reading_again: false, age_ms: 0 });
  at.now += 5 * MINUTE;
  const [one, two] = await Promise.all([get(), get()]);
  at.now += 1000;
  const three = await get();
  for (const answer of [one, two, three]) expect(answer).toMatchObject({ reading_again: true, read_at: first.read_at });
  expect(open.length, 'one new reading at a time').toBe(1);
  open[0].end();
  await new Promise((done) => setTimeout(done, 0));
  expect(await get()).toMatchObject({ reading_again: false, sentence: 'new' });
  expect(open.length).toBe(1);
});

test('10b an old reading gives its time and never says that nothing waits', async () => {
  // The board tool gives an outside AI no sentence, so the groups must say it too: only `ok` means that an empty list is empty.
  const { at, get } = await storeAt0006();
  at.now += 5 * MINUTE;
  const old = await get();
  expect(old.sentence).toBe('Reading again. This is the list of 00:06.');
  expect(old.groups.map(({ key, state, count }) => [key, state, count])).toEqual([['question', 'part', 0], ['merge', 'failed', null], ['stall', 'part', 0]]);
  expect(old.groups.map(({ whole_then }) => whole_then), 'the page can still tell which group was read in part only').toEqual([true, undefined, undefined]);
  expect(old.sections.map(({ line }) => line), 'a fact of then has its time, and what was not read stays so').toEqual(['none open, read at 00:06', 'not checked yet']);
  expect(old.sections.map(({ more }) => more), 'the small words too').toEqual([['none landed', 'read at 00:06'], []]);
  expect(old.problems, 'a new read runs since a moment: no alarm').toEqual([]);
});

test('10c each answer from the memory has the mark and its age, and a new one that comes in time has none', async () => {
  // A first visitor does not know the list. With no mark he reads "nothing waits" about a moment before the question came.
  const { at, get } = await storeAt0006();
  at.now += 5000;
  expect(await get()).toMatchObject({ reading_again: true, age_ms: 5000, sentence: 'Reading again. This is the list of 00:06.' });
  const other = await storeAt0006();
  other.at.now += 5 * MINUTE;
  const inTime = await other.get(async () => { await new Promise((done) => setTimeout(done, 1)); return other.view('in time'); });
  expect([inTime.sentence, inTime.reading_again]).toEqual(['in time', false]);
});

test('10d a reading of more than 10 minutes ago does not answer', async () => {
  const { at, get } = await storeAt0006();
  at.now += 10 * MINUTE;
  expect(await waits(get())).toBe('answers');
  at.now += 1;
  expect(await waits(get())).toBe('waits');
  // The clock of the computer can go back too: then nobody knows how old the reading is.
  const back = await storeAt0006();
  back.at.now -= 11 * MINUTE;
  expect(await waits(back.get())).toBe('waits');
});

test('10e a failed new reading empties the memory', async () => {
  const { at, get, open } = await storeAt0006();
  at.now += 5 * MINUTE;
  await get();
  open[0].fail();
  await new Promise((done) => setTimeout(done, 0));
  expect(await waits(get()), 'the old list does not stand in for sources that broke').toBe('waits');
  const young = await storeAt0006();
  young.at.now += 5000;
  expect(await waits(young.get(() => Promise.reject(new TypeError('away')))), 'a young list hides no failure either').toBe('fails');
});

test('10f the last reading belongs to its id list', async () => {
  const { at, get } = await storeAt0006();
  at.now += MINUTE;
  expect(await waits(get(undefined, good(IDS_WITH_WORD))), 'another list').toBe('waits');
  for (const list of [{ ok: false, reason: 'absent' }, good([])] as ListedIds[]) await expect(get(undefined, list)).rejects.toThrow(ListedIdsUnavailable);
});

test('10g a dead read that ends late changes nothing', async () => {
  for (const how of ['end', 'fail'] as const) {
    const { at, get, open, quick } = await storeAt0006();
    at.now += MINUTE;
    await get(); // this read hangs
    at.now += 91_000;
    const newer = await get(quick);
    open[0][how]();
    await new Promise((done) => setTimeout(done, 0));
    at.now += MINUTE;
    expect(await get(), how).toMatchObject({ reading_again: true, read_at: newer.read_at });
  }
  const { at, get, open } = await storeAt0006();
  at.now += MINUTE;
  await get();
  at.now += 91_000;
  await get(() => Promise.reject(new TypeError('away'))).catch(() => undefined);
  open[0].end();
  await new Promise((done) => setTimeout(done, 0));
  at.now += 5000;
  expect(await waits(get()), 'the newer read failed, so there is no last reading').toBe('waits');
});

test('10j after the clock went back, only readings of the new time count', async () => {
  const { at, get } = await storeAt0006();
  at.now -= 5 * MINUTE;
  expect(await waits(get()), 'nobody knows how old the last reading is').toBe('waits');
  at.now += 5 * MINUTE + 5000;
  expect(await waits(get()), 'and it does not look young when the clock comes to its time again').toBe('waits');
  const other = await storeAt0006();
  other.at.now -= 5 * MINUTE;
  const newer = await other.get(async () => other.view('one question'));
  expect(newer.sentence).toBe('one question');
  other.at.now += 5 * MINUTE - 10_000; // ten seconds before the time of the first reading
  expect(await other.get(), 'the newer reading, not the one of "later"').toMatchObject({ reading_again: true, read_at: newer.read_at });
});

test('10k one slow read runs alone, and its result is the list of now', async () => {
  const { at, get, open } = await storeAt0006();
  at.now += MINUTE;
  const startMs = at.now;
  for (; at.now < startMs + 52_000; at.now += 6000) await get();
  expect(open.length, 'one read at a time').toBe(1);
  open[0].end();
  await new Promise((done) => setTimeout(done, 0));
  expect(await get()).toMatchObject({ sentence: 'new', reading_again: false, age_ms: at.now - startMs });
  expect(open.length).toBe(1);
});

test('10l after 30 seconds with no new list, the old one names that as a problem', async () => {
  // The page shows its red box for a question that can be hidden only when a problem stands in the answer (HomeVoice.tsx).
  const { at, get, open } = await storeAt0006();
  at.now += MINUTE;
  await get();
  at.now += 30_000;
  expect((await get()).problems).toEqual([]);
  at.now += 1;
  const problem = [{ name: 'Home', text: 'no new list since 00:06' }];
  expect((await get()).problems).toEqual(problem);
  at.now += 61_000; // the dead read gave its place to another one: the alarm goes on
  expect((await get()).problems).toEqual(problem);
  expect(open.length).toBe(2);
  open[1].end();
  await new Promise((done) => setTimeout(done, 0));
  expect(await get()).toMatchObject({ reading_again: false, problems: [] });
  // A late end of the first read says nothing about the second one, which hangs since 31 seconds.
  const late = await storeAt0006();
  late.at.now += MINUTE;
  await late.get();
  late.at.now += 90_000;
  await late.get();
  late.open[0].end();
  await new Promise((done) => setTimeout(done, 0));
  late.at.now += 30_001;
  expect((await late.get()).problems).toMatchObject([{ name: 'Home' }]);
});

test('10h Home reads again every 3 minutes with one timer, also when nobody asks', async () => {
  test.setTimeout(60_000);
  const holder = globalThis as typeof globalThis & { __agenticOsHomeStore?: unknown; __agenticOsHomeTimer?: NodeJS.Timeout };
  const [real, clock] = [globalThis.setInterval, Date.now];
  const timers: { run: () => void; ms: number }[] = [];
  const clean = () => { clearInterval(holder.__agenticOsHomeTimer); delete holder.__agenticOsHomeTimer; delete holder.__agenticOsHomeStore; };
  clean();
  let ahead = 0;
  try {
    Date.now = () => clock() + ahead; // before the store is made: it keeps the clock that it finds
    globalThis.setInterval = ((run: () => void, ms: number) => { timers.push({ run, ms }); return real(() => undefined, 1e6); }) as typeof setInterval;
    const times = await withServer({}, async () => {
      const { readHome } = await import('../src/server/queries/home');
      const first = Date.parse((await readHome()).read_at);
      await readHome();
      const own = timers.filter(({ ms }) => ms === 3 * MINUTE);
      expect(own.length, 'one timer').toBe(1);
      expect(holder.__agenticOsHomeTimer?.hasRef(), 'it keeps no process alive').toBe(false);
      ahead = 5 * MINUTE;
      own[0].run();
      await new Promise((done) => setTimeout(done, 50));
      const asked = Date.now();
      let answer = await readHome();
      while (answer.reading_again) answer = await readHome();
      return { first, second: Date.parse(answer.read_at), asked };
    });
    expect(times.second - times.first).toBeGreaterThan(4 * MINUTE);
    expect(times.second, 'the timer made it, not the call').toBeLessThan(times.asked);
  } finally {
    globalThis.setInterval = real;
    Date.now = clock;
    clean();
  }
});

test('10i the id list is read one time for the whole server, without a stop, and a failed read is not kept', async () => {
  test.setTimeout(60_000);
  const holder = globalThis as typeof globalThis & { __agenticOsListedIds?: unknown };
  delete holder.__agenticOsListedIds;
  try {
    await withServer({}, async () => {
      const { readListedIds } = await import('../src/server/sources/listed-ids');
      const root = String(process.env.AGENTIC_OS_LISTED_ID_ROOT);
      const now = Date.now();
      let workedOn = false;
      setImmediate(() => { workedOn = true; });
      const [one, two] = await Promise.all([readListedIds(now), readListedIds(now)]);
      expect(one).toMatchObject({ ok: true });
      expect(two, 'both calls share one read').toBe(one);
      expect(workedOn, 'the server worked on while the files were read').toBe(true);
      expect(holder.__agenticOsListedIds, 'one list for all bundles of the app').toBeTruthy();
      writeFileSync(join(root, 'scripts/eval/review-eval/config.json'), '{');
      expect(await readListedIds(now + 59_999), 'kept for 60 seconds').toBe(one);
      expect(await readListedIds(now + 60_000), 'then read again').toEqual({ ok: false, reason: 'bad' });
      writeFileSync(join(root, 'scripts/eval/review-eval/config.json'), '{}');
      expect(await readListedIds(now + 60_001), 'a failure is not kept').toEqual(one);
    });
  } finally {
    delete holder.__agenticOsListedIds;
  }
});

test('7d the route answers from the store', async () => {
  // Breaks when the route reads the sources for each request: the time of the read is another one then.
  test.setTimeout(60_000);
  const answers = await withServer({}, async () => {
    const { GET } = await import('../src/app/api/home/route');
    const one = async () => { const response = await GET(); return { status: response.status, cache: response.headers.get('cache-control'), readAt: ((await response.json()) as HomeView).read_at }; };
    return [await one(), await one()];
  });
  expect(answers[0]).toEqual({ status: 200, cache: 'no-store', readAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) });
  expect(answers[1]).toEqual(answers[0]);
});

test('8 the first 8 characters of a session id open that session, and never one of two', async () => {
  // Breaks when page.tsx does not ask fullSessionId, when the first of two files wins, or when a file that is no session counts.
  test.setTimeout(60_000);
  const [one, twin, other] = ['aaaa1111-0000-4000-8000-000000000001', 'bbbb2222-0000-4000-8000-000000000002', 'bbbb2222-0000-4000-8000-000000000003'];
  const files = Object.fromEntries([one, twin, other, 'aaaa1111 copy', 'dddd4444-old'].map((name) => [`state/${name}.json`, { sessionId: name, at: Date.now() }]));
  const opened = await withServer(files, async () => {
    const { fullSessionId } = await import('../src/server/sources/state-files');
    const asked = ['aaaa1111', 'AAAA1111', one, 'bbbb2222', 'cccc3333', 'dddd4444', '../../aa', 'aaaa1111-0000'];
    const ids = Object.fromEntries(await Promise.all(asked.map(async (id) => [id, await fullSessionId(id)] as const)));
    const { default: Page } = await import('../src/app/(mission-control)/page');
    const page = await Page({ searchParams: Promise.resolve({ view: 'sessions', session: 'aaaa1111' }) });
    return { ids, none: await fullSessionId(null), page: page.props as { initialSession: string | null; initialView: string; initial: { detail: { id: string } | null } } };
  });
  expect(opened.ids).toEqual({
    aaaa1111: one, AAAA1111: one, [one]: one,
    // Two files, or none: the text stays as it is, and the page says "not available" as before.
    bbbb2222: 'bbbb2222', cccc3333: 'cccc3333', dddd4444: 'dddd4444',
    // Not 8 hex characters: no file name is looked at.
    '../../aa': '../../aa', 'aaaa1111-0000': 'aaaa1111-0000',
  });
  expect(opened.none).toBeNull();
  // The database does not answer here. The page keeps the full id all the same, or no later poll could find the session: the API takes only full ids.
  expect(opened.page).toMatchObject({ initialSession: one, initialView: 'sessions', initial: { detail: null } });
});

test('PA20 GET /api/home reads a real store file and a real log file through readTapSources', async () => {
  // Breaks when home.ts skips readTapSources, keeps the old globalThis store answer, or loses Land questions or landYes on the route.
  test.setTimeout(60_000);
  const holder = globalThis as typeof globalThis & { __agenticOsHomeStore?: unknown };
  const head = 'a1b2c3d4'.repeat(5);
  const now = Date.now();
  const at = (ms: number) => new Date(ms).toISOString();
  const files = {
    'dash/open-prs.json': {
      schema: 1, exportedAt: at(now - MIN), repo: 'Rev4nchist/Continuous-Claude-v3',
      rows: [{ pr: 29, headRef: 'card/made-up-29', head, draft: false, ready: true, ci: [], status: 'ok' }],
      landed: { source: 'none', rows: [] },
    },
    'taps/store.json': {
      version: 1,
      offers: {
        cc17: { step: 'land', key: 'Rev4nchist/Continuous-Claude-v3#17', head, at: at(now - MIN), open: true },
        other23: { step: 'land', key: 'made-up/other#23', head, at: at(now - 2 * MIN), open: true },
      },
      decisions: {
        [`land\nRev4nchist/Continuous-Claude-v3#29\n${head}`]: {
          label: 'Land when READY (from the review pick)', at: at(now - 2 * MIN), tapAt: at(now - 20 * MIN), entry: 'tap', tree: null, nonce: null,
        },
      },
      misses: {},
    },
  };
  try {
    const result = await withServer(files, async () => {
      const logPath = join(dirname(process.env.AGENTIC_OS_DECISIONS_FILE ?? ''), 'decision-log.jsonl');
      writeFileSync(logPath, `${JSON.stringify({ v: 1, kind: 'tap', at: at(now - 5 * MIN), step: 'review', repo: 'Rev4nchist/Continuous-Claude-v3', pr: 31, branch: null, head, label: 'Free review' })}\n`);
      delete holder.__agenticOsHomeStore;
      const { GET } = await import('../src/app/api/home/route');
      const response = await GET();
      return { status: response.status, view: (await response.json()) as HomeView };
    });
    expect(result.status).toBe(200);
    expect(result.view.sources.total).toBe(17);
    expect(result.view.problems.map(({ name }) => name)).not.toContain('Land questions');
    expect(result.view.problems.map(({ name }) => name)).not.toContain('Your answers');
    const merge = result.view.groups.find(({ key }) => key === 'merge');
    expect(merge?.items).toMatchObject([
      { id: 'land:other/23', source: 'Land questions', project: null, words_of: null, opens: null, sentence: 'other, pull request 23: the Land question is open' },
      { id: 'land:17', source: 'Land questions', opens: { section: 'pulls', ref: '17' }, sentence: 'Pull request 17: the Land question is open' },
    ]);
    const pulls = result.view.sections.find(({ key }) => key === 'pulls');
    expect(pulls).toMatchObject({ state: 'merge', line: '2 ready to merge' });
    expect(pulls?.more[0]).toBe('1 answered, not landed');
  } finally {
    delete holder.__agenticOsHomeStore;
  }
});

test('PA26 a feed with no time, or with a time of tomorrow, hides no Land question', async () => {
  // Breaks when home.ts lets the time of the read, or a time in the future, stand for the time of the feed.
  test.setTimeout(60_000);
  const [head, newHead] = ['a1b2c3d4'.repeat(5), '9f8e7d6c'.repeat(5)];
  const now = Date.now();
  const at = (ms: number) => new Date(ms).toISOString();
  const offer = (pr: number) => ({ step: 'land', key: `Rev4nchist/Continuous-Claude-v3#${pr}`, head: newHead, at: at(now - 10 * MIN), open: true });
  /** The feed holds 29 at the head before the push, and does not hold 31. */
  const mergesWith = (exportedAt: string | undefined) => withServer({
    'dash/open-prs.json': {
      schema: 1, exportedAt, repo: 'Rev4nchist/Continuous-Claude-v3', rows: [{ pr: 29, headRef: 'card/made-up-29', head, draft: false, ready: true, ci: [], status: 'ok' }],
      landed: { source: 'none', rows: [] },
    },
    'taps/store.json': { version: 1, offers: { a: offer(29), b: offer(31) }, decisions: {}, misses: {} },
  }, async () => {
    const { getHomeView } = await import('../src/server/queries/home');
    const view = await getHomeView(now, good(IDS));
    return [view.groups.find(({ key }) => key === 'merge')?.items.map(({ id }) => id).sort(), view.problems.find(({ name }) => name === 'Pull requests')?.text];
  });
  expect(await mergesWith(undefined), 'no time').toEqual([['land:29', 'land:31'], 'read in part']);
  expect(await mergesWith(at(now + 24 * 60 * MIN)), 'tomorrow').toEqual([['land:29', 'land:31'], 'read in part']);
  expect(await mergesWith(at(now - MIN)), 'control: a feed that is newer than both questions').toEqual([[], undefined]);
});
