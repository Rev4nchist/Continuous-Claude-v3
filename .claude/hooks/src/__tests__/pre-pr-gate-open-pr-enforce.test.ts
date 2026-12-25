/**
 * pre-pr-gate: the open-pr tap is demanded only where decision-gate enforces it (card tap-spend-after-create, counsel E3, seat ruling 12-15 17:45).
 * decision-gate denies a create without an open-pr tap only when decisions.enforce is the literal true (shared/router-config.ts routerFlag).
 * pre-pr-gate must read the same flag with the same reader: a copy would drift.
 *
 *   E3a decisions.enforce true, cli-skip tap, no open-pr tap  -> held-tap deny, tap kept
 *   E3b decisions.enforce false                               -> allow
 *   E3c no decisions block in the config                      -> allow
 * The config of the payload cwd is the one read, as decision-gate does (fork/main serves enforce true here, so a reader that looks there fails E3b
 * and E3c; E3d and E3e hold the cwd and the folder of the command apart).
 */
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { decide, type Deps } from '../pre-pr-gate.js';

const NOW = Date.parse('2026-12-15T12:00:00Z');
const HEAD = 'a'.repeat(40);
const ROOT = '/work/ccv3';
const REMOTES = 'fork\thttps://github.com/Rev4nchist/Continuous-Claude-v3.git (fetch)\nfork\thttps://github.com/Rev4nchist/Continuous-Claude-v3.git (push)\n';
const BODY_TEXT = 'default body\n';
const BODY_PATH = resolve('/work/default-body.md');
const BODY_ARG = BODY_PATH.replace(/\\/g, '/');
const CREATE = `gh api repos/Rev4nchist/Continuous-Claude-v3/pulls -X POST -f head=feat/x -f base=main -f title=t -F draft=true -F body=@${BODY_ARG}`;
const SKIP_LABEL = 'Skip the CLI review for this head';
const KEY = 'Rev4nchist/Continuous-Claude-v3@feat/x';
const sha256 = (t: string) => createHash('sha256').update(t).digest('hex');
const stamp = JSON.stringify({ head: HEAD, branch: 'feat/x', at: new Date(NOW - 3_600_000).toISOString(), body_sha256: sha256(BODY_TEXT), results: [], cr_skipped: true, cr_skip_reason: 'flag', cr_finished_runs: 0 });

type Extra = { command?: string; stampText?: string };

/** One cli-skip tap, no open-pr tap. `config` is the text of review-router.config.json: one text for every folder, or a text per file. */
function run(config: string | null | ((file: string) => string), { command = CREATE, stampText = stamp }: Extra = {}): { action: string; pattern?: string; reason?: string } {
  const rows: Record<string, { label: string }> = { [`cli-skip\n${KEY}\n${HEAD}`]: { label: SKIP_LABEL } };
  const d = {
    git: (cwd: string, args: string[]) => {
      const key = args.join(' ');
      if (key === 'rev-parse --verify --quiet refs/remotes/fork/main') return { status: 0, stdout: '' };
      // fork/main serves a config with enforce true on purpose: the flag must come from the folder of the command, not from here.
      if (key === 'show refs/remotes/fork/main:review-router.config.json') return { status: 0, stdout: JSON.stringify({ decisions: { enforce: true } }) };
      if (key === 'rev-parse --show-toplevel') return { status: 0, stdout: `${cwd}\n` };
      if (key === 'remote -v') return { status: 0, stdout: REMOTES };
      if (key === 'worktree list --porcelain') return { status: 0, stdout: '' };
      if (key === 'rev-parse HEAD') return { status: 0, stdout: `${HEAD}\n` };
      if (key === 'branch --show-current') return { status: 0, stdout: 'feat/x\n' };
      if (args[0] === 'rev-parse' && args[1]?.endsWith('^{commit}')) return { status: 0, stdout: `${HEAD}\n` };
      return { status: 1, stdout: '' };
    },
    readFile: (p: string) => {
      if (p === BODY_PATH) return BODY_TEXT;
      const file = p.replace(/\\/g, '/');
      if (file.endsWith('/review-router.config.json') && !file.includes('/.claude/')) return typeof config === 'function' ? config(file) : config;
      return stampText;
    },
    now: () => NOW,
    env: {},
    decisionRead: (t: { step: string; key: string; head: string }) => rows[`${t.step}\n${t.key}\n${t.head.toLowerCase()}`] ?? null,
    decisionUse: () => ({ ok: true }),
  } as unknown as Deps;
  return decide({ tool_name: 'Bash', tool_input: { command }, cwd: ROOT }, d) as { action: string; pattern?: string; reason?: string };
}

/** The create runs after a cd to /work/other, while the payload cwd stays ROOT. Each folder has its own decisions.enforce. */
const CD_CREATE = `cd /work/other && ${CREATE}`;
const split = (atCwd: boolean, atFolder: boolean) => (file: string): string => JSON.stringify({ decisions: { enforce: file.includes('/work/other/') ? atFolder : atCwd } });

describe('E3: the open-pr tap is demanded only where decisions.enforce is true', () => {
  it('E3a: enforce true, cli-skip tap, no open-pr tap: held-tap deny', () => {
    // Breaks when: the open-pr demand is dropped for every config (decision-gate would then refuse the create and use the tap up).
    const out = run(JSON.stringify({ decisions: { enforce: true } }));
    expect(out.action).toBe('deny');
    expect(out.pattern).toBe('held-tap');
  });

  it('E3b: enforce false: no open-pr tap is demanded', () => {
    // Breaks when: openPrDecided ignores decisions.enforce (rollback of the open-pr gate then needs a code revert).
    expect(run(JSON.stringify({ decisions: { enforce: false } })).action).toBe('allow');
  });

  it('E3c: a config with no decisions block: decision-gate warns, so no open-pr tap is demanded', () => {
    // Breaks when: an absent flag counts as enforcing (decision-gate reads only a literal true).
    expect(run(JSON.stringify({ review: { tier: 'none' } })).action).toBe('allow');
  });

  it('E3d: the cwd enforces and the folder of the command does not: the tap is held, because decision-gate would refuse', () => {
    // Breaks when: the flag is read from the folder after the cd: the tap is used up at the allow and decision-gate then refuses the create.
    expect(run(split(true, false), { command: CD_CREATE }).pattern).toBe('held-tap');
  });

  it('E3e: the folder of the command enforces and the cwd does not: allowed, because decision-gate only warns there', () => {
    // Breaks when: the flag is read from the folder after the cd: Dave is asked a question no gate needs.
    expect(run(split(false, true), { command: CD_CREATE }).action).toBe('allow');
  });

  it('E3f: only the home copy enforces and the folder config says nothing: held-tap deny, as decision-gate would refuse', () => {
    // Breaks when: the home floor is dropped from this hook alone: the tap is used up at the allow and decision-gate then refuses the create.
    const out = run((file) => JSON.stringify(file.startsWith('/work/') ? {} : { decisions: { enforce: true } }));
    expect(out.pattern).toBe('held-tap');
  });
});

describe('H1: the held-tap text speaks only when the tap is all that is missing', () => {
  it('H1: a body that changed after pre-pr is said first, before Dave is asked anything', () => {
    // Breaks when: the held-tap text replaces every stamp problem: it says "the stamp is fine", Dave answers open-pr for nothing and the retry is denied.
    const out = run(JSON.stringify({ decisions: { enforce: true } }), { stampText: stamp.replace(sha256(BODY_TEXT), sha256('another body')) });
    expect(out.pattern).toBe('stamp');
    expect(out.reason).toContain('is not the body pre-pr.mjs checked');
  });
});

/** The only stamp is in a linked worktree of feat/x whose folder name has a space. The command runs in the main checkout. */
function runLinked(wt: string): { action: string; pattern?: string; reason?: string } {
  const rows: Record<string, { label: string }> = { [`cli-skip\n${KEY}\n${HEAD}`]: { label: SKIP_LABEL } };
  const d = {
    git: (cwd: string, args: string[]) => {
      const key = args.join(' ');
      if (key === 'rev-parse --verify --quiet refs/remotes/fork/main') return { status: 0, stdout: '' };
      if (key === 'show refs/remotes/fork/main:review-router.config.json') return { status: 0, stdout: JSON.stringify({ decisions: { enforce: true } }) };
      if (key === 'rev-parse --show-toplevel') return { status: 0, stdout: `${cwd}\n` };
      if (key === 'remote -v') return { status: 0, stdout: REMOTES };
      if (key === 'worktree list --porcelain') return { status: 0, stdout: `worktree ${ROOT}\nHEAD ${HEAD}\nbranch refs/heads/main\n\nworktree ${wt}\nHEAD ${HEAD}\nbranch refs/heads/feat/x\n` };
      if (key === 'branch --show-current') return { status: 0, stdout: 'main\n' };
      if (args[0] === 'rev-parse' && (key === 'rev-parse HEAD' || args[1]?.endsWith('^{commit}'))) return { status: 0, stdout: `${HEAD}\n` };
      return { status: 1, stdout: '' };
    },
    readFile: (p: string) => {
      const file = p.replace(/\\/g, '/');
      if (p === BODY_PATH) return BODY_TEXT;
      if (file.endsWith('/review-router.config.json')) return JSON.stringify({ decisions: { enforce: true } });
      return file.includes(`${wt}/`) && file.endsWith('stamp.json') ? stamp : null;
    },
    now: () => NOW,
    env: {},
    decisionRead: (t: { step: string; key: string; head: string }) => rows[`${t.step}\n${t.key}\n${t.head.toLowerCase()}`] ?? null,
    decisionUse: () => ({ ok: true }),
  } as unknown as Deps;
  return decide({ tool_name: 'Bash', tool_input: { command: CREATE }, cwd: ROOT }, d) as { action: string; pattern?: string; reason?: string };
}

describe('N20: the held-tap text of a linked worktree (counsel 0834 T3)', () => {
  it('N20: names the folder of the stamp and the branch, both quoted', () => {
    // Breaks when: the folder or the branch is printed unquoted or not at all. ship-ask reads the stamp of the folder it runs in, and a copied
    // command breaks on the space in the folder name.
    const out = runLinked('/work/wt x');
    expect(out.pattern).toBe('held-tap');
    expect(out.reason).toContain("cd '/work/wt x'");
    expect(out.reason).toContain("--branch 'feat/x'");
  });

  it('N20b: a quote in the folder name stays one quoted word', () => {
    // Breaks when: the folder is wrapped in quotes with no escape: the copied cd ends at the quote.
    expect(runLinked("/work/o'brien wt").reason).toContain(String.raw`cd '/work/o'\''brien wt'`);
  });
});
