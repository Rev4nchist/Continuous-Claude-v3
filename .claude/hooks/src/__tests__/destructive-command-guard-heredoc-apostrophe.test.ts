/**
 * Card guard-heredoc-apostrophe (counsel item T6 of guard-split-word, .claudedocs/adversarial/2026-12-09-redteam-guard-split-word.md).
 * An apostrophe in a heredoc body pairs with a LATER quote, so the guard reads the lines between them as one string and a
 * destructive command that follows the heredoc passes:
 *   cat <<'EOF'
 *   it's here
 *   EOF
 *   git reset --hard HEAD~1
 *   echo 'done'
 * A lone apostrophe with no later quote hides nothing (the first RED run showed it), so each HD row ends with a closing quote line.
 * Every heredoc form must ask (HD), and a heredoc that only holds prose must stay allowed (HP).
 */
import { describe, expect, it } from 'vitest';
import { classifyDestructive } from '../shared/destructive-classifier.js';
import { blankDocHeredocBody } from '../shared/doc-heredoc.js';

const asks = (command: string, tool = 'Bash'): boolean => classifyDestructive(command, 0, tool) !== null;
const join = (...words: string[]): string => words.join(' ');

const GIT_ROW = join('git', 'reset', '--hard', 'HEAD~1');
const RM_ROW = join('rm', '-rf', 'build');
const TAIL = "echo 'done'";

describe('HD: a destructive command after a heredoc whose body holds an apostrophe', () => {
  it('HD1: cat with a quoted tag', () => {
    expect(asks(`cat <<'EOF'\nit's here\nEOF\n${GIT_ROW}\n${TAIL}`)).toBe(true);
  });
  it('HD2: cat to a .md file (the doc heredoc rejects a trailing command)', () => {
    expect(asks(`cat > notes.md <<'EOF'\nit's here\nEOF\n${GIT_ROW}\n${TAIL}`)).toBe(true);
  });
  it('HD3: bash with a bare tag', () => {
    expect(asks(`bash <<EOF\nit's here\nEOF\n${GIT_ROW}\n${TAIL}`)).toBe(true);
  });
  it('HD4: <<- with tabs', () => {
    expect(asks(`cat <<-'EOF'\n\tit's here\n\tEOF\n${RM_ROW}\n${TAIL}`)).toBe(true);
  });
  it('HD5: tee', () => {
    expect(asks(`tee notes.md <<'EOF'\nit's here\nEOF\n${GIT_ROW}\n${TAIL}`)).toBe(true);
  });
  it('HD6: git commit -F - (the message holds an apostrophe)', () => {
    expect(asks(`git commit -F - <<'EOF'\nfix: it's done\nEOF\n${GIT_ROW}\n${TAIL}`)).toBe(true);
  });
  it('HD7: cat with a bare tag', () => {
    expect(asks(`cat <<EOF\nit's here\nEOF\n${GIT_ROW}\n${TAIL}`)).toBe(true);
  });
  it('HD8: a double quote in the body', () => {
    expect(asks(`cat <<'EOF'\nsay "hello\nEOF\n${GIT_ROW}\necho "done"`)).toBe(true);
  });
  it('HD9: a redirect after the marker', () => {
    expect(asks(`cat <<'EOF' > out.txt\nit's here\nEOF\n${RM_ROW}\n${TAIL}`)).toBe(true);
  });
  it('HD10: two heredocs on one line', () => {
    expect(asks(`cat <<'A' <<'B'\nit's here\nA\nand it's there\nB\n${GIT_ROW}\n${TAIL}`)).toBe(true);
  });
  it('HD11: a wrapper payload holds the heredoc', () => {
    expect(asks(`bash -c "cat <<'EOF'\nit's here\nEOF\n${GIT_ROW}\n${TAIL}"`)).toBe(true);
  });
  it('HD12: the apostrophe sits in the last body line and the tag line has trailing words after the row', () => {
    expect(asks(`cat <<'EOF'\nline one\nit's the end\nEOF\ncd app && ${GIT_ROW}\n${TAIL}`)).toBe(true);
  });
});

describe('HP: prose in a heredoc stays allowed', () => {
  it('HP1: an apostrophe in the body and a closing quote line after it', () => {
    expect(asks(`cat <<'EOF'\nit's here\nEOF\n${TAIL}`)).toBe(false);
    expect(asks(`cat > notes.md <<'EOF'\nit's here\nEOF\n${TAIL}`)).toBe(false);
  });
  it('HP2: a harmless command after the heredoc', () => {
    expect(asks(`cat <<'EOF'\nit's here\nEOF\nls -la\n${TAIL}`)).toBe(false);
    expect(asks(`cat > notes.md <<'EOF'\nit's here\nEOF\ngit status\n${TAIL}`)).toBe(false);
  });
  it('HP3: a destructive command named in prose inside a document heredoc stays allowed (the doc rule blanks it first)', () => {
    const doc = `cat > notes.md <<'EOF'\nit's wrong to run ${GIT_ROW} here\nEOF`;
    expect(asks(blankDocHeredocBody(doc))).toBe(false);
  });
});

// Internal review of PR 1027 (critic and aegis). Each HB row ends with a quote after the row: without it nothing is hidden.
const hidden = (before: string): string => `${before}\n${GIT_ROW}\n${TAIL}`;

describe('HB: shapes the first fix left open', () => {
  it.each([
    ['a digit tag', "cat <<1\nit's here\n1"],
    ['a bang tag', "cat <<!\nit's here\n!"],
    ['a dotted tag', "cat <<.X\nit's here\n.X"],
    ['a hyphen tag', "cat <<END-OF\nEND\nit's here\nEND-OF"],
    ['a part-quoted tag', "cat <<E'O'F\nit's here\nEOF"],
    ['a quote in a comment line', "# say \"hi\ncat <<'EOF'\nit's here\nEOF"],
    ['a line continuation inside double quotes', "echo \"a\\\nb\"\ncat <<'EOF'\nit's here\nEOF"],
    ['a line continuation in a bare-tag body', "cat <<EOF\nx\\\nEOF\nit's here\nEOF"],
    ['a heredoc inside a quoted substitution', "x=\"$(cat <<'EOF'\nit's \"x\nEOF\n)\""],
  ])('HB: %s', (_name, before) => {
    expect(asks(hidden(before))).toBe(true);
  });
  it.each([
    ['single quotes', "cat <<''"],
    ['double quotes', 'cat <<""'],
    ['tabs', "cat <<-''"],
  ])('HB: an empty quoted tag, %s: a blank line ends the body', (_name, opener) => {
    expect(asks(hidden(`${opener}\nit's here\n`))).toBe(true);
  });
  it('HB: an empty quoted tag with a harmless command stays allowed', () => {
    expect(asks(`cat <<''\nit's here\n\nls\n${TAIL}`)).toBe(false);
  });
  it('HB: a wrapper payload after a heredoc is still read', () => {
    expect(asks(`cat <<'EOF'\nit's here\nEOF\nbash -c '${GIT_ROW}'\n${TAIL}`)).toBe(true);
  });
});

describe('HQ: quoted words in a heredoc body stay quoted', () => {
  it('HQ1: a quoted command in a commit message does not ask', () => {
    expect(asks(`git commit -F - <<'EOF'\nfix: stop "${RM_ROW}" in CI\nEOF`)).toBe(false);
  });
  it('HQ2: an apostrophe on one line and a quoted command on another', () => {
    expect(asks(`git commit -F - <<'EOF'\nit's a fix\nstop "${RM_ROW}" in CI\nEOF`)).toBe(false);
  });
  it('HQ3: a body ends at its tag, so a later quoted string stays quoted', () => {
    // An even number of apostrophes: with one, the raw reading already exposes the later string (on main too).
    expect(asks(`cat <<-'EOF'\n\tit's Dave's\n\tEOF\necho '${RM_ROW}'`)).toBe(false);
    expect(asks(`cat <<'A' <<'B'\nit's\nA\nit's\nB\necho '${RM_ROW}'`)).toBe(false);
  });
});

// Heredocs nested in substitutions, ten wide and three deep: the payload readings multiply with each extra reading.
function nestedHeredocs(): string {
  let level = "$(cat <<'E' >/dev/null\nit's\nE\n# it's\necho \"q\" 'r')";
  for (let d = 0; d < 3; d += 1) level = `$(echo ${Array.from({ length: 10 }, () => level).join(' ')} <<'E'\nit's it's\nE\n)`;
  return `echo ${level}\n# it's a note\n${GIT_ROW}\n${TAIL}`;
}
const timed = (command: string): { ms: number; ask: boolean } => {
  const start = performance.now();
  const ask = asks(command);
  return { ms: performance.now() - start, ask };
};

describe('HS: speed. A hook that runs past its time limit asks nothing', () => {
  it('HS1: 54 KB of nested heredocs asks, fast', () => {
    const command = nestedHeredocs();
    expect(command.length).toBeGreaterThan(50_000);
    const got = timed(command);
    expect(got.ask).toBe(true);
    expect(got.ms).toBeLessThan(4000); // 1 s under the 5 s hook limit; the full suite runs this beside other files (2.6 s seen)
  });
  it('HS2: 20000 chars of openers on one line', () => {
    expect(timed(`echo ${'<<A '.repeat(5000)}\n${TAIL}`).ms).toBeLessThan(500);
  });
  it('HS3: over the size bar, a hidden row after a heredoc still asks', () => {
    const got = timed(`cat <<'EOF'\nit's here\n${'plain words here\n'.repeat(2000)}EOF\n${GIT_ROW}\n${TAIL}`);
    expect(got.ask).toBe(true);
    expect(got.ms).toBeLessThan(500);
  });
  it('HS4: over the size bar, a heredoc with no guarded verb stays allowed', () => {
    expect(asks(`cat <<'EOF'\n${'plain words here\n'.repeat(2000)}EOF\nls`)).toBe(false);
  });
});

describe('HC: controls that ask on main already', () => {
  it('HC1: the row alone', () => {
    expect(asks(GIT_ROW)).toBe(true);
  });
  it('HC2: the row inside a bash heredoc body (the body runs)', () => {
    expect(asks(`bash <<'EOF'\n${GIT_ROW}\nEOF`)).toBe(true);
  });
  it('HC3: the row after a heredoc with no apostrophe', () => {
    expect(asks(`cat <<'EOF'\nhello\nEOF\n${GIT_ROW}\n${TAIL}`)).toBe(true);
  });
});
