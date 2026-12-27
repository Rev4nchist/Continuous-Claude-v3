/**
 * decision-gate: the raw merge family (card guard-older-gaps, Part 1; Seat ruling and three follow-up rulings of 12-25).
 *
 * In a CCv3 checkout a merge by REST or GraphQL has NO tap path: the land script is the only route. GraphQL forms name no
 * repository in plain text, so they are denied everywhere. `gh pr merge` stays gated by Dave's tap, as before.
 * App repo rows are in decision-gate-app-repos.test.ts. git and the config are small fakes; the decision store is a temp file.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decisionRecord, offerWrite } from '../shared/decisions-store.js';
import { decide, withParsed, type Deps } from '../decision-gate.js';

const REPO = 'Rev4nchist/Continuous-Claude-v3';
const HEAD = 'a'.repeat(40);
const API = `https://api.github.com/repos/${REPO}`;
let dir = '';
let storeFile = '';
let saved: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'dg-raw-merge-'));
  storeFile = join(dir, 'decisions.json');
  saved = process.env.CCV3_DECISIONS_FILE;
  process.env.CCV3_DECISIONS_FILE = storeFile;
});
afterEach(() => {
  if (saved === undefined) delete process.env.CCV3_DECISIONS_FILE; else process.env.CCV3_DECISIONS_FILE = saved;
  rmSync(dir, { recursive: true, force: true });
});

/** A fake git and config for a CCv3 checkout at /repo. */
function deps(): Deps {
  const config = JSON.stringify({ decisions: { enforce: true, enforcePush: true } });
  return {
    env: { ...process.env, CCV3_DECISIONS_FILE: storeFile },
    home: '/home/nobody',
    readFile: (p) => (p.replace(/\\/g, '/') === '/repo/review-router.config.json' ? config : null),
    git: (_cwd, args) => {
      const a = args.join(' ');
      if (a === 'remote -v') return { status: 0, stdout: `fork\thttps://github.com/${REPO}.git (push)\n` };
      if (a === 'rev-parse --show-toplevel') return { status: 0, stdout: '/repo\n' };
      if (a === 'branch --show-current') return { status: 0, stdout: 'feat/x\n' };
      return { status: 1, stdout: '' };
    },
  };
}
const landTap = (): void => {
  const at = { step: 'land' as const, key: `${REPO}#12`, head: HEAD };
  const label = 'Land now (Recommended)';
  expect(offerWrite({ ...at, spec: { header: 'T', question: 'Q?', options: [{ label }, { label: 'Keep open' }] } }).ok).toBe(true);
  expect(decisionRecord({ ...at, label })).toEqual({ ok: true });
};

const DC = 'mcp__plugin_desktop-commander_desktop-commander__';
const bash = (command: string) => ({ session_id: 's-raw', tool_name: 'Bash', tool_input: { command }, cwd: '/repo' });
const pwsh = (command: string) => ({ session_id: 's-raw', tool_name: 'PowerShell', tool_input: { command }, cwd: '/repo' });
const dcStart = (command: string) => ({ session_id: 's-raw', tool_name: `${DC}start_process`, tool_input: { command }, cwd: '/repo' });
const dcSend = (input: string) => ({ session_id: 's-raw', tool_name: `${DC}interact_with_process`, tool_input: { pid: 1, input }, cwd: '/repo' });
const verdict = (input: object): string => decide(input, deps()).action;
const reason = (input: object): string => { const d = decide(input, deps()); return d.action === 'deny' ? d.reason : ''; };

const gqlGh = (body: string) => `gh api graphql -f query='mutation { ${body} }'`;
const gqlJson = (body: string) => `'{"query":"mutation { ${body.replace(/"/g, '\\"')} }"}'`;
const MUTATIONS = [
  'mergePullRequest(input:{pullRequestId:"PR_x"}) { clientMutationId }',
  'enablePullRequestAutoMerge(input:{pullRequestId:"PR_x"}) { clientMutationId }',
  'mergeBranch(input:{repositoryId:"R_x",base:"main",head:"feat/x"}) { clientMutationId }',
];
const CURL_PULL = `curl -s -X PUT ${API}/pulls/12/merge -H "Authorization: bearer $T" -d '{"sha":"${HEAD}"}'`;
const IRM_PULL = `Invoke-RestMethod -Method Put -Uri ${API}/pulls/12/merge -Headers @{Authorization="bearer $env:T"} -Body '{"sha":"${HEAD}"}'`;
const GH_PULL = `gh api repos/${REPO}/pulls/12/merge -X PUT -f sha=${HEAD}`;
const GH_BRANCH = `gh api repos/${REPO}/merges -f base=main -f head=feat/x`;
const CURL_BRANCH = `curl -s -X POST ${API}/merges -d '{"base":"main","head":"feat/x"}'`;
const IRM_BRANCH = `Invoke-RestMethod -Method Post -Uri ${API}/merges -Body '{"base":"main","head":"feat/x"}'`;

describe('RM: a raw merge of CCv3 has no tap path', () => {
  it.each(MUTATIONS)('M1: GraphQL by gh is denied: %s', (body) => {
    // Breaks when: the gate reads only gh pr merge and .../pulls/<n>/merge, so a mutation merges with no tap.
    expect(reason(bash(gqlGh(body)))).toContain('land-pr.ps1');
    expect(verdict(pwsh(gqlGh(body)))).toBe('deny');
  });

  it.each(MUTATIONS)('M2: GraphQL by curl and by Invoke-RestMethod is denied: %s', (body) => {
    // Breaks when: only gh is read as a client.
    expect(verdict(bash(`curl -s -X POST https://api.github.com/graphql -d ${gqlJson(body)}`))).toBe('deny');
    expect(verdict(pwsh(`Invoke-RestMethod -Method Post -Uri https://api.github.com/graphql -Body ${gqlJson(body)}`))).toBe('deny');
  });

  it('M3: a REST pull merge by curl or Invoke-RestMethod is denied, also after a tap', () => {
    // Breaks when: a client other than gh reaches the merge endpoint unread.
    landTap();
    expect(reason(bash(CURL_PULL))).toContain('land-pr.ps1');
    expect(reason(pwsh(IRM_PULL))).toContain('land-pr.ps1');
  });

  it('M4: a REST pull merge by gh with the land tap and the pinned head is denied', () => {
    // Breaks when: the tap path of the raw merge stays for CCv3, so a merge skips the READY check, the CI wait and the seat go.
    landTap();
    expect(reason(bash(GH_PULL))).toContain('land-pr.ps1');
    expect(verdict(pwsh(GH_PULL))).toBe('deny');
  });

  it.each([['gh', GH_BRANCH], ['curl', CURL_BRANCH], ['Invoke-RestMethod', IRM_BRANCH]])('M5: a branch merge into main by %s is denied', (_client, command) => {
    // Breaks when: the .../merges endpoint is not read at all.
    expect(reason(bash(command))).toContain('land-pr.ps1');
  });

  it.each([
    `gh api repos/${REPO}/merges -f base=$B -f head=feat/x`,
    `gh api repos/${REPO}/merges --input body.json`,
    `curl -s -X POST ${API}/merges -d @body.json`,
  ])('M6: a branch merge whose base cannot be read is denied: %s', (command) => {
    // Breaks when: an unreadable base is taken for a card branch (fail open).
    expect(verdict(bash(command))).toBe('deny');
  });

  it.each([
    'gh api repos/$repo/pulls/12/merge -X PUT',
    `curl -s -X PUT "$API/repos/${REPO}/pulls/12/merge"`,
    'curl -s -X PUT https://api.github.com/repos/$OWNER/$NAME/pulls/12/merge',
  ])('M8: an address that holds a variable is denied: %s', (command) => {
    // Breaks when: an address the gate cannot read whole is not read at all (fail open).
    expect(verdict(bash(command))).toBe('deny');
  });

  it.each([
    `time ${GH_PULL}`,
    `env GH_PAGER=cat ${GH_PULL}`,
    `command ${GH_PULL}`,
    `nohup ${GH_PULL}`,
    `timeout 60 ${GH_PULL}`,
    `GH_TOKEN="$T" ${GH_PULL}`,
  ])('M9: a word before gh keeps the merge denied, also after a tap: %s', (command) => {
    // Breaks when: a wrapper word lets a tap license the merge.
    landTap();
    expect(verdict(bash(command))).toBe('deny');
  });

  it.each([`time ${GH_BRANCH}`, `env GH_PAGER=cat ${GH_BRANCH}`, `GH_TOKEN="$T" ${GH_BRANCH}`])('M9b: a word before gh keeps a branch merge read: %s', (command) => {
    // Breaks when: the reader needs gh to be the first word.
    expect(verdict(bash(command))).toBe('deny');
  });

  it('M10: an address kept in one variable is followed to its value in the same command', () => {
    // Breaks when: curl or Invoke-RestMethod with -Uri $u is not read, so the merge passes with no tap.
    const url = `https://api.github.com/repos/${REPO}/pulls/12/merge`;
    expect(verdict(pwsh(`$u = "${url}"; Invoke-RestMethod -Method Put -Uri $u -Body $b`))).toBe('deny');
    expect(verdict(bash(`U=${url}; curl -X PUT "$U" -d '{}'`))).toBe('deny');
    expect(verdict(pwsh(`$u = 'https://api.github.com/graphql'; irm -Method Post -Uri $u -Body '{"query":"mutation { mergePullRequest(input:{}) { x } }"}'`))).toBe('deny');
    expect(verdict(pwsh(`$u = "https://example.com/hook"; Invoke-RestMethod -Method Post -Uri $u -Body '{"text":"repos/a/b/pulls/1/merge is done"}'`))).toBe('allow');
  });

  it('M12: an address built from a variable with no repos/ part is denied', () => {
    // Breaks when: only an address that holds repos/ is read.
    expect(verdict(bash(`API=${API}; curl -X PUT "$API/pulls/12/merge" -d '{"sha":"${HEAD}"}'`))).toBe('deny');
    expect(verdict(bash(`curl -s -X POST "$base/merges" -d '{"base":"main","head":"feat/x"}'`))).toBe('deny');
    expect(verdict(bash('gh api -X PUT $API/pulls/12/merge'))).toBe('deny');
    expect(verdict(pwsh('Invoke-RestMethod -Method Put -Uri "$base/pulls/12/merge" -Body $b'))).toBe('deny');
  });

  it('M13: a token setting, sudo or a quoted program path before gh does not hide the call', () => {
    // Breaks when: the reader allows only plain NAME=value settings before the client word.
    expect(verdict(bash(`GH_TOKEN=$(gh auth token) ${GH_BRANCH}`))).toBe('deny');
    expect(verdict(bash(`sudo ${GH_BRANCH}`))).toBe('deny');
    expect(verdict(bash(`time ${gqlGh(MUTATIONS[0])}`))).toBe('deny');
    expect(verdict(pwsh(`& "C:\\Program Files\\GitHub CLI\\gh.exe" api repos/${REPO}/merges -f base=main -f head=feat/x`))).toBe('deny');
  });

  it('M14: a merge line inside a here-string or a heredoc document stays text', () => {
    // Breaks when: the raw reader reads a document body as a command after an apostrophe in it.
    expect(verdict(pwsh(`Set-Content notes.md -Value @'\nDave's note\n${GH_BRANCH}\n'@`))).toBe('allow');
    expect(verdict(bash(`mkdir -p d && cat > d/n.md <<'EOF'\nit's a note\n${GH_BRANCH}\nEOF`))).toBe('allow');
  });

  it('M15: an apostrophe in a comment line does not hide the merge on the next line', () => {
    // Breaks when: a comment is read as an open quote, so the raw reader skips the merge.
    landTap();
    expect(verdict(bash(`# don't forget\n${GH_PULL}`))).toBe('deny');
    expect(verdict(bash(`# don't forget\n${GH_BRANCH}`))).toBe('deny');
    expect(verdict(pwsh(`# don't forget\n${GH_PULL}`))).toBe('deny');
    expect(verdict(pwsh(`<# it's later #>\n${GH_BRANCH}`))).toBe('deny');
  });

  it('M16: a body is blanked only up to its real end, and only when it belongs to the document command', () => {
    // Breaks when: a <<- body or a quoted @' on the line lets a later command be read as document text.
    expect([
      verdict(bash(`cat > a.md <<-'EOF'\n\tnote\n\tEOF\n${GH_BRANCH}\ncat > b.md <<'EOF'\nx\nEOF`)),
      verdict(pwsh(`Set-Content notes.md 'see @'\n${GH_BRANCH}\n$t = @'\nx\n'@`)),
    ]).toEqual(['deny', 'deny']);
  });

  it('M17: an address built in two steps, and a parsed merge beside another merge of the same PR', () => {
    // Breaks when: only the word is tested for a merge ending, not the value the variable gets.
    expect(verdict(pwsh('$u = "$api/pulls/12/merge"; Invoke-RestMethod -Method Put -Uri $u -Body $b'))).toBe('deny');
    expect(verdict(bash('URL="$BASE/pulls/12/merge"; curl -X PUT "$URL" -d "{}"'))).toBe('deny');
  });

  it('M11: the merge queue mutation is a merge', () => {
    // Breaks when: enqueuePullRequest is not in the list of merge mutations.
    expect(verdict(bash(gqlGh('enqueuePullRequest(input:{pullRequestId:"PR_x"}) { clientMutationId }')))).toBe('deny');
  });

  it('M7: the same forms are denied from Desktop Commander', () => {
    // Breaks when: the family is read only for the Bash and PowerShell tools.
    for (const command of [gqlGh(MUTATIONS[0]), CURL_PULL, GH_PULL, GH_BRANCH]) {
      expect(verdict(dcStart(command)), command).toBe('deny');
      expect(verdict(dcSend(command)), command).toBe('deny');
    }
  });
});

describe('RM with the parser, as the live hook runs', () => {
  /** The verdict with the parse the built hook makes; the pattern of a deny. */
  const parsed = async (input: object): Promise<string> => {
    const d = decide(input, await withParsed(JSON.stringify(input), deps()));
    return d.action === 'deny' ? d.pattern : 'allow';
  };

  it('P1: a gh api pull merge with the tap stays refused when the parser joins the two readings', async () => {
    // Breaks when: the join drops the raw shape as a copy of the plain one, so the live hook allows what the unit rows deny.
    landTap();
    expect(await parsed(bash(GH_PULL))).toBe('merge-raw');
    expect(await parsed(pwsh(GH_PULL))).toBe('merge-raw');
  });

  it('P2: the client forms are refused with the parser too', async () => {
    // Breaks when: a parsed call replaces the hand shapes and forgets curl or Invoke-RestMethod.
    expect(await parsed(bash(CURL_PULL))).toBe('merge-raw');
    expect(await parsed(pwsh(IRM_BRANCH))).toBe('merge-raw');
    expect(await parsed(bash(gqlGh(MUTATIONS[0]!)))).toBe('merge-raw');
  });

  it('P3 control: a GET of the merge endpoint and a branch merge into a card branch stay allowed with the parser', async () => {
    // Breaks when: the parser path keeps its own idea of a write.
    expect(await parsed(bash(`gh api repos/${REPO}/pulls/12/merge`))).toBe('allow');
    expect(await parsed(bash(`gh api repos/${REPO}/merges -f base=card/x -f head=main`))).toBe('allow');
  });
});

describe('RM controls: what stays allowed', () => {
  it('K1: the land script with the tap', () => {
    // Breaks when: the new reader takes the land script for a raw merge.
    landTap();
    expect(verdict(pwsh('pwsh -File scripts/github/land-pr.ps1 -Pr 12'))).toBe('allow');
  });

  it.each([
    `gh api repos/${REPO}/pulls/12`,
    `gh pr view 12`,
    `curl -s ${API}/pulls/12 -H "Authorization: bearer $T"`,
    `gh api graphql -f query='query { repository(owner:"o",name:"r") { pullRequest(number:12) { mergeable } } }'`,
  ])('K2: a read of a pull request: %s', (command) => {
    // Breaks when: a read is taken for a merge because it names a pull request.
    expect(verdict(bash(command))).toBe('allow');
  });

  it.each([
    `gh api repos/${REPO}/pulls/12/merge`,
    `gh api repos/${REPO}/pulls/12/merge -X GET`,
    `curl -s ${API}/pulls/12/merge`,
  ])('K3: a GET of the merge endpoint asks "is it merged": %s', (command) => {
    // Breaks when: the endpoint alone, with no method and no field, counts as a write.
    expect(verdict(bash(command))).toBe('allow');
  });

  it('K4: a local merge of fork/main into a card branch', () => {
    // Breaks when: any command with the word merge is read as a raw merge.
    expect(verdict(bash('git merge fork/main'))).toBe('allow');
  });

  it('K5: a branch merge of main into a card branch', () => {
    // Breaks when: every .../merges call is denied, whatever its base.
    expect(verdict(bash(`gh api repos/${REPO}/merges -f base=card/x -f head=main`))).toBe('allow');
    expect(verdict(bash(`curl -s -X POST ${API}/merges -d '{"base":"card/x","head":"main"}'`))).toBe('allow');
  });

  it.each([
    `echo "gh api repos/${REPO}/merges -f base=main"`,
    'rg mergePullRequest docs',
    `git commit -m "docs: mergePullRequest and repos/${REPO}/pulls/12/merge"`,
  ])('K6: the words as text only: %s', (command) => {
    // Breaks when: the reader matches the words anywhere and not the client that opens the command.
    expect(verdict(bash(command))).toBe('allow');
  });

  it('K7: gh pr merge stays gated by the tap, as before', () => {
    // Breaks when: the family takes gh pr merge and removes its tap path too.
    landTap();
    expect(verdict(bash(`gh pr merge 12 --merge --match-head-commit ${HEAD}`))).toBe('allow');
  });
});

describe('RM: the method of a call', () => {
  const MERGE = `gh api repos/${REPO}/pulls/12/merge`;

  it.each([
    `${MERGE} -t '-XGET' -X PUT -f sha=${HEAD}`,
    `${MERGE} -q '-XGET' -X PUT -f sha=${HEAD}`,
    `${MERGE} --template '-XGET' -X PUT`,
    `${MERGE} -q '-XGET' -f sha=${HEAD}`,
    `${MERGE} -H '-XGET' -X PUT`,
    `${MERGE} -it "-XGET" -X PUT`,
    `${MERGE} -t '--method=GET' --method PUT`,
    `${MERGE} -tXGET -X PUT`,
    `${MERGE} -qXGET -f sha=${HEAD}`,
    `${MERGE} -X GET -X PUT -f sha=${HEAD}`,
    `gh api repos/${REPO}/merges -t '-XGET' -f base=main -f head=feat/x`,
  ])('V1: the value of an option is not read as the method: %s', (command) => {
    // Breaks when: a template, filter or header value turns a write into a read.
    expect(verdict(bash(command))).toBe('deny');
    expect(verdict(pwsh(command))).toBe('deny');
  });

  it.each([
    `${MERGE} -X GET`,
    `${MERGE} -X GET -t '-XPUT'`,
    `${MERGE} -t '{{.}}' -XGET`,
    `${MERGE} --jq .merged`,
    `${MERGE} -H "Accept: application/json"`,
    `${MERGE} -i`,
    `curl -X GET --request-target /x https://api.github.com/repos/${REPO}/pulls/12/merge`,
  ])('V2 control: a real read with an option value stays allowed: %s', (command) => {
    // Breaks when: an option and its value count as a write, or another curl option counts as --request.
    expect(verdict(bash(command))).toBe('allow');
    expect(verdict(pwsh(command))).toBe('allow');
  });

  const parsed = async (input: object): Promise<string> => {
    const d = decide(input, await withParsed(JSON.stringify(input), deps()));
    return d.action === 'deny' ? d.pattern : 'allow';
  };

  it.each([
    `${MERGE} -iX GET $v`,
    `v="-X PUT -f sha=${HEAD}"; ${MERGE} -iX GET $v`,
    `${MERGE} -iXGET $v`,
    'gh api -iX GET $API/pulls/12/merge',
    'gh api -iX GET repos/$R/pulls/12/merge',
    'gh api repos/$R/pulls/12/merge',
    `${MERGE} -t '-XGET' -iX GET $v`,
    `${MERGE} -H '-XGET' -iXGET $v`,
  ])('V6: with the parser, a word that is not a literal keeps the call a write: %s', async (command) => {
    // Breaks when: a variable, also inside the endpoint, can add a later method and the call still reads as a GET,
    // or a read method that is only an option value counts as a plain GET form.
    expect(await parsed(bash(command))).not.toBe('allow');
    expect(await parsed(pwsh(command))).not.toBe('allow');
  });

  it.each([
    `${MERGE} -X GET`,
    `${MERGE} -iX GET`,
    `${MERGE} -X GET --jq "$q"`,
    `${MERGE} --method GET -H "Authorization: token $T"`,
    `${MERGE} -XGET -H "x: $h"`,
    `${MERGE} --method=GET --jq "$q"`,
    'gh api -X GET repos/$R/pulls/12/merge',
    `${MERGE} -t '-XPUT' -X GET --jq "$q"`,
  ])('V7 control: with the parser, a real GET stays allowed: %s', async (command) => {
    // Breaks when: the rule for V6 refuses a literal read, or a read with a variable that main passes.
    expect(await parsed(bash(command))).toBe('allow');
    expect(await parsed(pwsh(command))).toBe('allow');
  });

  it.each([`-if sha=${HEAD}`, `-iF sha=${HEAD}`])('V9: a field flag in one word with -i makes the call a write: %s', async (field) => {
    // Breaks when: the field test of the raw reader or of the parser read misses a flag that stands after -i.
    expect(verdict(bash(`${MERGE} ${field}`))).toBe('deny');
    expect(await parsed(bash(`c=gh; $c api repos/${REPO}/pulls/12/merge ${field}`))).not.toBe('allow');
  });

  it('V8: each parser rule has its own row', async () => {
    // Breaks when: the parser read takes the first method only, or reads -iXPUT as no method.
    const gh = `c=gh; $c api repos/${REPO}/pulls/12/merge`;
    expect(await parsed(bash(`${gh} -X GET -X PUT -f sha=${HEAD}`))).not.toBe('allow');
    expect(await parsed(bash(`${gh} -iXPUT`))).not.toBe('allow');
  });

  it('V5: the same with the parser, as the live hook runs', async () => {
    // Breaks when: the parser read, or the join of the two reads, takes an option value as the method.
    landTap();
    expect(await parsed(bash(`${MERGE} -t '-XGET' -X PUT -f sha=${HEAD}`))).toBe('merge-raw');
    expect(await parsed(pwsh(`${MERGE} -q '-XGET' -f sha=${HEAD}`))).toBe('merge-raw');
    // Only the parser reads this one.
    expect(await parsed(bash(`c=gh; $c api repos/${REPO}/pulls/12/merge -t '-XGET' -X PUT -f sha=${HEAD}`))).not.toBe('allow');
  });
});
