import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from '@playwright/test';

import { FEED_VERSION } from '../src/server/queries/seat-words-parse';
import { ROW_LIMIT, readSeatFeed } from '../src/server/sources/seat-feed-read';

/**
 * Checks of the Fleet Floor version 2 reader against a fixture folder (card fleet-floor-v2-feed). Node and the file system only: no server,
 * no database, no browser. The seams are the writers' own: SEAT_FACTS_DIR (the rows folder) and RUN_LOCK_DIR (the folder with runs.jsonl).
 * Each test names the source change that breaks it. The machine's real folders are never read.
 */

const NOW = Date.parse('2026-12-13T02:30:00.000Z');
const HEAD = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'seat-feed-'));
  const rows = join(root, 'rows');
  const locks = join(root, 'run-locks');
  mkdirSync(rows);
  mkdirSync(locks);
  const env = { SEAT_FACTS_DIR: rows, RUN_LOCK_DIR: locks };
  const putRow = (name: string, row: Record<string, unknown>) => writeFileSync(join(rows, `${name}.json`), JSON.stringify(row));
  return { root, rows, locks, env, putRow };
}

const goRow = (lane: string, at: string, head = HEAD) => ({ schema: 1, kind: 'go', lane, head, files: ['a', 'b'], result: 'PASS', facts: { pr: 7788 }, writer: 'land-word go PR 7788', at, digest: 'd'.repeat(64) });

test.describe('readSeatFeed', () => {
  test('R1 the three fields come from the fixture folders: version, seat words and the bay with an open run and a queue', async () => {
    // Breaks when a field is missing from the feed, or the folder seams are ignored.
    const f = fixture();
    try {
      f.putRow('01797000000001-go-alpha', goRow('alpha', '2026-12-13T01:40:00.000Z'));
      writeFileSync(join(f.locks, 'runs.jsonl'), `${JSON.stringify({ ts: NOW - 5 * 60_000, event: 'start', kind: 'pre-pr', pid: 9, head: 'zzzzzzzz', load: 38 })}\n`);
      const feed = await readSeatFeed(NOW, f.env);
      expect(feed.feedVersion).toBe(FEED_VERSION);
      expect(feed.seatWords.status).toBe('ok');
      expect(feed.seatWords.words.map((w) => w.text)).toEqual(['GO for alpha, 2 files, 19:40']);
      expect(feed.bay.status).toBe('ok');
      expect(feed.bay.open).toEqual({ kind: 'pre-pr', startedAt: new Date(NOW - 5 * 60_000).toISOString(), load: 38 });
      expect(feed.bay.queue.map((q) => q.lane)).toEqual(['alpha']);
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  test('R2 a missing folder reads as empty with status absent, never a throw', async () => {
    // Breaks when a missing store turns the whole poll into a 503.
    const feed = await readSeatFeed(NOW, { SEAT_FACTS_DIR: join(tmpdir(), 'no-such-seat-rows-91c2'), RUN_LOCK_DIR: join(tmpdir(), 'no-such-locks-91c2') });
    expect(feed.seatWords).toEqual({ status: 'absent', words: [] });
    expect(feed.bay.status).toBe('absent');
    expect(feed.bay.open).toBeNull();
    expect(feed.bay.queue).toEqual([]);
    expect(feed.feedVersion).toBe(FEED_VERSION);
  });

  test('R3 a bad JSON file and a file over the size limit are skipped, and the good rows still show', async () => {
    // Breaks when one bad file stops the read, or an oversize file is read.
    const f = fixture();
    try {
      writeFileSync(join(f.rows, '01797000000001-bad.json'), '{ not json');
      writeFileSync(join(f.rows, '01797000000002-big.json'), JSON.stringify({ ...goRow('big', '2026-12-13T01:00:00.000Z'), pad: 'x'.repeat(40 * 1024) }));
      f.putRow('01797000000003-go-ok', goRow('ok-lane', '2026-12-13T01:10:00.000Z'));
      const feed = await readSeatFeed(NOW, f.env);
      expect(feed.seatWords.words.map((w) => w.lane)).toEqual(['ok-lane']);
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  test('R4 only the newest rows are read, so a store of a thousand rows stays one small poll', async () => {
    // Breaks when the limit is removed and every file is read on each 5 second poll.
    const f = fixture();
    try {
      const total = ROW_LIMIT + 5;
      for (let i = 0; i < total; i += 1) {
        const at = new Date(NOW - (total - i) * 1000).toISOString();
        f.putRow(`${String(1797000000000 + i).padStart(14, '0')}-go-x`, goRow(`lane-${i}`, at));
      }
      const feed = await readSeatFeed(NOW, f.env);
      const lanes = new Set(feed.seatWords.words.map((w) => w.lane));
      expect(lanes.has(`lane-${total - 1}`)).toBe(true);
      expect(lanes.has('lane-0')).toBe(false);
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  test('R5 the read writes nothing: the folders hold the same files and sizes before and after', async () => {
    // Breaks when the reader creates, renames or appends a file.
    const f = fixture();
    try {
      f.putRow('01797000000001-go-alpha', goRow('alpha', '2026-12-13T01:40:00.000Z'));
      writeFileSync(join(f.locks, 'runs.jsonl'), '');
      const snap = () => [f.rows, f.locks].flatMap((d) => readdirSync(d).map((n) => `${d === f.rows ? 'r' : 'l'}/${n}:${statSync(join(d, n)).size}`)).sort();
      const before = snap();
      await readSeatFeed(NOW, f.env);
      expect(snap()).toEqual(before);
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  test('R6 no head, PR number or writer text is anywhere in the feed', async () => {
    // Breaks when a row or a run line is copied whole into the feed.
    const f = fixture();
    try {
      f.putRow('01797000000001-go-alpha', goRow('alpha', '2026-12-13T01:40:00.000Z'));
      writeFileSync(join(f.locks, 'runs.jsonl'), `${JSON.stringify({ ts: NOW - 60_000, event: 'start', kind: 'pre-pr', pid: 3, head: HEAD, load: 20, pr: 7788 })}\n`);
      const json = JSON.stringify(await readSeatFeed(NOW, f.env));
      for (const secret of [HEAD, HEAD.slice(0, 8), '7788', 'land-word', 'digest']) expect(json, secret).not.toContain(secret);
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });
});
