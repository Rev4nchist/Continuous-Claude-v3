import type { HomeAnswer, HomeView } from './home-types';
import { keeper, type Keep } from './keeper';
import type { ListedIds } from './listed-id-mask';
import { ListedIdsUnavailable } from './snapshot-mask';

/**
 * The store of the answer of Home (card app-home-page): each open tab asks every 5 seconds, and one read of all sources serves them all. PURE but for the
 * kept answer: no file, no server.
 *
 * The kept answer was masked with one id list. So a call with other ids empties the store, and a call with no usable list gets no answer at all, also not
 * the kept one. The ids are compared, not the array: Next can load the reader of the list once for each bundle, and each one holds its own array.
 */

const KEEP_MS = 3000;

export type GoodList = Extract<ListedIds, { ok: true }>;
export type HomeStore = (list: ListedIds, read: (list: GoodList) => Promise<HomeView>) => Promise<HomeAnswer>;

/** One id list in use: its ids, since when, and the answer that was masked with it. */
type InUse = { ids: string; sinceMs: number; keep: Keep<HomeAnswer> };

export function createHomeStore({ now = Date.now, keepMs = KEEP_MS }: { now?: () => number; keepMs?: number } = {}): HomeStore {
  let inUse: InUse | null = null;
  return async (list, read) => {
    if (!list.ok || list.ids.length === 0) throw new ListedIdsUnavailable();
    const ids = list.ids.join('\n');
    // Always a later time than before, also for two changes in one moment. A read that runs keeps the time of the list that it was started with.
    if (inUse?.ids !== ids) inUse = { ids, sinceMs: Math.max(now(), (inUse?.sinceMs ?? 0) + 1), keep: keeper(now, keepMs) };
    const masked_since = new Date(inUse.sinceMs).toISOString();
    return inUse.keep(async () => ({ ...await read(list), masked_since }));
  };
}
