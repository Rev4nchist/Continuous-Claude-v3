import type { LaneNoteView } from '../src/server/queries/lane-notes-parse';

/**
 * The one place of a mission-control answer that may hold a lane holder's session id and the masked WAITS ON and NEXT texts:
 * the `laneNotes` views (card fleet-floor-lane-notes; read by a page outside this repo). The specs that hunt for an id or a note
 * canary take those three fields out first, so the same value anywhere else still fails them.
 */
type Notes = { laneNotes?: { lanes?: Partial<LaneNoteView>[] }; detail?: { laneNotes?: Partial<LaneNoteView>[] } | null };

/** The answer as text, without the three allowed fields. */
export function outsideLaneNotes(answer: string): string {
  const body = JSON.parse(answer) as Notes;
  for (const view of [...(body.laneNotes?.lanes ?? []), ...(body.detail?.laneNotes ?? [])]) {
    delete view.holder;
    delete view.waitsOn;
    delete view.next;
  }
  return JSON.stringify(body);
}

/**
 * The page HTML holds the same feed as escaped text. Takes out at most `allowed` holder fields that name this session, so the
 * id in any other field, or in one holder field more than the answer has, stays in the text.
 */
export function withoutHolder(html: string, sessionId: string, allowed: number): string {
  let left = allowed;
  const forms = [`"holder":"${sessionId}"`, `\\"holder\\":\\"${sessionId}\\"`];
  return forms.reduce((text, field) => text.replaceAll(field, (found) => (left-- > 0 ? '' : found)), html);
}

/** How many lane views of the answer this session holds. */
export function holderViews(answer: string, sessionId: string): number {
  const body = JSON.parse(answer) as Notes;
  return [...(body.laneNotes?.lanes ?? []), ...(body.detail?.laneNotes ?? [])].filter((view) => view.holder === sessionId).length;
}
