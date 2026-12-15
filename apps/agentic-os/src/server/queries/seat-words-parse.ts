/**
 * The seat words of the Fleet Floor feed (card fleet-floor-v2-feed). PURE: no file, no clock of its own, nothing thrown.
 *
 * Input: the parsed rows of ~/.claude/state/seat-facts/rows/*.json (kind, lane, head, files, result, facts.pr, writer, at).
 * Output: one fixed sentence per lane and kind, with the time in CST. A row is never copied whole: the head, the PR number (facts.pr and the
 * writer text), the digest and the file names are picked out and never reach a field. The boundary mask of the snapshot is the second wall.
 *
 * Seat ruling 2026-12-12 20:25 CST: kinds go, go-kept, land-go and land-recheck; the newest row per lane and kind.
 */

/** The version of the feed shape. The page reads it to tell an old feed from a new one. Version 1 had no seat words and no bay. */
export const FEED_VERSION = 2;

export type SeatRow = {
  kind: string;
  lane: string;
  head?: string;
  files?: unknown[];
  result?: string;
  facts?: Record<string, unknown>;
  writer?: string;
  at: string;
  digest?: string;
  [key: string]: unknown;
};

export type SeatWordKind = 'go' | 'go-kept' | 'land-go' | 'land-recheck';

export type SeatWord = {
  kind: SeatWordKind;
  lane: string;
  files: number;
  result: string;
  at: string;
  text: string;
};

/** A row that passed the checks, in the form the other readers need. The head key is 8 characters and stays inside the server. */
export type CleanRow = { kind: SeatWordKind; lane: string; atMs: number; files: number; result: string; headKey: string };

export const SEAT_WORD_KINDS: readonly SeatWordKind[] = ['go', 'go-kept', 'land-go', 'land-recheck'];
export const MAX_AGE_MS = 48 * 60 * 60 * 1000;
export const MAX_WORDS = 40;
const LANE_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

const clock = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Chicago', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** HH:MM in CST (America/Chicago). */
export function hhmm(atMs: number): string {
  return clock.format(new Date(atMs));
}

const isKind = (kind: unknown): kind is SeatWordKind => typeof kind === 'string' && (SEAT_WORD_KINDS as readonly string[]).includes(kind);

/** The rows that can be shown: a known kind, a plain lane id, a valid date not older than 48 hours. Anything else is dropped. */
export function cleanRows(rows: readonly unknown[], nowMs: number): CleanRow[] {
  const out: CleanRow[] = [];
  for (const raw of rows) {
    if (raw === null || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    if (!isKind(r.kind) || typeof r.lane !== 'string' || !LANE_ID.test(r.lane) || typeof r.at !== 'string') continue;
    const atMs = Date.parse(r.at);
    if (!Number.isFinite(atMs) || nowMs - atMs > MAX_AGE_MS) continue;
    const result = typeof r.result === 'string' && /^[A-Za-z]{1,8}$/.test(r.result) ? r.result.toUpperCase() : '';
    out.push({
      kind: r.kind,
      lane: r.lane,
      atMs,
      files: Array.isArray(r.files) ? r.files.length : 0,
      result,
      headKey: typeof r.head === 'string' ? r.head.slice(0, 8).toLowerCase() : '',
    });
  }
  return out;
}

function sentence(row: CleanRow): string {
  const time = hhmm(row.atMs);
  switch (row.kind) {
    case 'go':
      return `GO for ${row.lane}, ${row.files} files, ${time}`;
    case 'go-kept':
      return `GO kept for ${row.lane} after a main merge, ${time}`;
    case 'land-go':
      return `Land go for ${row.lane}, ${time}`;
    case 'land-recheck':
      return row.result === 'PASS' ? `Land checked for ${row.lane}, ${time}` : `Land check waits for ${row.lane}, ${time}`;
  }
}

/** The newest row per lane and kind as a fixed sentence, newest first, at most MAX_WORDS. */
export function buildSeatWords(rows: readonly unknown[], nowMs: number): SeatWord[] {
  const newest = new Map<string, CleanRow>();
  for (const row of cleanRows(rows, nowMs)) {
    const key = `${row.lane}\u0000${row.kind}`;
    const seen = newest.get(key);
    if (!seen || row.atMs > seen.atMs) newest.set(key, row);
  }
  return [...newest.values()]
    .sort((a, b) => b.atMs - a.atMs)
    .slice(0, MAX_WORDS)
    .map((row) => ({
      kind: row.kind,
      lane: row.lane,
      files: row.files,
      result: row.result,
      at: new Date(row.atMs).toISOString(),
      text: sentence(row),
    }));
}
