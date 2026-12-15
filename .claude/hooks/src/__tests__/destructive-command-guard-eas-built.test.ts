/**
 * Counsel re-check of card expo-eas-gate, items 1 to 5, against the BUILT guard (dist). The commands are payload
 * data: nothing runs eas, expo, az or bash.
 *   - a long heredoc line or many openers take more than 50 ms                      -> B1
 *   - heredoc or comment text hides a command that bash runs                       -> B2, B2c
 *   - the message-file workaround asks                                             -> B2b
 *   - an interpreter payload, a deep call string or a glued `time(` passes         -> B3, B4, B5
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { cpuBest, EAS_CPU_LIMIT_MS } from './cpu-time.js';

const HOOK = fileURLToPath(new URL('../../dist/destructive-command-guard.mjs', import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), 'eas-built-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function verdict(command: string, tool = 'Bash', permissionMode = 'default'): string {
  const payload = { session_id: 'eas-built', hook_event_name: 'PreToolUse', tool_name: tool, permission_mode: permissionMode, tool_input: { command } };
  // VITEST must be empty: with it set, the hook does not run main() and every row would read "allow".
  const env = { ...process.env, VITEST: '', CLAUDE_AGENT_ID: '', CI: '', SKIP_DESTRUCTIVE_GUARD: '', CCV3_GUARD_DECISIONS_LOG: join(scratch, 'guard.jsonl') };
  const out = execFileSync('node', [HOOK], { input: JSON.stringify(payload), encoding: 'utf8', env }).trim();
  expect(out, 'the hook printed nothing, so it did not run').not.toBe('');
  return JSON.parse(out).hookSpecificOutput?.permissionDecision ?? 'allow';
}

/** Ask in default mode and deny under bypass, or allow in both. */
function expectGate(commands: string[], gated: boolean, tool = 'Bash'): void {
  const got = commands.map((c) => `${verdict(c, tool)}/${verdict(c, tool, 'bypassPermissions')} ${c}`);
  expect(got).toEqual(commands.map((c) => `${gated ? 'ask/deny' : 'allow/allow'} ${c}`));
}

const wrap = (flag: string, depth: number): string => {
  let inner = 'eas build';
  for (let i = 0; i < depth; i += 1) inner = `${flag} ${JSON.stringify(inner)}`;
  return inner;
};

describe('counsel re-check on the built guard', () => {
  it('B1: heredoc lines stay under 50 ms', async () => {
    const { classifyDestructive } = await import(pathToFileURL(HOOK).href);
    const inputs = {
      'cd and spaces': 'cd' + ' '.repeat(20000) + '<<x',
      'cd and spaces, with a word': 'cd' + ' '.repeat(20000) + '<<x\neas.json expo',
      '4000 x -F -': 'git commit' + ' -F -'.repeat(4000) + '\ncat <<E\nE',
      '4000 x -F -, then a marker': 'git commit' + ' -F -'.repeat(4000) + ' <<E |\nexpo\nE',
      '900 commit heredocs': 'git commit -F - <<A\nA\n'.repeat(900),
      '900 commit heredocs with a word': 'git commit -F - <<A\neas\nA\n'.repeat(900),
      '20000 backslashes': '\\'.repeat(20000) + ' eas.json',
    };
    const slow: string[] = [];
    for (const [label, command] of Object.entries(inputs)) {
      for (const tool of ['Bash', 'PowerShell']) {
        // The 50 ms bar counts CPU time, so load on the machine does not fail it (card speed-tests-cpu-time).
        const { best, limit } = cpuBest(() => void classifyDestructive(command, 0, tool), { limit: EAS_CPU_LIMIT_MS });
        if (best >= limit) slow.push(`${tool} ${label}: ${Math.round(best)} ms (limit ${Math.round(limit)})`);
      }
    }
    expect(slow).toEqual([]);
  }, 120000);

  it('B2: a command after another heredoc asks', () => {
    expectGate([
      ': <<END\ngit commit -F - <<EOF\nEND\neas build\nEOF',
      'cat <<OUTER | head\ngit commit -F - <<EOF\nOUTER\neas build\nEOF',
      'bash <<OUTER\ngit commit -F - <<EOF\nOUTER\neas build\nEOF',
      'git commit -F - <<A\n A\ngit commit -F - <<B\nA\neas build\nB',
    ], true);
  }, 30000);

  // Each row makes a simple quote count differ from bash's, so bash runs the "eas build" line (probe-6).
  // `$'...'` and a nested `${...}` quote also fool parseExecutable itself: known limits, not rows.
  it('B2c: comments and quoting before a heredoc or a line do not hide it', () => {
    expectGate([
      "# '\nx='\ngit commit -F - <<EOF\n'\neas build\nEOF",
      'x="$(echo \'"\')"\ny=\'\ngit commit -F - <<EOF\n\'\neas build\nEOF',
      'git commit -F - # <<EOF\neas build\nEOF',
      "cd app # it's the app\neas build",
    ], true);
  }, 30000);

  // Known limit: a heredoc message that quotes a command asks. The workaround is a message file.
  it('B2b: a message heredoc asks, and a message file passes', () => {
    expectGate(['git commit -F msg.txt', 'gh pr create --title "feat: gate" --body-file body.md'], false);
    expectGate([
      "git commit -F - <<'EOF'\nfix: the gate asks for `eas build`\nEOF",
      "gh pr create --title \"feat: gate\" --body-file - <<'EOF'\nThe CLI's gate: `eas build` and `$(eas submit)` ask.\n\n- `eas login`\nEOF",
      'git commit -F - <<EOF\nx `eas build`\nEOF',
      "git commit -F - <<'EOF'\nnote\nEOF\necho `eas build`",
      "git commit -F - <<'EOF'\none ` tick\nEOF\necho `eas build`",
    ], true);
  }, 30000);

  it('B6: the backstop on the built hook: heredoc, here-string, spliced and path-named forms', () => {
    expectGate([
      "git commit -F - <<'EOF'\nit's done\nEOF\neas build",
      "bash <<'EOF'\necho it's\neas build\nEOF",
      'e""as bu""ild',
      './node_modules/.bin/eas build',
    ], true);
    expectGate(["git commit -m @'\nit's done\n'@\neas build", 'git commit -m @"\nsay "hi\n"@\neas build', 'e`as build'], true, 'PowerShell');
    expectGate(['eas build:list', 'eas whoami', 'npx expo start', 'cat eas.json'], false);
    expectGate(['eas whoami', 'npx expo export'], false, 'PowerShell');
  }, 60000);

  it('B3: an interpreter payload is split before the EAS check', () => {
    expectGate(['nice -n 5 bash -c "true && eas build"'], true);
  }, 30000);

  it('B4: a call string at the depth cap and a nested PowerShell call string ask', () => {
    expectGate([wrap('npx -c', 4), wrap('env -S', 4)], true);
    expectGate(['npx -c "npx -c `"eas build`""', "npx -c 'npx -c ''eas build'''"], true, 'PowerShell');
  }, 30000);

  it('B5: a glued time( still reaches the Fabric patterns', () => {
    expectGate(['time(az fabric capacity suspend --name c)'], true);
  }, 30000);
});
