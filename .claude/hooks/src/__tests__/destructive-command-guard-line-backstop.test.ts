/**
 * Card guard-raw-text-backstop. Each shape below makes the quote reading of the whole command wrong, and bash runs the row
 * (probe: .claudedocs/e2e-guard-raw-text-backstop/probe-shapes.mjs). The backstop reads each line alone, with no quote
 * state from the lines before it.
 */
import { describe, expect, it } from 'vitest';
import { PARSE_ERROR_PREFIX, classifyDestructive } from '../shared/destructive-classifier.js';

const join = (...words: string[]): string => words.join(' ');
const ROW = join('git', 'reset', '--hard', 'HEAD~1');
const DEVICE = join('echo x >', '/dev/sda');
const TAIL = "echo 'done'";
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
    const command = L("cat > big.ts <<'EOF'", ...Array.from({ length: 2000 }, (_, i) => `const v${i} = a < b > c; // it's`), 'EOF');
    const start = performance.now();
    expect(classifyDestructive(command, 0, 'Bash')).toBeNull();
    expect(performance.now() - start).toBeLessThan(4000);
  });

  // Security review: the line reading must not delay a verdict that another reading already has.
  it('LB: a parse error is the verdict before any line is read', () => {
    const split = L('echo x > /dev/s\\', 'da');
    const command = L(split, `cat <<${'A'.repeat(40_000)}`, 'x');
    expect(classifyDestructive(command, 0, 'Bash')?.startsWith(PARSE_ERROR_PREFIX)).toBe(true);
  });

  it('LB: lines too costly to read in time end in an ask', () => {
    const wrapper = (i: number): string => `bash -c "$(a >o $(b >o $(c >o v${i})))" >o`;
    const command = L("cat <<'EOF'", 'x', 'EOF', ...Array.from({ length: 6000 }, (_, i) => wrapper(i)));
    const start = performance.now();
    expect(classifyDestructive(command, 0, 'Bash')).not.toBeNull();
    expect(performance.now() - start).toBeLessThan(4500);
  }, 60_000);
});
