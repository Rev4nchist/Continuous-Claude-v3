/**
 * Card hook-hotpath-cuts, item 2: PARITY of the early exit (the pre-slot review of 12-13, must-fix 1 to 4 and the nits). skipsGateWorker is the allowlist of
 * shared/gate-fast-path.ts plus the gate's own word predicates (namesGateWord). The rule that matters: a text that skips must be a text the whole gate (handle)
 * answers {} for. These rows find the texts where that breaks.
 *   FP10 the texts of the review: skipped before, the gate denies them
 *   FP11 a generated differential: allowed programs times one to three trigger words, every one that skips must answer {} in handle (Bash and PowerShell, with a store cwd)
 *   FP12 one row per guarded word of the list
 *   FP13 the nits: git flags in the space form, a valid ls over the raw limit, a cwd that is not a string
 *   FP14 the corpus recorder is not stale: the set of decision-gate test files equals the set the recorder ran
 * Each row names the change that breaks it.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { handle, skipsGateWorker, type Deps } from '../decision-gate.js';
import { GUARDED_WORDS, skipsWorker } from '../shared/gate-fast-path.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const payload = (tool_name: string, command: unknown, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ tool_name, tool_input: { command }, cwd: '/repo', session_id: 's1', ...extra });
const base = { git: () => ({ status: 1, stdout: '' }), readFile: () => null, env: {}, home: '/h' } as unknown as Deps;
// The folders the gate calls store folders (STORE_DIR_RES in decision-gate.ts): the pre-pr cache and the seat-facts state. Under home /h of the stub deps.
const STORE_CWD = '/h/.claude/cache/pre-pr';
const STORE_CWDS = [STORE_CWD, '/h/.claude/state/seat-facts'];

describe('FP10 the texts of the pre-slot review: the gate reacts, so they take the Worker', () => {
  const REVIEW_TEXTS = [
    'ls gh pr new', 'cat gh -R o/r pr new', 'cat gh api /repos/o/r/pulls -X POST', // a pull request create text (PR_CREATE_RE, isPrOpenText)
    'ls --cli-extra-run', 'cat --cli-cap-usd 5', // the cap flags (CAP_FLAG_RE)
    'cat node -e missBump', 'cat node -e carryPrepare', 'cat node -e carryFromCwd', // a store function name beside code (STORE_FN_RE with CODE_SIGNAL_RE)
    'cat pr-checkpoint.mjs --json --pr 1 1..5', // a checkpoint run with a loop (CHECKPOINT_RUN_RE with LOOP_RE)
  ];
  it('none of them skips, with the gate predicates and without (the word list and the program names alone catch them too)', () => {
    // Breaks when a word, a program name or a gate predicate leaves the rule: each text is a text whose first version skipped while the gate denied.
    for (const c of REVIEW_TEXTS) {
      expect(skipsGateWorker(payload('Bash', c)), `bash: ${c}`).toBe(false);
      expect(skipsGateWorker(payload('PowerShell', c)), `pwsh: ${c}`).toBe(false);
    }
  });
  it('CONTROL: the gate itself denies a write verb with the shell inside a store folder (so the cwd rows below test something real)', () => {
    // Breaks when the stub deps or the folder names stop making cwdStoreWrite fire: then every store-cwd row would pass for nothing.
    for (const cwd of STORE_CWDS) {
      expect(handle(payload('Bash', 'cp a b', { cwd }), base), cwd).not.toBe('{}');
      expect(handle(payload('Bash', 'cp a b', { cwd: '/repo' }), base)).toBe('{}'); // the same text elsewhere is allowed
    }
  });
  it('a write verb in an argument takes the Worker, also with the shell inside a store folder (the gate denies that write)', () => {
    // Breaks when the write verbs leave namesGateWord: cwdStoreWrite denies a write with the cwd in a store folder, and skipsWorker never reads a folder.
    for (const cwd of STORE_CWDS) for (const c of ['ls cp', 'cat rm', 'ls mv', 'cat tee', 'ls sed', 'head -n 3 dd', 'ls truncate', 'ls ln']) {
      expect(skipsGateWorker(payload('Bash', c, { cwd })), `${c} @${cwd}`).toBe(false);
      expect(skipsGateWorker(payload('Bash', c)), c).toBe(false);
    }
  });
});

/** A small deterministic generator, so a failure repeats. */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}

describe('FP11 generated differential: every text that skips answers {} in the whole gate', () => {
  const TRIGGERS = ['gh', 'pr', 'new', 'create', 'pulls', 'api', '-X', 'POST', '-R', 'o/r', 'node', '-e', '-p', 'missBump', 'carryPrepare', 'carryFromCwd', 'decisionRecord', 'offerWrite',
    '--cli-extra-run', '--cli-cap-usd', 'pr-checkpoint.mjs', '--json', '--pr', '1..5', 'for', 'while', 'xargs', 'seq', 'rm', 'cp', 'mv', 'tee', 'sed', 'dd', 'ln', 'del', 'truncate',
    'land-pr.ps1', 'land-decision.mjs', 'use', 'push', 'merge', 'stamp.json', 'decisions.json', 'seat-facts', 'pre-pr/x', 'ccv3-mods/decisions.json', 'coderabbit', 'review', '--paid'];
  const corpus = JSON.parse(readFileSync(join(HERE, 'fixtures', 'decision-gate-needs-worker-corpus.json'), 'utf8')) as { files: string[]; bash: string[]; powershell: string[] };
  const corpusTokens = [...new Set([...corpus.bash, ...corpus.powershell].flatMap((t) => t.split(' ')))].filter((t) => /^[A-Za-z0-9_./:-]{1,40}$/.test(t)).sort();
  const BASH_PROGRAMS = ['ls', 'cat', 'head', 'tail', 'wc'];
  const PWSH_PROGRAMS = ['Get-ChildItem', 'Get-Content', 'Test-Path', 'ls', 'cat'];

  function texts(programs: string[], singles: string[], pairs: boolean, triples: number, seed: number): string[] {
    const out: string[] = [];
    for (const p of programs) for (const a of singles) out.push(`${p} ${a}`);
    if (pairs) for (const p of programs) for (const a of TRIGGERS) for (const b of TRIGGERS) out.push(`${p} ${a} ${b}`);
    const rnd = lcg(seed);
    for (let i = 0; i < triples; i++) {
      const p = programs[Math.floor(rnd() * programs.length)];
      const pick = (): string => TRIGGERS[Math.floor(rnd() * TRIGGERS.length)];
      out.push(`${p} ${pick()} ${pick()} ${pick()}`);
    }
    return out;
  }

  function differential(tool: string, list: string[], extra: Record<string, unknown>): { total: number; skipped: number; bad: string[] } {
    const bad: string[] = [];
    let skipped = 0;
    for (const t of list) {
      const raw = payload(tool, t, extra);
      if (!skipsGateWorker(raw)) continue;
      skipped++;
      if (handle(raw, base) !== '{}') bad.push(t);
    }
    return { total: list.length, skipped, bad };
  }

  it('Bash: triggers and corpus words, pairs and sampled triples', () => {
    // Breaks when a word or a shape the gate reacts to is neither in the allowlist rule nor in namesGateWord: the text then skips and handle denies, warns or notices.
    const list = texts(BASH_PROGRAMS, [...TRIGGERS, ...corpusTokens], true, 4000, 11);
    const r = differential('Bash', list, {});
    expect(r.bad.slice(0, 20)).toEqual([]);
    expect(r.skipped, 'the generator must let a good share through, or the row proves nothing').toBeGreaterThan(1000);
  }, 240000);

  it('Bash with the shell inside a store folder: write-verb and store words', () => {
    // Breaks when a write with the cwd in a store folder reaches the early exit (cwdStoreWrite).
    for (const cwd of STORE_CWDS) {
      const list = texts(BASH_PROGRAMS, TRIGGERS, false, 1500, 23);
      const r = differential('Bash', list, { cwd });
      expect(r.bad.slice(0, 20), cwd).toEqual([]);
      expect(r.skipped, cwd).toBeGreaterThan(50);
    }
  }, 240000);

  it('PowerShell: triggers, pairs', () => {
    // Same for the PowerShell tool (its programs and cmdlets).
    const list = texts(PWSH_PROGRAMS, TRIGGERS, true, 1000, 37);
    const r = differential('PowerShell', list, {});
    expect(r.bad.slice(0, 20)).toEqual([]);
    expect(r.skipped).toBeGreaterThan(300);
  }, 240000);
});

describe('FP12 one row per guarded word', () => {
  it('the list is not empty and every word, in any case, in an argument takes the Worker in both tools', () => {
    // Breaks when a word of the list stops matching (a typo, an escape that is wrong for a dot or a hyphen) or the list is emptied.
    expect(GUARDED_WORDS.length).toBeGreaterThanOrEqual(26);
    for (const w of GUARDED_WORDS) {
      for (const c of [`ls ${w}`, `cat x${w}y`, `ls ${w.toUpperCase()}`]) {
        expect(skipsWorker(payload('Bash', c)), `bash: ${c}`).toBe(false);
        expect(skipsWorker(payload('PowerShell', c)), `pwsh: ${c}`).toBe(false);
      }
    }
  });
  it('a word of the list is a row of its own, so a word dropped from the list fails here by name', () => {
    // Breaks when the list shrinks without this row changing: the expected set is written out.
    expect([...GUARDED_WORDS].sort()).toEqual(['.claude', 'cap-', 'carry', 'ccv3', 'checkpoint', 'cli-', 'coderabbit', 'creat', 'decision', 'graphql', 'land', 'merge', 'missbump', 'offer', 'paid',
      'pre-pr', 'pulls', 'push', 'pwsh', 'powershell', 'ready', 'review', 'seat-facts', 'ship', 'stamp', 'tap'].sort());
  });
});

describe('FP13 the nits of the review', () => {
  it('git flags in the space form after the subcommand take the Worker', () => {
    // Breaks when the flag check reads only the form with an equals sign: the text charset has no equals sign, so the space form is the only spelling that reaches the check.
    for (const c of ['git status --git-dir x', 'git log --work-tree x', 'git diff --namespace x', 'git show --config-env x', 'git diff --output x', 'git log --ext-diff', 'git show --textconv', 'git log --exec x'])
      expect(skipsWorker(payload('Bash', c)), c).toBe(false);
  });
  it('a valid ls payload over the raw limit takes the Worker', () => {
    // Breaks when the raw limit is removed: a payload of 30 KB with a plain ls and a long unused field is not parsed by the early exit.
    expect(skipsWorker(payload('Bash', 'ls', { padding: 'x'.repeat(30000) }))).toBe(false);
    expect(skipsWorker(payload('Bash', 'ls', { padding: 'x'.repeat(100) }))).toBe(true);
  });
  it('a cwd that is present and not a string takes the Worker', () => {
    // Breaks when a numeric or object cwd is ignored (the gate would read it as a folder or fail).
    for (const cwd of [5, {}, [], null]) expect(skipsWorker(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'ls' }, cwd })), JSON.stringify(cwd)).toBe(false);
    expect(skipsWorker(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'ls' } }))).toBe(true);
  });
});

describe('FP14 the corpus recorder is not stale', () => {
  it('the decision-gate test files are the files the recorder ran', () => {
    // Breaks when a decision-gate test file is added, renamed or removed without recording the corpus again: its deny texts would be missing from FP8.
    const now = readdirSync(HERE).filter((f) => /^decision-gate.*\.test\.ts$/.test(f) && !/^decision-gate-fast-path(?:-parity)?\.test\.ts$/.test(f)).sort();
    const recorded = (JSON.parse(readFileSync(join(HERE, 'fixtures', 'decision-gate-needs-worker-corpus.json'), 'utf8')) as { files: string[] }).files;
    expect(now).toEqual([...recorded].sort());
  });
});
