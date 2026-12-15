/**
 * guard-log: a guard decision row carries the tool_use_id of the call it judged (card tap-spend-after-create, seat ruling 12-15 17:37).
 * pre-pr-gate reads the row to tell a refused create (no PostToolUse ever fires) from one that is still running.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { logGuardDecision } from '../shared/guard-log.js';

describe('guard-log tool_use_id', () => {
  it('G1: the row carries tool_use_id; a call with none writes no field', () => {
    // Breaks when: the row drops the id (pre-pr-gate could never void a reservation after a refused create).
    const dir = mkdtempSync(join(tmpdir(), 'guard-log-tui-'));
    try {
      const log = join(dir, 'g.jsonl');
      const env = { CCV3_GUARD_DECISIONS_LOG: log } as NodeJS.ProcessEnv;
      logGuardDecision('decision-gate', { tool_name: 'Bash', session_id: 's', tool_use_id: 'toolu_abc', tool_input: { command: 'gh pr create' } } as never, 'deny', 'open-pr-no-tap', { env });
      logGuardDecision('decision-gate', { tool_name: 'Bash', session_id: 's', tool_input: { command: 'ls' } } as never, 'deny', 'x', { env });
      const rows = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
      expect(rows[0].tool_use_id).toBe('toolu_abc');
      expect('tool_use_id' in rows[1]).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
