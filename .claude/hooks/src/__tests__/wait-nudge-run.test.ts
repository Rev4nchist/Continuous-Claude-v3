/**
 * wait-nudge-run: card comms-latency, part (2). The Stop-time runner around the pure rule of shared/wait-nudge.ts.
 * Seat ruling 12-09 11:4x CST: option (a), one block per distinct note text, fail open.
 *   1. Skip when stop_hook_active is true. 2. The once-only record is keyed on session id and a hash of the note text, in a state file.
 *   3. A database read over 500 ms, or any read error, means no block (a RED row for the timeout path).
 *
 * Failure list, each with the source change that turns it red:
 *   S1  a waiting note with no live watcher blocks once, and the reason holds the watcher line      -> never block, or lose the line
 *   S2  the same note at the next Stop does not block; a new note text blocks again                  -> key the record on the session only, or on nothing
 *   S3  stop_hook_active true: no block, no record                                                    -> drop the guard (the block loops on itself)
 *   S4  a live watcher: no block                                                                      -> ignore the heartbeat flag
 *   S5  WAITS ON nothing with a NEXT step blocks once with the NEXT line                              -> drop the second case
 *   S6  a database read that never answers: no block, no record, inside the budget                    -> await the read with no cap
 *   S7  a database read that throws: no block, no record                                              -> let the error out, or block on it
 *   S8  a headless run (entrypoint sdk) and a missing session id: no block                            -> drop the early approves
 *   S9  a record that cannot be written: no block (a block with no record would repeat)               -> block before the record is written
 *   S10 the record is per session: the same note text blocks once for each session                    -> one record for all sessions
 *   S11 two held lanes: the first one with a line is named, once                                      -> name none, or both
 *   S12 a note with no WAITS ON, or WAITS ON nothing with no NEXT, never blocks                       -> block on any note
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NEXT_NO_WAIT_LINE, WAIT_NO_WATCHER_LINE } from '../shared/wait-nudge.js';
import { cycleActiveFrom, stopWaitNudge, type NudgeDeps } from '../shared/wait-nudge-run.js';

const SID = '0a92d79e-5580-4ea8-8e6c-2841d63bf1e8';
const SID2 = '11111111-2222-3333-4444-555555555555';
let dir = '';
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wait-nudge-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const deps = (notes: { id: string; note: string | null }[], over: Partial<NudgeDeps> = {}): NudgeDeps => ({
  readNotes: async () => notes, watcherLive: () => false, stateDir: dir, budgetMs: 500, ...over,
});
const stop = (d: NudgeDeps, payload: object = { session_id: SID }, env: Record<string, string> = {}) => stopWaitNudge(payload, env, d);
const reasonOf = (o: { output: object | null }) => (o.output as { reason?: string; decision?: string } | null);
const WAITING = [{ id: 'comms-latency', note: 'WAITS ON: the seat. NEXT: build it' }];

describe('S1 S2 once per note text', () => {
  it('S1 a waiting note with no live watcher blocks once, with the watcher line', async () => {
    const r = reasonOf(await stop(deps(WAITING)));
    expect(r?.decision).toBe('block');
    expect(r?.reason).toContain(WAIT_NO_WATCHER_LINE);
    expect(r?.reason).toContain('comms-latency');
  });
  it('S2 the same note does not block again; a new note text blocks again', async () => {
    const d = deps(WAITING);
    expect(reasonOf(await stop(d))?.decision).toBe('block');
    expect((await stop(d)).output).toBeNull();
    const changed = deps([{ id: 'comms-latency', note: 'WAITS ON: the seat slot word. NEXT: build it' }]);
    expect(reasonOf(await stop(changed))?.decision).toBe('block');
  });
});

describe('S3 S4 S5 the cases', () => {
  it('S3 stop_hook_active true: no block and no record', async () => {
    expect((await stop(deps(WAITING), { session_id: SID, stop_hook_active: true })).output).toBeNull();
    expect(fs.readdirSync(dir)).toEqual([]);
    expect(reasonOf(await stop(deps(WAITING)))?.decision).toBe('block'); // the record was not written by the skipped Stop
  });
  it('S4 a live watcher: no block', async () => {
    expect((await stop(deps(WAITING, { watcherLive: () => true }))).output).toBeNull();
  });
  it('S5 WAITS ON nothing with a NEXT step blocks once with the NEXT line', async () => {
    const d = deps([{ id: 'x', note: 'WAITS ON: nothing. NEXT: do it' }]);
    expect(reasonOf(await stop(d))?.reason).toContain(NEXT_NO_WAIT_LINE);
    expect((await stop(d)).output).toBeNull();
  });
});

describe('S6 S7 S9 fail open', () => {
  it('S6 a read that never answers gives no block and no record, inside the budget', async () => {
    const never = deps(WAITING, { readNotes: () => new Promise(() => { /* never */ }), budgetMs: 60 });
    const t = Date.now();
    expect((await stop(never)).output).toBeNull();
    expect(Date.now() - t).toBeLessThan(1500);
    expect(fs.readdirSync(dir)).toEqual([]);
  });
  it('S7 a read that throws gives no block and no record', async () => {
    const boom = deps(WAITING, { readNotes: async () => { throw new Error('db down'); } });
    expect((await stop(boom)).output).toBeNull();
    expect(fs.readdirSync(dir)).toEqual([]);
  });
  it('S9 a record that cannot be written gives no block', async () => {
    const file = path.join(dir, 'not-a-folder');
    fs.writeFileSync(file, 'x');
    expect((await stop(deps(WAITING, { stateDir: path.join(file, 'sub') }))).output).toBeNull();
  });
});

describe('S8 S10 S11 S12 scope', () => {
  it('S8 a headless run and a missing session id give no block', async () => {
    expect((await stop(deps(WAITING), { session_id: SID }, { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' })).output).toBeNull();
    expect((await stop(deps(WAITING), {})).output).toBeNull();
    expect((await stop(deps(WAITING), 'text' as unknown as object)).output).toBeNull();
  });
  it('S10 the record is per session', async () => {
    const d = deps(WAITING);
    expect(reasonOf(await stop(d, { session_id: SID }))?.decision).toBe('block');
    expect(reasonOf(await stop(d, { session_id: SID2 }))?.decision).toBe('block');
    expect((await stop(d, { session_id: SID2 })).output).toBeNull();
  });
  it('S11 two held lanes: the first one with a line is named', async () => {
    const two = [{ id: 'quiet', note: 'Built and pushed.' }, { id: 'waiting-lane', note: 'WAITS ON: the seat' }, { id: 'later', note: 'WAITS ON: nothing. NEXT: go' }];
    const r = reasonOf(await stop(deps(two)));
    expect(r?.reason).toContain('waiting-lane');
    expect(r?.reason).not.toContain('later');
  });
  it('S12 no WAITS ON, or WAITS ON nothing with no NEXT, never blocks', async () => {
    expect((await stop(deps([{ id: 'a', note: 'Built and pushed.' }, { id: 'b', note: 'WAITS ON: nothing.' }, { id: 'c', note: null }]))).output).toBeNull();
  });
});

describe('W1 the runner passes the ctx-cycle state to the rule (card ctx-auto-cycle)', () => {
  const CYCLE = [{ id: 'ctx-auto-cycle', note: 'WAITS ON: auto /compact (ctx-cycle). NEXT: continue after the resume' }];
  it('W1 an active cycle: the auto /compact note gives no block and no record', async () => {
    expect((await stop(deps(CYCLE, { cycleActive: () => true }))).output).toBeNull();
    expect(fs.readdirSync(dir)).toEqual([]);
  });
  it('W1 no cycle seam, or an inactive cycle: the stale note blocks once with the watcher line', async () => {
    expect(reasonOf(await stop(deps(CYCLE)))?.reason).toContain(WAIT_NO_WATCHER_LINE);
    expect(reasonOf(await stop(deps(CYCLE, { cycleActive: () => false }), { session_id: SID2 }))?.decision).toBe('block');
  });
  it('W1 a cycle read that throws counts as inactive and the hook still answers', async () => {
    const r = reasonOf(await stop(deps(CYCLE, { cycleActive: () => { throw new Error('boom'); } })));
    expect(r?.decision).toBe('block');
  });
});

describe('W1 cycleActiveFrom reads the mirror file of the mod', () => {
  const NOW = 1_800_000_000_000;
  const rec = (phase: string, ageMs = 1000, sessionId = SID) => JSON.stringify({ sessionId, phase, phaseAt: NOW - ageMs });
  it.each(['handoff', 'ready', 'compacting', 'resuming'])('%s is active', (phase) => {
    expect(cycleActiveFrom(rec(phase), SID, NOW)).toBe(true);
  });
  it.each(['idle', 'asking', 'done', 'failed', 'bogus'])('%s is not active', (phase) => {
    expect(cycleActiveFrom(rec(phase), SID, NOW)).toBe(false);
  });
  it('a record older than 20 minutes is not active (a crashed mod never keeps a note exempt)', () => {
    expect(cycleActiveFrom(rec('handoff', 20 * 60_000 + 1), SID, NOW)).toBe(false);
    expect(cycleActiveFrom(rec('handoff', 19 * 60_000), SID, NOW)).toBe(true);
  });
  it('another session, a missing file text, junk and a future time are not active', () => {
    expect(cycleActiveFrom(rec('handoff', 1000, SID2), SID, NOW)).toBe(false);
    expect(cycleActiveFrom(null, SID, NOW)).toBe(false);
    expect(cycleActiveFrom('not json', SID, NOW)).toBe(false);
    expect(cycleActiveFrom(rec('handoff', -60_000), SID, NOW)).toBe(false);
  });
});
