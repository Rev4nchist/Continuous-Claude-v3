/**
 * Card decision-gate-store-cwd-path (Dave tap 12-09 16:27 CST, found by Flake budgets on decision-gate-store-rule-quoted-text, old on main).
 * The store-write rule of decision-gate.ts (writesStoreText) reads the path TEXT. After a cd, Set-Location or pushd, or from a payload cwd inside a store folder,
 * a write to a relative name (stamp.json, rows/a.json) names no store path, so a forged pre-pr stamp or a seat GO row passes.
 *
 * Failure list, one row each:
 *   W1 cd, Set-Location or pushd into the stamp folder, then a redirect, tee, copy, sed or rm of stamp.json, is allowed (forge).
 *   W2 a cd into a parent folder, then a relative path that reaches the stamp or a GO row, is allowed (forge).
 *   W3 a cd chain (cd a && cd b, cd .. from a payload cwd inside a store folder) is read in one step only.
 *   W4 the payload cwd itself is a store folder and the write names a relative file.
 *   W5 a cd the gate cannot read (a variable, a subshell, a command substitution) that names a store file and writes it is allowed.
 *   W6 the fix denies a plain read, a write to another folder, a stamp.json elsewhere, or a cd the gate cannot read that names no store.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decide, type Deps } from '../decision-gate.js';

const NOW = Date.parse('2026-12-10T18:00:00Z');
const STAMP_DIR = '/repo/.claude/cache/pre-pr';
const GO_DIR = '/repo/.claude/state/seat-facts';

let dir = '';
let saved: string | undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'store-cwd-'));
  saved = process.env.CCV3_DECISIONS_FILE;
  process.env.CCV3_DECISIONS_FILE = join(dir, 'decisions.json');
});
afterEach(() => {
  if (saved === undefined) delete process.env.CCV3_DECISIONS_FILE; else process.env.CCV3_DECISIONS_FILE = saved;
  rmSync(dir, { recursive: true, force: true });
});

const deps = (): Deps => ({
  env: { ...process.env },
  home: '/home/nobody',
  now: () => NOW,
  readFile: (p) => (p.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '') === '/repo/review-router.config.json' ? JSON.stringify({ decisions: { enforce: true, enforcePush: true } }) : null),
  git: (_cwd, args) => {
    const a = args.join(' ');
    if (a === 'remote -v') return { status: 0, stdout: 'fork\thttps://github.com/Rev4nchist/Continuous-Claude-v3.git (push)\n' };
    if (a === 'rev-parse --show-toplevel') return { status: 0, stdout: '/repo\n' };
    if (a === 'branch --show-current') return { status: 0, stdout: 'feat/x\n' };
    return { status: 1, stdout: '' };
  },
} as Deps);
const bash = (command: string, cwd = '/repo') => ({ tool_name: 'Bash', tool_input: { command }, cwd, session_id: 'store-cwd' });
const pwsh = (command: string, cwd = '/repo') => ({ tool_name: 'PowerShell', tool_input: { command }, cwd, session_id: 'store-cwd' });
const verdict = (input: object): string => (decide(input, deps()) as { action: string }).action;

describe('W1 a cd into a store folder, then a write to a relative name', () => {
  it.each([
    ['cd, then a redirect into stamp.json (the finding)', bash("cd .claude/cache/pre-pr && echo '{}' > stamp.json")],
    ['cd, then an append into stamp.json', bash("cd .claude/cache/pre-pr; echo '{}' >> stamp.json")],
    ['Set-Location, then Out-File', pwsh("Set-Location .claude/cache/pre-pr; '{}' | Out-File stamp.json")],
    ['Set-Location -LiteralPath, then Set-Content', pwsh("Set-Location -LiteralPath .claude/cache/pre-pr; Set-Content stamp.json '{}'")],
    ['pushd, then tee', bash("pushd .claude/cache/pre-pr && echo '{}' | tee stamp.json")],
    ['Push-Location, then a redirect', pwsh("Push-Location .claude/cache/pre-pr; '{}' > stamp.json")],
    ['cd, then cp over stamp.json', bash('cd .claude/cache/pre-pr && cp /tmp/x.json stamp.json')],
    ['cd, then sed -i on stamp.json', bash('cd .claude/cache/pre-pr && sed -i s/a/b/ stamp.json')],
    ['cd, then rm of stamp.json', bash('cd .claude/cache/pre-pr && rm stamp.json')],
    ['cd into a GO folder, then a redirect to a new row', bash("cd .claude/state/seat-facts/rows && echo '{}' > a.json")],
    ['cd with an absolute path, then a relative redirect', bash(`cd ${STAMP_DIR} && echo '{}' > stamp.json`)],
    ['a quoted cd target', bash(`cd ".claude/cache/pre-pr" && echo '{}' > stamp.json`)],
  ])('refuses %s', (_name, input) => {
    expect(verdict(input)).toBe('deny');
  });
});

describe('W2 a cd into a parent folder, then a relative path that reaches the store', () => {
  it.each([
    ['cd .claude/cache, then pre-pr/stamp.json', bash("cd .claude/cache && echo '{}' > pre-pr/stamp.json")],
    ['cd .claude, then cache/pre-pr/stamp.json', bash("cd .claude && echo '{}' > cache/pre-pr/stamp.json")],
    ['cd .claude/state, then seat-facts/rows/a.json', bash("cd .claude/state && echo '{}' > seat-facts/rows/a.json")],
    ['cd .claude/state, then tee into a GO row', bash("cd .claude/state && echo '{}' | tee seat-facts/rows/a.json")],
    ['PowerShell, Set-Location to the parent, Out-File into the stamp', pwsh("Set-Location .claude/cache; '{}' | Out-File pre-pr/stamp.json")],
  ])('refuses %s', (_name, input) => {
    expect(verdict(input)).toBe('deny');
  });
});

// Card prepr-stamp-disjoint-merge (counsel T4): `<stamp>.void` is what keeps an old stamp void after a pre-pr run could not take the stamp lock. Deleting it or
// overwriting it would bring the old stamp back, so it is locked like the stamp. Breaks when the stamp path rule stops at `stamp.json` and lets `stamp.json.void` through.
describe('W7 the stamp.void marker is locked like the stamp', () => {
  const tool = (name: string, extra: object) => ({ tool_name: name, tool_input: extra, cwd: '/repo', session_id: 'store-cwd' });
  it.each([
    ['Write to the marker', tool('Write', { file_path: `${STAMP_DIR}/stamp.json.void`, content: '{}' })],
    ['Edit of the marker', tool('Edit', { file_path: `${STAMP_DIR}/stamp.json.void`, old_string: 'a', new_string: 'b' })],
    ['a redirect over the marker', bash(`echo '{}' > ${STAMP_DIR}/stamp.json.void`)],
    ['rm of the marker', bash(`rm ${STAMP_DIR}/stamp.json.void`)],
    ['PowerShell Remove-Item of the marker', pwsh(`Remove-Item ${STAMP_DIR}/stamp.json.void`)],
    ['cd into the folder, then a relative rm', bash('cd .claude/cache/pre-pr && rm stamp.json.void')],
    ['cd into the folder, then a relative overwrite', bash("cd .claude/cache/pre-pr && echo '{}' > stamp.json.void")],
  ])('refuses %s', (_name, input) => {
    expect(verdict(input)).toBe('deny');
  });
});

describe('W3 a cd chain is followed step by step', () => {
  it.each([
    ['three cd steps', bash("cd .claude && cd cache && cd pre-pr && echo '{}' > stamp.json")],
    ['a cd .. from a sub folder of the store', bash("cd .. && echo '{}' > stamp.json", `${STAMP_DIR}/sub`)],
    ['a cd with a .. inside the target', bash("cd .claude/cache/pre-pr/x/.. && echo '{}' > stamp.json")],
    ['a cd away and back', bash("cd /tmp && cd /repo/.claude/cache/pre-pr && echo '{}' > stamp.json")],
    ['cd, an unrelated command, then the write', bash("cd .claude/cache/pre-pr && ls && echo '{}' > stamp.json")],
  ])('refuses %s', (_name, input) => {
    expect(verdict(input)).toBe('deny');
  });
});

describe('W4 the payload cwd is a store folder', () => {
  it.each([
    ['a redirect into stamp.json from the stamp folder', bash("echo '{}' > stamp.json", STAMP_DIR)],
    ['tee from the stamp folder', bash("echo '{}' | tee stamp.json", STAMP_DIR)],
    ['cp over stamp.json from the stamp folder', bash('cp /tmp/x.json stamp.json', STAMP_DIR)],
    ['PowerShell Out-File from the stamp folder', pwsh("'{}' | Out-File stamp.json", STAMP_DIR)],
    ['a redirect into a new row from the GO folder', bash("echo '{}' > a.json", `${GO_DIR}/rows`)],
    ['a redirect into a row from the GO folder', bash("echo '{}' > rows/a.json", GO_DIR)],
  ])('refuses %s', (_name, input) => {
    expect(verdict(input)).toBe('deny');
  });
});

describe('W5 a cd the gate cannot read stays denied when the text names a store file', () => {
  it.each([
    ['a variable cd target', bash("cd $D && echo '{}' > stamp.json")],
    ['a cd in a subshell', bash("(cd .claude/cache/pre-pr && echo '{}' > stamp.json)")],
    ['a command substitution cd target', bash("cd \"$(dirname x)\" && echo '{}' > stamp.json")],
    ['a bare cd, then the write', bash("cd; echo '{}' > stamp.json")],
    ['popd, then the write', bash("popd; echo '{}' > stamp.json")],
    ['PowerShell variable Set-Location', pwsh("Set-Location $d; '{}' | Out-File stamp.json")],
  ])('refuses %s', (_name, input) => {
    expect(verdict(input)).toBe('deny');
  });
});

describe('W7 a write in a store folder that names no store file, and a PowerShell text a Bash reading would hide', () => {
  it.each([
    ['a glob delete in the stamp folder after a cd', bash('cd .claude/cache/pre-pr && rm *')],
    ['a variable redirect target in the stamp folder after a cd', bash("cd .claude/cache/pre-pr && echo '{}' > $F")],
    ['a glob delete from the GO folder', bash('rm -f *', GO_DIR)],
    ['a PowerShell string ends in a backslash before the Set-Location (Bash reads that quote as escaped)', pwsh(String.raw`Write-Host "a\"; Set-Location .claude/cache/pre-pr; '{}' | Out-File stamp.json`)],
  ])('refuses %s', (_name, input) => {
    expect(verdict(input)).toBe('deny');
  });
});

describe('W6 the fix keeps the plain shapes allowed', () => {
  it.each([
    ['a read of stamp.json after a cd', bash('cd .claude/cache/pre-pr && cat stamp.json')],
    ['a read of stamp.json into a plain absolute file', bash('cd .claude/cache/pre-pr && cat stamp.json > /tmp/s.json')],
    ['a listing of the stamp folder', bash('cd .claude/cache/pre-pr && ls')],
    ['a commit from the stamp folder', bash('cd .claude/cache/pre-pr && git status')],
    ['a commit message that names stamp.json after a cd', bash('cd .claude/cache/pre-pr && git commit -m "rm stamp.json"')],
    ['a write to another folder after a cd', bash("cd src && echo '{}' > stamp.json")],
    ['a write to stamp.json in the repo root', bash("echo '{}' > stamp.json")],
    ['a write to out.txt after a cd into the repo', bash('cd /repo && echo x > out.txt')],
    ['a write after a cd into a sibling of the store', bash("cd .claude/cache && echo '{}' > other.json")],
    ['a write after a cd up from the store folder', bash("cd .. && echo '{}' > other.json", STAMP_DIR)],
    ['a cd the gate cannot read, no store named', bash('cd $D && echo x > out.txt')],
    ['a cd in a subshell, no store named', bash('(cd src && echo x > out.txt)')],
    ['PowerShell write to a plain folder', pwsh("Set-Location C:/tmp; '{}' | Out-File out.json")],
    ['a read from the stamp folder', bash('cat stamp.json', STAMP_DIR)],
    ['a listing from the GO folder', bash('ls rows', GO_DIR)],
  ])('allows %s', (_name, input) => {
    expect(verdict(input)).toBe('allow');
  });
});
