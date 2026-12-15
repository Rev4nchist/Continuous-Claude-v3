// The step text and the ask text of a session card (card fleet-floor-card-step-ask). Pure: no database, no server-only import, so a
// unit test can load it. Both texts are scrubbed of shas, PR numbers, session uuids and links BEFORE they are cut, because a sha cut
// in half is no longer a sha and the scrub would keep it. The boundary mask of the snapshot still removes listed ids afterwards.
import { scrubText } from './lane-notes-parse';
import type { WorkSummary } from './session-plan';

export const STEP_TEXT_LIMIT = 160;
export const ASK_TEXT_LIMIT = 200;

/** One line, scrubbed, then cut at a word to `limit` characters (the ellipsis counts), with an ellipsis when cut. Empty text gives null. */
export function scrubAndCut(text: string, limit: number): string | null {
  const flat = scrubText(text.replace(/\s+/g, ' ').trim());
  if (flat === '') return null;
  if (flat.length <= limit) return flat;
  const head = flat.slice(0, limit - 1);
  const space = head.lastIndexOf(' ');
  const cut = space >= limit - 50 ? head.slice(0, space) : head.replace(/[\uD800-\uDBFF]$/, '');
  return `${cut.trimEnd()}…`;
}

/** The current step of a card: the text of its work summary (same rule), or null with no open step. */
export function stepTextOf(work: WorkSummary | null | undefined): string | null {
  return work ? scrubAndCut(work.text, STEP_TEXT_LIMIT) : null;
}

/**
 * The oldest open ask of a card. `asks` is the counted list (countedAsks, the list askOpen counts), in the order the brief keeps them.
 * A stale ask gives null, as the card reads askOpen 0 for it.
 */
export function askTextOf(asks: readonly { text: string }[], stale: boolean): string | null {
  const first = asks[0];
  if (stale || first === undefined) return null;
  return scrubAndCut(first.text, ASK_TEXT_LIMIT);
}
