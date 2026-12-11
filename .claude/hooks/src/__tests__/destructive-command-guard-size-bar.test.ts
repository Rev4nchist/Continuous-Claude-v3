/**
 * Card guard-size-bar-fix. The 20000-character heredoc bar of guard-heredoc-apostrophe checked each payload, not the whole
 * command. A large command made of small nested heredocs ran the extra reading at every level and passed the 5 s hook limit
 * (a hook that times out asks nothing). The bar now reads the whole command first.
 */
import { describe, expect, it } from 'vitest';
import { BIG_HEREDOC_PATTERN, classifyDestructive } from '../shared/destructive-classifier.js';

const join = (...words: string[]): string => words.join(' ');
const GIT_ROW = join('git', 'reset', '--hard', 'HEAD~1');
const TAIL = "echo 'done'";
const PAD = `: ${'x'.repeat(20_100)}`;
const lines = (...all: string[]): string => all.join('\n');
const HIDDEN_IN_PAYLOAD = lines('echo "$(', "cat <<'EOF'", "it's here", 'EOF', GIT_ROW, TAIL, ')"');

// The timing shape of the security review: nested substitutions, four deep and seven wide, each with a quoted heredoc.
function largeNested(): string {
  const heredoc = lines("$(cat <<'EOF'", "it's", 'EOF', ')');
  const level = (d: number): string =>
    d === 0 ? 'x' : Array.from({ length: 7 }, () => `$(echo ${heredoc} ${level(d - 1)} \\\n y > /dev/null # c'm)`).join(' ');
  return lines(`echo ${level(4)}`, "echo x # it's", GIT_ROW, TAIL);
}

describe('SB: the size bar reads the whole command', () => {
  it('SB1: over the bar, a payload is not read a second time: the guarded verb asks on the raw text', () => {
    expect(classifyDestructive(lines(PAD, HIDDEN_IN_PAYLOAD), 0, 'Bash')).toBe(BIG_HEREDOC_PATTERN);
  });
  it('SB2: under the bar, the same payload keeps its own pattern name', () => {
    const name = classifyDestructive(HIDDEN_IN_PAYLOAD, 0, 'Bash');
    expect(name).not.toBeNull();
    expect(name).not.toBe(BIG_HEREDOC_PATTERN);
  });
  it('SB3: over the bar, a pattern that another reading finds keeps its name', () => {
    expect(classifyDestructive(lines(GIT_ROW, PAD, "cat <<'EOF'", 'hello', 'EOF'), 0, 'Bash')).not.toBe(BIG_HEREDOC_PATTERN);
  });
  it('SB4: over the bar with a heredoc and no guarded verb stays allowed', () => {
    expect(classifyDestructive(lines(PAD, "cat <<'EOF'", "it's here", 'EOF', 'ls'), 0, 'Bash')).toBeNull();
  });
  // Security review of PR 1035: the first fix passed one flag down and switched off a reading that small commands need.
  it('SB6: under the bar, a deeply nested heredoc payload is still read', () => {
    const command = lines(
      "echo hi # it's", "cat <<'EOF'", "it's", 'EOF', "echo hi # it's", 'echo $(', 'x=$(', "cat <<'EOF'", 'EOF', "echo hi # it's", 'EOF',
      "echo hi # it's", 'echo "$(', GIT_ROW, ')"',
    );
    expect(classifyDestructive(command, 0, 'Bash')).not.toBeNull();
  });
  it('SB5: a 161k nested command asks inside the time bound', () => {
    const command = largeNested();
    expect(command.length).toBeGreaterThan(150_000);
    const start = performance.now();
    const hit = classifyDestructive(command, 0, 'Bash');
    const ms = performance.now() - start;
    console.log(`SB5 ${Math.round(ms)} ms`);
    expect(hit).not.toBeNull();
    expect(ms).toBeLessThan(4000);
  });
});

// Card guard-raw-text-backstop: Bash joins a backslash-newline with nothing, so the raw-text check must read the joined text too.
const CUT = '\\\n';
const SPLIT_RESET = `git res${CUT}et --hard HEAD~1`;
const overBar = (inner: string): string => lines(PAD, "cat <<'EOF'", "it's here", 'EOF', inner, TAIL);

describe('RB: over the bar, a word split by a continuation is still a guarded verb', () => {
  it('RB1: a split verb inside a payload asks', () => {
    const command = lines(PAD, 'echo "$(', "cat <<'EOF'", "it's here", 'EOF', SPLIT_RESET, TAIL, ')"');
    expect(classifyDestructive(command, 0, 'Bash')).toBe(BIG_HEREDOC_PATTERN);
  });
  it('RB2: a split verb after a heredoc asks', () => {
    expect(classifyDestructive(overBar(SPLIT_RESET), 0, 'Bash')).toBe(BIG_HEREDOC_PATTERN);
  });
  it('RB3: a split program name asks', () => {
    expect(classifyDestructive(overBar(`gi${CUT}t reset --hard HEAD~1`), 0, 'Bash')).toBe(BIG_HEREDOC_PATTERN);
    expect(classifyDestructive(overBar(`r${CUT}m -rf /tmp/zz`), 0, 'Bash')).toBe(BIG_HEREDOC_PATTERN);
  });
  it('RB5: a CRLF continuation and a PowerShell backtick are joined too', () => {
    expect(classifyDestructive(overBar('git res\\\r\net --hard HEAD~1'), 0, 'Bash')).toBe(BIG_HEREDOC_PATTERN);
    expect(classifyDestructive(overBar('git res`et --hard HEAD~1'), 0, 'PowerShell')).toBe(BIG_HEREDOC_PATTERN);
  });
  it('RB4: a split harmless verb stays allowed', () => {
    expect(classifyDestructive(overBar(`git sta${CUT}tus`), 0, 'Bash')).toBeNull();
  });
});
