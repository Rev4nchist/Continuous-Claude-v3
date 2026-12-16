/**
 * Card stamp-check-in-decision-gate, RED row 5: the built hooks, a real temp repo and a temp decision store (counsel 0915 T6 verification plan 2).
 * The payload goes into BOTH built hooks (dist/pre-pr-gate.mjs and dist/decision-gate.mjs). This file REPLACES the rows BH3 and BH8 of
 * pre-pr-gate-tap-both-hooks.test.ts for the one-reader design (design note v2): the stamp check stays in pre-pr-gate, decision-gate keeps its own tap checks,
 * and both name the head with the shared reader. Rows that already hold on the built main hooks are pins (marked PIN): they must keep holding.
 *
 *   N1  BH3 again: --field=head=feat/y from the feat/x checkout: pre-pr-gate denies on the stamp commit, decision-gate allows (tap of feat/y), the cli-skip tap is kept.
 *   N2  PIN BH8 rewritten: a plain draft create with a trailing 2>&1: BOTH hooks allow and the cli-skip tap is used exactly once (holds on built main; the PR 1126 over-refusal must not return).
 *   N3  an owner-qualified head (parcadei:feat/x) is refused by BOTH hooks and the cli-skip tap is kept (T4).
 *   N4  PIN decisions.enforce false in the branch config: a stamp of another head is still refused.
 *   N5  PIN a create from main with no stamp is refused (holds on built main).
 *   N6  PIN a stamp older than 24 hours is refused.   N7 PIN a stamp dated more than 5 minutes ahead is refused.
 *   N8  PIN a .void marker newer than the stamp is refused.   N9 PIN a body file other than the checked body is refused.
 *   N10 PIN a stale fork/<branch> (the pushed head is not the head) is refused.
 *   N11 a create with -R of another repo is refused by BOTH hooks (repo-identity) and the cli-skip tap is kept.
 *   N12 the cli-skip tap is used exactly once: a second run of the same create is refused and the open-pr tap is kept.
 *   N13 every refusal of a built hook is non-empty JSON on stdout (counsel E4: an empty answer must not read as an allow).
 *   N14 an unread create (a head from a variable) is refused by BOTH hooks with the same plain form named, and the cli-skip tap is kept (E2).
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { STAMP_REL } from '../pre-pr-gate.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const DIST_DIR = join(resolve(HERE, '..', '..', '..', '..'), '.claude', 'hooks', 'dist');
const BODY = 'built hooks body\n';
const sha256 = (t: string) => createHash('sha256').update(t).digest('hex');
const SKIP_LABEL = 'Skip the CLI review for this head (Recommended)';
const OPEN_LABEL = 'Open draft PR (Recommended)';
const R = 'Rev4nchist/Continuous-Claude-v3';
const keyOf = (branch: string) => `${R}@${branch}`;
type Out = { permissionDecision?: string; permissionDecisionReason?: string };
type Answer = { out: Out; stdout: string };

const git = (cwd: string, ...args: string[]): string => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

interface Opts { enforce?: boolean; stamp?: Record<string, unknown>; checkout?: 'feat/x' | 'main' }

async function setup(o: Opts = {}) {
  const real = await import('../shared/decisions-store.js');
  const dir = mkdtempSync(join(tmpdir(), 'cr-built-'));
  // The store of this test process must be the temp file BEFORE any tap is written, or the rows go to Dave's live store.
  const savedStore = process.env.CCV3_DECISIONS_FILE;
  process.env.CCV3_DECISIONS_FILE = join(dir, 'decisions.json');
  expect(process.env.CCV3_DECISIONS_FILE.startsWith(tmpdir()), 'the test store must be in the temp folder').toBe(true);
  const done = (): void => {
    if (savedStore === undefined) delete process.env.CCV3_DECISIONS_FILE; else process.env.CCV3_DECISIONS_FILE = savedStore;
    rmSync(dir, { recursive: true, force: true });
  };
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 't@example.invalid');
  git(dir, 'config', 'user.name', 't');
  writeFileSync(join(dir, 'review-router.config.json'), JSON.stringify({ checkpoint: { enforce: true }, decisions: { enforce: true } }));
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'main');
  git(dir, 'remote', 'add', 'fork', `https://github.com/${R}.git`);
  git(dir, 'update-ref', 'refs/remotes/fork/main', 'HEAD');
  const mainHead = git(dir, 'rev-parse', 'HEAD');
  git(dir, 'checkout', '-q', '-b', 'feat/y');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'y');
  const headY = git(dir, 'rev-parse', 'HEAD');
  git(dir, 'checkout', '-q', '-b', 'feat/x', 'main');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'x');
  const headX = git(dir, 'rev-parse', 'HEAD');
  git(dir, 'update-ref', 'refs/remotes/fork/feat/x', headX);
  if (o.checkout === 'main') git(dir, 'checkout', '-q', 'main');
  if (o.enforce === false) writeFileSync(join(dir, 'review-router.config.json'), JSON.stringify({ checkpoint: { enforce: true }, decisions: { enforce: false } }));
  const bodyPath = join(dir, 'body.md').replace(/\\/g, '/');
  writeFileSync(bodyPath, BODY);
  mkdirSync(join(dir, dirname(STAMP_REL)), { recursive: true });
  const stamp = { head: headX, branch: 'feat/x', at: new Date().toISOString(), body_sha256: sha256(BODY), cr_skipped: true, cr_skip_reason: 'flag', cr_finished_runs: 0, results: [], ...o.stamp };
  writeFileSync(join(dir, STAMP_REL), JSON.stringify(stamp));
  const file = join(dir, 'decisions.json');
  const tap = (step: 'cli-skip' | 'open-pr', branch: string, head: string, label: string) => {
    const spec = { header: 'Q', question: 'Q?', options: [{ label }, { label: 'Other' }] };
    expect(real.offerWrite({ step, key: keyOf(branch), head, spec }).ok).toBe(true);
    expect(real.decisionRecord({ step, key: keyOf(branch), head, label })).toEqual({ ok: true });
  };
  const hook = (name: string, command: string): Answer => {
    const payload = JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: dir, session_id: 's-cr-built' });
    const env: NodeJS.ProcessEnv = { ...process.env, CCV3_DECISIONS_FILE: file, CCV3_GUARD_DECISIONS_LOG: join(dir, 'guard.jsonl') };
    delete env.VITEST;
    const r = spawnSync('node', [join(DIST_DIR, `${name}.mjs`)], { input: payload, encoding: 'utf8', windowsHide: true, env });
    expect(r.error, `${name} did not start`).toBeUndefined();
    expect(r.status, `${name} exit code; stderr: ${r.stderr}`).toBe(0);
    const out = (JSON.parse(r.stdout || '{}') as { hookSpecificOutput?: Out }).hookSpecificOutput ?? {};
    // Counsel E4: a refusal is never an empty answer. Empty stdout reads as an allow, so a refusal with no text is a defect.
    if (out.permissionDecision === 'deny') expect(r.stdout.trim().length, `${name}: a deny must print JSON`).toBeGreaterThan(0);
    return { out, stdout: r.stdout };
  };
  const pair = (command: string) => ({ prePr: hook('pre-pr-gate', command), decisionGate: hook('decision-gate', command) });
  const stored = (step: 'cli-skip' | 'open-pr', branch: string, head: string) => real.decisionRead({ step, key: keyOf(branch), head }) !== null;
  return { dir, headX, headY, mainHead, bodyPath, tap, hook, pair, stored, done };
}

const verdict = (a: Answer): string => a.out.permissionDecision ?? 'allow';

describe('N: the built hooks with one shared reader (design note v2)', { timeout: 90_000 }, () => {
  it('N1 (BH3 again): --field=head=feat/y from the feat/x checkout: pre-pr-gate denies on the stamp commit, decision-gate allows, the cli-skip tap is kept', async () => {
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      t.tap('open-pr', 'feat/y', t.headY, OPEN_LABEL);
      const a = t.pair(`gh api repos/${R}/pulls -X POST --field=head=feat/y -F draft=true -F body=@${t.bodyPath}`);
      expect(verdict(a.prePr)).toBe('deny');
      expect(a.prePr.out.permissionDecisionReason ?? '').toMatch(/the stamp is for commit/);
      expect(verdict(a.decisionGate), JSON.stringify(a.decisionGate)).not.toBe('deny');
      expect(t.stored('cli-skip', 'feat/x', t.headX)).toBe(true);
    } finally { t.done(); }
  });

  it('N2 (PIN, BH8 rewritten): a plain draft create with a trailing 2>&1: both hooks allow and the cli-skip tap is used exactly once', async () => {
    // Breaks when: the new reader refuses a plain create that both built main hooks allow today (the over-refusal of PR 1126 BH8 must not come back).
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      const a = t.pair(`gh pr create --draft --head feat/x --body-file ${t.bodyPath} 2>&1`);
      expect(verdict(a.prePr), JSON.stringify(a.prePr)).not.toBe('deny');
      expect(verdict(a.decisionGate), JSON.stringify(a.decisionGate)).not.toBe('deny');
      expect(t.stored('cli-skip', 'feat/x', t.headX), 'the cli-skip tap is used up at the allow').toBe(false);
      expect(t.stored('open-pr', 'feat/x', t.headX)).toBe(true);
    } finally { t.done(); }
  });

  it('N3: an owner-qualified head (parcadei:feat/x) is refused by both hooks and the cli-skip tap is kept (T4)', async () => {
    // Breaks when: a hook strips the owner and lets the stamp and the taps of feat/x pay for parcadei:feat/x.
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      const a = t.pair(`gh pr create --draft --head parcadei:feat/x --body-file ${t.bodyPath}`);
      expect(verdict(a.prePr), JSON.stringify(a.prePr)).toBe('deny');
      expect(verdict(a.decisionGate), JSON.stringify(a.decisionGate)).toBe('deny');
      expect(t.stored('cli-skip', 'feat/x', t.headX)).toBe(true);
    } finally { t.done(); }
  });

  it('N4 (PIN): decisions.enforce false: a stamp of another head is still refused by pre-pr-gate', async () => {
    // Breaks when: the stamp check is softened in warn mode (counsel T2: the stamp is enforced in both modes).
    const t = await setup({ enforce: false, stamp: { head: 'b'.repeat(40) } });
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      expect(verdict(t.pair(`gh pr create --draft --head feat/x --body-file ${t.bodyPath}`).prePr)).toBe('deny');
    } finally { t.done(); }
  });

  it('N5: a create from the main checkout with no head and no stamp is refused', async () => {
    // Breaks when: a create read from main returns early (counsel T3: a branch main reads allow before any stamp check).
    const t = await setup({ checkout: 'main' });
    try {
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      const a = t.pair(`gh pr create --draft --body-file ${t.bodyPath}`);
      expect(verdict(a.prePr), JSON.stringify(a.prePr)).toBe('deny');
    } finally { t.done(); }
  });

  const stampRows: [string, Opts, string][] = [
    ['N6 (PIN): a stamp older than 24 hours', { stamp: { at: new Date(Date.now() - 25 * 3_600_000).toISOString() } }, 'age'],
    ['N7 (PIN): a stamp dated more than 5 minutes ahead', { stamp: { at: new Date(Date.now() + 10 * 60_000).toISOString() } }, 'future'],
    ['N9 (PIN): a body file other than the checked body', {}, 'body'],
  ];
  for (const [name, opts, what] of stampRows) {
    it(`${name} is refused by pre-pr-gate and the cli-skip tap is kept`, async () => {
      // Breaks when: the stamp rule that this row names is dropped from the hook that keeps the stamp check.
      const t = await setup(opts);
      try {
        t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
        t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
        if (what === 'body') writeFileSync(t.bodyPath, 'another body\n');
        expect(verdict(t.pair(`gh pr create --draft --head feat/x --body-file ${t.bodyPath}`).prePr)).toBe('deny');
        expect(t.stored('cli-skip', 'feat/x', t.headX)).toBe(true);
      } finally { t.done(); }
    });
  }

  it('N8 (PIN): a .void marker newer than the stamp is refused', async () => {
    // Breaks when: the void marker is not read.
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      writeFileSync(join(t.dir, `${STAMP_REL}.void`), JSON.stringify({ void: true, at: new Date(Date.now() + 60_000).toISOString() }));
      expect(verdict(t.pair(`gh pr create --draft --head feat/x --body-file ${t.bodyPath}`).prePr)).toBe('deny');
    } finally { t.done(); }
  });

  it('N10 (PIN): a stale fork/feat/x (the pushed head is not the head) is refused', async () => {
    // Breaks when: pushedProblem is not applied to the head the reader names.
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      git(t.dir, 'update-ref', 'refs/remotes/fork/feat/x', t.mainHead);
      expect(verdict(t.pair(`gh pr create --draft --head feat/x --body-file ${t.bodyPath}`).prePr)).toBe('deny');
    } finally { t.done(); }
  });

  it('N11: a create with -R of another repo is refused by both hooks and the cli-skip tap is kept (repo-identity)', async () => {
    // Breaks when: a stamp of this checkout pays for a create in another repo (counsel T3: -R CCv3 or another repo from a foreign checkout).
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      const a = t.pair(`gh pr create --draft -R parcadei/other --head feat/x --body-file ${t.bodyPath}`);
      expect(verdict(a.prePr), JSON.stringify(a.prePr)).toBe('deny');
      expect(verdict(a.decisionGate), JSON.stringify(a.decisionGate)).toBe('deny');
      expect(t.stored('cli-skip', 'feat/x', t.headX)).toBe(true);
    } finally { t.done(); }
  });

  it('N12: the cli-skip tap is used exactly once: a second run of the same create is refused and the open-pr tap is kept', async () => {
    // Breaks when: the tap is not used at the allow, or is used twice.
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      const command = `gh pr create --draft --head feat/x --body-file ${t.bodyPath}`;
      expect(verdict(t.hook('pre-pr-gate', command)), 'first run').not.toBe('deny');
      expect(t.stored('cli-skip', 'feat/x', t.headX)).toBe(false);
      expect(verdict(t.hook('pre-pr-gate', command)), 'second run').toBe('deny');
      expect(t.stored('open-pr', 'feat/x', t.headX)).toBe(true);
    } finally { t.done(); }
  });

  it('N13: every refusal of a built hook is non-empty JSON, for each spelling that must be refused', async () => {
    // Breaks when: a hook answers a refusal with empty stdout, which a caller reads as an allow (counsel E4; the hook helper asserts it on every deny).
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      const B = `--body-file ${t.bodyPath}`;
      const refused = [`gh pr create --draft --head parcadei:feat/x ${B}`, `gh pr create --draft --head feat/x --head feat/y ${B}`, `gh pr create --draft --head "$H" ${B}`];
      for (const command of refused) {
        const a = t.pair(command);
        expect(verdict(a.prePr), command).toBe('deny');
        expect(a.prePr.stdout.trim().length, command).toBeGreaterThan(0);
        expect(a.decisionGate.stdout.trim().length, command).toBeGreaterThan(0);
      }
    } finally { t.done(); }
  });

  it('N14 (E2): an unread create (a head from a variable) is refused by both hooks, both name the field and the plain form, and the cli-skip tap is kept', async () => {
    // Breaks when: a hook prints a fixed string with no field, or sends the builder to a tap that is not the problem.
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      const a = t.pair(`gh pr create --draft --head "$H" --body-file ${t.bodyPath}`);
      for (const [name, ans] of [['pre-pr-gate', a.prePr], ['decision-gate', a.decisionGate]] as const) {
        expect(verdict(ans), name).toBe('deny');
        expect(ans.out.permissionDecisionReason ?? '', name).toMatch(/\bhead\b/);
        expect(ans.out.permissionDecisionReason ?? '', name).toMatch(/gh pr create --draft --head <branch> --body-file <file>/);
      }
      expect(t.stored('cli-skip', 'feat/x', t.headX)).toBe(true);
    } finally { t.done(); }
  });
});
