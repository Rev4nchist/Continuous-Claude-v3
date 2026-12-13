import { expect, test } from '@playwright/test';

import { FEED_VERSION, buildSeatWords, type SeatRow } from '../src/server/queries/seat-words-parse';
import { buildRunBay } from '../src/server/queries/run-bay-parse';

/**
 * Pure checks of the Fleet Floor version 2 feed (card fleet-floor-v2-feed): seat words, the heavy-run bay and the feed version.
 * Pure Node: no server, no database, no browser (playwright.pure.config.ts runs it). The row shapes are the real ones:
 * ~/.claude/state/seat-facts/rows/*.json (kind, lane, head, files, result, facts.pr, writer, at) and
 * ~/.claude/state/run-locks/runs.jsonl (ts in ms, event start|end, kind, pid, head, result, minutes).
 * Each test names the source change that breaks it. Nothing here reads the machine's real files.
 */

const NOW = Date.parse('2026-12-13T02:30:00.000Z'); // 20:30 CST
const HEAD = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const PR_CANARY = 4917;
const WRITER_CANARY = 'land-word go PR 4917';

let seq = 0;
function row(kind: string, lane: string, at: string, patch: Partial<SeatRow> & Record<string, unknown> = {}): SeatRow {
  seq += 1;
  return {
    schema: 1,
    kind,
    lane,
    head: HEAD,
    files: kind === 'go' ? ['a.ts', 'b.ts', 'c.ts'] : [],
    result: 'PASS',
    facts: { pr: PR_CANARY },
    writer: WRITER_CANARY,
    at,
    digest: `d${seq}`.padEnd(64, '0'),
    ...patch,
  } as SeatRow;
}

test.describe('FEED_VERSION', () => {
  test('F1 the feed carries a version number of 2 or more so the page can tell an old feed from a new one', () => {
    // Breaks when the constant is dropped, reset to 1 or made a string.
    expect(typeof FEED_VERSION).toBe('number');
    expect(FEED_VERSION).toBeGreaterThanOrEqual(2);
  });
});

test.describe('buildSeatWords', () => {
  test('S1 each kind is one fixed sentence with the lane and the time in CST', () => {
    // Breaks when a sentence changes, the time zone is UTC, or the file count is dropped.
    const words = buildSeatWords(
      [
        row('go', 'alpha', '2026-12-13T01:40:00.000Z'),
        row('go-kept', 'beta', '2026-12-13T01:41:00.000Z'),
        row('land-go', 'gamma', '2026-12-13T01:42:00.000Z'),
        row('land-recheck', 'delta', '2026-12-13T01:43:00.000Z', { result: 'PASS' }),
        row('land-recheck', 'epsilon', '2026-12-13T01:44:00.000Z', { result: 'FAIL' }),
      ],
      NOW,
    );
    const text = Object.fromEntries(words.map((w) => [w.lane, w.text]));
    expect(text.alpha).toBe('GO for alpha, 3 files, 19:40');
    expect(text.beta).toBe('GO kept for beta after a main merge, 19:41');
    expect(text.gamma).toBe('Land go for gamma, 19:42');
    expect(text.delta).toBe('Land checked for delta, 19:43');
    expect(text.epsilon).toBe('Land check waits for epsilon, 19:44');
  });

  test('S2 only the newest row per lane and kind is kept', () => {
    // Breaks when an older row wins, or when the order of the files on disk decides.
    const words = buildSeatWords(
      [row('go', 'alpha', '2026-12-13T01:50:00.000Z'), row('go', 'alpha', '2026-12-13T01:10:00.000Z', { files: ['x.ts'] })],
      NOW,
    );
    expect(words.filter((w) => w.lane === 'alpha' && w.kind === 'go')).toHaveLength(1);
    expect(words[0].text).toBe('GO for alpha, 3 files, 19:50');
  });

  test('S3 kinds that are not seat words are dropped (head-report, land-precheck, unknown)', () => {
    // Breaks when the kind filter is removed and every row of the store shows.
    const words = buildSeatWords(
      [row('head-report', 'alpha', '2026-12-13T01:50:00.000Z'), row('land-precheck', 'alpha', '2026-12-13T01:51:00.000Z'), row('weird', 'alpha', '2026-12-13T01:52:00.000Z')],
      NOW,
    );
    expect(words).toEqual([]);
  });

  test('S4 no sha, PR number, writer text or digest reaches any field', () => {
    // Breaks when a field is copied from the row as a whole instead of picked: the writer text holds the PR number.
    const words = buildSeatWords([row('go', 'alpha', '2026-12-13T01:50:00.000Z'), row('land-go', 'alpha', '2026-12-13T01:51:00.000Z')], NOW);
    const json = JSON.stringify(words);
    expect(json).not.toContain(HEAD);
    expect(json).not.toContain(HEAD.slice(0, 8));
    expect(json).not.toContain(String(PR_CANARY));
    expect(json).not.toContain(WRITER_CANARY);
    expect(json).not.toContain('digest');
    expect(Object.keys(words[0]).sort()).toEqual(['at', 'files', 'kind', 'lane', 'result', 'text']);
  });

  test('S5 a lane that is not a plain lane id, a bad date or a row that is not an object is dropped, never thrown', () => {
    // Breaks when a malformed row throws out of the reader or puts a path or a sentence in the lane field.
    const words = buildSeatWords(
      [
        row('go', 'has space', '2026-12-13T01:50:00.000Z'),
        row('go', '../etc', '2026-12-13T01:50:00.000Z'),
        row('go', 'alpha', 'not a date'),
        null as unknown as SeatRow,
        'x' as unknown as SeatRow,
        row('go', 'ok-lane', '2026-12-13T01:50:00.000Z'),
      ],
      NOW,
    );
    expect(words.map((w) => w.lane)).toEqual(['ok-lane']);
  });

  test('S6 a row older than 48 hours is dropped, so an old GO never reads as current', () => {
    // Breaks when the age limit is removed: 1000 old rows would fill the list.
    const words = buildSeatWords([row('go', 'old', '2026-12-10T01:50:00.000Z'), row('go', 'fresh', '2026-12-13T01:50:00.000Z')], NOW);
    expect(words.map((w) => w.lane)).toEqual(['fresh']);
  });

  test('S7 the list is newest first and has a cap', () => {
    // Breaks when the order is by lane name or the cap is removed.
    const rows = Array.from({ length: 80 }, (_, i) => row('go', `lane-${i}`, new Date(NOW - (i + 1) * 60_000).toISOString()));
    const words = buildSeatWords(rows, NOW);
    expect(words.length).toBeLessThanOrEqual(40);
    expect(words[0].lane).toBe('lane-0');
    const times = words.map((w) => Date.parse(w.at));
    expect([...times].sort((a, b) => b - a)).toEqual(times);
  });
});

const ev = (event: 'start' | 'end', kind: string, pid: number, head: string, minutesAgo: number, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ ts: NOW - minutesAgo * 60_000, event, kind, pid, head, ...extra });

test.describe('buildRunBay', () => {
  test('B1 the last start with no end is the open run: kind, start time and load, never the head', () => {
    // Breaks when an ended run shows as open, the head leaks, or the load is dropped.
    const lines = [ev('start', 'pre-pr', 10, 'aaaaaaaa', 40, { load: 31 }), ev('end', 'pre-pr', 10, 'aaaaaaaa', 30, { result: 'PASS', minutes: 10 }), ev('start', 'hook-build', 11, 'bbbbbbbb', 5, { load: 44 })];
    const bay = buildRunBay(lines, [], NOW);
    expect(bay.open).toEqual({ kind: 'hook-build', startedAt: new Date(NOW - 5 * 60_000).toISOString(), load: 44 });
    expect(JSON.stringify(bay)).not.toContain('bbbbbbbb');
  });

  test('B2 with every start ended there is no open run', () => {
    // Breaks when the last row decides instead of the start/end pairing by pid.
    const bay = buildRunBay([ev('start', 'pre-pr', 10, 'aaaaaaaa', 40), ev('end', 'pre-pr', 10, 'aaaaaaaa', 30, { result: 'PASS' })], [], NOW);
    expect(bay.open).toBeNull();
  });

  test('B3 a start older than 4 hours with no end is not an open run (a crashed run never ended)', () => {
    // Breaks when a dead run holds the bay forever.
    const bay = buildRunBay([ev('start', 'pre-pr', 10, 'aaaaaaaa', 300)], [], NOW);
    expect(bay.open).toBeNull();
  });

  test('B4 the queue lists lanes whose newest go is newer than their last run end and that have no land-go, oldest GO first', () => {
    // Breaks when a lane with a run since, or with a land-go, stays in the queue, or when the order is by lane name.
    const rows = [
      row('go', 'waiting-late', '2026-12-13T01:50:00.000Z', { head: 'cccccccc'.padEnd(40, '0') }),
      row('go', 'waiting-early', '2026-12-13T00:50:00.000Z', { head: 'dddddddd'.padEnd(40, '0') }),
      row('go', 'ran-since', '2026-12-13T00:30:00.000Z', { head: 'eeeeeeee'.padEnd(40, '0') }),
      row('go', 'landed', '2026-12-13T00:40:00.000Z', { head: 'ffffffff'.padEnd(40, '0') }),
      row('land-go', 'landed', '2026-12-13T01:00:00.000Z', { head: 'ffffffff'.padEnd(40, '0') }),
    ];
    const lines = [ev('start', 'pre-pr', 20, 'eeeeeeee', 100), ev('end', 'pre-pr', 20, 'eeeeeeee', 90, { result: 'PASS' })];
    const bay = buildRunBay(lines, rows, NOW);
    expect(bay.queue.map((q) => q.lane)).toEqual(['waiting-early', 'waiting-late']);
    expect(bay.queueLabel).toBe('Has a GO, no run since');
  });

  test('B5 a go-kept row counts as a GO for the queue', () => {
    // Breaks when only kind go is read.
    const bay = buildRunBay([], [row('go-kept', 'kept-lane', '2026-12-13T01:50:00.000Z')], NOW);
    expect(bay.queue.map((q) => q.lane)).toEqual(['kept-lane']);
  });

  test('B6 no head, sha, PR number or writer reaches the bay, and a malformed line is skipped', () => {
    // Breaks when a field is copied whole, or when one bad line throws out of the reader.
    const bay = buildRunBay(['not json', '{"ts":"x"}', ev('start', 'pre-pr', 10, 'aaaaaaaa', 5, { load: 20, pr: PR_CANARY })], [row('go', 'q', '2026-12-13T01:50:00.000Z')], NOW);
    const json = JSON.stringify(bay);
    expect(json).not.toContain(HEAD);
    expect(json).not.toContain('aaaaaaaa');
    expect(json).not.toContain(String(PR_CANARY));
    expect(json).not.toContain(WRITER_CANARY);
    expect(bay.open?.kind).toBe('pre-pr');
  });

  test('B7 the queue has a cap and rows older than 48 hours are not queued', () => {
    // Breaks when old GOs for finished lanes fill the queue.
    const old = row('go', 'ancient', '2026-12-10T01:50:00.000Z');
    const many = Array.from({ length: 40 }, (_, i) => row('go', `q-${i}`, new Date(NOW - (i + 1) * 60_000).toISOString(), { head: String(i).padStart(8, '0').padEnd(40, '0') }));
    const bay = buildRunBay([], [old, ...many], NOW);
    expect(bay.queue.length).toBeLessThanOrEqual(12);
    expect(bay.queue.some((q) => q.lane === 'ancient')).toBe(false);
  });

  test('B8 a GO older than 12 hours is not queued: a lane landed without a land-go row would wait there for ever', () => {
    // Breaks when the age limit of the list is the 48 hour limit of the seat words (the real store showed ten lanes that had landed days before).
    const rows = [row('go', 'landed-yesterday', new Date(NOW - 13 * 3600_000).toISOString()), row('go', 'today', new Date(NOW - 3 * 3600_000).toISOString(), { head: '12121212'.padEnd(40, '0') })];
    expect(buildRunBay([], rows, NOW).queue.map((q) => q.lane)).toEqual(['today']);
  });

  test('B9 the lane whose run is open now is in the bay, not in the list of lanes that wait', () => {
    // Breaks when only ended runs count: a lane would show as waiting while its own run is open.
    const rows = [row('go', 'running-lane', '2026-12-13T02:00:00.000Z', { head: 'abcdef12'.padEnd(40, '0') }), row('go', 'next-lane', '2026-12-13T02:05:00.000Z', { head: '99999999'.padEnd(40, '0') })];
    const bay = buildRunBay([ev('start', 'pre-pr', 31, 'abcdef12', 3, { load: 40 })], rows, NOW);
    expect(bay.open?.kind).toBe('pre-pr');
    expect(bay.queue.map((q) => q.lane)).toEqual(['next-lane']);
  });

  test('B10 a pre-pr run line has no kind field (the real writer omits it): it counts as kind pre-pr', () => {
    // Breaks when a line without kind is dropped: the real log holds about 1700 such lines, so no pre-pr run ever showed as open and no ended run cleared its lane.
    const real = (event: string, ageMin: number, extra: Record<string, unknown>) => JSON.stringify({ ts: NOW - ageMin * 60_000, event, pid: 54464, head: 'f8b7e3f7', ...extra });
    const open = buildRunBay([real('start', 4, { heavy: false, free: 5.6, load: 59, mode: 'grant' })], [], NOW);
    expect(open.open).toEqual({ kind: 'pre-pr', startedAt: new Date(NOW - 4 * 60_000).toISOString(), load: 59 });
    const rows = [row('go', 'ran-lane', '2026-12-13T01:00:00.000Z', { head: 'f8b7e3f7'.padEnd(40, '0') })];
    const ended = buildRunBay([real('start', 40, { load: 20 }), real('end', 30, { result: 'PASS', minutes: 10 })], rows, NOW);
    expect(ended.open).toBeNull();
    expect(ended.queue).toEqual([]);
  });

  test('B11 a timestamp that cannot be a date is skipped, never thrown out of the parser', () => {
    // Breaks when toISOString runs on an invalid Date: one bad line in the log would reject every snapshot poll.
    const lines = [JSON.stringify({ ts: 1e20, event: 'start', kind: 'pre-pr', pid: 5, head: 'aaaaaaaa' }), ev('start', 'hook-build', 6, 'bbbbbbbb', 2, { load: 10 })];
    const bay = buildRunBay(lines, [], NOW);
    expect(bay.open?.kind).toBe('hook-build');
  });
});
