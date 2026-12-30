import 'server-only';

import { readdir, readFile } from 'node:fs/promises';

import { DATASET_REL, EVAL_CONFIG_REL, GOLD_DIR_REL, listedIdRoot, loadListedIds, type ListedIds } from '@/lib/listed-id-mask';

/**
 * The listed ids (the holdout and gold answer-key ids), read at run time from the same files as scripts/coordination/board-mask.mjs readIdList
 * (card agentic-os-listed-id-mask). No id is in any app source, test, message or log. The root is AGENTIC_OS_LISTED_ID_ROOT, else two folders
 * above the app; a root with no list files is a failure ("absent"), never an empty list.
 *
 * A good list is kept 60 seconds. A failure is not kept: the next poll reads again, so a list that comes back is used at once.
 * Accepted trade-off (CodeRabbit CLI run 1, seat word 11:03): an id added to the list files shows in the mask after at most 60 seconds. The
 * list files change by hand and rarely; a read on each 5-second poll costs more than this window is worth.
 *
 * The files are read with no blocking call, and once for the whole server (on globalThis: Next evaluates this module once for each bundle). On a full
 * computer the blocking read of this one megabyte stopped every answer of the app for 17.7 s (measured 2026-12-30).
 */
const KEEP_MS = 60_000;
type Kept = { root: string; at: number; value: Promise<ListedIds> };
const holder = globalThis as typeof globalThis & { __agenticOsListedIds?: Kept };

type Outcome<T> = { ok: true; value: T } | { ok: false; error: unknown };
const outcome = <T>(call: Promise<T>): Promise<Outcome<T>> => call.then((value) => ({ ok: true, value }), (error: unknown) => ({ ok: false, error }));
/** Gives what was read before, or throws what that read threw. A path that nobody read is a failure too: then the whole list is one. */
function given<T>(from: Map<string, Outcome<T>>, path: string): T {
  const found = from.get(path);
  if (!found) throw new Error('a list file was not read');
  if (!found.ok) throw found.error;
  return found.value;
}

/** Reads all files first. The rules (which file, what a failure means) stay in loadListedIds, the copy that the drift test compares. */
async function load(root: string): Promise<ListedIds> {
  const base = root.replace(/[\\/]+$/, '');
  const dir = `${base}/${GOLD_DIR_REL}`;
  const names = await outcome(readdir(dir));
  const paths = [`${base}/${DATASET_REL}`, `${base}/${EVAL_CONFIG_REL}`, ...(names.ok ? names.value.filter((name) => name.endsWith('.json')).map((name) => `${dir}/${name}`) : [])];
  const texts = new Map(await Promise.all(paths.map(async (path) => [path, await outcome(readFile(path, 'utf8'))] as const)));
  return loadListedIds(root, (path) => given(texts, path), (path) => given(new Map([[dir, names]]), path));
}

export async function readListedIds(nowMs: number = Date.now()): Promise<ListedIds> {
  const root = listedIdRoot(process.env, process.cwd());
  const kept = holder.__agenticOsListedIds;
  if (kept && kept.root === root && nowMs - kept.at < KEEP_MS) return kept.value;
  const mine: Kept = { root, at: nowMs, value: load(root) };
  holder.__agenticOsListedIds = mine;
  const value = await mine.value;
  if (!value.ok && holder.__agenticOsListedIds === mine) delete holder.__agenticOsListedIds;
  return value;
}
