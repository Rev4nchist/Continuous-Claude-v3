/**
 * Card precompact-dispatcher-guard. Design: .claudedocs/compact-investigation/2026-12-01-precompact-dispatcher-design.md.
 * One PreCompact dispatcher: a block runs none of the four PreCompact hooks (only a block-log row), an allow runs them once.
 * Rows G1 to G8 here use fakes for every read and for the four hooks. G9 (a real payload into the built dist) and G10 (the live run)
 * are in the card evidence, not in this file.
 */
import { describe, it, expect } from 'vitest';
import { runDispatcher, type DispatchDeps, type Safety, type BlockRow } from '../pre-compact-dispatcher.js';

const ALL_SAFE: Safety = { landLock: 'safe', runLock: 'safe', startWithoutEnd: 'safe', pendingTap: 'safe', backgroundAgent: 'safe' };
const ONE_UNSAFE: Safety = { ...ALL_SAFE, runLock: 'unsafe' };
const ALL_UNSAFE: Safety = { landLock: 'unsafe', runLock: 'unsafe', startWithoutEnd: 'unsafe', pendingTap: 'unsafe', backgroundAgent: 'unsafe' };

interface Fakes { deps: DispatchDeps; hookCalls: number; rows: BlockRow[]; }

function fakes(over: Partial<DispatchDeps> & { safety?: Safety | (() => Safety) } = {}): Fakes {
  const f: Fakes = { hookCalls: 0, rows: [], deps: undefined as unknown as DispatchDeps };
  const safety = over.safety ?? ALL_SAFE;
  f.deps = {
    env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '200000' },
    now: () => 1_700_000_000_000,
    readContextTokens: () => 100_000,
    readSafety: async () => (typeof safety === 'function' ? safety() : safety),
    runHooks: async () => { f.hookCalls += 1; return ['[PreCompact:L0] extraction launched', '[PreCompact] breakpoint saved: 2 decision(s), 1 lane(s)']; },
    logRow: (row: BlockRow) => { f.rows.push(row); },
    ...over,
  } as DispatchDeps;
  return f;
}

const auto = { trigger: 'auto', session_id: 'aaaaaaaa-1111-2222-3333-444444444444', transcript_path: 'T', cwd: 'C:/x' };

describe('G1 and G2: a manual or unknown trigger is never blocked', () => {
  it('G1: manual, every signal unsafe: allow, the four run once', async () => {
    const f = fakes({ safety: ALL_UNSAFE });
    const r = await runDispatcher({ ...auto, trigger: 'manual' }, f.deps);
    expect(r.exitCode).toBe(0);
    expect(f.hookCalls).toBe(1);
  });
  it.each([undefined, '', 'recovery', 'weird'])('G2: trigger %j is not auto: allow, the four run once', async (trigger) => {
    const f = fakes({ safety: ALL_UNSAFE });
    const r = await runDispatcher({ ...auto, trigger: trigger as string }, f.deps);
    expect(r.exitCode).toBe(0);
    expect(f.hookCalls).toBe(1);
  });
});

describe('G3 and G7b: the ceiling is 0.85 x the window, and no window means allow', () => {
  it('G3: auto at or above 0.85 x 200000 with every signal unsafe: allow, the four run once, row says ceiling', async () => {
    const f = fakes({ safety: ALL_UNSAFE, readContextTokens: () => 170_000 });
    const r = await runDispatcher(auto, f.deps);
    expect(r.exitCode).toBe(0);
    expect(f.hookCalls).toBe(1);
    expect(f.rows.map((x) => x.decision)).toEqual(['allow']);
    expect(f.rows[0].reasons).toContain('ceiling');
  });
  it('G3b: auto just below the ceiling (169999) with one unsafe signal: block', async () => {
    const f = fakes({ safety: ONE_UNSAFE, readContextTokens: () => 169_999 });
    const r = await runDispatcher(auto, f.deps);
    expect(r.exitCode).toBe(2);
  });
  it('G7b: no window env (no source for W): allow even with every signal unsafe and a large context', async () => {
    const f = fakes({ env: {}, safety: ALL_UNSAFE, readContextTokens: () => 900_000 });
    const r = await runDispatcher(auto, f.deps);
    expect(r.exitCode).toBe(0);
    expect(f.hookCalls).toBe(1);
  });
  it.each(['', 'abc', '0', '-5'])('G7c: window env %j is not a usable number: allow', async (w) => {
    const f = fakes({ env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: w }, safety: ALL_UNSAFE });
    expect((await runDispatcher(auto, f.deps)).exitCode).toBe(0);
  });
});

describe('G4: a subagent compact is allowed and runs none of the four', () => {
  it('payload with agent_id: allow, zero hook calls, one row', async () => {
    const f = fakes({ safety: ALL_UNSAFE });
    const r = await runDispatcher({ ...auto, agent_id: 'a1', agent_type: 'general-purpose' }, f.deps);
    expect(r.exitCode).toBe(0);
    expect(f.hookCalls).toBe(0);
    expect(f.rows).toHaveLength(1);
    expect(f.rows[0].reasons).toContain('subagent');
  });
});

describe('G5 and G6: a block runs none of the four, a later allow runs them once', () => {
  it('G5: auto below the ceiling, one unsafe signal: exit 2, one stderr line, empty stdout, one row, zero hook calls', async () => {
    const f = fakes({ safety: ONE_UNSAFE });
    const r = await runDispatcher(auto, f.deps);
    expect(r.exitCode).toBe(2);
    expect(r.stdout).toBe('');
    expect(r.stderr.trim().split('\n')).toHaveLength(1);
    expect(f.hookCalls).toBe(0);
    expect(f.rows).toHaveLength(1);
    expect(f.rows[0]).toMatchObject({ decision: 'block', reasons: ['runLock'] });
  });
  it('G6: three blocked tries, then the signal clears: the fourth allows, the four ran once in total', async () => {
    let unsafe = true;
    const f = fakes({ safety: () => (unsafe ? ONE_UNSAFE : ALL_SAFE) });
    const codes: number[] = [];
    for (let i = 0; i < 3; i++) codes.push((await runDispatcher(auto, f.deps)).exitCode);
    unsafe = false;
    codes.push((await runDispatcher(auto, f.deps)).exitCode);
    expect(codes).toEqual([2, 2, 2, 0]);
    expect(f.hookCalls).toBe(1);
    expect(f.rows.filter((x) => x.decision === 'block')).toHaveLength(3);
  });
  it('G5b: every unsafe signal is named in the row, in a fixed order', async () => {
    const f = fakes({ safety: ALL_UNSAFE });
    await runDispatcher(auto, f.deps);
    expect(f.rows[0].reasons).toEqual(['landLock', 'runLock', 'startWithoutEnd', 'pendingTap', 'backgroundAgent']);
  });
});

describe('G7: signals fail closed, the dispatcher and the context read fail open', () => {
  it('an unreadable signal blocks', async () => {
    const f = fakes({ safety: { ...ALL_SAFE, pendingTap: 'unreadable' } });
    const r = await runDispatcher(auto, f.deps);
    expect(r.exitCode).toBe(2);
    expect(f.rows[0].reasons).toEqual(['pendingTap']);
  });
  it('the signal read throws: allow, the four run once', async () => {
    const f = fakes({ readSafety: async () => { throw new Error('boom'); } });
    const r = await runDispatcher(auto, f.deps);
    expect(r.exitCode).toBe(0);
    expect(f.hookCalls).toBe(1);
  });
  it('the context size is unreadable (null) with a window set: allow', async () => {
    const f = fakes({ safety: ALL_UNSAFE, readContextTokens: () => null });
    const r = await runDispatcher(auto, f.deps);
    expect(r.exitCode).toBe(0);
    expect(f.hookCalls).toBe(1);
  });
  it('the block log write throws: still blocks, never throws', async () => {
    const f = fakes({ safety: ONE_UNSAFE, logRow: () => { throw new Error('disk full'); } });
    const r = await runDispatcher(auto, f.deps);
    expect(r.exitCode).toBe(2);
  });
  it('the four hooks throw: the dispatcher still allows (exit 0)', async () => {
    const f = fakes({ runHooks: async () => { throw new Error('hook crashed'); } });
    const r = await runDispatcher(auto, f.deps);
    expect(r.exitCode).toBe(0);
  });
});

describe('G8: stdout', () => {
  it('an allow prints one JSON line of at most 600 characters with continue true', async () => {
    const f = fakes({ runHooks: async () => { f.hookCalls += 1; return ['x'.repeat(400), 'y'.repeat(400)]; } });
    const r = await runDispatcher(auto, f.deps);
    expect(r.stdout.endsWith('\n')).toBe(true);
    expect(r.stdout.trim().split('\n')).toHaveLength(1);
    const out = JSON.parse(r.stdout);
    expect(out.continue).toBe(true);
    expect(r.stdout.trim().length).toBeLessThanOrEqual(600);
  });
  it('an allow carries the four messages in the line', async () => {
    const f = fakes();
    const out = JSON.parse((await runDispatcher(auto, f.deps)).stdout);
    expect(out.systemMessage).toContain('extraction launched');
    expect(out.systemMessage).toContain('breakpoint saved');
  });
  it('a block prints nothing on stdout', async () => {
    const f = fakes({ safety: ONE_UNSAFE });
    expect((await runDispatcher(auto, f.deps)).stdout).toBe('');
  });
  it('a block row holds counts and ids only: no transcript text, the session id cut to 8 characters', async () => {
    const f = fakes({ safety: ONE_UNSAFE });
    await runDispatcher({ ...auto, cwd: 'C:/secret/path', transcript_path: 'C:/tx/SECRETFILE.jsonl' }, f.deps);
    const row = f.rows[0];
    expect(row.session).toBe('aaaaaaaa');
    expect(JSON.stringify(row)).not.toContain('secret');
    expect(JSON.stringify(row)).not.toContain('SECRETFILE');
    expect(JSON.stringify(row)).not.toContain('aaaaaaaa-1111');
  });
});
