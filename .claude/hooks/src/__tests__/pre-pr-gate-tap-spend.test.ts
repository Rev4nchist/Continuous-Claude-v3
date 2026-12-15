/**
 * pre-pr-gate: Dave's cli-skip tap is reserved at the PreToolUse allow and spent at PostToolUse
 * (card tap-spend-after-create; seat ruling 12-15 17:31 CST; plan .claudedocs/e2e-tap-spend-after-create/01-red-plan.md).
 *
 *   S5 a create that exits non-zero with no PR URL releases the reservation       -> tap usable again
 *   S6 a create that exits 0 or prints a PR URL spends the tap                    -> a later create denies
 *   S7 two creates inside one reservation                                         -> the second denies
 *   S8 a reservation older than 10 minutes expires                                -> a new create reserves again
 *   S9 a Post for another tool_use_id settles nothing
 *
 * RED today: handlePost and the Deps fields decisionReserve / decisionSettle do not exist, and handle() spends at the allow.
 */
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as gate from '../pre-pr-gate.js';
import { handle, type Deps } from '../pre-pr-gate.js';

const NOW = Date.parse('2026-12-15T12:00:00Z');
const HEAD = 'a'.repeat(40);
const ROOT = '/work/ccv3';
const REMOTES = 'fork\thttps://github.com/Rev4nchist/Continuous-Claude-v3.git (fetch)\nfork\thttps://github.com/Rev4nchist/Continuous-Claude-v3.git (push)\n';
const BODY_TEXT = 'default body\n';
const BODY_PATH = resolve('/work/default-body.md');
const BODY_ARG = BODY_PATH.replace(/\\/g, '/');
const CREATE = `gh pr create --body-file ${BODY_ARG}`;
const SKIP_LABEL = 'Skip the CLI review for this head';
const KEY = 'Rev4nchist/Continuous-Claude-v3@feat/x';
const TEN_MIN = 10 * 60_000;
const sha256 = (t: string) => createHash('sha256').update(t).digest('hex');
const flagStamp = JSON.stringify({ head: HEAD, branch: 'feat/x', at: new Date(NOW - 3_600_000).toISOString(), body_sha256: sha256(BODY_TEXT), results: [], cr_skipped: true, cr_skip_reason: 'flag', cr_finished_runs: 0 });

type Reservation = { toolUseId: string; at: number };
/** A store with one tap and a reservation slot. The tap is gone only after a spend. */
function store() {
  const s = { tapLeft: true, reserved: null as Reservation | null, spent: 0, released: 0, now: NOW, denied: new Set<string>() };
  const tapId = `cli-skip\n${KEY}\n${HEAD}`;
  return {
    s,
    decisionRead: (t: { step: string; key: string; head: string }) => {
      const id = `${t.step}\n${t.key}\n${t.head.toLowerCase()}`;
      if (id === `open-pr\n${KEY}\n${HEAD}`) return { label: 'Open draft PR (Recommended)' };
      if (id === tapId && s.tapLeft) return { label: SKIP_LABEL };
      return null;
    },
    // The old spend-at-allow seam must not be used any more.
    decisionUse: () => { throw new Error('spent at the allow'); },
    // Seat ruling 17:37: the guard decision log says whether any PreToolUse hook denied that tool_use_id. The test double answers from a set.
    guardDenied: (toolUseId: string) => s.denied.has(toolUseId),
    decisionReserve: (t: { toolUseId: string; now: number; voidIf?: (id: string) => boolean }) => {
      if (!s.tapLeft) return { ok: false };
      if (s.reserved && t.now - s.reserved.at < TEN_MIN && !(t.voidIf?.(s.reserved.toolUseId) ?? false)) return { ok: false };
      s.reserved = { toolUseId: t.toolUseId, at: t.now };
      return { ok: true };
    },
    decisionSettle: (t: { toolUseId: string; outcome: 'spend' | 'release' }) => {
      if (!s.reserved || s.reserved.toolUseId !== t.toolUseId) return { ok: false };
      s.reserved = null;
      if (t.outcome === 'spend') { s.tapLeft = false; s.spent += 1; } else s.released += 1;
      return { ok: true };
    },
  };
}

function deps(st: ReturnType<typeof store>): Deps {
  return {
    git: (cwd: string, args: string[]) => {
      const key = args.join(' ');
      if (key === 'rev-parse --verify --quiet refs/remotes/fork/main') return { status: 0, stdout: '' };
      if (key === 'show refs/remotes/fork/main:review-router.config.json') return { status: 0, stdout: flagStamp };
      if (key === 'rev-parse --show-toplevel') return { status: 0, stdout: `${cwd}\n` };
      if (key === 'remote -v') return { status: 0, stdout: REMOTES };
      if (key === 'worktree list --porcelain') return { status: 0, stdout: '' };
      if (key === 'rev-parse HEAD') return { status: 0, stdout: `${HEAD}\n` };
      if (key === 'branch --show-current') return { status: 0, stdout: 'feat/x\n' };
      if (args[0] === 'rev-parse' && args[1]?.endsWith('^{commit}')) return { status: 0, stdout: `${HEAD}\n` };
      return { status: 1, stdout: '' };
    },
    readFile: (p: string) => (p === BODY_PATH ? BODY_TEXT : flagStamp),
    now: () => st.s.now,
    env: {},
    decisionRead: st.decisionRead,
    decisionUse: st.decisionUse,
    decisionReserve: st.decisionReserve,
    decisionSettle: st.decisionSettle,
    guardDenied: st.guardDenied,
  } as unknown as Deps;
}

const pre = (id: string) => JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: id, session_id: 'ts', tool_input: { command: CREATE }, cwd: ROOT });
const post = (id: string, response: Record<string, unknown>) => JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: id, session_id: 'ts', tool_input: { command: CREATE }, tool_response: response, cwd: ROOT });
const verdict = (raw: string, st: ReturnType<typeof store>): string => JSON.parse(handle(raw, deps(st)) || '{}').hookSpecificOutput?.permissionDecision ?? 'allow';
const handlePost = (raw: string, st: ReturnType<typeof store>): string => (gate as unknown as { handlePost: (r: string, d: Deps) => string }).handlePost(raw, deps(st));

describe('TS: the cli-skip tap is spent after the create (card tap-spend-after-create)', () => {
  it('S0: the allow reserves the tap and spends nothing', () => {
    // Breaks when: handle() still spends at the PreToolUse allow (the E1 burn path).
    const st = store();
    expect(verdict(pre('t1'), st)).toBe('allow');
    expect(st.s.reserved?.toolUseId).toBe('t1');
    expect(st.s.spent).toBe(0);
    expect(st.s.tapLeft).toBe(true);
  });

  it('S5: a create that exits non-zero with no PR URL releases the reservation, the tap stays usable', () => {
    // Breaks when: a failed gh run (or any later refusal that reaches Post) spends the tap.
    const st = store();
    verdict(pre('t1'), st);
    handlePost(post('t1', { exit_code: 1, stdout: '', stderr: 'gh: boom' }), st);
    expect(st.s.tapLeft).toBe(true);
    expect(st.s.released).toBe(1);
    expect(verdict(pre('t2'), st)).toBe('allow');
  });

  it('S6: exit 0, or a PR URL in stdout, spends the tap; a later create denies', () => {
    // Breaks when: Post never spends (one tap would open any number of PRs).
    for (const response of [{ exit_code: 0, stdout: '' }, { exit_code: 1, stdout: 'https://github.com/Rev4nchist/Continuous-Claude-v3/pull/1130\n' }]) {
      const st = store();
      verdict(pre('t1'), st);
      handlePost(post('t1', response), st);
      expect(st.s.spent).toBe(1);
      expect(verdict(pre('t2'), st)).toBe('deny');
    }
  });

  it('S7: two creates inside one reservation: the second denies and the first stays reserved', () => {
    // Breaks when: reserving does not block a second create before the first Post (seat ruling 17:31).
    const st = store();
    expect(verdict(pre('t1'), st)).toBe('allow');
    expect(verdict(pre('t2'), st)).toBe('deny');
    expect(st.s.reserved?.toolUseId).toBe('t1');
  });

  it('S8: a reservation older than 10 minutes expires and a new create reserves again', () => {
    // Breaks when: a lost PostToolUse (it fails open) locks the tap for good.
    const st = store();
    verdict(pre('t1'), st);
    st.s.now = NOW + TEN_MIN + 1000;
    expect(verdict(pre('t2'), st)).toBe('allow');
    expect(st.s.reserved?.toolUseId).toBe('t2');
    expect(st.s.spent).toBe(0);
  });

  it('S10: a deny is logged for the reserved tool_use_id (decision-gate refused the create): the retry reserves fresh', () => {
    // Breaks when: a refused create (no PostToolUse ever fires) keeps the tap reserved for 10 minutes (the E1 case).
    const st = store();
    expect(verdict(pre('t1'), st)).toBe('allow');
    st.s.denied.add('t1');
    expect(verdict(pre('t2'), st)).toBe('allow');
    expect(st.s.reserved?.toolUseId).toBe('t2');
    expect(st.s.spent).toBe(0);
  });

  it('S11: no deny logged and no Post: a retry inside 10 minutes denies', () => {
    // Breaks when: the void rule treats a missing log row as a deny.
    const st = store();
    verdict(pre('t1'), st);
    st.s.now = NOW + TEN_MIN - 1000;
    expect(verdict(pre('t2'), st)).toBe('deny');
  });

  it('S12: a deny logged for a different tool_use_id does not void the reservation', () => {
    // Breaks when: any logged deny voids any reservation.
    const st = store();
    verdict(pre('t1'), st);
    st.s.denied.add('someone-else');
    expect(verdict(pre('t2'), st)).toBe('deny');
    expect(st.s.reserved?.toolUseId).toBe('t1');
  });

  it('S9: a Post for another tool_use_id settles nothing', () => {
    // Breaks when: any Post spends the one reservation.
    const st = store();
    verdict(pre('t1'), st);
    handlePost(post('other', { exit_code: 0, stdout: '' }), st);
    expect(st.s.spent).toBe(0);
    expect(st.s.reserved?.toolUseId).toBe('t1');
  });
});
