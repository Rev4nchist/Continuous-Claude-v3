import 'server-only';

import { join } from 'node:path';

import { buildProgressView, type ProgressView } from '@/lib/progress-view';
import { ListedIdsUnavailable, maskSnapshot } from '@/lib/snapshot-mask';
import { laneDashDir } from '@/server/sources/lane-dash';
import { readListedIds } from '@/server/sources/listed-ids';
import { readSmallFile } from '@/server/sources/small-file';

/**
 * The Progress view's data (card agentic-os-progress-view): the two files of the lane export, read once, folded by the pure
 * `buildProgressView`, then masked for the listed ids at this one boundary (the same rule as the Mission Control snapshot).
 *
 * Read-only. Only `projects.json` and `lanes.json` are opened; the other files of the folder never are. A missing, unreadable, oversize or
 * stale file reads "not checked" (the pure function decides). An unreadable listed-id list is not "all clear": the page then shows nothing
 * of the export, and says why in one fixed line (`maskUnavailable`).
 */

const MAX_BYTES = 2 * 1024 * 1024;

export type ProgressPageData = { view: ProgressView; maskUnavailable: boolean };

async function readJson(name: string): Promise<unknown> {
  const file = await readSmallFile(join(laneDashDir(), name), MAX_BYTES);
  if (file.text === null || file.text === '' || file.bytes > MAX_BYTES) return null;
  try {
    return JSON.parse(file.text);
  } catch {
    return null;
  }
}

export async function getProgressView(nowMs: number = Date.now()): Promise<ProgressPageData> {
  const [projects, lanes] = await Promise.all([readJson('projects.json'), readJson('lanes.json')]);
  const view = buildProgressView({ projects, lanes, nowMs });
  try {
    return { view: maskSnapshot(view, await readListedIds()).value, maskUnavailable: false };
  } catch (error) {
    if (!(error instanceof ListedIdsUnavailable)) throw error;
    return { view: buildProgressView({ projects: null, lanes: null, nowMs }), maskUnavailable: true };
  }
}
