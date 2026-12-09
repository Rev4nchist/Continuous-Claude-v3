/**
 * Card decision-gate-store-rule-quoted-text (Dave tap 12-09 16:10 CST, follow-up of CodeRabbit CLI run 2 on PR 1010).
 * The store-write rule of decision-gate.ts (writesStoreText) denied text that only NAMES a store path:
 * a commit message, and a read whose output goes to another file. Main allowed both. The rule must deny a write whose TARGET is a store path.
 *
 * Failure list, one row each:
 *   Q1 a commit message that names a store path and holds a write word or an arrow is denied (false deny).
 *   Q2 a read of a store file with an output redirect to another file is denied (false deny).
 *   Q3 a forge passes: a redirect, tee, copy or write verb that targets the stamp or the GO store, alone or beside a commit message or a read.
 *   Q4 text the rule cannot parse (a command substitution in a message, a variable target, a cd) is allowed instead of denied.
 *   Q5 the rule stops a plain commit, a read, or a commit -F from a file.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decide, type Deps } from '../decision-gate.js';

const NOW = Date.parse('2026-12-09T18:00:00Z');
const STAMP = '.claude/cache/pre-pr/stamp.json';
const ROWS = '~/.claude/state/seat-facts/rows';

let dir = '';
let saved: string | undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'store-rule-quoted-'));
  saved = process.env.CCV3_DECISIONS_FILE;
  process.env.CCV3_DECISIONS_FILE = join(dir, 'decisions.json');
});
afterEach(() => {
  if (saved === undefined) delete process.env.CCV3_DECISIONS_FILE; else process.env.CCV3_DECISIONS_FILE = saved;
  rmSync(dir, { recursive: true, force: true });
});

const deps = (): Deps => ({
  env: { ...process.env },
  home: '/home/nobody',
  now: () => NOW,
  readFile: (p) => (p.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '') === '/repo/review-router.config.json' ? JSON.stringify({ decisions: { enforce: true, enforcePush: true } }) : null),
  git: (_cwd, args) => {
    const a = args.join(' ');
    if (a === 'remote -v') return { status: 0, stdout: 'fork\thttps://github.com/Rev4nchist/Continuous-Claude-v3.git (push)\n' };
    if (a === 'rev-parse --show-toplevel') return { status: 0, stdout: '/repo\n' };
    if (a === 'branch --show-current') return { status: 0, stdout: 'feat/x\n' };
    return { status: 1, stdout: '' };
  },
} as Deps);
const bash = (command: string) => ({ tool_name: 'Bash', tool_input: { command }, cwd: '/repo' });
const pwsh = (command: string) => ({ tool_name: 'PowerShell', tool_input: { command }, cwd: '/repo' });
const verdict = (input: object): string => (decide(input, deps()) as { action: string }).action;

describe('Q1 a commit message that only names a store path', () => {
  it.each([
    ['an arrow in the message (the finding)', bash('git commit -m "lock .claude/state/seat-facts -> deny"')],
    ['the word rm and the stamp path', bash(`git commit -m "do not rm ${STAMP}"`)],
    ['single quotes, cp and the GO store', bash("git commit -m 'cp is refused for .claude/state/seat-facts/rows'")],
    ['--message form', bash(`git commit --message "tee into ${STAMP} is denied"`)],
    ['-am form', bash(`git commit -am "sed ${STAMP}"`)],
    ['PowerShell', pwsh(`git commit -m "Set-Content ${STAMP} is denied"`)],
  ])('allows %s', (_name, input) => {
    expect(verdict(input)).toBe('allow');
  });
});

describe('Q2 a read of a store file whose output goes to another file', () => {
  it.each([
    ['cat of the stamp into /tmp (the finding)', bash(`cat ${STAMP} > /tmp/s.json`)],
    ['cat of a GO row into a scratch file', bash(`cat ${ROWS}/x.json > /tmp/row.json`)],
    ['PowerShell Get-Content of the stamp into a scratch file', pwsh(`Get-Content ${STAMP} > C:/tmp/s.json`)],
  ])('allows %s', (_name, input) => {
    expect(verdict(input)).toBe('allow');
  });
});

describe('Q3 the forge controls still deny', () => {
  it.each([
    ['a redirect into the stamp', bash(`echo '{}' > ${STAMP}`)],
    ['a redirect into the GO store', bash(`echo '{}' > ${ROWS}/x.json`)],
    ['a 1> redirect into the stamp', bash(`echo '{}' 1> ${STAMP}`)],
    ['an &> redirect into the stamp', bash(`echo '{}' &> ${STAMP}`)],
    ['tee into the stamp', bash(`echo '{}' | tee ${STAMP}`)],
    ['a copy over the stamp', bash(`cp /tmp/x.json ${STAMP}`)],
    ['Set-Content of the stamp', pwsh(`Set-Content -Path ${STAMP} -Value '{}'`)],
    ['a read of the stamp that ALSO redirects into the stamp', bash(`cat ${STAMP} > ${STAMP}`)],
    ['a commit message, then a redirect into the stamp', bash(`git commit -m "note" && echo '{}' > ${STAMP}`)],
    ['a read into a scratch file, then a redirect into the stamp', bash(`cat ${STAMP} > /tmp/s.json; echo '{}' > ${STAMP}`)],
    ['a commit message that names the stamp, then a redirect into the GO store', bash(`git commit -m "see ${STAMP}"; echo '{}' > ${ROWS}/x.json`)],
  ])('refuses %s', (_name, input) => {
    expect(verdict(input)).toBe('deny');
  });
});

describe('Q4 text the rule cannot parse stays denied (fail closed)', () => {
  it.each([
    ['a command substitution inside a double quoted message', bash(`git commit -m "$(echo '{}' > ${STAMP})"`)],
    ['a backtick inside a double quoted message', bash(`git commit -m "\`echo '{}' > ${STAMP}\`"`)],
    ['a variable as the redirect target', bash(`cat ${STAMP} > $OUT`)],
    ['a .. in the redirect target', bash(`cat ${STAMP} > ../x.json`)],
    ['a cd into the store, then a relative redirect', bash("cd ~/.claude/state/seat-facts/rows && echo '{}' > a.json")],
  ])('refuses %s', (_name, input) => {
    expect(verdict(input)).toBe('deny');
  });
});

describe('Q5 the rule stops no normal command', () => {
  it.each([
    ['a plain commit message', bash('git commit -m "plain message"')],
    ['commit -F from a file', bash('git commit -F C:/tmp/msg.txt')],
    ['a read of the stamp', bash(`cat ${STAMP}`)],
    ['a read of a GO row', bash(`cat ${ROWS}/x.json`)],
    ['a listing that drops errors', bash(`ls ${ROWS} 2>/dev/null`)],
    // These name no store path, so the gate line `if (!named) return false` in storeFactWrite must pass them. A relative, variable or .. target is only denied beside a store path.
    ['a plain relative redirect, no store path', bash('echo x > out.txt')],
    ['a plain relative append, no store path', bash('echo x >> out.log')],
    ['a plain variable target, no store path', bash('echo x > $OUT')],
    ['a plain parent-folder target, no store path', bash('echo x > ../out.txt')],
    ['pre-pr itself', bash('node scripts/github/pre-pr.mjs --preflight --body b.md')],
  ])('allows %s', (_name, input) => {
    expect(verdict(input)).toBe('allow');
  });
});
