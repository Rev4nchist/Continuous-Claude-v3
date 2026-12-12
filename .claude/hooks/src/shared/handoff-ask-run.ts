/**
 * handoff-ask-run: card context-ask-50. The Stop-time runner around the pure rule of handoff-ask.ts.
 *
 *   1. It never runs on stop_hook_active, a headless run (sdk entrypoint), a subagent payload (agent_id) or a payload with no session id.
 *   2. It reads the main-thread token count from the transcript tail and decides (decideHandoffAsk).
 *   3. The record <stateDir>/<safe session id>.json {level, askedAt, tokens} is written BEFORE the block is returned. A record that cannot
 *      be written gives no block (a block with no record would repeat). A positive count under 40% resets the record (re-arm).
 *   4. A deferred session (its own run lock, a fresh land lock, its own publish lock, an open ship-ask offer) is not asked and gets no record.
 * Fail open, always: any error gives no block.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { type AskLevel, decideHandoffAsk, handoffAskReason, windowOf } from './handoff-ask.js';
import { landLockLive, pendingTapFor, runLockStateFor } from './precompact-signals.js';
import { mainContextTokens, readTail } from './transcript-tail.js';

type Env = Record<string, string | undefined>;

export interface AskDeps {
  /** The tail text of the transcript, or null. */
  readTranscript: (transcriptPath: string | undefined) => string | null;
  /** Folder of the record. */
  stateDir: string;
  /** True while this session must not be asked. May not throw. */
  deferred: (sessionId: string, cwd: string | undefined, now: number) => boolean;
}

const PUBLISH_LOCK_MAX_AGE_MS = 20 * 60 * 1000;
const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object';
const isSdk = (env: Env): boolean => (env.CLAUDE_CODE_ENTRYPOINT ?? '').startsWith('sdk');
const safeName = (sid: string): string => sid.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64);

function readLevel(file: string): AskLevel {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8')) as { level?: unknown };
    return j.level === 50 || j.level === 70 ? j.level : 0;
  } catch { return 0; }
}

/** Write the record: temp file, then rename. False when it cannot be written. */
function writeRecord(dir: string, file: string, rec: { level: AskLevel; askedAt: number; tokens: number | null }): boolean {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(rec));
    fs.renameSync(tmp, file);
    return true;
  } catch { return false; }
}

/** The block for this Stop, or { output: null }. Never throws. */
export async function stopHandoffAsk(payload: unknown, env: Env, deps: AskDeps, now: number = Date.now()): Promise<{ output: object | null }> {
  const none = { output: null };
  try {
    if (!isObj(payload) || payload.stop_hook_active === true || isSdk(env)) return none;
    if (payload.agent_id !== undefined && payload.agent_id !== null && payload.agent_id !== '') return none;
    const sid = payload.session_id;
    if (typeof sid !== 'string' || sid === '') return none;
    // Card ctx-auto-cycle: the ctx-cycle mod owns this session's ask while it holds the variable (its value is the session id). Any other value asks as before.
    if (env.CCV3_CTX_CYCLE_OWNER === sid) return none;
    const tp = typeof payload.transcript_path === 'string' ? payload.transcript_path : undefined;
    const cwd = typeof payload.cwd === 'string' ? payload.cwd : undefined;
    const text = deps.readTranscript(tp);
    if (text === null) return none;
    const tokens = mainContextTokens(text);
    const file = path.join(deps.stateDir, `${safeName(sid)}.json`);
    const level = readLevel(file);
    const window = windowOf(env);
    const d = decideHandoffAsk({ tokens, level, window });
    if (d.action === 'none') return none;
    if (d.action === 'rearm') {
      writeRecord(deps.stateDir, file, { level: 0, askedAt: 0, tokens });
      return none;
    }
    if (deps.deferred(sid, cwd, now)) return none;
    if (!writeRecord(deps.stateDir, file, { level: d.level, askedAt: now, tokens })) return none;
    return { output: { decision: 'block', reason: handoffAskReason(tokens as number, window) } };
  } catch { return none; }
}

/** An own publish.lock younger than 20 minutes: {session, key, at}. */
function publishLockLive(file: string, sid8: string, now: number): boolean {
  try {
    const rec = JSON.parse(fs.readFileSync(file, 'utf8')) as { session?: unknown; at?: unknown };
    if (typeof rec.session !== 'string' || !rec.session.startsWith(sid8)) return false;
    const at = typeof rec.at === 'number' ? rec.at : typeof rec.at === 'string' ? Date.parse(rec.at) : NaN;
    return Number.isFinite(at) && now - at < PUBLISH_LOCK_MAX_AGE_MS;
  } catch { return false; }
}

export function realDeps(env: Env = process.env): AskDeps {
  const home = env.HOME || env.USERPROFILE || os.homedir();
  const state = (...p: string[]): string => path.join(home, '.claude', 'state', ...p);
  return {
    stateDir: env.HANDOFF_ASK_DIR || state('handoff-ask'),
    readTranscript: (p) => readTail(p),
    deferred: (sid, cwd, now) => {
      const sid8 = sid.slice(0, 8);
      try {
        if (runLockStateFor(env.RUN_LOCK_DIR || state('run-locks'), sid8, now) === 'unsafe') return true;
        try { if (landLockLive(fs.statSync(env.CCV3_LAND_LOCK || state('land.lock')).mtimeMs, now)) return true; } catch { /* no land lock */ }
        if (publishLockLive(env.WRAP_ALL_PUBLISH_LOCK || state('lane-dash', 'publish.lock'), sid8, now)) return true;
        try {
          const j = JSON.parse(fs.readFileSync(env.CCV3_DECISIONS_FILE || state('ccv3-mods', 'decisions.json'), 'utf8')) as { offers?: Record<string, unknown> };
          if (cwd && pendingTapFor(Object.values(j.offers ?? {}), cwd, now)) return true;
        } catch { /* no offers file */ }
        return false;
      } catch { return false; }
    },
  };
}
