/**
 * Card hook-guard-latency (seat ruling 2026-12-03 18:44): classifyShellText skips a claim, and isHeldSpelling skips a
 * claim, when none of its forms can be in the text. Every skip must test the SAME hay and the SAME forms as the regex
 * it replaces, after the same backslash and case folding. A skip that tests too much turns a deny into an allow.
 *
 * Ways the prefilter can fail (one group each). Every row passes on main (no prefilter) and must still pass with it:
 *  1. A backslash spelling of a held path is skipped (the forms hold slashes, the text holds backslashes).
 *  2. A form that only the case-insensitive pair (ciForms) holds is skipped, or tested against the raw text.
 *  3. A redirect with ./ before the path is skipped.
 *  4. A quoted path is skipped.
 *  5. fold is true and a form with capitals is tested against raw text, or against the folded text unfolded.
 *  6. The held-spelling check of a quoted string skips a claim whose form is in the string (a whole string, a wildcard).
 *  7. A control: text that names no held path still gives none, and a mention still gives mention.
 */
import { describe, it, expect } from 'vitest';
import { classifyShellText, type HeldClaim } from '../shared/write-targets.js';

const HELD: HeldClaim[] = [{ filePath: 'src/a.ts', holder: 'h1', project: 'p1', forms: ['src/a.ts', 'c:/repo/src/a.ts', '/c/repo/src/a.ts'] }];
// Many claims that the text never names: the prefilter has to skip these and still reach the one that matters.
const NOISE: HeldClaim[] = Array.from({ length: 60 }, (_, i) => ({ filePath: `noise/f${i}.ts`, holder: `n${i}`, project: 'p1', forms: [`noise/f${i}.ts`, `c:/repo/noise/f${i}.ts`], ciForms: [`c:/repo/noise/f${i}.ts`] }));
const held: HeldClaim[] = [...NOISE, ...HELD];
const kind = (text: string, claims: readonly HeldClaim[] = held, fold = false, pwsh = false) => classifyShellText(text, claims, fold, pwsh).kind;

describe('1. a backslash spelling still denies', () => {
  it.each([
    ['echo x > c:\\repo\\src\\a.ts'],
    ['Set-Content -LiteralPath c:\\repo\\src\\a.ts -Value x'],
    ['rm src\\a.ts'],
  ])('%s', (text) => {
    expect(kind(text)).toBe('deny');
  });
});

describe('2. a ciForms-only match still denies, in any case', () => {
  const claims = [...NOISE, { filePath: 'src/a.ts', forms: [], ciForms: ['/tmp/abc/repo/src/a.ts'] }];
  it('mixed case text, fold off', () => {
    expect(kind('echo x > /tmp/AbC/Repo/src/a.ts', claims, false)).toBe('deny');
  });
  it('a path that is not the held one gives none', () => {
    expect(classifyShellText('echo x > /tmp/AbC/Repo/src/b.ts', claims, false)).toEqual({ kind: 'none' });
  });
});

describe('3. a redirect with ./ before the path still denies', () => {
  it.each([['echo x > ./src/a.ts'], ['echo x >> ./src/a.ts'], ['echo x >./src/a.ts']])('%s', (text) => {
    expect(kind(text)).toBe('deny');
  });
});

describe('4. a quoted path still denies', () => {
  it.each([
    ['echo x > "src/a.ts"'],
    ["echo x > 'src/a.ts'"],
    ["Set-Content -LiteralPath 'src/a.ts' -Value x"],
    ['sed -i s/a/b/ "src/a.ts"'],
  ])('%s', (text) => {
    expect(kind(text)).toBe('deny');
  });
});

describe('5. fold on: the forms and the text are folded the same way', () => {
  const claims = [...NOISE, { filePath: 'Src/A.ts', holder: 'h1', project: 'p1', forms: ['C:/Repo/Src/A.ts'] }];
  it('a text in other case denies when fold is on', () => {
    expect(kind('rm c:/repo/src/a.ts', claims, true)).toBe('deny');
    expect(kind('rm C:\\REPO\\SRC\\A.TS', claims, true)).toBe('deny');
  });
  it('a text in the same case denies when fold is on (a form with capitals is not tested against the raw text)', () => {
    expect(kind('rm C:/Repo/Src/A.ts', claims, true)).toBe('deny');
  });
  it('a text in other case does not deny when fold is off', () => {
    expect(kind('rm c:/repo/src/a.ts', claims, false)).not.toBe('deny');
  });
});

describe('6. the held-spelling check of a quoted string still keeps a real operand', () => {
  it('a whole quoted string that is a held path stays an operand (backslashes, fold on)', () => {
    const claims = [...NOISE, { filePath: 'Src/A.ts', holder: 'h1', project: 'p1', forms: ['C:/Repo/Src/A.ts'] }];
    expect(kind('Set-Content "C:\\REPO\\SRC\\A.TS" x', claims, true, true)).toBe('deny');
  });
  it('a wildcard after the held path stays an operand', () => {
    expect(kind('Set-Content "src/a.ts*" x', held, false, true)).toBe('deny');
  });
  it('a ciForms spelling inside a quoted string stays an operand', () => {
    const claims = [...NOISE, { filePath: 'src/a.ts', forms: [], ciForms: ['/tmp/abc/repo/src/a.ts'] }];
    expect(kind('Set-Content "/tmp/AbC/Repo/src/a.ts" x', claims, false, true)).toBe('deny');
  });
  it('prose that names the held path is still blanked (no deny)', () => {
    expect(kind('Add-Content log.md "note: edited src/a.ts today"', held, false, true)).not.toBe('deny');
  });
});

describe('7. controls', () => {
  it('text with no held path gives none', () => {
    expect(classifyShellText('echo hi', held, false)).toEqual({ kind: 'none' });
    expect(classifyShellText('Get-Date', held, false, true)).toEqual({ kind: 'none' });
  });
  it('a read of a held path gives mention, with the holder and the project', () => {
    expect(classifyShellText('cat src/a.ts', held, false)).toEqual({ kind: 'mention', filePath: 'src/a.ts', holder: 'h1', project: 'p1' });
  });
  it('a deny carries the cue and the holder', () => {
    expect(classifyShellText('rm src/a.ts', held, false)).toEqual({ kind: 'deny', filePath: 'src/a.ts', holder: 'h1', project: 'p1', cue: 'rm' });
  });
});
