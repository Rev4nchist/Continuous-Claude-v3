/**
 * wait-nudge-run: card comms-latency, part (2). The Stop-time runner around the pure rule of wait-nudge.ts.
 * Seat ruling 12-09 11:4x CST, option (a): a Stop hook speaks to the model only by blocking, so the line goes in a block reason.
 *
 *   1. It never runs on stop_hook_active (the hook's own block continues the turn: no loop), a headless run, or a payload with no session id.
 *   2. It reads the notes of the session's active lanes from the database, with a total budget (default 500 ms). A slow read, an error or a
 *      degraded connection gives no block. Fail open, always.
 *   3. The first lane whose note gives a line is named. The block happens ONCE for a session and a note text: the record is a state file
 *      <stateDir>/<session id>.json {seen: {<hash of the note text>: ms}}, and it is written BEFORE the block is returned. A record that cannot
 *      be written gives no block (a block with no record would repeat). A new note text blocks once more.
 *
 * The caller (lane-board-stop-gate.ts main) runs it only after the publish gate gave no block. `deps` makes every outside effect a seam
 * for the tests; realDeps() holds the real ones: the pg read (shared/pg-client.ts) and the wake-watch heartbeat file.
 */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { waitNudge } from './wait-nudge.js';
import { withPgClientOrFallback } from './pg-client.js';

type Env = Record<string, string | undefined>;

export interface LaneNote { id: string; note: string | null }

export interface NudgeDeps {
  /** The notes of the session's active lanes. May reject. */
  readNotes: (sessionId: string) => Promise<LaneNote[]>;
  /** A wake-watch heartbeat of this session is live. */
  watcherLive: (sessionId: string) => boolean;
  /** Card ctx-auto-cycle (W1): the ctx-cycle mod runs a cycle for this session now. May throw: counted as not active. */
  cycleActive?: (sessionId: string) => boolean;
  /** Folder of the once-only record. */
  stateDir: string;
  /** Total time for the read. Default 500 ms. */
  budgetMs?: number;
}

export const NUDGE_BUDGET_MS = 500;
/** The record keeps this many note hashes for a session. */
const SEEN_CAP = 50;
const HEARTBEAT_MAX_AGE_MS = 60_000;

export const NOTES_SQL = `SELECT id, note FROM agentic_os.lane WHERE owner_session_id = $1 AND state = 'active' ORDER BY id`;

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object';
const isSdk = (env: Env): boolean => (env.CLAUDE_CODE_ENTRYPOINT ?? '').startsWith('sdk');
const safeName = (sid: string): string => sid.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64);
const hashOf = (text: string): string => crypto.createHash('sha1').update(text).digest('hex').slice(0, 16);

function withBudget<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const cap = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms); });
  p.catch(() => { /* the race reports it */ });
  return Promise.race([p, cap]).finally(() => { if (timer) clearTimeout(timer); });
}

function readSeen(file: string): Record<string, number> {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8')) as { seen?: unknown };
    return isObj(j.seen) && !Array.isArray(j.seen) ? (j.seen as Record<string, number>) : {};
  } catch { return {}; }
}

/** Write the record: temp file, then rename. False when it cannot be written. */
function writeSeen(dir: string, file: string, seen: Record<string, number>): boolean {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const keep = Object.entries(seen).sort((a, b) => b[1] - a[1]).slice(0, SEEN_CAP);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ seen: Object.fromEntries(keep) }));
    fs.renameSync(tmp, file);
    return true;
  } catch { return false; }
}

/** The block for this Stop, or { output: null }. Never throws. */
export async function stopWaitNudge(payload: unknown, env: Env, deps: NudgeDeps, now: number = Date.now()): Promise<{ output: object | null }> {
  const none = { output: null };
  try {
    if (!isObj(payload) || payload.stop_hook_active === true || isSdk(env)) return none;
    const sid = payload.session_id;
    if (typeof sid !== 'string' || sid === '') return none;
    let notes: LaneNote[];
    try { notes = await withBudget(deps.readNotes(sid), deps.budgetMs ?? NUDGE_BUDGET_MS); } catch { return none; }
    const live = deps.watcherLive(sid);
    let cycle = false;
    try { cycle = deps.cycleActive?.(sid) === true; } catch { cycle = false; }
    for (const lane of notes) {
      const line = waitNudge({ note: lane.note, watcherLive: live, cycleActive: cycle });
      if (!line) continue;
      const file = path.join(deps.stateDir, `${safeName(sid)}.json`);
      const seen = readSeen(file);
      const key = hashOf(String(lane.note));
      if (seen[key] !== undefined) continue;
      seen[key] = now;
      if (!writeSeen(deps.stateDir, file, seen)) return none;
      return { output: { decision: 'block', reason: `Lane ${lane.id}: ${line}` } };
    }
    return none;
  } catch { return none; }
}

const CYCLE_ACTIVE_PHASES = ['handoff', 'ready', 'compacting', 'resuming'];
/** No phase of the cycle lasts this long (the longest deadline is 15 minutes), so an older record is a crashed mod, not a live cycle. */
const CYCLE_MAX_AGE_MS = 20 * 60_000;

/** The mirror file of the ctx-cycle mod (state/ctx-cycle/<sid>.json, text or null): an active phase of this session, written under 20 minutes ago. */
export function cycleActiveFrom(text: string | null, sessionId: string, now: number = Date.now()): boolean {
  try {
    if (text === null) return false;
    const rec = JSON.parse(text) as { sessionId?: unknown; phase?: unknown; phaseAt?: unknown };
    if (rec.sessionId !== sessionId || typeof rec.phase !== 'string' || typeof rec.phaseAt !== 'number') return false;
    const age = now - rec.phaseAt;
    return CYCLE_ACTIVE_PHASES.includes(rec.phase) && age >= -5_000 && age <= CYCLE_MAX_AGE_MS;
  } catch { return false; }
}

/** A wake-watch heartbeat file of this session with a beat under 60 s old and a running pid. The file layout is lib/heartbeat.mjs. */
export function heartbeatLive(sessionId: string, env: Env, now: number = Date.now()): boolean {
  try {
    const home = env.HOME || env.USERPROFILE || os.homedir();
    const file = path.join(home, '.claude', 'state', 'wake-watch', `${sessionId.slice(0, 8)}.json`);
    const rec = JSON.parse(fs.readFileSync(file, 'utf8')) as { sid?: string; pid?: number; beatAt?: number };
    if (typeof rec.beatAt !== 'number' || typeof rec.pid !== 'number' || rec.sid !== sessionId) return false;
    const age = now - rec.beatAt;
    if (age < -5_000 || age >= HEARTBEAT_MAX_AGE_MS) return false;
    process.kill(rec.pid, 0);
    return true;
  } catch { return false; }
}

export function realDeps(env: Env = process.env): NudgeDeps {
  const home = env.HOME || env.USERPROFILE || os.homedir();
  return {
    stateDir: env.WAIT_NUDGE_DIR || path.join(home, '.claude', 'state', 'wait-nudge'),
    watcherLive: (sid) => heartbeatLive(sid, env),
    cycleActive: (sid) => {
      // The mod resolves its home as USERPROFILE first, so the mirror file is read from the same folder.
      const modHome = env.USERPROFILE || env.HOME || os.homedir();
      try { return cycleActiveFrom(fs.readFileSync(path.join(modHome, '.claude', 'state', 'ctx-cycle', `${safeName(sid)}.json`), 'utf8'), sid); } catch { return false; }
    },
    budgetMs: NUDGE_BUDGET_MS,
    readNotes: async (sid) => {
      const { value, degraded } = await withPgClientOrFallback<LaneNote[]>(
        async (client) => (await client.query(NOTES_SQL, [sid])).rows as LaneNote[],
        [], 'waitNudgeNotes', { quiet: true, totalMs: NUDGE_BUDGET_MS },
      );
      if (degraded) throw new Error('lane note read degraded');
      return value;
    },
  };
}
