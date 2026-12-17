/**
 * The narrow create reader (counsel E6, Dave's tap 12-16, seat ruling on plan 51): a broad TRIGGER, then ONE accepted form.
 * Accepted: one `gh api repos/<o>/<r>/pulls` POST with an explicit head and base main, after at most one `cd <dir> &&`.
 * Failure list: a create the trigger misses passes with no check; an ordinary command the trigger hits is refused; a second command
 * rides on an accepted create; a slow trigger delays every shell call.
 */
import { describe, expect, it } from 'vitest';
import { mayOpenPr, onePrCreate, readCreates } from '../shared/create-reader.js';
import { fileFedGraphql } from '../shared/checkpoint-shapes.js';

const R = 'Rev4nchist/Continuous-Claude-v3';
const B = 'C:/work/body.md';
const F = `-f head=feat/x -f base=main -f title=t -F draft=true -F body=@${B}`;
const API = `gh api repos/${R}/pulls -X POST`;
const OK = `${API} ${F}`;
const DC = 'mcp__plugin_desktop-commander_desktop-commander__start_process';
const verdict = (c: string, tool = 'Bash'): string => { const e = readCreates(c, tool); return e.length === 0 ? 'none' : e[0].verdict === 'read' ? `read ${e[0].head}` : `unread ${e[0].field}`; };

describe('accepted: the one form', () => {
  it.each([
    ['plain', OK, 'Bash'],
    ['plain, PowerShell', OK, 'PowerShell'],
    ['after one cd', `cd /c/work && ${OK}`, 'Bash'],
    ['with the implicit POST of its fields', `gh api repos/${R}/pulls ${F}`, 'Bash'],
    ['with the leading override', `SKIP_PRE_PR_GATE=1 ${OK}`, 'Bash'],
    ['with a trailing 2>&1', `${OK} 2>&1`, 'Bash'],
    ['an owner-qualified fork head', OK.replace('head=feat/x', 'head=Rev4nchist:feat/x'), 'Bash'],
    ['a title that holds create words', OK.replace('title=t', 'title="docs: gh pr create forms"'), 'Bash'],
    ['gh.exe', OK.replace(/^gh /, 'gh.exe '), 'Bash'],
  ])('%s', (_n, command, tool) => {
    expect(verdict(command, tool)).toBe('read feat/x');
  });
});

describe('refused: the trigger fires and the command is not the accepted form', () => {
  it.each([
    ['T1 git switch before the create', `git switch feat/y && ${API} -f base=main -f title=t -F draft=true -F body=@${B}`],
    ['T1 git checkout before the create', `git checkout feat/y && ${OK}`],
    ['T2 flags between gh and pr', `gh pr -R ${R} create --draft --head feat/y --body-file ${B}`],
    ['T2 flags before pr', `gh -R ${R} pr create --draft --head feat/y --body-file ${B}`],
    ['T3 a second create with a query', `${OK}; gh api "repos/${R}/pulls?a=1" -X POST -f head=feat/y -f base=main -f title=t -F draft=true`],
    ['T4 GraphQL after an unexpanded cd', `cd $X && gh api graphql -f query='mutation { createPullRequest(input:{headRefName:"feat/y"}) { pullRequest { number } } }'`],
    ['gh pr create, the plain form', `gh pr create --draft --head feat/x --body-file ${B}`],
    ['gh pr new', `gh pr new --draft --head feat/x --body-file ${B}`],
    ['GH in capitals', `GH pr create --draft --head feat/x --body-file ${B}`],
    ['no head', `${API} -f base=main -f title=t -F draft=true -F body=@${B}`],
    ['another base', OK.replace('base=main', 'base=dev')],
    ['two heads', `${OK} -f head=feat/y`],
    ['another owner', OK.replace('head=feat/x', 'head=parcadei:feat/x')],
    ['a variable head', OK.replace('head=feat/x', 'head="$H"')],
    ['a chain after', `${OK} && git status`],
    ['a pipe after', `${OK} | tail -5`],
    ['two cds', `cd /a && cd /b && ${OK}`],
    ['an env prefix', `GH_REPO=parcadei/other ${OK}`],
    ['two lines', `${API} \\\n ${F}`],
    ['a backtick', OK.replace('title=t', 'title=`x`')],
    ['a full URL', OK.replace(`repos/${R}/pulls`, `https://api.github.com/repos/${R}/pulls`)],
    ['a pulls path with a fragment', OK.replace('/pulls ', '/pulls# ')],
    ['a method with an equals sign', `gh api repos/${R}/pulls -X GET -X=POST ${F}`],
    ['a wrapper', `bash -c "${OK}"`],
    ['a gh alias', `gh alias set pc 'pr create' && gh pc --head feat/y`],
    ['a redirect', `${OK} > out.log`],
  ])('%s', (_n, command) => {
    expect(verdict(command)).toMatch(/^unread /);
  });
  it('under Desktop Commander a bare comma is refused', () => {
    expect(verdict(`${OK} -f title=t,--head=feat/y`, DC)).toMatch(/^unread /);
  });
});

describe('the trigger leaves ordinary commands alone', () => {
  it.each([
    'git status',
    'gh pr list --head feat/x --search create',
    'gh pr view 1135 --json title',
    'gh pr merge 12 --squash',
    `gh api repos/${R}/pulls`,
    `gh api repos/${R}/pulls?state=open | jq length`,
    `gh api -X GET repos/${R}/pulls -f state=open`,
    `gh api repos/${R}/pulls/12 -X PATCH -f state=closed`,
    `gh api repos/${R}/pulls/12/merge -X PUT -f merge_method=merge`,
    `gh api repos/${R}/pulls/12/comments -f body=hi`,
    `gh api repos/${R}/issues/5/comments -f body='see /pulls'`,
    'rg createPullRequest src && gh pr view 1135',
    `gh repo set-default ${R}`,
    "gh api graphql -f query='{ viewer { login } }'",
    'ls `\n -l `\n -a',
  ])('%s', (command) => {
    expect(mayOpenPr(command), command).toBe(false);
    expect(readCreates(command, 'Bash')).toEqual([]);
  });
});

describe('onePrCreate: the one shape decision-gate leaves to its own parser', () => {
  it.each([
    [`gh pr create --draft --head feat/x --body "a (b)"`, true],
    [`cd /c/work && gh pr create --draft --head feat/x`, true],
    [`git switch feat/y && gh pr create --draft`, false],
    [`gh pr -R ${R} create --draft`, false],
    [`gh pr create --head feat/x; gh pr create --head feat/y`, false],
    [`(gh pr create --head feat/x)`, false],
  ])('%s', (command, want) => {
    // Breaks when: decision-gate lets a chain or a moved flag through to its old parser, which misses it.
    expect(onePrCreate(command, 'Bash')).toBe(want);
  });
});

// CodeRabbit CLI run 1 at 7e77c3e4a, seat ruling 12-17: findings 5 to 9 are real. Each row names the source line that breaks it.
describe('CLI round 1: raw and typed fields, expansion, host, stdin, word joins', () => {
  const FILE = `-F body=@${B}`;
  it.each([
    ['5 raw -f body=@file is literal text', OK.replace(FILE, `-f body=@${B}`)],
    ['5 raw attached -fbody=@file', OK.replace(FILE, `-fbody=@${B}`)],
    ['5 raw --raw-field body=@file', OK.replace(FILE, `--raw-field body=@${B}`)],
    ['5 raw --raw-field=body=@file', OK.replace(FILE, `--raw-field=body=@${B}`)],
    ['6 positional $1 in a double-quoted head', OK.replace('head=feat/x', 'head="feat/$1"')],
    ['7 a --hostname moves the repo', `${API} --hostname ghe.example.com ${F}`],
    ['7 a --hostname=value', `${API} --hostname=ghe.example.com ${F}`],
    ['8 body from stdin', OK.replace(FILE, '-F body=@-')],
    // Round 2 (aegis and critic at 9bd40fec4, seat ruling 12-17)
    ['a2 a command substitution inside the endpoint word', `gh api repos/${R}/pul$(echo l)s -X POST -f head=feat/y -f base=main -f title=t -F draft=true ${FILE}`],
    ['a2 a parameter expansion inside the endpoint word', `gh api repos/${R}/pul\${X:-l}s -X POST -f head=feat/y -f base=main -f title=t -F draft=true ${FILE}`],
    ['a2 a percent code inside the endpoint word', `gh api repos/${R}/pul%6cs -X POST -f head=feat/y -f base=main -f title=t -F draft=true ${FILE}`],
    ['a2 a percent code in the repositories path', `gh api repositories/12345/pul%6cs -X POST -f head=feat/y -f base=main -f title=t -F draft=true ${FILE}`],
    ['b an unknown field (issue) can swap the PR body', `${OK} -F issue=7`],
    ['b an unknown field (head_repo)', `${OK} -f head_repo=other/repo`],
    ['b an unknown field (maintainer_can_modify)', `${OK} -F maintainer_can_modify=true`],
    ['d $1 inside a body value', OK.replace(FILE, '-F "body=@C:/work/b$1.md"')],
    ['d $1 inside the endpoint word', `gh api "repos/Rev4nchist$1/Continuous-Claude-v3/pulls" -X POST ${F}`],
  ])('refused: %s', (_n, command) => {
    // Breaks when: the reader names a stamped file for a body gh posts as literal text, a head from a positional parameter, another host or stdin.
    expect(verdict(command)).toMatch(/^unread /);
  });
  it.each([
    ['5 typed attached -Fbody=@file', OK.replace(FILE, `-Fbody=@${B}`)],
    ['5 typed --field body=@file', OK.replace(FILE, `--field body=@${B}`)],
    ['5 typed --field=body=@file', OK.replace(FILE, `--field=body=@${B}`)],
  ])('still read: %s', (_n, command) => {
    expect(verdict(command)).toBe('read feat/x');
  });
  it.each([
    ['a2 a quote split inside the endpoint word', `gh api repos/${R}/pul''ls -X POST -f head=feat/y -f base=main -f title=t -F draft=true ${FILE}`],
    ['a2 a double-quote split inside the endpoint word', `gh api repos/${R}/pu""lls -X POST -f head=feat/y -f base=main -f title=t -F draft=true ${FILE}`],
    ['a2 a command substitution inside the endpoint word', `gh api repos/${R}/pul$(echo l)s -X POST -f head=feat/y -f base=main -f title=t -F draft=true ${FILE}`],
    ['a2 a percent code inside the endpoint word', `gh api repos/${R}/pul%6cs -X POST -f head=feat/y -f base=main -f title=t -F draft=true ${FILE}`],
  ])('trigger fires: %s', (_n, command) => {
    // Breaks when: the broad trigger needs the literal word pulls, so an encoded or quote-split path hides a create for another branch from both hooks.
    expect(mayOpenPr(command)).toBe(true);
    expect(verdict(command)).not.toBe('none');
  });
  it('a2 an ordinary gh api GET with a percent code in its path is left alone', () => {
    expect(mayOpenPr(`gh api repos/${R}/contents/a%20b.md`)).toBe(false);
  });
  it('6 a positional $1 in a title is text and stays read', () => {
    // Breaks when: the digit rule refuses a title such as "costs $5" (pre-pr-gate.test.ts B10 holds that row).
    expect(verdict(OK.replace('title=t', 'title="costs $5"'))).toBe('read feat/x');
  });
  it.each([
    ['9 bash glues a word across backslash-newline', 'gh pr cre\\\nate --draft --head feat/x'],
    ['9 the same with CRLF', 'gh pr cre\\\r\nate --draft --head feat/x'],
    ['9 a path word glued across the line end', `gh api repos/${R}/pu\\\nlls -X POST -f head=feat/x`],
    ['9 a gap across the line end still fires', 'gh pr \\\ncreate --draft --head feat/x'],
  ])('trigger: %s', (_n, command) => {
    // Breaks when: the trigger joins a continuation with a space only, so a bash-glued create word slips past it with no check.
    expect(mayOpenPr(command)).toBe(true);
    expect(verdict(command)).toMatch(/^unread /);
  });
});

describe('CLI round 1, finding 10: a REST path named graphql-status is not a GraphQL call', () => {
  it.each([
    ['a file-fed /graphql call is still caught', 'gh api graphql -F query=@q.graphql', true],
    ['a file-fed call to /graphql is still caught', 'gh api /graphql -F query=@q.graphql', true],
    ['a REST /graphql-status path is not a GraphQL call', 'gh api /graphql-status -F query=@q.txt', false],
    ['a REST graphql-v2 word is not a GraphQL call', 'gh api graphql-v2 -F query=@q.txt', false],
  ])('%s', (_n, command, want) => {
    // Breaks when: the endpoint match ends at a word boundary, which a hyphen satisfies.
    expect(fileFedGraphql(command)).toBe(want);
  });
});

describe('the trigger is cheap on a large text', () => {
  it.each([
    ['1 MB of words', 'word '.repeat(200_000)],
    ['1 MB of gh flags', `gh ${'-a b '.repeat(200_000)}`],
    ['1 MB of gh', 'gh '.repeat(340_000)],
    ['1 MB with no space', `gh pr ${'-'.repeat(1_000_000)}`],
  ])('%s', (_n, text) => {
    // Breaks when: a backtracking pattern makes every shell call wait.
    const start = Date.now();
    mayOpenPr(text);
    expect(Date.now() - start).toBeLessThan(1500);
  });
});
