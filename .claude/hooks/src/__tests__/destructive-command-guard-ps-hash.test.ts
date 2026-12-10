/**
 * Card guard-ps-hash-after-quote. Found by the CodeRabbit CLI run on guard-split-word
 * (.claudedocs/e2e-guard-split-word/probe-ps-hash-after-quote.txt): in PowerShell a # right after a closing quote starts a
 * comment (`Write-Output "x"# it's` prints x). `uncommented` starts a comment only after whitespace or ; & | ( ), so the apostrophe in
 * that comment paired with a LATER quote and hid the delete line after it.
 *
 *   HQ  the hash-after-quote forms ask (the delete line is visible again)
 *   HC  controls: a # inside a quoted string, a # inside a word, and a benign line after a comment stay allowed
 *   HB  Bash is unchanged: there `"x"#` joins into one word, so # after a quote is NOT a comment
 */
import { describe, expect, it } from 'vitest';
import { classifyDestructive } from '../shared/destructive-classifier.js';

const asks = (command: string, tool = 'Bash'): boolean => classifyDestructive(command, 0, tool) !== null;
const RM = 'Remove-Item build -Recurse';
const tail = (row: string): string => `\n${row}\nWrite-Output 'done'`;

describe('HQ: a hash right after a closing quote is a PowerShell comment', () => {
  it('HQ1: the probe text asks (a double-quoted word, then # it\'s, then a delete)', () => {
    expect(asks(`Write-Output "x"# it's${tail(RM)}`, 'PowerShell')).toBe(true);
  });
  it('HQ2: a single-quoted word and a double-quote apostrophe in the comment ask too', () => {
    expect(asks(`Write-Output 'x'# it's${tail(RM)}`, 'PowerShell')).toBe(true);
    expect(asks(`Write-Output "x"# say "hi${tail(RM)}`, 'PowerShell')).toBe(true);
    expect(asks(`Write-Output 'x'# it"s${tail(RM)}`, 'PowerShell')).toBe(true);
  });
  it('HQ3: a hash right after a closing brace or bracket asks', () => {
    expect(asks(`if ($true) { ls }# it's${tail(RM)}`, 'PowerShell')).toBe(true);
    expect(asks(`$a[0]# it's${tail(RM)}`, 'PowerShell')).toBe(true);
  });
  it('HQ4: the other destructive rows ask behind the same comment (git, a drop of a folder with rm)', () => {
    expect(asks(`Write-Output "x"# it's${tail('git reset --hard HEAD~1')}`, 'PowerShell')).toBe(true);
    expect(asks(`Write-Output "x"# it's${tail('rm -rf build')}`, 'PowerShell')).toBe(true);
  });
  it('HQ5: the hash after a closing quote inside a longer line, then more lines, still asks', () => {
    expect(asks(`$n = "a"; Write-Output "b"# it's\nls -la\n${RM}\nWrite-Output 'done'`, 'PowerShell')).toBe(true);
  });
});

describe('HC: controls that stay allowed', () => {
  it('HC1: a # inside a quoted string is data, not a comment', () => {
    expect(asks(`Write-Output "a # it's here"\nls -la\nWrite-Output 'done'`, 'PowerShell')).toBe(false);
    expect(asks(`Write-Output 'a#b'\nls -la\nWrite-Output 'done'`, 'PowerShell')).toBe(false);
  });
  it('HC2: a hash inside a word is not a comment, so an apostrophe after it still pairs as before', () => {
    expect(asks(`Write-Output a#b\nls -la\nWrite-Output 'done'`, 'PowerShell')).toBe(false);
  });
  it('HC3: a benign line after a hash-after-quote comment stays allowed', () => {
    expect(asks(`Write-Output "x"# it's fine\nls -la\nWrite-Output 'done'`, 'PowerShell')).toBe(false);
  });
  it('HC4: a quoted delete text is still data (main allows it): the hash comment does not turn a string into a command', () => {
    expect(asks(`Write-Output "x"# note\nWrite-Output 'Remove-Item build -Recurse'`, 'PowerShell')).toBe(false);
  });
  it('HC5: the controls of the card above hold: a hash after a space and the delete alone ask', () => {
    expect(asks(`Write-Output "x" # it's${tail(RM)}`, 'PowerShell')).toBe(true);
    expect(asks(RM, 'PowerShell')).toBe(true);
  });
});

describe('HB: Bash does not read # after a quote as a comment', () => {
  it('HB1: the Bash verdicts of the same texts are the ones main gave (the change is PowerShell only)', () => {
    // In Bash `echo "x"# it's` is the word x#, then it's opens a quote that runs to the later one, so the lines between are one
    // string and the shell runs no delete. Main allows this text (measured 12-09 on dfca53fa); the fix must not change it.
    expect(asks(`echo "x"# it's\nrm -rf build\necho 'done'`)).toBe(false);
    expect(asks(`echo "x"# note\nls -la`)).toBe(false);
  });
});
