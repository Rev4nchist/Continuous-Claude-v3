import 'server-only';

import { db } from '@/db';
import { loadBoardModules } from '@/server/sources/board-shared';

/**
 * The reads of the /board page (card board-mcp-p2-app-read-only). They run on the app's one pool (db.$client), never on a second one.
 *
 * FIRST STEP of the card: only the two numbers that prove the run-time load. No board text leaves this function, so nothing needs a mask yet:
 * every text that the read would cut is replaced by the token, and no name is looked up.
 */
export async function readBoardVersion(project: string): Promise<{ contract: number; schema: number }> {
  const { read, mask } = await loadBoardModules();
  const board = await read.readBoard(db.$client, { project, nameOf: () => null, mask: () => mask.TOKEN });
  return { contract: read.CONTRACT_VERSION, schema: board.schema };
}
