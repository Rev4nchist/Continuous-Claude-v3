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
 * RED at 44458576 (before the code): handlePost and the Deps fields decisionReserve / decisionSettle did not exist, and handle() spent at the allow.
 * The rows run with decisions.spendAfterCreate true in the home copy of the config (S13: false and absent; S21: the folder copy alone turns nothing on).
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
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
// The one create form main accepts (card stamp-check-in-decision-gate): gh pr create is refused before the tap is reserved.
const CREATE = `gh api repos/Rev4nchist/Continuous-Claude-v3/pulls -X POST -f head=feat/x -f base=main -f title=t -F draft=true -F body=@${BODY_ARG}`;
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
    decisionUse: (): { ok: boolean } => { throw new Error('spent at the allow'); },
    // Seat ruling 17:37: the guard decision log says whether any PreToolUse hook denied that tool_use_id. The test double answers from a set.
    guardDenied: (toolUseId: string) => s.denied.has(toolUseId),
    decisionReserve: (t: { toolUseId: string; now: number; voidIf?: (id: string) => boolean }) => {
      if (!s.tapLeft) return { ok: false, reason: 'no-decision' };
      if (s.reserved && t.now - s.reserved.at < TEN_MIN && !(t.voidIf?.(s.reserved.toolUseId) ?? false)) return { ok: false, reason: 'reserved' };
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

const HOME = '/work/home';
const config = (flag: boolean | 'absent', more: Record<string, unknown> = {}) => JSON.stringify({ decisions: { ...more, ...(flag === 'absent' ? {} : { spendAfterCreate: flag }) } });

/** `flag` is decisions.spendAfterCreate in the home copy of the config: true turns reserve-then-spend on (critic H2). `folderFlag` is the same key in the copy of the folder of the command. */
function deps(st: ReturnType<typeof store>, flag: boolean | 'absent' = true, folderFlag: boolean | 'absent' = flag): Deps {
  const fileText = (p: string): string => {
    const file = p.replace(/\\/g, '/');
    if (file.endsWith(`${HOME}/continuous-claude/review-router.config.json`)) return config(flag);
    return file.endsWith(`${ROOT}/review-router.config.json`) ? config(folderFlag, { enforce: true }) : flagStamp;
  };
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
    readFile: (p: string) => (p === BODY_PATH ? BODY_TEXT : fileText(p)),
    now: () => st.s.now,
    env: { USERPROFILE: HOME },
    decisionRead: st.decisionRead,
    decisionUse: st.decisionUse,
    decisionReserve: st.decisionReserve,
    decisionSettle: st.decisionSettle,
    guardDenied: st.guardDenied,
  } as unknown as Deps;
}

const pre = (id: string) => JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: id, session_id: 'ts', tool_input: { command: CREATE }, cwd: ROOT });
const post = (id: string, response: Record<string, unknown>) => JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: id, session_id: 'ts', tool_input: { command: CREATE }, tool_response: response, cwd: ROOT });
const verdict = (raw: string, st: ReturnType<typeof store>, flag: boolean | 'absent' = true): string => JSON.parse(handle(raw, deps(st, flag)) || '{}').hookSpecificOutput?.permissionDecision ?? 'allow';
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

  it('S13: without decisions.spendAfterCreate the tap is spent at the allow, as before (nothing would spend a reservation until PostToolUse is registered)', () => {
    // Breaks when: reserve runs with the flag off or absent (critic and aegis H2: every allow would reserve, nothing would spend, the tap would free itself after 10 minutes).
    for (const flag of [false, 'absent' as const]) {
      const st = store();
      st.decisionUse = () => { st.s.spent += 1; st.s.tapLeft = false; return { ok: true }; };
      expect(verdict(pre('t1'), st, flag), String(flag)).toBe('allow');
      expect(st.s.reserved).toBeNull();
      expect(st.s.spent).toBe(1);
      expect(verdict(pre('t2'), st, flag), String(flag)).toBe('deny');
    }
  });

  it('S14: with the flag on and no tool_use_id the create is refused and nothing is spent or reserved', () => {
    // Breaks when: the fallback spends beside a live reservation (critic M4: one tap, two PRs).
    const st = store();
    // A counting decisionUse: the old fallback (decisionUse when there is no id) would spend here. The default double throws, which a catch turns into the same deny and hides the regression (closing critic, S14).
    let usedAtAllow = 0;
    st.decisionUse = () => { usedAtAllow += 1; return { ok: true }; };
    expect(verdict(pre('t1'), st)).toBe('allow');
    const noId = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', session_id: 'ts', tool_input: { command: CREATE }, cwd: ROOT });
    const out = JSON.parse(handle(noId, deps(st)) || '{}').hookSpecificOutput;
    expect(out.permissionDecision).toBe('deny');
    expect(usedAtAllow).toBe(0);
    expect(st.s.spent).toBe(0);
    expect(st.s.reserved?.toolUseId).toBe('t1');
  });

  it('S19: a settle that fails is logged; a Post for a call with no reservation is not (critic M3)', () => {
    // Breaks when: handlePost drops the settle result (a lost spend would leave no trace).
    const errors: string[] = [];
    const base = deps(store());
    const asDeps = (reason: string): Deps => ({ ...base, decisionSettle: () => ({ ok: false, reason }), logError: (m: string) => { errors.push(m); } }) as unknown as Deps;
    const raw = post('t1', { stdout: 'https://github.com/Rev4nchist/Continuous-Claude-v3/pull/9' });
    (gate as unknown as { handlePost: (r: string, d: Deps) => string }).handlePost(raw, asDeps('store'));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/store/);
    (gate as unknown as { handlePost: (r: string, d: Deps) => string }).handlePost(raw, asDeps('no-reservation'));
    expect(errors).toHaveLength(1);
  });

  it('S15: a create refused because another create holds the tap says so, and does not send the builder to Dave', () => {
    // Breaks when: the "reserved" refusal reuses the "store busy or decision gone" text (critic M5).
    const st = store();
    verdict(pre('t1'), st);
    const out = JSON.parse(handle(pre('t2'), deps(st)) || '{}').hookSpecificOutput;
    expect(out.permissionDecision).toBe('deny');
    expect(out.permissionDecisionReason).toMatch(/another create holds/);
    expect(out.permissionDecisionReason).not.toMatch(/ask Dave/);
  });

  it('S16: the payloads Claude Code really sends: PostToolUse with no exit code spends; PostToolUseFailure with an error and no tool_response releases', () => {
    // Breaks when: the settle depends on an exit_code field the real payload does not carry (critic M6). Shapes follow fixtures/correct/posttooluse-bash-exit0.json and posttoolusefailure-bash-exit3.json.
    const ok = store();
    verdict(pre('t1'), ok);
    handlePost(JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: CREATE }, tool_response: { stdout: 'ok', stderr: '', interrupted: false }, cwd: ROOT }), ok);
    expect(ok.s.spent).toBe(1);
    const failed = store();
    verdict(pre('t1'), failed);
    handlePost(JSON.stringify({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: CREATE }, error: 'Exit code 3\ngh: HTTP 500', cwd: ROOT }), failed);
    expect(failed.s.released).toBe(1);
    expect(failed.s.tapLeft).toBe(true);
  });

  it('S17: a failed create whose error shows the URL of a PR that already exists releases the tap; a new PR URL spends it', () => {
    // Breaks when: any PR URL in a failure spends the tap (critic M2).
    const dup = store();
    verdict(pre('t1'), dup);
    handlePost(post('t1', { exit_code: 1, stdout: '', stderr: 'a pull request for branch "feat/x" into branch "main" already exists:\nhttps://github.com/Rev4nchist/Continuous-Claude-v3/pull/7' }), dup);
    expect(dup.s.released).toBe(1);
    const made = store();
    verdict(pre('t1'), made);
    handlePost(JSON.stringify({ hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_use_id: 't1', tool_input: { command: CREATE }, error: 'label failed\nhttps://github.com/Rev4nchist/Continuous-Claude-v3/pull/8', cwd: ROOT }), made);
    expect(made.s.spent).toBe(1);
  });

  it('S18: only a parsed top-level PostToolUse event is routed to handlePost; the words inside tool_input are not', () => {
    // Breaks when: main routes on a regex over the raw text (aegis finding 2: a nested key skipped the whole gate).
    const isPostEvent = (gate as unknown as { isPostEvent: (r: string) => boolean }).isPostEvent;
    expect(isPostEvent(JSON.stringify({ hook_event_name: 'PostToolUse' }))).toBe(true);
    expect(isPostEvent(JSON.stringify({ hook_event_name: 'PostToolUseFailure' }))).toBe(true);
    expect(isPostEvent(JSON.stringify({ hook_event_name: 'PreToolUse', tool_input: { x: { hook_event_name: 'PostToolUse' } } }))).toBe(false);
    expect(isPostEvent('{"hook_event_name":"PostToolUse" garbage')).toBe(false);
    expect(isPostEvent('')).toBe(false);
  });

  it('S20: a create that reserved the tap settles at PostToolUse in any accepted word order (a semicolon in a title before the path)', () => {
    // Breaks when: handlePost reads the command with another reader than the one that let it reserve: the tap stays unspent and pays for a
    // second PR once the reservation is ten minutes old.
    const command = `gh api -f title="fix: a; b" repos/Rev4nchist/Continuous-Claude-v3/pulls -X POST -f head=feat/x -f base=main -F draft=true -F body=@${BODY_ARG}`;
    const st = store();
    expect(verdict(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 't1', session_id: 'ts', tool_input: { command }, cwd: ROOT }), st)).toBe('allow');
    expect(st.s.reserved?.toolUseId).toBe('t1');
    handlePost(JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 't1', tool_input: { command }, tool_response: { exit_code: 0, stdout: '' }, cwd: ROOT }), st);
    expect(st.s.spent).toBe(1);
  });

  it('S21: decisions.spendAfterCreate in the folder of the command turns nothing on; only the home copy does', () => {
    // Breaks when: a branch turns reserve-then-spend on for itself with no PostToolUse registration: every ten minutes the tap pays for one more PR.
    const st = store();
    st.decisionUse = () => { st.s.spent += 1; st.s.tapLeft = false; return { ok: true }; };
    const out = JSON.parse(handle(pre('t1'), deps(st, 'absent', true)) || '{}').hookSpecificOutput;
    expect(out?.permissionDecision ?? 'allow').toBe('allow');
    expect(st.s.reserved).toBeNull();
    expect(st.s.spent).toBe(1);
  });

  it('S22: a Desktop Commander answer that says the process still runs spends the tap: one tap, one pull request', () => {
    // Breaks when: a running answer keeps the tap. No later event settles that row, so after ten minutes the same tap pays for a second create.
    const st = store();
    const tool = 'mcp__plugin_desktop-commander_desktop-commander__start_process';
    const call = (event: string, more: Record<string, unknown> = {}) => JSON.stringify({ hook_event_name: event, tool_name: tool, tool_use_id: 't1', session_id: 'ts', tool_input: { command: CREATE }, cwd: ROOT, ...more });
    expect(verdict(call('PreToolUse'), st)).toBe('allow');
    expect(st.s.reserved?.toolUseId).toBe('t1');
    // The answer text of Desktop Commander's start_process for a process that has not ended.
    const running = [{ type: 'text', text: 'Process started with PID 4321 (shell: powershell.exe)\nInitial output:\n\n\u23f3 Process is running. Use read_process_output to get more output.' }];
    handlePost(call('PostToolUse', { tool_response: running }), st);
    expect(st.s.spent).toBe(1);
    expect(st.s.tapLeft).toBe(false);
  });

  it('S23: a Desktop Commander answer is a list of text parts: an "already exists" refusal in it spends nothing', () => {
    // Breaks when: the reader takes only top-level strings, so the list reads as empty and a refused create costs the tap.
    const st = store();
    const tool = 'mcp__plugin_desktop-commander_desktop-commander__start_process';
    const call = (event: string, more: Record<string, unknown> = {}) => JSON.stringify({ hook_event_name: event, tool_name: tool, tool_use_id: 't1', session_id: 'ts', tool_input: { command: CREATE }, cwd: ROOT, ...more });
    expect(verdict(call('PreToolUse'), st)).toBe('allow');
    const refused = [{ type: 'text', text: 'Process started with PID 7 (shell: powershell.exe)\nInitial output:\nA pull request already exists: https://github.com/Rev4nchist/Continuous-Claude-v3/pull/9' }];
    handlePost(call('PostToolUse', { tool_response: refused }), st);
    expect(st.s.spent).toBe(0);
    expect(st.s.tapLeft).toBe(true);
  });

  it('S9: a Post for another tool_use_id settles nothing', () => {
    // Breaks when: any Post spends the one reservation.
    const st = store();
    verdict(pre('t1'), st);
    handlePost(post('other', { exit_code: 0, stdout: '' }), st);
    expect(st.s.spent).toBe(0);
    expect(st.s.reserved?.toolUseId).toBe('t1');
  });

  it('S24: a settle note that cannot be read: the deny names the note file and the guard log holds its name', () => {
    // Breaks when: the gate says the store was busy, so Dave is asked again and again while one file blocks every create.
    const name = `cli-skip-reservations.json.settle-${'f'.repeat(32)}`;
    const dir = mkdtempSync(join(tmpdir(), 'bad-note-'));
    const log = join(dir, 'guard.jsonl');
    const before = process.env.CCV3_GUARD_DECISIONS_LOG;
    process.env.CCV3_GUARD_DECISIONS_LOG = log;
    try {
      const d = { ...deps(store()), decisionReserve: () => ({ ok: false, reason: 'note', note: resolve('/work/state', name) }) } as unknown as Deps;
      const out = JSON.parse(handle(pre('t1'), d) || '{}').hookSpecificOutput;
      expect(out?.permissionDecision).toBe('deny');
      expect(out?.permissionDecisionReason).toContain(name);
      expect(out?.permissionDecisionReason).not.toContain('store was busy');
      // The note can be the only record of a tap that is still owed: the text never asks to remove it first.
      expect(out?.permissionDecisionReason).toContain('Run the command again one time. If it stays, the seat reads the note first and settles the tap; nobody removes it before that');
      expect(out?.permissionDecisionReason).not.toContain('ask Dave to remove it');
      expect(readFileSync(log, 'utf8')).toContain(name);
    } finally {
      if (before === undefined) delete process.env.CCV3_GUARD_DECISIONS_LOG; else process.env.CCV3_GUARD_DECISIONS_LOG = before;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
