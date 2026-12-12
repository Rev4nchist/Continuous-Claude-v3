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
 *   - a state that hides a quote (comment, heredoc, case, ANSI-C string) hides the split verb              -> V7
 *   - a word built at run time passes (named gaps, flip the row when a card closes one)                    -> V8
 *   - a second shell pass (eval, a pipe to bash, source) reads the word again                              -> V9
 *   - round 2 of the review: $( ) nesting, the quote-backslash-quote idiom, here-string headers, PowerShell escapes -> V10
 * Gaps named in the PR body, not closed here: a word built by a variable, a glob or a brace (`git re${x}set`), cmd.exe `^`.
 */
import { describe, expect, it } from 'vitest';
import { classifyDestructive } from '../shared/destructive-classifier.js';
import { cpuBest, cpuTimed } from './helpers/cpu-time.js';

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
  "git $'\\562eset' --hard", // bash keeps the low byte of \NNN: \562 is r
  "git $'reset\\0zz' --hard", // bash ends a $'..' string at a NUL
  "git $'reset\\x00' --hard",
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
  'git re`set --hard', // a regression guard: this asked on main already (see 03-red.txt)
  // PowerShell ends a word that starts with a quoted piece at that piece: 'reset'--hard is the two words reset and --hard
  "git 'reset'--hard",
  'git "reset"--hard',
  // PowerShell reads the curly quotes as quote marks (pwsh 7.7 passes ["reset","--hard"] for each)
  'git re‘’set --hard',
  'git “reset” --hard',
  'g‘’it reset --hard',
  // a backtick before a dash keeps the dash: git reset `--hard runs --hard
  'git reset `--hard',
  'git reset -`-hard',
  'git clean `-fdx',
  // a here-string used as an argument is the word inside it
  "git @'\nreset\n'@ --hard",
  'git @"\nreset\n"@ --hard',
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
  const BOTH = [
    "r''m -rf build",
    "git cl''ean -fd",
    "git 'clean' -fd",
    "git pu''sh --force origin main",
    "git 'push' --force origin main",
    "git push --for''ce origin main",
    "git checkout -- ''.",
    "docker sys''tem prune -af",
  ];
  // A bare quoted word starts a PowerShell statement as a string, not a command: `'rm' -rf build` is a parse error there, `& 'rm' ...` runs.
  const BASH_ONLY = ["'rm' -rf build", "'docker' system prune -af"];
  const PS_ONLY = ["& 'rm' -rf build", "& 'docker' system prune -af"];
  for (const command of [...BOTH, ...BASH_ONLY]) {
    it(`Bash asks on ${command}`, () => {
      expect(asks(command, 'Bash')).toBe(true);
    });
  }
  for (const command of [...BOTH, ...PS_ONLY]) {
    it(`PowerShell asks on ${command}`, () => {
      expect(asks(command, 'PowerShell')).toBe(true);
    });
  }
});

describe('V3b Bash only: a backslash split asks (in PowerShell a backslash is a path character, not an escape)', () => {
  for (const command of ['r\\m -rf build', 'git cl\\ean -fd', 'git pu\\sh --force origin main']) {
    it(`Bash asks on ${command}`, () => {
      expect(asks(command, 'Bash')).toBe(true);
    });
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

describe('V7 a state that hides a quote does not hide the split verb', () => {
  const HIDING = [
    "echo ok # don't\ngit re''set --hard", // a comment with an apostrophe
    "echo ok # say \"hi\ngit re''set --hard", // a comment with a lone double quote
    "cat <<'EOF'\nit's\nEOF\ngit re''set --hard", // a heredoc body with an apostrophe
    "case x in x) git re''set --hard;; esac",
    "echo $'it\\'s'\ngit re''set --hard", // an ANSI-C string with an escaped quote
    "sh -c 'git '\"'\"'reset'\"'\"' --hard'", // the quote-close-quote idiom inside a wrapper payload
    "xargs -I{} git 're''set' {} --hard",
    "find . -exec git 'reset' --hard \\;",
    "eval 'git re\"\"set --hard'",
    "git re''set --hard # 'x",
    "git re''set --hard 'unclosed",
    "git re\\\nset --hard", // a continuation inside the word
    "git 're'\\\n'set' --hard",
    "git re$''set --hard",
  ];
  for (const command of HIDING) {
    it(`Bash asks on ${JSON.stringify(command)}`, () => {
      expect(asks(command, 'Bash')).toBe(true);
    });
  }
  it('PowerShell: a backtick inside a quoted word, and a quoted call, ask', () => {
    expect(asks('git "re`set" --hard', 'PowerShell')).toBe(true);
    expect(asks("& git 'reset' '--hard'", 'PowerShell')).toBe(true);
  });
});

describe('V9 a second shell pass reads the word again (eval, a pipe to a shell, source)', () => {
  // The first pass leaves a backslash or a quote inside the word, and the shell that eval starts joins it again. Real Git Bash:
  // `eval echo re\\set`, `eval echo re\'\'set` and `eval echo \'reset\'` each print reset.
  const SECOND_PASS = [
    'eval git re\\\\set --hard',
    "eval git \\'reset\\' --hard",
    "eval git re\\'\\'set --hard",
    "bash -c 'eval git re\\\\set --hard'",
    'echo git re\\\\set --hard | bash',
    'source <(echo git re\\\\set --hard)',
  ];
  for (const command of SECOND_PASS) {
    it(`Bash asks on ${command}`, () => {
      expect(asks(command, 'Bash')).toBe(true);
    });
  }
});

describe('V10 round 2 of the review: nesting, the quote-backslash-quote idiom, here-string headers, PowerShell escapes', () => {
  const BASH = [
    "echo \"$(echo \"it's\")\"; git re''set --hard", // a $( ) inside "..." holds its own quotes: the apostrophe must not pair with the split
    "bash -c 'git '\\''reset'\\'' --hard'", // the quote-backslash-quote idiom builds the payload git 'reset' --hard
    "eval 'git '\\''reset'\\'' --hard'",
    "sh -c 'cd /tmp; git '\\''reset'\\'' --hard'",
    "bash -c 'git $'\\''reset'\\'' --hard'",
    "bash -c 'git '\\''clean'\\'' -fdx'",
  ];
  for (const command of BASH) {
    it(`Bash asks on ${JSON.stringify(command)}`, () => {
      expect(asks(command, 'Bash')).toBe(true);
    });
  }
  const PS = [
    "$x=@'\nit's\n'@\ngit re''set --hard", // an apostrophe in an assigned here-string must not pair with the split
    "git @'   \nreset\n'@ --hard", // blanks, a tab or CR LF after the opener (pwsh 7.7 passes ["reset","--hard"])
    "git @'\t\nreset\n'@ --hard",
    'git @"  \nreset\n"@ --hard',
    "git @'\r\nreset\r\n'@ --hard",
    "& git @'  \nreset\n'@ --hard",
    'git "`u{72}eset" --hard', // backtick-u{72} is r in a PowerShell string
    'git re"`u{73}"et --hard',
    'git reset "--ha`u{72}d"',
    'rm.exe `--recursive --force x', // asked on main through the old backtick reading: the card must keep it
    'rm.exe -`-recursive --force x',
  ];
  for (const command of PS) {
    it(`PowerShell asks on ${JSON.stringify(command)}`, () => {
      expect(asks(command, 'PowerShell')).toBe(true);
    });
  }
});

describe('V11 round 3 of the review: PowerShell escape inside $( ), an escaped byte in $\'..\', a here-string after : or ,', () => {
  const PS = [
    'Write-Host "$(Test-Path "C:\\")"; git re\'\'set --hard', // the backslash is a path character in PowerShell: the inner string is closed, the verb is not hidden
    'Write-Host "$(Get-Date)"; git re\'\'set --hard',
    "Write-Output -InputObject:@'\nit's\n'@\ngit re''set --hard", // a here-string after a colon or a comma
    "Write-Output a,@'\nit's\n'@\ngit re''set --hard",
  ];
  for (const command of PS) {
    it(`PowerShell asks on ${JSON.stringify(command)}`, () => {
      expect(asks(command, 'PowerShell')).toBe(true);
    });
  }
  for (const command of ["echo git $'re\\x5cset' --hard | bash", "echo git $'re\\x27\\x27set' --hard | bash"]) {
    it(`Bash asks on ${JSON.stringify(command)}`, () => {
      expect(asks(command, 'Bash')).toBe(true); // the first pass leaves a backslash or quotes in the word, the second pass joins them
    });
  }
  it('a backslash in a wrapper payload stays allowed when no verb is in it (the extra payload only adds)', () => {
    for (const command of ['bash -c echo C:\\x', 'bash -c "echo C:\\x"', "git commit -m 'it'\\''s fine'", "bash -c 'echo '\\''hello world'\\'''"]) {
      expect(asks(command, 'Bash')).toBe(false);
    }
  });
});

describe('V12 round 3 of the review: a quote that the scan misreads must not stop the join for the rest of the line', () => {
  // Real bash runs the tail of each (aegis, round 3): a comment, a $'..' string or a backtick pair inside "$( )" moves the real end of the string.
  const MISREAD = [
    'echo "$(echo #)"\n)"; git \'re\'set --hard',
    'echo "$(echo $\'\\\'\')"; git \'re\'set --hard',
    'echo "$(echo `echo a)b`)"; git \'re\'set --hard',
  ];
  for (const command of MISREAD) {
    it(`Bash asks on ${JSON.stringify(command)}`, () => {
      expect(asks(command, 'Bash')).toBe(true);
    });
  }
  it('a comment inside $( ) in a commit message stays allowed', () => {
    expect(asks('git commit -m "fix: $(echo # note)" --amend', 'Bash')).toBe(false);
  });
  it('an open quote is read once more after the quote mark (the verb after it asks), whatever the shell would do with the open string', () => {
    expect(asks('echo "unclosed; git re\'\'set --hard', 'Bash')).toBe(true);
  });
});

describe('V8 named gaps: a word built at run time still passes (flip these rows when a card closes one)', () => {
  const GAPS: Array<[string, string]> = [
    ['Bash', 'git re${x}set --hard'], // a variable that is empty
    ['Bash', 'git re{set,} --hard'], // a brace list
    ['Bash', 'git re*et --hard'], // a glob
    ['Bash', 'a=git; $a reset --hard'], // a variable holds the command word
    ['PowerShell', "git @('reset','--hard')"], // an array splat
    ['PowerShell', "git ('re' + 'set') --hard"], // a joined string
    ['PowerShell', "$v='re'; git ${v}set --hard"], // a variable inside the word
    ['PowerShell', "iex 'git reset --hard'"], // older gap: no split needed, iex payload text is not read
    ['Bash', 'git.exe reset --hard'], // older gap, no split: the git rows need the literal word git, not git.exe (own card)
    ['PowerShell', 'git.exe reset --hard'],
  ];
  for (const [tool, command] of GAPS) {
    it(`[GAP] ${tool} allows ${command}`, () => {
      expect(asks(command, tool)).toBe(false);
    });
  }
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
    "git commit -m 'reset' --amend",
    "git commit -F - <<'EOF'\nfix: the reset note\nEOF",
    "cat > a.txt <<'EOF'\nhello 'world'\nEOF",
    "git commit -m 'it'\\''s a reset --hard note'",
    'git commit -m "don\'t reset --hard"',
    "git commit -m 'it''s a reset --hard note'",
    "Write-Host 're''set'",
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
  // Measured on the card source (.claudedocs/e2e-guard-split-verb-reset/05-speed-source.txt, 13 shapes x 2 shells): the slowest row took 24 ms
  // wall time and the join alone 3.2 ms, on a 60000-character word. The bound is ten times that, so load does not flake it and a quadratic
  // join (seconds on these lines) still fails. CPU time with the minimum of 3 samples, as the suite's helper asks for a tight row.
  const BOUND_MS = 250;
  const timed = (command: string, tool: string): number => cpuBest(() => cpuTimed(() => classifyDestructive(command, 0, tool)).ms);
  it('a 12000-character line of split words is read in time, Bash and PowerShell', () => {
    const line = Array.from({ length: 2000 }, () => "a'b'c").join(' ');
    expect(line.length).toBeGreaterThanOrEqual(10_000);
    for (const tool of ['Bash', 'PowerShell']) {
      expect(timed(line, tool)).toBeLessThan(BOUND_MS);
    }
  });
  it('a long line with an odd number of quote marks (one stays open) is read in time', () => {
    const line = `${"'x".repeat(5001)} git re''set --hard`;
    expect(timed(line, 'Bash')).toBeLessThan(BOUND_MS);
    expect(timed(line, 'PowerShell')).toBeLessThan(BOUND_MS);
  });
  // A shape that asks ends at its first hit. The cost shows only when nothing asks and every reading runs, so this row has no verb.
  // Measured (13-speed-nested.txt, 4602 characters): main 1 to 3 ms; the card without the payload memo 10 to 48 ms; the card 3 to 28 ms
  // (PowerShell reads each text in more ways than Bash). The bound guards against a quadratic or exponential read, it does not prove the memo.
  it('a payload nested four levels deep, with split words at every level, is read in time and allowed', () => {
    const quote = (s: string): string => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
    const pad = Array.from({ length: 150 }, () => "a'b'c").join(' ');
    let command = `echo ${pad}; git status`;
    for (let level = 0; level < 4; level += 1) command = `bash -c ${quote(command)}; echo ${pad}`;
    expect(command.length).toBeLessThan(10_000); // under the deadline wrapper: only the code is measured
    for (const tool of ['Bash', 'PowerShell']) {
      expect(asks(command, tool)).toBe(false);
      expect(timed(command, tool)).toBeLessThan(BOUND_MS);
    }
  });
  it('the same nesting with a split verb asks, and a repeated call gives the same answer (the payload memo is per call)', () => {
    const quote = (s: string): string => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
    let verb = "git re''set --hard";
    for (let level = 0; level < 3; level += 1) verb = `bash -c ${quote(verb)}`;
    expect(asks(verb, 'Bash')).toBe(true);
    expect(asks('bash -c "git status"', 'Bash')).toBe(false);
    expect(asks(verb, 'Bash')).toBe(true);
  });
  it('a line of 4000 here-string openers and 3000 nested $( ) opens is read in time (no rescan of the rest of the text per word)', () => {
    const openers = Array.from({ length: 4000 }, () => "@'a'").join(' ');
    const nesting = `"${'$('.repeat(3000)}`;
    for (const tool of ['Bash', 'PowerShell']) {
      expect(timed(openers, tool)).toBeLessThan(BOUND_MS);
      expect(timed(nesting, tool)).toBeLessThan(BOUND_MS);
    }
  });
  it('a text made of open quotes is read in time (each open quote costs one scan to the end, capped)', () => {
    const doubles = '"'.repeat(9000);
    const singles = `${"'".repeat(1)}${'"$( '.repeat(2000)}`;
    const mixed = "\"$(echo '".repeat(1500);
    for (const tool of ['Bash', 'PowerShell']) {
      for (const text of [doubles, singles, mixed]) expect(timed(text, tool)).toBeLessThan(BOUND_MS);
    }
  });
  it('one very long word with a split inside it is read in time', () => {
    const word = `${'a'.repeat(30_000)}''${'b'.repeat(30_000)}`;
    expect(timed(`git ${word}`, 'Bash')).toBeLessThan(BOUND_MS);
    expect(timed(`git ${word}`, 'PowerShell')).toBeLessThan(BOUND_MS);
  });
});
