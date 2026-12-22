/**
 * unhobble-w0-agent-hooks (PR-A): the agent spawn hooks.
 *
 * Three ways this can fail, one test each:
 *  1. telemetry-tracker only counts a spawn named `Task`. Claude Code now names the tool `Agent`, so no `agent_spawned`
 *     row was written after 2026-11-24 (eval doc line 141). Failing change: isAgentTool drops one of the two names.
 *  2. navigator-validate and task-router both answer `permissionDecision: 'allow'` on a spawn. That auto-approves a call
 *     the user's own rules would ask about. The template registers neither, under any event and in any letter case.
 *     Failing change: a template that registers either one again.
 *  3. The probe (.claudedocs/e2e-unhobble-w0-agent-probe/result.md) showed that a hook registered on matcher `Task`
 *     also fires on `Agent` calls. telemetry-tracker must keep a matcher that names `Task`, or a spawn never reaches it.
 *     Failing change: a matcher edit that drops `Task` from the telemetry-tracker group.
 *  4. The built dist must count an `Agent` spawn. A built payload goes on stdin (HOME points at a temp folder) and an
 *     `agent_spawned` row must appear. Failing change: a revert of the isAgentTool call in telemetry-tracker.
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { fileURLToPath } from 'url';
import * as path from 'path';

import { isAgentTool } from '../telemetry-tracker.js';

const here = path.dirname(fileURLToPath(import.meta.url));      // .claude/hooks/src/__tests__
const tplPath = path.resolve(here, '../../../settings.json.template');
const distPath = path.resolve(here, '../../dist/telemetry-tracker.mjs');

type Group = { matcher?: string; hooks?: Array<{ args?: string[]; command?: string }> };

function groups(event: 'PreToolUse' | 'PostToolUse'): Group[] {
  const tpl = JSON.parse(readFileSync(tplPath, 'utf8')) as { hooks?: Record<string, Group[]> };
  return tpl.hooks?.[event] ?? [];
}

// Every hook file name in a group, lower case, from any word of a command or an args entry (the retired check reads it the same way).
function namesIn(g: Group): string[] {
  return (g.hooks ?? []).flatMap((h) => [h.command ?? '', ...(h.args ?? [])])
    .flatMap((text) => text.split(/[\s"'\\/]+/))
    .filter((w) => w.toLowerCase().endsWith('.mjs'))
    .map((w) => w.slice(0, -4).toLowerCase());
}

function everyGroup(): Group[] {
  const tpl = JSON.parse(readFileSync(tplPath, 'utf8')) as { hooks?: Record<string, Group[]> };
  return Object.values(tpl.hooks ?? {}).flat();
}

// Run the built hook on one PostToolUse payload. HOME and USERPROFILE point at a temp folder, so nothing reaches the real ~/.claude.
function builtSpawnRows(toolName: string): number {
  const home = mkdtempSync(path.join(tmpdir(), 'ah-reg-'));
  try {
    const input = { session_id: `reg-${toolName.toLowerCase()}`, hook_event_name: 'PostToolUse', tool_name: toolName,
      tool_input: { subagent_type: 'scout', description: 'probe', prompt: 'x' }, tool_response: { ok: true }, cwd: home };
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home };
    delete env.VITEST;
    const r = spawnSync(process.execPath, [distPath], { input: JSON.stringify(input), env, encoding: 'utf8', timeout: 30_000 });
    expect(r.status).toBe(0);
    const files: string[] = [];
    const walk = (d: string): void => { for (const e of readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else files.push(f); } };
    walk(home);
    return files.filter((f) => /telemetry.*\.jsonl$/.test(f))
      .flatMap((f) => readFileSync(f, 'utf8').split('\n').filter(Boolean))
      .filter((l) => { try { return (JSON.parse(l) as { type?: string }).type === 'agent_spawned'; } catch { return false; } }).length;
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

describe('unhobble-w0-agent-hooks', () => {
  it('telemetry-tracker counts a spawn under either tool name', () => {
    expect(isAgentTool('Task')).toBe(true);
    expect(isAgentTool('Agent')).toBe(true);
  });

  it('the built telemetry-tracker writes an agent_spawned row for an Agent spawn and for a Task spawn, none for Skill or Bash', () => {
    expect(builtSpawnRows('Agent')).toBe(1);
    expect(builtSpawnRows('Task')).toBe(1);
    expect(builtSpawnRows('Skill')).toBe(0);
    expect(builtSpawnRows('Bash')).toBe(0);
  });

  it('telemetry-tracker does not count other tools as a spawn', () => {
    for (const other of ['Skill', 'Bash', 'TaskUpdate', 'agent', 'Agents', '', undefined, null, 7]) {
      expect(isAgentTool(other as unknown as string)).toBe(false);
    }
  });

  it('the template registers neither navigator-validate nor task-router (both answer allow on a spawn)', () => {
    const all = everyGroup().flatMap(namesIn);
    expect(all.length).toBeGreaterThan(20); // a vacuous read (no names found) must not pass
    expect(all).not.toContain('navigator-validate');
    expect(all).not.toContain('task-router');
  });

  it('telemetry-tracker keeps a matcher that names Task, so Agent calls reach it', () => {
    const own = groups('PostToolUse').filter((g) => namesIn(g).includes('telemetry-tracker'));
    expect(own.length).toBeGreaterThan(0);
    for (const g of own) expect((g.matcher ?? '').split('|')).toContain('Task');
  });
});
