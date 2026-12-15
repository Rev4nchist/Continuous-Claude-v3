/**
 * Card decision-gate-deny-command-log (P1, Dave's tap 2026-11-29 from the guard-block pass C1). A decision-gate deny row of guard-decisions.jsonl carried no command, so a false
 * refusal could not be told from a real stop. The BUILT hook is fed real payloads in a throwaway CCv3 checkout; the guard log is a temp file. Each group names the change that turns it red:
 *   DL1 a deny row holds a command head with digit runs written N                 -> the deny rows pass no command to logGuardDecision
 *   DL2 a 7 to 40 character hex run is written <sha>                              -> the sha mask is dropped
 *   DL3 the head is at most 80 characters (guard-log's cut; the card text said 100, the seat ruled 80 so no shared guard changes) -> the head is cut longer or not at all
 *   DL4 a listed id in the command: the row holds NO command, and the id is nowhere in the log -> the id scan runs after the head is built, or not on the raw text
 *   DL5 the id list cannot be read: the row holds no command (fail closed)       -> an unreadable list logs the head anyway
 *   DL6 the deny itself and its reason (the rule name) are unchanged; an allow writes no row; a secret-shaped token is masked -> the log write changes what the gate says, or skips guard-log's mask
 *   DL7 the too-big deny row holds a head too                                      -> tooBigOut keeps logging no command
 * Every id here is made up.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { denyCommandHead, realDeps } from '../decision-gate.js';

const HERE = dirname(fileURLToPath(import.meta.url));
// DGL_DIST points the run at another built hook: the mutation proof of the card deny-command-head-flake feeds a hook that always drops the command.
const BUILT_HOOK = join(resolve(HERE, '..', '..', '..', '..'), '.claude', 'hooks', 'dist', 'decision-gate.mjs');
const hookPath = (): string => process.env.DGL_DIST ?? BUILT_HOOK; // read at each run: DL9's real-path row feeds a stub hook
const REPO = 'Rev4nchist/Continuous-Claude-v3';
const LISTED = '12345678'; // a made-up listed comment id: eight digits, so it counts anywhere in a text
const MERGE = `gh pr merge 4242 --squash --repo ${REPO}`;

let probe = '';
let logFile = '';
let storeFile = '';
const gitIn = (...args: string[]): void => {
  const r = spawnSync('git', args, { cwd: probe, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
};
let probeHasIdList = false;
function makeProbe(withIdList: boolean): void {
  probeHasIdList = withIdList;
  probe = mkdtempSync(join(tmpdir(), 'dgl-probe-'));
  gitIn('init', '-q', '-b', 'probe/deny-head');
  gitIn('config', 'user.email', 't@example.invalid');
  gitIn('config', 'user.name', 't');
  gitIn('remote', 'add', 'fork', `https://github.com/${REPO}.git`);
  writeFileSync(join(probe, 'review-router.config.json'), JSON.stringify({ decisions: { enforce: true, enforcePush: true } }));
  if (withIdList) {
    mkdirSync(join(probe, '.claudedocs'), { recursive: true });
    mkdirSync(join(probe, 'scripts', 'eval', 'review-eval'), { recursive: true });
    writeFileSync(join(probe, '.claudedocs', '2026-11-01-pr-review-dataset.json'), JSON.stringify({ prs: [{ pr: 9101 }], findings: [{ pr: 9101, comment_id: Number(LISTED), round: 'abc1234' }] }));
    writeFileSync(join(probe, 'scripts', 'eval', 'review-eval', 'config.json'), JSON.stringify({}));
  }
  gitIn('add', '.');
  gitIn('commit', '-q', '-m', 'probe');
}
beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), 'dgl-log-'));
  logFile = join(dir, 'guard.jsonl');
  storeFile = join(dir, 'decisions.json');
});
afterEach(() => {
  if (probe !== '') { rmSync(probe, { recursive: true, force: true }); probe = ''; }
  if (logFile !== '') { rmSync(dirname(logFile), { recursive: true, force: true }); logFile = ''; }
});

type Row = { hook: string; decision: string; reason: string; command?: string; tool: string; source: string };
/** The hook's stdout decision, and every row it wrote to the temp guard log. A hook that did not run is a test failure, never an allow. */
function ask(command: string, tool = 'Bash'): { denied: boolean; why: string; rows: Row[]; text: string } {
  const payload = JSON.stringify({ tool_name: tool, tool_input: { command }, cwd: probe, session_id: 's-deny-head' });
  const env: NodeJS.ProcessEnv = { ...process.env, CCV3_DECISIONS_FILE: storeFile, CCV3_GUARD_DECISIONS_LOG: logFile };
  delete env.VITEST;
  const r = spawnSync('node', [hookPath()], { input: payload, encoding: 'utf8', windowsHide: true, env });
  expect(r.error, 'the hook did not start').toBeUndefined();
  expect(r.status, `exit code; stderr: ${r.stderr}`).toBe(0);
  const out = JSON.parse(r.stdout) as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } };
  const text = existsSync(logFile) ? readFileSync(logFile, 'utf8') : '';
  const rows = text.split('\n').filter(Boolean).map((l) => JSON.parse(l) as Row);
  return { denied: out.hookSpecificOutput?.permissionDecision === 'deny', why: out.hookSpecificOutput?.permissionDecisionReason ?? '', rows, text };
}
const denyRow = (rows: Row[]): Row | undefined => rows.find((r) => r.hook === 'decision-gate' && r.decision === 'deny');

/**
 * Card deny-command-head-flake: under a full pre-pr the hook child's git rev-parse can pass its 2000 ms bound (decision-gate.ts:277), holdoutIds throws and the deny row
 * is written with no command (the designed fail-closed path, DL5). Only a deny row that EXISTS, in a probe that HAS an id list, with NO command is run again, at most
 * RETRY_RUNS runs in all. Any other answer is returned at once, and a command missing on every run is returned as it is, so the test still fails.
 */
const RETRY_RUNS = 3;
function retryForHead<T extends { rows: Row[] }>(run: () => T, hasIdList: boolean, tag: string, log: (line: string) => void = console.log): T {
  for (let attempt = 1; ; attempt++) {
    const t0 = Date.now();
    const got = run();
    const row = denyRow(got.rows);
    if (!hasIdList || row === undefined || row.command !== undefined || attempt >= RETRY_RUNS) return got;
    log(`${tag} retry ${attempt} of ${RETRY_RUNS - 1} after ${Date.now() - t0} ms: the deny row has no command`);
  }
}
/** ask() for a test that expects a command in the deny row (DL1, DL2, DL3, DL7). DL4 and DL5 expect none and call ask() once. */
// The guard log is cleared before each run: every run appends to it and denyRow reads the first deny row, so a retry would keep reading the first run's row (CLI review, run 1).
const askHead = (command: string, tag: string): ReturnType<typeof ask> => retryForHead(() => { rmSync(logFile, { force: true }); return ask(command); }, probeHasIdList, tag);

describe('DL1 a deny row holds a command head, digit runs written N', () => {
  it('a merge with no tap is denied and the row names the command with N for the PR number', () => {
    makeProbe(true);
    const a = askHead(MERGE, 'DL1');
    expect(a.denied, `the merge must be denied: ${a.why}`).toBe(true);
    const row = denyRow(a.rows);
    expect(row, 'a deny row').toBeDefined();
    // Every digit run is N, the one in the repo name too (RevNnchist, vN): the seat ruling is digits to N, with no word-aware rule to grow.
    expect(row?.command).toBe('gh pr merge N --squash --repo RevNnchist/Continuous-Claude-vN');
    expect(a.text, 'the PR number is nowhere in the log').not.toContain('4242');
  });
});

describe('DL2 a hex run of 7 to 40 characters is written <sha>', () => {
  // A run of 32 or more opaque characters is masked to *** by guard-log's shared mask, which now runs first; shorter runs reach the <sha> step.
  it.each([
    ['ab12cd34ef56', '<sha>'],
    ['ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12', '***'],
  ])('a sha in the command never reaches the log: %s', (sha, written) => {
    makeProbe(true);
    const a = askHead(`gh pr merge 4242 --match-head-commit ${sha}`, 'DL2');
    expect(a.denied).toBe(true);
    expect(denyRow(a.rows)?.command).toBe(`gh pr merge N --match-head-commit ${written}`);
    expect(a.text).not.toContain(sha.slice(0, 12));
  });
});

describe('DL3 the head is at most 80 characters (guard-log cut)', () => {
  it('a long command is cut', () => {
    makeProbe(true);
    const a = askHead(`${MERGE} --body ${'long words here '.repeat(20)}`, 'DL3');
    expect(a.denied).toBe(true);
    const cmd = denyRow(a.rows)?.command;
    expect(cmd, 'a head').toBeDefined();
    expect((cmd ?? '').length).toBeLessThanOrEqual(80);
    expect(cmd).toContain('gh pr merge N');
  });
});

describe('DL4 a listed id in the command: no command in the row, the id nowhere in the log', () => {
  it.each([[`${MERGE} --body note ${LISTED}`], [`gh pr merge 4242 --repo ${REPO} # abc1234 and 9101:${LISTED}`]])('%s', (cmd) => {
    makeProbe(true);
    const a = ask(cmd);
    expect(a.denied).toBe(true);
    const row = denyRow(a.rows);
    expect(row, 'a deny row is still written').toBeDefined();
    expect(row?.command, 'no command on a listed-id hit').toBeUndefined();
    expect(a.text).not.toContain(LISTED);
    expect(a.text).not.toContain('abc1234');
  });
});

describe('DL5 the id list cannot be read: no command (fail closed)', () => {
  it('a checkout with no dataset logs the deny with no head', () => {
    makeProbe(false);
    const a = ask(MERGE);
    expect(a.denied).toBe(true);
    const row = denyRow(a.rows);
    expect(row, 'a deny row is still written').toBeDefined();
    expect(row?.command).toBeUndefined();
  });
});

describe('DL6 the deny and its reason are unchanged; an allow writes no row; a secret is masked', () => {
  it('the row reason is the rule name and the stdout still denies with the same text', () => {
    makeProbe(true);
    const a = ask(MERGE);
    const row = denyRow(a.rows);
    expect(a.denied).toBe(true);
    expect(row?.reason).toMatch(/^[a-z0-9-]+$/);
    expect(a.why).toContain('BLOCKED (decision-gate)');
  });
  it('a command the gate allows writes no deny row', () => {
    makeProbe(true);
    const a = ask('git status');
    expect(a.denied).toBe(false);
    expect(denyRow(a.rows)).toBeUndefined();
  });
  it('a token in the command is masked by guard-log before the cut', () => {
    makeProbe(true);
    const a = ask(`${MERGE} --body ghp_${'A'.repeat(24)}`);
    expect(a.denied).toBe(true);
    expect(a.text).not.toContain('A'.repeat(12));
  });
  it('a letter run with one digit is masked before the digit becomes N (CR major, run 1)', () => {
    makeProbe(true);
    // 31 letters and a single digit: guard-log's opaque-run mask needs a digit, so a digit step that runs first would hide the token from it.
    // The token comes first so the 80-character cut keeps all of it.
    const a = ask(`gh pr merge 4242 --body ${'Z'.repeat(31)}7 --repo ${REPO}`);
    expect(a.denied).toBe(true);
    expect(denyRow(a.rows)?.command, 'a head is still logged').toContain('gh pr merge N');
    expect(a.text).not.toContain('Z'.repeat(12));
  });
});

describe('DL7 the too-big deny row holds a head too', () => {
  it('a text over the character limit that names a merge is denied and the row has a head', () => {
    makeProbe(true);
    const a = askHead(`${MERGE} --body ${'x'.repeat(31000)}`, 'DL7');
    expect(a.denied).toBe(true);
    expect(a.why).toContain('too big');
    const row = a.rows.find((r) => r.hook === 'decision-gate' && r.decision === 'deny' && r.reason === 'too-big');
    expect(row, 'a too-big row').toBeDefined();
    expect(row?.command).toContain('gh pr merge N');
    expect((row?.command ?? '').length).toBeLessThanOrEqual(80);
  });
});

// Card deny-command-head-flake (seat ruling 12-13): DL1, DL2, DL3 and DL7 lost the command of the deny row under a full pre-pr (4 ledger rows in 7 days, retry pass 10.7 to 13.6 s,
// 1.3 s alone). The built hook gives its git rev-parse GIT_TIMEOUT_MS = 2000 (decision-gate.ts:277, :4914); a slow git start throws in makeGit (:4920), holdoutIds throws and denyCommandHead returns undefined (:4551).
// The test cannot lengthen the child's bound, so these groups run the hook again, at most 3 runs, only for a deny row WITH NO command in a probe that HAS an id list.
//   DL8 the cause: a git read that times out drops the command                              -> realDeps or denyCommandHead stops failing closed on a git timeout
//   DL9 the retry: a row that lost its command is run again, one printed line per retry     -> retryForHead never retries, or retries silently
//   DL10 the limits: no row, a row with a command, or a probe with no id list run once      -> the retry widens (it would hide DL4 or DL5)
describe('DL8 a git read that times out drops the command (the cause of the ledger rows)', () => {
  it('denyCommandHead returns undefined when the rev-parse times out, and the head when it does not', () => {
    makeProbe(true);
    const input = { tool_name: 'Bash', tool_input: { command: MERGE }, cwd: probe, session_id: 's-deny-head' };
    const timedOut = realDeps({ spawn: () => ({ status: null, stdout: '', error: Object.assign(new Error('spawnSync git ETIMEDOUT'), { code: 'ETIMEDOUT' }) }) });
    expect(denyCommandHead(input, timedOut), 'a timed-out git read: no command (fail closed)').toBeUndefined();
    // The control gets an injected git answer (the probe's own .git dir), never a real git start: a real one can pass the 2000 ms bound under load (CLI review, run 1).
    const answers = realDeps({ spawn: () => ({ status: 0, stdout: `${join(probe, '.git')}\n` }) });
    expect(denyCommandHead(input, answers), 'the same call with a git that answers').toBe('gh pr merge N --squash --repo RevNnchist/Continuous-Claude-vN');
  });
});

describe('DL9 a row that lost its command is run again, one line per retry', () => {
  const row = (command?: string): Row => ({ hook: 'decision-gate', decision: 'deny', reason: 'merge-no-tap', tool: 'Bash', source: 'live', ...(command === undefined ? {} : { command }) });
  it('two runs without a command, the third with one: three runs, two printed lines, the third answer', () => {
    const answers = [[row()], [row()], [row('gh pr merge N')]];
    const lines: string[] = [];
    let n = 0;
    const got = retryForHead(() => ({ rows: answers[n++] }), true, 'DL9', (l) => lines.push(l));
    expect(n).toBe(3);
    expect(denyRow(got.rows)?.command).toBe('gh pr merge N');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^DL9 retry 1 of 2 after \d+ ms: the deny row has no command$/);
    expect(lines[1]).toMatch(/^DL9 retry 2 of 2 after \d+ ms: the deny row has no command$/);
  });
  it('a command missing on all 3 runs is returned as it is, so the test still fails (mutation: the hook always drops it)', () => {
    let n = 0;
    const lines: string[] = [];
    const got = retryForHead(() => { n++; return { rows: [row()] }; }, true, 'DL9', (l) => lines.push(l));
    expect(denyRow(got.rows)?.command, 'the loss is not hidden').toBeUndefined();
    expect(n).toBe(3);
    expect(lines).toHaveLength(2);
  });
  // CR minor 3 (run 1, head a70bf6fb): the rows above feed retryForHead stubs. This one runs the real ask() and askHead through a stub hook that appends its rows to the
  // guard log, as the built hook does: run 1 writes a deny row with no command, run 2 one with a command. A log that is not cleared between runs keeps the first row first.
  it('the real ask() path: a hook that recovers on the second run gives the recovered row alone', () => {
    makeProbe(true);
    const stub = join(dirname(logFile), 'stub-hook.cjs');
    writeFileSync(stub, [
      "const fs = require('fs');",
      "const log = process.env.CCV3_GUARD_DECISIONS_LOG; const counter = log + '.n';",
      "let n = 0; try { n = Number(fs.readFileSync(counter, 'utf8')); } catch { n = 0; }",
      "n += 1; fs.writeFileSync(counter, String(n));",
      "const row = { hook: 'decision-gate', decision: 'deny', reason: 'merge-no-tap', tool: 'Bash', source: 'live' };",
      "if (n >= 2) row.command = 'gh pr merge N';",
      "fs.appendFileSync(log, JSON.stringify(row) + '\\n');",
      "process.stdout.write(JSON.stringify({ hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: 'BLOCKED (decision-gate): stub' } }));",
    ].join('\n'));
    const before = process.env.DGL_DIST;
    process.env.DGL_DIST = stub;
    try {
      const got = askHead(MERGE, 'DL9');
      expect(denyRow(got.rows)?.command, 'the recovered command is read').toBe('gh pr merge N');
      expect(got.rows, 'the answer holds the rows of its own run only').toHaveLength(1);
      expect(readFileSync(`${logFile}.n`, 'utf8')).toBe('2');
    } finally {
      if (before === undefined) delete process.env.DGL_DIST; else process.env.DGL_DIST = before;
    }
  });
});

describe('DL10 the retry never widens', () => {
  const base: Row = { hook: 'decision-gate', decision: 'deny', reason: 'merge-no-tap', tool: 'Bash', source: 'live' };
  it.each([
    ['no deny row at all', true, [] as Row[]],
    ['a deny row with a command', true, [{ ...base, command: 'gh pr merge N' }]],
    ['a probe with no id list (DL5)', false, [base]],
  ])('%s: one run, no line', (_name, hasIdList, rows) => {
    let n = 0;
    const lines: string[] = [];
    retryForHead(() => { n++; return { rows }; }, hasIdList, 'DL10', (l) => lines.push(l));
    expect(n).toBe(1);
    expect(lines).toEqual([]);
  });
});
