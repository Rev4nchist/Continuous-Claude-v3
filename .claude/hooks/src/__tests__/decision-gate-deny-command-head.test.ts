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

const HERE = dirname(fileURLToPath(import.meta.url));
const DIST = join(resolve(HERE, '..', '..', '..', '..'), '.claude', 'hooks', 'dist', 'decision-gate.mjs');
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
function makeProbe(withIdList: boolean): void {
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
  const r = spawnSync('node', [DIST], { input: payload, encoding: 'utf8', windowsHide: true, env });
  expect(r.error, 'the hook did not start').toBeUndefined();
  expect(r.status, `exit code; stderr: ${r.stderr}`).toBe(0);
  const out = JSON.parse(r.stdout) as { hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string } };
  const text = existsSync(logFile) ? readFileSync(logFile, 'utf8') : '';
  const rows = text.split('\n').filter(Boolean).map((l) => JSON.parse(l) as Row);
  return { denied: out.hookSpecificOutput?.permissionDecision === 'deny', why: out.hookSpecificOutput?.permissionDecisionReason ?? '', rows, text };
}
const denyRow = (rows: Row[]): Row | undefined => rows.find((r) => r.hook === 'decision-gate' && r.decision === 'deny');

describe('DL1 a deny row holds a command head, digit runs written N', () => {
  it('a merge with no tap is denied and the row names the command with N for the PR number', () => {
    makeProbe(true);
    const a = ask(MERGE);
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
    const a = ask(`gh pr merge 4242 --match-head-commit ${sha}`);
    expect(a.denied).toBe(true);
    expect(denyRow(a.rows)?.command).toBe(`gh pr merge N --match-head-commit ${written}`);
    expect(a.text).not.toContain(sha.slice(0, 12));
  });
});

describe('DL3 the head is at most 80 characters (guard-log cut)', () => {
  it('a long command is cut', () => {
    makeProbe(true);
    const a = ask(`${MERGE} --body ${'long words here '.repeat(20)}`);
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
    const a = ask(`${MERGE} --body ${'x'.repeat(31000)}`);
    expect(a.denied).toBe(true);
    expect(a.why).toContain('too big');
    const row = a.rows.find((r) => r.hook === 'decision-gate' && r.decision === 'deny' && r.reason === 'too-big');
    expect(row, 'a too-big row').toBeDefined();
    expect(row?.command).toContain('gh pr merge N');
    expect((row?.command ?? '').length).toBeLessThanOrEqual(80);
  });
});
