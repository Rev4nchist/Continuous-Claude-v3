/**
 * Card compact-auto-handoff: an automatic compact of the engine writes the same handoff as the ctx-cycle compact.
 * Brief: .claudedocs/compact-reliable-2026-12-27/part-2-auto-handoff-brief.md. One row for each way the rule can fail.
 */
import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { createHash } from 'crypto';
import { fileURLToPath } from 'url';
import {
  HARD_MS, STOP_MS, STOP_TOKENS, cycleOpen, fallbackYaml, freshHandoff, handoffVerdict, isHeadless, limitFor, takeNotice, windowFrom, withHandoff, noticeText, readDue,
  type GateFacts,
} from '../shared/handoff-due.js';
import { runDispatcher, type DispatchDeps, type Safety, type BlockRow } from '../pre-compact-dispatcher.js';
import { asAuto, breakpointPath, buildBreakpoint, carriedDecisionLines, injectionText, parseTranscriptTail } from '../shared/breakpoint.js';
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
    for (const m of ['claude-haiku-4-5', 'claude-opus-4-6', 'claude-sonnet-4-6']) expect([m, limitFor(m)]).toEqual([m, 200_000]);
    expect(limitFor('claude-sonnet-5-6')).toBe(1_000_000);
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
  it('H5: never within 35000 tokens of the model limit', () => {
    expect(handoffVerdict(facts({ window: 200_000, limit: 200_000, ctx: 165_000 }))).toMatchObject({ stop: false, reason: 'ceiling' });
    expect(handoffVerdict(facts({ window: 200_000, limit: 200_000, ctx: 164_999 })).stop).toBe(true);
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
    const due = { since: NOW - STOP_MS, ctx: 370_000, at: NOW - STOP_MS };
    expect(handoffVerdict(facts({ due }))).toMatchObject({ stop: false, reason: 'time' });
    expect(handoffVerdict(facts({ due: { ...due, since: NOW, at: NOW }, ctx: 370_000 + STOP_TOKENS }))).toMatchObject({ stop: false, reason: 'tokens' });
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
      expect([model, at(164_999), at(165_000)]).toEqual([model, true, false]);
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
  const boundary = (at: number) => line({ type: 'system', subtype: 'compact_boundary', timestamp: new Date(at).toISOString() });
  const generalDir = (cwd: string) => path.join(cwd, 'thoughts', 'shared', 'handoffs', 'general');
  it('H27: a handoff from before the last compact does not count', () => {
    const r = rig();
    const cut = Date.now() - 60_000;
    put(handoffOf(r.cwd), 'goal: x\n', cut - 1000);
    expect(gate(r, { tail: `${boundary(cut)}\n${TAIL}` }).stop).toBe(true);
    const other = rig();
    put(handoffOf(other.cwd), 'goal: x\n', cut + 1000);
    expect(gate(other, { tail: `${boundary(cut)}\n${TAIL}` }).stop).toBe(false);
  });
  it('H28: the YAML that code wrote never counts as the handoff of the next compact', () => {
    const r = rig();
    const full = assistant([], { message: { model: 'claude-opus-5-5', usage: { input_tokens: 995_000 } } });
    gate(r, { tail: full }).after!();
    expect(fs.readdirSync(generalDir(r.cwd))).toHaveLength(1);
    expect(gate(r).stop).toBe(true);
  });
  it('H33: the mark is gone and the YAML is there before the four hooks run', () => {
    const r = rig();
    gate(r);
    const g = gate(r, { env: ENV, tail: assistant([], { message: { model: 'claude-opus-5-5', usage: { input_tokens: 995_000 } } }) });
    expect([g.stop, fs.existsSync(markOf(r.home)), fs.readdirSync(generalDir(r.cwd)).length]).toEqual([false, false, 1]);
  });
  it('H30: the count takes the output, and skips error and subagent lines', () => {
    const haiku = (input_tokens: number, output_tokens = 0) => assistant([], { message: { model: 'claude-haiku-4-5', usage: { input_tokens, output_tokens } } });
    const synthetic = assistant([], { message: { model: '<synthetic>', usage: { input_tokens: 0, output_tokens: 0 } } });
    const sub = assistant([], { isSidechain: true, message: { model: 'claude-haiku-4-5', usage: { input_tokens: 10 } } });
    for (const tail of [haiku(150_000, 20_000), `${haiku(170_000)}\n${synthetic}`, `${haiku(170_000)}\n${sub}`]) {
      expect(gate(rig(), { tail }).stop).toBe(false);
    }
    expect(gate(rig(), { tail: haiku(100_000, 1000) }).stop).toBe(true);
  });
  it('H34: the YAML of code goes under the project folder, with the local date in its name', () => {
    const r = rig();
    const sub = path.join(r.cwd, 'opc');
    fs.mkdirSync(sub);
    const now = new Date(2027, 0, 2, 23, 30).getTime();
    handoffGate({ session_id: SID, cwd: sub }, {
      now, home: r.home, env: { ...ENV, CLAUDE_PROJECT_DIR: r.cwd }, tail: assistant([], { message: { model: 'claude-opus-5-5', usage: { input_tokens: 995_000 } } }),
    });
    expect(fs.readdirSync(generalDir(r.cwd))[0].startsWith('2027-01-02_23-30_')).toBe(true);
  });
  it('H36: a session_id quoted inside another file does not count, and a mark from the future is no mark', () => {
    const r = rig();
    put(path.join(r.cwd, 'thoughts', 'shared', 'handoffs', 's', 'other.yaml'), `session_id: bbbbbbbb-1111\nnow: "see session_id: ${SID}"\n`, Date.now());
    expect(freshHandoff([r.cwd], SID, 0)).toBeNull();
    put(markOf(r.home), line({ since: NOW + 3 * 3600_000, ctx: 1 }));
    expect(readDue(r.home, SID, NOW)).toBeNull();
  });
  it('H32: the built notice hook answers on UserPromptSubmit and on PostToolUse', () => {
    const hook = fileURLToPath(new URL('../../dist/handoff-due-notice.mjs', import.meta.url));
    for (const event of ['UserPromptSubmit', 'PostToolUse']) {
      const home = temp();
      put(markOf(home), line({ since: Date.now(), ctx: 1 }));
      const r = spawnSync(process.execPath, [hook], {
        input: line({ session_id: SID, hook_event_name: event }), encoding: 'utf8', env: { ...process.env, CCV3_USER_HOME: home },
      });
      const out = JSON.parse(r.stdout).hookSpecificOutput;
      expect([out.hookEventName, out.additionalContext.includes('token ')]).toEqual([event, true]);
    }
  }, 30_000);
  it('H41: the YAML of code gets the lanes of the breakpoint file that this compact wrote', () => {
    const r = rig();
    const g = gate(r, { tail: assistant([], { message: { model: 'claude-opus-5-5', usage: { input_tokens: 995_000 } } }) });
    put(breakpointPath(r.home, SID)!, '# Session breakpoint\n## Lanes held\n- new-lane\n## Resume\nx\n', Date.now());
    g.after!();
    const y = fs.readFileSync(path.join(generalDir(r.cwd), fs.readdirSync(generalDir(r.cwd))[0]), 'utf8');
    expect(y).toMatch(/lanes_context:\r?\n  - "- new-lane"/);
  });
  it('H42: a handoff at the top of the checkout counts when the shell is in a subfolder', () => {
    const r = rig();
    spawnSync('git', ['init', '-q'], { cwd: r.cwd });
    const sub = path.join(r.cwd, 'opc');
    fs.mkdirSync(sub);
    put(handoffOf(r.cwd), 'goal: x\n', Date.now() + 1000);
    expect(handoffGate({ session_id: SID, cwd: sub }, { home: r.home, env: ENV, tail: TAIL }).stop).toBe(false);
  }, 30_000);
  it('H45: a "too long" error and big tool results both count against a 200k model', () => {
    const haiku = assistant([], { message: { model: 'claude-haiku-4-5', usage: { input_tokens: 150_000 } } });
    const tooLong = assistant([], { message: { model: '<synthetic>', usage: { input_tokens: 0 }, content: [{ type: 'text', text: 'Prompt is too long' }] } });
    const big = line({ type: 'user', message: { content: [{ type: 'tool_result', content: 'word '.repeat(48_000) }] } });
    expect(gate(rig(), { tail: haiku }).stop).toBe(true);
    for (const tail of [`${haiku}\n${tooLong}`, `${haiku}\n${big}`]) expect(gate(rig(), { tail }).stop).toBe(false);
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

describe('H29 to H37: masking, the budget, the texts and the log', () => {
  // Built at run time: no line of this file may look like a credential. Short, so only the two named rules mask them.
  const digest = (label: string): string => createHash('sha256').update(label).digest('hex').slice(0, 12);
  const FIXTURE_A = digest('handoff fixture A');
  const FIXTURE_B = `sk-${digest('handoff fixture B')}`;
  const LINE_A = `${['pass', 'word'].join('')}=${FIXTURE_A}`;
  const LINE_B = `${['API', 'KEY'].join('_')}=${FIXTURE_B}`;
  const base = { sessionId: SID, date: '2027-01-01', goal: 'g', now: 'n', done: [], decisions: [], next: [], files: [] };

  it('H29: the YAML of code masks secrets in every field', () => {
    const y = fallbackYaml({ ...base, goal: `use ${LINE_A}`, now: `I set ${LINE_B}`, done: [LINE_A], decisions: [LINE_B], next: [LINE_A], lanes: [LINE_B] });
    expect(y).not.toContain(FIXTURE_A);
    expect(y).not.toContain(FIXTURE_B);
  });
  it('H31: the 10 minutes start at the notice; with no notice the limit is longer', () => {
    const at = (due: GateFacts['due']) => handoffVerdict(facts({ due })).reason;
    expect(at({ since: NOW - STOP_MS, ctx: 370_000, at: NOW - 60_000 })).toBe('handoff-due');
    expect(at({ since: NOW - STOP_MS, ctx: 370_000 })).toBe('handoff-due');
    expect(at({ since: NOW - HARD_MS, ctx: 370_000 })).toBe('time');
    expect(at({ since: NOW - STOP_MS, ctx: 370_000, at: NOW - STOP_MS })).toBe('time');
  });
  it('H35: the texts keep the confirm-first rules, and lane lines are not next steps', () => {
    for (const text of [noticeText('abcd1234'), withHandoff('# x\n', 'a.yaml')]) {
      expect(text).toContain('Confirm-first rules still apply');
      expect(text).not.toMatch(/ask Dave nothing/i);
    }
    const y = fallbackYaml({ ...base, lanes: ['- card: land it'] });
    expect(y).toContain('next: []');
    expect(y).toContain('lanes_context:');
  });
  it('H37: the log row says why the handoff rule let the compact pass', async () => {
    const rows: BlockRow[] = [];
    await runDispatcher({ trigger: 'auto', session_id: SID }, {
      env: {}, now: () => NOW, readContextTokens: () => 1, readSafety: async () => { throw new Error('not read'); },
      runHooks: async () => [], logRow: (row) => { rows.push(row); }, handoffGate: async () => ({ stop: false, first: false, reason: 'tokens' }),
    });
    expect(rows[0].reasons).toEqual(['handoff:tokens', 'no-window']);
  });
});

describe('H38 to H44: the second review', () => {
  it('H38: no safety block after a ceiling, time or tokens pass', async () => {
    const run = (reason: string) => runDispatcher({ trigger: 'auto', session_id: SID }, {
      env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '800000' }, now: () => NOW, readContextTokens: () => 10,
      readSafety: async () => ({ landLock: 'unsafe', runLock: 'unsafe', startWithoutEnd: 'unsafe', pendingTap: 'unsafe', backgroundAgent: 'unsafe' }),
      runHooks: async () => [], logRow: () => {}, handoffGate: async () => ({ stop: false, first: false, reason }),
    });
    for (const reason of ['ceiling', 'time', 'tokens']) expect([reason, (await run(reason)).exitCode]).toEqual([reason, 0]);
    expect((await run('handoff-there')).exitCode).toBe(2);
  });
  it('H39: a mark that cannot be written loses no notice', () => {
    const home = temp();
    const mark = path.join(home, '.claude', 'state', 'handoff-due', `${SID}.json`);
    put(mark, JSON.stringify({ since: NOW, ctx: 1 }));
    fs.mkdirSync(`${mark}.tmp`);
    expect(takeNotice(home, SID, NOW)).toBeNull();
    expect(fs.existsSync(`${mark}.told`)).toBe(false);
    fs.rmdirSync(`${mark}.tmp`);
    expect(takeNotice(home, SID, NOW)).toContain('token ');
  });
  it('H40: a long text with an apostrophe keeps its words', () => {
    const y = fallbackYaml({ sessionId: SID, date: '2027-01-01', goal: 'g', now: `I'll repair the parser ${'word '.repeat(1200)}`, done: [], decisions: [], next: [], files: [] });
    expect(y).toContain("I'll repair the parser");
  });
  it('H43: a key across the cut of a typed line is masked', () => {
    const typed = `${'ab '.repeat(90)}${'0f'.repeat(20)} end`;
    const tail = JSON.stringify({ type: 'user', origin: { kind: 'human' }, message: { content: typed } });
    expect(parseTranscriptTail(tail).typed[0].text).not.toContain('0f0f0f');
  });
  it('H44: a mark whose notice time is in the future is no mark', () => {
    const home = temp();
    put(path.join(home, '.claude', 'state', 'handoff-due', `${SID}.json`), JSON.stringify({ since: NOW - 50 * 60_000, ctx: 1, at: NOW + 3 * 3600_000 }));
    expect(readDue(home, SID, NOW)).toBeNull();
  });
});

describe('H46 and H47: the last line of the breakpoint', () => {
  const bp = (trigger: 'auto' | 'manual') => buildBreakpoint({ sessionId: SID, branch: null, now: new Date(NOW), trigger, lanes: [], decisions: [], typed: [] });
  const last = (text: string) => text.trimEnd().split('\n').pop()!;
  it('H46: with a handoff named, the last line stays the old one, so a full file loses nothing more', () => {
    for (const trigger of ['auto', 'manual'] as const) expect(last(withHandoff(bp(trigger), 'a.yaml'))).toBe(last(bp(trigger)));
  });
  it('H47: with no handoff named, the last line is the old one', () => {
    expect(last(bp('auto')).startsWith('Resume: go on with the same task.')).toBe(true);
    expect(last(bp('manual')).startsWith('Resume: continue with the NEXT step')).toBe(true);
  });
});

describe('H48 to H52: the notice through periodic-extract, and two faults of the YAML of code', () => {
  const hook = fileURLToPath(new URL('../../dist/periodic-extract.mjs', import.meta.url));
  const rig = () => {
    const home = temp();
    const tmp = temp();
    const count = put(path.join(tmp, `claude-periodic-extract-${SID}.json`), JSON.stringify({ count: 7, lastExtract: 0, tools: [] }), Date.now());
    const mark = path.join(home, '.claude', 'state', 'handoff-due', `${SID}.json`);
    const call = (over: Record<string, unknown> = {}) => {
      const dead = 'postgresql://x:x@127.0.0.1:1/x';
      const r = spawnSync(process.execPath, [hook], {
        input: JSON.stringify({ session_id: SID, tool_name: 'Bash', hook_event_name: 'PostToolUse', ...over }), encoding: 'utf8',
        env: { ...process.env, VITEST: '', CCV3_USER_HOME: home, HOME: home, USERPROFILE: home, TEMP: tmp, TMP: tmp, TMPDIR: tmp, CONTINUOUS_CLAUDE_DB_URL: dead, DATABASE_URL: dead, CCV3_HOOK_TRACE: '0' },
      });
      return JSON.parse(r.stdout.trim().split('\n').pop()!) as { hookSpecificOutput?: { hookEventName: string; additionalContext: string } };
    };
    const counted = (): number => (JSON.parse(fs.readFileSync(count, 'utf8')) as { count: number }).count;
    return { home, mark, call, counted };
  };
  it('H48: a mark gives the notice once, and the count goes on after it', () => {
    const r = rig();
    put(r.mark, JSON.stringify({ since: Date.now(), ctx: 1 }), Date.now());
    const first = r.call().hookSpecificOutput;
    expect([first?.hookEventName, first?.additionalContext.includes('token ')]).toEqual(['PostToolUse', true]);
    expect(r.counted()).toBe(7);
    expect(r.call()).toEqual({});
    expect(r.counted()).toBe(8);
  }, 30_000);
  it('H49: nothing in a subagent, and the mark is not used', () => {
    const r = rig();
    put(r.mark, JSON.stringify({ since: Date.now(), ctx: 1 }), Date.now());
    expect(r.call({ agent_id: 'a1' })).toEqual({});
    expect(fs.existsSync(`${r.mark}.told`)).toBe(false);
  }, 30_000);
  it('H50: with no mark the output stays empty', () => {
    const r = rig();
    expect(r.call()).toEqual({});
    expect(r.counted()).toBe(8);
  }, 30_000);

  const full = () => JSON.stringify({ type: 'assistant', message: { model: 'claude-opus-5-5', usage: { input_tokens: 995_000 } } });
  const gateAt = (home: string, cwd: string) => handoffGate({ session_id: SID, cwd }, { home, env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '400000' }, tail: full() });
  it('H51: a YAML that cannot be written still says why the compact passes', () => {
    const home = temp();
    const cwd = temp();
    put(path.join(cwd, 'thoughts'), 'a file where the folder should be');
    expect(gateAt(home, cwd)).toMatchObject({ stop: false, reason: 'ceiling' });
  });
  it('H52: the YAML of code keeps no lanes of an earlier breakpoint file', () => {
    const home = temp();
    const cwd = temp();
    const bp = put(breakpointPath(home, SID)!, '# Session breakpoint\n## Lanes held\n- old-lane\n## Resume\nx\n', Date.now() - 3600_000);
    const g = gateAt(home, cwd);
    put(bp, '# Session breakpoint\n## Resume\nx\n', Date.now());
    g.after!();
    const dir = path.join(cwd, 'thoughts', 'shared', 'handoffs', 'general');
    expect(fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8')).not.toContain('old-lane');
  });
});

describe('H53: the limit comes before the handoff', () => {
  it('near the model limit the reason is the ceiling, also with a fresh handoff, so no safety block follows', () => {
    expect(handoffVerdict(facts({ fresh: 'x.yaml', limit: 200_000, ctx: 200_000 }))).toMatchObject({ stop: false, reason: 'ceiling' });
  });
});

describe('H54 to H60: the engine review of 77187e2cd', () => {
  const rig = () => ({ home: temp(), cwd: temp() });
  const answer = JSON.stringify({ type: 'assistant', message: { model: 'claude-opus-5-5', usage: { input_tokens: 995_000 } } });
  const typedLine = (content: string) => JSON.stringify({ type: 'user', origin: { kind: 'human' }, message: { content } });
  const gateFull = (r: { home: string; cwd: string }, typed: string[] = []) =>
    handoffGate({ session_id: SID, cwd: r.cwd }, { home: r.home, env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '400000' }, tail: [...typed.map(typedLine), answer].join('\n') });
  const yamlOf = (cwd: string) => {
    const dir = path.join(cwd, 'thoughts', 'shared', 'handoffs', 'general');
    return path.join(dir, fs.readdirSync(dir)[0]);
  };
  const laneBp = (trigger: 'auto' | 'manual') => buildBreakpoint({
    sessionId: SID, branch: null, now: new Date(), trigger, lanes: [{ id: 'old-lane', title: '', goal: '', next: '', milestone: '' }], decisions: [], typed: [],
  });

  it('H54: a full file with a long handoff path keeps the handoff block, the decisions and the whole Resume line', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ at: '2027-01-01T09:00:00Z', header: '', question: `Question ${i} ${'q'.repeat(100)}`, answer: 'a'.repeat(100) }));
    for (const trigger of ['auto', 'manual'] as const) {
      const full = buildBreakpoint({
        sessionId: SID, branch: 'b', now: new Date(NOW), trigger, decisions: many,
        lanes: [{ id: 'the-lane', title: 't'.repeat(100), goal: 'g'.repeat(200), next: 'n'.repeat(200), milestone: '' }],
        typed: Array.from({ length: 5 }, (_, i) => ({ at: '2027-01-01T09:00:00Z', text: `typed ${i} ${'w'.repeat(50)}` })),
      });
      expect(full.length).toBeGreaterThan(3340);
      const file = `C:/${'d'.repeat(141)}/h.yaml`;
      const text = injectionText(withHandoff(full, file));
      expect(text).toContain(`Read ${file} now`);
      expect(text).toContain('the-lane');
      for (const line of full.split('\n').filter((l) => /^- \[.*Question/.test(l))) expect(text).toContain(line);
      expect(text.trimEnd().split('\n').pop()).toBe(full.trimEnd().split('\n').pop());
    }
  });
  it('H55: the goal is the newest typed sentence, not a short answer after it and not an older one', () => {
    const r = rig();
    gateFull(r, ['repair the old parser of the notes', 'now make the export keep the dates', 'yes', 'continue']);
    expect(fs.readFileSync(yamlOf(r.cwd), 'utf8')).toContain('goal: "now make the export keep the dates"');
  });
  it('H56: with only short answers the goal is the newest one', () => {
    const r = rig();
    gateFull(r, ['yes', 'continue']);
    expect(fs.readFileSync(yamlOf(r.cwd), 'utf8')).toContain('goal: "continue"');
  });
  it('H57: a breakpoint from before this compact gives the YAML no lanes, also when it is one minute old', () => {
    const r = rig();
    put(breakpointPath(r.home, SID)!, laneBp('auto'), Date.now() - 60_000);
    gateFull(r).after!();
    expect(fs.readFileSync(yamlOf(r.cwd), 'utf8')).not.toContain('old-lane');
  });
  it('H58: a kept manual breakpoint gets the trigger and the Resume line of an automatic compact', () => {
    const r = rig();
    const bp = put(breakpointPath(r.home, SID)!, laneBp('manual'), Date.now() - 60_000);
    gateFull(r).after!();
    const text = fs.readFileSync(bp, 'utf8');
    expect(text).toContain('| trigger: auto |');
    expect(text.trimEnd().split('\n').pop()).toBe(laneBp('auto').trimEnd().split('\n').pop());
    expect(text).toContain('old-lane');
  });
  it('H59: a mark that cannot be cleared still gives the reason', () => {
    const r = rig();
    fs.mkdirSync(path.join(r.home, '.claude', 'state', 'handoff-due', `${SID}.json.told`), { recursive: true });
    expect(gateFull(r)).toMatchObject({ stop: false, reason: 'ceiling' });
  });
  it('H60: a fault while the lanes are filled keeps the handoff name in the breakpoint', () => {
    const r = rig();
    const g = gateFull(r);
    const bp = put(breakpointPath(r.home, SID)!, laneBp('auto'), Date.now());
    fs.rmSync(yamlOf(r.cwd));
    try { g.after!(); } catch { /* the old code throws here */ }
    expect(fs.readFileSync(bp, 'utf8')).toContain('## Handoff of this session');
  });
});

describe('H61 to H69: nothing leaves the file for the handoff block', () => {
  const at = '2027-01-01T09:00:00Z';
  const decisions = Array.from({ length: 30 }, (_, i) => ({ at, header: '', question: `Question ${i} ${'q'.repeat(100)}`, answer: 'a'.repeat(100) }));
  const card = `Seat role card (full text): ~/.claude/rules-ondemand/seat-role.md ${'r'.repeat(80)}`;
  // Each case must pass the old room of 3,662 once the handoff block is in: else the old trim step never runs.
  const fullFile = (trigger: 'auto' | 'manual' = 'auto', role = true) => buildBreakpoint({
    sessionId: SID, branch: 'b', now: new Date(NOW), trigger, decisions, fullListPath: 'C:/t/transcript.jsonl',
    ...(role ? { roleLines: ['## Seat role', card] } : {}),
    lanes: [{ id: 'the-lane', title: '', goal: '', next: '', milestone: '' }],
    typed: role ? Array.from({ length: 3 }, (_, i) => ({ at, text: `typed ${i} ${'w'.repeat(30)}` })) : [],
  });
  const pathOf = (length: number) => `C:/${'d'.repeat(length - 10)}/h.yaml`;
  const linesOf = (text: string) => text.split('\n').filter(Boolean);
  const lastLine = (text: string) => linesOf(text).pop();
  const block = /## Handoff of this session\n[^\n]*\n/g;

  it('H61: a full manual file made automatic, with a 148 character path, is injected whole and ends with the Resume line', () => {
    const auto = asAuto(fullFile('manual'));
    expect(auto.length).toBeGreaterThan(3400);
    const text = injectionText(withHandoff(auto, pathOf(148)));
    for (const line of linesOf(auto)) expect(text).toContain(line);
    expect(lastLine(text)).toBe(lastLine(fullFile('auto')));
  });
  it('H62: the seat card stays, on disk and injected', () => {
    const disk = withHandoff(fullFile(), pathOf(300));
    expect(disk).toContain(`## Seat role\n${card}\n`);
    expect(injectionText(disk)).toContain(`## Seat role\n${card}\n`);
  });
  it('H63: every decision line and the "not shown" count stay, on disk and injected', () => {
    const full = fullFile('auto', false);
    expect(full.length).toBeGreaterThan(3340);
    const kept = linesOf(full).filter((l) => /^- \[|decision lines not shown/.test(l));
    expect(kept.some((l) => l.includes('not shown'))).toBe(true);
    const disk = withHandoff(full, pathOf(300));
    for (const line of kept) {
      expect(disk).toContain(line);
      expect(injectionText(disk)).toContain(line);
    }
  });
  it('H64: without the handoff block the file is equal to the file before', () => {
    const full = fullFile();
    expect(withHandoff(full, pathOf(300)).replace(block, '')).toBe(full);
  });
  it('H65: the next compact carries the same decisions', () => {
    const full = fullFile();
    expect(carriedDecisionLines(withHandoff(full, pathOf(300)))).toEqual(carriedDecisionLines(full));
  });
  it('H66: two passes leave one block, with the newer path', () => {
    const disk = withHandoff(withHandoff(fullFile(), 'C:/old.yaml'), 'C:/new.yaml');
    expect(disk.match(block)).toHaveLength(1);
    expect(disk).toContain('Read C:/new.yaml now');
    expect(disk).not.toContain('C:/old.yaml');
  });
  it('H67: a 300 character path stays whole and the Resume line follows it', () => {
    const full = fullFile();
    const text = injectionText(withHandoff(full, pathOf(300)));
    expect(text).toContain(`Read ${pathOf(300)} now`);
    expect(lastLine(text)).toBe(lastLine(full));
  });
  it('H68: the built SessionStart hook gives the whole file after a compact', () => {
    const home = temp();
    const cwd = temp();
    const auto = asAuto(fullFile('manual'));
    const disk = withHandoff(auto, pathOf(148));
    put(breakpointPath(home, SID)!, disk, Date.now());
    const hook = fileURLToPath(new URL('../../dist/session-start-continuity.mjs', import.meta.url));
    const r = spawnSync(process.execPath, [hook], {
      input: JSON.stringify({ hook_event_name: 'SessionStart', source: 'compact', session_id: SID, cwd }), encoding: 'utf8', timeout: 30_000,
      env: { ...process.env, CCV3_USER_HOME: home, CCV3_IDENTITY_DIR: path.join(home, 'identity'), CLAUDE_PROJECT_DIR: cwd, LANE_CONTEXT_HEADLESS: '' },
    });
    const out = JSON.parse(r.stdout.trim().split('\n').pop()!);
    const got: string = out.hookSpecificOutput.additionalContext;
    for (const line of linesOf(auto)) expect(got).toContain(line);
    expect(got).toContain(`Read ${pathOf(148)} now`);
  }, 40_000);
  it('H69: the goal is the typed sentence also when five short answers follow it', () => {
    const home = temp();
    const cwd = temp();
    const typed = ['now make the export keep the dates', 'yes', 'continue', 'ok', 'yes', 'continue']
      .map((content) => JSON.stringify({ type: 'user', origin: { kind: 'human' }, message: { content } }));
    const answer = JSON.stringify({ type: 'assistant', message: { model: 'claude-opus-5-5', usage: { input_tokens: 995_000 } } });
    handoffGate({ session_id: SID, cwd }, { home, env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '400000' }, tail: [...typed, answer].join('\n') });
    const dir = path.join(cwd, 'thoughts', 'shared', 'handoffs', 'general');
    expect(fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8')).toContain('goal: "now make the export keep the dates"');
  });
});

describe('H70 to H72: the newest handoff, error lines and the files list', () => {
  const reply = (content: unknown[], model = 'claude-opus-5-5', input_tokens = 995_000): string =>
    JSON.stringify({ type: 'assistant', message: { model, usage: { input_tokens }, content } });
  const yamlOfCode = (cwd: string, tail: string): string => {
    handoffGate({ session_id: SID, cwd }, { home: temp(), env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '400000' }, tail });
    const dir = path.join(cwd, 'thoughts', 'shared', 'handoffs', 'general');
    return fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8');
  };

  it('H70: with two handoffs of this session, the newest of all roots counts, not the first found', () => {
    const [one, two] = [temp(), temp()];
    const at = (root: string, name: string, mtime: number) =>
      put(path.join(root, 'thoughts', 'shared', 'handoffs', 's', `${name}_aaaaaaaa.yaml`), 'goal: x\n', mtime);
    at(one, 'a', NOW - 500);
    const newest = at(two, 'b', NOW - 100);
    at(two, 'c', NOW - 300);
    expect(freshHandoff([one, two], SID, NOW - 1000)).toBe(newest);
    expect(freshHandoff([two, one], SID, NOW - 1000)).toBe(newest);
  });
  it('H71: an error line of the engine is not the running task', () => {
    const tail = [
      reply([{ type: 'text', text: 'I repair the parser now' }], 'claude-opus-5-5', 370_000),
      reply([{ type: 'text', text: 'Prompt is too long' }], '<synthetic>', 0),
    ].join('\n');
    const y = yamlOfCode(temp(), tail);
    expect(y).toContain('now: "I repair the parser now"');
    expect(y).not.toContain('Prompt is too long');
  });
  it('H72: the files list holds paths, without the status letters of git', () => {
    const cwd = temp();
    spawnSync('git', ['init', '-q'], { cwd });
    fs.writeFileSync(path.join(cwd, 'notes.txt'), 'x');
    const y = yamlOfCode(cwd, reply([]));
    expect(y).toContain('notes.txt');
    expect(y).not.toContain('?? ');
  }, 30_000);
});
