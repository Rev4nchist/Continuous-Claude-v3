/**
 * rule-router: a block that only loads a rule into a context is logged as a rule load, apart from a real refusal.
 *
 * Card rule-router-mark-per-session (Dave's tap 2026-11-29, "Log them as rule loads"). Log read, window 2026-11-24 to
 * 2026-11-29: the main-thread lane-board denies equal the compact re-arms plus one per session, and each fresh subagent is
 * blocked once. The full rule (about 28,000 characters) reaches a lost context only through a deny reason, because an
 * inject over 10,000 characters arrives as a short preview. So these blocks stay. They get a field in the fire log row:
 * `ruleLoad`, one of `first-block`, `after-rearm`, `subagent`. A block with no known cause has no such field.
 * NO BEHAVIOR CHANGE: what is blocked, injected or shown stays as it was.
 *
 * Ways it can fail (one test each):
 *  L1. The first block of the main thread has no field, or a wrong value.
 *  L2. The block after a compact re-arm has no field, or says first-block.
 *  L3. A second compact gives a block with no field (the epoch of the re-arm is lost).
 *  L4. The first block of a subagent has no field, or a wrong value.
 *  L5. A block with no known cause (the shown marker is gone with no re-arm) carries a field, so a real refusal is hidden.
 *  L6. An inject row (a subagent after the session block) carries the field.
 *  L7. The re-arm row carries the field.
 *  L8. A block after a compact stops blocking, or its reason loses the full rule text (behavior change).
 *  L9. The built hook, fed real payloads, writes the field: after a compact, on a subagent first block, and none on a repeat with no cause.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync, unlinkSync } from 'fs';
import { execFileSync } from 'child_process';
import { tmpdir } from 'os';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { run } from '../rule-router.js';

let root: string;
let rules: string;
let state: string;
let fireLog: string;
let out: string[];
const saved: Record<string, string | undefined> = {};
const ENV_KEYS = ['CLAUDE_RULES_ONDEMAND_DIR', 'CLAUDE_RULE_ROUTER_STATE_DIR', 'CLAUDE_RULE_ROUTER_LOG', 'CCV3_GUARD_DECISIONS_LOG', 'CLAUDE_AGENT_ID'];

const MANIFEST = {
  rules: [
    { id: 'block-a', files: ['block-a.md'], mode: 'deny-first', command: ['^alpha\\b'] },
    { id: 'gate-s', files: ['gate-s.md'], mode: 'deny-first', subagent: 'block', command: ['^sigma\\b'] },
  ],
};

const call = (command: string, session: string, agent?: string): string =>
  JSON.stringify({ session_id: session, tool_name: 'Bash', tool_input: { command }, ...(agent ? { agent_id: agent } : {}) });
const rearm = (session: string, source = 'compact'): string => JSON.stringify({ session_id: session, hook_event_name: 'SessionStart', source });

function fire(payload: string): { kind: 'deny' | 'inject' | 'none'; text: string } {
  out = [];
  run(payload);
  const j = JSON.parse(out[out.length - 1] || '{}');
  const h = j.hookSpecificOutput || {};
  if (h.permissionDecision === 'deny') return { kind: 'deny', text: h.permissionDecisionReason };
  if (h.additionalContext) return { kind: 'inject', text: h.additionalContext };
  return { kind: 'none', text: '' };
}

type Row = { kind: string; rules: string[]; agent: string; ruleLoad?: string };
const rows = (): Row[] => (existsSync(fireLog) ? readFileSync(fireLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const last = (): Row => rows()[rows().length - 1] as Row;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'rule-router-load-'));
  rules = join(root, 'rules');
  state = join(root, 'state');
  fireLog = join(root, 'fires.jsonl');
  mkdirSync(rules, { recursive: true });
  writeFileSync(join(rules, 'manifest.json'), JSON.stringify(MANIFEST));
  writeFileSync(join(rules, 'block-a.md'), 'RULE-A-BODY');
  writeFileSync(join(rules, 'gate-s.md'), 'RULE-S-BODY');
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  delete process.env.CLAUDE_AGENT_ID;
  process.env.CLAUDE_RULES_ONDEMAND_DIR = rules;
  process.env.CLAUDE_RULE_ROUTER_STATE_DIR = state;
  process.env.CLAUDE_RULE_ROUTER_LOG = fireLog;
  process.env.CCV3_GUARD_DECISIONS_LOG = join(root, 'guard.jsonl');
  out = [];
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { out.push(a.map(String).join(' ')); });
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  rmSync(root, { recursive: true, force: true });
});

describe('the rule-load field on a block', () => {
  it('L1. the first block of the main thread says first-block', () => {
    expect(fire(call('alpha one', 's1')).kind).toBe('deny');
    expect(last().kind).toBe('deny');
    expect(last().ruleLoad).toBe('first-block');
  });

  it('L2. the block after a compact says after-rearm', () => {
    fire(call('alpha one', 's1'));
    fire(rearm('s1'));
    expect(fire(call('alpha two', 's1')).kind).toBe('deny');
    expect(last().ruleLoad).toBe('after-rearm');
  });

  it('L3. every later compact gives another after-rearm block', () => {
    fire(call('alpha one', 's1'));
    const got: Array<string | undefined> = [];
    for (let i = 0; i < 3; i++) { fire(rearm('s1')); fire(call('alpha again', 's1')); got.push(last().ruleLoad); }
    expect(got).toEqual(['after-rearm', 'after-rearm', 'after-rearm']);
  });

  it('L4. the first block of a subagent says subagent', () => {
    expect(fire(call('sigma one', 's1', 'sub-1')).kind).toBe('deny');
    expect(last().ruleLoad).toBe('subagent');
  });

  it('L5. a block with no known cause has no field (the shown marker is gone and no compact ran)', () => {
    fire(call('alpha one', 's1'));
    for (const d of readdirSync(state)) {
      const dir = join(state, d);
      if (d.startsWith('rule-router-s1-main')) for (const f of readdirSync(dir)) unlinkSync(join(dir, f));
    }
    expect(fire(call('alpha two', 's1')).kind).toBe('deny');
    expect(last().kind).toBe('deny');
    expect(last().ruleLoad).toBeUndefined();
  });

  it('L6. an inject row has no field', () => {
    fire(call('alpha one', 's1'));
    expect(fire(call('alpha two', 's1', 'sub-1')).kind).toBe('inject');
    expect(last().kind).toBe('inject');
    expect(last().ruleLoad).toBeUndefined();
  });

  it('L7. the re-arm row has no field', () => {
    fire(call('alpha one', 's1'));
    fire(rearm('s1'));
    expect(last().kind).toBe('rearm');
    expect(last().ruleLoad).toBeUndefined();
  });

  it('L8. behavior is unchanged: the block after a compact still denies with the full rule text', () => {
    fire(call('alpha one', 's1'));
    fire(rearm('s1'));
    const r = fire(call('alpha two', 's1'));
    expect(r.kind).toBe('deny');
    expect(r.text).toContain('RULE-A-BODY');
    expect(fire(call('alpha three', 's1')).kind).toBe('none');
  });
});

describe('the built hook', () => {
  const dist = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'dist', 'rule-router.mjs');

  function built(payload: string): Row {
    const env = { ...process.env, CLAUDE_RULES_ONDEMAND_DIR: rules, CLAUDE_RULE_ROUTER_STATE_DIR: state, CLAUDE_RULE_ROUTER_LOG: fireLog, CCV3_GUARD_DECISIONS_LOG: join(root, 'guard.jsonl') };
    delete (env as Record<string, string | undefined>).CLAUDE_AGENT_ID;
    execFileSync(process.execPath, [dist], { input: payload, env, encoding: 'utf8' });
    return last();
  }

  it('L9. real payloads give the field after a compact and on a subagent first block, and none on a repeat with no cause', () => {
    expect(existsSync(dist)).toBe(true);
    expect(built(call('alpha one', 'b1')).ruleLoad).toBe('first-block');
    built(rearm('b1'));
    expect(built(call('alpha two', 'b1')).ruleLoad).toBe('after-rearm');
    expect(built(call('sigma one', 'b1', 'sub-9')).ruleLoad).toBe('subagent');
    // A block with no known cause: the shown marker of the main thread is gone, no compact ran.
    for (const d of readdirSync(state)) if (d.startsWith('rule-router-b1-main')) for (const f of readdirSync(join(state, d))) unlinkSync(join(state, d, f));
    const repeat = built(call('alpha three', 'b1'));
    expect(repeat.kind).toBe('deny');
    expect(repeat.ruleLoad).toBeUndefined();
  });
});
