/**
 * Card stamp-check-in-decision-gate, RED rows: the built hooks, a real temp repo and a temp decision store (counsel 0915 T6 verification plan 2; critic 07 and aegis 06 fixes).
 * The payload goes into BOTH built hooks (dist/pre-pr-gate.mjs and dist/decision-gate.mjs). This file REPLACES the rows BH3 and BH8 of
 * pre-pr-gate-tap-both-hooks.test.ts for the one-reader design (design note v3): the stamp check stays in pre-pr-gate, decision-gate keeps its own tap checks,
 * and both name the head with the shared reader. Rows that already hold on the built main hooks are pins (marked PIN): they must keep holding, and each names the reason text of its rule,
 * so a reader that refuses everything does not pass them. Every hook run must print non-empty JSON (an empty answer reads as an allow: counsel E4).
 *
 *   N1  BH3 again: --field=head=feat/y from the feat/x checkout: pre-pr-gate denies on the stamp commit, decision-gate allows (tap of feat/y), the cli-skip tap is kept.
 *   N2  PIN BH8 rewritten: a plain draft create with a trailing 2>&1: BOTH hooks allow and the cli-skip tap is used exactly once (holds on built main; the PR 1126 over-refusal must not return).
 *   N3  an owner-qualified head (parcadei:feat/x) is refused by BOTH hooks and the cli-skip tap is kept (T4).
 *   N4  PIN decisions.enforce false in the branch config: a stamp of another head is still refused.   N4b PIN the same with decisions.enforce absent.
 *   N5  PIN a create from the main checkout, with the stamp of feat/x only, is refused.
 *   N6  PIN a stamp older than 24 hours.   N7 PIN a stamp dated more than 5 minutes ahead.   N8 PIN a .void marker newer than the stamp.
 *   N9  PIN a body file other than the checked body.   N10 PIN a stale fork/<branch> (the pushed head is not the head).
 *   N11 PIN a create with -R of another repo is refused by BOTH hooks (decision-gate repo-foreign, decision-gate.ts:2817) and the cli-skip tap is kept; the reader closes the pre-pr-gate side.
 *   N12 PIN the cli-skip tap is used exactly once: a second run of the same create is refused and the open-pr tap is kept.
 *   N13 every refusal of a built hook is non-empty JSON, for both hooks, and BOTH hooks refuse the spellings that must be refused.
 *   N14 an unread create (a head from a variable) is refused by BOTH hooks with the field, the cause and the plain form (E2), and the cli-skip tap is kept.
 *   N15 gh pr new --head feat/y from the feat/x checkout: the stamp of feat/x does not pay for feat/y (aegis 1).
 *   N16 --head parcadei:main is refused by BOTH hooks and no tap is read for main (aegis 2).
 *   N17 SKIP_PRE_PR_GATE lifts a stamp deny and never an unread deny (aegis 11).
 *   N18 PIN a payload that is not valid JSON, with create text, is refused by pre-pr-gate (counsel T2).
 *   N19 Desktop Commander: a plain create is allowed by both hooks; a single quote is refused by both (aegis 7, counsel 0834 T1).
 *   N21 two creates in one command are refused by pre-pr-gate and the cli-skip tap is kept; decision-gate wants the tap of each head (aegis 15).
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
const DC = 'mcp__plugin_desktop-commander_desktop-commander__start_process';
const PLAIN = /gh pr create --draft --head <branch> --body-file <file>/;
const keyOf = (branch: string) => `${R}@${branch}`;
type Out = { permissionDecision?: string; permissionDecisionReason?: string };
type Answer = { out: Out; stdout: string };

const git = (cwd: string, ...args: string[]): string => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

interface Opts { enforce?: boolean | 'absent'; stamp?: Record<string, unknown>; checkout?: 'feat/x' | 'main' }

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
  if (o.enforce === 'absent') writeFileSync(join(dir, 'review-router.config.json'), JSON.stringify({ checkpoint: { enforce: true } }));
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
  type Extra = { tool?: string; env?: Record<string, string>; raw?: string; cwd?: string };
  const hook = (name: string, command: string, extra: Extra = {}): Answer => {
    const payload = extra.raw ?? JSON.stringify({ tool_name: extra.tool ?? 'Bash', tool_input: { command }, cwd: extra.cwd ?? dir, session_id: 's-cr-built' });
    // HOME and USERPROFILE point at the temp folder: the built hooks must not read Dave's live ~/.claude/state flags (critic 07).
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: dir, USERPROFILE: dir, CCV3_DECISIONS_FILE: file, CCV3_GUARD_DECISIONS_LOG: join(dir, 'guard.jsonl'), ...(extra.env ?? {}) };
    delete env.VITEST;
    const r = spawnSync('node', [join(DIST_DIR, `${name}.mjs`)], { input: payload, encoding: 'utf8', windowsHide: true, env });
    expect(r.error, `${name} did not start`).toBeUndefined();
    expect(r.status, `${name} exit code; stderr: ${r.stderr}`).toBe(0);
    // Counsel E4 and critic 07: EMPTY stdout is never an answer. An allow prints {} and a refusal prints its JSON; a caller that reads empty stdout as an allow is the defect.
    expect(r.stdout.trim().length, `${name}: stdout must not be empty`).toBeGreaterThan(0);
    const out = (JSON.parse(r.stdout) as { hookSpecificOutput?: Out }).hookSpecificOutput ?? {};
    return { out, stdout: r.stdout };
  };
  const pair = (command: string, extra: Extra = {}) => ({ prePr: hook('pre-pr-gate', command, extra), decisionGate: hook('decision-gate', command, extra) });
  const stored = (step: 'cli-skip' | 'open-pr', branch: string, head: string) => real.decisionRead({ step, key: keyOf(branch), head }) !== null;
  /** A linked worktree with a space in its folder name, on branch feat/w, holding a flag stamp of its own head. The primary checkout stays on main. */
  const linkedWorktree = (): { wt: string; headW: string } => {
    const wt = join(dir, 'wt x').replace(/\\/g, '/');
    git(dir, 'worktree', 'add', '-q', '-b', 'feat/w', wt, 'main');
    git(wt, 'commit', '-q', '--allow-empty', '-m', 'w');
    const headW = git(wt, 'rev-parse', 'HEAD');
    mkdirSync(join(wt, dirname(STAMP_REL)), { recursive: true });
    writeFileSync(join(wt, STAMP_REL), JSON.stringify({ head: headW, branch: 'feat/w', at: new Date().toISOString(), body_sha256: sha256(BODY), cr_skipped: true, cr_skip_reason: 'flag', cr_finished_runs: 0, results: [] }));
    git(dir, 'checkout', '-q', 'main');
    return { wt, headW };
  };
  return { dir, headX, headY, mainHead, bodyPath, tap, hook, pair, stored, linkedWorktree, done };
}

const verdict = (a: Answer): string => a.out.permissionDecision ?? 'allow';
const reasonOf = (a: Answer): string => a.out.permissionDecisionReason ?? '';

describe('N: the built hooks with one shared reader (design note v3)', { timeout: 120_000 }, () => {
  it('N1 (BH3 again): --field=head=feat/y from the feat/x checkout: pre-pr-gate denies on the stamp commit, decision-gate allows, the cli-skip tap is kept', async () => {
    // Breaks when: the head after --field=head= is not read, so the stamp of feat/x pays for feat/y (the live bypass on main, aegis 1).
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      t.tap('open-pr', 'feat/y', t.headY, OPEN_LABEL);
      const a = t.pair(`gh api repos/${R}/pulls -X POST --field=head=feat/y -F draft=true -F body=@${t.bodyPath}`);
      expect(verdict(a.prePr)).toBe('deny');
      expect(reasonOf(a.prePr)).toMatch(/the stamp is for commit/);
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

  it('N22 (report 40): a POST the old shape test misses is refused, and a title that holds create words is not refused by the reader (main\'s old draft rule still refuses it)', async () => {
    // Breaks when: -X=POST or a URL fragment opens a PR with no stamp and no tap, or a title is counted as a second create.
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      const tail = `-f head=feat/y -f base=main -F draft=true -F body=@${t.bodyPath}`;
      for (const command of [`gh api repos/${R}/pulls -X GET -X=POST ${tail}`, `gh api repos/${R}/pulls# -X POST ${tail}`]) {
        const bad = t.pair(command);
        expect(verdict(bad.prePr), command).toBe('deny');
      }
      const ok = t.pair(`gh pr create --head feat/x --draft --body-file ${t.bodyPath} --title "docs: gh pr create forms"`);
      // PIN of main behaviour, not of this card: main's old draft rule refuses this title too (probed on main's built hook, 12-16). The reader no longer adds its own refusal.
      expect(verdict(ok.prePr), JSON.stringify(ok.prePr)).toBe('deny');
      expect(JSON.stringify(ok.prePr)).toContain('open as draft');
      expect(JSON.stringify(ok.prePr)).not.toContain('could not read');
      expect(verdict(ok.decisionGate), JSON.stringify(ok.decisionGate)).toBe('allow');
    } finally { t.done(); }
  });

  it('N23 (seat check 17:36): an ordinary Bash command with two backtick line ends is allowed by both built hooks', async () => {
    // Breaks when: the backtick refusal of a PR create reaches every Bash call.
    const t = await setup();
    try {
      for (const command of ['ls `\n -l `\n -a', 'gh pr list `\n --state open `\n --limit 5']) {
        const a = t.pair(command);
        expect(verdict(a.prePr), JSON.stringify(a.prePr)).toBe('allow');
        expect(verdict(a.decisionGate), JSON.stringify(a.decisionGate)).toBe('allow');
      }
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
      expect(reasonOf(a.prePr)).toMatch(/could not read the create's head/);
      expect(t.stored('cli-skip', 'feat/x', t.headX)).toBe(true);
    } finally { t.done(); }
  });

  for (const enforce of [false, 'absent'] as const) {
    it(`N4 (PIN): decisions.enforce ${enforce}: a stamp of another head is still refused by pre-pr-gate`, async () => {
      // Breaks when: the stamp check is softened in warn mode (counsel T2: the stamp is enforced in both modes).
      const t = await setup({ enforce, stamp: { head: 'b'.repeat(40) } });
      try {
        t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
        t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
        const a = t.pair(`gh pr create --draft --head feat/x --body-file ${t.bodyPath}`);
        expect(verdict(a.prePr)).toBe('deny');
        expect(reasonOf(a.prePr)).toMatch(/the stamp is for commit/);
      } finally { t.done(); }
    });
  }

  it('N5 (PIN): a create from the main checkout with no head, and the stamp of feat/x only, is refused', async () => {
    // Breaks when: a create read from main returns early (counsel T3: a branch main reads allow before any stamp check).
    const t = await setup({ checkout: 'main' });
    try {
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      const a = t.pair(`gh pr create --draft --body-file ${t.bodyPath}`);
      expect(verdict(a.prePr), JSON.stringify(a.prePr)).toBe('deny');
    } finally { t.done(); }
  });

  const stampRows: [string, Opts, RegExp][] = [
    ['N6 (PIN): a stamp older than 24 hours', { stamp: { at: new Date(Date.now() - 25 * 3_600_000).toISOString() } }, /older than 24 hours/],
    ['N7 (PIN): a stamp dated more than 5 minutes ahead', { stamp: { at: new Date(Date.now() + 10 * 60_000).toISOString() } }, /in the future/],
  ];
  for (const [name, opts, why] of stampRows) {
    it(`${name} is refused by pre-pr-gate with its own reason and the cli-skip tap is kept`, async () => {
      // Breaks when: the stamp rule that this row names is dropped from the hook that keeps the stamp check, or a refuse-everything reader hides it.
      const t = await setup(opts);
      try {
        t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
        t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
        const a = t.hook('pre-pr-gate', `gh pr create --draft --head feat/x --body-file ${t.bodyPath}`);
        expect(verdict(a)).toBe('deny');
        expect(reasonOf(a)).toMatch(why);
        expect(reasonOf(a)).not.toMatch(/could not read the create's/);
        expect(t.stored('cli-skip', 'feat/x', t.headX)).toBe(true);
      } finally { t.done(); }
    });
  }

  it('N8 (PIN): a .void marker newer than the stamp is refused with its own reason', async () => {
    // Breaks when: the void marker is not read.
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      writeFileSync(join(t.dir, `${STAMP_REL}.void`), JSON.stringify({ void: true, at: new Date(Date.now() + 60_000).toISOString() }));
      const a = t.hook('pre-pr-gate', `gh pr create --draft --head feat/x --body-file ${t.bodyPath}`);
      expect(verdict(a)).toBe('deny');
      expect(reasonOf(a)).toMatch(/voided by a pre-pr run/);
    } finally { t.done(); }
  });

  it('N9 (PIN): a body file other than the checked body is refused with its own reason', async () => {
    // Breaks when: the body hash of the stamp is not compared with the body file of the create.
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      writeFileSync(t.bodyPath, 'another body\n');
      const a = t.hook('pre-pr-gate', `gh pr create --draft --head feat/x --body-file ${t.bodyPath}`);
      expect(verdict(a)).toBe('deny');
      expect(reasonOf(a)).toMatch(/is not the body pre-pr\.mjs checked/);
    } finally { t.done(); }
  });

  it('N10 (PIN): a stale fork/feat/x (the pushed head is not the head) is refused with its own reason', async () => {
    // Breaks when: pushedProblem is not applied to the head the reader names.
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      git(t.dir, 'update-ref', 'refs/remotes/fork/feat/x', t.mainHead);
      const a = t.hook('pre-pr-gate', `gh pr create --draft --head feat/x --body-file ${t.bodyPath}`);
      expect(verdict(a)).toBe('deny');
      expect(reasonOf(a)).toMatch(/the pushed head fork\/feat\/x is/);
    } finally { t.done(); }
  });

  it('N11 (PIN for decision-gate, RED for pre-pr-gate): a create with -R of another repo is refused by both hooks and the cli-skip tap is kept', async () => {
    // Breaks when: a stamp of this checkout pays for a create in another repo. decision-gate refuses it today (repo-foreign, decision-gate.ts:2817); pre-pr-gate must refuse it from the reader's repo field.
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

  it('N12 (PIN): the cli-skip tap is used exactly once: a second run of the same create is refused and the open-pr tap is kept', async () => {
    // Breaks when: the tap is not used at the allow, or is used twice.
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      const command = `gh pr create --draft --head feat/x --body-file ${t.bodyPath}`;
      expect(verdict(t.hook('pre-pr-gate', command)), 'first run').not.toBe('deny');
      expect(t.stored('cli-skip', 'feat/x', t.headX)).toBe(false);
      const second = t.hook('pre-pr-gate', command);
      expect(verdict(second), 'second run').toBe('deny');
      expect(reasonOf(second)).not.toMatch(/could not read the create's/);
      expect(t.stored('open-pr', 'feat/x', t.headX)).toBe(true);
    } finally { t.done(); }
  });

  it('N13: both hooks refuse each spelling that must be refused, with non-empty JSON', async () => {
    // Breaks when: a hook answers a refusal with empty stdout, which a caller reads as an allow (counsel E4; the hook helper asserts it on every run), or one hook lets a spelling through.
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      const B = `--body-file ${t.bodyPath}`;
      const refused = [`gh pr create --draft --head parcadei:feat/x ${B}`, `gh pr create --draft --head feat/x --head feat/y ${B}`, `gh pr create --draft --head "$H" ${B}`];
      for (const command of refused) {
        const a = t.pair(command);
        expect(verdict(a.prePr), `pre-pr-gate: ${command}`).toBe('deny');
        expect(verdict(a.decisionGate), `decision-gate: ${command}`).toBe('deny');
      }
    } finally { t.done(); }
  });

  it('N14 (E2): an unread create (a head from a variable) is refused by both hooks, both name the field, the cause and the plain form, and the cli-skip tap is kept', async () => {
    // Breaks when: a hook prints a fixed string with no field, or sends the builder to a tap that is not the problem.
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      const a = t.pair(`gh pr create --draft --head "$H" --body-file ${t.bodyPath}`);
      for (const [name, ans] of [['pre-pr-gate', a.prePr], ['decision-gate', a.decisionGate]] as const) {
        expect(verdict(ans), name).toBe('deny');
        expect(reasonOf(ans), name).toMatch(/could not read the create's head: /);
        expect(reasonOf(ans), name).toMatch(PLAIN);
        expect(reasonOf(ans), name).not.toMatch(/pre-pr\.mjs --body/);
      }
      expect(t.stored('cli-skip', 'feat/x', t.headX)).toBe(true);
    } finally { t.done(); }
  });

  it('N15 (aegis 1): gh pr new --head feat/y from the feat/x checkout: the stamp of feat/x does not pay for feat/y', async () => {
    // Breaks when: gh pr new reads no head (pre-pr-gate.ts:170 reads --head only after gh pr create), so the checkout stamp is used.
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      t.tap('open-pr', 'feat/y', t.headY, OPEN_LABEL);
      const a = t.pair(`gh pr new --draft --head feat/y --body-file ${t.bodyPath}`);
      expect(verdict(a.prePr), JSON.stringify(a.prePr)).toBe('deny');
      expect(reasonOf(a.prePr)).toMatch(/the stamp is for commit/);
      expect(t.stored('cli-skip', 'feat/x', t.headX)).toBe(true);
    } finally { t.done(); }
  });

  it('N16 (aegis 2): --head parcadei:main is refused by both hooks and the cli-skip tap is kept', async () => {
    // Breaks when: the owner is stripped, branch main reads as an early ALLOW in decision-gate, and a draft opens from another owner with no tap.
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      const a = t.pair(`gh pr new --draft --head parcadei:main --body-file ${t.bodyPath}`);
      expect(verdict(a.prePr), JSON.stringify(a.prePr)).toBe('deny');
      expect(verdict(a.decisionGate), JSON.stringify(a.decisionGate)).toBe('deny');
      expect(t.stored('cli-skip', 'feat/x', t.headX)).toBe(true);
    } finally { t.done(); }
  });

  it('N17 (aegis 11): SKIP_PRE_PR_GATE=1 lifts a stamp deny and never an unread deny', async () => {
    // Breaks when: the override is checked before the unread deny, or stops lifting a stamp deny.
    const t = await setup({ stamp: { head: 'b'.repeat(40) } });
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      const env = { SKIP_PRE_PR_GATE: '1' };
      const plain = `gh pr create --draft --head feat/x --body-file ${t.bodyPath}`;
      expect(verdict(t.hook('pre-pr-gate', plain)), 'control: no override').toBe('deny');
      expect(verdict(t.hook('pre-pr-gate', plain, { env })), 'the override lifts the stamp deny').not.toBe('deny');
      expect(verdict(t.hook('pre-pr-gate', `gh pr create --draft --head "$H" --body-file ${t.bodyPath}`, { env })), 'the override never lifts an unread deny').toBe('deny');
    } finally { t.done(); }
  });

  it('N18 (PIN): a payload that is not valid JSON, with create text, is refused by pre-pr-gate', async () => {
    // Breaks when: an unreadable payload that looks like a create is allowed (counsel T2: fail closed on raw text).
    const t = await setup();
    try {
      const raw = `{"tool_name":"Bash","tool_input":{"command":"gh pr create --draft --head feat/x --body-file ${t.bodyPath}"`;
      const a = t.hook('pre-pr-gate', '', { raw });
      expect(verdict(a), JSON.stringify(a)).toBe('deny');
    } finally { t.done(); }
  });

  it('N19 (aegis 7): Desktop Commander: a plain create is allowed by both hooks, a single-quoted --head decoy is refused by both', async () => {
    // Breaks when: the hooks read a single quote as a group under cmd.exe (cmd.exe passes it on as a character, so the decoy head is a real head).
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      const quoted = t.pair(`gh pr create --draft --head feat/x --body-file ${t.bodyPath} --title 'x --head feat/y --title y'`, { tool: DC });
      expect(verdict(quoted.prePr), JSON.stringify(quoted.prePr)).toBe('deny');
      expect(verdict(quoted.decisionGate), JSON.stringify(quoted.decisionGate)).toBe('deny');
      expect(t.stored('cli-skip', 'feat/x', t.headX)).toBe(true);
      const plain = t.pair(`gh pr create --draft --head feat/x --body-file ${t.bodyPath}`, { tool: DC });
      expect(verdict(plain.prePr), JSON.stringify(plain.prePr)).not.toBe('deny');
      expect(verdict(plain.decisionGate), JSON.stringify(plain.decisionGate)).not.toBe('deny');
    } finally { t.done(); }
  });

  it('N21 (aegis 15): two creates in one command are refused by pre-pr-gate and the cli-skip tap is kept; decision-gate wants a tap per head', async () => {
    // Breaks when: a hook checks each create and allows a chain, so one cli-skip spend pays for two creates.
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      const B = `--body-file ${t.bodyPath}`;
      const a = t.pair(`gh pr create --draft --head feat/x ${B} && gh pr new --draft --head feat/x ${B}`);
      expect(verdict(a.prePr), JSON.stringify(a.prePr)).toBe('deny');
      expect(verdict(a.decisionGate), JSON.stringify(a.decisionGate)).toBe('allow');
      const two = t.pair(`gh pr create --draft --head feat/x ${B} && gh pr create --draft --head feat/y ${B}`);
      expect(verdict(two.decisionGate), JSON.stringify(two.decisionGate)).toBe('deny');
      expect(t.stored('cli-skip', 'feat/x', t.headX)).toBe(true);
    } finally { t.done(); }
  });
});
