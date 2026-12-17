/**
 * The narrow create reader (counsel E6, Dave's tap 12-16, seat ruling on plan 51): a broad TRIGGER, then ONE accepted form.
 * Accepted: one `gh api repos/<o>/<r>/pulls` POST with an explicit head and base main, after at most one `cd <dir> &&`.
 * Failure list: a create the trigger misses passes with no check; an ordinary command the trigger hits is refused; a second command
 * rides on an accepted create; a slow trigger delays every shell call.
 */
import { describe, expect, it } from 'vitest';
import { mayOpenPr, onePrCreate, readCreates } from '../shared/create-reader.js';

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
