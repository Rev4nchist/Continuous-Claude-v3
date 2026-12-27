/**
 * Card compact-auto-handoff: an automatic compact of the engine writes the same handoff as the ctx-cycle compact.
 * Brief: .claudedocs/compact-reliable-2026-12-27/part-2-auto-handoff-brief.md. One row for each way the rule can fail.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  STOP_MS, STOP_TOKENS, cycleOpen, fallbackYaml, freshHandoff, handoffVerdict, isHeadless, limitFor, takeNotice, windowFrom, withHandoff,
  type GateFacts,
} from '../shared/handoff-due.js';
import { runDispatcher, type DispatchDeps, type Safety, type BlockRow } from '../pre-compact-dispatcher.js';
import { buildBreakpoint, injectionText } from '../shared/breakpoint.js';

const SID = 'aaaaaaaa-1111-2222-3333-444444444444';
const NOW = 1_800_000_000_000;
const made: string[] = [];
const temp = (): string => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'handoff-due-')); made.push(d); return d; };
afterEach(() => { for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
const put = (file: string, text: string, mtime = NOW): string => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  fs.utimesSync(file, mtime / 1000, mtime / 1000);
  return file;
};

const facts = (over: Partial<GateFacts> = {}): GateFacts => ({
  headless: false, cycleOpen: false, window: 400_000, ctx: 370_000, limit: 1_000_000, due: null, fresh: null, now: NOW, ...over,
});

describe('H1: the window comes from env, then the settings, per model first', () => {
  const user = { autoCompactWindow: 800_000, modelSettings: { 'claude-x': { autoCompactWindow: 'auto' } } };
  it('env beats every file', () => expect(windowFrom({ CLAUDE_CODE_AUTO_COMPACT_WINDOW: '200000' }, [user], 'claude-x')).toBe(200_000));
  it('the model entry beats the top value, and auto is 400000', () => expect(windowFrom({}, [user], 'claude-x')).toBe(400_000));
  it('another model reads the top value', () => expect(windowFrom({}, [user], 'claude-y')).toBe(800_000));
  it('the first file that has a value wins (project before user)', () => expect(windowFrom({}, [{ autoCompactWindow: 100_000 }, user], 'claude-x')).toBe(100_000));
  it('no source gives null', () => expect(windowFrom({}, [{}, null], null)).toBeNull());
  it('the model limit: haiku is 200000, an unknown model is not under its window', () => {
    expect(limitFor('claude-haiku-4-5', 100_000)).toBe(200_000);
    expect(limitFor('claude-opus-5-5', 800_000)).toBe(1_000_000);
    expect(limitFor(null, 800_000)).toBe(800_000);
  });
});

describe('H2 to H5: when the rule does not stop a compact', () => {
  it('H2: headless', () => expect(handoffVerdict(facts({ headless: true })).stop).toBe(false));
  it('H2b: sdk-cli is headless, a desktop session is not, and the test seam turns it off', () => {
    expect(isHeadless('sdk-cli', {})).toBe(true);
    expect(isHeadless('claude-desktop', {})).toBe(false);
    expect(isHeadless('sdk-cli', { CCV3_HANDOFF_HEADLESS: '1' })).toBe(false);
  });
  it('H3: our own cycle is open', () => expect(handoffVerdict(facts({ cycleOpen: true })).stop).toBe(false));
  it('H3b: an open phase counts for 15 minutes, and idle never counts', () => {
    const home = temp();
    const file = path.join(home, '.claude', 'state', 'ctx-cycle', `${SID}.json`);
    put(file, JSON.stringify({ phase: 'compacting', phaseAt: NOW - 60_000 }));
    expect(cycleOpen(home, SID, NOW)).toBe(true);
    put(file, JSON.stringify({ phase: 'compacting', phaseAt: NOW - 20 * 60_000 }));
    expect(cycleOpen(home, SID, NOW)).toBe(false);
    put(file, JSON.stringify({ phase: 'idle', phaseAt: NOW }));
    expect(cycleOpen(home, SID, NOW)).toBe(false);
  });
  it('H4: no window, or no context size', () => {
    expect(handoffVerdict(facts({ window: null })).stop).toBe(false);
    expect(handoffVerdict(facts({ ctx: null })).stop).toBe(false);
  });
  it('H5: never within 10000 tokens of the model limit', () => {
    expect(handoffVerdict(facts({ window: 200_000, limit: 200_000, ctx: 190_000 }))).toMatchObject({ stop: false, reason: 'ceiling' });
    expect(handoffVerdict(facts({ window: 200_000, limit: 200_000, ctx: 189_999 })).stop).toBe(true);
  });
});

describe('H6 to H9: the stop and the pass', () => {
  it('H6: the first automatic compact with no handoff is stopped and marked', () => {
    expect(handoffVerdict(facts())).toEqual({ stop: true, reason: 'handoff-due', due: { since: NOW, ctx: 370_000, told: false } });
  });
  it('H6b: an 800k window is still stopped where the engine fires (767k)', () => {
    expect(handoffVerdict(facts({ window: 800_000, ctx: 767_000 })).stop).toBe(true);
  });
  it('H7: a retry inside the budget is stopped and keeps the first mark', () => {
    const due = { since: NOW - 60_000, ctx: 370_000, told: true };
    expect(handoffVerdict(facts({ due, ctx: 390_000 }))).toEqual({ stop: true, reason: 'handoff-due', due });
  });
  it('H8: after the time or the token budget the compact passes', () => {
    const due = { since: NOW - STOP_MS, ctx: 370_000, told: true };
    expect(handoffVerdict(facts({ due }))).toMatchObject({ stop: false, reason: 'time' });
    expect(handoffVerdict(facts({ due: { ...due, since: NOW }, ctx: 370_000 + STOP_TOKENS }))).toMatchObject({ stop: false, reason: 'tokens' });
  });
  it('H9: a fresh handoff lets the compact pass', () => expect(handoffVerdict(facts({ fresh: 'x.yaml' }))).toMatchObject({ stop: false, reason: 'handoff-there' }));
});

describe('H10: which handoff counts', () => {
  const dir = (root: string, name: string) => path.join(root, 'thoughts', 'shared', 'handoffs', 's', name);
  it('takes the own file by name or by session_id, and no other', () => {
    const root = temp();
    put(dir(root, '2027-01-01_10-00_bbbbbbbb_other.yaml'), 'session_id: bbbbbbbb-1111-2222-3333-444444444444\n');
    expect(freshHandoff([root], SID, NOW - 1000)).toBeNull();
    const byId = put(dir(root, 'plain.yaml'), `---\nsession_id: ${SID}\n`);
    expect(freshHandoff([root], SID, NOW - 1000)).toBe(byId);
    fs.rmSync(byId);
    const byName = put(dir(root, '2027-01-01_10-00_aaaaaaaa_mine.yaml'), 'goal: x\n');
    expect(freshHandoff([root], SID, NOW - 1000)).toBe(byName);
  });
  it('does not take a file that is older than the stop, or an auto file of code', () => {
    const root = temp();
    put(dir(root, '2027-01-01_10-00_aaaaaaaa_old.yaml'), 'goal: x\n', NOW - 60_000);
    put(dir(root, 'auto-handoff-2027.yaml'), 'goal: x\n');
    expect(freshHandoff([root], SID, NOW - 1000)).toBeNull();
  });
});

describe('H11: the dispatcher', () => {
  const SAFE: Safety = { landLock: 'safe', runLock: 'safe', startWithoutEnd: 'safe', pendingTap: 'safe', backgroundAgent: 'safe' };
  const run = async (gate: DispatchDeps['handoffGate'], over: Record<string, unknown> = {}) => {
    const rows: BlockRow[] = [];
    let hooks = 0;
    const deps: DispatchDeps = {
      env: {}, now: () => NOW, readContextTokens: () => 370_000, readSafety: async () => SAFE,
      runHooks: async () => { hooks += 1; return []; }, logRow: (r) => { rows.push(r); }, handoffGate: gate,
    };
    const res = await runDispatcher({ trigger: 'auto', session_id: SID, transcript_path: 'T', ...over }, deps);
    return { res, rows, hooks };
  };
  it('a stop is exit 2, runs none of the four, and logs only the first time', async () => {
    const first = await run(async () => ({ stop: true, first: true }));
    expect([first.res.exitCode, first.hooks, first.rows.length]).toEqual([2, 0, 1]);
    const again = await run(async () => ({ stop: true, first: false }));
    expect([again.res.exitCode, again.hooks, again.rows.length]).toEqual([2, 0, 0]);
  });
  it('a manual compact and a subagent compact never reach the rule', async () => {
    let asked = 0;
    const gate = async () => { asked += 1; return { stop: true, first: true }; };
    expect((await run(gate, { trigger: 'manual' })).res.exitCode).toBe(0);
    expect((await run(gate, { agent_id: 'a1' })).res.exitCode).toBe(0);
    expect(asked).toBe(0);
  });
  it('a fault in the rule never blocks', async () => {
    const r = await run(async () => { throw new Error('boom'); });
    expect([r.res.exitCode, r.hooks]).toEqual([0, 1]);
  });
});

describe('H12 to H14: the texts', () => {
  it('H12: the YAML that code writes holds every field and waits for Notion', () => {
    const y = fallbackYaml({ sessionId: SID, date: '2027-01-01', goal: 'g', now: 'n', done: ['d'], decisions: ['k'], next: ['x'], files: ['f.ts'] });
    for (const key of ['session_id:', 'goal:', 'now:', 'done_this_session:', 'decisions:', 'next:', 'files:', 'notion: pending']) expect(y).toContain(key);
  });
  it('H13: the model is told one time for each mark', () => {
    const home = temp();
    expect(takeNotice(home, SID)).toBeNull();
    put(path.join(home, '.claude', 'state', 'handoff-due', `${SID}.json`), JSON.stringify({ since: NOW, ctx: 1, told: false }));
    expect(takeNotice(home, SID)).toContain('create_handoff');
    expect(takeNotice(home, SID)).toBeNull();
  });
  it('H14: after an automatic compact the session goes on with the same task, and the handoff is named', () => {
    const base = { sessionId: SID, branch: null, now: new Date(NOW), lanes: [], decisions: [], typed: [] };
    const auto = buildBreakpoint({ ...base, trigger: 'auto' });
    const manual = buildBreakpoint({ ...base, trigger: 'manual' });
    expect(auto).toContain('go on with the same task');
    expect(injectionText(auto)).not.toContain('Continue with the NEXT step');
    expect(manual).toContain('continue with the NEXT step');
    const named = withHandoff(auto, 'thoughts/shared/handoffs/s/mine.yaml');
    expect(injectionText(named)).toContain('thoughts/shared/handoffs/s/mine.yaml');
  });
});
