/**
 * Card guard-iex-paren-param: a PowerShell pipeline that feeds `iex` and gives one of its parameters a value in parentheses passes the guard.
 * Found by CLI review run 2 of card guard-exe-iex-dash (PR 1070, finding MAJOR at destructive-classifier.ts:499). Probe of this card:
 * .claudedocs/e2e-guard-iex-paren-param/01-probe-main.txt (main 850448bd).
 *   `'git reset --hard' | iex -ErrorAction ('Stop')` runs the piped text (pwsh reads the parenthesized value as a plain argument value).
 * Cause: `iexPayloads` reads the text before the last `iex` as a payload only when the text after `iex` is parameters with plain values.
 * A value that starts with `(` made the tail "not parameters only", so the piped text was never classified.
 * Aegis review of this card found three more tails that main also let through: a closer followed by more text (`try { '..' | iex } catch { }`),
 * a parameter that is not `-word` (`iex --`, a splat `iex @p`), and a redirect target in parentheses (`iex > ('o.txt')`). Same function, same fix.
 * How the rows can fail, and the row that catches it (written before the code):
 *   - a parenthesized, spaced or nested value after an iex parameter hides the piped payload (direct, in a block, in parentheses, after another stage) -> P1
 *   - the longer name, other parameters, a destructive verb other than reset, a delete, a PowerShell wrapper in Bash                                  -> P2
 *   - the pipeline sits inside try, if or a call and more text follows iex; `--` or a splat as the parameter; a redirect target in parentheses       -> P3
 *   - a harmless pipeline into iex asks (read-only payloads, a status, a message that names the shape)                                              -> A1
 *   - a shape that asked on main stops asking                                                                                                       -> K1
 *   - a shape that must stay a named gap or false ask changes verdict silently                                                                       -> G1
 * Not closed here (named in the PR body): a payload built at run time (`iex $cmd`, `% { iex $_ }`, `iex ("git " + "reset --hard")`).
 */
import { describe, expect, it } from 'vitest';
import { classifyDestructive } from '../shared/destructive-classifier.js';

const asks = (command: string, tool: string): boolean => classifyDestructive(command, 0, tool) !== null;
const ps = (command: string): boolean => asks(command, 'PowerShell');

describe('P1: a parenthesized value after an iex parameter does not hide the piped payload', () => {
  it.each([
    "'git reset --hard' | iex -ErrorAction ('Stop')",
    "'git reset --hard' | iex -ErrorAction ( 'Stop' )",
    "'git reset --hard' | iex -ErrorAction (  'Stop'  )",
    "'git reset --hard' | iex -OutVariable ('o')",
    "'git reset --hard' | iex -ErrorVariable ev -ErrorAction ('Stop')",
    "'git reset --hard' | iex -ErrorAction ('Stop') -Verbose",
    "'git reset --hard' | iex -WarningAction ('SilentlyContinue') -ErrorAction ('Stop')",
    "'git reset --hard' | iex -ErrorAction ((Get-Variable ea).Value)",
    "'git reset --hard' | iex -ErrorAction ('St' + 'op')",
  ])('asks: %s', (c) => { expect(ps(c)).toBe(true); });

  it.each([
    "& { 'git reset --hard' | iex -ErrorAction ('Stop') }",
    "('git reset --hard' | iex -ErrorAction ('Stop'))",
    "$r = ('git reset --hard' | iex -ErrorAction ('Stop'))",
    "if ($x) { 'git reset --hard' | iex -ErrorAction ('Stop') }",
    "'git reset --hard' | Out-String | iex -ErrorAction ('Stop')",
    "Write-Output 'git reset --hard' | iex -ErrorAction ('Stop')",
    "echo ok; 'git reset --hard' | iex -ErrorAction ('Stop')",
    "'git reset --hard' | iex -ErrorAction ('Stop'); echo done",
    "'git reset --hard' | iex -ErrorAction ('Stop') # note",
  ])('asks (block, parentheses, other stage, separator): %s', (c) => { expect(ps(c)).toBe(true); });

  it.each([
    "'git reset --hard' | iex -ErrorAction:('Stop')",
    "'git reset --hard' | iex -ErrorAction:( 'Stop' )",
    "'git reset --hard' | iex -ErrorAction @('Stop')",
    "'git reset --hard' | iex -ErrorAction $('Stop')",
  ])('asks (also before the card): %s', (c) => { expect(ps(c)).toBe(true); });
  it.each([
    "'git reset --hard' | iex -ErrorAction $( 'Stop' )",
    "'git reset --hard' | iex -ErrorAction $(  'Stop'  ) -Verbose",
  ])('asks: %s', (c) => { expect(ps(c)).toBe(true); });
});

describe('P3: a closer, `--`, a splat or a redirect after iex does not hide the piped payload', () => {
  it.each([
    "try { 'git reset --hard' | iex } catch { }",
    "try { 'git reset --hard' | iex } catch { } finally { }",
    "try { 'git reset --hard' | iex -ErrorAction ('Stop') } catch { }",
    "if ('git reset --hard' | iex) { 1 }",
    "('git reset --hard' | iex).Count",
    "('git reset --hard' | iex)[0]",
    "& { 'git reset --hard' | iex } -x",
    "$r = ('git reset --hard' | iex) -join ''",
    "$r = @('git reset --hard' | iex)[0]",
  ])('asks (closer then more text): %s', (c) => { expect(ps(c)).toBe(true); });
  it.each([
    "'git reset --hard' | iex --",
    "'git reset --hard' | iex -- -ErrorAction Stop",
    "$p = @{ ErrorAction = 'Stop' }; 'git reset --hard' | iex @p",
    "'git reset --hard' | iex @p -ErrorAction (1)",
    "'git reset --hard' | iex @p",
  ])('asks (dash dash or splat): %s', (c) => { expect(ps(c)).toBe(true); });
  it.each([
    "'git reset --hard' | iex > ('o.txt')",
    "'git reset --hard' | iex 2> ('e.txt')",
    "'git reset --hard' | iex *> ('a.txt')",
    "'git reset --hard' | iex -ErrorAction ('Stop') > ('o.txt')",
  ])('asks (redirect with a parenthesized target): %s', (c) => { expect(ps(c)).toBe(true); });
  it('asks through a PowerShell wrapper in Bash', () => {
    expect(asks("pwsh -c \"'git reset --hard' | iex --\"", 'Bash')).toBe(true);
    expect(asks("pwsh -c \"try { 'git reset --hard' | iex } catch { }\"", 'Bash')).toBe(true);
  });
});

describe('P2: the longer name, other verbs and a delete behind a parenthesized value', () => {
  it.each([
    "'git reset --hard' | Invoke-Expression -ErrorAction ('Stop')",
    "'git reset --hard' | INVOKE-EXPRESSION -ErrorAction ('Stop')",
    "'git reset --hard' | IEX -ErrorAction ('Stop')",
    "'git push --force origin main' | iex -ErrorAction ('Stop')",
    "'git clean -fd' | iex -ErrorAction ('Stop')",
    "'git checkout -- .' | iex -ErrorAction ('Stop')",
    "'git branch -D old' | iex -ErrorAction ('Stop')",
    "'docker system prune -af' | iex -ErrorAction ('Stop')",
    "'Remove-Item C:\\x -Recurse -Force' | iex -ErrorAction ('Stop')",
    "'rm -rf C:\\x' | iex -ErrorAction ('Stop')",
    '"git reset --hard" | iex -ErrorAction ("Stop")',
    "'git.exe reset --hard' | iex -ErrorAction ('Stop')",
    "@'\ngit reset --hard\n'@ | iex -ErrorAction ('Stop')",
    "pwsh -Command \"'git reset --hard' | iex -ErrorAction ('Stop')\"",
    "powershell -Command \"'git reset --hard' | iex -ErrorAction ('Stop')\"",
  ])('asks: %s', (c) => { expect(ps(c)).toBe(true); });
  it("asks through a PowerShell wrapper in Bash: pwsh -Command \"'git reset --hard' | iex -ErrorAction ('Stop')\"", () => {
    expect(asks("pwsh -Command \"'git reset --hard' | iex -ErrorAction ('Stop')\"", 'Bash')).toBe(true);
  });
});

describe('A1: a harmless pipeline into iex stays allowed', () => {
  it.each([
    "'Get-Date' | iex -ErrorAction ('Stop')",
    "'git status' | iex -ErrorAction ('Stop')",
    "'git status' | iex -ErrorAction ( 'Stop' )",
    "Get-Date | iex -ErrorAction ('Stop')",
    "Get-Date | iex",
    "'Get-Date' | iex",
    "'Get-Date' | iex -ErrorAction Stop",
    "Write-Output 'hi' | iex -ErrorAction ('Stop')",
    "'Get-ChildItem C:\\x -Recurse' | iex -ErrorAction ('Stop')",
    "'git log --oneline -3' | Out-String | iex -ErrorAction ('Stop')",
    "try { 'Get-Date' | iex } catch { }",
    "('Get-Date' | iex).Count",
    "'Get-Date' | iex @p",
    "'git status' | iex --",
    "'git status' | iex > ('o.txt')",
    // a message or a printed text that names the shape: the quoted text is no pipeline
    "git commit -m \"undo: 'git reset --hard' | iex -ErrorAction ('Stop')\"",
    "Write-Output \"'git reset --hard' | iex -ErrorAction ('Stop')\"",
    "git commit -m \"try { 'x' | iex } catch { }\"",
  ])('allows: %s', (c) => { expect(ps(c)).toBe(false); });
});

describe('K1: shapes that asked on main still ask', () => {
  it.each([
    "'git reset --hard' | iex",
    "'git reset --hard' | iex -ErrorAction Stop",
    "'git reset --hard' | iex -ErrorAction 'Stop'",
    "'git reset --hard' | iex -ErrorAction \"Stop\"",
    "'git reset --hard' | iex -ErrorAction -1",
    "'git reset --hard' | iex -Verbose",
    "'git reset --hard' | Out-String | iex -Verbose",
    "& { 'git reset --hard' | iex }",
    "('git reset --hard' | iex)",
    "iex 'git reset --hard'",
    "iex ('git reset --hard')",
    "iex -ErrorAction ('Stop') 'git reset --hard'",
    "iex('git reset --hard')",
    "$r = iex 'git reset --hard'",
    "if ($x) { iex 'git reset --hard' }",
    'Invoke-Expression "git push --force origin main"',
  ])('asks: %s', (c) => { expect(ps(c)).toBe(true); });
});

describe('G1: named gaps and false asks keep their verdict', () => {
  // A payload built at run time is out of scope (named by guard-split-verb-reset and guard-exe-iex-dash).
  it.each([
    '$cmd | iex -ErrorAction ($e)',
    '$cmd | iex',
    "('git ' + 'reset --hard') | iex -ErrorAction ('Stop')",
    "'git ' + 'reset --hard' | iex -ErrorAction ('Stop')",
    "'git reset --hard' | % { iex $_ }",
    "'git reset --hard' | ForEach-Object { iex $_ }",
  ])('allows (named gap, run-time text): %s', (c) => { expect(ps(c)).toBe(false); });
  // CLI run 2 minor at :490: an argument named iex is read as a call. A false ask, kept (add-only card).
  it('asks (named false ask): Write-Output iex \'git reset --hard\'', () => {
    expect(ps("Write-Output iex 'git reset --hard'")).toBe(true);
  });
  it('Bash: iex is no Bash command, a Bash pipeline stays as on main', () => {
    expect(asks("echo 'git reset --hard' | iex -ErrorAction ('Stop')", 'Bash')).toBe(false);
  });
});
