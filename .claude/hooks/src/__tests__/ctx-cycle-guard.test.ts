/**
 * RED rows for card ctx-auto-cycle (plan v2: .claudedocs/e2e-ctx-auto-cycle/08-plan-v2.md).
 * G1-G6 the guard CLI's decision (src/ctx-cycle-guard.ts): it fails closed.
 * The old Stop-gate ask (handoff-ask-run.ts) is gone (Dave, 12-12): the mod's question is the only Ctx handoff ask.
 * Every row fails on main: the guard module does not exist.
 */
import { describe, expect, it } from 'vitest';
import { evaluateGuard, type GuardDeps } from '../ctx-cycle-guard.js';

const SID = '45a61c13-7739-4f3e-b80f-55c082105b49';
const NOW = 1_800_000_000_000;

const clear = (over: Partial<GuardDeps> = {}): GuardDeps => ({
  runLockState: () => 'safe',
  landLock: () => 'none',
  publishLock: () => 'none',
  offers: () => 'none',
  startWithoutEnd: () => false,
  ...over,
});
const run = (d: GuardDeps) => evaluateGuard(d, { sessionId: SID, cwd: 'C:/x' }, NOW);

describe('evaluateGuard (G1 to G6: fail closed)', () => {
  it('all clear is not deferred', async () => {
    expect(await run(clear())).toEqual({ deferred: false, reasons: [] });
  });
  it('G1 an unreadable run lock is deferred (realDeps().deferred treats it as clear)', async () => {
    const r = await run(clear({ runLockState: () => 'unreadable' }));
    expect(r.deferred).toBe(true);
    expect(r.reasons.join(' ')).toMatch(/run-lock/);
  });
  it('G1b an unsafe run lock is deferred', async () => {
    expect((await run(clear({ runLockState: () => 'unsafe' }))).deferred).toBe(true);
  });
  it('G2 a live land lock and an unreadable land lock are deferred', async () => {
    expect((await run(clear({ landLock: () => 'live' }))).deferred).toBe(true);
    expect((await run(clear({ landLock: () => 'error' }))).deferred).toBe(true);
  });
  it('G3 a live publish lock and an unreadable publish lock are deferred', async () => {
    expect((await run(clear({ publishLock: () => 'live' }))).deferred).toBe(true);
    expect((await run(clear({ publishLock: () => 'error' }))).deferred).toBe(true);
  });
  it('G4 a pending ship-ask offer and an unreadable offers file are deferred', async () => {
    expect((await run(clear({ offers: () => 'pending' }))).deferred).toBe(true);
    expect((await run(clear({ offers: () => 'error' }))).deferred).toBe(true);
  });
  it('G5 a start with no end is deferred, and so is an unknown (null) answer', async () => {
    expect((await run(clear({ startWithoutEnd: () => true }))).deferred).toBe(true);
    expect((await run(clear({ startWithoutEnd: () => null }))).deferred).toBe(true);
  });
  it('G6 any thrown dependency gives deferred with the guard-error reason', async () => {
    const r = await run(clear({ offers: () => { throw new Error('boom'); } }));
    expect(r).toEqual({ deferred: true, reasons: ['guard-error'] });
    const r2 = await run(clear({ startWithoutEnd: async () => { throw new Error('boom'); } }));
    expect(r2).toEqual({ deferred: true, reasons: ['guard-error'] });
  });
  it('every reason is reported, not only the first', async () => {
    const r = await run(clear({ runLockState: () => 'unsafe', landLock: () => 'live' }));
    expect(r.reasons.length).toBeGreaterThanOrEqual(2);
  });
});
