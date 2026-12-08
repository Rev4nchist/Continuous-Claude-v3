/**
 * destructive-command-guard: a parser crash answers ask, not allow (card guard-throw-asks).
 *
 * The trigger is real: executableView builds a RegExp from the heredoc end word, and a 40000-character word is too
 * large for the engine. Before this card the throw skipped the raw-text backstops, and main().catch printed {}.
 * The commands are payload data: nothing in them runs.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { decide, decideOrAsk, type Decision } from '../destructive-command-guard.js';
import { classifySegments } from '../shared/destructive-classifier.js';
import { EAS_PATTERN } from '../shared/eas-command.js';

const END = 'A'.repeat(40000);
const after = (tail: string): string => `cat <<${END}\nx\n${END}\n${tail}`;
const FABRIC = 'az fabric capacity suspend --capacity-name c1 --resource-group g1';
const WRAPPED_DELETE = 'bash -c "rm -rf build"';
const PARSE_ERROR = /^parse error \(.*Regular expression too large\)$/;
const DESKTOP = 'mcp__plugin_desktop-commander_desktop-commander__start_process';
const ATTENDED = { tool_name: 'Bash', permission_mode: 'default' };
const NO_ENV: NodeJS.ProcessEnv = {};

describe('a parser crash is a verdict, not an allow', () => {
  it('the raw-text backstops still name the call they find', () => {
    expect(decide(after(FABRIC), ATTENDED, NO_ENV)).toMatchObject({ decision: 'ask', pattern: expect.stringMatching(/^Fabric capacity/) });
    expect(decide(after('eas build --platform ios'), ATTENDED, NO_ENV)).toMatchObject({ decision: 'ask', pattern: EAS_PATTERN });
  });

  it('with no backstop hit the pattern names the parse error', () => {
    for (const tail of [WRAPPED_DELETE, 'ls']) {
      expect(decide(after(tail), ATTENDED, NO_ENV)).toMatchObject({ decision: 'ask', pattern: expect.stringMatching(PARSE_ERROR) });
    }
  });

  it('an unattended run denies', () => {
    expect(decide(after('ls'), { tool_name: 'Bash', permission_mode: 'bypassPermissions' }, NO_ENV).decision).toBe('deny');
  });

  it('a crash inside a wrapped payload is not swallowed', () => {
    expect(decide(`bash -c "${after('ls')}"`, ATTENDED, NO_ENV).decision).toBe('ask');
  });

  it('a shell read in both dialects still asks', () => {
    const verdict = decide(after('Remove-Item -Recurse C:\\data'), { tool_name: DESKTOP, permission_mode: 'default' }, NO_ENV);
    expect(verdict.decision).toBe('ask');
  });

  it('the typed override still works where a person answers', () => {
    expect(decide(`SKIP_DESTRUCTIVE_GUARD=1 true
${after('ls')}`, ATTENDED, NO_ENV)).toMatchObject({ decision: 'allow', override: true });
  });

  it('PowerShell builds no pattern from the end word, so plain text stays allowed', () => {
    expect(decide(after('ls'), { tool_name: 'PowerShell', permission_mode: 'default' }, NO_ENV).decision).toBe('allow');
  });

  it('a throw outside the classifier is also a verdict', () => {
    const boom = (): never => { throw new TypeError('boom'); };
    expect(decideOrAsk('ls', ATTENDED, NO_ENV, boom)).toMatchObject({ decision: 'ask', pattern: 'parse error (TypeError: boom)' });
    expect(decideOrAsk('ls', { tool_name: 'Bash', permission_mode: 'bypassPermissions' }, NO_ENV, boom).decision).toBe('deny');
  });

  it('a throw inside the segment reading is not swallowed', () => {
    const fault = (): never => { throw new TypeError('segment fault'); };
    const read = (): Decision => {
      classifySegments('ls -la', 'Bash', fault);
      return { decision: 'allow' };
    };
    expect(decideOrAsk('ls -la', ATTENDED, NO_ENV, read)).toMatchObject({ decision: 'ask', pattern: 'parse error (TypeError: segment fault)' });
  });
});

const HOOK = fileURLToPath(new URL('../../dist/destructive-command-guard.mjs', import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), 'parse-error-built-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function built(command: string): { verdict: string; ms: number } {
  const payload = { session_id: 'parse-error-built', hook_event_name: 'PreToolUse', ...ATTENDED, tool_input: { command } };
  // VITEST must be absent in effect: with it set, the hook does not run main().
  const env = { ...process.env, VITEST: '', CLAUDE_AGENT_ID: '', CI: '', SKIP_DESTRUCTIVE_GUARD: '', CCV3_GUARD_DECISIONS_LOG: join(scratch, 'guard.jsonl') };
  const start = performance.now();
  const out = execFileSync('node', [HOOK], { input: JSON.stringify(payload), encoding: 'utf8', env }).trim();
  const ms = performance.now() - start;
  expect(out, 'the hook printed nothing, so it did not run').not.toBe('');
  return { verdict: JSON.parse(out).hookSpecificOutput?.permissionDecision ?? 'allow', ms };
}

describe('the built guard', () => {
  // The live hook timeout is 5 s, and a hook past it gives no answer. 2 s is the card's limit.
  it('asks on each guarded command after a 40000-character end word, under 2 s', () => {
    for (const tail of [FABRIC, 'eas build --platform ios', WRAPPED_DELETE, 'git reset --hard']) {
      const { verdict, ms } = built(after(tail));
      expect(`${verdict} ${tail}`).toBe(`ask ${tail}`);
      expect(ms, tail).toBeLessThan(2000);
    }
  }, 60000);
});
