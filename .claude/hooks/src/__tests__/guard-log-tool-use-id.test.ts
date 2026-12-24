/**
 * guard-log: a guard decision row carries the tool_use_id of the call it judged (card tap-spend-after-create, seat ruling 12-15 17:37).
 * pre-pr-gate reads the row to tell a refused create (no PostToolUse ever fires) from one that is still running.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { appendFileSync } from 'node:fs';
import { guardDeniedFor, logGuardDecision } from '../shared/guard-log.js';

describe('guardDeniedFor: the reader of those rows (critic M8)', () => {
  const rowOf = (over: Record<string, unknown>): string => `${JSON.stringify({ ts: 't', hook: 'decision-gate', tool: 'Bash', decision: 'deny', reason: 'x', session_id: 's', ...over })}\n`;
  const withLog = (fn: (env: NodeJS.ProcessEnv, log: string) => void): void => {
    const dir = mkdtempSync(join(tmpdir(), 'guard-denied-'));
    try { const log = join(dir, 'g.jsonl'); fn({ CCV3_GUARD_DECISIONS_LOG: log } as NodeJS.ProcessEnv, log); } finally { rmSync(dir, { recursive: true, force: true }); }
  };

  it('G2: true only for a deny row of that id; a warn row, another id, a row with no id and a missing file are false', () => {
    // Breaks when: the reader matches any row that holds the id, ignores the decision, or throws on a missing file.
    withLog((env, log) => {
      expect(guardDeniedFor('toolu_a', env)).toBe(false);
      appendFileSync(log, rowOf({ tool_use_id: 'toolu_a', decision: 'warn' }) + rowOf({ tool_use_id: 'toolu_b' }) + rowOf({}) + 'not json toolu_a\n');
      expect(guardDeniedFor('toolu_a', env)).toBe(false);
      appendFileSync(log, rowOf({ tool_use_id: 'toolu_a' }));
      expect(guardDeniedFor('toolu_a', env)).toBe(true);
      expect(guardDeniedFor('', env)).toBe(false);
    });
  });

  it('G3: a deny row older than the 256 KB tail is not seen', () => {
    // Breaks when: the reader loads the whole file (a log of hundreds of MB would stall the hook).
    withLog((env, log) => {
      appendFileSync(log, rowOf({ tool_use_id: 'toolu_old' }) + `${'x'.repeat(300_000)}\n`);
      expect(guardDeniedFor('toolu_old', env)).toBe(false);
    });
  });
});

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
