import type { BoardCard } from '@/lib/board-types';

import type { BoardContext } from './board-view';

/** part=card of GET /api/board (card board-mcp-p2-app-read-only). Not built yet: the tests come first. */
export async function readCardView(ctx: BoardContext, project: string, laneId: string): Promise<BoardCard | null> {
  void [ctx, project, laneId];
  throw new Error('not built yet');
}
