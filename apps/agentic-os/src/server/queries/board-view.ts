import type { BoardActivity, BoardCard, BoardPrTap, BoardView } from '@/lib/board-types';
import type { ListedIds } from '@/lib/listed-id-mask';
import type { BoardModules } from '@/server/sources/board-shared';

import type { OpenPrFeed } from './pr-feed-parse';

/**
 * The reads of the /board page (card board-mcp-p2-app-read-only). They run on the app's one pool (db.$client), never on a second one.
 * Skeletons: the tests come first.
 *
 * No 'server-only' here, as in board-shared.ts: the pure spec e2e/board-view.spec.ts imports this file in plain Node.
 */

/** The longest title of a card, in characters. */
export const TITLE_MAX = 300;

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };

/** What one read needs. `ids` is the listed-id list: a context with no list does not exist (code `ids`). */
export type BoardContext = {
  modules: BoardModules;
  ids: string[];
  db: Db;
  nameOf: (sessionId: string) => string | null;
  prFeed: () => Promise<OpenPrFeed>;
};

export type BoardReads = {
  board: (project: string) => Promise<BoardView>;
  activity: (project: string, after?: string) => Promise<BoardActivity>;
  card: (project: string, laneId: string) => Promise<BoardCard | null>;
};

const notBuilt = (...used: unknown[]): never => {
  void used;
  throw new Error('not built yet');
};

export const nameLookup = (
  readName: (sessionId: string) => unknown,
  mask: (text: string) => string,
  clean: (value: unknown) => string | null,
): ((sessionId: string) => string | null) => notBuilt(readName, mask, clean);

export const listedOrStop = (list: ListedIds): string[] => notBuilt(list);

export const prTapRows = (feed: OpenPrFeed): BoardPrTap[] | null => notBuilt(feed);

export const readActivityView = async (ctx: BoardContext, project: string, after?: string): Promise<BoardActivity> => notBuilt(ctx, project, after);

export const createBoardStore = (
  context: () => Promise<BoardContext>,
  options?: { now?: () => number; keepMs?: number },
): { board: (project: string) => Promise<BoardView>; size: () => number } => notBuilt(context, options);

export const answerBoard = async (
  params: URLSearchParams,
  reads: BoardReads,
  log?: (line: string) => void,
): Promise<{ status: number; body: unknown }> => notBuilt(params, reads, log);

/** The two numbers that prove the run-time load. The route uses it until the view is built. */
export async function readBoardVersion(project: string): Promise<{ contract: number; schema: number }> {
  const [{ loadBoardModules }, { db }] = await Promise.all([import('@/server/sources/board-shared'), import('@/db')]);
  const { read, mask } = await loadBoardModules();
  const board = await read.readBoard(db.$client, { project, nameOf: () => null, mask: () => mask.TOKEN });
  return { contract: read.CONTRACT_VERSION, schema: board.schema };
}
