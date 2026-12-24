/**
 * Card deny-guard-deadline: each guard that can refuse answers before its registered limit.
 * A PreToolUse hook past its limit is cancelled and the call runs.
 *
 * The rows run the BUILT hooks. A late run is planted from outside with a preload that moves process.uptime() forward,
 * so no source seam exists for it. Each late row has a control row: the same payload, not late, says no "time limit".
 */
import { spawnSync } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join, resolve } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { afterAll, describe, expect, it } from 'vitest';
import { GUARD_DEADLINE_MS } from '../shared/guard-deadline.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const HOOKS = resolve(HERE, '..', '..');
const ROOT = resolve(HOOKS, '..', '..');
const PRELOAD = pathToFileURL(join(HERE, 'fixtures', 'late-start-preload.mjs')).href;
const HOME = mkdtempSync(join(tmpdir(), 'guard-deadline-'));
afterAll(() => rmSync(HOME, { recursive: true, force: true }));

interface Run { decision: string | undefined; reason: string; log: string; status: number | null; ms: number; gitCalls: number }

function run(hook: string, payload: Record<string, unknown>, opts: { late?: boolean; unattended?: boolean; plant?: Record<string, string> } = {}): Run {
  const log = join(HOME, `${hook}-${Math.random().toString(36).slice(2)}.jsonl`);
  const gitLog = `${log}.git`;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME,
    USERPROFILE: HOME,
    CCV3_GUARD_DECISIONS_LOG: log,
    // No row may touch the real database.
    CONTINUOUS_CLAUDE_DB_URL: 'postgresql://nobody:nobody@127.0.0.1:1/nothing',
  };
  delete env.VITEST;
  delete env.CLAUDE_CODE_SESSION_ID;
  delete env.CLAUDE_CODE_SESSION_ATTENDED;
  delete env.CLAUDE_AGENT_ID;
  delete env.CI;
  if (opts.unattended) env.CLAUDE_CODE_SESSION_ATTENDED = '0';
  // `late`: far past any deadline. `plant`: the values of the preload, for a run that becomes late while it works.
  const plant = opts.late ? { GUARD_TEST_UPTIME_S: '600' } : opts.plant;
  if (plant) Object.assign(env, plant, { GUARD_TEST_GIT_LOG: gitLog });
  const dist = join(process.env.GUARD_DEADLINE_DIST || join(HOOKS, 'dist'), `${hook}.mjs`);
  const started = Date.now();
  const r = spawnSync(process.execPath, [...(plant ? ['--import', PRELOAD] : []), dist], {
    input: JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 'guard-deadline-test', cwd: ROOT, ...payload }),
    encoding: 'utf8',
    cwd: ROOT,
    env,
    timeout: 30_000,
    windowsHide: true,
  });
  let decision: string | undefined;
  let reason = '';
  if (opts.late || opts.plant) expect(String(r.stdout).split(/\r?\n/).filter(Boolean).length).toBeLessThanOrEqual(1);
  for (const line of String(r.stdout).split(/\r?\n/)) {
    try {
      const out = JSON.parse(line)?.hookSpecificOutput;
      if (out?.permissionDecision) {
        decision = out.permissionDecision;
        reason = String(out.permissionDecisionReason ?? '');
      }
    } catch { /* not a JSON line */ }
  }
  const ms = Date.now() - started;
  const gitCalls = existsSync(gitLog) ? readFileSync(gitLog, 'utf8').split('\n').filter(Boolean).length : 0;
  return { decision, reason, log: existsSync(log) ? readFileSync(log, 'utf8') : '', status: r.status, ms, gitCalls };
}

const bash = (command: string) => ({ tool_name: 'Bash', tool_input: { command } });
const task = (extra: Record<string, unknown>) => ({ tool_name: 'Task', tool_input: { description: 'x', prompt: 'read one file', ...extra } });
const PR_CREATE = 'gh api repos/Rev4nchist/Continuous-Claude-v3/pulls -X POST -f head=x -f base=main -f title=t';

/** hook, payload, the ruled answer at the deadline (attended). */
const LATE: [string, Record<string, unknown>, 'ask' | 'deny'][] = [
  ['destructive-command-guard', bash('ls'), 'ask'],
  ['commit-preflight', bash('git commit -m x'), 'ask'],
  ['dc-config-guard', { tool_name: 'mcp__plugin_desktop-commander_desktop-commander__set_config_value', tool_input: { key: 'fileReadLineLimit', value: 100 } }, 'ask'],
  ['scan-scope-guard', bash('ls'), 'ask'],
  ['rule-router', bash('ls'), 'ask'],
  ['plan-mode-approval-gate', { tool_name: 'ExitPlanMode', tool_input: { plan: 'one step' } }, 'deny'],
  ['explore-to-scout', task({ subagent_type: 'scout' }), 'ask'],
  ['no-haiku-enforcer', task({ subagent_type: 'scout', model: 'sonnet' }), 'ask'],
  ['pre-pr-gate', bash(PR_CREATE), 'deny'],
];

describe('a guard past its deadline answers, it does not get cancelled', () => {
  it.each(LATE)('%s answers %s with a time limit reason', (hook, payload, expected) => {
    const r = run(hook, payload, { late: true });
    expect(r.decision).toBe(expected);
    expect(r.reason).toMatch(/time limit/i);
  });

  it.each(LATE)('control: %s on time gives no time limit answer', (hook, payload) => {
    const r = run(hook, payload);
    expect(r.status).toBe(0);
    expect(r.reason).not.toMatch(/time limit/i);
  });

  it('destructive-command-guard denies, not asks, when no person can answer', () => {
    const r = run('destructive-command-guard', bash('ls'), { late: true, unattended: true });
    expect(r.decision).toBe('deny');
    expect(r.reason).toMatch(/time limit/i);
  });
});

describe('pre-pr-gate past its deadline', () => {
  it('passes a command that is not a PR create', () => {
    const r = run('pre-pr-gate', bash('git status'), { late: true });
    expect(r.decision).not.toBe('deny');
    expect(r.decision).not.toBe('ask');
  });
});

/**
 * The deadlines of the design, in seconds from process start: below the registered limit of each guard.
 * The rows start a hook two seconds short of its deadline and then give it more work than that.
 */
const twoSecondsShort = (hook: keyof typeof GUARD_DEADLINE_MS) => String(GUARD_DEADLINE_MS[hook] / 1000 - 2);

describe('slow work that is under way when the deadline passes', () => {
  it('destructive-command-guard stops its own synchronous read and asks', () => {
    const r = run('destructive-command-guard', bash('ls SLOWMARK'), {
      plant: { GUARD_TEST_UPTIME_S: twoSecondsShort('destructive-command-guard'), GUARD_TEST_SPIN_MARK: 'SLOWMARK', GUARD_TEST_SPIN_MS: '20000' },
    });
    expect(r.decision).toBe('ask');
    expect(r.reason).toMatch(/time limit/i);
    expect(r.ms).toBeLessThan(15_000);
  }, 40_000);

  const slowGit = { GUARD_TEST_UPTIME_S: twoSecondsShort('pre-pr-gate'), GUARD_TEST_GIT_MS: '10000', PRE_PR_GATE_GIT_TIMEOUT_MS: '60000' };

  it('pre-pr-gate with a slow git denies a PR create inside its deadline', () => {
    const r = run('pre-pr-gate', bash(PR_CREATE), { plant: slowGit });
    expect(r.decision).toBe('deny');
    expect(r.reason).toMatch(/time limit/i);
    expect(r.ms).toBeLessThan(8_000);
  }, 40_000);

  it('pre-pr-gate with a slow git passes another command and calls no git', () => {
    const r = run('pre-pr-gate', bash('git status'), { plant: slowGit });
    expect(r.decision).not.toBe('deny');
    expect(r.decision).not.toBe('ask');
    expect(r.gitCalls).toBe(0);
  }, 40_000);
});

describe('file-claims past its deadline', () => {
  const edit = { tool_name: 'Edit', tool_input: { file_path: join(ROOT, 'README.md'), old_string: 'a', new_string: 'b' } };
  const protectedWrite = { agent_id: 'a1', tool_name: 'Edit', tool_input: { file_path: join(HOME, '.claude', 'settings.json'), old_string: 'a', new_string: 'b' } };

  it('passes a claim it cannot check and writes a log row', () => {
    const r = run('file-claims', edit, { late: true });
    expect(r.decision).not.toBe('deny');
    expect(r.log).toMatch(/time limit/i);
  });

  it('still refuses a subagent write to a protected path', () => {
    const r = run('file-claims', protectedWrite, { late: true });
    expect(r.decision).toBe('deny');
    expect(r.reason).not.toMatch(/time limit/i);
  });
});

describe('each deadline sits below every registered limit of its guard', () => {
  const template = JSON.parse(readFileSync(join(ROOT, '.claude', 'settings.json.template'), 'utf8')) as {
    hooks: { PreToolUse: { hooks: { args?: string[]; timeout?: number }[] }[] };
  };
  const all = template.hooks.PreToolUse.flatMap((g) => g.hooks);

  it.each(Object.entries(GUARD_DEADLINE_MS))('%s', (name, deadline) => {
    const limits = all.filter((h) => (h.args ?? []).join(' ').includes(`/${name}.mjs`)).map((h) => h.timeout ?? 0);
    expect(limits.length).toBeGreaterThan(0);
    for (const seconds of limits) expect(seconds * 1000).toBeGreaterThanOrEqual(deadline + 1_500);
  });
});

describe('the template keeps the live limits', () => {
  const template = JSON.parse(readFileSync(join(ROOT, '.claude', 'settings.json.template'), 'utf8')) as {
    hooks: { PreToolUse: { hooks: { command?: string; args?: string[]; timeout?: number }[] }[] };
  };
  const all = template.hooks.PreToolUse.flatMap((g) => g.hooks);

  // Card small-fixes-failed-runs: Claude Code cancels a hook at its registered limit and runs the call. The smaller hooks had 5 and 15 s.
  it.each(['package-install-guard', 'destructive-command-guard', 'decision-gate', 'pre-pr-gate', 'scan-scope-guard', 'commit-preflight',
    'rule-router', 'holdout-scan', 'dc-config-guard', 'explore-to-scout', 'no-haiku-enforcer', 'plan-mode-approval-gate', 'pre-plan-memory',
    'pre-tool-knowledge'])('every %s registration has 60 seconds', (name) => {
    const limits = all.filter((h) => `${h.command} ${(h.args ?? []).join(' ')}`.includes(`${name}.mjs`)).map((h) => h.timeout);
    expect(limits.length).toBeGreaterThan(0);
    expect(limits.filter((t) => t !== 60)).toEqual([]);
  });
});

describe('a late stop leaves nothing half done', () => {
  const rules = join(HOME, 'rules');
  const state = join(HOME, 'rule-state');
  mkdirSync(rules, { recursive: true });
  mkdirSync(state, { recursive: true });
  writeFileSync(join(rules, 'manifest.json'), JSON.stringify({ rules: [{ id: 'zz-stall-rule', files: ['r.md'], mode: 'deny-first', command: ['^alpha'] }] }));
  writeFileSync(join(rules, 'r.md'), 'RULE-BODY');
  const env = { CLAUDE_RULES_ONDEMAND_DIR: rules, CLAUDE_RULE_ROUTER_STATE_DIR: state };

  it('rule-router gives back the marker of a rule it never showed', () => {
    const payload = { ...bash('alpha one'), session_id: 'stall-1' };
    const first = run('rule-router', payload, {
      plant: { ...env, GUARD_TEST_UPTIME_S: twoSecondsShort('rule-router'), GUARD_TEST_STALL_OPEN: 'zz-stall-rule' },
    });
    expect(first.decision).toBe('ask');
    const second = run('rule-router', payload, { plant: env });
    expect(second.decision).toBe('deny');
    expect(second.reason).toMatch(/RULE-BODY/);
  }, 40_000);

  it('rule-router gives a late SessionStart no PreToolUse answer', () => {
    const r = run('rule-router', { hook_event_name: 'SessionStart', source: 'compact' }, { plant: { ...env, GUARD_TEST_UPTIME_S: '600' } });
    expect(r.decision).toBeUndefined();
    expect(r.status).toBe(0);
  });

  it('pre-pr-gate past its deadline does not spend more time on a text that is slow to read', () => {
    const r = run('pre-pr-gate', bash(`${PR_CREATE} ; echo SLOWMARK`), {
      plant: { GUARD_TEST_UPTIME_S: '600', GUARD_TEST_SPIN_MARK: 'SLOWMARK', GUARD_TEST_SPIN_MS: '20000' },
    });
    expect(r.decision).toBe('deny');
    expect(r.ms).toBeLessThan(8_000);
  }, 40_000);

  it('commit-preflight asks for a late commit through git-safe', () => {
    const r = run('commit-preflight', bash('pwsh -NoProfile -File scripts/git-safe.ps1 commit -m x'), { late: true });
    expect(r.decision).toBe('ask');
    expect(r.reason).toMatch(/time limit/i);
  });
});
