import type { HomeView } from './home-types';
import type { ListedIds } from './listed-id-mask';

type Read = (list: { ok: true; ids: string[] }) => Promise<HomeView>;
/** Not built yet. */
export const createHomeStore = (_options: { now?: () => number; keepMs?: number } = {}) => (list: ListedIds, read: Read): Promise<HomeView> => read(list as { ok: true; ids: string[] });
