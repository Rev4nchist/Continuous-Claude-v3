/**
 * Card gh-graphql-file-query-gate (P2, Dave's tap 2026-11-30 19:00 CST). A `gh api graphql` call whose query text is read from a file or stdin carries no mutation
 * name in the command, so no rule read it: it could mark a PR ready or change a PR with no tap (checkpoint-shapes.ts "Residual (accepted)"). decision-gate now denies
 * that form (deny-only, no allow path, no tap can cover text nobody read) in a CCv3 folder and in a covered app folder. The BUILT hook is fed real payloads in
 * throwaway git folders; the guard log and the decision store are temp files. Each group names the change that turns it red:
 *   FG1  -F or -f query=@file, query=@- and --input are denied in CCv3 and in a covered app folder  -> the rule is dropped, or reads one flag spelling only
 *   FG2  gh flags first, gh.exe, a quoted gh, extra gh api flags before graphql                      -> the shape needs `gh api graphql` glued together
 *   FG3  a bash backslash line, a PowerShell backtick line, the PowerShell tool                      -> the text is read as one shell's single line only
 *   FG4  an inline query, a REST call, --input on a REST path, text only searched by rg or grep, an uncovered folder, an unrelated command pass
 *                                                                                                     -> the rule over-denies beyond its shape or its folders
 *   FG5  the deny names the way out (an inline query) and the row reason is the rule name           -> a bare refusal, or a reason that names a CCv3 script in an app folder
 * Every name here is made up.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// Each row starts the built hook up to six times (a Node start plus its git reads). On a busy machine one row passed the 5 s default and timed out (5251 ms, 12-12), as the
// setup limits in vitest.config.ts (60 s) already allow. A hang still fails: a stuck row waits 60 s, not forever. No assert changes.
vi.setConfig({ testTimeout: 60_000 });

const HERE = dirname(fileURLToPath(import.meta.url));
const DIST = join(resolve(HERE, '..', '..', '..', '..'), '.claude', 'hooks', 'dist', 'decision-gate.mjs');
const CCV3_URL = 'https://github.com/Rev4nchist/Continuous-Claude-v3.git';
const APP_URL = 'https://github.com/acme/app-fg.git';
const OTHER_URL = 'https://github.com/acme/other-fg.git';

let root = '';
let home = '';
const dirs: Record<'cc' | 'wt' | 'app' | 'plain', string> = { cc: '', wt: '', app: '', plain: '' };
const git = (cwd: string, ...args: string[]): void => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
};
function repo(name: string, url: string): string {
  const d = join(root, name);
  mkdirSync(d, { recursive: true });
  git(d, 'init', '-q', '-b', 'feat');
  git(d, 'config', 'user.email', 't@example.invalid');
  git(d, 'config', 'user.name', 't');
  git(d, 'remote', 'add', 'fork', url);
  writeFileSync(join(d, 'review-router.config.json'), JSON.stringify({ decisions: { enforce: true, enforcePush: true } }));
  git(d, 'add', '.');
  git(d, 'commit', '-q', '-m', 'probe');
  return d;
}
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'fgq-')));
  dirs.cc = repo('cc', CCV3_URL);
  dirs.app = repo('app-fg', APP_URL);
  dirs.plain = repo('other-fg', OTHER_URL);
  dirs.wt = join(dirs.cc, '.claude', 'worktrees', 'wt-fg'); // a folder under the CCv3 checkout, as a worktree of it is
  mkdirSync(dirs.wt, { recursive: true });
  // Only app-fg is a registered, active project: that makes it a covered folder. other-fg is registered nowhere.
  // The CCv3 checkout is listed too, as on a real machine: its status then never rests on a 2 s git read that a busy machine can time out (card decision-gate-graphql-flake).
  writeFileSync(join(root, 'project-registry.json'), JSON.stringify({ projects: [{ key: 'continuous-claude', path: dirs.cc }, { key: 'app-fg', path: dirs.app }] }));
  // A covered app folder reads decisions.enforce from the HOME copy only (homeFlags), so the child gets its own home: a clean machine (Hooks CI on Linux) has none.
  home = join(root, 'home');
  mkdirSync(join(home, 'continuous-claude'), { recursive: true });
  writeFileSync(join(home, 'continuous-claude', 'review-router.config.json'), JSON.stringify({ decisions: { enforce: true, enforcePush: true } }));
}, 120_000);
afterAll(() => { if (root !== '') rmSync(root, { recursive: true, force: true }); });

type Row = { hook: string; decision: string; reason: string; tool: string };
/** The hook's stdout decision and the deny row it wrote. A hook that did not run is a test failure, never an allow. */
function ask(command: string, where: keyof typeof dirs = 'cc', tool = 'Bash', extraEnv: NodeJS.ProcessEnv = {}): { denied: boolean; why: string; row?: Row } {
  const cwd = dirs[where];
  const log = join(root, `guard-${Math.random().toString(16).slice(2)}.jsonl`);
  const env: NodeJS.ProcessEnv = { ...process.env, CCV3_DECISIONS_FILE: join(root, 'decisions.json'), CCV3_GUARD_DECISIONS_LOG: log, LANE_REGISTRY_PATH: join(root, 'project-registry.json'), HOME: home, USERPROFILE: home, ...extraEnv };
  delete env.VITEST;
  const r = spawnSync('node', [DIST], { input: JSON.stringify({ tool_name: tool, tool_input: { command }, cwd, session_id: 's-fgq' }), encoding: 'utf8', windowsHide: true, env });
  expect(r.error, 'the hook did not start').toBeUndefined();
  expect(r.status, `exit code; stderr: ${r.stderr}`).toBe(0);
  const out = JSON.parse(r.stdout) as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } };
  const rows = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Row) : [];
  return { denied: out.hookSpecificOutput?.permissionDecision === 'deny', why: out.hookSpecificOutput?.permissionDecisionReason ?? '', row: rows.find((x) => x.hook === 'decision-gate' && x.decision === 'deny') };
}

const FILE_FED: [string, string][] = [
  ['-F query=@file', 'gh api graphql -F query=@q.graphql'],
  ['the /graphql path', 'gh api /graphql -F query=@q.graphql'],
  ['the full graphql URL', 'gh api https://api.github.com/graphql --input body.json'],
  ['-f query=@file', 'gh api graphql -f query=@q.graphql'],
  ['--field query=@file', 'gh api graphql --field query=@q.graphql'],
  ['--raw-field query=@file', 'gh api graphql --raw-field query=@q.graphql'],
  ['-F query=@- (stdin)', 'cat q.graphql | gh api graphql -F query=@-'],
  ['--input file', 'gh api graphql --input body.json'],
  ['--input - (stdin)', 'cat body.json | gh api graphql --input -'],
  ['--input=file', 'gh api graphql --input=body.json'],
  ['a variable beside the file query', 'gh api graphql -F query=@q.graphql -F id=PR_node1'],
];

describe('FG1 a file-fed or stdin-fed GraphQL query is denied in CCv3 and in a covered app folder', () => {
  it.each(FILE_FED)('CCv3: %s', (_n, cmd) => {
    const a = ask(cmd, 'cc');
    expect(a.denied, `must be denied: ${a.why}`).toBe(true);
  });
  it.each(FILE_FED)('app folder: %s', (_n, cmd) => {
    const a = ask(cmd, 'app');
    expect(a.denied, `must be denied: ${a.why}`).toBe(true);
  });
});

describe('FG2 gh flags first, gh.exe, a quoted gh and flags before graphql', () => {
  it.each([
    ['flag-first -R', 'gh -R acme/app-fg api graphql -F query=@q.graphql'],
    ['--repo= flag-first', 'gh --repo=acme/app-fg api graphql --input body.json'],
    ['gh.exe', 'gh.exe api graphql -F query=@q.graphql'],
    ['a quoted gh', '"gh" api graphql -F query=@q.graphql'],
    ['flags before graphql', 'gh api --hostname github.com graphql -F query=@q.graphql'],
    ['upper case', 'GH API GRAPHQL -F query=@q.graphql'],
    ['chained after another command', 'echo ok && gh api graphql -F query=@q.graphql'],
  ])('%s', (_n, cmd) => {
    const a = ask(cmd, 'cc');
    expect(a.denied, `must be denied: ${a.why}`).toBe(true);
  });
});

describe('FG2b the PowerShell call operator and a gh path (CLI run 1 finding 3)', () => {
  it.each([
    ['& "path\\gh.exe" (quoted, spaces)', '& "C:\\Program Files\\GitHub CLI\\gh.exe" api graphql --input body.json'],
    ["& 'path\\gh.exe' (single quotes)", "& 'C:\\Program Files\\GitHub CLI\\gh.exe' api graphql -F query=@q.graphql"],
    ['& path\\gh.exe (unquoted)', '& C:\\tools\\gh.exe api graphql --input body.json'],
    ['"path\\gh.exe" with no operator', '"C:\\tools\\gh.exe" api graphql -F query=@q.graphql'],
    ['a bash path /usr/bin/gh', '/usr/bin/gh api graphql --input body.json'],
    ['& $ghExe (a variable holds the program)', '& $ghExe api graphql --input q.json'],
    ['gh.cmd', 'gh.cmd api graphql -F query=@q.graphql'],
    ['an alias word (g)', 'g api graphql -F query=@q.graphql'],
    ['a bash variable holds the program', '$GH api graphql --input q.json'],
  ])('%s is denied', (_n, cmd) => {
    expect(ask(cmd, 'cc', 'PowerShell').denied, 'PowerShell tool').toBe(true);
    expect(ask(cmd, 'cc', 'Bash').denied, 'Bash tool').toBe(true);
    expect(ask(cmd, 'app', 'PowerShell').denied, 'app folder').toBe(true);
  });
  it('a read command that only names the form still passes (the excuse is kept)', () => {
    expect(ask('rg "api graphql --input body.json" docs', 'cc').denied).toBe(false);
    expect(ask('cat notes.txt | grep "api graphql -F query=@q"', 'cc').denied).toBe(false);
  });
  it('an api call with no graphql word, or a graphql word with no file flag, still passes', () => {
    expect(ask('curl https://x.invalid/api --input body.json', 'cc').denied).toBe(false);
    expect(ask("g api graphql -f query='{ viewer { login } }'", 'cc').denied).toBe(false);
  });
});

describe('FG2c an unresolved folder change is unplaced (CLI run 1 finding 1)', () => {
  it.each([
    ['cd $X; gh api graphql -F query=@q.graphql', 'cd $X; gh api graphql -F query=@q.graphql'],
    ['cd "$APP" && gh api graphql --input body.json', 'cd "$APP" && gh api graphql --input body.json'],
    ['Set-Location $X; gh api graphql --input body.json', 'Set-Location $X; gh api graphql --input body.json'],
  ])('from an uncovered folder: %s', (_n, cmd) => {
    const a = ask(cmd, 'plain', cmd.startsWith('Set-Location') ? 'PowerShell' : 'Bash');
    expect(a.denied, `must be denied: ${a.why}`).toBe(true);
    expect(a.why).toMatch(/inline/i);
  });
  it('a literal cd into an uncovered folder still passes', () => {
    expect(ask(`cd "${dirs.plain.replace(/\\/g, '/')}" && gh api graphql -F query=@q.graphql`, 'plain').denied).toBe(false);
  });
});

// FG2d: the answer must not rest on a git read that can time out. The hook gives each git read 2 s; a busy machine passes that, the read throws, and the folder is
// placed by the registry alone. GIT_DIR on a missing folder makes every git read fail at once, with no timing (what a timeout does to the hook). A folder under the
// CCv3 root in the registry is CCv3 whatever git says (it denies); a folder no registry lists is outside the rule (seat ruling 12-12: accepted as designed, it allows).
describe('FG2d git cannot be read: a registered CCv3 checkout and a worktree under it still deny, an unregistered folder is outside the rule', () => {
  const noGit = (): NodeJS.ProcessEnv => ({ GIT_DIR: join(root, 'no-such-git-dir') });
  it.each([
    ['the CCv3 checkout', 'cc'],
    ['a worktree under the CCv3 checkout', 'wt'],
  ] as const)('%s: denied in the Bash and the PowerShell tool', (_n, where) => {
    expect(ask('gh api graphql -F query=@q.graphql', where, 'Bash', noGit()).denied, 'Bash tool').toBe(true);
    expect(ask('gh api graphql --input body.json', where, 'PowerShell', noGit()).denied, 'PowerShell tool').toBe(true);
  });
  it('an unregistered folder with no readable git is outside the rule (the named, accepted limit)', () => {
    expect(ask('gh api graphql -F query=@q.graphql', 'plain', 'Bash', noGit()).denied).toBe(false);
  });
});

describe('FG3 line continuations and the PowerShell tool', () => {
  it('a bash backslash line joins the flag to the call', () => {
    const a = ask('gh api graphql \\\n  -F query=@q.graphql', 'cc');
    expect(a.denied, a.why).toBe(true);
  });
  it('a PowerShell backtick line joins the flag to the call', () => {
    const a = ask('gh api graphql `\n  -F query=@q.graphql', 'cc', 'PowerShell');
    expect(a.denied, a.why).toBe(true);
  });
  it('the PowerShell tool, one line', () => {
    const a = ask('gh api graphql -F query=@q.graphql', 'app', 'PowerShell');
    expect(a.denied, a.why).toBe(true);
  });
  it('a backslash line in the PowerShell tool and a backtick line in the Bash tool both deny (each shell may join)', () => {
    expect(ask('gh api graphql \\\n  --input body.json', 'cc', 'PowerShell').denied).toBe(true);
    expect(ask('gh api graphql `\n  --input body.json', 'cc', 'Bash').denied).toBe(true);
  });
});

describe('FG4 what the rule leaves alone', () => {
  it.each([
    ['an inline read query', "gh api graphql -f query='{ viewer { login } }'"],
    ['an inline query with a variable', "gh api graphql -f query='query($n:Int!){ repository(owner:\"a\",name:\"b\"){ pullRequest(number:$n){ title } } }' -F n=5"],
    ['a REST call', 'gh api repos/acme/app-fg/pulls/5'],
    ['--input on a REST path', 'gh api repos/acme/app-fg/issues --input body.json'],
    ['rg for the text', 'rg "query=@q.graphql" docs'],
    ['grep for the text', "grep -rn 'gh api graphql -F query=@' ."],
    ['an unrelated command', 'git status'],
    ['gh pr view', 'gh pr view 5 --json title'],
  ])('%s passes', (_n, cmd) => {
    const a = ask(cmd, 'cc');
    expect(a.denied, `must pass: ${a.why}`).toBe(false);
  });
  it('a folder that is neither CCv3 nor a covered app folder passes', () => {
    const a = ask('gh api graphql -F query=@q.graphql', 'plain');
    expect(a.denied, `must pass: ${a.why}`).toBe(false);
  });
});

describe('FG5 the deny names the way out and writes a rule-name row', () => {
  it('CCv3: the text says to put the query inline, the row reason is a rule name', () => {
    const a = ask('gh api graphql -F query=@q.graphql', 'cc');
    expect(a.denied).toBe(true);
    expect(a.why).toContain('BLOCKED (decision-gate)');
    expect(a.why).toMatch(/inline/i);
    expect(a.row?.reason, 'a deny row').toMatch(/^[a-z0-9-]+$/);
  });
  it('app folder: the text names no CCv3 script', () => {
    const a = ask('gh api graphql -F query=@q.graphql', 'app');
    expect(a.denied).toBe(true);
    expect(a.why).toMatch(/inline/i);
    expect(a.why).not.toMatch(/land-pr|pre-pr|ship-ask|\.claude\//i);
  });
});
