import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, test } from '@playwright/test';

import { BOARD_CONTRACT, BoardUnavailable, createBoardLoader } from '../src/server/sources/board-shared';

/**
 * Card board-mcp-p2-app-read-only: the /board page loads the board modules of scripts/coordination at run time. PURE: no server, no database.
 *
 * Ways the loader can fail (one test each):
 *   1 a module is gone, or its contract number is not the one that the app was built for
 *   2 the modules load one after another, so a land between two loads mixes two versions; or a second read loads them again
 *   3 another contract number is served as if it were known
 *   4 one failed load is kept, and the page stays down until a restart
 */

const REAL = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'scripts', 'coordination');

/** Five made-up modules. `contract` is the number that board-read gives. */
function fakeFiles(contract: number) {
  const asked: string[] = [];
  const release: (() => void)[] = [];
  const importOne = (href: string) => {
    asked.push(href);
    return new Promise<unknown>((done) => { release.push(() => done({ CONTRACT_VERSION: contract })); });
  };
  return { asked, importOne, releaseAll: () => release.splice(0).forEach((go) => go()) };
}

const codeOf = async (run: Promise<unknown>): Promise<string> => {
  try {
    await run;
    return 'no error';
  } catch (error) {
    return error instanceof BoardUnavailable ? error.code : 'another error';
  }
};

test('1 the real modules load, and their contract number is the one of the app', async () => {
  const { read, mask, columns, scheduled, label } = await createBoardLoader(REAL)();
  expect(read.CONTRACT_VERSION).toBe(BOARD_CONTRACT);
  const used = { readBoard: read.readBoard, readCard: read.readCard, readActivity: read.readActivity, readBoards: read.readBoards, maskDeep: mask.maskDeep, countDeep: mask.countDeep, orderLine: columns.orderLine, dueChip: scheduled.dueChip, label: label.label };
  expect(Object.entries(used).filter(([, fn]) => typeof fn !== 'function').map(([name]) => name)).toEqual([]);
});

test('2 all five modules are asked for in one step, once', async () => {
  const files = fakeFiles(BOARD_CONTRACT);
  const load = createBoardLoader(REAL, files.importOne);
  const first = load();
  const second = load();
  // None has answered yet, and all five are asked for.
  expect(files.asked.map((href) => href.split('/').at(-1)).sort()).toEqual(['board-columns.mjs', 'board-mask.mjs', 'board-read.mjs', 'board-scheduled-view.mjs', 'session-label.mjs']);
  files.releaseAll();
  expect(await first).toBe(await second);
  await load();
  expect(files.asked).toHaveLength(5);
});

test('3 another contract number stops the read', async () => {
  const files = fakeFiles(BOARD_CONTRACT + 1);
  const run = createBoardLoader(REAL, files.importOne)();
  files.releaseAll();
  expect(await codeOf(run)).toBe('contract');
});

test('4 a failed load is not kept, and its error text holds no path', async () => {
  let broken = true;
  const load = createBoardLoader(REAL, async (href) => {
    if (broken) throw new Error(`cannot find ${href}`);
    return { CONTRACT_VERSION: BOARD_CONTRACT };
  });
  const failed = await load().catch((error: unknown) => error);
  expect(failed).toBeInstanceOf(BoardUnavailable);
  expect((failed as BoardUnavailable).code).toBe('modules');
  expect((failed as BoardUnavailable).message).not.toMatch(/[\\/]|mjs/);
  broken = false;
  expect((await load()).read.CONTRACT_VERSION).toBe(BOARD_CONTRACT);
});
