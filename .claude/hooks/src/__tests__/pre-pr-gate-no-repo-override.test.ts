/**
 * pre-pr-gate: the override on the error path (card stamp-check-in-decision-gate, pre-pr FAIL at 7e77c3e4a, seat ruling 12-17).
 * Flaw: in a folder that holds no git repo, `git remote -v` fails, handle() takes the error path, and the reader's create refusal there
 * ignored SKIP_PRE_PR_GATE for a plain `gh pr create`. The ccv3() check in decideAs already skips that refusal for a folder that is no CCv3
 * checkout, so the two paths disagreed (guard-skip-prefix-unattended.test.ts: 4 rows went red).
 * Rule: only "exit 128 AND git says not a git repository" counts as no repo. Any other git failure keeps the refusal (fail closed).
 */
import { describe, expect, it } from 'vitest';
import { handle, type Deps } from '../pre-pr-gate.js';

const NOW = Date.parse('2026-12-17T18:00:00Z');
const NO_REPO = 'fatal: not a git repository (or any of the parent directories): .git';
const PLAIN = 'gh pr create --fill';
const OK = 'gh api repos/Rev4nchist/Continuous-Claude-v3/pulls -X POST -f head=feat/x -f base=main -f title=t -F draft=true -F body=@C:/work/body.md';

function run(command: string, fail: { status: number; stderr?: string }, env: NodeJS.ProcessEnv = {}): string {
  const deps = {
    git: (_cwd: string, args: string[]) => (args.join(' ') === 'remote -v' ? { status: fail.status, stdout: '', ...(fail.stderr === undefined ? {} : { stderr: fail.stderr }) } : { status: 1, stdout: '' }),
    readFile: () => null,
    now: () => NOW,
    env,
  } as unknown as Deps;
  const out = JSON.parse(handle(JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: '/no/repo', session_id: 's1', permission_mode: 'default' }), deps) || '{}');
  return out.hookSpecificOutput?.permissionDecision ?? 'allow';
}

describe('the override on the error path', () => {
  it.each([
    ['sh prefix, plain create', `SKIP_PRE_PR_GATE=1 ${PLAIN}`, {}],
    ['env form, plain create', PLAIN, { SKIP_PRE_PR_GATE: '1' }],
    ['sh prefix, the accepted gh api form', `SKIP_PRE_PR_GATE=1 ${OK}`, {}],
  ])('no repo: %s is allowed by the override', (_n, command, env) => {
    // Breaks when: the error path applies the reader refusal to a folder git calls "not a git repository".
    expect(run(command, { status: 128, stderr: NO_REPO }, env)).toBe('allow');
  });

  it.each([
    ['another git failure with exit 128', { status: 128, stderr: 'fatal: detected dubious ownership in repository' }],
    ['exit 1 with the no-repo words', { status: 1, stderr: NO_REPO }],
    ['exit 128 with no stderr at all', { status: 128 }],
    ['exit 128 with an empty stderr', { status: 128, stderr: '' }],
  ])('%s: the reader refusal stays (fail closed)', (_n, fail) => {
    // Breaks when: any git failure counts as "no repo", so a broken checkout lets an unread create through with the override.
    expect(run(`SKIP_PRE_PR_GATE=1 ${PLAIN}`, fail)).toBe('deny');
  });

  it('no override: a plain create in a folder with no repo is still denied "could not verify"', () => {
    expect(run(PLAIN, { status: 128, stderr: NO_REPO })).toBe('deny');
  });
});
