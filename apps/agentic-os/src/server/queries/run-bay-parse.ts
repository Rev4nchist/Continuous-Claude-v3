import { cleanRows } from './seat-words-parse';

/**
 * The heavy-run bay of the Fleet Floor feed (card fleet-floor-v2-feed). PURE: no file, no clock of its own, nothing thrown.
 *
 * Input: the lines of ~/.claude/state/run-locks/runs.jsonl (ts in ms, event start|end, kind, pid, head, load) and the seat rows.
 * Output: (a) the open run: the last start with no end for its pid, no older than 4 hours: kind, start time and load, never the head;
 * (b) the queue "Has a GO, no run since": lanes whose newest go or go-kept row is newer than the last run end of any head of the lane
 * and that have no land-go since, oldest GO first. A slot word is a lane DM and no file holds the slot order, so the queue says what is
 * known and nothing more (seat ruling 2026-12-12 20:25 CST).
 */

export type OpenRun = { kind: string; startedAt: string; load: number | null };
export type QueuedLane = { lane: string; goAt: string };
export type RunBay = { open: OpenRun | null; queue: QueuedLane[]; queueLabel: string };

export const OPEN_RUN_MAX_AGE_MS = 4 * 60 * 60 * 1000;
export const MAX_QUEUE = 12;
export const MAX_QUEUE_AGE_MS = 12 * 60 * 60 * 1000;
export const QUEUE_LABEL = 'Has a GO, no run since';

type RunEvent = { ts: number; event: 'start' | 'end'; kind: string; pid: number; headKey: string; load: number | null };

function parseEvent(line: string): RunEvent | null {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }
  if (raw === null || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  // A ts that cannot be a Date (1e20) would throw at toISOString and reject the whole snapshot: skip the line.
  if (typeof r.ts !== 'number' || !Number.isFinite(r.ts) || Number.isNaN(new Date(r.ts).getTime())) return null;
  if (r.event !== 'start' && r.event !== 'end') return null;
  // The pre-pr writer omits kind from its lines (about 1700 of 2500 in the real log); the hook build writer adds it. No kind means pre-pr.
  const kind = r.kind === undefined ? 'pre-pr' : r.kind;
  if (typeof kind !== 'string' || !/^[a-z0-9-]{1,32}$/.test(kind)) return null;
  if (typeof r.pid !== 'number') return null;
  return {
    ts: r.ts,
    event: r.event,
    kind,
    pid: r.pid,
    headKey: typeof r.head === 'string' ? r.head.slice(0, 8).toLowerCase() : '',
    load: typeof r.load === 'number' && Number.isFinite(r.load) ? Math.round(r.load) : null,
  };
}

export function buildRunBay(lines: readonly string[], seatRows: readonly unknown[], nowMs: number): RunBay {
  const events = lines.map(parseEvent).filter((e): e is RunEvent => e !== null);

  let open: OpenRun | null = null;
  const starts = events.filter((e) => e.event === 'start').sort((a, b) => b.ts - a.ts);
  for (const start of starts) {
    if (nowMs - start.ts > OPEN_RUN_MAX_AGE_MS) break;
    const ended = events.some((e) => e.event === 'end' && e.pid === start.pid && e.ts >= start.ts);
    if (!ended) {
      open = { kind: start.kind, startedAt: new Date(start.ts).toISOString(), load: start.load };
      break;
    }
  }

  // The lane whose run is open now is in the bay: it does not wait.
  const openStart = open ? starts.find((e) => new Date(e.ts).toISOString() === open.startedAt && e.kind === open.kind) : undefined;
  const openHeadKey = openStart?.headKey ?? '';

  const lastEndByHead = new Map<string, number>();
  for (const e of events) {
    if (e.event === 'end' && e.headKey) lastEndByHead.set(e.headKey, Math.max(lastEndByHead.get(e.headKey) ?? 0, e.ts));
  }

  const rows = cleanRows(seatRows, nowMs);
  const lanes = new Set(rows.map((r) => r.lane));
  const queue: Array<QueuedLane & { goMs: number }> = [];
  for (const lane of lanes) {
    const mine = rows.filter((r) => r.lane === lane);
    if (openHeadKey && mine.some((r) => r.headKey === openHeadKey)) continue;
    const gos = mine.filter((r) => r.kind === 'go' || r.kind === 'go-kept');
    if (gos.length === 0) continue;
    const goMs = Math.max(...gos.map((r) => r.atMs));
    // A lane that landed without a land-go row (rows exist only for later lands) would wait here for ever: only a GO of the last 12 hours counts.
    if (nowMs - goMs > MAX_QUEUE_AGE_MS) continue;
    if (mine.some((r) => r.kind === 'land-go' && r.atMs >= goMs)) continue;
    const ends = mine.map((r) => lastEndByHead.get(r.headKey)).filter((t): t is number => t !== undefined);
    if (ends.length > 0 && Math.max(...ends) > goMs) continue;
    queue.push({ lane, goAt: new Date(goMs).toISOString(), goMs });
  }
  queue.sort((a, b) => a.goMs - b.goMs);

  return { open, queue: queue.slice(0, MAX_QUEUE).map(({ lane, goAt }) => ({ lane, goAt })), queueLabel: QUEUE_LABEL };
}
