/**
 * Card guard-classifier-deadline, aegis finding 1: the 5 s hook limit is per process, but a desktop-commander command is read in
 * two dialects, then with its quotes kept. The guard wraps its whole read in ONE deadline. Each fake dialect read below costs a fixed
 * 250 ms (a busy wait, so no machine speed changes the sum): two of them pass a 400 ms deadline only when the deadline is shared.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const busy = (ms: number): void => { for (const end = performance.now() + ms; performance.now() < end;); };

vi.mock('../shared/destructive-classifier.js', async (importActual) => {
  const actual = (await importActual()) as typeof import('../shared/destructive-classifier.js');
  return { ...actual, classifyDestructive: () => { busy(250); return null; } };
});

import { DEADLINE_PATTERN, setClassifierDeadline } from '../shared/destructive-classifier.js';
import { decide } from '../destructive-command-guard.js';

const DC = 'mcp__plugin_desktop-commander_desktop-commander__start_process';
const LONG = `: ${'x'.repeat(12_000)}`;
const DEFAULT_MS = setClassifierDeadline(3_000);
afterEach(() => { setClassifierDeadline(DEFAULT_MS); });

describe('DS: one deadline covers every dialect of one decision', () => {
  it('DS: two 250 ms dialect reads stop at a 400 ms deadline and ask', () => {
    setClassifierDeadline(400);
    expect(decide(LONG, { tool_name: DC, permission_mode: 'default', session_id: 'x' }, {})).toMatchObject({ decision: 'ask', pattern: DEADLINE_PATTERN });
  });

  it('DS: the same two reads end in time at a 3 s deadline and allow', () => {
    expect(decide(LONG, { tool_name: DC, permission_mode: 'default', session_id: 'x' }, {})).toEqual({ decision: 'allow' });
  });

  it('DS: a Bash command makes one read, so the same 250 ms read ends in time at the 400 ms deadline', () => {
    setClassifierDeadline(400);
    expect(decide(LONG, { tool_name: 'Bash', permission_mode: 'default', session_id: 'x' }, {})).toEqual({ decision: 'allow' });
  });
});
