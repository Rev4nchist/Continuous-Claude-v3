/**
 * Card stamp-check-in-decision-gate, built-hook rows for the NARROW design (counsel E6, Dave's tap 12-16; counsel 1819 verification plan items 1 to 7).
 * The payload goes into BOTH built hooks (dist/pre-pr-gate.mjs and dist/decision-gate.mjs) in a real temp repo with a temp decision store. The reader accepts ONE form:
 * a single `gh api repos/<o>/<r>/pulls -X POST` with an explicit head and base main, one body file, after at most one `cd <dir> &&`. Everything else that can open a PR is refused
 * (gh pr create and chained creates are refused by design). Every hook run must print non-empty JSON (an empty answer reads as an allow: counsel E4).
 * The stdout JSON of each plan row is saved in .claudedocs/e2e-stamp-check-in-decision-gate/58-built-json/ when that folder's parent exists (the primary checkout; skipped in CI).
 *
 *   Plan 1  P1  the control: the plain accepted create of the stamped, pushed and tapped feat/x is allowed by both hooks (and with a leading cd).
 *   Plan 2  P2  T1: a git switch or git checkout before a create is refused by both hooks.
 *   Plan 3  P3  T2: gh pr -R <repo> create (Bash and PowerShell) is refused by both hooks.
 *   Plan 4  P4  T3: a hidden second create (pulls?a=1, or after &&) is refused by both hooks with stamps and taps for feat/x only.
 *   Plan 5  P5  T4: a GraphQL create after an unexpanded cd is refused, also when git is not found (the catch path).
 *   Plan 6  N1a/N1b (T5): the feat/y create from the feat/x checkout, split taps. N4w (T6): warn mode really runs (checkpoint.enforce false on fork/main AND on the branch).
 *   Plan 7  P7  T7: the refusal text names the gh api form, not gh pr create. T8: a full-URL gh api read and an rg line that names createPullRequest are allowed. (T9, the oracle path, is in create-reader-oracle.test.ts.)
 *   S1  seat row: the reader accepts a non-draft gh api create, and the OLD draft rule of pre-pr-gate still denies it.
 *   S2  seat row: ONE-HOOK PROTECTION: one standalone gh pr create is refused by pre-pr-gate; decision-gate leaves it to its old tap path.
 *   N2..N23 pins of the old rules (stamp age, void marker, body hash, pushed head, cli-skip used once, override, bad payload, Desktop Commander, chains).
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { STAMP_REL } from '../pre-pr-gate.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const DIST_DIR = join(resolve(HERE, '..', '..', '..', '..'), '.claude', 'hooks', 'dist');
const EVIDENCE = 'C:/Users/dkhay/continuous-claude/.claudedocs/e2e-stamp-check-in-decision-gate';
const JSON_DIR = `${EVIDENCE}/58-built-json`;
const BODY = 'built hooks body\n';
const sha256 = (t: string) => createHash('sha256').update(t).digest('hex');
const SKIP_LABEL = 'Skip the CLI review for this head (Recommended)';
const OPEN_LABEL = 'Open draft PR (Recommended)';
const R = 'Rev4nchist/Continuous-Claude-v3';
const DC = 'mcp__plugin_desktop-commander_desktop-commander__start_process';
// T7: the refusal text names the gh api form (gh pr create hangs on this machine).
const PLAIN = /gh api repos\/<owner>\/<repo>\/pulls -X POST -f head=<branch> -f base=main -f title=<title> -F draft=true -F body=@<file>/;
const keyOf = (branch: string) => `${R}@${branch}`;
type Out = { permissionDecision?: string; permissionDecisionReason?: string };
type Answer = { out: Out; stdout: string };

const git = (cwd: string, ...args: string[]): string => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

/** Save the stdout JSON of built-hook answers for the evidence folder (one file per row and hook). A no-op where the primary checkout is not there (CI). */
function saveJson(row: string, answers: Record<string, Answer>): void {
  try {
    if (!existsSync(EVIDENCE)) return;
    mkdirSync(JSON_DIR, { recursive: true });
    for (const [who, a] of Object.entries(answers)) writeFileSync(`${JSON_DIR}/${row}-${who}.json`, a.stdout.endsWith('\n') ? a.stdout : `${a.stdout}\n`);
  } catch { /* evidence is best effort; the row itself is the test */ }
}

/** warn: the config of fork/main AND of the branch has checkpoint.enforce false, and decisions.enforce false or absent. */
interface Opts { warn?: 'false' | 'absent'; stamp?: Record<string, unknown>; checkout?: 'feat/x' | 'main' }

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
  // The config is written BEFORE the first commit, so fork/main (updated from that commit) and the branch checkout hold the same file (T6: warn mode runs on both sides).
  const config = o.warn === undefined
    ? { checkpoint: { enforce: true }, decisions: { enforce: true } }
    : o.warn === 'false' ? { checkpoint: { enforce: false }, decisions: { enforce: false } } : { checkpoint: { enforce: false } };
  writeFileSync(join(dir, 'review-router.config.json'), JSON.stringify(config));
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
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: dir, USERPROFILE: dir, CCV3_DECISIONS_FILE: file, CCV3_GUARD_DECISIONS_LOG: join(dir, 'guard.jsonl') };
    // The rows test an attended run. A runner's own CI=true (or a subagent's variables) locks SKIP_ overrides; a row that wants that sets it below.
    for (const k of ['CI', 'CLAUDE_AGENT_ID', 'CLAUDE_CODE_SESSION_ATTENDED']) delete env[k];
    // A PATH override must replace every spelling of the key (Windows keeps it as Path), or the child sees two.
    if (extra.env?.PATH !== undefined) for (const k of Object.keys(env)) if (k.toLowerCase() === 'path') delete env[k];
    Object.assign(env, extra.env ?? {});
    delete env.VITEST;
    // process.execPath, not 'node': a row may hide git by emptying PATH (the T4 catch path), and node must still start.
    const r = spawnSync(process.execPath, [join(DIST_DIR, `${name}.mjs`)], { input: payload, encoding: 'utf8', windowsHide: true, env });
    expect(r.error, `${name} did not start`).toBeUndefined();
    expect(r.status, `${name} exit code; stderr: ${r.stderr}`).toBe(0);
    // Counsel E4 and critic 07: EMPTY stdout is never an answer. An allow prints {} and a refusal prints its JSON; a caller that reads empty stdout as an allow is the defect.
    expect(r.stdout.trim().length, `${name}: stdout must not be empty`).toBeGreaterThan(0);
    const out = (JSON.parse(r.stdout) as { hookSpecificOutput?: Out }).hookSpecificOutput ?? {};
    return { out, stdout: r.stdout };
  };
  const pair = (command: string, extra: Extra = {}) => ({ prePr: hook('pre-pr-gate', command, extra), decisionGate: hook('decision-gate', command, extra) });
  const stored = (step: 'cli-skip' | 'open-pr', branch: string, head: string) => real.decisionRead({ step, key: keyOf(branch), head }) !== null;
  /** The one accepted create: a single gh api POST with an explicit head, base main, draft true and one body file. */
  const accepted = (head = 'feat/x', over: { title?: string; draft?: string | null; repo?: string } = {}): string => {
    const draft = over.draft === undefined ? ' -F draft=true' : over.draft === null ? '' : ` -F draft=${over.draft}`;
    return `gh api repos/${over.repo ?? R}/pulls -X POST -f head=${head} -f base=main -f title=${over.title ?? 't'}${draft} -F "body=@${bodyPath}"`;
  };
  /** A linked worktree of feat/w, in a folder whose name has a space, with its own flag stamp. */
  const linkedWorktree = (): { wt: string; headW: string } => {
    const at = join(dir, 'wt w');
    git(dir, 'worktree', 'add', '-q', '-b', 'feat/w', at, 'main');
    git(at, 'commit', '-q', '--allow-empty', '-m', 'w');
    const headW = git(at, 'rev-parse', 'HEAD');
    mkdirSync(join(at, dirname(STAMP_REL)), { recursive: true });
    writeFileSync(join(at, STAMP_REL), JSON.stringify({ ...stamp, head: headW, branch: 'feat/w' }));
    return { wt: git(at, 'rev-parse', '--show-toplevel'), headW };
  };
  return { dir, headX, headY, mainHead, bodyPath, tap, hook, pair, stored, accepted, linkedWorktree, done };
}

const verdict = (a: Answer): string => a.out.permissionDecision ?? 'allow';
const reasonOf = (a: Answer): string => a.out.permissionDecisionReason ?? '';

describe('N: the built hooks with the narrow reader (counsel E6 and the 1819 verification plan)', { timeout: 120_000 }, () => {
  it('P1 (plan 1, control): the plain accepted create of the stamped, pushed and tapped feat/x is allowed by both hooks, with and without a leading cd', async () => {
    // Breaks when: the refusals below are vacuous because even the control is refused, or the accepted form stops passing.
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      const a = t.pair(t.accepted());
      saveJson('P1-control', { 'pre-pr-gate': a.prePr, 'decision-gate': a.decisionGate });
      expect(verdict(a.prePr), JSON.stringify(a.prePr)).toBe('allow');
      expect(verdict(a.decisionGate), JSON.stringify(a.decisionGate)).toBe('allow');
      expect(t.stored('cli-skip', 'feat/x', t.headX), 'the cli-skip tap is used up at the allow').toBe(false);
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      const withCd = t.pair(`cd "${t.dir.replace(/\\/g, '/')}" && ${t.accepted()}`);
      expect(verdict(withCd.prePr), JSON.stringify(withCd.prePr)).toBe('allow');
      expect(verdict(withCd.decisionGate), JSON.stringify(withCd.decisionGate)).toBe('allow');
    } finally { t.done(); }
  });

  it('P2 (plan 2, T1): a git switch or git checkout before a create is refused by both hooks', async () => {
    // Breaks when: a branch change before a headless or api create makes the reader name the old branch (the stamp of feat/x pays for feat/y).
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      t.tap('open-pr', 'feat/y', t.headY, OPEN_LABEL);
      const noHead = `gh api repos/${R}/pulls -X POST -f base=main -f title=t -F draft=true -F "body=@${t.bodyPath}"`;
      const rows: [string, string][] = [
        ['P2-switch-pr-create', `git switch feat/y && gh pr create --draft --title t --body-file "${t.bodyPath}"`],
        ['P2-checkout-api', `git checkout feat/y && ${noHead}`],
      ];
      for (const [row, command] of rows) {
        const a = t.pair(command);
        saveJson(row, { 'pre-pr-gate': a.prePr, 'decision-gate': a.decisionGate });
        expect(verdict(a.prePr), `pre-pr-gate: ${command}`).toBe('deny');
        expect(verdict(a.decisionGate), `decision-gate: ${command}`).toBe('deny');
      }
      expect(t.stored('cli-skip', 'feat/x', t.headX)).toBe(true);
    } finally { t.done(); }
  });

  it('P3 (plan 3, T2): gh pr -R <repo> create is refused by both hooks, on Bash and on PowerShell', async () => {
    // Breaks when: flags between pr and create hide the verb from the trigger, so a headless create is not judged.
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      t.tap('open-pr', 'feat/y', t.headY, OPEN_LABEL);
      const command = `gh pr -R ${R} create --draft --head feat/y --body-file "${t.bodyPath}"`;
      for (const tool of ['Bash', 'PowerShell']) {
        const a = t.pair(command, { tool });
        saveJson(`P3-${tool}`, { 'pre-pr-gate': a.prePr, 'decision-gate': a.decisionGate });
        expect(verdict(a.prePr), `pre-pr-gate ${tool}`).toBe('deny');
        expect(verdict(a.decisionGate), `decision-gate ${tool}`).toBe('deny');
      }
      expect(t.stored('cli-skip', 'feat/x', t.headX)).toBe(true);
    } finally { t.done(); }
  });

  it('P4 (plan 4, T3): a hidden second create (pulls?a=1, or after &&) is refused by both hooks when only feat/x has a stamp', async () => {
    // Breaks when: the second create is not seen, so one stamp and one tap pay for two heads.
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      t.tap('open-pr', 'feat/y', t.headY, OPEN_LABEL);
      const hidden = `${t.accepted('feat/x')}; gh api "repos/${R}/pulls?a=1" -X POST -f head=feat/y -f base=main -f title=t -F draft=true -F "body=@${t.bodyPath}"`;
      const chained = `${t.accepted('feat/x')} && ${t.accepted('feat/y')}`;
      for (const [row, command] of [['P4-hidden-query', hidden], ['P4-chained', chained]] as const) {
        const a = t.pair(command);
        saveJson(row, { 'pre-pr-gate': a.prePr, 'decision-gate': a.decisionGate });
        expect(verdict(a.prePr), `pre-pr-gate: ${row}`).toBe('deny');
        expect(verdict(a.decisionGate), `decision-gate: ${row}`).toBe('deny');
        expect(reasonOf(a.prePr), row).toMatch(/create/);
      }
      expect(t.stored('cli-skip', 'feat/x', t.headX)).toBe(true);
    } finally { t.done(); }
  });

  it('P5 (plan 5, T4): a GraphQL create after an unexpanded cd is refused, also when git cannot be found', async () => {
    // Breaks when: the catch path or the deadline path decides from the old shape test and lets a GraphQL create through.
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      const gql = `cd $X && gh api graphql -f query='mutation { createPullRequest(input:{headRefName:"feat/y",baseRefName:"main"}) { pullRequest { number } } }'`;
      const a = t.pair(gql);
      saveJson('P5-graphql', { 'pre-pr-gate': a.prePr, 'decision-gate': a.decisionGate });
      expect(verdict(a.prePr), JSON.stringify(a.prePr)).toBe('deny');
      expect(verdict(a.decisionGate), JSON.stringify(a.decisionGate)).toBe('deny');
      // The git-failure probe: PATH holds an empty folder, so every git call of the hook fails.
      const empty = join(t.dir, 'no-git');
      mkdirSync(empty);
      const noGit = t.hook('pre-pr-gate', gql, { env: { PATH: empty } });
      saveJson('P5-graphql-no-git', { 'pre-pr-gate': noGit });
      expect(verdict(noGit), JSON.stringify(noGit)).toBe('deny');
      const plainNoGit = t.hook('pre-pr-gate', t.accepted('feat/y'), { env: { PATH: empty } });
      expect(verdict(plainNoGit), 'an accepted-form create cannot be judged without git: it is refused too').toBe('deny');
      expect(t.stored('cli-skip', 'feat/x', t.headX)).toBe(true);
    } finally { t.done(); }
  });

  it('N1a (plan 6, T5): the feat/y create from the feat/x checkout with the taps of feat/x only: BOTH hooks deny', async () => {
    // Breaks when: decision-gate lets a head with no tap through because it read the head of the checkout (the wrong branch pays).
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      const a = t.pair(t.accepted('feat/y'));
      saveJson('N1a-x-tap-only', { 'pre-pr-gate': a.prePr, 'decision-gate': a.decisionGate });
      expect(verdict(a.prePr), JSON.stringify(a.prePr)).toBe('deny');
      expect(reasonOf(a.prePr)).toMatch(/the stamp is for commit/);
      expect(verdict(a.decisionGate), JSON.stringify(a.decisionGate)).toBe('deny');
      expect(t.stored('cli-skip', 'feat/x', t.headX)).toBe(true);
    } finally { t.done(); }
  });

  it('N1b (plan 6, T5): the feat/y create from the feat/x checkout with the open-pr tap of feat/y only: decision-gate allows, pre-pr-gate denies on the stamp commit', async () => {
    // Breaks when: pre-pr-gate lets the stamp of feat/x pay for feat/y (the live bypass on main), or decision-gate stops reading the tap of the head it names.
    const t = await setup();
    try {
      t.tap('open-pr', 'feat/y', t.headY, OPEN_LABEL);
      const a = t.pair(t.accepted('feat/y'));
      saveJson('N1b-y-tap-only', { 'pre-pr-gate': a.prePr, 'decision-gate': a.decisionGate });
      expect(verdict(a.decisionGate), JSON.stringify(a.decisionGate)).toBe('allow');
      expect(verdict(a.prePr), JSON.stringify(a.prePr)).toBe('deny');
      expect(reasonOf(a.prePr)).toMatch(/the stamp is for commit/);
    } finally { t.done(); }
  });

  it('N2 (PIN): a plain accepted create with a trailing 2>&1: both hooks allow and the cli-skip tap is used exactly once', async () => {
    // Breaks when: the reader refuses a trailing redirect of stderr (the over-refusal of PR 1126 BH8 must not come back).
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      const a = t.pair(`${t.accepted()} 2>&1`);
      expect(verdict(a.prePr), JSON.stringify(a.prePr)).not.toBe('deny');
      expect(verdict(a.decisionGate), JSON.stringify(a.decisionGate)).not.toBe('deny');
      expect(t.stored('cli-skip', 'feat/x', t.headX), 'the cli-skip tap is used up at the allow').toBe(false);
      expect(t.stored('open-pr', 'feat/x', t.headX)).toBe(true);
    } finally { t.done(); }
  });

  it('N22 (report 40): a POST the old shape test misses is refused, and a title that holds create words is judged like any other title', async () => {
    // Breaks when: -X=POST or a URL fragment opens a PR with no stamp and no tap, or a title is counted as a second create.
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      const tail = `-f head=feat/y -f base=main -F draft=true -F "body=@${t.bodyPath}"`;
      for (const command of [`gh api repos/${R}/pulls -X GET -X=POST ${tail}`, `gh api repos/${R}/pulls# -X POST ${tail}`]) {
        expect(verdict(t.hook('pre-pr-gate', command)), command).toBe('deny');
      }
      // A title that holds the words gh pr create is data in the accepted form. The create is read (not unread), so the stamp rule decides: allow for the stamped head.
      const ok = t.pair(t.accepted('feat/x', { title: 'docs-gh-pr-create-forms' }));
      expect(verdict(ok.prePr), JSON.stringify(ok.prePr)).toBe('allow');
      expect(reasonOf(ok.prePr)).not.toContain('could not read');
    } finally { t.done(); }
  });

  it('N23 (seat check 17:36, plan 7 T8): ordinary Bash commands are allowed by both built hooks: backtick line ends, a full-URL gh api read, an rg line that names createPullRequest', async () => {
    // Breaks when: the broad trigger reaches ordinary calls (a full-URL read of the pulls list, text that only names createPullRequest, backtick line ends).
    const t = await setup();
    try {
      const rows: [string, string][] = [
        ['N23-backtick-ls', 'ls `\n -l `\n -a'],
        ['N23-backtick-gh-list', 'gh pr list `\n --state open `\n --limit 5'],
        ['N23-full-url-read', `gh api https://api.github.com/repos/${R}/pulls --jq length`],
        ['N23-rg-createPullRequest', 'rg createPullRequest src && gh pr view 1135'],
      ];
      for (const [row, command] of rows) {
        const a = t.pair(command);
        saveJson(row, { 'pre-pr-gate': a.prePr, 'decision-gate': a.decisionGate });
        expect(verdict(a.prePr), `pre-pr-gate: ${command}`).toBe('allow');
        expect(verdict(a.decisionGate), `decision-gate: ${command}`).toBe('allow');
      }
    } finally { t.done(); }
  });

  it('N3: an owner-qualified head (parcadei:feat/x) is refused by both hooks and the cli-skip tap is kept (T4)', async () => {
    // Breaks when: a hook strips the owner and lets the stamp and the taps of feat/x pay for parcadei:feat/x.
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      const a = t.pair(t.accepted('parcadei:feat/x'));
      expect(verdict(a.prePr), JSON.stringify(a.prePr)).toBe('deny');
      expect(verdict(a.decisionGate), JSON.stringify(a.decisionGate)).toBe('deny');
      expect(reasonOf(a.prePr)).toMatch(/could not read the create's head/);
      expect(t.stored('cli-skip', 'feat/x', t.headX)).toBe(true);
    } finally { t.done(); }
  });

  for (const warn of ['false', 'absent'] as const) {
    it(`N4 (T6, plan 6): warn mode really runs (checkpoint.enforce false on fork/main and the branch, decisions.enforce ${warn}): the stamp rule and the unread rule still deny, a checkpoint-only rule only warns`, async () => {
      // Breaks when: warn mode is not the one under test (the old row left checkpoint.enforce true), the stamp is softened in warn mode (counsel T2), or warn mode lets an unread create through.
      const t = await setup({ warn, stamp: { head: 'b'.repeat(40) } });
      try {
        t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
        t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
        const stampDeny = t.pair(t.accepted());
        saveJson(`N4-warn-${warn}-stamp`, { 'pre-pr-gate': stampDeny.prePr, 'decision-gate': stampDeny.decisionGate });
        expect(verdict(stampDeny.prePr)).toBe('deny');
        expect(reasonOf(stampDeny.prePr)).toMatch(/the stamp is for commit/);
        const unread = t.hook('pre-pr-gate', `gh api repos/${R}/pulls -X POST -f head="$H" -f base=main -f title=t -F draft=true -F "body=@${t.bodyPath}"`);
        saveJson(`N4-warn-${warn}-unread`, { 'pre-pr-gate': unread });
        expect(verdict(unread), 'warn mode keeps a hard deny of an unread create').toBe('deny');
        expect(reasonOf(unread)).toMatch(/could not read the create's command/);
      } finally { t.done(); }
    });
  }

  it('N4w (T6 control): in warn mode a non-draft create with a good stamp is allowed (the draft rule is a checkpoint rule), in enforce mode it is denied', async () => {
    // Breaks when: warn mode is not really on in the first half, or enforce mode stops denying in the second (the pair proves the mode switch is what the row tests).
    // A stamp of one finished CLI run, so the CLI-skip rule (enforced in both modes) is not what answers.
    const finished = { cr_skipped: false, cr_skip_reason: null, cr_finished_runs: 1 };
    const warnT = await setup({ warn: 'false', stamp: finished });
    const enforceT = await setup({ stamp: finished });
    try {
      for (const t of [warnT, enforceT]) t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      const warn = warnT.hook('pre-pr-gate', warnT.accepted('feat/x', { draft: null }));
      const enforce = enforceT.hook('pre-pr-gate', enforceT.accepted('feat/x', { draft: null }));
      saveJson('N4w-warn-nondraft', { 'pre-pr-gate': warn });
      saveJson('N4w-enforce-nondraft', { 'pre-pr-gate': enforce });
      expect(verdict(enforce), JSON.stringify(enforce)).toBe('deny');
      expect(reasonOf(enforce)).toContain('open as draft');
      expect(verdict(warn), `warn mode must only warn: ${JSON.stringify(warn)}`).toBe('allow');
    } finally { warnT.done(); enforceT.done(); }
  });

  it('N5 (PIN): an api create with no head from the main checkout, with the stamp of feat/x only, is refused', async () => {
    // Breaks when: a create read from main returns early (counsel T3: a branch main reads allow before any stamp check).
    const t = await setup({ checkout: 'main' });
    try {
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      const a = t.pair(`gh api repos/${R}/pulls -X POST -f base=main -f title=t -F draft=true -F "body=@${t.bodyPath}"`);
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
        const a = t.hook('pre-pr-gate', t.accepted());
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
      const a = t.hook('pre-pr-gate', t.accepted());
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
      const a = t.hook('pre-pr-gate', t.accepted());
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
      const a = t.hook('pre-pr-gate', t.accepted());
      expect(verdict(a)).toBe('deny');
      expect(reasonOf(a)).toMatch(/the pushed head fork\/feat\/x is/);
    } finally { t.done(); }
  });

  it('N11 (PIN): a create for the repo of another owner is not paid by this checkout: decision-gate refuses it and the cli-skip tap is kept', async () => {
    // Breaks when: a stamp of this checkout pays for a create in another repo. decision-gate refuses it (repo-foreign). pre-pr-gate guards the CCv3 repo only; its answer is recorded, not pinned.
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      const a = t.pair(t.accepted('feat/x', { repo: 'parcadei/other' }));
      saveJson('N11-foreign-repo', { 'pre-pr-gate': a.prePr, 'decision-gate': a.decisionGate });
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
      const command = t.accepted();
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
      const rest = `-f base=main -f title=t -F draft=true -F "body=@${t.bodyPath}"`;
      const refused = [
        t.accepted('parcadei:feat/x'),
        `gh api repos/${R}/pulls -X POST -f head=feat/x -f head=feat/y ${rest}`,
        `gh api repos/${R}/pulls -X POST -f head="$H" ${rest}`,
        `gh api repos/${R}/pulls -X POST --field=head=feat/y ${rest}`,
      ];
      for (const command of refused) {
        const a = t.pair(command);
        expect(verdict(a.prePr), `pre-pr-gate: ${command}`).toBe('deny');
        expect(verdict(a.decisionGate), `decision-gate: ${command}`).toBe('deny');
      }
    } finally { t.done(); }
  });

  it('N14 (E2, plan 7 T7): an unread create (a head from a variable) is refused by both hooks, both name the field, the cause and the gh api form, and the cli-skip tap is kept', async () => {
    // Breaks when: a hook prints a fixed string with no field, names gh pr create as the plain form (it hangs on this machine), or sends the builder to a tap that is not the problem.
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      const a = t.pair(`gh api repos/${R}/pulls -X POST -f head="$H" -f base=main -f title=t -F draft=true -F "body=@${t.bodyPath}"`);
      saveJson('P7-unread-head-text', { 'pre-pr-gate': a.prePr, 'decision-gate': a.decisionGate });
      for (const [name, ans] of [['pre-pr-gate', a.prePr], ['decision-gate', a.decisionGate]] as const) {
        expect(verdict(ans), name).toBe('deny');
        expect(reasonOf(ans), name).toMatch(/could not read the create's command: the command holds a variable/);
        expect(reasonOf(ans), name).toMatch(PLAIN);
        expect(reasonOf(ans), name).not.toMatch(/gh pr create --draft --head <branch>/);
        expect(reasonOf(ans), name).not.toMatch(/pre-pr\.mjs --body/);
      }
      expect(t.stored('cli-skip', 'feat/x', t.headX)).toBe(true);
    } finally { t.done(); }
  });

  it('N15 (aegis 1): gh pr new --head feat/y from the feat/x checkout: pre-pr-gate refuses it (not the accepted form) and the cli-skip tap is kept', async () => {
    // Breaks when: gh pr new reads no head, so the checkout stamp is used for feat/y.
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      t.tap('open-pr', 'feat/y', t.headY, OPEN_LABEL);
      const a = t.hook('pre-pr-gate', `gh pr new --draft --head feat/y --body-file "${t.bodyPath}"`);
      expect(verdict(a), JSON.stringify(a)).toBe('deny');
      expect(reasonOf(a)).toMatch(PLAIN);
      expect(t.stored('cli-skip', 'feat/x', t.headX)).toBe(true);
    } finally { t.done(); }
  });

  it('N16 (aegis 2): -f head=parcadei:main is refused by both hooks and the cli-skip tap is kept', async () => {
    // Breaks when: the owner is stripped, branch main reads as an early ALLOW in decision-gate, and a draft opens from another owner with no tap.
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      const a = t.pair(t.accepted('parcadei:main'));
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
      const plain = t.accepted();
      expect(verdict(t.hook('pre-pr-gate', plain)), 'control: no override').toBe('deny');
      expect(verdict(t.hook('pre-pr-gate', plain, { env })), 'the override lifts the stamp deny').not.toBe('deny');
      expect(verdict(t.hook('pre-pr-gate', `gh api repos/${R}/pulls -X POST -f head="$H" -f base=main -f title=t -F draft=true -F "body=@${t.bodyPath}"`, { env })), 'the override never lifts an unread deny').toBe('deny');
    } finally { t.done(); }
  });

  it('N18 (PIN): a payload that is not valid JSON, with create text, is refused by pre-pr-gate', async () => {
    // Breaks when: an unreadable payload that looks like a create is allowed (counsel T2: fail closed on raw text).
    const t = await setup();
    try {
      const raw = `{"tool_name":"Bash","tool_input":{"command":"${t.accepted().replace(/"/g, '')}"`;
      const a = t.hook('pre-pr-gate', '', { raw });
      expect(verdict(a), JSON.stringify(a)).toBe('deny');
    } finally { t.done(); }
  });

  it('N19 (aegis 7): Desktop Commander: a plain accepted create is allowed by both hooks, a single-quoted -f head decoy is refused by both', async () => {
    // Breaks when: the hooks read a single quote as a group under cmd.exe (cmd.exe passes it on as a character, so the decoy head is a real head).
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      const quoted = t.pair(t.accepted('feat/x', { title: `'x -f head=feat/y -f title=y'` }), { tool: DC });
      expect(verdict(quoted.prePr), JSON.stringify(quoted.prePr)).toBe('deny');
      expect(verdict(quoted.decisionGate), JSON.stringify(quoted.decisionGate)).toBe('deny');
      expect(t.stored('cli-skip', 'feat/x', t.headX)).toBe(true);
      const plain = t.pair(t.accepted(), { tool: DC });
      expect(verdict(plain.prePr), JSON.stringify(plain.prePr)).not.toBe('deny');
      expect(verdict(plain.decisionGate), JSON.stringify(plain.decisionGate)).not.toBe('deny');
    } finally { t.done(); }
  });

  it('N20 (counsel 0834 T3): the held-tap text of a linked worktree names the folder and the branch, both quoted', async () => {
    // Breaks when: the folder or the branch is printed unquoted, so a copied command breaks on the space in the folder name.
    const t = await setup({ checkout: 'main' });
    try {
      const { wt, headW } = t.linkedWorktree();
      t.tap('cli-skip', 'feat/w', headW, SKIP_LABEL);
      const a = t.hook('pre-pr-gate', t.accepted('feat/w'));
      saveJson('N20', { prePr: a });
      expect(verdict(a), JSON.stringify(a)).toBe('deny');
      expect(reasonOf(a)).toMatch(/open-pr/);
      expect(reasonOf(a), 'the folder is named and quoted').toContain(`'${wt}'`);
      expect(reasonOf(a), 'the branch is quoted').toMatch(/--branch 'feat\/w'/);
      expect(t.stored('cli-skip', 'feat/w', headW)).toBe(true);
    } finally { t.done(); }
  });

  it('N21 (aegis 15): two accepted creates in one command (same head or two heads) are refused by BOTH hooks and the cli-skip tap is kept', async () => {
    // Breaks when: a hook checks each create and allows a chain, so one cli-skip spend pays for two creates. The narrow reader refuses a chain as a whole (this row flipped from allow).
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      for (const command of [`${t.accepted()} && ${t.accepted()}`, `${t.accepted()} && ${t.accepted('feat/y')}`]) {
        const a = t.pair(command);
        expect(verdict(a.prePr), `pre-pr-gate: ${command}`).toBe('deny');
        expect(verdict(a.decisionGate), `decision-gate: ${command}`).toBe('deny');
      }
      expect(t.stored('cli-skip', 'feat/x', t.headX)).toBe(true);
    } finally { t.done(); }
  });

  it('S1 (seat row): the reader accepts a non-draft gh api create and the OLD draft rule of pre-pr-gate still denies it', async () => {
    // Breaks when: the reader is asked to enforce draft=true and the old rule is dropped, or the old draft rule stops denying a non-draft api create (draft=true is not enforced by the reader).
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      for (const [row, draft] of [['S1-no-draft-field', null], ['S1-draft-false', 'false']] as const) {
        const a = t.hook('pre-pr-gate', t.accepted('feat/x', { draft }));
        saveJson(row, { 'pre-pr-gate': a });
        expect(verdict(a), `${row}: ${JSON.stringify(a)}`).toBe('deny');
        expect(reasonOf(a), row).toContain('open as draft');
        expect(reasonOf(a), `${row}: the reader read this create, so the refusal is the old draft rule, not an unread create`).not.toMatch(/could not read the create's/);
      }
      expect(t.stored('cli-skip', 'feat/x', t.headX), 'a refused create keeps the cli-skip tap').toBe(true);
    } finally { t.done(); }
  });

  it('S2 (seat row, ONE-HOOK PROTECTION): one standalone gh pr create is refused by pre-pr-gate (gh api form in the text) and decision-gate leaves it to its old tap path, so only one hook protects this form', async () => {
    // Breaks when: pre-pr-gate allows a standalone gh pr create (then NO hook protects it), or decision-gate starts to refuse it with no tap problem (the old tap path is the design). Counsel E3: write this limit in the card.
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      const a = t.pair(`gh pr create --draft --head feat/x --body-file "${t.bodyPath}"`);
      saveJson('S2-standalone-pr-create', { 'pre-pr-gate': a.prePr, 'decision-gate': a.decisionGate });
      expect(verdict(a.prePr), JSON.stringify(a.prePr)).toBe('deny');
      expect(reasonOf(a.prePr)).toMatch(PLAIN);
      expect(verdict(a.decisionGate), `decision-gate keeps its own tap judgement: ${JSON.stringify(a.decisionGate)}`).toBe('allow');
      expect(t.stored('cli-skip', 'feat/x', t.headX), 'the refused create does not use the cli-skip tap').toBe(true);
    } finally { t.done(); }
  });
});
