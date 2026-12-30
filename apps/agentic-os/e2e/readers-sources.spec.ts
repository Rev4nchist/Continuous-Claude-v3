import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { register } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { DECISIONS_MAX_BYTES, decisionsOpenCount, parseDecisionsStore } from '../src/lib/decisions-parse';
import { buildReaderSources, bytesRead, READER_IDS, readerSource, recentSkips, settleReader, stateFilesPartial, type ReaderOutcome, type SkippedFile } from '../src/lib/reader-sources';

/**
 * Pure checks of the source rows of the readers (card agentic-os-readers, reader 6).
 * One row per reader: {id, label, status ok|degraded|error, detail "read HH:MM, age N min" or the reason}.
 * The row shape is the app's DataSource (mission-control.ts:57-60): detail holds no path, session id or file content.
 * Pure Node. Each test names the source change that breaks it.
 */

const MIN = 60_000;
const NOW = Date.parse('2026-11-25T13:00:00.000Z');
const ok = (patch: Record<string, unknown> = {}): ReaderOutcome => ({ ok: true, readAtMs: NOW - 2 * MIN, ...patch }) as ReaderOutcome;

test.describe('buildReaderSources', () => {
  test('R1 every reader adds exactly one row, in a fixed order, with a stable id and a label', () => {
    // Breaks when a reader has no row, two rows, or an id changes.
    expect(READER_IDS).toEqual(['stalls', 'open-question', 'decisions', 'clock', 'tasks']);
    const rows = buildReaderSources(Object.fromEntries(READER_IDS.map((id) => [id, ok()])) as Record<(typeof READER_IDS)[number], ReaderOutcome>, NOW);
    expect(rows.map((r) => r.id)).toEqual([...READER_IDS]);
    for (const r of rows) {
      expect(r.label.length, r.id).toBeGreaterThan(3);
      expect(r.status, r.id).toBe('ok');
    }
  });
});

test.describe('readerSource', () => {
  test('R6 an ok row says when it was read and how old the data is', () => {
    const row = readerSource('clock', ok({ dataAtMs: NOW - 3 * MIN }), NOW);
    expect(row.status).toBe('ok');
    expect(row.detail).toMatch(/^read \d\d:\d\d, age 3 min$/);
    expect(row.readAtMs).toBe(NOW - 2 * MIN);
    expect(row.ageSec).toBe(180);
  });

  test('R3 data older than the limit is degraded, and the limit is per row', () => {
    // Breaks when the threshold is dropped or one global limit replaces the per-row maxAgeMs.
    expect(readerSource('stalls', ok({ dataAtMs: NOW - 61 * MIN, maxAgeMs: 60 * MIN }), NOW).status).toBe('degraded');
    expect(readerSource('stalls', ok({ dataAtMs: NOW - 59 * MIN, maxAgeMs: 60 * MIN }), NOW).status).toBe('ok');
    expect(readerSource('tasks', ok({ dataAtMs: NOW - 61 * MIN, maxAgeMs: 24 * 60 * MIN }), NOW).status).toBe('ok');
  });

  test('R7 a missing file is degraded; any other failure is error; both name the reason, not a zero', () => {
    const missing = readerSource('decisions', { ok: false, reason: 'missing', readAtMs: NOW }, NOW);
    expect(missing.status).toBe('degraded');
    expect(missing.detail).toMatch(/missing/);
    const bad = readerSource('decisions', { ok: false, reason: 'unreadable', readAtMs: NOW }, NOW);
    expect(bad.status).toBe('error');
    expect(bad.detail).toMatch(/unreadable/);
  });

  test('R4 no detail holds a path, a session id or file content', () => {
    // Breaks when a raw reason or an error message goes into the row without safeMessage.
    const rows = [
      readerSource('tasks', { ok: false, reason: 'ENOENT: no such file C:\\Users\\someone\\repo\\tasks.json', readAtMs: NOW }, NOW),
      readerSource('decisions', { ok: false, reason: 'bad json near 5e5e5e5e-0000-4000-8000-0123456789ab', readAtMs: NOW }, NOW),
    ];
    for (const r of rows) {
      expect(r.detail).not.toContain('someone');
      expect(r.detail).not.toContain('C:\\');
      expect(r.detail).not.toContain('5e5e5e5e-0000-4000-8000-0123456789ab');
    }
  });
});

test.describe('rows that must not say ok when they are not (CodeRabbit CLI run 1)', () => {
  test('R8 a data time more than 5 minutes ahead of the clock is degraded, not ok with age 0', () => {
    // Breaks when the age is clamped to 0 with no check on a future time (reader-sources.ts:36). The 5 minute allowance is pr-feed-parse.ts:262.
    const future = readerSource('stalls', ok({ dataAtMs: NOW + 5 * MIN + 1000, maxAgeMs: 60 * MIN }), NOW);
    expect(future.status).toBe('degraded');
    expect(future.detail).toMatch(/ahead/);
    expect(readerSource('stalls', ok({ dataAtMs: NOW + 5 * MIN, maxAgeMs: 60 * MIN }), NOW).status).toBe('ok');
  });

  test('R9 a partial read of the state files is degraded, says how much was lost and names no path', () => {
    // Breaks when the open-question row says ok after files or the directory were skipped (readers.ts:186).
    const stats = (patch: Partial<Parameters<typeof stateFilesPartial>[0]> = {}) => ({ unreadable: 0, oversize: 0, tooMany: 0, dirUnreadable: false, dir: 'C:\\Users\\someone\\state', ...patch });
    expect(stateFilesPartial(stats())).toBeNull();
    expect(stateFilesPartial(stats({ unreadable: 2 }))).toBe('2 unreadable');
    expect(stateFilesPartial(stats({ oversize: 1, tooMany: 4 }))).toBe('1 oversize, 4 over the file limit');
    expect(stateFilesPartial(stats({ dirUnreadable: true }))).toBe('directory unreadable');
    const row = readerSource('open-question', ok({ partial: '2 unreadable' }), NOW);
    expect(row.status).toBe('degraded');
    expect(row.detail).toContain('2 unreadable');
    expect(row.detail).not.toContain('someone');
  });

  test('R11 a skipped file makes a read partial only when it is younger than 24 hours', () => {
    // Breaks when the old files over the limit of 200 count: on 24 December 266 of 466 files were older than 6 days, every file of the last day was
    // read, and the page still said "Open questions read in part".
    const old = { unreadable: 1, oversize: 1, tooMany: 266, dirUnreadable: false };
    const none = { unreadable: 0, oversize: 0, tooMany: 0 };
    expect(stateFilesPartial({ ...old, recent: none })).toBeNull();
    expect(stateFilesPartial({ ...old, recent: { ...none, tooMany: 3 } })).toBe('3 over the file limit');
    expect(stateFilesPartial({ ...old, recent: { unreadable: 1, oversize: 1, tooMany: 0 } })).toBe('1 unreadable, 1 oversize');
    expect(stateFilesPartial({ ...old, dirUnreadable: true, recent: none })).toBe('directory unreadable');
  });

  test('R12 the age of a skipped file is the time of its last write, and a file of just 24 hours is old', () => {
    // Breaks when the limit is off by one, when a time in the future reads as old, or when two reasons are mixed up.
    const HOUR = 60 * MIN;
    const aged = (why: SkippedFile['why'], hours: number): SkippedFile => ({ why, mtimeMs: NOW - hours * HOUR });
    const skipped = [aged('tooMany', 30), aged('tooMany', 3), aged('oversize', 24), aged('unreadable', 23.99), aged('oversize', -1)];
    expect(recentSkips(skipped, NOW)).toEqual({ unreadable: 1, oversize: 1, tooMany: 1 });
  });

  test('R10 the size of a read is the bigger of the disk size and the bytes read, so a file that grew after lstat is too large', () => {
    // Breaks when the size stays the lstat size (small-file.ts:17): a grown decisions.json would pass the size check.
    expect(bytesRead(10, 'x'.repeat(2_000_000))).toBe(2_000_000);
    expect(bytesRead(5, 'é')).toBe(5);
    expect(bytesRead(0, 'é')).toBe(2);
    const grown = `{"version":1,"offers":{}}${' '.repeat(DECISIONS_MAX_BYTES)}`;
    expect(parseDecisionsStore(grown, bytesRead(30, grown))).toMatchObject({ ok: false, reason: 'too-large' });
  });
});

test.describe('settleReader', () => {
  test('R2 a throwing reader gives an error with a safe message and the other readers still return data', async () => {
    // Breaks when one reader's throw rejects the whole snapshot (the settle isolation of mission-control.ts:207-214).
    const [bad, good] = await Promise.all([
      settleReader(() => { throw new Error('boom at C:\\Users\\someone\\x.ts'); }),
      settleReader(async () => 42),
    ]);
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.error).not.toContain('someone');
      expect(bad.error.length).toBeGreaterThan(0);
    }
    expect(good).toEqual({ ok: true, value: 42 });
  });
});

/**
 * Card app-home-page, test 12. The state folder holds the files of every session that ever ran here, so the file limit skips old ones all day. Only a file
 * younger than 24 hours can belong to a session that still waits for an answer: only its loss makes the read partial.
 *
 * It runs the real reader on a folder in the temp folder, because the rule stands in two files (state-files.ts counts, reader-sources.ts says the words).
 * The time of the read goes to both as their last argument, like readListedIds(nowMs): the contract does not name the place where it enters.
 */
test.describe('a skipped state file makes a partial read only when it is young (card app-home-page)', () => {
  const HOUR = 60 * MIN;
  const READ_AT = Date.parse('2026-12-24T07:30:00.000Z');
  const FILE_LIMIT = 200;
  const keptDir = process.env.AGENTIC_OS_STATE_DIR;
  let dir = '';

  test.beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'agentic-os-state-'));
    process.env.AGENTIC_OS_STATE_DIR = dir;
  });
  test.afterEach(() => {
    if (keptDir === undefined) delete process.env.AGENTIC_OS_STATE_DIR; else process.env.AGENTIC_OS_STATE_DIR = keptDir;
    rmSync(dir, { recursive: true, force: true });
  });

  /** state-files.ts imports `server-only`, which only a Next server build has. Here it is an empty module. */
  async function loadReader() {
    register(`data:text/javascript,${encodeURIComponent("export const resolve = (name, context, next) => (name === 'server-only' ? { url: 'data:text/javascript,', shortCircuit: true } : next(name, context));")}`);
    const { readStateFiles } = await import('../src/server/sources/state-files');
    return readStateFiles as (nowMs: number) => ReturnType<typeof readStateFiles>;
  }
  const partialAt = stateFilesPartial as (stats: Parameters<typeof stateFilesPartial>[0], nowMs: number) => string | null;

  function writeAged(name: string, hours: number, text?: string): void {
    const at = READ_AT - hours * HOUR;
    writeFileSync(join(dir, name), text ?? JSON.stringify({ sessionId: name, at }));
    utimesSync(join(dir, name), at / 1000, at / 1000);
  }

  test('R12 a file of 30 hours over the file limit is no partial read, and one of 3 hours is', async () => {
    // Breaks when every skipped file counts (Home then says "not all was read" on every day), or when none does.
    const read = await loadReader();
    const partialWith = async (extra: () => void): Promise<string | null> => {
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir, { recursive: true });
      for (let i = 0; i < FILE_LIMIT; i += 1) writeAged(`made-up-${i}.json`, 1);
      extra();
      const { snapshots, stats } = await read(READ_AT);
      expect([snapshots.length, stats.filesSeen], 'control: one file was skipped').toEqual([FILE_LIMIT, FILE_LIMIT + 1]);
      return partialAt(stats, READ_AT);
    };
    expect(await partialWith(() => writeAged('old.json', 30)), '30 hours').toBeNull();
    expect(await partialWith(() => writeAged('young.json', 3)), '3 hours').toMatch(/over the file limit/);
  });

  test('R13 of two files of one session with the same time the newest file counts, also when it is the slowest to read', async () => {
    // A guard for the reads side by side (green before them too). Breaks when the files are handled as they arrive and not in their order.
    // The newest file is big, the others are small.
    const read = await loadReader();
    const at = READ_AT - HOUR;
    const text = (branch: string, pad = 0) => JSON.stringify({ sessionId: 'made-up-session', at, branch, pad: 'x'.repeat(pad) });
    writeAged('newest.json', 1, text('newest', 900_000));
    for (let i = 2; i < 20; i += 1) writeAged(`older-${i}.json`, i, text(`older-${i}`));
    writeAged('broken.json', 1.5, '{');
    writeAged('too-big.json', 1.6, text('too-big', 1_100_000));
    const { snapshots, stats } = await read(READ_AT);
    expect(snapshots.map(({ branch }) => branch)).toEqual(['newest']);
    expect([stats.filesSeen, stats.unreadable, stats.oversize]).toEqual([21, 1, 1]);
  });
});

test.describe('the corrupt decisions case, end to end', () => {
  test('R5 a corrupt decisions.json gives an error row and a null open count, never the zero state', () => {
    // Breaks when any step folds the parse error to 0 or to an ok row: the bug the card exists to prevent.
    const view = parseDecisionsStore('{"version":1,"offers":{');
    expect(decisionsOpenCount(view)).toBeNull();
    const row = readerSource('decisions', view.ok ? ok() : { ok: false, reason: view.reason, readAtMs: NOW }, NOW);
    expect(row.status).toBe('error');
    expect(row.detail).toMatch(/unreadable/);
  });
});
