/**
 * Card guard-classifier-deadline. A hook past its 5 s limit asks nothing, so the command runs. One nested-wrapper command of
 * about 280k characters kept the classifier busy for 20 to 70 s inside four `git push` rows that rescan the text from each
 * start (probe: .claudedocs/e2e-guard-classifier-deadline/probe-time.mjs). A deadline at the top of the classifier ends that
 * read in an ask.
 */
import { describe, expect, it } from 'vitest';
import { classifyDestructive } from '../shared/destructive-classifier.js';

const fill = (unit: string, max: number): string => unit.repeat(Math.floor(max / unit.length));
const HIDE = "echo $'it\\'s'";
// 14 lines, each a bash -c with an eval and an sh -c three payloads deep, 19,920 characters of `git push ` in the innermost.
const nested = (i: number): string => `bash -c "eval \\"sh -c ': v${i} ${fill('git push ', 19_920)}'\\"" >o`;
const SLOW = [HIDE, ...Array.from({ length: 14 }, (_, i) => nested(i)), "echo 'done'"].join('\n');

describe('DL: a slow read ends in an ask before the hook limit', () => {
  it('DL: a 280k nested-wrapper command is answered in under 4 s and is not allowed', () => {
    const start = performance.now();
    const hit = classifyDestructive(SLOW, 0, 'Bash');
    const ms = performance.now() - start;
    expect(hit).not.toBeNull();
    expect(ms).toBeLessThan(4_000);
  }, 120_000);
});
