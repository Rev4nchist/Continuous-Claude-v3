/**
 * decision-gate: a factory app repo has its own origin (card decision-gate-origin-repo-aware, parts 1 and 4). Real git and the REAL Deps, as
 * decision-gate-app-repos-git.test.ts: one temp folder holds the registry, the decision store, the router config and every repo.
 *
 * Found by Factory contract on factory-transfer-e2e: in a factory app repo origin is Dave's own repo (Rev4nchist/factory-scratch-check),
 * not the parcadei upstream. Today the push rule denies the NAME origin, and the land check reads the repo of the session folder.
 *
 * Folders: CC is a CCv3 checkout (fork = the CCv3 repo, origin = the parcadei upstream). A is a covered app repo whose only remote is
 * origin = Rev4nchist/factory-scratch-check. B is a covered app repo whose origin FETCH url is its own repo and whose PUSH url is parcadei.
 *
 * Each row names the change that turns it red:
 *   O1 CC push to origin denies (control, green today)                                   -> a rule that allows origin in CCv3
 *   O2 a tapped push of A to its own origin passes                                        -> a rule that denies the name origin
 *   O3 the same push with no tap asks for the ship tap, it is not a push-origin deny      -> a hard deny on the name
 *   O4 B (push url = parcadei) denies as push-origin: the PUSH url decides, not the fetch url -> a rule that reads only the fetch url
 *   O5 an unreadable origin url denies (fail closed)                                       -> an allow on a failed read
 *   O6 a push to a literal parcadei URL from A denies as push-origin, tap or not           -> a rule that reads only remote names
 *   L1 a land of an app PR from a CCv3 folder with -Repo names the app repo: its tap lands it -> a land key from the folder only
 *   L2 the same land with only the CCv3 tap on record (same PR number) is denied            -> a land key that ignores -Repo
 *   L3 -Repo and -RepoPath name different repos: denied (fail closed)                         -> a flag read that takes the first value
 *   L4 a land with no -Repo keeps the CCv3 key (control, green today)                         -> a land key that always reads -Repo
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { decisionKey, decisionRecord, offerWrite } from '../shared/decisions-store.js';
import { decide, realDeps } from '../decision-gate.js';
import { frozenClock, wideGitSpawn } from './wide-git-spawn.js';

vi.setConfig({ testTimeout: 30_000 });

const CCV3 = 'https://github.com/Rev4nchist/continuous-claude-v3.git';
const PARCADEI = 'https://github.com/parcadei/continuous-claude-v3.git';
const APP_REPO = 'rev4nchist/factory-scratch-check';
const APP_URL = 'https://github.com/Rev4nchist/factory-scratch-check.git';
const GITCONFIG = join(mkdtempSync(join(tmpdir(), 'dg-ora-gitcfg-')), 'gitconfig');
writeFileSync(GITCONFIG, '');
const FIXED = { GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z', GIT_AUTHOR_NAME: 'p', GIT_AUTHOR_EMAIL: 'p@example.invalid', GIT_COMMITTER_NAME: 'p', GIT_COMMITTER_EMAIL: 'p@example.invalid', GIT_CONFIG_GLOBAL: GITCONFIG, GIT_CONFIG_NOSYSTEM: '1' };
const REPO_VARS = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE', 'GIT_CEILING_DIRECTORIES'];
const cleanEnv = (): NodeJS.ProcessEnv => {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (REPO_VARS.includes(k.toUpperCase())) delete env[k];
  return env;
};
const git = (cwd: string, ...a: string[]) => spawnSync('git', a, { cwd, encoding: 'utf8', env: { ...cleanEnv(), ...FIXED } });
const ENV_KEYS = ['CCV3_DECISIONS_FILE', 'LANE_REGISTRY_PATH', 'CLAUDE_AGENT_ID'];
const saved: Record<string, string | undefined> = {};
const R: Record<string, string> = {};
let home = '';
let head = '';
let tree = '';

/** A remote whose remote HEAD names feat, so a push of feat is a default-branch push and needs the tap (else it would pass untapped and test nothing). */
const addRemote = (d: string, n: string, u: string): void => {
  git(d, 'remote', 'add', n, u);
  git(d, 'symbolic-ref', `refs/remotes/${n}/HEAD`, `refs/remotes/${n}/feat`);
};
function makeRepo(d: string, remotes: Record<string, string>): string {
  mkdirSync(d, { recursive: true });
  git(d, 'init', '-q', '-b', 'main');
  for (const [n, u] of Object.entries(remotes)) addRemote(d, n, u);
  git(d, 'commit', '-q', '--allow-empty', '-m', 'x');
  git(d, 'checkout', '-q', '-b', 'feat');
  return d;
}
const store = (): string => `${home}/decisions.json`;

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'dg-ora-')).replace(/\\/g, '/');
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  delete process.env.CLAUDE_AGENT_ID;
  process.env.CCV3_DECISIONS_FILE = store();
  const cfg = JSON.stringify({ decisions: { enforce: true } });
  writeFileSync(`${home}/review-router.config.json`, cfg);
  mkdirSync(`${home}/continuous-claude`, { recursive: true });
  writeFileSync(`${home}/continuous-claude/review-router.config.json`, cfg);
  R.cc = makeRepo(`${home}/cc`, { fork: CCV3, origin: PARCADEI });
  git(R.cc, 'update-ref', 'refs/remotes/fork/main', 'main');
  R.a = makeRepo(`${home}/app-a`, { origin: APP_URL });
  R.b = makeRepo(`${home}/app-b`, { origin: 'https://github.com/Rev4nchist/app-b.git' });
  git(R.b, 'remote', 'set-url', '--push', 'origin', PARCADEI);
  R.u = makeRepo(`${home}/app-u`, { origin: APP_URL }); // no registry entry: not covered
  head = git(R.a, 'rev-parse', 'feat').stdout.trim();
  tree = git(R.a, 'rev-parse', 'feat^{tree}').stdout.trim();
  const projects = [{ key: 'continuous-claude', path: R.cc }, { key: 'factory-scratch-check', path: R.a }, { key: 'app-b', path: R.b }];
  writeFileSync(`${home}/project-registry.json`, JSON.stringify({ projects }));
  process.env.LANE_REGISTRY_PATH = `${home}/project-registry.json`;
}, 120_000);
afterAll(() => {
  for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  rmSync(home, { recursive: true, force: true });
});

const bash = (cwd: string, command: string, extra: Record<string, unknown> = {}) => ({ tool_name: 'Bash', tool_input: { command }, cwd, session_id: 's-origin-repo-aware', ...extra });
const isolatedSpawn: NonNullable<Parameters<typeof realDeps>[0]>['spawn'] = wideGitSpawn((_cmd, args, o) =>
  spawnSync('git', args, { ...o, env: { ...cleanEnv(), GIT_CONFIG_GLOBAL: GITCONFIG, GIT_CONFIG_NOSYSTEM: '1' } }));
/** The real Deps with the temp folder as home. `failGetUrl` makes every `git remote get-url` fail (an unreadable remote url). */
const deps = (failGetUrl = false) => {
  const spawn: typeof isolatedSpawn = failGetUrl
    ? (cmd, args, o) => (Array.isArray(args) && args.includes('get-url') ? ({ status: 128, stdout: '', stderr: 'fatal: no such remote', pid: 0, output: [], signal: null } as never) : isolatedSpawn!(cmd, args, o))
    : isolatedSpawn;
  return { ...realDeps({ spawn, now: frozenClock() }), home };
};
const verdict = (input: object, failGetUrl = false): string => {
  const d = decide(input, deps(failGetUrl));
  return d.action === 'deny' ? `deny:${d.pattern}` : d.warn ? `warn:${d.warn.split(':')[0]}` : 'allow';
};
const clearStore = (): void => { rmSync(store(), { force: true }); };
const tap = (step: 'ship' | 'land', key: string, label: string): void => {
  expect(offerWrite({ step, key, head, tree, spec: { header: 'T', question: `Q ${key}?`, options: [{ label }, { label: 'Stop here' }] } }).ok).toBe(true);
  expect(decisionRecord({ step, key, head, label })).toEqual({ ok: true });
};
const tapShip = (key: string): void => tap('ship', key, 'Commit and push');

describe('O: the push rule reads the origin url, not the name origin', () => {
  it('O1: a CCv3 push to origin (the parcadei upstream) denies as push-origin (control)', () => {
    clearStore();
    expect(verdict(bash(R.cc, 'git push origin feat'))).toBe('deny:push-origin');
  });
  it('O2: a push of a covered app repo to its own origin passes with the ship tap', () => {
    clearStore();
    tapShip(`${APP_REPO}@feat`);
    expect(verdict(bash(R.a, 'git push origin feat'))).toBe('allow');
  });
  it('O3: the same push with no tap asks for the ship tap: it is not a push-origin deny', () => {
    clearStore();
    expect(verdict(bash(R.a, 'git push origin feat'))).toBe('deny:ship');
  });
  it('O4: an origin whose PUSH url is the parcadei upstream denies as push-origin, tap or not', () => {
    clearStore();
    tapShip('rev4nchist/app-b@feat');
    expect(verdict(bash(R.b, 'git push origin feat'))).toBe('deny:push-origin');
  });
  it('O5: an unreadable origin url denies (fail closed), also with a tap', () => {
    clearStore();
    tapShip(`${APP_REPO}@feat`);
    expect(verdict(bash(R.a, 'git push origin feat'), true)).toMatch(/^deny:/);
  });
  it('O7: a push of the app repo with -C from a CCv3 session folder passes with the ship tap (the git-free intent check reads the name origin)', () => {
    clearStore();
    tapShip(`${APP_REPO}@feat`);
    expect(verdict(bash(R.cc, `git -C ${R.a} push origin feat`))).toBe('allow');
  });
  it('O8: the same push through a cd from a CCv3 session folder passes with the ship tap', () => {
    clearStore();
    tapShip(`${APP_REPO}@feat`);
    expect(verdict(bash(R.cc, `cd ${R.a} && git push origin feat`))).toBe('allow');
  });
  it('O9: the git-safe wrapper form (how builders push) of a covered app repo to its own origin passes with the ship tap', () => {
    clearStore();
    tapShip(`${APP_REPO}@feat`);
    expect(verdict(bash(R.a, 'pwsh -NoProfile -File scripts/git-safe.ps1 push origin feat'))).toBe('allow');
  });
  // The shape Factory contract met on 12-09 (factory-transfer-e2e, 11:20 CST): the PowerShell tool, the tool cwd in the CCv3 checkout, and a
  // Set-Location to the app repo inside the command text. The deny line was "a push to origin is never allowed: origin is upstream (parcadei)".
  const pwsh = (cwd: string, command: string) => ({ tool_name: 'PowerShell', tool_input: { command }, cwd, session_id: 's-origin-repo-aware' });
  it('O11: PowerShell, session cwd in CCv3, Set-Location to the covered app repo, a piped push of its own origin: passes with the ship tap', () => {
    clearStore();
    tapShip(`${APP_REPO}@feat`);
    expect(verdict(pwsh(R.cc, `Set-Location -LiteralPath '${R.a}'; git push origin feat 2>&1 | Select-Object -Last 4`))).toBe('allow');
  });
  it('O12: the same without the pipe passes with the ship tap', () => {
    clearStore();
    tapShip(`${APP_REPO}@feat`);
    expect(verdict(pwsh(R.cc, `Set-Location -LiteralPath '${R.a}'; git push origin feat`))).toBe('allow');
  });
  // Seat ruling 12-09 (a guard that reads shell text fails closed): the push passes only when the text resolves to ONE final folder whose origin is not
  // parcadei. Each escape below must still deny: it is judged against the CCv3 checkout (origin = parcadei) when the folder is not surely the app repo.
  // The app tap is on record in each, so an allow would be the failure.
  it('E1: Set-Location to the app repo, then back to the CCv3 checkout, then the push: denies', () => {
    clearStore();
    tapShip(`${APP_REPO}@feat`);
    expect(verdict(pwsh(R.cc, `Set-Location -LiteralPath '${R.a}'; Set-Location -LiteralPath '${R.cc}'; git push origin feat`))).toBe('deny:push-origin');
  });
  it('E2: a variable path in the Set-Location: denies', () => {
    clearStore();
    tapShip(`${APP_REPO}@feat`);
    expect(verdict(pwsh(R.cc, `$p = '${R.a}'; Set-Location -LiteralPath $p; git push origin feat`))).toMatch(/^deny:/); // today: warn:cd-unexpanded (scope push only warns)
  });
  it('E3: git -C <CCv3 checkout> inside an app Set-Location: denies', () => {
    clearStore();
    tapShip(`${APP_REPO}@feat`);
    expect(verdict(pwsh(R.cc, `Set-Location -LiteralPath '${R.a}'; git -C ${R.cc} push origin feat`))).toBe('deny:push-origin');
  });
  it('E4: Push-Location back to the CCv3 checkout after the app Set-Location: denies', () => {
    clearStore();
    tapShip(`${APP_REPO}@feat`);
    expect(verdict(pwsh(R.cc, `Set-Location -LiteralPath '${R.a}'; Push-Location -LiteralPath '${R.cc}'; git push origin feat`))).toBe('deny:push-origin');
  });
  it('E5: the Set-Location sits inside a script block or an if: denies', () => {
    clearStore();
    tapShip(`${APP_REPO}@feat`);
    expect(verdict(pwsh(R.cc, `if ($env:NOPE) { Set-Location -LiteralPath '${R.a}' }; git push origin feat`))).toBe('deny:push-origin');
    expect(verdict(pwsh(R.cc, `& { Set-Location -LiteralPath '${R.a}' }; git push origin feat`))).toBe('deny:push-origin');
  });
  it('E7: the Set-Location follows a || (it may not run): denies', () => {
    clearStore();
    tapShip(`${APP_REPO}@feat`);
    expect(verdict(pwsh(R.cc, `Test-Path nope || Set-Location -LiteralPath '${R.a}'; git push origin feat`))).toBe('deny:push-origin');
  });
  it('E8: the Set-Location is joined to the push by || or & (only ; counts): denies', () => {
    clearStore();
    tapShip(`${APP_REPO}@feat`);
    expect(verdict(pwsh(R.cc, `Set-Location -LiteralPath '${R.a}' || git push origin feat`))).toBe('deny:push-origin');
    expect(verdict(pwsh(R.cc, `Set-Location -LiteralPath '${R.a}' & git push origin feat`))).toBe('deny:push-origin');
  });
  // CLI run 1 finding (decision-gate.ts:1548): the Bash tool has no Set-Location command, so the push runs in the session folder (CCv3, origin = parcadei).
  it('E9: the BASH tool, Set-Location to the app repo, then the push: denies (the relaxation is PowerShell only)', () => {
    clearStore();
    tapShip(`${APP_REPO}@feat`);
    expect(verdict(bash(R.cc, `Set-Location ${R.a}; git push origin feat`))).toBe('deny:push-origin');
    expect(verdict(bash(R.cc, `sl ${R.a}; git push origin feat`))).toBe('deny:push-origin');
  });
  // PR 1025 CodeRabbit finding (decision-gate.ts:2618): a command before && can fail and skip the Set-Location, so the push runs in CCv3.
  it('E10: the Set-Location follows && (it may be skipped): denies', () => {
    clearStore();
    tapShip(`${APP_REPO}@feat`);
    expect(verdict(pwsh(R.cc, `git diff --exit-code && Set-Location -LiteralPath '${R.u}'; git push origin feat`))).toBe('deny:push-origin');
  });
  it('E11: a continued line or another join before the Set-Location: denies; a complete statement and ; before it: passes', () => {
    clearStore();
    tapShip(`${APP_REPO}@feat`);
    expect(verdict(pwsh(R.cc, `git diff --exit-code &&\nSet-Location -LiteralPath '${R.u}'; git push origin feat`))).toBe('deny:push-origin');
    expect(verdict(pwsh(R.cc, `git diff --exit-code && sl '${R.u}'; git push origin feat`))).toBe('deny:push-origin');
    expect(verdict(pwsh(R.cc, `git status; Set-Location -LiteralPath '${R.a}'; git push origin feat`))).toBe('allow');
  });
  it('E6: two app Set-Locations (a second folder after the first): denies', () => {
    clearStore();
    tapShip(`${APP_REPO}@feat`);
    expect(verdict(pwsh(R.cc, `Set-Location -LiteralPath '${R.a}'; Set-Location -LiteralPath '${R.b}'; git push origin feat`))).toMatch(/^deny:/);
  });
  it('O10: a push to origin from a repo no registry entry covers is not judged by the gate (control)', () => {
    clearStore();
    expect(verdict(bash(R.u, 'git push origin feat'))).toBe('allow');
  });
  it('O6: a push to a literal parcadei URL from an app repo denies as push-origin, tap or not', () => {
    clearStore();
    tapShip(`${APP_REPO}@feat`);
    expect(verdict(bash(R.a, `git push ${PARCADEI} feat`))).toBe('deny:push-origin');
  });
});

describe('L: a land names its own repo with -Repo and -RepoPath', () => {
  const LAND = (flags: string): string => `pwsh -NoProfile -File scripts/github/land-pr.ps1 -Pr 2 ${flags}`.trim();
  it('L1: a land of an app PR from a CCv3 folder, -Repo naming the app repo, passes with the app tap', () => {
    clearStore();
    tap('land', decisionKey({ repo: APP_REPO, pr: 2 }), 'Land now (Recommended)');
    expect(verdict(bash(R.cc, LAND('-Repo Rev4nchist/factory-scratch-check')))).toBe('allow');
  });
  it('L2: the same land with only the CCv3 tap of the same PR number on record is denied', () => {
    clearStore();
    tap('land', decisionKey({ pr: 2 }), 'Land now (Recommended)');
    expect(verdict(bash(R.cc, LAND('-Repo Rev4nchist/factory-scratch-check')))).toBe('deny:land');
  });
  // Card pr-checkpoint-app-repo-ledger (item d): the question the deny offers must write the key this land reads.
  it('L10: an app land with no tap offers the Land question for that repo', () => {
    clearStore();
    const text = JSON.stringify(decide(bash(R.cc, LAND('-Repo Rev4nchist/factory-scratch-check')), deps()));
    expect(text).toContain(`ship-ask.mjs land --pr 2 --repo ${APP_REPO} --json`);
    // The script refuses another repo with no -RepoPath, so the offered command names it.
    expect(text).toContain(`land-pr.ps1 -Pr 2 -Repo ${APP_REPO} -RepoPath <clone of ${APP_REPO}> -CleanupOnly`);
  });
  it('L11: a CCv3 land with no tap offers the Land question with no repo flag (control)', () => {
    clearStore();
    const text = JSON.stringify(decide(bash(R.cc, LAND('')), deps()));
    expect(text).toContain('ship-ask.mjs land --pr 2 --json');
    expect(text).toContain('land-pr.ps1 -Pr 2 -CleanupOnly');
    expect(text).not.toContain('--repo');
  });
  it('L3: -Repo and -RepoPath that name different repos are denied, tap or not', () => {
    clearStore();
    tap('land', decisionKey({ repo: APP_REPO, pr: 2 }), 'Land now (Recommended)');
    expect(verdict(bash(R.cc, LAND(`-Repo Rev4nchist/factory-scratch-check -RepoPath ${R.b}`)))).toMatch(/^deny:/);
  });
  it('L4: a land with no -Repo keeps the CCv3 key (control)', () => {
    clearStore();
    tap('land', decisionKey({ pr: 2 }), 'Land now (Recommended)');
    expect(verdict(bash(R.cc, LAND('')))).toBe('allow');
  });
  it('L9: a -Repo value the gate cannot read denies, with both taps on record (fail closed)', () => {
    clearStore();
    tap('land', decisionKey({ repo: APP_REPO, pr: 2 }), 'Land now (Recommended)');
    tap('land', decisionKey({ pr: 2 }), 'Land now (Recommended)');
    for (const flags of ['-Repo $repo', '-Repo "$env:LAND_REPO"', '-Repo (Get-Content repo.txt)', '-Repo owner', '-Repo:$r']) {
      expect(verdict({ ...bash(R.cc, LAND(flags)), tool_name: 'PowerShell' }), flags).toBe('deny:land');
    }
  });
  // CLI review finding at dd3603d6: two lands of one PR number in one command were de-duplicated to one, so one tap covered both repos.
  const twoLands = (first: string, second: string): string[] => [`${LAND(first)}; ${LAND(second)}`, `${LAND(first)} && ${LAND(second)}`];
  const APP_FLAG = '-Repo Rev4nchist/factory-scratch-check';
  const OTHER_FLAG = '-Repo Rev4nchist/app-b';
  const rows: [string, () => string, string, string][] = [
    ['L5: app tap only, app land then CCv3 land of the same number', () => decisionKey({ repo: APP_REPO, pr: 2 }), APP_FLAG, ''],
    ['L6: CCv3 tap only, CCv3 land then app land of the same number', () => decisionKey({ pr: 2 }), '', APP_FLAG],
    ['L7: tap for one app repo only, lands of two app repos', () => decisionKey({ repo: APP_REPO, pr: 2 }), APP_FLAG, OTHER_FLAG],
  ];
  it.each(rows)('%s: denies', (_name, key, first, second) => {
    clearStore();
    tap('land', key(), 'Land now (Recommended)');
    for (const command of twoLands(first, second)) {
      expect(verdict(bash(R.cc, command))).toBe('deny:land');
      expect(verdict({ ...bash(R.cc, command), tool_name: 'PowerShell' })).toBe('deny:land');
    }
  });
  it('L8: both taps on record, lands of both repos in one command: passes', () => {
    clearStore();
    tap('land', decisionKey({ repo: APP_REPO, pr: 2 }), 'Land now (Recommended)');
    tap('land', decisionKey({ pr: 2 }), 'Land now (Recommended)');
    for (const command of twoLands(APP_FLAG, '')) expect(verdict(bash(R.cc, command))).toBe('allow');
  });
});
