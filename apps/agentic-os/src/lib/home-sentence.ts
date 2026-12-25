import type { HomeGroup } from './home-types';

/** The one sentence of Home. PURE. `allRead` is false when any source of Home was not read whole, also one that gives no group (HomeView.problems). */
export function homeSentence(groups: readonly HomeGroup[], allRead: boolean, nowMs: number): string {
  throw new Error(`not built yet (${groups.length}, ${allRead}, ${nowMs})`);
}
