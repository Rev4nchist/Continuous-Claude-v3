#!/usr/bin/env node
/**
 * PreCompact dispatcher (card precompact-dispatcher-guard).
 * Design: .claudedocs/compact-investigation/2026-12-01-precompact-dispatcher-design.md.
 *
 * One hook that replaces the four PreCompact registrations (extract, continuity, breakpoint, lane-note). It decides, then:
 *   - a block (exit 2) runs NONE of the four and writes one row to ~/.claude/state/precompact-guard/blocks.jsonl;
 *   - an allow runs each of the four ONCE and prints one JSON line.
 * A blocked auto compact is tried again on every later model turn, so a side effect on a block would repeat every turn.
 *
 * Order of the decision: subagent compact (allow, none of the four); trigger is not auto (allow); the handoff rule may stop
 * (handoff-due-gate.ts); no window known (allow);
 * context size unknown (allow); context at or above 0.85 x the window (allow); a ceiling, time or tokens pass of the handoff
 * rule (allow); every safe signal holds (allow); else block.
 * The window comes from env CLAUDE_CODE_AUTO_COMPACT_WINDOW only: the transcript does not record it. No default.
 * Signals fail closed. The dispatcher, the window and the context size fail open: a fault here must not make compaction impossible.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runPreCompactExtract } from './pre-compact-extract.js';
import { runPreCompactContinuity } from './pre-compact-continuity.js';
import { runPreCompactBreakpoint } from './pre-compact-breakpoint.js';
import { runPreCompactLaneNote, spawnLaneCli, branchOf } from './pre-compact-lane-note.js';
import {
  contextTokensOf,
  landLockLive,
  openBackgroundCountCached,
  pendingTapFor,
  runLockStateFor,
  startWithoutEnd,
} from './shared/precompact-signals.js';
import { handoffClear, handoffGate } from './handoff-due-gate.js';

export type Signal = 'safe' | 'unsafe' | 'unreadable';
export interface Safety {
  landLock: Signal;
  runLock: Signal;
  startWithoutEnd: Signal;
  pendingTap: Signal;
  backgroundAgent: Signal;
}
export interface BlockRow {
  t: string;
  session: string;
  trigger: string | null;
  decision: 'allow' | 'block';
  reasons: string[];
  ctx: number | null;
  window: number | null;
}
export interface DispatchInput {
  trigger?: string;
  session_id?: string;
  transcript_path?: string;
  cwd?: string;
  agent_id?: string;
  agent_type?: string;
  custom_instructions?: string | null;
}
export interface DispatchDeps {
  env: NodeJS.ProcessEnv;
  now: () => number;
  readContextTokens: (transcriptPath?: string) => number | null;
  readSafety: (input: DispatchInput) => Promise<Safety>;
  runHooks: (input: DispatchInput) => Promise<string[]>;
  logRow: (row: BlockRow) => void;
  /** Card compact-auto-handoff: stops the compact until the handoff is written. `after` runs after the four hooks of an allow. */
  handoffGate?: (input: DispatchInput) => Promise<{ stop: boolean; first: boolean; reason?: string; after?: () => void; forget?: () => void }>;
  /** Ends the handoff mark at a compact that is not automatic. */
  handoffClear?: (input: DispatchInput) => void;
}
export interface DispatchResult { exitCode: 0 | 2; stdout: string; stderr: string }

export const CEILING_FRACTION = 0.85;
const STDOUT_MAX = 600;
const BACKGROUND_SCAN_BUDGET_MS = 6000; // well under the hook timeout of the settings (60 s)
const ORDER = ['landLock', 'runLock', 'startWithoutEnd', 'pendingTap', 'backgroundAgent'] as const;

/** The window from env only. Null when it is missing or not a positive number. */
export function windowOf(env: NodeJS.ProcessEnv): number | null {
  const raw = env.CLAUDE_CODE_AUTO_COMPACT_WINDOW;
  if (raw === undefined || raw.trim() === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** One JSON line of at most STDOUT_MAX characters. */
export function allowLine(messages: string[]): string {
  const base = (m: string) => `${JSON.stringify({ continue: true, systemMessage: m })}\n`;
  let msg = messages.filter(Boolean).join(' | ') || '[PreCompact] dispatcher allowed';
  while (msg.length > 0 && base(msg).trim().length > STDOUT_MAX) msg = msg.slice(0, Math.max(0, msg.length - 40));
  return base(msg);
}

export async function runDispatcher(input: DispatchInput, deps: DispatchDeps): Promise<DispatchResult> {
  const session = String(input.session_id || '').slice(0, 8);
  const trigger = typeof input.trigger === 'string' ? input.trigger : null;
  let gateReason: string | undefined;
  const log = (decision: 'allow' | 'block', why: string[], ctx: number | null, win: number | null) => {
    const reasons = gateReason ? [`handoff:${gateReason}`, ...why] : why;
    try { deps.logRow({ t: new Date(deps.now()).toISOString(), session, trigger, decision, reasons, ctx, window: win }); } catch { /* a log fault never changes the decision */ }
  };
  let after: (() => void) | undefined;
  let forget: (() => void) | undefined;
  const allow = async (runFour: boolean): Promise<DispatchResult> => {
    let messages: string[] = [];
    try { forget?.(); } catch { /* the memory ends after 2 hours */ }
    if (runFour) {
      try { messages = await deps.runHooks(input); } catch { /* one hook fault must not stop the compact */ }
      try { after?.(); } catch { /* the handoff texts never change the decision */ }
    }
    return { exitCode: 0, stdout: allowLine(messages), stderr: '' };
  };
  try {
    if (input.agent_id) {
      log('allow', ['subagent'], null, null);
      return await allow(false);
    }
    if (input.trigger !== 'auto') {
      try { deps.handoffClear?.(input); } catch { /* a mark left over expires after an hour */ }
      return await allow(true);
    }

    if (deps.handoffGate) {
      try {
        const g = await deps.handoffGate(input);
        if (g.stop) {
          if (g.first) log('block', ['handoff'], null, null);
          return { exitCode: 2, stdout: '', stderr: '[PreCompact] auto compact waits for the handoff of this session\n' };
        }
        gateReason = g.reason;
        after = g.after;
        forget = g.forget;
      } catch { /* a fault in the handoff rule never blocks */ }
    }

    const win = windowOf(deps.env);
    if (win === null) { log('allow', ['no-window'], null, null); return await allow(true); }
    const ctx = deps.readContextTokens(input.transcript_path);
    if (ctx === null) { log('allow', ['no-context'], null, win); return await allow(true); }
    if (ctx >= CEILING_FRACTION * win) { log('allow', ['ceiling'], ctx, win); return await allow(true); }
    // The handoff rule spent its mark for this pass, or the context is near the model limit: a block now would loop.
    if (gateReason === 'ceiling' || gateReason === 'time' || gateReason === 'tokens') { log('allow', ['handoff-budget'], ctx, win); return await allow(true); }

    const safety = await deps.readSafety(input);
    const unsafe = ORDER.filter((k) => safety[k] !== 'safe');
    if (unsafe.length === 0) { log('allow', ['safe'], ctx, win); return await allow(true); }

    log('block', [...unsafe], ctx, win);
    return {
      exitCode: 2,
      stdout: '',
      stderr: `[PreCompact] auto compact blocked (${unsafe.join(', ')}); it is allowed when the signals clear or at ${Math.round(CEILING_FRACTION * win)} tokens\n`,
    };
  } catch {
    log('allow', ['error'], null, null);
    return await allow(true);
  }
}

// ---------------------------------------------------------------- real reads (main only)

const TAIL_BYTES = 8 * 1024 * 1024;

function readTail(file: string | undefined): string | null {
  if (!file) return null;
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      const len = Math.min(size, TAIL_BYTES);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      return buf.toString('utf-8');
    } finally { fs.closeSync(fd); }
  } catch { return null; }
}

const isMissing = (e: unknown): boolean => (e as NodeJS.ErrnoException)?.code === 'ENOENT';

function realDeps(home: string, env: NodeJS.ProcessEnv): DispatchDeps {
  const laneCli = path.join(home, '.claude', 'scripts', 'lane.mjs');
  const tails = new Map<string, string | null>();
  const tailOf = (file: string | undefined): string | null => {
    if (!file) return null;
    if (!tails.has(file)) tails.set(file, readTail(file));
    return tails.get(file) ?? null;
  };
  const state = (...p: string[]) => path.join(home, '.claude', 'state', ...p);

  const readSafety = async (input: DispatchInput): Promise<Safety> => {
    const sid = String(input.session_id || '');
    const sid8 = sid.slice(0, 8);
    const cwd = input.cwd || process.cwd();
    const nowMs = Date.now();
    const attempt = async (fn: () => boolean | Promise<boolean>): Promise<Signal> => {
      try { return (await fn()) ? 'unsafe' : 'safe'; } catch { return 'unreadable'; }
    };
    const landLock = await attempt(() => {
      const file = env.CCV3_LAND_LOCK || state('land.lock');
      try { return landLockLive(fs.statSync(file).mtimeMs, nowMs); } catch (e) { if (isMissing(e)) return false; throw e; }
    });
    // An unparsable lock file is unreadable, never skipped (runLockStateFor).
    const runLock: Signal = runLockStateFor(env.RUN_LOCK_DIR || state('run-locks'), sid8, nowMs);
    const start = await attempt(async () => {
      const run = await spawnLaneCli(laneCli)(['board', '--json'], { cwd, env: { ...process.env, CLAUDE_CODE_SESSION_ID: sid }, timeoutMs: 4000 });
      if (run.code !== 0) throw new Error('lane board unavailable');
      const verdict = startWithoutEnd(JSON.parse(run.stdout), sid);
      if (verdict === null) throw new Error('lane board has no lanes list'); // unreadable, never safe
      return verdict;
    });
    const tap = await attempt(() => {
      const file = env.CCV3_DECISIONS_FILE || state('ccv3-mods', 'decisions.json');
      let text: string;
      try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if (isMissing(e)) return false; throw e; }
      const offers = (JSON.parse(text) as { offers?: Record<string, unknown> }).offers ?? {};
      return pendingTapFor(Object.values(offers), cwd, nowMs);
    });
    const background = await attempt(() => {
      // The whole transcript, within a time budget: a job started before the last 8 MB still counts (card precompact-guard-tighten, gap 1).
      if (!input.transcript_path) throw new Error('no transcript path');
      // A cache file per session keeps the byte offset, so a blocked retry reads only the new bytes (a 543 MB transcript took 3.6 s without it).
      const cacheFile = sid8 ? state('precompact-guard', `bg-${sid8}.json`) : null;
      const open = openBackgroundCountCached(input.transcript_path, cacheFile, BACKGROUND_SCAN_BUDGET_MS, Date.now, true).count;
      if (open === null) throw new Error('transcript unreadable or the scan ran out of time'); // unreadable, never safe
      return open > 0;
    });
    return { landLock, runLock, startWithoutEnd: start, pendingTap: tap, backgroundAgent: background };
  };

  const runHooks = async (input: DispatchInput): Promise<string[]> => {
    const projectDir = env.CLAUDE_PROJECT_DIR || process.cwd();
    const asHook = { trigger: input.trigger as 'manual' | 'auto', session_id: String(input.session_id || ''), transcript_path: String(input.transcript_path || '') };
    const guard = async (fn: () => string | undefined | Promise<string | undefined>): Promise<string> => {
      try { return (await fn()) ?? ''; } catch { return ''; }
    };
    const msgs = await Promise.all([
      // A distiller child must never extract (recursion sentinel, pre-compact-extract.ts main()).
      guard(() => (env.CCV3_DISTILL_CHILD ? '' : runPreCompactExtract(asHook, projectDir).systemMessage)),
      guard(() => runPreCompactContinuity(asHook, projectDir).systemMessage),
      guard(async () => (await runPreCompactBreakpoint(input as Parameters<typeof runPreCompactBreakpoint>[0], {
        home, now: () => new Date(), runner: spawnLaneCli(laneCli), branchOf,
      })).systemMessage),
      guard(async () => (await runPreCompactLaneNote(input as Parameters<typeof runPreCompactLaneNote>[0], {
        runner: spawnLaneCli(laneCli), now: () => new Date(), laneCli,
        stateFile: path.join(home, '.claude', 'state', 'pre-compact-lane-note.json'),
      })).systemMessage),
    ]);
    return msgs.filter(Boolean);
  };

  const logRow = (row: BlockRow): void => {
    const file = state('precompact-guard', 'blocks.jsonl');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try { if (fs.statSync(file).size > 1024 * 1024) fs.renameSync(file, `${file}.1`); } catch { /* no file yet */ }
    fs.appendFileSync(file, `${JSON.stringify(row)}\n`);
  };

  return {
    env,
    now: () => Date.now(),
    readContextTokens: (file) => {
      const text = tailOf(file);
      return text === null ? null : contextTokensOf(text);
    },
    readSafety,
    runHooks,
    logRow,
    handoffGate: async (input) => handoffGate(input, { home, env, tail: tailOf(input.transcript_path) }),
    handoffClear: (input) => handoffClear(input, home),
  };
}

async function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf-8');
    process.stdin.on('data', (c) => (data += c));
    process.stdin.on('end', () => resolve(data));
  });
}

async function main(): Promise<void> {
  let result: DispatchResult;
  try {
    const raw = await readStdin();
    const input: DispatchInput = raw.trim() ? JSON.parse(raw) : {};
    const home = process.env.CCV3_USER_HOME || os.homedir();
    result = await runDispatcher(input, realDeps(home, process.env));
  } catch {
    // Bad input or a fault before the decision: never block.
    result = { exitCode: 0, stdout: `${JSON.stringify({ continue: true, systemMessage: '[PreCompact] dispatcher error: allowed' })}\n`, stderr: '' };
  }
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  process.exitCode = result.exitCode;
}

// Run only as the hook entry, so tests can import this module.
if ((process.argv[1] || '').includes('pre-compact-dispatcher')) {
  main().catch(() => { process.exitCode = 0; });
}
