/**
 * Card stamp-check-in-decision-gate, RED rows 1 and 2 (tests only; design note v2 .claudedocs/e2e-stamp-check-in-decision-gate/01-design-note-v2.md).
 * The strict create reader `readCreates(command, tool)` in shared/create-reader.ts is imported by BOTH hooks. It does not exist yet: every row here fails.
 *
 * Contract (design note v2):
 *   readCreates returns one entry per `gh pr create`, `gh pr new` or `gh api .../pulls -X POST` it finds; a command with no create gives [].
 *   An entry is { verdict: 'read', head, owner, repo, base, bodyPath, bodySource, shell } or { verdict: 'unread', field, cause }.
 *   head is the branch name, or null when the command names none (the caller then uses the checkout branch). owner is '' when none.
 *   field is one of head, body, shell, command. cause is one plain sentence.
 *
 * Failure list, one row each (no silent skip: every command has an expected outcome in both shells):
 *   RC1 the 36 commands of the PR 1126 corpus (A1), 72 rows with an explicit (verdict, head) or (unread, field).
 *   RC2 owner-qualified heads (T4): Rev4nchist:feat/x reads with owner Rev4nchist; any other owner is unread, field head.
 *   RC3 body sources (T5): one --body-file reads; stdin, --fill, --input, an inline --body, two body flags are unread, field body.
 *   RC4 Desktop Commander runs under cmd.exe: a quote, caret or percent sign in the text is unread, field shell (T5, T1 of counsel 0834).
 *   RC5 chained creates (T2 of counsel 0834): each create is an entry; one unread entry is visible to the caller.
 *   RC6 the repo: -R and GH_REPO name the repo; a create with none reads repo ''.
 *   RC7 an unread entry always carries a field and a one-sentence cause, and a read entry never carries them.
 */
import { describe, expect, it } from 'vitest';
import { readCreates, type CreateEntry } from '../shared/create-reader.js';

const REPO = 'Rev4nchist/Continuous-Claude-v3';
const B = '--body-file /work/body.md';
const API = `gh api repos/${REPO}/pulls -X POST`;
const T = '\t';
const DC = 'mcp__plugin_desktop-commander_desktop-commander__start_process';

type Want = { verdict: 'read'; head: string | null } | { verdict: 'unread'; field: 'head' | 'body' | 'shell' | 'command' };
const R = (head: string | null): Want => ({ verdict: 'read', head });
const U = (field: 'head' | 'body' | 'shell' | 'command'): Want => ({ verdict: 'unread', field });

function check(tool: string, command: string, want: Want): void {
  const entries = readCreates(command, tool);
  expect(entries, `${tool}: ${command}`).toHaveLength(1);
  const e = entries[0] as CreateEntry;
  expect(e.verdict, `${tool}: ${command}`).toBe(want.verdict);
  if (want.verdict === 'read' && e.verdict === 'read') expect(e.head, `${tool}: ${command}`).toBe(want.head);
  if (want.verdict === 'unread' && e.verdict === 'unread') expect(e.field, `${tool}: ${command}`).toBe(want.field);
}

/** [command, expected in Bash, expected in PowerShell]. A doubled quote and a glued token are unread in PowerShell: it parses them differently from bash. */
const CORPUS: [string, Want, Want][] = [
  [`gh pr create --draft --head feat/x ${B}`, R('feat/x'), R('feat/x')],
  [`gh pr create --draft --head=feat/x ${B}`, R('feat/x'), R('feat/x')],
  [`gh pr create --draft -H feat/x ${B}`, R('feat/x'), R('feat/x')],
  [`gh pr create --draft -Hfeat/x ${B}`, R('feat/x'), R('feat/x')],
  [`gh pr create --draft -dH feat/x ${B}`, R('feat/x'), R('feat/x')],
  [`gh pr create --draft --head "feat/x" ${B}`, R('feat/x'), R('feat/x')],
  [`gh pr create --draft --head 'feat/x' ${B}`, R('feat/x'), R('feat/x')],
  [`gh pr create --draft --head feat/x"-2" ${B}`, R('feat/x-2'), U('head')],
  [`gh pr create --draft --head 'feat/x'-2 ${B}`, R('feat/x-2'), U('head')],
  [`gh pr create --draft --head "feat/x"'-2' ${B}`, R('feat/x-2'), U('head')],
  [`gh pr create --draft --head Rev4nchist:feat/x ${B}`, R('feat/x'), R('feat/x')],
  [`gh pr create --draft --head feat/x --head Rev4nchist:feat/x ${B}`, U('head'), U('head')],
  [`gh pr create --draft --head feat/x --head feat/y ${B}`, U('head'), U('head')],
  [`gh pr create --draft --title "--head feat/z" --head feat/x ${B}`, R('feat/x'), R('feat/x')],
  [`gh pr create --draft --title "--head=feat/z" --head feat/x ${B}`, R('feat/x'), R('feat/x')],
  [`gh pr create --draft --head${T}feat/x ${B}`, R('feat/x'), R('feat/x')],
  [`gh pr create --draft --title 'Fix --head parsing' --head feat/x ${B}`, R('feat/x'), R('feat/x')],
  [`gh pr create --draft --body "text -f head=feat/z" --head feat/x ${B}`, U('body'), U('body')],
  [`gh pr new --draft -H feat/x ${B}`, R('feat/x'), R('feat/x')],
  [`echo Starting pr create && gh pr create --draft --head feat/y ${B}`, R('feat/y'), R('feat/y')],
  [`gh pr list --head feat/z && gh pr create --draft --head feat/x ${B}`, R('feat/x'), R('feat/x')],
  [`GH_REPO=${REPO} gh pr create --draft --head feat/x ${B}`, R('feat/x'), U('command')],
  [`${API} -f head=feat/x -f title=t -F body=@/work/body.md`, R('feat/x'), R('feat/x')],
  [`${API} -F head=feat/x -f title=t -F body=@/work/body.md`, R('feat/x'), R('feat/x')],
  [`${API} --field head=feat/x -f title=t -F body=@/work/body.md`, R('feat/x'), R('feat/x')],
  [`${API} --raw-field=head=feat/x -f title=t -F body=@/work/body.md`, R('feat/x'), R('feat/x')],
  [`${API} -fhead=feat/x -f title=t -F body=@/work/body.md`, R('feat/x'), R('feat/x')],
  [`${API} -f head=feat/x -f head=feat/y -F body=@/work/body.md`, U('head'), U('head')],
  [`${API} -f title="fix -f head=feat/z" -f head=feat/x -F body=@/work/body.md`, R('feat/x'), R('feat/x')],
  [`${API} -H "Accept: application/json" -f head=feat/x -F body=@/work/body.md`, R('feat/x'), R('feat/x')],
  // A doubled quote: bash joins the pieces (featx); PowerShell reads it as one quote inside the word. Both shells refuse to guess: unread in PowerShell.
  [`gh pr create --draft --head 'feat''x' ${B}`, R('featx'), U('head')],
  [`${API} -f head='feat''x' -F body=@/work/body.md`, R('featx'), U('head')],
  [`gh pr create --draft --head "feat""x" ${B}`, R('featx'), U('head')],
  [`${API} -f head="feat""x" -F body=@/work/body.md`, R('featx'), U('head')],
  // No head named: the caller uses the checkout branch.
  [`gh pr create --draft ${B}`, R(null), R(null)],
  [`${API} -f title=t -F body=@/work/body.md`, R(null), R(null)],
];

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

describe('RC2: owner-qualified heads (T4)', () => {
  it('RC2a: the fork owner reads, with the owner and the branch', () => {
    // Breaks when: the owner prefix is dropped without a trace, so a stamp of feat/x pays for parcadei:feat/x.
    const e = readCreates(`gh pr create --draft --head Rev4nchist:feat/x ${B}`, 'Bash')[0];
    expect(e.verdict).toBe('read');
    if (e.verdict === 'read') { expect(e.owner).toBe('Rev4nchist'); expect(e.head).toBe('feat/x'); }
  });
  for (const owner of ['parcadei', 'someone-else', 'rev4nchist-fork']) {
    it(`RC2b: owner ${owner} is unread, field head, in a flag and in an api field`, () => {
      // Breaks when: any other owner is stripped and the branch is checked locally while gh opens the other owner's branch.
      for (const command of [`gh pr create --draft --head ${owner}:feat/x ${B}`, `${API} -f head=${owner}:feat/x -F body=@/work/body.md`]) {
        for (const tool of ['Bash', 'PowerShell']) check(tool, command, U('head'));
      }
    });
  }
});

describe('RC3: one body file, nothing else (T5)', () => {
  it('RC3a: --body-file and -F body=@file give the body path', () => {
    // Breaks when: the body path is not part of the read, so each hook parses the body flag again.
    const a = readCreates(`gh pr create --draft --head feat/x ${B}`, 'Bash')[0];
    const b = readCreates(`${API} -f head=feat/x -F body=@/work/body.md`, 'Bash')[0];
    expect(a.verdict === 'read' && a.bodyPath).toBe('/work/body.md');
    expect(b.verdict === 'read' && b.bodyPath).toBe('/work/body.md');
  });
  const bad: [string, string][] = [
    ['stdin', 'gh pr create --draft --head feat/x --body-file -'],
    ['--fill', 'gh pr create --draft --head feat/x --fill'],
    ['--input', `${API} --input /work/payload.json`],
    ['an inline --body', 'gh pr create --draft --head feat/x --body "text"'],
    ['two body flags', `gh pr create --draft --head feat/x ${B} --body-file /work/other.md`],
    ['no body at all', 'gh pr create --draft --head feat/x'],
  ];
  it.each(bad)('RC3b: %s is unread, field body', (_name, command) => {
    // Breaks when: a body the stamp did not check can reach the create.
    for (const tool of ['Bash', 'PowerShell']) check(tool, command, U('body'));
  });
});

describe('RC4: Desktop Commander runs under cmd.exe (T5, counsel 0834 T1)', () => {
  it('RC4a: a single quote is unread, field shell, so a quoted --head cannot hide a second one', () => {
    // Breaks when: the reader takes a pwsh boolean and never asks which shell runs the text. cmd.exe does not group a single quote.
    check(DC, `gh pr create --draft ${B} --title 'x --head feat/y --title y'`, U('shell'));
  });
  for (const text of ['^', '%PATH%']) {
    it(`RC4b: ${text} in the text is unread, field shell`, () => {
      // Breaks when: a cmd.exe escape or expansion is read as plain text.
      check(DC, `gh pr create --draft --head feat/x ${B} --title a${text}b`, U('shell'));
    });
  }
  it('RC4c: a plain create under Desktop Commander still reads', () => {
    // Breaks when: the cmd.exe rule refuses a plain create (an over-refusal).
    check(DC, `gh pr create --draft --head feat/x ${B}`, R('feat/x'));
  });
});

describe('RC5: chained creates (counsel 0834 T2)', () => {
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
  });
});

describe('RC6: the repo', () => {
  it('RC6a: -R names the repo', () => {
    // Breaks when: -R is ignored, so a foreign repo is judged as the checkout repo (counsel 0915 T3, repo-identity).
    const e = readCreates(`gh pr create --draft -R parcadei/other --head feat/x ${B}`, 'Bash')[0];
    expect(e.verdict === 'read' && e.repo).toBe('parcadei/other');
  });
  it('RC6b: a create with no -R and no GH_REPO reads repo empty', () => {
    // Breaks when: the reader invents the CCv3 repo.
    const e = readCreates(`gh pr create --draft --head feat/x ${B}`, 'Bash')[0];
    expect(e.verdict === 'read' && e.repo).toBe('');
  });
  it('RC6c: the api path names the repo in the URL', () => {
    // Breaks when: the api URL is not read.
    const e = readCreates(`gh api repos/parcadei/other/pulls -X POST -f head=feat/x -F body=@/work/body.md`, 'Bash')[0];
    expect(e.verdict === 'read' && e.repo).toBe('parcadei/other');
  });
});

describe('RC7: an unread entry says why', () => {
  it('RC7a: every unread entry of the corpus has a field and a one-sentence cause, and no read entry has either', () => {
    // Breaks when: the deny text of a hook has nothing to name (counsel 0915 E2).
    for (const [command, bash, pwsh] of CORPUS) {
      for (const [tool, want] of [['Bash', bash], ['PowerShell', pwsh]] as const) {
        const e = readCreates(command, tool)[0];
        if (want.verdict === 'unread') {
          expect(e.verdict, `${tool}: ${command}`).toBe('unread');
          if (e.verdict === 'unread') {
            expect(e.field).toBe(want.field);
            expect(e.cause.length, `${tool}: ${command}`).toBeGreaterThan(10);
            expect(e.cause.split(/[.!?]\s/).length, `${tool}: one sentence`).toBe(1);
          }
        } else {
          expect(e.verdict === 'read' && 'field' in e).toBe(false);
        }
      }
    }
  });
});
