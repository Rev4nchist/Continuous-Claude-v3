/**
 * Card tap-spend-after-create: the BUILT hooks (dist/pre-pr-gate.mjs, dist/decision-gate.mjs) on a temp repo, a temp decision store
 * and a temp guard log. Payloads carry a tool_use_id, as Claude Code sends them.
 *
 *   TB1 allow reserves the tap and spends nothing; the PostToolUse of that call (exit 0) spends it
 *   TB2 a failed create (PostToolUseFailure, no PR URL) releases the tap
 *   TB3 E1 end to end: decision-gate refuses a subagent create after pre-pr-gate allowed it; no PostToolUse fires;
 *       the retry (new tool_use_id) reserves again because the deny is logged for the old id
 *   TB4 two creates in a row with no deny logged: the second is denied (one reservation)
 * Set TAP_E2E_OUT to a folder to save each row's answers and store state.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { STAMP_REL } from '../pre-pr-gate.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const DIST_DIR = join(resolve(HERE, '..', '..', '..', '..'), '.claude', 'hooks', 'dist');
const BODY = 'tap spend body\n';
const sha256 = (t: string) => createHash('sha256').update(t).digest('hex');
const SKIP_LABEL = 'Skip the CLI review for this head (Recommended)';
const OPEN_LABEL = 'Open draft PR (Recommended)';
const R = 'Rev4nchist/Continuous-Claude-v3';
const keyOf = (branch: string) => `${R}@${branch}`;
type Out = { permissionDecision?: string; permissionDecisionReason?: string };
const createOf = (bodyPath: string): string => `gh api repos/${R}/pulls -X POST -f head=feat/x -f base=main -f title=t -F draft=true -F "body=@${bodyPath}"`;

const git = (cwd: string, ...args: string[]): string => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

async function setup(opts: { enforce?: boolean; openPrTap?: boolean; spendAfterCreate?: boolean } = {}) {
  const { enforce = true, openPrTap = true, spendAfterCreate = true } = opts;
  const real = await import('../shared/decisions-store.js');
  const dir = mkdtempSync(join(tmpdir(), 'tap-spend-'));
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
  writeFileSync(join(dir, 'review-router.config.json'), JSON.stringify({ checkpoint: { enforce: true }, decisions: { enforce, ...(spendAfterCreate ? { spendAfterCreate: true } : {}) } }));
  // pre-pr-gate reads spendAfterCreate from the home copy only, so it gets a temp home.
  const home = join(dir, 'home');
  mkdirSync(join(home, 'continuous-claude'), { recursive: true });
  writeFileSync(join(home, 'continuous-claude', 'review-router.config.json'), JSON.stringify({ decisions: { ...(spendAfterCreate ? { spendAfterCreate: true } : {}) } }));
  git(dir, 'add', 'review-router.config.json');
  git(dir, 'commit', '-q', '-m', 'main');
  git(dir, 'remote', 'add', 'fork', `https://github.com/${R}.git`);
  git(dir, 'update-ref', 'refs/remotes/fork/main', 'HEAD');
  git(dir, 'checkout', '-q', '-b', 'feat/x', 'main');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'x');
  const headX = git(dir, 'rev-parse', 'HEAD');
  const bodyPath = join(dir, 'body.md').replace(/\\/g, '/');
  writeFileSync(bodyPath, BODY);
  mkdirSync(join(dir, dirname(STAMP_REL)), { recursive: true });
  writeFileSync(join(dir, STAMP_REL), JSON.stringify({ head: headX, branch: 'feat/x', at: new Date().toISOString(), body_sha256: sha256(BODY), cr_skipped: true, cr_skip_reason: 'flag', cr_finished_runs: 0, results: [] }));
  const file = join(dir, 'decisions.json');
  const spec = (label: string) => ({ header: 'Q', question: 'Q?', options: [{ label }, { label: 'Other' }] });
  for (const [step, label] of ([['cli-skip', SKIP_LABEL], ['open-pr', OPEN_LABEL]] as const).filter(([s]) => openPrTap || s !== 'open-pr')) {
    expect(real.offerWrite({ step, key: keyOf('feat/x'), head: headX, spec: spec(label) }).ok).toBe(true);
    expect(real.decisionRecord({ step, key: keyOf('feat/x'), head: headX, label })).toEqual({ ok: true });
  }
  const env = (name: string): NodeJS.ProcessEnv => {
    // Both hooks get the temp home: neither may read the live config or state of the machine.
    const e: NodeJS.ProcessEnv = { ...process.env, CCV3_DECISIONS_FILE: file, CCV3_GUARD_DECISIONS_LOG: join(dir, 'guard.jsonl'), HOME: home, USERPROFILE: home };
    delete e.VITEST;
    return e;
  };
  const hook = (name: string, payload: Record<string, unknown>): { out: Out; raw: string } => {
    const r = spawnSync('node', [join(DIST_DIR, `${name}.mjs`)], { input: JSON.stringify({ tool_name: 'Bash', cwd: dir, session_id: 's-tap-spend', ...payload }), encoding: 'utf8', windowsHide: true, env: env(name) });
    expect(r.error, `${name} did not start`).toBeUndefined();
    expect(r.status, `${name} exit code; stderr: ${r.stderr}`).toBe(0);
    // An empty answer is never an allow: an allow prints {}.
    expect(r.stdout.trim().length, `${name}: stdout must not be empty`).toBeGreaterThan(0);
    return { out: (JSON.parse(r.stdout) as { hookSpecificOutput?: Out }).hookSpecificOutput ?? {}, raw: r.stdout };
  };
  const command = createOf(bodyPath);
  const pre = (name: string, id: string, extra: Record<string, unknown> = {}) => hook(name, { hook_event_name: 'PreToolUse', tool_use_id: id, tool_input: { command }, ...extra });
  const post = (id: string, event: 'PostToolUse' | 'PostToolUseFailure', response: Record<string, unknown>) => hook('pre-pr-gate', { hook_event_name: event, tool_use_id: id, tool_input: { command }, tool_response: response });
  const tapKept = () => real.decisionRead({ step: 'cli-skip', key: keyOf('feat/x'), head: headX }) !== null;
  const reservation = (): string => { const f = join(dir, 'cli-skip-reservations.json'); return existsSync(f) ? readFileSync(f, 'utf8') : ''; };
  return { dir, pre, post, tapKept, reservation, done };
}

function save(row: string, data: unknown): void {
  const out = process.env.TAP_E2E_OUT;
  if (!out) return;
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, `built-tap-spend-${row}.json`), JSON.stringify({ row, data }, null, 2));
}

// Each row starts several node processes and builds a temp repo: under a loaded machine the 5 s default timed out all six rows once (12-15 18:10).
describe('TB: built hooks, tool_use_id payloads, a temp store (card tap-spend-after-create)', { timeout: 90_000 }, () => {
  it('TB1: the allow reserves and spends nothing; PostToolUse exit 0 spends the tap', async () => {
    const t = await setup();
    try {
      const allow = t.pre('pre-pr-gate', 'toolu_1');
      const after = { tapKept: t.tapKept(), reservation: t.reservation() };
      const post = t.post('toolu_1', 'PostToolUse', { stdout: 'https://github.com/Rev4nchist/Continuous-Claude-v3/pull/9\n', exit_code: 0 });
      const end = { tapKept: t.tapKept(), reservation: t.reservation() };
      save('tb1', { allow, after, post, end });
      expect(allow.out.permissionDecision, JSON.stringify(allow.out)).not.toBe('deny');
      expect(after.tapKept).toBe(true);
      expect(after.reservation).toMatch(/toolu_1/);
      expect(post.raw.trim()).toBe('{}');
      expect(end.tapKept).toBe(false);
      expect(end.reservation).not.toMatch(/toolu_1/);
    } finally { t.done(); }
  });

  it('TB2: a failed create (PostToolUseFailure, no PR URL) releases the tap', async () => {
    const t = await setup();
    try {
      t.pre('pre-pr-gate', 'toolu_1');
      t.post('toolu_1', 'PostToolUseFailure', { stderr: 'gh: HTTP 500', exit_code: 1 });
      const end = { tapKept: t.tapKept(), reservation: t.reservation() };
      save('tb2', end);
      expect(end.tapKept).toBe(true);
      expect(end.reservation).not.toMatch(/toolu_1/);
      expect(t.pre('pre-pr-gate', 'toolu_2').out.permissionDecision).not.toBe('deny');
    } finally { t.done(); }
  });

  it('TB3: decision-gate refuses a subagent create after pre-pr-gate allowed it; no Post fires; the retry reserves again (E1)', async () => {
    const t = await setup();
    try {
      const prePr = t.pre('pre-pr-gate', 'toolu_1', { agent_id: 'a1' });
      const gate = t.pre('decision-gate', 'toolu_1', { agent_id: 'a1' });
      const retry = t.pre('pre-pr-gate', 'toolu_2');
      const state = { tapKept: t.tapKept(), reservation: t.reservation() };
      save('tb3', { prePr, gate, retry, state });
      expect(prePr.out.permissionDecision, JSON.stringify(prePr.out)).not.toBe('deny');
      expect(gate.out.permissionDecision, JSON.stringify(gate.out)).toBe('deny');
      expect(retry.out.permissionDecision, JSON.stringify(retry.out)).not.toBe('deny');
      expect(state.tapKept).toBe(true);
      expect(state.reservation).toMatch(/toolu_2/);
      expect(state.reservation).not.toMatch(/toolu_1/);
    } finally { t.done(); }
  });

  it('TB5 (E3): decisions.enforce false and no open-pr tap: the built pre-pr-gate allows and reserves; with enforce true it holds the tap', async () => {
    const off = await setup({ enforce: false, openPrTap: false });
    try {
      const allow = off.pre('pre-pr-gate', 'toolu_1');
      save('tb5-enforce-false', { allow, reservation: off.reservation() });
      expect(allow.out.permissionDecision, JSON.stringify(allow.out)).not.toBe('deny');
      expect(off.reservation()).toMatch(/toolu_1/);
    } finally { off.done(); }
    const on = await setup({ enforce: true, openPrTap: false });
    try {
      const held = on.pre('pre-pr-gate', 'toolu_1');
      save('tb5-enforce-true', { held, reservation: on.reservation() });
      expect(held.out.permissionDecision).toBe('deny');
      expect(held.out.permissionDecisionReason ?? '').toMatch(/open-pr/);
      expect(on.tapKept()).toBe(true);
      expect(on.reservation()).not.toMatch(/toolu_1/);
    } finally { on.done(); }
  });

  it('TB6 (H2): without decisions.spendAfterCreate the built hook spends at the allow and reserves nothing; a Post event never reaches a gate on the words inside tool_input (M1)', async () => {
    const t = await setup({ spendAfterCreate: false });
    try {
      const allow = t.pre('pre-pr-gate', 'toolu_1');
      const state = { tapKept: t.tapKept(), reservation: t.reservation() };
      const second = t.pre('pre-pr-gate', 'toolu_2');
      save('tb6-flag-off', { allow, state, second });
      expect(allow.out.permissionDecision, JSON.stringify(allow.out)).not.toBe('deny');
      expect(state.tapKept).toBe(false);
      expect(state.reservation).toBe('');
      expect(second.out.permissionDecision).toBe('deny');
    } finally { t.done(); }
    const g = await setup({ spendAfterCreate: false, openPrTap: false });
    try {
      // A PreToolUse payload that holds the words of a Post event in tool_input is still gated: here the missing open-pr tap makes pre-pr-gate hold the tap.
      const nested = g.pre('pre-pr-gate', 'toolu_1', { tool_input: { command: createOf(`${g.dir.replace(/\\/g, '/')}/body.md`), x: { hook_event_name: 'PostToolUse' } } });
      save('tb6-nested-event-key', { nested });
      expect(nested.out.permissionDecision, JSON.stringify(nested.out)).toBe('deny');
    } finally { g.done(); }
  });

  it('TB4: two creates with no deny logged and no Post: the second is denied', async () => {
    const t = await setup();
    try {
      const first = t.pre('pre-pr-gate', 'toolu_1');
      const second = t.pre('pre-pr-gate', 'toolu_2');
      save('tb4', { first, second });
      expect(first.out.permissionDecision).not.toBe('deny');
      expect(second.out.permissionDecision, JSON.stringify(second.out)).toBe('deny');
      expect(t.tapKept()).toBe(true);
    } finally { t.done(); }
  });
});
