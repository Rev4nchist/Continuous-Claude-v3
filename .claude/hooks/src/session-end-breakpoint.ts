#!/usr/bin/env node
/**
 * Session-End Breakpoint Hook (card seat-clear-breakpoint, seat ruling 2026-11-29 19:45 CST)
 *
 * `/clear` gives a NEW session id. PreCompact does not run for it, so a session that cleared lost its decisions and its lane
 * goal. When a session ends with reason `clear`, write ONE short state file for the old session, built by code with no model
 * call, with the builders of the compact breakpoint: `~/.claude/state/breakpoint/<old-session-id>.md`, `trigger: clear`, with the
 * session name. SessionStart (source clear, `session-start-continuity.ts`) finds the old id by the identity previous link, then
 * by the session name (`previousFromClear`), never by the folder alone, and injects the file (`loadClearBreakpoint`).
 *
 * Hook: SessionEnd. Input: { reason, session_id, transcript_path, cwd }. Any reason but `clear` writes nothing.
 * Output: always `{ continue: true }`. It fails open: every read error gives a smaller file or no file, the board read has its
 * own time limit, and nothing here throws. It never blocks or slows a session end past CALL_TIMEOUT_MS.
 * It deletes only its OWN session files older than 30 days in its one folder (`pruneOld`).
 */
import * as path from 'path';
import {
  breakpointPath,
  buildBreakpoint,
  carriedDecisionLines,
  parseTranscriptTail,
  pruneOld,
  readSeatShortCard,
  readTranscriptTail,
  seatRoleLines,
  shouldReplace,
  userHome,
  type LaneFacts,
} from './shared/breakpoint.js';
import { readIdentity } from './shared/session-identity.js';
import { spawnLaneCli, branchOf } from './pre-compact-lane-note.js';
import { CALL_TIMEOUT_MS, lanesOf, readExisting, writeAtomic, type BreakpointDeps } from './pre-compact-breakpoint.js';

interface SessionEndInput {
  hook_event_name?: string;
  reason?: string;
  session_id?: string;
  transcript_path?: string;
  cwd?: string;
}

interface HookOutput { continue: true }

export interface SessionEndDeps extends BreakpointDeps {
  /** The name of the ending session. The default reads its identity file. */
  nameOf?: (sessionId: string) => string | null;
}

const OK: HookOutput = { continue: true };
/** The board read may hang: give it a little more than its own limit, then go on without lanes. */
const BOARD_WAIT_MS = CALL_TIMEOUT_MS + 500;

async function boardOrNothing(sessionId: string, cwd: string, deps: SessionEndDeps): Promise<{ lanes: LaneFacts[]; boardOk: boolean }> {
  const none = { lanes: [] as LaneFacts[], boardOk: false };
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<typeof none>((resolve) => { timer = setTimeout(() => resolve(none), BOARD_WAIT_MS); });
  try {
    return await Promise.race([lanesOf(sessionId, cwd, deps), limit]);
  } catch {
    return none;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function nameFor(sessionId: string, deps: SessionEndDeps): string | null {
  try {
    return deps.nameOf ? deps.nameOf(sessionId) : (readIdentity(sessionId)?.name ?? null);
  } catch {
    return null;
  }
}

export async function runSessionEndBreakpoint(input: SessionEndInput, deps: SessionEndDeps): Promise<HookOutput> {
  try {
    if (input.reason !== 'clear') return OK;
    const sessionId = input.session_id;
    const file = sessionId ? breakpointPath(deps.home, sessionId) : null;
    if (!sessionId || !file) return OK;
    const cwd = input.cwd || process.cwd();
    const { decisions, typed } = parseTranscriptTail(readTranscriptTail(input.transcript_path));
    const { lanes, boardOk } = await boardOrNothing(sessionId, cwd, deps);
    const existing = readExisting(file);
    const facts = {
      sessionId,
      trigger: 'clear',
      now: deps.now(),
      lanes,
      branch: deps.branchOf(cwd),
      decisions,
      typed,
      name: nameFor(sessionId, deps),
      roleLines: seatRoleLines({ boardOk, lanes }, readSeatShortCard(deps.home)),
      ...(input.transcript_path ? { fullListPath: input.transcript_path } : {}),
    };
    // Never replace with less: a clear that found nothing keeps the old file as it is.
    if (!shouldReplace(existing, buildBreakpoint(facts))) return OK;
    writeAtomic(file, buildBreakpoint({ ...facts, carried: carriedDecisionLines(existing) }));
    pruneOld(path.dirname(file), deps.now().getTime());
  } catch {
    /* fail open: a session end never waits on this */
  }
  return OK;
}

async function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf-8');
    process.stdin.on('data', (chunk) => (data += chunk));
    process.stdin.on('end', () => resolve(data));
  });
}

async function main(): Promise<void> {
  let out: HookOutput = OK;
  try {
    const raw = await readStdin();
    const input: SessionEndInput = raw.trim() ? JSON.parse(raw) : {};
    const home = userHome();
    out = await runSessionEndBreakpoint(input, {
      home,
      now: () => new Date(),
      runner: spawnLaneCli(path.join(home, '.claude', 'scripts', 'lane.mjs')),
      branchOf,
    });
  } catch {
    out = OK;
  }
  console.log(JSON.stringify(out));
}

// Run only as the hook entry, so tests can import this module.
if ((process.argv[1] || '').includes('session-end-breakpoint')) {
  main().catch(() => console.log(JSON.stringify(OK)));
}
