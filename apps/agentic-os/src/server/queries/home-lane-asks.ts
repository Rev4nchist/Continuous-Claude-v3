/** One note of a lane, newest first in a list. */
export type NoteEvent = { atMs: number; note: string };

/**
 * Since when a lane asks Dave what it asks now: the first event of the unbroken run of notes that gives the same ask. `askOf` is the rule of
 * scripts/coordination/board-columns.mjs. `whole` is false when older notes exist than the ones read: then a run that reaches the end is "at least".
 */
export function askSince(ask: string, notes: readonly NoteEvent[], askOf: (note: string) => string | null, whole: boolean): { sinceMs: number | null; atLeast: boolean } {
  throw new Error(`not built yet (${ask.length}, ${notes.length}, ${typeof askOf}, ${whole})`);
}
