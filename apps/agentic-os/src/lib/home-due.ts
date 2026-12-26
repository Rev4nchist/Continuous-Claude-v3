import type { HomeItem } from './home-types';

/**
 * Can Dave act on it now? (card app-home-page) Later to-dos, guessed stalls and old marks are not due. PURE.
 *
 * One rule for the sentence and for the rows that stand open on the page: when the two disagree, the page names a thing that the sentence did not count.
 */
export const isDue = ({ kind, when, certainty }: Pick<HomeItem, 'kind' | 'when' | 'certainty'>): boolean =>
  kind === 'question' || kind === 'merge' || (kind === 'todo' && when === 'now') || (kind === 'stall' && certainty === 'sure');
