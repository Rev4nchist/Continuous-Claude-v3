/**
 * pre-pr-gate reads the create the way decision-gate reads it (card tap-used-on-refused-create, counsel 1851 T1 to T3, Dave's pick 12-15 19:05:
 * one shared reader, shared/create-read.ts). The checkout is feat/x and holds the stamp and the taps of feat/x only. A create that names another head,
 * or that decision-gate cannot read, must neither use the tap nor allow.
 *
 *   P1 echo prefix: `echo Starting pr create && gh pr create --head feat/y ...`  (the create is the second command)
 *   P2 the alias `gh pr new -H feat/y`
 *   P3 a redirect before the head: `gh pr create --body-file B 2>&1 --head feat/y`
 *   P4 a wrapper: `bash -c "gh pr create -H feat/y ..."` (decision-gate refuses a create run by another program)
 *   P5 a title that holds --head=: one real head, so the create is allowed and the tap is used once
 *   P6 the same head twice, once with an owner prefix: two values for decision-gate
 *   P7 an empty head
 *   P8 the real heads of a plain create still work (control)
 */
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { handle, type Deps } from '../pre-pr-gate.js';

const NOW = Date.parse('2026-12-15T12:00:00Z');
const HEAD = 'a'.repeat(40);
const ROOT = '/work/ccv3';
const REMOTES = 'fork\thttps://github.com/Rev4nchist/Continuous-Claude-v3.git (fetch)\nfork\thttps://github.com/Rev4nchist/Continuous-Claude-v3.git (push)\n';
const BODY_TEXT = 'default body\n';
const BODY_PATH = resolve('/work/default-body.md');
const BODY_ARG = BODY_PATH.replace(/\\/g, '/');
const SKIP_LABEL = 'Skip the CLI review for this head';
const OPEN_LABEL = 'Open draft PR (Recommended)';
const KEY = 'Rev4nchist/Continuous-Claude-v3@feat/x';
const sha256 = (t: string) => createHash('sha256').update(t).digest('hex');
const stamp = JSON.stringify({ head: HEAD, branch: 'feat/x', at: new Date(NOW - 3_600_000).toISOString(), body_sha256: sha256(BODY_TEXT), results: [], cr_skipped: true, cr_skip_reason: 'flag', cr_finished_runs: 0 });

/** A stamp of a finished CLI review (no skip): the normal path, where no tap is read at all. */
const normalStamp = JSON.stringify({ head: HEAD, branch: 'feat/x', at: new Date(NOW - 3_600_000).toISOString(), body_sha256: sha256(BODY_TEXT), results: [] });
const DC_TOOL = 'mcp__plugin_desktop-commander_desktop-commander__start_process';

function run(command: string, tool = 'Bash', stampText = stamp, currentBranch = 'feat/x'): { verdict: string; used: string[]; reason: string } {
  const rows: Record<string, { label: string; at: string }> = {
    [`cli-skip\n${KEY}\n${HEAD}`]: { label: SKIP_LABEL, at: new Date(NOW).toISOString() },
    [`open-pr\n${KEY}\n${HEAD}`]: { label: OPEN_LABEL, at: new Date(NOW).toISOString() },
  };
  const used: string[] = [];
  const deps = {
    git: (cwd: string, args: string[]) => {
      const key = args.join(' ');
      if (key === 'rev-parse --verify --quiet refs/remotes/fork/main') return { status: 0, stdout: '' };
      if (key === 'show refs/remotes/fork/main:review-router.config.json') return { status: 0, stdout: stampText };
      if (key === 'rev-parse --show-toplevel') return { status: 0, stdout: `${cwd}\n` };
      if (key === 'remote -v') return { status: 0, stdout: REMOTES };
      if (key === 'worktree list --porcelain') return { status: 0, stdout: '' };
      if (key === 'rev-parse HEAD') return { status: 0, stdout: `${HEAD}\n` };
      if (key === 'branch --show-current') return { status: 0, stdout: currentBranch === '' ? '\n' : `${currentBranch}\n` };
      if (args[0] === 'rev-parse' && args[1]?.endsWith('^{commit}')) return { status: 0, stdout: `${HEAD}\n` };
      return { status: 1, stdout: '' };
    },
    readFile: (p: string) => (p === BODY_PATH ? BODY_TEXT : p.replace(/\\/g, '/').endsWith(`${ROOT}/review-router.config.json`) ? JSON.stringify({ decisions: { enforce: true } }) : stampText),
    now: () => NOW,
    env: {},
    decisionRead: (t: { step: string; key: string; head: string }) => rows[`${t.step}\n${t.key}\n${t.head.toLowerCase()}`] ?? null,
    decisionUse: (t: { step: string; key: string; head: string }) => { used.push(`${t.step}\n${t.key}\n${t.head}`); return { ok: true }; },
  } as unknown as Deps;
  const out = JSON.parse(handle(JSON.stringify({ tool_name: tool, session_id: 'ks-parity', tool_input: { command }, cwd: ROOT }), deps) || '{}');
  return { verdict: out.hookSpecificOutput?.permissionDecision ?? 'allow', used, reason: out.hookSpecificOutput?.permissionDecisionReason ?? '' };
}

describe('P: pre-pr-gate and decision-gate read the same create', () => {
  const B = `--body-file ${BODY_ARG}`;

  it('P1: an echo before the create does not make the echo the create (counsel T1, prefix capture)', () => {
    // Breaks when: pre-pr-gate takes the first segment that holds the words "pr create" (the echo), reads no head, and checks the checkout feat/x for a create of feat/y.
    const r = run(`echo Starting pr create && gh pr create --draft --head feat/y ${B}`);
    expect(r.verdict).toBe('deny');
    expect(r.used).toEqual([]);
  });

  it('P2: gh pr new is a create (counsel T1, alias miss)', () => {
    // Breaks when: the alias is not read, so -H feat/y is ignored and the tap of feat/x pays for feat/y.
    const r = run(`gh pr new --draft -H feat/y ${B}`);
    expect(r.verdict).toBe('deny');
    expect(r.used).toEqual([]);
  });

  it('P3: a redirect before the head does not hide the head (counsel T1, redirect split)', () => {
    // Breaks when: the reader cuts the command at the lone & of 2>&1, so --head feat/y after it is never seen.
    const r = run(`gh pr create --draft ${B} 2>&1 --head feat/y`);
    expect(r.verdict).toBe('deny');
    expect(r.used).toEqual([]);
  });

  it('P4: a create run by another program (bash -c) is not read as a plain create (counsel T1, nested shell)', () => {
    // Breaks when: the words inside the -c payload are read as the create of this checkout. decision-gate refuses a create it cannot read whole; so must the tap path.
    const r = run(`bash -c "gh pr create --draft -H feat/y ${B}"`);
    expect(r.verdict).toBe('deny');
    expect(r.used).toEqual([]);
  });

  it('P5: a title that holds --head= after one real head is one head: allow, the tap is used once (counsel T2)', () => {
    // Breaks when: the value of --title is scanned as an option, so a false second head denies a valid create.
    const r = run(`gh pr create --draft --head feat/x --title "--head=feat/y" ${B}`);
    expect(r.verdict).toBe('allow');
    expect(r.used).toEqual([`cli-skip\n${KEY}\n${HEAD}`]);
  });

  it('P6: the same head twice, once with an owner prefix, is two values for decision-gate: deny, the tap is kept (counsel T3)', () => {
    // Breaks when: the owner prefix is stripped before the heads are counted, so decision-gate denies after this gate used the tap.
    const r = run(`gh pr create --draft --head feat/x --head Rev4nchist:feat/x ${B}`);
    expect(r.verdict).toBe('deny');
    expect(r.used).toEqual([]);
  });

  it('P7: an empty head value is unreadable: deny, the tap is kept (counsel T3)', () => {
    // Breaks when: an empty --head= is dropped as if it were absent.
    const r = run(`gh pr create --draft --head feat/x --head= ${B}`);
    expect(r.verdict).toBe('deny');
    expect(r.used).toEqual([]);
  });

  it('P8: a plain create of the checkout branch is allowed and uses the tap once (control)', () => {
    // Breaks when: the shared reader refuses the plain form.
    const r = run(`gh pr create --draft --head feat/x ${B}`);
    expect(r.verdict).toBe('allow');
    expect(r.used).toEqual([`cli-skip\n${KEY}\n${HEAD}`]);
  });

  it('P9 (aegis F1): on a NORMAL stamp, a create the hand reader cannot read but that names a head is denied; with no head word it is allowed (B1 control)', () => {
    // Breaks when: an unreadable create falls back to the checkout head on the normal stamp path, while decision-gate (through its parser) reads --head feat/y and allows on feat/y's open-pr tap.
    for (const command of [`gh pr create --draft --head feat/y ${B} 2>&1`, `gh pr create --draft --head feat/y --title "$(echo t)" ${B}`, `gh pr create --draft -H feat/y ${B} 2>&1`, `gh api repos/Rev4nchist/Continuous-Claude-v3/pulls -X POST -f head=feat/y -F body=@${BODY_ARG} 2>&1`]) {
      const r = run(command, 'Bash', normalStamp);
      expect(r.verdict, command).toBe('deny');
      expect(r.reason, command).toMatch(/cannot read the head/);
    }
    // Seat ruling 20:16: the head comes only from the shared createRead and no text is scanned for a head, so an unreadable create is refused also when it names the checkout branch or no head at all.
    for (const command of [`gh pr create --draft ${B} 2>&1`, `gh pr create --draft --head feat/x ${B} 2>&1`, `gh pr create --draft --head Rev4nchist:feat/x ${B} 2>&1`]) {
      expect(run(command, 'Bash', normalStamp).verdict, command).toBe('deny');
    }
    // The same creates written plainly are read by the shared reader and allowed.
    expect(run(`gh pr create --draft ${B}`, 'Bash', normalStamp).verdict).toBe('allow');
    expect(run(`gh pr create --draft --head feat/x ${B}`, 'Bash', normalStamp).verdict).toBe('allow');
    expect(run(`gh pr create --draft --head "feat/x" ${B}`, 'Bash', normalStamp).verdict).toBe('allow');
  });

  it('P13 (critic, rounds 3 and 4): no spelling of a head fools the reader: a glued quote, quote-split flags and keys, ANSI-C quotes, a backslash, a backtick, a tab, a decoy title, a mixed pair, -dH, a detached HEAD', () => {
    // Breaks when: pre-pr-gate reads the head by its own scan of unreadable text. Each command is unreadable to the shared reader and, on a normal stamp, must be refused: decision-gate's parser reads the real head.
    const T = '\t';
    const API = 'gh api repos/Rev4nchist/Continuous-Claude-v3/pulls -X POST';
    for (const command of [
      `gh pr create --draft --head feat/x"-2" ${B} 2>&1`,
      `gh pr create --draft --head 'feat/x'-2 ${B} 2>&1`,
      `gh pr create --draft "-H" feat/y ${B} 2>&1`,
      `gh pr create --draft --he"ad" feat/y ${B} 2>&1`,
      `gh pr create --draft --he$'a'd feat/y ${B}`,
      `gh pr create --draft -$'H' feat/y ${B}`,
      `${API} -f he$'a'd=feat/y -F body=@${BODY_ARG}`,
      `${API} -f "head"=feat/y -F body=@${BODY_ARG} 2>&1`,
      `${API} -fhead=feat/y -F body=@${BODY_ARG} 2>&1`,
      `gh pr create --draft --he\\ad feat/y ${B} 2>&1`,
      `gh pr create --draft -dH feat/y ${B} 2>&1`,
      `gh pr create --draft --title "--head feat/x" --head${T}feat/y ${B} 2>&1`,
      `gh pr create --draft --head feat/x --head feat/y ${B} 2>&1`,
    ]) {
      const r = run(command, 'Bash', normalStamp);
      expect(r.verdict, command).toBe('deny');
      expect(r.reason, command).toMatch(/cannot read the head|more than one head/);
    }
    // PowerShell: a backtick splits a flag in the middle.
    expect(run(`gh pr create --draft --he\`ad feat/y ${B} 2>&1`, 'PowerShell', normalStamp).verdict).toBe('deny');
    // A detached HEAD: nothing is compared and nothing is read from the text; the unreadable create is refused.
    expect(run(`gh pr create --draft --head feat/x ${B} 2>&1`, 'Bash', normalStamp, '').verdict).toBe('deny');
  });

  it('P14 (seat ruling 20:16): one row per shape the shared reader cannot read: each is refused after the stamp rules, with no pre-pr rerun footer', () => {
    // Breaks when: a createRead-null shape is allowed on the checkout stamp. Each command is one of the reasons createRead returns bad (shared/gh-words.ts, shared/create-read.ts).
    const API = 'gh api repos/Rev4nchist/Continuous-Claude-v3/pulls -X POST';
    for (const command of [
      `bash -c "gh pr create --draft --head feat/y ${B}"`,
      `sudo gh pr create --draft --head feat/y ${B}`,
      `gh pr create --draft --head feat/y ${B} > out.log`,
      `gh pr create --draft --head $BRANCH ${B}`,
      `gh pr create --draft --head feat/y --title "a $(b) c" ${B}`,
      `gh pr create --draft --head feat/y --unknown-flag ${B}`,
      `gh pr create --draft --head= ${B}`,
      `${API} -f head=@head.txt -F body=@${BODY_ARG}`,
      `${API} --input payload.json -F body=@${BODY_ARG}`,
    ]) {
      const r = run(command, 'Bash', normalStamp);
      expect(r.verdict, command).toBe('deny');
      // An earlier rule (the body check) may deny first with its own text and its pre-pr advice; the unreadable-create denial itself carries no footer.
      if (/cannot read the head/.test(r.reason)) expect(r.reason, command).not.toMatch(/pre-pr\.mjs --body/);
    }
  });

  it('P15 (final critic read, seat ruling 20:43): under the PowerShell tool a doubled DOUBLE quote is unreadable, as a doubled single quote is: deny on a normal stamp', () => {
    // Breaks when: pairedWords joins "feat""x" into featx (the checked-out branch, stamped) while PowerShell and decision-gate's parser read the head feat"x. Built main denied this spelling (by accident), so it is a regression if it allows.
    for (const command of [`gh pr create --draft --head "feat""x" ${B}`, `gh api repos/Rev4nchist/Continuous-Claude-v3/pulls -X POST -f head="feat""x" -F body=@${BODY_ARG}`]) {
      const r = run(command, 'PowerShell', normalStamp);
      expect(r.verdict, command).toBe('deny');
      expect(r.reason, command).toMatch(/cannot read the head/);
    }
    // Bash reads "" as an empty piece: both readers join it the same way (A1 pins that), so the Bash tool keeps reading it.
    expect(run(`gh pr create --draft --head "feat""x" ${B}`, 'Bash', normalStamp).verdict).not.toBe('deny');
  });

  it('P10 (aegis F2): a PowerShell doubled single quote is unreadable: deny on both stamp paths and keep the tap', () => {
    // Breaks when: pairedWords reads 'feat''x' as featx while the parser reads feat'x (decision-gate uses the parser read).
    const command = `gh pr create --draft --head 'feat''x' ${B}`;
    const flag = run(command, 'PowerShell');
    expect(flag.verdict).toBe('deny');
    expect(flag.used).toEqual([]);
    expect(run(command, 'PowerShell', normalStamp).verdict).toBe('deny');
  });

  it('P11: the PowerShell tool and a Desktop Commander call read the create as the Bash tool does (echo prefix)', () => {
    // Breaks when: the tool name is not passed to the shared reader, or a union reading lets one view through.
    const command = `echo Starting pr create && gh pr create --draft --head feat/y ${B}`;
    for (const tool of ['PowerShell', DC_TOOL]) {
      const r = run(command, tool);
      expect(r.verdict, tool).toBe('deny');
      expect(r.used, tool).toEqual([]);
    }
  });

  it('P12: the reasons are the ones that name the cause (a stamp or tap that does not match, or a head that cannot be read), not the body rule', () => {
    // Breaks when: P3 and P4 pass because the body rule denied first (critic: the quoted body file of a wrapper).
    expect(run(`gh pr create --draft ${B} 2>&1 --head feat/y`).reason).toMatch(/cannot read the head/);
    expect(run(`bash -c "gh pr create --draft -H feat/y ${B}"`).reason).toMatch(/cannot read the head|body/);
    expect(run(`gh pr create --draft --head feat/y ${B}`).reason).toMatch(/skipped the CodeRabbit CLI review/);
    expect(run(`gh pr create --draft --head feat/x --head Rev4nchist:feat/x ${B}`).reason).toMatch(/more than one head/);
  });
});
