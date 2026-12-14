/**
 * The ready reader of shared/checkpoint-shapes.ts (cards ready-guard-followups and ccv3-ready-flag-first, one reader).
 * Each row names the source change that turns it red. The five gaps of part B (Known limits) and the flag-first miss of the CCv3 lock:
 *   RF1 a gh flag before pr (gh -R x pr ready 7) is a ready      -> isReadyShape goes back to READY_CLI (the words gh pr ready together)
 *   RF2 gh.exe and a quoted "gh.exe" are a ready                 -> readyCalls and isReadyShape read the raw text, not the normalizeGh text
 *   RF3 data words are not a ready                               -> the reader counts a ready word after any pr word again
 *   RF4 the bare GraphQL identifier in a read command is data     -> READY_GRAPHQL counts anywhere in the text again
 *   RF5 the quoted GraphQL mutation and the brace form still count -> the data-word rule also excuses a gh api, curl or a non-read command
 *   RF6 a backslash line continuation joins the call              -> the reader looks at the raw text only, not the joined views
 *   RF7 --undo keeps its excuse                                    -> the unified reader drops the UNDO test
 */
import { describe, expect, it } from 'vitest';
import { isReadyShape, readyCalls, readyCallsAcrossShells } from '../shared/checkpoint-shapes.js';
import { cpuBest, cpuTimed } from './helpers/cpu-time.js';

// Built at run time: a file that spells the identifier whole would trip the ready lock when an agent runs rg on it.
const MUTATION = 'mark' + 'PullRequestReadyForReview';
const GQL = `gh api graphql -f query='mutation { ${MUTATION}(input: {pullRequestId: "X"}) { clientMutationId } }'`;

describe('RF1 a gh flag before pr is a ready (ccv3-ready-flag-first)', () => {
  const forms = [
    'gh -R owner/name pr ready 7',
    'gh --repo owner/name pr ready 7',
    'gh --repo=owner/name pr ready 7',
    'gh --hostname github.com pr ready 7',
    'gh pr ready 7',
  ];
  it.each(forms)('%s', (c) => {
    expect(isReadyShape(c)).toBe(true);
    expect(readyCalls(c)).toEqual({ total: 1, open: 1 });
  });
});

describe('RF2 gh.exe spellings', () => {
  it.each(['gh.exe pr ready 7', '"gh.exe" pr ready 7', "'gh' pr ready 7", 'gh.exe -R owner/name pr ready 7', 'GH.EXE pr ready 7'])('%s is a ready', (c) => {
    expect(isReadyShape(c)).toBe(true);
    expect(readyCalls(c).open).toBe(1);
  });
  it('two gh.exe calls are two calls', () => {
    expect(readyCalls('gh.exe pr ready 7; gh.exe pr ready 8')).toEqual({ total: 2, open: 2 });
  });
});

describe('RF3 data words are not a ready', () => {
  it.each([
    'gh pr list --search ready',
    'gh pr list -S "ready for review"',
    'gh pr view 7 --json isDraft,ready',
    'gh pr view 7 --json ready --jq .ready',
    'gh pr edit 7 --add-label "ready"',
    'gh pr edit 7 --add-label ready',
    'gh pr comment 7 --body ready',
    'gh pr comment 7 --body "ready now"',
    'gh issue list --label ready',
    'gh pr checks 7 --watch ready',
    'gh pr list -R owner/name --label ready',
  ])('%s', (c) => {
    expect(isReadyShape(c), c).toBe(false);
    expect(readyCalls(c), c).toEqual({ total: 0, open: 0 });
  });
  it('a ready beside a data word is still one ready', () => {
    expect(readyCalls('gh pr list --search ready; gh pr ready 7')).toEqual({ total: 1, open: 1 });
  });
});

describe('RF4 the bare GraphQL identifier in a read command is data', () => {
  it.each([
    `rg ${MUTATION} .claude/hooks/src`,
    `rg -n ${MUTATION} .claude/hooks/src | head -5`,
    `grep -rn ${MUTATION} .`,
    `Select-String -Path x.ts -Pattern ${MUTATION}`,
    `git grep ${MUTATION}`,
    `cat notes.md; rg ${MUTATION} src`,
  ])('%s', (c) => {
    expect(isReadyShape(c), c).toBe(false);
    expect(readyCalls(c), c).toEqual({ total: 0, open: 0 });
  });
});

describe('RF5 the quoted GraphQL mutation and the brace form still count', () => {
  it.each([
    GQL,
    `gh api graphql -f query="mutation { ${MUTATION}(input: {pullRequestId: \\"X\\"}) { clientMutationId } }"`,
    `rg ${MUTATION} src | gh api graphql --input -`,
    `echo ${MUTATION} | gh api graphql --input -`,
    `curl -s -X POST https://api.github.com/graphql -d '{"query":"mutation { ${MUTATION}(input:{}) {x} }"}'`,
    `node run.js ${MUTATION}`,
    `rg ${MUTATION} src; gh api graphql -f query='${MUTATION}'`,
    'gh pr {ready,view} 8',
    'gh -R owner/name pr {ready,view} 8',
  ])('%s', (c) => {
    expect(isReadyShape(c), c).toBe(true);
    expect(readyCalls(c).open, c).toBeGreaterThan(0);
  });
});

describe('RF6 a continuation joins the call for a reader that does not know the shell (decision-gate)', () => {
  it.each(['gh pr \\\nready 7', 'gh \\\npr ready 7', 'gh pr ready \\\n7', 'gh -R owner/name \\\npr ready 7', 'gh pr \\\r\nready 7'])('%j is a ready', (c) => {
    expect(readyCallsAcrossShells(c).open, c).toBe(1);
  });
  it('a PowerShell backtick continuation joins too', () => {
    expect(readyCallsAcrossShells('gh pr `\nready 7').open).toBe(1);
  });
  it('the shell-blind reading is stricter only: readyCalls keeps the text as given (the shapes CLI contract C3)', () => {
    expect(readyCalls('gh pr \\\nready 7').open).toBe(0);
  });
  it('a continuation does not hide a second call', () => {
    expect(readyCallsAcrossShells('gh pr ready 7; gh pr \\\nready 8')).toEqual({ total: 2, open: 2 });
  });
});

/**
 * RF8 (CodeRabbit CLI run 1 on 8e69bacb, minor): READY_ANY nested two lazy word groups, and a word could be the word pr, so one gh paired with many later pr words:
 * "gh pr " repeated 2000 times took 75 s. Change that breaks it: the first word group may match the word pr again.
 */
describe('RF8 one long line of gh and pr words is read in linear-ish time', () => {
  it.each([['gh pr ', 2000], ['gh -R a/b ', 2000], ['gh pr list ', 2000], ['gh pr x ', 2000]])('%j repeated %i times reads in under 1.5 s and is no ready', (unit, n) => {
    const line = unit.repeat(n);
    // CPU time, the least of 3: wall time grew with the load of the machine (1777 ms under a full run) although the code did not change.
    let calls: ReturnType<typeof readyCalls> | undefined;
    const ms = cpuBest(() => cpuTimed(() => { calls = readyCalls(line); }).ms);
    expect(ms, 'CPU ms').toBeLessThan(1500);
    expect(calls).toEqual({ total: 0, open: 0 });
  });
  it('the same line with a ready at the end is still one ready', () => {
    const line = 'gh pr x '.repeat(2000) + 'gh pr ready 7';
    const t0 = Date.now();
    expect(readyCalls(line).open).toBeGreaterThanOrEqual(1);
    expect(Date.now() - t0, 'ms').toBeLessThan(1500);
  });
});

describe('RF7 --undo keeps its excuse', () => {
  it.each(['gh pr ready 7 --undo', 'gh -R owner/name pr ready 7 --undo', 'gh.exe pr ready 7 --undo'])('%s is no open ready', (c) => {
    expect(isReadyShape(c), c).toBe(false);
    expect(readyCalls(c)).toEqual({ total: 1, open: 0 });
  });
  it('--undo=false is a ready, and an undo in another segment excuses nothing', () => {
    expect(isReadyShape('gh pr ready 7 --undo=false')).toBe(true);
    expect(isReadyShape('gh pr ready 7; echo --undo')).toBe(true);
  });
});
