/**
 * lane-context must not wait for the socket close after the watermark write.
 *
 * The watermark INSERT marks the events read. If `await client.end()` then runs before
 * the return value resolves, a slow close can cross the prompt-submit deadline. The
 * job is recorded as a timeout, its output is dropped, and the messages are already
 * marked read: lost with no trace.
 *
 * pg is mocked here because the real Client has no seam for a slow end().
 * [Source change that turns this red: `void client.end()` back to `await client.end()`.]
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({
  queries: [] as string[],
  endCalled: false,
  connectDelayMs: 0,
}));

vi.mock('pg', () => {
  class Client {
    on(): this { return this; }
    async connect(): Promise<void> {
      if (fake.connectDelayMs > 0) await new Promise((res) => setTimeout(res, fake.connectDelayMs));
    }
    async query(sql: string): Promise<{ rows: unknown[] }> {
      fake.queries.push(sql);
      if (/FROM agentic_os\.lane_event/.test(sql)) {
        return { rows: [{ id: 7, occurred_at: 'now', lane_id: null, kind: 'say', session_id: 'peer-session', to_session_id: 'me-session', body: 'DM-BODY' }] };
      }
      return { rows: [] };
    }
    end(): Promise<void> {
      fake.endCalled = true;
      return new Promise(() => { /* the socket close never finishes */ });
    }
  }
  return { Client, default: { Client } };
});

import { runLaneContext } from '../lane-context.js';
import { runPromptSubmit } from '../prompt-submit.js';

const PAYLOAD = JSON.stringify({ session_id: 'me-session', hook_event_name: 'UserPromptSubmit', prompt: 'hello there friend' });

// The limit (40 s) is above the 25 s backstop below, so a run that waits for end() prints STUCK and does not end as a plain time-out (the default is 5 s).
describe('lane-context: a slow client.end() after the watermark write', { timeout: 40_000 }, () => {
  const saved = process.env.CONTINUOUS_CLAUDE_DB_URL;
  const savedEnv = { reg: process.env.LANE_REGISTRY_PATH, cache: process.env.LANE_BOARD_CACHE, ep: process.env.CLAUDE_CODE_ENTRYPOINT };
  let dir = '';
  beforeEach(() => {
    // Hermetic board: a registry whose root covers the test cwd, no session cache.
    dir = mkdtempSync(join(tmpdir(), 'lc-end-'));
    writeFileSync(join(dir, 'registry.json'), JSON.stringify({ projects: [{ name: 'CCv3', key: 'continuous-claude', path: process.cwd(), status: 'active' }] }));
    process.env.LANE_REGISTRY_PATH = join(dir, 'registry.json');
    process.env.LANE_BOARD_CACHE = '0';
    delete process.env.CLAUDE_CODE_ENTRYPOINT;
    fake.queries.length = 0;
    fake.endCalled = false;
    fake.connectDelayMs = 0;
    process.env.CONTINUOUS_CLAUDE_DB_URL = 'postgres://fake@localhost:1/fake';
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.CONTINUOUS_CLAUDE_DB_URL; else process.env.CONTINUOUS_CLAUDE_DB_URL = saved;
    if (savedEnv.reg === undefined) delete process.env.LANE_REGISTRY_PATH; else process.env.LANE_REGISTRY_PATH = savedEnv.reg;
    if (savedEnv.cache === undefined) delete process.env.LANE_BOARD_CACHE; else process.env.LANE_BOARD_CACHE = savedEnv.cache;
    if (savedEnv.ep === undefined) delete process.env.CLAUDE_CODE_ENTRYPOINT; else process.env.CLAUDE_CODE_ENTRYPOINT = savedEnv.ep;
    rmSync(dir, { recursive: true, force: true });
  });

  // Card tests-flaky-under-load-1115. The old row raced runLaneContext against a 1000 ms timer: a loaded machine made the work before
  // end() slower than that and the row read it as "waited for end()". These rows judge the ORDER: the output settles although the fake
  // end() promise never does. The timer is only a backstop, so that code that really waits for end() fails and does not hang.
  const BACKSTOP_MS = 25_000;
  async function settleOrBackstop(p: Promise<unknown>): Promise<unknown> {
    let t: ReturnType<typeof setTimeout> | undefined;
    const stuck = new Promise((res) => { t = setTimeout(() => res('STUCK'), BACKSTOP_MS); t.unref?.(); });
    try { return await Promise.race([p, stuck]); } finally { clearTimeout(t); }
  }
  /** The output returns while end() is pending: end() was called, and the returned value still came back. */
  function expectOutputBeforeEndSettles(result: unknown): void {
    expect(result, 'runLaneContext waited for client.end()').not.toBe('STUCK');
    expect(JSON.stringify(result)).toContain('DM-BODY');
    expect(fake.queries.some((q) => /INSERT INTO agentic_os\.lane_watermark/.test(q)), 'watermark was written').toBe(true);
    expect(fake.endCalled, 'end() was still called').toBe(true);
  }

  // The hook age is an input (RunOpts.uptime, the hook's own test seam): a fresh process, whatever the module imports cost on this machine.
  const FRESH = { uptime: () => 0 };

  it('returns the output without waiting for end()', async () => {
    expectOutputBeforeEndSettles(await settleOrBackstop(runLaneContext(PAYLOAD, FRESH)));
  });

  // Red before the change: the old 1000 ms bar read this slow connect (1200 ms, a loaded machine) as a wait for end().
  it('a slow connect (1200 ms, a loaded machine) is not read as a wait for end()', async () => {
    fake.connectDelayMs = 1200;
    expectOutputBeforeEndSettles(await settleOrBackstop(runLaneContext(PAYLOAD, FRESH)));
  });

  // Card lane-context-end-clock. The hook writes no watermark once process.uptime() is over 3 s (UPTIME_LIMIT_S, rule C10). In a vitest
  // worker the uptime includes the module imports, so a loaded machine pushes it over 3 s (flake: 3 of 3 under load, 12-02). A process
  // age of 10 s stands for that load, without any real wait.
  it('1b. a loaded worker (process age 10 s) still returns the output without waiting for end()', async () => {
    const age = vi.spyOn(process, 'uptime').mockReturnValue(10);
    try {
      expectOutputBeforeEndSettles(await settleOrBackstop(runLaneContext(PAYLOAD, FRESH)));
    } finally { age.mockRestore(); }
  });
  it('2b. a loaded worker (process age 10 s) and a slow connect still return the output without waiting for end()', async () => {
    const age = vi.spyOn(process, 'uptime').mockReturnValue(10);
    try {
      fake.connectDelayMs = 1200;
      expectOutputBeforeEndSettles(await settleOrBackstop(runLaneContext(PAYLOAD, FRESH)));
    } finally { age.mockRestore(); }
  });

  // The deadline is an input of the code under test (runPromptSubmit), so a time limit stays here. 4000 ms (was 600) lets a loaded
  // machine finish the work before it; a run that waits for end() still reaches the deadline and reads status timeout.
  // Card lane-context-end-clock: the deadline timer is on a test clock. Only setTimeout and clearTimeout are faked. The test waits (real
  // setImmediate turns, bounded by wall time) until the watermark is written and the job has had time to return, and only then moves the
  // clock past the deadline. Code that waits for end() has no result at that point and reads timeout, whatever the load.
  it('prompt-submit keeps the output: status ok, not timeout, when the deadline falls after the watermark write', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const run = runPromptSubmit(PAYLOAD, [{ name: 'lane-context', run: (raw: string) => runLaneContext(raw, FRESH) }], 4000);
      const turn = () => new Promise<void>((res) => setImmediate(res));
      const guardEnd = Date.now() + 20_000;
      while (!fake.queries.some((q) => /INSERT INTO agentic_os\.lane_watermark/.test(q)) && Date.now() < guardEnd) await turn();
      expect(fake.queries.some((q) => /INSERT INTO agentic_os\.lane_watermark/.test(q)), 'watermark was written').toBe(true);
      for (let i = 0; i < 20; i++) await turn();
      await vi.advanceTimersByTimeAsync(4000);
      const { output, report } = await run;
      expect(report[0].status).toBe('ok');
      expect(JSON.stringify(output)).toContain('DM-BODY');
    } finally { vi.useRealTimers(); }
  });
});
