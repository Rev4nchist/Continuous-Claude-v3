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
import { breakpointPath, buildBreakpoint, injectionText } from '../shared/breakpoint.js';
import { handoffGate, sessionFactsOf } from '../handoff-due-gate.js';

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
  it('the model limit: haiku is 200000, an unknown model gets the small limit', () => {
    expect(limitFor('claude-haiku-4-5')).toBe(200_000);
    expect(limitFor('claude-opus-5-5')).toBe(1_000_000);
    expect(limitFor(null)).toBe(200_000);
    expect(limitFor('claude-haiku-5-5')).toBe(1_000_000);
    expect(limitFor('claude-new-9')).toBe(200_000);
    expect(limitFor('claude-new-9')).toBe(200_000);
  });
});

describe('H2 to H5: when the rule does not stop a compact', () => {
  it('H2: headless', () => expect(handoffVerdict(facts({ headless: true })).stop).toBe(false));
  it('H2b: sdk-cli is headless, a desktop session is not, and the test seam turns it off', () => {
    expect(isHeadless('sdk-cli', {})).toBe(true);
    expect(isHeadless('claude-desktop', {})).toBe(false);
    expect(isHeadless('sdk-cli', { CCV3_HANDOFF_HEADLESS: '1' })).toBe(false);
    expect(isHeadless(null, { CLAUDE_CODE_ENTRYPOINT: 'sdk-ts' })).toBe(true);
    expect(isHeadless('sdk-cli', { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' })).toBe(false);
    expect(isHeadless('t3-code', {})).toBe(false);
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
    expect(handoffVerdict(facts())).toEqual({ stop: true, reason: 'handoff-due', due: { since: NOW, ctx: 370_000 } });
  });
  it('H6b: an 800k window is still stopped where the engine fires (767k)', () => {
    expect(handoffVerdict(facts({ window: 800_000, ctx: 767_000 })).stop).toBe(true);
  });
  it('H7: a retry inside the budget is stopped and keeps the first mark', () => {
    const due = { since: NOW - 60_000, ctx: 370_000 };
    expect(handoffVerdict(facts({ due, ctx: 390_000 }))).toEqual({ stop: true, reason: 'handoff-due', due });
  });
  it('H8: after the time or the token budget the compact passes', () => {
    const due = { since: NOW - STOP_MS, ctx: 370_000 };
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
    expect(takeNotice(home, SID, NOW)).toBeNull();
    put(path.join(home, '.claude', 'state', 'handoff-due', `${SID}.json`), JSON.stringify({ since: NOW, ctx: 1 }));
    expect(takeNotice(home, SID, NOW)).toContain('create_handoff');
    expect(takeNotice(home, SID, NOW)).toBeNull();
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

describe('H15 to H23: the gate with real files', () => {
  const line = (o: unknown): string => JSON.stringify(o);
  const assistant = (content: unknown[], over: Record<string, unknown> = {}) => line({
    type: 'assistant', entrypoint: 'claude-desktop', timestamp: '2027-01-01T10:00:00Z',
    message: { model: 'claude-opus-5-5', usage: { input_tokens: 370_000 }, content }, ...over,
  });
  const TAIL = assistant([{ type: 'text', text: 'I repair the parser now' }]);
  const ENV = { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '400000' };
  const rig = () => ({ home: temp(), cwd: temp() });
  const gate = (r: { home: string; cwd: string }, over: { sid?: string; tail?: string; env?: NodeJS.ProcessEnv } = {}) =>
    handoffGate({ session_id: over.sid ?? SID, cwd: r.cwd }, { home: r.home, env: over.env ?? ENV, tail: over.tail ?? TAIL });
  const markOf = (home: string) => path.join(home, '.claude', 'state', 'handoff-due', `${SID}.json`);
  const handoffOf = (cwd: string) => path.join(cwd, 'thoughts', 'shared', 'handoffs', 's', '2027-01-01_10-00_aaaaaaaa_mine.yaml');
  const OLD_BP = () => buildBreakpoint({
    sessionId: SID, branch: null, now: new Date(), trigger: 'manual', lanes: [{ id: 'old-lane', title: '', goal: '', next: '', milestone: '' }],
    decisions: [{ at: '2027-01-01T09:00:00Z', header: '', question: 'Which way', answer: 'left' }], typed: [],
  });
  const count = (text: string, part: string) => text.split(part).length - 1;

  it('H15: the first try stops and marks, the next try stops and does not count as first', () => {
    const r = rig();
    expect(gate(r)).toMatchObject({ stop: true, first: true });
    expect(fs.existsSync(markOf(r.home))).toBe(true);
    expect(gate(r)).toMatchObject({ stop: true, first: false });
  });
  it('H16: an empty or unsafe session id is never stopped and writes nothing', () => {
    for (const sid of ['', '../../x']) {
      const r = rig();
      const g = gate(r, { sid });
      expect([g.stop, g.after]).toEqual([false, undefined]);
      expect(fs.readdirSync(r.home)).toEqual([]);
    }
  });
  it('H17: a breakpoint file that session-start still reads gets one handoff block and keeps its time', () => {
    const r = rig();
    gate(r);
    put(handoffOf(r.cwd), 'goal: x\n', Date.now() + 1000);
    const bp = put(breakpointPath(r.home, SID)!, OLD_BP(), Date.now() - 2 * 60_000);
    const before = fs.statSync(bp).mtimeMs;
    gate(r).after!();
    gate(r).after?.();
    const text = fs.readFileSync(bp, 'utf8');
    expect(count(text, '## Handoff of this session')).toBe(1);
    expect(text).toContain('old-lane');
    expect(Math.abs(fs.statSync(bp).mtimeMs - before)).toBeLessThan(2000);
    expect(fs.existsSync(markOf(r.home))).toBe(false);
  });
  it('H18: a stale breakpoint file is not made fresh: a new one keeps the decisions and drops the old lanes', () => {
    const r = rig();
    put(handoffOf(r.cwd), 'goal: x\n', Date.now());
    const bp = put(breakpointPath(r.home, SID)!, OLD_BP(), Date.now() - 24 * 3600_000);
    gate(r).after!();
    const text = fs.readFileSync(bp, 'utf8');
    expect(text).toContain('trigger: auto');
    expect(text).toContain('## Handoff of this session');
    expect(text).toContain('Which way -> left');
    expect(text).not.toContain('old-lane');
  });
  it('H19: at the ceiling with no handoff, code writes the YAML from a real transcript and names it', () => {
    const r = rig();
    const tail = [
      assistant([{ type: 'text', text: 'a subagent line' }], { isSidechain: true }),
      assistant([{ type: 'tool_use', name: 'Edit', input: { file_path: 'src/parser.ts' } }]),
      assistant([{ type: 'tool_use', name: 'mcp__ccd_turn__update_plan', input: { items: [{ content: 'read it', status: 'completed' }, { content: 'fix it', status: 'in_progress' }] } }]),
      assistant([{ type: 'text', text: 'I repair the parser now' }], { message: { model: 'claude-opus-5-5', usage: { input_tokens: 995_000 }, content: [{ type: 'text', text: 'I repair the parser now' }] } }),
    ].join('\n');
    const g = gate(r, { tail });
    expect(g.stop).toBe(false);
    g.after!();
    const dir = path.join(r.cwd, 'thoughts', 'shared', 'handoffs', 'general');
    const y = fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8');
    for (const part of [`session_id: ${SID}`, 'now: "I repair the parser now"', '"read it"', '"fix it"', '"src/parser.ts"', 'notion: pending']) expect(y).toContain(part);
    expect(fs.readFileSync(breakpointPath(r.home, SID)!, 'utf8')).toContain('_auto-compact.yaml');
  }, 30_000);
  it('H20: a pass with no window clears the mark', () => {
    const r = rig();
    gate(r);
    expect(gate(r, { env: {} }).stop).toBe(false);
    expect(fs.existsSync(markOf(r.home))).toBe(false);
  });
  it('H21: the model and the entrypoint come from the newest main-session lines', () => {
    const tail = [
      assistant([], { message: { model: 'claude-old' } }),
      assistant([], { entrypoint: 't3-code', message: { model: 'claude-new' } }),
      assistant([], { isSidechain: true, message: { model: 'claude-sub' } }),
      assistant([], { entrypoint: undefined, message: { model: '<synthetic>' } }),
      '{"partial',
    ].join('\n');
    expect(sessionFactsOf(tail)).toEqual({ model: 'claude-new', entrypoint: 't3-code' });
  });
  it('H22: a stale mark gives no notice, and a claimed notice is not given again', () => {
    const home = temp();
    put(markOf(home), line({ since: NOW - 2 * 3600_000, ctx: 1 }));
    expect(takeNotice(home, SID, NOW)).toBeNull();
    put(markOf(home), line({ since: NOW, ctx: 1 }));
    put(`${markOf(home)}.told`, '');
    expect(takeNotice(home, SID, NOW)).toBeNull();
  });
  it('H24: a 200k model and an unknown model pass before 200k, also at an 800k window', () => {
    for (const model of ['claude-haiku-4-5', 'claude-new-9']) {
      const at = (input_tokens: number) => gate(rig(), {
        env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '800000' },
        tail: assistant([], { message: { model, usage: { input_tokens } } }),
      }).stop;
      expect([model, at(189_999), at(190_000)]).toEqual([model, true, false]);
    }
  });
  it('H25: the text carries a token, and the mark holds the same token for create_handoff', () => {
    const home = temp();
    const send = () => {
      put(markOf(home), line({ since: NOW, ctx: 5 }));
      fs.rmSync(`${markOf(home)}.told`, { force: true });
      const text = takeNotice(home, SID, NOW + 1)!;
      return { text, mark: JSON.parse(fs.readFileSync(markOf(home), 'utf8')) };
    };
    const a = send();
    expect(a.mark).toEqual({ since: NOW, ctx: 5, sessionId: SID, at: NOW + 1, token: a.mark.token });
    expect(a.mark.token).toMatch(/^[a-z0-9]{8}$/);
    expect(a.text.startsWith(`Context handoff (code-sent by the automatic compact, token ${a.mark.token}) `)).toBe(true);
    expect(a.text).toContain('Run /create_handoff in Auto mode now.');
    expect(send().mark.token).not.toBe(a.mark.token);
  });
  it('H26: no text while our own cycle is open or resumes, and it comes after', () => {
    const home = temp();
    const cycle = path.join(home, '.claude', 'state', 'ctx-cycle', `${SID}.json`);
    put(markOf(home), line({ since: NOW, ctx: 5 }));
    for (const phase of ['handoff', 'ready', 'compacting', 'resuming']) {
      put(cycle, line({ phase, phaseAt: NOW }));
      expect([phase, takeNotice(home, SID, NOW)]).toEqual([phase, null]);
    }
    put(cycle, line({ phase: 'idle', phaseAt: NOW }));
    expect(takeNotice(home, SID, NOW)).toContain('token ');
  });
  it('H23: a manual compact clears the mark', async () => {
    let cleared = 0;
    const deps: DispatchDeps = {
      env: {}, now: () => NOW, readContextTokens: () => 1, readSafety: async () => { throw new Error('not read'); },
      runHooks: async () => [], logRow: () => {}, handoffClear: () => { cleared += 1; },
    };
    await runDispatcher({ trigger: 'manual', session_id: SID }, deps);
    expect(cleared).toBe(1);
    await runDispatcher({ trigger: 'manual', session_id: SID, agent_id: 'a1' }, deps);
    expect(cleared).toBe(1);
  });
});
