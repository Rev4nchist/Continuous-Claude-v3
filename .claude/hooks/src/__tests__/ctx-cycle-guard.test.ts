/**
 * RED rows for card ctx-auto-cycle (plan v2: .claudedocs/e2e-ctx-auto-cycle/08-plan-v2.md).
 * G1-G6 the guard CLI's decision (src/ctx-cycle-guard.ts): it fails closed.
 * The old Stop-gate ask (handoff-ask-run.ts) is gone (Dave, 12-12): the mod's question is the only Ctx handoff ask.
 * Every row fails on main: the guard module does not exist.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { GuardReasonError, LANE_BOARD_TIMEOUT_MS, evaluateGuard, realGuardDeps, type GuardDeps } from '../ctx-cycle-guard.js';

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

// Run 2 (12-17): the lane-board read took 3.9 to 4.8 s, the guard killed it at 4000 ms, and the mod deferred 99 times with no reason.
// G7  a named reason from the lane-board read is lost in the generic guard-error, or it wipes the reasons already found
// G8  the real lane-board read is killed too early: a board that takes 4.5 s must be read, not deferred
// G10 a lock that already deferred still pays for the 10 s lane-board read
// G11 a guard reason the mod does not know shows as unknown, or the model's known set drifts from the guard
// G9  a timeout, a failed run and an unreadable board all collapse to one reason, so the log cannot tell them apart
const tmp: string[] = [];
afterAll(() => { for (const d of tmp) fs.rmSync(d, { recursive: true, force: true }); });
const homeWith = (laneScript: string): string => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-guard-'));
  tmp.push(home);
  fs.mkdirSync(path.join(home, '.claude', 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude', 'scripts', 'lane.mjs'), laneScript);
  return home;
};
const board = (home: string, ms?: number, maxBuffer?: number) => ({ ...clear(), startWithoutEnd: realGuardDeps(home, process.env, ms, maxBuffer).startWithoutEnd });

describe('lane-board read (G7 to G9: a named reason, a safe timeout)', () => {
  it('G7 a named lane-board reason is reported as it is, not as guard-error', async () => {
    const r = await run(clear({ startWithoutEnd: async () => { throw new GuardReasonError('lane-board read timed out'); } }));
    expect(r).toEqual({ deferred: true, reasons: ['lane-board read timed out'] });
  });

  it('G8 the lane-board read ends well before the mod gives up on the guard CLI, so the guard names its own timeout', () => {
    const model = fs.readFileSync(fileURLToPath(new URL('../../../plugins/ccv3-mods/hooks/ctx-cycle/model.ts', import.meta.url)), 'utf8');
    const modLimit = Number((/GUARD_RUN_TIMEOUT_MS\s*=\s*([0-9_]+)/.exec(model)?.[1] ?? '').replace(/_/g, ''));
    expect(Number.isFinite(modLimit)).toBe(true);
    expect(LANE_BOARD_TIMEOUT_MS + 5_000).toBeLessThanOrEqual(modLimit);
  });

  it('G10 a lock that already deferred skips the lane-board read', async () => {
    let reads = 0;
    const r = await run(clear({ landLock: () => 'live', startWithoutEnd: () => { reads += 1; return false; } }));
    expect(r).toEqual({ deferred: true, reasons: ['land-lock live'] });
    expect(reads).toBe(0);
  });

  it('G10 with every lock clear the lane-board read runs once', async () => {
    let reads = 0;
    await run(clear({ startWithoutEnd: () => { reads += 1; return false; } }));
    expect(reads).toBe(1);
  });

  it('G11 every reason the guard can give is a reason the mod knows, so the mod never shows "guard reason unknown" for them', async () => {
    const model = fs.readFileSync(fileURLToPath(new URL('../../../plugins/ccv3-mods/hooks/ctx-cycle/model.ts', import.meta.url)), 'utf8');
    const reasons = new Set<string>();
    const collect = async (over: Partial<GuardDeps>): Promise<void> => { for (const x of (await run(clear(over))).reasons) reasons.add(x); };
    await collect({ runLockState: () => 'unsafe' });
    await collect({ runLockState: () => 'unreadable' });
    await collect({ landLock: () => 'live' });
    await collect({ landLock: () => 'error' });
    await collect({ publishLock: () => 'live' });
    await collect({ publishLock: () => 'error' });
    await collect({ offers: () => 'pending' });
    await collect({ offers: () => 'error' });
    await collect({ startWithoutEnd: () => true });
    await collect({ startWithoutEnd: () => null });
    await collect({ offers: () => { throw new Error('x'); } });
    reasons.add('no session id');
    for (const m of ['lane-board read timed out', 'lane-board read failed', 'lane-board output unparsable', 'lane-board output too large']) reasons.add(m);
    for (const reason of reasons) expect({ reason, known: model.includes(`'${reason}'`) }).toEqual({ reason, known: true });
    const src = fs.readFileSync(fileURLToPath(new URL('../ctx-cycle-guard.ts', import.meta.url)), 'utf8');
    for (const m of src.matchAll(/GuardReasonError\('([^']+)'/g)) expect({ reason: m[1], known: reasons.has(m[1] ?? '') }).toEqual({ reason: m[1], known: true });
  });

  it('G8 a board that takes 4.5 seconds is read with the default timeout and the guard is clear', async () => {
    const home = homeWith("await new Promise((r) => setTimeout(r, 4500));\nconsole.log('{\"lanes\":[]}');\n");
    const r = await evaluateGuard(board(home), { sessionId: SID, cwd: 'C:/x' }, NOW);
    expect(r).toEqual({ deferred: false, reasons: [] });
  }, 30_000);

  it('G9 a read slower than the timeout is deferred with the reason "lane-board read timed out"', async () => {
    const home = homeWith("await new Promise((r) => setTimeout(r, 5000));\nconsole.log('{\"lanes\":[]}');\n");
    const r = await evaluateGuard(board(home, 400), { sessionId: SID, cwd: 'C:/x' }, NOW);
    expect(r).toEqual({ deferred: true, reasons: ['lane-board read timed out'] });
  }, 30_000);

  it('G9 output over the buffer is "lane-board output too large", not a timeout or a failure', async () => {
    const home = homeWith("console.log('x'.repeat(5000));\n");
    const r = await evaluateGuard(board(home, undefined, 1000), { sessionId: SID, cwd: 'C:/x' }, NOW);
    expect(r).toEqual({ deferred: true, reasons: ['lane-board output too large'] });
  }, 30_000);

  it('G9 a read that exits non-zero is "lane-board read failed"', async () => {
    const home = homeWith('process.exit(3);\n');
    const r = await evaluateGuard(board(home), { sessionId: SID, cwd: 'C:/x' }, NOW);
    expect(r).toEqual({ deferred: true, reasons: ['lane-board read failed'] });
  }, 30_000);

  // Live 12-21: a session in a folder with no board deferred for ever, so it never asked. No board means no START word to wait for.
  const noBoardHome = (registry: string): string => {
    const home = homeWith("console.error('no lane board for C:/x; register it: node lane.mjs project register C:/x');\nprocess.exit(1);\n");
    fs.writeFileSync(path.join(home, '.claude', 'project-registry.json'), registry);
    return home;
  };

  it('G12 a folder with no lane board is clear', async () => {
    const r = await evaluateGuard(board(noBoardHome('{"projects":[]}')), { sessionId: SID, cwd: 'C:/x' }, NOW);
    expect(r).toEqual({ deferred: false, reasons: [] });
  }, 30_000);

  // The resolver gives "no lane board" for every folder when the registry is corrupt: that is a failed read, not an answer.
  it('G12c "no lane board" from a registry that does not parse stays "lane-board read failed"', async () => {
    const r = await evaluateGuard(board(noBoardHome('{')), { sessionId: SID, cwd: 'C:/x' }, NOW);
    expect(r).toEqual({ deferred: true, reasons: ['lane-board read failed'] });
  }, 30_000);

  it('G12b exit 1 with any other message stays "lane-board read failed"', async () => {
    const home = homeWith("console.error('connect ECONNREFUSED 127.0.0.1:5432');\nprocess.exit(1);\n");
    const r = await evaluateGuard(board(home), { sessionId: SID, cwd: 'C:/x' }, NOW);
    expect(r).toEqual({ deferred: true, reasons: ['lane-board read failed'] });
  }, 30_000);

  it('G9 output that is not JSON is "lane-board output unparsable"', async () => {
    const home = homeWith("console.log('not json');\n");
    const r = await evaluateGuard(board(home), { sessionId: SID, cwd: 'C:/x' }, NOW);
    expect(r).toEqual({ deferred: true, reasons: ['lane-board output unparsable'] });
  }, 30_000);

  it('G9 a board with no lanes list stays "lane board unreadable" (the null answer)', async () => {
    const home = homeWith("console.log('{}');\n");
    const r = await evaluateGuard(board(home), { sessionId: SID, cwd: 'C:/x' }, NOW);
    expect(r).toEqual({ deferred: true, reasons: ['lane board unreadable'] });
  }, 30_000);
});
