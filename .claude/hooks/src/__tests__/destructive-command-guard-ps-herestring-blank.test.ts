/**
 * Card guard-ps-herestring-blank: PowerShell opens a here-string when only blank characters follow @' or @" on the line.
 * The comment-free reading of the command asked for a newline right after the quote, so a trailing blank left the quote
 * open, and a quote mark in the body hid the lines after the block.
 *   - a command after such a block passes                                  -> B1, B2
 *   - a block with no trailing blank changes its answer                    -> B3
 *   - a character that does not open a here-string is taken as blank       -> B4
 *   - a long run of openers makes the read slow                            -> B5
 */
import { describe, expect, it } from 'vitest';
import { classifyDestructive } from '../shared/destructive-classifier.js';

const PS = 'PowerShell';
// Each one parses with no error in PowerShell 7 and in Windows PowerShell (measured 2026-12-11).
const BLANKS: Array<[string, string]> = [
  ['space', ' '],
  ['two spaces', '  '],
  ['tab', '\t'],
  ['form feed', '\f'],
  ['vertical tab', '\v'],
  ['no-break space', ' '],
  ['next line (U+0085)', '\u0085'],
  ['em space', ' '],
];
const block = (quote: string, blank: string, call: string, eol = '\n'): string =>
  [`$s = @${quote}${blank}`, "it's", `${quote}@`, call, "Write-Output 'done'"].join(eol);
const asks = (command: string): boolean => classifyDestructive(command, 0, PS) !== null;

describe('PowerShell here-string opener with a trailing blank', () => {
  it.each(BLANKS)('B1: a %s after the opener does not hide git reset --hard', (_name, blank) => {
    expect(asks(block("'", blank, 'git reset --hard HEAD~1'))).toBe(true);
    expect(asks(block("'", blank, 'git reset --hard HEAD~1', '\r\n'))).toBe(true);
  });

  it('B2: the double-quote opener and a recursive delete', () => {
    expect(asks(['$s = @" ', 'say "hi', '"@', 'git reset --hard HEAD~1'].join('\n'))).toBe(true);
    expect(asks(block("'", ' ', 'Remove-Item build -Recurse -Force'))).toBe(true);
  });

  it('B3: a block with only harmless lines stays allowed, with and without a blank', () => {
    for (const blank of ['', ' ', '\t']) {
      expect(asks(block("'", blank, 'git status')), JSON.stringify(blank)).toBe(false);
    }
  });

  it('B4: a letter or a zero-width space after the opener opens no here-string, so the answer is unchanged', () => {
    for (const mark of ['x', '​']) {
      expect(asks(block("'", mark, 'git status')), JSON.stringify(mark)).toBe(false);
    }
  });

  it('B5: many openers with long blank runs are read in under 2 seconds', () => {
    const command = `@'${' '.repeat(200)}`.repeat(100);
    const start = Date.now();
    classifyDestructive(command, 0, PS);
    expect(Date.now() - start).toBeLessThan(2000);
  });
});
