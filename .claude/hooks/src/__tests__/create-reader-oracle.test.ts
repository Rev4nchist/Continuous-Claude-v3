/**
 * Card stamp-check-in-decision-gate, RED row 4: the fake-gh argv oracle (counsel 0915 T6, verification plan 1).
 * A parity test between two readers in one process agrees by construction. The oracle asks the REAL shell: a shim `gh` logs the argv that the shell
 * hands to a native program, and the head and body file in that argv must equal what the strict reader (shared/create-reader.ts) returned for the same text.
 * Bash runs through Git Bash, PowerShell through pwsh, Desktop Commander text through cmd.exe. It does not run on a machine without the shell: a row that
 * cannot run is a named skip, and on Windows (this machine and the CCv3 harness) a missing shell fails the guard row ORC0.
 *
 *   ORC0 every shell the oracle needs is on this machine (Windows only).
 *   ORC1 for every corpus command the reader READS, in Bash and in PowerShell, the head and the body file the shell passed to gh equal the reader's.
 *   ORC2 the same for the plain commands under cmd.exe (Desktop Commander): a single quote does not group there, so the quoted-head spellings are unread.
 *   ORC3 planted misread: the comparison fails when the reader names another head (the oracle is not vacuous).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readCreates } from '../shared/create-reader.js';
import { B, CORPUS, DC, API } from './helpers/create-corpus.js';

const WIN = process.platform === 'win32';
const GIT_BASH = ['C:/Program Files/Git/bin/bash.exe', '/usr/bin/bash', '/bin/bash'].find((p) => existsSync(p));
const hasPwsh = spawnSync(WIN ? 'pwsh.exe' : 'pwsh', ['-NoProfile', '-Command', '1'], { encoding: 'utf8', windowsHide: true }).status === 0;
const hasCmd = WIN;

let dir = '';
let shim = '';
let log = '';
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'cr-oracle-'));
  log = join(dir, 'argv.jsonl');
  shim = join(dir, 'shim.mjs').replace(/\\/g, '/');
  writeFileSync(join(dir, 'shim.mjs'), `import { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + '\\n');\n`);
  writeFileSync(join(dir, 'gh.cmd'), `@node "%~dp0shim.mjs" %*\r\n`);
});
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

/** The argv lists the shim logged, in order, for one shell run. */
function runIn(shell: 'bash' | 'pwsh' | 'cmd', command: string): string[][] {
  writeFileSync(log, '');
  if (shell === 'bash') {
    // Git Bash rewrites an argument that starts with / (/work/body.md becomes C:/Program Files/Git/work/body.md) before it reaches a native program.
    // The reader reads the text, not the rewrite, so the oracle switches the rewrite off and compares the words the shell parsed.
    spawnSync(GIT_BASH as string, ['-c', `gh() { node "${shim}" "$@"; }\n${command}`], { encoding: 'utf8', windowsHide: true, env: { ...process.env, MSYS_NO_PATHCONV: '1' } });
  } else if (shell === 'pwsh') {
    spawnSync(WIN ? 'pwsh.exe' : 'pwsh', ['-NoProfile', '-Command', `function gh { node '${shim}' @args }\n${command}`], { encoding: 'utf8', windowsHide: true });
  } else {
    spawnSync('cmd.exe', ['/d', '/s', '/c', command], { encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true, env: { ...process.env, PATH: `${dir};${process.env.PATH ?? ''}` } });
  }
  return readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[]);
}

/** The head and body file of one `gh pr create`, `gh pr new` or `gh api .../pulls -X POST` argv, by the grammar of gh (pflag), or null for another command. */
export function oracleOf(argv: string[]): { head: string | null; bodyPath: string | null } | null {
  const isPr = (argv[0] === 'pr' && (argv[1] === 'create' || argv[1] === 'new'));
  const isApi = argv[0] === 'api' && /\/pulls$/.test(argv[1] ?? '') && argv.includes('POST');
  if (!isPr && !isApi) return null;
  let head: string | null = null;
  let bodyPath: string | null = null;
  const rest = argv.slice(isPr ? 2 : 2);
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    const val = (): string => rest[++i] ?? '';
    const field = (kv: string): void => {
      const eq = kv.indexOf('=');
      const k = kv.slice(0, eq);
      const v = kv.slice(eq + 1);
      if (k === 'head') head = v;
      if (k === 'body' && v.startsWith('@')) bodyPath = v.slice(1);
    };
    if (isPr) {
      if (a === '--head' || a === '-H') head = val();
      else if (a.startsWith('--head=')) head = a.slice(7);
      else if (/^-[a-zA-Z]*H$/.test(a)) head = val();
      else if (/^-H./.test(a)) head = a.slice(2);
      else if (a === '--body-file' || a === '-F') bodyPath = val();
      else if (a.startsWith('--body-file=')) bodyPath = a.slice(12);
    } else {
      if (a === '-f' || a === '-F' || a === '--field' || a === '--raw-field') field(val());
      else if (a.startsWith('--field=') || a.startsWith('--raw-field=')) field(a.slice(a.indexOf('=') + 1));
      else if (/^-[fF]./.test(a)) field(a.slice(2));
      else if (a === '-H' || a === '--header' || a === '-X' || a === '--method') val();
    }
  }
  if (head !== null && head.includes(':')) head = (head as string).slice((head as string).indexOf(':') + 1);
  return { head, bodyPath };
}

/** True when the head and the body file the shell passed on equal what the reader returned. */
export function sameRead(o: { head: string | null; bodyPath: string | null }, r: { head: string | null; bodyPath: string }): boolean {
  return o.head === r.head && o.bodyPath === r.bodyPath;
}

describe('ORC: the fake gh argv oracle, real shells', () => {
  it('ORC0: on Windows every shell the oracle needs is present', () => {
    // Breaks when: a shell is missing, so the rows below would skip silently on the machine that matters.
    if (WIN) { expect(GIT_BASH, 'Git Bash').toBeTruthy(); expect(hasPwsh, 'pwsh').toBe(true); expect(hasCmd, 'cmd.exe').toBe(true); }
  });

  for (const [shell, tool, ok] of [['bash', 'Bash', Boolean(GIT_BASH)], ['pwsh', 'PowerShell', hasPwsh]] as const) {
    it.skipIf(!ok)(`ORC1 (${tool}): every corpus command the reader reads gives the same head and body file as the shell passed to gh`, () => {
      // Breaks when: the reader names a head or body the shell does not pass on (a quote, a glue, an env prefix, a title that holds --head).
      let compared = 0;
      const mismatches: string[] = [];
      for (const [command] of CORPUS) {
        const entries = readCreates(command, tool);
        if (entries.length !== 1 || entries[0].verdict !== 'read') continue;
        const r = entries[0];
        const created = runIn(shell, command).map(oracleOf).filter((x) => x !== null);
        compared += 1;
        if (created.length !== 1 || !sameRead(created[0] as { head: string | null; bodyPath: string | null }, { head: r.head, bodyPath: r.bodyPath })) {
          mismatches.push(`${tool}: ${command} -> shell ${JSON.stringify(created)} reader ${JSON.stringify({ head: r.head, bodyPath: r.bodyPath })}`);
        }
      }
      expect(compared, `${tool}: commands compared`).toBeGreaterThanOrEqual(25);
      expect(mismatches).toEqual([]);
    });
  }

  it.skipIf(!hasCmd)('ORC2 (cmd.exe, Desktop Commander): a plain create gives the same head and body file; a single quote is unread', () => {
    // Breaks when: the reader treats a single quote as a group under cmd.exe, where it is a plain character.
    const plain = `gh pr create --draft --head feat/x ${B}`;
    const e = readCreates(plain, DC)[0];
    expect(e.verdict).toBe('read');
    const created = runIn('cmd', plain).map(oracleOf).filter((x) => x !== null);
    expect(created).toHaveLength(1);
    if (e.verdict === 'read') expect(sameRead(created[0] as { head: string | null; bodyPath: string | null }, { head: e.head, bodyPath: e.bodyPath })).toBe(true);
    const quoted = `gh pr create --draft ${B} --title 'x --head feat/y --title y'`;
    expect(readCreates(quoted, DC)[0].verdict).toBe('unread');
    const seen = runIn('cmd', quoted).map(oracleOf).filter((x) => x !== null);
    // The real shell passed the quoted text on as separate words: the head feat/y is real under cmd.exe, which is why the reader must refuse.
    expect(seen[0]?.head, 'cmd.exe passes the single-quoted --head on as a head').toBe('feat/y');
  });

  it('ORC3: planted misread: the comparison turns red when the reader names another head or body', () => {
    // Breaks when: sameRead always returns true (the oracle would pass whatever the reader says).
    expect(sameRead({ head: 'feat/x', bodyPath: '/work/body.md' }, { head: 'feat/y', bodyPath: '/work/body.md' })).toBe(false);
    expect(sameRead({ head: 'feat/x', bodyPath: '/work/body.md' }, { head: 'feat/x', bodyPath: '/work/other.md' })).toBe(false);
    expect(sameRead({ head: null, bodyPath: '/work/body.md' }, { head: 'feat/x', bodyPath: '/work/body.md' })).toBe(false);
    expect(sameRead({ head: 'feat/x', bodyPath: '/work/body.md' }, { head: 'feat/x', bodyPath: '/work/body.md' })).toBe(true);
    expect(API.length).toBeGreaterThan(0);
  });
});
