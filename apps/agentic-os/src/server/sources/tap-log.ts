import { lstat, open, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

import { ANSWER_MAX_MS, isLandYes } from '../../lib/home-answers';
import type { HomeLandAsk, TapAnswer } from '../../lib/home-types';

/**
 * Questions and answers about pull requests (card app-home-page). Read only. The writer is scripts/github/lib/decisions.mjs.
 * Each tap in the log is an answer. Only the store knows which questions were asked again, and which Land approvals came from a review or another head.
 * An answer closes a row of Home, so a wrong one hides something that waits: a row counts only when every field is there in its exact form.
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
const PULL_KEY = /^([^#@]+)#([1-9]\d*)(?:!|$)/;
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function pullOf(key: string, head: string): Pick<Offer, 'repo' | 'pr' | 'head'> | null {
  const match = PULL_KEY.exec(key);
  if (!match || !REPO.test(match[1]) || !FULL_HEAD.test(head)) return null;
  const pr = Number(match[2]);
  return Number.isSafeInteger(pr) ? { repo: match[1].toLowerCase(), pr, head: head.toLowerCase() } : null;
}

function offerOf(row: unknown): Offer | null {
  if (!isRecord(row) || row.open !== true || typeof row.step !== 'string' || !STEP.test(row.step)) return null;
  if (typeof row.key !== 'string' || typeof row.head !== 'string') return null;
  const pull = pullOf(row.key, row.head);
  return pull && { ...pull, step: row.step, atMs: typeof row.at === 'string' ? Date.parse(row.at) : Number.NaN };
}

/** The id holds the head that the yes applies to. The time stays that of the tap, also after a carry. */
function landYes(id: string, row: unknown): TapAnswer | null {
  if (!isRecord(row) || typeof row.label !== 'string' || !isLandYes(row.label) || typeof row.tapAt !== 'string') return null;
  const parts = id.split('\n');
  if (parts.length !== 3 || parts[0] !== 'land') return null;
  const pull = pullOf(parts[1], parts[2]);
  const atMs = Date.parse(row.tapAt);
  return pull && Number.isFinite(atMs) ? { ...pull, step: 'land', label: row.label, atMs } : null;
}

/** An unreadable time can keep an old answer from closing a row, but cannot date a Land question. */
function landQuestions(offers: Offer[], nowMs: number): HomeLandAsk[] {
  const newest = new Map<string, HomeLandAsk>();
  for (const { step, repo, pr, head, atMs } of offers) {
    if (step !== 'land' || !Number.isFinite(atMs) || nowMs - atMs > ANSWER_MAX_MS) continue;
    const key = `${repo}#${pr}`;
    const known = newest.get(key);
    if (!known || atMs >= known.atMs) newest.set(key, { repo, pr, head, atMs });
  }
  return [...newest.values()];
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

type Store = { offers: Offer[]; yes: TapAnswer[] };

async function readStore(path: string): Promise<Store | null> {
  try {
    if ((await plainFile(path)) > STORE_MAX_BYTES) return null;
    const text = await readFile(path, 'utf8');
    if (Buffer.byteLength(text) > STORE_MAX_BYTES) return null;
    const store: unknown = JSON.parse(text);
    if (!isRecord(store) || store.version !== 1 || !isRecord(store.offers)) return null;
    if (store.decisions !== undefined && !isRecord(store.decisions)) return null;
    const offers = Object.values(store.offers).map(offerOf).filter((offer) => offer !== null);
    const yes = Object.entries(store.decisions ?? {}).map(([id, row]) => landYes(id, row)).filter((tap) => tap !== null);
    return { offers, yes };
  } catch {
    return null;
  }
}

/** A direct Land tap can stand in both files. A carry to another head is a separate answer. */
function currentAnswers(log: TapAnswer[], { offers, yes }: Store): TapAnswer[] {
  const key = ({ repo, pr, head, atMs }: TapAnswer): string => `${repo}#${pr}/${head}/${atMs}`;
  const logged = new Set(log.filter(({ step }) => step === 'land').map(key));
  const rows = [...log, ...yes.filter((answer) => !logged.has(key(answer)))];
  return rows.filter((answer) => !askedAgain(answer, offers));
}

type TapPaths = { log: string; store: string };
type Answers = { rows: TapAnswer[]; partial: boolean };

/** Read the log first so an offer that opens between reads counts. A writer can hold the store for a moment. */
export async function readTapSources({ log, store }: TapPaths = tapPaths(), nowMs = Date.now()): Promise<{ taps: Answers | null; landAsks: HomeLandAsk[] | null }> {
  const answers = await readTapLog(log).catch(() => null);
  let data = await readStore(store);
  if (data === null) {
    await wait(80);
    data = await readStore(store);
  }
  // Without the store any answer could hide a question that was asked again.
  if (data === null) return { taps: answers && { rows: [], partial: true }, landAsks: null };
  return { taps: answers && { rows: currentAnswers(answers, data), partial: false }, landAsks: landQuestions(data.offers, nowMs) };
}

/** Keep the answers-only reader's failure on a missing log. No file name leaves this reader. */
export async function readAnswers(paths: TapPaths = tapPaths()): Promise<Answers> {
  const { taps } = await readTapSources(paths);
  if (!taps) throw new Error('The tap log was not read');
  return taps;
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
