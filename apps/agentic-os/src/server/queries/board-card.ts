import type { BoardCard } from '@/lib/board-types';
import { parseScope } from '@/lib/work-detail';
import type { BoardModules } from '@/server/sources/board-shared';

import { TEXT_MAX, boardGuard, fromDatabase, markEvent, num, shownId, toEvent, toLane, toSeat, type BoardContext } from './board-view';
import { cleanText } from './lane-coord';

/**
 * part=card of GET /api/board (card board-mcp-p2-app-read-only): one opened card with its texts, its dependencies and its last events. The order of the
 * mask is the one of board-view.ts. The threads (notes, proposals, comments) come with their tables: until then the read gives null.
 */

type RawCard = NonNullable<Awaited<ReturnType<BoardModules['read']['readCard']>>>;

/** The parts of a scope come from the text after the mask and the redaction, as in the Work tab: a cut of a part cannot bring a raw text back. */
function toCardLane(lane: RawCard['lane']): BoardCard['lane'] {
  const scope = cleanText(lane.scope, TEXT_MAX);
  const { goal, owns, never } = parseScope(scope);
  return {
    ...toLane({ ...lane, openable: true }), fence: num(lane.fence), scope, goal, owns, never,
    note: cleanText(lane.note, TEXT_MAX), rationale: cleanText(lane.rationale, TEXT_MAX), done_when: cleanText(lane.done_when, TEXT_MAX),
  };
}

/**
 * null when this board has no such card. A card whose id the mask changes is no card either. It is read like any other card and dropped after that: an
 * answer with no read is faster, and it is a 404 while the database is away, so it would name a listed id. A dependency opens only when this board has
 * that lane.
 */
export async function readCardView(ctx: BoardContext, project: string, laneId: string): Promise<BoardCard | null> {
  const guard = boardGuard(ctx);
  const raw = await fromDatabase(() => ctx.modules.read.readCard(ctx.db, { project, laneId, ...guard.readOptions }));
  if (!guard.clearIds([laneId]).has(laneId) || raw === null) return null;
  const { schema, as_of, seat, lane, deps, events, more, notes_total } = raw;
  const clear = guard.clearIds([...(deps ?? []).map((dep) => dep.id), ...events.map((event) => event.lane_id)]);
  const marked = {
    schema, as_of, project, seat, lane, notes_total, events_more: more.events, events: events.map(markEvent(clear)),
    deps: deps && deps.map((dep) => ({ ...dep, openable: dep.state !== null && clear.has(dep.id) })),
  };
  return guard.send(marked, (masked): BoardCard => ({
    schema: num(masked.schema), as_of: masked.as_of, project: masked.project, seat: toSeat(masked.seat), lane: toCardLane(masked.lane),
    deps: masked.deps && masked.deps.map((dep) => ({ ...shownId(dep), met: dep.met, sha8: dep.sha8, state: cleanText(dep.state, 40) })),
    events: masked.events.map(toEvent), events_more: masked.events_more, notes_total: num(masked.notes_total),
  }));
}
