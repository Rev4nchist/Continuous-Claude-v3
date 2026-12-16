/**
 * Card stamp-check-in-decision-gate, RED rows (tests only; design note v3 .claudedocs/e2e-stamp-check-in-decision-gate/02-design-note-v3.md).
 * The strict create reader `readCreates(command, tool)` in shared/create-reader.ts is imported by BOTH hooks. It does not exist yet: every row here fails.
 *
 * Contract (design note v3):
 *   readCreates returns one entry per `gh pr create`, `gh pr new` or `gh api .../pulls -X POST` it finds; a command with no create gives [].
 *   A read entry is { verdict: 'read', head, owner, repo, base, draft, bodyPath, bodySource, shell }. An unread entry is { verdict: 'unread', field, cause }.
 *   head is the branch name, or null when the command names none (the caller then uses the checkout branch). owner is '' when none. repo is '' when none.
 *   field is command, shell, repo, head or body (the first that is unread, in that order). cause is one plain sentence.
 *
 * Failure list, one row each (no silent skip: every command has an expected outcome in both shells):
 *   RC1 the 36 commands of the PR 1126 corpus and RC1x the extra spellings of the aegis and critic reviews, both shells.
 *   RC2 owner-qualified heads (T4).   RC3 body sources (T5).   RC4 cmd.exe under Desktop Commander (T5, counsel 0834 T1).
 *   RC5 chained creates and mixed entries (counsel 0834 T2).   RC6 the repo.   RC7 the fields base, draft, bodySource and shell.
 *   RC8 an unread entry always carries a field and a one-sentence cause, and a read entry never does.
 */
import { describe, expect, it } from 'vitest';
import { readCreates, type CreateEntry } from '../shared/create-reader.js';
import { API, B, BF, BODY, CORPUS, DC, EXTRA, REPO, U, type Want } from './helpers/create-corpus.js';

function one(tool: string, command: string): CreateEntry {
  const entries = readCreates(command, tool);
  expect(entries, `${tool}: ${command}`).toHaveLength(1);
  return entries[0] as CreateEntry;
}

function check(tool: string, command: string, want: Want): void {
  const e = one(tool, command);
  expect(e.verdict, `${tool}: ${command}`).toBe(want.verdict);
  if (want.verdict === 'read' && e.verdict === 'read') expect(e.head, `${tool}: ${command}`).toBe(want.head);
  if (want.verdict === 'unread' && e.verdict === 'unread') expect(e.field, `${tool}: ${command}`).toBe(want.field);
}

describe('RC1: the 36 commands of the PR 1126 corpus, both shells, no silent skip', () => {
  it('RC1a: the corpus holds 36 commands', () => {
    // Breaks when: a command is dropped from the list (a skipped row would hide a spelling).
    expect(CORPUS).toHaveLength(36);
  });
  for (const [i, [command, bash, pwsh]] of CORPUS.entries()) {
    it(`RC1 #${i + 1} Bash: ${command.slice(0, 70)}`, () => {
      // Breaks when: the reader names a different head, or reads what the shell would read as another value (a bypass of the stamp).
      check('Bash', command, bash);
    });
    it(`RC1 #${i + 1} PowerShell: ${command.slice(0, 70)}`, () => {
      // Breaks when: the PowerShell reading of a quote, a glued token or an env prefix is taken from the bash rules.
      check('PowerShell', command, pwsh);
    });
  }
});

describe('RC1x: the extra spellings of the aegis and critic reviews (live gaps on built main and rules of design v3)', () => {
  it('RC1xa: the extra list holds at least 40 commands', () => {
    // Breaks when: a spelling is dropped from the list.
    expect(EXTRA.length).toBeGreaterThanOrEqual(40);
  });
  for (const [i, [command, bash, pwsh]] of EXTRA.entries()) {
    it(`RC1x #${i + 1} Bash: ${command.slice(0, 70)}`, () => {
      // Breaks when: the reader misses one of the gaps found by the reviews (gh pr new, --field=head=, owner main, graphql, alias, shadowing, a / body path).
      check('Bash', command, bash);
    });
    it(`RC1x #${i + 1} PowerShell: ${command.slice(0, 70)}`, () => {
      // Breaks when: PowerShell word splitting (a quote glued to a flag, a dot in a glued value) or a PowerShell shadowing form is read as bash would.
      check('PowerShell', command, pwsh);
    });
  }
});

describe('RC2: owner-qualified heads (T4)', () => {
  it('RC2a: the fork owner reads, with the owner and the branch', () => {
    // Breaks when: the owner prefix is dropped without a trace, so a stamp of feat/x pays for parcadei:feat/x.
    const e = one('Bash', `gh pr create --draft --head Rev4nchist:feat/x ${B}`);
    expect(e.verdict).toBe('read');
    if (e.verdict === 'read') { expect(e.owner).toBe('Rev4nchist'); expect(e.head).toBe('feat/x'); }
  });
  for (const owner of ['parcadei', 'someone-else', 'Rev4nchist-fork']) {
    it(`RC2b: owner ${owner} is unread, field head, in a flag and in an api field, in both shells`, () => {
      // Breaks when: any other owner (or another case of the fork owner) is stripped and the branch is checked locally while gh opens the other owner's branch.
      for (const command of [`gh pr create --draft --head ${owner}:feat/x ${B}`, `${API} -f head=${owner}:feat/x ${BF}`]) {
        for (const tool of ['Bash', 'PowerShell']) check(tool, command, U('head'));
      }
    });
  }
});

describe('RC3: one body file, nothing else (T5, aegis 6)', () => {
  it('RC3a: --body-file and -F body=@file give the body path, and the source is a file', () => {
    // Breaks when: the body path is not part of the read, so each hook parses the body flag again.
    const a = one('Bash', `gh pr create --draft --head feat/x ${B}`);
    const b = one('Bash', `${API} -f head=feat/x ${BF}`);
    expect(a.verdict === 'read' && a.bodyPath).toBe(BODY);
    expect(b.verdict === 'read' && b.bodyPath).toBe(BODY);
    expect(a.verdict === 'read' && a.bodySource).toBe('file');
    expect(b.verdict === 'read' && b.bodySource).toBe('file');
  });
  const bad: [string, string][] = [
    ['stdin', 'gh pr create --draft --head feat/x --body-file -'],
    ['--fill', 'gh pr create --draft --head feat/x --fill'],
    ['an inline --body', 'gh pr create --draft --head feat/x --body "text"'],
    ['two body flags', `gh pr create --draft --head feat/x ${B} --body-file C:/work/other.md`],
    ['an inline --body next to --body-file', `gh pr create --draft --head feat/x --body "text -f head=feat/z" ${B}`],
    ['no body at all', 'gh pr create --draft --head feat/x'],
  ];
  it.each(bad)('RC3b: %s is unread, field body, in both shells', (_name, command) => {
    // Breaks when: a body the stamp did not check can reach the create.
    for (const tool of ['Bash', 'PowerShell']) check(tool, command, U('body'));
  });
  it('RC3c: two body flags name the two-flags cause', () => {
    // Breaks when: the cause is a fixed string that does not say what was wrong (the critic row 18 case).
    const e = one('Bash', `gh pr create --draft --head feat/x --body "t" ${B}`);
    expect(e.verdict === 'unread' && e.cause).toMatch(/two|more than one|both/i);
  });
  it('RC3d: --input hides the head and the body in a file: unread, field head', () => {
    // Breaks when: --input is listed under body only, so the head inside the file is never read.
    check('Bash', `${API} --input C:/work/payload.json`, U('head'));
  });
});

describe('RC4: Desktop Commander runs under cmd.exe (T5, counsel 0834 T1, aegis 7)', () => {
  it('RC4a: a single quote is unread, field shell, so a quoted --head cannot hide a second one', () => {
    // Breaks when: the reader takes a pwsh boolean and never asks which shell runs the text. cmd.exe does not group a single quote.
    check(DC, `gh pr create --draft ${B} --title 'x --head feat/y --title y'`, U('shell'));
  });
  for (const [name, text] of [['a caret', '^'], ['a percent variable', '%PATH%'], ['a line feed', '\n'], ['a carriage return', '\r']] as const) {
    it(`RC4b: ${name} in the text is unread, field shell`, () => {
      // Breaks when: a cmd.exe escape, expansion or line end is read as plain text (cmd cuts the command at a line end, even inside quotes: aegis probe).
      check(DC, `gh pr create --draft --head feat/x ${B} --title "a${text}b"`, U('shell'));
    });
  }
  it('RC4c: a doubled quote under cmd.exe is unread, field shell or head', () => {
    // Breaks when: a doubled quote is read as two empty strings.
    const e = one(DC, `gh pr create --draft --head "feat""x" ${B}`);
    expect(e.verdict).toBe('unread');
  });
  it('RC4d: a plain create under Desktop Commander still reads, with shell cmd', () => {
    // Breaks when: the cmd.exe rule refuses a plain create (an over-refusal).
    const e = one(DC, `gh pr create --draft --head feat/x ${B}`);
    expect(e.verdict).toBe('read');
    if (e.verdict === 'read') { expect(e.head).toBe('feat/x'); expect(e.shell).toBe('cmd'); }
  });
});

describe('RC5: chained creates and mixed entries (counsel 0834 T2)', () => {
  it('RC5a: two creates are two entries, in order, each with its own head', () => {
    // Breaks when: only the first create is read, so `gh pr create --head feat/x && gh pr new --head feat/y` checks one head.
    const entries = readCreates(`gh pr create --draft --head feat/x ${B} && gh pr new --draft -H feat/y ${B}`, 'Bash');
    expect(entries.map((e: CreateEntry) => (e.verdict === 'read' ? e.head : 'unread'))).toEqual(['feat/x', 'feat/y']);
  });
  it('RC5b: a create with no head chained to a create with a head gives two entries, the first with head null', () => {
    // Breaks when: the short alias with no head is dropped from the list.
    const entries = readCreates(`gh pr create --draft ${B} && gh pr create --draft --head feat/y ${B}`, 'Bash');
    expect(entries).toHaveLength(2);
    expect(entries[0].verdict === 'read' && entries[0].head).toBe(null);
  });
  it('RC5c: a command with no create gives no entry', () => {
    // Breaks when: gh pr list or an echo of the words is read as a create.
    expect(readCreates('gh pr list --head feat/x', 'Bash')).toEqual([]);
    expect(readCreates('echo gh pr create --head feat/x', 'Bash')).toEqual([]);
    expect(readCreates('git status', 'PowerShell')).toEqual([]);
  });
  it('RC5d: a read create chained to an unread create gives two entries and the second is unread', () => {
    // Breaks when: the unread entry is dropped, so a hook that reads only the first entry passes.
    const entries = readCreates(`gh pr create --draft --head feat/x ${B} && gh pr create --draft --head "$H" ${B}`, 'Bash');
    expect(entries).toHaveLength(2);
    expect(entries[0].verdict).toBe('read');
    expect(entries[1].verdict).toBe('unread');
  });
});

describe('RC6: the repo (counsel 0915 T3 repo-identity, aegis 3)', () => {
  it('RC6a: -R names the repo, in both shells', () => {
    // Breaks when: -R is ignored, so a foreign repo is judged as the checkout repo.
    for (const tool of ['Bash', 'PowerShell']) {
      const e = one(tool, `gh pr create --draft -R parcadei/other --head feat/x ${B}`);
      expect(e.verdict === 'read' && e.repo, tool).toBe('parcadei/other');
    }
  });
  it('RC6b: a create with no -R and no GH_REPO reads repo empty', () => {
    // Breaks when: the reader invents the CCv3 repo.
    const e = one('Bash', `gh pr create --draft --head feat/x ${B}`);
    expect(e.verdict === 'read' && e.repo).toBe('');
  });
  it('RC6c: the api path names the repo in the URL', () => {
    // Breaks when: the api URL is not read.
    const e = one('Bash', `gh api repos/parcadei/other/pulls -X POST -f head=feat/x ${BF}`);
    expect(e.verdict === 'read' && e.repo).toBe('parcadei/other');
  });
  it('RC6d: a literal GH_REPO in the same text names the repo (bash export, PowerShell $env)', () => {
    // Breaks when: GH_REPO is dropped, so the repo of the create is the checkout repo while gh opens the other one.
    const a = one('Bash', `export GH_REPO=parcadei/other; gh pr create --draft --head feat/x ${B}`);
    const b = one('PowerShell', `$env:GH_REPO='parcadei/other'; gh pr create --draft --head feat/x ${B}`);
    expect(a.verdict === 'read' && a.repo).toBe('parcadei/other');
    expect(b.verdict === 'read' && b.repo).toBe('parcadei/other');
  });
  it('RC6e: {owner}/{repo} placeholders in the api path are unread, field repo', () => {
    // Breaks when: gh fills the placeholders from its default repo and the reader reads them as a literal repo.
    check('Bash', `gh api repos/{owner}/{repo}/pulls -X POST -f head=feat/x ${BF}`, U('repo'));
  });
  it('RC6f: the CCv3 repo from -R reads as the CCv3 repo', () => {
    // Breaks when: the repo is lower-cased or stripped of its owner.
    const e = one('Bash', `gh pr create --draft -R ${REPO} --head feat/x ${B}`);
    expect(e.verdict === 'read' && e.repo).toBe(REPO);
  });
});

describe('RC7: the fields base, draft, bodySource and shell', () => {
  it('RC7a: --base names the base, none gives empty', () => {
    // Breaks when: the base is not read (a create into another base would be judged as main).
    const a = one('Bash', `gh pr create --draft --base dev --head feat/x ${B}`);
    const b = one('Bash', `gh pr create --draft --head feat/x ${B}`);
    expect(a.verdict === 'read' && a.base).toBe('dev');
    expect(b.verdict === 'read' && b.base).toBe('');
  });
  it('RC7b: draft is true for --draft, -d, -F draft=true and false for a create with none, gh pr new included (aegis 5)', () => {
    // Breaks when: gh pr new without --draft is not seen by the non-draft rule.
    const draftOf = (tool: string, c: string): boolean | null => { const e = one(tool, c); return e.verdict === 'read' ? e.draft : null; };
    expect(draftOf('Bash', `gh pr create --draft --head feat/x ${B}`)).toBe(true);
    expect(draftOf('Bash', `gh pr create -d --head feat/x ${B}`)).toBe(true);
    expect(draftOf('Bash', `${API} -F draft=true -f head=feat/x ${BF}`)).toBe(true);
    expect(draftOf('Bash', `gh pr create --head feat/x ${B}`)).toBe(false);
    expect(draftOf('Bash', `gh pr new --head feat/x ${B}`)).toBe(false);
    expect(draftOf('Bash', `${API} -f head=feat/x ${BF}`)).toBe(false);
    // gh takes the last value of a repeated flag.
    expect(draftOf('Bash', `gh pr create --draft --draft=false --head feat/x ${B}`)).toBe(false);
    expect(draftOf('Bash', `${API} -F draft=true -F draft=false -f head=feat/x ${BF}`)).toBe(false);
  });
  it('RC7c: the shell field names the shell that runs the text', () => {
    // Breaks when: the tool name is not turned into a shell, so cmd.exe is read as bash.
    const shellOf = (tool: string): string | null => { const e = one(tool, `gh pr create --draft --head feat/x ${B}`); return e.verdict === 'read' ? e.shell : null; };
    expect(shellOf('Bash')).toBe('bash');
    expect(shellOf('PowerShell')).toBe('powershell');
    expect(shellOf(DC)).toBe('cmd');
  });
});

describe('RC9: the three forms the old hook accepted read as the same create (seat ruling A, condition two)', () => {
  const forms: [string, string, string][] = [
    ['gh.exe', `gh.exe pr create --draft --head feat/x ${B}`, ''],
    ['a trailing > file', `gh pr create --draft --head feat/x ${B} > out.log`, ''],
    ['the github.com/ repo form', `gh pr create --draft --head feat/x -R github.com/${REPO} ${B}`, REPO],
    ['the github.com/ form of another repo', `gh pr create --draft --head feat/x --repo github.com/parcadei/other ${B}`, 'parcadei/other'],
  ];
  it.each(forms)('RC9: %s reads the head, the repo and the body file', (_name, command, repo) => {
    // Breaks when: the form is refused again, or the head or repo behind it is read wrong (an allow with a wrong head would reopen the stamp bypass).
    for (const tool of ['Bash', 'PowerShell']) {
      const e = one(tool, command);
      expect(e.verdict, `${tool}: ${command}`).toBe('read');
      if (e.verdict === 'read') { expect(e.head, tool).toBe('feat/x'); expect(e.repo, tool).toBe(repo); expect(e.bodyPath, tool).toBe(BODY); }
    }
  });
});

describe('RC10: the plain wrappers after a cd and line continuations read the same create (seat ruling A1); a substitution stays unread', () => {
  const plain: [string, string, string][] = [
    ['a subshell after a cd', `(cd /c/work && gh pr create --draft --head feat/x -R ${REPO} ${B})`, 'Bash'],
    ['an if block after a cd', `if cd /c/work; then gh pr create --draft --head feat/x -R ${REPO} ${B}; fi`, 'Bash'],
    ['a backslash continuation', `gh pr create --draft \\\n --head feat/x -R ${REPO} \\\n ${B}`, 'Bash'],
    ['a backtick continuation', `gh pr create --draft \`\n --head feat/x -R ${REPO} \`\n ${B}`, 'PowerShell'],
  ];
  it.each(plain)('RC10a: %s reads the head and the repo', (_name, command, tool) => {
    // Breaks when: a plain wrapper is refused, or the head or repo behind it is read wrong.
    const e = one(tool, command);
    expect(e.verdict, command).toBe('read');
    if (e.verdict === 'read') { expect(e.head).toBe('feat/x'); expect(e.repo).toBe(REPO); }
  });
  it.each([
    ['a command substitution', `x=$(cd /c/work && gh pr create --draft --head feat/x ${B})`],
    ['a backtick substitution', `x=\`cd /c/work && gh pr create --draft --head feat/x ${B}\``],
    ['a subshell that does not start with a cd', `(echo a && gh pr create --draft --head feat/x ${B})`],
  ])('RC10b: %s stays unread', (_name, command) => {
    // Breaks when: a substitution or another wrapper is unwrapped.
    check('Bash', command, U('command'));
  });
});

describe('RC11: a PR list call is not a create (second look)', () => {
  it.each([
    ['placeholders', 'gh api repos/{owner}/{repo}/pulls'],
    ['a pipe', `gh api repos/${REPO}/pulls | jq length`],
    ['the MSYS prefix', `MSYS_NO_PATHCONV=1 gh api repos/${REPO}/pulls`],
  ])('RC11a: %s gives no entry', (_name, command) => {
    // Breaks when: a read-only list call is refused by pre-pr-gate.
    expect(readCreates(command, 'Bash')).toEqual([]);
  });
  it('RC11d: a backtick part that runs the api path as a program is unread in Bash', () => {
    // Breaks when: a hidden repos/ line is accepted, so a file in the folder writes the arguments of gh.
    check('Bash', `gh api -X POST -f base=main ${BF} -F draft=true \`\nrepos/${REPO}/pulls \`\n`, U('command'));
  });
  it('RC11e: an ordinary command with two backtick line ends is not a create, so the backtick refusal does not reach it', () => {
    // Breaks when: the refusal is applied to every Bash command, not only to a PR create.
    for (const command of ['ls `\n -l `\n -a', 'gh pr list `\n --state open `\n --limit 5', 'gh pr merge 12 `\n --squash `\n --auto']) {
      expect(readCreates(command, 'Bash'), command).toEqual([]);
    }
  });
  it('RC11b: a piped POST stays unread', () => {
    // Breaks when: the pipe rule is dropped with the list fix.
    check('Bash', `gh api repos/${REPO}/pulls -f head=feat/y | jq .`, U('command'));
  });
  it('RC11c: under Desktop Commander a bare comma is unread (the call may run PowerShell)', () => {
    // Breaks when: cmd.exe rules are the only rules of a Desktop Commander call.
    check(DC, `gh pr create --draft --head feat/x ${B} --title t,--head=feat/y`, U('command'));
  });
});

describe('RC8: an unread entry says why', () => {
  it('RC8a: every unread entry of both lists has a field and a one-sentence cause, and every read entry has neither', () => {
    // Breaks when: the deny text of a hook has nothing to name (counsel 0915 E2).
    for (const [command, bash, pwsh] of [...CORPUS, ...EXTRA]) {
      for (const [tool, want] of [['Bash', bash], ['PowerShell', pwsh]] as const) {
        const e = one(tool, command);
        if (want.verdict === 'unread') {
          expect(e.verdict, `${tool}: ${command}`).toBe('unread');
          if (e.verdict === 'unread') {
            expect(e.field).toBe(want.field);
            expect(e.cause.length, `${tool}: ${command}`).toBeGreaterThan(10);
            expect(e.cause.split(/[.!?]\s/).length, `${tool}: one sentence`).toBe(1);
          }
        } else {
          expect(e.verdict, `${tool}: ${command}`).toBe('read');
          expect('field' in e, `${tool}: ${command}`).toBe(false);
        }
      }
    }
  });
});
