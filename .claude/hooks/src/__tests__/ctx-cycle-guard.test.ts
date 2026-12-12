/**
 * RED rows for card ctx-auto-cycle (plan v2: .claudedocs/e2e-ctx-auto-cycle/08-plan-v2.md).
 * G1-G6 the guard CLI's decision (src/ctx-cycle-guard.ts): it fails closed, unlike realDeps().deferred of handoff-ask-run.ts.
 * D1    the Stop rule decideHandoffAsk gives the same answers as the mod's case table (plugin test ctx-cycle-model.test.ts runs the same table).
 * S1-S2 the Stop step stands down only for the session that owns the cycle (env CCV3_CTX_CYCLE_OWNER equals the payload session id).
 * Every row fails on main: the guard module does not exist, and stopHandoffAsk has no owner check.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { evaluateGuard, type GuardDeps } from '../ctx-cycle-guard.js';
import { decideHandoffAsk } from '../shared/handoff-ask.js';
import { stopHandoffAsk, type AskDeps } from '../shared/handoff-ask-run.js';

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

describe('D1 the Stop rule against the shared case table', () => {
  it('every case gives the table answer', () => {
    // The plugin's file is pure data; tsc rootDir is src, so read it as text (no import across the folder).
    const file = path.resolve(__dirname, '../../../plugins/ccv3-mods/hooks/ctx-cycle/decide-cases.ts');
    const src = fs.readFileSync(file, 'utf8');
    const body = src.slice(src.indexOf('const M =')).replace(/export const DECIDE_CASES:[^=]*=/, 'const DECIDE_CASES =');
    const cases = new Function(`${body}\nreturn DECIDE_CASES;`)() as Array<{ name: string; tokens: number | null; level: 0 | 50 | 70; window: number; expect: unknown }>;
    expect(cases.length).toBeGreaterThanOrEqual(10);
    for (const c of cases) {
      const got = decideHandoffAsk({ tokens: c.tokens, level: c.level, window: c.window });
      expect({ name: c.name, got }).toEqual({ name: c.name, got: c.expect });
    }
  });
});

describe('S1 to S2 the Stop step and the owner variable', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-owner-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });
  const usage = JSON.stringify({ type: 'assistant', message: { usage: { input_tokens: 10, cache_read_input_tokens: 519_990, cache_creation_input_tokens: 0 } } });
  const deps = (): AskDeps => ({ readTranscript: () => usage, stateDir: dir, deferred: () => false });
  const stop = async (env: Record<string, string | undefined>) =>
    (await stopHandoffAsk({ session_id: SID, transcript_path: 'x.jsonl' }, env, deps())).output as { decision?: string } | null;

  it('S1 the owner variable equal to the session id: no block, and no record is written', async () => {
    expect(await stop({ CCV3_CTX_CYCLE_OWNER: SID })).toBeNull();
    expect(fs.readdirSync(dir)).toEqual([]);
  });
  it('S2 unset, empty, or another session id: the fallback blocks as before', async () => {
    for (const env of [{}, { CCV3_CTX_CYCLE_OWNER: '' }, { CCV3_CTX_CYCLE_OWNER: '11111111-7739-4f3e-b80f-55c082105b49' }, { CCV3_CTX_CYCLE_OWNER: 'mod' }]) {
      fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir);
      expect((await stop(env))?.decision).toBe('block');
    }
  });
});
