/**
 * Card guard-comment-quote: parseExecutable does not know comments, heredocs or here-strings, so one quote mark in
 * them hid a later Fabric command. The raw-text backstop reads each line with no quoting.
 *   - a call after a quote mark in a comment or a text block passes          -> G1, G2, built
 *   - a call on the closing line of a text block passes                      -> G3, built
 *   - a split spelling passes                                                -> G4
 *   - a read, or a document that cat writes, now asks                        -> G5
 *   - a long line takes more than the speed limit                            -> G6 (the limit itself: S1 to S4)
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { classifyDestructive, SEGMENT_PATTERNS } from '../shared/destructive-classifier.js';
import { cpuBest, processCpuMs, TICK_MS } from './cpu-time.js';

const CAP = 'https://management.azure.com/subscriptions/1/resourceGroups/r/providers/Microsoft.Fabric/capacities/c';
const ROLES = 'https://api.fabric.microsoft.com/v1/workspaces/w/items/i/dataAccessRoles';
const CALLS = [
  'az fabric capacity suspend --name c --resource-group r',
  'az resource delete --ids /subscriptions/1/resourceGroups/r/providers/Microsoft.Fabric/capacities/c',
  'fab stop .capacities/c.Capacity',
  `az rest --method delete --url ${CAP}`,
  `curl -X DELETE ${CAP}`,
  `az rest --method post --url ${CAP}/suspend`,
  `az rest --method put --url ${ROLES}`,
];
const PS_CALLS = [...CALLS, 'Suspend-AzFabricCapacity -Name c', `Invoke-RestMethod -Method Delete -Uri ${CAP}`];

const BASH_WRAPS: Array<(c: string) => string> = [
  (c) => `cd app # it's the app\n${c}`,
  (c) => `git commit -F - <<'EOF'\nit's done\nEOF\n${c}`,
  (c) => `bash <<'EOF'\necho it's\n${c}\nEOF`,
];
const PS_WRAPS: Array<(c: string) => string> = [
  (c) => `ls # it's here\n${c}`,
  (c) => `git commit -m @'\nit's done\n'@\n${c}`,
];
const CLOSING: Array<[string, string]> = [
  ['PowerShell', "git commit -m @'\nit's done\n'@; az fabric capacity suspend --name c"],
  ['Bash', 'git commit -m "$(cat <<\'EOF\'\nit\'s done\nEOF\n)" && az fabric capacity suspend --name c'],
];

const asks = (command: string, tool: string): boolean => classifyDestructive(command, 0, tool) !== null;
const missed = (calls: string[], wraps: Array<(c: string) => string>, tool: string): string[] =>
  calls.flatMap((c) => wraps.map((w) => w(c))).filter((c) => !asks(c, tool));

// Wall-clock limit of G6 (H2 is a growth row, see below). In the full parallel suite the inputs took 50 to 61 ms (2026-12-08) and up to 130 ms
// (2026-12-10), and 10 to 43 ms alone. The quadratic quote read that H2 guards took 145 ms and 703 ms alone.
// A fixed number loses to load, so the limit follows a reference workload timed next to the input: both slow down
// together. It never goes under SLOW_MS, and never over MAX_MS, so the 703 ms read fails on any machine.
const SLOW_MS = 100;
const MAX_MS = 400;
const RATIO = 4; // times the reference, which takes 15 to 20 ms in vitest on an idle machine here, so the floor rules there
const limitFor = (referenceMs: number): number => Math.min(MAX_MS, Math.max(SLOW_MS, RATIO * referenceMs));

/**
 * A fixed, linear text workload of the same kind as the classifier's own. The best of two batches, in ms of CPU time per call.
 * CPU time, not wall time (cpu-time.ts): a busy machine stretches the wall time of a long call, not its CPU time. Card decision-gate-graphql-flake.
 */
function referenceMs(): number {
  const text = 'az rest curl -X DELETE '.repeat(2000);
  let seen = 0;
  const { best } = cpuBest(() => { for (let i = 0; i < 15; i += 1) seen += text.split(/\s+/).length + (/curl\s+-X\s+PATCH/.test(text) ? 1 : 0); }, { limit: 0, samples: 2 });
  expect(seen).toBeGreaterThan(0);
  return best;
}

/** The best CPU time per call of up to five batches after a warm-up, and the limit in force for it. It stops at the first batch under the limit. */
function bestUnderLimit(run: () => void): { best: number; limit: number } {
  const limit = limitFor(referenceMs());
  // maxWallMs 200: a call that waits (a busy machine) must not make a batch grow for seconds; a slow call in CPU time still fails the limit.
  return { best: cpuBest(run, { limit, samples: 5, maxWallMs: 200 }).best, limit };
}

type Classify = (command: string, tool: string) => unknown;
const real: Classify = (command, tool) => classifyDestructive(command, 0, tool);
/**
 * A busy machine, made certain: the process is descheduled during a long call, so wall time grows and CPU time does not (a wait spends no CPU).
 * Only a call on a text of minLength characters or more waits, as a long call is the one that a slice change hits.
 */
const stalled = (ms: number, minLength: number): Classify => (command, tool) => {
  const verdict = real(command, tool);
  if (command.length >= minLength) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  return verdict;
};

/** G6: the inputs that took more than their limit, as text. Empty is the pass. */
function slowProblems(classify: Classify): string[] {
  const inputs = ['curl '.repeat(4000), 'az rest '.repeat(2500), 'curl -X DELETE ' + 'management.azure.com/'.repeat(1000),
    'fab stop ' + '.capacities'.repeat(2000), 'az resource delete ' + 'Microsoft.Fabric/'.repeat(1200), 'a\n'.repeat(10000),
    'az fabric '.repeat(2000), '"'.repeat(20000)];
  const slow: string[] = [];
  for (const command of inputs) {
    for (const tool of ['Bash', 'PowerShell']) {
      const { best, limit } = bestUnderLimit(() => void classify(command, tool));
      if (best >= limit) slow.push(`${tool} ${Math.round(best)} ms (limit ${Math.round(limit)}): ${command.slice(0, 24)}`);
    }
  }
  return slow;
}

/** H2: the shapes whose time grew by 8 times or more for four times the openers, or took the cap or more on the full input. Empty is the pass. */
function growthProblems(classify: Classify): string[] {
  const openers = "cat <<'A'\nA\n";
  const shapes: Array<[string, (n: number) => string]> = [
    ['plain', (n) => openers.repeat(n)],
    ['quote and line end', (n) => 'echo "\n' + openers.repeat(n) + 'echo >log \\\nhi'],
  ];
  // CPU time per call, not wall time: on a busy machine a long call is descheduled and a short one is not, so the wall-clock growth read 14.9 times at 0a3ce392
  // where the work grew 4 times. A mean over batches of at least eight counter ticks (the counter moves in ticks of 15.6 ms), the least of three batches.
  const bestMs = (command: string): number => {
    classify(command, 'Bash'); // the first run is a warm-up
    let best = Infinity;
    for (let batch = 0; batch < 3; batch += 1) {
      const cpu0 = processCpuMs();
      const wall0 = performance.now();
      let calls = 0;
      do { classify(command, 'Bash'); calls += 1; } while (processCpuMs() - cpu0 < 8 * TICK_MS && performance.now() - wall0 < 5000);
      best = Math.min(best, (processCpuMs() - cpu0) / calls);
    }
    return best;
  };
  const bad: string[] = [];
  for (const [label, make] of shapes) {
    const small = bestMs(make(415));
    const big = bestMs(make(1660));
    if (big / small >= 8 || big >= MAX_MS) bad.push(`${label}: ${small.toFixed(1)} ms to ${big.toFixed(1)} ms, ${(big / small).toFixed(1)} times`);
  }
  return bad;
}

// The rows of the limit itself, on made-up timings: they never depend on the load of this machine (card test-speed-limits-under-load).
describe('S: the speed limit of G6 and H2', () => {
  it('S1: an idle machine keeps the 100 ms floor', () => {
    expect(limitFor(10)).toBe(100);
    expect(limitFor(20)).toBe(100);
  });
  it('S2: a slow machine gets a longer limit: the 130 ms of 2026-12-10 passes at three times the idle reference', () => {
    expect(limitFor(55)).toBeGreaterThan(130);
  });
  it('S3: the quadratic quote read (145 ms idle) still fails, idle and at three times the load', () => {
    expect(145).toBeGreaterThan(limitFor(20));
    expect(145 * 3).toBeGreaterThan(limitFor(60));
  });
  it('S4: the limit has a cap, so the 703 ms read fails however slow the machine is', () => {
    expect(703).toBeGreaterThan(limitFor(10_000));
  });
  // S5 and S6 (card decision-gate-graphql-flake): a call that is stalled (the process descheduled on a busy machine) must not fail G6 or H2. The wait spends no CPU.
  it('S5: H2 reads no growth in a long call that waits 120 ms', () => {
    expect(growthProblems(stalled(120, 10_000))).toEqual([]);
  }, 60000);
  it('S6: G6 reads no slow input in a call that waits 150 ms', () => {
    expect(slowProblems(stalled(150, 20_000))).toEqual([]);
  }, 120000);
});

describe('G: segment-row backstop', () => {
  it('G1: Bash comment and heredoc', () => {
    expect(missed(CALLS, BASH_WRAPS, 'Bash')).toEqual([]);
  });
  it('G2: PowerShell comment and here-string', () => {
    expect(missed(PS_CALLS, PS_WRAPS, 'PowerShell')).toEqual([]);
  });
  it('G3: a call on the closing line of a text block', () => {
    expect(CLOSING.filter(([tool, c]) => !asks(c, tool))).toEqual([]);
  });
  it('G4: split spellings and a continued line', () => {
    for (const c of ['az fab""ric capacity suspend --name c', "# it's\naz fabric capacity \\\n  suspend --name c", "# it's\n./az fabric capacity delete --name c"]) {
      expect(asks(c, 'Bash'), c).toBe(true);
    }
    expect(asks("# it's\naz fab`ric capacity suspend --name c", 'PowerShell')).toBe(true);
  });
  it('G5: reads, other words and a document cat writes stay allowed', () => {
    const allowed = [
      "# it's\naz fabric capacity show --name c", `# it's\naz rest --method get --url ${CAP}`, `# it's\ncurl ${ROLES}`,
      'grep -rn "capacities/c/suspend" docs/', 'ls prefab stop .capacities/x', "# it's\nfab ls .capacities",
      "cat > notes.md <<'EOF'\naz fabric capacity suspend --name c\nEOF",
    ];
    expect(allowed.filter((c) => asks(c, 'Bash'))).toEqual([]);
  });
  it('G6: long lines stay under the speed limit', () => {
    expect(slowProblems(real)).toEqual([]);
  }, 60000);
});

// Counsel re-check of e3bff977 (2026-12-07): probes 1 to 8 and 10. Probe 9 is in H2.
const PS = 'PowerShell';
const ARM_CAP = CAP;
const COUNSEL: Array<[string, string, string]> = [
  ['1', PS, "$x = @'\nit's done\n'@; Suspend-AzFabricCapacity -Name c"],
  ['2', PS, "$x = @'\naz fabric capacity suspend --name c\n'@ | pwsh -Command -"],
  ...['Bash', PS].flatMap((t): Array<[string, string, string]> => [
    ['3', t, "cd app # it's\naz >log fabric capacity suspend --name c"],
    ['3', t, `cd app # it's\naz 2>&1 rest --method delete --url ${ARM_CAP}`],
    ['4', t, `cd app # it's\naz rest --method put --url ${ROLES}; echo ok`],
    ['4', t, "cd app # it's\nfab stop foo.Capacity; echo ok"],
  ]),
  ['5', 'Bash', "cat > x.sh <<'EOF'\naz fabric capacity suspend --name c\nEOF\nbash x.sh"],
  ['5', 'Bash', "tee >(bash) <<'EOF'\naz fabric capacity suspend --name c\nEOF"],
  ['6', PS, '& "C:\\Program Files\\Microsoft SDKs\\Azure\\CLI2\\wbin\\az.cmd" fabric capacity delete --name c'],
  ['6', PS, "'fab' stop '.capacities\\c'"],
  ['7', PS, 'Suspend`-AzFabricCapacity -Name c'],
  ['7', PS, `curl \`-X DELETE ${ARM_CAP}`],
  // Counsel T3 with ")" as the glued closer (own probe).
  ['3p', 'Bash', `cd app # it's\nx=$(az rest --method put --url ${ROLES})`],
  ['3p', PS, `cd app # it's\n$x = (az rest --method put --url ${ROLES})`],
  ['3p', 'Bash', "cd app # it's\n(fab stop foo.Capacity)"],
  // Counsel E1 / probe 8: asks on purpose (seat ruling). The whole line is read, so no quote tracking is needed.
  ['8', 'Bash', `curl -X GET ${ARM_CAP} ; curl -X DELETE https://example.com/x`],
  ['8', PS, `curl -X DELETE https://example.com/x && curl -X GET ${ARM_CAP}`],
  // Not counsel's: a quoted separator before the target must not cut the call from it.
  ['q', 'Bash', `cd app # it's\naz rest --query "a | b" --method delete --url ${ARM_CAP}`],
  // CLI run 1: counsel T3 with a single "&" as the glued separator (probe-amp.txt).
  ...['Bash', PS].flatMap((t): Array<[string, string, string]> => [
    ['3a', t, `cd app # it's\naz rest --method put --url ${ROLES}&`],
    ['3a', t, `cd app # it's\naz rest --method put --url ${ROLES}&echo ok`],
    ['3a', t, "cd app # it's\nfab stop foo.Capacity&"],
  ]),
  // A quoted separator before the target and a glued one after it: each split cuts one of the two (probe-quoted-sep.txt).
  ...['Bash', PS].flatMap((t) => ['&', ';', '|'].flatMap((sep) => ['"', "'"].map((q): [string, string, string] =>
    ['3b', t, `cd app # it's\naz rest --uri-parameters ${q}a${sep}b${q} --method put --url ${ROLES}${sep}`]))),
];
const CONTROLS: Array<[string, string]> = [
  ['Bash', "cat > notes.md <<'EOF'\naz fabric capacity suspend --name c\nEOF"],
  ['Bash', `curl -X GET ${ARM_CAP} ; echo ok`],
  ['Bash', `az rest --method get --url "${ROLES}?a=1&b=2"`],
  ['Bash', `curl "${ARM_CAP}?api-version=1&x=2"`],
  ['Bash', `az rest --method put --url ${ROLES}/reader &`],
];

describe('H: counsel probes on the source', () => {
  it('H1: probes 1 to 7 ask and the controls stay allowed', () => {
    expect(COUNSEL.filter(([, tool, c]) => !asks(c, tool)).map(([id, tool]) => `${id} ${tool}`)).toEqual([]);
    expect(CONTROLS.filter(([tool, c]) => asks(c, tool))).toEqual([]);
  });
  // H2 reads the growth of the time, not the time. A fixed multiple of a reference workload lost to the load twice on 2026-12-11
  // (127 ms against 113 and 290 ms against 277: this input costs 5.3 to 5.6 times the reference in the parallel suite), and a
  // larger multiple would pass the quadratic read too. The growth does not follow the load: on this machine four times the
  // openers took 2.7 to 3.3 times as long, idle and under four busy loops. A linear read takes 4 times as long, a quadratic
  // read 16 times. The bar is 8 times. The 400 ms cap on the full input stays.
  it('H2: probe 9, many heredoc openers: four times the input takes less than eight times as long, and under the cap', () => {
    expect(growthProblems(real)).toEqual([]);
  }, 60000);
  it('H3: probe 10, the anchored patterns are the ones of main', () => {
    const main = JSON.parse(readFileSync(new URL('./fixtures/segment-patterns.main.json', import.meta.url), 'utf8'));
    expect(SEGMENT_PATTERNS.map((p) => [p.re.source, p.re.flags])).toEqual(main);
  });
});

const AUTO_ALLOW = fileURLToPath(new URL('../../dist/permission-auto-allow.mjs', import.meta.url));
const HOOK = fileURLToPath(new URL('../../dist/destructive-command-guard.mjs', import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), 'segment-backstop-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function verdict(command: string, tool: string): string {
  const payload = { session_id: 'segment-backstop', hook_event_name: 'PreToolUse', tool_name: tool, permission_mode: 'default', tool_input: { command } };
  // VITEST must be empty: with it set, the hook does not run main() and every row would read "allow".
  const env = { ...process.env, VITEST: '', CLAUDE_AGENT_ID: '', CI: '', SKIP_DESTRUCTIVE_GUARD: '', CCV3_GUARD_DECISIONS_LOG: join(scratch, 'guard.jsonl') };
  const out = execFileSync('node', [HOOK], { input: JSON.stringify(payload), encoding: 'utf8', env }).trim();
  expect(out, 'the hook printed nothing, so it did not run').not.toBe('');
  return JSON.parse(out).hookSpecificOutput?.permissionDecision ?? 'allow';
}

describe('segment-row backstop on the built hook', () => {
  it('asks after a quote mark in a comment, a text block and on its closing line', () => {
    const rows: Array<[string, string]> = [
      ...BASH_WRAPS.map((w): [string, string] => ['Bash', w(CALLS[0])]),
      ...PS_WRAPS.map((w): [string, string] => ['PowerShell', w(PS_CALLS[7])]),
      ...CLOSING,
    ];
    expect(rows.filter(([tool, c]) => verdict(c, tool) !== 'ask')).toEqual([]);
    expect(verdict("# it's\naz fabric capacity show --name c", 'Bash')).toBe('allow');
  }, 30000);

  it('counsel probes 1 to 8 on the built guard', () => {
    expect(COUNSEL.filter(([, tool, c]) => verdict(c, tool) !== 'ask').map(([id, tool]) => `${id} ${tool}`)).toEqual([]);
    expect(CONTROLS.filter(([tool, c]) => verdict(c, tool) !== 'allow')).toEqual([]);
  }, 60000);

  it('counsel probe 1 on the built permission-auto-allow: no allow', () => {
    const payload = { session_id: 'segment-backstop', hook_event_name: 'PermissionRequest', tool_name: PS, tool_input: { command: COUNSEL[0][2] } };
    const out = execFileSync('node', [AUTO_ALLOW], { input: JSON.stringify(payload), encoding: 'utf8', env: { ...process.env, VITEST: '' } }).trim();
    expect(out).not.toBe('');
    expect(out).not.toContain('"allow"');
  }, 30000);
});
