/**
 * decision-gate fix B (card hook-guard-latency, seat ruling (d) 12-04, V7.6): the cold pwsh walker (p50 513 ms) starts only when the text holds a
 * guarded WORD, in any order. No ordered regex: the walker joins call words in call order and expands variables, so the source order of two words is
 * not the order the walker tests them in (seen: a lane-note call, push in a variable before git in the path; the walker denies, raw order misses).
 * Words are read on the raw text and on strip(raw) (quotes, backtick and backslash deleted: pu''sh, pu"sh" and pu`sh parse to the word push).
 * Scope: the PowerShell tool only. Bash and Desktop Commander keep today's entry test.
 *   PF1 (RED on main) a PowerShell text that passes the entry test but holds no guarded word is NOT parsed
 *   PF2 a PowerShell text with a guarded word in any order, case or quote split IS parsed (the walker-only denies stay reachable)
 *   PF3 the lane-note call that only the walker denies: the parse still happens and scriptRunnerDenies still denies it
 *   PF4 Bash and Desktop Commander texts are parsed as before (scope)
 *   PF5c a parse past its budget gives no parsed value (the cause of the load failures of PF5 and PF5b)
 * Words are built from pieces so this file holds no whole guarded call.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { astMerges, scriptRunnerDenies, withParsed, type Deps } from '../decision-gate.js';

vi.setConfig({ testTimeout: 60000 });
const DC = 'mcp__plugin_desktop-commander_desktop-commander__';
const base = { git: () => ({ status: 1, stdout: '' }), readFile: () => null, env: {}, home: '/h' } as unknown as Deps;
const payload = (tool_name: string, command: string) => JSON.stringify({ tool_name, tool_input: { command }, cwd: '/repo' });
const P = 'pu' + 'sh';
const M = 'mer' + 'ge';
const C = 'cre' + 'ate';
/**
 * For a row that needs the walker's answer. The gate gives the whole parse 7 s; under a full suite a cold PowerShell start
 * can pass that, and the row then reads no parsed value (card test-pf5-pwsh-parse-load, as F1-5 in shell-parser-c1).
 */
const UNHURRIED = { ...base, parseBudgetMs: 90000, parseOpts: { timeoutMs: 40000 } } as Deps;
const ROW_MS = 300000;
const parsedOf = async (tool: string, text: string, deps: Deps = base): Promise<boolean> => (await withParsed(payload(tool, text), deps)).parsed !== undefined;
const walkerStarts = (text: string): Promise<boolean> => parsedOf('PowerShell', text, UNHURRIED);

describe('withParsed prefilter (fix B)', () => {
  it('PF1: a PowerShell text with a program word and no guarded word is not parsed', async () => {
    const texts = [
      'git status',
      'git diff --stat | Select-Object -First 5',
      'git log -3 --oneline',
      '& $tool status',
      'gh pr view 12',
      'gh api repos/o/r/issues',
      'gh pr list --state merged',
      'coderabbit review --plain', // the word review gates no walker path of decision-gate.ts (seat read 12-04)
      'bash -c ls',
      'Start-Process notepad',
    ];
    for (const t of texts) expect(await parsedOf('PowerShell', t), t).toBe(false);
  });

  it('PF2: a guarded word in any order, case or quote split starts the walker', async () => {
    const texts = [
      `git ${P} origin x`,
      `$v = '${P}'; git $v origin x`, // push comes before git in the source
      `$a = '${C}'; gh pr $a --title x`, // gh pr create, order flipped by a variable
      `$a = 'x ${C}'; gh pr $a`,
      `git pu''sh origin x`, // quote splits: the walker reads the word push
      `git pu"sh" origin x`,
      `git pu\`sh origin x`,
      'git "`u{70}ush" origin x', // the code point escape builds the word p-u-s-h from pieces that strip() does not join
      'git "pu`u{73}h" origin x',
      `gh pr c'${C.slice(1)}' --title x`,
      `gh pr mer''ge 5`,
      `GIT ${P.toUpperCase()} origin x`, // PowerShell ignores case
      `Gh Pr ${C[0].toUpperCase()}${C.slice(1)} --title x`,
      `gh pr ${M} 5`,
      `gh api repos/o/r/pulls -f title=x`,
      `gh api -X PUT repos/o/r/pulls/5/${M}`,
      '& C:/x/land-pr.ps1 -Pr 5',
    ];
    for (const t of texts) expect(await walkerStarts(t), t).toBe(true);
  }, ROW_MS);

  it('PF3: the lane-note call that only the walker denies is still parsed and still denied', async () => {
    // push is in the variable, before the word git (in the lane id); the walker joins the call words in call order.
    const text = `$t = "10:29 CST (clock). head ok, ${P} later"; node C:/x/scripts/lane.mjs note git-lane-1 $t`;
    const d = await withParsed(payload('PowerShell', text), UNHURRIED);
    expect(d.parsed).toBeDefined();
    expect(scriptRunnerDenies(d.parsed).map((x) => x.pattern)).toEqual(['script-runner']);
  }, ROW_MS);

  // CLI run 1 of PR fix B, two majors (decision-gate.ts, V7.6 class): a merge the walker sees and the raw text and strip(raw) do not.
  const b64 = (s: string): string => Buffer.from(s, 'utf16le').toString('base64');
  const MERGE_CALL = `gh pr ${M} 5 --squash`;
  const mergesOf = async (text: string): Promise<number> => astMerges((await withParsed(payload('PowerShell', text), UNHURRIED)).parsed).length;

  it('PF5: an encoded command (the walker decodes it) starts the walker, in every spelling of the parameter', async () => {
    const e = b64(MERGE_CALL);
    for (const t of [`pwsh -EncodedCommand ${e}`, `pwsh -NoProfile -EncodedCommand ${e}`, `pwsh -encodedcommand ${e}`, `pwsh -e ${e}`, `pwsh -ec ${e}`, `pwsh -en ${e}`, `powershell -enc ${e}`, `powershell.exe /e ${e}`, `pwsh -enc:${e}`]) {
      expect(await walkerStarts(t), t).toBe(true);
    }
  }, ROW_MS);

  it('PF5b: a quoted or variable-held encoded parameter, and its look-alikes, start the walker (seat read of b42ea6e1: the quotes are gone when pwsh reads its argv)', async () => {
    const e = b64(MERGE_CALL);
    for (const t of [`pwsh "-e" ${e}`, `pwsh '-e' ${e}`, `pwsh "-EncodedCommand" ${e}`, `pwsh -'e' ${e}`, `$p = '-e'; pwsh $p ${e}`,
      `Start-Process pwsh -ArgumentList '-e','${e}'`, `Start-Process -FilePath pwsh -ArgumentList @('-enc', '${e}')`, `pwsh -e,${e}`, `pwsh --e ${e}`, `pwsh --enc ${e}`]) {
      expect(await walkerStarts(t), t).toBe(true);
    }
  }, ROW_MS);

  it('PF5c: a parse past its budget gives no parsed value, only the late text (what PF5 read under load)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pf5c-'));
    try {
      const late = { ...base, env: { CCV3_GUARD_DECISIONS_LOG: join(dir, 'guard.jsonl') }, parseBudgetMs: 1 } as unknown as Deps;
      const text = `pwsh -EncodedCommand ${b64(MERGE_CALL)}`;
      const d = await withParsed(payload('PowerShell', text), late);
      expect(d.parsed).toBeUndefined();
      expect(d.parseLate).toBe(text);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // CLI run 2 of the PR, one major (decision-gate.ts:4770), ruled by Dave 12-04 (option A): a backtick escape in a double-quoted string (t, n, r) is whitespace to the walker,
  // so the words of a guarded call are joined by it in the walker's text and are not whole words in the raw text or in strip(raw).
  it('PF9: any backtick starts the walker (the escape class: whitespace escapes, the code point escape, any other)', async () => {
    const call = (sep: string): string => `gh${sep}pr${sep}${M} 5 --squash`;
    const texts = [
      ...['`t', '`n', '`r'].map((s) => `python -c "import subprocess; subprocess.run('${call(s)}', shell=True)"`), // the CLI finding, three separators
      `Invoke-Expression "${call('`t')}"`, // the direct form
      `node -e "require('child_process').execSync('${call('`t')}')"`,
      'git log -3 | Select-String "a`tb"', // any backtick, no guarded word at all
      'git status `\n  --short', // a backtick line continuation
    ];
    for (const t of texts) expect(await walkerStarts(t), t).toBe(true);
  }, ROW_MS);

  it('PF9b: the walker still denies the python form with whitespace escapes (script-runner), so the early start matters', async () => {
    const t = `python -c "import subprocess; subprocess.run('gh\`tpr\`t${M} 5 --squash', shell=True)"`;
    const d = await withParsed(payload('PowerShell', t), UNHURRIED);
    expect(scriptRunnerDenies(d.parsed).map((x) => x.pattern)).toEqual(['script-runner']);
  }, ROW_MS);

  it('PF6: a character above U+007E starts the walker: typographic quotes, dashes and any other Unicode form', async () => {
    const quotes = ['‘', '’', '‚', '‛', '“', '”', '„', '‟'];
    for (const q of quotes) expect(await walkerStarts(`gh pr mer${q}ge${q} 5 --squash`), `U+${q.charCodeAt(0).toString(16)}`).toBe(true);
    expect(await walkerStarts(`gh pr ${M} 5 –squash`), 'en dash parameter').toBe(true);
    expect(await walkerStarts(`gh pr ${M} 5 —squash`), 'em dash parameter').toBe(true);
    expect(await walkerStarts('git log -3 | Select-String café'), 'any non-ASCII text').toBe(true);
  }, ROW_MS);

  it('PF7: the walker still shows the merge call in the encoded and the smart-quote text (the shape that holds the approval check)', async () => {
    expect(await mergesOf(`pwsh -EncodedCommand ${b64(MERGE_CALL)}`)).toBe(1);
    expect(await mergesOf(`gh pr mer“ge” 5 --squash`)).toBe(1);
  }, ROW_MS);

  it('PF8 (control): -Encoding, -ErrorAction and plain ASCII with a program word stay off the walker', async () => {
    for (const t of ['git log -3 | Out-File x.txt -Encoding utf8', 'git status -ErrorAction Stop', 'git diff -Exclude x', 'git log -en', 'git config --get user.email', 'git log "-Encoding" utf8', 'git diff --exclude x', 'git log -encod x']) {
      // -en and -encod are real prefixes of -EncodedCommand: they start the walker. -Encoding, -ErrorAction, -Exclude and --exclude are not prefixes: they do not.
      expect(await parsedOf('PowerShell', t), t).toBe(t === 'git log -en' || t === 'git log -encod x');
    }
  });

  it('PF4: Bash and Desktop Commander keep the entry test: a program word alone is still parsed', async () => {
    expect(await parsedOf('Bash', 'git status')).toBe(true);
    const d = await withParsed(payload(`${DC}start_process`, 'git status'), base);
    expect(Object.keys(d.parsed?.byDialect ?? {}).sort()).toEqual(['bash', 'pwsh']);
  });
});
