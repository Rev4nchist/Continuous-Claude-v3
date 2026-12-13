/**
 * Card guard-iex-paren-param: a PowerShell pipeline that feeds `iex` and gives one of its parameters a value in parentheses passes the guard.
 * Found by CLI review run 2 of card guard-exe-iex-dash (PR 1070, finding MAJOR at destructive-classifier.ts:499). Probe of this card:
 * .claudedocs/e2e-guard-iex-paren-param/01-probe-main.txt (main 850448bd).
 *   `'git reset --hard' | iex -ErrorAction ('Stop')` runs the piped text (pwsh reads the parenthesized value as a plain argument value).
 * Cause: `iexPayloads` reads the text before the last `iex` as a payload only when the text after `iex` is parameters with plain values.
 * A value that starts with `(` made the tail "not parameters only", so the piped text was never classified.
 * How the rows can fail, and the row that catches it (written before the code):
 *   - a parenthesized, spaced or nested value after an iex parameter hides the piped payload (direct, in a block, in parentheses, after another stage) -> P1
 *   - the longer name, other parameters, a destructive verb other than reset, a delete                                                               -> P2
 *   - a harmless pipeline into iex asks (read-only payloads, a status, a message that names the shape)                                              -> A1
 *   - a shape that asked on main stops asking                                                                                                       -> K1
 *   - a shape that must stay a named gap or false ask changes verdict silently                                                                       -> G1
 * Not closed here (named in the PR body): a payload built at run time (`iex $cmd`, `iex ("git " + "reset --hard")`).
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
    "'git reset --hard' | iex -ErrorAction $( 'Stop' )",
  ])('asks (also before the card): %s', (c) => { expect(ps(c)).toBe(true); });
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
  ])('asks: %s', (c) => { expect(ps(c)).toBe(true); });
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
    "git commit -m 'iex -ErrorAction (x)'",
    "Write-Output 'iex -ErrorAction (x)'",
    "$iex -ErrorAction ('Stop')",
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
    "pwsh -Command \"'git reset --hard' | iex -ErrorAction ('Stop')\"",
  ])('asks: %s', (c) => { expect(ps(c)).toBe(true); });
});

describe('G1: named gaps and false asks keep their verdict', () => {
  // A payload built at run time is out of scope (named by guard-split-verb-reset and guard-exe-iex-dash).
  it.each([
    '$cmd | iex -ErrorAction ($e)',
    '$cmd | iex',
    "('git ' + 'reset --hard') | iex -ErrorAction ('Stop')",
    "'git ' + 'reset --hard' | iex -ErrorAction ('Stop')",
  ])('allows (named gap, run-time text): %s', (c) => { expect(ps(c)).toBe(false); });
  // CLI run 2 minor at :490: an argument named iex is read as a call. A false ask, kept (add-only card).
  it('asks (named false ask): Write-Output iex \'git reset --hard\'', () => {
    expect(ps("Write-Output iex 'git reset --hard'")).toBe(true);
  });
  it('Bash: iex is no Bash command, a Bash pipeline stays as on main', () => {
    expect(asks("echo 'git reset --hard' | iex -ErrorAction ('Stop')", 'Bash')).toBe(false);
  });
});
