import type { TapAnswer } from '../../lib/home-types';

/** The answers in a piece of the tap log (one JSON object on each line). A row that is no usable answer is counted, and closes nothing. */
export function parseTapLog(text: string): { rows: TapAnswer[]; skipped: number } {
  throw new Error(`not built yet (${text.length})`);
}
