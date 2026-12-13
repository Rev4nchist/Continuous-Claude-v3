/**
 * Card hook-hotpath-cuts, item 2 (seat ruling 12-13: the ALLOWLIST design). decision-gate starts a Worker for every shell call. skipsWorker says when
 * that is not needed: the whole text is ONE simple command, the program is on a short fixed list of read-only programs, and no argument names a store or
 * guarded path. Everything else takes the Worker, so an unknown program or a check added later fails closed. Pure: no git, no file read.
 *   FP1  the allowed shapes skip                              FP2  every shell metacharacter takes the Worker
 *   FP3  a program that is not on the list takes the Worker   FP4  git: only status, log, diff, show, and no repo-moving or file-writing flag
 *   FP5  an argument that names a store or guarded path       FP6  other tools, a subagent, unreadable input, a long text
 *   FP7  garbage in never throws and never skips              FP8  the corpus: no text an existing test expects to deny, warn or notice skips
 *   FP9  equivalence: for every skipped text, the whole gate (handle) answers {} too
 * Each row names the change that breaks it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { handle, skipsGateWorker, type Deps } from '../decision-gate.js';
import { GUARDED_WORDS, SKIP_TEXT_MAX, skipsWorker } from '../shared/gate-fast-path.js';

const DC = 'mcp__plugin_desktop-commander_desktop-commander__';
const payload = (tool_name: string, command: unknown, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ tool_name, tool_input: { command }, cwd: '/repo', session_id: 's1', ...extra });
const bash = (c: string): boolean => skipsWorker(payload('Bash', c));
const pwsh = (c: string): boolean => skipsWorker(payload('PowerShell', c));
const base = { git: () => ({ status: 1, stdout: '' }), readFile: () => null, env: {}, home: '/h' } as unknown as Deps;

const BASH_OK = ['ls', 'ls -la', 'ls src', 'ls -la src/lib', 'pwd', 'cat README.md', 'head -n 5 notes.txt', 'tail -n 20 build.log', 'wc -l notes.txt',
  'git status', 'git status --short', 'git log -n 5 --oneline', 'git diff --stat', 'git show HEAD', 'git show HEAD:README.md'];
const PWSH_OK = ['Get-ChildItem', 'Get-ChildItem src', 'get-childitem src', 'Get-Content notes.txt', 'Test-Path src/lib', 'git status', 'git log -n 3', 'ls', 'pwd'];

describe('FP1 the allowed shapes skip the Worker', () => {
  it('a plain read-only command skips, in the Bash tool', () => {
    // Breaks when the list loses a program or the charset refuses a plain argument.
    for (const c of BASH_OK) expect(bash(c), c).toBe(true);
  });
  it('a plain read-only command skips, in the PowerShell tool, and cmdlet names ignore case', () => {
    // Breaks when the PowerShell list is missing or the cmdlet match is case-sensitive.
    for (const c of PWSH_OK) expect(pwsh(c), c).toBe(true);
  });
  it('extra blanks between words do not change the answer', () => {
    // Breaks when the split is on a single space only.
    expect(bash('ls    -la   src')).toBe(true);
  });
});

describe('FP2 a shell metacharacter takes the Worker', () => {
  const METAS = ['ls | wc', 'ls; pwd', 'ls && pwd', 'ls || pwd', 'ls > out.txt', 'ls >> out.txt', 'cat < in.txt', 'ls `pwd`', 'ls $(pwd)', 'ls $HOME', '(ls)', 'ls\npwd',
    'ls\r', 'ls\r\npwd', 'cat <<EOF', 'ls &', 'ls "a b"', "ls 'a'", 'ls {a,b}', 'ls [a]', 'ls *.ts', 'ls ?', 'ls ~', 'ls #c', 'ls a\\b', 'ls %x%', 'ls ^x', 'ls !x', 'ls @x', 'ls a=b c'];
  it('each one takes the Worker in both tools', () => {
    // Breaks when one character leaves the refused set, which would let a second command, a redirect or an expansion through.
    for (const c of METAS) { expect(bash(c), `bash: ${JSON.stringify(c)}`).toBe(false); expect(pwsh(c), `pwsh: ${JSON.stringify(c)}`).toBe(false); }
  });
  it('a NUL, a tab and other control characters take the Worker', () => {
    // Breaks when the charset is a deny list of a few characters and not an allow list.
    for (const c of ['ls\u0000x', 'ls\tsrc', 'ls\u001bsrc', 'ls\u00a0src', 'ls \u202esrc']) expect(bash(c), JSON.stringify(c)).toBe(false);
  });
});

describe('FP3 a program that is not on the list takes the Worker', () => {
  it('unlisted programs, paths to a listed one, a changed case and wrappers', () => {
    // Breaks when the match is by prefix, by basename or case-insensitive in the Bash tool.
    const NO = ['git push', 'git push fork x', 'gh pr view 1', 'gh pr create', 'node x.js', 'curl http://x', 'rm -rf x', 'npm ci', 'python x.py', 'bash -c ls', 'pwsh -c ls',
      'echo hi', '/bin/ls', './ls', 'LS', 'Ls', 'ls.exe', 'sudo ls', 'env ls', 'time ls', 'xargs ls', 'find .', 'grep x y', 'sed -n 1p f', 'tee x', 'lsx', 'cat-x f', 'GIT status'];
    for (const c of NO) expect(bash(c), c).toBe(false);
  });
  it('a PowerShell cmdlet name is not accepted in the Bash tool, and a Bash program name with a changed case is not accepted in PowerShell', () => {
    // Breaks when one list serves both tools without its case rule.
    expect(bash('Get-ChildItem')).toBe(false);
    expect(pwsh('LS')).toBe(false);
    expect(pwsh('Get-ChildItemx')).toBe(false);
    expect(pwsh('Remove-Item x')).toBe(false);
    expect(pwsh('Invoke-Expression x')).toBe(false);
  });
});

describe('FP4 git: only status, log, diff and show, and no flag that moves the repo or writes a file', () => {
  it('other git subcommands take the Worker', () => {
    // Breaks when the git rule reads only "starts with git".
    for (const c of ['git', 'git commit', 'git branch', 'git checkout main', 'git reset', 'git config a b', 'git stash', 'git fetch', 'git pull', 'git remote', 'git tag', 'git add x', 'git rebase', 'git clean', 'git merge x', 'git worktree list'])
      expect(bash(c), c).toBe(false);
  });
  it('a global option before the subcommand takes the Worker', () => {
    // Breaks when the subcommand is searched for anywhere in the arguments and not at the first position.
    for (const c of ['git -C /x status', 'git -c a=b status', 'git --git-dir=/x status', 'git --work-tree=/x status', 'git --namespace=n status', 'git --exec-path status', 'git -p status', 'git --no-pager status'])
      expect(bash(c), c).toBe(false);
  });
  it('a flag that writes a file or runs a program takes the Worker', () => {
    // Breaks when the flag check is dropped: git diff --output writes a file, --ext-diff and --textconv run a configured program.
    for (const c of ['git diff --output=x', 'git diff --output x', 'git log --output=x', 'git show --output=x', 'git diff --ext-diff', 'git diff --textconv', 'git log --exec x', 'git status -C', 'git log -c a=b', 'git diff -O x', 'git diff -Ox'])
      expect(bash(c), c).toBe(false);
  });
});

describe('FP5 an argument that names a store or a guarded path takes the Worker', () => {
  it('decisions, ccv3-mods, seat-facts, stamp and the .claude folder, in any case', () => {
    // Breaks when the argument check is dropped or is case-sensitive.
    const NO = ['cat decisions.json', 'ls ccv3-mods', 'cat .claude/plugins/ccv3-mods/decisions.json', 'head -n 3 DECISIONS.JSON', 'ls /x/CCV3-MODS/', 'cat .claude/state/seat-facts/x', 'ls seat-facts', 'cat pre-pr-stamp.json', 'ls .claude', 'wc -l .CLAUDE/x'];
    for (const c of NO) { expect(bash(c), `bash: ${c}`).toBe(false); }
    for (const c of ['Get-Content ccv3-mods/decisions.json', 'Test-Path ccv3-mods', 'Get-ChildItem .claude/state']) expect(pwsh(c), `pwsh: ${c}`).toBe(false);
  });
});

describe('FP5b a pwsh or powershell word in an argument takes the Worker (the too-big refusal counts them)', () => {
  it('the three probe texts: the gate refuses the first today, so none may skip', () => {
    // Breaks when GUARDED_ARG loses pwsh and powershell: tooBigReason refuses a gated text with 20 such words, so a skip would turn that refusal into an allow.
    const probes = ['git status ' + 'pwsh '.repeat(25).trim(), 'ls ' + 'pwsh '.repeat(25).trim(), 'cat ' + 'powershell '.repeat(22).trim()];
    for (const c of probes) { expect(bash(c), `bash: ${c.slice(0, 16)}`).toBe(false); expect(pwsh(c), `pwsh: ${c.slice(0, 16)}`).toBe(false); }
    expect(handle(payload('Bash', probes[0]), base)).not.toBe('{}');
  });
  it('a single pwsh or powershell word in an argument takes the Worker, in any case', () => {
    // Breaks when the word list matches a whole argument only or ignores case.
    for (const c of ['git status pwsh', 'ls PowerShell', 'cat x/pwsh.txt', 'head -n 3 mypowershell.log']) expect(bash(c), c).toBe(false);
    for (const c of ['Get-ChildItem pwsh', 'Get-Content PowerShell.log', 'Test-Path pwsh']) expect(pwsh(c), c).toBe(false);
  });
});

describe('FP6 other tools, a subagent, unreadable input and a long text take the Worker', () => {
  it('only the Bash and PowerShell tools can skip', () => {
    // Breaks when the tool check reads COMMAND_TOOLS (it holds the Desktop Commander tools) or WRITE_TOOLS.
    for (const t of ['Write', 'Edit', 'NotebookEdit', 'Task', 'Agent', 'Read', 'Grep', 'mcp__x__y', `${DC}start_process`, `${DC}interact_with_process`, `${DC}write_file`, `${DC}edit_block`, 'bash', 'POWERSHELL', ''])
      expect(skipsWorker(payload(t, 'ls')), t).toBe(false);
  });
  it('a subagent payload takes the Worker', () => {
    // Breaks when agent_id is not read: the gate judges a subagent push differently.
    expect(skipsWorker(payload('Bash', 'ls', { agent_id: 'a1' }))).toBe(false);
  });
  it('a command that is missing, not a string, empty or only blanks takes the Worker', () => {
    // Breaks when a non-string reaches the string checks or an empty text is called simple.
    for (const c of [undefined, null, 123, ['ls'], { a: 1 }, '', '   ']) expect(skipsWorker(payload('Bash', c)), JSON.stringify(c)).toBe(false);
    expect(skipsWorker(JSON.stringify({ tool_name: 'Bash', cwd: '/repo' }))).toBe(false);
    expect(skipsWorker(JSON.stringify({ tool_name: 'Bash', tool_input: 'ls' }))).toBe(false);
  });
  it('a text over the limit takes the Worker, the limit itself skips', () => {
    // Breaks when the length limit moves or is not checked.
    expect(bash('ls ' + 'a'.repeat(SKIP_TEXT_MAX - 3))).toBe(true);
    expect(bash('ls ' + 'a'.repeat(SKIP_TEXT_MAX - 2))).toBe(false);
    expect(SKIP_TEXT_MAX).toBe(300);
  });
});

describe('FP7 garbage in never throws and never skips', () => {
  it('unreadable or odd input', () => {
    // Breaks when a parse error or a missing field throws out of the predicate (the hook would then fail open).
    for (const raw of ['', '{', 'null', '[]', '"ls"', '123', 'true', '{"tool_name":"Bash"}', '{"tool_name":{"a":1},"tool_input":{"command":"ls"}}', '\u0000', 'x'.repeat(100000)]) {
      expect(() => skipsWorker(raw), raw.slice(0, 20)).not.toThrow();
      expect(skipsWorker(raw), raw.slice(0, 20)).toBe(false);
    }
  });
});

describe('FP8 the corpus: no command text an existing decision-gate test expects to deny, warn or notice skips the Worker', () => {
  const corpus = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'decision-gate-needs-worker-corpus.json'), 'utf8')) as { bash: string[]; powershell: string[] };
  it('the fixture is not empty (a deleted or emptied fixture would make the row pass for nothing)', () => {
    // Breaks when the fixture shrinks below what the recorder found: 1660 Bash and 589 PowerShell texts.
    expect(corpus.bash.length).toBeGreaterThanOrEqual(1500);
    expect(corpus.powershell.length).toBeGreaterThanOrEqual(500);
  });
  it('every Bash text takes the Worker', () => {
    // Breaks when the list or the charset lets a text through that a test expects the gate to judge.
    const skipped = corpus.bash.filter((c) => bash(c));
    expect(skipped).toEqual([]);
  });
  it('every PowerShell text takes the Worker', () => {
    // Same, for the PowerShell tool.
    const skipped = corpus.powershell.filter((c) => pwsh(c));
    expect(skipped).toEqual([]);
  });
  it('every corpus text also takes the Worker when read as the other shell', () => {
    // Breaks when one tool name decides the answer for a text that the other tool would judge.
    expect(corpus.bash.filter((c) => pwsh(c))).toEqual([]);
    expect(corpus.powershell.filter((c) => bash(c))).toEqual([]);
  });
});

describe('FP9 equivalence: for every skipped text the whole gate answers {} too', () => {
  it('handle() gives {} for each allowed shape in both tools', () => {
    // Breaks when a skipped text is one that the Worker would judge: the skip would then change an answer.
    for (const c of BASH_OK) expect(handle(payload('Bash', c), base), c).toBe('{}');
    for (const c of PWSH_OK) expect(handle(payload('PowerShell', c), base), c).toBe('{}');
  });
});
