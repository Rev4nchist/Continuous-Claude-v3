import { lstat, open, readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { buildRunBay, type RunBay } from '@/server/queries/run-bay-parse';
import { buildSeatWords, FEED_VERSION, type SeatWord } from '@/server/queries/seat-words-parse';

/**
 * Reader of the Fleet Floor version 2 fields (card fleet-floor-v2-feed): the seat words, the heavy-run bay and the feed version.
 * READ ONLY: it lists a folder and reads files, and writes nothing, calls nothing and opens no connection. The rules are in the pure
 * seat-words-parse.ts and run-bay-parse.ts.
 *
 * Folders (the seams are the ones the writers use): SEAT_FACTS_DIR, else ~/.claude/state/seat-facts/rows (writer: scripts/coordination/seat-facts.mjs,
 * one JSON file per row, the file name starts with the write time, so the newest rows sort last); RUN_LOCK_DIR, else ~/.claude/state/run-locks
 * (runs.jsonl, writer: run-lock.mjs). The store holds over a thousand rows, so only the newest ROW_LIMIT are read on a poll.
 * Same guards as pr-feed.ts: a symbolic link is never opened, a file over its limit is not read, nothing throws, each part fails alone.
 */

export const ROW_LIMIT = 300;
const ROW_MAX_BYTES = 32 * 1024;
const RUNS_TAIL_BYTES = 256 * 1024;

export type FeedStatus = 'ok' | 'absent' | 'failed';

export type SeatFeed = {
  feedVersion: number;
  seatWords: { status: FeedStatus; words: SeatWord[] };
  bay: { status: FeedStatus } & RunBay;
};

type Env = Record<string, string | undefined>;

const stateDir = (env: Env, name: string): string => join(env.USERPROFILE || env.HOME || homedir(), '.claude', 'state', name);
const rowsDir = (env: Env): string => env.SEAT_FACTS_DIR || join(stateDir(env, 'seat-facts'), 'rows');
const runLocksDir = (env: Env): string => env.RUN_LOCK_DIR || stateDir(env, 'run-locks');

/** The parsed rows of the newest ROW_LIMIT files. A file that is a link, too big, unreadable or not JSON is skipped. */
async function readRows(env: Env): Promise<{ rows: unknown[]; status: FeedStatus }> {
  const dir = rowsDir(env);
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => n.endsWith('.json'));
  } catch (error) {
    return { rows: [], status: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'absent' : 'failed' };
  }
  names.sort();
  const rows: unknown[] = [];
  for (const name of names.slice(-ROW_LIMIT)) {
    try {
      const path = join(dir, name);
      const info = await lstat(path);
      if (info.isSymbolicLink() || !info.isFile() || info.size > ROW_MAX_BYTES) continue;
      rows.push(JSON.parse(await readFile(path, 'utf8')) as unknown);
    } catch {
      // one bad row never stops the others
    }
  }
  return { rows, status: 'ok' };
}

/** The last RUNS_TAIL_BYTES of runs.jsonl as lines. A partial first line is dropped. */
async function readRunLines(env: Env): Promise<{ lines: string[]; status: FeedStatus }> {
  const path = join(runLocksDir(env), 'runs.jsonl');
  try {
    const info = await lstat(path);
    if (info.isSymbolicLink() || !info.isFile()) return { lines: [], status: 'failed' };
    const handle = await open(path, 'r');
    try {
      const length = Math.min(info.size, RUNS_TAIL_BYTES);
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, info.size - length);
      const lines = buffer.toString('utf8').split(/\r?\n/).filter(Boolean);
      return { lines: info.size > length ? lines.slice(1) : lines, status: 'ok' };
    } finally {
      await handle.close();
    }
  } catch (error) {
    return { lines: [], status: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'absent' : 'failed' };
  }
}

/** The three fields of version 2. Never throws: a missing or unreadable store reads as empty with a status. */
export async function readSeatFeed(nowMs: number = Date.now(), env: Env = process.env): Promise<SeatFeed> {
  const [seat, runs] = await Promise.all([readRows(env), readRunLines(env)]);
  return {
    feedVersion: FEED_VERSION,
    seatWords: { status: seat.status, words: buildSeatWords(seat.rows, nowMs) },
    bay: { status: runs.status, ...buildRunBay(runs.lines, seat.rows, nowMs) },
  };
}
