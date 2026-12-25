import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import type * as BoardColumns from '../../../../../scripts/coordination/board-columns.mjs';
import type * as BoardMask from '../../../../../scripts/coordination/board-mask.mjs';
import type * as BoardRead from '../../../../../scripts/coordination/board-read.mjs';
import type * as BoardScheduled from '../../../../../scripts/coordination/board-scheduled-view.mjs';
import type * as SessionLabel from '../../../../../scripts/coordination/session-label.mjs';

/**
 * The board modules of scripts/coordination, loaded at RUN time (card board-mcp-p2-app-read-only). They hold the reads, the mask and the column rule
 * of the lane board, and the board MCP server uses the same files, so the page needs no second copy of a rule.
 *
 * The files stand outside the app, and turbopack.root pins the bundler to the app: a static import does not build. The types come by `import type`,
 * which the build removes. next dev and next start run in apps/agentic-os, so the repo root is two folders up (the same rule as project-rules.ts).
 *
 * A running server keeps the modules until it restarts. All five load in ONE step, or a land between two loads would mix two versions. BOARD_CONTRACT
 * is the contract number that this app was built for: with another number in board-read.mjs the page stops, it never guesses.
 *
 * No 'server-only' here, as in seat-feed-read.ts: the pure spec e2e/board-view.spec.ts imports this file in plain Node.
 */

export const BOARD_CONTRACT = 1;

export type BoardModules = {
  read: typeof BoardRead;
  mask: typeof BoardMask;
  columns: typeof BoardColumns;
  scheduled: typeof BoardScheduled;
  label: typeof SessionLabel;
};

/** The file of each module. A fixed list: no part of a path ever comes from a request. */
const FILES: Record<keyof BoardModules, string> = {
  read: 'board-read.mjs',
  mask: 'board-mask.mjs',
  columns: 'board-columns.mjs',
  scheduled: 'board-scheduled-view.mjs',
  label: 'session-label.mjs',
};

const TEXT = {
  modules: 'the board modules could not be loaded',
  contract: 'the board modules have another contract number than this build of the app',
  ids: 'the listed-id list could not be read; the board is not sent',
  mask: 'the board could not be checked for listed ids; it is not sent',
  database: 'the board could not be read from the database',
} as const;

/** Why the board cannot be read. `message` is a fixed text: no path, no input. `detail` is for the server log only (databaseCode). */
export class BoardUnavailable extends Error {
  constructor(readonly code: keyof typeof TEXT, readonly detail: string | null = null) {
    super(TEXT[code]);
    this.name = 'BoardUnavailable';
  }
}

/** The SQLSTATE of a database error, or the Node code of a connection error. Nothing else of the error: a message can hold a query or a path. */
export function databaseCode(error: unknown): string | null {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[A-Z0-9_]{3,20}$/.test(code) ? code : null;
}

export type ImportFile = (href: string) => Promise<unknown>;

const importFile: ImportFile = (href) => import(/* turbopackIgnore: true */ href);

async function loadAll(dir: string, importOne: ImportFile): Promise<BoardModules> {
  const names = Object.keys(FILES) as (keyof BoardModules)[];
  let loaded: unknown[];
  try {
    // The comment in join keeps the build from tracing the whole repo as if it were files of the app.
    loaded = await Promise.all(names.map((name) => importOne(pathToFileURL(join(/* turbopackIgnore: true */ dir, FILES[name])).href)));
  } catch {
    throw new BoardUnavailable('modules');
  }
  const modules = Object.fromEntries(names.map((name, i) => [name, loaded[i]])) as BoardModules;
  if (modules.read.CONTRACT_VERSION !== BOARD_CONTRACT) throw new BoardUnavailable('contract');
  return modules;
}

/** A loader for one folder. It keeps a good load for the life of the process. A failed load is not kept: the next call tries again. */
export function createBoardLoader(dir: string, importOne: ImportFile = importFile): () => Promise<BoardModules> {
  let kept: Promise<BoardModules> | null = null;
  return () => {
    kept ??= loadAll(dir, importOne).catch((error: unknown) => {
      kept = null;
      throw error;
    });
    return kept;
  };
}

export const loadBoardModules = createBoardLoader(join(process.cwd(), '..', '..', 'scripts', 'coordination'));
