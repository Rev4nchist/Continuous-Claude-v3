import { oldReading } from './home-old';
import type { HomeAnswer, HomeView } from './home-types';
import { keeper, type Keep } from './keeper';
import type { ListedIds } from './listed-id-mask';
import { ListedIdsUnavailable } from './snapshot-mask';

/**
 * The store of the answer of Home (card app-home-page): each open tab asks every 5 seconds, and one read of all sources serves them all. PURE but for the
 * kept answers: no file, no server.
 *
 * On a full computer one read can take much longer than a person waits. So the store remembers the last reading, and it answers when a new one is not there
 * after WAIT_MS. The new one goes on, one at a time. An answer from the memory is always marked and says its time (home-old.ts): only the page knows whether
 * Dave saw that list already. Over OLDEST_MS, and after a read that failed, there is no last reading: the caller waits.
 *
 * The kept answers were masked with one id list. So a call with other ids empties the store, and a call with no usable list gets no answer at all, also not
 * a kept one. The ids are compared, not the array: a new read of the list gives a new array.
 */

const KEEP_MS = 3000;
/** With no reading that can answer, the caller waits for the new one. Else for this long only. */
const WAIT_MS = 1000;
const OLDEST_MS = 10 * 60_000;
/** After this time with no new reading the old one names that as a problem. */
const STUCK_MS = 30_000;

export type GoodList = Extract<ListedIds, { ok: true }>;
export type HomeStore = (list: ListedIds, read: (list: GoodList) => Promise<HomeView>) => Promise<HomeAnswer>;

type Reading = { view: HomeView; startMs: number };
/**
 * One id list in use: its ids, since when, and the reading that was masked with it. `last`: the newest reading that ended, null when it failed.
 * `started` and `ended` count the reads, because the clock can go back. `newestMs`: when the newest read started. `waitsSince`: since when a read has no end.
 */
type InUse = { ids: string; sinceMs: number; keep: Keep<Reading>; last: Reading | null; started: number; ended: number; newestMs: number; waitsSince: number | null };

/** Null when `call` did not end in `ms`. A failure of `call` comes through. */
async function inTime<T>(call: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([call, new Promise<null>((done) => { timer = setTimeout(() => done(null), ms); })]);
  } finally {
    clearTimeout(timer);
  }
}

export function createHomeStore({ now = Date.now, keepMs = KEEP_MS, waitMs = WAIT_MS }: { now?: () => number; keepMs?: number; waitMs?: number } = {}): HomeStore {
  let inUse: InUse | null = null;

  /** One read. A dead one can end after a newer one: then it changes nothing. */
  async function readInto(mine: InUse, read: () => Promise<HomeView>): Promise<Reading> {
    const startMs = now();
    mine.started += 1;
    mine.newestMs = startMs;
    mine.waitsSince ??= startMs;
    const turn = mine.started;
    const ends = (last: Reading | null): void => { if (turn > mine.ended) Object.assign(mine, { last, ended: turn, waitsSince: turn === mine.started ? null : mine.newestMs }); };
    try {
      const reading = { view: await read(), startMs };
      ends(reading);
      return reading;
    } catch (error) {
      ends(null);
      throw error;
    }
  }

  const answerOf = ({ view, startMs }: Reading, { sinceMs }: InUse): HomeAnswer =>
    ({ ...view, masked_since: new Date(sinceMs).toISOString(), reading_again: false, age_ms: Math.max(0, now() - startMs) });

  return async (list, read) => {
    if (!list.ok || list.ids.length === 0) throw new ListedIdsUnavailable();
    const ids = list.ids.join('\n');
    // Always a later time than before, also for two changes in one moment. A read that runs keeps the time of the list that it was started with.
    if (inUse?.ids !== ids) inUse = { ids, sinceMs: Math.max(now(), (inUse?.sinceMs ?? 0) + 1), keep: keeper(now, keepMs), last: null, started: 0, ended: 0, newestMs: 0, waitsSince: null };
    const mine = inUse;
    const reading = mine.keep(() => readInto(mine, () => read(list)));
    const fresh = mine.last === null ? await reading : await inTime(reading, waitMs);
    if (fresh !== null) return answerOf(fresh, mine);
    // The clock went back: nobody knows how old the reading is, and it must not look young when the clock comes to its time again.
    if (mine.last !== null && now() < mine.last.startMs) mine.last = null;
    if (mine.last === null || now() - mine.last.startMs > OLDEST_MS) return answerOf(await reading, mine);
    const stuck = mine.waitsSince !== null && now() - mine.waitsSince > STUCK_MS;
    return oldReading(answerOf(mine.last, mine), now(), stuck ? 'stuck' : 'again');
  };
}
