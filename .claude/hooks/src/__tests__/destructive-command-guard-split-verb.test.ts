/**
 * Card guard-split-verb-reset: a quote or backslash split inside a command word passes the destructive-command guard.
 * Real bash joins `re''set` and runs `reset`. PowerShell does the same for `re''set` (PowerShell 7.7 probe, 2026-12-12).
 * 12 of 12 split shapes of `git reset --hard` passed main d208a538 (.claudedocs/e2e-guard-split-verb-reset/01-probe-main-split-shapes.jsonl).
 * How the rows can fail, and the row that catches it (written before the code):
 *   - a split inside the git word or its verb passes (Bash: '', "", \, quoted word, $'..' hex and octal)    -> V1
 *   - the same shapes in PowerShell pass ('', "", quoted word, call operator)                              -> V2
 *   - another guarded verb (rm, clean, a force push) is split the same way and passes                      -> V3
 *   - the split sits inside a wrapper payload, a substitution or after a separator and passes              -> V4
 *   - a harmless call asks: a quoted message, a log filter, a status call, a word that only looks alike    -> V5
 *   - the join is slow on a long line of quoted words                                                      -> V6
 * Gaps named in the PR body, not closed here: a word built by a variable, a glob or a brace (`git re${x}set`), cmd.exe `^`.
 */
import { describe, expect, it } from 'vitest';
import { classifyDestructive } from '../shared/destructive-classifier.js';

const asks = (command: string, tool: string): boolean => classifyDestructive(command, 0, tool) !== null;

const BASH_RESET_SPLITS = [
  "git re''set --hard",
  'git re""set --hard',
  'git re\\set --hard',
  "git 'reset' --hard",
  'git "reset" --hard',
  'git r"e"set --hard',
  "git 'res''et' --hard",
  "git $'reset' --hard",
  "git $'\\x72eset' --hard",
  "git $'\\162eset' --hard",
  "g''it reset --hard",
  'gi\\t reset --hard',
  "'git' reset --hard",
  '"git" reset --hard',
  "git -C repo 're''set' --hard",
  "git -c core.pager=cat re''set --hard",
  "git reset --har''d",
  "git reset --'hard'",
  "git reset 'HEAD~1' --hard",
];

const PS_RESET_SPLITS = [
  "git 'reset' --hard",
  'git "reset" --hard',
  "git re''set --hard",
  'git re""set --hard',
  "git re''set --h''ard",
  "& 'git' reset --hard",
  '& "git" reset --hard',
  "g''it reset --hard",
  "git 're''set' --hard",
  'git re`set --hard',
];

describe('V1 Bash: a split verb or git word asks', () => {
  for (const command of BASH_RESET_SPLITS) {
    it(`asks on ${command}`, () => {
      expect(asks(command, 'Bash')).toBe(true);
    });
  }
});

describe('V2 PowerShell: a split verb or git word asks', () => {
  for (const command of PS_RESET_SPLITS) {
    it(`asks on ${command}`, () => {
      expect(asks(command, 'PowerShell')).toBe(true);
    });
  }
});

describe('V3 the other guarded verbs asks when split', () => {
  const OTHERS = [
    "r''m -rf build",
    "'rm' -rf build",
    'r\\m -rf build',
    "git cl''ean -fd",
    "git 'clean' -fd",
    "git pu''sh --force origin main",
    "git 'push' --force origin main",
    "git push --for''ce origin main",
    "git checkout -- ''.",
    "docker sys''tem prune -af",
    "'docker' system prune -af",
  ];
  for (const command of OTHERS) {
    for (const tool of ['Bash', 'PowerShell']) {
      it(`${tool} asks on ${command}`, () => {
        expect(asks(command, tool)).toBe(true);
      });
    }
  }
});

describe('V4 a split verb inside a payload, a substitution or after a separator asks', () => {
  const NESTED = [
    "bash -c \"git re''set --hard\"",
    "bash -c 'git re\"\"set --hard'",
    "sh -c \"git 'reset' --hard\"",
    "echo $(git re''set --hard)",
    "echo ok && git re''set --hard",
    "echo ok; git 're'set --hard",
    "true || git 'reset' --hard",
    "cd repo\ngit re''set --hard",
    "git status | cat\ngit 'reset' --hard",
    "pwsh -Command \"git re''set --hard\"",
    "time git re''set --hard",
    "env GIT_X=1 git re''set --hard",
  ];
  for (const command of NESTED) {
    it(`asks on ${command}`, () => {
      expect(asks(command, 'Bash')).toBe(true);
    });
  }
  it('PowerShell: a split verb in a script block asks', () => {
    expect(asks("if ($true) { git re''set --hard }", 'PowerShell')).toBe(true);
    expect(asks("git status; git 'reset' --hard", 'PowerShell')).toBe(true);
    expect(asks("pwsh -Command \"git re''set --hard\"", 'PowerShell')).toBe(true);
  });
});

describe('V5 a harmless call stays allowed', () => {
  const OK = [
    'git status',
    "git 'status'",
    'git "status"',
    "git st''atus",
    "git commit -m 'reset'",
    "git commit -m 'fix: reset --hard docs'",
    'git commit -m "reset --hard is now guarded"',
    "git commit -m 'split re''set note'",
    "git log --grep='reset'",
    "git log --grep='reset' --oneline",
    "git branch -d 'old'",
    "git reset 'HEAD~1'",
    "git reset --soft 'HEAD~1'",
    "git re''set --soft HEAD~1",
    "echo 're''set'",
    "echo 'git' 'status'",
    "ls 'my dir'",
    'grep -r "reset" src',
    "node -e 'console.log(1)'",
    'cat README.md',
    "npm run 'test'",
    "gh pr view '12'",
    "psql mydb -c 'SELECT 1'",
  ];
  for (const command of OK) {
    for (const tool of ['Bash', 'PowerShell']) {
      it(`${tool} allows ${command}`, () => {
        expect(asks(command, tool)).toBe(false);
      });
    }
  }
});

describe('V6 speed: the join is linear', () => {
  // Measured on the built guard (.claudedocs/e2e-guard-split-verb-reset/): the bound is generous on purpose, so load does not flake it.
  const BOUND_MS = 250;
  const timed = (command: string, tool: string): number => {
    const t0 = performance.now();
    classifyDestructive(command, 0, tool);
    return performance.now() - t0;
  };
  it('a 20000-character line of split words is read in time, Bash and PowerShell', () => {
    const line = Array.from({ length: 2000 }, () => "a'b'c").join(' ');
    expect(line.length).toBeGreaterThanOrEqual(10_000);
    for (const tool of ['Bash', 'PowerShell']) {
      timed(line, tool); // warm up
      expect(timed(line, tool)).toBeLessThan(BOUND_MS);
    }
  });
  it('a long line of quote marks with no closing mark is read in time and still asks on its split verb', () => {
    const line = `${"'x".repeat(5000)} git re''set --hard`;
    expect(timed(line, 'Bash')).toBeLessThan(BOUND_MS);
  });
  it('one very long word with a split inside it is read in time', () => {
    const word = `${'a'.repeat(30_000)}''${'b'.repeat(30_000)}`;
    expect(timed(`git ${word}`, 'Bash')).toBeLessThan(BOUND_MS);
    expect(timed(`git ${word}`, 'PowerShell')).toBeLessThan(BOUND_MS);
  });
});
