/**
 * rule-router: co-fired inject rules stay under the hook context cap.
 *
 * Card rule-router-inject-cap (seat, Dave's tap 2026-11-29 18:16 CST). Claude Code cuts a hook additionalContext above
 * 10,000 characters to a 2,000 character preview. Two rule pairs fire on one call and join over that size when both are
 * unseen: git-merge with pr-review-loop, and coderabbit-cli with pr-review-loop. The router now caps the injected text at
 * 9,000 bytes: the first rule in full, each later rule as one pointer line.
 *
 * Ways it can fail (one test each):
 *  C1. A co-fired inject pair whose joined text is over 9,000 bytes still comes out over the cap.
 *  C2. The capped text drops the first rule's body, or keeps a later rule's body, or the pointer line lacks the rule name,
 *      the absolute path or "Read this file before you act in its area".
 *  C3. A pair that fits under the cap changes (both bodies stay, no pointer line, same text as before the card).
 *  C4. A deny-first emission is capped (the deny reason is the only carrier of lane-board.md and is never cut).
 *  C5. A rule that came as a pointer is sent again on the next call (it must count as seen).
 *  C6. The two real pairs, built from the real rule files, still join over the cap.
 *  C7. The fire log row does not name the pointed rules.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { run, decide, type RuleEntry } from '../rule-router.js';

const CAP_BYTES = 9000;
const here = dirname(fileURLToPath(import.meta.url));
const REAL_RULES = resolve(here, '..', '..', '..', 'rules-ondemand');

let root: string;
let rules: string;
let state: string;
let fireLog: string;
let out: string[];
const saved: Record<string, string | undefined> = {};
const ENV_KEYS = ['CLAUDE_RULES_ONDEMAND_DIR', 'CLAUDE_RULE_ROUTER_STATE_DIR', 'CLAUDE_RULE_ROUTER_LOG', 'CCV3_GUARD_DECISIONS_LOG', 'CLAUDE_AGENT_ID'];

const pad = (marker: string, bytes: number): string => marker + ' ' + 'x'.repeat(Math.max(0, bytes - marker.length - 1));
const bytes = (s: string): number => Buffer.byteLength(s, 'utf8');

const MANIFEST = {
  rules: [
    { id: 'core-p', files: ['core-p.md'], mode: 'inject', command: ['^theta\\b'] },
    { id: 'big-q', files: ['big-q.md'], mode: 'inject', command: ['^theta\\b'] },
    { id: 'mid-r', files: ['mid-r.md'], mode: 'inject', command: ['^theta\\b'] },
    { id: 'small-s', files: ['small-s.md'], mode: 'inject', command: ['^under\\b'] },
    { id: 'small-t', files: ['small-t.md'], mode: 'inject', command: ['^under\\b'] },
    { id: 'block-a', files: ['block-a.md'], mode: 'deny-first', command: ['^alpha\\b'] },
    { id: 'block-b', files: ['block-b.md'], mode: 'inject', command: ['^alpha\\b'] },
  ],
};

const call = (command: string, session: string): string =>
  JSON.stringify({ session_id: session, tool_name: 'Bash', tool_input: { command } });

function fire(payload: string): { kind: 'deny' | 'inject' | 'none'; text: string } {
  out = [];
  run(payload);
  const j = JSON.parse(out[out.length - 1] || '{}');
  const h = j.hookSpecificOutput || {};
  if (h.permissionDecision === 'deny') return { kind: 'deny', text: h.permissionDecisionReason };
  if (h.additionalContext) return { kind: 'inject', text: h.additionalContext };
  return { kind: 'none', text: '' };
}

const rulePath = (f: string): string => join(rules, f).replace(/\\/g, '/');

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'rule-router-cap-'));
  rules = join(root, 'rules');
  state = join(root, 'state');
  fireLog = join(root, 'fires.jsonl');
  mkdirSync(rules, { recursive: true });
  writeFileSync(join(rules, 'manifest.json'), JSON.stringify(MANIFEST));
  writeFileSync(join(rules, 'core-p.md'), pad('BODY-P', 4500));
  writeFileSync(join(rules, 'big-q.md'), pad('BODY-Q', 7900));
  writeFileSync(join(rules, 'mid-r.md'), pad('BODY-R', 3000));
  writeFileSync(join(rules, 'small-s.md'), pad('BODY-S', 2500));
  writeFileSync(join(rules, 'small-t.md'), pad('BODY-T', 2500));
  writeFileSync(join(rules, 'block-a.md'), pad('BODY-A', 12000));
  writeFileSync(join(rules, 'block-b.md'), pad('BODY-B', 3000));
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

describe('co-fired inject rules over the cap', () => {
  it('C1. three rules that join over 9,000 bytes come out at 9,000 bytes or fewer', () => {
    const r = fire(call('theta go', 's1'));
    expect(r.kind).toBe('inject');
    expect(bytes(r.text)).toBeLessThanOrEqual(CAP_BYTES);
  });

  it('C2. the first rule keeps its full body; each later rule is one pointer line with name, path and instruction', () => {
    const r = fire(call('theta go', 's1'));
    expect(r.text).toContain('BODY-P');
    expect(r.text).not.toContain('BODY-Q');
    expect(r.text).not.toContain('BODY-R');
    for (const [id, file] of [['big-q', 'big-q.md'], ['mid-r', 'mid-r.md']]) {
      const line = r.text.split('\n').find((l) => l.includes(rulePath(file))) ?? '';
      expect(line).toContain(id);
      expect(line).toContain('Read this file before you act in its area');
    }
  });

  it('C5. a rule that came as a pointer is seen: the next call gives nothing', () => {
    fire(call('theta go', 's1'));
    expect(fire(call('theta again', 's1')).kind).toBe('none');
  });

  it('C7. the fire log row names every rule of the call, pointed or not', () => {
    fire(call('theta go', 's1'));
    const row = JSON.parse(readFileSync(fireLog, 'utf8').trim().split('\n').pop() || '{}');
    expect(JSON.stringify(row)).toContain('core-p');
    expect(JSON.stringify(row)).toContain('big-q');
    expect(JSON.stringify(row)).toContain('mid-r');
  });
});

describe('what the cap leaves alone', () => {
  it('C3. a pair under the cap keeps both full bodies and gets no pointer line', () => {
    const r = fire(call('under go', 's1'));
    expect(r.text).toContain('BODY-S');
    expect(r.text).toContain('BODY-T');
    expect(r.text).not.toContain('Read this file before you act in its area');
  });

  it('C4. a deny-first reason is never capped and keeps the full body of every rule', () => {
    const r = fire(call('alpha go', 's1'));
    expect(r.kind).toBe('deny');
    expect(r.text).toContain('BODY-A');
    expect(r.text).toContain('BODY-B');
    expect(bytes(r.text)).toBeGreaterThan(CAP_BYTES);
  });
});

describe('the two real pairs', () => {
  const entry = (id: string): RuleEntry => {
    const manifest = JSON.parse(readFileSync(join(REAL_RULES, 'manifest.json'), 'utf8')) as { rules: RuleEntry[] };
    const found = manifest.rules.find((r) => r.id === id);
    if (!found) throw new Error(`no manifest entry ${id}`);
    return found;
  };

  // The router matches in manifest order: git-merge, then pr-review-loop, then coderabbit-cli.
  it.each([['git-merge', 'pr-review-loop'], ['pr-review-loop', 'coderabbit-cli']])('C6. %s with %s comes out at 9,000 bytes or fewer', (a, b) => {
    const d = decide([entry(a), entry(b)], [], REAL_RULES);
    expect(d.kind).toBe('inject');
    expect(bytes(d.text)).toBeLessThanOrEqual(CAP_BYTES);
    expect(d.ids).toEqual([a, b]);
  });
});
