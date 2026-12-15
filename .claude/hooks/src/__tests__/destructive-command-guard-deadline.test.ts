/**
 * Card guard-classifier-deadline. A hook past its 5 s limit asks nothing, so the command runs. One nested-wrapper command of
 * about 280k characters kept the classifier busy for 20 to 70 s inside four `git push` rows that rescan the text from each
 * start (probe: .claudedocs/e2e-guard-classifier-deadline/probe-time.mjs; RED run 01-red.txt: 45 s on main). A deadline at the
 * top of the classifier ends that read in an ask. The rows set a short deadline, so they stay fast under load.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { DEADLINE_PATTERN, classifyDestructive, readUnderDeadline, setClassifierDeadline } from '../shared/destructive-classifier.js';
import { decide } from '../destructive-command-guard.js';

const fill = (unit: string, max: number): string => unit.repeat(Math.floor(max / unit.length));
const HIDE = "echo $'it\\'s'";
// 14 lines, each a bash -c with an eval and an sh -c three payloads deep, 19,920 characters of `git push ` in the innermost.
const nested = (i: number): string => `bash -c "eval \\"sh -c ': v${i} ${fill('git push ', 19_920)}'\\"" >o`;
const SLOW = [HIDE, ...Array.from({ length: 14 }, (_, i) => nested(i)), "echo 'done'"].join('\n');
const RESET = ['git', 'reset', '--hard', 'HEAD~1'].join(' ');

const DEFAULT_MS = setClassifierDeadline(3_000);
afterEach(() => { setClassifierDeadline(DEFAULT_MS); });

const DC = 'mcp__plugin_desktop-commander_desktop-commander__start_process';
const dcInput = { tool_name: DC, permission_mode: 'default', session_id: 'x' };

describe('DL: a slow read ends in an ask before the hook limit', () => {
  it('DL: the default deadline is under the 5 s hook limit and over 1 s', () => {
    expect(DEFAULT_MS).toBeGreaterThan(1_000);
    expect(DEFAULT_MS).toBeLessThan(3_500);
  });

  it('DL: a 280k nested-wrapper command is stopped at the deadline and asks', () => {
    setClassifierDeadline(300);
    const start = performance.now();
    const hit = classifyDestructive(SLOW, 0, 'Bash');
    const ms = performance.now() - start;
    expect(hit).toBe(DEADLINE_PATTERN);
    expect(ms).toBeLessThan(2_500);
  });

  it('DL: the stop leaves no state behind, so the next short call reads as before', () => {
    setClassifierDeadline(300);
    expect(classifyDestructive(SLOW, 0, 'Bash')).toBe(DEADLINE_PATTERN);
    expect(classifyDestructive(RESET, 0, 'Bash')).not.toBeNull();
    expect(classifyDestructive('git status', 0, 'Bash')).toBeNull();
  });

  // Aegis finding 1 (one deadline for all dialects of one decision) is in destructive-command-guard-deadline-shared.test.ts.
  // The times below are set by the test itself (a busy wait), not by the speed of a pattern row.
  const busy = (ms: number): void => { for (const end = performance.now() + ms; performance.now() < end;); };
  const LONG = 'x'.repeat(12_000);

  it('DL: a read that ends in time returns its own value, and a stop leaves the next read free', () => {
    setClassifierDeadline(300);
    expect(readUnderDeadline(LONG, () => { busy(1_000); return null; })).toBe(DEADLINE_PATTERN);
    expect(readUnderDeadline(LONG, () => 'a pattern')).toBe('a pattern');
    expect(readUnderDeadline(LONG, () => null)).toBeNull();
  });

  it('DL: a short read takes no deadline, and a forced one does', () => {
    setClassifierDeadline(100);
    expect(readUnderDeadline('git status', () => { busy(250); return null; })).toBeNull();
    expect(readUnderDeadline('git status', () => { busy(250); return null; }, true)).toBe(DEADLINE_PATTERN);
  });

  it('DL: a desktop-commander command under 10,000 characters is read under the deadline too', () => {
    setClassifierDeadline(20);
    const command = `bash -lc x : ${fill('rm ', 9_000)} >o \\\n x\necho 'a & rd /s /q C:\\x'`;
    expect(command.length).toBeLessThan(10_000);
    expect(decide(command, dcInput, {})).toMatchObject({ decision: 'ask', pattern: DEADLINE_PATTERN });
  });

  it('DL: a short desktop-commander command is read under the deadline and keeps its verdict', () => {
    expect(decide(RESET, dcInput, {})).toMatchObject({ decision: 'ask' });
    expect(decide('git status', dcInput, {})).toEqual({ decision: 'allow' });
  });

  it('DL: a long command that finishes in time keeps its own verdict', () => {
    const pad = `: ${'x'.repeat(12_000)}`;
    expect(classifyDestructive(`${pad}\n${RESET}`, 0, 'Bash')).not.toBeNull();
    expect(classifyDestructive(`${pad}\ngit status`, 0, 'Bash')).toBeNull();
  });
});
