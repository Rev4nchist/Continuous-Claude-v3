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
 * NARROW DESIGN (counsel E6, Dave's tap 12-16): the reader now reads ONE form: `gh api repos/<owner>/<repo>/pulls` POST with -f head, -f base=main and one -F body=@file, after at most one `cd <dir> &&`.
 * The trigger is broad (readCreates gives [] only when the text cannot open a PR); every other text that may open one is ONE unread entry. Rows marked `// narrow design:` changed for that reason.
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
    // narrow design: the command is the gh api form now (gh pr create is unread).
    const e = one('Bash', `${API} -f head=Rev4nchist:feat/x ${BF}`);
    expect(e.verdict).toBe('read');
    if (e.verdict === 'read') { expect(e.owner).toBe('Rev4nchist'); expect(e.head).toBe('feat/x'); }
  });
  for (const owner of ['parcadei', 'someone-else', 'Rev4nchist-fork']) {
    it(`RC2b: owner ${owner} is unread, field head, in an api field, in both shells`, () => {
      // Breaks when: any other owner (or another case of the fork owner) is stripped and the branch is checked locally while gh opens the other owner's branch.
      for (const tool of ['Bash', 'PowerShell']) check(tool, `${API} -f head=${owner}:feat/x ${BF}`, U('head'));
      // narrow design: the gh pr create flag form is unread for its command, whatever the owner.
      for (const tool of ['Bash', 'PowerShell']) check(tool, `gh pr create --draft --head ${owner}:feat/x ${B}`, U('command'));
    });
  }
});

describe('RC3: one body file, nothing else (T5, aegis 6)', () => {
  it('RC3a: --body-file and -F body=@file give the body path, and the source is a file', () => {
    // Breaks when: the body path is not part of the read, so each hook parses the body flag again.
    // narrow design: both commands are gh api forms now (an explicit -X POST and an implicit POST from the fields); gh pr create --body-file is unread.
    const a = one('Bash', `gh api repos/${REPO}/pulls -f base=main -f head=feat/x -F body=@${BODY}`);
    const b = one('Bash', `${API} -f head=feat/x ${BF}`);
    expect(a.verdict === 'read' && a.bodyPath).toBe(BODY);
    expect(b.verdict === 'read' && b.bodyPath).toBe(BODY);
    expect(a.verdict === 'read' && a.bodySource).toBe('file');
    expect(b.verdict === 'read' && b.bodySource).toBe('file');
  });
  // narrow design: the gh api spellings of each bad body are unread, field body (before, the gh pr create spellings were).
  const bad: [string, string][] = [
    ['stdin', `${API} -f head=feat/x -F body=-`],
    ['an inline body field', `${API} -f head=feat/x -f body=text`],
    ['two body flags', `${API} -f head=feat/x ${BF} -F body=@C:/work/other.md`],
    ['an inline body field next to a body file', `${API} -f head=feat/x -f body="text -f head=feat/z" ${BF}`],
    ['no body at all', `${API} -f head=feat/x`],
  ];
  it.each(bad)('RC3b: %s is unread, field body, in both shells', (_name, command) => {
    // Breaks when: a body the stamp did not check can reach the create.
    for (const tool of ['Bash', 'PowerShell']) check(tool, command, U('body'));
  });
  it('RC3b2: a body path that starts with a slash is refused only where Git Bash rewrites it', () => {
    // Breaks when: Linux or macOS refuses a normal absolute path, or Windows stops refusing a path Git Bash rewrites before gh reads it.
    const command = `${API} -f head=feat/x -F body=@/tmp/b.md`;
    const real = process.platform;
    const on = (value: string): void => { Object.defineProperty(process, 'platform', { value, configurable: true }); };
    try {
      on('linux');
      expect(one('Bash', command).verdict).toBe('read');
      on('win32');
      check('Bash', command, U('body'));
    } finally { on(real); }
  });
  const badPrCreate: [string, string][] = [
    ['stdin', 'gh pr create --draft --head feat/x --body-file -'],
    ['--fill', 'gh pr create --draft --head feat/x --fill'],
    ['an inline --body', 'gh pr create --draft --head feat/x --body "text"'],
    ['two body flags', `gh pr create --draft --head feat/x ${B} --body-file C:/work/other.md`],
    ['an inline --body next to --body-file', `gh pr create --draft --head feat/x --body "text -f head=feat/z" ${B}`],
    ['no body at all', 'gh pr create --draft --head feat/x'],
  ];
  it.each(badPrCreate)('RC3b (gh pr create): %s is unread, field command, in both shells', (_name, command) => {
    // Breaks when: a gh pr create with a body the stamp did not check is read.
    // narrow design: gh pr create is unread for its command before the body is looked at (was field body).
    for (const tool of ['Bash', 'PowerShell']) check(tool, command, U('command'));
  });
  it('RC3c: two body flags name the two-flags cause', () => {
    // Breaks when: the cause is a fixed string that does not say what was wrong (the critic row 18 case).
    // narrow design: the two body flags are two api body fields (the old row mixed --body and --body-file).
    const e = one('Bash', `${API} -f head=feat/x ${BF} -F body=@C:/work/other.md`);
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
    // narrow design: the api form is added (the gh pr create text keeps field shell: the cmd.exe check runs before the gh pr create refusal).
    check(DC, `${API} -f head=feat/x ${BF} -f title='x --head feat/y --title y'`, U('shell'));
    check(DC, `gh pr create --draft ${B} --title 'x --head feat/y --title y'`, U('shell'));
  });
  // narrow design: a caret and a percent sign stay field shell; a line feed and a carriage return are now field command (the reader refuses a line end before it looks at the shell).
  for (const [name, text, field] of [['a caret', '^', 'shell'], ['a percent variable', '%PATH%', 'shell'], ['a line feed', '\n', 'command'], ['a carriage return', '\r', 'command']] as const) {
    it(`RC4b: ${name} in the text is unread, field ${field}`, () => {
      // Breaks when: a cmd.exe escape, expansion or line end is read as plain text (cmd cuts the command at a line end, even inside quotes: aegis probe).
      check(DC, `${API} -f head=feat/x ${BF} -f title="a${text}b"`, U(field));
      // The gh pr create text keeps its old field: the shell and line-end checks run before the gh pr create refusal.
      check(DC, `gh pr create --draft --head feat/x ${B} --title "a${text}b"`, U(field));
    });
  }
  it('RC4c: a doubled quote under cmd.exe is unread, field shell or head', () => {
    // Breaks when: a doubled quote is read as two empty strings.
    const e = one(DC, `gh pr create --draft --head "feat""x" ${B}`);
    expect(e.verdict).toBe('unread');
    // narrow design: the api form of the same doubled quote is unread, field shell.
    check(DC, `${API} -f head="feat""x" ${BF}`, U('shell'));
  });
  it('RC4d: a plain create under Desktop Commander still reads, with shell cmd', () => {
    // Breaks when: the cmd.exe rule refuses a plain create (an over-refusal).
    // narrow design: the plain create is the gh api form.
    const e = one(DC, `${API} -f head=feat/x ${BF}`);
    expect(e.verdict).toBe('read');
    if (e.verdict === 'read') { expect(e.head).toBe('feat/x'); expect(e.shell).toBe('cmd'); }
  });
});

describe('RC5: chained creates and mixed entries (counsel 0834 T2)', () => {
  // narrow design: a chain is ONE unread entry, field command (was two entries, one per create). The reader no longer counts creates inside a chain.
  it('RC5a: two creates are one unread entry, field command', () => {
    // Breaks when: a chain is read, so `gh pr create --head feat/x && gh pr new --head feat/y` checks one head and lets the second through.
    for (const command of [`gh pr create --draft --head feat/x ${B} && gh pr new --draft -H feat/y ${B}`, `${API} -f head=feat/x ${BF} && ${API} -f head=feat/y ${BF}`, `${API} -f head=feat/x ${BF}; ${API} -f head=feat/y ${BF}`]) {
      const entries = readCreates(command, 'Bash');
      expect(entries, command).toHaveLength(1);
      expect(entries[0].verdict === 'unread' && entries[0].field, command).toBe('command');
    }
  });
  it('RC5b: a create with no head chained to a create with a head is one unread entry', () => {
    // Breaks when: the short alias with no head is read or dropped from the list.
    const entries = readCreates(`gh pr create --draft ${B} && gh pr create --draft --head feat/y ${B}`, 'Bash');
    expect(entries).toHaveLength(1);
    expect(entries[0].verdict).toBe('unread');
  });
  it('RC5c: a command with no create gives no entry', () => {
    // Breaks when: gh pr list is read as a create.
    expect(readCreates('gh pr list --head feat/x', 'Bash')).toEqual([]);
    expect(readCreates('git status', 'PowerShell')).toEqual([]);
  });
  it('RC5c2: an echo of the create words may open a PR, so it is one unread entry (the trigger is broad on purpose)', () => {
    // Breaks when: the trigger is narrowed to the position of the words, so `echo ... | bash` slips past the gate.
    // narrow design: was [] (an echo of the words was not a create).
    const entries = readCreates('echo gh pr create --head feat/x', 'Bash');
    expect(entries).toHaveLength(1);
    expect(entries[0].verdict === 'unread' && entries[0].field).toBe('command');
  });
  it('RC5d: a read create chained to an unread create is one unread entry', () => {
    // Breaks when: the unread part is dropped, so a hook that reads the first create passes.
    const entries = readCreates(`${API} -f head=feat/x ${BF} && ${API} -f head="$H" ${BF}`, 'Bash');
    expect(entries).toHaveLength(1);
    expect(entries[0].verdict).toBe('unread');
  });
});

describe('RC6: the repo (counsel 0915 T3 repo-identity, aegis 3)', () => {
  it('RC6a: -R is unread, field command, in both shells', () => {
    // Breaks when: -R is read, so a foreign repo is judged as the checkout repo.
    // narrow design: -R is a gh pr create flag, and gh pr create is unread (was read with repo parcadei/other).
    for (const tool of ['Bash', 'PowerShell']) check(tool, `gh pr create --draft -R parcadei/other --head feat/x ${B}`, U('command'));
  });
  it('RC6b: a create with no -R and no GH_REPO is unread (gh pr create), and the api form always names its repo', () => {
    // Breaks when: the reader invents the CCv3 repo.
    // narrow design: the plain gh pr create is unread; an api create always has a repo in its path (the empty-repo read no longer exists).
    check('Bash', `gh pr create --draft --head feat/x ${B}`, U('command'));
    const e = one('Bash', `${API} -f head=feat/x ${BF}`);
    expect(e.verdict === 'read' && e.repo).toBe(REPO);
  });
  it('RC6c: the api path names the repo in the URL', () => {
    // Breaks when: the api URL is not read.
    // narrow design: the command carries -f base=main (the accepted form needs it).
    const e = one('Bash', `gh api repos/parcadei/other/pulls -X POST -f base=main -f head=feat/x ${BF}`);
    expect(e.verdict === 'read' && e.repo).toBe('parcadei/other');
  });
  it('RC6d: a GH_REPO in the same text is unread, field command (bash export, PowerShell $env)', () => {
    // Breaks when: GH_REPO is read as a literal, so the repo of the create is the checkout repo while gh opens the other one.
    // narrow design: was read with repo parcadei/other. An env write before the create is not the one accepted form.
    check('Bash', `export GH_REPO=parcadei/other; ${API} -f head=feat/x ${BF}`, U('command'));
    check('PowerShell', `$env:GH_REPO='parcadei/other'; ${API} -f head=feat/x ${BF}`, U('command'));
    check('Bash', `GH_REPO=parcadei/other ${API} -f head=feat/x ${BF}`, U('command'));
    check('Bash', `export GH_REPO=parcadei/other; gh pr create --draft --head feat/x ${B}`, U('command'));
  });
  it('RC6e: {owner}/{repo} placeholders in the api path are unread, field repo', () => {
    // Breaks when: gh fills the placeholders from its default repo and the reader reads them as a literal repo.
    check('Bash', `gh api repos/{owner}/{repo}/pulls -X POST -f head=feat/x ${BF}`, U('repo'));
  });
  it('RC6f: the CCv3 repo from -R reads as the CCv3 repo', () => {
    // Breaks when: the repo is lower-cased or stripped of its owner.
    // narrow design: the repo comes from the api path (-R is unread with gh pr create).
    const e = one('Bash', `${API} -f head=feat/x ${BF}`);
    expect(e.verdict === 'read' && e.repo).toBe(REPO);
    check('Bash', `gh pr create --draft -R ${REPO} --head feat/x ${B}`, U('command'));
  });
});

describe('RC7: the fields base, draft, bodySource and shell', () => {
  it('RC7a: the base is the literal main; another base or none is unread, field command', () => {
    // Breaks when: a create into another base is read as main.
    // narrow design: was --base dev reads 'dev' and no base reads ''. Only base main reads now; the base is always 'main' on a read entry.
    const a = one('Bash', `gh api repos/${REPO}/pulls -f head=feat/x -f base=dev ${BF}`);
    const b = one('Bash', `gh api repos/${REPO}/pulls -f head=feat/x ${BF}`);
    const c = one('Bash', `${API} -f head=feat/x ${BF}`);
    expect(a.verdict === 'unread' && a.field).toBe('command');
    expect(b.verdict === 'unread' && b.field).toBe('command');
    expect(c.verdict === 'read' && c.base).toBe('main');
    check('Bash', `gh pr create --draft --base dev --head feat/x ${B}`, U('command'));
  });
  it('RC7b: draft is true for -F draft=true and false for a create with none or a later false', () => {
    // Breaks when: a create with no draft field is seen as a draft.
    // narrow design: the gh api spellings only (--draft, -d, gh pr new are unread for their command).
    const draftOf = (tool: string, c: string): boolean | null => { const e = one(tool, c); return e.verdict === 'read' ? e.draft : null; };
    expect(draftOf('Bash', `${API} -F draft=true -f head=feat/x ${BF}`)).toBe(true);
    expect(draftOf('Bash', `${API} -f head=feat/x ${BF}`)).toBe(false);
    // gh takes the last value of a repeated flag.
    expect(draftOf('Bash', `${API} -F draft=true -F draft=false -f head=feat/x ${BF}`)).toBe(false);
    for (const command of [`gh pr create --draft --head feat/x ${B}`, `gh pr create -d --head feat/x ${B}`, `gh pr create --head feat/x ${B}`, `gh pr new --head feat/x ${B}`, `gh pr create --draft --draft=false --head feat/x ${B}`]) {
      expect(draftOf('Bash', command), command).toBeNull();
    }
  });
  it('RC7c: the shell field names the shell that runs the text', () => {
    // Breaks when: the tool name is not turned into a shell, so cmd.exe is read as bash.
    // narrow design: the command is the gh api form.
    const shellOf = (tool: string): string | null => { const e = one(tool, `${API} -f head=feat/x ${BF}`); return e.verdict === 'read' ? e.shell : null; };
    expect(shellOf('Bash')).toBe('bash');
    expect(shellOf('PowerShell')).toBe('powershell');
    expect(shellOf(DC)).toBe('cmd');
  });
});

describe('RC9: the three forms the old hook accepted (seat ruling A, condition two)', () => {
  // narrow design: gh.exe with the api form still reads; a trailing > file and every gh pr create form (the github.com/ repo flags included) are unread, field command.
  it('RC9a: gh.exe with the accepted api form reads the head, the repo and the body file', () => {
    // Breaks when: gh.exe is refused again, or the head or repo behind it is read wrong (an allow with a wrong head would reopen the stamp bypass).
    for (const tool of ['Bash', 'PowerShell']) {
      const e = one(tool, `gh.exe api repos/${REPO}/pulls -X POST -f base=main -f head=feat/x ${BF}`);
      expect(e.verdict, tool).toBe('read');
      if (e.verdict === 'read') { expect(e.head, tool).toBe('feat/x'); expect(e.repo, tool).toBe(REPO); expect(e.bodyPath, tool).toBe(BODY); }
    }
  });
  const unreadForms: [string, string][] = [
    ['gh.exe pr create', `gh.exe pr create --draft --head feat/x ${B}`],
    ['a trailing > file on the api form', `${API} -f head=feat/x ${BF} > out.log`],
    ['a trailing > file on gh pr create', `gh pr create --draft --head feat/x ${B} > out.log`],
    ['the github.com/ repo form', `gh pr create --draft --head feat/x -R github.com/${REPO} ${B}`],
    ['the github.com/ form of another repo', `gh pr create --draft --head feat/x --repo github.com/parcadei/other ${B}`],
  ];
  it.each(unreadForms)('RC9b: %s is unread, field command', (_name, command) => {
    // Breaks when: a form with a redirect or a gh pr create flag is read (a read with a wrong head or repo would reopen the stamp bypass).
    for (const tool of ['Bash', 'PowerShell']) check(tool, command, U('command'));
  });
});

describe('RC10: wrappers after a cd and line continuations are unread (narrow design; was read, seat ruling A1); a substitution stays unread', () => {
  // narrow design: only ONE `cd <dir> &&` may come before the api form; a subshell, an if block and a line continuation are unread, field command.
  const plain: [string, string, string][] = [
    ['a subshell after a cd', `(cd /c/work && ${API} -f head=feat/x ${BF})`, 'Bash'],
    ['an if block after a cd', `if cd /c/work; then ${API} -f head=feat/x ${BF}; fi`, 'Bash'],
    ['a backslash continuation', `${API} \\\n -f head=feat/x \\\n ${BF}`, 'Bash'],
    ['a backtick continuation', `${API} \`\n -f head=feat/x \`\n ${BF}`, 'PowerShell'],
    ['a subshell after a cd (gh pr create)', `(cd /c/work && gh pr create --draft --head feat/x -R ${REPO} ${B})`, 'Bash'],
    ['an if block after a cd (gh pr create)', `if cd /c/work; then gh pr create --draft --head feat/x -R ${REPO} ${B}; fi`, 'Bash'],
    ['a backslash continuation (gh pr create)', `gh pr create --draft \\\n --head feat/x -R ${REPO} \\\n ${B}`, 'Bash'],
    ['a backtick continuation (gh pr create)', `gh pr create --draft \`\n --head feat/x -R ${REPO} \`\n ${B}`, 'PowerShell'],
  ];
  it.each(plain)('RC10a: %s is unread, field command', (_name, command, tool) => {
    // Breaks when: a wrapper or a continuation is unwrapped, so the head or repo behind it is read from a text the shell may run another way.
    check(tool, command, U('command'));
  });
  it('RC10a2: one cd before the api form reads the same create (the one wrapper the reader accepts)', () => {
    // Breaks when: the one accepted cd is refused, or the head behind it is read wrong.
    for (const tool of ['Bash', 'PowerShell']) {
      const e = one(tool, `cd /c/work && ${API} -f head=feat/x ${BF}`);
      expect(e.verdict, tool).toBe('read');
      if (e.verdict === 'read') { expect(e.head).toBe('feat/x'); expect(e.repo).toBe(REPO); }
    }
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
