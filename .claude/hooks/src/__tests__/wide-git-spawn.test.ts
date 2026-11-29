/**
 * Card decision-gate-git-read-cache (re-scoped to the test fixtures, Dave's taps 2026-11-29: "Re-scope to the test fixtures" and
 * "Yes, widen it in tests").
 *
 * The gate runs every git read with a 2000 ms limit (GIT_TIMEOUT_MS). The three real-git decision-gate files make 186 to 221 gate reads each
 * (a spy, .claudedocs/e2e-hooks-flake-git-under-load/91-*). On a stalled machine one read passes 2 s and the row fails with
 * "spawnSync git ETIMEDOUT" although the gate is right. The tests pass their own spawn seam to realDeps, so that seam widens the limit of
 * the REAL git child. The hook source, GIT_TIMEOUT_MS, HOOK_BUDGET_MS and GATE_TOTAL_MS stay as they are.
 *
 * W1  the wrapper gives the real child at least 15 s when the gate asks for less                 -> widening removed or lowered
 * W2  a limit above 15 s stays, and a read with no limit gets none                               -> the wrapper overwrites every timeout
 * W3  every other option goes through (cwd, env, maxBuffer) and so does the result               -> an option or the result is dropped
 * W4  the three real-git files use the wrapper                                                   -> a file goes back to the bare spawn
 * P1  the gate itself still gives each read 2000 ms and still fails closed on ETIMEDOUT          -> the hook source, not the tests, changed
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { handle, makeGit, realDeps } from '../decision-gate.js';
import { WIDE_GIT_TIMEOUT_MS, wideGitSpawn } from './wide-git-spawn.js';

type Opts = { cwd?: string; encoding: 'utf8'; timeout?: number; windowsHide?: boolean; maxBuffer?: number };
type Res = { status: number | null; stdout?: string | null; error?: Error };

const recorder = (): { seen: Opts[]; spawn: (cmd: string, args: string[], o: Opts) => Res } => {
  const seen: Opts[] = [];
  return { seen, spawn: (_cmd, _args, o) => { seen.push(o); return { status: 0, stdout: 'out' }; } };
};

describe('W: the wider git limit of the tests', () => {
  it('W1: the gate limit of 2000 ms becomes 15 s for the real child', () => {
    const r = recorder();
    wideGitSpawn(r.spawn)('git', ['status'], { cwd: '/x', encoding: 'utf8', timeout: 2000 });
    expect(WIDE_GIT_TIMEOUT_MS).toBe(15_000);
    expect(r.seen[0].timeout).toBe(15_000);
  });
  it('W2: a larger limit stays, and a read with no limit gets none', () => {
    const r = recorder();
    const wide = wideGitSpawn(r.spawn);
    wide('git', ['a'], { encoding: 'utf8', timeout: 40_000 });
    wide('git', ['b'], { encoding: 'utf8' });
    expect(r.seen[0].timeout).toBe(40_000);
    expect(r.seen[1].timeout).toBeUndefined();
  });
  it('W3: the other options and the result pass through', () => {
    const r = recorder();
    const out = wideGitSpawn(r.spawn)('git', ['log'], { cwd: '/y', encoding: 'utf8', timeout: 2000, windowsHide: true, maxBuffer: 123 });
    expect(r.seen[0]).toEqual({ cwd: '/y', encoding: 'utf8', timeout: 15_000, windowsHide: true, maxBuffer: 123 });
    expect(out).toEqual({ status: 0, stdout: 'out' });
  });
  // Change that breaks it: a real-git file goes back to realDeps() or to a bare spawnSync seam, and its ETIMEDOUT flake returns.
  it.each(['decision-gate-app-repos-git', 'decision-gate-app-repos-roundtrip', 'decision-gate-app-repos-chain'])('W4: %s runs the real git through wideGitSpawn', (name) => {
    const src = readFileSync(join(__dirname, `${name}.test.ts`), 'utf8');
    expect(src).toMatch(/from '\.\/wide-git-spawn\.js'/);
    expect(src).toMatch(/realDeps\(\{[^}]*spawn:/);
  });
});

describe('P1: the wider limit of the tests hides no gate behaviour', () => {
  // Change that breaks it: GIT_TIMEOUT_MS is changed in the hook, or makeGit stops passing it, or an ETIMEDOUT stops denying a gated push.
  it('the real makeGit passes the 2000 ms limit of the gate to its spawn', () => {
    const r = recorder();
    makeGit({ spawn: r.spawn, exists: () => true })('/x', ['status']);
    expect(r.seen[0].timeout).toBe(2000);
  });
  it('a read that ends with ETIMEDOUT in the real Deps denies a gated push (fail closed), it is never an allow', () => {
    const limits: (number | undefined)[] = [];
    const spawn = (_cmd: string, _args: string[], o: Opts): Res => {
      limits.push(o.timeout);
      return { status: null, stdout: '', error: Object.assign(new Error('spawnSync git ETIMEDOUT'), { code: 'ETIMEDOUT' }) };
    };
    const config = JSON.stringify({ decisions: { enforce: true, enforcePush: true } });
    const base = realDeps({ spawn, exists: () => true });
    const deps = { ...base, home: '/home/x', readFile: (p: string) => (p.replace(/\\/g, '/').endsWith('/review-router.config.json') ? config : null) };
    const raw = JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git push fork feat' }, cwd: '/work/app', session_id: 's-wide' });
    const o = JSON.parse(handle(raw, deps)).hookSpecificOutput;
    expect(o.permissionDecision).toBe('deny');
    expect(limits.length).toBeGreaterThan(0);
    expect(new Set(limits)).toEqual(new Set([2000]));
  });
});
