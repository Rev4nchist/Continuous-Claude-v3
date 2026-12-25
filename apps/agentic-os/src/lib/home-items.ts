import type { HomeSources, HomeView } from './home-types';

/** All sources in, the answer of Home out. PURE: no file, no clock, no 'server-only', no '@/' import. `mask` takes the listed ids out of a text. */
export function buildHome(sources: HomeSources, mask: (text: string) => string): HomeView {
  throw new Error(`not built yet (${typeof sources}, ${typeof mask})`);
}
