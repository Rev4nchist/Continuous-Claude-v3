/**
 * unhobble-w0-agent-hooks (PR-A): the agent spawn hooks.
 *
 * Three ways this can fail, one test each:
 *  1. telemetry-tracker only counts a spawn named `Task`. Claude Code now names the tool `Agent`, so no `agent_spawned`
 *     row was written after 2026-11-24 (eval doc line 141). Failing change: isAgentTool drops one of the two names.
 *  2. navigator-validate and task-router both answer `permissionDecision: 'allow'` on a spawn. That auto-approves a call
 *     the user's own rules would ask about. They stay registered in the template. Failing change: a template that
 *     registers either one again.
 *  3. The probe (.claudedocs/e2e-unhobble-w0-agent-probe/result.md) showed that a hook registered on matcher `Task`
 *     also fires on `Agent` calls. telemetry-tracker must keep a matcher that names `Task`, or a spawn never reaches it.
 *     Failing change: a matcher edit that drops `Task` from the telemetry-tracker group.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import * as path from 'path';

import { isAgentTool } from '../telemetry-tracker.js';

const here = path.dirname(fileURLToPath(import.meta.url));      // .claude/hooks/src/__tests__
const tplPath = path.resolve(here, '../../../settings.json.template');

type Group = { matcher?: string; hooks?: Array<{ args?: string[]; command?: string }> };

function groups(event: 'PreToolUse' | 'PostToolUse'): Group[] {
  const tpl = JSON.parse(readFileSync(tplPath, 'utf8')) as { hooks?: Record<string, Group[]> };
  return tpl.hooks?.[event] ?? [];
}

function namesIn(g: Group): string[] {
  return (g.hooks ?? []).flatMap((h) => [h.command ?? '', ...(h.args ?? [])])
    .map((w) => /([A-Za-z0-9._-]+)\.mjs$/.exec(w.replace(/\\/g, '/'))?.[1])
    .filter((n): n is string => typeof n === 'string');
}

describe('unhobble-w0-agent-hooks', () => {
  it('telemetry-tracker counts a spawn under either tool name', () => {
    expect(isAgentTool('Task')).toBe(true);
    expect(isAgentTool('Agent')).toBe(true);
  });

  it('telemetry-tracker does not count other tools as a spawn', () => {
    for (const other of ['Skill', 'Bash', 'TaskUpdate', 'agent', 'Agents', '', undefined, null, 7]) {
      expect(isAgentTool(other as unknown as string)).toBe(false);
    }
  });

  it('the template registers neither navigator-validate nor task-router (both answer allow on a spawn)', () => {
    const all = groups('PreToolUse').concat(groups('PostToolUse')).flatMap(namesIn);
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
