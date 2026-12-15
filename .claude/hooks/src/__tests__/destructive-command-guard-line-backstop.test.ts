/**
 * Card guard-raw-text-backstop. Each shape below makes the quote reading of the whole command wrong, and bash runs the row
 * (probe: .claudedocs/e2e-guard-raw-text-backstop/probe-shapes.mjs). The backstop reads each line alone, with no quote
 * state from the lines before it.
 */
import { describe, expect, it, vi } from 'vitest';
import { LINE_BUDGET_PATTERN, PARSE_ERROR_PREFIX, classifyDestructive } from '../shared/destructive-classifier.js';

const join = (...words: string[]): string => words.join(' ');
const ROW = join('git', 'reset', '--hard', 'HEAD~1');
const DEVICE = join('echo x >', '/dev/sda');
// A space inside the quotes: the split-word join (card guard-split-verb-reset) leaves such a pair as typed. With `echo 'done'` the join removed
// the pair, and the whole-text reading then found the row before the line reading ran, so the SHAPES below would no longer test that reading.
const TAIL = "echo 'do ne'";
const L = (...all: string[]): string => all.join('\n');
const doc = (row: string, ...first: string[]): string => L(...first, "cat <<'EOF'", "it's here", 'EOF', row, TAIL);

const SHAPES: Record<string, string> = {
  'a quote in backticks in a body': L("cat >/dev/null <<'EOF'", "fix: `don't` retry", 'EOF', ROW, TAIL),
  'an escaped dollar before a quote': doc(ROW, "echo \\$'a\\'"),
  'a double dollar before a quote': doc(ROW, "echo $$'a\\'"),
  'a hash right after a paren': L('(true)# say "hi', "cat <<'EOF'", "it's here", 'EOF', ROW, `${TAIL} # "`),
  'a case paren in a substitution': L(`x="$(case a in a) cat <<'EOF'`, 'say "hi', 'EOF', ';; esac)"', ROW, 'echo "done"'),
  'a heredoc tag with a quote mark': L(`cat <<"it's"`, 'hello', "it's", ROW, TAIL),
  'a hash in a parameter expansion': L("x=abc; echo ${x/ #/y}; cat <<'EOF'", "it's here", 'EOF', ROW, TAIL),
  'a hash after a continuation': L('echo a\\', '#"', `x"; cat <<'EOF'`, "it's here", 'EOF', ROW, TAIL),
  'a split heredoc opener': L('cat <\\', "<'EOF'", "it's here", 'EOF', ROW, TAIL),
  'a case paren with no heredoc': L('x="$(case a in a) echo \'say "hi\';; esac)"', ROW, 'echo "done"'),
  // A space inside the ANSI-C string: the split-word join cannot turn `$'it\'s'` into `its` and remove the very quote state these two shapes test.
  'an ANSI-C quote, case only in an option': L("echo $'it\\'s a'", ROW, TAIL, 'grep --ignore-case x /dev/null'),
  'an ANSI-C quote in a here-string': L("cat <<< $'it\\'s'", ROW, TAIL),
  'a case word with a space': L('x="$(case \'a b\' in \'a b\') echo \'say "hi\';; esac)"', ROW, 'echo "done"'),
  'a case word that is a substitution': L('x="$(case $(echo a b) in \'a b\') echo \'say "hi\';; esac)"', ROW, 'echo "done"'),
  'an ANSI-C quote and the word case in a comment': L("echo $'it\\'s a' # in this case", ROW, TAIL),
  "a single-quoted case word and a pattern star": L("x=\"$(case 'a b' in a*) echo 'say \"hi';; esac)\"", ROW, 'echo "done"'),
  "a substitution case word and a pattern star": L("x=\"$(case $(echo a b) in a*) echo 'say \"hi';; esac)\"", ROW, 'echo "done"'),
  "an escaped space in the case word": L("x=\"$(case a\\ b in a*) echo 'say \"hi';; esac)\"", ROW, 'echo "done"'),
  "a comment between the case word and in": L("x=\"$(case a # comment\nin a) echo 'say \"hi';; esac)\"", ROW, 'echo "done"'),
  "a case word over two lines": L("x=\"$(case \"a\nb\" in *) echo 'say \"hi';; esac)\"", ROW, 'echo "done"'),
  "an ANSI-C case word": L("x=\"$(case $'a b' in a*) echo 'say \"hi';; esac)\"", ROW, 'echo "done"'),
  "esac split by a continuation": L("x=\"$(case 'a b' in a*) echo 'say \"hi';; es\\\nac)\"", ROW, 'echo "done"'),
  'an ANSI-C quote over two lines': L("echo $'a", "it\\'s'", ROW, TAIL),
  'a dotnet delete over the size bar': L(`: ${'x'.repeat(20_100)}`, `cat <<"it's"`, 'hello', "it's", `pwsh -c "[IO.Directory]::${'Delete'}('C:/x', $true)"`, TAIL),
  'a device write over the size bar': doc(DEVICE, `: ${'x'.repeat(20_100)}`),
};

describe('LB: each line is read alone, so no earlier quote can hide a row', () => {
  it.each(Object.entries(SHAPES))('LB asks: %s', (_name, command) => {
    expect(classifyDestructive(command, 0, 'Bash')).not.toBeNull();
  });

  it.each(Object.entries({
    'a commit body with a verb in backticks': L("git commit -F - <<'EOF'", "fix: don't `reset` the branch", 'EOF'),
    'a script heredoc': L("node <<'EOF'", 'const s = `a`; // git branch', 'EOF'),
    'a quoted mention after a heredoc': L("cat <<'EOF'", 'x', 'EOF', 'echo "run git reset --hard to undo"'),
    'many harmless lines after a heredoc': L("cat <<'EOF'", 'x', 'EOF', 'cd src', "grep -n 'it' a.ts", 'git status', 'npm test'),
    'the word case in a commit message': L('git commit -m "fix(guard): cover the edge case', '', `Before this, ${join('git', 'push', '--force', 'origin', 'main')} passed."`),
  }))('LB allows: %s', (_name, command) => {
    expect(classifyDestructive(command, 0, 'Bash')).toBeNull();
  });

  it('LB: many lines inside a heredoc are read and stay allowed, inside the time bound', () => {
    const command = L("cat > big.ts <<'EOF'", ...Array.from({ length: 500 }, (_, i) => `const v${i} = a < b > c; // it's`), 'EOF');
    expect(command.length).toBeLessThan(20_000); // under the size bar, so the lines are read
    const start = performance.now();
    expect(classifyDestructive(command, 0, 'Bash')).toBeNull();
    expect(performance.now() - start).toBeLessThan(4000);
  });

  // Security review: the line reading must not delay a verdict that another reading already has.
  it('LB: a text the parser cannot read keeps its parse-error verdict', () => {
    const split = L('echo x > /dev/s\\', 'da');
    const command = L(split, `cat <<${'A'.repeat(40_000)}`, 'x');
    expect(classifyDestructive(command, 0, 'Bash')?.startsWith(PARSE_ERROR_PREFIX)).toBe(true);
  });

  it('LB: the deadline is checked inside the reading of one line', () => {
    // Clock: the start, the line and its first payload are in time; the next payload is past the deadline.
    const clock = vi.spyOn(performance, 'now').mockReturnValueOnce(0).mockReturnValueOnce(100).mockReturnValueOnce(100).mockReturnValue(10_000);
    try {
      expect(classifyDestructive(L("bash -c 'ls' <<EOF >/dev/null", 'EOF'), 0, 'Bash')).toBe(LINE_BUDGET_PATTERN);
    } finally {
      clock.mockRestore();
    }
  });

  it('LB: over the size bar no line is read, so a large harmless heredoc stays allowed', () => {
    const command = L("cat > big.py <<'EOF'", ...Array.from({ length: 25_000 }, (_, i) => `v${i} = 1`), 'EOF');
    const clock = vi.spyOn(performance, 'now').mockReturnValueOnce(0).mockReturnValue(10_000);
    try {
      expect(classifyDestructive(command, 0, 'Bash')).toBeNull();
    } finally {
      clock.mockRestore();
    }
  });

  it('LB: a document heredoc that a later quote reading opens still asks', () => {
    expect(classifyDestructive(L("cat > notes.md <<'EOF'", "it's", ROW, "'done'", 'EOF'), 0, 'Bash')).not.toBeNull();
  });

  // One long line read alone is quadratic in some rows, and the deadline is only checked between calls.
  it('LB: a line too long to read alone ends in an ask before it is read', () => {
    // The hiding state is an ANSI-C string over two lines: the split-word join (card guard-split-verb-reset) cannot read it, so no reading
    // but the line reading finds ROW. A one-line `echo $'it\'s'` is joined to `its` by the join, and the whole-text reading then asks first.
    const command = L("echo $'a", "it\\'s'", `: ${join('git', 'push', '').repeat(2_500)}`, ROW, TAIL);
    expect(classifyDestructive(command, 0, 'Bash')).toBe(LINE_BUDGET_PATTERN);
  });

  it('LB: a 19,000-character line after a heredoc is read and stays allowed', () => {
    const command = L("cat <<'EOF'", 'x', 'EOF', `echo ${'a '.repeat(9_500)}`);
    expect(command.length).toBeLessThan(20_000); // under the size bar, so the line is read
    expect(classifyDestructive(command, 0, 'Bash')).toBeNull();
  });

  it('LB: past the deadline the line reading stops and asks', () => {
    // The clock is set, not measured: the first reading is the start of the call, every later one is past the deadline.
    const clock = vi.spyOn(performance, 'now').mockReturnValueOnce(0).mockReturnValue(10_000);
    try {
      const command = L("cat <<'EOF'", 'x', 'EOF', 'ls', 'git status');
      expect(classifyDestructive(command, 0, 'Bash')).toBe(LINE_BUDGET_PATTERN);
    } finally {
      clock.mockRestore();
    }
  });
});
