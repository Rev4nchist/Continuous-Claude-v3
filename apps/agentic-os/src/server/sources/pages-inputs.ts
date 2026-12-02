import 'server-only';

import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { buildWaitingList, type WaitingList } from '@/lib/waiting-list';

import { readSmallFile } from './small-file';

/**
 * The three inputs of the Waiting for you home (card agentic-os-shell), read only.
 *
 *   facts      scripts/pages/collect-facts.mjs, the one facts collector of /pages-update (no second collector here)
 *   notes      today-notes.json that the seat types
 *   decisions  the `decisions` of the kept Finish Line criteria.json (kept out of the repo: it holds research notes)
 *
 * A test sets AGENTIC_OS_PAGES_DIR: the three files come from that folder and the collector never runs. Without it the collector runs
 * with --no-gh (the list needs the lane export, not CI) and its result stands for CACHE_MS, so a poll every few seconds starts no
 * process. A failed run, a timeout or a bad file gives a group that says "not checked": never a list that says nothing waits.
 */

const MAX_BYTES = 4 * 1024 * 1024;
const CACHE_MS = 60_000;
const RUN_TIMEOUT_MS = 30_000;

/** The repo root: the app runs from apps/agentic-os of the checkout that holds scripts/pages. */
function repoRoot(): string {
  return resolve(process.cwd(), '..', '..');
}

async function readJson(path: string): Promise<unknown> {
  const file = await readSmallFile(path, MAX_BYTES);
  // `bytes` is the size after the read: a file that grew after lstat reads as too large, as the helper says (small-file.ts).
  if (file.text === null || file.text === '' || file.bytes > MAX_BYTES) return null;
  try {
    return JSON.parse(file.text);
  } catch {
    return null;
  }
}

type Cached = { at: number; facts: unknown };
let cache: Cached | null = null;
let running: Promise<unknown> | null = null;

/** One collector run, in a private temp folder that is removed after the read. */
async function runCollector(): Promise<unknown> {
  const dir = await mkdtemp(join(tmpdir(), 'agentic-os-facts-'));
  const out = join(dir, 'facts.json');
  try {
    await new Promise<void>((done) => {
      // exit code 2 means a source failed but facts.json is still written: the read below decides what is usable.
      execFile(
        process.execPath,
        [join(repoRoot(), 'scripts', 'pages', 'collect-facts.mjs'), '--no-gh', '--out', out],
        { cwd: repoRoot(), timeout: RUN_TIMEOUT_MS, windowsHide: true },
        () => done(),
      );
    });
    return await readJson(out);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function liveFacts(nowMs: number): Promise<unknown> {
  if (cache !== null && nowMs - cache.at < CACHE_MS) return cache.facts;
  running ??= runCollector().finally(() => {
    running = null;
  });
  const facts = await running;
  cache = { at: Date.now(), facts };
  return facts;
}

export async function readWaitingList(nowMs: number = Date.now()): Promise<WaitingList> {
  const dir = process.env.AGENTIC_OS_PAGES_DIR;
  if (dir) {
    const [facts, notes, criteria] = await Promise.all([
      readJson(join(dir, 'facts.json')),
      readJson(join(dir, 'today-notes.json')),
      readJson(join(dir, 'criteria.json')),
    ]);
    return buildWaitingList({ facts, notes, decisions: decisionsOf(criteria) });
  }
  const finishDir = process.env.AGENTIC_OS_FINISH_DIR || join(repoRoot(), '.claudedocs', 'finish-line');
  const notesFile = process.env.AGENTIC_OS_NOTES_FILE || join(homedir(), '.claude', 'state', 'pages', 'today-notes.json');
  const [facts, notes, criteria] = await Promise.all([
    // A failed collector run (a temp folder that cannot be made, a spawn error) gives unchecked lane asks and nothing else: the notes and
    // the criteria that were read stay. A failure is not cached, so the next poll tries again.
    liveFacts(nowMs).catch(() => null),
    readJson(notesFile),
    readJson(join(finishDir, 'criteria.json')),
  ]);
  return buildWaitingList({ facts, notes, decisions: decisionsOf(criteria) });
}

function decisionsOf(criteria: unknown): unknown {
  return typeof criteria === 'object' && criteria !== null && !Array.isArray(criteria) ? (criteria as Record<string, unknown>).decisions : null;
}
