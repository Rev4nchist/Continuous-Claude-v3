/**
 * Card guard-comment-quote: parseExecutable does not know comments, heredocs or here-strings, so one quote mark in
 * them hid a later Fabric command. The raw-text backstop reads each line with no quoting.
 *   - a call after a quote mark in a comment or a text block passes          -> G1, G2, built
 *   - a call on the closing line of a text block passes                      -> G3, built
 *   - a split spelling passes                                                -> G4
 *   - a read, or a document that cat writes, now asks                        -> G5
 *   - a long line takes more than 50 ms                                      -> G6
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { classifyDestructive } from '../shared/destructive-classifier.js';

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
  it('G6: long lines stay under 50 ms', () => {
    const inputs = ['curl '.repeat(4000), 'az rest '.repeat(2500), 'curl -X DELETE ' + 'management.azure.com/'.repeat(1000),
      'fab stop ' + '.capacities'.repeat(2000), 'az resource delete ' + 'Microsoft.Fabric/'.repeat(1200), 'a\n'.repeat(10000),
      'az fabric '.repeat(2000), '"'.repeat(20000)];
    const slow: string[] = [];
    for (const command of inputs) {
      for (const tool of ['Bash', 'PowerShell']) {
        let best = Infinity;
        for (let i = 0; i < 6 && best >= 50; i += 1) {
          const start = performance.now();
          classifyDestructive(command, 0, tool);
          if (i > 0) best = Math.min(best, performance.now() - start);
        }
        if (best >= 50) slow.push(`${tool} ${Math.round(best)} ms: ${command.slice(0, 24)}`);
      }
    }
    expect(slow).toEqual([]);
  }, 60000);
});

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
});
