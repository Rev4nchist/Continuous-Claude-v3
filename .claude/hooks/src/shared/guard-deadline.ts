/**
 * A deadline for the whole run of a guard (card deny-guard-deadline).
 *
 * Claude Code cancels a PreToolUse hook at its registered limit and then RUNS the call, so a guard must answer before
 * that. All times count from process start (process.uptime), as package-install-guard does.
 *
 * A timer cannot fire while synchronous code runs. So there are two shapes:
 *   decideInTime  synchronous work runs under a vm timeout, which can stop it.
 *   armDeadline   a timer for work that waits (the database). It cannot stop a synchronous call.
 * A child process is not stopped by either: give each spawn `timeout: leftMs(guard)` at most.
 *
 * Known limit: a guard that reads stdin with readFileSync(0) has no deadline while stdin stalls.
 */
import { writeSync } from 'fs';
import { Script } from 'vm';
import { logGuardDecision } from './guard-log.js';
import { overrideLocked } from './unattended.js';

/** Each value is below the registered limit of its guard in settings.json.template (guard-deadline.test.ts checks it). */
export const GUARD_DEADLINE_MS = {
  'destructive-command-guard': 45_000,
  'pre-pr-gate': 12_000,
  'file-claims': 7_000,
  'commit-preflight': 3_500,
  'dc-config-guard': 3_500,
  'explore-to-scout': 3_500,
  'no-haiku-enforcer': 3_500,
  'plan-mode-approval-gate': 3_500,
  'rule-router': 3_500,
  'scan-scope-guard': 3_500,
} as const;

export type DeadlineGuard = keyof typeof GUARD_DEADLINE_MS;

interface LateInput {
  session_id?: string;
  tool_name?: string;
  tool?: string;
  agent_id?: string;
  permission_mode?: string;
}

/** Whole milliseconds left before the deadline, never below 0. */
export function leftMs(guard: DeadlineGuard): number {
  return Math.max(0, Math.floor(GUARD_DEADLINE_MS[guard] - process.uptime() * 1000));
}

export function lateReason(guard: DeadlineGuard, decision: 'ask' | 'deny' = 'deny'): string {
  const lead = decision === 'deny' ? 'BLOCKED' : 'CHECK NOT FINISHED';
  return `${lead} (${guard}): the check did not finish inside its time limit of ${GUARD_DEADLINE_MS[guard] / 1000} s, so this call is not cleared. A busy machine can cause it. Run it again.`;
}

/**
 * Print the late answer and end the process. It asks when a person can answer and denies when none can, unless the
 * caller fixes the decision. The answer goes out before the log row, and no command text is read or logged.
 */
export function answerLate(guard: DeadlineGuard, input: LateInput | null, decision?: 'ask' | 'deny'): never {
  const chosen = decision ?? (overrideLocked(input ?? {}) ? 'deny' : 'ask');
  writeSync(1, `${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: chosen, permissionDecisionReason: lateReason(guard, chosen) } })}\n`);
  logGuardDecision(guard, { session_id: input?.session_id, tool_name: input?.tool_name, tool: input?.tool, agent_id: input?.agent_id }, chosen, 'time limit');
  process.exit(0);
}

const SLOT = '__ccv3GuardRun';
let script: Script | undefined;

/** The value of `work`, or null when the vm stopped it after `ms`. Errors of `work` pass on. */
export function checkInTime<T>(ms: number, work: () => T): { value: T } | null {
  const slots = globalThis as unknown as Record<string, (() => unknown) | undefined>;
  const before = slots[SLOT];
  let out: { value: T } | null = null;
  slots[SLOT] = () => { out = { value: work() }; };
  script ??= new Script(`globalThis.${SLOT}()`);
  try {
    script.runInThisContext({ timeout: Math.max(1, Math.floor(ms)) });
  } catch (err) {
    if ((err as { code?: string } | null)?.code !== 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw err;
  } finally {
    slots[SLOT] = before;
  }
  return out;
}

/**
 * Run synchronous `work` with the time that is left. `late` runs when no time is left at the start, or the vm stops the
 * work before it printed. A stop is not a JS exception inside `work`, so a fail-open catch there cannot swallow it, and
 * no `finally` there runs. Lines that `work` prints are held and written when it ends, so a verdict it already reached
 * goes out and no late answer follows it.
 */
export function decideInTime(guard: DeadlineGuard, work: () => void, late: () => void): void {
  const ms = leftMs(guard);
  if (ms < 1) return late();
  const real = console.log;
  const held: unknown[][] = [];
  console.log = (...args: unknown[]) => { held.push(args); };
  let done: { value: void } | null = null;
  try {
    done = checkInTime(ms, work);
  } finally {
    // A normal end, a stop, or an error of `work`: the held lines go out first.
    console.log = real;
    for (const args of held) real(...args);
  }
  if (!done && held.length === 0) late();
}

/**
 * A timer for work that waits. The first printed line disarms it, and so does the returned function: call it when the
 * verdict is known and only its text is still to come.
 */
export function armDeadline(guard: DeadlineGuard, late: () => void): () => void {
  const real = console.log;
  const timer = setTimeout(() => { console.log = real; late(); }, leftMs(guard));
  const disarm = () => clearTimeout(timer);
  console.log = (...args: unknown[]) => {
    disarm();
    real(...args);
  };
  return disarm;
}
