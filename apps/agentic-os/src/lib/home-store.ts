import type { HomeView } from './home-types';
import { keeper } from './keeper';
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
export type HomeStore = (list: ListedIds, read: (list: GoodList) => Promise<HomeView>) => Promise<HomeView>;

export function createHomeStore({ now = Date.now, keepMs = KEEP_MS }: { now?: () => number; keepMs?: number } = {}): HomeStore {
  let keep = keeper<HomeView>(now, keepMs);
  let maskedWith: string | null = null;
  return async (list, read) => {
    if (!list.ok || list.ids.length === 0) throw new ListedIdsUnavailable();
    const ids = list.ids.join('\n');
    if (ids !== maskedWith) keep = keeper(now, keepMs);
    maskedWith = ids;
    return keep(() => read(list));
  };
}
