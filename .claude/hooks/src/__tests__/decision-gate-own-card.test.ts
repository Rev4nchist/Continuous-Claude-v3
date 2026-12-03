/**
 * Card push-gate-warn-faults (seat ruling 2026-12-02, option B). A CCv3 push of the branch of a card THIS session holds passes with no ship decision.
 * 95 percent of the 556 ship warnings of 7 days were sessions pushing their own card (guard-decisions.jsonl, 2026-12-02). The hook reads the held lanes
 * from the lane shim (`mine --json --as <session>`); a failure, a timeout or a bad answer means no exception (the ship rule stands). Each group names
 * the change that turns it red:
 *   U  ownCardBranch: <prefix>/<lane> and <prefix>/<lane>-<n> match; a longer lane id, a re- lane, the re/ prefix, a bare name and a letter suffix do not
 *                                                              -> the match is loosened to a prefix test, or the re- and re/ exclusions go
 *   R  readHeldLanes through a stub shim: ids of this session only; a bad answer, an exit 1, a timeout, an empty answer give null
 *                                                              -> a failure reads as "holds nothing" with a throw, or the timeout is dropped
 *   D  decide(): the exception in the push rule, with enforcePush ON so a missing exception is a deny
 *                                                              -> the exception is dropped, or widens to origin, force, re- or another card
 * Every lane id here is made up.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decide, type Deps } from '../decision-gate.js';
import { ownCardBranch, readHeldLanes } from '../shared/held-lanes.js';

const REPO = 'Rev4nchist/Continuous-Claude-v3';
const HEAD = 'a'.repeat(40);
const TREE = 't'.repeat(40);
let root = '';
const SID = 'own-card-test-session';

beforeAll(() => { root = mkdtempSync(join(tmpdir(), 'own-card-')); });
afterAll(() => { if (root !== '') rmSync(root, { recursive: true, force: true }); });

describe('U ownCardBranch', () => {
  it.each([
    ['prefix/lane', 'coord/my-card', ['my-card'], true],
    ['prefix/lane-n (app-pr-ready-land-4 style)', 'card/my-card-4', ['my-card'], true],
    ['prefix/lane-n with two digits', 'coord/my-card-12', ['my-card'], true],
    ['one of two held lanes', 'coord/second-card', ['my-card', 'second-card'], true],
    ['a lane id that is a PREFIX of the branch lane id', 'coord/app-pr-ready-land', ['app-pr'], false],
    ['a lane id that is a prefix, with a digit tail', 'coord/app-pr-ready-land-4', ['app-pr'], false],
    ['a letter suffix', 'coord/my-card-x', ['my-card'], false],
    ['a dash with no number', 'coord/my-card-', ['my-card'], false],
    ['a re- lane', 'coord/re-p4-wire', ['re-p4-wire'], false],
    ['a re- lane on a re/ branch', 're/re-p4-wire', ['re-p4-wire'], false],
    ['the re/ prefix with a plain lane', 're/my-card', ['my-card'], false],
    ['no prefix', 'my-card', ['my-card'], false],
    ['another card', 'coord/other-card', ['my-card'], false],
    ['no held lane', 'coord/my-card', [], false],
    ['a nested branch path', 'coord/sub/my-card', ['my-card'], false],
    ['main', 'main', ['my-card'], false],
  ])('%s', (_n, branch, held, want) => {
    expect(ownCardBranch(branch, held)).toBe(want);
  });
});

function stub(name: string, body: string): string {
  const p = join(root, `${name}.mjs`);
  writeFileSync(p, body);
  return p;
}
const lane = (id: string, owner = SID) => ({ id, owner_session_id: owner, state: 'active' });

describe('R readHeldLanes', () => {
  it('R1: the ids this session holds, from `mine --json --as <session>`', () => {
    const shim = stub('r1', `console.log(JSON.stringify(process.argv.slice(2).join(' ') === 'mine --json --as ${SID} --project continuous-claude' ? ${JSON.stringify([lane('my-card'), lane('second-card')])} : []))`);
    expect(readHeldLanes(SID, process.env, { shim })).toEqual(['my-card', 'second-card']);
  });
  it('R2: a lane that another session owns is left out', () => {
    const shim = stub('r2', `console.log(JSON.stringify(${JSON.stringify([lane('my-card'), lane('theirs', 'someone-else')])}))`);
    expect(readHeldLanes(SID, process.env, { shim })).toEqual(['my-card']);
  });
  it('R3: bad JSON, a non-array, an exit 1 and an empty answer are null', () => {
    expect(readHeldLanes(SID, process.env, { shim: stub('r3a', 'console.log("not json {")') })).toBeNull();
    expect(readHeldLanes(SID, process.env, { shim: stub('r3b', 'console.log(JSON.stringify({ id: "my-card" }))') })).toBeNull();
    expect(readHeldLanes(SID, process.env, { shim: stub('r3c', 'process.exit(1)') })).toBeNull();
    expect(readHeldLanes(SID, process.env, { shim: stub('r3d', '') })).toBeNull();
    expect(readHeldLanes(SID, process.env, { shim: join(root, 'missing-shim.mjs') })).toBeNull();
  });
  it('R4: a shim that outlives the timeout is null, and the call returns near the timeout', () => {
    const shim = stub('r4', 'setTimeout(() => console.log("[]"), 6000)');
    const t0 = Date.now();
    expect(readHeldLanes(SID, process.env, { shim, timeoutMs: 400 })).toBeNull();
    expect(Date.now() - t0).toBeLessThan(3000);
  });
  it('R5: an empty list is an empty list, not null (the session holds no lane)', () => {
    expect(readHeldLanes(SID, process.env, { shim: stub('r5', 'console.log("[]")') })).toEqual([]);
  });
  it('R6: no session id is null and runs nothing', () => {
    expect(readHeldLanes('', process.env, { shim: stub('r6', 'console.log(JSON.stringify([{id:"x"}]))') })).toBeNull();
  });
});

interface World { branch?: string; held?: (() => string[] | null); calls?: number[] }
function deps(w: World = {}): Deps {
  const config = JSON.stringify({ decisions: { enforce: true, enforcePush: true } });
  const branch = w.branch ?? 'coord/my-card';
  return {
    env: { ...process.env, CCV3_DECISIONS_FILE: join(root, 'decisions.json') },
    home: '/home/nobody',
    readFile: (p: string) => (p.replace(/\\/g, '/') === '/repo/review-router.config.json' ? config : null),
    git: (_cwd: string, args: string[]) => {
      const a = args.join(' ');
      if (a === 'remote -v') return { status: 0, stdout: `fork\thttps://github.com/${REPO}.git (push)\norigin\thttps://github.com/parcadei/Continuous-Claude-v3.git (push)\n` };
      if (a === 'rev-parse --show-toplevel') return { status: 0, stdout: '/repo\n' };
      if (a === 'branch --show-current') return { status: 0, stdout: `${branch}\n` };
      if (a === 'rev-parse --abbrev-ref @{push}') return { status: 128, stdout: '' };
      if (/^rev-parse (.+)\^\{commit\}$/.test(a)) return { status: 0, stdout: `${HEAD}\n` };
      if (/^rev-parse (.+)\^\{tree\}$/.test(a)) return { status: 0, stdout: `${TREE}\n` };
      if (a === 'write-tree') return { status: 128, stdout: '' };
      if (args[0] === 'for-each-ref') return { status: 0, stdout: '' };
      return { status: 1, stdout: '' };
    },
    // No holdoutIds and answerKeyHits seams: the push scan is a separate rule that runs before the exception and has its own file (decision-gate-push-blocks.test.ts).
    ...(w.held ? { heldLanes: () => { w.calls?.push(1); return w.held!(); } } : {}),
  } as unknown as Deps;
}
const bash = (command: string) => ({ tool_name: 'Bash', tool_input: { command }, cwd: '/repo', session_id: SID });
const pwsh = (command: string) => ({ tool_name: 'PowerShell', tool_input: { command }, cwd: '/repo', session_id: SID });
const allowed = (command: string, w: World, tool: 'bash' | 'pwsh' = 'bash') => {
  const d = decide(tool === 'bash' ? bash(command) : pwsh(command), deps(w));
  return d.action === 'allow' && !('warn' in d && d.warn);
};
const denied = (command: string, w: World) => decide(bash(command), deps(w)).action === 'deny';

describe('D the own-card exception in the push rule (enforcePush ON)', () => {
  it('D1: a push of the branch of a held card passes with no ship decision', () => {
    expect(allowed('git push fork coord/my-card', { held: () => ['my-card'] })).toBe(true);
  });
  it('D2: the same push with no held lane is denied (the ship rule stands)', () => {
    expect(denied('git push fork coord/my-card', { held: () => [] })).toBe(true);
  });
  it('D3: a shim failure (null) is no exception', () => {
    expect(denied('git push fork coord/my-card', { held: () => null })).toBe(true);
  });
  it('D4: a heldLanes that throws is no exception and does not throw', () => {
    expect(denied('git push fork coord/my-card', { held: () => { throw new Error('shim exploded'); } })).toBe(true);
  });
  it('D5: no seam at all is no exception', () => {
    expect(denied('git push fork coord/my-card', {})).toBe(true);
  });
  it('D6: -<n> suffix of a held card passes, another card does not, a longer lane id does not', () => {
    expect(allowed('git push fork coord/my-card-4', { branch: 'coord/my-card-4', held: () => ['my-card'] })).toBe(true);
    expect(denied('git push fork coord/other-card', { branch: 'coord/other-card', held: () => ['my-card'] })).toBe(true);
    expect(denied('git push fork coord/my-card-ready', { branch: 'coord/my-card-ready', held: () => ['my-card'] })).toBe(true);
  });
  it('D7: a re- card keeps the tap', () => {
    expect(denied('git push fork coord/re-p4-wire', { branch: 'coord/re-p4-wire', held: () => ['re-p4-wire'] })).toBe(true);
    expect(denied('git push fork re/re-p4-wire', { branch: 're/re-p4-wire', held: () => ['re-p4-wire'] })).toBe(true);
  });
  it('D8: origin and a force push stay denied for a held card', () => {
    expect(denied('git push origin coord/my-card', { held: () => ['my-card'] })).toBe(true);
    expect(denied('git push --force fork coord/my-card', { held: () => ['my-card'] })).toBe(true);
    expect(denied('git push -f fork coord/my-card', { held: () => ['my-card'] })).toBe(true);
  });
  it('D9: the shim is not read for a push to origin or for a non-push command (no cost where no exception can apply)', () => {
    const calls: number[] = [];
    decide(bash('git push origin coord/my-card'), deps({ held: () => ['my-card'], calls }));
    decide(bash('git status'), deps({ held: () => ['my-card'], calls }));
    expect(calls.length).toBe(0);
  });
  it('D10: git-safe push and a commit-then-push of a held card pass (the two flows sessions use)', () => {
    const w: World = { held: () => ['my-card'] };
    expect(allowed('pwsh -File scripts/git-safe.ps1 push fork coord/my-card', w, 'pwsh')).toBe(true);
    expect(allowed('git commit -F m.txt && git push fork coord/my-card', w)).toBe(true);
  });
  // Card push-gate-heads-prefix: a heads/ or refs/heads/ spelling names the same branch.
  it('H1: heads/<prefix>/<held card> and refs/heads/<prefix>/<held card> pass; heads/ of a card not held does not', () => {
    const w: World = { held: () => ['my-card'] };
    expect(allowed('git push fork heads/coord/my-card', w)).toBe(true);
    expect(allowed('git push fork refs/heads/coord/my-card-4', w)).toBe(true);
    expect(denied('git push fork heads/coord/other-card', { held: () => ['my-card'] })).toBe(true);
  });
  it('H2: heads/re/<card> and refs/heads/re/<card> keep the tap, even for a held card', () => {
    const w: World = { held: () => ['my-card', 're-p4-wire'] };
    expect(denied('git push fork heads/re/my-card', w)).toBe(true);
    expect(denied('git push fork refs/heads/re/re-p4-wire', w)).toBe(true);
  });
  it('H3: a third path segment after the held card still keeps the tap', () => {
    expect(denied('git push fork heads/coord/my-card/extra', { held: () => ['my-card'] })).toBe(true);
    expect(denied('git push fork refs/heads/coord/my-card/extra', { held: () => ['my-card'] })).toBe(true);
  });
  // Card push-gate-eval-word: eval inside a ref name is no eval command word.
  it('E1: a held card whose id holds the word eval (card/factory-eval) reaches the own-card rule in all three spellings', () => {
    const w: World = { branch: 'card/factory-eval', held: () => ['factory-eval'] };
    expect(allowed('git push fork card/factory-eval', w)).toBe(true);
    expect(allowed('git push fork heads/card/factory-eval', w)).toBe(true);
    expect(allowed('git push fork refs/heads/card/factory-eval', w)).toBe(true);
  });
  it('E2: a ref that ends or starts with eval or iex is no command word, a card not held still warns', () => {
    const w: World = { branch: 'card/eval-gate', held: () => ['eval-gate'] };
    expect(allowed('git push fork card/eval-gate', w)).toBe(true);
    expect(allowed('git push fork card/gate-iex', { branch: 'card/gate-iex', held: () => ['gate-iex'] })).toBe(true);
    expect(denied('git push fork heads/card/factory-eval', { branch: 'card/factory-eval', held: () => ['other-card'] })).toBe(true);
  });
  it('E3: eval and sh -c forms of a push stay refused for a held card (fail closed)', () => {
    const w: World = { held: () => ['my-card'] };
    expect(denied('eval git push fork coord/my-card', w)).toBe(true);
    expect(denied('eval "git push fork coord/my-card"', w)).toBe(true);
    expect(denied("sh -c 'git push fork coord/my-card'", w)).toBe(true);
    expect(denied('bash -c "git push fork coord/my-card"', w)).toBe(true);
    expect(denied('echo x; eval git push fork coord/my-card', w)).toBe(true);
    expect(denied('git push fork coord/my-card; eval git push fork coord/my-card', w)).toBe(true);
  });
});
