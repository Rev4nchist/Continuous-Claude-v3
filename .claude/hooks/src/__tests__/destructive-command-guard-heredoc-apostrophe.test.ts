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
