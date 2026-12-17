/**
 * pre-pr-gate: the override in a folder that holds no git repo (card stamp-check-in-decision-gate, pre-pr FAIL at 7e77c3e4a, seat ruling 12-17;
 * critic round at 9bd40fec4 moved the fix into isCcv3At).
 * Flaw: in a folder with no repo, `git remote -v` fails, and the reader's create refusal ignored SKIP_PRE_PR_GATE for a plain `gh pr create`.
 * The ccv3() check in decideAs already skips that refusal for a folder that is no CCv3 checkout, so the two paths disagreed
 * (guard-skip-prefix-unattended.test.ts: 4 rows went red).
 * Rule: only "exit 128 AND git says not a git repository" counts as no repo, and the override lifts the refusal only when no OTHER folder the command may
 * run in (the cwd, every cd target) is a CCv3 checkout: a subshell cd does not last (critic, 9bd40fec4). Without an override a gated create in a folder
 * with no repo stays denied "could not verify" (fail closed, as on main). Any other git failure keeps the refusal.
 * Round 2 tried to treat "no repo" as "not CCv3" everywhere; guard-skip-prefix-unattended.test.ts (15 rows) showed that drops the fail-closed deny.
 */
import { describe, expect, it } from 'vitest';
import { handle, type Deps } from '../pre-pr-gate.js';

const NOW = Date.parse('2026-12-17T18:00:00Z');
const NO_REPO = 'fatal: not a git repository (or any of the parent directories): .git';
const CCV3_REMOTES = 'fork\thttps://github.com/Rev4nchist/Continuous-Claude-v3.git (fetch)\nfork\thttps://github.com/Rev4nchist/Continuous-Claude-v3.git (push)\n';
const PLAIN = 'gh pr create --fill';
// An unread create that names no CCv3 repo (a chain after it): the reader refuses it in a CCv3 folder, and in a folder with no repo it is not ours.
const OTHER = 'gh api repos/other-owner/other-repo/pulls -X POST -f head=feat/x -f base=main -f title=t -F draft=true -F body=@C:/work/body.md && git status';

type Fail = { status: number; stderr?: string };

/** A fake git by folder: `/ccv3` is a CCv3 checkout, every other folder answers `fail`. */
function run(command: string, fail: Fail, env: NodeJS.ProcessEnv = {}, cwd = '/no/repo'): string {
  const deps = {
    git: (dir: string, args: string[]) => {
      if (args.join(' ') !== 'remote -v') return { status: 1, stdout: '' };
      if (dir.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '').startsWith('/ccv3')) return { status: 0, stdout: CCV3_REMOTES };
      return { status: fail.status, stdout: '', ...(fail.stderr === undefined ? {} : { stderr: fail.stderr }) };
    },
    readFile: () => null,
    now: () => NOW,
    env,
  } as unknown as Deps;
  const out = JSON.parse(handle(JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd, session_id: 's1', permission_mode: 'default' }), deps) || '{}');
  return out.hookSpecificOutput?.permissionDecision ?? 'allow';
}

describe('the override in a folder with no repo', () => {
  it.each([
    ['sh prefix, plain create', `SKIP_PRE_PR_GATE=1 ${PLAIN}`, {}],
    ['env form, plain create', PLAIN, { SKIP_PRE_PR_GATE: '1' }],
    ['sh prefix, an unread create that names no CCv3 repo', `SKIP_PRE_PR_GATE=1 ${OTHER}`, {}],
  ])('no repo: %s is allowed by the override', (_n, command, env) => {
    // Breaks when: the reader refusal is applied to a folder git calls "not a git repository".
    expect(run(command, { status: 128, stderr: NO_REPO }, env)).toBe('allow');
  });

  it.each([
    ['another git failure with exit 128', { status: 128, stderr: 'fatal: detected dubious ownership in repository' }],
    ['exit 1 with the no-repo words', { status: 1, stderr: NO_REPO }],
    ['exit 128 with no stderr at all', { status: 128 }],
    ['exit 128 with an empty stderr', { status: 128, stderr: '' }],
  ])('%s: the command is denied (fail closed)', (_n, fail) => {
    // Breaks when: any git failure counts as "no repo", so a broken checkout lets a create through with the override.
    expect(run(`SKIP_PRE_PR_GATE=1 ${PLAIN}`, fail)).toBe('deny');
  });

  it('no override: a plain create in a folder with no repo is still denied "could not verify" (fail closed, as on main)', () => {
    expect(run(PLAIN, { status: 128, stderr: NO_REPO })).toBe('deny');
  });

  it('the override with a create that names CCv3 with -R: the reader refusal stays', () => {
    // Breaks when: "no repo" lifts the refusal although the text itself names the CCv3 repo (a stricter case than the folder alone).
    expect(run(`SKIP_PRE_PR_GATE=1 ${PLAIN} -R Rev4nchist/Continuous-Claude-v3`, { status: 128, stderr: NO_REPO })).toBe('deny');
  });

  it('a relative cd after an earlier cd is resolved in order (critic, b926b20c5)', () => {
    // The second cd ../ccv3/w is relative to /tmp, not to the cwd: only the plan resolves it to /ccv3/w. Breaks when the override lifts the refusal
    // because the candidate list resolved that target against the cwd and so never saw the CCv3 folder.
    expect(run(`cd /tmp && cd ../ccv3/w && ${PLAIN}`, { status: 128, stderr: NO_REPO }, { SKIP_PRE_PR_GATE: '1' }, '/no/repo')).toBe('deny');
    expect(run(`cd /tmp; cd ../ccv3/w; ${PLAIN}`, { status: 128, stderr: NO_REPO }, { SKIP_PRE_PR_GATE: '1' }, '/no/repo')).toBe('deny');
  });

  it('a subshell cd to a folder with no repo does not hide a CCv3 cwd (critic, 9bd40fec4)', () => {
    // The cd inside the parentheses does not last, so gh runs in the CCv3 cwd. Breaks when the final folder's "not a repo" answer
    // ends the check before the other candidate folders are read, and the override then lifts the reader refusal.
    expect(run(`(cd /no/repo) && ${PLAIN}`, { status: 128, stderr: NO_REPO }, { SKIP_PRE_PR_GATE: '1' }, '/ccv3/work')).toBe('deny');
  });
});
