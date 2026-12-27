/**
 * decision-gate in an app folder that is registered only in the local registry file (card guard-older-gaps).
 * `lane.mjs project register` writes an app board into <home>/.claude/state/project-registry.local.json, not into the tracked file.
 * Real git and the real Deps. The home, both registry files, the decision store and the guard log are in one temp folder.
 *
 * Each case names the source change that turns it red:
 *   G1 open, ready, merge or a push to main passes there         -> the registry reader skips the local file
 *   G2 a work branch push needs a tap there                      -> every push of a covered folder is denied
 *   G3 a worktree of that folder is not judged                   -> the local entries miss the main-root walk
 *   G4 a tracked inactive entry of the same key hides the local  -> drop the tombstone rule
 *   G5 a local entry moves a tracked key to another folder       -> drop "the tracked entry wins"
 *   G6 a corrupt local file passes, or a missing one blocks      -> treat corrupt as empty, or missing as corrupt
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { decide, realDeps } from '../decision-gate.js';
import { frozenClock, wideGitSpawn } from './wide-git-spawn.js';

vi.setConfig({ testTimeout: 30_000 });

const ENV_KEYS = ['CCV3_DECISIONS_FILE', 'CCV3_GUARD_DECISIONS_LOG', 'LANE_REGISTRY_PATH', 'LANE_REGISTRY_LOCAL', 'CLAUDE_AGENT_ID', 'HOME', 'USERPROFILE'];
const saved: Record<string, string | undefined> = {};
const REPO_VARS = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE', 'GIT_CEILING_DIRECTORIES'];
let home = '';
let app = '';
let worktree = '';
let head = '';

const gitEnv = (): NodeJS.ProcessEnv => {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (REPO_VARS.includes(k.toUpperCase())) delete env[k];
  return { ...env, GIT_CONFIG_GLOBAL: `${home}/gitconfig`, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'p', GIT_AUTHOR_EMAIL: 'p@example.invalid', GIT_COMMITTER_NAME: 'p', GIT_COMMITTER_EMAIL: 'p@example.invalid' };
};
const git = (cwd: string, ...a: string[]) => spawnSync('git', a, { cwd, encoding: 'utf8', env: gitEnv() });
const isolatedSpawn: NonNullable<Parameters<typeof realDeps>[0]>['spawn'] = wideGitSpawn((_cmd, args, o) => spawnSync('git', args, { ...o, env: gitEnv() }));

const trackedFile = (): string => `${home}/.claude/project-registry.json`;
const localFile = (): string => `${home}/.claude/state/project-registry.local.json`;
const write = (file: string, projects: unknown[]): void => writeFileSync(file, JSON.stringify({ projects }));
const ccEntry = (): object => ({ key: 'continuous-claude', path: `${home}/continuous-claude`, status: 'active' });

const verdict = (cwd: string, command: string): string => {
  const d = decide({ tool_name: 'Bash', tool_input: { command }, cwd, session_id: 's-app-local' }, { ...realDeps({ spawn: isolatedSpawn, now: frozenClock() }), home });
  return d.action === 'deny' ? `deny:${d.pattern}` : d.warn ? `warn:${d.warn.split(':')[0]}` : 'allow';
};
const OPEN = 'gh api repos/acme/app-l/pulls -X POST -F draft=true -F head=feat -F base=main -F body=@b.md -f title=t';
const tapped = (cwd: string): string[] => [verdict(cwd, OPEN), verdict(cwd, 'gh pr ready 1'), verdict(cwd, `gh pr merge 1 --match-head-commit ${head}`), verdict(cwd, 'git push up main')];
const DENIED = ['deny:open-pr', 'deny:ready', 'deny:land', 'deny:ship'];

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'dg-app-local-')).replace(/\\/g, '/');
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  delete process.env.CLAUDE_AGENT_ID;
  delete process.env.LANE_REGISTRY_PATH;
  delete process.env.LANE_REGISTRY_LOCAL;
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.CCV3_DECISIONS_FILE = `${home}/decisions.json`;
  process.env.CCV3_GUARD_DECISIONS_LOG = `${home}/guard-decisions.jsonl`;
  writeFileSync(`${home}/gitconfig`, '');
  const cfg = JSON.stringify({ decisions: { enforce: true } });
  writeFileSync(`${home}/review-router.config.json`, cfg);
  mkdirSync(`${home}/continuous-claude`, { recursive: true });
  writeFileSync(`${home}/continuous-claude/review-router.config.json`, cfg);
  mkdirSync(`${home}/.claude/state`, { recursive: true });
  app = `${home}/app-l`;
  mkdirSync(app);
  git(app, 'init', '-q', '-b', 'main');
  git(app, 'remote', 'add', 'up', 'https://github.com/acme/app-l.git');
  git(app, 'symbolic-ref', 'refs/remotes/up/HEAD', 'refs/remotes/up/main');
  git(app, 'commit', '-q', '--allow-empty', '-m', 'x');
  git(app, 'checkout', '-q', '-b', 'feat');
  head = git(app, 'rev-parse', 'feat').stdout.trim();
  worktree = `${home}/wt-l`;
  git(app, 'worktree', 'add', '-q', '-b', 'wtb', worktree);
}, 120_000);
beforeEach(() => {
  write(trackedFile(), [ccEntry()]);
  write(localFile(), [{ key: 'app-l', path: app, status: 'active' }]);
});
afterAll(() => {
  for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  rmSync(home, { recursive: true, force: true });
});

describe('an app folder registered only in the local registry file', () => {
  it('G1 open, ready, merge and a push to main are denied', () => {
    expect(tapped(app)).toEqual(DENIED);
  });
  it('G2 a work branch push stays free', () => {
    expect(verdict(app, 'git push up feat')).toBe('allow');
  });
  it('G3 a worktree of the folder is judged too', () => {
    expect(verdict(worktree, 'git push up main')).toBe('deny:ship');
  });
  it('G4 a tracked inactive entry of the same key is a tombstone', () => {
    write(trackedFile(), [ccEntry(), { key: 'app-l', path: app, status: 'inactive' }]);
    expect(tapped(app)).toEqual(DENIED);
  });
  it('G5 a tracked live entry of the same key wins over the local one', () => {
    write(trackedFile(), [ccEntry(), { key: 'app-l', path: `${home}/elsewhere`, status: 'active' }]);
    expect(verdict(app, 'git push up main')).toBe('allow');
  });
  it('G6 a corrupt local file denies; a missing one is silent', () => {
    writeFileSync(localFile(), '{');
    expect(verdict(app, 'git push up feat')).toBe('deny:registry-corrupt');
    rmSync(localFile());
    expect(verdict(app, 'git push up main')).toBe('allow');
  });
});
