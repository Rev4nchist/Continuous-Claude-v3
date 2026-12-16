/**
 * Card tap-used-on-refused-create, counsel HOLD at d7f1c9e9, verification plan rows 1 to 4 (the e2e proof): the payload goes into BOTH built hooks,
 * pre-pr-gate first, then decision-gate, on a temp repo and a temp store. Both answers and the store after each pair are saved when TAP_E2E_OUT names a folder.
 *
 *   - row 1: no open-pr tap: pre-pr-gate denies, names open-pr and the branch, adds no pre-pr.mjs rerun, keeps the cli-skip tap   -> BH1
 *   - row 2: a title that holds "--head" with both taps: both hooks allow, the cli-skip tap is used once                         -> BH2
 *   - row 3: --field=head=feat/y from the feat/x checkout: the taps of feat/x do not pay for feat/y, the tap is kept               -> BH3
 *   - row 4: two heads, one of them in a clustered -dH: pre-pr-gate denies and keeps the tap                                      -> BH4
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { STAMP_REL } from '../pre-pr-gate.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const DIST_DIR = join(resolve(HERE, '..', '..', '..', '..'), '.claude', 'hooks', 'dist');
const BODY = 'both hooks body\n';
const sha256 = (t: string) => createHash('sha256').update(t).digest('hex');
const SKIP_LABEL = 'Skip the CLI review for this head (Recommended)';
const OPEN_LABEL = 'Open draft PR (Recommended)';
const R = 'Rev4nchist/Continuous-Claude-v3';
const keyOf = (branch: string) => `${R}@${branch}`;
type Out = { permissionDecision?: string; permissionDecisionReason?: string };

const git = (cwd: string, ...args: string[]): string => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

async function setup() {
  const real = await import('../shared/decisions-store.js');
  const dir = mkdtempSync(join(tmpdir(), 'tap-both-'));
  // The store of this test process must be the temp file BEFORE any tap is written, or the rows go to Dave's live store (this happened once, 12-15 17:02).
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
  git(dir, 'checkout', '-q', '-b', 'feat/y');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'y');
  const headY = git(dir, 'rev-parse', 'HEAD');
  git(dir, 'checkout', '-q', '-b', 'feat/x', 'main');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'x');
  const headX = git(dir, 'rev-parse', 'HEAD');
  const bodyPath = join(dir, 'body.md').replace(/\\/g, '/');
  writeFileSync(bodyPath, BODY);
  mkdirSync(join(dir, dirname(STAMP_REL)), { recursive: true });
  writeFileSync(join(dir, STAMP_REL), JSON.stringify({ head: headX, branch: 'feat/x', at: new Date().toISOString(), body_sha256: sha256(BODY), cr_skipped: true, cr_skip_reason: 'flag', cr_finished_runs: 0, results: [] }));
  const file = join(dir, 'decisions.json');
  const tap = (step: 'cli-skip' | 'open-pr', branch: string, head: string, label: string) => {
    const spec = { header: 'Q', question: 'Q?', options: [{ label }, { label: 'Other' }] };
    expect(real.offerWrite({ step, key: keyOf(branch), head, spec }).ok).toBe(true);
    expect(real.decisionRecord({ step, key: keyOf(branch), head, label })).toEqual({ ok: true });
  };
  const hook = (name: string, command: string): Out => {
    const payload = JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: dir, session_id: 's-tap-both' });
    const env: NodeJS.ProcessEnv = { ...process.env, CCV3_DECISIONS_FILE: file, CCV3_GUARD_DECISIONS_LOG: join(dir, 'guard.jsonl') };
    delete env.VITEST;
    const r = spawnSync('node', [join(DIST_DIR, `${name}.mjs`)], { input: payload, encoding: 'utf8', windowsHide: true, env });
    expect(r.error, `${name} did not start`).toBeUndefined();
    expect(r.status, `${name} exit code; stderr: ${r.stderr}`).toBe(0);
    return (JSON.parse(r.stdout || '{}') as { hookSpecificOutput?: Out }).hookSpecificOutput ?? {};
  };
  const pair = (command: string) => ({ prePr: hook('pre-pr-gate', command), decisionGate: hook('decision-gate', command) });
  const stored = (step: 'cli-skip' | 'open-pr', branch: string, head: string) => real.decisionRead({ step, key: keyOf(branch), head }) !== null;
  /** Backdates the recorded time of one stored row in the TEMP store file (the store prunes a row older than 7 days at the next use). */
  const backdate = (step: 'cli-skip' | 'open-pr', branch: string, head: string, days: number): void => {
    const store = JSON.parse(readFileSync(file, 'utf8')) as { decisions: Record<string, { at: string; tapAt?: string }> };
    const row = store.decisions[`${step}\n${keyOf(branch)}\n${head}`];
    row.at = new Date(Date.now() - days * 24 * 3600 * 1000).toISOString();
    writeFileSync(file, JSON.stringify(store));
  };
  return { dir, headX, headY, bodyPath, tap, pair, stored, backdate, done };
}

/** Save the pair of answers and the store state of one row when TAP_E2E_OUT names a folder. */
function save(row: string, command: string, answers: unknown, state: unknown): void {
  const out = process.env.TAP_E2E_OUT;
  if (!out) return;
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, `built-both-hooks-${row}.json`), JSON.stringify({ row, command, answers, state }, null, 2));
}

// Each row starts several node processes and builds a temp repo: a loaded machine needs more than the 5 s default.
describe('BH: both built hooks, a real repo, a temp store (counsel verification rows 1 to 6)', { timeout: 90_000 }, () => {
  it('BH1 (row 1): no open-pr tap: pre-pr-gate denies with the open-pr text and no rerun footer, and the cli-skip tap is kept', async () => {
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      const command = `gh pr create --draft --head feat/x --body-file ${t.bodyPath}`;
      const a = t.pair(command);
      const state = { cliSkipKept: t.stored('cli-skip', 'feat/x', t.headX) };
      save('row1-missing-open-pr', command, a, state);
      expect(a.prePr.permissionDecision).toBe('deny');
      // Counsel 1851 T5: the proof is the PAIR. decision-gate also refuses this create (no open-pr tap), which is why the cli-skip tap must stay.
      expect(a.decisionGate.permissionDecision, 'decision-gate refuses a create with no open-pr tap').toBe('deny');
      const text = a.prePr.permissionDecisionReason ?? '';
      expect(text).toMatch(/open-pr/);
      expect(text).toMatch(/--branch feat\/x/);
      expect(text).not.toMatch(/pre-pr\.mjs --body/);
      expect(state.cliSkipKept).toBe(true);
    } finally { t.done(); }
  });

  it('BH2 (row 2): a title that holds --head, with both taps: pre-pr-gate allows and uses the cli-skip tap once', async () => {
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      const command = `gh pr create --draft --head feat/x --title "Fix --head parsing" --body-file ${t.bodyPath}`;
      const a = t.pair(command);
      const state = { cliSkipKept: t.stored('cli-skip', 'feat/x', t.headX), openPrKept: t.stored('open-pr', 'feat/x', t.headX) };
      save('row2-valid-head-in-title', command, a, state);
      expect(a.prePr.permissionDecision, JSON.stringify(a.prePr)).not.toBe('deny');
      // Counsel 1851 T5: "both hooks allow" means decision-gate too. A decision-gate that denied every create would otherwise pass this row.
      expect(a.decisionGate.permissionDecision, JSON.stringify(a.decisionGate)).not.toBe('deny');
      expect(state.cliSkipKept).toBe(false);
      expect(state.openPrKept).toBe(true);
    } finally { t.done(); }
  });

  it('BH3 (row 3): --field=head=feat/y from the feat/x checkout: the taps of feat/x do not pay for feat/y and the cli-skip tap is kept', async () => {
    const t = await setup();
    try {
      // Counsel 1851 T5: feat/x holds BOTH taps and the create is a draft, so the only reason left to deny is the head: the stamp is for feat/x, the create is for feat/y.
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      t.tap('open-pr', 'feat/y', t.headY, OPEN_LABEL);
      const command = `gh api repos/${R}/pulls -X POST --field=head=feat/y -F draft=true -F body=@${t.bodyPath}`;
      const a = t.pair(command);
      const state = { cliSkipOfXKept: t.stored('cli-skip', 'feat/x', t.headX) };
      save('row3-field-head-mismatch', command, a, state);
      expect(a.prePr.permissionDecision).toBe('deny');
      // Critic, closing review: decision-gate ALLOWS this create (feat/y holds its open-pr tap and the create is a draft), so the pre-pr-gate denial below is the only thing that stands.
      expect(a.decisionGate.permissionDecision, JSON.stringify(a.decisionGate)).not.toBe('deny');
      expect(a.prePr.permissionDecisionReason ?? '', 'the denial names the stamp commit mismatch').toMatch(/the stamp is for commit/);
      expect(a.prePr.permissionDecisionReason ?? '').not.toMatch(/open-pr question|kept unused|not a draft|non-draft/i);
      expect(state.cliSkipOfXKept).toBe(true);
    } finally { t.done(); }
  });

  it('BH4 (row 4): two heads, one in a clustered -dH: pre-pr-gate denies and the cli-skip tap is kept', async () => {
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      const command = `gh pr create --draft --head feat/x -dH feat/y --body-file ${t.bodyPath}`;
      const a = t.pair(command);
      const state = { cliSkipKept: t.stored('cli-skip', 'feat/x', t.headX) };
      save('row4-clustered-two-heads', command, a, state);
      expect(a.prePr.permissionDecision).toBe('deny');
      expect(state.cliSkipKept).toBe(true);
      expect(a.decisionGate.permissionDecision, 'decision-gate also refuses two heads').toBe('deny');
    } finally { t.done(); }
  });

  it('BH5 (counsel 1851 row 4): the bypass suite: an echo prefix, gh pr new, a redirect before the head and a wrapper never let the taps of feat/x pay for feat/y; a title that holds --head= is one head', async () => {
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      t.tap('open-pr', 'feat/y', t.headY, OPEN_LABEL);
      const B = `--body-file ${t.bodyPath}`;
      const denied = [
        `echo Starting pr create && gh pr create --draft --head feat/y ${B}`,
        `gh pr new --draft -H feat/y ${B}`,
        `gh pr create --draft ${B} 2>&1 --head feat/y`,
        `bash -c "gh pr create --draft -H feat/y ${B}"`,
      ];
      const rows = denied.map((command) => { const a = t.pair(command); return { command, a, kept: t.stored('cli-skip', 'feat/x', t.headX) }; });
      save('row4-bypass-suite', denied.join(' | '), rows, {});
      for (const r of rows) {
        expect(r.a.prePr.permissionDecision, r.command).toBe('deny');
        expect(r.kept, `${r.command}: the cli-skip tap of feat/x is kept`).toBe(true);
        // A create of feat/y has no stamp, so the stamp denial with its pre-pr advice is right here; the denials that are not about the stamp carry no footer (BH6, BH7).
      }
      const command = `gh pr create --draft --head feat/x --title "--head=feat/y" ${B}`;
      const a = t.pair(command);
      save('row4-title-head', command, a, { cliSkipKept: t.stored('cli-skip', 'feat/x', t.headX) });
      expect(a.prePr.permissionDecision, JSON.stringify(a.prePr)).not.toBe('deny');
      expect(a.decisionGate.permissionDecision, JSON.stringify(a.decisionGate)).not.toBe('deny');
      expect(t.stored('cli-skip', 'feat/x', t.headX)).toBe(false);
    } finally { t.done(); }
  });

  it('BH6 (counsel 1851 row 5): an owner-prefixed duplicate head and an empty head deny without a rerun footer and keep the cli-skip tap', async () => {
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      const commands = [
        `gh pr create --draft --head feat/x --head Rev4nchist:feat/x --body-file ${t.bodyPath}`,
        `gh pr create --draft --head feat/x --head= --body-file ${t.bodyPath}`,
      ];
      const rows = commands.map((command) => ({ command, a: t.pair(command), kept: t.stored('cli-skip', 'feat/x', t.headX) }));
      save('row5-owner-prefix-empty-head', commands.join(' | '), rows, {});
      for (const r of rows) {
        expect(r.a.prePr.permissionDecision, r.command).toBe('deny');
        expect(r.a.prePr.permissionDecisionReason ?? '', r.command).not.toMatch(/pre-pr\.mjs --body/);
        expect(r.a.decisionGate.permissionDecision, `${r.command}: decision-gate refuses it too`).toBe('deny');
        expect(r.kept, r.command).toBe(true);
      }
    } finally { t.done(); }
  });

  it('BH8 (seat note, PR 1126 round 5): a plain draft create with a trailing 2>&1: pre-pr-gate refuses it and keeps the tap, while decision-gate ALLOWS it (pinned on purpose)', async () => {
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      const command = `gh pr create --draft --head feat/x --body-file ${t.bodyPath} 2>&1`;
      const a = t.pair(command);
      const state = { cliSkipKept: t.stored('cli-skip', 'feat/x', t.headX) };
      save('row8-trailing-redirect', command, a, state);
      expect(a.prePr.permissionDecision).toBe('deny');
      expect(state.cliSkipKept).toBe(true);
      // decision-gate's parser reads a trailing 2>&1 and allows it (decision-gate-parser-b-create C5); pre-pr-gate, which takes its head only from the shared hand reader, refuses it. The two do not agree here:
      // this row pins the known over-refusal (fail closed). If decision-gate ever refuses it too, change this line.
      expect(a.decisionGate.permissionDecision ?? 'allow', JSON.stringify(a.decisionGate)).not.toBe('deny');
    } finally { t.done(); }
  });

  it('BH7 (counsel 1851 row 6): an open-pr row older than 7 days does not count: the gate holds the tap and keeps the cli-skip tap', async () => {
    const t = await setup();
    try {
      t.tap('cli-skip', 'feat/x', t.headX, SKIP_LABEL);
      t.tap('open-pr', 'feat/x', t.headX, OPEN_LABEL);
      t.backdate('open-pr', 'feat/x', t.headX, 8);
      const command = `gh pr create --draft --head feat/x --body-file ${t.bodyPath}`;
      const a = t.pair(command);
      const state = { cliSkipKept: t.stored('cli-skip', 'feat/x', t.headX) };
      save('row6-expired-open-pr', command, a, state);
      expect(a.prePr.permissionDecision).toBe('deny');
      expect(a.prePr.permissionDecisionReason ?? '').toMatch(/open-pr/);
      expect(a.prePr.permissionDecisionReason ?? '').not.toMatch(/pre-pr\.mjs --body/);
      expect(state.cliSkipKept).toBe(true);
    } finally { t.done(); }
  });
});
