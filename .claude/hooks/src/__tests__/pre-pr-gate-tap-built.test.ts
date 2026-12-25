/**
 * Card tap-used-on-refused-create: the BUILT pre-pr-gate hook, a real temp repo, a flag stamp and the real decision store in a temp file.
 * The payload proof of the card: a create with Dave's cli-skip tap but no open-pr tap is denied and leaves the cli-skip tap unused;
 * with both taps it is allowed and the cli-skip tap is used up.
 *
 *   - the built hook uses the cli-skip tap although the open-pr tap is missing   -> TB1
 *   - the built hook refuses the pair of taps                                    -> TB2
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
const DIST = join(resolve(HERE, '..', '..', '..', '..'), '.claude', 'hooks', 'dist', 'pre-pr-gate.mjs');
const BODY = 'tap proof body\n';
const sha256 = (t: string) => createHash('sha256').update(t).digest('hex');
const SKIP_LABEL = 'Skip the CLI review for this head (Recommended)';
const OPEN_LABEL = 'Open draft PR (Recommended)';
const KEY = 'Rev4nchist/Continuous-Claude-v3@feat/x';

const git = (cwd: string, ...args: string[]): string => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

// Each row starts several node processes and builds a temp repo: under a loaded machine the 5 s default times out (as in tap-spend-built).
describe('TB: the built gate, a real repo, a flag stamp and the real store', { timeout: 90_000 }, () => {
  async function setup() {
    const real = await import('../shared/decisions-store.js');
    const dir = mkdtempSync(join(tmpdir(), 'tap-built-'));
    git(dir, 'init', '-q', '-b', 'main');
    git(dir, 'config', 'user.email', 't@example.invalid');
    git(dir, 'config', 'user.name', 't');
    writeFileSync(join(dir, 'review-router.config.json'), JSON.stringify({ checkpoint: { enforce: false }, decisions: { enforce: true } }));
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'main');
    git(dir, 'remote', 'add', 'fork', 'https://github.com/Rev4nchist/Continuous-Claude-v3.git');
    git(dir, 'update-ref', 'refs/remotes/fork/main', 'HEAD');
    git(dir, 'checkout', '-q', '-b', 'feat/x');
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'branch');
    const head = git(dir, 'rev-parse', 'HEAD');
    const bodyPath = join(dir, 'body.md');
    writeFileSync(bodyPath, BODY);
    mkdirSync(join(dir, dirname(STAMP_REL)), { recursive: true });
    writeFileSync(join(dir, STAMP_REL), JSON.stringify({ head, branch: 'feat/x', at: new Date().toISOString(), body_sha256: sha256(BODY), cr_skipped: true, cr_skip_reason: 'flag', cr_finished_runs: 0, results: [] }));
    const file = join(dir, 'decisions.json');
    const tapRow = (step: 'cli-skip' | 'open-pr', label: string) => {
      const spec = { header: 'Q', question: 'Q?', options: [{ label }, { label: 'Other' }] };
      expect(real.offerWrite({ step, key: KEY, head, spec }).ok).toBe(true);
      expect(real.decisionRecord({ step, key: KEY, head, label })).toEqual({ ok: true });
    };
    const run = (): { permissionDecision?: string; permissionDecisionReason?: string } => {
      const command = `gh api repos/Rev4nchist/Continuous-Claude-v3/pulls -X POST -f head=feat/x -f base=main -f title=t -F draft=true -F "body=@${bodyPath.replace(/\\/g, '/')}"`;
      const payload = JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: dir, session_id: 's-tap-built' });
      // HOME and USERPROFILE are the temp folder: the built hook must not read the live config or state of the machine.
      const env: NodeJS.ProcessEnv = { ...process.env, HOME: dir, USERPROFILE: dir, CCV3_DECISIONS_FILE: file, CCV3_GUARD_DECISIONS_LOG: join(dir, 'guard.jsonl') };
      delete env.VITEST;
      const r = spawnSync('node', [DIST], { input: payload, encoding: 'utf8', windowsHide: true, env });
      expect(r.error, 'the hook did not start').toBeUndefined();
      expect(r.status, `exit code; stderr: ${r.stderr}`).toBe(0);
      // An empty answer is never an allow: an allow prints {}.
      expect(r.stdout.trim().length, 'stdout must not be empty').toBeGreaterThan(0);
      return (JSON.parse(r.stdout) as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } }).hookSpecificOutput ?? {};
    };
    const tapKept = (): boolean => real.decisionRead({ step: 'cli-skip', key: KEY, head }) !== null;
    return { dir, file, tapRow, run, tapKept, real };
  }

  it('TB1: the built hook denies a create with the cli-skip tap and no open-pr tap, and keeps the cli-skip tap', async () => {
    // Breaks when: the built gate uses the cli-skip tap while decision-gate denies the same create (PR 1114: Dave tapped cli-skip twice).
    const t = await setup();
    const saved = process.env.CCV3_DECISIONS_FILE;
    process.env.CCV3_DECISIONS_FILE = t.file;
    try {
      t.tapRow('cli-skip', SKIP_LABEL);
      const out = t.run();
      expect(out.permissionDecision).toBe('deny');
      expect(out.permissionDecisionReason ?? '').toMatch(/open-pr/);
      expect(t.tapKept(), 'the cli-skip tap must still be there').toBe(true);
    } finally {
      if (saved === undefined) delete process.env.CCV3_DECISIONS_FILE; else process.env.CCV3_DECISIONS_FILE = saved;
      rmSync(t.dir, { recursive: true, force: true });
    }
  });

  it('TB2: the built hook allows the create with both taps and uses up the cli-skip tap', async () => {
    // Breaks when: the new check refuses the pair, or the tap is never used up.
    const t = await setup();
    const saved = process.env.CCV3_DECISIONS_FILE;
    process.env.CCV3_DECISIONS_FILE = t.file;
    try {
      t.tapRow('cli-skip', SKIP_LABEL);
      t.tapRow('open-pr', OPEN_LABEL);
      const out = t.run();
      expect(out.permissionDecision, JSON.stringify(out)).not.toBe('deny');
      expect(t.tapKept(), 'the cli-skip tap is used up at the allow').toBe(false);
    } finally {
      if (saved === undefined) delete process.env.CCV3_DECISIONS_FILE; else process.env.CCV3_DECISIONS_FILE = saved;
      rmSync(t.dir, { recursive: true, force: true });
    }
  });
});
