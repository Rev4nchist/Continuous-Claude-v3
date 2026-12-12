/**
 * Card guard-exe-iex-dash: three shapes pass the destructive-command guard with no word split (found while probing main for
 * guard-split-verb-reset, .claudedocs/e2e-guard-split-verb-reset/01-probe-main-split-shapes.jsonl; probe of this card:
 * .claudedocs/e2e-guard-exe-iex-dash/01-probe-main.txt, 33 of 33 shape rows allowed on main 3dd7728e).
 *   (a) a program word with .exe: `git.exe reset --hard` runs git (git 2.47.1 on this machine, Git Bash and pwsh 7.7 both), but the rows read `git`
 *   (b) PowerShell `iex` / `Invoke-Expression` with a payload: `iex 'git reset --hard'` and `'git reset --hard' | iex` run the payload
 *   (c) a PowerShell parameter dash: pwsh 7.7 reads U+2013, U+2014 and U+2015 as `-` (`Get-Date –Format yyyy` runs); U+2212 is not a dash
 * How the rows can fail, and the row that catches it (written before the code):
 *   - a guarded git or delete verb behind a .exe program word passes (Bash and PowerShell, any case, a path, a quote, a wrapper)  -> E1
 *   - a payload of iex or Invoke-Expression passes (argument, parentheses, quotes, pipe, nested in a wrapper or after a separator) -> I1
 *   - an en dash, em dash or horizontal bar before a parameter passes (cmdlet or alias, direct or in a PowerShell payload)        -> D1
 *   - a harmless call asks: status, a word that only ends in .exe or iex, a message that names the shape, the minus sign U+2212    -> A1
 *   - a shape that must stay allowed or stay a named gap changes verdict silently (variables, run-time words, quoted paths)       -> G1
 * Gaps named in the PR body, not closed here: a word built at run time (`iex ("git " + "reset --hard")`, `iex $cmd`), a quoted path with a space.
 */
import { describe, expect, it } from 'vitest';
import { classifyDestructive } from '../shared/destructive-classifier.js';

const asks = (command: string, tool: string): boolean => classifyDestructive(command, 0, tool) !== null;

const EXE_BOTH = [
  'git.exe reset --hard',
  'git.exe clean -fd',
  'git.exe push --force origin main',
  'git.exe checkout -- .',
  'git.exe stash -u',
  'git.exe branch -D old',
  'git.exe rebase main',
  'git.exe -C repo reset --hard',
  'git.exe reset HEAD~3 --hard',
  'GIT.EXE reset --hard',
  'Git.Exe reset --hard',
  'echo a; git.exe reset --hard',
  'cd x && git.exe reset --hard',
  'git status || git.exe reset --hard',
  'docker.exe system prune -af',
  'docker.exe volume rm data',
  'dd.exe if=/dev/zero of=disk.img', // of=/dev/sda asks on main already (the block-device row), so the row would not fail
  'truncate.exe -s 0 x',
  'GIT.EXE branch -D old',
  'GIT.EXE checkout -B x main',
  'Docker.EXE system prune -af',
  'echo a\n\tgit.exe reset --hard',
  'echo a\ngit.exe reset --hard',
];

describe('E1: a .exe program word asks like the bare word, Bash and PowerShell', () => {
  it.each(EXE_BOTH)('Bash asks: %s', (c) => { expect(asks(c, 'Bash')).toBe(true); });
  it.each(EXE_BOTH)('PowerShell asks: %s', (c) => { expect(asks(c, 'PowerShell')).toBe(true); });
  it.each([
    '/usr/bin/git.exe reset --hard',
    '/c/Program\\ Files/Git/cmd/git.exe reset --hard',
    "'git.exe' reset --hard",
    '"git.exe" reset --hard',
    "git.exe 're''set' --hard",
    "bash -c 'git.exe reset --hard'",
    'bash -c "git.exe push --force origin main"',
    'rm.exe -rf /tmp/x',
    'rm.exe -r build',
    'RM.EXE -rf /tmp/x',
    // a redirect glued to the word: Git Bash runs `git.exe>/dev/null --version`, and `git>log reset --hard` asks on main
    'git.exe>log reset --hard',
    'git.exe>/dev/null push --force origin main',
    'git.exe<in reset --hard',
    'rm.exe>log -rf x',
    'docker.exe>log system prune -af',
    'echo $(git.exe reset --hard)',
  ])('Bash asks (path, quote, wrapper): %s', (c) => { expect(asks(c, 'Bash')).toBe(true); });
  it.each([
    '& git.exe reset --hard',
    'C:\\Tools\\git.exe reset --hard',
    'C:\\Program` Files\\Git\\cmd\\git.exe reset --hard',
    "& 'git.exe' reset --hard",
    '& "git.exe" reset --hard',
    "pwsh -Command 'git.exe reset --hard'",
    'git.exe reset `--hard',
    // a word that starts with a quoted piece ends at it in PowerShell, so these are `git.exe reset --hard` (CodeRabbit CLI run 1, finding 2)
    "git.exe 'reset'--hard",
    'git.exe "reset"--hard',
    "& git.exe 'clean'-fd",
    'C:\\Git\\usr\\bin\\rm.exe -r C:\\x',
  ])('PowerShell asks (path, quote, wrapper): %s', (c) => { expect(asks(c, 'PowerShell')).toBe(true); });
});

const IEX_PS = [
  "iex 'git reset --hard'",
  'iex "git reset --hard"',
  "Invoke-Expression 'git reset --hard'",
  'invoke-expression "git push --force origin main"',
  "IEX 'git clean -fd'",
  "iex ('git reset --hard')",
  "iex -Command 'git reset --hard'",
  "iex 'git.exe reset --hard'",
  "iex 'Remove-Item -Recurse -Force C:\\x'",
  "iex 'docker system prune -af'",
  "& iex 'git reset --hard'",
  "cd x; iex 'git reset --hard'",
  "Get-Date && iex 'git reset --hard'",
  "'git reset --hard' | iex",
  '"git reset --hard" | Invoke-Expression',
  "'git push --force origin main' | iex",
  "echo 'git reset --hard' | iex",
  "Write-Output 'Remove-Item C:\\x -Recurse' | Invoke-Expression",
  "pwsh -Command \"iex 'git reset --hard'\"",
  "powershell -c 'iex \"git reset --hard\"'",
  // the word is not first in its segment: an assignment, a block, parentheses, a call with no blank
  "$r = iex 'git reset --hard'",
  "if ($x) { iex 'git reset --hard' }",
  "& { iex 'git reset --hard' }",
  "(iex 'git reset --hard')",
  "iex('git reset --hard')",
  "Invoke-Expression('git reset --hard')",
  "ForEach-Object { iex 'git reset --hard' }",
  ". iex 'git reset --hard'",
  "$x = Invoke-Expression 'git reset --hard'",
  "[void](iex 'Remove-Item x -Recurse')",
  "@(iex 'git reset --hard')",
  "try { iex 'git reset --hard' } catch {}",
  "1 | % { iex 'git reset --hard' }",
  '& iex("git reset --hard")',
  // the payload comes down a longer pipe, or iex takes parameters and a redirect
  "'git reset --hard' | iex -ErrorAction Stop",
  "'git reset --hard' | iex 2>$null",
  "'git reset --hard' | iex -Verbose",
  "'git reset --hard' | Invoke-Expression -Verbose",
  "'git reset --hard' | Write-Output | iex",
  // the pipeline ends inside an enclosing block (CodeRabbit CLI run 1, finding 1)
  "& { 'git reset --hard' | iex }",
  "('git reset --hard' | iex)",
  "{ 'git reset --hard' | iex -Verbose }",
  "if ($x) { 'git reset --hard' | Out-String | iex; }",
  "'git reset --hard' | Out-String | iex",
  "'git reset --hard' | Out-String | Invoke-Expression -Verbose",
  // a module-qualified name
  "Microsoft.PowerShell.Utility\\Invoke-Expression 'git reset --hard'",
];

describe('I1: iex and Invoke-Expression run their payload, so the payload asks (PowerShell)', () => {
  it.each(IEX_PS)('PowerShell asks: %s', (c) => { expect(asks(c, 'PowerShell')).toBe(true); });
  it.each([
    "pwsh -Command \"iex 'git reset --hard'\"",
    "powershell -c 'iex \"git reset --hard\"'",
    "pwsh -NoProfile -Command \"'git reset --hard' | iex\"",
  ])('Bash asks when the payload is a PowerShell wrapper: %s', (c) => { expect(asks(c, 'Bash')).toBe(true); });
});

const DASH_PS = [
  'Remove-Item C:\\x \u2013Recurse',
  'Remove-Item C:\\x \u2013Recurse \u2013Force',
  'Remove-Item C:\\x \u2014Recurse',
  'Remove-Item C:\\x \u2015Recurse',
  'Remove-Item \u2013Recurse C:\\x',
  'Remove-Item -Path C:\\x \u2013Recurse',
  'Remove-Item C:\\x \u2013r',
  'rm C:\\x \u2013r',
  'rm C:\\x \u2013recurse -fo',
  'ri C:\\x \u2013Rec',
  'del C:\\x \u2013Recurse',
  'rmdir C:\\x \u2013Recurse',
  'cd x; Remove-Item y \u2013Recurse',
  'gci x | % { ri $_.FullName \u2013Recurse }',
  "pwsh -Command 'Remove-Item C:\\x \u2013Recurse'",
  "iex 'Remove-Item C:\\x \u2013Recurse'",
];

describe('D1: an en dash, em dash or horizontal bar before a PowerShell parameter reads as a dash', () => {
  it.each(DASH_PS)('PowerShell asks: %s', (c) => { expect(asks(c, 'PowerShell')).toBe(true); });
  it.each([
    "pwsh -Command 'Remove-Item C:\\x \u2013Recurse'",
    'powershell -c "Remove-Item C:\\x \u2014Recurse"',
    "pwsh -NoProfile -Command 'rm C:\\x \u2013r'",
  ])('Bash asks when the payload is a PowerShell wrapper: %s', (c) => { expect(asks(c, 'Bash')).toBe(true); });
});

describe('A1: harmless calls stay allowed', () => {
  it.each([
    'git.exe status',
    'git.exe log --oneline -3',
    'git.exe diff HEAD',
    'git.exe branch -d merged',
    'git.exe commit -m "git.exe reset --hard"',
    "git.exe commit -m 'run git.exe push --force never'",
    'mygit.exe reset --hard',
    'legit.exe reset --hard',
    'git.exe.bak reset --hard',
    'echo foo-git.exe reset --hard',
    'docker.exe ps',
    'docker.exe volume ls',
    'notepad.exe notes.txt',
    'rm.exe notes.txt',
  ])('Bash allows: %s', (c) => { expect(asks(c, 'Bash')).toBe(false); });
  it.each([
    'git.exe status',
    'git.exe log --oneline -3',
    'git.exe commit -m "git.exe reset --hard"',
    'mygit.exe reset --hard',
    'legit.exe reset --hard',
    'docker.exe ps',
    'notepad.exe notes.txt',
    "iex 'git status'",
    "iex 'Get-ChildItem'",
    "iex 'git log --oneline'",
    'iex (irm https://example.com/install.ps1)',
    "'git status' | iex",
    "'Get-Date' | Invoke-Expression",
    "iexplorer 'git reset --hard'",
    "$iex 'git reset --hard'",
    'Get-Command iex',
    'Get-Help Invoke-Expression -Full',
    "Write-Output 'iex' 'git status'",
    "iex-helper 'git reset --hard'",
    "Get-Date | iex",
    "Write-Output 'iex git reset --hard'",
    'git commit -m "fix iex \'git reset --hard\'"',
    "Write-Output 'a \u2013 b'",
    'Write-Output "a \u2014 b"',
    'Get-ChildItem \u2013Recurse',
    'Get-ChildItem C:\\x \u2014Force',
    'Remove-Item C:\\x \u2013WhatIf',
    'Remove-Item C:\\x \u2212Recurse',
    'Get-Date \u2013Format yyyy',
    'Get-Content x \u2013Tail 5',
  ])('PowerShell allows: %s', (c) => { expect(asks(c, 'PowerShell')).toBe(false); });
  it.each([
    "iex 'git reset --hard'",
    "'git reset --hard' | iex",
    'Remove-Item C:\\x \u2013Recurse',
  ])('Bash allows (iex and a dash are not Bash words): %s', (c) => { expect(asks(c, 'Bash')).toBe(false); });
});

describe('P1: named false asks, the same as the bare word on main', () => {
  // `.exe` is read as the bare word, in an argument position too: `Get-Command rm -Force` asks on main (the rm row reads the -Force flag).
  it.each([
    'Get-Command rm.exe -ErrorAction SilentlyContinue',
    'Get-Item C:\\Git\\usr\\bin\\rm.exe -Force',
  ])('PowerShell asks like the bare word: %s', (c) => {
    expect(asks(c.replace('rm.exe', 'rm'), 'PowerShell')).toBe(true);
    expect(asks(c, 'PowerShell')).toBe(true);
  });
});

describe('G1: named gaps, flip a row when a card closes one', () => {
  it.each([
    '[GAP] iex ("git " + "reset --hard")',
    '[GAP] iex $cmd',
    "[GAP] 'git reset --hard' | % { iex $_ }",
    '[GAP] Remove-Item (Get-Item x)–Recurse', // allows with the ASCII dash on main too: the delete row needs a blank before the dash
    '[GAP] git --% reset --hard', // the stop-parsing token: allows on main
    '[GAP] $c = "git reset --hard"; iex $c',
    "[GAP] iex ('git re' + 'set --hard')",
    "[GAP] & 'C:\\Program Files\\Git\\cmd\\git.exe' reset --hard",
  ])('PowerShell still allows: %s', (c) => { expect(asks(c.replace('[GAP] ', ''), 'PowerShell')).toBe(false); });
});
