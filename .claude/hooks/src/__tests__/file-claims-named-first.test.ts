/**
 * Card file-claims-fast (row H1): mainShell spells only the claims that the command text can name.
 *
 * Ways it can fail (one test or row each):
 *  W1. A command that names no claimed file still costs work for each claim. The work is counted as calls of
 *      path.relative (the spelling of one claim under one checkout makes one), never as time.
 *  G1. A command that names a claimed file is no longer denied: other case, a backslash path, a worktree path, a cache
 *      claim stored as an absolute path, a name with a space, a bare name from a sub folder.
 *  G2. Another claim than the first in order is named in the deny.
 *
 * The DB module is mocked (pattern of file-claims-hint-line.test.ts); the repo is a real temp git repo.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFileSync } from 'child_process';
import { mkdtempSync, mkdirSync, writeFileSync, realpathSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { resolveRepoContext } from '../shared/claim-target.js';

const seen = vi.hoisted(() => ({
  payload: '',
  held: [] as Array<{ filePath: string; sessionId: string; project: string }>,
  work: 0,
}));

vi.mock('../shared/db-utils-pg.js', () => ({
  resolveFileClaim: async () => ({ outcome: 'granted' }),
  listBlockingClaims: async () => ({ claims: seen.held, degraded: false }),
}));
vi.mock('../shared/holder-lane.js', () => ({ holderHoldsOpenLane: async () => null }));
vi.mock('fs', async (importOriginal) => {
  const real = (await importOriginal()) as typeof import('fs');
  return {
    ...real,
    readFileSync: ((p: unknown, ...rest: unknown[]) =>
      p === 0 ? seen.payload : (real.readFileSync as (...a: unknown[]) => unknown)(p, ...rest)) as typeof real.readFileSync,
  };
});
vi.mock('path', async (importOriginal) => {
  const real = (await importOriginal()) as typeof import('path');
  const relative = (from: string, to: string): string => {
    seen.work++;
    return real.relative(from, to);
  };
  return { ...real, relative, default: { ...real, relative } };
});

let root: string;
let repo: string;
let project: string;
const saved: Record<string, string | undefined> = {};

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...args], { cwd, stdio: 'ignore' });
}

type Out = { result?: string; message?: string; hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } };

async function run(tool: string, command: string, cwd: string = repo): Promise<Out> {
  seen.payload = JSON.stringify({ tool_name: tool, session_id: 'me', cwd, tool_input: { command } });
  const out = vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.resetModules();
  await import('../file-claims.js');
  await vi.waitFor(() => expect(out).toHaveBeenCalled());
  const text = out.mock.calls[0][0] as string;
  out.mockRestore();
  return JSON.parse(text) as Out;
}

const claim = (filePath: string) => ({ filePath, sessionId: 'other-session', project });
const reason = (o: Out): string => o.hookSpecificOutput?.permissionDecisionReason ?? '';
const slash = (p: string): string => p.replace(/\\/g, '/');

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'fc-named-')));
  repo = join(root, 'repo');
  mkdirSync(join(repo, 'src'), { recursive: true });
  git(repo, 'init', '-q');
  writeFileSync(join(repo, 'src', 'held.ts'), 'x');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'init');
  for (const k of ['CCV3_GUARD_DECISIONS_LOG', 'CCV3_FILE_CLAIMS_STATE_DIR']) saved[k] = process.env[k];
  process.env.CCV3_GUARD_DECISIONS_LOG = join(root, 'guard.jsonl');
  process.env.CCV3_FILE_CLAIMS_STATE_DIR = join(root, 'state');
  project = resolveRepoContext(repo)!.project;
  seen.held = [claim('src/held.ts')];
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

describe('W1: the work does not grow with the claims for a command that names none of them', () => {
  it.each(['git status', 'git log --oneline -3', 'ls src/*.md | head'])('%s', async (command) => {
    const workWith = async (n: number): Promise<number> => {
      seen.held = Array.from({ length: n }, (_, i) => claim(`src/held-${i}.ts`));
      seen.work = 0;
      await run('Bash', command);
      return seen.work;
    };
    const one = await workWith(1);
    expect(await workWith(200)).toBe(one);
  });

  // The rows above count no work at all, which a guard that stops early also shows. This row has work to count.
  it('a command that names one claim spells that claim only', async () => {
    const workWith = async (n: number): Promise<number> => {
      seen.held = Array.from({ length: n }, (_, i) => claim(`src/held-${i}.ts`));
      seen.work = 0;
      expect(reason(await run('Bash', 'rm src/held-0.ts'))).toContain('src/held-0.ts');
      return seen.work;
    };
    const one = await workWith(1);
    expect(one).toBeGreaterThan(0);
    expect(await workWith(200)).toBe(one);
  });
});

describe('G1: a command that names a claimed file is still denied', () => {
  it.each([
    ['Bash', 'echo x > src/held.ts'],
    ['PowerShell', 'Remove-Item src\\held.ts'],
    ['Bash', 'sed -i s/x/y/ ./src/held.ts'],
  ])('%s: %s', async (tool, command) => {
    expect(reason(await run(tool, command))).toContain('src/held.ts');
  });

  // Only a file system that folds case reads SRC/HELD.TS as the held file.
  it.runIf(process.platform !== 'linux')('another case of the name', async () => {
    expect(reason(await run('Bash', 'rm SRC/HELD.TS'))).toContain('src/held.ts');
  });

  it('a bare name from a sub folder', async () => {
    expect(reason(await run('Bash', 'rm held.ts', join(repo, 'src')))).toContain('src/held.ts');
  });

  it('the path inside a linked worktree', async () => {
    const wt = join(root, 'wt');
    git(repo, 'worktree', 'add', '-q', wt, '-b', 'wt');
    expect(reason(await run('Bash', `rm ${slash(wt)}/src/held.ts`))).toContain('src/held.ts');
  });

  it('a cache claim stored as an absolute path', async () => {
    const stored = join(repo, '.claude', 'cache', 'run.json');
    seen.held = [claim(stored)];
    expect(reason(await run('Bash', `rm "${slash(stored)}"`))).toContain('run.json');
  });

  it('a name with a space', async () => {
    seen.held = [claim('src/my file.ts')];
    expect(reason(await run('Bash', 'rm "src/my file.ts"'))).toContain('my file.ts');
  });
});

describe('G2: the deny names the first claim in order', () => {
  it('two held files in one command', async () => {
    seen.held = [claim('src/a.ts'), claim('src/b.ts')];
    const text = reason(await run('Bash', 'rm src/b.ts src/a.ts'));
    expect(text).toContain('src/a.ts');
  });

  it('the first claim in order is not named', async () => {
    seen.held = [claim('src/a.ts'), claim('src/b.ts')];
    expect(reason(await run('Bash', 'rm src/b.ts'))).toContain('src/b.ts');
  });
});

describe('G3: no claim is lost by how its name folds or ends', () => {
  // toLowerCase writes a capital sigma at the end of a word as another letter, by what stands around it. Only a file
  // system that keeps case denies the second command without the filter, so the platform is set for this row.
  it('a name that ends in a Greek capital sigma, on a file system that keeps case', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { ...platform, value: 'linux' });
    try {
      seen.held = [claim('src/\u0391\u03a3')];
      expect(reason(await run('Bash', 'rm src/\u0391\u03a3'))).toContain('src/\u0391\u03a3');
      expect(reason(await run('Bash', 'rm src/\u0391\u03a3`true`'))).toContain('src/\u0391\u03a3');
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  });

  it('a stored key that ends in a dot segment', async () => {
    seen.held = [claim('src/sub/..')];
    expect(reason(await run('Bash', 'rm -rf src'))).toContain('src/sub/..');
  });

  // Blanking the data string puts a space before the sigma, which changes its lower-case letter. Only the exact
  // spelling under the cwd holds the bare name, so the row needs a file system that folds case.
  it.runIf(process.platform !== 'linux')('a sigma after a data string that the classifier blanks', async () => {
    seen.held = [claim('src/\u03c31')];
    const command = "Set-Content -Value 'hello'\u03a31";
    expect(reason(await run('PowerShell', command, join(repo, 'src')))).toContain('src/\u03c31');
  });

  // PowerShell reads `t in a double-quoted string as plain text, and the classifier sees two spaces there.
  it('a name with white space that the command writes with an escape', async () => {
    seen.held = [claim('src/a  b.ts')];
    expect(reason(await run('PowerShell', 'Set-Content "src/a`tb.ts" x'))).toContain('src/a  b.ts');
  });
});
