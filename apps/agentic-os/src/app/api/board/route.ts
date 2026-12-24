import { NextResponse, type NextRequest } from 'next/server';

import { readBoardVersion } from '@/server/queries/board-view';
import { BoardUnavailable } from '@/server/sources/board-shared';

/**
 * The read of the /board page (card board-mcp-p2-app-read-only). GET only: any other method answers 405.
 *
 * Every error is a fixed text and a fixed code. No answer repeats an input, a path or a message of the database.
 */
export const dynamic = 'force-dynamic';
export const revalidate = 0;

const answer = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'cache-control': 'no-store' } });

const DEFAULT_BOARD = 'continuous-claude';

export async function GET(request: NextRequest) {
  try {
    return answer(await readBoardVersion(request.nextUrl.searchParams.get('project') ?? DEFAULT_BOARD));
  } catch (error) {
    if (error instanceof BoardUnavailable) return answer({ error: error.message, code: error.code }, 503);
    if ((error as { code?: unknown } | null)?.code === 'BAD_INPUT') return answer({ error: 'the project key is not valid', code: 'bad_input' }, 400);
    return answer({ error: 'the board could not be read', code: 'database' }, 503);
  }
}
