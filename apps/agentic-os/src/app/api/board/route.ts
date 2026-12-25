import { NextResponse, type NextRequest } from 'next/server';

import { readCardView } from '@/server/queries/board-card';
import { answerBoard, appBoardContext, boardStore, readActivityView, type BoardReads } from '@/server/queries/board-view';

/**
 * The read of the /board page (card board-mcp-p2-app-read-only). GET only: any other method answers 405.
 *
 *   ?part=board (default)      the lists of one board; an answer can be 3 seconds old
 *   ?part=card&card=<id>       one opened card; 404 when this board has no such card
 *   ?part=activity&after=<id>  the broadcasts above an event id, or the newest ones
 *   &project=<key>             the board, continuous-claude when it is not given; 404 when there is no such board
 *
 * answerBoard has the rules and the fixed texts of the answers 400, 404 and 503. Nothing is decided here.
 */
export const dynamic = 'force-dynamic';
export const revalidate = 0;

const reads: BoardReads = {
  knows: boardStore.knows,
  board: boardStore.board,
  activity: async (project, after) => readActivityView(await appBoardContext(), project, after),
  card: async (project, laneId) => readCardView(await appBoardContext(), project, laneId),
};

export async function GET(request: NextRequest) {
  const { status, body } = await answerBoard(request.nextUrl.searchParams, reads);
  return NextResponse.json(body, { status, headers: { 'cache-control': 'no-store' } });
}
