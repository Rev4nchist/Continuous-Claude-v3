/**
 * Card stamp-check-in-decision-gate, RED rows: the fake-gh argv oracle (counsel 0915 T6, verification plan 1; critic 07 and aegis 10 fixes).
 * A parity test between two readers in one process agrees by construction. The oracle asks the REAL shell: a NATIVE shim `gh.exe` (a copy of node.exe with a
 * NODE_OPTIONS preload) logs the argv that the shell hands to a native program, and the head, owner and body file in that argv must equal what the strict reader
 * (shared/create-reader.ts) returned for the same text. No shell function and no batch shim sits between the shell and gh (aegis 10). The Git Bash path rewrite
 * (/tmp/b.md becomes the Windows temp path) stays ON: the oracle must see it (aegis 6). Bash runs through Git Bash, PowerShell through pwsh, Desktop Commander text through cmd.exe.
 *
 *   ORC0 every shell the oracle needs is present: on Windows and on CI a missing shell FAILS (no silent skip).
 *   ORC1 for every command of CORPUS and EXTRA the reader READS, in Bash and in PowerShell, head, owner and body file equal what the shell passed; every command it does not read
 *        has the verdict and field of the corpus. The compared count is exact.
 *   ORC2 the same for cmd.exe (Desktop Commander) on every command the reader reads for that tool.
 *   ORC3 planted misread: the same loop with a reader that changes one head turns red (the oracle is not vacuous).
 *   ORC4 oracleOf itself: owner kept, values of value flags consumed, the implicit POST of gh api, a header skipped.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readCreates, type CreateEntry } from '../shared/create-reader.js';
import { CORPUS, DC, EXTRA, type Want } from './helpers/create-corpus.js';

const WIN = process.platform === 'win32';
const CI = Boolean(process.env.CI);
const GIT_BASH = ['C:/Program Files/Git/bin/bash.exe', '/usr/bin/bash', '/bin/bash'].find((p) => existsSync(p));
const hasPwsh = spawnSync(WIN ? 'pwsh.exe' : 'pwsh', ['-NoProfile', '-Command', '1'], { encoding: 'utf8', windowsHide: true }).status === 0;

let dir = '';
let log = '';
let env: NodeJS.ProcessEnv = {};
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'cr-oracle-'));
  log = join(dir, 'argv.jsonl');
  // A copy of node as gh(.exe): the preload logs argv and exits before node reads its first argument as a script.
  copyFileSync(process.execPath, join(dir, WIN ? 'gh.exe' : 'gh'));
  writeFileSync(join(dir, 'shim.cjs'), `require('node:fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(1)) + '\\n'); process.exit(0);\n`);
  // counsel T9: the preload path is quoted so a Windows temp folder with a space works.
  env = { ...process.env, NODE_OPTIONS: `--require "${join(dir, 'shim.cjs').replace(/\\/g, '/')}"`, PATH: `${dir}${WIN ? ';' : ':'}${process.env.PATH ?? ''}` };
});
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

type Shell = 'bash' | 'pwsh' | 'cmd';

/** The argv lists the shim logged, in order, for one shell run. The first word was resolved to a path by node: its base name is the word. */
function runIn(shell: Shell, command: string): string[][] {
  writeFileSync(log, '');
  if (shell === 'bash') spawnSync(GIT_BASH as string, ['-c', command], { encoding: 'utf8', windowsHide: true, env });
  else if (shell === 'pwsh') spawnSync(WIN ? 'pwsh.exe' : 'pwsh', ['-NoProfile', '-Command', command], { encoding: 'utf8', windowsHide: true, env });
  else spawnSync('cmd.exe', ['/d', '/s', '/c', command], { encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true, env });
  return readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => {
    const argv = JSON.parse(l) as string[];
    return [basename(argv[0] ?? ''), ...argv.slice(1)];
  });
}

export interface Oracle { head: string | null; owner: string; bodyPath: string | null }

/** Flags of gh pr create that take a value, so the value is never read as a flag (critic: --title "--head"). */
const PR_VALUE_FLAGS = new Set(['--title', '-t', '--body', '-b', '--base', '-B', '--label', '-l', '--assignee', '-a', '--milestone', '-m', '--reviewer', '-r', '--project', '-p', '--repo', '-R', '--template', '-T', '--recover']);
const API_VALUE_FLAGS = new Set(['-H', '--header', '-X', '--method', '-q', '--jq', '-t', '--template', '--hostname', '--cache', '-p', '--preview']);

/** The head, owner and body file of one `gh pr create`, `gh pr new` or `gh api .../pulls` argv, by the grammar of gh (pflag), or null for another command. */
export function oracleOf(argv: string[]): Oracle | null {
  const isPr = argv[0] === 'pr' && (argv[1] === 'create' || argv[1] === 'new');
  const rest = argv.slice(2);
  const hasField = rest.some((a) => /^(-[fF]|--field|--raw-field)/.test(a));
  const isApi = argv[0] === 'api' && /\/pulls$/.test(argv[1] ?? '') && (rest.includes('POST') || hasField);
  if (!isPr && !isApi) return null;
  let rawHead: string | null = null;
  let bodyPath: string | null = null;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    const val = (): string => rest[++i] ?? '';
    const field = (kv: string): void => {
      const eq = kv.indexOf('=');
      const k = kv.slice(0, eq);
      const v = kv.slice(eq + 1);
      if (k === 'head') rawHead = v;
      if (k === 'body' && v.startsWith('@')) bodyPath = v.slice(1);
    };
    if (isPr) {
      if (a === '--head' || a === '-H') rawHead = val();
      else if (a.startsWith('--head=')) rawHead = a.slice(7);
      else if (/^-[a-zA-Z]*H$/.test(a)) rawHead = val();
      else if (/^-[a-zA-Z]*H./.test(a)) rawHead = a.slice(a.indexOf('H') + 1);
      else if (a === '--body-file' || a === '-F') bodyPath = val();
      else if (a.startsWith('--body-file=')) bodyPath = a.slice(12);
      else if (PR_VALUE_FLAGS.has(a)) val();
    } else {
      if (a === '-f' || a === '-F' || a === '--field' || a === '--raw-field') field(val());
      else if (a.startsWith('--field=') || a.startsWith('--raw-field=')) field(a.slice(a.indexOf('=') + 1));
      else if (/^-[fF]./.test(a)) field(a.slice(2));
      else if (API_VALUE_FLAGS.has(a)) val();
    }
  }
  let owner = '';
  let head = rawHead as string | null;
  if (head !== null && head.includes(':')) { owner = head.slice(0, head.indexOf(':')); head = head.slice(head.indexOf(':') + 1); }
  return { head, owner, bodyPath };
}

/** A path as the reader saw the text and as the shell passed it: C:\work\b.md, C:/work/b.md and /c/work/b.md name one file. */
export function normPath(p: string | null): string | null {
  if (p === null) return null;
  const s = p.replace(/\\/g, '/');
  const m = /^\/([a-zA-Z])\/(.*)$/.exec(s);
  return (m ? `${m[1].toLowerCase()}:/${m[2]}` : s.replace(/^([A-Za-z]):/, (_x, d: string) => `${d.toLowerCase()}:`));
}

/** True when the head, owner and body file the shell passed on equal what the reader returned. */
export function sameRead(o: Oracle, r: { head: string | null; owner: string; bodyPath: string }): boolean {
  return o.head === r.head && o.owner === r.owner && normPath(o.bodyPath) === normPath(r.bodyPath);
}

type Reader = (command: string, tool: string) => CreateEntry[];

/** Runs every command of both lists through the real shell for the commands the reader reads, and checks the verdict and field of the others. Returns the mismatches and the compared count. */
export function compareAll(tool: string, shell: Shell, reader: Reader, wants: ((c: [string, Want, Want]) => Want | null)): { mismatches: string[]; compared: number; expected: number } {
  const mismatches: string[] = [];
  let compared = 0;
  let expected = 0;
  for (const row of [...CORPUS, ...EXTRA] as [string, Want, Want][]) {
    const command = row[0];
    const want = wants(row);
    const entries = reader(command, tool);
    if (want !== null && want.verdict === 'read') expected += 1;
    if (entries.length !== 1) { mismatches.push(`${tool}: ${command} -> ${entries.length} entries`); continue; }
    const e = entries[0];
    if (want !== null) {
      if (e.verdict !== want.verdict || (e.verdict === 'unread' && want.verdict === 'unread' && e.field !== want.field)) { mismatches.push(`${tool}: ${command} -> reader ${JSON.stringify(e)} want ${JSON.stringify(want)}`); continue; }
    }
    if (e.verdict !== 'read') continue;
    const created = runIn(shell, command).map(oracleOf).filter((x): x is Oracle => x !== null);
    compared += 1;
    if (created.length !== 1 || !sameRead(created[0], { head: e.head, owner: e.owner, bodyPath: e.bodyPath })) {
      mismatches.push(`${tool}: ${command} -> shell ${JSON.stringify(created)} reader ${JSON.stringify({ head: e.head, owner: e.owner, bodyPath: e.bodyPath })}`);
    }
  }
  return { mismatches, compared, expected };
}

describe('ORC: the fake gh argv oracle, real shells, a native shim', { timeout: 300_000 }, () => {
  it('ORC0: every shell the oracle needs is present (Windows and CI fail, never skip)', () => {
    // Breaks when: a shell is missing, so the rows below would skip silently on the machine that matters.
    if (WIN || CI) {
      expect(GIT_BASH, 'a bash').toBeTruthy();
      expect(hasPwsh, 'pwsh').toBe(true);
    }
    if (WIN) expect(existsSync('C:/Windows/System32/cmd.exe'), 'cmd.exe').toBe(true);
  });

  for (const [shell, tool, idx, ok] of [['bash', 'Bash', 1, Boolean(GIT_BASH)], ['pwsh', 'PowerShell', 2, hasPwsh]] as const) {
    it.skipIf(!ok)(`ORC1 (${tool}): every command the reader reads gives the same head, owner and body file as the shell passed to gh; every other has the corpus verdict`, () => {
      // Breaks when: the reader names a head, owner or body the shell does not pass on (a quote, a glue, an env prefix, a title that holds --head, the path rewrite).
      const r = compareAll(tool, shell, readCreates, (row) => row[idx]);
      expect(r.mismatches).toEqual([]);
      expect(r.compared, `${tool}: commands compared`).toBe(r.expected);
      // narrow design: only the gh api forms read now. The lists hold 39 Bash reads and 38 PowerShell reads today (was 41 and 40 before CLI round 2 made two
      // unknown-field rows unread); a floor guards against a list that lost its read rows.
      expect(r.expected, `${tool}: reads in the lists`).toBeGreaterThanOrEqual(tool === 'Bash' ? 39 : 38);
    });
  }

  it.skipIf(!WIN)('ORC2 (cmd.exe, Desktop Commander): every command the reader reads for the tool gives the same head, owner and body file as cmd.exe passed to gh', () => {
    // Breaks when: the reader treats a single quote, a caret, a percent sign or a line end as the bash or PowerShell rules do (cmd.exe passes the quote on as a character).
    const r = compareAll(DC, 'cmd', readCreates, () => null);
    expect(r.mismatches).toEqual([]);
    // narrow design: the lists hold 36 commands the reader reads under Desktop Commander today (only the gh api forms read; 38 before CLI round 2 refused two unknown-field rows).
    expect(r.compared, 'commands compared under cmd.exe').toBeGreaterThanOrEqual(36);
  });

  it.skipIf(!GIT_BASH)('ORC3: a planted misread turns the comparison red', () => {
    // Breaks when: the loop passes whatever the reader says (the oracle would be vacuous).
    const planted: Reader = (c, t) => readCreates(c, t).map((e: CreateEntry) => (e.verdict === 'read' && e.head === 'feat/x' ? { ...e, head: 'feat/planted' } : e));
    const r = compareAll('Bash', 'bash', planted, (row) => row[1]);
    expect(r.mismatches.length, 'a planted head misread must be found').toBeGreaterThan(0);
  });

  it('ORC4: oracleOf keeps the owner, consumes the values of value flags, sees the implicit POST and skips a header', () => {
    // Breaks when: the oracle shares a blind spot with the reader (an owner stripped, a --title value read as a flag, an api call without -X POST missed).
    expect(oracleOf(['pr', 'create', '--head', 'Rev4nchist:feat/x', '--body-file', 'C:/w/b.md'])).toEqual({ head: 'feat/x', owner: 'Rev4nchist', bodyPath: 'C:/w/b.md' });
    expect(oracleOf(['pr', 'create', '--title', '--head', '--head', 'feat/x'])?.head).toBe('feat/x');
    expect(oracleOf(['pr', 'create', '-dH', 'feat/x'])?.head).toBe('feat/x');
    expect(oracleOf(['api', 'repos/o/r/pulls', '-f', 'head=feat/y', '-F', 'body=@C:/w/b.md'])).toEqual({ head: 'feat/y', owner: '', bodyPath: 'C:/w/b.md' });
    expect(oracleOf(['api', 'repos/o/r/pulls', '-H', 'Accept: x', '-X', 'POST', '--field=head=feat/y'])?.head).toBe('feat/y');
    expect(oracleOf(['pr', 'list', '--head', 'feat/x'])).toBeNull();
    expect(normPath('C:\\work\\b.md')).toBe(normPath('/c/work/b.md'));
  });

  it('ORC5: sameRead compares head, owner and body file', () => {
    // Breaks when: sameRead drops one of the three.
    const o = { head: 'feat/x', owner: '', bodyPath: 'C:/work/body.md' };
    expect(sameRead(o, { head: 'feat/x', owner: '', bodyPath: 'C:/work/body.md' })).toBe(true);
    expect(sameRead(o, { head: 'feat/y', owner: '', bodyPath: 'C:/work/body.md' })).toBe(false);
    expect(sameRead(o, { head: 'feat/x', owner: 'parcadei', bodyPath: 'C:/work/body.md' })).toBe(false);
    expect(sameRead(o, { head: 'feat/x', owner: '', bodyPath: 'C:/work/other.md' })).toBe(false);
  });
});
