// Card coord-gate-deadline, PR 1: the default time limit of the PowerShell walker child.
// A walker start that takes 3 to 6 s under load must not turn a valid command into a fail-closed deny (PR 781 CI: "timed out after 3007 ms").
// The child process and the clock are fakes, so the rows run the same on Windows and Linux and need no pwsh. The module under test is imported, never copied.
import { test, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';

const spawnMock = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock('node:child_process', async (importOriginal) => ({ ...((await importOriginal()) as object), spawn: spawnMock.fn }));

import { parseCalls } from '../shared/shell-ast.js';

const EMPTY_WALK = { errors: [], cmds: [], assigns: [], comments: [], kinds: [], quoted: [], bodies: [], substs: [] };

/** A fake walker child that answers a valid, empty read after `ms` of fake time. It never closes before that. */
function walkerAnswering(ms: number): () => unknown {
  return () => {
    const cp = new EventEmitter() as EventEmitter & { stdout: EventEmitter & { setEncoding: () => void }; stdin: EventEmitter & { end: () => void }; kill: () => void };
    cp.stdout = Object.assign(new EventEmitter(), { setEncoding: () => undefined });
    cp.stdin = Object.assign(new EventEmitter(), { end: () => undefined });
    cp.kill = () => undefined;
    setTimeout(() => { cp.stdout.emit('data', JSON.stringify(EMPTY_WALK)); cp.emit('close', 0); }, ms);
    return cp;
  };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); spawnMock.fn.mockReset(); });

test('a walker that answers at 3500 ms is read with the default budget', async () => {
  // Breaks when: the default budget goes back to 3000 ms. The read then gives ok:false 'pwsh timeout' for a walker that was only slow.
  spawnMock.fn.mockImplementation(walkerAnswering(3500));
  const pending = parseCalls('git status', 'pwsh');
  await vi.advanceTimersByTimeAsync(3600);
  const r = await pending;
  expect(r.ok, JSON.stringify(r.errors)).toBe(true);
});

test('a walker that never answers still times out at the default budget (the read fails closed)', async () => {
  // Breaks when: the timer is removed or the budget becomes unbounded. A hung child would then hold the hook until the harness kills it.
  spawnMock.fn.mockImplementation(walkerAnswering(60_000));
  const pending = parseCalls('git status', 'pwsh');
  await vi.advanceTimersByTimeAsync(6500);
  const r = await pending;
  expect(r.ok).toBe(false);
  expect(r.errors[0].msg).toMatch(/pwsh timeout/);
});

test('a budget that the caller passes is kept, not raised to the default', async () => {
  // Breaks when: the default replaces a passed timeoutMs (the coderabbit-guard rows pass 30 s; this row passes a short one).
  spawnMock.fn.mockImplementation(walkerAnswering(3500));
  const pending = parseCalls('git status', 'pwsh', { timeoutMs: 1000 });
  await vi.advanceTimersByTimeAsync(1500);
  const r = await pending;
  expect(r.ok).toBe(false);
  expect(r.errors[0].msg).toMatch(/pwsh timeout/);
});
