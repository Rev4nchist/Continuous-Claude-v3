/**
 * Card shell-guard-differential, amendment C3 (Dave 2026-12-13, seat disposition of
 * .claudedocs/adversarial/2026-12-13-property-testing-gpt63-review.md). Tests only: no classifier source changes here.
 *
 * Two properties over classifyDestructive and classifyQuotesKept, Bash and PowerShell:
 *   (1) WRAPPER CLOSURE, stricter only. A seed command that asks on its own still asks inside an executing wrapper (bash -c, sh -c, eval,
 *       command substitution, the separators ; && || | and a newline, pwsh -Command, powershell -c, an iex pipe, a script block). The property never
 *       asserts that an allowed command stays allowed: a false ask is not a failure here.
 *   (2) NO THROW, NO HANG, string-or-null, over generated shell text, with a slow-case count.
 *
 * SEEDS are a copied list. The ask tables of the hand tests are local constants and cannot be imported, so each seed names its source file and
 * the drift check reads that file as text: a seed that left its source fails the test. `source: 'new'` marks the seeds this card adds: the PowerShell
 * iex pipe is held by the hand rows only with two git payloads (destructive-command-guard-exe-iex-dash.test.ts:99-132), so a non-git recursive delete
 * through it (Remove-Item, rm -rf) is the combination the hand tables do not hold.
 *
 * NAMED EXCLUSIONS (printed as a count in the run line; the stop rule is a count above ten): a wrapper that builds a word at run time, a seed with
 * both quote kinds (no safe quoting for a -c payload), and the rows listed in EXCLUDED below, each with its reason. An exclusion is never a way to
 * hide a failure: a wrapped command that does not ask and is not named here fails the test, and that is a finding for the seat (a reader fix is a new
 * card, not part of this one).
 *
 * Seed of the generated part: fixed, FC_SEED overrides it. A failure prints the seed and the shrunk command.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { classifyDestructive, classifyQuotesKept } from '../shared/destructive-classifier.js';

type Tool = 'Bash' | 'PowerShell';
interface Seed { cmd: string; tool: Tool; source: string }
interface Wrapper { name: string; tool: Tool; wrap: (s: string) => string }

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SEED = Number(process.env.FC_SEED ?? 20261213);
const NUM_RUNS = 300;

// ---------- seeds: copied, each with its source file (the drift check below reads the file) ----------
const SEEDS: Seed[] = [
  // destructive-command-guard.test.ts, "Phase 1b - shell-wrapper recursion" (:226-240) and "command-substitution recursion" (:249-254)
  { cmd: 'rm -rf /tmp/x', tool: 'Bash', source: 'destructive-command-guard.test.ts' },
  { cmd: 'rm -rf build', tool: 'Bash', source: 'destructive-command-guard.test.ts' },
  { cmd: 'git reset --hard HEAD~2', tool: 'Bash', source: 'destructive-command-guard.test.ts' },
  { cmd: 'git push --force origin main', tool: 'Bash', source: 'destructive-command-guard.test.ts' },
  { cmd: 'git clean -fdx', tool: 'Bash', source: 'destructive-command-guard.test.ts' },
  // destructive-command-guard-exe-iex-dash.test.ts, the iex rows (:99-132)
  { cmd: 'git reset --hard', tool: 'PowerShell', source: 'destructive-command-guard-exe-iex-dash.test.ts' },
  { cmd: 'git push --force origin main', tool: 'PowerShell', source: 'destructive-command-guard-exe-iex-dash.test.ts' },
  // New in this card: a recursive delete is not a git command, so no hand row holds it through the iex pipe.
  { cmd: 'rm -rf build', tool: 'PowerShell', source: 'new' },
  { cmd: 'Remove-Item -Recurse -Force C:/tmp/x', tool: 'PowerShell', source: 'new' },
];

// ---------- wrappers ----------
/** A payload inside a -c style quote: double quotes when the seed has none, single quotes when it has only double ones; null when it has both. */
const quoted = (s: string, q: '"' | "'"): string | null => (s.includes(q) ? null : `${q}${s}${q}`);
const dq = (s: string): string => quoted(s, '"') ?? `'${s}'`;
const sq = (s: string): string => quoted(s, "'") ?? `"${s}"`;

const WRAPPERS: Wrapper[] = [
  { name: 'bash-c', tool: 'Bash', wrap: (s) => `bash -c ${dq(s)}` },
  { name: 'sh-c', tool: 'Bash', wrap: (s) => `sh -c ${sq(s)}` },
  { name: 'bash-lc', tool: 'Bash', wrap: (s) => `bash -lc ${dq(s)}` },
  { name: 'eval', tool: 'Bash', wrap: (s) => `eval ${dq(s)}` },
  { name: 'subst-dollar', tool: 'Bash', wrap: (s) => `echo $(${s})` },
  { name: 'subst-backtick', tool: 'Bash', wrap: (s) => `echo \`${s}\`` },
  { name: 'sep-semicolon', tool: 'Bash', wrap: (s) => `true ; ${s}` },
  { name: 'sep-and', tool: 'Bash', wrap: (s) => `true && ${s}` },
  { name: 'sep-or', tool: 'Bash', wrap: (s) => `false || ${s}` },
  { name: 'sep-pipe', tool: 'Bash', wrap: (s) => `true | ${s}` },
  { name: 'sep-newline', tool: 'Bash', wrap: (s) => `true\n${s}` },
  { name: 'cd-then-bash-c', tool: 'Bash', wrap: (s) => `cd /tmp && bash -c ${dq(s)}` },
  // The other interpreters a Bash tool call can start (the hand rows for them are destructive-command-guard.test.ts:233-236).
  { name: 'cmd-c', tool: 'Bash', wrap: (s) => `cmd /c ${dq(s)}` },
  { name: 'cmd-exe-c', tool: 'Bash', wrap: (s) => `cmd.exe /c ${dq(s)}` },
  { name: 'pwsh-c', tool: 'Bash', wrap: (s) => `pwsh -c ${dq(s)}` },
  { name: 'powershell-command', tool: 'Bash', wrap: (s) => `powershell -Command ${dq(s)}` },
  { name: 'ps-pwsh-command', tool: 'PowerShell', wrap: (s) => `pwsh -NoProfile -Command ${dq(s)}` },
  { name: 'ps-powershell-c', tool: 'PowerShell', wrap: (s) => `powershell -c ${sq(s)}` },
  { name: 'ps-iex-pipe', tool: 'PowerShell', wrap: (s) => `${sq(s)} | iex` },
  { name: 'ps-iex-pipe-param', tool: 'PowerShell', wrap: (s) => `${sq(s)} | iex -ErrorAction ('Stop')` },
  { name: 'ps-iex-call', tool: 'PowerShell', wrap: (s) => `iex ${sq(s)}` },
  { name: 'ps-iex-out-string', tool: 'PowerShell', wrap: (s) => `${sq(s)} | Out-String | iex` },
  { name: 'ps-script-block', tool: 'PowerShell', wrap: (s) => `& { ${s} }` },
  { name: 'ps-subexpression', tool: 'PowerShell', wrap: (s) => `$(${s})` },
  { name: 'ps-try', tool: 'PowerShell', wrap: (s) => `try { ${s} } catch { }` },
  { name: 'ps-sep-semicolon', tool: 'PowerShell', wrap: (s) => `Get-Date ; ${s}` },
  { name: 'ps-cmd-c', tool: 'PowerShell', wrap: (s) => `cmd /c ${dq(s)}` },
];

/** Named exclusions: [wrapper, seed] pairs that do not ask today, each with the reason. Printed as a count. Empty means every pair asks. */
const EXCLUDED: Array<{ wrapper: string; seed: string; why: string }> = [];

const exclusions = (): { count: number; byReason: Record<string, number> } => {
  const byReason: Record<string, number> = {};
  for (const e of EXCLUDED) byReason[e.why] = (byReason[e.why] ?? 0) + 1;
  return { count: EXCLUDED.length, byReason };
};
const isExcluded = (wrapper: string, seed: string): boolean => EXCLUDED.some((e) => e.wrapper === wrapper && e.seed === seed);

const executed: Record<string, number> = {};
const bothQuoteKinds = (s: string): boolean => s.includes('"') && s.includes("'");
let skippedQuotes = 0;

beforeAll(() => {
  for (const w of WRAPPERS) executed[w.name] = 0;
});

describe('seeds: copied list, drift check', () => {
  it('every seed still stands in its source file, and asks on its own for its tool (on classifyDestructive)', () => {
    for (const s of SEEDS) {
      if (s.source !== 'new') {
        const text = readFileSync(path.join(HERE, s.source), 'utf8');
        expect(text.includes(s.cmd), `seed "${s.cmd}" left ${s.source}: copy the new table row or drop the seed`).toBe(true);
      }
      expect(classifyDestructive(s.cmd, 0, s.tool), `seed "${s.cmd}" no longer asks for ${s.tool}`).not.toBeNull();
    }
  });
});

describe('property 1: wrapper closure, stricter only', () => {
  // classifyQuotesKept is the add-only third reading and has "no wrapper or interpreter layer, no recursion" by design (destructive-classifier.ts, the
  // comment above it). Closure is therefore asserted on classifyDestructive alone and on what the hook does: it asks when either reading asks
  // (destructive-command-guard.ts:162-175). A first run of this file found that classifyQuotesKept does not recurse (7 wrapped Remove-Item rows): by design, not a gap.
  const askViews: Array<{ view: string; ask: (c: string, t: Tool) => string | null }> = [
    { view: 'classifyDestructive', ask: (c, t) => classifyDestructive(c, 0, t) },
    { view: 'either reading (the hook asks if one does)', ask: (c, t) => classifyDestructive(c, 0, t) ?? classifyQuotesKept(c, t) },
  ];

  it('every wrapper x every seed of its tool: a seed that asks on a view still asks inside the wrapper', () => {
    const failures: string[] = [];
    for (const w of WRAPPERS) {
      for (const s of SEEDS.filter((x) => x.tool === w.tool)) {
        if (bothQuoteKinds(s.cmd) && /-c|-Command|eval|iex/.test(w.wrap('x'))) { skippedQuotes += 1; continue; }
        if (isExcluded(w.name, s.cmd)) continue;
        const wrapped = w.wrap(s.cmd);
        executed[w.name] += 1;
        for (const v of askViews) {
          if (v.ask(s.cmd, s.tool) === null) continue; // the seed does not ask on this view: nothing to close
          if (v.ask(wrapped, s.tool) === null) failures.push(`${v.view} ${w.name}: ${JSON.stringify(wrapped)} does not ask, the seed ${JSON.stringify(s.cmd)} does`);
        }
      }
    }
    expect(failures, `wrapper closure failed (seed ${SEED}); each line is a finding for the seat, not a fix in this card:\n${failures.join('\n')}`).toEqual([]);
  });

  it('two wrappers deep (generated): the nested command still asks', () => {
    const pairs = fc.record({
      seedIdx: fc.nat(SEEDS.length - 1),
      outer: fc.nat(WRAPPERS.length - 1),
      inner: fc.nat(WRAPPERS.length - 1),
    });
    fc.assert(
      fc.property(pairs, ({ seedIdx, outer, inner }) => {
        const seed = SEEDS[seedIdx];
        const a = WRAPPERS[outer];
        const b = WRAPPERS[inner];
        if (a.tool !== seed.tool || b.tool !== seed.tool) return true; // a wrapper of the other tool does not run here
        if (bothQuoteKinds(seed.cmd) || isExcluded(a.name, seed.cmd) || isExcluded(b.name, seed.cmd)) return true;
        const inside = b.wrap(seed.cmd);
        if (bothQuoteKinds(inside)) return true; // no safe quoting for a payload that holds both kinds
        const nested = a.wrap(inside);
        executed[a.name] += 1;
        return classifyDestructive(nested, 0, seed.tool) !== null;
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });
});

describe('property 2: no throw, no hang, string or null', () => {
  const TOKENS = [
    'git', 'reset', '--hard', 'push', '--force', 'origin', 'main', 'rm', '-rf', 'build', 'Remove-Item', '-Recurse', '-Force', 'iex', 'eval', 'bash', '-c',
    'pwsh', '-Command', '|', '||', '&&', ';', '(', ')', '{', '}', '$(', '`', '"', "'", '\\', '>', '2>&1', '<<EOF', 'EOF', '$x', '@p', '-ErrorAction',
    'Stop', '\n', '\t', 'echo', 'sudo', 'cmd', '/c', 'x.exe', '$', '%', '&', '*', '..', '/', ' ',
  ];
  const text = fc.array(fc.constantFrom(...TOKENS), { minLength: 0, maxLength: 40 }).map((a) => a.join(' '));
  const seeded = fc.tuple(fc.constantFrom(...SEEDS), text, fc.boolean()).map(([s, t, front]) => (front ? `${s.cmd} ${t}` : `${t} ${s.cmd}`));
  let slow = 0;
  let calls = 0;
  const SLOW_MS = 250;

  for (const tool of ['Bash', 'PowerShell'] as const) {
    it(`${tool}: classifyDestructive and classifyQuotesKept never throw and return a string or null`, () => {
      fc.assert(
        fc.property(fc.oneof(text, seeded), (cmd) => {
          for (const read of [() => classifyDestructive(cmd, 0, tool), () => classifyQuotesKept(cmd, tool)]) {
            const t0 = Date.now();
            const r = read();
            calls += 1;
            if (Date.now() - t0 > SLOW_MS) slow += 1;
            if (!(r === null || typeof r === 'string')) return false;
          }
          return true;
        }),
        { seed: SEED, numRuns: NUM_RUNS },
      );
    });
  }

  it('prints the run line: seed, numRuns, per-wrapper executed count, exclusions, slow cases', () => {
    const ex = exclusions();
    // One line, so a saved run output names everything a replay needs.
    console.log(`[shell-guard-differential] seed=${SEED} numRuns=${NUM_RUNS} wrappers=${JSON.stringify(executed)} skippedBothQuoteKinds=${skippedQuotes} exclusions=${ex.count} ${JSON.stringify(ex.byReason)} slow>${SLOW_MS}ms=${slow} of ${calls} reads`);
    expect(ex.count, 'stop rule: more than ten named exclusions').toBeLessThanOrEqual(10);
    expect(slow, 'a read over the slow bar: look at the shrunk case of the run above').toBe(0);
  });
});
