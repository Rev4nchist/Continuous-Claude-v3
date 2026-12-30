import { LIST_NOW_MS, oldReading } from './home-old';
import type { HomeAnswer, HomeView } from './home-types';
import { keeper, type Keep } from './keeper';
import type { ListedIds } from './listed-id-mask';
import { ListedIdsUnavailable } from './snapshot-mask';

/**
 * The store of the answer of Home (card app-home-page): each open tab asks every 5 seconds, and one read of all sources serves them all. PURE but for the
 * kept answers: no file, no server.
 *
 * On a full computer one read can take much longer than a person waits. So the store remembers the last reading, and it answers when a new one is not there
 * after WAIT_MS. The new one goes on, one at a time. Up to LIST_NOW_MS old, the last reading counts as one of now. Older, it goes out as `oldReading`: it says
 * its time and never that nothing waits. Over OLDEST_MS, and after a read that failed, there is no last reading: the caller waits.
 *
 * The kept answers were masked with one id list. So a call with other ids empties the store, and a call with no usable list gets no answer at all, also not
 * a kept one. The ids are compared, not the array: a new read of the list gives a new array.
 */

const KEEP_MS = 3000;
/** With no reading that can answer, the caller waits for the new one. Else for this long only. */
const WAIT_MS = 1000;
const OLDEST_MS = 10 * 60_000;

export type GoodList = Extract<ListedIds, { ok: true }>;
export type HomeStore = (list: ListedIds, read: (list: GoodList) => Promise<HomeView>) => Promise<HomeAnswer>;

/** One id list in use: its ids, since when, the answer that was masked with it, and the last reading that ended well. */
type InUse = { ids: string; sinceMs: number; keep: Keep<HomeAnswer>; last: { answer: HomeAnswer; startMs: number } | null };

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
  async function readInto(mine: InUse, read: () => Promise<HomeView>): Promise<HomeAnswer> {
    const startMs = now();
    const remember = (last: InUse['last']): void => { if (mine.last === null || mine.last.startMs <= startMs) mine.last = last; };
    try {
      const answer = { ...await read(), masked_since: new Date(mine.sinceMs).toISOString(), reading_again: false };
      remember({ answer, startMs });
      return answer;
    } catch (error) {
      remember(null);
      throw error;
    }
  }

  return async (list, read) => {
    if (!list.ok || list.ids.length === 0) throw new ListedIdsUnavailable();
    const ids = list.ids.join('\n');
    // Always a later time than before, also for two changes in one moment. A read that runs keeps the time of the list that it was started with.
    if (inUse?.ids !== ids) inUse = { ids, sinceMs: Math.max(now(), (inUse?.sinceMs ?? 0) + 1), keep: keeper(now, keepMs), last: null };
    const mine = inUse;
    const reading = mine.keep(() => readInto(mine, () => read(list)));
    if (mine.last === null) return reading;
    const fresh = await inTime(reading, waitMs);
    if (fresh !== null) return fresh;
    // The clock can go back: a reading of "later than now" has no known age, so its distance counts.
    const age = mine.last === null ? Infinity : Math.abs(now() - mine.last.startMs);
    if (mine.last === null || age > OLDEST_MS) return reading;
    return age <= LIST_NOW_MS ? mine.last.answer : oldReading(mine.last.answer, now());
  };
}
