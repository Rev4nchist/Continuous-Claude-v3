/**
 * The narrow design on BOTH hooks with the REAL reader (no stub): the four live bypasses of counsel 1819 (T1 to T4) and the controls that keep them honest.
 * In a CCv3 checkout feat/mock is stamped (pre-pr-gate) and tapped (decision-gate); feat/other is neither. A command that names feat/other, or hides a
 * second create, must be refused by BOTH hooks. The plain control (one gh api create of feat/mock) must be allowed by both, so no deny here is vacuous.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decide, withParsed, type Deps as DgDeps } from '../decision-gate.js';
import { handle, type Deps as PgDeps } from '../pre-pr-gate.js';
import * as store from '../shared/decisions-store.js';

const REPO = 'Rev4nchist/Continuous-Claude-v3';
const HEAD = 'a'.repeat(40);
const NOW = Date.parse('2026-12-16T15:00:00Z');
const BODY = 'default body\n';
const OPEN_LABEL = 'Open draft PR (Recommended)';
const ROOT = '/repo';
const REMOTES = `fork\thttps://github.com/${REPO}.git (fetch)\nfork\thttps://github.com/${REPO}.git (push)\n`;
const BODY_PATH = resolve('/work/default-body.md');
const BODY_ARG = BODY_PATH.replace(/\\/g, '/');
const CONFIG = JSON.stringify({ decisions: { enforce: true } });
const F = (head: string) => `-f head=${head} -f base=main -f title=t -F draft=true -F body=@${BODY_ARG}`;
const API = `gh api repos/${REPO}/pulls -X POST`;
const OK = `${API} ${F('feat/mock')}`;

let dir = '';
let saved: string | undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cr-hooks-narrow-'));
  saved = process.env.CCV3_DECISIONS_FILE;
  process.env.CCV3_DECISIONS_FILE = join(dir, 'decisions.json');
  const key = `${REPO}@feat/mock`;
  const spec = { header: 'Q', question: 'Q?', options: [{ label: OPEN_LABEL }, { label: 'Other' }] };
  expect(store.offerWrite({ step: 'open-pr', key, head: HEAD, spec }).ok).toBe(true);
  expect(store.decisionRecord({ step: 'open-pr', key, head: HEAD, label: OPEN_LABEL })).toEqual({ ok: true });
});
afterEach(() => {
  if (saved === undefined) delete process.env.CCV3_DECISIONS_FILE; else process.env.CCV3_DECISIONS_FILE = saved;
  rmSync(dir, { recursive: true, force: true });
});

const dgInput = (command: string, tool: string) => ({ session_id: 'cs', tool_name: tool, tool_input: { command }, cwd: ROOT });

function dgDeps(): DgDeps {
  const files: Record<string, string> = { '/repo/review-router.config.json': CONFIG };
  return {
    env: { ...process.env },
    home: '/home/nobody',
    now: () => NOW,
    readFile: (p: string) => files[p.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '')] ?? null,
    git: (_cwd: string, args: string[]) => {
      const a = args.join(' ');
      if (a === 'remote -v') return { status: 0, stdout: REMOTES };
      if (a === 'rev-parse --show-toplevel') return { status: 0, stdout: '/repo\n' };
      if (a === 'branch --show-current') return { status: 0, stdout: 'feat/mock\n' };
      if (a === 'rev-parse feat/mock^{commit}') return { status: 0, stdout: `${HEAD}\n` };
      return { status: 1, stdout: '' };
    },
  } as unknown as DgDeps;
}

function dg(command: string, tool = 'Bash'): string {
  return (decide(dgInput(command, tool), dgDeps()) as { action: string }).action;
}

/** decision-gate as its main() runs it: with the parser's read of the command. */
async function dgParsed(command: string, tool = 'Bash'): Promise<string> {
  const input = dgInput(command, tool);
  const deps = await withParsed(JSON.stringify(input), dgDeps());
  expect(deps.parsed, 'the parser read the command').toBeDefined();
  return (decide(input, deps) as { action: string }).action;
}

function pg(command: string, opts: { gitBroken?: boolean; tool?: string } = {}): string {
  const stamp = JSON.stringify({ head: HEAD, branch: 'feat/mock', at: new Date(NOW - 3_600_000).toISOString(), body_sha256: createHash('sha256').update(BODY).digest('hex'), results: [] });
  const stampPath = `${ROOT}/.claude/cache/pre-pr/stamp.json`;
  const norm = (p: string) => p.replace(/\\/g, '/');
  const deps = {
    git: (cwd: string, args: string[]) => {
      if (opts.gitBroken) throw new Error('git is broken');
      const key = args.join(' ');
      if (key === 'rev-parse --verify --quiet refs/remotes/fork/main') return { status: 0, stdout: '' };
      if (key === 'show refs/remotes/fork/main:review-router.config.json') return { status: 0, stdout: CONFIG };
      if (key === 'rev-parse --show-toplevel') return { status: 0, stdout: `${cwd}\n` };
      if (key === 'remote -v') return { status: 0, stdout: REMOTES };
      if (key === 'worktree list --porcelain') return { status: 0, stdout: '' };
      if (key === 'rev-parse HEAD') return { status: 0, stdout: `${HEAD}\n` };
      if (key === 'branch --show-current') return { status: 0, stdout: 'feat/mock\n' };
      if (key === 'rev-parse feat/mock^{commit}') return { status: 0, stdout: `${HEAD}\n` };
      if (args[0] === 'rev-parse' && args[1]?.endsWith('^{commit}')) return { status: 0, stdout: `${'b'.repeat(40)}\n` };
      return { status: 1, stdout: '' };
    },
    readFile: (p: string) => {
      const n = norm(p);
      if (n === BODY_ARG) return BODY;
      if (n.endsWith(`${ROOT}/review-router.config.json`)) return CONFIG;
      if (n === stampPath) return stamp;
      return null;
    },
    now: () => NOW,
    env: {},
    decisionRead: () => null,
    decisionUse: () => ({ ok: true }),
  } as unknown as PgDeps;
  const out = JSON.parse(handle(JSON.stringify({ tool_name: opts.tool ?? 'Bash', session_id: 'cs-pg', tool_input: { command }, cwd: ROOT }), deps) || '{}');
  return out.hookSpecificOutput?.permissionDecision ?? 'allow';
}

describe('control: the one accepted create passes both hooks', () => {
  it('the plain gh api create of the stamped and tapped branch', () => {
    // Breaks when: the refusals below are vacuous because even the control is refused.
    expect(pg(OK)).toBe('allow');
    expect(dg(OK)).toBe('allow');
    expect(pg(`cd ${ROOT} && ${OK}`)).toBe('allow');
    expect(dg(`cd ${ROOT} && ${OK}`)).toBe('allow');
  });
});

describe('counsel 1819: the four live bypasses are refused by both hooks', () => {
  const OTHER = `-f base=main -f title=t -F draft=true -F body=@${BODY_ARG}`;
  it.each([
    ['T1 git switch before an api create', `git switch feat/other && ${API} ${OTHER}`],
    ['T1 git checkout before an api create', `git checkout feat/other && ${API} ${OTHER}`],
    ['T1 git switch before a headless pr create', `git switch feat/other && gh pr create --draft --title t --body-file ${BODY_ARG}`],
    ['T2 flags between pr and create', `gh pr -R ${REPO} create --draft --head feat/other --body-file ${BODY_ARG}`],
    ['T3 a hidden second create with a query', `${OK}; gh api "repos/${REPO}/pulls?a=1" -X POST ${F('feat/other')}`],
    ['T3 a second create after &&', `${OK} && ${API} ${F('feat/other')}`],
    ['T4 GraphQL after an unexpanded cd', `cd $X && gh api graphql -f query='mutation { createPullRequest(input:{headRefName:"feat/other",baseRefName:"main"}) { pullRequest { number } } }'`],
  ])('%s', (_n, command) => {
    expect(pg(command), 'pre-pr-gate').toBe('deny');
    expect(dg(command), 'decision-gate').toBe('deny');
  });

  it('T4 also when the check itself fails (a git error) and when git is slow', () => {
    // Breaks when: the catch path decides from the old shape test and lets a GraphQL create through.
    const command = `cd $X && gh api graphql -f query='mutation { createPullRequest(input:{headRefName:"feat/other"}) { pullRequest { number } } }'`;
    expect(pg(command, { gitBroken: true })).toBe('deny');
    expect(pg(`gh api graphql -f query='mutation { createPullRequest(input:{headRefName:"feat/other"}) { pullRequest { number } } }'`, { gitBroken: true })).toBe('deny');
  });

  it('a PowerShell reading of T2 is refused too', () => {
    expect(pg(`gh pr -R ${REPO} create --draft --head feat/other --body-file ${BODY_ARG}`, { tool: 'PowerShell' })).toBe('deny');
  });
});

// Seat ruling 12-17, review round 3 on b926b20c5: the aegis payloads (trig.mjs, extra.mjs, hooks.mjs) refused by BOTH hooks, with the real reader.
describe('round 3: the aegis payloads are refused by both hooks', () => {
  const OTHER = F('feat/other');
  it.each([
    ['an env endpoint in quotes', `E=repos/${REPO}/pulls; gh api "$E" -X POST ${OTHER}`],
    ['an env endpoint after &&', `E=repos/${REPO}/pulls && gh api $E ${OTHER}`],
    ['a substitution inside the path', `gh api repos/${REPO}/pul$(echo l)s -X POST ${OTHER}`],
    ['a percent code inside the path', `gh api repos/${REPO}/pul%6cs -X POST ${OTHER}`],
    ['xargs with no endpoint word', `echo repos/${REPO}/pulls | xargs gh api -X POST ${OTHER}`],
    ['a variable as the program', `g=gh; $g api repos/${REPO}/pulls ${OTHER}`],
    ['a brace list of flags', `gh api repos/${REPO}/pulls {-X,POST} {-f,head=feat/other} {-f,base=main}`],
    ['a GraphQL query with a substitution', `gh api graphql -f query="mutation{createPull$(echo Request)(input:{headRefName:\\"feat/other\\"})}"`],
    ['a GraphQL query from a file', 'gh api graphql -F query=@q.graphql -f repositoryId=X'],
    ['a GraphQL request body from a file', 'gh api graphql --input q.json'],
    ['an ANSI-C word as the path', `gh api $'repos/${REPO}/pu\\x6cls' -X POST ${OTHER}`],
  ])('%s', (_n, command) => {
    expect(pg(command), 'pre-pr-gate').toBe('deny');
    expect(dg(command), 'decision-gate').toBe('deny');
  });
  it('PowerShell: a splat and a concatenated path are refused by pre-pr-gate', () => {
    expect(pg(`$a = @('api','repos/${REPO}/pulls','-X','POST','-f','head=feat/other'); gh @a`, { tool: 'PowerShell' })).toBe('deny');
    expect(pg(`gh api ("repos/${REPO}/" + "pulls") -X POST ${OTHER}`, { tool: 'PowerShell' })).toBe('deny');
  });
  it('the false-deny guard: a reply below one pull request and an issue comment stay allowed', () => {
    // Breaks when: any $ beside gh api counts as a create (critic, medium).
    expect(pg(`gh api repos/${REPO}/pulls/$PR/comments/$ID/replies -f body=hi`)).toBe('allow');
    expect(pg(`gh api repos/${REPO}/issues/$N/comments -f body=hi`)).toBe('allow');
    expect(dg(`gh api repos/${REPO}/issues/$N/comments -f body=hi`)).toBe('allow');
  });
});

// Review of 79f86beb2, critic 1: the parser's own create check took an issue comment with a variable number for a create.
describe('decision-gate with the parsed command, as its main() runs it', () => {
  it('controls: the accepted create is allowed and a create of another branch is refused', async () => {
    // Breaks when: the rows below are vacuous because the parsed path allows or refuses everything.
    expect(await dgParsed(OK)).toBe('allow');
    expect(await dgParsed(`${API} ${F('feat/other')}`)).toBe('deny');
  }, 60_000);

  it.each([
    ['an issue comment with a variable number', `gh api repos/${REPO}/issues/$N/comments -f body=hi`],
    ['a reply below one pull request with variables', `gh api repos/${REPO}/pulls/$PR/comments/$ID/replies -f body=hi`],
    ['an issue write with a variable number', `gh api repos/${REPO}/issues/$N -X PATCH -f state=closed`],
    ['a comment body from a variable in double quotes', `gh api repos/${REPO}/issues/$N/comments -f body="$MSG"`],
    ['a comment field in double quotes as a whole', `gh api "repos/${REPO}/issues/\${N}/comments" -f "body=$MSG"`],
  ])('is not a create: %s', async (_n, command) => {
    // Breaks when: any variable in an api path beside a field counts as a create.
    expect(await dgParsed(command)).toBe('allow');
  }, 60_000);

  it.each([
    ['the whole path from a variable', `gh api "$E" -X POST ${F('feat/other')}`],
    ['a variable owner before pulls', `gh api "repos/$O/Continuous-Claude-v3/pulls" -X POST ${F('feat/other')}`],
    ['a dot-dot that leaves the named call', `gh api "repos/${REPO}/issues/$N/../../pulls#x" -X POST ${F('feat/other')}`],
    // aegis on the first version of the fix: a literal tail after an expansion proves no path, because the expansion can end the path.
    ['a default that ends the path', `gh api "repos/${REPO}/\${X-pulls?}/comments" -X POST ${F('feat/other')}`],
    ['a default below pulls', `gh api "repos/${REPO}/pulls/\${N-#}/merge" -X POST ${F('feat/other')}`],
    ['a substitution that ends the path', `gh api "repos/${REPO}/$(printf 'pulls?')/comments" -X POST ${F('feat/other')}`],
    ['a variable that ends the path', `gh api "repos/${REPO}/$P/comments" -X POST ${F('feat/other')}`],
    ['a head on a call that reads as a comment', `gh api repos/${REPO}/issues/$N/comments -X POST ${F('feat/other')}`],
    ['a value the shell may split into fields', `gh api repos/${REPO}/issues/$N/comments -f body=$MSG`],
    // aegis on the second version: gh and the shell have more spellings of a head than a list of bad ones can hold.
    ['a head after -f=', `gh api repos/${REPO}/issues/$N/comments -X POST -f=head=feat/other -f base=main -f title=t`],
    ['a head bundled behind -i', `gh api repos/${REPO}/issues/$N/comments -X POST -ifhead=feat/other -f base=main -f title=t`],
    ['a head key as a glob set', `gh api repos/${REPO}/issues/$N/comments -X POST -f [h]ead=feat-other -f base=main -f title=t`],
    ['a head key with a glob mark', `gh api repos/${REPO}/issues/$N/comments -X POST -f hea?=feat-other -f base=main -f title=t`],
    ['a head key as an array', `gh api repos/${REPO}/issues/$N/comments -X POST -f head[]=feat/other -f base=main -f title=t`],
  ])('stays refused: %s', async (_n, command) => {
    // Breaks when: the false-deny guard lets a path through that can still reach the pull list.
    expect(await dgParsed(command)).toBe('deny');
  }, 60_000);
});

// CLI run 2: the override must not lift an unread create when a folder cannot be read for another reason than "not a repository".
describe('the override beside a folder git cannot read', () => {
  it('is refused', () => {
    // Breaks when: any git failure counts as "no CCv3 checkout here".
    const git = (cwd: string, args: string[]) => {
      if (args.join(' ') !== 'remote -v') return { status: 1, stdout: '' };
      const notRepo = cwd.replace(/\\/g, '/').endsWith('/norepo');
      return { status: 128, stdout: '', stderr: notRepo ? 'fatal: not a git repository' : 'fatal: detected dubious ownership in repository' };
    };
    const deps = { git, readFile: () => null, now: () => NOW, env: { SKIP_PRE_PR_GATE: '1' }, decisionRead: () => null, decisionUse: () => ({ ok: true }) } as unknown as PgDeps;
    // A subshell cd does not last, so the create runs in the cwd. It is unread: the override may not lift it in a folder that may be CCv3.
    const command = '(cd /norepo) && gh pr create --fill';
    const out = JSON.parse(handle(JSON.stringify({ tool_name: 'Bash', session_id: 'cs-pg', tool_input: { command }, cwd: ROOT }), deps) || '{}');
    expect(out.hookSpecificOutput?.permissionDecision ?? 'allow').toBe('deny');
  });
});

describe('ordinary commands are left alone by both hooks', () => {
  it.each([
    'git status',
    'gh pr view 1135 --json title',
    `gh api repos/${REPO}/pulls --jq length`,
    `gh api repos/${REPO}/pulls --jq length 2>$null`,
    `gh api repos/${REPO}/pulls > "$OUT"`,
    `gh api repos/${REPO}/pulls/12/comments -f body=hi`,
    'rg createPullRequest src && gh pr view 1135',
    'ls `\n -l `\n -a',
  ])('%s', (command) => {
    expect(pg(command), 'pre-pr-gate').toBe('allow');
    expect(dg(command), 'decision-gate').toBe('allow');
  });
});
