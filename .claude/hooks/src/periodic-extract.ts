/**
 * Periodic Mid-Session Memory Extraction Hook (PostToolUse)
 *
 * Runs on every tool use. Increments a session-specific counter and triggers
 * a lightweight memory extraction every INTERVAL (50) tool uses.
 *
 * This supplements pre-compact extraction (which only fires on context
 * compression) with periodic extraction during long sessions.
 *
 * State file: $TEMP/claude-periodic-extract-{sessionId}.json
 *
 * Card compact-auto-handoff: after the dispatcher stopped an automatic compact, the next call of the main session
 * returns the handoff notice instead, and that call is not counted.
 *
 * On checkpoint (every 50th call):
 *   - Returns a small system message noting the checkpoint
 *
 * All other calls:
 *   - Returns empty {} (no-op)
 *
 * STORAGE REMOVED (2026-07-24, proposal 07-09 R1): this hook used to spawn
 * `store_learning.py --type OPEN_THREAD --confidence low` with a synthetic
 * "Mid-session checkpoint at N tool uses" string every 50 tool uses. Those
 * rows are exactly what CCv3's own curation rubric scores as ARCHIVE-worthy
 * noise — ingestion-time filtering is the highest-leverage noise defense, so
 * the write is gone. The counter/state machinery and the checkpoint system
 * message are retained. buildLearningContent stays exported for tests only.
 */

import { readFileSync, writeFileSync } from 'fs';
import { homedir, tmpdir } from 'os';
import { join } from 'path';

import { isEngineHost } from './shared/engine-host.js';
import { takeNotice } from './shared/handoff-due.js';
import { touchSessionActivity } from './shared/session-touch.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const INTERVAL = 50;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface PeriodicState {
  count: number;
  lastExtract: number;
  tools: string[];
}

// ---------------------------------------------------------------------------
// State management
// ---------------------------------------------------------------------------

/**
 * Load state from disk. Returns default state if file is missing or corrupt.
 */
export function loadState(stateFile: string): PeriodicState {
  const defaults: PeriodicState = { count: 0, lastExtract: 0, tools: [] };
  try {
    const raw = readFileSync(stateFile, 'utf-8');
    if (!raw.trim()) return defaults;
    const parsed = JSON.parse(raw);
    return {
      count: typeof parsed.count === 'number' ? parsed.count : 0,
      lastExtract: typeof parsed.lastExtract === 'number' ? parsed.lastExtract : 0,
      tools: Array.isArray(parsed.tools) ? parsed.tools : [],
    };
  } catch {
    return defaults;
  }
}

/**
 * Save state to disk. Fails silently (fail-open design).
 */
export function saveState(stateFile: string, state: PeriodicState): void {
  try {
    writeFileSync(stateFile, JSON.stringify(state));
  } catch {
    // Fail open -- don't block tool responses
  }
}

// ---------------------------------------------------------------------------
// Tool tracking
// ---------------------------------------------------------------------------

/**
 * Track a tool use: increment counter, append tool name, bound array.
 * Returns a NEW state object (does not mutate input).
 */
export function trackTool(state: PeriodicState, toolName: string, interval: number): PeriodicState {
  const tools = [...state.tools, toolName];
  return {
    count: state.count + 1,
    lastExtract: state.lastExtract,
    tools: tools.length > interval ? tools.slice(-interval) : tools,
  };
}

/**
 * Returns true if extraction should trigger (count is a nonzero multiple of interval).
 */
export function shouldExtract(state: PeriodicState, interval: number): boolean {
  return state.count > 0 && state.count % interval === 0;
}

// ---------------------------------------------------------------------------
// Summary & content builders
// ---------------------------------------------------------------------------

/**
 * Build a human-readable summary of tool usage from the tools array.
 * Returns the top 5 tools by frequency, e.g. "Bash(3), Read(2), Glob(1)".
 */
export function buildSummary(tools: string[]): string {
  if (tools.length === 0) return '';

  const counts: Record<string, number> = {};
  for (const t of tools) {
    counts[t] = (counts[t] || 0) + 1;
  }

  return Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([name, count]) => `${name}(${count})`)
    .join(', ');
}

/**
 * Build the content string for store_learning.py.
 */
export function buildLearningContent(state: PeriodicState, sessionId: string): string {
  const summary = buildSummary(state.tools);
  const activity = summary ? ` Recent activity: ${summary}.` : '';
  return `Mid-session checkpoint at ${state.count} tool uses.${activity} Session ${sessionId}.`;
}

/**
 * Build the JSON output for stdout.
 *
 * @param state - Current state
 * @param extracted - Whether extraction was triggered this call
 */
export function buildOutput(state: PeriodicState, extracted: boolean): Record<string, unknown> {
  if (!extracted) return {};
  return {
    values: {
      system: `Periodic extraction checkpoint: ${state.count} tool uses this session.`,
    },
  };
}

// ---------------------------------------------------------------------------
// Main entrypoint (stdin-driven)
// ---------------------------------------------------------------------------

async function main() {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;

  let data: { session_id?: string; tool_name?: string; hook_event_name?: string; agent_id?: string };
  try {
    data = JSON.parse(input);
  } catch {
    console.log(JSON.stringify({}));
    return;
  }

  // Under cursor-agent (the review engine): no output, no DB touch, no state read or write.
  // values.system could void the engine run, and the Cursor session id would land in the DB.
  if (isEngineHost(data)) {
    console.log(JSON.stringify({}));
    return;
  }

  // Card compact-auto-handoff: after the dispatcher stopped an automatic compact, the model is told once to write the
  // handoff. It comes first and returns at once: takeNotice marks the notice as given, and this hook has 2 seconds.
  if (!data.agent_id) {
    let notice: string | null = null;
    try { notice = takeNotice(process.env.CCV3_USER_HOME || homedir(), data.session_id || ''); } catch { /* no notice */ }
    if (notice) {
      console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: notice } }));
      return;
    }
  }

  const rawSessionId = data.session_id || 'unknown';
  const sessionId = rawSessionId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const toolName = data.tool_name || '';

  // Liveness stamp. This hook is registered on PostToolUse with an EMPTY matcher,
  // making it the only node hook that already spawns on every single tool call —
  // so it is the one place a per-tool-call DB touch costs zero additional process
  // spawns, which matters on this machine. It is deliberately BEFORE the
  // shouldExtract early-return below: that return fires on 49 of every 50 calls,
  // and liveness that only updates every 50th tool call would reproduce the
  // sparse-signal bug this is fixing.
  //
  // Awaited, not fire-and-forget: this process exits immediately after the
  // console.log below, so a detached promise would be abandoned unresolved.
  // touchSessionActivity throttles itself to one write per 30s and never
  // rejects, so the cost here is bounded and cannot break the extraction path.
  await touchSessionActivity(rawSessionId);

  // State file for this session
  const stateFile = join(tmpdir(), `claude-periodic-extract-${sessionId}.json`);

  // Load, track, check
  let state = loadState(stateFile);
  state = trackTool(state, toolName, INTERVAL);

  if (!shouldExtract(state, INTERVAL)) {
    saveState(stateFile, state);
    console.log(JSON.stringify({}));
    return;
  }

  // Checkpoint reached. NO storage write (07-09 R1, see header) — just stamp
  // the checkpoint and emit the system message.
  state.lastExtract = Date.now();
  saveState(stateFile, state);

  console.log(JSON.stringify(buildOutput(state, true)));
}

if (!process.env.VITEST) {
  main().catch(() => {
    console.log(JSON.stringify({}));
  });
}
