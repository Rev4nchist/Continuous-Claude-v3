import { lstat, open, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import type { TapAnswer } from '../../lib/home-types';

/**
 * The answers of Dave to the questions about a pull request (card app-home-page), from the end of the append-only tap log. Read only. The writer is
 * decisionRecord in scripts/github/lib/decisions.mjs: one JSON object on each line, and a new kind of row can come at any time.
 *
 * An answer closes a row of Home, so a wrong one hides something that waits. A row counts only when every field is there in its exact form: kind `tap`, a
 * step, a repo, a pull request number and the FULL head. Any other row closes nothing and breaks nothing. The label is not judged: every answer is one. An
 * answer ends when the same question is asked again, and only the store of the open questions says that: so both files are read (readAnswers).
 *
 * No 'server-only' here, as in board-shared.ts: the pure specs import this file in plain Node.
 */

/** About 2,000 rows, more than two months of answers. The writer starts a new file at 5 MB. */
const TAIL_BYTES = 1024 * 1024;
/** The limit of decisions-parse.ts for the same file. */
const STORE_MAX_BYTES = 1024 * 1024;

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

// ---------------------------------------------------------------- the questions that were asked again

/** An open question of the store. `atMs` is not a number when its time cannot be read: then it counts as newer than any answer. */
type Offer = Pick<TapAnswer, 'step' | 'repo' | 'pr' | 'head' | 'atMs'>;
/** The key of a pull request in the store: `owner/name#12`, or `owner/name#12!pick:...`. A key of a branch names no pull request. */
const PULL_KEY = /^([^#@]+)#(\d+)(?:!|$)/;
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function offerOf(row: unknown): Offer | null {
  if (!isRecord(row) || row.open !== true || typeof row.step !== 'string' || typeof row.key !== 'string' || typeof row.head !== 'string') return null;
  const key = PULL_KEY.exec(row.key);
  if (key === null) return null;
  return { step: row.step, repo: key[1].toLowerCase(), pr: Number(key[2]), head: row.head.toLowerCase(), atMs: typeof row.at === 'string' ? Date.parse(row.at) : Number.NaN };
}

/** The open questions of the store, or null when the text is no store of the version that this app knows. */
function openOffers(text: string): Offer[] | null {
  let store: unknown;
  try {
    store = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(store) || store.version !== 1 || !isRecord(store.offers)) return null;
  return Object.values(store.offers).map(offerOf).filter((offer): offer is Offer => offer !== null);
}

/** Was this question asked again after the answer? Then the answer is history, and the question waits. */
const askedAgain = (answer: TapAnswer, offers: readonly Offer[]): boolean => offers.some((offer) =>
  offer.step === answer.step && offer.repo === answer.repo && offer.pr === answer.pr && offer.head === answer.head && !(offer.atMs <= answer.atMs));

// ---------------------------------------------------------------- the two files

/** The log stands beside the store of the offers, where the writer puts it. A test names its own files. */
export function tapPaths(env: Record<string, string | undefined> = process.env): { log: string; store: string } {
  const store = env.AGENTIC_OS_DECISIONS_FILE || join(homedir(), '.claude', 'state', 'ccv3-mods', 'decisions.json');
  return { log: env.AGENTIC_OS_TAP_LOG_FILE || join(dirname(store), 'decision-log.jsonl'), store };
}

async function plainFile(path: string): Promise<number> {
  const info = await lstat(path);
  if (info.isSymbolicLink() || !info.isFile()) throw new Error('this is no plain file');
  return info.size;
}

async function readStore(path: string): Promise<string | null> {
  try {
    return (await plainFile(path)) > STORE_MAX_BYTES ? null : await readFile(path, 'utf8');
  } catch {
    return null;
  }
}

/**
 * The answers that still count: the end of the log, without each answer whose question stands open again in the store. It throws when the log was not read.
 * `partial`: the store was not read, so nobody knows if a question was asked again. Then no answer counts, because each one could close a question that
 * waits. The log comes first: an offer that opens between the two reads counts.
 */
export async function readAnswers({ log, store }: { log: string; store: string } = tapPaths()): Promise<{ rows: TapAnswer[]; partial: boolean }> {
  const answers = await readTapLog(log);
  const text = await readStore(store);
  const offers = text === null ? null : openOffers(text);
  return offers === null ? { rows: [], partial: true } : { rows: answers.filter((answer) => !askedAgain(answer, offers)), partial: false };
}

/**
 * The answers at the end of the log. It throws when there is no log, or something that is no plain file: "no answer" is a fact that only a read can give.
 * A cut can go through the first line, so that line is left out.
 */
export async function readTapLog(path: string, tailBytes: number = TAIL_BYTES): Promise<TapAnswer[]> {
  await plainFile(path);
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
