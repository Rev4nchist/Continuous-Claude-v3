/**
 * Card guard-split-word. Three holes left by card guard-comment-quote, found by its CLI review and its probes
 * (.claudedocs/e2e-guard-split-word/probe-*.txt):
 *   - SW: a word split by a backslash and a newline in Bash is joined with a space, so the guard never sees it whole
 *   - CP: a comment quote that pairs with a LATER quote hides the git and delete rows (the backstop covers only
 *         the segment rows)
 *   - SB: a padded 25 KB line before a call takes longer than the 5 s hook timeout
 * PowerShell: a backtick before a newline is whitespace there (`Write-Output fab`<newline>ric` prints two words),
 * so a split word is two words and must NOT ask. That row stays a control.
 */
import { describe, expect, it } from 'vitest';
import { classifyDestructive } from '../shared/destructive-classifier.js';

const asks = (command: string, tool = 'Bash'): boolean => classifyDestructive(command, 0, tool) !== null;
const join = (...words: string[]): string => words.join(' ');

const FABRIC = join('capacity', 'suspend', '--name', 'c');
const GIT_ROW = join('git', 'reset', '--hard', 'HEAD~1');
const RM_ROW = join('rm', '-rf', 'build');
const wrap = (row: string): string => `cd app # it's\n${row}\necho 'done'`;

describe('SW: a word split by a line continuation', () => {
  it('SW1: Bash backslash-newline inside a word is joined with nothing', () => {
    for (const c of [`az fab\\\nric ${FABRIC}`, `# it's\naz fab\\\nric ${FABRIC}`, `a\\\nz fabric ${FABRIC}`]) {
      expect(asks(c), c).toBe(true);
    }
  });
  it('SW2: a continuation between words still asks (the old behavior stays)', () => {
    expect(asks(`az fabric ${FABRIC.replace(' --name', ' \\\n  --name')}`)).toBe(true);
    expect(asks(`# it's\naz fabric capacity \\\n  suspend --name c`)).toBe(true);
  });
  it('SW3: PowerShell backtick-newline is whitespace, so the split word is two words and stays allowed', () => {
    expect(asks(`az fab\`\nric ${FABRIC}`, 'PowerShell')).toBe(false);
  });
  it('SW4: a split word that is not a Fabric call stays allowed', () => {
    expect(asks('ls pre\\\nfab stop .capacities-notes')).toBe(false);
  });
});

describe('CP: a comment quote paired with a later quote', () => {
  it('CP1: the git and delete rows ask after a closed pair', () => {
    expect(asks(wrap(GIT_ROW)), 'git reset --hard').toBe(true);
    expect(asks(wrap(RM_ROW)), 'recursive delete').toBe(true);
  });
  it('CP2: the same rows ask in PowerShell', () => {
    expect(asks(`ls # it's\nRemove-Item build -Recurse\nWrite-Output 'done'`, 'PowerShell')).toBe(true);
  });
  it('CP3: the controls hold: the row alone and an open quote still ask, a plain comment does not', () => {
    expect(asks(GIT_ROW)).toBe(true);
    expect(asks(`cd app # it's\n${GIT_ROW}`)).toBe(true);
    expect(asks("cd app # it's the app\nls -la\necho 'done'")).toBe(false);
  });
  it('CP4: a hash inside a word is not a comment, so the row after it is read as before', () => {
    expect(asks(`echo a#b 'x'\n${GIT_ROW}`)).toBe(true);
  });
});

describe('SB: the cost of a long padded line', () => {
  const pad = (n: number): string => `# capacity "a" 'b' \\c \`d\` ) } ; >o curl -X DELETE ${'management.azure.com/'.repeat(n)}`;
  const eas = `bash <<'EOF'\necho it's\n${join('eas', 'build', '--platform', 'ios')}\nEOF`;
  it('SB1: a 25 KB padded line before a call answers well inside the 5 s hook timeout', () => {
    const command = `${pad(1200)}\n${eas}`;
    let best = Infinity;
    for (let i = 0; i < 3 && best >= 1000; i += 1) {
      const start = performance.now();
      const verdict = classifyDestructive(command, 0, 'Bash');
      best = Math.min(best, performance.now() - start);
      expect(verdict).not.toBeNull();
    }
    expect(best).toBeLessThan(1000);
  });
  it('SB2: a pad that holds the literal "capacities" (the cheap skip does not apply) also answers inside the hook timeout', () => {
    // Holds the literal 'capacities' and a DELETE verb, but never a resource name, so no row matches early.
    const command = `# it's\ncurl -X DELETE ${'management.azure.com/capacities'.repeat(1000)}\n${eas}`;
    let best = Infinity;
    for (let i = 0; i < 3 && best >= 1000; i += 1) {
      const start = performance.now();
      const verdict = classifyDestructive(command, 0, 'Bash');
      best = Math.min(best, performance.now() - start);
      expect(verdict).not.toBeNull();
    }
    expect(best).toBeLessThan(1000);
  });
});
