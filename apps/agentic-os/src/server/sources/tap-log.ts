import { lstat, open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import type { TapAnswer } from '../../lib/home-types';

/**
 * The answers of Dave to the questions about a pull request (card app-home-page), from the end of the append-only tap log. Read only. The writer is
 * decisionRecord in scripts/github/lib/decisions.mjs: one JSON object on each line, and a new kind of row can come at any time.
 *
 * An answer closes a row of Home, so a wrong one hides something that waits. A row counts only when every field is there in its exact form: kind `tap`, a
 * step, a repo, a pull request number and the FULL head. Any other row closes nothing and breaks nothing. The label is not judged: every answer is one.
 *
 * No 'server-only' here, as in board-shared.ts: the pure specs import this file in plain Node.
 */

/** About 2,000 rows, more than two months of answers. The writer starts a new file at 5 MB. */
const TAIL_BYTES = 1024 * 1024;

const STEP = /^[a-z][a-z0-9-]{0,39}$/;
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const FULL_HEAD = /^[0-9a-f]{40}$/i;

/** One line as an answer, or null. A row with another version number than 1 can mean another thing. */
function answerOf(line: string): TapAnswer | null {
  let row: Record<string, unknown>;
  try {
    row = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (typeof row !== 'object' || row === null || row.kind !== 'tap' || (row.v !== undefined && row.v !== 1)) return null;
  const { step, repo, pr, head, label, at } = row;
  if (typeof step !== 'string' || !STEP.test(step) || typeof repo !== 'string' || !REPO.test(repo)) return null;
  if (typeof pr !== 'number' || !Number.isInteger(pr) || pr <= 0 || typeof head !== 'string' || !FULL_HEAD.test(head)) return null;
  const atMs = typeof at === 'string' ? Date.parse(at) : Number.NaN;
  if (typeof label !== 'string' || label.trim() === '' || !Number.isFinite(atMs)) return null;
  return { step, repo: repo.toLowerCase(), pr, head: head.toLowerCase(), label, atMs };
}

/** The answers in a piece of the tap log (one JSON object on each line). A row that is no usable answer is counted, and closes nothing. */
export function parseTapLog(text: string): { rows: TapAnswer[]; skipped: number } {
  const lines = text.split('\n').filter((line) => line.trim() !== '');
  const rows = lines.map(answerOf).filter((row): row is TapAnswer => row !== null);
  return { rows, skipped: lines.length - rows.length };
}

/** Beside the store of the offers, where the writer puts it. A test names its own file or its own store. */
export function tapLogPath(env: Record<string, string | undefined> = process.env): string {
  const store = env.AGENTIC_OS_DECISIONS_FILE || join(homedir(), '.claude', 'state', 'ccv3-mods', 'decisions.json');
  return env.AGENTIC_OS_TAP_LOG_FILE || join(dirname(store), 'decision-log.jsonl');
}

/**
 * The answers at the end of the log. It throws when there is no log, or something that is no plain file: "no answer" is a fact that only a read can give.
 * A cut can go through the first line, so that line is left out.
 */
export async function readTapLog(path: string = tapLogPath(), tailBytes: number = TAIL_BYTES): Promise<TapAnswer[]> {
  const info = await lstat(path);
  if (info.isSymbolicLink() || !info.isFile()) throw new Error('the tap log is no plain file');
  const file = await open(path, 'r');
  try {
    const { size } = await file.stat();
    const from = Math.max(0, size - tailBytes);
    const buffer = Buffer.alloc(size - from);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, from);
    const text = buffer.subarray(0, bytesRead).toString('utf8');
    return parseTapLog(from === 0 ? text : text.slice(text.indexOf('\n') + 1)).rows;
  } finally {
    await file.close();
  }
}
