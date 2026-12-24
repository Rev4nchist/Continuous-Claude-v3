import 'server-only';

import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { collectorScript } from '@/lib/collector-script';
import { buildDayReaders, type DayReaders } from '@/lib/day-readers';
import { createFactsCache, type FactsCache } from '@/lib/facts-cache';
import { buildWaitingList, type WaitingList } from '@/lib/waiting-list';

import { readSmallFile } from './small-file';

/**
 * The three inputs of the Waiting for you home (card agentic-os-shell), read only.
 *
 *   facts      scripts/pages/collect-facts.mjs, the one facts collector of /pages-update (no second collector here)
 *   notes      today-notes.json that the seat types
 *   decisions  the `decisions` of the kept Finish Line criteria.json (kept out of the repo: it holds research notes)
 *
 * The collector runs with --no-gh (the list needs the lane export, not CI). It never holds a snapshot: the facts come through a cache
 * (src/lib/facts-cache.ts, card aos-home-poll-cache) that serves the last facts at once and refreshes in the background. A first read with
 * no usable cache waits at most FACTS_COLD_WAIT_MS and then says "not checked"; the run goes on and fills the cache for the next poll.
 * A failed run, a timeout or a bad file gives a group that says "not checked": never a list that says nothing waits.
 *
 * A test sets AGENTIC_OS_PAGES_DIR: the three files come from that folder. A facts.json there is read as it is. With none, the facts come from
 * a fake collector only when the harness names one (AGENTIC_OS_COLLECT_SCRIPT, honoured only when AGENTIC_OS_E2E is 1; lib/collector-script.ts)
 * AND the test has written collector.json: no other row of any spec ever reads the server's facts cache.
 */

const MAX_BYTES = 4 * 1024 * 1024;
/** Facts younger than this are served with no run. */
const FACTS_FRESH_MS = 60_000;
/** Older facts are served at once while a refresh runs; facts older than this are not served at all (the home shows no as-of line). */
const FACTS_MAX_STALE_MS = 600_000;
/** A read with no usable cache waits this long for the first run, then answers "not checked". Under the client's 15 s poll abort. */
const FACTS_COLD_WAIT_MS = 2_000;
/** The collector process is killed after this. Measured --no-gh runs take 150 to 300 ms. */
const COLLECTOR_RUN_LIMIT_MS = 10_000;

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

function collector(): { path: string; overridden: boolean } {
  return collectorScript(process.env, join(repoRoot(), 'scripts', 'pages', 'collect-facts.mjs'));
}

/** One collector run, in a private temp folder that is removed after the read. */
async function runCollector(): Promise<unknown> {
  const dir = await mkdtemp(join(tmpdir(), 'agentic-os-facts-'));
  const out = join(dir, 'facts.json');
  try {
    await new Promise<void>((done) => {
      // exit code 2 means a source failed but facts.json is still written: the read below decides what is usable.
      execFile(
        process.execPath,
        [collector().path, '--no-gh', '--out', out],
        { cwd: repoRoot(), timeout: COLLECTOR_RUN_LIMIT_MS, windowsHide: true },
        () => done(),
      );
    });
    return await readJson(out);
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

// One cache for the Next server process. Keyed on globalThis so a dev reload of this module keeps the facts it already holds.
const holder = globalThis as typeof globalThis & { __agenticOsFactsCache?: FactsCache };
function factsCache(): FactsCache {
  holder.__agenticOsFactsCache ??= createFactsCache({
    run: runCollector,
    freshMs: FACTS_FRESH_MS,
    maxStaleMs: FACTS_MAX_STALE_MS,
    coldWaitMs: FACTS_COLD_WAIT_MS,
    // A little over the process limit: the kill ends a normal hung run, this drops anything the kill did not end.
    runLimitMs: COLLECTOR_RUN_LIMIT_MS + 1_000,
  });
  return holder.__agenticOsFactsCache;
}

/** What the home reads from the one facts file: the Waiting for you list and the three day readers (card agentic-os-day-readers). */
export type HomeLists = { waiting: WaitingList; day: DayReaders };

/** The unchecked answer: three groups and three readers that all say "not checked", never an empty "nothing waits". */
export function uncheckedHomeLists(): HomeLists {
  return { waiting: buildWaitingList({ facts: null, notes: null, decisions: null }), day: buildDayReaders(null) };
}

/**
 * One read, one facts file, one collector run: the waiting list and the day readers are built from the same facts, so the two blocks
 * of the home cannot show two different moments.
 */
export async function readHomeLists(): Promise<HomeLists> {
  const dir = process.env.AGENTIC_OS_PAGES_DIR;
  if (dir) {
    const [fileFacts, notes, criteria] = await Promise.all([
      readJson(join(dir, 'facts.json')),
      readJson(join(dir, 'today-notes.json')),
      readJson(join(dir, 'criteria.json')),
    ]);
    // The fake collector is consulted only while a test has written collector.json (its opt-in), so a full cache never leaks into another row.
    const wantsFake = fileFacts === null && collector().overridden && (await readJson(join(dir, 'collector.json'))) !== null;
    const facts = fileFacts ?? (wantsFake ? await factsCache().read() : null);
    return { waiting: buildWaitingList({ facts, notes, decisions: decisionsOf(criteria) }), day: buildDayReaders(facts, notes) };
  }
  const finishDir = process.env.AGENTIC_OS_FINISH_DIR || join(repoRoot(), '.claudedocs', 'finish-line');
  const notesFile = process.env.AGENTIC_OS_NOTES_FILE || join(homedir(), '.claude', 'state', 'pages', 'today-notes.json');
  const [facts, notes, criteria] = await Promise.all([
    // The cache never rejects and never waits past FACTS_COLD_WAIT_MS; a failed run gives unchecked lane asks and nothing else.
    factsCache().read(),
    readJson(notesFile),
    readJson(join(finishDir, 'criteria.json')),
  ]);
  return { waiting: buildWaitingList({ facts, notes, decisions: decisionsOf(criteria) }), day: buildDayReaders(facts, notes) };
}

function decisionsOf(criteria: unknown): unknown {
  return typeof criteria === 'object' && criteria !== null && !Array.isArray(criteria) ? (criteria as Record<string, unknown>).decisions : null;
}
